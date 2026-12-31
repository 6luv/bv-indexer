import { Inject, Injectable } from "@nestjs/common";
import {
  BLOCKCHAIN_CLIENT,
  BlockchainClient,
} from "@/shared/domain/protocol/blockchain-client.protocol";
import { TokenMetadata } from "@/token/domain/model/token";
import { TokenMetadataReader } from "@/token/domain/protocol/token-metadata-reader.protocol";

@Injectable()
export class BlockchainTokenMetadataReader implements TokenMetadataReader {
  constructor(
    @Inject(BLOCKCHAIN_CLIENT)
    private readonly blockchainClient: BlockchainClient,
  ) {}

  async getTokenMetadataBatch(
    tokenAddresses: string[],
  ): Promise<Map<string, TokenMetadata>> {
    return this.blockchainClient.getTokenMetadataBatch(tokenAddresses);
  }

  async getTokenMetadata(tokenAddress: string): Promise<TokenMetadata> {
    return this.blockchainClient.getTokenMetadata(tokenAddress);
  }
}
