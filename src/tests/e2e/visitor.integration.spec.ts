import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FakeRpc } from "@/tests/support/fake-rpc";

const WALLET = "0x" + "a".repeat(40);
const OTHER = "0x" + "9".repeat(40);
const KEY = "1234567890abcdef".repeat(2);
const ME = "11111111-1111-4111-8111-111111111111";
const SOMEONE = "22222222-2222-4222-8222-222222222222";
const BACKFILL = { targetWalletAddress: WALLET, startBlock: 1, endBlock: 900 };

// 공개 서버로 켜고, 방문자의 키로만 읽는지 확인한다.
describe("방문자 키로 수집", () => {
  const rpc = new FakeRpc();
  let app: INestApplication;
  let baseUrl: string;
  let prisma: typeof import("@/shared/database/prisma-client").prisma;

  const request = async (
    method: "GET" | "POST",
    path: string,
    { body, key = KEY, visitor = ME }: {
      body?: object;
      key?: string;
      visitor?: string;
    } = {},
  ) => {
    const response = await fetch(`${baseUrl}/${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-infura-key": key,
        "x-visitor-id": visitor,
      },
      ...(method === "POST" && { body: JSON.stringify(body ?? {}) }),
    });
    return { status: response.status, body: await response.json() };
  };

  beforeAll(async () => {
    const url = await rpc.start();
    process.env.VISITOR_MODE = "true";
    process.env.RPC_URL = `${url}/public`;
    process.env.INFURA_URL = `${url}/v3`;
    ({ prisma } = await import("@/shared/database/prisma-client"));
    const { AppModule } = await import("@/app.module");
    app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0, "127.0.0.1");
    baseUrl = `${await app.getUrl()}/api`;
  });

  beforeEach(async () => {
    rpc.reset();
    rpc.apiKey = KEY;
    rpc.transfers = [
      { block: 100, from: OTHER, to: WALLET, value: 5n },
      { block: 990, from: WALLET, to: OTHER, value: 7n },
    ];
    await prisma.$executeRaw`TRUNCATE "sync_jobs", "transfer_events", "transactions", "indexed_ranges", "recent_blocks", "tokens" CASCADE`;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    await rpc.stop();
    for (const name of ["VISITOR_MODE", "RPC_URL", "INFURA_URL"]) {
      delete process.env[name];
    }
  });

  it("실행을 부를 때 수집하고 끝내야 한다.", async () => {
    const started = await request("POST", "indexer/backfill", { body: BACKFILL });
    expect(started).toMatchObject({ status: 202, body: { status: "RUNNING" } });
    expect(rpc.readRanges).toEqual([]);

    const { body } = await request("POST", `indexer/jobs/${started.body.id}/run`);
    expect(body).toMatchObject({ status: "COMPLETED", progressPercent: 100 });
    const transfers = await request("GET", `transfers?wallet=${WALLET}`);
    expect(transfers.body.items).toHaveLength(1);

    const again = await request("POST", `indexer/jobs/${started.body.id}/run`);
    expect(again.status).toBe(409);
  });

  it("새 블록이 없으면 바로 돌아오고, 생기면 이어서 읽어야 한다.", async () => {
    const { body: job } = await request("POST", "indexer/forwardfill", {
      body: { targetWalletAddress: WALLET },
    });
    const path = `indexer/jobs/${job.id}/run`;
    expect((await request("POST", path)).body).toMatchObject({
      status: "RUNNING",
      lastProcessedBlock: 1000,
    });

    rpc.latestBlock = 1003;
    expect((await request("POST", path)).body.lastProcessedBlock).toBe(1003);
    await request("POST", `indexer/jobs/${job.id}/stop`);
    expect((await request("POST", path)).status).toBe(409);
  });

  it("거절된 키는 400으로 알리고 작업을 남기지 않아야 한다.", async () => {
    const result = await request("POST", "indexer/backfill", {
      body: BACKFILL,
      key: "0".repeat(32),
    });
    expect(result).toMatchObject({
      status: 400,
      body: { code: "INVALID_API_KEY", field: "apiKey" },
    });
    expect(await prisma.syncJob.count()).toBe(0);
  });

  it("실행하다가 키가 거절되면 400으로 알려야 한다.", async () => {
    const { body: job } = await request("POST", "indexer/backfill", {
      body: BACKFILL,
    });
    rpc.apiKey = "f".repeat(32);
    const result = await request("POST", `indexer/jobs/${job.id}/run`);
    expect(result).toMatchObject({
      status: 400,
      body: { code: "INVALID_API_KEY" },
    });
  });

  it("다른 방문자의 작업과 지갑은 보이지 않아야 한다.", async () => {
    const { body: job } = await request("POST", "indexer/backfill", {
      body: BACKFILL,
    });
    await request("POST", `indexer/jobs/${job.id}/run`);
    const visitor = { visitor: SOMEONE };

    expect((await request("GET", "indexer/jobs")).body.items).toHaveLength(1);
    expect((await request("GET", "wallets")).body.items).toHaveLength(1);
    expect((await request("GET", "indexer/jobs", visitor)).body.items).toEqual([]);
    expect((await request("GET", "wallets", visitor)).body.items).toEqual([]);

    // 같은 지갑을 다른 사람이 수집하는 것은 막지 않는다.
    const first = await request("POST", "indexer/backfill", { body: BACKFILL });
    const second = await request("POST", "indexer/backfill", { body: BACKFILL });
    const other = await request("POST", "indexer/backfill", {
      body: BACKFILL,
      ...visitor,
    });
    expect([first.status, second.status, other.status]).toEqual([202, 409, 202]);
  });

  it("주인이 없는 작업과 지갑은 누구에게도 보이지 않아야 한다.", async () => {
    const { body: job } = await request("POST", "indexer/backfill", {
      body: BACKFILL,
    });
    await request("POST", `indexer/jobs/${job.id}/run`);
    await prisma.syncJob.updateMany({ data: { ownerHash: null } });

    // 번호가 없거나 잘못된 요청도 주인이 없는 작업을 볼 수 없다.
    for (const visitor of [ME, SOMEONE, "", "unknown"]) {
      const jobs = await request("GET", "indexer/jobs", { visitor });
      const wallets = await request("GET", "wallets", { visitor });
      expect([jobs.body.items, wallets.body.items]).toEqual([[], []]);
    }
  });

  it("RPC 오류는 다시 시도할 수 있게 남기고, 키는 저장하지 않아야 한다.", async () => {
    const { body: job } = await request("POST", "indexer/backfill", {
      body: BACKFILL,
    });
    rpc.failingBlock = 850;
    const failed = await request("POST", `indexer/jobs/${job.id}/run`);
    expect(failed.body).toMatchObject({
      status: "RETRYING",
      errorMessage: "RPC request failed",
    });
    const rows = await prisma.$queryRaw`SELECT row_to_json(j)::text AS row FROM sync_jobs j`;
    expect(JSON.stringify(rows)).not.toContain(KEY);
    expect(JSON.stringify(rows)).not.toContain(ME);

    rpc.failingBlock = null;
    const retried = await request("POST", `indexer/jobs/${job.id}/run`);
    expect(retried.body).toMatchObject({ status: "COMPLETED", errorMessage: null });
  });

  it("오래 부르지 않은 작업은 중지로 바꿔야 한다.", async () => {
    await request("POST", "indexer/backfill", { body: BACKFILL });
    await prisma.$executeRaw`UPDATE sync_jobs SET updated_at = now() - interval '1 day'`;
    const { body } = await request("GET", "indexer/jobs");
    expect(body.items[0].status).toBe("STOPPED");
  });
});
