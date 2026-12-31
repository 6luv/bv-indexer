import { Module } from "@nestjs/common";
import { SyncController } from "./sync/entry-point/sync.controller";
import { Erc20TransferEventDecoder } from "./transfer-indexing/infrastructure/decoder/erc20-transfer-event.decoder";
import { PostgresTransactionRepository } from "./transfer-indexing/infrastructure/database/postgres-transaction.repository";
import { PostgresTransferEventRepository } from "./transfer-indexing/infrastructure/database/postgres-transfer-event.repository";
import { TRANSACTION_REPOSITORY } from "./transfer-indexing/domain/repository/transaction.repository";
import { TRANSFER_EVENT_REPOSITORY } from "./transfer-indexing/domain/repository/transfer-event.repository";
import { LOG_READER } from "./transfer-indexing/domain/protocol/log-reader.protocol";
import { TRANSACTION_READER } from "./transfer-indexing/domain/protocol/transaction-reader.protocol";
import { BlockchainBlockReader } from "./sync/infrastructure/rpc/blockchain-block-reader";
import { BlockchainLogReader } from "./transfer-indexing/infrastructure/rpc/blockchain-log-reader";
import { BlockchainTransactionReader } from "./transfer-indexing/infrastructure/rpc/blockchain-transaction-reader";
import { BLOCKCHAIN_CLIENT } from "./shared/domain/protocol/blockchain-client.protocol";
import { ViemBlockchainClient } from "./shared/viem/viem-blockchain-client";
import { BLOCK_READER } from "./sync/domain/protocol/block-reader.protocol";
import { SYNC_JOB_REPOSITORY } from "./sync/domain/repository/sync-job.repository";
import { INDEXED_BLOCK_REPOSITORY } from "./sync/domain/repository/indexed-block.repository";
import { PostgresSyncJobRepository } from "./sync/infrastructure/database/postgres-sync-job.repository";
import { PostgresIndexedBlockRepository } from "./sync/infrastructure/database/postgres-indexed-block.repository";

@Module({
  controllers: [SyncController],
  providers: [
    Erc20TransferEventDecoder,
    {
      provide: BLOCKCHAIN_CLIENT,
      useClass: ViemBlockchainClient,
    },
    {
      provide: BLOCK_READER,
      useClass: BlockchainBlockReader,
    },
    {
      provide: LOG_READER,
      useClass: BlockchainLogReader,
    },
    {
      provide: TRANSACTION_READER,
      useClass: BlockchainTransactionReader,
    },
    {
      provide: TRANSACTION_REPOSITORY,
      useClass: PostgresTransactionRepository,
    },
    {
      provide: TRANSFER_EVENT_REPOSITORY,
      useClass: PostgresTransferEventRepository,
    },
    {
      provide: SYNC_JOB_REPOSITORY,
      useClass: PostgresSyncJobRepository,
    },
    {
      provide: INDEXED_BLOCK_REPOSITORY,
      useClass: PostgresIndexedBlockRepository,
    },
  ],
})
export class AppModule {}
