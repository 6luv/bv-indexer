import { Logger } from "@nestjs/common";
import { JobType } from "@/shared/types/job-type.enum";
import { SyncJobRunner } from "@/sync/application/sync-job-runner.service";
import { NewSyncJob, SyncJob } from "@/sync/domain/model/sync-job";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";
import { SyncJobRepository } from "@/sync/domain/repository/sync-job.repository";
import { createSyncJob } from "@/tests/support/sync-job";
import { SaveTokenMetadataService } from "@/token/application/save-token-metadata.service";
import { LogReader } from "@/transfer-indexing/domain/protocol/log-reader.protocol";
import { Erc20TransferEventDecoder } from "@/transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";

jest.mock("@/shared/error/public-error", () => ({
  toPublicErrorMessage: () => "RPC request failed",
  redactSecrets: (text: string) => text.replace(/secret/g, "[REDACTED]"),
}));
jest.mock("@/sync/application/chain-reorg.service", () => ({
  ChainReorgService: class {
    rollbackIfReorged = async () => false;
  },
}));

const WALLET_A = "0x" + "a".repeat(40);
const WALLET_B = "0x" + "b".repeat(40);
const LONG_DELAY = 3_600_000;

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition was not met");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe("SyncJobRunner", () => {
  let jobs: Map<string, SyncJob>;
  let blockReader: jest.Mocked<BlockReader>;
  let logReader: jest.Mocked<LogReader>;
  let syncJobRepository: jest.Mocked<SyncJobRepository>;
  let indexedBlockRepository: jest.Mocked<IndexedBlockRepository>;
  let saveMissing: jest.Mock;
  let runner: SyncJobRunner;
  let logError: jest.SpyInstance;

  const createRunner = (baseDelayMs = 1, maxDelayMs = baseDelayMs) =>
    new SyncJobRunner(
      syncJobRepository,
      indexedBlockRepository,
      blockReader,
      logReader,
      {
        getTransactionsByBlockNumber: jest.fn(),
        getTransactionsInBlockRange: jest.fn(),
        getTransactionsByHashes: jest.fn().mockResolvedValue([]),
      },
      new Erc20TransferEventDecoder(),
      { baseDelayMs, maxDelayMs, maxBackfillAttempts: 3 },
      { saveMissing } as unknown as SaveTokenMetadataService,
    );

  const backfill = (overrides: Partial<NewSyncJob> = {}): NewSyncJob => ({
    type: JobType.BACKFILL,
    walletAddress: WALLET_A,
    startBlock: 1n,
    endBlock: 10n,
    batchSize: 10,
    pollingIntervalMs: null,
    ...overrides,
  });
  const forwardfill = (overrides: Partial<NewSyncJob> = {}): NewSyncJob => ({
    type: JobType.FORWARDFILL,
    walletAddress: WALLET_A,
    startBlock: 101n,
    endBlock: null,
    batchSize: null,
    pollingIntervalMs: 1,
    ...overrides,
  });

  const statusOf = (id: string) => jobs.get(id)?.status;
  const writtenStatuses = () =>
    syncJobRepository.updateStatus.mock.calls.map(([, status]) => status);

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    logError = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    jobs = new Map();
    syncJobRepository = {
      create: jest.fn(async (newJob) => {
        const job = createSyncJob({ ...newJob, id: `job-${jobs.size + 1}` });
        jobs.set(job.id, job);
        return { ...job };
      }),
      updateActive: jest.fn(),
      stopOwnedBefore: jest.fn(),
      updateStatus: jest.fn(async (id, status, lastError) => {
        Object.assign(jobs.get(id)!, { status, lastError: lastError ?? null });
      }),
      findById: jest.fn(async (id) => ({ ...jobs.get(id)! })),
      findActive: jest.fn(async () =>
        [...jobs.values()]
          .filter(({ status }) => status === "RUNNING" || status === "RETRYING")
          .map((job) => ({ ...job })),
      ),
      findRecent: jest.fn(),
      findLastProcessedBlock: jest.fn(),
    };
    indexedBlockRepository = {
      findRanges: jest.fn().mockResolvedValue([]),
      saveBatch: jest.fn(async (job, { range }) => {
        jobs.get(job.id)!.lastProcessedBlock = range.toBlock;
        return true;
      }),
      findRecentBlocks: jest.fn(),
      rollbackAfter: jest.fn(),
    };
    blockReader = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(103n),
      getLatestBlock: jest.fn().mockResolvedValue({
        number: 103n,
        timestamp: new Date("2027-01-01T05:30:00Z"),
      }),
      getFinalizedBlockNumber: jest.fn().mockResolvedValue(100n),
      getBlockHeader: jest.fn(async (number) => ({
        number,
        hash: `0x${number}`,
        parentHash: `0x${number - 1n}`,
      })),
    };
    logReader = {
      getTransferLogs: jest.fn().mockResolvedValue([]),
      getTransferLogsByBlockHash: jest.fn().mockResolvedValue([]),
    };
    saveMissing = jest.fn().mockResolvedValue(undefined);
    runner = createRunner();
  });

  afterEach(async () => {
    await runner.onApplicationShutdown();
    jest.restoreAllMocks();
  });

  describe("백필", () => {
    it("모두 읽으면 COMPLETED로 끝나고 목록에서 빠져야 한다.", async () => {
      const job = await runner.start(backfill());

      await waitUntil(() => statusOf(job.id) === "COMPLETED");
      await waitUntil(() => !runner.stop(job.id));

      expect(writtenStatuses()).toEqual(["COMPLETED"]);
    });

    it("이어서 실패한 횟수가 한도에 닿으면 정해 둔 문구와 함께 FAILED로 끝나야 한다.", async () => {
      logReader.getTransferLogs.mockRejectedValue(new Error("secret url"));

      const job = await runner.start(backfill());
      await waitUntil(() => statusOf(job.id) === "FAILED");

      expect(writtenStatuses()).toEqual(["RETRYING", "RETRYING", "FAILED"]);
      expect(jobs.get(job.id)!.lastError).toBe("RPC request failed");
      expect(logReader.getTransferLogs).toHaveBeenCalledTimes(3);
      expect(logError.mock.calls.join()).toContain("[REDACTED] url");
      expect(logError.mock.calls.join()).not.toContain("secret");
    });

    it("중간에 진행되면 실패 횟수를 처음부터 다시 세야 한다.", async () => {
      // 1번과 9번 블록에서 두 번씩, 모두 네 번 실패한다. 한도는 이어서 세 번이다.
      const failures = [1n, 1n, 9n, 9n];
      logReader.getTransferLogs.mockImplementation(async (fromBlock) => {
        const index = failures.indexOf(fromBlock);
        if (index === -1) return [];
        failures.splice(index, 1);
        throw new Error("rpc failed");
      });
      indexedBlockRepository.findRanges.mockImplementation(async () =>
        indexedBlockRepository.saveBatch.mock.calls.map(([, { range }]) => range),
      );

      const job = await runner.start(backfill({ endBlock: 9n, batchSize: 1 }));
      await waitUntil(() => !["RUNNING", "RETRYING"].includes(statusOf(job.id)!));

      expect(statusOf(job.id)).toBe("COMPLETED");
      expect(
        writtenStatuses().filter((status) => status === "RETRYING"),
      ).toHaveLength(4);
    });
  });

  describe("새 블록 확인", () => {
    it("연결이 끊겼다가 돌아오면 RUNNING으로 바꾸고 오류를 지워야 한다.", async () => {
      blockReader.getLatestBlockNumber.mockRejectedValue(new Error("down"));
      const job = await runner.start(forwardfill());
      // 백필 한도보다 많이 실패해도 계속 시도한다.
      await waitUntil(
        () => blockReader.getLatestBlockNumber.mock.calls.length > 5,
      );
      expect(jobs.get(job.id)).toMatchObject({
        status: "RETRYING",
        lastError: "RPC request failed",
      });

      blockReader.getLatestBlockNumber.mockResolvedValue(103n);
      await waitUntil(() => jobs.get(job.id)!.lastProcessedBlock === 103n);

      expect(jobs.get(job.id)).toMatchObject({
        status: "RUNNING",
        lastError: null,
      });
      expect(
        writtenStatuses().filter((status) => status === "RUNNING"),
      ).toHaveLength(1);
    });

    it("실패할수록 두 배씩 기다리되 최대 시간을 넘지 않아야 한다.", async () => {
      runner = createRunner(2, 5);
      const setTimeoutSpy = jest.spyOn(global, "setTimeout");
      blockReader.getLatestBlockNumber.mockRejectedValue(new Error("down"));

      await runner.start(forwardfill());
      await waitUntil(
        () => blockReader.getLatestBlockNumber.mock.calls.length > 4,
      );

      const delays = setTimeoutSpy.mock.calls
        .map(([, ms]) => ms)
        .filter((ms) => ms !== 1);
      expect(delays.slice(0, 4)).toEqual([2, 4, 5, 5]);
    });

    it("재시도를 기다리는 중에 중지하면 바로 STOPPED로 끝나야 한다.", async () => {
      runner = createRunner(LONG_DELAY);
      blockReader.getLatestBlockNumber.mockRejectedValue(new Error("down"));
      const job = await runner.start(forwardfill());
      await waitUntil(() => statusOf(job.id) === "RETRYING");

      expect(runner.stop(job.id)).toBe(true);
      await waitUntil(() => statusOf(job.id) === "STOPPED");

      expect(jobs.get(job.id)!.lastError).toBeNull();
    });

    it("새 블록을 기다리는 중에 중지하면 바로 STOPPED로 끝나야 한다.", async () => {
      const job = await runner.start(
        forwardfill({ startBlock: 104n, pollingIntervalMs: LONG_DELAY }),
      );
      await waitUntil(
        () => syncJobRepository.findById.mock.calls.length > 0,
      );

      runner.stop(job.id);
      await waitUntil(() => statusOf(job.id) === "STOPPED");
    });

    it("두 지갑을 함께 실행하고 요청한 지갑만 중지해야 한다.", async () => {
      const jobA = await runner.start(forwardfill());
      const jobB = await runner.start(
        forwardfill({ walletAddress: WALLET_B }),
      );
      await waitUntil(() =>
        [jobA, jobB].every(
          ({ id }) => jobs.get(id)!.lastProcessedBlock === 103n,
        ),
      );

      expect(runner.stop(jobA.id)).toBe(true);
      expect(runner.stop("unknown")).toBe(false);
      await waitUntil(() => statusOf(jobA.id) === "STOPPED");

      blockReader.getLatestBlockNumber.mockResolvedValue(104n);
      await waitUntil(() => jobs.get(jobB.id)!.lastProcessedBlock === 104n);
      expect(statusOf(jobB.id)).toBe("RUNNING");
      expect(jobs.get(jobA.id)!.lastProcessedBlock).toBe(103n);
      expect(logReader.getTransferLogsByBlockHash).toHaveBeenCalledWith(
        "0x104",
        WALLET_B,
      );
    });
  });

  describe("토큰 정보 저장", () => {
    it("블록을 저장하면 부르고, 끝나기를 기다리지 않아야 한다.", async () => {
      saveMissing.mockReturnValue(new Promise(() => undefined));

      const job = await runner.start(backfill());
      await waitUntil(() => statusOf(job.id) === "COMPLETED");

      expect(saveMissing).toHaveBeenCalledTimes(1);
    });

    it("새 블록이 없을 때는 부르지 않아야 한다.", async () => {
      await runner.start(forwardfill({ startBlock: 104n }));
      await waitUntil(
        () => blockReader.getLatestBlockNumber.mock.calls.length > 3,
      );

      expect(saveMissing).not.toHaveBeenCalled();
    });

    it("서버가 켜질 때 한 번 부르고 기다리지 않아야 한다.", async () => {
      saveMissing.mockReturnValue(new Promise(() => undefined));

      await runner.onApplicationBootstrap();

      expect(saveMissing).toHaveBeenCalledTimes(1);
    });
  });

  describe("서버 종료와 재시작", () => {
    it("종료하면 작업이 끝나기를 기다리고 상태는 바꾸지 않아야 한다.", async () => {
      const running = await runner.start(
        forwardfill({ pollingIntervalMs: LONG_DELAY }),
      );
      await waitUntil(() => jobs.get(running.id)!.lastProcessedBlock === 103n);

      await runner.onApplicationShutdown();

      expect(statusOf(running.id)).toBe("RUNNING");
      expect(syncJobRepository.updateStatus).not.toHaveBeenCalled();
      expect(runner.stop(running.id)).toBe(false);
    });

    it("저장 중인 배치가 끝난 뒤에 종료해야 한다.", async () => {
      let finishRead!: () => void;
      logReader.getTransferLogs.mockImplementation(
        () => new Promise((resolve) => (finishRead = () => resolve([]))),
      );
      const job = await runner.start(backfill());
      await waitUntil(() => finishRead !== undefined);

      const shutdown = runner.onApplicationShutdown();
      finishRead();
      await shutdown;

      expect(indexedBlockRepository.saveBatch).toHaveBeenCalledTimes(1);
      expect(statusOf(job.id)).toBe("RUNNING");
    });

    it("재시도를 기다리는 중에 종료하면 RETRYING으로 남아야 한다.", async () => {
      runner = createRunner(LONG_DELAY);
      blockReader.getLatestBlockNumber.mockRejectedValue(new Error("down"));
      const job = await runner.start(forwardfill());
      await waitUntil(() => statusOf(job.id) === "RETRYING");

      await runner.onApplicationShutdown();

      expect(statusOf(job.id)).toBe("RETRYING");
    });

    it("종료가 시작되면 새 작업을 시작하지 않아야 한다.", async () => {
      await runner.onApplicationShutdown();

      await expect(runner.start(backfill())).rejects.toThrow(
        "Server is shutting down",
      );
      expect(syncJobRepository.create).not.toHaveBeenCalled();
    });

    it("켜질 때 끝나지 않은 작업을 한 번씩만 이어서 실행해야 한다.", async () => {
      const job = createSyncJob({
        ...forwardfill(),
        id: "resumed",
        status: "RETRYING",
        lastError: "RPC request failed",
        lastProcessedBlock: 102n,
      });
      jobs.set(job.id, job);
      jobs.set("done", createSyncJob({ id: "done", status: "COMPLETED" }));

      await runner.onApplicationBootstrap();
      await runner.resumeAll();
      await waitUntil(() => job.lastProcessedBlock === 103n);
      await waitUntil(() => job.status === "RUNNING");

      expect(job.lastError).toBeNull();
      expect(indexedBlockRepository.saveBatch).toHaveBeenCalledTimes(1);
      expect(runner.stop(job.id)).toBe(true);
    });
  });

  describe("상태 저장 실패", () => {
    it("RETRYING과 RUNNING을 저장하지 못해도 계속 실행해야 한다.", async () => {
      blockReader.getLatestBlockNumber
        .mockRejectedValueOnce(new Error("down"))
        .mockResolvedValue(103n);
      syncJobRepository.updateStatus
        .mockRejectedValueOnce(new Error("db down"))
        .mockRejectedValueOnce(new Error("db down"));

      const job = await runner.start(forwardfill());
      await waitUntil(() => jobs.get(job.id)!.lastProcessedBlock === 103n);
      await waitUntil(() => writtenStatuses().length === 3);

      expect(writtenStatuses()).toEqual(["RETRYING", "RUNNING", "RUNNING"]);
      expect(statusOf(job.id)).toBe("RUNNING");
    });

    it("마지막 상태를 저장하지 못하면 다시 저장해야 한다.", async () => {
      // 작업 재시도 한도(3번)보다 오래 끊겨도 포기하지 않는다.
      for (let i = 0; i < 5; i += 1) {
        syncJobRepository.updateStatus.mockRejectedValueOnce(
          new Error("db down"),
        );
      }

      const job = await runner.start(backfill());
      await waitUntil(() => statusOf(job.id) === "COMPLETED");

      expect(syncJobRepository.updateStatus).toHaveBeenCalledTimes(6);
      expect(logReader.getTransferLogs).toHaveBeenCalledTimes(1);
    });

    it("중지 상태를 다시 저장하는 중에 종료하면 바로 끝나야 한다.", async () => {
      runner = createRunner(LONG_DELAY);
      syncJobRepository.updateStatus.mockRejectedValue(new Error("db down"));
      const job = await runner.start(forwardfill());
      runner.stop(job.id);
      await waitUntil(() => writtenStatuses().length === 1);

      await runner.onApplicationShutdown();

      expect(writtenStatuses()).toEqual(["STOPPED"]);
    });
  });
});
