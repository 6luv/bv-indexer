import { useEffect, useState } from "react";
import {
  api,
  type BlockRange,
  type BlockTransferCount,
  type TransferQuery,
} from "./api";
import { formatNumber } from "./format";

// 한 칸을 더 둬서, 경계가 어긋나도 1,000블록이 모두 들어온다.
const BUCKET_COUNT = 51;
const BLOCKS_PER_BUCKET = 20;
const MAX_BAR_PX = 36;
const MIN_BAR_PX = 3;

type Bucket = BlockRange & {
  isRead: boolean;
  received: number;
  sent: number;
};

// 마지막으로 읽은 블록이 오른쪽 끝에 오는 51칸. 칸 경계를 고정해서 새 블록이 와도 흔들리지 않는다.
function getWindow(ranges: BlockRange[]): BlockRange | null {
  const last = Math.max(...ranges.map((range) => range.toBlock));
  if (!Number.isFinite(last)) return null;

  const end = (Math.floor(last / BLOCKS_PER_BUCKET) + 1) * BLOCKS_PER_BUCKET;
  const start = Math.max(0, end - BUCKET_COUNT * BLOCKS_PER_BUCKET);
  return { fromBlock: start, toBlock: end - 1 };
}

function toBuckets(
  { fromBlock, toBlock }: BlockRange,
  ranges: BlockRange[],
  counts: BlockTransferCount[],
): Bucket[] {
  const length = (toBlock - fromBlock + 1) / BLOCKS_PER_BUCKET;
  const buckets = Array.from({ length }, (_, index): Bucket => {
    const from = fromBlock + index * BLOCKS_PER_BUCKET;
    const to = from + BLOCKS_PER_BUCKET - 1;
    return {
      fromBlock: from,
      toBlock: to,
      isRead: ranges.some(
        (range) => range.fromBlock <= to && range.toBlock >= from,
      ),
      received: 0,
      sent: 0,
    };
  });
  for (const { blockNumber, received, sent } of counts) {
    const index = Math.floor((blockNumber - fromBlock) / BLOCKS_PER_BUCKET);
    const bucket = buckets[index];
    if (!bucket) continue;
    bucket.received += received;
    bucket.sent += sent;
  }
  return buckets;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

type BlockFlowProps = {
  wallet: string;
  token: string;
  direction: TransferQuery["direction"];
  ranges: BlockRange[];
  version: number;
};

// 최근에 읽은 블록 순서대로 IN은 위, OUT은 아래로 쌓아 보여 준다.
export function BlockFlow({
  wallet,
  token,
  direction,
  ranges,
  version,
}: BlockFlowProps) {
  const [loaded, setLoaded] = useState<{
    key: string;
    counts: BlockTransferCount[];
  } | null>(null);

  const view = getWindow(ranges);
  const fromBlock = view?.fromBlock;
  const toBlock = view?.toBlock;
  const key = [wallet, token].join("|");

  useEffect(() => {
    if (fromBlock === undefined || toBlock === undefined) return;
    const controller = new AbortController();

    api
      .getBlockCounts(wallet, token, { fromBlock, toBlock }, controller.signal)
      .then(({ items }) => setLoaded({ key, counts: items }))
      // 실패하면 그려 둔 그림을 남긴다. 오류 안내는 목록에서 한다.
      .catch(() => undefined);

    return () => controller.abort();
  }, [wallet, token, key, fromBlock, toBlock, version]);

  if (!view) return null;

  const counts = loaded?.key === key ? loaded.counts : [];
  const buckets = toBuckets(view, ranges, counts);
  const max = Math.max(1, ...buckets.flatMap((b) => [b.received, b.sent]));
  const barHeight = (count: number) =>
    count === 0 ? 0 : Math.max(MIN_BAR_PX, (count / max) * MAX_BAR_PX);
  const received = formatNumber(sum(buckets.map((bucket) => bucket.received)));
  const sent = formatNumber(sum(buckets.map((bucket) => bucket.sent)));
  const from = formatNumber(view.fromBlock);
  const to = formatNumber(view.toBlock);

  return (
    <div className={`flow flow-${direction}`}>
      <p className="flow-total">
        <span className="flow-in">
          IN <strong>{received}건</strong>
        </span>
        <span className="flow-out">
          OUT <strong>{sent}건</strong>
        </span>
      </p>
      <div
        className="flow-blocks"
        role="img"
        aria-label={`블록 ${from}부터 ${to}까지 IN ${received}건, OUT ${sent}건`}
      >
        {buckets.map((bucket) => (
          <div
            key={bucket.fromBlock}
            className="flow-bucket"
            title={[
              `블록 ${formatNumber(bucket.fromBlock)} ~ ${formatNumber(bucket.toBlock)}`,
              bucket.isRead
                ? `IN ${bucket.received}건, OUT ${bucket.sent}건`
                : "아직 읽지 않음",
            ].join("\n")}
          >
            <i className="bar-in" style={{ height: barHeight(bucket.received) }} />
            <i
              className={
                !bucket.isRead
                  ? "cube cube-unread"
                  : bucket.received + bucket.sent > 0
                    ? "cube cube-active"
                    : "cube"
              }
            />
            <i className="bar-out" style={{ height: barHeight(bucket.sent) }} />
          </div>
        ))}
      </div>
      <p className="flow-range">
        <span>{from}</span>
        <span>{to}</span>
      </p>
    </div>
  );
}
