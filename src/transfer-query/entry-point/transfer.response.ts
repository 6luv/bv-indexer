import { ApiProperty } from "@nestjs/swagger";

export class TokenResponse {
  @ApiProperty({ type: String })
  address!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  symbol!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  decimals!: number | null;
}

export class TransferResponse {
  @ApiProperty({ type: String })
  transactionHash!: string;

  @ApiProperty({ type: Number })
  logIndex!: number;

  @ApiProperty({ type: Number })
  blockNumber!: number;

  @ApiProperty({ type: String, format: "date-time" })
  timestamp!: string;

  @ApiProperty({
    type: String,
    enum: ["SENT", "RECEIVED", "SELF"],
    description: "조회한 지갑 기준",
  })
  direction!: "SENT" | "RECEIVED" | "SELF";

  @ApiProperty({ type: String })
  fromAddress!: string;

  @ApiProperty({ type: String })
  toAddress!: string;

  @ApiProperty({
    type: String,
    description: "소수 자릿수를 적용하지 않은 정수",
    example: "1000000000000000000",
  })
  value!: string;

  @ApiProperty({ type: TokenResponse })
  token!: TokenResponse;
}

export class TransferListResponse {
  @ApiProperty({ type: [TransferResponse] })
  items!: TransferResponse[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: "다음 페이지가 없으면 null",
    example: "10721400:12",
  })
  nextCursor!: string | null;
}

export class BlockTransferCountResponse {
  @ApiProperty({ type: Number })
  blockNumber!: number;

  @ApiProperty({ type: Number, description: "받은 전송 수 (IN)" })
  received!: number;

  @ApiProperty({ type: Number, description: "보낸 전송 수 (OUT)" })
  sent!: number;
}

export class BlockTransferCountListResponse {
  @ApiProperty({ type: [BlockTransferCountResponse] })
  items!: BlockTransferCountResponse[];
}

export class BlockRangeResponse {
  @ApiProperty({ type: Number })
  fromBlock!: number;

  @ApiProperty({ type: Number })
  toBlock!: number;
}

export class WalletResponse {
  @ApiProperty({ type: String })
  address!: string;

  @ApiProperty({ type: [BlockRangeResponse] })
  ranges!: BlockRangeResponse[];
}

export class WalletListResponse {
  @ApiProperty({ type: [WalletResponse] })
  items!: WalletResponse[];
}
