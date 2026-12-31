import { TokenMetadata } from "../model/token";

export const TOKEN_METADATA_READER = Symbol("TOKEN_METADATA_READER");

export interface TokenMetadataReader {
  // 여러 토큰을 한 번에 읽는다. 모든 값을 읽은 토큰만 주소별로 돌려준다.
  getTokenMetadataBatch(
    tokenAddresses: string[],
  ): Promise<Map<string, TokenMetadata>>;
  // 컨트랙트가 답하지 않는 값은 null로 돌려주고, RPC 연결 오류는 에러가 발생한다.
  getTokenMetadata(tokenAddress: string): Promise<TokenMetadata>;
}
