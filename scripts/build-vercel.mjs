// 대시보드는 정적 파일로, API는 함수 하나로 묶어 .vercel/output에 넣는다.
// https://vercel.com/docs/build-output-api
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const dashboard = join(root, "dashboard");
const output = join(root, ".vercel/output");
const apiFunction = join(output, "functions/api.func");
const require = createRequire(import.meta.url);

function run(command, args, cwd = root) {
  const { status } = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2));
}

// 실행 중인 개발 서버가 쓰는 패키지를 지우지 않게, 내 컴퓨터에서는 없을 때만 설치한다.
if (process.env.VERCEL || !existsSync(join(dashboard, "node_modules"))) {
  run("npm", ["ci"], dashboard);
}
run("npm", ["run", "build"], dashboard);

// 접속할 주소는 prisma.config.ts가 고른다.
if (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL) {
  run("npx", ["prisma", "migrate", "deploy"]);
}

rmSync(output, { recursive: true, force: true });
mkdirSync(apiFunction, { recursive: true });
cpSync(join(dashboard, "dist"), join(output, "static"), { recursive: true });

await build({
  entryPoints: [join(root, "src/vercel.ts")],
  outfile: join(apiFunction, "index.js"),
  tsconfig: join(root, "tsconfig.json"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  keepNames: true,
  logLevel: "error",
  // 설치하지 않은 Nest 선택 패키지. 없으면 Nest가 알아서 건너뛴다.
  external: [
    "@nestjs/microservices",
    "@nestjs/microservices/*",
    "@nestjs/websockets",
    "@nestjs/websockets/*",
    "class-transformer",
    "class-transformer/*",
    "class-validator",
  ],
});

// API 문서 화면은 묶은 파일 옆에서 이 파일들을 찾는다.
const swaggerUi = dirname(require.resolve("swagger-ui-dist/package.json"));
for (const file of [
  "favicon-16x16.png",
  "favicon-32x32.png",
  "swagger-ui-bundle.js",
  "swagger-ui-standalone-preset.js",
  "swagger-ui.css",
]) {
  cpSync(join(swaggerUi, file), join(apiFunction, file));
}

writeJson(join(apiFunction, "package.json"), { type: "commonjs" });
writeJson(join(apiFunction, ".vc-config.json"), {
  runtime: "nodejs24.x",
  handler: "index.js",
  launcherType: "Nodejs",
  shouldAddHelpers: false,
  supportsResponseStreaming: true,
  maxDuration: 60,
  // Neon DB와 같은 싱가포르
  regions: ["sin1"],
});
writeJson(join(output, "config.json"), {
  version: 3,
  routes: [
    { src: "^/(?:api|docs)(?:/.*)?$", dest: "/api" },
    { src: "^/docs-(?:json|yaml)$", dest: "/api" },
    {
      src: "^/assets/.*$",
      headers: { "cache-control": "public, max-age=31536000, immutable" },
      continue: true,
    },
    { handle: "filesystem" },
  ],
});
