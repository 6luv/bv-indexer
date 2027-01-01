import { Inject, Injectable } from "@nestjs/common";
import { JobType } from "@/shared/types/job-type.enum";
import { calculateProgress } from "../domain/model/backfill-progress";
import { BlockRange } from "../domain/model/block-range";
import { SyncJob } from "../domain/model/sync-job";
import {
  INDEXED_BLOCK_REPOSITORY,
  IndexedBlockRepository,
} from "../domain/repository/indexed-block.repository";
import {
  SYNC_JOB_REPOSITORY,
  SyncJobRepository,
} from "../domain/repository/sync-job.repository";

const JOB_LIMIT = 50;

// 새 블록 확인은 끝이 없어서 진행률이 null이다.
export type SyncJobProgress = { job: SyncJob; progressPercent: number | null };

@Injectable()
export class GetSyncJobsService {
  constructor(
    @Inject(SYNC_JOB_REPOSITORY)
    private readonly syncJobRepository: SyncJobRepository,
    @Inject(INDEXED_BLOCK_REPOSITORY)
    private readonly indexedBlockRepository: IndexedBlockRepository,
  ) {}

  async getRecent(ownerHash?: string | null): Promise<SyncJobProgress[]> {
    return this.withProgress(
      await this.syncJobRepository.findRecent(JOB_LIMIT, ownerHash),
    );
  }

  async withProgress(jobs: SyncJob[]): Promise<SyncJobProgress[]> {
    const wallets = [
      ...new Set(
        jobs
          .filter(({ type }) => type === JobType.BACKFILL)
          .map(({ walletAddress }) => walletAddress),
      ),
    ];
    const rangesByWallet = new Map<string, BlockRange[]>(
      await Promise.all(
        wallets.map(
          async (wallet) =>
            [
              wallet,
              await this.indexedBlockRepository.findRanges(wallet),
            ] as const,
        ),
      ),
    );

    return jobs.map((job) => ({
      job,
      progressPercent:
        job.type === JobType.BACKFILL && job.endBlock !== null
          ? calculateProgress(
              { fromBlock: job.startBlock, toBlock: job.endBlock },
              rangesByWallet.get(job.walletAddress) ?? [],
            )
          : null,
    }));
  }
}
