import { Injectable, Logger } from "@nestjs/common";
import { TransferEventService } from "@/transfer-indexing/application/transfer-event.service";
import { BlockRange } from "../domain/model/block-range";
import { SyncJob } from "../domain/model/sync-job";
import { IndexedBlockRepository } from "../domain/repository/indexed-block.repository";

@Injectable()
export class BlockBatchProcessor {
  private readonly logger = new Logger(BlockBatchProcessor.name);

  constructor(
    private readonly transferEventService: TransferEventService,
    private readonly indexedBlockRepository: IndexedBlockRepository,
  ) {}

  // 배치를 concurrency개씩 동시에 처리한다.
  // 하나가 실패해도 함께 시작한 배치는 저장을 마친 뒤 오류를 알린다.
  async processAll(
    job: SyncJob,
    batches: BlockRange[],
    concurrency = 3,
  ): Promise<void> {
    if (concurrency <= 0) {
      throw new Error("concurrency must be greater than 0");
    }

    for (let i = 0; i < batches.length; i += concurrency) {
      const results = await Promise.allSettled(
        batches
          .slice(i, i + concurrency)
          .map((batch) => this.process(job, batch)),
      );

      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    }
  }

  // 블록 범위 하나를 읽고, 전송 기록과 읽은 구간을 함께 저장한다.
  async process(job: SyncJob, range: BlockRange): Promise<void> {
    const { transactions, transferEvents } =
      await this.transferEventService.collectByBlockRange(
        range.fromBlock,
        range.toBlock,
      );

    await this.indexedBlockRepository.saveBatch(job, {
      range,
      transactions,
      transferEvents,
    });

    this.logger.log(
      `${job.type} ${range.fromBlock}~${range.toBlock}: ${transferEvents.length} transfer events`,
    );
  }
}
