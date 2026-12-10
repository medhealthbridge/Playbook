"use client";
import { useRef } from "react";

/** The answer box on Quick answers: tap a ready answer to put it in the box, then edit it. Tapping adds to what's there. */
export function QuickAnswerField({ id, defaultValue, choices, placeholder }: { id: string; defaultValue: string; choices: string[]; placeholder?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const add = (c: string) => {
    const el = ref.current;
    if (!el) return;
    el.value = el.value.trim() ? `${el.value.trim()} ${c}` : c;
    el.focus();
  };
  return (
    <>
      {choices.length > 0 && (
        <div className="chip-row" aria-label="Ready answers (tap to use)">
          {choices.map((c) => <button key={c} type="button" className="btn btn-xs btn-outline qa-choice" onClick={() => add(c)}>{c}</button>)}
        </div>
      )}
      <textarea ref={ref} id={id} name="answer" className="input textarea" maxLength={1000} defaultValue={defaultValue} placeholder={placeholder} />
    </>
  );
}
