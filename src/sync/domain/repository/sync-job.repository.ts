import { JobType } from "@/shared/types/job-type.enum";
import { FinishedJobStatus, NewSyncJob, SyncJob } from "../model/sync-job";

export const SYNC_JOB_REPOSITORY = Symbol("SYNC_JOB_REPOSITORY");

export interface SyncJobRepository {
  create(job: NewSyncJob): Promise<SyncJob>;
  finish(
    id: string,
    status: FinishedJobStatus,
    lastError?: string,
  ): Promise<void>;
  findLatest(type: JobType): Promise<SyncJob | null>;
  findLastProcessedBlock(
    type: JobType,
    walletAddress: string,
  ): Promise<bigint | null>;
  // 서버가 갑자기 꺼져 실행 중으로 남은 작업을 중지 상태로 바꾼다.
  stopInterrupted(): Promise<void>;
}
