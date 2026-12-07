import "server-only";
import { db } from "../db";
import { lineConfidence, sumItems } from "../nutrition/math";
import { normalizeLine, parseQuantity, splitSegments } from "../nutrition/normalize";
import type { Goals, ItemSnapshot, LineDTO, MealDTO } from "../nutrition/types";
import { analyzeLine } from "../pipeline/analyze";
import { defaultEatenAt, isValidTimeZone } from "../time";

export class NotFoundError extends Error {}
export class BadRequestError extends Error {}

export type Profile = Goals & { timezone: string; units: string };

export async function getProfile(): Promise<Profile> {
  const [p] = await db()`select timezone, units, goal_kcal, goal_protein_g, goal_carbs_g, goal_fat_g from profile where id = 1`;
  if (!p) throw new Error("profile row missing: run npm run db:migrate");
  return p as unknown as Profile;
}

export async function updateProfile(patch: Partial<Profile>): Promise<Profile> {
  const cur = await getProfile();
  const next = { ...cur, ...patch };
  if (!isValidTimeZone(next.timezone)) throw new BadRequestError("Unknown timezone");
  for (const k of ["goal_kcal", "goal_protein_g", "goal_carbs_g", "goal_fat_g"] as const) {
    const v = Number(next[k]);
    if (!Number.isInteger(v) || v < 0 || v > 20000) throw new BadRequestError(`${k} must be a whole number`);
    next[k] = v;
  }
  await db()`update profile set timezone = ${next.timezone}, goal_kcal = ${next.goal_kcal},
    goal_protein_g = ${next.goal_protein_g}, goal_carbs_g = ${next.goal_carbs_g}, goal_fat_g = ${next.goal_fat_g},
    updated_at = now() where id = 1`;
  return next;
}

async function dayId(localDate: string, create: boolean): Promise<string | null> {
  const sql = db();
  const [d] = await sql`select id from journal_days where local_date = ${localDate}`;
  if (d) return d.id as string;
  if (!create) return null;
  const { timezone } = await getProfile();
  const [n] = await sql`insert into journal_days (local_date, timezone) values (${localDate}, ${timezone})
                        on conflict (local_date) do update set local_date = excluded.local_date returning id`;
  return n.id as string;
}

type Row = Record<string, unknown>;

function toItem(i: Row): ItemSnapshot & { id: string } {
  return {
    id: i.id as string,
    name: i.name as string,
    original_text: (i.original_text as string) ?? null,
    quantity: (i.quantity as number) ?? null,
    unit: (i.unit as string) ?? null,
    grams: (i.grams as number) ?? null,
    kcal: i.kcal as number,
    protein_g: i.protein_g as number,
    carbs_g: i.carbs_g as number,
    fat_g: i.fat_g as number,
    fiber_g: (i.fiber_g as number) ?? null,
    sugar_g: (i.sugar_g as number) ?? null,
    sodium_mg: (i.sodium_mg as number) ?? null,
    food_id: (i.food_id as string) ?? null,
    source_type: i.source_type as ItemSnapshot["source_type"],
    source_ref: (i.source_ref as string) ?? null,
    source_urls: (i.source_urls as string[]) ?? [],
    confidence: i.confidence as ItemSnapshot["confidence"],
    explanation: (i.explanation as string) ?? null,
    flags: (i.flags as string[]) ?? [],
  };
}

function toLine(l: Row, items: Row[]): LineDTO {
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
  return {
    id: l.id as string,
    position: l.position as number,
    visible_text: l.visible_text as string,
    kind: l.kind as LineDTO["kind"],
    status: l.status as LineDTO["status"],
    error: (l.error as string) ?? null,
    analysis_version: l.analysis_version as number,
    items_edited: l.items_edited as boolean,
    kcal: (l.kcal as number) ?? null,
    protein_g: (l.protein_g as number) ?? null,
    carbs_g: (l.carbs_g as number) ?? null,
    fat_g: (l.fat_g as number) ?? null,
    fiber_g: (l.fiber_g as number) ?? null,
    confidence: (l.confidence as LineDTO["confidence"]) ?? null,
    path: (l.path as string) ?? null,
    eaten_at: iso(l.eaten_at),
    logged_at: iso(l.logged_at),
    updated_at: iso(l.updated_at),
    items: items.map(toItem),
  };
}

