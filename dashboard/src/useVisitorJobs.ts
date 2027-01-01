import { useEffect, useRef, useState } from "react";
import { api, ApiError, isActive, type Job } from "./api";

// 이더리움 블록은 12초에 하나씩 생긴다.
const NEXT_BLOCK_MS = 12_000;
const MAX_RETRY_MS = 30_000;
// 다시 시도해도 결과가 같은 오류
const FINAL_ERRORS = ["JOB_NOT_RUNNING", "JOB_NOT_FOUND", "STORAGE_FULL"];

const sleep = (ms: number) =>
  new Promise((resolve) => window.setTimeout(resolve, ms));

// 공개 서버는 요청을 받을 때만 수집한다. 창이 열려 있는 동안 내 작업을 거듭 실행한다.
// 키가 거절되면 멈추고, 키를 바꾸면 이어서 실행한다.
export function useVisitorJobs(
  jobs: Job[],
  apiKey: string,
  refresh: () => Promise<void>,
): boolean {
  const running = useRef(new Set<string>());
  const currentKey = useRef(apiKey);
  currentKey.current = apiKey;
  const [rejectedKey, setRejectedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!apiKey || apiKey === rejectedKey) return;

    const run = async (id: string) => {
      let failures = 0;
      for (;;) {
        const key = currentKey.current;
        let waitMs = 0;
        try {
          const job = await api.runJob(id, key);
          await refresh();
          if (!isActive(job)) return;
          failures = job.status === "RETRYING" ? failures + 1 : 0;
          if (job.type === "FORWARDFILL") waitMs = NEXT_BLOCK_MS;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          if (error.field === "apiKey") return setRejectedKey(key);
          if (FINAL_ERRORS.includes(error.code)) return;
          failures += 1;
        }
        if (failures > 0) waitMs = Math.min(MAX_RETRY_MS, 1000 * 2 ** failures);
        await sleep(waitMs);
      }
    };

    for (const { id } of jobs.filter(isActive)) {
      if (running.current.has(id)) continue;
      running.current.add(id);
      void run(id).finally(() => running.current.delete(id));
    }
  }, [jobs, apiKey, rejectedKey, refresh]);

  return apiKey !== "" && rejectedKey === apiKey;
}
