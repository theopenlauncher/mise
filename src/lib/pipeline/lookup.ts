// Food lookup, in the Indian-first order of case study §8A.2:
// personal memory → INDB (local) → USDA FDC (plain ingredients) → AI research.

import type { Sql } from "../db";
import { env } from "../env";
import type { Per100g } from "../nutrition/math";
import { per100FromServing } from "../nutrition/math";
import { normalizeName } from "../nutrition/normalize";
import { FDC_INGREDIENTS } from "../nutrition/seed-data";
import type { ResearchResult } from "../ai/research";

export type FoodRow = Per100g & {
  id: string;
  name: string;
  source_type: "database_indb" | "database_fdc" | "ai_estimate_web" | "ai_estimate_model" | "user_custom";
  source_ref: string;
  source_urls: string[];
  default_serving_unit: string | null;
  default_serving_g: number | null;
  meta: Record<string, unknown>;
};

export type FoodMatch = { food: FoodRow; match: "exact" | "generic" | "fuzzy"; score: number; matchedName: string };

const FOOD_COLS = `f.id, f.name, f.source_type, f.source_ref, f.source_urls, f.kcal_100g, f.protein_100g,
  f.carbs_100g, f.fat_100g, f.fiber_100g, f.sugar_100g, f.sodium_mg_100g, f.default_serving_unit,
  f.default_serving_g, f.meta`;

const tokens = (s: string) => s.split(" ").filter(Boolean);

/** Match a normalised name against INDB names (exact, then trigram with token-coverage scoring). */
export async function findIndb(sql: Sql, name: string): Promise<FoodMatch | null> {
  const norm = normalizeName(name);
  if (!norm) return null;
  const exact = await sql.unsafe(
    `select ${FOOD_COLS}, fn.kind, fn.normalized from food_names fn join foods f on f.id = fn.food_id
     where fn.normalized = $1 and f.source_type = 'database_indb'
     order by case fn.kind when 'generic' then 0 when 'primary' then 1 when 'variant' then 2 else 3 end, length(f.name)
     limit 1`,
    [norm],
  );
  if (exact.length) {
    const r = exact[0];
    return { food: r as unknown as FoodRow, match: r.kind === "generic" ? "generic" : "exact", score: 1, matchedName: r.normalized };
  }

  const rows = await sql.unsafe(
    `select ${FOOD_COLS}, fn.kind, fn.normalized, similarity(fn.normalized, $1) as sim
     from food_names fn join foods f on f.id = fn.food_id
     where f.source_type = 'database_indb' and similarity(fn.normalized, $1) > 0.3
     order by sim desc limit 15`,
    [norm],
  );
  const q = new Set(tokens(norm));
  let best: FoodMatch | null = null;
  let bestRank = -Infinity;
  for (const r of rows) {
    const n = tokens(r.normalized as string);
    const covered = [...q].filter((t) => n.includes(t)).length / q.size;
    const extra = n.filter((t) => !q.has(t)).length;
    const sim = Number(r.sim);
    const acceptable = (covered === 1 && sim >= 0.4) || (covered >= 0.66 && sim >= 0.6);
    if (!acceptable) continue;
    // generic names (e.g. "dal") win ties; fewer extra words beats more
    const rank = sim + covered * 0.5 - extra * 0.05 + (r.kind === "generic" ? 0.2 : 0);
    if (rank > bestRank) {
      bestRank = rank;
      best = { food: r as unknown as FoodRow, match: "fuzzy", score: sim, matchedName: r.normalized as string };
    }
  }
  return best;
}

// ---------- USDA FoodData Central (plain ingredients only) ----------

type FdcNutrient = { nutrientId?: number; nutrientNumber?: string; value?: number };
type FdcFood = { fdcId: number; description: string; dataType: string; foodNutrients: FdcNutrient[]; brandOwner?: string };

function fdcValue(f: FdcFood, ids: number[]): number | null {
  for (const id of ids) {
    const n = f.foodNutrients.find((x) => x.nutrientId === id);
    if (n && typeof n.value === "number") return n.value;
  }
  return null;
}

export function isKnownIngredient(name: string): boolean {
  return normalizeName(name) in FDC_INGREDIENTS;
}

export function perPieceGrams(name: string): number | null {
  return FDC_INGREDIENTS[normalizeName(name)]?.perPieceG ?? null;
}

