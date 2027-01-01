import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  isActive,
  type BlockRange,
  type IndexerStatus,
  type Job,
} from "./api";

const POLLING_INTERVAL_MS = 3000;
// 공개 서버에서 수집 중인 작업이 없을 때
const IDLE_INTERVAL_MS = 12_000;

type IndexerState = {
  status: IndexerStatus | null;
  jobs: Job[];
  wallets: string[];
  // 지갑별로 읽은 블록 구간
  ranges: Record<string, BlockRange[]>;
  // 한 번이라도 응답을 받기 전에는 null
  isServerUp: boolean | null;
  // 새로 확인할 때마다 커진다. 전송 목록을 다시 불러오는 데 쓴다.
  version: number;
};

// 상태와 작업을 3초마다 확인한다. 실패해도 마지막으로 받은 내용은 남겨 둔다.
export function useIndexer() {
  const [state, setState] = useState<IndexerState>({
    status: null,
    jobs: [],
    wallets: [],
    ranges: {},
    isServerUp: null,
    version: 0,
  });

  const interval = useRef(POLLING_INTERVAL_MS);

  const refresh = useCallback(async () => {
    try {
      const [status, jobs, wallets] = await Promise.all([
        api.getStatus(),
        api.getJobs(),
        api.getWallets(),
      ]);
      const isIdle = status.needsApiKey && !jobs.items.some(isActive);
      interval.current = isIdle ? IDLE_INTERVAL_MS : POLLING_INTERVAL_MS;

      const addresses = [
        ...jobs.items.map((job) => job.walletAddress),
        ...wallets.items.map((wallet) => wallet.address),
      ];
      setState((previous) => ({
        status,
        jobs: jobs.items,
        wallets: [...new Set(addresses)],
        ranges: Object.fromEntries(
          wallets.items.map(({ address, ranges }) => [address, ranges]),
        ),
        isServerUp: true,
        version: previous.version + 1,
      }));
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      setState((previous) => ({ ...previous, isServerUp: false }));
    }
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    let isStopped = false;

    const poll = async () => {
      // 공개 서버에서는 보고 있지 않은 창이 서버를 계속 부르지 않게 한다.
      const canSkip = interval.current === IDLE_INTERVAL_MS && document.hidden;
      if (!canSkip) await refresh();
      if (!isStopped) timer = window.setTimeout(poll, interval.current);
    };
    void poll();

    return () => {
      isStopped = true;
      window.clearTimeout(timer);
    };
  }, [refresh]);

  return { ...state, refresh };
}
