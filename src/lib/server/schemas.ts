import "server-only";
import { z } from "zod";

const n = z.number().finite().min(0).max(100000);

export const ItemInput = z.object({
  name: z.string().trim().min(1).max(200),
  original_text: z.string().max(500).nullable().default(null),
  quantity: z.number().positive().max(100000).nullable().default(null),
  unit: z.string().max(40).nullable().default(null),
  grams: z.number().positive().max(100000).nullable().default(null),
  kcal: n,
  protein_g: n,
  carbs_g: n,
  fat_g: n,
  fiber_g: n.nullable().default(null),
  sugar_g: n.nullable().default(null),
  sodium_mg: n.nullable().default(null),
  food_id: z.string().uuid().nullable().default(null),
  source_type: z.enum(["database_indb", "database_fdc", "user_memory", "saved_meal", "recent_line", "ai_estimate_web", "ai_estimate_model", "manual"]),
  source_ref: z.string().max(200).nullable().default(null),
  source_urls: z.array(z.string().max(1000)).max(10).default([]),
  confidence: z.enum(["high", "medium", "low"]),
  explanation: z.string().max(1000).nullable().default(null),
  flags: z.array(z.string().max(60)).max(20).default([]),
});

export const ItemsInput = z.array(ItemInput).max(30);