export async function getLine(id: string): Promise<LineDTO> {
  const sql = db();
  const [l] = await sql`select * from journal_lines where id = ${id}`;
  if (!l) throw new NotFoundError("line not found");
  const items = await sql`select * from line_items where line_id = ${id} order by position`;
  return toLine(l, items);
}

export async function listDay(localDate: string): Promise<{ date: string; lines: LineDTO[] }> {
  const sql = db();
  const id = await dayId(localDate, false);
  if (!id) return { date: localDate, lines: [] };
  const lines = await sql`select * from journal_lines where day_id = ${id} and deleted_at is null order by position, created_at`;
  const ids = lines.map((l) => l.id as string);
  const items = ids.length ? await sql`select * from line_items where line_id in ${sql(ids)} order by position` : [];
  const byLine = new Map<string, Row[]>();
  for (const it of items) {
    const k = it.line_id as string;
    if (!byLine.has(k)) byLine.set(k, []);
    byLine.get(k)!.push(it);
  }
  return { date: localDate, lines: lines.map((l) => toLine(l, byLine.get(l.id as string) ?? [])) };
}

export async function createLine(input: { date: string; text: string; position: number }): Promise<LineDTO> {
  const text = input.text.slice(0, 2000);
  const sql = db();
  const id = (await dayId(input.date, true))!;
  const { timezone } = await getProfile();
  const [l] = await sql`
    insert into journal_lines (day_id, position, visible_text, analysis_text, normalized_text, eaten_at)
    values (${id}, ${input.position}, ${text}, ${text}, ${normalizeLine(text)}, ${defaultEatenAt(input.date, timezone)})
    returning *`;
  return toLine(l, []);
}

async function writeItems(tx: typeof db extends () => infer S ? S : never, lineId: string, items: ItemSnapshot[]) {
  await tx`delete from line_items where line_id = ${lineId}`;
  for (const [i, it] of items.entries()) {
    await tx`
      insert into line_items (line_id, position, name, original_text, quantity, unit, grams, kcal, protein_g, carbs_g,
        fat_g, fiber_g, sugar_g, sodium_mg, food_id, source_type, source_ref, source_urls, confidence, explanation, flags)
      values (${lineId}, ${i}, ${it.name}, ${it.original_text}, ${it.quantity}, ${it.unit}, ${it.grams}, ${it.kcal},
        ${it.protein_g}, ${it.carbs_g}, ${it.fat_g}, ${it.fiber_g}, ${it.sugar_g}, ${it.sodium_mg}, ${it.food_id},
        ${it.source_type}, ${it.source_ref}, ${it.source_urls}, ${it.confidence}, ${it.explanation}, ${it.flags})`;
  }
}

/** Run the pipeline for a line. Results are discarded if the text changed meanwhile (analysis_version). */
export async function runAnalysis(lineId: string, opts: { skipRecent?: boolean } = {}): Promise<LineDTO> {
  const sql = db();
  const [l] = await sql`select id, analysis_text, analysis_version from journal_lines where id = ${lineId} and deleted_at is null`;
  if (!l) throw new NotFoundError("line not found");
  const version = l.analysis_version as number;
  await sql`update journal_lines set status = 'pending', error = null where id = ${lineId} and analysis_version = ${version}`;

  let result;
  try {
    result = await analyzeLine(sql, l.analysis_text as string, { lineId, skipRecent: opts.skipRecent });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await sql`update journal_lines set status = 'failed', error = ${msg.slice(0, 500)}, updated_at = now()
              where id = ${lineId} and analysis_version = ${version}`;
    return getLine(lineId);
  }

  const totals = result.items.length ? sumItems(result.items) : null;
  await sql.begin(async (tx) => {
    const updated = await tx`
      update journal_lines set status = ${result.status}, error = ${result.error}, kind = ${result.kind},
        normalized_text = ${result.normalized}, path = ${result.path},
        kcal = ${totals?.kcal ?? null}, protein_g = ${totals?.protein_g ?? null}, carbs_g = ${totals?.carbs_g ?? null},
        fat_g = ${totals?.fat_g ?? null}, fiber_g = ${totals?.fiber_g ?? null},
        confidence = ${lineConfidence(result.items)}, items_edited = false, updated_at = now()
      where id = ${lineId} and analysis_version = ${version} returning id`;
    if (updated.length) await writeItems(tx as never, lineId, result.items);
  });

  // Personal food memory counters (unconfirmed; they never change numbers on their own).
  if (result.status === "done" && result.kind === "food" && result.path !== "saved_meal") {
    await bumpUserFood(result.normalized, result.items, false).catch(() => {});
  }
  return getLine(lineId);
}

