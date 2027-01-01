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
  // 실행 중일 때만 바꾼다. 이미 끝난 작업이면 false를 돌려준다.
  updateActive(
    id: string,
    status: SyncJob["status"],
    lastError?: string,
  ): Promise<boolean>;
  // 방문자가 시작했고 이 시각부터 바뀌지 않은 작업을 중지로 바꾼다.
  stopOwnedBefore(time: Date): Promise<void>;
  findById(id: string): Promise<SyncJob | null>;
  // RUNNING, RETRYING인 작업. 서버를 다시 켰을 때 이어 가는 데 쓴다.
  findActive(): Promise<SyncJob[]>;
  // 실행 중인 작업을 먼저, 그다음 최근에 만든 순서로 돌려준다.
  // ownerHash를 넘기면 그 방문자가 시작한 작업만 돌려준다. null이면 아무것도 돌려주지 않는다.
  findRecent(limit: number, ownerHash?: string | null): Promise<SyncJob[]>;
  findLastProcessedBlock(
    type: JobType,
    walletAddress: string,
  ): Promise<bigint | null>;
}
