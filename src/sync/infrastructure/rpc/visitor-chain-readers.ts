import { ViemBlockchainClient } from "@/shared/viem/viem-blockchain-client";
import { BlockchainTokenMetadataReader } from "@/token/infrastructure/rpc/blockchain-token-metadata-reader";
import { BlockchainLogReader } from "@/transfer-indexing/infrastructure/rpc/blockchain-log-reader";
import { BlockchainTransactionReader } from "@/transfer-indexing/infrastructure/rpc/blockchain-transaction-reader";
import { CreateChainReaders } from "../../domain/protocol/chain-readers.protocol";
import { BlockchainBlockReader } from "./blockchain-block-reader";

// 방문자는 주소가 아니라 키만 넣는다. 서버가 아무 주소로나 요청을 보내게 할 수 없다.
const getInfuraUrl = () =>
  process.env.INFURA_URL ?? "https://mainnet.infura.io/v3";

export const createVisitorChainReaders: CreateChainReaders = (infuraApiKey) => {
  const client = new ViemBlockchainClient([`${getInfuraUrl()}/${infuraApiKey}`]);

  return {
    checkConnection: () => client.checkConnection(),
    blockReader: new BlockchainBlockReader(client),
    logReader: new BlockchainLogReader(client),
    transactionReader: new BlockchainTransactionReader(client),
    tokenMetadataReader: new BlockchainTokenMetadataReader(client),
  };
};
