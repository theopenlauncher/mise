import { z } from "zod";
import { body, owner, Uuid } from "@/lib/server/http";
import { replaceItems } from "@/lib/server/journal";
import { ItemsInput } from "@/lib/server/schemas";

// Manual edit, accepted AI edit, or undo of either. Always recorded in corrections.
export const PUT = owner(async (req: Request, ctx: RouteContext<"/api/lines/[id]/items">) => {
  const id = Uuid.parse((await ctx.params).id);
  const input = await body(
    req,
    z.object({
      items: ItemsInput,
      kind: z.enum(["manual", "ai_plan", "recalculate", "undo"]).default("manual"),
      instruction: z.string().max(500).nullable().optional(),
      scope: z.enum(["this_entry", "always"]).default("this_entry"),
    }),
  );
  return replaceItems(id, input.items, input);
});
