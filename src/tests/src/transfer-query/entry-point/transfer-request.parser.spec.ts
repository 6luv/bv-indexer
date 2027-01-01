import { BadRequestException } from "@nestjs/common";
import {
  parseBlockTransferFilter,
  parseTransferFilter,
} from "@/transfer-query/entry-point/transfer-request.parser";

describe("전송 기록 조회 요청 검사", () => {
  const wallet = "0x" + "a".repeat(40);
  const token = "0x" + "c".repeat(40);

  it("지갑만 넣으면 기본값을 써야 한다.", () => {
    expect(parseTransferFilter({ wallet: "0x" + "A".repeat(40) })).toEqual({
      walletAddress: wallet,
      direction: "ALL",
      limit: 50,
    });
  });

  it("모든 조건을 읽어야 한다.", () => {
    expect(
      parseTransferFilter({
        wallet,
        token: "0x" + "C".repeat(40),
        direction: "sent",
        fromBlock: "0",
        toBlock: "200",
        limit: "100",
        cursor: "999999999999999999:2147483647",
      }),
    ).toEqual({
      walletAddress: wallet,
      tokenAddress: token,
      direction: "SENT",
      fromBlock: 0n,
      toBlock: 200n,
      limit: 100,
      cursor: { blockNumber: 999999999999999999n, logIndex: 2147483647 },
    });
    expect(parseTransferFilter({ wallet, direction: "all" }).direction).toBe(
      "ALL",
    );
    expect(
      parseTransferFilter({ wallet, direction: "received" }).direction,
    ).toBe("RECEIVED");
  });

  it("시작 블록과 끝 블록은 같아도 된다.", () => {
    expect(
      parseTransferFilter({ wallet, fromBlock: "7", toBlock: "7" }),
    ).toMatchObject({ fromBlock: 7n, toBlock: 7n });
  });

  it.each<[string, unknown]>([
    ["wallet", undefined],
    ["wallet", ""],
    ["wallet", "0x123"],
    ["wallet", [wallet, wallet]],
    ["token", ""],
    ["token", "0x123"],
    ["token", [token, token]],
    ["direction", ""],
    ["direction", "SENT"],
    ["direction", ["sent", "sent"]],
    ["fromBlock", ""],
    ["fromBlock", "-1"],
    ["fromBlock", ["1", "2"]],
    ["toBlock", ""],
    ["toBlock", "9".repeat(19)],
    ["toBlock", ["1", "2"]],
    ["limit", ""],
    ["limit", "0"],
    ["limit", "101"],
    ["limit", ["1", "2"]],
    ["cursor", ""],
    ["cursor", "100"],
    ["cursor", "100:"],
    ["cursor", ":1"],
    ["cursor", "100:-1"],
    ["cursor", "100:1:2"],
    ["cursor", "100:1\n"],
    ["cursor", "100:2147483648"],
    ["cursor", "9".repeat(19) + ":1"],
    ["cursor", ["100:1", "100:1"]],
  ])("%s 값이 %p이면 거절해야 한다.", (field, value) => {
    expect(rejectionOf({ wallet, [field]: value })).toMatchObject({
      ok: false,
      code: "INVALID_REQUEST",
      field,
    });
  });

  it("시작 블록이 끝 블록보다 크면 거절해야 한다.", () => {
    expect(rejectionOf({ wallet, fromBlock: "10", toBlock: "9" })).toEqual({
      ok: false,
      code: "INVALID_REQUEST",
      message: "fromBlock must be less than or equal to toBlock",
      field: "fromBlock",
    });
  });

  it("블록별 조회는 2,000블록까지 받아야 한다.", () => {
    expect(
      parseBlockTransferFilter({ wallet, token, fromBlock: "1", toBlock: "2000" }),
    ).toEqual({
      walletAddress: wallet,
      tokenAddress: token,
      fromBlock: 1n,
      toBlock: 2000n,
    });
  });

  it.each([
    ["fromBlock", { toBlock: "9" }],
    ["toBlock", { fromBlock: "1" }],
    ["fromBlock", { fromBlock: "10", toBlock: "9" }],
    ["toBlock", { fromBlock: "1", toBlock: "2001" }],
  ])("블록별 조회에서 %s가 잘못되면 거절해야 한다. %p", (field, query) => {
    expect(
      rejectionOf({ wallet, ...query }, parseBlockTransferFilter),
    ).toMatchObject({ code: "INVALID_REQUEST", field });
  });

  function rejectionOf(
    query: Record<string, unknown>,
    parse: (query: Record<string, unknown>) => unknown = parseTransferFilter,
  ) {
    try {
      parse(query);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).getResponse();
    }
    throw new Error("거절되지 않았다.");
  }
});
