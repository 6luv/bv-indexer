import { JobType } from "@/shared/types/job-type.enum";
import { SyncJob } from "@/sync/domain/model/sync-job";

export function createSyncJob(overrides: Partial<SyncJob> = {}): SyncJob {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    type: JobType.BACKFILL,
    status: "RUNNING",
    walletAddress: "0x" + "a".repeat(40),
    startBlock: 100n,
    endBlock: 159n,
    batchSize: 10,
    pollingIntervalMs: null,
    lastProcessedBlock: null,
    lastError: null,
    ownerHash: null,
    createdAt: new Date("2027-01-01T00:00:00Z"),
    updatedAt: new Date("2027-01-01T00:00:00Z"),
    ...overrides,
  };
}
