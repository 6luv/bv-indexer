import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
} from "@nestjs/common";
import { JobType } from "@/shared/types/job-type.enum";
import {
  TRANSACTION_REPOSITORY,
  TransactionRepository,
} from "@/transfer-indexing/domain/repository/transaction.repository";
import {
  TRANSFER_EVENT_REPOSITORY,
  TransferEventRepository,
} from "@/transfer-indexing/domain/repository/transfer-event.repository";
import { SyncJobRunner } from "../application/sync-job-runner.service";
import {
  BLOCK_READER,
  BlockReader,
} from "../domain/protocol/block-reader.protocol";
import {
  SYNC_JOB_REPOSITORY,
  SyncJobRepository,
} from "../domain/repository/sync-job.repository";
import {
  parseBlockNumber,
  parsePositiveInteger,
  parseWalletAddress,
  rejectRequest,
} from "./sync-request.parser";

const toNumber = (value: bigint | null | undefined) =>
  value === null || value === undefined ? null : Number(value);

@Controller("api/indexer")
export class SyncController {
  constructor(
    @Inject(SyncJobRunner)
    private readonly syncJobRunner: SyncJobRunner,
    @Inject(SYNC_JOB_REPOSITORY)
    private readonly syncJobRepository: SyncJobRepository,
    @Inject(BLOCK_READER)
    private readonly blockReader: BlockReader,
    @Inject(TRANSACTION_REPOSITORY)
    private readonly transactionRepository: TransactionRepository,
    @Inject(TRANSFER_EVENT_REPOSITORY)
    private readonly transferEventRepository: TransferEventRepository,
  ) {}

  @Get("status")
  async getStatus() {
    const [
      latestBlock,
      backfillJob,
      forwardfillJob,
      savedTransactionCount,
      savedTransferEventCount,
    ] = await Promise.all([
      // RPC가 끊겨도 저장된 진행 상황은 볼 수 있어야 한다.
      this.blockReader.getLatestBlockNumber().catch(() => null),
      this.syncJobRepository.findLatest(JobType.BACKFILL),
      this.syncJobRepository.findLatest(JobType.FORWARDFILL),
      this.transactionRepository.count(),
      this.transferEventRepository.count(),
    ]);

    return {
      targetWalletAddress:
        (forwardfillJob ?? backfillJob)?.walletAddress ?? null,

      latestBlock: toNumber(latestBlock),

      backfill: {
        status: backfillJob?.status ?? "IDLE",
        startBlock: toNumber(backfillJob?.startBlock),
        endBlock: toNumber(backfillJob?.endBlock),
        batchSize: backfillJob?.batchSize ?? null,
        lastProcessedBlock: toNumber(backfillJob?.lastProcessedBlock),
      },

      forwardfill: {
        status: forwardfillJob?.status ?? "IDLE",
        pollingIntervalMs: forwardfillJob?.pollingIntervalMs ?? null,
        lastProcessedBlock: toNumber(forwardfillJob?.lastProcessedBlock),
      },

      savedBlockCount: 0,
      savedTransactionCount,
      savedLogCount: 0,
      savedTransferEventCount,

      errorMessage: forwardfillJob?.lastError ?? backfillJob?.lastError ?? null,
      updatedAt: new Date().toISOString(),
    };
  }

  @Post("backfill")
  @HttpCode(202)
  async backfill(@Body() body: any) {
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const startBlock = parseBlockNumber(body.startBlock, "startBlock");
    const endBlock = parseBlockNumber(body.endBlock, "endBlock");
    const batchSize = parsePositiveInteger(body.batchSize, "batchSize");

    if (startBlock > endBlock) {
      rejectRequest(
        "startBlock",
        "startBlock must be less than or equal to endBlock",
      );
    }

    // 확정되지 않은 블록은 바뀔 수 있어서 새 블록 확인에서만 읽는다.
    const finalizedBlock = await this.blockReader.getFinalizedBlockNumber();
    if (endBlock > finalizedBlock) {
      rejectRequest(
        "endBlock",
        `endBlock must be less than or equal to the finalized block ${finalizedBlock}`,
      );
    }

    await this.syncJobRunner.start({
      type: JobType.BACKFILL,
      walletAddress,
      startBlock,
      endBlock,
      batchSize,
      pollingIntervalMs: null,
    });

    return { ok: true, message: "Backfill started" };
  }

  @Post("forwardfill")
  @HttpCode(202)
  async forwardfill(@Body() body: any) {
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const pollingIntervalMs = parsePositiveInteger(
      body.pollingIntervalMs ?? 3000,
      "pollingIntervalMs",
      3_600_000,
    );

    const lastProcessedBlock =
      await this.syncJobRepository.findLastProcessedBlock(
        JobType.FORWARDFILL,
        walletAddress,
      );

    await this.syncJobRunner.start({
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

    return { ok: true, message: "Forwardfill started" };
  }

  // 지갑 주소를 넣으면 그 지갑만, 넣지 않으면 모두 중지한다.
  @Post("forwardfill/stop")
  @HttpCode(202)
  async stopForwardfill(@Body() body: any) {
    const stoppedCount = this.syncJobRunner.stop({
      type: JobType.FORWARDFILL,
      ...(body?.targetWalletAddress === undefined
        ? {}
        : { walletAddress: parseWalletAddress(body.targetWalletAddress) }),
    });

    if (stoppedCount === 0) {
      throw new NotFoundException({
        ok: false,
        code: "JOB_NOT_FOUND",
        message: "Forwardfill is not running",
      });
    }

    return { ok: true, message: "Forwardfill stop requested" };
  }
}
