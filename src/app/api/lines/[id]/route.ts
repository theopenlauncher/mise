import { z } from "zod";
import { body, owner, Uuid } from "@/lib/server/http";
import { deleteLine, runAnalysis, updateLine } from "@/lib/server/journal";

export const PATCH = owner(async (req: Request, ctx: RouteContext<"/api/lines/[id]">) => {
  const id = Uuid.parse((await ctx.params).id);
  const patch = await body(req, z.object({ text: z.string().max(2000).optional(), position: z.number().finite().optional() }));
  const { line, reanalyze } = await updateLine(id, patch);
  return reanalyze && line.visible_text.trim() ? runAnalysis(id) : line;
});

export const DELETE = owner(async (_req: Request, ctx: RouteContext<"/api/lines/[id]">) => {
  await deleteLine(Uuid.parse((await ctx.params).id));
  return { ok: true };
});
