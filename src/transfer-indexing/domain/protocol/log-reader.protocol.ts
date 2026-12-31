import { Log } from "@/transfer-indexing/domain/model/log";

export const LOG_READER = Symbol("LOG_READER");

export interface LogReader {
  // 지갑이 보내거나 받은 Transfer 로그만 조회한다.
  getTransferLogs(
    fromBlock: bigint,
    toBlock: bigint,
    walletAddress: string,
  ): Promise<Log[]>;
}
