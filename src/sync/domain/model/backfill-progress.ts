import { BlockRange, findMissingRanges } from "./block-range";

// 요청한 구간에서 읽은 블록의 비율(0~100). 다 읽기 전에는 100이 되지 않게 내림한다.
export function calculateProgress(
  requested: BlockRange,
  indexed: BlockRange[],
): number {
  const total = requested.toBlock - requested.fromBlock + 1n;
  const missing = findMissingRanges(requested, indexed).reduce(
    (sum, { fromBlock, toBlock }) => sum + toBlock - fromBlock + 1n,
    0n,
  );
  return Number(((total - missing) * 100n) / total);
}
