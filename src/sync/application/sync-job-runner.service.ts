import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from "@nestjs/common";
import { abortableSleep } from "@/shared/abortable-sleep";
import { redactSecrets, toPublicErrorMessage } from "@/shared/error/public-error";
import { JobType } from "@/shared/types/job-type.enum";
import { SaveTokenMetadataService } from "@/token/application/save-token-metadata.service";
import { TransferEventIndexerService } from "@/transfer-indexing/application/transfer-event-indexer.service";
import { TransferEventService } from "@/transfer-indexing/application/transfer-event.service";
import {
  LOG_READER,
  LogReader,
} from "@/transfer-indexing/domain/protocol/log-reader.protocol";
import {
  TRANSACTION_READER,
  TransactionReader,
} from "@/transfer-indexing/domain/protocol/transaction-reader.protocol";
import { Erc20TransferEventDecoder } from "@/transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";
import {
  FinishedJobStatus,
  NewSyncJob,
  SyncJob,
} from "../domain/model/sync-job";
import {
  BLOCK_READER,
  BlockReader,
} from "../domain/protocol/block-reader.protocol";
import {
  INDEXED_BLOCK_REPOSITORY,
  IndexedBlockRepository,
} from "../domain/repository/indexed-block.repository";
import {
  SYNC_JOB_REPOSITORY,
  SyncJobRepository,
} from "../domain/repository/sync-job.repository";
import {
  BlockBatchProcessor,
  ProgressHandler,
} from "./block-batch-processor.service";
import { ChainReorgService } from "./chain-reorg.service";
import { RETRY_POLICY, RetryPolicy } from "./retry-policy";
import { RunBackfillService } from "./run-backfill.service";
import { RunForwardfillService } from "./run-forwardfill.service";

type RunningJob = {
  job: SyncJob;
  controller: AbortController;
  // 서버 종료와 구분한다. 사용자가 중지한 작업만 STOPPED로 끝낸다.
  stopRequested: boolean;
  done: Promise<void>;
};

