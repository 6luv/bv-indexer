import { Injectable } from "@nestjs/common";
import { SyncJob as SyncJobRow } from "@/generated/prisma";
import { prisma } from "@/shared/database/prisma-client";
import { JobType } from "@/shared/types/job-type.enum";
import {
  FinishedJobStatus,
  NewSyncJob,
  SyncJob,
} from "@/sync/domain/model/sync-job";
import { SyncJobRepository } from "@/sync/domain/repository/sync-job.repository";

function toSyncJob(row: SyncJobRow): SyncJob {
  return {
    id: row.id,
    type: row.type as JobType,
    walletAddress: row.walletAddress,
    startBlock: row.startBlock,
    endBlock: row.endBlock,
    batchSize: row.batchSize,
    pollingIntervalMs: row.pollingIntervalMs,
    lastProcessedBlock: row.lastProcessedBlock,
  };
}

@Injectable()
export class PostgresSyncJobRepository implements SyncJobRepository {
  async create(job: NewSyncJob): Promise<SyncJob> {
    const row = await prisma.syncJob.create({
      data: { ...job, status: "RUNNING" },
    });
    return toSyncJob(row);
  }

  async finish(
    id: string,
    status: FinishedJobStatus,
    lastError?: string,
  ): Promise<void> {
    await prisma.syncJob.update({
      where: { id },
      data: { status, lastError: lastError ?? null },
    });
  }

  async findLatest(type: JobType): Promise<SyncJob | null> {
    const row = await prisma.syncJob.findFirst({
      where: { type },
      orderBy: { createdAt: "desc" },
    });
    return row ? toSyncJob(row) : null;
  }

  async findLastProcessedBlock(
    type: JobType,
    walletAddress: string,
  ): Promise<bigint | null> {
    const result = await prisma.syncJob.aggregate({
      where: { type, walletAddress },
      _max: { lastProcessedBlock: true },
    });
    return result._max.lastProcessedBlock;
  }

  async stopInterrupted(): Promise<void> {
    await prisma.syncJob.updateMany({
      where: { status: { in: ["RUNNING", "RETRYING"] } },
      data: { status: "STOPPED", lastError: "Server restarted" },
    });
  }
}
