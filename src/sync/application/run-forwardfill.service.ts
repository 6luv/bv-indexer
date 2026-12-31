import { Injectable } from "@nestjs/common";
import { SyncJob } from "../domain/model/sync-job";
import { BlockReader } from "../domain/protocol/block-reader.protocol";
import { BlockBatchProcessor } from "./block-batch-processor.service";

@Injectable()
export class RunForwardfillService {
  private shouldStop = false;

  constructor(
    private readonly blockReader: BlockReader,
    private readonly pollingIntervalMs: number = 3000,
    private readonly blockBatchProcessor: BlockBatchProcessor,
  ) {}

  public stop(): void {
    this.shouldStop = true;
  }

  // 작업의 시작 블록부터 새 블록을 계속 따라간다.
  async runForwardfill(job: SyncJob): Promise<void> {
    let nextBlockNumber = job.startBlock;

    while (!this.shouldStop) {
      const latestBlockNumber = await this.blockReader.getLatestBlockNumber();

      while (nextBlockNumber <= latestBlockNumber && !this.shouldStop) {
        await this.blockBatchProcessor.process(job, {
          fromBlock: nextBlockNumber,
          toBlock: nextBlockNumber,
        });
        nextBlockNumber += 1n;
      }

      if (this.shouldStop) break;

      await new Promise((resolve) =>
        setTimeout(resolve, this.pollingIntervalMs),
      );
    }
  }
}
