"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { FLAG_LABELS } from "@/lib/nutrition/math";
import type { ItemSnapshot } from "@/lib/nutrition/types";
import type { EditProposal } from "./api";
import { CONFIDENCE_LABEL, fmtG, fmtKcal, SOURCE_BADGE, TONE_CLASS, UNIT_LABEL } from "./format";
import type { ClientLine } from "./LineRow";

type Mode = "view" | "ai" | "manual" | "meal";

export type DetailActions = {
  aiEdit: (instruction: string) => Promise<EditProposal>;
  acceptItems: (items: ItemSnapshot[], kind: "manual" | "ai_plan", instruction: string | null, remember: boolean) => Promise<void>;
  recalculate: () => Promise<void>;
  remember: () => Promise<string>;
  saveMeal: (name: string, nickname: string | null, aliases: string[]) => Promise<void>;
  remove: () => void;
};

const PATH_LABEL: Record<string, string> = {
  saved_meal: "From a saved meal. No AI call.",
  user_memory: "From your remembered version. No AI call.",
  recent_line: "Reused from an identical earlier entry. No AI call.",
  deterministic: "Parsed and matched without AI.",
  ai_parse: "Split into items by AI; numbers from the sources below, maths done in code.",
  heading: "A heading, not food.",
  non_food: "Not food, so no calories.",
};

