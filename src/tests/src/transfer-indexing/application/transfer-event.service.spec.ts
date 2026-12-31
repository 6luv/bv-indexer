import { TransferEventIndexerService } from "@/transfer-indexing/application/transfer-event-indexer.service";
import { TransferEventService } from "@/transfer-indexing/application/transfer-event.service";
import { Log } from "@/transfer-indexing/domain/model/log";
import { LogReader } from "@/transfer-indexing/domain/protocol/log-reader.protocol";

describe("TransferEventService", () => {
  const walletAddress = "0x" + "1".repeat(40);

  let logReader: jest.Mocked<LogReader>;
  let transferEventIndexerService: jest.Mocked<TransferEventIndexerService>;
  let transferEventService: TransferEventService;

  beforeEach(() => {
    logReader = { getTransferLogs: jest.fn() };

    transferEventIndexerService = {
      collectFromLogs: jest.fn(),
    } as unknown as jest.Mocked<TransferEventIndexerService>;

    transferEventService = new TransferEventService(
      logReader,
      transferEventIndexerService,
      walletAddress,
    );
  });

  it("대상 지갑의 로그만 조회한 뒤 TransferEventIndexer에 전달해야 한다.", async () => {
    // Given
    const logs = [
      Log.create(
        "0x" + "a".repeat(40),
        ["0x" + "d".repeat(64)],
        "0x01",
        100n,
        1,
        "0x" + "b".repeat(64),
        0,
      ),
    ];
    const collected = { transactions: [], transferEvents: [] };
    logReader.getTransferLogs.mockResolvedValue(logs);
    transferEventIndexerService.collectFromLogs.mockResolvedValue(collected);

    // When
    const result = await transferEventService.collectByBlockRange(100n, 110n);

    // Then
    expect(logReader.getTransferLogs).toHaveBeenCalledWith(
      100n,
      110n,
      walletAddress,
    );
    expect(transferEventIndexerService.collectFromLogs).toHaveBeenCalledWith(
      logs,
    );
    expect(result).toBe(collected);
  });

  it("fromBlock이 toBlock보다 크면 에러가 발생해야 한다.", async () => {
    await expect(
      transferEventService.collectByBlockRange(110n, 100n),
    ).rejects.toThrow("fromBlock must be less than or equal to toBlock");

    expect(logReader.getTransferLogs).not.toHaveBeenCalled();
  });
});
