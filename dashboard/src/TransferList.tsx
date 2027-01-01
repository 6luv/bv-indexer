import { type ReactNode, useEffect, useState } from "react";
import {
  api,
  type BlockRange,
  type Transfer,
  type TransferQuery,
} from "./api";
import { BlockFlow } from "./BlockFlow";
import { Choice } from "./Choice";
import { Field } from "./Field";
import { Select } from "./Select";
import {
  formatAge,
  formatAmount,
  formatTime,
  isAddress,
  shortAddress,
  shortHash,
  shortenAmount,
  toErrorText,
} from "./format";

const EXPLORER = "https://etherscan.io";
const DIRECTIONS = [
  ["all", "전체"],
  ["received", "IN"],
  ["sent", "OUT"],
] as const;

// 자주 찾는 토큰의 메인넷 컨트랙트 주소
const ALL_TOKENS = "";
const OTHER_TOKEN = "other";
const TOKENS = [
  [ALL_TOKENS, "모든 토큰"],
  ["0xdAC17F958D2ee523a2206206994597C13D831ec7", "USDT"],
  ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC"],
  ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "WETH"],
  ["0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", "WBTC"],
  ["0x6B175474E89094C44Da98b954EedeAC495271d0F", "DAI"],
  [OTHER_TOKEN, "주소로 찾기"],
] as const;

// 이보다 빨리 오면 회색 줄이 번쩍이지 않게 이전 목록을 그대로 둔다.
const SKELETON_DELAY_MS = 150;
const FIRST_SKELETON_ROWS = 10;

type Loaded = {
  // 어떤 조건으로 불러온 목록인지 적어 둔다.
  key: string;
  items: Transfer[];
  hasMore: boolean;
  error: string | null;
};

