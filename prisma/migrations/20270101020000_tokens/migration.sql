-- DropIndex
DROP INDEX "transfer_events_from_address_idx";

-- DropIndex
DROP INDEX "transfer_events_to_address_idx";

-- CreateTable
CREATE TABLE "tokens" (
    "address" VARCHAR(42) NOT NULL,
    "name" TEXT,
    "symbol" TEXT,
    "decimals" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tokens_pkey" PRIMARY KEY ("address")
);

-- CreateIndex
CREATE INDEX "transfer_events_from_address_block_number_log_index_idx" ON "transfer_events"("from_address", "block_number", "log_index");

-- CreateIndex
CREATE INDEX "transfer_events_to_address_block_number_log_index_idx" ON "transfer_events"("to_address", "block_number", "log_index");

