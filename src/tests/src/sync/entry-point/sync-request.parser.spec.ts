import { BadRequestException } from "@nestjs/common";
import {
  parseBlockNumber,
  parsePositiveInteger,
  parseWalletAddress,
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

  it.each([undefined, null, "", "abc", -1, 1.5, "0x10", "9".repeat(30)])(
    "잘못된 블록 번호 %p는 거절해야 한다.",
    (value) => {
      expect(() => parseBlockNumber(value, "startBlock")).toThrow(
        BadRequestException,
      );
    },
  );

  it.each([undefined, "abc", 0, -1, 1.5])(
    "1 이상의 정수가 아닌 %p는 거절해야 한다.",
    (value) => {
      expect(() => parsePositiveInteger(value, "batchSize")).toThrow(
        BadRequestException,
      );
    },
  );
});
