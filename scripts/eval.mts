// Fixture-based eval for the line pipeline (case study §9).
//
//   npm run eval                 # uses OpenRouter if OPENROUTER_API_KEY is set
//   npm run eval -- --offline    # no network: skips FDC and any case that needs AI
//
// Scoring is deterministic: a case passes when Mise's total kcal is within the
// case's tolerance of the reference and, when the case sets expect_items, the line
// was split into that many items ("1 medium banana" is one item, "dal chawal" two). It also reports mean absolute % error,
// whether every item has a valid snapshot, which path answered, and AI calls.
// Runs against DATABASE_URL (needs `npm run db:setup` first). Writes nothing
// except ai_calls rows when AI is used.

import "./load-env";
import { readFileSync } from "node:fs";
import { analyzeLine } from "../src/lib/pipeline/analyze";
import { aiConfigured } from "../src/lib/ai/openrouter";
import { db } from "../src/lib/db";

type Case = { line: string; expect_kcal: number; tolerance: number; ref: string; needs_ai?: boolean; expect_items?: number };

const offline = process.argv.includes("--offline");
const fixtures = JSON.parse(readFileSync(new URL("../evals/fixtures.json", import.meta.url), "utf8")) as { cases: Case[] };
const ai = !offline && aiConfigured();
const sql = db();

function validItem(it: Record<string, unknown>): boolean {
  const nums = ["grams", "kcal", "protein_g", "carbs_g", "fat_g"];
  return typeof it.name === "string" && nums.every((k) => typeof it[k] === "number" && Number.isFinite(it[k] as number) && (it[k] as number) >= 0);
}

const rows: string[] = [];
let passed = 0, scored = 0, skipped = 0, schemaOk = 0, aiCalls = 0, detPassed = 0, detScored = 0;
const errors: number[] = [];

for (const c of fixtures.cases) {
  if (c.needs_ai && !ai) {
    skipped++;
    rows.push(`SKIP  ${c.line.padEnd(30)} needs AI${offline ? " (offline)" : " (no OPENROUTER_API_KEY)"}`);
    continue;
  }
  const r = await analyzeLine(sql, c.line, { skipRecent: true, offline });
  aiCalls += r.aiCalls;
  scored++;
  if (!c.needs_ai) detScored++;
  const kcal = r.items.reduce((s, it) => s + (it.kcal ?? 0), 0);
  const ok = r.status === "done" && r.items.length > 0;
  if (ok && r.items.every((it) => validItem(it as unknown as Record<string, unknown>))) schemaOk++;
  if (!ok) {
    errors.push(1);
    rows.push(`FAIL  ${c.line.padEnd(30)} status=${r.status} ${r.error ?? ""}`.trimEnd());
    continue;
  }
  const err = Math.abs(kcal - c.expect_kcal) / c.expect_kcal;
  errors.push(err);
  const splitOk = c.expect_items == null || r.items.length === c.expect_items;
  const pass = err <= c.tolerance && splitOk;
  if (pass) passed++;
  if (pass && !c.needs_ai) detPassed++;
  const names = r.items.map((i) => `${i.name} ${Math.round(i.grams ?? 0)}g`).join(" + ");
  rows.push(
    `${pass ? "PASS" : splitOk ? "MISS" : "SPLIT"}  ${c.line.padEnd(30)} ${String(Math.round(kcal)).padStart(5)} vs ${String(c.expect_kcal).padStart(4)} ` +
      `(${(err * 100).toFixed(0).padStart(3)}% / ±${Math.round(c.tolerance * 100)}%)  [${r.path}] ${names}`,
  );
}

console.log(rows.join("\n"));
const mape = errors.length ? (errors.reduce((a, b) => a + b, 0) / errors.length) * 100 : 0;
console.log(
  `\n${passed}/${scored} within tolerance · ${skipped} skipped · mean abs error ${mape.toFixed(1)}% · ` +
    `valid snapshots ${schemaOk}/${scored} · AI calls ${aiCalls}${ai ? "" : " (AI off)"} · ` +
    `cases without needs_ai: ${detPassed}/${detScored}`,
);
await sql.end();
