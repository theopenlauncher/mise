import { owner, Uuid } from "@/lib/server/http";
import { restoreLine } from "@/lib/server/journal";

export const POST = owner(async (_req: Request, ctx: RouteContext<"/api/lines/[id]/restore">) =>
  restoreLine(Uuid.parse((await ctx.params).id)),
);
