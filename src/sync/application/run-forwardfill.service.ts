import { Injectable } from "@nestjs/common";
import { abortableSleep } from "@/shared/abortable-sleep";
import { SyncJob } from "../domain/model/sync-job";
import { BlockReader } from "../domain/protocol/block-reader.protocol";
import { SyncJobRepository } from "../domain/repository/sync-job.repository";
import {
  BlockBatchProcessor,
  ProgressHandler,
} from "./block-batch-processor.service";
import { ChainReorgService } from "./chain-reorg.service";

// 확정된 블록은 한 번에 이만큼 읽는다.
const FINALIZED_BATCH_SIZE = 100n;

@Injectable()
export class RunForwardfillService {
  constructor(
    private readonly blockReader: BlockReader,
    private readonly syncJobRepository: SyncJobRepository,
    private readonly chainReorgService: ChainReorgService,
    private readonly blockBatchProcessor: BlockBatchProcessor,
  ) {}

  // 저장된 진행 위치 다음부터 새 블록을 계속 따라간다.
  async run(
    job: SyncJob,
    signal: AbortSignal,
    onProgress: ProgressHandler,
  ): Promise<void> {
    const pollingIntervalMs = job.pollingIntervalMs ?? 3000;

    while (!signal.aborted) {
      const latestBlock = await this.blockReader.getLatestBlockNumber();
      // 다른 지갑의 작업이 진행 위치를 되돌릴 수 있어서 매번 DB에서 읽는다.
      const currentJob = await this.syncJobRepository.findById(job.id);
      if (!currentJob) throw new Error("Sync job not found");

      const nextBlock =
        currentJob.lastProcessedBlock === null
          ? currentJob.startBlock
          : currentJob.lastProcessedBlock + 1n;

      if (nextBlock > latestBlock) {
        await onProgress("IDLE");
        await abortableSleep(pollingIntervalMs, signal);
        continue;
      }

      const saved = await this.processNext(
        currentJob,
        nextBlock,
        latestBlock,
      );
      if (saved === "ROLLED_BACK") continue;

      if (saved) {
        await onProgress("SAVED");
      } else {
        await abortableSleep(pollingIntervalMs, signal);
      }
    }
  }

  // 확정된 블록은 묶어서 읽고, 확정되지 않은 블록은 하나씩 이어지는지 확인하며 읽는다.
  private async processNext(
    job: SyncJob,
    nextBlock: bigint,
    latestBlock: bigint,
  ): Promise<boolean | "ROLLED_BACK"> {
    const finalizedBlock = await this.blockReader.getFinalizedBlockNumber();

    if (nextBlock <= finalizedBlock) {
      if (await this.chainReorgService.rollbackIfReorged(latestBlock)) {
        return "ROLLED_BACK";
      }

      const batchEnd = nextBlock + FINALIZED_BATCH_SIZE - 1n;
      return this.blockBatchProcessor.process(job, {
        fromBlock: nextBlock,
        toBlock: batchEnd < finalizedBlock ? batchEnd : finalizedBlock,
      });
    }

    const header = await this.blockReader.getBlockHeader(nextBlock);
    if (await this.chainReorgService.rollbackIfReorged(latestBlock, header)) {
      return "ROLLED_BACK";
    }

    return this.blockBatchProcessor.processBlock(job, header);
  }
}
