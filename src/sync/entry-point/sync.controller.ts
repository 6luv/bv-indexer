import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { ErrorResponse } from "@/shared/error/error.response";
import { JobType } from "@/shared/types/job-type.enum";
import {
  TRANSACTION_REPOSITORY,
  TransactionRepository,
} from "@/transfer-indexing/domain/repository/transaction.repository";
import {
  TRANSFER_EVENT_REPOSITORY,
  TransferEventRepository,
} from "@/transfer-indexing/domain/repository/transfer-event.repository";
import { GetSyncJobsService } from "../application/get-sync-jobs.service";
import { SyncJobRunner } from "../application/sync-job-runner.service";
import { NewSyncJob, SyncJob } from "../domain/model/sync-job";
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
import { StartBackfillRequest, StartForwardfillRequest } from "./sync.request";
import {
  IndexerStatusResponse,
  SyncJobListResponse,
  SyncJobResponse,
} from "./sync.response";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// RPC가 응답하지 않아도 상태는 바로 보여 준다.
const STATUS_RPC_TIMEOUT_MS = 3000;

@ApiTags("수집")
@Controller("api/indexer")
export class SyncController {
  constructor(
    @Inject(SyncJobRunner)
    private readonly syncJobRunner: SyncJobRunner,
    @Inject(GetSyncJobsService)
    private readonly getSyncJobs: GetSyncJobsService,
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
  @ApiOperation({ summary: "RPC 연결, 최신 블록, 저장된 개수" })
  @ApiOkResponse({ type: IndexerStatusResponse })
  async getStatus(): Promise<IndexerStatusResponse> {
    const [latestBlock, transactionCount, transferCount] = await Promise.all([
      this.findLatestBlock(),
      this.transactionRepository.count(),
      this.transferEventRepository.count(),
    ]);

    return {
      rpcConnected: latestBlock !== null,
      latestBlock,
      transactionCount,
      transferCount,
    };
  }

  @Get("jobs")
  @ApiOperation({ summary: "작업 목록과 진행 상황 (최근 50개)" })
  @ApiOkResponse({ type: SyncJobListResponse })
  async getJobs(): Promise<SyncJobListResponse> {
    const jobs = await this.getSyncJobs.getRecent();
    return { items: jobs.map(SyncJobResponse.from) };
  }

  @Post("backfill")
  @HttpCode(202)
  @ApiOperation({ summary: "과거 수집 시작. 이미 읽은 블록은 건너뜀" })
  @ApiAcceptedResponse({ type: SyncJobResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  async backfill(
    @Body() body: Partial<StartBackfillRequest> | undefined,
  ): Promise<SyncJobResponse> {
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const startBlock = parseBlockNumber(body?.startBlock, "startBlock");
    const endBlock = parseBlockNumber(body?.endBlock, "endBlock");
    const batchSize = parsePositiveInteger(
      body?.batchSize ?? 100,
      "batchSize",
      10_000,
    );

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

    return this.start({
      type: JobType.BACKFILL,
      walletAddress,
      startBlock,
      endBlock,
      batchSize,
      pollingIntervalMs: null,
    });
  }

  @Post("forwardfill")
  @HttpCode(202)
  @ApiOperation({ summary: "새 블록 확인 시작. 하던 지갑은 이어서 읽음" })
  @ApiAcceptedResponse({ type: SyncJobResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  async forwardfill(
    @Body() body: Partial<StartForwardfillRequest> | undefined,
  ): Promise<SyncJobResponse> {
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const pollingIntervalMs = parsePositiveInteger(
      body?.pollingIntervalMs ?? 3000,
      "pollingIntervalMs",
      3_600_000,
    );

    const lastProcessedBlock =
      await this.syncJobRepository.findLastProcessedBlock(
        JobType.FORWARDFILL,
        walletAddress,
      );

    return this.start({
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
  }

  @Post("jobs/:id/stop")
  @HttpCode(202)
  @ApiOperation({ summary: "작업 중지. 읽던 묶음을 저장한 뒤 멈춤" })
  @ApiAcceptedResponse({ type: SyncJobResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  async stopJob(@Param("id") id: string): Promise<SyncJobResponse> {
    if (!UUID.test(id)) rejectRequest("id", "id must be a job id");

    const job = await this.syncJobRepository.findById(id);
    if (!job) {
      throw new NotFoundException({
        ok: false,
        code: "JOB_NOT_FOUND",
        message: "Job not found",
      });
    }
    if (!this.syncJobRunner.stop(job.id)) {
      throw new ConflictException({
        ok: false,
        code: "JOB_NOT_RUNNING",
        message: "Job is not running",
      });
    }

    return this.toResponse(job);
  }

  private async start(newJob: NewSyncJob): Promise<SyncJobResponse> {
    return this.toResponse(await this.syncJobRunner.start(newJob));
  }

  private async toResponse(job: SyncJob): Promise<SyncJobResponse> {
    const [progress] = await this.getSyncJobs.withProgress([job]);
    return SyncJobResponse.from(progress!);
  }

  private async findLatestBlock(): Promise<number | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), STATUS_RPC_TIMEOUT_MS);
    });

    try {
      return await Promise.race([
        this.blockReader.getLatestBlockNumber().then(Number),
        timeout,
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
