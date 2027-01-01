import { ApiProperty } from "@nestjs/swagger";
import { JobType } from "@/shared/types/job-type.enum";
import { SyncJobProgress } from "../application/get-sync-jobs.service";
import { SyncJob } from "../domain/model/sync-job";

const toNumber = (value: bigint | null) =>
  value === null ? null : Number(value);

export class SyncJobResponse {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ enum: JobType })
  type!: JobType;

  @ApiProperty({
    enum: ["RUNNING", "RETRYING", "STOPPED", "COMPLETED", "FAILED"],
  })
  status!: SyncJob["status"];

  @ApiProperty({ type: String })
  walletAddress!: string;

  @ApiProperty({ type: Number })
  startBlock!: number;

  @ApiProperty({ type: Number, nullable: true })
  endBlock!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "시작 블록부터 빠짐없이 읽은 마지막 블록",
  })
  lastProcessedBlock!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "과거 수집에서 읽은 비율(0~100). 새 블록 확인은 null",
  })
  progressPercent!: number | null;

  @ApiProperty({ type: String, nullable: true, example: "RPC request failed" })
  errorMessage!: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt!: string;

  static from({ job, progressPercent }: SyncJobProgress): SyncJobResponse {
    return {
      id: job.id,
      type: job.type,
      status: job.status,
      walletAddress: job.walletAddress,
      startBlock: Number(job.startBlock),
      endBlock: toNumber(job.endBlock),
      lastProcessedBlock: toNumber(job.lastProcessedBlock),
      progressPercent,
      errorMessage: job.lastError,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
    };
  }
}

export class SyncJobListResponse {
  @ApiProperty({ type: [SyncJobResponse] })
  items!: SyncJobResponse[];
}

export class IndexerStatusResponse {
  @ApiProperty({
    type: Boolean,
    description: "수집할 때 Infura API 키를 x-infura-key로 보내야 하는지",
  })
  needsApiKey!: boolean;

  @ApiProperty({ type: Boolean })
  rpcConnected!: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "RPC가 끊겼으면 null",
  })
  latestBlock!: number | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    description: "최신 블록에 기록된 생성 시각. RPC가 끊겼으면 null",
  })
  latestBlockTime!: string | null;

  @ApiProperty({ type: Number })
  transactionCount!: number;

  @ApiProperty({ type: Number })
  transferCount!: number;
}
