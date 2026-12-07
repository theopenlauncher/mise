"use client";

import type { Goals, ItemSnapshot, LineDTO, LineTotals, MealDTO } from "@/lib/nutrition/types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  if (res.status === 401) {
    window.location.reload();
    throw new ApiError("Signed out", 401);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((json as { error?: string }).error ?? `Request failed (${res.status})`, res.status);
  return json as T;
}

export type EditPlanOp = {
  op: "scale" | "set_quantity" | "set_grams" | "remove" | "add" | "rename";
  item_index: number | null;
  factor: number | null;
  quantity: number | null;
  unit: string | null;
  grams: number | null;
  text: string | null;
};

export type EditProposal = {
  plan: { summary: string; ops: EditPlanOp[] };
  before: ItemSnapshot[];
  after: ItemSnapshot[];
  beforeTotals: LineTotals;
  afterTotals: LineTotals;
  deltaKcal: number;
};

export type Unit = { unit: string; label: string; kind: string; grams: number | null; ml: number | null; confirmed: boolean; note: string | null };

export type Usage = {
  today: { calls: number; cost_usd: number; cap_calls: number; cap_cost_usd: number };
  recent: { purpose: string; model: string; cost_usd: number | null; latency_ms: number | null; ok: boolean; error: string | null; created_at: string }[];
};

export type Profile = Goals & { timezone: string; units: string };

export type MemoryRow = { id: string; phrase: string; display_name: string; default_quantity: number; items: ItemSnapshot[]; use_count: number };

export const endpoints = {
  day: (date: string) => api<{ date: string; lines: LineDTO[] }>(`/api/days/${date}`),
  create: (date: string, text: string, position: number) => api<LineDTO>("/api/lines", { body: { date, text, position } }),
  update: (id: string, patch: { text?: string; position?: number }) => api<LineDTO>(`/api/lines/${id}`, { method: "PATCH", body: patch }),
  remove: (id: string) => api<{ ok: true }>(`/api/lines/${id}`, { method: "DELETE" }),
  restore: (id: string) => api<LineDTO>(`/api/lines/${id}/restore`, { body: {} }),
  analyze: (id: string) => api<LineDTO>(`/api/lines/${id}/analyze`, { body: {} }),
  items: (id: string, items: ItemSnapshot[], kind: "manual" | "ai_plan" | "recalculate" | "undo", instruction?: string | null, scope?: "this_entry" | "always") =>
    api<LineDTO>(`/api/lines/${id}/items`, { method: "PUT", body: { items, kind, instruction, scope } }),
  aiEdit: (id: string, instruction: string) => api<EditProposal>(`/api/lines/${id}/ai-edit`, { body: { instruction } }),
  remember: (id: string) => api<{ phrase: string }>(`/api/lines/${id}/remember`, { body: {} }),
  meals: () => api<{ meals: MealDTO[] }>("/api/meals"),
  saveMeal: (lineId: string, name: string, nickname: string | null, aliases: string[]) =>
    api<MealDTO>("/api/meals", { body: { lineId, name, nickname, aliases } }),
  updateMeal: (id: string, patch: { name?: string; nickname?: string | null; aliases?: string[] }) =>
    api<MealDTO>(`/api/meals/${id}`, { method: "PATCH", body: patch }),
  deleteMeal: (id: string) => api<{ ok: true }>(`/api/meals/${id}`, { method: "DELETE" }),
  logMeal: (id: string, date: string, position: number) => api<LineDTO>(`/api/meals/${id}/log`, { body: { date, position } }),
  profile: () => api<{ profile: Profile; ai: { configured: boolean; parseModel: string; researchModel: string } }>("/api/profile"),
  saveProfile: (patch: Partial<Profile>) => api<{ profile: Profile }>("/api/profile", { method: "PATCH", body: patch }),
  units: () => api<{ units: Unit[] }>("/api/units"),
  saveUnit: (unit: string, grams: number) => api<{ unit: Unit }>("/api/units", { method: "PATCH", body: { unit, grams } }),
  usage: () => api<Usage>("/api/usage"),
  memory: () => api<{ memory: MemoryRow[] }>("/api/memory"),
  forget: (phrase: string) => api<{ ok: true }>("/api/memory", { method: "DELETE", body: { phrase } }),
  signOut: () => api<{ ok: true }>("/api/session", { method: "DELETE" }),
};
