// Seed reference data: INDB dishes, household portion units, synonyms and generic defaults.
// Usage: npm run db:seed
//
// INDB (Indian Nutrient Databank, github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB-) has no
// licence file, so it is fetched at seed time into data/cache/ (gitignored) and never committed.
// Set INDB_XLSX_PATH to use a copy you already have.
import "./load-env";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { db } from "../src/lib/db";
import { canonicalUnit, normalizeName } from "../src/lib/nutrition/normalize";
import { GENERIC_DEFAULTS, PORTION_UNITS, SYNONYMS } from "../src/lib/nutrition/seed-data";

const INDB_URL =
  "https://raw.githubusercontent.com/lindsayjaacks/Indian-Nutrient-Databank-INDB-/main/INDB.xlsx";

async function ensureIndbFile(): Promise<string> {
  const custom = process.env.INDB_XLSX_PATH;
  if (custom) return custom;
  const dir = path.join(process.cwd(), "data", "cache");
  const file = path.join(dir, "INDB.xlsx");
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  console.log(`downloading INDB.xlsx from ${INDB_URL}`);
  const res = await fetch(INDB_URL);
  if (!res.ok) throw new Error(`INDB download failed: HTTP ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

/** Expand "Radish parantha/paratha (Mooli ka parantha/paratha)" into searchable names. */
export function expandIndbName(raw: string): { name: string; kind: "primary" | "variant" | "hindi" }[] {
  const out: { name: string; kind: "primary" | "variant" | "hindi" }[] = [];
  const bracket = [...raw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  const main = raw.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const push = (s: string, kind: "primary" | "variant" | "hindi") => {
    for (const v of slashVariants(s)) out.push({ name: v, kind: out.length === 0 ? "primary" : kind });
  };
  push(main, "variant");
  for (const b of bracket) push(b, "hindi");
  return out;
}

function slashVariants(s: string): string[] {
  if (!s.includes("/")) return [s];
  const results = new Set<string>();
  // phrase-level alternatives: "Puliyodharai/Puli sadam/Huli anna"
  for (const part of s.split("/")) if (part.trim().split(" ").length > 1 || !s.includes(" ")) results.add(part.trim());
  // word-level alternatives: "Radish parantha/paratha"
  let combos: string[][] = [[]];
  for (const tok of s.split(" ")) {
    const alts = tok.split("/").filter(Boolean);
    combos = combos.flatMap((c) => alts.map((a) => [...c, a])).slice(0, 12);
  }
  for (const c of combos) results.add(c.join(" "));
  return [...results].filter((x) => x.length > 1);
}

const STANDARD_SERVING_UNITS = new Set(["g", "ml", "cup", "tsp", "tbsp", "glass", "katori", "bowl", "plate", "slice", "tea_cup"]);

function servingUnitKey(raw: string | null): string | null {
  if (!raw) return null;
  const u = raw.trim().toLowerCase();
  if (["soup bowl", "curry bowl", "bowl"].includes(u)) return "bowl";
  if (u === "gm") return "g";
  if (u === "tall glass" || u === "juice glass") return "glass";
  const c = canonicalUnit(u);
  if (c && STANDARD_SERVING_UNITS.has(c)) return c;
  return "piece";
}

async function main() {
  const sql = db();
  const file = await ensureIndbFile();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const header = (ws.getRow(1).values as unknown[]).map((v) => (typeof v === "string" ? v : ""));
  const col = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`INDB column missing: ${name}`);
    return i;
  };
  const C = {
    code: col("food_code"), name: col("food_name"), kcal: col("energy_kcal"), carb: col("carb_g"),
    protein: col("protein_g"), fat: col("fat_g"), sugar: col("freesugar_g"), fibre: col("fibre_g"),
    sodium: col("sodium_mg"), unit: col("servings_unit"), sKcal: col("unit_serving_energy_kcal"),
    sCarb: col("unit_serving_carb_g"), primary: col("primarysource"),
  };
  const num = (v: unknown): number | null => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (v && typeof v === "object" && "result" in (v as object)) return num((v as { result: unknown }).result);
    return null;
  };

  // 1. Units and synonyms
  for (const u of PORTION_UNITS) {
    await sql`
      insert into portion_units (unit, label, kind, grams, ml, note)
      values (${u.unit}, ${u.label}, ${u.kind}, ${u.grams ?? null}, ${u.ml ?? null}, ${u.note ?? null})
      on conflict (unit) do update set label = excluded.label, kind = excluded.kind,
        grams = case when portion_units.confirmed then portion_units.grams else excluded.grams end,
        ml = case when portion_units.confirmed then portion_units.ml else excluded.ml end,
        note = excluded.note`;
  }
  for (const [variant, canonical] of Object.entries(SYNONYMS)) {
    await sql`insert into synonyms (variant, canonical) values (${variant}, ${canonical})
              on conflict (variant) do update set canonical = excluded.canonical`;
  }
  console.log(`seeded ${PORTION_UNITS.length} portion units, ${Object.keys(SYNONYMS).length} synonyms`);

  // 2. INDB foods
  let n = 0;
  const byName = new Map<string, string>();
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r).values as unknown[];
    const code = row[C.code];
    const name = row[C.name];
    if (typeof code !== "string" || typeof name !== "string") continue;
    const kcal = num(row[C.kcal]);
    if (kcal == null) continue;
    const sKcal = num(row[C.sKcal]);
    const unitRaw = typeof row[C.unit] === "string" ? (row[C.unit] as string).trim() : null;
    let servingG: number | null = null;
    if (sKcal != null && kcal > 0) servingG = (sKcal / kcal) * 100;
    else {
      const c = num(row[C.carb]), sc = num(row[C.sCarb]);
      if (c && sc) servingG = (sc / c) * 100;
    }
    if (servingG != null && !(servingG > 0 && servingG < 5000)) servingG = null;
    const unitKey = servingUnitKey(unitRaw);
    const cleanName = name.trim();

    const [food] = await sql`
      insert into foods (name, normalized_name, source_type, source_ref, kcal_100g, protein_100g, carbs_100g,
        fat_100g, fiber_100g, sugar_100g, sodium_mg_100g, default_serving_unit, default_serving_g, meta)
      values (${cleanName}, ${normalizeName(cleanName)}, 'database_indb', ${code}, ${kcal},
        ${num(row[C.protein]) ?? 0}, ${num(row[C.carb]) ?? 0}, ${num(row[C.fat]) ?? 0},
        ${num(row[C.fibre])}, ${num(row[C.sugar])}, ${num(row[C.sodium])},
        ${unitKey}, ${servingG},
        ${sql.json({ indb_serving_unit: unitRaw, indb_primary_source: row[C.primary] ?? null })})
      on conflict (source_type, source_ref) do update set name = excluded.name,
        normalized_name = excluded.normalized_name, kcal_100g = excluded.kcal_100g,
        protein_100g = excluded.protein_100g, carbs_100g = excluded.carbs_100g, fat_100g = excluded.fat_100g,
        fiber_100g = excluded.fiber_100g, sugar_100g = excluded.sugar_100g,
        sodium_mg_100g = excluded.sodium_mg_100g, default_serving_unit = excluded.default_serving_unit,
        default_serving_g = excluded.default_serving_g, meta = excluded.meta, updated_at = now()
      returning id`;
    byName.set(cleanName.toLowerCase(), food.id);

    for (const v of expandIndbName(cleanName)) {
      const norm = normalizeName(v.name);
      if (!norm) continue;
      await sql`insert into food_names (food_id, name, normalized, kind)
                values (${food.id}, ${v.name}, ${norm}, ${v.kind}) on conflict (food_id, normalized) do nothing`;
    }
    if (unitKey && servingG) {
      await sql`insert into food_portions (food_id, unit, label, grams, source)
                values (${food.id}, ${unitKey}, ${unitRaw ?? unitKey}, ${servingG}, 'indb')
                on conflict (food_id, unit) do update set grams = excluded.grams, label = excluded.label
                where food_portions.source = 'indb'`;
    }
    n++;
  }
  console.log(`imported ${n} INDB foods`);

  // 3. Generic defaults ("dal" → a specific dal). Rebuilt from scratch each run.
  await sql`delete from food_names where kind = 'generic'`;
  const missing: string[] = [];
  for (const [phrase, candidates] of Object.entries(GENERIC_DEFAULTS)) {
    const hit = candidates.map((c) => byName.get(c.toLowerCase())).find(Boolean);
    if (!hit) {
      missing.push(phrase);
      continue;
    }
    const norm = normalizeName(phrase);
    await sql`delete from food_names where normalized = ${norm} and kind = 'generic'`;
    await sql`insert into food_names (food_id, name, normalized, kind) values (${hit}, ${phrase}, ${norm}, 'generic')
              on conflict (food_id, normalized) do update set kind = 'generic'`;
  }
  if (missing.length) console.log(`generic defaults with no INDB match (FDC/AI will handle): ${missing.join(", ")}`);
  console.log("seed complete");
  await sql.end();
}

if (process.argv[1]?.endsWith("seed.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
