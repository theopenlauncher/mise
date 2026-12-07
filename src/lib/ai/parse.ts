// Gemini 2.5 Flash-Lite: free-text line → structured items (case study §7.2 step 3, §9.2).
// The model only extracts and labels. It never computes nutrition or does arithmetic.

import { z } from "zod";
import { env } from "../env";
import { chat, extractJson } from "./openrouter";

export const UNIT_ENUM = [
  "g", "kg", "ml", "l", "tsp", "tbsp", "cup", "katori", "bowl", "glass", "tea_cup", "ladle",
  "plate", "slice", "handful", "pinch", "scoop", "piece", "serving",
] as const;

export const SIZE_ENUM = ["small", "medium", "large"] as const;

const ItemSchema = z.object({
  text: z.string(),
  canonical_name: z.string().min(1),
  quantity: z.number().positive().nullable(),
  unit: z.enum(UNIT_ENUM).nullable(),
  size: z.enum(SIZE_ENUM).nullable(),
  preparation: z.string().nullable(),
  brand: z.string().nullable(),
  restaurant: z.string().nullable(),
  kind: z.enum(["dish", "ingredient", "packaged", "restaurant", "drink"]),
  is_vague: z.boolean(),
});

export const ParseSchema = z.object({
  intent: z.enum(["food", "non_food"]),
  items: z.array(ItemSchema).max(12),
});

export type ParsedLine = z.infer<typeof ParseSchema>;
export type ParsedItem = z.infer<typeof ItemSchema>;

const nullable = (t: string) => ({ type: [t, "null"] });

const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "items"],
  properties: {
    intent: { type: "string", enum: ["food", "non_food"] },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "canonical_name", "quantity", "unit", "size", "preparation", "brand", "restaurant", "kind", "is_vague"],
        properties: {
          text: { type: "string", description: "The words from the line for this item, as written" },
          canonical_name: {
            type: "string",
            description:
              "Short generic English name, singular, as an Indian recipe book would list it (e.g. 'chapati', 'arhar dal', 'aloo gobhi', 'boiled egg', 'whole milk'). Keep well-known Hindi dish names (paneer, poha, rajma, dal makhani). Never include the size word or the amount.",
          },
          quantity: { ...nullable("number"), description: "Number exactly as stated ('half' = 0.5, 'a' = 1). null if no amount" },
          unit: { type: ["string", "null"], enum: [...UNIT_ENUM, null] },
          size: {
            type: ["string", "null"],
            enum: [...SIZE_ENUM, null],
            description: "Size word the line gives for this item (small/medium/large; 'big' = large). null if none",
          },
          preparation: nullable("string"),
          brand: nullable("string"),
          restaurant: nullable("string"),
          kind: { type: "string", enum: ["dish", "ingredient", "packaged", "restaurant", "drink"] },
          is_vague: { type: "boolean", description: "true if the food or the amount is too vague to estimate well" },
        },
      },
    },
  },
} as const;

const SYSTEM = `You read one line from a personal food journal and decide whether it is one food or several different foods, then list them.
The owner mostly eats Indian food and writes in English, Hindi or Hinglish (romanised), with metric units and Indian household measures.
Rules:
- First decide: is this one dish or food (even if its name has several words), or several separately served foods?
  One item: "dal makhani", "aloo gobhi", "paneer butter masala", "masala dosa", "chicken biryani", "egg curry", "1 medium banana", "2 large eggs".
  Several items: "dal chawal" = dal + rice, "rajma chawal" = rajma + rice, "chole bhature" = chole + bhatura, "roti sabzi" = roti + sabzi, "2 roti with ghee" = roti (2) + ghee (no amount).
- Size words (small, medium, large, big) describe a portion, never a food: put them in "size", not in the name and never as their own item.
- An amount belongs to the item it is written next to; a food written without an amount gets quantity null.
- Copy amounts exactly as stated; never convert, multiply or estimate amounts. Words like "half" become 0.5.
- Units: katori/vati/small bowl = "katori"; karchi = "ladle"; chammach/spoon = "tsp"; counted items (2 roti, 3 idli) use unit null with the count as quantity.
- kind: "ingredient" for a plain single food (egg, milk, banana, ghee, oats, almonds); "dish" for cooked recipes; "packaged" for branded products; "restaurant" when a restaurant or delivery dish is named; "drink" for beverages.
- If the line is not food (a note, a mood, exercise), return intent "non_food" and no items.
- Never output calories or nutrients.`;

export async function parseLineWithAi(line: string, opts: { lineId?: string | null; context?: string } = {}): Promise<ParsedLine> {
  const res = await chat({
    purpose: "parse",
    model: env.parseModel,
    lineId: opts.lineId,
    messages: [
      { role: "system", content: SYSTEM + (opts.context ? `\n\nOwner's known foods (use these names when they match):\n${opts.context}` : "") },
      { role: "user", content: line.slice(0, 2000) },
    ],
    responseFormat: { type: "json_schema", json_schema: { name: "parsed_line", strict: true, schema: JSON_SCHEMA } },
    maxTokens: 700,
  });
  const parsed = ParseSchema.safeParse(extractJson(res.content));
  if (!parsed.success) throw new Error(`parser returned invalid JSON: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`);
  return parsed.data;
}
