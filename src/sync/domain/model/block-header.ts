export type BlockHeader = {
  number: bigint;
  hash: string;
  parentHash: string;
};

export type LatestBlock = {
  number: bigint;
  // 블록에 기록된 생성 시각
  timestamp: Date;
};
