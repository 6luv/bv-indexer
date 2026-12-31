-- CreateTable
CREATE TABLE "recent_blocks" (
    "number" BIGINT NOT NULL,
    "hash" VARCHAR(66) NOT NULL,

    CONSTRAINT "recent_blocks_pkey" PRIMARY KEY ("number")
);
