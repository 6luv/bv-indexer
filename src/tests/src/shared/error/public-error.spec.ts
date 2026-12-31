import { createPublicClient, http, HttpRequestError } from "viem";
import { Client } from "pg";
import { Prisma } from "@/generated/prisma";
import {
  redactSecrets,
  toPublicErrorMessage,
} from "@/shared/error/public-error";

const options = { clientVersion: "7", code: "P2002" };
const withCause = (cause: unknown) =>
  Object.assign(new Error("wrapper"), { cause });
// Node의 AggregateError와 같은 모양
const withErrors = (...errors: unknown[]) =>
  Object.assign(new Error("all failed"), { errors });
const withCode = (code: string) =>
  Object.assign(new Error(`connect ${code}`), { code });

describe("공개 오류 문구", () => {
  const rpcError = new HttpRequestError({ url: "https://rpc.test/v3/key" });

  it.each([
    ["viem 오류", rpcError],
    ["감싼 viem 오류", withCause(withCause(rpcError))],
    ["묶음 안의 viem 오류", withErrors(new Error("a"), rpcError)],
  ])("%s는 RPC 오류로 본다.", (_name, error) => {
    expect(toPublicErrorMessage(error)).toBe("RPC request failed");
  });

  it.each([
    ["known", new Prisma.PrismaClientKnownRequestError("x", options)],
    ["unknown", new Prisma.PrismaClientUnknownRequestError("x", options)],
    ["initialization", new Prisma.PrismaClientInitializationError("x", "7")],
    ["validation", new Prisma.PrismaClientValidationError("x", options)],
    ["rust panic", new Prisma.PrismaClientRustPanicError("x", "7")],
    ["연결 거부", withCode("ECONNREFUSED")],
    ["여러 주소 연결 거부", withErrors(withCode("ECONNREFUSED"))],
    ["pg 서버 오류", Object.assign(new Error("x"), { code: "28P01", severity: "FATAL" })],
    ["pg 연결 끊김", new Error("Connection terminated unexpectedly")],
    ["감싼 DB 오류", withCause(withCode("ECONNRESET"))],
  ])("%s 오류는 DB 오류로 본다.", (_name, error) => {
    expect(toPublicErrorMessage(error)).toBe("Database request failed");
  });

  it("실제 pg 연결 실패는 DB 오류로 본다.", async () => {
    const client = new Client({ host: "127.0.0.1", port: 1, user: "a" });
    const error = await client.connect().catch((e: unknown) => e);
    expect(toPublicErrorMessage(error)).toBe("Database request failed");
  });

  it.each([new Error("secret"), "text", null, undefined, 1, {}, withCode("EACCES")])(
    "그 밖의 값 %p는 알 수 없는 오류로 본다.",
    (error) => {
      expect(toPublicErrorMessage(error)).toBe("Unexpected error");
    },
  );

  it("원인이 서로를 가리키거나 읽을 수 없어도 끝나야 한다.", () => {
    const error = withCause(null);
    error.cause = withCause(error);
    const unreadable = {
      get cause() {
        throw new Error("no");
      },
    };
    expect(toPublicErrorMessage(error)).toBe("Unexpected error");
    expect(toPublicErrorMessage(unreadable)).toBe("Unexpected error");
  });
});

