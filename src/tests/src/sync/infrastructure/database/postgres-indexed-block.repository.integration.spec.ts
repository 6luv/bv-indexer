import { prisma } from "@/shared/database/prisma-client";
import { JobType } from "@/shared/types/job-type.enum";
import { JobAlreadyRunningError, SyncJob } from "@/sync/domain/model/sync-job";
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
  const createForwardfill = (startBlock: bigint, walletAddress = wallet) =>
    createJob({
      type: JobType.FORWARDFILL,
      walletAddress,
      startBlock,
      endBlock: null,
      batchSize: null,
      pollingIntervalMs: 1000,
    });
  const blockHash = (block: bigint, fork = "a") =>
    "0x" + fork + block.toString().padStart(63, "0");
  // 전송 기록이 하나 있는 최근 블록
  const recentBatch = (block: bigint, fork = "a", parentFork = fork) => {
    const txHash = "0x" + block.toString().padStart(64, "0");
    return {
      ...batch(block, block),
      transactions: [
        Transaction.create(
          txHash,
          wallet,
          otherWallet,
          0n,
          blockHash(block, fork),
          block,
          1,
        ),
      ],
      transferEvents: [
        TransferEvent.create(
          "0x" + "c".repeat(40),
          wallet,
          otherWallet,
          1n,
          block,
          1,
          txHash,
          0,
        ),
      ],
      header: {
        number: block,
        hash: blockHash(block, fork),
        parentHash: blockHash(block - 1n, parentFork),
      },
    };
  };
  const snapshot = async () => ({
    events: await prisma.transferEvent.findMany({ orderBy: { id: "asc" } }),
    transactions: await prisma.transaction.findMany({
      orderBy: { hash: "asc" },
    }),
    ranges: await prisma.indexedRange.findMany({
      orderBy: [{ walletAddress: "asc" }, { fromBlock: "asc" }],
    }),
    recentBlocks: await blocks.findRecentBlocks(),
    jobs: await prisma.syncJob.findMany({ orderBy: { id: "asc" } }),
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
    await prisma.recentBlock.deleteMany();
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
    await expect(createJob()).rejects.toThrow(JobAlreadyRunningError);
    await createJob({ walletAddress: otherWallet });

    await jobs.updateStatus(job.id, "COMPLETED");
    await expect(createJob()).resolves.toBeDefined();
  });

  it("실행 중이거나 다시 시도하는 작업만 찾아야 한다.", async () => {
    const running = await createJob();
    const retrying = await createForwardfill(100n);
    const finished = await createJob({ walletAddress: otherWallet });
    await jobs.updateStatus(retrying.id, "RETRYING", "RPC request failed");
    await jobs.updateStatus(finished.id, "COMPLETED");

    const active = await jobs.findActive();
    expect(active.map(({ id }) => id).sort()).toEqual(
      [running.id, retrying.id].sort(),
    );
    expect(await jobs.findById(retrying.id)).toMatchObject({
      status: "RETRYING",
      lastError: "RPC request failed",
    });

    await jobs.updateStatus(retrying.id, "RUNNING");
    expect(await jobs.findById(retrying.id)).toMatchObject({
      status: "RUNNING",
      lastError: null,
    });
  });

  it("새 블록 확인은 진행 위치의 바로 다음 블록만 저장해야 한다.", async () => {
    const job = await createForwardfill(100n);

    expect(await blocks.saveBatch(job, batch(101n, 101n))).toBe(false);
    expect(await blocks.saveBatch(job, batch(100n, 109n))).toBe(true);
    const before = await snapshot();

    // 이미 저장한 위치와 건너뛴 위치
    expect(await blocks.saveBatch(job, recentBatch(109n))).toBe(false);
    expect(await blocks.saveBatch(job, recentBatch(111n))).toBe(false);
    expect(await snapshot()).toEqual(before);

    expect(await blocks.saveBatch(job, recentBatch(110n))).toBe(true);
    expect((await jobs.findById(job.id))?.lastProcessedBlock).toBe(110n);
  });

  it("앞 블록과 이어지지 않는 블록은 저장하지 않아야 한다. (F8)", async () => {
    const job = await createForwardfill(100n);
    await blocks.saveBatch(job, recentBatch(100n));
    const before = await snapshot();

    expect(await blocks.saveBatch(job, recentBatch(101n, "b"))).toBe(false);
    expect(await snapshot()).toEqual(before);
  });

  it("같은 번호의 블록이 다른 해시로 저장돼 있으면 저장하지 않아야 한다. (F8)", async () => {
    await blocks.saveBatch(await createForwardfill(100n), recentBatch(100n));
    const other = await createForwardfill(100n, otherWallet);
    const before = await snapshot();

    expect(await blocks.saveBatch(other, recentBatch(100n, "b"))).toBe(false);
    expect(await snapshot()).toEqual(before);

    expect(await blocks.saveBatch(other, recentBatch(100n))).toBe(true);
  });

  it("최근 블록은 128개만 남겨야 한다.", async () => {
    const job = await createForwardfill(200n);
    await prisma.recentBlock.createMany({
      data: Array.from({ length: 150 }, (_, i) => ({
        number: BigInt(50 + i),
        hash: blockHash(BigInt(50 + i)),
      })),
    });

    expect(await blocks.saveBatch(job, recentBatch(200n))).toBe(true);

    const recent = await blocks.findRecentBlocks();
    expect(recent).toHaveLength(128);
    expect(recent[0]).toEqual({ number: 200n, hash: blockHash(200n) });
    expect(recent[127]?.number).toBe(73n);
  });

  it("되돌리면 모든 지갑의 뒤쪽 기록과 진행 위치가 함께 돌아가야 한다. (F8)", async () => {
    const job = await createForwardfill(100n);
    const otherJob = await createForwardfill(102n, otherWallet);
    const oldJob = await createJob({ startBlock: 50n, endBlock: 59n });
    await blocks.saveBatch(oldJob, batch(50n, 59n));
    for (const block of [100n, 101n, 102n, 103n]) {
      await blocks.saveBatch(job, recentBatch(block));
    }
    await blocks.saveBatch(otherJob, recentBatch(102n));

    await blocks.rollbackAfter(101n);

    const { events, transactions, recentBlocks } = await snapshot();
    expect(events.map((row) => row.blockNumber)).toEqual([100n, 101n]);
    expect(transactions.map((row) => row.blockNumber)).toEqual([100n, 101n]);
    expect(recentBlocks.map((row) => row.number)).toEqual([101n, 100n]);
    expect(await blocks.findRanges(wallet)).toEqual([
      { fromBlock: 50n, toBlock: 59n },
      { fromBlock: 100n, toBlock: 101n },
    ]);
    expect(await blocks.findRanges(otherWallet)).toEqual([]);
    expect((await jobs.findById(job.id))?.lastProcessedBlock).toBe(101n);
    expect((await jobs.findById(otherJob.id))?.lastProcessedBlock).toBe(101n);
    expect((await jobs.findById(oldJob.id))?.lastProcessedBlock).toBe(59n);

    // 바뀐 블록을 이어서 저장할 수 있다.
    expect(await blocks.saveBatch(job, recentBatch(102n, "b", "a"))).toBe(true);
  });

  it("두 지갑의 저장과 되돌리기가 겹쳐도 멈추거나 어긋나지 않아야 한다.", async () => {
    const backfill = await createJob({ startBlock: 0n, endBlock: 99n });
    const followers = [
      await createForwardfill(100n),
      await createForwardfill(100n, otherWallet),
    ];
    const follow = async (job: SyncJob) => {
      for (let block = 100n; block < 115n; block++) {
        await blocks.saveBatch(job, recentBatch(block));
      }
    };

    await Promise.all([
      ...followers.map(follow),
      ...Array.from({ length: 10 }, (_, i) =>
        blocks.saveBatch(backfill, batch(BigInt(i * 10), BigInt(i * 10 + 9))),
      ),
      blocks.rollbackAfter(104n),
    ]);

    // 되돌린 뒤 다음 번호가 아닌 저장은 거절되므로 진행 위치와 구간이 항상 같다.
    for (const job of followers) {
      const last = (await jobs.findById(job.id))!.lastProcessedBlock!;
      const ranges = await blocks.findRanges(job.walletAddress);
      expect(ranges).toHaveLength(1);
      expect(ranges[0]?.toBlock).toBe(last);
    }
  });
});
