import { Injectable } from "@nestjs/common";
import { findMissingRanges } from "../domain/model/block-range";
import { SyncJob } from "../domain/model/sync-job";
import { BlockReader } from "../domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "../domain/repository/indexed-block.repository";
import { BackfillDomainService } from "../domain/service/backfill.domain.service";
import {
  BlockBatchProcessor,
  ProgressHandler,
} from "./block-batch-processor.service";
import { ChainReorgService } from "./chain-reorg.service";

@Injectable()
export class RunBackfillService {
  private readonly backfillDomainService = new BackfillDomainService();

  constructor(
    private readonly indexedBlockRepository: IndexedBlockRepository,
    private readonly blockReader: BlockReader,
    private readonly chainReorgService: ChainReorgService,
    private readonly blockBatchProcessor: BlockBatchProcessor,
  ) {}

  // 요청한 범위에서 이 지갑이 아직 읽지 않은 구간만 읽는다.
  async run(
    job: SyncJob,
    signal: AbortSignal,
    onProgress: ProgressHandler,
  ): Promise<void> {
    const { walletAddress, startBlock, endBlock, batchSize } = job;

    if (endBlock === null || batchSize === null) {
      throw new Error("Backfill job requires endBlock and batchSize");
    }

    // 바뀐 블록의 구간을 이미 읽은 것으로 보지 않도록 먼저 되돌린다.
    await this.chainReorgService.rollbackIfReorged(
      await this.blockReader.getLatestBlockNumber(),
    );

    const missingRanges = findMissingRanges(
      { fromBlock: startBlock, toBlock: endBlock },
      await this.indexedBlockRepository.findRanges(walletAddress),
    );
    const batches = missingRanges.flatMap(({ fromBlock, toBlock }) =>
      this.backfillDomainService.createBatches(fromBlock, toBlock, batchSize),
    );

    await this.blockBatchProcessor.processAll(job, batches, {
      signal,
      onProgress,
    });
  }
}
