import type { Confidence, SourceType } from "@/lib/nutrition/types";

export const fmtKcal = (n: number | null | undefined) => (n == null ? "–" : Math.round(n).toLocaleString("en-IN"));
export const fmtG = (n: number | null | undefined) => (n == null ? "–" : `${Math.round(n * 10) / 10}`);

export function fmtDateLong(localDate: string): string {
  const d = new Date(`${localDate}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

export function fmtDateShort(localDate: string): string {
  const d = new Date(`${localDate}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

export function relativeDayLabel(localDate: string, today: string): string | null {
  if (localDate === today) return "Today";
  const diff = Math.round((Date.parse(`${localDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
  if (diff === -1) return "Yesterday";
  if (diff === 1) return "Tomorrow";
  return null;
}

export const SOURCE_BADGE: Record<SourceType, { label: string; tone: "db" | "you" | "ai" | "manual" }> = {
  database_indb: { label: "INDB database", tone: "db" },
  database_fdc: { label: "USDA database", tone: "db" },
  user_memory: { label: "Your memory", tone: "you" },
  saved_meal: { label: "Saved meal", tone: "you" },
  recent_line: { label: "Your earlier entry", tone: "you" },
  ai_estimate_web: { label: "AI estimate · web", tone: "ai" },
  ai_estimate_model: { label: "AI estimate", tone: "ai" },
  manual: { label: "Entered by you", tone: "manual" },
};

export const TONE_CLASS: Record<"db" | "you" | "ai" | "manual", string> = {
  db: "bg-leaf-soft text-leaf",
  you: "bg-rule text-ink-soft",
  ai: "bg-saffron-soft text-saffron",
  manual: "bg-rule text-ink-soft",
};

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
};

export const UNIT_LABEL: Record<string, string> = {
  tea_cup: "tea cup",
  katori: "katori",
  ladle: "ladle",
};
