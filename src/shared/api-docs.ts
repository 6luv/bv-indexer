import { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";

export function setupApiDocs(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle("BV Indexer API")
    .setDescription("이더리움 메인넷 지갑의 ERC-20 전송 기록을 모으고 조회합니다.")
    .setVersion("1.0")
    .build();

  SwaggerModule.setup("docs", app, () =>
    SwaggerModule.createDocument(app, config),
  );
}
