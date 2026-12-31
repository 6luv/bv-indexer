import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const WALLET = "0x742d35cc6634c0532925a3b844bc454e4438f44e";

// API 문서에 보여 줄 모양이다. 값 검사는 sync-request.parser.ts에서 한다.
export class StartBackfillRequest {
  @ApiProperty({ type: String, example: WALLET })
  targetWalletAddress!: string;

  @ApiProperty({ type: Number, example: 10_000_000 })
  startBlock!: number;

  @ApiProperty({
    type: Number,
    example: 10_000_999,
    description: "확정된 블록까지만 넣을 수 있습니다.",
  })
  endBlock!: number;

  @ApiPropertyOptional({ type: Number, default: 100, minimum: 1, maximum: 10_000 })
  batchSize?: number;
}

export class StartForwardfillRequest {
  @ApiProperty({ type: String, example: WALLET })
  targetWalletAddress!: string;

  @ApiPropertyOptional({
    type: Number,
    default: 3000,
    minimum: 1,
    maximum: 3_600_000,
  })
  pollingIntervalMs?: number;
}
