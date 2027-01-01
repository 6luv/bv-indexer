import { Controller, Get, Headers, Inject, Query } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { ErrorResponse } from "@/shared/error/error.response";
import { isVisitorMode, toOwnerHash } from "@/shared/visitor";
import {
  TRANSFER_QUERY_REPOSITORY,
  TransferQueryRepository,
  TransferRecord,
} from "../domain/transfer-query.repository";
import {
  DEFAULT_LIMIT,
  MAX_BLOCK_SPAN,
  MAX_LIMIT,
  parseBlockTransferFilter,
  parseTransferFilter,
} from "./transfer-request.parser";
import {
  BlockTransferCountListResponse,
  TransferListResponse,
  TransferResponse,
  WalletListResponse,
} from "./transfer.response";

function toTransferResponse(
  transfer: TransferRecord,
  walletAddress: string,
): TransferResponse {
  const { blockNumber, blockTimestamp, ...rest } = transfer;
  const isSender = transfer.fromAddress === walletAddress;
  const isReceiver = transfer.toAddress === walletAddress;

  return {
    ...rest,
    blockNumber: Number(blockNumber),
    timestamp: new Date(Number(blockTimestamp) * 1000).toISOString(),
    direction: isSender ? (isReceiver ? "SELF" : "SENT") : "RECEIVED",
  };
}

@ApiTags("전송 기록")
@Controller("api")
export class TransferController {
  constructor(
    @Inject(TRANSFER_QUERY_REPOSITORY)
    private readonly transferQueryRepository: TransferQueryRepository,
  ) {}

  @Get("transfers")
  @ApiOperation({ summary: "지갑의 전송 기록을 최신순으로 조회" })
  @ApiQuery({ name: "wallet", type: String, description: "지갑 주소" })
  @ApiQuery({
    name: "token",
    type: String,
    required: false,
    description: "토큰 컨트랙트 주소",
  })
  @ApiQuery({
    name: "direction",
    enum: ["all", "sent", "received"],
    required: false,
    description: "기본값 all",
  })
  @ApiQuery({ name: "fromBlock", type: Number, required: false })
  @ApiQuery({ name: "toBlock", type: Number, required: false })
  @ApiQuery({
    name: "limit",
    type: Number,
    required: false,
    description: `1~${MAX_LIMIT}, 기본값 ${DEFAULT_LIMIT}`,
  })
  @ApiQuery({
    name: "cursor",
    type: String,
    required: false,
    description: "이전 응답의 nextCursor",
  })
  @ApiOkResponse({ type: TransferListResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  async getTransfers(
    @Query() query: Record<string, unknown>,
  ): Promise<TransferListResponse> {
    const filter = parseTransferFilter(query);
    // 하나 더 읽어서 다음 페이지가 있는지 확인한다.
    const transfers = await this.transferQueryRepository.findTransfers({
      ...filter,
      limit: filter.limit + 1,
    });
    const page = transfers.slice(0, filter.limit);
    const last = page[page.length - 1];

    return {
      items: page.map((transfer) =>
        toTransferResponse(transfer, filter.walletAddress),
      ),
      nextCursor:
        last && transfers.length > filter.limit
          ? `${last.blockNumber}:${last.logIndex}`
          : null,
    };
  }

  @Get("transfers/blocks")
  @ApiOperation({ summary: "블록별로 받은 전송과 보낸 전송 수 조회" })
  @ApiQuery({ name: "wallet", type: String, description: "지갑 주소" })
  @ApiQuery({
    name: "token",
    type: String,
    required: false,
    description: "토큰 컨트랙트 주소",
  })
  @ApiQuery({ name: "fromBlock", type: Number })
  @ApiQuery({
    name: "toBlock",
    type: Number,
    description: `한 번에 최대 ${MAX_BLOCK_SPAN}블록`,
  })
  @ApiOkResponse({ type: BlockTransferCountListResponse })
  @ApiBadRequestResponse({ type: ErrorResponse })
  async getBlockCounts(
    @Query() query: Record<string, unknown>,
  ): Promise<BlockTransferCountListResponse> {
    const counts = await this.transferQueryRepository.countTransfersByBlock(
      parseBlockTransferFilter(query),
    );

    return {
      items: counts.map(({ blockNumber, received, sent }) => ({
        blockNumber: Number(blockNumber),
        received,
        sent,
      })),
    };
  }

  @Get("wallets")
  @ApiOperation({ summary: "저장된 지갑과 읽은 블록 구간 조회" })
  @ApiOkResponse({ type: WalletListResponse })
  async getWallets(
    @Headers("x-visitor-id") visitorId?: string,
  ): Promise<WalletListResponse> {
    const wallets = await this.transferQueryRepository.findWallets(
      isVisitorMode() ? toOwnerHash(visitorId) : undefined,
    );

    return {
      items: wallets.map(({ address, ranges }) => ({
        address,
        ranges: ranges.map(({ fromBlock, toBlock }) => ({
          fromBlock: Number(fromBlock),
          toBlock: Number(toBlock),
        })),
      })),
    };
  }
}
