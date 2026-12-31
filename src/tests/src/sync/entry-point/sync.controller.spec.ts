import { Logger } from "@nestjs/common";
import { JobType } from "@/shared/types/job-type.enum";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";
import { SyncJobRepository } from "@/sync/domain/repository/sync-job.repository";
import { SyncController } from "@/sync/entry-point/sync.controller";
import { createSyncJob } from "@/tests/support/sync-job";
import { LogReader } from "@/transfer-indexing/domain/protocol/log-reader.protocol";
import { TransactionReader } from "@/transfer-indexing/domain/protocol/transaction-reader.protocol";
import { TransactionRepository } from "@/transfer-indexing/domain/repository/transaction.repository";
import { TransferEventRepository } from "@/transfer-indexing/domain/repository/transfer-event.repository";
import { Erc20TransferEventDecoder } from "@/transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("SyncController", () => {
  const targetWalletAddress = "0x" + "a".repeat(40);
  const backfillBody = {
    targetWalletAddress,
    startBlock: 100,
    endBlock: 109,
    batchSize: 10,
  };

  let syncJobRepository: jest.Mocked<SyncJobRepository>;
  let indexedBlockRepository: jest.Mocked<IndexedBlockRepository>;
  let blockReader: jest.Mocked<BlockReader>;
  let logReader: jest.Mocked<LogReader>;
  let controller: SyncController;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    syncJobRepository = {
      create: jest.fn(async (job) => createSyncJob(job)),
      finish: jest.fn(),
      findLatest: jest.fn().mockResolvedValue(null),
      findLastProcessedBlock: jest.fn().mockResolvedValue(null),
      stopInterrupted: jest.fn(),
    };
    indexedBlockRepository = {
      findRanges: jest.fn().mockResolvedValue([]),
      saveBatch: jest.fn(),
    };
    blockReader = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(1000n),
    };
    logReader = { getTransferLogs: jest.fn().mockResolvedValue([]) };

    controller = new SyncController(
      syncJobRepository,
      indexedBlockRepository,
      blockReader,
      logReader,
      {
        getTransactionsByHashes: jest.fn().mockResolvedValue([]),
      } as unknown as TransactionReader,
      new Erc20TransferEventDecoder(),
      {
        count: jest.fn().mockResolvedValue(3),
      } as unknown as TransactionRepository,
      {
        count: jest.fn().mockResolvedValue(2),
      } as unknown as TransferEventRepository,
    );
  });

  afterEach(async () => {
    await controller.stopForwardfill();
    await flush();
    jest.restoreAllMocks();
  });

  it("Backfill 요청이 들어오면 바로 응답하고, 끝나면 COMPLETED로 저장해야 한다.", async () => {
    await expect(controller.backfill(backfillBody)).resolves.toEqual({
      ok: true,
      message: "Backfill started",
    });
    await flush();

    expect(syncJobRepository.finish).toHaveBeenCalledWith(
      expect.any(String),
      "COMPLETED",
    );
  });

  it("Backfill 실행 중 다시 요청하면 중복 실행이 되지 않아야 한다.", async () => {
    let release = () => {};
    logReader.getTransferLogs.mockReturnValue(
      new Promise((resolve) => (release = () => resolve([]))),
    );

    const [first, second] = await Promise.all([
      controller.backfill(backfillBody),
      controller.backfill(backfillBody),
    ]);
    release();

    expect(first.ok).toBe(true);
    expect(second).toEqual({
      ok: false,
      message: "Backfill is already running",
    });
    expect(syncJobRepository.create).toHaveBeenCalledTimes(1);
  });

  it("Backfill이 실패하면 FAILED로 저장하고 다시 실행할 수 있어야 한다.", async () => {
    logReader.getTransferLogs.mockRejectedValueOnce(new Error("rpc failed"));

    await controller.backfill(backfillBody);
    await flush();

    expect(syncJobRepository.finish).toHaveBeenCalledWith(
      expect.any(String),
      "FAILED",
      "rpc failed",
    );
    expect((await controller.getStatus()).errorMessage).toBe("rpc failed");
    expect((await controller.backfill(backfillBody)).ok).toBe(true);
  });

  it.each([
    ["아직 없는 블록", { endBlock: 1001 }],
    ["시작이 더 큰 범위", { startBlock: 110 }],
    ["잘못된 블록 번호", { startBlock: "abc" }],
    ["잘못된 지갑 주소", { targetWalletAddress: "hello" }],
    ["0인 묶음 크기", { batchSize: 0 }],
  ])("%s 요청은 거절하고 다음 요청은 실행해야 한다.", async (_name, wrong) => {
    await expect(
      controller.backfill({ ...backfillBody, ...wrong }),
    ).rejects.toMatchObject({ status: 400 });
    expect(syncJobRepository.create).not.toHaveBeenCalled();

    expect((await controller.backfill(backfillBody)).ok).toBe(true);
  });

  it("작업을 저장하지 못해도 다음 요청은 실행해야 한다.", async () => {
    syncJobRepository.create.mockRejectedValueOnce(new Error("db failed"));

    await expect(controller.backfill(backfillBody)).rejects.toThrow(
      "db failed",
    );
    expect((await controller.backfill(backfillBody)).ok).toBe(true);
  });

  it("처음 하는 Forwardfill은 최신 블록부터 시작해야 한다.", async () => {
    await controller.forwardfill({ targetWalletAddress });

    expect(syncJobRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: JobType.FORWARDFILL,
        startBlock: 1000n,
        pollingIntervalMs: 3000,
      }),
    );
  });

  it("하던 Forwardfill은 이 지갑이 마지막으로 읽은 다음 블록부터 시작해야 한다.", async () => {
    syncJobRepository.findLastProcessedBlock.mockResolvedValue(900n);

    await controller.forwardfill({
      targetWalletAddress,
      pollingIntervalMs: 10,
    });

    expect(syncJobRepository.findLastProcessedBlock).toHaveBeenCalledWith(
      JobType.FORWARDFILL,
      targetWalletAddress,
    );
    expect(syncJobRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ startBlock: 901n }),
    );
  });

  it("Forwardfill을 중지하면 STOPPED로 저장해야 한다.", async () => {
    await controller.forwardfill({
      targetWalletAddress,
      pollingIntervalMs: 1,
    });

    await expect(controller.stopForwardfill()).resolves.toEqual({
      ok: true,
      message: "Forwardfill stop requested",
    });
    await flush();

    expect(syncJobRepository.finish).toHaveBeenCalledWith(
      expect.any(String),
      "STOPPED",
    );
  });

  it("Forwardfill이 실행 중이 아니면 stop 요청 시 실패 응답을 반환해야 한다.", async () => {
    await expect(controller.stopForwardfill()).resolves.toEqual({
      ok: false,
      message: "Forwardfill is not running",
    });
  });

  it("status 조회 시 진행 상황과 저장된 데이터 개수를 반환해야 한다.", async () => {
    syncJobRepository.findLatest.mockImplementation(async (type) =>
      type === JobType.BACKFILL
        ? createSyncJob({ lastProcessedBlock: 129n })
        : null,
    );

    await expect(controller.getStatus()).resolves.toMatchObject({
      latestBlock: 1000,
      backfill: {
        status: "IDLE",
        startBlock: 100,
        endBlock: 159,
        batchSize: 10,
        lastProcessedBlock: 129,
      },
      forwardfill: { status: "IDLE", lastProcessedBlock: null },
      savedTransactionCount: 3,
      savedTransferEventCount: 2,
      errorMessage: null,
    });
  });
});
