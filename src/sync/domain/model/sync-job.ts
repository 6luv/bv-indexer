import { JobType } from "@/shared/types/job-type.enum";

export type SyncJob = {
  id: string;
  type: JobType;
  walletAddress: string;
  startBlock: bigint;
  endBlock: bigint | null;
  batchSize: number | null;
  pollingIntervalMs: number | null;
  lastProcessedBlock: bigint | null;
};

export type NewSyncJob = Omit<SyncJob, "id" | "lastProcessedBlock">;

export type FinishedJobStatus = "COMPLETED" | "STOPPED" | "FAILED";