// 보고 있는 페이지까지 처음부터 다시 불러와서, 새로 생기거나 바뀐 기록도 맞춘다.
async function loadPages(
  query: TransferQuery,
  pageCount: number,
  signal: AbortSignal,
) {
  const items: Transfer[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < pageCount; page += 1) {
    const result = await api.getTransfers(query, cursor, signal);
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { items, hasMore: cursor !== null };
}

type TransferListProps = {
  wallets: string[];
  wallet: string | null;
  ranges: BlockRange[];
  onWalletChange: (wallet: string) => void;
  transferCount: number;
  version: number;
  isReady: boolean;
};

export function TransferList({
  wallets,
  wallet,
  ranges,
  onWalletChange,
  transferCount,
  version,
  isReady,
}: TransferListProps) {
  const [tokenChoice, setTokenChoice] = useState<string>(ALL_TOKENS);
  const [tokenInput, setTokenInput] = useState("");
  const [direction, setDirection] = useState<TransferQuery["direction"]>("all");
  const [pages, setPages] = useState({ key: "", count: 1 });
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  const isOtherToken = tokenChoice === OTHER_TOKEN;
  const token = isOtherToken ? tokenInput.trim() : tokenChoice;
  const isTokenValid = token === "" || isAddress(token);
  const key = [wallet, token, direction].join("|");
  const pageCount = pages.key === key ? pages.count : 1;
  // 여러 쪽을 펼쳤으면 기록 수가 바뀔 때만 다시 불러온다.
  const refreshKey = pageCount === 1 ? version : `count-${transferCount}`;

  useEffect(() => {
    if (!wallet || !isTokenValid) return;
    const controller = new AbortController();

    loadPages({ wallet, token, direction }, pageCount, controller.signal)
      .then((result) => setLoaded({ key, ...result, error: null }))
      .catch((error) => {
        if (controller.signal.aborted) return;
        // 이미 보여 준 기록은 남겨 둔다.
        setLoaded((current) =>
          current?.key === key
            ? { ...current, error: toErrorText(error) }
            : { key, items: [], hasMore: false, error: toErrorText(error) },
        );
      });

    return () => controller.abort();
  }, [wallet, token, direction, isTokenValid, key, pageCount, refreshKey]);

  const current = loaded?.key === key ? loaded : null;
  const isLoading = current === null;
  const [isSlow, setSlow] = useState(false);

  useEffect(() => {
    if (!isLoading) return;
    const timer = setTimeout(() => setSlow(true), SKELETON_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [isLoading, key]);

  // 기다리는 동안에도 목록 높이를 지킨다.
  const shown = current ?? (isSlow ? null : loaded);
  const skeletonRows = loaded?.items.length || FIRST_SKELETON_ROWS;
  const seenTokens = new Map(
    (loaded?.items ?? []).map((item) => [item.token.address, item.token]),
  );
  const isFiltered = token !== "" || direction !== "all";

  return (
    <section aria-labelledby="transfers-title">
      <h2 id="transfers-title">전송 기록</h2>
      <div className="panel">
        {wallet && (
          <div className="filters">
            <Select
              label="지갑"
              className="mono"
              options={[...new Set([...wallets, wallet])].map(
                (address) => [address, shortAddress(address)] as const,
              )}
              value={wallet}
              onChange={onWalletChange}
            />
            <Select
              label="토큰"
              options={TOKENS}
              value={tokenChoice}
              onChange={setTokenChoice}
            />
            {isOtherToken && (
              <div className="other-token">
                <Field
                  label="토큰 주소"
                  hideLabel
                  placeholder="0x로 시작하는 토큰 주소"
                  className="mono"
                  list="seen-tokens"
                  value={tokenInput}
                  error={
                    isTokenValid ? undefined : "42자리 토큰 주소를 넣어 주세요."
                  }
                  onChange={(event) => setTokenInput(event.target.value)}
                />
                <datalist id="seen-tokens">
                  {[...seenTokens.values()].map(({ address, symbol }) => (
                    <option key={address} value={address}>
                      {symbol ?? shortAddress(address)}
                    </option>
                  ))}
                </datalist>
              </div>
            )}
            <Choice
              label="방향"
              name="direction"
              options={DIRECTIONS}
              value={direction}
              onChange={setDirection}
            />
          </div>
        )}

        {current?.error && (
          <p className="list-error" role="alert">
            {current.error}
          </p>
        )}

        {!wallet ? (
          isReady ? (
            <p className="empty">
              지갑 주소를 넣고 수집을 시작하면 여기에 기록이 나옵니다.
            </p>
          ) : (
            <TableSkeleton rows={FIRST_SKELETON_ROWS} />
          )
        ) : !isTokenValid ? null : !shown || shown.items.length > 0 ? (
          <>
            <BlockFlow
              wallet={wallet}
              token={token}
              direction={direction}
              ranges={ranges}
              version={version}
            />
            {shown ? (
              <TransferTable items={shown.items} />
            ) : (
              <TableSkeleton rows={skeletonRows} />
            )}
          </>
        ) : (
          !shown.error && (
            <p className="empty">
              {isFiltered
                ? "조건에 맞는 전송 기록이 없습니다."
                : "읽은 구간에 전송 기록이 없습니다."}
            </p>
          )
        )}

        {wallet && isTokenValid && (current ?? loaded)?.hasMore && (
          <button
            type="button"
            className="more"
            disabled={isLoading}
            onClick={() => setPages({ key, count: pageCount + 1 })}
          >
            더 보기
          </button>
        )}
      </div>
    </section>
  );
}

function TableHead() {
  return (
    <thead>
      <tr>
        <th scope="col">트랜잭션</th>
        <th scope="col">블록</th>
        <th scope="col">시간</th>
        <th scope="col">보낸 주소</th>
        <th scope="col">방향</th>
        <th scope="col">받은 주소</th>
        <th scope="col">금액</th>
        <th scope="col">토큰</th>
      </tr>
    </thead>
  );
}

function TransferTable({ items }: { items: Transfer[] }) {
  return (
    <div className="table-scroll">
      <table>
        <TableHead />
        <tbody>
          {items.map((item) => (
            <TransferRow
              key={`${item.transactionHash}:${item.logIndex}`}
              item={item}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

// 실제 줄과 같은 칸에 투명한 글자를 넣어서 높이와 너비를 맞춘다.
function TableSkeleton({ rows }: { rows: number }) {
  return (
    <>
      <p className="visually-hidden" role="status">
        전송 기록을 불러오는 중입니다.
      </p>
      <div className="table-scroll skeleton" aria-hidden="true">
        <table>
          <TableHead />
          <tbody>
            {Array.from({ length: rows }, (_, row) => (
              <tr key={row}>
                <td className="hash">
                  <span className="bone">0x0000000000…</span>
                </td>
                <td className="block">
                  <span className="bone">00000000</span>
                </td>
                <td className="age">
                  <span className="bone">00분 전</span>
                </td>
                <td className="address mine">
                  <span className="bone">0x0000…0000</span>
                </td>
                <td className="direction">
                  <span className="badge bone">OUT</span>
                </td>
                <td className="address">
                  <span className="bone">0x0000…0000</span>
                </td>
                <td className="amount">
                  <span className="bone">{row % 3 ? "000.00" : "0,000.0000"}</span>
                </td>
                <td className="token">
                  <span>
                    <span className="token-mark bone" />
                    <span className="bone">USDT</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const DIRECTION_TEXT = { SENT: "OUT", RECEIVED: "IN", SELF: "SELF" };

function TransferRow({ item }: { item: Transfer }) {
  const { token, direction, transactionHash: hash, blockNumber } = item;
  const amount = formatAmount(item.value, token.decimals);

  return (
    <tr>
      <td className="hash">
        <ExplorerLink path={`tx/${hash}`} title={hash}>
          {shortHash(hash)}
        </ExplorerLink>
      </td>
      <td className="block">
        <ExplorerLink path={`block/${blockNumber}`}>{blockNumber}</ExplorerLink>
      </td>
      <td className="age">
        <time dateTime={item.timestamp} title={formatTime(item.timestamp)}>
          {formatAge(item.timestamp)}
        </time>
      </td>
      <AddressCell address={item.fromAddress} isMine={direction !== "RECEIVED"} />
      <td className="direction">
        <span className={`badge badge-${direction.toLowerCase()}`}>
          {DIRECTION_TEXT[direction]}
        </span>
      </td>
      <AddressCell address={item.toAddress} isMine={direction !== "SENT"} />
      <td className="amount" title={amount}>
        {shortenAmount(amount)}
      </td>
      <td className="token">
        <ExplorerLink
          path={`token/${token.address}`}
          title={[token.name, token.address].filter(Boolean).join("\n")}
        >
          {token.symbol && (
            <span
              className="token-mark"
              data-mark={[...token.symbol][0]!.toUpperCase()}
            />
          )}
          <span>{token.symbol ?? shortAddress(token.address)}</span>
        </ExplorerLink>
      </td>
    </tr>
  );
}

// 보고 있는 지갑은 링크 없이 보여 줘서 상대 주소와 구분한다.
function AddressCell({
  address,
  isMine,
}: {
  address: string;
  isMine: boolean;
}) {
  return (
    <td className={isMine ? "address mine" : "address"}>
      {isMine ? (
        <span title={address}>{shortAddress(address)}</span>
      ) : (
        <ExplorerLink path={`address/${address}`} title={address}>
          {shortAddress(address)}
        </ExplorerLink>
      )}
    </td>
  );
}

function ExplorerLink({
  path,
  title,
  children,
}: {
  path: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={`${EXPLORER}/${path}`}
      title={title}
      target="_blank"
      rel="noreferrer"
    >
      {children}
    </a>
  );
}
