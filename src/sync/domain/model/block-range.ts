export type BlockRange = {
  fromBlock: bigint;
  toBlock: bigint;
};

function sortByFromBlock(ranges: BlockRange[]): BlockRange[] {
  return [...ranges].sort((a, b) =>
    a.fromBlock < b.fromBlock ? -1 : a.fromBlock > b.fromBlock ? 1 : 0,
  );
}

// 겹치거나 바로 이어지는 구간을 하나로 합친다.
export function mergeRanges(ranges: BlockRange[]): BlockRange[] {
  const merged: BlockRange[] = [];

  for (const range of sortByFromBlock(ranges)) {
    const last = merged[merged.length - 1];

    if (last && range.fromBlock <= last.toBlock + 1n) {
      if (range.toBlock > last.toBlock) last.toBlock = range.toBlock;
    } else {
      merged.push({ ...range });
    }
  }

  return merged;
}

// 요청한 구간에서 이미 읽은 구간을 빼고 남은 구간을 돌려준다.
export function findMissingRanges(
  requested: BlockRange,
  indexed: BlockRange[],
): BlockRange[] {
  const missing: BlockRange[] = [];
  let nextBlock = requested.fromBlock;

  for (const range of mergeRanges(indexed)) {
    if (range.toBlock < nextBlock) continue;
    if (range.fromBlock > requested.toBlock) break;

    if (range.fromBlock > nextBlock) {
      missing.push({ fromBlock: nextBlock, toBlock: range.fromBlock - 1n });
    }
    nextBlock = range.toBlock + 1n;
  }

  if (nextBlock <= requested.toBlock) {
    missing.push({ fromBlock: nextBlock, toBlock: requested.toBlock });
  }

  return missing;
}
