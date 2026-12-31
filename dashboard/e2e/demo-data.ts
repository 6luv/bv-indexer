export const WALLET = "0x" + "a".repeat(40);
export const EMPTY_WALLET = "0x" + "b".repeat(40);
export const OTHER = "0x" + "9".repeat(40);

export const DEMO_TOKEN = "0x" + "c".repeat(40);
export const LONG_TOKEN = "0x" + "e".repeat(40);
export const UNKNOWN_TOKEN = "0x" + "f".repeat(40);
export const LONG_SYMBOL = "W".repeat(30);

export const UINT256_MAX = (2n ** 256n - 1n).toString();

// JSON으로 보내므로 큰 수는 문자열로 적는다.
export type DemoTransfer = {
  block: number;
  from: string;
  to: string;
  value: string;
  token?: string;
};

export type RpcState = {
  latestBlock: number;
  finalizedBlock: number;
  failingBlock: number | null;
  transfers: DemoTransfer[];
  tokens: Record<string, { name?: string; symbol?: string; decimals?: number }>;
};

export const demoTransfers: DemoTransfer[] = [
  { block: 100, from: OTHER, to: WALLET, value: "1500000000000000000" },
  { block: 200, from: WALLET, to: OTHER, value: "250000000000000000" },
  { block: 300, from: WALLET, to: WALLET, value: "3000000000000000000" },
  { block: 400, from: OTHER, to: WALLET, value: UINT256_MAX },
  { block: 500, from: WALLET, to: OTHER, value: "12345", token: UNKNOWN_TOKEN },
];

export const demoState: RpcState = {
  latestBlock: 1000,
  finalizedBlock: 1000,
  failingBlock: null,
  transfers: demoTransfers,
  tokens: {
    [DEMO_TOKEN]: { name: "Demo Token", symbol: "DEMO", decimals: 18 },
    [LONG_TOKEN]: { name: "N".repeat(100), symbol: LONG_SYMBOL, decimals: 0 },
  },
};
