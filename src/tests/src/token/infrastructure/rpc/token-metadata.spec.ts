import { encodeAbiParameters, stringToHex } from "viem";
import { ViemBlockchainClient } from "@/shared/viem/viem-blockchain-client";
import { FakeRpc } from "@/tests/support/fake-rpc";
import { BlockchainTokenMetadataReader } from "@/token/infrastructure/rpc/blockchain-token-metadata-reader";

const TOKEN = "0x" + "c".repeat(40);
const EMPTY = { name: null, symbol: null, decimals: null };

describe("토큰 정보 조회", () => {
  const rpc = new FakeRpc();
  const originalRpcUrl = process.env.RPC_URL;
  let reader: BlockchainTokenMetadataReader;

  const read = () => reader.getTokenMetadata(TOKEN);

  beforeAll(async () => {
    process.env.RPC_URL = await rpc.start();
    reader = new BlockchainTokenMetadataReader(new ViemBlockchainClient());
  });

  beforeEach(() => rpc.reset());

  afterAll(async () => {
    await rpc.stop();
    if (originalRpcUrl === undefined) delete process.env.RPC_URL;
    else process.env.RPC_URL = originalRpcUrl;
  });

  it("이름, 심볼, 소수 자릿수를 읽어야 한다.", async () => {
    rpc.tokens[TOKEN] = { name: "테스트 토큰", symbol: "TT", decimals: 0 };

    expect(await read()).toEqual({
      name: "테스트 토큰",
      symbol: "TT",
      decimals: 0,
    });
  });

  it("bytes32로 돌려주는 이름도 읽어야 한다.", async () => {
    rpc.callResponse = { result: stringToHex("Maker", { size: 32 }) };

    // 같은 값을 숫자로 읽으면 255를 넘는다.
    expect(await read()).toEqual({
      name: "Maker",
      symbol: "Maker",
      decimals: null,
    });
  });

  it("거절된 값만 null이어야 한다.", async () => {
    rpc.tokens[TOKEN] = { symbol: "TT" };

    expect(await read()).toEqual({ ...EMPTY, symbol: "TT" });
  });

  it.each([
    ["컨트랙트가 아닌 주소", "0x"],
    ["32바이트보다 짧은 값", "0x1234"],
    ["길이가 잘못된 문자열", "0x" + "f".repeat(128)],
    ["0으로 채운 값", "0x" + "0".repeat(128)],
  ])("%s이면 이름이 null이어야 한다.", async (_, result) => {
    rpc.callResponse = { result };

    expect(await read()).toMatchObject({ name: null, symbol: null });
  });

  it.each([
    [255, 255],
    [256, null],
  ])("소수 자릿수 %s는 %s로 읽어야 한다.", async (decimals, expected) => {
    rpc.tokens[TOKEN] = { decimals };

    expect((await read()).decimals).toBe(expected);
  });

  it.each([
    [3, "execution reverted: no name"],
    [-32000, "execution reverted"],
    [-32000, "invalid opcode: INVALID"],
    [-32000, "out of gas"],
    [-32015, "VM execution error."],
  ])("실행 오류(%s %s)는 null이어야 한다.", async (code, message) => {
    rpc.callResponse = { error: { code, message } };

    expect(await read()).toEqual(EMPTY);
  });

  it.each([
    [-32000, "header not found"],
    [-32005, "daily request count exceeded"],
    [-32603, "internal error"],
    [429, "too many requests"],
  ])("RPC 오류(%s %s)는 에러가 발생해야 한다.", async (code, message) => {
    rpc.callResponse = { error: { code, message } };

    await expect(read()).rejects.toThrow();
  });

  it("RPC에 연결할 수 없으면 에러가 발생해야 한다.", async () => {
    await rpc.stop();
    try {
      await expect(read()).rejects.toThrow("HTTP request failed");
    } finally {
      await rpc.start();
    }
  });

  it("컨트랙트가 정한 외부 주소로 요청하지 않아야 한다.", async () => {
    const error = {
      code: 3,
      message: "execution reverted",
      data:
        "0x556f1830" +
        encodeAbiParameters(
          [
            { type: "address" },
            { type: "string[]" },
            { type: "bytes" },
            { type: "bytes4" },
            { type: "bytes" },
          ],
          [
            TOKEN as `0x${string}`,
            ["http://127.0.0.1:9/{data}"],
            "0x",
            "0x00000000",
            "0x",
          ],
        ).slice(2),
    };
    rpc.callResponse = { error };
    const fetchSpy = jest.spyOn(global, "fetch");

    expect(await read()).toEqual(EMPTY);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    fetchSpy.mockRestore();
  });

  describe("이름 정리", () => {
    it.each([
      ["NUL과 줄바꿈", "A\u0000B\nC", "ABC"],
      ["방향을 바꾸는 문자", "\u202EUSDC\u2066\u200F", "USDC"],
      ["앞뒤 공백", "  USD Coin \u0000 ", "USD Coin"],
      ["남는 글자가 없는 값", " \u0000\u200B ", null],
      ["빈 값", "", null],
    ])("%s을 정리해야 한다.", async (_, name, expected) => {
      rpc.tokens[TOKEN] = { name };

      expect((await read()).name).toBe(expected);
    });

    it("이모지를 깨뜨리지 않고 길이를 줄여야 한다.", async () => {
      const text = "a" + "😀".repeat(200);
      rpc.tokens[TOKEN] = { name: text, symbol: text };

      const { name, symbol } = await read();

      expect(name).toBe("a" + "😀".repeat(99));
      expect(symbol).toBe("a" + "😀".repeat(29));
    });
  });
});
