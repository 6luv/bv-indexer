import { BlockHeader, LatestBlock } from "../model/block-header";

export const BLOCK_READER = Symbol("BLOCK_READER");

export interface BlockReader {
  getLatestBlockNumber(): Promise<bigint>;
  getLatestBlock(): Promise<LatestBlock>;
  // 더 이상 바뀌지 않는 마지막 블록 번호
  getFinalizedBlockNumber(): Promise<bigint>;
  // 블록이 없으면 에러가 발생한다.
  getBlockHeader(blockNumber: bigint): Promise<BlockHeader>;
}
