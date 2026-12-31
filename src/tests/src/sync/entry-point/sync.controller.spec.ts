import { JobType } from "@/shared/types/job-type.enum";
import { GetSyncJobsService } from "@/sync/application/get-sync-jobs.service";
import { SyncJobRunner } from "@/sync/application/sync-job-runner.service";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";
import { SyncJobRepository } from "@/sync/domain/repository/sync-job.repository";
import { SyncController } from "@/sync/entry-point/sync.controller";
import { createSyncJob } from "@/tests/support/sync-job";
import { TransactionRepository } from "@/transfer-indexing/domain/repository/transaction.repository";
import { TransferEventRepository } from "@/transfer-indexing/domain/repository/transfer-event.repository";

describe("SyncController", () => {
  const targetWalletAddress = "0x" + "a".repeat(40);
  const backfillBody = {
    targetWalletAddress,
    startBlock: 100,
    endBlock: 109,
    batchSize: 10,
  };

  let syncJobRunner: jest.Mocked<SyncJobRunner>;
  let syncJobRepository: jest.Mocked<SyncJobRepository>;
  let blockReader: jest.Mocked<BlockReader>;
  let controller: SyncController;

  beforeEach(() => {
    syncJobRunner = {
      start: jest.fn().mockResolvedValue(createSyncJob()),
      stop: jest.fn(),
    } as unknown as jest.Mocked<SyncJobRunner>;
    syncJobRepository = {
      findRecent: jest.fn().mockResolvedValue([]),
      findById: jest.fn().mockResolvedValue(createSyncJob()),
      findLastProcessedBlock: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<SyncJobRepository>;
    blockReader = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(1000n),
      getFinalizedBlockNumber: jest.fn().mockResolvedValue(930n),
      getBlockHeader: jest.fn(),
    };

    controller = new SyncController(
      syncJobRunner,
      new GetSyncJobsService(syncJobRepository, {
        findRanges: jest
          .fn()
          .mockResolvedValue([{ fromBlock: 100n, toBlock: 129n }]),
      } as unknown as IndexedBlockRepository),
      syncJobRepository,
      blockReader,
      {
        count: jest.fn().mockResolvedValue(3),
      } as unknown as TransactionRepository,
      {
        count: jest.fn().mockResolvedValue(2),
      } as unknown as TransferEventRepository,
    );
  });

  it("Backfill 요청이 들어오면 작업을 시작해야 한다.", async () => {
    await expect(controller.backfill(backfillBody)).resolves.toMatchObject({
      type: JobType.BACKFILL,
      status: "RUNNING",
      startBlock: 100,
      endBlock: 159,
      progressPercent: 50,
    });
    expect(syncJobRunner.start).toHaveBeenCalledWith({
      type: JobType.BACKFILL,
      walletAddress: targetWalletAddress,
      startBlock: 100n,
      endBlock: 109n,
      batchSize: 10,
      pollingIntervalMs: null,
    });
  });

  it.each([
    ["확정되지 않은 블록", { endBlock: 931 }, "endBlock"],
    ["시작이 더 큰 범위", { startBlock: 110 }, "startBlock"],
    ["잘못된 블록 번호", { startBlock: "abc" }, "startBlock"],
    ["잘못된 지갑 주소", { targetWalletAddress: "hello" }, "targetWalletAddress"],
    ["0인 묶음 크기", { batchSize: 0 }, "batchSize"],
    ["너무 큰 묶음 크기", { batchSize: 10_001 }, "batchSize"],
  ])("%s 요청은 거절해야 한다.", async (_name, wrong, field) => {
    await expect(
      controller.backfill({ ...backfillBody, ...wrong } as object),
    ).rejects.toMatchObject({ status: 400, response: { field } });
    expect(syncJobRunner.start).not.toHaveBeenCalled();
  });

  it("처음 하는 Forwardfill은 최신 블록부터 시작해야 한다.", async () => {
    await controller.forwardfill({ targetWalletAddress });

    expect(syncJobRunner.start).toHaveBeenCalledWith(
      expect.objectContaining({
        type: JobType.FORWARDFILL,
        startBlock: 1000n,
        pollingIntervalMs: 3000,
      }),
    );
  });

  it("하던 Forwardfill은 이 지갑이 마지막으로 읽은 다음 블록부터 시작해야 한다.", async () => {
    syncJobRepository.findLastProcessedBlock.mockResolvedValue(900n);

    await controller.forwardfill({ targetWalletAddress });

    expect(syncJobRepository.findLastProcessedBlock).toHaveBeenCalledWith(
      JobType.FORWARDFILL,
      targetWalletAddress,
    );
    expect(syncJobRunner.start).toHaveBeenCalledWith(
      expect.objectContaining({ startBlock: 901n }),
    );
  });

  it("작업을 중지해야 한다.", async () => {
    syncJobRunner.stop.mockReturnValue(true);
    const { id } = createSyncJob();

    await expect(controller.stopJob(id)).resolves.toMatchObject({ id });
    expect(syncJobRunner.stop).toHaveBeenCalledWith(id);
  });

  it("없는 작업은 404, 이미 끝난 작업은 409, 잘못된 id는 400으로 거절해야 한다.", async () => {
    const { id } = createSyncJob();
    syncJobRunner.stop.mockReturnValue(false);
    await expect(controller.stopJob(id)).rejects.toMatchObject({ status: 409 });

    syncJobRepository.findById.mockResolvedValue(null);
    await expect(controller.stopJob(id)).rejects.toMatchObject({ status: 404 });
    await expect(controller.stopJob("abc")).rejects.toMatchObject({
      status: 400,
    });
  });

  it("작업마다 지갑, 진행률, 오류를 보여 줘야 한다.", async () => {
    syncJobRepository.findRecent.mockResolvedValue([
      createSyncJob({ status: "RETRYING", lastError: "RPC request failed" }),
      createSyncJob({
        type: JobType.FORWARDFILL,
        endBlock: null,
        lastProcessedBlock: 1000n,
      }),
    ]);

    const { items } = await controller.getJobs();

    expect(items).toMatchObject([
      {
        type: JobType.BACKFILL,
        status: "RETRYING",
        walletAddress: targetWalletAddress,
        progressPercent: 50,
        errorMessage: "RPC request failed",
      },
      {
        type: JobType.FORWARDFILL,
        lastProcessedBlock: 1000,
        progressPercent: null,
        errorMessage: null,
      },
    ]);
  });

  it("RPC 연결과 최신 블록, 저장된 개수를 보여 줘야 한다.", async () => {
    await expect(controller.getStatus()).resolves.toEqual({
      rpcConnected: true,
      latestBlock: 1000,
      transactionCount: 3,
      transferCount: 2,
    });
  });

  it("RPC가 끊겨도 저장된 개수를 보여 줘야 한다.", async () => {
    blockReader.getLatestBlockNumber.mockRejectedValue(new Error("down"));

    await expect(controller.getStatus()).resolves.toMatchObject({
      rpcConnected: false,
      latestBlock: null,
      transferCount: 2,
    });
  });

  it("RPC가 응답하지 않으면 3초만 기다려야 한다.", async () => {
    jest.useFakeTimers();
    blockReader.getLatestBlockNumber.mockReturnValue(new Promise(() => {}));

    const status = controller.getStatus();
    await jest.advanceTimersByTimeAsync(3000);

    await expect(status).resolves.toMatchObject({ rpcConnected: false });
    jest.useRealTimers();
  });
});
