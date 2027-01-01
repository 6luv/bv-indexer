import { JobType } from "@/shared/types/job-type.enum";
import { GetSyncJobsService } from "@/sync/application/get-sync-jobs.service";
import { SyncJobRunner } from "@/sync/application/sync-job-runner.service";
import { VisitorSyncService } from "@/sync/application/visitor-sync.service";
import { toOwnerHash } from "@/shared/visitor";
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
  let visitorSync: jest.Mocked<VisitorSyncService>;
  let createChainReaders: jest.Mock;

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
      getLatestBlock: jest.fn().mockResolvedValue({
        number: 1000n,
        timestamp: new Date("2027-01-01T05:30:00Z"),
      }),
      getFinalizedBlockNumber: jest.fn().mockResolvedValue(930n),
      getBlockHeader: jest.fn(),
    };

    visitorSync = {
      start: jest.fn().mockResolvedValue(createSyncJob()),
      run: jest.fn().mockResolvedValue(createSyncJob()),
      stopAbandoned: jest.fn(),
    } as unknown as jest.Mocked<VisitorSyncService>;
    createChainReaders = jest.fn().mockReturnValue({
      blockReader,
      checkConnection: jest.fn(),
    });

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
      visitorSync,
      createChainReaders,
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
      needsApiKey: false,
      rpcConnected: true,
      latestBlock: 1000,
      latestBlockTime: "2027-01-01T05:30:00.000Z",
      transactionCount: 3,
      transferCount: 2,
    });
  });

  it("RPC가 끊겨도 저장된 개수를 보여 줘야 한다.", async () => {
    blockReader.getLatestBlock.mockRejectedValue(new Error("down"));

    await expect(controller.getStatus()).resolves.toMatchObject({
      rpcConnected: false,
      latestBlock: null,
      latestBlockTime: null,
      transferCount: 2,
    });
  });

  it("RPC가 응답하지 않으면 3초만 기다려야 한다.", async () => {
    jest.useFakeTimers();
    blockReader.getLatestBlock.mockReturnValue(new Promise(() => {}));

    const status = controller.getStatus();
    await jest.advanceTimersByTimeAsync(3000);

    await expect(status).resolves.toMatchObject({ rpcConnected: false });
    jest.useRealTimers();
  });

  describe("공개 서버", () => {
    const visitorId = "11111111-1111-4111-8111-111111111111";
    const headers = {
      "x-infura-key": "a".repeat(32),
      "x-visitor-id": visitorId,
    };
    const { id } = createSyncJob();

    beforeEach(() => {
      process.env.VISITOR_MODE = "true";
    });
    afterEach(() => {
      delete process.env.VISITOR_MODE;
    });

    it("방문자가 넣은 키로 작업을 시작해야 한다.", async () => {
      await controller.backfill(backfillBody, headers);

      expect(createChainReaders).toHaveBeenCalledWith("a".repeat(32));
      expect(visitorSync.start).toHaveBeenCalledWith(
        expect.objectContaining({ startBlock: 100n }),
        toOwnerHash(visitorId),
      );
      expect(syncJobRunner.start).not.toHaveBeenCalled();
    });

    it.each([undefined, "", "a".repeat(31), "../" + "a".repeat(29)])(
      "키가 %p이면 거절해야 한다.",
      async (key) => {
        await expect(
          controller.backfill(backfillBody, { ...headers, "x-infura-key": key }),
        ).rejects.toMatchObject({ status: 400, response: { field: "apiKey" } });
        expect(createChainReaders).not.toHaveBeenCalled();
      },
    );

    it("10,000블록보다 넓은 범위는 거절해야 한다.", async () => {
      blockReader.getFinalizedBlockNumber.mockResolvedValue(50_000n);
      const body = { ...backfillBody, startBlock: 1, endBlock: 10_001 };
      await expect(controller.backfill(body, headers)).rejects.toMatchObject({
        status: 400,
      });
      await controller.backfill({ ...body, endBlock: 10_000 }, headers);
      expect(visitorSync.start).toHaveBeenCalledTimes(1);
    });

    it("너무 오래 쉰 지갑은 최신 블록부터 시작해야 한다.", async () => {
      blockReader.getLatestBlockNumber.mockResolvedValue(50_000n);
      syncJobRepository.findLastProcessedBlock.mockResolvedValue(900n);

      await controller.forwardfill({ targetWalletAddress }, headers);

      expect(visitorSync.start).toHaveBeenCalledWith(
        expect.objectContaining({ startBlock: 50_000n }),
        expect.any(String),
      );
    });

    it.each([
      ["다른 방문자의 작업", toOwnerHash("22222222-2222-4222-8222-222222222222")],
      ["주인이 없는 작업", null],
    ])("%s은 실행하거나 중지할 수 없어야 한다.", async (_name, ownerHash) => {
      syncJobRepository.findById.mockResolvedValue(createSyncJob({ ownerHash }));

      await expect(controller.runJob(id, headers)).rejects.toMatchObject({
        status: 404,
      });
      await expect(controller.stopJob(id, headers)).rejects.toMatchObject({
        status: 404,
      });
      expect(visitorSync.run).not.toHaveBeenCalled();
    });
  });
});
