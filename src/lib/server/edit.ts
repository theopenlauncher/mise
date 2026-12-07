import "server-only";
import { db } from "../db";
import { planEditWithAi, type EditPlan } from "../ai/edit-plan";
import { requantifyItem, scaleItem, sumItems } from "../nutrition/math";
import type { ItemSnapshot, LineTotals } from "../nutrition/types";
import { resolveItemText } from "../pipeline/analyze";
import { loadPortionContext, resolveGrams } from "../pipeline/portion";
import type { FoodRow } from "../pipeline/lookup";
import { BadRequestError, getLine } from "./journal";

export type EditProposal = {
  plan: EditPlan;
  before: ItemSnapshot[];
  after: ItemSnapshot[];
  beforeTotals: LineTotals;
  afterTotals: LineTotals;
  deltaKcal: number;
};

/** Apply an edit plan in TypeScript. Deterministic except "add", which runs the normal lookup. */
export async function applyPlan(items: ItemSnapshot[], plan: EditPlan, lineId?: string): Promise<ItemSnapshot[]> {
  const sql = db();
  let next: (ItemSnapshot | null)[] = items.map((i) => ({ ...i }));
  const at = (idx: number | null) => {
    if (idx == null || idx < 0 || idx >= next.length || !next[idx]) throw new BadRequestError(`The plan refers to an item that doesn't exist (#${idx})`);
    return next[idx]!;
  };
  const added: ItemSnapshot[] = [];
  for (const op of plan.ops) {
    switch (op.op) {
      case "scale": {
        if (!op.factor) throw new BadRequestError("scale needs a factor");
        next[op.item_index!] = withFlag(scaleItem(at(op.item_index), op.factor), "edited");
        break;
      }
      case "set_quantity": {
        const it = at(op.item_index);
        if (!op.quantity) throw new BadRequestError("set_quantity needs a quantity");
        if (op.unit && op.unit !== it.unit && it.food_id) {
          // Different unit: recompute grams from the same food with the portion resolver, then scale.
          const [food] = await sql`select * from foods where id = ${it.food_id}`;
          if (food && it.grams) {
            const ctx = await loadPortionContext(sql);
            const p = await resolveGrams(ctx, { name: it.name, quantity: op.quantity, unit: op.unit }, food as unknown as FoodRow);
            next[op.item_index!] = withFlag({ ...scaleItem(it, p.grams / it.grams), quantity: op.quantity, unit: op.unit }, "edited");
            break;
          }
        }
        next[op.item_index!] = withFlag(requantifyItem(it, op.quantity), "edited");
        break;
      }
      case "set_grams": {
        const it = at(op.item_index);
        if (!op.grams || !it.grams) throw new BadRequestError("This item has no weight to scale from");
        next[op.item_index!] = withFlag({ ...scaleItem(it, op.grams / it.grams), grams: op.grams }, "edited");
        break;
      }
      case "remove":
        at(op.item_index);
        next[op.item_index!] = null;
        break;
      case "rename":
        next[op.item_index!] = { ...at(op.item_index), name: (op.text ?? "").trim() || at(op.item_index).name };
        break;
      case "add": {
        if (!op.text) throw new BadRequestError("add needs the food text");
        added.push(...(await resolveItemText(sql, op.text, { lineId })));
        break;
      }
    }
  }
  next = [...next, ...added];
  return next.filter((x): x is ItemSnapshot => x !== null);
}

function withFlag(it: ItemSnapshot, flag: string): ItemSnapshot {
  return { ...it, flags: [...new Set([...it.flags, flag])] };
}

export async function proposeAiEdit(lineId: string, instruction: string): Promise<EditProposal> {
  const line = await getLine(lineId);
  if (line.items.length === 0) throw new BadRequestError("This line has no items yet");
  const plan = await planEditWithAi(instruction, line.items, lineId);
  const after = await applyPlan(line.items, plan, lineId);
  const beforeTotals = sumItems(line.items);
  const afterTotals = sumItems(after);
  return { plan, before: line.items, after, beforeTotals, afterTotals, deltaKcal: afterTotals.kcal - beforeTotals.kcal };
}