export async function updateLine(id: string, patch: { text?: string; position?: number }): Promise<{ line: LineDTO; reanalyze: boolean }> {
  const sql = db();
  const [cur] = await sql`select visible_text from journal_lines where id = ${id} and deleted_at is null`;
  if (!cur) throw new NotFoundError("line not found");
  if (patch.position !== undefined) {
    await sql`update journal_lines set position = ${patch.position}, updated_at = now() where id = ${id}`;
  }
  let reanalyze = false;
  if (patch.text !== undefined && patch.text !== cur.visible_text) {
    const text = patch.text.slice(0, 2000);
    await sql`update journal_lines set visible_text = ${text}, analysis_text = ${text}, normalized_text = ${normalizeLine(text)},
      analysis_version = analysis_version + 1, status = 'pending', error = null, items_edited = false, updated_at = now()
      where id = ${id}`;
    reanalyze = true;
  }
  return { line: await getLine(id), reanalyze };
}

export async function deleteLine(id: string) {
  await db()`update journal_lines set deleted_at = now(), updated_at = now() where id = ${id}`;
}

export async function restoreLine(id: string): Promise<LineDTO> {
  await db()`update journal_lines set deleted_at = null, updated_at = now() where id = ${id}`;
  return getLine(id);
}

/** Replace a line's items (manual edit, accepted AI plan, undo). Always logs a correction. */
export async function replaceItems(
  id: string,
  items: ItemSnapshot[],
  meta: { kind: "manual" | "ai_plan" | "recalculate" | "undo"; instruction?: string | null; scope?: "this_entry" | "always" },
): Promise<LineDTO> {
  const sql = db();
  const before = await getLine(id);
  const totals = sumItems(items);
  await sql.begin(async (tx) => {
    await tx`update journal_lines set status = 'done', error = null, items_edited = true,
      kcal = ${totals.kcal}, protein_g = ${totals.protein_g}, carbs_g = ${totals.carbs_g}, fat_g = ${totals.fat_g},
      fiber_g = ${totals.fiber_g}, confidence = ${lineConfidence(items)}, updated_at = now() where id = ${id}`;
    await writeItems(tx as never, id, items);
    await tx`insert into corrections (line_id, kind, instruction, before, after, scope)
             values (${id}, ${meta.kind}, ${meta.instruction ?? null}, ${tx.json(before.items as never)},
                     ${tx.json(items as never)}, ${meta.scope ?? "this_entry"})`;
  });
  if (meta.scope === "always") await rememberLine(id);
  return getLine(id);
}

// ---------------- personal memory ----------------

function memoryKey(normalized: string): { phrase: string; qty: number } {
  if (splitSegments(normalized).length === 1) {
    const pq = parseQuantity(normalized);
    if (pq.name && !pq.unit && pq.quantity != null) return { phrase: pq.name, qty: pq.quantity };
  }
  return { phrase: normalized, qty: 1 };
}

const stripIds = (items: (ItemSnapshot & { id?: string })[]) => items.map(({ id: _id, ...rest }) => { void _id; return rest; });

async function bumpUserFood(normalized: string, items: ItemSnapshot[], confirmed: boolean) {
  const { phrase, qty } = memoryKey(normalized);
  if (!phrase) return;
  const sql = db();
  // Unconfirmed rows only count; confirmed rows keep their numbers until the owner changes them.
  await sql`
    insert into user_foods (phrase, display_name, default_quantity, items, confirmed, use_count, last_used_at)
    values (${phrase}, ${phrase}, ${qty}, ${sql.json(stripIds(items) as never)}, ${confirmed}, 1, now())
    on conflict (phrase) do update set use_count = user_foods.use_count + 1, last_used_at = now(),
      items = case when user_foods.confirmed and not ${confirmed} then user_foods.items else excluded.items end,
      default_quantity = case when user_foods.confirmed and not ${confirmed} then user_foods.default_quantity else excluded.default_quantity end,
      confirmed = user_foods.confirmed or ${confirmed}, updated_at = now()`;
}

