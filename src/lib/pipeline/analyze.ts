// Line analysis pipeline, deterministic first (case study §4.4, §7.2, §8A.2):
//   normalise → memory short-circuit (saved meal / alias / your food / identical recent line)
//   → exact whole-segment lookups (split only on explicit separators: , + ; & and with)
//   → otherwise Gemini decides whether the line is one thing or several, with quantity/unit/size each
//   → per item: your memory → INDB → USDA FDC (plain ingredients) → Sonar research
//   → TypeScript portion maths, totals and validation.
// Code never guesses that two words are two foods: "1 medium banana" is one banana, "dal makhani" one dish.

import type { Sql } from "../db";
import { parseLineWithAi, type ParsedItem } from "../ai/parse";
import { aiConfigured, AiCapError, AiUnavailableError } from "../ai/openrouter";
import { defaultResearcher, type NutritionResearcher } from "../ai/research";
import { downgrade, nutrientsForGrams, roundNutrients, validateItem } from "../nutrition/math";
import { canonicalUnit, extractSize, isHeading, isSizeWord, normalizeLine, normalizeName, parseQuantity, splitSegments, type Size } from "../nutrition/normalize";
import type { Confidence, ItemSnapshot, SourceType } from "../nutrition/types";
import { findFdc, findIndb, findResearched, isKnownIngredient, saveResearchedFood, type FoodMatch, type FoodRow } from "./lookup";
import { loadPortionContext, resolveGrams, type PortionContext } from "./portion";
import { SIZE_FACTORS } from "../nutrition/seed-data";

export type AnalysisResult = {
  kind: "food" | "heading" | "note";
  status: "done" | "failed";
  items: ItemSnapshot[];
  path: "heading" | "non_food" | "saved_meal" | "user_memory" | "recent_line" | "deterministic" | "ai_parse" | null;
  error: string | null;
  normalized: string;
  aiCalls: number;
};

export type AnalyzeOptions = {
  lineId?: string | null;
  researcher?: NutritionResearcher;
  /** Skip the identical-recent-line short-circuit (used by "Recalculate"). */
  skipRecent?: boolean;
  /** Skip the FDC network lookup (offline evals). */
  offline?: boolean;
};

type ItemRequest = {
  text: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  size?: Size | null;
  kind?: ParsedItem["kind"];
  brand?: string | null;
  restaurant?: string | null;
  preparation?: string | null;
  vague?: boolean;
};

