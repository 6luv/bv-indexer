import { JobType } from "@/shared/types/job-type.enum";
import {
  ActiveJobStatus,
  FinishedJobStatus,
  NewSyncJob,
  SyncJob,
} from "../model/sync-job";

export const SYNC_JOB_REPOSITORY = Symbol("SYNC_JOB_REPOSITORY");

export interface SyncJobRepository {
  // 같은 지갑의 같은 작업이 실행 중이면 JobAlreadyRunningError가 발생한다.
  create(job: NewSyncJob): Promise<SyncJob>;
  // lastError를 넘기지 않으면 이전 오류를 지운다.
  updateStatus(
    id: string,
    status: ActiveJobStatus | FinishedJobStatus,
    lastError?: string,
  ): Promise<void>;
  findById(id: string): Promise<SyncJob | null>;
  // RUNNING, RETRYING인 작업. 서버를 다시 켰을 때 이어 가는 데 쓴다.
  findActive(): Promise<SyncJob[]>;
  // 실행 중인 작업을 먼저, 그다음 최근에 만든 순서로 돌려준다.
  findRecent(limit: number): Promise<SyncJob[]>;
  findLastProcessedBlock(
    type: JobType,
    walletAddress: string,
  ): Promise<bigint | null>;
}
