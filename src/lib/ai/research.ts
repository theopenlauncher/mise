// AI research fallback for restaurant, branded or unmatched foods (case study §9.2, §9.3).
// Isolated behind NutritionResearcher so Sonar can be swapped only if evals prove an alternative better.
//
// Sonar on OpenRouter does not advertise structured outputs, and Perplexity ended Sonar
// chat-completions support on 2026-09-27 (requests are reformulated to the Agent API). So:
// prompt for JSON → validate with zod → one Flash-Lite repair → treat failure as "failed".
// Sonar reports per-serving facts only; TypeScript does all scaling.

import { z } from "zod";
import { env } from "../env";
import { chat, extractJson } from "./openrouter";

export type ResearchQuery = {
  name: string;
  brand?: string | null;
  restaurant?: string | null;
  preparation?: string | null;
  original_text: string;
};

export const ResearchSchema = z.object({
  found: z.boolean(),
  food_name: z.string(),
  serving_description: z.string(),
  serving_grams: z.number().positive().max(3000),
  kcal: z.number().min(0).max(5000),
  protein_g: z.number().min(0).max(500),
  carbs_g: z.number().min(0).max(800),
  fat_g: z.number().min(0).max(400),
  fiber_g: z.number().min(0).max(200).nullable(),
  source_urls: z.array(z.string()).max(8),
  notes: z.string().nullable(),
});

export type ResearchFacts = z.infer<typeof ResearchSchema>;

export type ResearchResult = ResearchFacts & {
  provider: string;
  /** URLs actually returned by the search provider. Anything else is dropped. */
  verified_urls: string[];
};

export interface NutritionResearcher {
  readonly id: string;
  research(q: ResearchQuery, lineId?: string | null): Promise<ResearchResult | null>;
}

const JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["found", "food_name", "serving_description", "serving_grams", "kcal", "protein_g", "carbs_g", "fat_g", "fiber_g", "source_urls", "notes"],
  properties: {
    found: { type: "boolean" },
    food_name: { type: "string" },
    serving_description: { type: "string" },
    serving_grams: { type: "number" },
    kcal: { type: "number" },
    protein_g: { type: "number" },
    carbs_g: { type: "number" },
    fat_g: { type: "number" },
    fiber_g: { type: ["number", "null"] },
    source_urls: { type: "array", items: { type: "string" } },
    notes: { type: ["string", "null"] },
  },
} as const;

function prompt(q: ResearchQuery): string {
  const parts = [
    `Food: ${q.name}`,
    q.brand ? `Brand: ${q.brand}` : null,
    q.restaurant ? `Restaurant: ${q.restaurant}` : null,
    q.preparation ? `Preparation: ${q.preparation}` : null,
    `As written by the user: "${q.original_text}"`,
  ].filter(Boolean);
  return `${parts.join("\n")}

Find published nutrition facts for ONE standard serving of this food (prefer the brand's or restaurant's own page, then Indian food databases).
Report the numbers exactly as the source states them for that one serving. Do not multiply, scale or convert to the user's amount.
serving_grams must be the weight of that serving in grams (if the source gives only ml, use ml as grams).
Reply with ONLY a JSON object with keys: found, food_name, serving_description, serving_grams, kcal, protein_g, carbs_g, fat_g, fiber_g (or null), source_urls (the pages you used), notes (or null).
If you cannot find reliable data, set found to false and use 0 for numbers.`;
}

export class SonarResearcher implements NutritionResearcher {
  readonly id = "perplexity/sonar";

  async research(q: ResearchQuery, lineId?: string | null): Promise<ResearchResult | null> {
    const res = await chat({
      purpose: "research",
      model: env.researchModel,
      lineId,
      maxTokens: 600,
      messages: [
        { role: "system", content: "You are a careful nutrition researcher. You answer with a single JSON object and nothing else." },
        { role: "user", content: prompt(q) },
      ],
    });

    let facts: ResearchFacts | null = null;
    try {
      const p = ResearchSchema.safeParse(extractJson(res.content));
      if (p.success) facts = p.data;
    } catch {
      /* fall through to repair */
    }
    if (!facts) facts = await repairWithFlashLite(res.content, lineId);
    if (!facts || !facts.found) return null;

    const returned = new Set(res.citations);
    const verified = facts.source_urls.filter((u) => returned.has(u));
    // If the model cited URLs that search did not return, keep only the search's own list.
    const verified_urls = verified.length > 0 ? verified : res.citations.slice(0, 5);
    return { ...facts, provider: this.id, verified_urls };
  }
}

async function repairWithFlashLite(raw: string, lineId?: string | null): Promise<ResearchFacts | null> {
  try {
    const res = await chat({
      purpose: "research_repair",
      model: env.parseModel,
      lineId,
      maxTokens: 500,
      messages: [
        { role: "system", content: "Convert the text into the JSON schema. Copy numbers exactly; do not compute anything. If numbers are missing, set found=false." },
        { role: "user", content: raw.slice(0, 6000) },
      ],
      responseFormat: { type: "json_schema", json_schema: { name: "nutrition_facts", strict: true, schema: JSON_SCHEMA } },
    });
    const p = ResearchSchema.safeParse(extractJson(res.content));
    return p.success ? p.data : null;
  } catch {
    return null;
  }
}

export function defaultResearcher(): NutritionResearcher {
  return new SonarResearcher();
}
