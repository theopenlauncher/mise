"use client";

import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Goals, ItemSnapshot, LineDTO, MealDTO } from "@/lib/nutrition/types";
import { addDays, todayIn } from "@/lib/time";
import { Wordmark } from "../Wordmark";
import { endpoints } from "./api";
import { DetailPanel, type DetailActions } from "./DetailPanel";
import { fmtDateLong, fmtDateShort, relativeDayLabel } from "./format";
import { GoalCard, GoalBar } from "./GoalBar";
import { LineRow, type ClientLine } from "./LineRow";
import { MealPicker } from "./MealPicker";
import { SettingsSheet } from "./SettingsSheet";
import { Sheet } from "./Sheet";

type UndoEntry =
  | { type: "delete"; id: string; label: string }
  | { type: "create"; id: string; label: string }
  | { type: "text"; id: string; prevText: string; prevItems: ItemSnapshot[]; prevDone: boolean; label: string }
  | { type: "items"; id: string; prevItems: ItemSnapshot[]; label: string };

let draftCounter = 0;

// Requests in flight (one journal per page). Used to avoid refreshing over unsaved work.
let inflightCount = 0;
async function track<T>(p: Promise<T>): Promise<T> {
  inflightCount++;
  try {
    return await p;
  } finally {
    inflightCount--;
  }
}

function makeDraft(position: number): ClientLine {
  draftCounter += 1;
  const now = new Date().toISOString();
  return {
    key: `draft-${draftCounter}`,
    id: null,
    position,
    visible_text: "",
    kind: "food",
    status: "draft",
    error: null,
    analysis_version: 0,
    items_edited: false,
    kcal: null,
    protein_g: null,
    carbs_g: null,
    fat_g: null,
    fiber_g: null,
    confidence: null,
    path: null,
    eaten_at: now,
    logged_at: now,
    updated_at: now,
    items: [],
  };
}

const fromDto = (dto: LineDTO, key?: string, flash?: number): ClientLine => ({ ...dto, key: key ?? dto.id, flash, clientError: null });

function withTrailingDraft(lines: ClientLine[]): ClientLine[] {
  const last = lines[lines.length - 1];
  if (last && last.id === null && last.status === "draft" && last.visible_text === "") return lines;
  return [...lines, makeDraft((last?.position ?? 0) + 1)];
}

/**
 * Merge a fresh server copy of the day into local state without losing work in progress:
 * keeps keys stable (focus survives), keeps lines still being saved, and keeps unsaved drafts.
 */
function mergeServerLines(prev: ClientLine[], server: LineDTO[]): ClientLine[] {
  const byId = new Map(prev.filter((l) => l.id).map((l) => [l.id!, l]));
  const merged: ClientLine[] = server.map((dto) => {
    const local = byId.get(dto.id);
    if (local && local.status === "pending") return local;
    return fromDto(dto, local?.key);
  });
  const serverIds = new Set(server.map((d) => d.id));
  const unsaved = prev.filter((l) => (!l.id && l.visible_text !== "") || (l.id && !serverIds.has(l.id) && l.status === "pending"));
  const out = [...merged, ...unsaved].sort((a, b) => a.position - b.position);
  // Reuse the existing empty trailing line so its key (and focus) survive the refresh.
  const trailing = prev[prev.length - 1];
  if (trailing && !trailing.id && trailing.visible_text === "") {
    out.push({ ...trailing, position: Math.max(trailing.position, (out[out.length - 1]?.position ?? 0) + 1) });
  }
  return withTrailingDraft(out);
}

const stripIds = (items: (ItemSnapshot & { id?: string })[]): ItemSnapshot[] =>
  items.map((it) => {
    const copy = { ...it };
    delete copy.id;
    return copy;
  });