let synonymCache: { at: number; map: Record<string, string> } | null = null;
async function loadSynonyms(sql: Sql): Promise<Record<string, string>> {
  if (synonymCache && Date.now() - synonymCache.at < 60_000) return synonymCache.map;
  const rows = await sql`select variant, canonical from synonyms`;
  const map = Object.fromEntries(rows.map((r) => [r.variant as string, r.canonical as string]));
  synonymCache = { at: Date.now(), map };
  return map;
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/** "1 medium banana" → banana × 1, size medium; "1 large katori dal" → dal × 1 katori, size large. */
function parseSegment(text: string): ItemRequest {
  const q = parseQuantity(text);
  const { size, name: sized } = extractSize(q.name);
  let name = sized;
  let unit = q.unit;
  if (size && !unit) {
    const [first, ...rest] = name.split(" ");
    const u = rest.length ? canonicalUnit(first) : null;
    if (u) {
      unit = u;
      name = rest.join(" ").replace(/^of\s+/, "");
    }
  }
  // A lone size word ("medium") is a modifier with no food: leave it unmatched, never a lookup.
  if (isSizeWord(name)) name = "";
  return { text, name, quantity: q.quantity, unit, size };
}

// ---------------- memory ----------------

type StoredItem = ItemSnapshot;

function scaleSnapshot(items: StoredItem[], factor: number, override: { source_type: SourceType; source_ref: string; explanation: string }): ItemSnapshot[] {
  return items.map((it) => {
    const n = roundNutrients({
      kcal: it.kcal * factor,
      protein_g: it.protein_g * factor,
      carbs_g: it.carbs_g * factor,
      fat_g: it.fat_g * factor,
      fiber_g: it.fiber_g == null ? null : it.fiber_g * factor,
      sugar_g: it.sugar_g == null ? null : it.sugar_g * factor,
      sodium_mg: it.sodium_mg == null ? null : it.sodium_mg * factor,
    });
    return {
      ...it,
      ...n,
      quantity: it.quantity == null ? null : r1(it.quantity * factor * 100) / 100,
      grams: it.grams == null ? null : r1(it.grams * factor),
      source_type: override.source_type,
      source_ref: override.source_ref,
      confidence: "high" as Confidence,
      explanation: `${override.explanation}${factor !== 1 ? ` × ${r1(factor)}` : ""}. Originally: ${it.explanation ?? it.source_type}`,
      flags: it.flags.filter((f) => f !== "seeded_portion" && f !== "default_serving"),
    };
  });
}

async function memoryShortCircuit(sql: Sql, norm: string): Promise<{ items: ItemSnapshot[]; path: AnalysisResult["path"] } | null> {
  const single = splitSegments(norm).length === 1;
  const pq = parseQuantity(norm);
  const candidates: { phrase: string; qty: number | null }[] = [{ phrase: norm, qty: null }];
  if (single && pq.quantity != null && !pq.unit && pq.name && pq.name !== norm) candidates.push({ phrase: pq.name, qty: pq.quantity });

  for (const c of candidates) {
    const [alias] = await sql`select target_type, target_id from aliases where phrase = ${c.phrase}`;
    const [meal] = alias?.target_type === "meal_template"
      ? await sql`select id, name, items from meal_templates where id = ${alias.target_id}`
      : await sql`select id, name, items from meal_templates where normalized = ${c.phrase}`;
    if (meal) {
      await sql`update meal_templates set use_count = use_count + 1, last_used_at = now() where id = ${meal.id}`;
      return {
        path: "saved_meal",
        items: scaleSnapshot(meal.items as StoredItem[], c.qty ?? 1, { source_type: "saved_meal", source_ref: meal.id, explanation: `Saved meal “${meal.name}”` }),
      };
    }
    const [uf] = alias?.target_type === "user_food"
      ? await sql`select id, display_name, items, default_quantity from user_foods where id = ${alias.target_id}`
      : await sql`select id, display_name, items, default_quantity from user_foods where phrase = ${c.phrase} and confirmed`;
    if (uf) {
      await sql`update user_foods set use_count = use_count + 1, last_used_at = now() where id = ${uf.id}`;
      const factor = c.qty != null ? c.qty / (uf.default_quantity as number) : 1;
      return {
        path: "user_memory",
        items: scaleSnapshot(uf.items as StoredItem[], factor, { source_type: "user_memory", source_ref: uf.id, explanation: `Your saved version of “${uf.display_name}”` }),
      };
    }
  }
  return null;
}

async function recentIdenticalLine(sql: Sql, norm: string, excludeLineId?: string | null): Promise<ItemSnapshot[] | null> {
  const [line] = await sql`
    select l.id from journal_lines l
    where l.normalized_text = ${norm} and l.status = 'done' and l.kind = 'food' and l.deleted_at is null
      and l.logged_at > now() - interval '120 days' and l.id <> ${excludeLineId ?? "00000000-0000-0000-0000-000000000000"}
      and exists (select 1 from line_items i where i.line_id = l.id)
    order by l.updated_at desc limit 1`;
  if (!line) return null;
  const items = await sql`select * from line_items where line_id = ${line.id} order by position`;
  return items.map((i) => ({
    name: i.name, original_text: i.original_text, quantity: i.quantity, unit: i.unit, grams: i.grams,
    kcal: i.kcal, protein_g: i.protein_g, carbs_g: i.carbs_g, fat_g: i.fat_g, fiber_g: i.fiber_g,
    sugar_g: i.sugar_g, sodium_mg: i.sodium_mg, food_id: i.food_id, source_type: i.source_type,
    source_ref: i.source_ref, source_urls: i.source_urls ?? [], confidence: i.confidence,
    explanation: i.explanation, flags: i.flags ?? [],
  })) as ItemSnapshot[];
}

/** Item-level personal memory ("roti" = your 35 g phulka). */
async function itemMemory(sql: Sql, name: string) {
  const [uf] = await sql`select id, display_name, items, default_quantity from user_foods
                         where phrase = ${normalizeName(name)} and confirmed and jsonb_array_length(items) = 1`;
  return uf ?? null;
}

// ---------------- per-item resolution ----------------

const MASS_VOLUME = new Set(["g", "kg", "ml", "l"]);

function confidenceFor(source: SourceType, match: FoodMatch["match"] | "memory"): Confidence {
  if (source === "user_memory") return "high";
  if (source === "ai_estimate_web" || source === "ai_estimate_model") return "low";
  return match === "fuzzy" ? "medium" : "high";
}

function sourceLabel(f: FoodRow): string {
  if (f.source_type === "database_indb") return `INDB ${f.source_ref} “${f.name}”`;
  if (f.source_type === "database_fdc") return `USDA FDC #${f.source_ref} “${f.name}”`;
  if (f.source_type === "ai_estimate_web") return `AI web research “${f.name}”`;
  return `AI estimate “${f.name}”`;
}

async function buildItem(
  ctx: PortionContext,
  req: ItemRequest,
  food: FoodRow,
  match: FoodMatch["match"],
): Promise<ItemSnapshot> {
  const portion = await resolveGrams(ctx, req, food);
  const n = roundNutrients(nutrientsForGrams(food, portion.grams));
  const flags = [...portion.flags];
  if (match === "fuzzy") flags.push("fuzzy_match");
  if (match === "generic") flags.push("generic_match");
  if (req.vague) flags.push("vague");
  if (food.source_type === "database_indb" && food.fat_100g > 30) flags.push("indb_frying_oil");
  if (food.source_type === "database_indb" && food.meta?.indb_reweight) flags.push("indb_reweighted");
  flags.push(...validateItem(n, portion.grams));
  let confidence = confidenceFor(food.source_type as SourceType, match);
  // Confidence comes from provenance plus validation, never from a model's self-report.
  const soft = new Set(["seeded_portion", "default_serving", "generic_match", "indb_frying_oil", "indb_reweighted"]);
  if (flags.some((f) => !soft.has(f) && f !== "fuzzy_match")) confidence = "low";
  else if (flags.some((f) => soft.has(f))) confidence = downgrade(confidence);
  return {
    ...n,
    name: displayName(req.name, food),
    original_text: req.text,
    quantity: portion.quantity,
    unit: portion.unit,
    grams: r1(portion.grams),
    food_id: food.id,
    source_type: food.source_type as SourceType,
    source_ref: food.source_ref,
    source_urls: food.source_urls ?? [],
    confidence,
    explanation: `${sourceLabel(food)} · ${portion.how} = ${Math.round(portion.grams)} g · ${r1(food.kcal_100g)} kcal/100 g`,
    flags: [...new Set(flags)],
  };
}

function displayName(requested: string, food: FoodRow): string {
  const r = requested.trim();
  if (r.length >= 2) return r.charAt(0).toUpperCase() + r.slice(1);
  return food.name;
}

async function resolveFromMemory(ctx: PortionContext, req: ItemRequest, uf: { id: string; display_name: string; items: StoredItem[]; default_quantity: number }): Promise<ItemSnapshot | null> {
  const snap = uf.items[0];
  if (!snap.grams || snap.grams <= 0) return null;
  const per100 = {
    kcal_100g: (snap.kcal / snap.grams) * 100,
    protein_100g: (snap.protein_g / snap.grams) * 100,
    carbs_100g: (snap.carbs_g / snap.grams) * 100,
    fat_100g: (snap.fat_g / snap.grams) * 100,
    fiber_100g: snap.fiber_g == null ? null : (snap.fiber_g / snap.grams) * 100,
    sugar_100g: snap.sugar_g == null ? null : (snap.sugar_g / snap.grams) * 100,
    sodium_mg_100g: snap.sodium_mg == null ? null : (snap.sodium_mg / snap.grams) * 100,
  };
  let grams: number;
  let how: string;
  if (req.unit && MASS_VOLUME.has(req.unit)) {
    const pu = ctx.units.get(req.unit)!;
    grams = (req.quantity ?? 1) * (pu.grams ?? pu.ml ?? 1);
    how = `${req.quantity ?? 1} ${req.unit}`;
  } else {
    const perUnit = snap.grams / uf.default_quantity;
    const q = req.quantity ?? uf.default_quantity;
    grams = q * perUnit;
    how = `${q} × your portion (${r1(perUnit)} g)`;
    const f = req.size ? SIZE_FACTORS[req.size] : 1;
    if (f !== 1) {
      grams *= f;
      how += ` × ${f} (${req.size})`;
    }
  }
  const n = roundNutrients(nutrientsForGrams(per100, grams));
  return {
    ...n,
    name: snap.name,
    original_text: req.text,
    quantity: req.quantity ?? uf.default_quantity,
    unit: req.unit ?? snap.unit,
    grams: r1(grams),
    food_id: snap.food_id,
    source_type: "user_memory",
    source_ref: uf.id,
    source_urls: snap.source_urls ?? [],
    confidence: "high",
    explanation: `Your saved version of “${uf.display_name}” · ${how} = ${Math.round(grams)} g`,
    flags: validateItem(n, grams),
  };
}

type Resolver = {
  sql: Sql;
  ctx: PortionContext;
  opts: AnalyzeOptions;
  aiCalls: number;
};

/** Deterministic resolution only (no AI): memory → INDB exact/generic → known plain ingredient (FDC). */
async function resolveDeterministic(r: Resolver, req: ItemRequest): Promise<ItemSnapshot | null> {
  const mem = await itemMemory(r.sql, req.name);
  if (mem) {
    const it = await resolveFromMemory(r.ctx, req, mem as never);
    if (it) return it;
  }
  if (isKnownIngredient(req.name) && !r.opts.offline) {
    const fdc = await findFdc(r.sql, req.name).catch(() => null);
    if (fdc) return buildItem(r.ctx, req, fdc.food, fdc.match);
  }
  const indb = await findIndb(r.sql, req.name);
  if (indb && indb.match !== "fuzzy") return buildItem(r.ctx, req, indb.food, indb.match);
  return null;
}

/** Full resolution for one item, including fuzzy matches and AI research. */
async function resolveFull(r: Resolver, req: ItemRequest, allowResearch: boolean): Promise<ItemSnapshot | null> {
  const det = await resolveDeterministic(r, req);
  if (det) return det;

  const isIngredient = req.kind === "ingredient";
  const isOutside = req.kind === "restaurant" || req.kind === "packaged" || Boolean(req.restaurant) || Boolean(req.brand);

  if (!isOutside) {
    if (isIngredient && !r.opts.offline) {
      const fdc = await findFdc(r.sql, req.name).catch(() => null);
      if (fdc) return buildItem(r.ctx, req, fdc.food, fdc.match);
    }
    const indb = await findIndb(r.sql, req.name);
    if (indb) return buildItem(r.ctx, req, indb.food, indb.match);
    if (!isIngredient && !r.opts.offline) {
      const fdc = await findFdc(r.sql, req.name).catch(() => null);
      if (fdc && fdc.score >= 0.9) return buildItem(r.ctx, req, fdc.food, "fuzzy");
    }
  }

  if (!allowResearch) return null;
  const key = normalizeName([req.restaurant, req.brand, req.name, req.preparation].filter(Boolean).join(" "));
  let food = await findResearched(r.sql, key);
  if (!food) {
    const researcher = r.opts.researcher ?? defaultResearcher();
    r.aiCalls++;
    const res = await researcher.research(
      { name: req.name, brand: req.brand, restaurant: req.restaurant, preparation: req.preparation, original_text: req.text },
      r.opts.lineId,
    );
    if (!res) return null;
    food = await saveResearchedFood(r.sql, key, res);
  }
  return buildItem(r.ctx, { ...req, unit: req.unit ?? (req.quantity == null ? "serving" : null) }, food, "exact");
}

// ---------------- entry point ----------------

export async function analyzeLine(sql: Sql, text: string, opts: AnalyzeOptions = {}): Promise<AnalysisResult> {
  const syn = await loadSynonyms(sql);
  const norm = normalizeLine(text, syn);
  const base = { normalized: norm, aiCalls: 0 };

  if (isHeading(text)) return { ...base, kind: "heading", status: "done", items: [], path: "heading", error: null };
  if (!norm) return { ...base, kind: "note", status: "done", items: [], path: "non_food", error: null };

  // 1. Memory short-circuit: no AI.
  const mem = await memoryShortCircuit(sql, norm);
  if (mem) return { ...base, kind: "food", status: "done", items: mem.items, path: mem.path, error: null };
  if (!opts.skipRecent) {
    const recent = await recentIdenticalLine(sql, norm, opts.lineId);
    if (recent) return { ...base, kind: "food", status: "done", items: recent, path: "recent_line", error: null };
  }

  const r: Resolver = { sql, ctx: await loadPortionContext(sql), opts, aiCalls: 0 };

  // 2. Exact whole-segment lookups: no AI. Segments come only from explicit separators; each one must
  //    match as a whole ("2 roti", "1 medium banana", "dal makhani"). No guessing at word boundaries.
  const segments = splitSegments(norm).map(parseSegment);
  const detItems: (ItemSnapshot | null)[] = [];
  for (const s of segments) detItems.push(s.name ? await resolveDeterministic(r, s) : null);
  if (segments.length > 0 && detItems.every(Boolean)) {
    return { ...base, kind: "food", status: "done", items: detItems as ItemSnapshot[], path: "deterministic", error: null, aiCalls: 0 };
  }

  // 3. Gemini decides what the line is (one dish or several foods, with quantity/unit/size each),
  //    then each item goes through memory → INDB → FDC → research.
  if (aiConfigured()) {
    try {
      r.aiCalls++;
      const parsed = await parseLineWithAi(text, { lineId: opts.lineId });
      if (parsed.intent === "non_food" || parsed.items.length === 0) {
        return { ...base, aiCalls: r.aiCalls, kind: "note", status: "done", items: [], path: "non_food", error: null };
      }
      const items: ItemSnapshot[] = [];
      const missing: string[] = [];
      for (const p of parsed.items) {
        const asWritten = parseSegment(normalizeLine(p.text, syn));
        const req: ItemRequest = {
          text: p.text,
          name: extractSize(normalizeName(p.canonical_name, syn)).name || asWritten.name,
          quantity: p.quantity,
          unit: p.unit,
          size: p.size ?? asWritten.size,
          kind: p.kind,
          brand: p.brand,
          restaurant: p.restaurant,
          preparation: p.preparation,
          vague: p.is_vague,
        };
        if (isSizeWord(req.name)) req.name = "";
        let it = req.name ? await resolveFull(r, req, true) : null;
        // The canonical English name may miss an INDB Hindi name; try the words as written.
        if (!it && asWritten.name && asWritten.name !== req.name) it = await resolveFull(r, { ...req, name: asWritten.name }, false);
        if (it) items.push(it);
        else missing.push(p.text);
      }
      if (missing.length) {
        return { ...base, aiCalls: r.aiCalls, kind: "food", status: "failed", items, path: "ai_parse", error: `Couldn't find nutrition for: ${missing.join(", ")}` };
      }
      return { ...base, aiCalls: r.aiCalls, kind: "food", status: "done", items, path: "ai_parse", error: null };
    } catch (e) {
      const msg = e instanceof AiCapError ? e.message : e instanceof Error ? e.message : String(e);
      return { ...base, aiCalls: r.aiCalls, kind: "food", status: "failed", items: [], path: "ai_parse", error: msg };
    }
  }

  // 4. No AI configured: each explicit segment is one item (never split further), fuzzy database
  //    matching only. Anything unmatched fails so the line shows Retry.
  const items: ItemSnapshot[] = [];
  const missing: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const it = detItems[i] ?? (s.name ? await resolveFull(r, s, false) : null);
    if (it) items.push(it);
    else missing.push(s.text);
  }
  if (missing.length) {
    return {
      ...base, kind: "food", status: "failed", items, path: "deterministic",
      error: `${new AiUnavailableError().message}. No database match for: ${missing.join(", ")}`,
    };
  }
  return { ...base, kind: "food", status: "done", items, path: "deterministic", error: null };
}

export async function resolveItemText(sql: Sql, text: string, opts: AnalyzeOptions = {}): Promise<ItemSnapshot[]> {
  const res = await analyzeLine(sql, text, { ...opts, skipRecent: true });
  if (res.status !== "done" || res.items.length === 0) throw new Error(res.error ?? `Couldn't find nutrition for “${text}”`);
  return res.items;
}
