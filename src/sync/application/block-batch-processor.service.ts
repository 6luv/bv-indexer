import { Injectable, Logger } from "@nestjs/common";
import { TransferEventService } from "@/transfer-indexing/application/transfer-event.service";
import { BlockHeader } from "../domain/model/block-header";
import { BlockRange } from "../domain/model/block-range";
import { SyncJob } from "../domain/model/sync-job";
import {
  IndexedBatch,
  IndexedBlockRepository,
} from "../domain/repository/indexed-block.repository";

// SAVED는 블록을 저장했을 때, IDLE은 새 블록이 없을 때 알린다.
export type ProgressHandler = (progress: "SAVED" | "IDLE") => Promise<void>;

@Injectable()
export class BlockBatchProcessor {
  private readonly logger = new Logger(BlockBatchProcessor.name);

  constructor(
    private readonly transferEventService: TransferEventService,
    private readonly indexedBlockRepository: IndexedBlockRepository,
  ) {}

  // 배치를 concurrency개씩 동시에 처리한다. 중단 요청은 다음 묶음을 시작하기 전에 확인한다.
  // 하나가 실패해도 함께 시작한 배치는 저장을 마친 뒤 오류를 알린다.
  async processAll(
    job: SyncJob,
    batches: BlockRange[],
    {
      signal,
      onProgress,
      concurrency = 3,
    }: {
      signal: AbortSignal;
      onProgress: ProgressHandler;
      concurrency?: number;
    },
  ): Promise<void> {
    if (concurrency <= 0) {
      throw new Error("concurrency must be greater than 0");
    }

    for (let i = 0; i < batches.length; i += concurrency) {
      if (signal.aborted) return;

      const results = await Promise.allSettled(
        batches
          .slice(i, i + concurrency)
          .map((batch) => this.process(job, batch)),
      );

      // 일부만 저장돼도 진행한 것이다. 다음에는 남은 구간만 읽는다.
      if (results.some((r) => r.status === "fulfilled" && r.value)) {
        await onProgress("SAVED");
      }

      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;

      // 저장하지 못한 배치를 두고 완료로 끝나지 않게 한다.
      if (results.some((r) => r.status === "fulfilled" && !r.value)) {
        throw new Error("Batch was not saved");
      }
    }
  }

  // 블록 범위 하나를 읽고, 전송 기록과 읽은 구간을 함께 저장한다.
  // 저장하지 않았으면 false를 돌려준다.
  async process(job: SyncJob, range: BlockRange): Promise<boolean> {
    const collected = await this.transferEventService.collectByBlockRange(
      range.fromBlock,
      range.toBlock,
    );

    return this.save(job, { range, ...collected });
  }

  // 아직 확정되지 않은 블록 하나를 읽고 블록 해시와 함께 저장한다.
  async processBlock(job: SyncJob, header: BlockHeader): Promise<boolean> {
    const collected =
      await this.transferEventService.collectByBlockHash(header);

    return this.save(job, {
      range: { fromBlock: header.number, toBlock: header.number },
      ...collected,
      header,
    });
  }

  private async save(job: SyncJob, batch: IndexedBatch): Promise<boolean> {
    const saved = await this.indexedBlockRepository.saveBatch(job, batch);

    if (saved) {
      const { range, transferEvents } = batch;
      this.logger.log(
        `${job.type} ${range.fromBlock}~${range.toBlock}: ${transferEvents.length} transfer events`,
      );
    }

    return saved;
  }
}