export function Journal({ initialDate, timezone, goals: initialGoals }: { initialDate: string; timezone: string; goals: Goals }) {
  const [date, setDate] = useState(initialDate);
  const [tz, setTz] = useState(timezone);
  const [goals, setGoals] = useState<Goals>(initialGoals);
  const [lines, setLines] = useState<ClientLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [toast, setToast] = useState<{ n: number; text: string; canUndo: boolean } | null>(null);

  const linesRef = useRef<ClientLine[]>([]);
  const dateRef = useRef(date);
  const inputs = useRef(new Map<string, HTMLTextAreaElement>());
  const seq = useRef(new Map<string, number>());
  const creating = useRef(new Map<string, Promise<string | null>>());
  const undoStack = useRef<UndoEntry[]>([]);
  const focusNext = useRef<{ key: string; caret: "start" | "end" } | null>(null);

  useLayoutEffect(() => {
    linesRef.current = lines;
    dateRef.current = date;
  });

  const today = todayIn(tz);

  // ---------- helpers ----------

  const patchLine = useCallback((key: string, patch: Partial<ClientLine>) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }, []);

  const replaceFromServer = useCallback((key: string, dto: LineDTO, flash = false) => {
    setLines((ls) => withTrailingDraft(ls.map((l) => (l.key === key ? fromDto(dto, key, flash ? Date.now() : undefined) : l))));
  }, []);

  const bumpSeq = (key: string) => {
    const n = (seq.current.get(key) ?? 0) + 1;
    seq.current.set(key, n);
    return n;
  };
  const isLatest = (key: string, n: number) => seq.current.get(key) === n;

  const showToast = useCallback((text: string, canUndo = false) => {
    setToast({ n: Date.now(), text, canUndo });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.canUndo ? 7000 : 3500);
    return () => clearTimeout(t);
  }, [toast]);


  // ---------- loading ----------

  // Fetch a day. All state updates happen after the await (callers set "loading" themselves).
  const load = useCallback(async (d: string) => {
    try {
      const res = await endpoints.day(d);
      if (dateRef.current !== d) return;
      setLoadError(null);
      setLines((prev) => mergeServerLines(prev, res.lines));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    endpoints
      .day(date)
      .then((res) => {
        if (!alive) return;
        setLoadError(null);
        setLines(withTrailingDraft(res.lines.map((l) => fromDto(l))));
      })
      .catch((e) => alive && setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [date]);

  // Multi-device: refresh when the tab comes back, unless something is being edited or saved.
  useEffect(() => {
    const onFocus = () => {
      const active = document.activeElement;
      if (inflightCount > 0 || (active instanceof HTMLTextAreaElement && active.classList.contains("line-input"))) return;
      void load(dateRef.current);
    };
    const onVis = () => document.visibilityState === "visible" && onFocus();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load]);

  // Apply pending focus requests after render.
  useEffect(() => {
    const f = focusNext.current;
    if (!f) return;
    const el = inputs.current.get(f.key);
    if (el) {
      focusNext.current = null;
      el.focus();
      const pos = f.caret === "end" ? el.value.length : 0;
      el.setSelectionRange(pos, pos);
    }
  });

  const goTo = useCallback(
    (d: string) => {
      (document.activeElement as HTMLElement | null)?.blur?.();
      setLoading(true);
      setSelected(null);
      setMobileDetail(false);
      setDate(d);
      const url = new URL(window.location.href);
      if (d === todayIn(tz)) url.searchParams.delete("d");
      else url.searchParams.set("d", d);
      window.history.replaceState(null, "", url);
    },
    [tz],
  );

  // ---------- line operations ----------

  const createFromDraft = useCallback(
    async (key: string, text: string, position: number): Promise<string | null> => {
      const n = bumpSeq(key);
      patchLine(key, { visible_text: text, status: "pending", error: null, clientError: null });
      setLines((ls) => withTrailingDraft(ls));
      try {
        const dto = await track(endpoints.create(dateRef.current, text, position));
        if (isLatest(key, n)) replaceFromServer(key, dto, dto.path === "ai_parse");
        else patchLine(key, { id: dto.id });
        undoStack.current.push({ type: "create", id: dto.id, label: text });
        return dto.id;
      } catch (e) {
        patchLine(key, { status: "failed", clientError: e instanceof Error ? e.message : String(e) });
        return null;
      }
    },
    [patchLine, replaceFromServer],
  );

  const deleteLine = useCallback(
    async (key: string) => {
      const line = linesRef.current.find((l) => l.key === key);
      if (!line) return;
      setLines((ls) => withTrailingDraft(ls.filter((l) => l.key !== key)));
      if (selected === key) setSelected(null);
      if (!line.id) return;
      try {
        await track(endpoints.remove(line.id));
        undoStack.current.push({ type: "delete", id: line.id, label: line.visible_text });
        showToast(`Deleted “${line.visible_text.slice(0, 40)}”`, true);
      } catch (e) {
        showToast(e instanceof Error ? e.message : "Couldn't delete");
        void load(dateRef.current);
      }
    },
    [load, selected, showToast],
  );

  const commit = useCallback(
    async (key: string, text: string) => {
      const line = linesRef.current.find((l) => l.key === key);
      if (!line) return;
      let id = line.id;
      if (!id && creating.current.has(key)) id = await creating.current.get(key)!;
      if (!id) {
        if (!text.trim()) return;
        const p = createFromDraft(key, text, line.position);
        creating.current.set(key, p);
        await p;
        creating.current.delete(key);
        return;
      }
      const current = linesRef.current.find((l) => l.key === key) ?? line;
      if (text === current.visible_text && current.status !== "draft") return;
      if (!text.trim()) return deleteLine(key);
      const prev: UndoEntry = {
        type: "text",
        id,
        prevText: current.visible_text,
        prevItems: stripIds(current.items),
        prevDone: current.status === "done",
        label: current.visible_text,
      };
      const n = bumpSeq(key);
      patchLine(key, { visible_text: text, status: "pending", error: null, clientError: null });
      try {
        const dto = await track(endpoints.update(id, { text }));
        if (isLatest(key, n)) replaceFromServer(key, dto, dto.path === "ai_parse");
        undoStack.current.push(prev);
      } catch (e) {
        if (isLatest(key, n)) patchLine(key, { status: "failed", clientError: e instanceof Error ? e.message : String(e) });
      }
    },
    [createFromDraft, deleteLine, patchLine, replaceFromServer],
  );

  const retry = useCallback(
    async (key: string) => {
      const line = linesRef.current.find((l) => l.key === key);
      if (!line) return;
      if (!line.id) {
        creating.current.delete(key);
        return commit(key, line.visible_text);
      }
      const n = bumpSeq(key);
      patchLine(key, { status: "pending", clientError: null });
      try {
        const dto = await track(endpoints.analyze(line.id));
        if (isLatest(key, n)) replaceFromServer(key, dto, dto.path === "ai_parse");
      } catch (e) {
        if (isLatest(key, n)) patchLine(key, { status: "failed", clientError: e instanceof Error ? e.message : String(e) });
      }
    },
    [commit, patchLine, replaceFromServer],
  );

  const onEnter = useCallback(
    (key: string, text: string) => {
      const ls = linesRef.current;
      const i = ls.findIndex((l) => l.key === key);
      if (i < 0) return;
      const line = ls[i];
      if (!line.id && !text.trim()) return;
      const next = ls[i + 1];
      // Insert the next empty line first, so committing a trailing draft doesn't add a second one.
      if (next && next.id === null && next.visible_text === "") {
        focusNext.current = { key: next.key, caret: "start" };
        setLines((x) => [...x]);
      } else {
        const pos = next ? (line.position + next.position) / 2 : line.position + 1;
        const draft = makeDraft(pos);
        focusNext.current = { key: draft.key, caret: "start" };
        setLines((x) => {
          const j = x.findIndex((l) => l.key === key);
          return [...x.slice(0, j + 1), draft, ...x.slice(j + 1)];
        });
      }
      void commit(key, text);
    },
    [commit],
  );

  const onBackspaceEmpty = useCallback(
    (key: string) => {
      const ls = linesRef.current;
      const i = ls.findIndex((l) => l.key === key);
      if (i <= 0) return;
      const prev = ls[i - 1];
      focusNext.current = { key: prev.key, caret: "end" };
      if (ls[i].id) void deleteLine(key);
      else if (i < ls.length - 1) setLines((x) => x.filter((l) => l.key !== key));
      else setLines((x) => [...x]);
    },
    [deleteLine],
  );

  const onArrow = useCallback((key: string, dir: -1 | 1) => {
    const ls = linesRef.current;
    const i = ls.findIndex((l) => l.key === key);
    const target = ls[i + dir];
    if (target) inputs.current.get(target.key)?.focus();
  }, []);

  const registerRef = useCallback((key: string, el: HTMLTextAreaElement | null) => {
    if (el) inputs.current.set(key, el);
    else inputs.current.delete(key);
  }, []);

  const onFocusLine = useCallback((key: string) => {
    const l = linesRef.current.find((x) => x.key === key);
    if (l?.id) setSelected(key);
  }, []);

  const onOpenDetail = useCallback((key: string) => {
    setSelected(key);
    if (window.matchMedia("(max-width: 1023px)").matches) setMobileDetail(true);
  }, []);

  // ---------- undo ----------

  const undo = useCallback(async () => {
    const entry = undoStack.current.pop();
    if (!entry) {
      showToast("Nothing to undo");
      return;
    }
    try {
      if (entry.type === "delete") {
        const dto = await track(endpoints.restore(entry.id));
        setLines((ls) => withTrailingDraft([...ls.filter((l) => l.id !== dto.id), fromDto(dto)].sort((a, b) => a.position - b.position)));
      } else if (entry.type === "create") {
        await track(endpoints.remove(entry.id));
        setLines((ls) => withTrailingDraft(ls.filter((l) => l.id !== entry.id)));
      } else if (entry.type === "text") {
        let dto = await track(endpoints.update(entry.id, { text: entry.prevText }));
        if (entry.prevDone && entry.prevItems.length) dto = await track(endpoints.items(entry.id, entry.prevItems, "undo"));
        const key = linesRef.current.find((l) => l.id === entry.id)?.key;
        if (key) replaceFromServer(key, dto);
      } else if (entry.type === "items") {
        const dto = await track(endpoints.items(entry.id, entry.prevItems, "undo"));
        const key = linesRef.current.find((l) => l.id === entry.id)?.key;
        if (key) replaceFromServer(key, dto);
      }
      showToast(`Undone: “${entry.label.slice(0, 40)}”`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Undo failed");
    }
  }, [replaceFromServer, showToast]);

  // ---------- keyboard ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const active = document.activeElement;
      const inText = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "z" && (!inText || (active as HTMLTextAreaElement).value === "")) {
        e.preventDefault();
        void undo();
      } else if (mod && e.key === "[") {
        e.preventDefault();
        goTo(addDays(dateRef.current, -1));
      } else if (mod && e.key === "]") {
        e.preventDefault();
        goTo(addDays(dateRef.current, 1));
      } else if (e.key === "Escape" && !inText) {
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, undo]);

  // ---------- detail actions ----------

  const selectedLine = lines.find((l) => l.key === selected) ?? null;

  const aiEdit = useCallback((id: string, instruction: string) => track(endpoints.aiEdit(id, instruction)), []);

  const acceptItems = useCallback(
    async (line: ClientLine, items: ItemSnapshot[], kind: "manual" | "ai_plan", instruction: string | null, remember: boolean) => {
      if (!line.id) return;
      const dto = await track(endpoints.items(line.id, stripIds(items), kind, instruction, remember ? "always" : "this_entry"));
      replaceFromServer(line.key, dto, kind === "ai_plan");
      undoStack.current.push({ type: "items", id: line.id, prevItems: stripIds(line.items), label: dto.visible_text });
      showToast(kind === "ai_plan" ? "AI edit applied" : "Saved", true);
    },
    [replaceFromServer, showToast],
  );

  const recalculate = useCallback(
    async (line: ClientLine) => {
      if (!line.id) return;
      patchLine(line.key, { status: "pending" });
      const dto = await track(endpoints.analyze(line.id));
      replaceFromServer(line.key, dto, dto.path === "ai_parse");
    },
    [patchLine, replaceFromServer],
  );

  const removeFromDetail = useCallback(
    (key: string) => {
      setMobileDetail(false);
      void deleteLine(key);
    },
    [deleteLine],
  );

  const detailHandlers = { aiEdit, acceptItems, recalculate, remove: removeFromDetail };

  // ---------- saved meals ----------

  const pickMeal = useCallback(
    async (meal: MealDTO) => {
      const ls = linesRef.current;
      const target = ls.find((l) => l.key === pickerFor && !l.id) ?? ls[ls.length - 1];
      setPickerFor(null);
      if (!target) return;
      patchLine(target.key, { visible_text: meal.name, status: "pending" });
      try {
        const dto = await track(endpoints.logMeal(meal.id, dateRef.current, target.position));
        replaceFromServer(target.key, dto);
        undoStack.current.push({ type: "create", id: dto.id, label: meal.name });
      } catch (e) {
        patchLine(target.key, { status: "failed", clientError: e instanceof Error ? e.message : String(e) });
      }
    },
    [pickerFor, patchLine, replaceFromServer],
  );

  // ---------- totals ----------

  const totals = useMemo(() => {
    const t = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };
    for (const l of lines) {
      if (l.kind !== "food" || l.status !== "done") continue;
      t.kcal += l.kcal ?? 0;
      t.protein_g += l.protein_g ?? 0;
      t.carbs_g += l.carbs_g ?? 0;
      t.fat_g += l.fat_g ?? 0;
    }
    return t;
  }, [lines]);

  const rel = relativeDayLabel(date, today);
  const onlyDraft = !loading && lines.length === 1 && !lines[0].id;

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-rule bg-paper/90 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 lg:px-8">
          <Wordmark className="text-2xl" />
          <nav className="flex items-center gap-1" aria-label="Day">
            <IconButton label="Previous day (⌘[)" onClick={() => goTo(addDays(date, -1))}>
              ‹
            </IconButton>
            <label className="relative cursor-pointer rounded-full px-3 py-1 text-sm font-medium hover:bg-rule">
              <span className="num">{rel ?? fmtDateShort(date)}</span>
              <input
                type="date"
                value={date}
                onChange={(e) => e.target.value && goTo(e.target.value)}
                className="absolute inset-0 cursor-pointer opacity-0"
                aria-label="Pick a date"
              />
            </label>
            <IconButton label="Next day (⌘])" onClick={() => goTo(addDays(date, 1))}>
              ›
            </IconButton>
            {date !== today && (
              <button onClick={() => goTo(today)} className="ml-1 hidden rounded-full border border-rule-strong px-2.5 py-0.5 text-xs text-ink-soft sm:block">
                Today
              </button>
            )}
          </nav>
          <div className="flex items-center gap-1">
            <IconButton label="Saved meals" onClick={() => setPickerFor("header")}>
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <path d="M4 7h12M4 11h8M4 15h5M15 12v6M12 15h6" strokeLinecap="round" />
              </svg>
            </IconButton>
            <IconButton label="Settings" onClick={() => setSettingsOpen(true)}>
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <circle cx="10" cy="10" r="2.5" />
                <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" strokeLinecap="round" />
              </svg>
            </IconButton>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-52 lg:grid lg:grid-cols-[minmax(0,42rem)_22rem] lg:justify-center lg:gap-12 lg:px-8 lg:pb-16">
        <section aria-label="Journal">
          <motion.h1
            key={date}
            initial={{ opacity: 0, x: 6 }}
            animate={{ opacity: 1, x: 0 }}
            className="pt-7 pb-3 font-display text-[1.9rem] leading-tight font-semibold tracking-tight"
          >
            {fmtDateLong(date)}
          </motion.h1>
          {loadError && (
            <p className="mb-3 rounded-xl bg-chili-soft px-3 py-2 text-sm text-chili">
              {loadError}{" "}
              <button className="underline" onClick={() => void load(date)}>
                Try again
              </button>
            </p>
          )}
          <div className={`border-t border-rule transition-opacity ${loading ? "opacity-40" : ""}`}>
            <LayoutGroup>
              <AnimatePresence initial={false}>
                {lines.map((l, i) => (
                  <LineRow
                    key={l.key}
                    line={l}
                    selected={selected === l.key}
                    placeholder={i === lines.length - 1 ? (onlyDraft ? "What did you eat? e.g. 2 roti, 1 katori dal" : "Add another…") : ""}
                    registerRef={registerRef}
                    onCommit={commit}
                    onEnter={onEnter}
                    onBackspaceEmpty={onBackspaceEmpty}
                    onArrow={onArrow}
                    onFocusLine={onFocusLine}
                    onOpenDetail={onOpenDetail}
                    onRetry={retry}
                    onSlash={(k) => setPickerFor(k)}
                  />
                ))}
              </AnimatePresence>
            </LayoutGroup>
          </div>
          {onlyDraft && (
            <div className="mt-6 max-w-md text-[14px] leading-relaxed text-muted">
              <p>One food per line, the way you&apos;d jot it down. Calories appear on the right.</p>
              <p className="mt-2">
                Start a line with <kbd className="rounded bg-rule px-1">#</kbd> for a heading, or type <kbd className="rounded bg-rule px-1">/</kbd> for saved meals.
              </p>
            </div>
          )}
        </section>

        <aside className="hidden lg:block">
          <div className="sticky top-20 flex max-h-[calc(100dvh-6rem)] flex-col gap-5 overflow-y-auto pt-7 pb-6">
            <GoalCard totals={totals} goals={goals} onOpenSettings={() => setSettingsOpen(true)} />
            <AnimatePresence mode="wait">
              {selectedLine?.id ? (
                <motion.div key={selectedLine.key} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
                  <SelectedDetail line={selectedLine} handlers={detailHandlers} />
                </motion.div>
              ) : (
                <motion.p key="hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-[13px] leading-relaxed text-muted">
                  Select a line to see where its numbers came from. <br />
                  Enter: new line · ↑↓: move · ⌘Z: undo · ⌘[ ⌘]: change day
                </motion.p>
              )}
            </AnimatePresence>
          </div>
        </aside>
      </main>

      <GoalBar totals={totals} goals={goals} onOpenSettings={() => setSettingsOpen(true)} />

      <Sheet open={mobileDetail && Boolean(selectedLine?.id)} onClose={() => setMobileDetail(false)} title="Details">
        {selectedLine?.id && <SelectedDetail key={selectedLine.key} line={selectedLine} handlers={detailHandlers} />}
      </Sheet>
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onGoals={(p) => {
          setGoals(p);
          setTz(p.timezone);
        }}
      />
      <MealPicker open={pickerFor !== null} onClose={() => setPickerFor(null)} onPick={pickMeal} />

      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.n}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            className="fixed inset-x-0 bottom-40 z-40 flex justify-center px-4 lg:bottom-8"
            role="status"
          >
            <div className="flex items-center gap-4 rounded-full bg-ink px-4 py-2 text-sm text-paper shadow-lg">
              <span>{toast.text}</span>
              {toast.canUndo && (
                <button
                  className="font-semibold text-saffron-soft"
                  onClick={() => {
                    setToast(null);
                    void undo();
                  }}
                >
                  Undo
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

type DetailHandlers = {
  aiEdit: (id: string, instruction: string) => ReturnType<DetailActions["aiEdit"]>;
  acceptItems: (line: ClientLine, items: ItemSnapshot[], kind: "manual" | "ai_plan", instruction: string | null, remember: boolean) => Promise<void>;
  recalculate: (line: ClientLine) => Promise<void>;
  remove: (key: string) => void;
};

function SelectedDetail({ line, handlers }: { line: ClientLine; handlers: DetailHandlers }) {
  const id = line.id!;
  const actions: DetailActions = {
    aiEdit: (instruction) => handlers.aiEdit(id, instruction),
    acceptItems: (items, kind, instruction, remember) => handlers.acceptItems(line, items, kind, instruction, remember),
    recalculate: () => handlers.recalculate(line),
    remember: async () => (await endpoints.remember(id)).phrase,
    saveMeal: async (name, nickname, aliases) => {
      await endpoints.saveMeal(id, name, nickname, aliases);
    },
    remove: () => handlers.remove(line.key),
  };
  return <DetailPanel line={line} actions={actions} />;
}

function IconButton({ children, label, onClick }: { children: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className="flex h-9 w-9 items-center justify-center rounded-full text-lg text-ink-soft hover:bg-rule hover:text-ink">
      {children}
    </button>
  );
}
