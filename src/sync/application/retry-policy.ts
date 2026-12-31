export const RETRY_POLICY = Symbol("RETRY_POLICY");

export type RetryPolicy = {
  baseDelayMs: number;
  maxDelayMs: number;
  // 백필은 이 횟수만큼 이어서 실패하면 FAILED로 끝낸다. 새 블록 확인은 계속 시도한다.
  maxBackfillAttempts: number;
};

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  maxBackfillAttempts: 10,
};
