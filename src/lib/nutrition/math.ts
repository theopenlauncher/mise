// All nutrition arithmetic lives here, in TypeScript. No model is ever asked to do maths
// (case study §5.3 point 3, §7.2 steps 6–7).

import type { Confidence, ItemSnapshot, LineTotals, Nutrients } from "./types";

export type Per100g = {
  kcal_100g: number;
  protein_100g: number;
  carbs_100g: number;
  fat_100g: number;
  fiber_100g: number | null;
  sugar_100g: number | null;
  sodium_mg_100g: number | null;
};

const r1 = (x: number) => Math.round(x * 10) / 10;
const r0 = (x: number) => Math.round(x);

/** nutrients = per-100 g × grams ÷ 100. Unrounded; round only for display/persistence. */
export function nutrientsForGrams(food: Per100g, grams: number): Nutrients {
  const f = grams / 100;
  return {
    kcal: food.kcal_100g * f,
    protein_g: food.protein_100g * f,
    carbs_g: food.carbs_100g * f,
    fat_g: food.fat_100g * f,
    fiber_g: food.fiber_100g == null ? null : food.fiber_100g * f,
    sugar_g: food.sugar_100g == null ? null : food.sugar_100g * f,
    sodium_mg: food.sodium_mg_100g == null ? null : food.sodium_mg_100g * f,
  };
}

/** Per-100 g profile from a per-serving fact sheet (used for AI research results). */
export function per100FromServing(n: Nutrients, servingGrams: number): Per100g {
  const f = 100 / servingGrams;
  return {
    kcal_100g: n.kcal * f,
    protein_100g: n.protein_g * f,
    carbs_100g: n.carbs_g * f,
    fat_100g: n.fat_g * f,
    fiber_100g: n.fiber_g == null ? null : n.fiber_g * f,
    sugar_100g: n.sugar_g == null ? null : n.sugar_g * f,
    sodium_mg_100g: n.sodium_mg == null ? null : n.sodium_mg * f,
  };
}

export function roundNutrients(n: Nutrients): Nutrients {
  return {
    kcal: r0(n.kcal),
    protein_g: r1(n.protein_g),
    carbs_g: r1(n.carbs_g),
    fat_g: r1(n.fat_g),
    fiber_g: n.fiber_g == null ? null : r1(n.fiber_g),
    sugar_g: n.sugar_g == null ? null : r1(n.sugar_g),
    sodium_mg: n.sodium_mg == null ? null : r0(n.sodium_mg),
  };
}

/** Scale an item exactly by a factor: "half the rice" is exactly half. */
export function scaleItem(item: ItemSnapshot, factor: number): ItemSnapshot {
  if (!(factor > 0) || !Number.isFinite(factor)) throw new Error("scale factor must be > 0");
  const n = roundNutrients({
    kcal: item.kcal * factor,
    protein_g: item.protein_g * factor,
    carbs_g: item.carbs_g * factor,
    fat_g: item.fat_g * factor,
    fiber_g: item.fiber_g == null ? null : item.fiber_g * factor,
    sugar_g: item.sugar_g == null ? null : item.sugar_g * factor,
    sodium_mg: item.sodium_mg == null ? null : item.sodium_mg * factor,
  });
  return {
    ...item,
    ...n,
    quantity: item.quantity == null ? null : r1(item.quantity * factor * 100) / 100,
    grams: item.grams == null ? null : r1(item.grams * factor),
  };
}

/** Set a new quantity by proportional scaling from the old quantity. */
export function requantifyItem(item: ItemSnapshot, newQuantity: number): ItemSnapshot {
  const old = item.quantity ?? 1;
  if (!(old > 0)) throw new Error("item has no positive quantity to scale from");
  return { ...scaleItem(item, newQuantity / old), quantity: newQuantity };
}

export function sumItems(items: Pick<ItemSnapshot, keyof Nutrients>[]): LineTotals {
  let fiberSeen = false;
  const t = items.reduce(
    (acc, it) => {
      acc.kcal += it.kcal;
      acc.protein_g += it.protein_g;
      acc.carbs_g += it.carbs_g;
      acc.fat_g += it.fat_g;
      if (it.fiber_g != null) {
        fiberSeen = true;
        acc.fiber_g += it.fiber_g;
      }
      return acc;
    },
    { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0 },
  );
  return {
    kcal: r0(t.kcal),
    protein_g: r1(t.protein_g),
    carbs_g: r1(t.carbs_g),
    fat_g: r1(t.fat_g),
    fiber_g: fiberSeen ? r1(t.fiber_g) : null,
  };
}

/** Lowest confidence wins for a line. */
export function lineConfidence(items: { confidence: Confidence }[]): Confidence | null {
  if (items.length === 0) return null;
  if (items.some((i) => i.confidence === "low")) return "low";
  if (items.some((i) => i.confidence === "medium")) return "medium";
  return "high";
}

export function downgrade(c: Confidence): Confidence {
  return c === "high" ? "medium" : "low";
}

/** Energy implied by macros (Atwater 4/4/9). */
export function atwaterKcal(n: Pick<Nutrients, "protein_g" | "carbs_g" | "fat_g">): number {
  return n.protein_g * 4 + n.carbs_g * 4 + n.fat_g * 9;
}

/**
 * Plausibility checks (case study §7.2 step 7). Returns flags; never silently accepts.
 * - macro energy within ±20 % of stated kcal (skipped for tiny amounts)
 * - energy density ≤ 9.2 kcal/g (pure fat is ~9)
 * - portion weight within 1 g – 2.5 kg
 */
export function validateItem(n: Nutrients, grams: number | null): string[] {
  const flags: string[] = [];
  if (n.kcal < 0 || n.protein_g < 0 || n.carbs_g < 0 || n.fat_g < 0) flags.push("negative_value");
  const macroKcal = atwaterKcal(n);
  if (n.kcal >= 40) {
    const diff = Math.abs(macroKcal - n.kcal) / n.kcal;
    if (diff > 0.2) flags.push("macro_energy_mismatch");
  }
  if (grams != null && grams > 0) {
    if (n.kcal / grams > 9.2) flags.push("energy_density_too_high");
    if (grams > 2500) flags.push("portion_unusually_large");
    if (grams < 1) flags.push("portion_unusually_small");
  }
  if (n.kcal > 2500) flags.push("item_kcal_unusually_high");
  return flags;
}

export const FLAG_LABELS: Record<string, string> = {
  negative_value: "A nutrient value was negative",
  macro_energy_mismatch: "Calories don't match protein/carbs/fat (±20 %)",
  energy_density_too_high: "More than 9 kcal per gram is not physically plausible",
  portion_unusually_large: "Portion is over 2.5 kg",
  portion_unusually_small: "Portion is under 1 g",
  item_kcal_unusually_high: "Over 2,500 kcal for one item",
  seeded_portion: "Portion weight is a seeded default, not yet confirmed by you",
  generic_match: "Matched a generic version of this dish",
  fuzzy_match: "Name matched approximately",
  default_serving: "No amount given, so one standard serving was assumed",
  vague: "The description was vague",
};
FLAG_LABELS.indb_reweighted =
  "INDB weighs recipes with their cooking water, so its per-serving energy was kept and spread over a realistic serving weight";
FLAG_LABELS.indb_frying_oil =
  "INDB recipe is very high in fat (it may count all the frying oil); the real value is often lower";
