// Portion maths: (quantity, unit, food) → grams. Pure TypeScript, deterministic (case study §7.2 step 6, §8A.3).

import type { Sql } from "../db";
import { normalizeName, type Size } from "../nutrition/normalize";
import { COUNT_WEIGHTS, SIZED_COUNT_WEIGHTS, SIZE_FACTORS } from "../nutrition/seed-data";
import type { FoodRow } from "./lookup";
import { perPieceGrams } from "./lookup";

export type PortionUnit = { unit: string; label: string; kind: string; grams: number | null; ml: number | null; confirmed: boolean };
export type FoodPortion = { unit: string; label: string; grams: number; source: string };

export type PortionContext = {
  units: Map<string, PortionUnit>;
  foodPortions: (foodId: string) => Promise<FoodPortion[]>;
};

export type PortionResult = { grams: number; quantity: number; unit: string | null; how: string; flags: string[] };

const BOWL_UNITS = new Set(["bowl"]);
const DENSITY: Record<string, number> = { ghee: 0.91, oil: 0.92, butter: 0.91, honey: 1.42, sugar: 0.85, "olive oil": 0.91 };

export async function loadPortionContext(sql: Sql): Promise<PortionContext> {
  const rows = await sql`select unit, label, kind, grams, ml, confirmed from portion_units`;
  const units = new Map<string, PortionUnit>(rows.map((r) => [r.unit as string, r as unknown as PortionUnit]));
  const cache = new Map<string, FoodPortion[]>();
  return {
    units,
    foodPortions: async (foodId) => {
      if (!cache.has(foodId)) {
        const p = await sql`select unit, label, grams, source from food_portions where food_id = ${foodId}`;
        cache.set(foodId, p as unknown as FoodPortion[]);
      }
      return cache.get(foodId)!;
    },
  };
}

/** Seeded per-piece weight for a food, by its name or the last word of it ("boiled egg" → egg). */
export function countWeight(names: string[]): number | null {
  for (const n of names) {
    const k = normalizeName(n);
    if (COUNT_WEIGHTS[k]) return COUNT_WEIGHTS[k];
    const last = k.split(" ").slice(-1)[0];
    if (COUNT_WEIGHTS[last]) return COUNT_WEIGHTS[last];
  }
  return null;
}

/** Published per-size piece weight ("large egg" = 50 g), by name or its last word. */
function sizedCountWeight(names: string[], size: Size): { grams: number; ref: string } | null {
  for (const n of names) {
    const k = normalizeName(n);
    const hit = SIZED_COUNT_WEIGHTS[k] ?? SIZED_COUNT_WEIGHTS[k.split(" ").slice(-1)[0]];
    if (hit) return { grams: hit[size], ref: hit.ref };
  }
  return null;
}

/** Units whose amount is already exact, so a size word cannot change it. */
const MEASURED_UNITS = new Set(["g", "kg", "ml", "l"]);

type PortionItem = { name: string; quantity: number | null; unit: string | null; size?: Size | null };

/**
 * Resolve grams for an item. Precedence: stated mass/volume → your confirmed portion for this food →
 * seeded count weight → database portion → seeded household unit → database default serving.
 * A size ("small", "large") then scales the result, shown in `how`; mass and ml amounts are left alone.
 */
export async function resolveGrams(ctx: PortionContext, item: PortionItem, food: FoodRow): Promise<PortionResult> {
  const size = item.size ?? null;
  const { sized, ...r } = await baseGrams(ctx, item, food);
  if (!size || sized || (item.unit && MEASURED_UNITS.has(item.unit))) return r;
  const factor = SIZE_FACTORS[size];
  if (factor === 1) return r;
  return { ...r, grams: r.grams * factor, how: `${r.how} × ${factor} (${size})` };
}

