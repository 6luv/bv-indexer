import { JobType } from "@/shared/types/job-type.enum";
import { TransferEventIndexerService } from "@/transfer-indexing/application/transfer-event-indexer.service";
import { TransferEventService } from "@/transfer-indexing/application/transfer-event.service";
import { Erc20TransferEventDecoder } from "@/transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";
import { SyncJob } from "../domain/model/sync-job";
import { ChainReaders } from "../domain/protocol/chain-readers.protocol";
import { IndexedBlockRepository } from "../domain/repository/indexed-block.repository";
import { SyncJobRepository } from "../domain/repository/sync-job.repository";
import {
  BlockBatchProcessor,
  ProgressHandler,
} from "./block-batch-processor.service";
import { ChainReorgService } from "./chain-reorg.service";
import { RunBackfillService } from "./run-backfill.service";
import { RunForwardfillService } from "./run-forwardfill.service";

type Dependencies = Pick<
  ChainReaders,
  "blockReader" | "logReader" | "transactionReader"
> & {
  syncJobRepository: SyncJobRepository;
  indexedBlockRepository: IndexedBlockRepository;
  transferEventDecoder: Erc20TransferEventDecoder;
};

// 작업 종류에 맞게 한 번 실행한다. 끝났거나 signal이 중단되면 돌아온다.
export function runSyncJob(
  job: SyncJob,
  {
    blockReader,
    logReader,
    transactionReader,
    syncJobRepository,
    indexedBlockRepository,
    transferEventDecoder,
  }: Dependencies,
  signal: AbortSignal,
  onProgress: ProgressHandler,
): Promise<void> {
  const processor = new BlockBatchProcessor(
    new TransferEventService(
      logReader,
      new TransferEventIndexerService(
        transferEventDecoder,
        transactionReader,
        job.walletAddress,
      ),
      job.walletAddress,
    ),
    indexedBlockRepository,
  );
  const chainReorgService = new ChainReorgService(
    blockReader,
    indexedBlockRepository,
  );

  const service =
    job.type === JobType.BACKFILL
      ? new RunBackfillService(
          indexedBlockRepository,
          blockReader,
          chainReorgService,
          processor,
        )
      : new RunForwardfillService(
          blockReader,
          syncJobRepository,
          chainReorgService,
          processor,
        );

  return service.run(job, signal, onProgress);
}
