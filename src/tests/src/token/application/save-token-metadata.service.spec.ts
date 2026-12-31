import { Logger } from "@nestjs/common";
import { SaveTokenMetadataService } from "@/token/application/save-token-metadata.service";
import { Token } from "@/token/domain/model/token";

const METADATA = { name: "Test Token", symbol: "TT", decimals: 18 };
const addresses = (count: number) =>
  Array.from({ length: count }, (_, i) => `0x${i}`);

describe("SaveTokenMetadataService", () => {
  let transferred: string[];
  let saved: Token[];
  let repository: { findMissingAddresses: jest.Mock; save: jest.Mock };
  let reader: {
    getTokenMetadata: jest.Mock;
    getTokenMetadataBatch: jest.Mock;
  };
  let service: SaveTokenMetadataService;
  let logWarn: jest.SpyInstance;

  beforeEach(() => {
    logWarn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    transferred = [];
    saved = [];
    repository = {
      findMissingAddresses: jest.fn(async (limit: number) =>
        transferred
          .filter((address) => !saved.some((token) => token.address === address))
          .slice(0, limit),
      ),
      save: jest.fn(async (token: Token) => void saved.push(token)),
    };
    // 따로 정하지 않으면 한꺼번에 읽은 토큰이 없어서 하나씩 읽는다.
    reader = {
      getTokenMetadata: jest.fn().mockResolvedValue(METADATA),
      getTokenMetadataBatch: jest.fn().mockResolvedValue(new Map()),
    };
    service = new SaveTokenMetadataService(repository, reader);
  });

  afterEach(() => jest.restoreAllMocks());

  it("한 번에 읽는 수보다 많아도 모두 저장해야 한다.", async () => {
    transferred = addresses(120);

    await service.saveMissing();

    expect(saved).toEqual(
      transferred.map((address) => ({ address, ...METADATA })),
    );
  });

  it("앞쪽 토큰이 많이 실패해도 나머지를 저장하고 끝나야 한다.", async () => {
    transferred = addresses(140);
    const failing = transferred.slice(0, 75);
    reader.getTokenMetadata.mockImplementation(async (address: string) => {
      if (failing.includes(address)) throw new Error("rpc down");
      return METADATA;
    });

    await service.saveMissing();

    expect(saved.map(({ address }) => address)).toEqual(transferred.slice(75));
    expect(reader.getTokenMetadata).toHaveBeenCalledTimes(140);
  });

  it("한꺼번에 읽은 토큰은 다시 읽지 않고 빠진 토큰만 하나씩 읽어야 한다.", async () => {
    transferred = addresses(120);
    const leftOut = ["0x3", "0x70"];
    reader.getTokenMetadataBatch.mockImplementation(
      async (items: string[]) =>
        new Map(
          items
            .filter((address) => !leftOut.includes(address))
            .map((address) => [address, METADATA]),
        ),
    );

    await service.saveMissing();

    expect(saved).toHaveLength(120);
    expect(reader.getTokenMetadataBatch).toHaveBeenCalledTimes(3);
    expect(reader.getTokenMetadata.mock.calls.flat()).toEqual(leftOut);
  });

  it("한꺼번에 읽지 못하면 하나씩 읽어야 한다.", async () => {
    transferred = addresses(3);
    reader.getTokenMetadataBatch.mockRejectedValue(new Error("out of gas"));

    await service.saveMissing();

    expect(saved).toHaveLength(3);
    expect(logWarn).toHaveBeenCalledTimes(1);
  });

  it("한꺼번에 읽는 요청에 답이 없어도 바로 종료해야 한다.", async () => {
    transferred = addresses(3);
    reader.getTokenMetadataBatch.mockReturnValue(new Promise(() => undefined));
    void service.saveMissing();
    await new Promise(setImmediate);

    await service.onApplicationShutdown();

    expect(reader.getTokenMetadata).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("실패한 토큰은 다음 실행에서 다시 읽어야 한다.", async () => {
    transferred = addresses(1);
    reader.getTokenMetadata.mockRejectedValueOnce(new Error("rpc down"));

    await service.saveMissing();
    expect(saved).toEqual([]);

    await service.saveMissing();
    expect(saved).toHaveLength(1);
  });

  it("오류는 주소를 가리고 한 줄로 남겨야 한다.", async () => {
    transferred = addresses(1);
    reader.getTokenMetadata.mockRejectedValue(
      new Error("failed\nURL: https://rpc.example/v3/my-key\nbody"),
    );

    await service.saveMissing();

    expect(logWarn).toHaveBeenCalledTimes(1);
    const message = logWarn.mock.calls[0][0];
    expect(message).toContain("0x0");
    expect(message).not.toContain("my-key");
    expect(message).not.toContain("\n");
  });

  it("DB 오류가 나도 에러를 던지지 않고 다음에 다시 실행해야 한다.", async () => {
    transferred = addresses(2);
    repository.findMissingAddresses.mockRejectedValueOnce(new Error("db down"));
    await expect(service.saveMissing()).resolves.toBeUndefined();

    repository.save.mockRejectedValueOnce(new Error("db down"));
    await expect(service.saveMissing()).resolves.toBeUndefined();
    expect(saved.map(({ address }) => address)).toEqual(["0x1"]);

    await service.saveMissing();
    expect(saved).toHaveLength(2);
  });

  it("실행 중에 여러 번 부르면 끝난 뒤 한 번만 더 실행해야 한다.", async () => {
    const first = service.saveMissing();
    service.saveMissing();
    service.saveMissing();
    await first;

    expect(repository.findMissingAddresses).toHaveBeenCalledTimes(2);

    await service.saveMissing();
    expect(repository.findMissingAddresses).toHaveBeenCalledTimes(3);
  });

  it("RPC가 답하지 않아도 바로 종료하고 저장하지 않아야 한다.", async () => {
    transferred = addresses(3);
    let respond!: (metadata: typeof METADATA) => void;
    reader.getTokenMetadata.mockReturnValue(
      new Promise((resolve) => (respond = resolve)),
    );
    const run = service.saveMissing();
    await new Promise(setImmediate);

    await service.onApplicationShutdown();
    respond(METADATA);
    await run;
    await service.saveMissing();

    expect(reader.getTokenMetadata).toHaveBeenCalledTimes(1);
    expect(repository.findMissingAddresses).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([]);
  });

  it("저장 중이면 저장이 끝난 뒤에 종료해야 한다.", async () => {
    transferred = addresses(3);
    let finishSave!: () => void;
    repository.save.mockReturnValue(
      new Promise<void>((resolve) => (finishSave = resolve)),
    );
    void service.saveMissing();
    await new Promise(setImmediate);

    let closed = false;
    const shutdown = service.onApplicationShutdown().then(() => {
      closed = true;
    });
    await new Promise(setImmediate);
    expect(closed).toBe(false);

    finishSave();
    await shutdown;
    expect(repository.save).toHaveBeenCalledTimes(1);
  });
});
