import { Token } from "../model/token";

export const TOKEN_REPOSITORY = Symbol("TOKEN_REPOSITORY");

export interface TokenRepository {
  // 전송 기록에는 있지만 아직 정보를 저장하지 않은 토큰 주소
  findMissingAddresses(limit: number): Promise<string[]>;
  save(token: Token): Promise<void>;
}
