import {
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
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
import { isVisitorMode, toOwnerHash } from "@/shared/visitor";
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
import { VisitorSyncService } from "../application/visitor-sync.service";
import { LatestBlock } from "../domain/model/block-header";
import { NewSyncJob, SyncJob } from "../domain/model/sync-job";
import {
  BLOCK_READER,
  BlockReader,
} from "../domain/protocol/block-reader.protocol";
import {
  ChainReaders,
  CreateChainReaders,
  VISITOR_CHAIN_READERS,
} from "../domain/protocol/chain-readers.protocol";
import {
  SYNC_JOB_REPOSITORY,
  SyncJobRepository,
} from "../domain/repository/sync-job.repository";
import {
  parseApiKey,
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
// 공개 서버에서 한 번에 읽을 수 있는 블록 수
const VISITOR_MAX_BLOCKS = 10_000n;
const VISITOR_MAX_BATCH_SIZE = 1_000;

type VisitorHeaders = {
  "x-infura-key"?: string | undefined;
  "x-visitor-id"?: string | undefined;
};
type Visitor = { ownerHash: string; readers: ChainReaders };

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
    @Inject(VisitorSyncService)
    private readonly visitorSync: VisitorSyncService,
    @Inject(VISITOR_CHAIN_READERS)
    private readonly createChainReaders: CreateChainReaders,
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
      needsApiKey: isVisitorMode(),
      rpcConnected: latestBlock !== null,
      latestBlock: latestBlock && Number(latestBlock.number),
      latestBlockTime: latestBlock && latestBlock.timestamp.toISOString(),
      transactionCount,
      transferCount,
    };
  }

  @Get("jobs")
  @ApiOperation({ summary: "작업 목록과 진행 상황 (최근 50개)" })
  @ApiOkResponse({ type: SyncJobListResponse })
  async getJobs(
    @Headers() headers: VisitorHeaders = {},
  ): Promise<SyncJobListResponse> {
    if (isVisitorMode()) await this.visitorSync.stopAbandoned();
    const jobs = await this.getSyncJobs.getRecent(
      isVisitorMode() ? toOwnerHash(headers["x-visitor-id"]) : undefined,
    );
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
    @Headers() headers: VisitorHeaders = {},
  ): Promise<SyncJobResponse> {
    const visitor = await this.findVisitor(headers);
    const walletAddress = parseWalletAddress(body?.targetWalletAddress);
    const startBlock = parseBlockNumber(body?.startBlock, "startBlock");
    const endBlock = parseBlockNumber(body?.endBlock, "endBlock");
    const batchSize = parsePositiveInteger(
      body?.batchSize ?? 100,
      "batchSize",
      visitor ? VISITOR_MAX_BATCH_SIZE : 10_000,
    );

    if (startBlock > endBlock) {
      rejectRequest(
        "startBlock",
        "startBlock must be less than or equal to endBlock",
      );
    }

    if (visitor && endBlock - startBlock >= VISITOR_MAX_BLOCKS) {
      rejectRequest(
        "startBlock",
        `Block range must be at most ${VISITOR_MAX_BLOCKS} blocks`,
      );
    }

    // 확정되지 않은 블록은 바뀔 수 있어서 새 블록 확인에서만 읽는다.
    const blockReader = visitor?.readers.blockReader ?? this.blockReader;
    const finalizedBlock = await blockReader.getFinalizedBlockNumber();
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
    }, visitor);
  }

  @Post("forwardfill")
  @HttpCode(202)
  @ApiOperation({ summary: "새 블록 확인 시작. 하던 지갑은 이어서 읽음" })
  @ApiAcceptedResponse({ type: SyncJobResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  async forwardfill(
    @Body() body: Partial<StartForwardfillRequest> | undefined,
    @Headers() headers: VisitorHeaders = {},
  ): Promise<SyncJobResponse> {
    const visitor = await this.findVisitor(headers);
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
      startBlock: await this.findNextBlock(lastProcessedBlock, visitor),
      endBlock: null,
      batchSize: null,
      pollingIntervalMs,
    }, visitor);
  }

  @Post("jobs/:id/run")
  @HttpCode(200)
  @ApiOperation({
    summary: "공개 서버에서 작업을 15초쯤 실행. 끝날 때까지 거듭 부름",
  })
  @ApiOkResponse({ type: SyncJobResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  async runJob(
    @Param("id") id: string,
    @Headers() headers: VisitorHeaders = {},
  ): Promise<SyncJobResponse> {
    const job = await this.findJob(id, headers);
    const visitor = await this.findVisitor(headers);
    // 내 컴퓨터에서 켠 서버는 작업을 알아서 실행한다.
    if (!visitor) return this.toResponse(job);

    return this.toResponse(await this.visitorSync.run(job, visitor.readers));
  }

  @Post("jobs/:id/stop")
  @HttpCode(202)
  @ApiOperation({ summary: "작업 중지. 읽던 묶음을 저장한 뒤 멈춤" })
  @ApiAcceptedResponse({ type: SyncJobResponse })
  @ApiNotFoundResponse({ type: ErrorResponse })
  @ApiConflictResponse({ type: ErrorResponse })
  async stopJob(
    @Param("id") id: string,
    @Headers() headers: VisitorHeaders = {},
  ): Promise<SyncJobResponse> {
    const job = await this.findJob(id, headers);
    const isStopped = isVisitorMode()
      ? await this.syncJobRepository.updateActive(job.id, "STOPPED")
      : this.syncJobRunner.stop(job.id);
    if (!isStopped) {
      throw new ConflictException({
        ok: false,
        code: "JOB_NOT_RUNNING",
        message: "Job is not running",
      });
    }

    return this.toResponse(job);
  }

  private async start(
    newJob: NewSyncJob,
    visitor: Visitor | null,
  ): Promise<SyncJobResponse> {
    const job = visitor
      ? await this.visitorSync.start(newJob, visitor.ownerHash)
      : await this.syncJobRunner.start(newJob);
    return this.toResponse(job);
  }

  // 공개 서버가 아니면 null이다.
  private async findVisitor(headers: VisitorHeaders): Promise<Visitor | null> {
    if (!isVisitorMode()) return null;

    const apiKey = parseApiKey(headers["x-infura-key"]);
    const ownerHash = toOwnerHash(headers["x-visitor-id"]);
    if (!ownerHash) rejectRequest("visitorId", "x-visitor-id must be a UUID");
    const readers = this.createChainReaders(apiKey);
    await readers.checkConnection();
    return { ownerHash, readers };
  }

  // 공개 서버에서는 다른 방문자의 작업을 없는 작업으로 본다.
  private async findJob(id: string, headers: VisitorHeaders): Promise<SyncJob> {
    if (!UUID.test(id)) rejectRequest("id", "id must be a job id");

    const job = await this.syncJobRepository.findById(id);
    const isMine =
      !isVisitorMode() ||
      (job?.ownerHash &&
        job.ownerHash === toOwnerHash(headers["x-visitor-id"]));
    if (!job || !isMine) {
      throw new NotFoundException({
        ok: false,
        code: "JOB_NOT_FOUND",
        message: "Job not found",
      });
    }
    return job;
  }

  private async findNextBlock(
    lastProcessedBlock: bigint | null,
    visitor: Visitor | null,
  ): Promise<bigint> {
    if (!visitor) {
      return lastProcessedBlock === null
        ? this.blockReader.getLatestBlockNumber()
        : lastProcessedBlock + 1n;
    }

    // 너무 오래 쉰 지갑은 최신 블록부터 다시 시작한다.
    const latestBlock = await visitor.readers.blockReader.getLatestBlockNumber();
    return lastProcessedBlock === null ||
      latestBlock - lastProcessedBlock > VISITOR_MAX_BLOCKS
      ? latestBlock
      : lastProcessedBlock + 1n;
  }

  private async toResponse(job: SyncJob): Promise<SyncJobResponse> {
    const [progress] = await this.getSyncJobs.withProgress([job]);
    return SyncJobResponse.from(progress!);
  }

  private async findLatestBlock(): Promise<LatestBlock | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), STATUS_RPC_TIMEOUT_MS);
    });

    try {
      return await Promise.race([
        this.blockReader.getLatestBlock(),
        timeout,
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
