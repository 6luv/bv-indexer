import { formatBlockTime, formatNumber } from "./format";

const PREVIOUS_COUNT = 4;

// 최신 블록과 바로 앞 블록들. 새 블록이 생기면 오른쪽에 이어진다.
export function LatestBlock({
  number,
  time,
}: {
  number: number;
  time: string | null;
}) {
  const previous = Array.from(
    { length: PREVIOUS_COUNT },
    (_, index) => number - PREVIOUS_COUNT + index,
  ).filter((block) => block >= 0);

  return (
    <div className="chain">
      {previous.map((block) => (
        <span key={block} className="chain-block" aria-hidden="true">
          {String(block).slice(-3)}
        </span>
      ))}
      <p key={number} className="chain-block chain-latest">
        최신 블록 <strong>{formatNumber(number)}</strong>
        {time && <time dateTime={time}>{formatBlockTime(time)}</time>}
      </p>
    </div>
  );
}
