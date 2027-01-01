import { getVisitorId } from "./visitor";

export type JobType = "BACKFILL" | "FORWARDFILL";
export type JobStatus =
  | "RUNNING"
  | "RETRYING"
  | "STOPPED"
  | "COMPLETED"
  | "FAILED";

export type Job = {
  id: string;
  type: JobType;
  status: JobStatus;
  walletAddress: string;
  startBlock: number;
  endBlock: number | null;
  lastProcessedBlock: number | null;
  progressPercent: number | null;
  errorMessage: string | null;
};

export const isActive = ({ status }: Job) =>
  status === "RUNNING" || status === "RETRYING";

export type IndexerStatus = {
  // 공개 서버라서 방문자의 Infura 키로 수집하는지
  needsApiKey: boolean;
  rpcConnected: boolean;
  latestBlock: number | null;
  latestBlockTime: string | null;
  transactionCount: number;
  transferCount: number;
};

export type Transfer = {
  transactionHash: string;
  logIndex: number;
  blockNumber: number;
  timestamp: string;
  direction: "SENT" | "RECEIVED" | "SELF";
  fromAddress: string;
  toAddress: string;
  value: string;
  token: {
    address: string;
    name: string | null;
    symbol: string | null;
    decimals: number | null;
  };
};

export type TransferPage = { items: Transfer[]; nextCursor: string | null };
export type BlockRange = { fromBlock: number; toBlock: number };
export type Wallet = { address: string; ranges: BlockRange[] };
export type BlockTransferCount = {
  blockNumber: number;
  received: number;
  sent: number;
};

export type TransferQuery = {
  wallet: string;
  token: string;
  direction: "all" | "sent" | "received";
};

// 서버에 연결하지 못하면 code가 SERVER_UNREACHABLE이다.
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly field: string | null = null,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      headers: { "x-visitor-id": getVisitorId(), ...init?.headers },
    });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new ApiError("SERVER_UNREACHABLE", "Server is unreachable");
  }

  const body = await response.json().catch(() => null);
  if (response.ok && body) return body as T;
  // API 서버가 꺼져 있으면 개발 서버가 JSON이 아닌 오류로 답한다.
  throw new ApiError(
    body?.code ?? "SERVER_UNREACHABLE",
    body?.message ?? "Server is unreachable",
    body?.field ?? null,
  );
}

// 키는 수집하는 요청에만 넣는다.
const post = <T>(path: string, body: object = {}, apiKey = "") =>
  request<T>(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey && { "x-infura-key": apiKey }),
    },
    body: JSON.stringify(body),
  });

export const api = {
  getStatus: () => request<IndexerStatus>("/indexer/status"),
  getJobs: () => request<{ items: Job[] }>("/indexer/jobs"),
  getWallets: () => request<{ items: Wallet[] }>("/wallets"),
  startBackfill: (
    targetWalletAddress: string,
    startBlock: string,
    endBlock: string,
    apiKey: string,
  ) =>
    post<Job>(
      "/indexer/backfill",
      { targetWalletAddress, startBlock, endBlock },
      apiKey,
    ),
  startForwardfill: (targetWalletAddress: string, apiKey: string) =>
    post<Job>("/indexer/forwardfill", { targetWalletAddress }, apiKey),
  runJob: (id: string, apiKey: string) =>
    post<Job>(`/indexer/jobs/${id}/run`, {}, apiKey),
  stopJob: (id: string) => post<Job>(`/indexer/jobs/${id}/stop`),
  getTransfers: (
    { wallet, token, direction }: TransferQuery,
    cursor: string | null,
    signal: AbortSignal,
  ) => {
    const params = new URLSearchParams({ wallet, direction });
    if (token) params.set("token", token);
    if (cursor) params.set("cursor", cursor);
    return request<TransferPage>(`/transfers?${params}`, { signal });
  },
  getBlockCounts: (
    wallet: string,
    token: string,
    { fromBlock, toBlock }: BlockRange,
    signal: AbortSignal,
  ) => {
    const params = new URLSearchParams({
      wallet,
      fromBlock: String(fromBlock),
      toBlock: String(toBlock),
    });
    if (token) params.set("token", token);
    return request<{ items: BlockTransferCount[] }>(
      `/transfers/blocks?${params}`,
      { signal },
    );
  },
};
