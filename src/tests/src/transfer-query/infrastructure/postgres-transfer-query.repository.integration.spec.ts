import { prisma } from "@/shared/database/prisma-client";
import {
  TransferCursor,
  TransferDirection,
  TransferFilter,
} from "@/transfer-query/domain/transfer-query.repository";
import { PostgresTransferQueryRepository } from "@/transfer-query/infrastructure/postgres-transfer-query.repository";

describe("전송 기록 조회", () => {
  const wallet = "0x" + "a".repeat(40);
  const other = "0x" + "b".repeat(40);
  const tokenA = "0x" + "c".repeat(40);
  const tokenB = "0x" + "d".repeat(40);
  const hash = "0x" + "1".repeat(64);

  const repository = new PostgresTransferQueryRepository();

  const saveTransfer = (
    blockNumber: bigint,
    logIndex: number,
    overrides: {
      fromAddress?: string;
      toAddress?: string;
      tokenAddress?: string;
      value?: string;
    } = {},
  ) => {
    const transactionHash = "0x" + blockNumber.toString().padStart(64, "0");
    const transaction = {
      hash: transactionHash,
      fromAddress: wallet,
      toAddress: other,
      value: "0",
      blockNumber,
      blockHash: hash,
      blockTimestamp: 1_700_000_000n,
    };
    return prisma.transferEvent.create({
      data: {
        tokenAddress: tokenA,
        fromAddress: wallet,
        toAddress: other,
        value: "1",
        blockNumber,
        blockTimestamp: 1_700_000_000n,
        logIndex,
        ...overrides,
        transaction: {
          connectOrCreate: {
            where: { hash: transactionHash },
            create: transaction,
          },
        },
      },
    });
  };
  const find = (filter: Partial<TransferFilter> = {}) =>
    repository.findTransfers({
      walletAddress: wallet,
      direction: "ALL",
      limit: 100,
      ...filter,
    });
  const positions = async (filter: Partial<TransferFilter> = {}) =>
    (await find(filter)).map((item) => `${item.blockNumber}:${item.logIndex}`);

  const clear = async () => {
    await prisma.transferEvent.deleteMany();
    await prisma.transaction.deleteMany();
    await prisma.token.deleteMany();
    await prisma.indexedRange.deleteMany();
  };

  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  it.each<TransferDirection>(["ALL", "SENT", "RECEIVED"])(
    "%s 조회를 나눠 읽어도 빠지거나 겹치지 않아야 한다.",
    async (direction) => {
      // 한 블록에 보낸 기록, 받은 기록, 자신에게 보낸 기록이 섞여 있다.
      for (const block of [101n, 9n, 100n]) {
        for (const logIndex of [2, 10, 0, 7, 5, 3]) {
          await saveTransfer(
            block,
            logIndex,
            logIndex % 3 === 0
              ? { toAddress: wallet }
              : logIndex % 2 === 0
                ? { fromAddress: other, toAddress: wallet }
                : {},
          );
        }
      }
      const expected = {
        ALL: [10, 7, 5, 3, 2, 0],
        SENT: [7, 5, 3, 0],
        RECEIVED: [10, 3, 2, 0],
      }[direction];
      const all = [101, 100, 9].flatMap((block) =>
        expected.map((logIndex) => `${block}:${logIndex}`),
      );

      for (const limit of [1, 4, 5]) {
        const read: string[] = [];
        let cursor: TransferCursor | undefined;
        for (;;) {
          const page = await find({
            direction,
            limit,
            ...(cursor ? { cursor } : {}),
          });
          const last = page[page.length - 1];
          if (!last) break;
          read.push(
            ...page.map((item) => `${item.blockNumber}:${item.logIndex}`),
          );
          cursor = { blockNumber: last.blockNumber, logIndex: last.logIndex };
        }
        expect(read).toEqual(all);
      }
    },
  );

  it("토큰과 블록 구간으로 거를 수 있어야 한다.", async () => {
    await saveTransfer(1n, 0);
    await saveTransfer(2n, 0, { tokenAddress: tokenB });
    await saveTransfer(3n, 0, { fromAddress: other, toAddress: wallet });
    await saveTransfer(4n, 0);
    // 다른 지갑끼리 주고받은 기록
    await saveTransfer(3n, 1, { fromAddress: other, toAddress: tokenB });

    await expect(positions()).resolves.toEqual(["4:0", "3:0", "2:0", "1:0"]);
    await expect(positions({ tokenAddress: tokenB })).resolves.toEqual(["2:0"]);
    await expect(
      positions({ fromBlock: 2n, toBlock: 3n }),
    ).resolves.toEqual(["3:0", "2:0"]);
    await expect(
      positions({
        tokenAddress: tokenA,
        direction: "SENT",
        fromBlock: 1n,
        toBlock: 4n,
        cursor: { blockNumber: 4n, logIndex: 0 },
      }),
    ).resolves.toEqual(["1:0"]);
  });

  it("큰 값을 그대로 돌려주고 토큰 정보를 붙여야 한다.", async () => {
    const maxValue = (2n ** 256n - 1n).toString();
    await prisma.token.create({
      data: { address: tokenA, name: "Token A", symbol: "A", decimals: 6 },
    });
    await saveTransfer(2n, 1, { value: maxValue });
    await saveTransfer(1n, 0, {
      value: "1" + "0".repeat(30),
      tokenAddress: tokenB,
    });

    await expect(find()).resolves.toEqual([
      {
        transactionHash: "0x" + "2".padStart(64, "0"),
        logIndex: 1,
        blockNumber: 2n,
        blockTimestamp: 1_700_000_000n,
        fromAddress: wallet,
        toAddress: other,
        value: maxValue,
        token: { address: tokenA, name: "Token A", symbol: "A", decimals: 6 },
      },
      expect.objectContaining({
        value: "1" + "0".repeat(30),
        token: { address: tokenB, name: null, symbol: null, decimals: null },
      }),
    ]);
  });

  it("블록별로 받은 전송과 보낸 전송을 세야 한다.", async () => {
    const received = { fromAddress: other, toAddress: wallet };
    await saveTransfer(4n, 0);
    await saveTransfer(5n, 0, received);
    await saveTransfer(5n, 1, received);
    await saveTransfer(5n, 2, { tokenAddress: tokenB });
    await saveTransfer(8n, 0, { toAddress: wallet });
    await saveTransfer(9n, 0, { fromAddress: other, toAddress: other });
    await saveTransfer(10n, 0);

    const range = { walletAddress: wallet, fromBlock: 5n, toBlock: 9n };
    await expect(repository.countTransfersByBlock(range)).resolves.toEqual([
      { blockNumber: 5n, received: 2, sent: 1 },
      { blockNumber: 8n, received: 1, sent: 1 },
    ]);
    await expect(
      repository.countTransfersByBlock({ ...range, tokenAddress: tokenB }),
    ).resolves.toEqual([{ blockNumber: 5n, received: 0, sent: 1 }]);
  });

  it("지갑은 주소순, 구간은 블록순으로 돌려줘야 한다.", async () => {
    await prisma.indexedRange.createMany({
      data: [
        { walletAddress: other, fromBlock: 5n, toBlock: 6n },
        { walletAddress: wallet, fromBlock: 100n, toBlock: 109n },
        { walletAddress: wallet, fromBlock: 20n, toBlock: 29n },
      ],
    });

    await expect(repository.findWallets()).resolves.toEqual([
      {
        address: wallet,
        ranges: [
          { fromBlock: 20n, toBlock: 29n },
          { fromBlock: 100n, toBlock: 109n },
        ],
      },
      { address: other, ranges: [{ fromBlock: 5n, toBlock: 6n }] },
    ]);
  });
});
