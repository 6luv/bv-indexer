import { JobType } from "@/shared/types/job-type.enum";
import { BlockBatchProcessor } from "@/sync/application/block-batch-processor.service";
import { RunForwardfillService } from "@/sync/application/run-forwardfill.service";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { createSyncJob } from "@/tests/support/sync-job";

describe("RunForwardfillService", () => {
  const job = createSyncJob({
    type: JobType.FORWARDFILL,
    startBlock: 101n,
    endBlock: null,
    batchSize: null,
  });

  let blockReader: jest.Mocked<BlockReader>;
  let blockBatchProcessor: jest.Mocked<BlockBatchProcessor>;
  let service: RunForwardfillService;

  beforeEach(() => {
    blockReader = { getLatestBlockNumber: jest.fn() };
    blockBatchProcessor = {
      process: jest.fn(),
    } as unknown as jest.Mocked<BlockBatchProcessor>;
    service = new RunForwardfillService(blockReader, 1, blockBatchProcessor);
  });

  it("시작 블록부터 최신 블록까지 빠짐없이 처리하고 새 블록을 이어서 처리해야 한다.", async () => {
    blockReader.getLatestBlockNumber
      .mockResolvedValueOnce(102n)
      .mockResolvedValueOnce(102n)
      .mockResolvedValue(103n);
    blockBatchProcessor.process.mockImplementation(async (_job, range) => {
      if (range.toBlock === 103n) service.stop();
    });

    await service.runForwardfill(job);

    expect(
      blockBatchProcessor.process.mock.calls.map(([, range]) => range),
    ).toEqual([
      { fromBlock: 101n, toBlock: 101n },
      { fromBlock: 102n, toBlock: 102n },
      { fromBlock: 103n, toBlock: 103n },
    ]);
  });

  it("처리할 새 블록이 없으면 BlockBatchProcessor를 호출하지 않아야 한다.", async () => {
    blockReader.getLatestBlockNumber.mockImplementation(async () => {
      service.stop();
      return 100n;
    });

    await service.runForwardfill(job);

    expect(blockBatchProcessor.process).not.toHaveBeenCalled();
  });

  it("stop이 호출되면 남은 블록을 처리하지 않고 중단해야 한다.", async () => {
    blockReader.getLatestBlockNumber.mockResolvedValue(105n);
    blockBatchProcessor.process.mockImplementation(async () => service.stop());

    await service.runForwardfill(job);

    expect(blockBatchProcessor.process).toHaveBeenCalledTimes(1);
  });
});
