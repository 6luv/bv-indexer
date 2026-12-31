import {
  BlockRange,
  findMissingRanges,
  mergeRanges,
} from "@/sync/domain/model/block-range";

const range = (fromBlock: number, toBlock: number): BlockRange => ({
  fromBlock: BigInt(fromBlock),
  toBlock: BigInt(toBlock),
});

describe("mergeRanges", () => {
  it.each([
    ["빈 목록", [], []],
    ["이어지는 구간", [range(1, 5), range(6, 9)], [range(1, 9)]],
    ["겹치는 구간", [range(4, 9), range(1, 5)], [range(1, 9)]],
    ["안에 들어 있는 구간", [range(1, 9), range(3, 4)], [range(1, 9)]],
    [
      "떨어진 구간",
      [range(7, 9), range(1, 5)],
      [range(1, 5), range(7, 9)],
    ],
  ])("%s", (_name, input, expected) => {
    expect(mergeRanges(input)).toEqual(expected);
  });

  it("입력한 구간을 바꾸지 않아야 한다.", () => {
    const input = [range(1, 5), range(6, 9)];
    mergeRanges(input);
    expect(input).toEqual([range(1, 5), range(6, 9)]);
  });
});

describe("findMissingRanges", () => {
  it.each([
    ["읽은 구간이 없을 때", [], [range(100, 159)]],
    ["모두 읽었을 때", [range(100, 159)], []],
    ["더 넓게 읽었을 때", [range(1, 500)], []],
    ["앞만 읽었을 때", [range(50, 120)], [range(121, 159)]],
    ["뒤만 읽었을 때", [range(150, 200)], [range(100, 149)]],
    [
      "가운데만 읽었을 때",
      [range(120, 129)],
      [range(100, 119), range(130, 159)],
    ],
    [
      "여러 곳을 읽었을 때",
      [range(150, 159), range(100, 109), range(120, 129)],
      [range(110, 119), range(130, 149)],
    ],
    [
      "관계없는 구간만 있을 때",
      [range(1, 99), range(160, 200)],
      [range(100, 159)],
    ],
  ])("%s", (_name, indexed, expected) => {
    expect(findMissingRanges(range(100, 159), indexed)).toEqual(expected);
  });
});
