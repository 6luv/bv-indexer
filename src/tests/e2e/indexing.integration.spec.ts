import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FakeRpc } from "@/tests/support/fake-rpc";

const WALLET_A = "0x" + "a".repeat(40);
const WALLET_B = "0x" + "b".repeat(40);
const OTHER = "0x" + "9".repeat(40);
const UINT256_MAX = 2n ** 256n - 1n;

// 실제 서버와 DB를 켜고 가짜 RPC에 연결해서 확인한다.
describe("인덱싱 전체 흐름", () => {
  const rpc = new FakeRpc();
  let app: INestApplication;
  let baseUrl: string;
  let prisma: typeof import("@/shared/database/prisma-client").prisma;

  const startApp = async () => {
    const { AppModule } = await import("@/app.module");
    app = await NestFactory.create(AppModule, { logger: false });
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

  const getStatus = async () => (await fetch(`${baseUrl}/status`)).json();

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
    expect(response.body.ok).toBe(true);
    return waitFor((status) => status.backfill.status !== "RUNNING");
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
    process.env.RPC_URL = await rpc.start();
    jest.spyOn(console, "log").mockImplementation(() => undefined);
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
    await post("forwardfill/stop");
    await waitFor((status) => status.forwardfill.status !== "RUNNING");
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
    expect(failed.errorMessage).toContain("temporary upstream error");
    expect(failed.backfill.lastProcessedBlock).toBe(109);

    rpc.failingBlock = null;
    const completed = await backfill(WALLET_A, 100, 159);

    expect(rpc.hasRead(105)).toBe(false);
    expect(rpc.hasRead(125)).toBe(false);
    expectBlocksRead(110, 119);
    expectBlocksRead(130, 159);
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
      await post("forwardfill/stop");
      await waitFor((s) => s.forwardfill.status !== "RUNNING");
    };

    await follow(WALLET_A, 1000);
    rpc.latestBlock = 1005;
    await follow(WALLET_B, 1005);
    expect(rpc.hasRead(1004)).toBe(false);

    await follow(WALLET_A, 1005);
    expectBlocksRead(1001, 1005);
    expect(rpc.hasRead(1000)).toBe(false);
  });

  it("서버가 갑자기 꺼져 작업이 실행 중으로 남아도 다시 시작할 수 있어야 한다.", async () => {
    await prisma.$executeRaw`
      INSERT INTO sync_jobs (id, type, status, wallet_address, start_block, updated_at)
      VALUES (gen_random_uuid(), 'BACKFILL', 'RUNNING', ${WALLET_A}, 100, now())`;
    await app.close();
    await startApp();

    await backfill(WALLET_A, 100, 109);
    expectBlocksRead(100, 109);
  });
});
