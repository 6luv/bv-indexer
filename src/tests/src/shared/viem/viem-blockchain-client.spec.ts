import { ViemBlockchainClient } from "@/shared/viem/viem-blockchain-client";
import { FakeRpc, TOKEN } from "@/tests/support/fake-rpc";

const WALLET = "0x" + "a".repeat(40);
const OTHER = "0x" + "9".repeat(40);

describe("RPC 주소가 여러 개일 때", () => {
  const originalRpcUrl = process.env.RPC_URL;
  let first: FakeRpc;
  let second: FakeRpc;
  let client: ViemBlockchainClient;

  beforeEach(async () => {
    // 닫힌 서버의 연결을 다시 쓰지 않게 테스트마다 새 포트로 연다.
    first = new FakeRpc();
    second = new FakeRpc();
    for (const rpc of [first, second]) {
      rpc.transfers = [{ block: 100, from: WALLET, to: OTHER, value: 1n }];
      rpc.tokens[TOKEN] = { name: "A", symbol: "A", decimals: 6 };
    }
    process.env.RPC_URL = `${await first.start()}, ${await second.start()}`;
    client = new ViemBlockchainClient();
  });

  afterEach(async () => {
    // 이미 멈춘 서버도 있다.
    await Promise.allSettled([first.stop(), second.stop()]);
    if (originalRpcUrl === undefined) delete process.env.RPC_URL;
    else process.env.RPC_URL = originalRpcUrl;
  });

  const readBlocks = async (from: bigint, to: bigint) =>
    (await client.getTransferLogs(from, to, WALLET)).map((log) =>
      Number(log.getBlockNumber()),
    );

  it("앞 주소가 답하면 뒤 주소로 보내지 않아야 한다.", async () => {
    expect(await client.getLatestBlockNumber()).toBe(1000n);
    expect(await readBlocks(1n, 100n)).toEqual([100]);
    expect(second.requestCount).toBe(0);
  });

  it("최신 블록의 번호와 생성 시각을 함께 읽어야 한다.", async () => {
    expect(await client.getLatestBlock()).toEqual({
      number: 1000n,
      timestamp: new Date(1_700_001_000_000),
    });
  });

  it.each([
    ["요청 한도를 넘으면", true],
    ["꺼져 있으면", false],
  ])("앞 주소가 %s 기다리지 않고 다음 주소로 읽어야 한다.", async (_, rateLimited) => {
    if (rateLimited) first.rateLimited = true;
    else await first.stop();
    const startedAt = Date.now();

    expect(await client.getLatestBlockNumber()).toBe(1000n);
    expect(await readBlocks(1n, 100n)).toEqual([100]);
    expect(await client.getTokenMetadata(TOKEN)).toMatchObject({ decimals: 6 });
    // 429 응답의 Retry-After는 30초다.
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it("앞 주소가 좁은 범위만 허용해도 뒤 주소의 범위는 줄이지 않아야 한다.", async () => {
    first.logError = {
      code: -32701,
      message: "Please specify an address in your request",
    };

    expect(await readBlocks(1n, 100n)).toEqual([100]);
    expect(await readBlocks(101n, 200n)).toEqual([]);
    expect(second.readRanges).toEqual([
      [1, 100],
      [1, 100],
      [101, 200],
      [101, 200],
    ]);
  });

  it.each([
    [-32005, "query exceeds max block range", undefined],
    [35, "ranges over 100 blocks are not supported on free plan", undefined],
    [-32602, "eth_getLogs is limited to 0 - 50 blocks range", undefined],
    [-32602, "invalid params", "Block range too large: maximum 1500 blocks"],
  ])("모두 넓은 범위를 거절하면(%s %s) 나눠서 읽어야 한다.", async (code, message, data) => {
    for (const rpc of [first, second]) {
      rpc.maxBlockRange = 30;
      rpc.rangeError = { code, message, data };
    }

    expect(await readBlocks(1n, 100n)).toEqual([100]);
    expect(first.readRanges.length + second.readRanges.length).toBe(8);
  });

  it("범위를 한 번에 읽는 주소가 멈추면 좁은 범위만 허용하는 주소로 나눠 읽어야 한다.", async () => {
    first.maxBlockRange = 1;
    expect(await readBlocks(1n, 10n)).toEqual([]);
    second.rateLimited = true;

    expect(await readBlocks(91n, 100n)).toEqual([100]);
  });

  it("뒤처져서 거절한 노드의 범위는 줄이지 않아야 한다.", async () => {
    first.logError = {
      code: -32602,
      message: "block range extends beyond current head block",
    };
    expect(await readBlocks(1n, 100n)).toEqual([100]);

    first.logError = null;
    expect(await readBlocks(1n, 100n)).toEqual([100]);
    expect(first.readRanges).toEqual([
      [1, 100],
      [1, 100],
    ]);
  });

  it("뒤처진 노드의 빈 결과를 쓰지 않아야 한다.", async () => {
    first.latestBlock = 50;
    first.transfers = [];

    expect(await readBlocks(1n, 100n)).toEqual([100]);
  });

  it("모든 노드가 뒤처졌으면 에러가 발생해야 한다.", async () => {
    first.latestBlock = 50;
    second.latestBlock = 50;

    await expect(readBlocks(1n, 100n)).rejects.toThrow("could not be found");
  });

  it("뒤처진 노드가 모르는 블록 해시는 다음 주소에서 읽어야 한다.", async () => {
    second.reorgFrom(100);

    const logs = await client.getTransferLogsByBlockHash(
      second.blockHash(100),
      WALLET,
    );

    expect(logs).toHaveLength(1);
  });

  it("컨트랙트가 거절한 값은 다음 주소에 다시 묻지 않아야 한다.", async () => {
    first.callResponse = { error: { code: 3, message: "execution reverted" } };

    expect(await client.getTokenMetadata(TOKEN)).toEqual({
      name: null,
      symbol: null,
      decimals: null,
    });
    expect(second.callCount).toBe(0);
  });
});
