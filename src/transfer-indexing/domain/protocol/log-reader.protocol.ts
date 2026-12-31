import { Log } from "@/transfer-indexing/domain/model/log";

export const LOG_READER = Symbol("LOG_READER");

export interface LogReader {
  // 지갑이 보내거나 받은 Transfer 로그만 조회한다.
  getTransferLogs(
    fromBlock: bigint,
    toBlock: bigint,
    walletAddress: string,
  ): Promise<Log[]>;
  // 번호가 아니라 해시로 조회해서, 읽는 도중 블록이 바뀌어도 섞이지 않는다.
  getTransferLogsByBlockHash(
    blockHash: string,
    walletAddress: string,
  ): Promise<Log[]>;
}
