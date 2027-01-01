import { TokenMetadataReader } from "@/token/domain/protocol/token-metadata-reader.protocol";
import { LogReader } from "@/transfer-indexing/domain/protocol/log-reader.protocol";
import { TransactionReader } from "@/transfer-indexing/domain/protocol/transaction-reader.protocol";
import { BlockReader } from "./block-reader.protocol";

export const VISITOR_CHAIN_READERS = Symbol("VISITOR_CHAIN_READERS");

export type ChainReaders = {
  // 키가 거절되면 오류가 발생한다.
  checkConnection(): Promise<void>;
  blockReader: BlockReader;
  logReader: LogReader;
  transactionReader: TransactionReader;
  tokenMetadataReader: TokenMetadataReader;
};

// 방문자가 넣은 키로 블록체인을 읽는다.
export type CreateChainReaders = (infuraApiKey: string) => ChainReaders;
