"use client";

import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "framer-motion";
import { useEffect } from "react";
import type { Goals } from "@/lib/nutrition/types";

type Totals = { kcal: number; protein_g: number; carbs_g: number; fat_g: number };

function Tween({ value }: { value: number }) {
  const mv = useMotionValue(value);
  const reduce = useReducedMotion();
  const text = useTransform(mv, (v) => Math.round(v).toLocaleString("en-IN"));
  useEffect(() => {
    if (reduce) {
      mv.set(value);
      return;
    }
    const c = animate(mv, value, { duration: 0.6, ease: "easeOut" });
    return () => c.stop();
  }, [value, mv, reduce]);
  return <motion.span className="num">{text}</motion.span>;
}

/** Calories turn turmeric at 80 % and chili at 100 %; protein turns leaf green once hit (case study §3.12). */
type GoalProps = { totals: Totals; goals: Goals; onOpenSettings: () => void };

/** Floating bar on phones and tablets. */
export function GoalBar(props: GoalProps) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:hidden">
      <div className="pointer-events-auto mx-auto max-w-2xl">
        <GoalCard {...props} floating />
      </div>
    </div>
  );
}

export function GoalCard({ totals, goals, onOpenSettings, floating = false }: GoalProps & { floating?: boolean }) {
  const pct = goals.goal_kcal > 0 ? totals.kcal / goals.goal_kcal : 0;
  const kcalTone = pct >= 1 ? "bg-chili" : pct >= 0.8 ? "bg-turmeric" : "bg-ink";
  const remaining = goals.goal_kcal - totals.kcal;

  return (
      <button
        onClick={onOpenSettings}
        className={`block w-full rounded-2xl border border-rule px-4 py-3 text-left ${floating ? "bg-raised/95 shadow-[0_8px_30px_rgb(var(--shadow)/0.12)] backdrop-blur-md" : "bg-raised"}`}
        aria-label="Daily totals and goals"
      >
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[15px]">
            <span className="text-xl font-semibold">
              <Tween value={totals.kcal} />
            </span>
            <span className="text-muted"> / {goals.goal_kcal.toLocaleString("en-IN")} kcal</span>
          </p>
          <p className={`num text-sm ${remaining < 0 ? "text-chili" : "text-muted"}`}>
            {remaining >= 0 ? `${Math.round(remaining).toLocaleString("en-IN")} left` : `${Math.round(-remaining).toLocaleString("en-IN")} over`}
          </p>
        </div>
        <Bar pct={pct} tone={kcalTone} />
        <div className="mt-2.5 grid grid-cols-3 gap-3">
          <MacroMini label="Protein" value={totals.protein_g} goal={goals.goal_protein_g} hitIsGood />
          <MacroMini label="Carbs" value={totals.carbs_g} goal={goals.goal_carbs_g} />
          <MacroMini label="Fat" value={totals.fat_g} goal={goals.goal_fat_g} />
        </div>
      </button>
  );
}

function Bar({ pct, tone, thin = false }: { pct: number; tone: string; thin?: boolean }) {
  return (
    <div className={`mt-2 w-full overflow-hidden rounded-full bg-rule ${thin ? "h-1" : "h-1.5"}`}>
      <motion.div
        className={`h-full rounded-full ${tone}`}
        initial={false}
        animate={{ width: `${Math.min(100, Math.max(0, pct * 100))}%` }}
        transition={{ type: "spring", stiffness: 140, damping: 24 }}
      />
    </div>
  );
}

function MacroMini({ label, value, goal, hitIsGood = false }: { label: string; value: number; goal: number; hitIsGood?: boolean }) {
  const pct = goal > 0 ? value / goal : 0;
  const tone = hitIsGood ? (pct >= 1 ? "bg-leaf" : "bg-ink-soft") : pct >= 1 ? "bg-chili" : pct >= 0.8 ? "bg-turmeric" : "bg-ink-soft";
  return (
    <div>
      <p className="num text-[12px] text-muted">
        <span className={`font-medium ${hitIsGood && pct >= 1 ? "text-leaf" : "text-ink"}`}>{Math.round(value)}</span>/{goal} g {label.toLowerCase()}
      </p>
      <Bar pct={pct} tone={tone} thin />
    </div>
  );
}
