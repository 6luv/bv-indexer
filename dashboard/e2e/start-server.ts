// 화면 테스트용 서버. 가짜 RPC와 API 서버를 켜고, 테스트가 RPC를 바꿀 수 있는 주소를 연다.
// 저장소 최상위 폴더에서 실행한다: npx tsx dashboard/e2e/start-server.ts
import { execFileSync, spawn } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { Client } from "pg";
import { demoState, type RpcState } from "./demo-data";
import { API_PORT, API_URL, CONTROL_PORT } from "./ports";

// 서버 코드는 CommonJS라서 require로 불러온다.
const { FakeRpc } = createRequire(import.meta.url)(
  "../../src/tests/support/fake-rpc",
) as typeof import("../../src/tests/support/fake-rpc");

type Job = { id: string; status: string };

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
// 테스트마다 DB를 비우므로 테스트용 DB에서만 실행한다.
if (!new URL(databaseUrl).pathname.endsWith("_test")) {
  throw new Error("UI tests only run on a database ending in _test");
}

const rpc = new FakeRpc();
let rpcRunning = false;

async function startRpc(): Promise<string | null> {
  if (rpcRunning) return null;
  const url = await rpc.start();
  rpcRunning = true;
  return url;
}

async function stopRpc(): Promise<void> {
  if (!rpcRunning) return;
  rpcRunning = false;
  await rpc.stop();
}

function setState({ transfers, ...rest }: Partial<RpcState>): void {
  Object.assign(rpc, rest);
  if (transfers) {
    rpc.transfers = transfers.map((transfer) => ({
      ...transfer,
      value: BigInt(transfer.value),
    }));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function activeJobs(): Promise<Job[]> {
  const response = await fetch(`${API_URL}/api/indexer/jobs`);
  if (!response.ok) throw new Error(`jobs: HTTP ${response.status}`);
  const { items } = (await response.json()) as { items: Job[] };
  return items.filter(({ status }) => ["RUNNING", "RETRYING"].includes(status));
}

async function stopJobs(): Promise<void> {
  for (const { id } of await activeJobs()) {
    await fetch(`${API_URL}/api/indexer/jobs/${id}/stop`, { method: "POST" });
  }
  for (let i = 0; i < 200; i += 1) {
    if ((await activeJobs()).length === 0) return;
    await sleep(50);
  }
  throw new Error("jobs did not stop");
}

async function clearDatabase(): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ name: string }>(
      `SELECT quote_ident(tablename) AS name FROM pg_tables
       WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
    );
    if (rows.length === 0) return;
    const names = rows.map(({ name }) => `public.${name}`).join(", ");
    await client.query(`TRUNCATE ${names} RESTART IDENTITY CASCADE`);
  } finally {
    await client.end();
  }
}

async function reset(): Promise<void> {
  await startRpc();
  await stopJobs();
  await clearDatabase();
  rpc.reset();
  setState(demoState);
}

async function readJson(request: IncomingMessage): Promise<Partial<RpcState>> {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body ? JSON.parse(body) : {};
}

const actions: Record<string, (request: IncomingMessage) => Promise<unknown>> = {
  "GET /health": async () => undefined,
  "POST /reset": reset,
  "POST /rpc/start": startRpc,
  "POST /rpc/stop": stopRpc,
  "POST /state": async (request) => setState(await readJson(request)),
};

const control = createServer(async (request, response) => {
  const action = actions[`${request.method} ${request.url}`];
  try {
    if (action) await action(request);
    response.statusCode = action ? 200 : 404;
    response.end();
  } catch (error) {
    response.statusCode = 500;
    response.end(String(error));
  }
});

async function main(): Promise<void> {
  const rpcUrl = await startRpc();
  // 내 컴퓨터의 .env 값이 섞이지 않게 한다.
  const env = {
    ...process.env,
    DOTENV_CONFIG_PATH: "/dev/null",
    DATABASE_URL: databaseUrl,
    RPC_URL: rpcUrl!,
    HOST: "127.0.0.1",
    PORT: String(API_PORT),
  };
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env, stdio: "pipe" });
  // 지난번에 남은 작업이 이어서 실행되지 않게 서버보다 먼저 비운다.
  await clearDatabase();

  const api = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
  api.on("exit", (code) => process.exit(code ?? 0));
  process.on("exit", () => api.kill());
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => api.kill());
  }

  for (let i = 0; ; i += 1) {
    if (await activeJobs().then(() => true, () => false)) break;
    if (i === 200) throw new Error("API server did not start");
    await sleep(100);
  }
  await reset();
  control.listen(CONTROL_PORT, "127.0.0.1");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
