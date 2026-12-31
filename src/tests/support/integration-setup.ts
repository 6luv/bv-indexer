import { execSync } from "node:child_process";

// 통합 테스트는 DB를 비우므로 테스트용 DB인지 먼저 확인한다.
export default function setup(): void {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required. Copy .env.test.example first.");
  }

  if (!new URL(databaseUrl).pathname.endsWith("_test")) {
    throw new Error("Integration tests only run on a database ending in _test");
  }

  execSync("npx prisma migrate deploy", { stdio: "pipe" });
}
