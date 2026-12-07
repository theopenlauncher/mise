// "Edit with AI": instruction → structured edit plan. TypeScript applies the plan (case study §7.3),
// so "half the rice" is exactly half every time.

import { z } from "zod";
import { env } from "../env";
import { UNIT_ENUM } from "./parse";
import { chat, extractJson } from "./openrouter";

export const EditOpSchema = z.object({
  op: z.enum(["scale", "set_quantity", "set_grams", "remove", "add", "rename"]),
  item_index: z.number().int().min(0).nullable(),
  factor: z.number().positive().max(20).nullable(),
  quantity: z.number().positive().max(10000).nullable(),
  unit: z.enum(UNIT_ENUM).nullable(),
  grams: z.number().positive().max(5000).nullable(),
  text: z.string().max(300).nullable(),
});

export const EditPlanSchema = z.object({
  summary: z.string().max(200),
  ops: z.array(EditOpSchema).min(1).max(10),
});

export type EditOp = z.infer<typeof EditOpSchema>;
export type EditPlan = z.infer<typeof EditPlanSchema>;

const nn = (t: string) => ({ type: [t, "null"] });

const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "ops"],
  properties: {
    summary: { type: "string", description: "Short description of the change, no numbers you computed" },
    ops: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["op", "item_index", "factor", "quantity", "unit", "grams", "text"],
        properties: {
          op: { type: "string", enum: ["scale", "set_quantity", "set_grams", "remove", "add", "rename"] },
          item_index: { ...nn("integer"), description: "Index of the existing item (0-based); null for add" },
          factor: { ...nn("number"), description: "scale only: multiplier as stated ('half' = 0.5, 'double' = 2)" },
          quantity: { ...nn("number"), description: "set_quantity only: the new amount as stated" },
          unit: { type: ["string", "null"], enum: [...UNIT_ENUM, null] },
          grams: { ...nn("number"), description: "set_grams only: new weight as stated" },
          text: { ...nn("string"), description: "add: the new food as the user would type it; rename: the new name" },
        },
      },
    },
  },
} as const;

const SYSTEM = `You turn a correction to a food-journal entry into edit operations on its items.
Operations:
- scale: multiply one item by a factor the user stated ("only half the rice" → factor 0.5).
- set_quantity: the user states a new count or amount ("it was 3 rotis" → quantity 3).
- set_grams: the user states a weight ("150 g of paneer").
- remove: the user didn't have an item.
- add: the user had something extra ("also a tsp of ghee") → text "1 tsp ghee".
- rename: the item was a different food with the same amount (text = new name).
Copy numbers exactly as stated. Never compute calories, totals or new amounts yourself.`;

export async function planEditWithAi(
  instruction: string,
  items: { name: string; quantity: number | null; unit: string | null; grams: number | null }[],
  lineId?: string,
): Promise<EditPlan> {
  const listing = items
    .map((it, i) => `${i}: ${it.name} — ${it.quantity ?? "?"} ${it.unit ?? ""}${it.grams ? ` (${it.grams} g)` : ""}`)
    .join("\n");
  const res = await chat({
    purpose: "edit_plan",
    model: env.parseModel,
    lineId,
    maxTokens: 500,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `Items:\n${listing}\n\nCorrection: ${instruction.slice(0, 500)}` },
    ],
    responseFormat: { type: "json_schema", json_schema: { name: "edit_plan", strict: true, schema: JSON_SCHEMA } },
  });
  const p = EditPlanSchema.safeParse(extractJson(res.content));
  if (!p.success) throw new Error("edit plan did not match the schema");
  return p.data;
}
