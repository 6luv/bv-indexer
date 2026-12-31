import { Injectable } from "@nestjs/common";
import { Prisma, SyncJob as SyncJobRow } from "@/generated/prisma";
import { prisma } from "@/shared/database/prisma-client";
import { JobType } from "@/shared/types/job-type.enum";
import {
  ActiveJobStatus,
  FinishedJobStatus,
  JobAlreadyRunningError,
  NewSyncJob,
  SyncJob,
} from "@/sync/domain/model/sync-job";
import { SyncJobRepository } from "@/sync/domain/repository/sync-job.repository";

function toSyncJob(row: SyncJobRow): SyncJob {
  return {
    id: row.id,
    type: row.type as JobType,
    status: row.status,
    walletAddress: row.walletAddress,
    startBlock: row.startBlock,
    endBlock: row.endBlock,
    batchSize: row.batchSize,
    pollingIntervalMs: row.pollingIntervalMs,
    lastProcessedBlock: row.lastProcessedBlock,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class PostgresSyncJobRepository implements SyncJobRepository {
  async create(job: NewSyncJob): Promise<SyncJob> {
    try {
      const row = await prisma.syncJob.create({
        data: { ...job, status: "RUNNING" },
      });
      return toSyncJob(row);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new JobAlreadyRunningError();
      }
      throw error;
    }
  }

  async updateStatus(
    id: string,
    status: ActiveJobStatus | FinishedJobStatus,
    lastError?: string,
  ): Promise<void> {
    await prisma.syncJob.update({
      where: { id },
      data: { status, lastError: lastError ?? null },
    });
  }

  async findById(id: string): Promise<SyncJob | null> {
    const row = await prisma.syncJob.findUnique({ where: { id } });
    return row ? toSyncJob(row) : null;
  }

  async findActive(): Promise<SyncJob[]> {
    const rows = await prisma.syncJob.findMany({
      where: { status: { in: ["RUNNING", "RETRYING"] } },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(toSyncJob);
  }

  async findRecent(limit: number): Promise<SyncJob[]> {
    const active = await this.findActive();
    const finished = await prisma.syncJob.findMany({
      where: { status: { notIn: ["RUNNING", "RETRYING"] } },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return [...active.reverse(), ...finished.map(toSyncJob)].slice(0, limit);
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
}
