import { JobType } from "@/shared/types/job-type.enum";
import { BlockBatchProcessor } from "@/sync/application/block-batch-processor.service";
import { ChainReorgService } from "@/sync/application/chain-reorg.service";
import { RunForwardfillService } from "@/sync/application/run-forwardfill.service";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { SyncJobRepository } from "@/sync/domain/repository/sync-job.repository";
import { createSyncJob } from "@/tests/support/sync-job";

const headerOf = (number: bigint) => ({
  number,
  hash: `0x${number}`,
  parentHash: `0x${number - 1n}`,
});

describe("RunForwardfillService", () => {
  const job = createSyncJob({
    type: JobType.FORWARDFILL,
    startBlock: 101n,
    endBlock: null,
    batchSize: null,
    pollingIntervalMs: 1,
  });

  let lastProcessedBlock: bigint | null;
  let controller: AbortController;
  let onProgress: jest.Mock;
  let blockReader: jest.Mocked<BlockReader>;
  let syncJobRepository: jest.Mocked<SyncJobRepository>;
  let chainReorgService: jest.Mocked<ChainReorgService>;
  let processor: jest.Mocked<BlockBatchProcessor>;
  let service: RunForwardfillService;

  const processedRanges = () =>
    processor.process.mock.calls.map(([, range]) => range);
  const processedBlocks = () =>
    processor.processBlock.mock.calls.map(([, header]) => header.number);
  const run = () => service.run(job, controller.signal, onProgress);

  beforeEach(() => {
    lastProcessedBlock = null;
    controller = new AbortController();
    // 최신 블록까지 다 읽으면 멈춘다.
    onProgress = jest.fn(async () => {
      if (lastProcessedBlock === (await blockReader.getLatestBlockNumber())) {
        controller.abort();
      }
    });
    blockReader = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(103n),
      getLatestBlock: jest.fn().mockResolvedValue({
        number: 103n,
        timestamp: new Date("2027-01-01T05:30:00Z"),
      }),
      getFinalizedBlockNumber: jest.fn().mockResolvedValue(100n),
      getBlockHeader: jest.fn(async (number) => headerOf(number)),
    };
    syncJobRepository = {
      findById: jest.fn(async () => ({ ...job, lastProcessedBlock })),
    } as unknown as jest.Mocked<SyncJobRepository>;
    chainReorgService = {
      rollbackIfReorged: jest.fn().mockResolvedValue(false),
    } as unknown as jest.Mocked<ChainReorgService>;
    processor = {
      process: jest.fn(async (_job, range) => {
        lastProcessedBlock = range.toBlock;
        return true;
      }),
      processBlock: jest.fn(async (_job, header) => {
        lastProcessedBlock = header.number;
        return true;
      }),
    } as unknown as jest.Mocked<BlockBatchProcessor>;
    service = new RunForwardfillService(
      blockReader,
      syncJobRepository,
      chainReorgService,
      processor,
    );
  });

  it("확정되지 않은 블록은 시작 블록부터 하나씩 처리해야 한다.", async () => {
    await run();

    expect(processedBlocks()).toEqual([101n, 102n, 103n]);
    expect(processor.process).not.toHaveBeenCalled();
    expect(chainReorgService.rollbackIfReorged).toHaveBeenCalledWith(
      103n,
      headerOf(101n),
    );
    expect(onProgress.mock.calls).toEqual([["SAVED"], ["SAVED"], ["SAVED"]]);
  });

  it("확정된 블록은 100개씩 읽고 그다음부터 하나씩 처리해야 한다.", async () => {
    blockReader.getLatestBlockNumber.mockResolvedValue(252n);
    blockReader.getFinalizedBlockNumber.mockResolvedValue(250n);

    await run();

    expect(processedRanges()).toEqual([
      { fromBlock: 101n, toBlock: 200n },
      { fromBlock: 201n, toBlock: 250n },
    ]);
    expect(processedBlocks()).toEqual([251n, 252n]);
    expect(chainReorgService.rollbackIfReorged).toHaveBeenNthCalledWith(
      1,
      252n,
    );
  });

  it("저장된 진행 위치 다음 블록부터 이어서 처리해야 한다.", async () => {
    lastProcessedBlock = 102n;

    await run();

    expect(processedBlocks()).toEqual([103n]);
  });

  it("되돌린 뒤에는 진행 위치를 다시 읽어 처리해야 한다.", async () => {
    lastProcessedBlock = 102n;
    chainReorgService.rollbackIfReorged.mockImplementationOnce(async () => {
      lastProcessedBlock = 101n;
      return true;
    });

    await run();

    expect(processedBlocks()).toEqual([102n, 103n]);
  });

  it("확정된 구간을 읽기 전에 되돌렸으면 그 구간을 처리하지 않아야 한다.", async () => {
    lastProcessedBlock = 110n;
    blockReader.getLatestBlockNumber.mockResolvedValue(120n);
    blockReader.getFinalizedBlockNumber.mockResolvedValue(120n);
    chainReorgService.rollbackIfReorged.mockImplementationOnce(async () => {
      lastProcessedBlock = 105n;
      return true;
    });

    await run();

    expect(processedRanges()).toEqual([{ fromBlock: 106n, toBlock: 120n }]);
  });

  it("저장하지 않았으면 진행으로 보지 않고 다시 시도해야 한다.", async () => {
    lastProcessedBlock = 102n;
    processor.processBlock.mockResolvedValueOnce(false);

    await run();

    expect(processedBlocks()).toEqual([103n, 103n]);
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it("새 블록이 없으면 진행을 알리고 기다려야 한다.", async () => {
    lastProcessedBlock = 103n;

    await run();

    expect(onProgress.mock.calls).toEqual([["IDLE"]]);
    expect(processor.processBlock).not.toHaveBeenCalled();
  });

  it("새 블록을 기다리는 중에 중단하면 바로 끝나야 한다.", async () => {
    lastProcessedBlock = 103n;
    job.pollingIntervalMs = 3_600_000;
    onProgress.mockImplementation(async () => {
      setImmediate(() => controller.abort());
    });

    await run();
    job.pollingIntervalMs = 1;

    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it("작업이 없으면 에러가 발생해야 한다.", async () => {
    syncJobRepository.findById.mockResolvedValue(null);

    await expect(run()).rejects.toThrow("Sync job not found");
  });
});
