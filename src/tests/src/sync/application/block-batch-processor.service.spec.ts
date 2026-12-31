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

  const signal = new AbortController().signal;
  const onProgress = jest.fn();

  let transferEventService: jest.Mocked<TransferEventService>;
  let indexedBlockRepository: jest.Mocked<IndexedBlockRepository>;
  let processor: BlockBatchProcessor;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    transferEventService = {
      collectByBlockRange: jest
        .fn()
        .mockResolvedValue({ transactions: [], transferEvents: [] }),
      collectByBlockHash: jest
        .fn()
        .mockResolvedValue({ transactions: [], transferEvents: [] }),
    } as unknown as jest.Mocked<TransferEventService>;
    onProgress.mockReset();
    indexedBlockRepository = {
      findRanges: jest.fn(),
      saveBatch: jest.fn().mockResolvedValue(true),
      findRecentBlocks: jest.fn(),
      rollbackAfter: jest.fn(),
    };
    processor = new BlockBatchProcessor(
      transferEventService,
      indexedBlockRepository,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it("전송 기록과 읽은 구간을 한 번에 저장해야 한다.", async () => {
    await expect(processor.process(job, batches[0]!)).resolves.toBe(true);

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

    await processor.processAll(job, batches, { signal, onProgress });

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

    await expect(processor.processAll(job, batches, { signal, onProgress })).rejects.toThrow(
      "rpc failed",
    );

    const savedRanges = indexedBlockRepository.saveBatch.mock.calls.map(
      ([, batch]) => batch.range,
    );
    expect(savedRanges).toEqual([batches[0], batches[2]]);
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it("블록 하나를 해시로 읽고 블록 정보와 함께 저장해야 한다.", async () => {
    const header = { number: 5n, hash: "0x05", parentHash: "0x04" };

    await expect(processor.processBlock(job, header)).resolves.toBe(true);

    expect(transferEventService.collectByBlockHash).toHaveBeenCalledWith(
      header,
    );
    expect(indexedBlockRepository.saveBatch).toHaveBeenCalledWith(job, {
      range: { fromBlock: 5n, toBlock: 5n },
      transactions: [],
      transferEvents: [],
      header,
    });
  });

  it("저장하지 않았으면 false를 돌려주고 로그를 남기지 않아야 한다.", async () => {
    indexedBlockRepository.saveBatch.mockResolvedValue(false);

    await expect(processor.process(job, batches[0]!)).resolves.toBe(false);

    expect(Logger.prototype.log).not.toHaveBeenCalled();
  });

  it("묶음을 저장할 때마다 진행을 알려야 한다.", async () => {
    await processor.processAll(job, batches, { signal, onProgress });

    expect(onProgress).toHaveBeenCalledTimes(2);
  });

  it("중단을 요청하면 다음 묶음을 시작하지 않아야 한다.", async () => {
    const controller = new AbortController();
    onProgress.mockImplementation(async () => controller.abort());

    await processor.processAll(job, batches, {
      signal: controller.signal,
      onProgress,
    });

    expect(indexedBlockRepository.saveBatch).toHaveBeenCalledTimes(3);
  });

  it("저장하지 않은 배치가 있으면 에러가 발생해야 한다.", async () => {
    indexedBlockRepository.saveBatch.mockResolvedValue(false);

    await expect(
      processor.processAll(job, batches, { signal, onProgress }),
    ).rejects.toThrow("Batch was not saved");

    expect(onProgress).not.toHaveBeenCalled();
  });

  it("concurrency가 0 이하면 에러가 발생해야 한다.", async () => {
    await expect(processor.processAll(job, batches, { signal, onProgress, concurrency: 0 })).rejects.toThrow(
      "concurrency must be greater than 0",
    );
  });
});
