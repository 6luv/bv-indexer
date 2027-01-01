import { BlockRange } from "@/sync/domain/model/block-range";
import { Token } from "@/token/domain/model/token";

export const TRANSFER_QUERY_REPOSITORY = Symbol("TRANSFER_QUERY_REPOSITORY");

export type TransferDirection = "ALL" | "SENT" | "RECEIVED";

// 이 위치보다 오래된 기록부터 이어서 조회한다.
export type TransferCursor = { blockNumber: bigint; logIndex: number };

export type TransferFilter = {
  walletAddress: string;
  tokenAddress?: string;
  direction: TransferDirection;
  fromBlock?: bigint;
  toBlock?: bigint;
  cursor?: TransferCursor;
  limit: number;
};

export type TransferRecord = {
  transactionHash: string;
  logIndex: number;
  blockNumber: bigint;
  blockTimestamp: bigint;
  fromAddress: string;
  toAddress: string;
  // uint256 전체 범위라서 문자열로 다룬다.
  value: string;
  token: Token;
};

export type BlockTransferFilter = {
  walletAddress: string;
  tokenAddress?: string;
  fromBlock: bigint;
  toBlock: bigint;
};

// 자신에게 보낸 기록은 받은 수와 보낸 수에 모두 들어간다.
export type BlockTransferCount = {
  blockNumber: bigint;
  received: number;
  sent: number;
};

export type IndexedWallet = { address: string; ranges: BlockRange[] };

export interface TransferQueryRepository {
  // 최신순. 블록 번호가 같으면 로그 번호가 큰 것부터.
  findTransfers(filter: TransferFilter): Promise<TransferRecord[]>;
  // 전송이 있는 블록만 오래된 순으로 돌려준다.
  countTransfersByBlock(
    filter: BlockTransferFilter,
  ): Promise<BlockTransferCount[]>;
  // ownerHash를 넘기면 그 방문자가 수집한 지갑만 돌려준다. null이면 아무것도 돌려주지 않는다.
  findWallets(ownerHash?: string | null): Promise<IndexedWallet[]>;
}
