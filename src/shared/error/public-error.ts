import { BaseError, HttpRequestError } from "viem";
import { getRpcUrls } from "@/shared/viem/rpc-urls";

// 응답과 DB에는 정해 둔 문구만 쓴다. 원래 오류에는 RPC 주소와 API 키가 들어 있을 수 있다.
export type PublicErrorMessage =
  | "RPC request failed"
  | "Database request failed"
  | "Unexpected error";

const REDACTED = "[REDACTED]";
const MAX_CHAIN_LENGTH = 20;

const SOCKET_ERROR_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
]);
// pg가 오류 코드 없이 문구만 넣어 던지는 연결 오류
const PG_CONNECTION_ERROR =
  /^(Connection terminated|timeout exceeded when trying to connect|timeout expired|Client (has encountered a connection error|was closed)|SASL:|The server does not support SSL)/;

// 오류와 그 원인을 바깥쪽부터 차례로 돌려준다.
export function getErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [error];

  for (let i = 0; i < chain.length; i++) {
    const current = chain[i];
    if (typeof current !== "object" || current === null) continue;

    const { cause, errors } = current as { cause?: unknown; errors?: unknown };
    for (const next of [cause, ...(Array.isArray(errors) ? errors : [])]) {
      if (next === undefined || next === null || chain.includes(next)) continue;
      if (chain.length >= MAX_CHAIN_LENGTH) return chain;
      chain.push(next);
    }
  }

  return chain;
}

function isDatabaseError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, message, code, severity } = error as Record<string, unknown>;

  return (
    /^PrismaClient\w*Error$/.test(String(name)) ||
    name === "DriverAdapterError" ||
    // pg 서버가 보낸 오류
    (typeof code === "string" && typeof severity === "string") ||
    // RPC 연결 오류는 viem이 감싸므로, 감싸지 않은 연결 오류는 DB 쪽이다.
    SOCKET_ERROR_CODES.has(String(code)) ||
    PG_CONNECTION_ERROR.test(String(message))
  );
}

export function toPublicErrorMessage(error: unknown): PublicErrorMessage {
  try {
    for (const item of getErrorChain(error)) {
      if (item instanceof BaseError) return "RPC request failed";
      if (isDatabaseError(item)) return "Database request failed";
    }
  } catch {
    // 읽을 수 없는 오류는 알 수 없는 오류로 본다.
  }
  return "Unexpected error";
}

// RPC가 API 키를 거절했는지 확인한다.
export function isRejectedApiKey(error: unknown): boolean {
  return getErrorChain(error).some(
    (item) =>
      item instanceof HttpRequestError &&
      (item.status === 401 || item.status === 403),
  );
}

const URL_TAIL = `[^\\s"'<>]*`;
const SLASH = "(?:/|%2F)";
// 설정하지 않은 주소라도 /v2/<키>, /v3/<키> 모양이면 가린다.
const API_KEY_URL = `(?:https?|wss?)(?::|%3A)${SLASH}{2}[^\\s"'<>]*?${SLASH}v[23]${SLASH}[^\\s"'<>]+`;

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parseUrl(text: string): URL | null {
  for (const candidate of [text, `http://${text}`]) {
    if (!URL.canParse(candidate)) continue;
    const url = new URL(candidate);
    if (url.hostname) return url;
  }
  return null;
}

// 같은 값이 퍼센트 인코딩되거나 풀려서 찍히는 경우까지 찾는다.
function withEncodings(values: string[]): string[] {
  const variants = values.flatMap((value) =>
    [String, encodeURI, encodeURIComponent, decodeURIComponent].map(
      (convert) => {
        try {
          return convert(value);
        } catch {
          return value;
        }
      },
    ),
  );
  return [...new Set(variants)]
    .filter((value) => value !== "")
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
}

function hostPattern(url: URL): string {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const host = `\\[?${escapeRegExp(hostname)}\\]?`;
  // localhost, rpc 같은 짧은 이름은 다른 단어의 일부일 때 건드리지 않는다.
  const bounded = /[.:]/.test(hostname)
    ? host
    : `(?:(?<![\\w-])|(?<=%[0-9a-f]{2}))${host}(?![\\w-])`;

  return `(?:(?:https?|wss?)://(?:[^\\s/@"']*@)?)?${bounded}(?::\\d+)?(?:[/?#]${URL_TAIL})?`;
}

function buildSecretPattern(): RegExp {
  const infuraApiKey = process.env.INFURA_API_KEY?.trim() ?? "";
  const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
  const rpcUrls = getRpcUrls();

  const urls = [
    ...rpcUrls.flatMap((url) => [url, url.replace(/\/+$/, "")]),
    databaseUrl,
  ];
  const secrets = [infuraApiKey];
  const patterns = [API_KEY_URL];

  for (const rpcUrl of rpcUrls) {
    const rpc = parseUrl(rpcUrl);
    if (!rpc) continue;

    urls.push(rpc.href, rpc.href.replace(/\/+$/, ""));
    patterns.push(hostPattern(rpc));
    // 주소 없이 키만 찍히는 경우. v3, rpc 같은 짧은 경로는 키가 아니다.
    secrets.push(
      ...rpc.pathname.split("/").filter((part) => part.length >= 8),
      ...[...rpc.searchParams.values()].filter((part) => part.length >= 8),
      rpc.password,
    );
  }

  secrets.push(
    parseUrl(databaseUrl)?.password ||
      // 비밀번호에 특수문자가 있어 주소로 읽히지 않는 경우
      (/:\/\/[^:@/]*:(.*)@/.exec(databaseUrl)?.[1] ?? ""),
  );

  // 긴 주소를 먼저 찾아야 일부만 가려지고 키가 남는 일이 없다.
  return new RegExp(
    [
      ...withEncodings(urls).map((url) => url + URL_TAIL),
      ...patterns,
      ...withEncodings(secrets),
    ].join("|"),
    "gi",
  );
}

// 로그에 남길 글에서 RPC 주소와 API 키를 [REDACTED]로 바꾼다.
export function redactSecrets(text: string): string {
  try {
    return String(text).replace(buildSecretPattern(), REDACTED);
  } catch {
    // 가리지 못한 글은 남기지 않는다.
    return REDACTED;
  }
}
