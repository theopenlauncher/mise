"use client";

import { useEffect, useState } from "react";
import type { MealDTO } from "@/lib/nutrition/types";
import { endpoints } from "./api";
import { fmtKcal } from "./format";
import { Sheet } from "./Sheet";

export function MealPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (meal: MealDTO) => void }) {
  const [meals, setMeals] = useState<MealDTO[] | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!open) return;
    endpoints.meals().then((r) => setMeals(r.meals)).catch(() => setMeals([]));
  }, [open]);

  const shown = (meals ?? []).filter((m) => {
    const s = q.trim().toLowerCase();
    return !s || m.name.toLowerCase().includes(s) || m.nickname?.toLowerCase().includes(s) || m.aliases.some((a) => a.includes(s));
  });

  return (
    <Sheet open={open} onClose={onClose} title="Saved meals">
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && shown[0]) onPick(shown[0]);
        }}
        placeholder="Search by name or nickname"
        className="mt-1 w-full rounded-xl border border-rule-strong bg-paper px-3 py-2 outline-none focus:border-ink/50"
      />
      {meals === null ? (
        <p className="py-6 text-muted">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="py-6 text-sm text-muted">
          {meals.length === 0 ? "No saved meals yet. Open any logged line and choose “Save as meal”." : "No match."}
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-1 pb-4">
          {shown.map((m) => (
            <li key={m.id}>
              <button onClick={() => onPick(m)} className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-rule">
                <span>
                  <span className="font-medium">{m.name}</span>
                  {m.nickname && <span className="ml-2 text-sm text-muted">“{m.nickname}”</span>}
                </span>
                <span className="num text-sm text-ink-soft">{fmtKcal(m.kcal)} kcal</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
