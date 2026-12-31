import { abortableSleep } from "@/shared/abortable-sleep";

describe("abortableSleep", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("시간이 지나면 끝나고 리스너를 남기지 않아야 한다.", async () => {
    const { signal } = new AbortController();
    const add = jest.spyOn(signal, "addEventListener");
    const remove = jest.spyOn(signal, "removeEventListener");

    const sleeping = abortableSleep(1000, signal);
    jest.advanceTimersByTime(1000);
    await sleeping;

    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0]![1]);
  });

  it("기다리는 중에 중단하면 바로 끝나고 타이머를 남기지 않아야 한다.", async () => {
    const controller = new AbortController();

    const sleeping = abortableSleep(1000, controller.signal);
    controller.abort();
    await sleeping;

    expect(jest.getTimerCount()).toBe(0);
  });

  it("이미 중단됐으면 기다리지 않아야 한다.", async () => {
    await abortableSleep(1000, AbortSignal.abort());

    expect(jest.getTimerCount()).toBe(0);
  });
});
