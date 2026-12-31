import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { API_URL, CONTROL_URL, WEB_PORT, WEB_URL } from "./e2e/ports";

const dashboardDir = fileURLToPath(new URL(".", import.meta.url));
const rootDir = fileURLToPath(new URL("..", import.meta.url));

// DATABASE_URL이 없으면 통합 테스트처럼 .env.test에서 읽는다.
const startServer = "tsx dashboard/e2e/start-server.ts";
const serverCommand = process.env.DATABASE_URL
  ? `npx ${startServer}`
  : `npx dotenv -e .env.test -- ${startServer}`;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/test-results",
  // 서버와 DB 하나를 같이 쓰므로 한 번에 하나씩 실행한다.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  timeout: 45_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    baseURL: WEB_URL,
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: serverCommand,
      cwd: rootDir,
      url: `${CONTROL_URL}/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
    {
      command: `npx vite --config e2e/vite.config.ts --port ${WEB_PORT} --strictPort`,
      cwd: dashboardDir,
      url: WEB_URL,
      env: { API_URL },
      reuseExistingServer: false,
    },
  ],
});
