import { Injectable } from "@nestjs/common";
import { prisma } from "@/shared/database/prisma-client";
import { JobType } from "@/shared/types/job-type.enum";
import { BlockRange, mergeRanges } from "@/sync/domain/model/block-range";
import { SyncJob } from "@/sync/domain/model/sync-job";
import {
  IndexedBatch,
  IndexedBlockRepository,
} from "@/sync/domain/repository/indexed-block.repository";
import { toTransactionRow } from "@/transfer-indexing/infrastructure/database/postgres-transaction.repository";
import { toTransferEventRow } from "@/transfer-indexing/infrastructure/database/postgres-transfer-event.repository";

@Injectable()
export class PostgresIndexedBlockRepository implements IndexedBlockRepository {
  async findRanges(walletAddress: string): Promise<BlockRange[]> {
    return prisma.indexedRange.findMany({
      where: { walletAddress },
      select: { fromBlock: true, toBlock: true },
      orderBy: { fromBlock: "asc" },
    });
  }

  async saveBatch(job: SyncJob, batch: IndexedBatch): Promise<void> {
    const { walletAddress } = job;
    const { range, transactions, transferEvents } = batch;

    await prisma.$transaction(
      async (tx) => {
        await tx.transaction.createMany({
          data: transactions.map(toTransactionRow),
          skipDuplicates: true,
        });
        await tx.transferEvent.createMany({
          data: transferEvents.map(toTransferEventRow),
          skipDuplicates: true,
        });

        // 묶음 여러 개가 동시에 끝나도 같은 지갑의 구간은 차례대로 합친다.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${walletAddress}))`;

        const touching = {
          walletAddress,
          fromBlock: { lte: range.toBlock + 1n },
          toBlock: { gte: range.fromBlock - 1n },
        };
        const neighbors = await tx.indexedRange.findMany({
          where: touching,
          select: { fromBlock: true, toBlock: true },
        });
        const merged = mergeRanges([...neighbors, range]);

        await tx.indexedRange.deleteMany({ where: touching });
        await tx.indexedRange.createMany({
          data: merged.map((item) => ({ walletAddress, ...item })),
        });

        const lastProcessedBlock =
          job.type === JobType.FORWARDFILL
            ? range.toBlock
            : await this.findContiguousEnd(tx, job);

        await tx.syncJob.update({
          where: { id: job.id },
          data: { lastProcessedBlock },
        });
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }

  // 시작 블록부터 빠짐없이 읽은 마지막 블록. 뒤쪽 묶음이 먼저 끝나면 앞이 찰 때까지 기다린다.
  private async findContiguousEnd(
    tx: Pick<typeof prisma, "indexedRange">,
    job: SyncJob,
  ): Promise<bigint | null> {
    const covering = await tx.indexedRange.findFirst({
      where: {
        walletAddress: job.walletAddress,
        fromBlock: { lte: job.startBlock },
        toBlock: { gte: job.startBlock },
      },
    });

    if (!covering) return null;
    if (job.endBlock !== null && covering.toBlock > job.endBlock) {
      return job.endBlock;
    }
    return covering.toBlock;
  }
}
