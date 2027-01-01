import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  isRejectedApiKey,
  redactSecrets,
  toPublicErrorMessage,
} from "@/shared/error/public-error";
import { JobType } from "@/shared/types/job-type.enum";
import { SaveTokenMetadataService } from "@/token/application/save-token-metadata.service";
import {
  TOKEN_REPOSITORY,
  TokenRepository,
} from "@/token/domain/repository/token.repository";
import {
  TRANSFER_EVENT_REPOSITORY,
  TransferEventRepository,
} from "@/transfer-indexing/domain/repository/transfer-event.repository";
import { Erc20TransferEventDecoder } from "@/transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";
import { NewSyncJob, SyncJob } from "../domain/model/sync-job";
import { ChainReaders } from "../domain/protocol/chain-readers.protocol";
import {
  INDEXED_BLOCK_REPOSITORY,
  IndexedBlockRepository,
} from "../domain/repository/indexed-block.repository";
import {
  SYNC_JOB_REPOSITORY,
  SyncJobRepository,
} from "../domain/repository/sync-job.repository";
import { runSyncJob } from "./run-sync-job";

// 요청 하나는 60초 안에 끝나야 한다. 읽던 묶음을 저장할 시간을 남긴다.
const STEP_TIME_MS = 15_000;
const TOKEN_TIME_MS = 8_000;
// 창을 닫은 방문자의 작업은 이만큼 지나면 중지로 바꾼다.
const ABANDONED_AFTER_MS = 5 * 60_000;
// 무료 DB의 용량을 넘지 않게 한다.
const MAX_STORED_TRANSFERS = 300_000;

// 공개 서버에서는 요청이 끝나면 서버도 멈춘다.
// 그래서 브라우저가 run을 거듭 부르고, 부를 때마다 조금씩 읽는다. 키는 저장하지 않는다.
@Injectable()
export class VisitorSyncService {
  private readonly logger = new Logger(VisitorSyncService.name);

  constructor(
    @Inject(SYNC_JOB_REPOSITORY)
    private readonly syncJobRepository: SyncJobRepository,
    @Inject(INDEXED_BLOCK_REPOSITORY)
    private readonly indexedBlockRepository: IndexedBlockRepository,
    @Inject(Erc20TransferEventDecoder)
    private readonly transferEventDecoder: Erc20TransferEventDecoder,
    @Inject(TOKEN_REPOSITORY)
    private readonly tokenRepository: TokenRepository,
    @Inject(TRANSFER_EVENT_REPOSITORY)
    private readonly transferEventRepository: TransferEventRepository,
  ) {}

  async start(newJob: NewSyncJob, ownerHash: string): Promise<SyncJob> {
    await this.stopAbandoned();
    await this.assertHasSpace();
    return this.syncJobRepository.create({ ...newJob, ownerHash });
  }

  async stopAbandoned(): Promise<void> {
    await this.syncJobRepository.stopOwnedBefore(
      new Date(Date.now() - ABANDONED_AFTER_MS),
    );
  }

  // 정해진 시간만큼 읽고 바뀐 작업을 돌려준다.
  async run(job: SyncJob, readers: ChainReaders): Promise<SyncJob> {
    await this.assertHasSpace();
    // 오래 멈춘 작업으로 보지 않도록 시작할 때 시간을 남긴다.
    if (!(await this.syncJobRepository.updateActive(job.id, job.status))) {
      throw new ConflictException({
        ok: false,
        code: "JOB_NOT_RUNNING",
        message: "Job is not running",
      });
    }

    const step = new AbortController();
    const timer = setTimeout(() => step.abort(), STEP_TIME_MS);
    try {
      await runSyncJob(
        job,
        {
          ...readers,
          syncJobRepository: this.syncJobRepository,
          indexedBlockRepository: this.indexedBlockRepository,
          transferEventDecoder: this.transferEventDecoder,
        },
        step.signal,
        async (progress) => {
          // 새 블록이 없으면 기다리지 않고 끝낸다. 다음 블록은 브라우저가 다시 물어본다.
          if (progress === "IDLE") step.abort();
        },
      );
      const isCompleted =
        job.type === JobType.BACKFILL && !step.signal.aborted;
      await this.syncJobRepository.updateActive(
        job.id,
        isCompleted ? "COMPLETED" : "RUNNING",
      );
    } catch (error) {
      if (isRejectedApiKey(error)) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error(`${job.type} ${job.id}: ${redactSecrets(detail)}`);
      await this.syncJobRepository.updateActive(
        job.id,
        "RETRYING",
        toPublicErrorMessage(error),
      );
    } finally {
      clearTimeout(timer);
    }

    await this.saveTokens(readers);
    return (await this.syncJobRepository.findById(job.id)) ?? job;
  }

  private async saveTokens({ tokenMetadataReader }: ChainReaders) {
    const service = new SaveTokenMetadataService(
      this.tokenRepository,
      tokenMetadataReader,
    );
    const timer = setTimeout(
      () => void service.onApplicationShutdown(),
      TOKEN_TIME_MS,
    );
    await service.saveMissing();
    clearTimeout(timer);
  }

  private async assertHasSpace(): Promise<void> {
    if ((await this.transferEventRepository.count()) < MAX_STORED_TRANSFERS) {
      return;
    }
    throw new ServiceUnavailableException({
      ok: false,
      code: "STORAGE_FULL",
      message: "Storage is full",
    });
  }
}
