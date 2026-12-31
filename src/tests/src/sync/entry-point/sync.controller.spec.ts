import { JobType } from "@/shared/types/job-type.enum";
import { SyncJobRunner } from "@/sync/application/sync-job-runner.service";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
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
      start: jest.fn(),
      stop: jest.fn(),
    } as unknown as jest.Mocked<SyncJobRunner>;
    syncJobRepository = {
      findLatest: jest.fn().mockResolvedValue(null),
      findLastProcessedBlock: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<SyncJobRepository>;
    blockReader = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(1000n),
      getFinalizedBlockNumber: jest.fn().mockResolvedValue(930n),
      getBlockHeader: jest.fn(),
    };

    controller = new SyncController(
      syncJobRunner,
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
    await expect(controller.backfill(backfillBody)).resolves.toEqual({
      ok: true,
      message: "Backfill started",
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
  ])("%s 요청은 거절해야 한다.", async (_name, wrong, field) => {
    await expect(
      controller.backfill({ ...backfillBody, ...wrong }),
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

  it("지갑을 넣으면 그 지갑의 Forwardfill만 중지해야 한다.", async () => {
    syncJobRunner.stop.mockReturnValue(1);

    await controller.stopForwardfill({ targetWalletAddress });
    await controller.stopForwardfill({});

    expect(syncJobRunner.stop).toHaveBeenNthCalledWith(1, {
      type: JobType.FORWARDFILL,
      walletAddress: targetWalletAddress,
    });
    expect(syncJobRunner.stop).toHaveBeenNthCalledWith(2, {
      type: JobType.FORWARDFILL,
    });
  });

  it("중지할 Forwardfill이 없으면 404로 응답해야 한다.", async () => {
    syncJobRunner.stop.mockReturnValue(0);

    await expect(controller.stopForwardfill({})).rejects.toMatchObject({
      status: 404,
    });
  });

  it("RPC가 끊겨도 저장된 진행 상황을 보여 줘야 한다.", async () => {
    blockReader.getLatestBlockNumber.mockRejectedValue(new Error("down"));
    syncJobRepository.findLatest.mockImplementation(async (type) =>
      type === JobType.BACKFILL
        ? createSyncJob({
            status: "RETRYING",
            lastProcessedBlock: 129n,
            lastError: "RPC request failed",
          })
        : null,
    );

    await expect(controller.getStatus()).resolves.toMatchObject({
      latestBlock: null,
      backfill: {
        status: "RETRYING",
        startBlock: 100,
        endBlock: 159,
        lastProcessedBlock: 129,
      },
      forwardfill: { status: "IDLE", lastProcessedBlock: null },
      savedTransactionCount: 3,
      savedTransferEventCount: 2,
      errorMessage: "RPC request failed",
    });
  });
});
