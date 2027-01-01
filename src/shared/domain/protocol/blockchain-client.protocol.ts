import { BlockHeader, LatestBlock } from "@/sync/domain/model/block-header";
import { TokenMetadata } from "@/token/domain/model/token";
import { Log } from "@/transfer-indexing/domain/model/log";
import { Transaction } from "@/transfer-indexing/domain/model/transaction";

export const BLOCKCHAIN_CLIENT = Symbol("BLOCKCHAIN_CLIENT");

export interface BlockchainClient {
  getLatestBlockNumber(): Promise<bigint>;
  getLatestBlock(): Promise<LatestBlock>;
  getFinalizedBlockNumber(): Promise<bigint>;
  getBlockHeader(blockNumber: bigint): Promise<BlockHeader>;
  getTransferLogs(
    fromBlock: bigint,
    toBlock: bigint,
    walletAddress: string,
  ): Promise<Log[]>;
  getTransferLogsByBlockHash(
    blockHash: string,
    walletAddress: string,
  ): Promise<Log[]>;
  getTransactionsByBlockNumber(blockNumber: bigint): Promise<Transaction[]>;
  getTransactionsInBlockRange(
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<Transaction[]>;
  getTransactionsByHashes(txHashes: string[]): Promise<Transaction[]>;
  getTokenMetadataBatch(
    tokenAddresses: string[],
  ): Promise<Map<string, TokenMetadata>>;
  getTokenMetadata(tokenAddress: string): Promise<TokenMetadata>;
}
