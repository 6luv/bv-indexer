import { JobType } from "@/shared/types/job-type.enum";

export type ActiveJobStatus = "RUNNING" | "RETRYING";
export type FinishedJobStatus = "COMPLETED" | "STOPPED" | "FAILED";

export type SyncJob = {
  id: string;
  type: JobType;
  status: ActiveJobStatus | FinishedJobStatus;
  walletAddress: string;
  startBlock: bigint;
  endBlock: bigint | null;
  batchSize: number | null;
  pollingIntervalMs: number | null;
  lastProcessedBlock: bigint | null;
  lastError: string | null;
  // 공개 서버에서 작업을 시작한 방문자. 내 컴퓨터에서 켠 서버는 null이다.
  ownerHash: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewSyncJob = Omit<
  SyncJob,
  | "id"
  | "status"
  | "lastProcessedBlock"
  | "lastError"
  | "ownerHash"
  | "createdAt"
  | "updatedAt"
> & { ownerHash?: string | null };

// 같은 지갑의 같은 작업이 이미 실행 중일 때
export class JobAlreadyRunningError extends Error {
  constructor() {
    super("Job is already running");
  }
}