describe("비밀 값 가리기", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.RPC_URL;
    delete process.env.INFURA_API_KEY;
    delete process.env.DATABASE_URL;
  });
  afterAll(() => {
    process.env = originalEnv;
  });

  it.each([
    ["그대로", "URL: https://rpc.test:8443/v9/my-secret-key end"],
    ["끝에 빗금", "URL: https://rpc.test:8443/v9/my-secret-key/ end"],
    ["대문자", "URL: HTTPS://RPC.TEST:8443/v9/my-secret-key end"],
    ["같은 주소의 다른 경로", "URL: https://rpc.test:8443/other/path?a=b end"],
    ["인코딩", "URL: https%3A%2F%2Frpc.test%3A8443%2Fv9%2Fmy-secret-key end"],
    ["주소와 포트", "URL: rpc.test:8443 end"],
    ["이름만", "URL: rpc.test end"],
    ["키만", "URL: my-secret-key end"],
  ])("RPC 주소를 가린다: %s", (_name, text) => {
    for (const suffix of ["", "/"]) {
      process.env.RPC_URL = `https://rpc.test:8443/v9/my-secret-key${suffix}`;
      expect(redactSecrets(text)).toBe("URL: [REDACTED] end");
    }
  });

  it("경로가 없는 주소를 설정해도 뒤에 붙은 키가 남지 않는다.", () => {
    process.env.RPC_URL = "https://rpc.test";
    expect(redactSecrets("https://rpc.test/v9/other-key")).toBe("[REDACTED]");
  });

  it("인코딩이 필요한 키는 어느 모양으로 찍혀도 가린다.", () => {
    process.env.RPC_URL = "https://user:p%40ss@rpc.test/v9/key 한글'<x>";
    for (const text of [
      process.env.RPC_URL,
      new URL(process.env.RPC_URL).href,
      "key 한글'<x>",
      "p@ss",
    ]) {
      expect(redactSecrets(text)).toBe("[REDACTED]");
    }
  });

  it("쿼리에 넣은 키도 가린다.", () => {
    process.env.RPC_URL = "https://rpc.test/?apikey=my-secret-key";
    expect(redactSecrets("bad key my-secret-key")).toBe("bad key [REDACTED]");
  });

  it("연결 오류에 나온 주소와 포트를 가린다.", () => {
    process.env.RPC_URL = "http://127.0.0.1:1234";
    expect(redactSecrets("connect ECONNREFUSED 127.0.0.1:1234")).toBe(
      "connect ECONNREFUSED [REDACTED]",
    );
  });

  it("짧은 이름은 다른 단어의 일부일 때 가리지 않는다.", () => {
    process.env.RPC_URL = "rpc:8545";
    expect(redactSecrets("JSON-RPC rpcs rpc:8545")).toBe(
      "JSON-RPC rpcs [REDACTED]",
    );
  });

  it("RPC 주소가 여러 개면 모두 가린다.", () => {
    process.env.RPC_URL =
      "https://a.test/first-secret, https://b.test/?key=second-secret,https://c.test";
    expect(
      redactSecrets(
        "https://a.test/first-secret b.test:443 https://c.test/x first-secret second-secret",
      ),
    ).toBe("[REDACTED] [REDACTED] [REDACTED] [REDACTED] [REDACTED]");
    expect(redactSecrets(process.env.RPC_URL)).not.toMatch(/test|secret/);
  });

  it("Infura 키와 그 주소를 가린다.", () => {
    process.env.INFURA_API_KEY = "abc123";
    expect(
      redactSecrets("key abc123, https://mainnet.infura.io/v3/abc123"),
    ).toBe("key [REDACTED], [REDACTED]");
  });

  it("DB 주소와 비밀번호를 가린다.", () => {
    process.env.DATABASE_URL = "postgresql://user:p%40ss@db:5432/indexer";
    expect(
      redactSecrets(`${process.env.DATABASE_URL} p@ss p%40ss`),
    ).toBe("[REDACTED] [REDACTED] [REDACTED]");

    process.env.DATABASE_URL = "postgresql://user:p/w#1@db:5432/indexer";
    expect(redactSecrets("password p/w#1")).toBe("password [REDACTED]");
  });

  it("설정하지 않은 주소라도 v2, v3 뒤의 키는 가린다.", () => {
    expect(
      redactSecrets(
        'a "https://eth.test/v2/k1" https://x.test/a/v3/k2 https%3A%2F%2Fx.test%2Fv3%2Fk3 https://viem.sh/docs',
      ),
    ).toBe('a "[REDACTED]" [REDACTED] [REDACTED] https://viem.sh/docs');
  });

  it("설정이 비어 있으면 글을 바꾸지 않는다.", () => {
    process.env.RPC_URL = "";
    process.env.INFURA_API_KEY = " ";
    process.env.DATABASE_URL = "";
    expect(redactSecrets("block 100 failed")).toBe("block 100 failed");
  });

  it("이상한 값이 들어와도 오류를 던지지 않는다.", () => {
    for (const url of ["%", "://", "http://", "((", "\ud800", "file:///a"]) {
      process.env.RPC_URL = url;
      process.env.DATABASE_URL = url;
      for (const text of [undefined, null, 1, {}, Object.create(null), "\ud800"]) {
        expect(typeof redactSecrets(text as string)).toBe("string");
      }
    }
  });

  it("실제 viem 오류에서 주소와 키가 남지 않는다.", async () => {
    process.env.RPC_URL = "http://127.0.0.1:1/v3/fake-secret-key";
    const client = createPublicClient({
      transport: http(process.env.RPC_URL, { retryCount: 0 }),
    });
    const error = await client.getBlockNumber().catch((e: unknown) => e);

    const original = String((error as Error).stack);
    expect(original).toContain("fake-secret-key");
    expect(redactSecrets(original)).not.toMatch(/fake-secret-key|127\.0\.0\.1/);
  });
});
