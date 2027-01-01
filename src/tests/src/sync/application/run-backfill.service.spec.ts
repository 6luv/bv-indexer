import { BlockBatchProcessor } from "@/sync/application/block-batch-processor.service";
import { ChainReorgService } from "@/sync/application/chain-reorg.service";
import { RunBackfillService } from "@/sync/application/run-backfill.service";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";
import { createSyncJob } from "@/tests/support/sync-job";

describe("RunBackfillService", () => {
  const signal = new AbortController().signal;
  const onProgress = jest.fn();

  let blockReader: jest.Mocked<BlockReader>;
  let chainReorgService: jest.Mocked<ChainReorgService>;
  let indexedBlockRepository: jest.Mocked<IndexedBlockRepository>;
  let blockBatchProcessor: jest.Mocked<BlockBatchProcessor>;
  let runBackfillService: RunBackfillService;

  beforeEach(() => {
    indexedBlockRepository = {
      findRanges: jest.fn().mockResolvedValue([]),
      saveBatch: jest.fn(),
      findRecentBlocks: jest.fn(),
      rollbackAfter: jest.fn(),
    };
    blockReader = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(500n),
      getLatestBlock: jest.fn().mockResolvedValue({
        number: 500n,
        timestamp: new Date("2027-01-01T05:30:00Z"),
      }),
      getFinalizedBlockNumber: jest.fn(),
      getBlockHeader: jest.fn(),
    };
    chainReorgService = {
      rollbackIfReorged: jest.fn().mockResolvedValue(false),
    } as unknown as jest.Mocked<ChainReorgService>;
    blockBatchProcessor = {
      processAll: jest.fn(),
    } as unknown as jest.Mocked<BlockBatchProcessor>;

    runBackfillService = new RunBackfillService(
      indexedBlockRepository,
      blockReader,
      chainReorgService,
      blockBatchProcessor,
    );
  });

  it("읽은 구간이 없으면 전체를 batchSize 단위로 나눠 처리해야 한다.", async () => {
    const job = createSyncJob({ startBlock: 1n, endBlock: 25n });
    indexedBlockRepository.findRanges.mockResolvedValue([]);

    await runBackfillService.run(job, signal, onProgress);

    expect(indexedBlockRepository.findRanges).toHaveBeenCalledWith(
      job.walletAddress,
    );
    expect(blockBatchProcessor.processAll).toHaveBeenCalledWith(job, [
      { fromBlock: 1n, toBlock: 10n },
      { fromBlock: 11n, toBlock: 20n },
      { fromBlock: 21n, toBlock: 25n },
    ], { signal, onProgress });
  });

  it("이미 읽은 구간은 건너뛰고 앞뒤의 빠진 구간만 처리해야 한다.", async () => {
    const job = createSyncJob({ startBlock: 1n, endBlock: 30n });
    indexedBlockRepository.findRanges.mockResolvedValue([
      { fromBlock: 6n, toBlock: 25n },
    ]);

    await runBackfillService.run(job, signal, onProgress);

    expect(blockBatchProcessor.processAll).toHaveBeenCalledWith(job, [
      { fromBlock: 1n, toBlock: 5n },
      { fromBlock: 26n, toBlock: 30n },
    ], { signal, onProgress });
  });

  it("모두 읽었으면 처리할 배치가 없어야 한다.", async () => {
    const job = createSyncJob();
    indexedBlockRepository.findRanges.mockResolvedValue([
      { fromBlock: 1n, toBlock: 500n },
    ]);

    await runBackfillService.run(job, signal, onProgress);

    expect(blockBatchProcessor.processAll).toHaveBeenCalledWith(
      job,
      [],
      { signal, onProgress },
    );
  });

  it("바뀐 블록을 되돌린 뒤에 읽은 구간을 조회해야 한다.", async () => {
    await runBackfillService.run(createSyncJob(), signal, onProgress);

    expect(chainReorgService.rollbackIfReorged).toHaveBeenCalledWith(500n);
    expect(
      chainReorgService.rollbackIfReorged.mock.invocationCallOrder[0],
    ).toBeLessThan(
      indexedBlockRepository.findRanges.mock.invocationCallOrder[0]!,
    );
  });

  it("종료 블록이 없는 작업이면 에러가 발생해야 한다.", async () => {
    await expect(
      runBackfillService.run(
        createSyncJob({ endBlock: null }),
        signal,
        onProgress,
      ),
    ).rejects.toThrow("Backfill job requires endBlock and batchSize");
  });
});
