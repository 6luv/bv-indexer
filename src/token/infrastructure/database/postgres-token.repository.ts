import { Injectable } from "@nestjs/common";
import { prisma } from "@/shared/database/prisma-client";
import { Token } from "@/token/domain/model/token";
import { TokenRepository } from "@/token/domain/repository/token.repository";

@Injectable()
export class PostgresTokenRepository implements TokenRepository {
  async findMissingAddresses(limit: number): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ token_address: string }[]>`
      SELECT DISTINCT e.token_address
      FROM transfer_events e
      WHERE NOT EXISTS (
        SELECT 1 FROM tokens t WHERE t.address = e.token_address
      )
      LIMIT ${limit}`;
    return rows.map((row) => row.token_address);
  }

  // 이미 저장한 토큰은 그대로 둔다.
  async save({ address, name, symbol, decimals }: Token): Promise<void> {
    await prisma.token.createMany({
      data: [{ address, name, symbol, decimals }],
      skipDuplicates: true,
    });
  }
}
