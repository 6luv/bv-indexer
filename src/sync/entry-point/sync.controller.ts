import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Logger,
  OnModuleInit,
  Post,
} from "@nestjs/common";
import { JobType } from "@/shared/types/job-type.enum";
import { Erc20TransferEventDecoder } from "@/transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";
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
import {
  TRANSACTION_REPOSITORY,
  TransactionRepository,
} from "@/transfer-indexing/domain/repository/transaction.repository";
import {
  TRANSFER_EVENT_REPOSITORY,
  TransferEventRepository,
} from "@/transfer-indexing/domain/repository/transfer-event.repository";
import { BlockBatchProcessor } from "../application/block-batch-processor.service";
import { RunBackfillService } from "../application/run-backfill.service";
import { RunForwardfillService } from "../application/run-forwardfill.service";
import { SyncJob } from "../domain/model/sync-job";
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
  parseBlockNumber,
  parsePositiveInteger,
  parseWalletAddress,
} from "./sync-request.parser";

@Controller("api/indexer")
export class SyncController implements OnModuleInit {
  private readonly logger = new Logger(SyncController.name);

  private isForwardfillRunning = false;
  private isBackfillRunning = false;

  private activeForwardfillService: RunForwardfillService | null = null;
  private currentTargetWalletAddress: string | null = null;
  private lastErrorMessage: string | null = null;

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
    @Inject(TRANSACTION_REPOSITORY)
    private readonly transactionRepository: TransactionRepository,
    @Inject(TRANSFER_EVENT_REPOSITORY)
    private readonly transferEventRepository: TransferEventRepository,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.syncJobRepository.stopInterrupted();
  }

  @Get("status")
  async getStatus() {
    const backfillJob = await this.syncJobRepository.findLatest(
      JobType.BACKFILL,
    );
    const forwardfillJob = await this.syncJobRepository.findLatest(
      JobType.FORWARDFILL,
    );

    const latestBlock = await this.blockReader.getLatestBlockNumber();
    const savedTransactionCount = await this.transactionRepository.count();
    const savedTransferEventCount = await this.transferEventRepository.count();

    const toNumber = (value: bigint | null | undefined) =>
      value === null || value === undefined ? null : Number(value);

    return {
      targetWalletAddress: this.currentTargetWalletAddress,

      latestBlock: Number(latestBlock),

      backfill: {
        status: this.isBackfillRunning ? "RUNNING" : "IDLE",
        startBlock: toNumber(backfillJob?.startBlock),
        endBlock: toNumber(backfillJob?.endBlock),
        batchSize: backfillJob?.batchSize ?? null,
        lastProcessedBlock: toNumber(backfillJob?.lastProcessedBlock),
      },

      forwardfill: {
        status: this.isForwardfillRunning ? "RUNNING" : "IDLE",
        pollingIntervalMs: forwardfillJob?.pollingIntervalMs ?? null,
        lastProcessedBlock: toNumber(forwardfillJob?.lastProcessedBlock),
      },

      savedBlockCount: 0,
      savedTransactionCount,
      savedLogCount: 0,
      savedTransferEventCount,

      errorMessage: this.lastErrorMessage,
      updatedAt: new Date().toISOString(),
    };
  }

  @Post("backfill")
  async backfill(@Body() body: any) {
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const startBlock = parseBlockNumber(body.startBlock, "startBlock");
    const endBlock = parseBlockNumber(body.endBlock, "endBlock");
    const batchSize = parsePositiveInteger(body.batchSize, "batchSize");

    if (startBlock > endBlock) {
      throw new BadRequestException({
        ok: false,
        message: "startBlock must be less than or equal to endBlock",
      });
    }

    if (this.isBackfillRunning) {
      return { ok: false, message: "Backfill is already running" };
    }

    this.isBackfillRunning = true;
    let job: SyncJob;

    try {
      // 아직 만들어지지 않은 블록을 읽은 것으로 저장하지 않게 막는다.
      const latestBlock = await this.blockReader.getLatestBlockNumber();
      if (endBlock > latestBlock) {
        throw new BadRequestException({
          ok: false,
          message: `endBlock must be less than or equal to ${latestBlock}`,
        });
      }

      job = await this.syncJobRepository.create({
        type: JobType.BACKFILL,
        walletAddress,
        startBlock,
        endBlock,
        batchSize,
        pollingIntervalMs: null,
      });
    } catch (error) {
      this.isBackfillRunning = false;
      throw error;
    }

    this.currentTargetWalletAddress = walletAddress;
    this.lastErrorMessage = null;

    const runBackfillService = new RunBackfillService(
      this.indexedBlockRepository,
      this.createBlockBatchProcessor(walletAddress),
    );

    void runBackfillService
      .runBackfill(job)
      .then(() => this.syncJobRepository.finish(job.id, "COMPLETED"))
      .catch((error) => this.handleFailure(job, error))
      .finally(() => {
        this.isBackfillRunning = false;
      });

    return { ok: true, message: "Backfill started" };
  }

  @Post("forwardfill")
  async forwardfill(@Body() body: any) {
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const pollingIntervalMs = parsePositiveInteger(
      body.pollingIntervalMs ?? 3000,
      "pollingIntervalMs",
    );

    if (this.isForwardfillRunning) {
      return { ok: false, message: "Forwardfill is already running" };
    }

    this.isForwardfillRunning = true;
    let job: SyncJob;

    try {
      const lastProcessedBlock =
        await this.syncJobRepository.findLastProcessedBlock(
          JobType.FORWARDFILL,
          walletAddress,
        );

      job = await this.syncJobRepository.create({
        type: JobType.FORWARDFILL,
        walletAddress,
        startBlock:
          lastProcessedBlock === null
            ? await this.blockReader.getLatestBlockNumber()
            : lastProcessedBlock + 1n,
        endBlock: null,
        batchSize: null,
        pollingIntervalMs,
      });
    } catch (error) {
      this.isForwardfillRunning = false;
      throw error;
    }

    this.currentTargetWalletAddress = walletAddress;
    this.lastErrorMessage = null;

    const runForwardfillService = new RunForwardfillService(
      this.blockReader,
      pollingIntervalMs,
      this.createBlockBatchProcessor(walletAddress),
    );
    this.activeForwardfillService = runForwardfillService;

    void runForwardfillService
      .runForwardfill(job)
      .then(() => this.syncJobRepository.finish(job.id, "STOPPED"))
      .catch((error) => this.handleFailure(job, error))
      .finally(() => {
        this.isForwardfillRunning = false;
        this.activeForwardfillService = null;
      });

    return { ok: true, message: "Forwardfill started" };
  }

  @Post("forwardfill/stop")
  async stopForwardfill() {
    if (!this.isForwardfillRunning || !this.activeForwardfillService) {
      return { ok: false, message: "Forwardfill is not running" };
    }

    this.activeForwardfillService.stop();

    return { ok: true, message: "Forwardfill stop requested" };
  }

  private async handleFailure(job: SyncJob, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : "Unknown error";

    this.lastErrorMessage = message;
    this.logger.error(
      `${job.type} failed: ${message}`,
      error instanceof Error ? error.stack : undefined,
    );

    try {
      await this.syncJobRepository.finish(job.id, "FAILED", message);
    } catch (finishError) {
      this.logger.error(`Failed to update job ${job.id}`, finishError);
    }
  }

  private createBlockBatchProcessor(
    walletAddress: string,
  ): BlockBatchProcessor {
    const transferEventIndexerService = new TransferEventIndexerService(
      this.transferEventDecoder,
      this.transactionReader,
      walletAddress,
    );

    return new BlockBatchProcessor(
      new TransferEventService(
        this.logReader,
        transferEventIndexerService,
        walletAddress,
      ),
      this.indexedBlockRepository,
    );
  }
}
