import { z } from "zod";
import { body, owner, Uuid } from "@/lib/server/http";
import { createMealFromLine, listMeals } from "@/lib/server/journal";

export const GET = owner(async () => ({ meals: await listMeals() }));

export const POST = owner(async (req: Request) => {
  const input = await body(
    req,
    z.object({
      lineId: Uuid,
      name: z.string().trim().min(1).max(120),
      nickname: z.string().trim().max(60).nullable().optional(),
      aliases: z.array(z.string().trim().max(60)).max(10).optional(),
    }),
  );
  return createMealFromLine(input.lineId, input.name, input.nickname ?? null, input.aliases ?? []);
});
