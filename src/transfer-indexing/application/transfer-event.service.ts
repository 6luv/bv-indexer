import { Injectable } from "@nestjs/common";
import { BlockHeader } from "@/sync/domain/model/block-header";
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

  // 확정되지 않은 블록 하나를 해시로 조회한다. 읽는 도중 블록이 바뀌면 에러가 발생한다.
  async collectByBlockHash(header: BlockHeader): Promise<CollectedTransfers> {
    const logs = await this.logReader.getTransferLogsByBlockHash(
      header.hash,
      this.targetWalletAddress,
    );
    const collected =
      await this.transferEventIndexerService.collectFromLogs(logs);

    if (
      collected.transactions.some((tx) => tx.getBlockHash() !== header.hash)
    ) {
      throw new Error(`Block ${header.number} changed while reading`);
    }

    return collected;
  }
}
