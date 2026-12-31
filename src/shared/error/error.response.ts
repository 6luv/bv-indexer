import { ApiProperty } from "@nestjs/swagger";

// 모든 오류 응답의 모양 (api-exception.filter.ts)
export class ErrorResponse {
  @ApiProperty({ type: Boolean, example: false })
  ok!: false;

  @ApiProperty({ type: String, example: "INVALID_REQUEST" })
  code!: string;

  @ApiProperty({ type: String })
  message!: string;

  @ApiProperty({
    type: String,
    required: false,
    description: "값이 잘못된 요청 항목",
  })
  field?: string;
}
