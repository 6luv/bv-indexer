import {
  TransferQueryRepository,
  TransferRecord,
} from "@/transfer-query/domain/transfer-query.repository";
import { TransferController } from "@/transfer-query/entry-point/transfer.controller";

describe("TransferController", () => {
  const wallet = "0x" + "a".repeat(40);
  const other = "0x" + "b".repeat(40);
  const token = {
    address: "0x" + "c".repeat(40),
    name: null,
    symbol: "TKN",
    decimals: 18,
  };
  const record = (overrides: Partial<TransferRecord> = {}): TransferRecord => ({
    transactionHash: "0x" + "1".repeat(64),
    logIndex: 3,
    blockNumber: 100n,
    blockTimestamp: 1_700_000_000n,
    fromAddress: wallet,
    toAddress: other,
    value: "1" + "0".repeat(30),
    token,
    ...overrides,
  });

  let repository: jest.Mocked<TransferQueryRepository>;
  let controller: TransferController;

  beforeEach(() => {
    repository = {
      findTransfers: jest.fn(),
      countTransfersByBlock: jest.fn(),
      findWallets: jest.fn(),
    };
    controller = new TransferController(repository);
  });

  it("저장된 기록을 응답 형식으로 바꿔야 한다.", async () => {
    repository.findTransfers.mockResolvedValue([record()]);

    await expect(controller.getTransfers({ wallet })).resolves.toEqual({
      items: [
        {
          transactionHash: "0x" + "1".repeat(64),
          logIndex: 3,
          blockNumber: 100,
          timestamp: "2023-11-14T22:13:20.000Z",
          direction: "SENT",
          fromAddress: wallet,
          toAddress: other,
          value: "1" + "0".repeat(30),
          token,
        },
      ],
      nextCursor: null,
    });
  });

  it("방향은 조회한 지갑을 기준으로 정해야 한다.", async () => {
    repository.findTransfers.mockResolvedValue([
      record(),
      record({ fromAddress: other, toAddress: wallet }),
      record({ toAddress: wallet }),
    ]);

    const { items } = await controller.getTransfers({
      wallet: "0x" + "A".repeat(40),
    });
    expect(items.map((item) => item.direction)).toEqual([
      "SENT",
      "RECEIVED",
      "SELF",
    ]);
  });

  it("다음 기록이 있을 때만 마지막 기록의 위치를 알려줘야 한다.", async () => {
    const records = [5, 4, 3].map((logIndex) => record({ logIndex }));

    repository.findTransfers.mockResolvedValue(records);
    const page = await controller.getTransfers({ wallet, limit: "2" });
    expect(page.items.map((item) => item.logIndex)).toEqual([5, 4]);
    expect(page.nextCursor).toBe("100:4");
    expect(repository.findTransfers).toHaveBeenCalledWith({
      walletAddress: wallet,
      direction: "ALL",
      limit: 3,
    });

    repository.findTransfers.mockResolvedValue(records.slice(0, 2));
    await expect(
      controller.getTransfers({ wallet, limit: "2" }),
    ).resolves.toMatchObject({ nextCursor: null });
  });

  it("기록이 없으면 빈 목록을 돌려줘야 한다.", async () => {
    repository.findTransfers.mockResolvedValue([]);

    await expect(controller.getTransfers({ wallet })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("잘못된 요청은 조회하지 않아야 한다.", async () => {
    await expect(controller.getTransfers({})).rejects.toMatchObject({
      response: { field: "wallet" },
    });
    expect(repository.findTransfers).not.toHaveBeenCalled();
  });

  it("블록별 전송 수를 숫자로 돌려줘야 한다.", async () => {
    repository.countTransfersByBlock.mockResolvedValue([
      { blockNumber: 7n, received: 2, sent: 1 },
    ]);

    await expect(
      controller.getBlockCounts({ wallet, fromBlock: "1", toBlock: "9" }),
    ).resolves.toEqual({ items: [{ blockNumber: 7, received: 2, sent: 1 }] });
    expect(repository.countTransfersByBlock).toHaveBeenCalledWith({
      walletAddress: wallet,
      fromBlock: 1n,
      toBlock: 9n,
    });
  });

  it("지갑별로 읽은 구간을 숫자로 돌려줘야 한다.", async () => {
    repository.findWallets.mockResolvedValue([
      { address: wallet, ranges: [{ fromBlock: 1n, toBlock: 9n }] },
    ]);

    await expect(controller.getWallets()).resolves.toEqual({
      items: [{ address: wallet, ranges: [{ fromBlock: 1, toBlock: 9 }] }],
    });
  });
});
