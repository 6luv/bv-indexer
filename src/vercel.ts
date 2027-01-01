import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "./create-app";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

let handler: Promise<Handler> | undefined;

async function createHandler(): Promise<Handler> {
  const app = await createApp();
  await app.init();
  return app.getHttpAdapter().getInstance() as Handler;
}

// Vercel 함수의 시작점. 앱은 인스턴스마다 한 번만 만들고, 실패하면 다음 요청에서 다시 만든다.
export default async function handle(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  handler ??= createHandler().catch((error: unknown) => {
    handler = undefined;
    throw error;
  });
  (await handler)(request, response);
}
