import { prisma } from "@/shared/database/prisma-client";
import { PostgresTokenRepository } from "@/token/infrastructure/database/postgres-token.repository";

const TOKEN_A = "0x" + "a".repeat(40);
const TOKEN_B = "0x" + "b".repeat(40);
const TX_HASH = "0x" + "1".repeat(64);
const WALLET = "0x" + "9".repeat(40);

describe("PostgresTokenRepository", () => {
  const repository = new PostgresTokenRepository();

  const clear = async () => {
    await prisma.token.deleteMany();
    await prisma.transferEvent.deleteMany();
    await prisma.transaction.deleteMany();
  };

  beforeEach(async () => {
    await clear();
    await prisma.transaction.create({
      data: {
        hash: TX_HASH,
        fromAddress: WALLET,
        toAddress: WALLET,
        value: "0",
        blockHash: "0x" + "2".repeat(64),
        blockNumber: 1n,
        blockTimestamp: 1n,
      },
    });
    await prisma.transferEvent.createMany({
      data: [TOKEN_A, TOKEN_A, TOKEN_B].map((tokenAddress, logIndex) => ({
        tokenAddress,
        fromAddress: WALLET,
        toAddress: WALLET,
        value: "1",
        blockNumber: 1n,
        blockTimestamp: 1n,
        transactionHash: TX_HASH,
        logIndex,
      })),
    });
  });

  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  it("저장하지 않은 토큰 주소를 한 번씩만 돌려줘야 한다.", async () => {
    expect((await repository.findMissingAddresses(10)).sort()).toEqual([
      TOKEN_A,
      TOKEN_B,
    ]);
    expect(await repository.findMissingAddresses(1)).toHaveLength(1);
  });

  it("값이 비어 있어도 저장한 토큰은 다시 돌려주지 않아야 한다.", async () => {
    await repository.save({
      address: TOKEN_A,
      name: null,
      symbol: null,
      decimals: null,
    });

    expect(await repository.findMissingAddresses(10)).toEqual([TOKEN_B]);
  });

  it("이미 저장한 토큰은 바꾸지 않아야 한다.", async () => {
    const token = { address: TOKEN_A, name: "토큰 😀", symbol: "A", decimals: 18 };
    await repository.save(token);
    await repository.save({ ...token, name: "다른 이름" });

    expect(await prisma.token.findMany()).toEqual([
      expect.objectContaining(token),
    ]);
  });
});
