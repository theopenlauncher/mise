import { owner, LocalDate } from "@/lib/server/http";
import { listDay } from "@/lib/server/journal";

export const GET = owner(async (_req: Request, ctx: RouteContext<"/api/days/[date]">) => {
  const { date } = await ctx.params;
  return listDay(LocalDate.parse(date));
});
