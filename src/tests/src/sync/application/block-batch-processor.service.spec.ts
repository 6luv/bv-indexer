import { Logger } from "@nestjs/common";
import { BlockBatchProcessor } from "@/sync/application/block-batch-processor.service";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";
import { createSyncJob } from "@/tests/support/sync-job";
import { TransferEventService } from "@/transfer-indexing/application/transfer-event.service";

describe("BlockBatchProcessor", () => {
  const job = createSyncJob();
  const batches = [1n, 11n, 21n, 31n].map((fromBlock) => ({
    fromBlock,
    toBlock: fromBlock + 9n,
  }));

  let transferEventService: jest.Mocked<TransferEventService>;
  let indexedBlockRepository: jest.Mocked<IndexedBlockRepository>;
  let processor: BlockBatchProcessor;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    transferEventService = {
      collectByBlockRange: jest
        .fn()
        .mockResolvedValue({ transactions: [], transferEvents: [] }),
    } as unknown as jest.Mocked<TransferEventService>;
    indexedBlockRepository = { findRanges: jest.fn(), saveBatch: jest.fn() };
    processor = new BlockBatchProcessor(
      transferEventService,
      indexedBlockRepository,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it("전송 기록과 읽은 구간을 한 번에 저장해야 한다.", async () => {
    await processor.process(job, batches[0]!);

    expect(indexedBlockRepository.saveBatch).toHaveBeenCalledTimes(1);
    expect(indexedBlockRepository.saveBatch).toHaveBeenCalledWith(job, {
      range: batches[0],
      transactions: [],
      transferEvents: [],
    });
  });

  it("concurrency 개수만큼만 동시에 시작해야 한다.", async () => {
    let running = 0;
    let maxRunning = 0;
    transferEventService.collectByBlockRange.mockImplementation(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      return { transactions: [], transferEvents: [] };
    });

    await processor.processAll(job, batches, 3);

    expect(maxRunning).toBe(3);
    expect(indexedBlockRepository.saveBatch).toHaveBeenCalledTimes(4);
  });

  it("하나가 실패하면 함께 시작한 배치만 저장하고 다음 배치는 시작하지 않아야 한다.", async () => {
    transferEventService.collectByBlockRange.mockImplementation(
      async (fromBlock) => {
        if (fromBlock === 11n) throw new Error("rpc failed");
        return { transactions: [], transferEvents: [] };
      },
    );

    await expect(processor.processAll(job, batches, 3)).rejects.toThrow(
      "rpc failed",
    );

    const savedRanges = indexedBlockRepository.saveBatch.mock.calls.map(
      ([, batch]) => batch.range,
    );
    expect(savedRanges).toEqual([batches[0], batches[2]]);
  });

  it("concurrency가 0 이하면 에러가 발생해야 한다.", async () => {
    await expect(processor.processAll(job, batches, 0)).rejects.toThrow(
      "concurrency must be greater than 0",
    );
  });
});
