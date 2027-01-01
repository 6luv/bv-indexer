import { useId } from "react";

type SelectProps = {
  label: string;
  className?: string;
  options: readonly (readonly [value: string, label: string])[];
  value: string;
  onChange: (value: string) => void;
};

// 펼친 목록도 꾸밀 수 있는 브라우저에서는 styles.css의 모양으로, 아니면 기본 목록으로 열린다.
export function Select({
  label,
  className,
  options,
  value,
  onChange,
}: SelectProps) {
  const id = useId();

  return (
    <div className="field">
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <select
        id={id}
        className={className}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}
