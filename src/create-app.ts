import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  ExpressAdapter,
  type NestExpressApplication,
} from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { setupApiDocs } from "./shared/api-docs";

// 내 컴퓨터의 서버와 Vercel 함수가 같이 쓴다.
export async function createApp(): Promise<NestExpressApplication> {
  // Nest가 이름으로 찾는 패키지는 묶은 파일에 들어가지 않아서 어댑터를 직접 넘긴다.
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(),
  );
  setupApiDocs(app);
  return app;
}
