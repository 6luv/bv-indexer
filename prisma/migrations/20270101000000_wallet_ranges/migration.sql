-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('BACKFILL', 'FORWARDFILL');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('RUNNING', 'RETRYING', 'STOPPED', 'COMPLETED', 'FAILED');

-- AlterTable
ALTER TABLE "transactions" ALTER COLUMN "value" SET DATA TYPE DECIMAL(78,0);

-- AlterTable
ALTER TABLE "transfer_events" ALTER COLUMN "value" SET DATA TYPE DECIMAL(78,0);

-- 이전 진행 위치에는 지갑 정보가 없어 옮길 수 없다. 저장된 전송 기록은 그대로 둔다.
-- DropTable
DROP TABLE IF EXISTS "Checkpoint";
DROP TABLE IF EXISTS "checkpoint";

-- DropEnum
DROP TYPE "CheckpointType";

-- CreateTable
CREATE TABLE "sync_jobs" (
    "id" UUID NOT NULL,
    "type" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL,
    "wallet_address" VARCHAR(42) NOT NULL,
    "start_block" BIGINT NOT NULL,
    "end_block" BIGINT,
    "batch_size" INTEGER,
    "polling_interval_ms" INTEGER,
    "last_processed_block" BIGINT,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sync_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indexed_ranges" (
    "wallet_address" VARCHAR(42) NOT NULL,
    "from_block" BIGINT NOT NULL,
    "to_block" BIGINT NOT NULL,

    CONSTRAINT "indexed_ranges_pkey" PRIMARY KEY ("wallet_address","from_block")
);

-- CreateIndex
CREATE INDEX "sync_jobs_type_created_at_idx" ON "sync_jobs"("type", "created_at");

-- 같은 지갑의 같은 작업이 동시에 두 개 실행되지 않게 한다.
CREATE UNIQUE INDEX "sync_jobs_one_active_key" ON "sync_jobs"("wallet_address", "type") WHERE "status" IN ('RUNNING', 'RETRYING');