/** "Use this next time": the line's current items become your confirmed version of its phrase. */
export async function rememberLine(id: string): Promise<{ phrase: string }> {
  const line = await getLine(id);
  if (line.kind !== "food" || line.items.length === 0) throw new BadRequestError("Nothing to remember on this line");
  const norm = normalizeLine(line.visible_text);
  await bumpUserFood(norm, line.items, true);
  await db()`update corrections set applied_to_memory = true where line_id = ${id}`;
  return { phrase: memoryKey(norm).phrase };
}

export async function forgetMemory(phrase: string) {
  await db()`delete from user_foods where phrase = ${phrase}`;
}

export async function listMemory() {
  return db()`select id, phrase, display_name, default_quantity, items, confirmed, use_count, last_used_at
              from user_foods where confirmed order by last_used_at desc nulls last limit 200`;
}

// ---------------- saved meals ----------------

export async function listMeals(): Promise<MealDTO[]> {
  const sql = db();
  const meals = await sql`select * from meal_templates order by use_count desc, name`;
  const aliases = await sql`select phrase, target_id from aliases where target_type = 'meal_template'`;
  return meals.map((m) => ({
    id: m.id as string,
    name: m.name as string,
    nickname: (m.nickname as string) ?? null,
    aliases: aliases.filter((a) => a.target_id === m.id).map((a) => a.phrase as string),
    kcal: m.kcal as number,
    items: m.items as ItemSnapshot[],
    use_count: m.use_count as number,
  }));
}

async function setMealAliases(mealId: string, nickname: string | null, aliases: string[]) {
  const sql = db();
  await sql`delete from aliases where target_type = 'meal_template' and target_id = ${mealId}`;
  const phrases = [...new Set([nickname, ...aliases].filter((x): x is string => Boolean(x && x.trim())).map((x) => normalizeLine(x)))];
  for (const p of phrases) {
    const [clash] = await sql`select target_id from aliases where phrase = ${p}`;
    if (clash && clash.target_id !== mealId) throw new BadRequestError(`“${p}” is already used by another saved meal`);
    await sql`insert into aliases (phrase, target_type, target_id) values (${p}, 'meal_template', ${mealId})`;
  }
}

export async function createMealFromLine(lineId: string, name: string, nickname: string | null, aliases: string[] = []): Promise<MealDTO> {
  const line = await getLine(lineId);
  if (line.items.length === 0) throw new BadRequestError("This line has no items to save");
  const clean = name.trim().slice(0, 120);
  if (!clean) throw new BadRequestError("Name is required");
  const sql = db();
  const norm = normalizeLine(clean);
  const [exists] = await sql`select id from meal_templates where normalized = ${norm}`;
  if (exists) throw new BadRequestError("A saved meal with this name already exists");
  const totals = sumItems(line.items);
  const [m] = await sql`insert into meal_templates (name, normalized, nickname, items, kcal)
    values (${clean}, ${norm}, ${nickname?.trim() || null}, ${sql.json(stripIds(line.items) as never)}, ${totals.kcal}) returning id`;
  await setMealAliases(m.id as string, nickname, aliases);
  return (await listMeals()).find((x) => x.id === m.id)!;
}

export async function updateMeal(id: string, patch: { name?: string; nickname?: string | null; aliases?: string[] }): Promise<MealDTO> {
  const sql = db();
  const [m] = await sql`select * from meal_templates where id = ${id}`;
  if (!m) throw new NotFoundError("meal not found");
  const name = patch.name?.trim() || (m.name as string);
  const nickname = patch.nickname === undefined ? (m.nickname as string | null) : patch.nickname?.trim() || null;
  await sql`update meal_templates set name = ${name}, normalized = ${normalizeLine(name)}, nickname = ${nickname}, updated_at = now() where id = ${id}`;
  const current = (await listMeals()).find((x) => x.id === id)!;
  await setMealAliases(id, nickname, patch.aliases ?? current.aliases.filter((a) => a !== normalizeLine(m.nickname ?? "")));
  return (await listMeals()).find((x) => x.id === id)!;
}

export async function deleteMeal(id: string) {
  const sql = db();
  await sql`delete from aliases where target_type = 'meal_template' and target_id = ${id}`;
  await sql`delete from meal_templates where id = ${id}`; // history keeps its snapshots
}

export async function logMeal(mealId: string, date: string, position: number): Promise<LineDTO> {
  const sql = db();
  const [m] = await sql`select * from meal_templates where id = ${mealId}`;
  if (!m) throw new NotFoundError("meal not found");
  const line = await createLine({ date, text: m.name as string, position });
  return runAnalysis(line.id);
}
