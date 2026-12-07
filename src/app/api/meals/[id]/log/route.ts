import { z } from "zod";
import { body, LocalDate, owner, Uuid } from "@/lib/server/http";
import { logMeal } from "@/lib/server/journal";

export const POST = owner(async (req: Request, ctx: RouteContext<"/api/meals/[id]/log">) => {
  const id = Uuid.parse((await ctx.params).id);
  const { date, position } = await body(req, z.object({ date: LocalDate, position: z.number().finite() }));
  return logMeal(id, date, position);
});
