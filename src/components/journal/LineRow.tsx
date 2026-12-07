"use client";

import { motion } from "framer-motion";
import { memo, useLayoutEffect, useRef, useState } from "react";
import type { LineDTO } from "@/lib/nutrition/types";
import { fmtKcal } from "./format";

export type ClientLine = Omit<LineDTO, "id" | "status"> & {
  key: string;
  id: string | null;
  status: LineDTO["status"] | "draft";
  flash?: number;
  clientError?: string | null;
};

type Props = {
  line: ClientLine;
  selected: boolean;
  placeholder?: string;
  registerRef: (key: string, el: HTMLTextAreaElement | null) => void;
  onCommit: (key: string, text: string) => void;
  onEnter: (key: string, text: string) => void;
  onBackspaceEmpty: (key: string) => void;
  onArrow: (key: string, dir: -1 | 1) => void;
  onFocusLine: (key: string) => void;
  onOpenDetail: (key: string) => void;
  onRetry: (key: string) => void;
  onSlash: (key: string) => void;
};

function autosize(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "0px";
  el.style.height = `${el.scrollHeight}px`;
}

export const LineRow = memo(function LineRow({
  line,
  selected,
  placeholder,
  registerRef,
  onCommit,
  onEnter,
  onBackspaceEmpty,
  onArrow,
  onFocusLine,
  onOpenDetail,
  onRetry,
  onSlash,
}: Props) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [value, setValue] = useState(line.visible_text);
  const [focused, setFocused] = useState(false);

  // Adopt server text when we're not editing (e.g. another device changed it).
  const [serverText, setServerText] = useState(line.visible_text);
  if (line.visible_text !== serverText) {
    setServerText(line.visible_text);
    if (!focused) setValue(line.visible_text);
  }

  useLayoutEffect(() => autosize(ref.current), [value]);

  const isHeading = /^\s*#/.test(value);
  const status = line.status;

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.18 }}
      className={`group relative grid grid-cols-[1fr_auto] items-start gap-3 border-b border-rule px-1 ${selected ? "bg-raised" : ""}`}
    >
      {/* Saffron sweep when an AI result lands on this line (re-keyed so it replays). */}
      {line.flash ? <span key={line.flash} className="ai-sweep pointer-events-none absolute inset-0 opacity-80" aria-hidden /> : null}
      {selected && <span className="absolute top-2 bottom-2 -left-2 w-[3px] rounded-full bg-ink/70 lg:-left-3" aria-hidden />}
      <textarea
        ref={(el) => {
          ref.current = el;
          registerRef(line.key, el);
        }}
        rows={1}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="sentences"
        enterKeyHint="next"
        aria-label={line.id ? `Food line: ${line.visible_text}` : "New food line"}
        className={`line-input relative block w-full resize-none overflow-hidden bg-transparent py-[0.6rem] text-[17px] leading-6 outline-none placeholder:text-muted/70 ${
          isHeading ? "font-display text-[15px] font-semibold tracking-wide text-ink-soft uppercase" : "text-ink"
        }`}
        onChange={(e) => {
          setValue(e.target.value);
          if (e.target.value === "/" && !line.visible_text) {
            setValue("");
            onSlash(line.key);
          }
        }}
        onFocus={() => {
          setFocused(true);
          onFocusLine(line.key);
        }}
        onBlur={() => {
          setFocused(false);
          if (value !== line.visible_text) onCommit(line.key, value);
        }}
        onKeyDown={(e) => {
          const el = e.currentTarget;
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onEnter(line.key, value);
          } else if (e.key === "Backspace" && value === "") {
            e.preventDefault();
            onBackspaceEmpty(line.key);
          } else if (e.key === "ArrowUp" && el.selectionStart === 0 && el.selectionEnd === 0) {
            e.preventDefault();
            onArrow(line.key, -1);
          } else if (e.key === "ArrowDown" && el.selectionStart === value.length) {
            e.preventDefault();
            onArrow(line.key, 1);
          } else if (e.key === "Escape") {
            setValue(line.visible_text);
            el.blur();
          }
        }}
      />
      <div className="flex min-w-[4.5rem] justify-end pt-[0.6rem] text-right">
        <Calories line={line} isHeading={isHeading} onOpen={() => onOpenDetail(line.key)} onRetry={() => onRetry(line.key)} />
      </div>
      {status === "failed" && (line.error || line.clientError) && (
        <p className="col-span-2 -mt-1 pb-2 text-[13px] leading-snug text-chili">{line.clientError ?? line.error}</p>
      )}
    </motion.div>
  );
});

function Calories({ line, isHeading, onOpen, onRetry }: { line: ClientLine; isHeading: boolean; onOpen: () => void; onRetry: () => void }) {
  if (line.status === "draft" || isHeading) return null;
  if (line.status === "pending") {
    return (
      <span className="shimmer num text-[15px] leading-6 text-muted" aria-label="Calculating">
        ···
      </span>
    );
  }
  if (line.status === "failed") {
    return (
      <button
        onClick={onRetry}
        className="rounded-full bg-chili-soft px-2.5 py-0.5 text-[13px] leading-5 font-medium text-chili hover:opacity-80"
      >
        Retry
      </button>
    );
  }
  if (line.kind !== "food" || line.kcal == null) {
    return (
      <button onClick={onOpen} className="text-[13px] leading-6 text-muted/70">
        note
      </button>
    );
  }
  const ai = line.items.some((i) => i.source_type === "ai_estimate_web" || i.source_type === "ai_estimate_model");
  return (
    <button onClick={onOpen} className="group/kcal inline-flex items-baseline gap-1.5 rounded-md leading-6 hover:text-ink" aria-label={`${fmtKcal(line.kcal)} kcal, show details`}>
      {ai ? (
        <span className="h-1.5 w-1.5 self-center rounded-full bg-saffron" title="Includes an AI estimate" />
      ) : line.confidence === "low" ? (
        <span className="h-1.5 w-1.5 self-center rounded-full bg-turmeric" title="Low confidence" />
      ) : null}
      <span className="num text-[16px] font-medium text-ink-soft group-hover/kcal:text-ink">{fmtKcal(line.kcal)}</span>
      <span className="text-[12px] text-muted">kcal</span>
    </button>
  );
}
