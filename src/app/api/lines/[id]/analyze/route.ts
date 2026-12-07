import { owner, Uuid } from "@/lib/server/http";
import { runAnalysis } from "@/lib/server/journal";

// Retry / Recalculate: run the pipeline again from scratch (skipping the identical-line reuse).
export const POST = owner(async (_req: Request, ctx: RouteContext<"/api/lines/[id]/analyze">) =>
  runAnalysis(Uuid.parse((await ctx.params).id), { skipRecent: true }),
);
