import { BadRequestException } from "@nestjs/common";
import {
  parseBlockNumber,
  parsePositiveInteger,
  parseWalletAddress,
  rejectRequest,
} from "@/sync/entry-point/sync-request.parser";

describe("요청 값 검사", () => {
  it("지갑 주소를 소문자로 바꿔야 한다.", () => {
    expect(parseWalletAddress("0x" + "AB".repeat(20))).toBe(
      "0x" + "ab".repeat(20),
    );
  });

  it.each([undefined, null, "", "hello", "0x123", 1, "0x" + "g".repeat(40)])(
    "잘못된 지갑 주소 %p는 거절해야 한다.",
    (value) => {
      expect(() => parseWalletAddress(value)).toThrow(BadRequestException);
    },
  );

  it("블록 번호는 숫자와 문자열을 모두 받아야 한다.", () => {
    expect(parseBlockNumber(0, "startBlock")).toBe(0n);
    expect(parseBlockNumber("10721400", "startBlock")).toBe(10721400n);
  });

  it.each<unknown>([undefined, null, "", "abc", -1, 1.5, "0x10", "9".repeat(30), [1], {}, { toString: 1 }])(
    "잘못된 블록 번호 %p는 거절해야 한다.",
    (value) => {
      expect(() => parseBlockNumber(value, "startBlock")).toThrow(
        BadRequestException,
      );
    },
  );

  it.each<unknown>([undefined, "abc", 0, -1, 1.5, [1], { toString: 1 }])(
    "1 이상의 정수가 아닌 %p는 거절해야 한다.",
    (value) => {
      expect(() => parsePositiveInteger(value, "batchSize")).toThrow(
        BadRequestException,
      );
    },
  );

  it("최댓값까지만 받아야 한다.", () => {
    expect(parsePositiveInteger(1, "batchSize")).toBe(1);
    expect(parsePositiveInteger("10", "batchSize", 10)).toBe(10);
  });

  it.each([
    [
      () => parseWalletAddress("x"),
      "targetWalletAddress",
      "targetWalletAddress must be a valid address",
    ],
    [
      () => parseWalletAddress("x", "token"),
      "token",
      "token must be a valid address",
    ],
    [
      () => parseBlockNumber("x", "startBlock"),
      "startBlock",
      "startBlock must be a block number",
    ],
    [
      () => parsePositiveInteger(0, "batchSize"),
      "batchSize",
      "batchSize must be a positive integer",
    ],
    [
      () => parsePositiveInteger(11, "batchSize", 10),
      "batchSize",
      "batchSize must be between 1 and 10",
    ],
    [
      () => parsePositiveInteger(0, "batchSize", 10),
      "batchSize",
      "batchSize must be between 1 and 10",
    ],
    [() => rejectRequest("endBlock", "too big"), "endBlock", "too big"],
  ])("%#번 거절에는 코드, 필드, 문구가 있어야 한다.", (run, field, message) => {
    let error: unknown;
    try {
      run();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual({
      ok: false,
      code: "INVALID_REQUEST",
      message,
      field,
    });
  });
});
