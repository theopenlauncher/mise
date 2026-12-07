// Server-side configuration. Never import this from a client component.

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

export const env = {
  get databaseUrl() {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set (see .env.example)");
    return url;
  },
  get ownerEmail() {
    return (process.env.OWNER_EMAIL ?? "").trim().toLowerCase();
  },
  get openRouterKey() {
    return process.env.OPENROUTER_API_KEY ?? "";
  },
  get parseModel() {
    return process.env.MISE_PARSE_MODEL || "google/gemini-2.5-flash-lite";
  },
  get researchModel() {
    return process.env.MISE_RESEARCH_MODEL || "perplexity/sonar";
  },
  get fdcKey() {
    return process.env.FDC_API_KEY || "DEMO_KEY";
  },
  get dailyAiCallCap() {
    return num("DAILY_AI_CALL_CAP", 150);
  },
  get dailyAiCostCapUsd() {
    return num("DAILY_AI_COST_CAP_USD", 0.5);
  },
  get appUrl() {
    return process.env.APP_URL || "http://localhost:3000";
  },
  get isProd() {
    return process.env.NODE_ENV === "production";
  },
};
