// The only module that talks to OpenRouter. Server-side only. Every call is checked against
// the daily caps first and logged to ai_calls afterwards (case study §7.1, §7.4).

import { db } from "../db";
import { env } from "../env";
import { startOfLocalDay, todayIn } from "../time";

export class AiUnavailableError extends Error {
  constructor(message = "AI is not configured (set OPENROUTER_API_KEY)") {
    super(message);
    this.name = "AiUnavailableError";
  }
}

export class AiCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiCapError";
  }
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type JsonSchemaFormat = {
  type: "json_schema";
  json_schema: { name: string; strict: true; schema: Record<string, unknown> };
};

export type ChatResult = {
  content: string;
  citations: string[];
  usage: { prompt_tokens: number | null; completion_tokens: number | null; cost_usd: number | null };
};

// USD per million tokens, plus per-request fees. Used only when OpenRouter omits usage.cost.
const PRICES: Record<string, { in: number; out: number; perRequest?: number }> = {
  "google/gemini-2.5-flash-lite": { in: 0.1, out: 0.4 },
  "google/gemini-3.1-flash-lite": { in: 0.25, out: 1.5 },
  "perplexity/sonar": { in: 1, out: 1, perRequest: 0.005 },
};

export function aiConfigured(): boolean {
  return Boolean(env.openRouterKey);
}

async function profileTimezone(): Promise<string> {
  const [p] = await db()`select timezone from profile where id = 1`;
  return (p?.timezone as string) ?? "UTC";
}

export async function usageToday(): Promise<{ calls: number; cost_usd: number; cap_calls: number; cap_cost_usd: number }> {
  const tz = await profileTimezone();
  const since = startOfLocalDay(todayIn(tz), tz);
  const [row] = await db()`
    select count(*)::int as calls, coalesce(sum(cost_usd), 0)::float8 as cost
    from ai_calls where created_at >= ${since}`;
  return {
    calls: row.calls as number,
    cost_usd: row.cost as number,
    cap_calls: env.dailyAiCallCap,
    cap_cost_usd: env.dailyAiCostCapUsd,
  };
}

async function assertUnderCaps() {
  const u = await usageToday();
  if (u.calls >= u.cap_calls) {
    throw new AiCapError(`Daily AI call cap reached (${u.cap_calls}). Resets at local midnight.`);
  }
  if (u.cost_usd >= u.cap_cost_usd) {
    throw new AiCapError(`Daily AI spend cap reached ($${u.cap_cost_usd.toFixed(2)}). Resets at local midnight.`);
  }
}

function estimateCost(model: string, pin: number | null, pout: number | null): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return ((pin ?? 0) * p.in + (pout ?? 0) * p.out) / 1e6 + (p.perRequest ?? 0);
}

export async function chat(opts: {
  purpose: string;
  model: string;
  messages: ChatMessage[];
  responseFormat?: JsonSchemaFormat;
  temperature?: number;
  maxTokens?: number;
  lineId?: string | null;
  timeoutMs?: number;
}): Promise<ChatResult> {
  if (!aiConfigured()) throw new AiUnavailableError();
  await assertUnderCaps();

  const started = Date.now();
  let ok = false;
  let error: string | null = null;
  let usage: ChatResult["usage"] = { prompt_tokens: null, completion_tokens: null, cost_usd: null };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${env.openRouterKey}`,
          "Content-Type": "application/json",
          "X-Title": "Mise (personal food journal)",
        },
        body: JSON.stringify({
          model: opts.model,
          messages: opts.messages,
          temperature: opts.temperature ?? 0,
          max_tokens: opts.maxTokens ?? 800,
          ...(opts.responseFormat ? { response_format: opts.responseFormat } : {}),
          // No silent model fallback: a different model may ignore the schema (case study V8).
          provider: { require_parameters: Boolean(opts.responseFormat) },
          usage: { include: true },
        }),
      });
    } finally {
      clearTimeout(timer);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !body) {
      const msg = (body?.error as { message?: string } | undefined)?.message ?? `HTTP ${res.status}`;
      throw new Error(`OpenRouter: ${msg}`);
    }
    const choice = (body.choices as { message?: { content?: string; annotations?: unknown[] } }[] | undefined)?.[0];
    const content = choice?.message?.content ?? "";
    const u = body.usage as { prompt_tokens?: number; completion_tokens?: number; cost?: number } | undefined;
    usage = {
      prompt_tokens: u?.prompt_tokens ?? null,
      completion_tokens: u?.completion_tokens ?? null,
      cost_usd:
        typeof u?.cost === "number" ? u.cost : estimateCost(opts.model, u?.prompt_tokens ?? null, u?.completion_tokens ?? null),
    };
    // Citations: Perplexity returns `citations`; OpenRouter normalises to message.annotations url_citation.
    const citations = new Set<string>();
    for (const c of (body.citations as unknown[] | undefined) ?? []) if (typeof c === "string") citations.add(c);
    for (const a of choice?.message?.annotations ?? []) {
      const url = (a as { url_citation?: { url?: string } })?.url_citation?.url;
      if (typeof url === "string") citations.add(url);
    }
    ok = true;
    return { content, citations: [...citations], usage };
  } catch (e) {
    error = e instanceof Error ? (e.name === "AbortError" ? "timeout" : e.message) : String(e);
    throw e instanceof Error && e.name === "AbortError" ? new Error("AI request timed out") : e;
  } finally {
    await db()`
      insert into ai_calls (purpose, model, prompt_tokens, completion_tokens, cost_usd, latency_ms, ok, error, line_id)
      values (${opts.purpose}, ${opts.model}, ${usage.prompt_tokens}, ${usage.completion_tokens}, ${usage.cost_usd},
              ${Date.now() - started}, ${ok}, ${error?.slice(0, 500) ?? null}, ${opts.lineId ?? null})`.catch(() => {});
  }
}

/** Pull the first JSON object out of a model reply (tolerates ``` fences and prose). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in reply");
  return JSON.parse(candidate.slice(start, end + 1));
}
