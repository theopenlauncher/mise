import { z } from "zod";
import { body, owner, Uuid } from "@/lib/server/http";
import { proposeAiEdit } from "@/lib/server/edit";

// Returns a proposal only. Nothing is saved until the owner accepts (PUT /items with kind ai_plan).
export const POST = owner(async (req: Request, ctx: RouteContext<"/api/lines/[id]/ai-edit">) => {
  const id = Uuid.parse((await ctx.params).id);
  const { instruction } = await body(req, z.object({ instruction: z.string().trim().min(2).max(500) }));
  return proposeAiEdit(id, instruction);
});
