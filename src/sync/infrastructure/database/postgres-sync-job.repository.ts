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
    ownerHash: row.ownerHash,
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

  async updateActive(
    id: string,
    status: SyncJob["status"],
    lastError?: string,
  ): Promise<boolean> {
    const { count } = await prisma.syncJob.updateMany({
      where: { id, status: { in: ["RUNNING", "RETRYING"] } },
      data: { status, lastError: lastError ?? null },
    });
    return count > 0;
  }

  async stopOwnedBefore(time: Date): Promise<void> {
    await prisma.syncJob.updateMany({
      where: {
        ownerHash: { not: null },
        status: { in: ["RUNNING", "RETRYING"] },
        updatedAt: { lt: time },
      },
      data: { status: "STOPPED" },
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

  async findRecent(
    limit: number,
    ownerHash?: string | null,
  ): Promise<SyncJob[]> {
    if (ownerHash === null) return [];
    const visible = ownerHash === undefined ? {} : { ownerHash };
    const active = await prisma.syncJob.findMany({
      where: { ...visible, status: { in: ["RUNNING", "RETRYING"] } },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    const finished = await prisma.syncJob.findMany({
      where: { ...visible, status: { notIn: ["RUNNING", "RETRYING"] } },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return [...active, ...finished].slice(0, limit).map(toSyncJob);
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
