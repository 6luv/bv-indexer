import { Transaction } from "@/transfer-indexing/domain/model/transaction";
import { TransferEvent } from "@/transfer-indexing/domain/model/transfer-event";
import { BlockHeader } from "../model/block-header";
import { BlockRange } from "../model/block-range";
import { SyncJob } from "../model/sync-job";

export const INDEXED_BLOCK_REPOSITORY = Symbol("INDEXED_BLOCK_REPOSITORY");

export type IndexedBatch = {
  range: BlockRange;
  transactions: Transaction[];
  transferEvents: TransferEvent[];
  // 아직 확정되지 않은 블록 하나를 저장할 때만 넣는다.
  header?: BlockHeader;
};

export interface IndexedBlockRepository {
  findRanges(walletAddress: string): Promise<BlockRange[]>;
  // 전송 기록, 읽은 구간, 작업 진행을 함께 저장한다. 하나라도 실패하면 모두 취소한다.
  // 새 블록 확인 작업의 진행 위치가 그사이 바뀌었거나, header가 저장된 블록과
  // 이어지지 않으면 아무것도 저장하지 않고 false를 돌려준다.
  saveBatch(job: SyncJob, batch: IndexedBatch): Promise<boolean>;
  // 최근에 저장한 블록을 번호가 큰 순서로 돌려준다.
  findRecentBlocks(): Promise<{ number: bigint; hash: string }[]>;
  // 이 블록보다 뒤의 기록, 읽은 구간, 작업 진행을 모든 지갑에서 되돌린다.
  rollbackAfter(blockNumber: bigint): Promise<void>;
}
