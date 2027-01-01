import { Injectable } from "@nestjs/common";
import { Prisma } from "@/generated/prisma";
import { prisma } from "@/shared/database/prisma-client";
import {
  BlockTransferCount,
  BlockTransferFilter,
  IndexedWallet,
  TransferFilter,
  TransferQueryRepository,
  TransferRecord,
} from "../domain/transfer-query.repository";

type TransferRow = Omit<TransferRecord, "token"> & {
  tokenAddress: string;
  tokenName: string | null;
  tokenSymbol: string | null;
  tokenDecimals: number | null;
};

function toConditions(
  filter: Pick<
    TransferFilter,
    "tokenAddress" | "fromBlock" | "toBlock" | "cursor"
  >,
): Prisma.Sql {
  const { tokenAddress, fromBlock, toBlock, cursor } = filter;
  const conditions: Prisma.Sql[] = [];

  if (tokenAddress !== undefined) {
    conditions.push(Prisma.sql`AND token_address = ${tokenAddress}`);
  }
  if (fromBlock !== undefined) {
    conditions.push(Prisma.sql`AND block_number >= ${fromBlock}::bigint`);
  }
  if (toBlock !== undefined) {
    conditions.push(Prisma.sql`AND block_number <= ${toBlock}::bigint`);
  }
  if (cursor !== undefined) {
    conditions.push(
      Prisma.sql`AND (block_number, log_index) < (${cursor.blockNumber}::bigint, ${cursor.logIndex}::int)`,
    );
  }
  return conditions.length > 0 ? Prisma.join(conditions, " ") : Prisma.empty;
}

// OR로 묶으면 인덱스 순서대로 읽지 못해서 보낸 기록과 받은 기록을 따로 읽는다.
function toSource(filter: TransferFilter): Prisma.Sql {
  const { walletAddress, direction, limit } = filter;
  const select = (address: Prisma.Sql) => Prisma.sql`(
    SELECT * FROM transfer_events
    WHERE ${address} ${toConditions(filter)}
    ORDER BY block_number DESC, log_index DESC
    LIMIT ${limit}::int
  )`;
  const sent = Prisma.sql`from_address = ${walletAddress}`;
  const received = Prisma.sql`to_address = ${walletAddress}`;

  switch (direction) {
    case "SENT":
      return select(sent);
    case "RECEIVED":
      return select(received);
    case "ALL":
      // 자신에게 보낸 기록은 보낸 쪽에서 이미 읽는다.
      return Prisma.sql`(${select(sent)} UNION ALL ${select(
        Prisma.sql`${received} AND from_address <> ${walletAddress}`,
      )})`;
  }
}

@Injectable()
export class PostgresTransferQueryRepository implements TransferQueryRepository {
  async findTransfers(filter: TransferFilter): Promise<TransferRecord[]> {
    const [, rows] = await prisma.$transaction([
      // block_number 인덱스로 다른 지갑의 기록까지 훑지 않고 지갑별 인덱스를 쓰게 한다.
      prisma.$executeRaw`SET LOCAL enable_incremental_sort = off`,
      prisma.$queryRaw<TransferRow[]>`
        SELECT
          e.transaction_hash AS "transactionHash",
          e.log_index AS "logIndex",
          e.block_number AS "blockNumber",
          e.block_timestamp AS "blockTimestamp",
          e.from_address AS "fromAddress",
          e.to_address AS "toAddress",
          e.value::text AS "value",
          e.token_address AS "tokenAddress",
          t.name AS "tokenName",
          t.symbol AS "tokenSymbol",
          t.decimals AS "tokenDecimals"
        FROM ${toSource(filter)} e
        LEFT JOIN tokens t ON t.address = e.token_address
        ORDER BY e.block_number DESC, e.log_index DESC
        LIMIT ${filter.limit}::int
      `,
    ]);

    return rows.map(
      ({ tokenAddress, tokenName, tokenSymbol, tokenDecimals, ...transfer }) => ({
        ...transfer,
        token: {
          address: tokenAddress,
          name: tokenName,
          symbol: tokenSymbol,
          decimals: tokenDecimals,
        },
      }),
    );
  }

  async countTransfersByBlock(
    filter: BlockTransferFilter,
  ): Promise<BlockTransferCount[]> {
    const { walletAddress } = filter;
    const conditions = toConditions(filter);

    return prisma.$queryRaw<BlockTransferCount[]>`
      SELECT
        block_number AS "blockNumber",
        SUM(received)::int AS "received",
        SUM(sent)::int AS "sent"
      FROM (
        SELECT block_number, 1 AS received, 0 AS sent FROM transfer_events
        WHERE to_address = ${walletAddress} ${conditions}
        UNION ALL
        SELECT block_number, 0 AS received, 1 AS sent FROM transfer_events
        WHERE from_address = ${walletAddress} ${conditions}
      ) counted
      GROUP BY block_number
      ORDER BY block_number
    `;
  }

  async findWallets(ownerHash?: string | null): Promise<IndexedWallet[]> {
    if (ownerHash === null) return [];
    const jobs =
      ownerHash === undefined
        ? null
        : await prisma.syncJob.findMany({
            where: { ownerHash },
            select: { walletAddress: true },
            distinct: ["walletAddress"],
          });
    const rows = await prisma.indexedRange.findMany({
      where: jobs
        ? { walletAddress: { in: jobs.map((job) => job.walletAddress) } }
        : {},
      orderBy: [{ walletAddress: "asc" }, { fromBlock: "asc" }],
    });
    const wallets = new Map<string, IndexedWallet>();

    for (const { walletAddress, fromBlock, toBlock } of rows) {
      const wallet = wallets.get(walletAddress) ?? {
        address: walletAddress,
        ranges: [],
      };
      wallet.ranges.push({ fromBlock, toBlock });
      wallets.set(walletAddress, wallet);
    }
    return [...wallets.values()];
  }
}
