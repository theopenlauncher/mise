import { z } from "zod";
import { body, owner, Uuid } from "@/lib/server/http";
import { deleteMeal, updateMeal } from "@/lib/server/journal";

export const PATCH = owner(async (req: Request, ctx: RouteContext<"/api/meals/[id]">) => {
  const id = Uuid.parse((await ctx.params).id);
  const patch = await body(
    req,
    z.object({
      name: z.string().trim().min(1).max(120).optional(),
      nickname: z.string().trim().max(60).nullable().optional(),
      aliases: z.array(z.string().trim().max(60)).max(10).optional(),
    }),
  );
  return updateMeal(id, patch);
});

export const DELETE = owner(async (_req: Request, ctx: RouteContext<"/api/meals/[id]">) => {
  await deleteMeal(Uuid.parse((await ctx.params).id));
  return { ok: true };
});
