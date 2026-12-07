import { z } from "zod";
import { aiConfigured } from "@/lib/ai/openrouter";
import { env } from "@/lib/env";
import { body, owner } from "@/lib/server/http";
import { getProfile, updateProfile } from "@/lib/server/journal";

export const GET = owner(async () => ({
  profile: await getProfile(),
  ai: { configured: aiConfigured(), parseModel: env.parseModel, researchModel: env.researchModel },
}));

export const PATCH = owner(async (req: Request) => {
  const patch = await body(
    req,
    z.object({
      timezone: z.string().max(64).optional(),
      goal_kcal: z.number().int().min(0).max(20000).optional(),
      goal_protein_g: z.number().int().min(0).max(2000).optional(),
      goal_carbs_g: z.number().int().min(0).max(2000).optional(),
      goal_fat_g: z.number().int().min(0).max(2000).optional(),
    }),
  );
  return { profile: await updateProfile(patch) };
});
