import { calculateProgress } from "@/sync/domain/model/backfill-progress";

describe("calculateProgress", () => {
  const requested = { fromBlock: 100n, toBlock: 199n };

  it.each([
    ["아직 읽지 않았으면 0", [], 0],
    ["떨어진 구간을 더한 비율", [[100n, 109n], [150n, 169n]], 30],
    ["요청 밖에서 읽은 구간은 제외", [[1n, 109n], [190n, 500n]], 20],
    ["모두 읽었으면 100", [[1n, 500n]], 100],
  ] as [string, [bigint, bigint][], number][])("%s", (_name, ranges, expected) => {
    expect(
      calculateProgress(
        requested,
        ranges.map(([fromBlock, toBlock]) => ({ fromBlock, toBlock })),
      ),
    ).toBe(expected);
  });

  it("한 블록이라도 남았으면 100이 되지 않아야 한다.", () => {
    expect(
      calculateProgress({ fromBlock: 1n, toBlock: 1000n }, [
        { fromBlock: 1n, toBlock: 999n },
      ]),
    ).toBe(99);
  });
});
