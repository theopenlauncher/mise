import { z } from "zod";
import { body, owner } from "@/lib/server/http";
import { forgetMemory, listMemory } from "@/lib/server/journal";

export const GET = owner(async () => ({ memory: await listMemory() }));

export const DELETE = owner(async (req: Request) => {
  const { phrase } = await body(req, z.object({ phrase: z.string().max(300) }));
  await forgetMemory(phrase);
  return { ok: true };
});
