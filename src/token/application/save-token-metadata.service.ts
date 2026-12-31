import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from "@nestjs/common";
import { redactSecrets } from "@/shared/error/public-error";
import { TokenMetadata } from "../domain/model/token";
import {
  TOKEN_METADATA_READER,
  TokenMetadataReader,
} from "../domain/protocol/token-metadata-reader.protocol";
import {
  TOKEN_REPOSITORY,
  TokenRepository,
} from "../domain/repository/token.repository";

const CHUNK_SIZE = 50;

// 전송 기록에 나온 토큰의 이름과 소수 자릿수를 채운다.
// 인덱싱에 영향을 주지 않도록 오류는 로그만 남기고, 못 읽은 토큰은 다음 실행에서 다시 읽는다.
@Injectable()
export class SaveTokenMetadataService implements OnApplicationShutdown {
  private readonly logger = new Logger(SaveTokenMetadataService.name);
  private currentRun: Promise<void> | null = null;
  private runAgain = false;
  private isShuttingDown = false;
  private stopWaiting: () => void = () => undefined;

  constructor(
    @Inject(TOKEN_REPOSITORY)
    private readonly tokenRepository: TokenRepository,
    @Inject(TOKEN_METADATA_READER)
    private readonly tokenMetadataReader: TokenMetadataReader,
  ) {}

  // 실행 중에 여러 번 불러도 끝난 뒤 한 번만 더 실행한다.
  saveMissing(): Promise<void> {
    if (this.isShuttingDown) return Promise.resolve();

    if (this.currentRun) {
      this.runAgain = true;
    } else {
      this.currentRun = this.runUntilDone();
    }
    return this.currentRun;
  }

  // RPC 응답은 기다리지 않고, 진행 중인 DB 작업만 끝나기를 기다린다.
  async onApplicationShutdown(): Promise<void> {
    this.isShuttingDown = true;
    this.stopWaiting();
    await this.currentRun;
  }

  private async runUntilDone(): Promise<void> {
    const stopped = new Promise<null>((resolve) => {
      this.stopWaiting = () => resolve(null);
    });

    do {
      this.runAgain = false;
      try {
        await this.saveAll(stopped);
      } catch (error) {
        this.logError("Missing tokens could not be read", error);
      }
    } while (this.runAgain && !this.isShuttingDown);

    this.currentRun = null;
  }

  private async saveAll(stopped: Promise<null>): Promise<void> {
    const failed = new Set<string>();

    while (!this.isShuttingDown) {
      // 실패한 토큰도 다시 조회되므로 그만큼 더 읽고 제외한다.
      const missing = await this.tokenRepository.findMissingAddresses(
        CHUNK_SIZE + failed.size,
      );
      const addresses = missing.filter((address) => !failed.has(address));
      if (addresses.length === 0) return;

      const batch = await this.readBatch(addresses, stopped);

      // 한꺼번에 읽지 못한 토큰은 하나씩 다시 읽는다.
      for (const address of addresses) {
        if (this.isShuttingDown) return;

        try {
          await this.saveOne(address, batch.get(address), stopped);
        } catch (error) {
          failed.add(address);
          this.logError(`Token ${address} could not be saved`, error);
        }
      }
    }
  }

  private async readBatch(
    addresses: string[],
    stopped: Promise<null>,
  ): Promise<Map<string, TokenMetadata>> {
    try {
      const batch = await Promise.race([
        this.tokenMetadataReader.getTokenMetadataBatch(addresses),
        stopped,
      ]);
      return batch ?? new Map();
    } catch (error) {
      this.logError("Tokens could not be read together", error);
      return new Map();
    }
  }

  private async saveOne(
    address: string,
    metadataInBatch: TokenMetadata | undefined,
    stopped: Promise<null>,
  ): Promise<void> {
    const metadata =
      metadataInBatch ??
      (await Promise.race([
        this.tokenMetadataReader.getTokenMetadata(address),
        stopped,
      ]));
    if (metadata === null || this.isShuttingDown) return;

    await this.tokenRepository.save({ address, ...metadata });
  }

  private logError(message: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.logger.warn(
      `${message}: ${redactSecrets(detail).replace(/\s+/g, " ").trim()}`,
    );
  }
}
