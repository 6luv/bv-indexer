import { BlockBatchProcessor } from "@/sync/application/block-batch-processor.service";
import { RunBackfillService } from "@/sync/application/run-backfill.service";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";
import { createSyncJob } from "@/tests/support/sync-job";

describe("RunBackfillService", () => {
  let indexedBlockRepository: jest.Mocked<IndexedBlockRepository>;
  let blockBatchProcessor: jest.Mocked<BlockBatchProcessor>;
  let runBackfillService: RunBackfillService;

  beforeEach(() => {
    indexedBlockRepository = { findRanges: jest.fn(), saveBatch: jest.fn() };
    blockBatchProcessor = {
      processAll: jest.fn(),
    } as unknown as jest.Mocked<BlockBatchProcessor>;

    runBackfillService = new RunBackfillService(
      indexedBlockRepository,
      blockBatchProcessor,
    );
  });

  it("읽은 구간이 없으면 전체를 batchSize 단위로 나눠 처리해야 한다.", async () => {
    const job = createSyncJob({ startBlock: 1n, endBlock: 25n });
    indexedBlockRepository.findRanges.mockResolvedValue([]);

    await runBackfillService.runBackfill(job);

    expect(indexedBlockRepository.findRanges).toHaveBeenCalledWith(
      job.walletAddress,
    );
    expect(blockBatchProcessor.processAll).toHaveBeenCalledWith(job, [
      { fromBlock: 1n, toBlock: 10n },
      { fromBlock: 11n, toBlock: 20n },
      { fromBlock: 21n, toBlock: 25n },
    ]);
  });

  it("이미 읽은 구간은 건너뛰고 앞뒤의 빠진 구간만 처리해야 한다.", async () => {
    const job = createSyncJob({ startBlock: 1n, endBlock: 30n });
    indexedBlockRepository.findRanges.mockResolvedValue([
      { fromBlock: 6n, toBlock: 25n },
    ]);

    await runBackfillService.runBackfill(job);

    expect(blockBatchProcessor.processAll).toHaveBeenCalledWith(job, [
      { fromBlock: 1n, toBlock: 5n },
      { fromBlock: 26n, toBlock: 30n },
    ]);
  });

  it("모두 읽었으면 처리할 배치가 없어야 한다.", async () => {
    const job = createSyncJob();
    indexedBlockRepository.findRanges.mockResolvedValue([
      { fromBlock: 1n, toBlock: 500n },
    ]);

    await runBackfillService.runBackfill(job);

    expect(blockBatchProcessor.processAll).toHaveBeenCalledWith(job, []);
  });

  it("종료 블록이 없는 작업이면 에러가 발생해야 한다.", async () => {
    await expect(
      runBackfillService.runBackfill(createSyncJob({ endBlock: null })),
    ).rejects.toThrow("Backfill job requires endBlock and batchSize");
  });
});
