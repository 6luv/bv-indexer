import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: "http://localhost:5173",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });

  // 공개 여부를 정하기 전까지는 내 컴퓨터에서만 접속할 수 있게 한다.
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3001);

  await app.listen(port, host);
}

bootstrap();
