import type { INestApplication } from "@nestjs/common";
import { ConsoleLogger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { setupApiDocs } from "@/shared/api-docs";
import { RETRY_POLICY } from "@/sync/application/retry-policy";
import { FakeRpc, TOKEN } from "@/tests/support/fake-rpc";

const WALLET_A = "0x" + "a".repeat(40);
const WALLET_B = "0x" + "b".repeat(40);
const OTHER = "0x" + "9".repeat(40);
const UINT256_MAX = 2n ** 256n - 1n;

const FINISHED = ["IDLE", "COMPLETED", "STOPPED", "FAILED"];

// 실제 서버와 DB를 켜고 가짜 RPC에 연결해서 확인한다.
describe("인덱싱 전체 흐름", () => {
  const rpc = new FakeRpc();
  let app: INestApplication;
  let baseUrl: string;
  let prisma: typeof import("@/shared/database/prisma-client").prisma;

  const startApp = async () => {
    const { AppModule } = await import("@/app.module");
    app = await NestFactory.create(AppModule, { logger: false });
    Object.assign(app.get(RETRY_POLICY), { baseDelayMs: 1, maxDelayMs: 50 });
    setupApiDocs(app);
    await app.listen(0, "127.0.0.1");
    baseUrl = `${await app.getUrl()}/api/indexer`;
  };

  const post = async (path: string, body: object = {}) => {
    const response = await fetch(`${baseUrl}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  const get = async (path: string) => {
    const response = await fetch(`${baseUrl}/${path}`);
    return { status: response.status, body: await response.json() };
  };

  // 작업 종류별로 가장 최근 작업만 모은다.
  const getStatus = async () => {
    const { items } = (await get("jobs")).body;
    const latest = (type: string) =>
      items.find((job: any) => job.type === type) ?? { status: "IDLE" };
    return {
      backfill: latest("BACKFILL"),
      forwardfill: latest("FORWARDFILL"),
      errorMessage: items[0]?.errorMessage ?? null,
    };
  };

  const stopJobs = async (type?: string) => {
    const { items } = (await get("jobs")).body;
    for (const job of items) {
      if (FINISHED.includes(job.status) || (type && job.type !== type)) continue;
      await post(`jobs/${job.id}/stop`);
    }
    for (let i = 0; i < 200; i += 1) {
      const jobs = (await get("jobs")).body.items;
      if (jobs.every((job: any) => FINISHED.includes(job.status))) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("jobs did not stop");
  };

  const waitFor = async (check: (status: any) => boolean) => {
    for (let i = 0; i < 200; i += 1) {
      const status = await getStatus();
      if (check(status)) return status;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`timeout: ${JSON.stringify(await getStatus())}`);
  };

  const backfill = async (
    targetWalletAddress: string,
    startBlock: number,
    endBlock: number,
    batchSize = 10,
  ) => {
    rpc.readRanges = [];
    const response = await post("backfill", {
      targetWalletAddress,
      startBlock,
      endBlock,
      batchSize,
    });
    expect(response.status).toBe(202);
    return waitFor((status) => FINISHED.includes(status.backfill.status));
  };

  const savedBlocks = async (wallet: string) => {
    const rows = await prisma.$queryRaw<{ block_number: bigint }[]>`
      SELECT block_number FROM transfer_events
      WHERE from_address = ${wallet} OR to_address = ${wallet}
      ORDER BY block_number`;
    return rows.map((row) => Number(row.block_number));
  };

  const expectBlocksRead = (from: number, to: number) => {
    for (let block = from; block <= to; block += 1) {
      if (!rpc.hasRead(block)) throw new Error(`block ${block} was not read`);
    }
  };

  beforeAll(async () => {
    process.env.RPC_URL = `${await rpc.start()}/v3/secret-api-key`;
    ({ prisma } = await import("@/shared/database/prisma-client"));
  });

  beforeEach(async () => {
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    const names = tables.map(({ tablename }) => `"${tablename}"`).join(", ");
    await prisma.$executeRawUnsafe(`TRUNCATE ${names} CASCADE`);
    rpc.reset();
    await startApp();
  });

  afterEach(async () => {
    await stopJobs();
    await app.close();
  });

  afterAll(async () => {
    await rpc.stop();
    await prisma.$disconnect();
  });

  it("상태 조회가 200으로 응답해야 한다.", async () => {
    const response = await fetch(`${baseUrl}/status`);

    expect(response.status).toBe(200);
    expect((await response.json()).latestBlock).toBe(1000);
  });

  it("지갑을 바꿔도 같은 범위를 모두 읽어야 한다. (F3)", async () => {
    rpc.transfers = [
      { block: 110, from: WALLET_A, to: OTHER, value: 1n },
      { block: 120, from: OTHER, to: WALLET_B, value: 2n },
    ];

    await backfill(WALLET_A, 100, 159);
    await backfill(WALLET_B, 100, 159);

    expectBlocksRead(100, 159);
    expect(await savedBlocks(WALLET_A)).toEqual([110]);
    expect(await savedBlocks(WALLET_B)).toEqual([120]);
  });

  it("이미 읽은 범위보다 앞쪽을 요청해도 모두 읽어야 한다. (F4)", async () => {
    rpc.transfers = [{ block: 30, from: WALLET_A, to: OTHER, value: 1n }];

    await backfill(WALLET_A, 100, 159);
    await backfill(WALLET_A, 1, 50);

    expectBlocksRead(1, 50);
    expect(await savedBlocks(WALLET_A)).toEqual([30]);
  });

  it("uint256 최댓값도 그대로 저장해야 한다. (F5)", async () => {
    rpc.transfers = [
      { block: 100, from: WALLET_A, to: OTHER, value: 10n ** 19n },
      { block: 101, from: WALLET_A, to: OTHER, value: UINT256_MAX },
    ];

    const status = await backfill(WALLET_A, 100, 109);

    expect(status.errorMessage).toBeNull();
    const rows = await prisma.$queryRaw<{ value: string }[]>`
      SELECT value::text FROM transfer_events ORDER BY block_number`;
    expect(rows.map((row) => row.value)).toEqual([
      (10n ** 19n).toString(),
      UINT256_MAX.toString(),
    ]);
  });

  it("잘못된 블록 번호를 넣은 뒤에도 정상 요청이 실행돼야 한다. (F6)", async () => {
    const response = await post("backfill", {
      targetWalletAddress: WALLET_A,
      startBlock: "abc",
      endBlock: 109,
      batchSize: 10,
    });
    expect(response.status).toBe(400);

    await backfill(WALLET_A, 100, 109);
    expectBlocksRead(100, 109);
  });

  it("아직 없는 블록까지 요청하면 거절해야 한다.", async () => {
    const response = await post("backfill", {
      targetWalletAddress: WALLET_A,
      startBlock: 990,
      endBlock: 1001,
      batchSize: 10,
    });

    expect(response.status).toBe(400);
  });

  it("중간에 실패하면 다시 요청했을 때 빠진 구간만 읽어야 한다.", async () => {
    rpc.transfers = [{ block: 115, from: WALLET_A, to: OTHER, value: 1n }];
    rpc.failingBlock = 115;

    const failed = await backfill(WALLET_A, 100, 159);
    expect(failed.backfill.status).toBe("FAILED");
    expect(failed.errorMessage).toBe("RPC request failed");
    expect(failed.backfill.lastProcessedBlock).toBe(109);

    rpc.failingBlock = null;
    const completed = await backfill(WALLET_A, 100, 159);

    // 실패한 묶음 말고는 재시도하면서 이미 모두 읽었다.
    expect(rpc.hasRead(105)).toBe(false);
    expect(rpc.hasRead(125)).toBe(false);
    expect(rpc.hasRead(155)).toBe(false);
    expectBlocksRead(110, 119);
    expect(completed.backfill.lastProcessedBlock).toBe(159);
    expect(await savedBlocks(WALLET_A)).toEqual([115]);
  });

  it("RPC가 넓은 범위를 거절하면 나눠서 모두 읽어야 한다.", async () => {
    rpc.maxBlockRange = 7;
    rpc.transfers = [
      { block: 100, from: WALLET_A, to: OTHER, value: 1n },
      { block: 159, from: OTHER, to: WALLET_A, value: 1n },
    ];

    await backfill(WALLET_A, 100, 159, 60);

    expectBlocksRead(100, 159);
    expect(await savedBlocks(WALLET_A)).toEqual([100, 159]);
  });

  it("자기 자신에게 보낸 전송은 한 번만 저장해야 한다.", async () => {
    rpc.transfers = [{ block: 100, from: WALLET_A, to: WALLET_A, value: 1n }];

    await backfill(WALLET_A, 100, 109);

    expect(await savedBlocks(WALLET_A)).toEqual([100]);
  });

  it("로그에 시간이 없는 RPC에서도 블록 시간을 저장해야 한다.", async () => {
    rpc.omitBlockTimestamp = true;
    rpc.transfers = [{ block: 100, from: WALLET_A, to: OTHER, value: 1n }];

    await backfill(WALLET_A, 100, 109);

    const [row] = await prisma.$queryRaw<{ block_timestamp: bigint }[]>`
      SELECT block_timestamp FROM transfer_events`;
    expect(Number(row?.block_timestamp)).toBe(1_700_000_100);
  });

  it("새 블록 확인은 지갑별로 멈춘 다음 블록부터 이어 가야 한다.", async () => {
    const follow = async (wallet: string, untilBlock: number) => {
      rpc.readRanges = [];
      await post("forwardfill", {
        targetWalletAddress: wallet,
        pollingIntervalMs: 20,
      });
      await waitFor((s) => s.forwardfill.lastProcessedBlock === untilBlock);
      await stopJobs();
    };

    await follow(WALLET_A, 1000);
    rpc.latestBlock = 1005;
    await follow(WALLET_B, 1005);
    expect(rpc.hasRead(1004)).toBe(false);

    await follow(WALLET_A, 1005);
    expectBlocksRead(1001, 1005);
    expect(rpc.hasRead(1000)).toBe(false);
  });

  const startFollowing = (wallet: string) =>
    post("forwardfill", { targetWalletAddress: wallet, pollingIntervalMs: 20 });
  const followedTo = (block: number) =>
    waitFor((s) => s.forwardfill.lastProcessedBlock === block);
  const savedTransfers = () => prisma.$queryRaw<
    { block: number; block_hash: string }[]
  >`
    SELECT e.block_number::int AS block, t.block_hash
    FROM transfer_events e JOIN transactions t ON t.hash = e.transaction_hash
    ORDER BY e.block_number, e.log_index`;

  it("RPC가 끊겼다가 돌아오면 빠진 블록부터 이어 가야 한다. (F9)", async () => {
    await startFollowing(WALLET_A);
    await followedTo(1000);

    await rpc.stop();
    await waitFor((s) => s.forwardfill.status === "RETRYING");
    rpc.latestBlock = 1010;
    rpc.transfers = [{ block: 1004, from: WALLET_A, to: OTHER, value: 1n }];
    await rpc.start();

    const status = await followedTo(1010);
    expect(status.forwardfill.status).toBe("RUNNING");
    expect(status.errorMessage).toBeNull();
    expectBlocksRead(1000, 1010);
    expect(await savedBlocks(WALLET_A)).toEqual([1004]);
  });

  it("서버를 다시 켜면 새 블록 확인을 이어 가야 한다. (F9)", async () => {
    await startFollowing(WALLET_A);
    await followedTo(1000);
    await app.close();

    rpc.latestBlock = 1005;
    await startApp();

    await followedTo(1005);
    expectBlocksRead(1000, 1005);
  });

  it("서버가 갑자기 꺼져도 하던 백필을 남은 구간부터 끝내야 한다. (F9)", async () => {
    await app.close();
    await prisma.$executeRaw`
      INSERT INTO sync_jobs (id, type, status, wallet_address, start_block, end_block, batch_size, updated_at)
      VALUES (gen_random_uuid(), 'BACKFILL', 'RUNNING', ${WALLET_A}, 100, 159, 10, now())`;
    await prisma.$executeRaw`
      INSERT INTO indexed_ranges VALUES (${WALLET_A}, 100, 129)`;
    await startApp();

    await waitFor((s) => s.backfill.status === "COMPLETED");
    expect(rpc.hasRead(129)).toBe(false);
    expectBlocksRead(130, 159);
  });

  it("체인 재구성으로 바뀐 블록의 기록을 바로잡아야 한다. (F8)", async () => {
    rpc.latestBlock = 1005;
    rpc.finalizedBlock = 990;
    rpc.transfers = [
      { block: 1006, from: WALLET_A, to: OTHER, value: 1n, tx: 1 },
      { block: 1007, from: WALLET_A, to: OTHER, value: 2n, tx: 2 },
      { block: 1008, from: WALLET_A, to: OTHER, value: 3n, tx: 3 },
    ];
    await startFollowing(WALLET_A);
    await followedTo(1005);
    rpc.latestBlock = 1008;
    await followedTo(1008);

    // tx 2는 다음 블록으로 옮겨지고, tx 3은 사라지고, tx 4가 새로 들어온다.
    rpc.reorgFrom(1007);
    rpc.transfers = [
      { block: 1006, from: WALLET_A, to: OTHER, value: 1n, tx: 1 },
      { block: 1008, from: WALLET_A, to: OTHER, value: 2n, tx: 2 },
      { block: 1009, from: OTHER, to: WALLET_A, value: 4n, tx: 4 },
    ];
    rpc.latestBlock = 1010;
    await followedTo(1010);

    expect(await savedTransfers()).toEqual(
      [1006, 1008, 1009].map((block) => ({
        block,
        block_hash: rpc.blockHash(block),
      })),
    );
  });

  it("꺼져 있는 동안 재구성되고 확정돼도 기록을 바로잡아야 한다. (F8)", async () => {
    rpc.finalizedBlock = 990;
    rpc.transfers = [
      { block: 1000, from: WALLET_A, to: OTHER, value: 1n, tx: 1 },
    ];
    await startFollowing(WALLET_A);
    await followedTo(1000);
    await app.close();

    rpc.reorgFrom(998);
    rpc.transfers = [
      { block: 1001, from: WALLET_A, to: OTHER, value: 1n, tx: 1 },
    ];
    rpc.latestBlock = 1200;
    rpc.finalizedBlock = 1150;
    await startApp();
    await followedTo(1200);

    expect(await savedTransfers()).toEqual([
      { block: 1001, block_hash: rpc.blockHash(1001) },
    ]);
  });

  it("두 지갑을 함께 따라가다 재구성돼도 둘 다 빠지지 않아야 한다. (F8)", async () => {
    rpc.latestBlock = 1003;
    rpc.finalizedBlock = 990;
    const lastBlocks = async () => {
      const rows = await prisma.$queryRaw<{ last: number }[]>`
        SELECT last_processed_block::int AS last FROM sync_jobs`;
      return rows.map((row) => row.last);
    };
    const bothReach = async (block: number) => {
      for (let i = 0; i < 200; i += 1) {
        if ((await lastBlocks()).every((last) => last === block)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timeout: ${await lastBlocks()}`);
    };

    expect((await startFollowing(WALLET_A)).status).toBe(202);
    expect((await startFollowing(WALLET_B)).status).toBe(202);
    await bothReach(1003);
    rpc.latestBlock = 1006;
    await bothReach(1006);

    rpc.reorgFrom(1005);
    rpc.transfers = [
      { block: 1005, from: WALLET_A, to: OTHER, value: 1n },
      { block: 1006, from: OTHER, to: WALLET_B, value: 2n },
    ];
    rpc.latestBlock = 1008;
    await bothReach(1008);

    expect(await savedBlocks(WALLET_A)).toEqual([1005]);
    expect(await savedBlocks(WALLET_B)).toEqual([1006]);
  });

  it("백필은 확정된 블록까지만 받아야 한다. (F8)", async () => {
    rpc.finalizedBlock = 990;
    const response = await post("backfill", {
      targetWalletAddress: WALLET_A,
      startBlock: 980,
      endBlock: 991,
      batchSize: 10,
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toContain("990");
  });

  it("RPC 주소와 API 키는 응답, DB, 로그에 나오지 않아야 한다. (F7)", async () => {
    const written: string[] = [];
    const spies = [process.stdout, process.stderr].map((stream) =>
      jest.spyOn(stream, "write").mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      }),
    );
    app.useLogger(new ConsoleLogger());

    try {
      await rpc.stop();
      const rejected = await post("backfill", {
        targetWalletAddress: WALLET_A,
        startBlock: 100,
        endBlock: 109,
        batchSize: 10,
      });
      expect(rejected.status).toBe(503);
      await rpc.start();

      await startFollowing(WALLET_A);
      await followedTo(1000);
      await rpc.stop();
      const status = await waitFor((s) => s.forwardfill.status === "RETRYING");

      const jobs = await prisma.$queryRaw<
        object[]
      >`SELECT last_error FROM sync_jobs`;
      const indexer = await get("status");
      expect(indexer.status).toBe(200);
      expect(indexer.body).toMatchObject({
        rpcConnected: false,
        latestBlock: null,
      });
      const exposed = JSON.stringify([
        rejected,
        status,
        indexer,
        jobs,
        written,
      ]);
      expect(status.errorMessage).toBe("RPC request failed");
      expect(written.join("")).toContain("[REDACTED]");
      expect(exposed).not.toContain("secret-api-key");
      expect(exposed).not.toContain("127.0.0.1");
      await rpc.start();
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      app.useLogger(false);
    }
  });

  it("같은 지갑의 같은 작업이 실행 중이면 409로 거절해야 한다. (F11)", async () => {
    expect((await startFollowing(WALLET_A)).status).toBe(202);
    const second = await startFollowing(WALLET_A);

    expect(second.status).toBe(409);
    expect(second.body.code).toBe("JOB_ALREADY_RUNNING");
  });

  it("백필을 중지했다가 다시 시작하면 남은 구간만 읽어야 한다. (F15)", async () => {
    rpc.failingBlock = 150;
    const started = await post("backfill", {
      targetWalletAddress: WALLET_A,
      startBlock: 100,
      endBlock: 199,
      batchSize: 10,
    });
    expect(started.body).toMatchObject({
      type: "BACKFILL",
      status: "RUNNING",
      walletAddress: WALLET_A,
      progressPercent: 0,
    });
    await waitFor((s) => s.backfill.progressPercent === 90);

    const stopped = await post(`jobs/${started.body.id}/stop`);
    expect(stopped.status).toBe(202);
    const status = await waitFor((s) => s.backfill.status === "STOPPED");
    expect(status.backfill.lastProcessedBlock).toBe(149);
    expect((await post(`jobs/${started.body.id}/stop`)).body.code).toBe(
      "JOB_NOT_RUNNING",
    );

    rpc.failingBlock = null;
    const completed = await backfill(WALLET_A, 100, 199);
    expect(completed.backfill.progressPercent).toBe(100);
    expect(rpc.hasRead(149)).toBe(false);
    expectBlocksRead(150, 159);
  });

  it("없는 작업을 중지하면 404로 응답해야 한다.", async () => {
    const missing = await post(
      "jobs/00000000-0000-4000-8000-000000000009/stop",
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("JOB_NOT_FOUND");
    expect((await post("jobs/abc/stop")).body.field).toBe("id");
  });

  it("모은 전송을 토큰 이름과 함께 최신순으로 나눠 조회할 수 있어야 한다. (F10)", async () => {
    rpc.tokens = {
      [TOKEN]: { name: "Test Token", symbol: "TST", decimals: 18 },
    };
    rpc.transfers = [
      { block: 100, from: WALLET_A, to: OTHER, value: 2n ** 256n - 1n },
      { block: 100, from: OTHER, to: WALLET_A, value: 2n },
      { block: 105, from: WALLET_A, to: OTHER, value: 3n },
    ];
    await backfill(WALLET_A, 100, 109);

    const token = {
      address: TOKEN,
      name: "Test Token",
      symbol: "TST",
      decimals: 18,
    };
    let first: any;
    for (let i = 0; i < 100; i += 1) {
      first = (await get(`../transfers?wallet=${WALLET_A}&limit=2`)).body;
      if (first.items[0].token.name) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(first.items).toMatchObject([
      { blockNumber: 105, value: "3", direction: "SENT", token },
      { blockNumber: 100, value: "2", direction: "RECEIVED", token },
    ]);

    const second = await get(
      `../transfers?wallet=${WALLET_A}&limit=2&cursor=${encodeURIComponent(first.nextCursor)}`,
    );
    expect(second.body).toMatchObject({
      items: [{ blockNumber: 100, value: (2n ** 256n - 1n).toString() }],
      nextCursor: null,
    });
    expect((await get("../wallets")).body.items).toEqual([
      { address: WALLET_A, ranges: [{ fromBlock: 100, toBlock: 109 }] },
    ]);
  });

  it("API 문서에 모든 요청이 있어야 한다.", async () => {
    const { body } = await get("../../docs-json");

    expect(Object.keys(body.paths).sort()).toEqual([
      "/api/indexer/backfill",
      "/api/indexer/forwardfill",
      "/api/indexer/jobs",
      "/api/indexer/jobs/{id}/run",
      "/api/indexer/jobs/{id}/stop",
      "/api/indexer/status",
      "/api/transfers",
      "/api/transfers/blocks",
      "/api/wallets",
    ]);
  });
});
