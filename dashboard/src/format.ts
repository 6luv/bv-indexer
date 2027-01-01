import { ApiError } from "./api";

export const isAddress = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value);

export const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

export const shortHash = (hash: string) => `${hash.slice(0, 12)}…`;

export const formatNumber = (value: number) => value.toLocaleString("ko-KR");

export const cleanNumber = (value: string) => value.replace(/[\s,]/g, "");

// 입력 중인 숫자에 세 자리마다 쉼표를 넣는다. 숫자가 아니면 그대로 둔다.
export function groupDigits(value: string): string {
  const digits = cleanNumber(value);
  return /^\d+$/.test(digits)
    ? digits.replace(/\B(?=(\d{3})+$)/g, ",")
    : value;
}

export const formatTime = (timestamp: string) =>
  new Date(timestamp).toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

// 내 컴퓨터의 시간대로 2027.01.01 14:30:05처럼 보여 준다.
export function formatBlockTime(timestamp: string): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()];
  return `${day.map(pad).join(".")} ${time.map(pad).join(":")}`;
}

// 방금 전부터 한 달까지는 지난 시간으로, 더 오래되면 날짜로 보여 준다.
export function formatAge(timestamp: string, now = Date.now()): string {
  const seconds = Math.max(
    0,
    Math.floor((now - new Date(timestamp).getTime()) / 1000),
  );
  if (seconds < 60) return `${seconds}초 전`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}분 전`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}시간 전`;
  if (seconds < 30 * 86_400) return `${Math.floor(seconds / 86_400)}일 전`;
  return new Date(timestamp).toLocaleDateString("ko-KR");
}

// uint256은 일반 숫자로 바꾸면 값이 달라져서 문자열과 BigInt로만 다룬다.
// 소수 자릿수를 모르면 원래 숫자를 그대로 보여 준다.
export function formatAmount(value: string, decimals: number | null): string {
  if (decimals === null) return value;

  const digits = value.padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  const grouped = BigInt(whole).toLocaleString("ko-KR");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

// 목록에서는 소수 여섯째 자리까지만 보여 준다.
export function shortenAmount(amount: string): string {
  const [whole = "", fraction = ""] = amount.split(".");
  if (fraction.length <= 6) return amount;

  const shortened = fraction.slice(0, 6).replace(/0+$/, "");
  if (shortened) return `${whole}.${shortened}`;
  return whole === "0" ? "0.000001 미만" : whole;
}

const MESSAGES: Record<string, string> = {
  SERVER_UNREACHABLE: "서버에 연결할 수 없습니다.",
  RPC_UNAVAILABLE: "이더리움에 연결할 수 없습니다. 잠시 뒤 다시 시도해 주세요.",
  DATABASE_UNAVAILABLE: "DB에 연결할 수 없습니다.",
  INVALID_API_KEY: "Infura가 이 키를 거절했습니다. 키를 확인해 주세요.",
  STORAGE_FULL: "저장 공간이 가득 차서 지금은 수집할 수 없습니다.",
  JOB_ALREADY_RUNNING: "이 지갑의 같은 작업이 이미 실행 중입니다.",
};

export function toErrorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "알 수 없는 오류가 났습니다.";

  const finalized = /finalized block (\d+)/.exec(error.message)?.[1];
  if (finalized) {
    return `확정된 블록 ${formatNumber(Number(finalized))}까지만 읽을 수 있습니다.`;
  }
  if (error.message.startsWith("Block range must")) {
    return "한 번에 10,000블록까지 수집할 수 있습니다.";
  }
  return MESSAGES[error.code] ?? "요청을 처리하지 못했습니다.";
}

const JOB_ERRORS: Record<string, string> = {
  "RPC request failed": "이더리움 연결 실패",
  "Database request failed": "DB 연결 실패",
};

export const toJobErrorText = (message: string) =>
  JOB_ERRORS[message] ?? "알 수 없는 오류";
