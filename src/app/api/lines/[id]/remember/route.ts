import { owner, Uuid } from "@/lib/server/http";
import { rememberLine } from "@/lib/server/journal";

export const POST = owner(async (_req: Request, ctx: RouteContext<"/api/lines/[id]/remember">) =>
  rememberLine(Uuid.parse((await ctx.params).id)),
);
