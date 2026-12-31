import { Injectable } from "@nestjs/common";
import { prisma } from "@/shared/database/prisma-client";
import { JobType } from "@/shared/types/job-type.enum";
import { BlockHeader } from "@/sync/domain/model/block-header";
import { BlockRange, mergeRanges } from "@/sync/domain/model/block-range";
import { SyncJob } from "@/sync/domain/model/sync-job";
import {
  IndexedBatch,
  IndexedBlockRepository,
} from "@/sync/domain/repository/indexed-block.repository";
import { toTransactionRow } from "@/transfer-indexing/infrastructure/database/postgres-transaction.repository";
import { toTransferEventRow } from "@/transfer-indexing/infrastructure/database/postgres-transfer-event.repository";

type TransactionClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 30_000 };
const RECENT_BLOCK_COUNT = 128n;

@Injectable()
export class PostgresIndexedBlockRepository implements IndexedBlockRepository {
  async findRanges(walletAddress: string): Promise<BlockRange[]> {
    return prisma.indexedRange.findMany({
      where: { walletAddress },
      select: { fromBlock: true, toBlock: true },
      orderBy: { fromBlock: "asc" },
    });
  }

  async saveBatch(job: SyncJob, batch: IndexedBatch): Promise<boolean> {
    const { walletAddress } = job;
    const { range, transactions, transferEvents, header } = batch;

    return prisma.$transaction(
      async (tx) => {
        // 확정된 블록끼리는 함께 저장하고, 최근 블록 저장과 되돌리기는 혼자 실행한다.
        // 잠금은 항상 이 순서로 잡아야 서로 기다리다 멈추지 않는다.
        if (header) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(1)`;
        } else {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(1)`;
        }
        // 묶음 여러 개가 동시에 끝나도 같은 지갑의 구간은 차례대로 합친다.
        // 숫자 두 개를 쓰는 잠금은 위의 1번 잠금과 겹치지 않는다.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(2, hashtext(${walletAddress}))`;

        if (!(await this.isNextBlock(tx, job, range))) return false;
        if (header && !(await this.isLinked(tx, header))) return false;

        await tx.transaction.createMany({
          data: transactions.map(toTransactionRow),
          skipDuplicates: true,
        });
        await tx.transferEvent.createMany({
          data: transferEvents.map(toTransferEventRow),
          skipDuplicates: true,
        });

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

        if (header) await this.saveRecentBlock(tx, header);
        return true;
      },
      TRANSACTION_OPTIONS,
    );
  }

  async findRecentBlocks(): Promise<{ number: bigint; hash: string }[]> {
    return prisma.recentBlock.findMany({ orderBy: { number: "desc" } });
  }

  async rollbackAfter(blockNumber: bigint): Promise<void> {
    const after = { gt: blockNumber };

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(1)`;

      await tx.transferEvent.deleteMany({ where: { blockNumber: after } });
      await tx.transaction.deleteMany({ where: { blockNumber: after } });
      await tx.indexedRange.deleteMany({ where: { fromBlock: after } });
      await tx.indexedRange.updateMany({
        where: { toBlock: after },
        data: { toBlock: blockNumber },
      });
      await tx.recentBlock.deleteMany({ where: { number: after } });
      await tx.syncJob.updateMany({
        where: { lastProcessedBlock: after },
        data: { lastProcessedBlock: blockNumber },
      });
    }, TRANSACTION_OPTIONS);
  }

  // 새 블록 확인은 저장된 진행 위치의 바로 다음 블록만 저장할 수 있다.
  private async isNextBlock(
    tx: TransactionClient,
    job: SyncJob,
    range: BlockRange,
  ): Promise<boolean> {
    if (job.type !== JobType.FORWARDFILL) return true;

    const { lastProcessedBlock, startBlock } =
      await tx.syncJob.findUniqueOrThrow({ where: { id: job.id } });
    return (lastProcessedBlock ?? startBlock - 1n) + 1n === range.fromBlock;
  }

  // 저장된 앞 블록과 이어지고, 같은 번호의 블록이 있으면 해시도 같아야 한다.
  private async isLinked(
    tx: TransactionClient,
    header: BlockHeader,
  ): Promise<boolean> {
    const stored = await tx.recentBlock.findMany({
      where: { number: { in: [header.number - 1n, header.number] } },
    });
    return stored.every(
      ({ number, hash }) =>
        hash === (number === header.number ? header.hash : header.parentHash),
    );
  }

  private async saveRecentBlock(
    tx: TransactionClient,
    { number, hash }: BlockHeader,
  ): Promise<void> {
    await tx.recentBlock.upsert({
      where: { number },
      create: { number, hash },
      update: { hash },
    });
    await tx.recentBlock.deleteMany({
      where: { number: { lte: number - RECENT_BLOCK_COUNT } },
    });
  }

  // 시작 블록부터 빠짐없이 읽은 마지막 블록. 뒤쪽 묶음이 먼저 끝나면 앞이 찰 때까지 기다린다.
  private async findContiguousEnd(
    tx: TransactionClient,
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
