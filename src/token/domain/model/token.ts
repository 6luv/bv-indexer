// 컨트랙트가 알려 주지 않는 값은 null이다.
export type TokenMetadata = {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
};

export type Token = TokenMetadata & { address: string };
