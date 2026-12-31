import { prisma } from "@/shared/database/prisma-client";
import { JobType } from "@/shared/types/job-type.enum";
import { SyncJob } from "@/sync/domain/model/sync-job";
import { PostgresIndexedBlockRepository } from "@/sync/infrastructure/database/postgres-indexed-block.repository";
import { PostgresSyncJobRepository } from "@/sync/infrastructure/database/postgres-sync-job.repository";
import { Transaction } from "@/transfer-indexing/domain/model/transaction";
import { TransferEvent } from "@/transfer-indexing/domain/model/transfer-event";

describe("읽은 구간과 작업 저장", () => {
  const wallet = "0x" + "a".repeat(40);
  const otherWallet = "0x" + "b".repeat(40);
  const hash = "0x" + "1".repeat(64);

  const jobs = new PostgresSyncJobRepository();
  const blocks = new PostgresIndexedBlockRepository();

  const createJob = (overrides: Partial<SyncJob> = {}) =>
    jobs.create({
      type: JobType.BACKFILL,
      walletAddress: wallet,
      startBlock: 100n,
      endBlock: 159n,
      batchSize: 10,
      pollingIntervalMs: null,
      ...overrides,
    });
  const batch = (fromBlock: bigint, toBlock: bigint) => ({
    range: { fromBlock, toBlock },
    transactions: [] as Transaction[],
    transferEvents: [] as TransferEvent[],
  });
  const transaction = Transaction.create(
    hash,
    wallet,
    otherWallet,
    0n,
    "0x" + "2".repeat(64),
    100n,
    1,
  );
  const transferEvent = (transactionHash = hash) =>
    TransferEvent.create(
      "0x" + "c".repeat(40),
      wallet,
      otherWallet,
      2n ** 256n - 1n,
      100n,
      1,
      transactionHash,
      0,
    );

  const clear = async () => {
    await prisma.transferEvent.deleteMany();
    await prisma.transaction.deleteMany();
    await prisma.indexedRange.deleteMany();
    await prisma.syncJob.deleteMany();
  };

  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  it("이어지는 구간은 하나로 합치고 지갑별로 따로 저장해야 한다.", async () => {
    const job = await createJob();
    const otherJob = await createJob({ walletAddress: otherWallet });

    await blocks.saveBatch(job, batch(100n, 109n));
    await blocks.saveBatch(job, batch(120n, 129n));
    await blocks.saveBatch(otherJob, batch(500n, 509n));
    expect(await blocks.findRanges(wallet)).toEqual([
      { fromBlock: 100n, toBlock: 109n },
      { fromBlock: 120n, toBlock: 129n },
    ]);

    await blocks.saveBatch(job, batch(110n, 119n));
    expect(await blocks.findRanges(wallet)).toEqual([
      { fromBlock: 100n, toBlock: 129n },
    ]);
    expect(await blocks.findRanges(otherWallet)).toEqual([
      { fromBlock: 500n, toBlock: 509n },
    ]);
  });

  it("여러 묶음을 동시에 저장해도 구간이 빠지지 않아야 한다.", async () => {
    const job = await createJob({ startBlock: 0n, endBlock: 199n });

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        blocks.saveBatch(job, batch(BigInt(i * 10), BigInt(i * 10 + 9))),
      ),
    );

    expect(await blocks.findRanges(wallet)).toEqual([
      { fromBlock: 0n, toBlock: 199n },
    ]);
    expect((await jobs.findLatest(JobType.BACKFILL))?.lastProcessedBlock).toBe(
      199n,
    );
  });

  it("뒤쪽 묶음만 끝났으면 마지막 처리 블록을 올리지 않아야 한다.", async () => {
    const job = await createJob();

    await blocks.saveBatch(job, batch(110n, 119n));
    expect(
      (await jobs.findLatest(JobType.BACKFILL))?.lastProcessedBlock,
    ).toBeNull();

    await blocks.saveBatch(job, batch(100n, 109n));
    expect((await jobs.findLatest(JobType.BACKFILL))?.lastProcessedBlock).toBe(
      119n,
    );
  });

  it("전송 기록 저장이 실패하면 트랜잭션과 읽은 구간도 남지 않아야 한다. (F12)", async () => {
    const job = await createJob();

    await expect(
      blocks.saveBatch(job, {
        ...batch(100n, 109n),
        transactions: [transaction],
        transferEvents: [transferEvent("0x" + "f".repeat(64))],
      }),
    ).rejects.toThrow();

    expect(await prisma.transaction.count()).toBe(0);
    expect(await prisma.transferEvent.count()).toBe(0);
    expect(await blocks.findRanges(wallet)).toEqual([]);
  });

  it("같은 기록을 두 번 저장해도 하나만 남아야 한다.", async () => {
    const job = await createJob();
    const saved = {
      ...batch(100n, 109n),
      transactions: [transaction],
      transferEvents: [transferEvent()],
    };

    await blocks.saveBatch(job, saved);
    await blocks.saveBatch(job, saved);

    expect(await prisma.transaction.count()).toBe(1);
    expect(await prisma.transferEvent.count()).toBe(1);
  });

  it("같은 지갑의 같은 작업은 동시에 하나만 실행돼야 한다.", async () => {
    const job = await createJob();
    await expect(createJob()).rejects.toThrow();
    await createJob({ walletAddress: otherWallet });

    await jobs.finish(job.id, "COMPLETED");
    await expect(createJob()).resolves.toBeDefined();
  });
});