// 작업을 백그라운드에서 실행하고, 실패하면 기다렸다가 이어서 실행한다.
@Injectable()
export class SyncJobRunner
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SyncJobRunner.name);
  private readonly runningJobs = new Map<string, RunningJob>();
  private readonly shutdown = new AbortController();

  constructor(
    @Inject(SYNC_JOB_REPOSITORY)
    private readonly syncJobRepository: SyncJobRepository,
    @Inject(INDEXED_BLOCK_REPOSITORY)
    private readonly indexedBlockRepository: IndexedBlockRepository,
    @Inject(BLOCK_READER)
    private readonly blockReader: BlockReader,
    @Inject(LOG_READER)
    private readonly logReader: LogReader,
    @Inject(TRANSACTION_READER)
    private readonly transactionReader: TransactionReader,
    @Inject(Erc20TransferEventDecoder)
    private readonly transferEventDecoder: Erc20TransferEventDecoder,
    @Inject(RETRY_POLICY)
    private readonly retryPolicy: RetryPolicy,
    @Inject(SaveTokenMetadataService)
    private readonly saveTokenMetadata: SaveTokenMetadataService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.resumeAll();
    // 지난번에 읽지 못한 토큰 정보를 채운다.
    void this.saveTokenMetadata.saveMissing();
  }

  // 작업 상태는 그대로 둔다. 서버를 다시 켜면 이어서 실행한다.
  async onApplicationShutdown(): Promise<void> {
    this.shutdown.abort();

    const runningJobs = [...this.runningJobs.values()];
    runningJobs.forEach(({ controller }) => controller.abort());
    await Promise.all(runningJobs.map(({ done }) => done));
  }

  async start(newJob: NewSyncJob): Promise<SyncJob> {
    if (this.shutdown.signal.aborted) {
      throw new Error("Server is shutting down");
    }

    const job = await this.syncJobRepository.create(newJob);
    this.launch(job);
    return job;
  }

  async resumeAll(): Promise<void> {
    const jobs = await this.syncJobRepository.findActive();
    jobs.forEach((job) => this.launch(job));
  }

  // 중지를 요청한다. 실행 중인 작업이 아니면 false를 돌려준다.
  stop(jobId: string): boolean {
    const runningJob = this.runningJobs.get(jobId);
    if (!runningJob) return false;

    runningJob.stopRequested = true;
    runningJob.controller.abort();
    return true;
  }

  private launch(job: SyncJob): void {
    if (this.shutdown.signal.aborted || this.runningJobs.has(job.id)) return;

    const runningJob: RunningJob = {
      job,
      controller: new AbortController(),
      stopRequested: false,
      done: Promise.resolve(),
    };
    this.runningJobs.set(job.id, runningJob);
    runningJob.done = this.runUntilFinished(runningJob)
      .catch((error) => this.logError(job, "stopped unexpectedly", error))
      .finally(() => this.runningJobs.delete(job.id));
  }

  private async runUntilFinished(runningJob: RunningJob): Promise<void> {
    const { job, controller } = runningJob;
    const { signal } = controller;
    let isRetrying = job.status === "RETRYING";
    let attempts = 0;

    const onProgress: ProgressHandler = async (progress) => {
      attempts = 0;
      // 토큰 정보는 인덱싱이 기다리지 않게 따로 저장한다.
      if (progress === "SAVED") void this.saveTokenMetadata.saveMissing();
      if (isRetrying && (await this.tryUpdateStatus(job, "RUNNING"))) {
        isRetrying = false;
      }
    };

    while (!signal.aborted) {
      try {
        await this.runOnce(job, signal, onProgress);
        if (!signal.aborted) return await this.finish(job, "COMPLETED");
      } catch (error) {
        this.logError(job, "failed", error);
        if (signal.aborted) break;

        attempts += 1;
        const message = toPublicErrorMessage(error);

        if (
          job.type === JobType.BACKFILL &&
          attempts >= this.retryPolicy.maxBackfillAttempts
        ) {
          return await this.finish(job, "FAILED", message);
        }

        isRetrying = true;
        await this.tryUpdateStatus(job, "RETRYING", message);
        await abortableSleep(this.retryDelay(attempts), signal);
      }
    }

    if (runningJob.stopRequested) await this.finish(job, "STOPPED");
  }

  private runOnce(
    job: SyncJob,
    signal: AbortSignal,
    onProgress: ProgressHandler,
  ): Promise<void> {
    const processor = new BlockBatchProcessor(
      new TransferEventService(
        this.logReader,
        new TransferEventIndexerService(
          this.transferEventDecoder,
          this.transactionReader,
          job.walletAddress,
        ),
        job.walletAddress,
      ),
      this.indexedBlockRepository,
    );
    const chainReorgService = new ChainReorgService(
      this.blockReader,
      this.indexedBlockRepository,
    );

    const service =
      job.type === JobType.BACKFILL
        ? new RunBackfillService(
            this.indexedBlockRepository,
            this.blockReader,
            chainReorgService,
            processor,
          )
        : new RunForwardfillService(
            this.blockReader,
            this.syncJobRepository,
            chainReorgService,
            processor,
          );

    return service.run(job, signal, onProgress);
  }

  // 마지막 상태를 못 쓰면 DB에는 실행 중으로 남으므로 서버를 끄기 전까지 계속 시도한다.
  private async finish(
    job: SyncJob,
    status: FinishedJobStatus,
    lastError?: string,
  ): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      if (await this.tryUpdateStatus(job, status, lastError)) return;

      await abortableSleep(this.retryDelay(attempt), this.shutdown.signal);
      if (this.shutdown.signal.aborted) return;
    }
  }

  private async tryUpdateStatus(
    job: SyncJob,
    status: SyncJob["status"],
    lastError?: string,
  ): Promise<boolean> {
    try {
      await this.syncJobRepository.updateStatus(job.id, status, lastError);
      return true;
    } catch (error) {
      this.logError(job, `could not be marked as ${status}`, error);
      return false;
    }
  }

  private retryDelay(attempts: number): number {
    const { baseDelayMs, maxDelayMs } = this.retryPolicy;
    return Math.min(maxDelayMs, baseDelayMs * 2 ** (attempts - 1));
  }

  private logError(job: SyncJob, message: string, error: unknown): void {
    const detail =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    this.logger.error(
      `${job.type} ${job.id} ${message}: ${redactSecrets(detail)}`,
    );
  }
}