/** Search FDC (SR Legacy + Foundation first, Branded as a fallback) and cache the hit in foods. */
export async function findFdc(sql: Sql, name: string): Promise<FoodMatch | null> {
  const norm = normalizeName(name);
  const hint = FDC_INGREDIENTS[norm];
  const query = hint?.query ?? norm;

  const cached = await sql.unsafe(
    `select ${FOOD_COLS} from foods f where f.source_type = 'database_fdc' and f.meta->>'query' = $1 limit 1`,
    [query],
  );
  if (cached.length) return { food: cached[0] as unknown as FoodRow, match: hint ? "exact" : "fuzzy", score: 1, matchedName: norm };

  const search = async (dataType: string): Promise<FdcFood[]> => {
    const url = new URL("https://api.nal.usda.gov/fdc/v1/foods/search");
    url.searchParams.set("query", query);
    url.searchParams.set("dataType", dataType);
    url.searchParams.set("pageSize", "8");
    const res = await fetch(url, { headers: { "X-Api-Key": env.fdcKey }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`FDC search failed: HTTP ${res.status}`);
    const body = (await res.json()) as { foods?: FdcFood[] };
    return body.foods ?? [];
  };

  let foods = await search("SR Legacy,Foundation");
  const qTok = tokens(normalizeName(query));
  const score = (f: FdcFood) => {
    const d = tokens(normalizeName(f.description));
    const covered = qTok.filter((t) => d.includes(t)).length / Math.max(qTok.length, 1);
    return covered - d.length * 0.01;
  };
  let pick = foods.map((f) => ({ f, s: score(f) })).sort((a, b) => b.s - a.s)[0];
  if (!pick || pick.s < 0.6) {
    foods = await search("Branded");
    pick = foods.map((f) => ({ f, s: score(f) })).sort((a, b) => b.s - a.s)[0];
    if (!pick || pick.s < 0.75) return null;
  }
  const f = pick.f;
  const kcal = fdcValue(f, [1008, 2047, 2048]);
  if (kcal == null) return null;
  const [row] = await sql.unsafe(
    `insert into foods (name, normalized_name, brand, source_type, source_ref, source_urls, kcal_100g, protein_100g,
       carbs_100g, fat_100g, fiber_100g, sugar_100g, sodium_mg_100g, meta)
     values ($1, $2, $3, 'database_fdc', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     on conflict (source_type, source_ref) do update set meta = foods.meta || excluded.meta, updated_at = now()
     returning ${FOOD_COLS.replaceAll("f.", "")}`,
    [
      f.description,
      normalizeName(f.description),
      f.brandOwner ?? null,
      String(f.fdcId),
      [`https://fdc.nal.usda.gov/food-details/${f.fdcId}/nutrients`],
      kcal,
      fdcValue(f, [1003]) ?? 0,
      fdcValue(f, [1005, 1050]) ?? 0,
      fdcValue(f, [1004, 1085]) ?? 0,
      fdcValue(f, [1079]),
      fdcValue(f, [2000, 1063]),
      fdcValue(f, [1093]),
      { query, data_type: f.dataType } as never,
    ],
  );
  return { food: row as unknown as FoodRow, match: hint ? "exact" : "fuzzy", score: pick.s, matchedName: norm };
}

/** Cache an AI research result as a food (per-100 g derived in TS from the per-serving facts). */
export async function saveResearchedFood(sql: Sql, key: string, r: ResearchResult): Promise<FoodRow> {
  const per100 = per100FromServing(
    { kcal: r.kcal, protein_g: r.protein_g, carbs_g: r.carbs_g, fat_g: r.fat_g, fiber_g: r.fiber_g, sugar_g: null, sodium_mg: null },
    r.serving_grams,
  );
  const sourceType = r.verified_urls.length > 0 ? "ai_estimate_web" : "ai_estimate_model";
  const [row] = await sql.unsafe(
    `insert into foods (name, normalized_name, source_type, source_ref, source_urls, kcal_100g, protein_100g, carbs_100g,
       fat_100g, fiber_100g, default_serving_unit, default_serving_g, meta)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'serving', $11, $12)
     on conflict (source_type, source_ref) do update set kcal_100g = excluded.kcal_100g, protein_100g = excluded.protein_100g,
       carbs_100g = excluded.carbs_100g, fat_100g = excluded.fat_100g, fiber_100g = excluded.fiber_100g,
       source_urls = excluded.source_urls, default_serving_g = excluded.default_serving_g, meta = excluded.meta,
       fetched_at = now(), updated_at = now()
     returning ${FOOD_COLS.replaceAll("f.", "")}`,
    [
      r.food_name,
      normalizeName(r.food_name),
      sourceType,
      `${r.provider}:${key}`,
      r.verified_urls,
      per100.kcal_100g,
      per100.protein_100g,
      per100.carbs_100g,
      per100.fat_100g,
      per100.fiber_100g,
      r.serving_grams,
      { provider: r.provider, serving_description: r.serving_description, notes: r.notes, key } as never,
    ],
  );
  await sql`insert into food_portions (food_id, unit, label, grams, source)
            values (${row.id}, 'serving', ${r.serving_description.slice(0, 120)}, ${r.serving_grams}, 'ai')
            on conflict (food_id, unit) do update set grams = excluded.grams, label = excluded.label`;
  return row as unknown as FoodRow;
}

/** Previously researched food for this key (avoid paying twice for the same restaurant dish). */
export async function findResearched(sql: Sql, key: string): Promise<FoodRow | null> {
  const rows = await sql.unsafe(
    `select ${FOOD_COLS} from foods f where f.source_type in ('ai_estimate_web','ai_estimate_model')
     and f.meta->>'key' = $1 order by f.fetched_at desc limit 1`,
    [key],
  );
  return (rows[0] as unknown as FoodRow) ?? null;
}
