import { Injectable } from "@nestjs/common";
import { findMissingRanges } from "../domain/model/block-range";
import { SyncJob } from "../domain/model/sync-job";
import { IndexedBlockRepository } from "../domain/repository/indexed-block.repository";
import { BackfillDomainService } from "../domain/service/backfill.domain.service";
import { BlockBatchProcessor } from "./block-batch-processor.service";

@Injectable()
export class RunBackfillService {
  private readonly backfillDomainService = new BackfillDomainService();

  constructor(
    private readonly indexedBlockRepository: IndexedBlockRepository,
    private readonly blockBatchProcessor: BlockBatchProcessor,
  ) {}

  // 요청한 범위에서 이 지갑이 아직 읽지 않은 구간만 읽는다.
  async runBackfill(job: SyncJob): Promise<void> {
    const { walletAddress, startBlock, endBlock, batchSize } = job;

    if (endBlock === null || batchSize === null) {
      throw new Error("Backfill job requires endBlock and batchSize");
    }

    const missingRanges = findMissingRanges(
      { fromBlock: startBlock, toBlock: endBlock },
      await this.indexedBlockRepository.findRanges(walletAddress),
    );
    const batches = missingRanges.flatMap(({ fromBlock, toBlock }) =>
      this.backfillDomainService.createBatches(fromBlock, toBlock, batchSize),
    );

    await this.blockBatchProcessor.processAll(job, batches);
  }
}