/** `sized` is true when a published per-size weight already accounts for the size. */
async function baseGrams(ctx: PortionContext, item: PortionItem, food: FoodRow): Promise<PortionResult & { sized?: boolean }> {
  const q = item.quantity ?? 1;
  const flags: string[] = [];
  const unit = item.unit;
  const portions = await ctx.foodPortions(food.id);
  const userPortion = (u: string) => portions.find((p) => p.unit === u && p.source === "user");
  const foodPortion = (u: string) => portions.find((p) => p.unit === u);
  const pu = unit ? ctx.units.get(unit) : undefined;
  const names = [item.name, food.name];

  // 1. Mass
  if (pu && pu.kind === "mass" && pu.grams) return { grams: q * pu.grams, quantity: q, unit, how: `${q} × ${pu.grams} g`, flags };

  // 2. Volume (density 1 unless known)
  if (pu && pu.kind === "volume" && pu.ml) {
    const fp = userPortion(unit!);
    if (fp) return { grams: q * fp.grams, quantity: q, unit, how: `${q} × your ${fp.label} (${fp.grams} g)`, flags };
    const d = DENSITY[normalizeName(item.name)] ?? DENSITY[normalizeName(food.name)] ?? 1;
    const ml = q * pu.ml;
    if (!pu.confirmed && ["glass", "tea_cup"].includes(unit!)) flags.push("seeded_portion");
    return { grams: ml * d, quantity: q, unit, how: `${q} × ${pu.ml} ml${d !== 1 ? ` × ${d} g/ml` : ""}`, flags };
  }

  // 3. Household units (katori, bowl, ladle, plate, handful, scoop)
  if (pu && pu.kind === "household") {
    const fp = userPortion(unit!) ?? (unit !== "katori" ? foodPortion(unit!) : undefined);
    if (fp) return { grams: q * fp.grams, quantity: q, unit, how: `${q} × ${fp.label} (${Math.round(fp.grams)} g, ${fp.source === "user" ? "yours" : "database"})`, flags };
    if (pu.grams) {
      if (!pu.confirmed) flags.push("seeded_portion");
      return { grams: q * pu.grams, quantity: q, unit, how: `${q} × ${pu.label} (${pu.grams} g${pu.confirmed ? ", yours" : ", default"})`, flags };
    }
  }

  // 4. Counted items: "2 roti", "3 idli", "1 piece samosa", "2 slices bread"
  if (!unit || unit === "piece" || unit === "slice") {
    const up = userPortion("piece");
    if (up) return { grams: q * up.grams, quantity: q, unit: unit ?? null, how: `${q} × your piece (${up.grams} g)`, flags };
    const sw = item.size ? sizedCountWeight(names, item.size) : null;
    if (sw && (item.quantity != null || unit)) {
      flags.push("seeded_portion");
      return { grams: q * sw.grams, quantity: q, unit: unit ?? null, how: `${q} × ${sw.grams} g each (${item.size}, ${sw.ref})`, flags, sized: true };
    }
    const cw = countWeight(names) ?? perPieceGrams(item.name) ?? perPieceGrams(food.name);
    if (cw && (item.quantity != null || unit)) {
      flags.push("seeded_portion");
      return { grams: q * cw, quantity: q, unit: unit ?? null, how: `${q} × ${cw} g each (default)`, flags };
    }
    const dbPiece = foodPortion("piece");
    if (dbPiece && (item.quantity != null || unit === "piece")) {
      return { grams: q * dbPiece.grams, quantity: q, unit: unit ?? null, how: `${q} × ${dbPiece.label} (${Math.round(dbPiece.grams)} g, database)`, flags };
    }
    if (unit === "slice" && pu?.grams) {
      flags.push("seeded_portion");
      return { grams: q * pu.grams, quantity: q, unit, how: `${q} × slice (${pu.grams} g, default)`, flags };
    }
  }

  // 5. Default serving ("dal", "1 serving biryani")
  const userServing = userPortion("serving");
  if (userServing) return { grams: q * userServing.grams, quantity: q, unit: "serving", how: `${q} × your serving (${userServing.grams} g)`, flags };
  if (item.quantity == null) flags.push("default_serving");
  const dsu = food.default_serving_unit;
  if (dsu && BOWL_UNITS.has(dsu)) {
    // A home serving of dal/sabzi is one katori, not the recipe book's large bowl.
    const k = ctx.units.get("katori");
    if (k?.grams) {
      if (!k.confirmed) flags.push("seeded_portion");
      return { grams: q * k.grams, quantity: q, unit: "katori", how: `${q} × katori (${k.grams} g${k.confirmed ? ", yours" : ", default"})`, flags };
    }
  }
  const sw = item.size ? sizedCountWeight(names, item.size) : null;
  if (sw) {
    flags.push("seeded_portion");
    return { grams: q * sw.grams, quantity: q, unit: null, how: `${q} × ${sw.grams} g each (${item.size}, ${sw.ref})`, flags, sized: true };
  }
  const cw = countWeight(names);
  if (cw) {
    flags.push("seeded_portion");
    return { grams: q * cw, quantity: q, unit: null, how: `${q} × ${cw} g each (default)`, flags };
  }
  if (dsu && food.default_serving_g) {
    const label = dsu === "piece" ? String(food.meta?.indb_serving_unit ?? "piece") : dsu;
    return { grams: q * food.default_serving_g, quantity: q, unit: dsu === "piece" ? null : dsu, how: `${q} × ${label} (${Math.round(food.default_serving_g)} g, database serving)`, flags };
  }
  if (unit && pu?.grams) return { grams: q * pu.grams, quantity: q, unit, how: `${q} × ${pu.label} (${pu.grams} g)`, flags };
  flags.push("seeded_portion");
  return { grams: q * 100, quantity: q, unit: unit ?? null, how: `${q} × 100 g (no portion data)`, flags };
}
