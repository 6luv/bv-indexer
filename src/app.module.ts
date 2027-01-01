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
import { APP_FILTER } from "@nestjs/core";
import { ApiExceptionFilter } from "./shared/error/api-exception.filter";
import { SyncJobRunner } from "./sync/application/sync-job-runner.service";
import { VisitorSyncService } from "./sync/application/visitor-sync.service";
import { VISITOR_CHAIN_READERS } from "./sync/domain/protocol/chain-readers.protocol";
import { createVisitorChainReaders } from "./sync/infrastructure/rpc/visitor-chain-readers";
import { DEFAULT_RETRY_POLICY, RETRY_POLICY } from "./sync/application/retry-policy";
import { GetSyncJobsService } from "./sync/application/get-sync-jobs.service";
import { SaveTokenMetadataService } from "./token/application/save-token-metadata.service";
import { TOKEN_METADATA_READER } from "./token/domain/protocol/token-metadata-reader.protocol";
import { TOKEN_REPOSITORY } from "./token/domain/repository/token.repository";
import { PostgresTokenRepository } from "./token/infrastructure/database/postgres-token.repository";
import { BlockchainTokenMetadataReader } from "./token/infrastructure/rpc/blockchain-token-metadata-reader";
import { TRANSFER_QUERY_REPOSITORY } from "./transfer-query/domain/transfer-query.repository";
import { TransferController } from "./transfer-query/entry-point/transfer.controller";
import { PostgresTransferQueryRepository } from "./transfer-query/infrastructure/postgres-transfer-query.repository";

@Module({
  controllers: [SyncController, TransferController],
  providers: [
    Erc20TransferEventDecoder,
    {
      provide: BLOCKCHAIN_CLIENT,
      useFactory: () => new ViemBlockchainClient(),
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
    {
      provide: RETRY_POLICY,
      useValue: DEFAULT_RETRY_POLICY,
    },
    SyncJobRunner,
    VisitorSyncService,
    {
      provide: VISITOR_CHAIN_READERS,
      useValue: createVisitorChainReaders,
    },
    GetSyncJobsService,
    {
      provide: TOKEN_REPOSITORY,
      useClass: PostgresTokenRepository,
    },
    {
      provide: TOKEN_METADATA_READER,
      useClass: BlockchainTokenMetadataReader,
    },
    SaveTokenMetadataService,
    {
      provide: TRANSFER_QUERY_REPOSITORY,
      useClass: PostgresTransferQueryRepository,
    },
    {
      provide: APP_FILTER,
      useClass: ApiExceptionFilter,
    },
  ],
})
export class AppModule {}
