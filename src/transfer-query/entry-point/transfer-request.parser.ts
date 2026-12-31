import {
  parseBlockNumber,
  parsePositiveInteger,
  parseWalletAddress,
  rejectRequest,
} from "@/sync/entry-point/sync-request.parser";
import {
  TransferCursor,
  TransferDirection,
  TransferFilter,
} from "../domain/transfer-query.repository";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;
// log_index 컬럼(INTEGER)의 최댓값
const MAX_LOG_INDEX = 2_147_483_647;

function parseDirection(value: unknown): TransferDirection {
  switch (value) {
    case undefined:
    case "all":
      return "ALL";
    case "sent":
      return "SENT";
    case "received":
      return "RECEIVED";
    default:
      rejectRequest("direction", "direction must be all, sent or received");
  }
}

function parseCursor(value: unknown): TransferCursor {
  const match =
    typeof value === "string" ? /^(\d{1,18}):(\d{1,10})$/.exec(value) : null;
  const logIndex = Number(match?.[2]);

  if (!match?.[1] || logIndex > MAX_LOG_INDEX) {
    rejectRequest("cursor", "cursor must be a nextCursor value");
  }
  return { blockNumber: BigInt(match[1]), logIndex };
}

export function parseTransferFilter(
  query: Record<string, unknown>,
): TransferFilter {
  const filter: TransferFilter = {
    walletAddress: parseWalletAddress(query.wallet, "wallet"),
    direction: parseDirection(query.direction),
    limit: parsePositiveInteger(
      query.limit ?? DEFAULT_LIMIT,
      "limit",
      MAX_LIMIT,
    ),
  };

  if (query.token !== undefined) {
    filter.tokenAddress = parseWalletAddress(query.token, "token");
  }
  if (query.fromBlock !== undefined) {
    filter.fromBlock = parseBlockNumber(query.fromBlock, "fromBlock");
  }
  if (query.toBlock !== undefined) {
    filter.toBlock = parseBlockNumber(query.toBlock, "toBlock");
  }
  if (query.cursor !== undefined) {
    filter.cursor = parseCursor(query.cursor);
  }

  if (
    filter.fromBlock !== undefined &&
    filter.toBlock !== undefined &&
    filter.fromBlock > filter.toBlock
  ) {
    rejectRequest(
      "fromBlock",
      "fromBlock must be less than or equal to toBlock",
    );
  }
  return filter;
}
