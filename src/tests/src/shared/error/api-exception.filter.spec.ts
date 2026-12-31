import "reflect-metadata";
import { AddressInfo } from "node:net";
import {
  ArgumentsHost,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  INestApplication,
  Logger,
  Module,
  NotFoundException,
  Post,
} from "@nestjs/common";
import { APP_FILTER, NestFactory } from "@nestjs/core";
import { createPublicClient, http, HttpRequestError } from "viem";
import { ApiExceptionFilter } from "@/shared/error/api-exception.filter";
import { JobAlreadyRunningError } from "@/sync/domain/model/sync-job";

const databaseError = () =>
  Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

describe("ApiExceptionFilter", () => {
  let logged: jest.SpyInstance;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, "error").mockImplementation();
  });
  afterEach(() => {
    logged.mockRestore();
  });

  function run(error: unknown, headersSent = false) {
    const response = {
      headersSent,
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    new ApiExceptionFilter().catch(error, {
      switchToHttp: () => ({ getResponse: () => response }),
    } as unknown as ArgumentsHost);
    return {
      status: response.status.mock.calls[0]?.[0],
      body: response.json.mock.calls[0]?.[0],
    };
  }

  it("코드가 있는 응답은 그대로 보낸다.", () => {
    const body = { ok: false, code: "INVALID_REQUEST", message: "m", field: "f" };
    expect(run(new BadRequestException(body))).toEqual({ status: 400, body });
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    [new BadRequestException("bad"), 400, "BAD_REQUEST", "bad"],
    [new BadRequestException(["a", "b"]), 400, "BAD_REQUEST", "a, b"],
    [new NotFoundException("none"), 404, "NOT_FOUND", "none"],
    [new HttpException("slow", 429), 429, "HTTP_ERROR", "slow"],
    [new JobAlreadyRunningError(), 409, "JOB_ALREADY_RUNNING", "Job is already running"],
  ])("%p의 상태와 코드를 정한다.", (error, status, code, message) => {
    expect(run(error)).toEqual({ status, body: { ok: false, code, message } });
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    [new HttpRequestError({ url: "https://a.test", status: 404 }), 503, "RPC_UNAVAILABLE", "RPC request failed"],
    [databaseError(), 503, "DATABASE_UNAVAILABLE", "Database request failed"],
    [new Error("secret"), 500, "INTERNAL_ERROR", "Unexpected error"],
    [new SyntaxError("not JSON"), 500, "INTERNAL_ERROR", "Unexpected error"],
    [null, 500, "INTERNAL_ERROR", "Unexpected error"],
    [Object.create(null), 500, "INTERNAL_ERROR", "Unexpected error"],
  ])("%#번 내부 오류는 정해 둔 문구만 보내고 로그를 남긴다.", (error, status, code, message) => {
    expect(run(error)).toEqual({ status, body: { ok: false, code, message } });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("원인도 로그에 남기고 키는 가린다.", () => {
    run(
      Object.assign(new Error("outer"), {
        cause: new Error("https://a.test/v3/hidden"),
      }),
    );
    const text = String(logged.mock.calls[0]?.[0]);
    expect(text).toContain("outer");
    expect(text).toContain("Caused by: Error: [REDACTED]");
    expect(text).not.toContain("hidden");
  });

  it("이미 응답을 보내기 시작했으면 아무것도 보내지 않는다.", () => {
    expect(run(new Error("x"), true)).toEqual({});
  });
});

describe("실제 서버의 오류 응답", () => {
  const originalRpcUrl = process.env.RPC_URL;
  const rpcUrl = "http://127.0.0.1:1/v3/fake-secret-key";
  let app: INestApplication;
  let baseUrl: string;
  let output: string;

  @Controller("test")
  class ThrowingController {
    @Get("rpc")
    rpc() {
      return createPublicClient({
        transport: http(rpcUrl, { retryCount: 0 }),
      }).getBlockNumber();
    }

    @Get("database")
    database() {
      throw databaseError();
    }

    @Post("echo")
    echo(@Body() body: unknown) {
      return body;
    }
  }

  @Module({
    controllers: [ThrowingController],
    providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
  })
  class TestModule {}

  beforeAll(async () => {
    process.env.RPC_URL = rpcUrl;
    const write = (text: unknown) => {
      output += String(text);
      return true;
    };
    output = "";
    jest.spyOn(process.stdout, "write").mockImplementation(write);
    jest.spyOn(process.stderr, "write").mockImplementation(write);

    app = await NestFactory.create(TestModule, { logger: ["error"] });
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });
  beforeEach(() => {
    output = "";
  });
  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
    if (originalRpcUrl === undefined) delete process.env.RPC_URL;
    else process.env.RPC_URL = originalRpcUrl;
  });

  async function request(path: string, body?: string) {
    const response = await fetch(baseUrl + path, {
      ...(body === undefined ? {} : { method: "POST", body }),
      headers: { "content-type": "application/json" },
    });
    return { status: response.status, text: await response.text() };
  }

  it("RPC 오류의 응답과 로그에 주소와 키가 없다.", async () => {
    const { status, text } = await request("/test/rpc");

    expect(status).toBe(503);
    expect(JSON.parse(text)).toEqual({
      ok: false,
      code: "RPC_UNAVAILABLE",
      message: "RPC request failed",
    });
    expect(output).toContain("HttpRequestError");
    expect(output).toContain("[REDACTED]");
    expect(output + text).not.toMatch(/fake-secret-key|127\.0\.0\.1/);
  });

  it("DB 오류는 503으로 답한다.", async () => {
    const { status, text } = await request("/test/database");
    expect(status).toBe(503);
    expect(JSON.parse(text).code).toBe("DATABASE_UNAVAILABLE");
  });

  it.each(["hidden-body", '{"a": hidden-body}', '{"a":', '"hidden-body"'])(
    "잘못된 JSON %p는 본문을 보여주지 않고 400으로 답한다.",
    async (body) => {
      const { status, text } = await request("/test/echo", body);
      expect(status).toBe(400);
      expect(JSON.parse(text)).toEqual({
        ok: false,
        code: "BAD_REQUEST",
        message: "Request body is not valid JSON",
      });
      expect(output).toBe("");
    },
  );

  it("너무 큰 본문은 413으로 답한다.", async () => {
    const { status, text } = await request(
      "/test/echo",
      JSON.stringify({ a: "x".repeat(200_000) }),
    );
    expect(status).toBe(413);
    expect(JSON.parse(text)).toMatchObject({ ok: false, code: "HTTP_ERROR" });
  });

  it("없는 주소는 404로 답한다.", async () => {
    const { status, text } = await request("/nothing");
    expect(status).toBe(404);
    expect(JSON.parse(text)).toEqual({
      ok: false,
      code: "NOT_FOUND",
      message: "Cannot GET /nothing",
    });
  });
});
