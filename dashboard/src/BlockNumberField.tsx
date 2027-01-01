import { useLayoutEffect, useRef } from "react";
import { Field } from "./Field";
import { groupDigits } from "./format";

type BlockNumberFieldProps = {
  label: string;
  value: string;
  error?: string | undefined;
  onChange: (value: string) => void;
};

// 세 자리마다 쉼표를 넣고, 중간을 고쳐도 커서가 끝으로 튀지 않게 한다.
export function BlockNumberField({
  value,
  onChange,
  ...field
}: BlockNumberFieldProps) {
  const edit = useRef<{ input: HTMLInputElement; digits: number } | null>(null);
  const text = groupDigits(value);

  useLayoutEffect(() => {
    if (!edit.current) return;
    const { input, digits } = edit.current;
    edit.current = null;

    let caret = 0;
    for (let seen = 0; seen < digits && caret < input.value.length; caret += 1) {
      if (input.value[caret] !== ",") seen += 1;
    }
    input.setSelectionRange(caret, caret);
  });

  return (
    <Field
      {...field}
      inputMode="numeric"
      value={text}
      onChange={({ target }) => {
        const beforeCaret = target.value.slice(0, target.selectionStart ?? 0);
        edit.current = {
          input: target,
          digits: beforeCaret.replace(/,/g, "").length,
        };
        onChange(target.value);
      }}
    />
  );
}
