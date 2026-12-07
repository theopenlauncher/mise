import { db } from "@/lib/db";
import { usageToday } from "@/lib/ai/openrouter";
import { owner } from "@/lib/server/http";

export const GET = owner(async () => ({
  today: await usageToday(),
  recent: await db()`select purpose, model, prompt_tokens, completion_tokens, cost_usd, latency_ms, ok, error, created_at
                     from ai_calls order by created_at desc limit 20`,
}));