export function DetailPanel({ line, actions }: { line: ClientLine; actions: DetailActions }) {
  const [mode, setMode] = useState<Mode>("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const hasItems = line.items.length > 0;

  return (
    <div className="flex flex-col gap-5 pb-24 lg:pb-6">
      <header>
        <p className="text-[15px] leading-snug text-ink-soft">{line.visible_text || <span className="text-muted">Empty line</span>}</p>
        {line.kind === "food" && line.kcal != null && (
          <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-2">
            <p className="num font-display text-4xl font-semibold">
              {fmtKcal(line.kcal)}
              <span className="ml-1 font-sans text-base font-normal text-muted">kcal</span>
            </p>
            <Macro label="Protein" value={line.protein_g} />
            <Macro label="Carbs" value={line.carbs_g} />
            <Macro label="Fat" value={line.fat_g} />
            {line.fiber_g != null && <Macro label="Fibre" value={line.fiber_g} />}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">
          {line.confidence && <ConfidenceChip c={line.confidence} />}
          {line.path && <span>{PATH_LABEL[line.path] ?? line.path}</span>}
          {line.items_edited && <span className="rounded-full bg-rule px-2 py-0.5 text-ink-soft">Edited</span>}
        </div>
        {line.status === "failed" && <p className="mt-3 text-sm text-chili">{line.clientError ?? line.error}</p>}
      </header>

      {mode === "view" && (
        <>
          {hasItems && (
            <ul className="flex flex-col gap-3">
              {line.items.map((it, i) => (
                <ItemCard key={i} item={it} />
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            {hasItems && <Action onClick={() => setMode("ai")} accent>Edit with AI</Action>}
            {hasItems && <Action onClick={() => setMode("manual")}>Edit manually</Action>}
            {!hasItems && line.kind === "food" && <Action onClick={() => setMode("manual")}>Enter manually</Action>}
            {line.id && <Action onClick={() => run(actions.recalculate)} disabled={busy}>Recalculate</Action>}
            {hasItems && (
              <Action
                onClick={() =>
                  run(async () => {
                    const phrase = await actions.remember();
                    setNote(`Remembered. Next time “${phrase}” uses these numbers, with no AI call.`);
                  })
                }
                disabled={busy}
              >
                Use this next time
              </Action>
            )}
            {hasItems && <Action onClick={() => setMode("meal")}>Save as meal</Action>}
            {line.id && <Action onClick={actions.remove} danger>Delete</Action>}
          </div>
          {note && <p className="text-sm text-leaf">{note}</p>}
        </>
      )}

      {mode === "ai" && <AiEdit line={line} actions={actions} onDone={() => setMode("view")} />}
      {mode === "manual" && <ManualEdit line={line} actions={actions} onDone={() => setMode("view")} />}
      {mode === "meal" && <SaveMeal line={line} actions={actions} onDone={(msg) => { setNote(msg); setMode("view"); }} />}
      {error && <p className="text-sm text-chili">{error}</p>}
    </div>
  );
}

function Macro({ label, value }: { label: string; value: number | null }) {
  return (
    <p className="text-sm text-muted">
      <span className="num text-base font-medium text-ink">{fmtG(value)}</span> g {label.toLowerCase()}
    </p>
  );
}

function ConfidenceChip({ c }: { c: "high" | "medium" | "low" }) {
  const cls = c === "high" ? "bg-leaf-soft text-leaf" : c === "medium" ? "bg-rule text-ink-soft" : "bg-turmeric-soft text-turmeric";
  return <span className={`rounded-full px-2 py-0.5 font-medium ${cls}`}>{CONFIDENCE_LABEL[c]}</span>;
}

function Action({ children, onClick, disabled, accent, danger }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; accent?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors disabled:opacity-40 ${
        accent
          ? "border-saffron/40 bg-saffron-soft text-saffron hover:border-saffron"
          : danger
            ? "border-rule text-chili hover:border-chili/40"
            : "border-rule-strong text-ink-soft hover:border-ink/40 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function qtyLabel(it: ItemSnapshot): string {
  const parts: string[] = [];
  if (it.quantity != null) parts.push(`${it.quantity}`);
  if (it.unit && it.unit !== "g") parts.push(UNIT_LABEL[it.unit] ?? it.unit);
  if (it.grams != null) parts.push(`${parts.length ? "· " : ""}${Math.round(it.grams)} g`);
  return parts.join(" ");
}

function ItemCard({ item }: { item: ItemSnapshot }) {
  const badge = SOURCE_BADGE[item.source_type];
  const warnings = item.flags.filter((f) => FLAG_LABELS[f]);
  return (
    <li className="rounded-2xl border border-rule bg-paper p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium">{item.name}</p>
          <p className="num mt-0.5 text-[13px] text-muted">{qtyLabel(item)}</p>
        </div>
        <p className="num shrink-0 text-right">
          <span className="text-lg font-semibold">{fmtKcal(item.kcal)}</span> <span className="text-xs text-muted">kcal</span>
          <span className="block text-[12px] text-muted">
            P {fmtG(item.protein_g)} · C {fmtG(item.carbs_g)} · F {fmtG(item.fat_g)}
          </span>
        </p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[12px]">
        <span className={`rounded-full px-2 py-0.5 font-medium ${TONE_CLASS[badge.tone]}`}>{badge.label}</span>
        <ConfidenceChip c={item.confidence} />
      </div>
      {item.explanation && <p className="mt-2 text-[13px] leading-snug text-ink-soft">{item.explanation}</p>}
      {warnings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1 text-[12px] text-turmeric">
          {warnings.map((f) => (
            <li key={f}>⚑ {FLAG_LABELS[f]}</li>
          ))}
        </ul>
      )}
      {item.source_urls.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-[12px]">
          {item.source_urls.map((u) => (
            <li key={u} className="truncate">
              <a href={u} target="_blank" rel="noreferrer noopener" className="text-ink-soft underline decoration-rule-strong underline-offset-2 hover:text-ink">
                {u.replace(/^https?:\/\/(www\.)?/, "")}
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function AiEdit({ line, actions, onDone }: { line: ClientLine; actions: DetailActions; onDone: () => void }) {
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<EditProposal | null>(null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setProposal(await actions.aiEdit(instruction));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={ask} className="flex flex-col gap-2">
        <label className="text-sm text-muted" htmlFor="ai-edit">
          What should change? e.g. “only half the rice”, “it was 3 rotis”, “add 1 tsp ghee”
        </label>
        <div className="flex gap-2">
          <input
            id="ai-edit"
            autoFocus
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-rule-strong bg-paper px-3 py-2 outline-none focus:border-saffron"
          />
          <button disabled={busy || instruction.trim().length < 2} className="rounded-xl bg-saffron px-4 py-2 font-medium text-white disabled:opacity-40">
            {busy ? "Thinking…" : "Propose"}
          </button>
        </div>
      </form>
      {error && <p className="text-sm text-chili">{error}</p>}
      <AnimatePresence>
        {proposal && (
          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="ai-sweep rounded-2xl border border-saffron/40 p-4">
            <p className="text-sm text-ink-soft">{proposal.plan.summary}</p>
            <ul className="mt-3 flex flex-col gap-1.5 text-sm">
              {diffRows(proposal).map((r, i) => (
                <li key={i} className="num flex justify-between gap-3">
                  <span className={r.kind === "removed" ? "text-muted line-through" : r.kind === "added" ? "text-leaf" : ""}>{r.name}</span>
                  <span className="shrink-0 text-muted">
                    {r.before != null && r.after != null && r.before !== r.after ? (
                      <>
                        {fmtKcal(r.before)} → <span className="text-ink">{fmtKcal(r.after)}</span>
                      </>
                    ) : (
                      fmtKcal(r.after ?? r.before)
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="num mt-3 border-t border-rule pt-3 font-medium">
              {fmtKcal(proposal.beforeTotals.kcal)} → {fmtKcal(proposal.afterTotals.kcal)} kcal{" "}
              <span className={proposal.deltaKcal > 0 ? "text-chili" : "text-leaf"}>
                ({proposal.deltaKcal > 0 ? "+" : ""}
                {fmtKcal(proposal.deltaKcal)})
              </span>
            </p>
            <label className="mt-3 flex items-center gap-2 text-sm text-ink-soft">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Use this next time
            </label>
            <div className="mt-3 flex gap-2">
              <button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await actions.acceptItems(proposal.after, "ai_plan", instruction, remember);
                    onDone();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-xl bg-ink px-4 py-2 font-medium text-paper disabled:opacity-40"
              >
                Accept
              </button>
              <button onClick={() => setProposal(null)} className="rounded-xl border border-rule-strong px-4 py-2 text-ink-soft">
                Discard
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <button onClick={onDone} className="self-start text-sm text-muted hover:text-ink">
        Back
      </button>
      {line.items.length === 0 && <p className="text-sm text-muted">Nothing to edit yet.</p>}
    </div>
  );
}

function diffRows(p: EditProposal) {
  const rows: { name: string; before: number | null; after: number | null; kind: "same" | "changed" | "removed" | "added" }[] = [];
  const removed = new Set(p.plan.ops.filter((o) => o.op === "remove").map((o) => o.item_index));
  let j = 0;
  p.before.forEach((b, i) => {
    if (removed.has(i)) {
      rows.push({ name: b.name, before: b.kcal, after: null, kind: "removed" });
      return;
    }
    const a = p.after[j++];
    rows.push({ name: a?.name ?? b.name, before: b.kcal, after: a?.kcal ?? null, kind: a && a.kcal !== b.kcal ? "changed" : "same" });
  });
  for (; j < p.after.length; j++) rows.push({ name: p.after[j].name, before: null, after: p.after[j].kcal, kind: "added" });
  return rows;
}

type Draft = { item: ItemSnapshot; base: ItemSnapshot | null };

function ManualEdit({ line, actions, onDone }: { line: ClientLine; actions: DetailActions; onDone: () => void }) {
  const [rows, setRows] = useState<Draft[]>(() => line.items.map((it) => ({ item: { ...it }, base: { ...it } })));
  const [autoScale, setAutoScale] = useState(true);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (i: number, patch: Partial<ItemSnapshot>) =>
    setRows((rs) =>
      rs.map((r, k) => {
        if (k !== i) return r;
        let item = { ...r.item, ...patch, source_type: "manual" as const, confidence: "high" as const, flags: [] };
        // Changing grams rescales every nutrient proportionally (TypeScript maths, not AI).
        if (autoScale && patch.grams != null && r.base?.grams) {
          const f = patch.grams / r.base.grams;
          const round = (x: number) => Math.round(x * 10) / 10;
          item = {
            ...item,
            kcal: Math.round(r.base.kcal * f),
            protein_g: round(r.base.protein_g * f),
            carbs_g: round(r.base.carbs_g * f),
            fat_g: round(r.base.fat_g * f),
            fiber_g: r.base.fiber_g == null ? null : round(r.base.fiber_g * f),
            sugar_g: r.base.sugar_g == null ? null : round(r.base.sugar_g * f),
            sodium_mg: r.base.sodium_mg == null ? null : Math.round(r.base.sodium_mg * f),
            explanation: `Edited by you (scaled from ${Math.round(r.base.grams)} g). ${r.base.explanation ?? ""}`.trim(),
          };
        } else {
          item.explanation = "Entered by you";
        }
        return { ...r, item };
      }),
    );

  const total = rows.reduce((s, r) => s + (Number(r.item.kcal) || 0), 0);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await actions.acceptItems(rows.map((r) => r.item), "manual", null, remember);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {rows.map((r, i) => (
        <div key={i} className="rounded-2xl border border-rule bg-paper p-3">
          <div className="flex gap-2">
            <input
              value={r.item.name}
              onChange={(e) => update(i, { name: e.target.value })}
              className="min-w-0 flex-1 rounded-lg border border-rule bg-raised px-2 py-1.5 font-medium outline-none focus:border-ink/50"
              aria-label="Item name"
            />
            <button onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))} className="rounded-lg px-2 text-sm text-chili" aria-label="Remove item">
              Remove
            </button>
          </div>
          <div className="mt-2 grid grid-cols-5 gap-2">
            <NumField label="Grams" value={r.item.grams} onChange={(v) => update(i, { grams: v })} />
            <NumField label="kcal" value={r.item.kcal} onChange={(v) => update(i, { kcal: v ?? 0 })} />
            <NumField label="Protein" value={r.item.protein_g} onChange={(v) => update(i, { protein_g: v ?? 0 })} />
            <NumField label="Carbs" value={r.item.carbs_g} onChange={(v) => update(i, { carbs_g: v ?? 0 })} />
            <NumField label="Fat" value={r.item.fat_g} onChange={(v) => update(i, { fat_g: v ?? 0 })} />
          </div>
        </div>
      ))}
      <button
        onClick={() =>
          setRows((rs) => [
            ...rs,
            {
              base: null,
              item: {
                name: "New item", original_text: null, quantity: null, unit: null, grams: null, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0,
                fiber_g: null, sugar_g: null, sodium_mg: null, food_id: null, source_type: "manual", source_ref: null, source_urls: [],
                confidence: "high", explanation: "Entered by you", flags: [],
              },
            },
          ])
        }
        className="self-start text-sm font-medium text-ink-soft hover:text-ink"
      >
        + Add item
      </button>
      <label className="flex items-center gap-2 text-sm text-ink-soft">
        <input type="checkbox" checked={autoScale} onChange={(e) => setAutoScale(e.target.checked)} /> Changing grams recalculates the nutrients
      </label>
      <label className="flex items-center gap-2 text-sm text-ink-soft">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Use this next time
      </label>
      <p className="num text-sm text-muted">Total {fmtKcal(total)} kcal</p>
      {error && <p className="text-sm text-chili">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy} onClick={save} className="rounded-xl bg-ink px-4 py-2 font-medium text-paper disabled:opacity-40">
          Save
        </button>
        <button onClick={onDone} className="rounded-xl border border-rule-strong px-4 py-2 text-ink-soft">
          Cancel
        </button>
      </div>
    </div>
  );
}

function NumField({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] text-muted">
      {label}
      <input
        inputMode="decimal"
        value={value ?? ""}
        onChange={(e) => {
          const v = e.target.value.trim();
          const n = Number(v);
          onChange(v === "" ? null : Number.isFinite(n) && n >= 0 ? n : value);
        }}
        className="num w-full rounded-lg border border-rule bg-raised px-2 py-1.5 text-sm text-ink outline-none focus:border-ink/50"
      />
    </label>
  );
}

function SaveMeal({ line, actions, onDone }: { line: ClientLine; actions: DetailActions; onDone: (msg: string) => void }) {
  const [name, setName] = useState(line.visible_text.slice(0, 120));
  const [nickname, setNickname] = useState("");
  const [aliases, setAliases] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const list = aliases.split(",").map((s) => s.trim()).filter(Boolean);
          await actions.saveMeal(name, nickname || null, list);
          onDone(`Saved. Type “${nickname || name}” on any day to log it instantly.`);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Name" value={name} onChange={setName} />
      <Field label="Nickname (optional)" value={nickname} onChange={setNickname} placeholder="e.g. usual breakfast" />
      <Field label="Other names, comma separated (optional)" value={aliases} onChange={setAliases} placeholder="e.g. morning plate, nashta" />
      {error && <p className="text-sm text-chili">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy || !name.trim()} className="rounded-xl bg-ink px-4 py-2 font-medium text-paper disabled:opacity-40">
          Save meal
        </button>
        <button type="button" onClick={() => onDone("")} className="rounded-xl border border-rule-strong px-4 py-2 text-ink-soft">
          Cancel
        </button>
      </div>
    </form>
  );
}

function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm text-muted">
      {label}
      <input
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-xl border border-rule-strong bg-paper px-3 py-2 text-ink outline-none focus:border-ink/50"
      />
    </label>
  );
}
