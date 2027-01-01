import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError, type JobType } from "./api";
import { Choice } from "./Choice";
import { Field } from "./Field";
import { isAddress, toErrorText } from "./format";
import { LatestBlock } from "./LatestBlock";

const TYPES = [
  ["BACKFILL", "과거 수집"],
  ["FORWARDFILL", "새 블록 확인"],
] as const;

// 최신 블록 가까이는 아직 바뀔 수 있어서 읽지 못한다. 여유를 두고 채워 둔다.
const UNFINALIZED_BLOCKS = 100;
const DEFAULT_BLOCK_COUNT = 1000;

type Errors = {
  apiKey?: string;
  wallet?: string;
  start?: string;
  end?: string;
  form?: string;
};

const FIELDS: Record<string, keyof Errors> = {
  apiKey: "apiKey",
  targetWalletAddress: "wallet",
  startBlock: "start",
  endBlock: "end",
};

const REJECTED_KEY = new ApiError("INVALID_API_KEY", "", "apiKey");

const cleanNumber = (value: string) => value.replace(/[\s,]/g, "");

function validate(
  type: JobType,
  wallet: string,
  start: string,
  end: string,
): Errors {
  const errors: Errors = {};
  if (!isAddress(wallet)) {
    errors.wallet = "0x로 시작하는 42자리 지갑 주소를 넣어 주세요.";
  }
  if (type === "BACKFILL") {
    if (!/^\d+$/.test(start)) errors.start = "블록 번호를 숫자로 넣어 주세요.";
    if (!/^\d+$/.test(end)) errors.end = "블록 번호를 숫자로 넣어 주세요.";
    if (!errors.start && !errors.end && BigInt(start) > BigInt(end)) {
      errors.start = "시작 블록은 끝 블록보다 클 수 없습니다.";
    }
  }
  return errors;
}

type StartFormProps = {
  latestBlock: number | null;
  isConnected: boolean;
  needsApiKey: boolean;
  apiKey: string;
  isKeyRejected: boolean;
  onApiKeyChange: (key: string) => void;
  onStarted: (walletAddress: string) => Promise<void>;
};

export function StartForm({
  latestBlock,
  isConnected,
  needsApiKey,
  apiKey,
  isKeyRejected,
  onApiKeyChange,
  onStarted,
}: StartFormProps) {
  const [type, setType] = useState<JobType>("BACKFILL");
  const [wallet, setWallet] = useState("");
  // 직접 고치기 전에는 null이고, 최근 블록으로 채워 둔 값을 쓴다.
  const [startInput, setStart] = useState<string | null>(null);
  const [endInput, setEnd] = useState<string | null>(null);
  const [defaultEnd, setDefaultEnd] = useState<number | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [isSubmitting, setSubmitting] = useState(false);

  // 입력하는 동안 값이 바뀌지 않게 처음 받은 최신 블록만 쓴다.
  useEffect(() => {
    if (latestBlock === null) return;
    setDefaultEnd(
      (current) => current ?? Math.max(0, latestBlock - UNFINALIZED_BLOCKS),
    );
  }, [latestBlock]);

  const start =
    startInput ??
    (defaultEnd === null
      ? ""
      : String(Math.max(0, defaultEnd - DEFAULT_BLOCK_COUNT + 1)));
  const end = endInput ?? (defaultEnd === null ? "" : String(defaultEnd));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const address = wallet.trim();
    const startBlock = cleanNumber(start);
    const endBlock = cleanNumber(end);

    const invalid = validate(type, address, startBlock, endBlock);
    if (needsApiKey && !/^[0-9a-f]{32}$/i.test(apiKey)) {
      invalid.apiKey = "Infura에서 받은 32자리 키를 넣어 주세요.";
    }
    setErrors(invalid);
    if (Object.keys(invalid).length > 0) return;

    setSubmitting(true);
    try {
      const job =
        type === "BACKFILL"
          ? await api.startBackfill(address, startBlock, endBlock, apiKey)
          : await api.startForwardfill(address, apiKey);
      await onStarted(job.walletAddress);
    } catch (error) {
      const field =
        error instanceof ApiError && error.field ? FIELDS[error.field] : null;
      setErrors({ [field ?? "form"]: toErrorText(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="hero" aria-label="수집 시작">
      <div className="hero-head">
        <h2>이더리움 지갑의 토큰 전송을 모아 보세요</h2>
        {isConnected && latestBlock !== null && (
          <LatestBlock number={latestBlock} />
        )}
      </div>
      <form className="start-form" onSubmit={submit} noValidate>
        <Field
          label="지갑 주소"
          hideLabel
          placeholder="0x로 시작하는 지갑 주소"
          className="mono"
          value={wallet}
          error={errors.wallet}
          onChange={(event) => setWallet(event.target.value)}
        />
        {needsApiKey && (
          <div className="api-key">
            <Field
              label="Infura API 키"
              type="password"
              className="mono"
              value={apiKey}
              error={
                errors.apiKey ??
                (isKeyRejected ? toErrorText(REJECTED_KEY) : undefined)
              }
              onChange={(event) => onApiKeyChange(event.target.value.trim())}
            />
            <p className="hint">
              내 키로 이더리움을 읽습니다. 키는 이 탭에만 남고 서버에는 저장하지
              않습니다.{" "}
              <a
                href="https://developer.metamask.io/"
                target="_blank"
                rel="noreferrer"
              >
                무료 키 받기
              </a>
            </p>
          </div>
        )}
        <div className="start-options">
          <Choice
            label="수집 방법"
            name="job-type"
            options={TYPES}
            value={type}
            onChange={(next) => {
              setType(next);
              setErrors({});
            }}
          />
          {type === "BACKFILL" && (
            <div className="block-range">
              <Field
                label="시작 블록"
                inputMode="numeric"
                value={start}
                error={errors.start}
                onChange={(event) => setStart(event.target.value)}
              />
              <Field
                label="끝 블록"
                inputMode="numeric"
                value={end}
                error={errors.end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </div>
          )}
          <p className="hint">
            {type === "BACKFILL"
              ? "정한 블록 범위에서 아직 읽지 않은 전송을 모읍니다."
              : "최신 블록부터 새로 생기는 전송을 계속 모읍니다. 하던 지갑은 이어서 읽습니다."}
            {needsApiKey && " 이 창을 열어 둔 동안 수집합니다."}
          </p>
        </div>
        <button type="submit" className="primary" disabled={isSubmitting}>
          <svg className="blocks" viewBox="0 0 34 12" aria-hidden="true">
            <path d="M10 6h2M22 6h2" />
            <rect x="1" y="2" width="8" height="8" rx="1.5" />
            <rect x="13" y="2" width="8" height="8" rx="1.5" />
            <rect x="25" y="2" width="8" height="8" rx="1.5" />
          </svg>
          수집 시작
        </button>
        {errors.form && (
          <p className="field-error form-error" role="alert">
            {errors.form}
          </p>
        )}
      </form>
    </section>
  );
}
