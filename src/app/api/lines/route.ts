import { z } from "zod";
import { body, LocalDate, owner } from "@/lib/server/http";
import { createLine, runAnalysis } from "@/lib/server/journal";

// Create a line and analyse it in the same request; the client shows it as pending meanwhile.
export const POST = owner(async (req: Request) => {
  const input = await body(req, z.object({ date: LocalDate, text: z.string().max(2000), position: z.number().finite() }));
  const line = await createLine(input);
  if (!input.text.trim()) return line;
  return runAnalysis(line.id);
});
