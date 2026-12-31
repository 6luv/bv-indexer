import { Logger } from "@nestjs/common";
import { ChainReorgService } from "@/sync/application/chain-reorg.service";
import { BlockReader } from "@/sync/domain/protocol/block-reader.protocol";
import { IndexedBlockRepository } from "@/sync/domain/repository/indexed-block.repository";

describe("ChainReorgService", () => {
  const getBlockHeader = jest.fn();
  const findRecentBlocks = jest.fn();
  const rollbackAfter = jest.fn();
  const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();

  const service = new ChainReorgService(
    { getBlockHeader } as unknown as BlockReader,
    { findRecentBlocks, rollbackAfter } as unknown as IndexedBlockRepository,
  );

  // 체인은 forkedFrom부터 새 블록으로 바뀌어 있다.
  const setup = (
    stored: [number, string][],
    forkedFrom: number = Infinity,
  ) => {
    findRecentBlocks.mockResolvedValue(
      stored.map(([number, hash]) => ({ number: BigInt(number), hash })),
    );
    getBlockHeader.mockImplementation(async (number: bigint) =>
      header(Number(number), forkedFrom),
    );
  };
  const hashOf = (number: number, forkedFrom: number) =>
    `${number >= forkedFrom ? "new" : "old"}${number}`;
  const header = (number: number, forkedFrom: number = Infinity) => ({
    number: BigInt(number),
    hash: hashOf(number, forkedFrom),
    parentHash: hashOf(number - 1, forkedFrom),
  });

  beforeEach(() => jest.clearAllMocks());
  afterAll(() => warn.mockRestore());

  const expectNoRollback = () => {
    expect(rollbackAfter).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  };

  it("저장한 블록이 없으면 아무것도 하지 않아야 한다.", async () => {
    setup([]);
    expect(await service.rollbackIfReorged(100n)).toBe(false);
    expectNoRollback();
  });

  it("노드가 저장한 블록보다 뒤처져 있으면 기다려야 한다.", async () => {
    setup([[101, "old101"]], 101);
    expect(await service.rollbackIfReorged(100n)).toBe(false);
    expect(getBlockHeader).not.toHaveBeenCalled();
    expectNoRollback();
  });

  it("다음 블록이 이어지면 블록을 다시 조회하지 않아야 한다.", async () => {
    setup([[100, "old100"]]);
    expect(await service.rollbackIfReorged(101n, header(101))).toBe(false);
    expect(getBlockHeader).not.toHaveBeenCalled();
    expectNoRollback();
  });

  it.each([
    ["없으면", undefined],
    ["바로 이어지는 번호가 아니면", header(105)],
  ])(
    "다음 블록이 %s 저장한 블록을 조회해서 비교해야 한다.",
    async (_, nextHeader) => {
      setup([[100, "old100"]]);
      expect(await service.rollbackIfReorged(105n, nextHeader)).toBe(false);
      expect(getBlockHeader).toHaveBeenCalledWith(100n);
      expectNoRollback();
    },
  );

  it("다음 블록이 이어지지 않으면 해시가 같은 마지막 블록까지 되돌려야 한다.", async () => {
    setup(
      [
        [100, "old100"],
        [99, "old99"],
        [98, "old98"],
        [97, "old97"],
      ],
      99,
    );
    expect(await service.rollbackIfReorged(101n, header(101, 99))).toBe(true);
    expect(rollbackAfter).toHaveBeenCalledWith(98n);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/98.*2 blocks/));
  });

  it("중간에 빈 번호가 있어도 저장한 블록끼리만 비교해야 한다.", async () => {
    setup(
      [
        [100, "old100"],
        [90, "old90"],
        [80, "old80"],
      ],
      85,
    );
    expect(await service.rollbackIfReorged(100n)).toBe(true);
    expect(rollbackAfter).toHaveBeenCalledWith(80n);
  });

  it("같은 블록이 하나도 없으면 가장 오래된 블록 앞까지 되돌려야 한다.", async () => {
    setup(
      [
        [100, "old100"],
        [99, "old99"],
      ],
      50,
    );
    expect(await service.rollbackIfReorged(100n)).toBe(true);
    expect(rollbackAfter).toHaveBeenCalledWith(98n);
  });

  it("맨 위 블록은 맞아도 다음 블록의 앞 블록이 다르면 되돌려야 한다.", async () => {
    setup(
      [
        [105, "new105"],
        [99, "old99"],
        [98, "old98"],
      ],
      99,
    );
    expect(await service.rollbackIfReorged(105n, header(100, 99))).toBe(true);
    expect(rollbackAfter).toHaveBeenCalledWith(98n);
  });

  it("같은 번호로 저장한 블록이 체인과 다르면 되돌려야 한다.", async () => {
    setup(
      [
        [105, "new105"],
        [100, "old100"],
        [99, "old99"],
      ],
      100,
    );
    expect(await service.rollbackIfReorged(105n, header(100, 100))).toBe(true);
    expect(rollbackAfter).toHaveBeenCalledWith(99n);
  });

  it("다음 블록 정보만 오래됐으면 되돌리지 않아야 한다.", async () => {
    setup([[100, "new100"]], 100);
    expect(await service.rollbackIfReorged(101n, header(101))).toBe(false);
    expectNoRollback();
  });
});
