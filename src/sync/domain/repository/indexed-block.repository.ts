import { Transaction } from "@/transfer-indexing/domain/model/transaction";
import { TransferEvent } from "@/transfer-indexing/domain/model/transfer-event";
import { BlockRange } from "../model/block-range";
import { SyncJob } from "../model/sync-job";

export const INDEXED_BLOCK_REPOSITORY = Symbol("INDEXED_BLOCK_REPOSITORY");

export type IndexedBatch = {
  range: BlockRange;
  transactions: Transaction[];
  transferEvents: TransferEvent[];
};

export interface IndexedBlockRepository {
  findRanges(walletAddress: string): Promise<BlockRange[]>;
  // 전송 기록, 읽은 구간, 작업 진행을 함께 저장한다. 하나라도 실패하면 모두 취소한다.
  saveBatch(job: SyncJob, batch: IndexedBatch): Promise<void>;
}
