import { Injectable } from "@nestjs/common";
import { LogReader } from "../domain/protocol/log-reader.protocol";
import {
  CollectedTransfers,
  TransferEventIndexerService,
} from "./transfer-event-indexer.service";

// 블록 범위의 로그를 조회해서 대상 지갑의 Transfer 이벤트를 모은다.
@Injectable()
export class TransferEventService {
  constructor(
    private readonly logReader: LogReader,
    private readonly transferEventIndexerService: TransferEventIndexerService,
    private readonly targetWalletAddress: string,
  ) {}

  async collectByBlockRange(
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<CollectedTransfers> {
    if (fromBlock > toBlock) {
      throw new Error("fromBlock must be less than or equal to toBlock");
    }

    const logs = await this.logReader.getTransferLogs(
      fromBlock,
      toBlock,
      this.targetWalletAddress,
    );
    return this.transferEventIndexerService.collectFromLogs(logs);
  }
}
