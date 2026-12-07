import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AiCapError, AiUnavailableError } from "../ai/openrouter";
import { isLocalDate } from "../time";
import { requireDevice, TooManyAttemptsError, UnauthorizedError } from "./auth";
import { BadRequestError, NotFoundError } from "./journal";

/** Wrap a route handler: owner check + uniform JSON errors. */
export function owner<A extends unknown[]>(handler: (...args: A) => Promise<unknown>) {
  return async (...args: A): Promise<Response> => {
    try {
      await requireDevice();
      const out = await handler(...args);
      return out instanceof Response ? out : NextResponse.json(out ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export function errorResponse(e: unknown): Response {
  if (e instanceof UnauthorizedError) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (e instanceof TooManyAttemptsError) return NextResponse.json({ error: e.message }, { status: 429 });
  if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
  if (e instanceof BadRequestError) return NextResponse.json({ error: e.message }, { status: 400 });
  if (e instanceof z.ZodError) return NextResponse.json({ error: e.issues[0]?.message ?? "invalid input" }, { status: 400 });
  if (e instanceof AiCapError) return NextResponse.json({ error: e.message }, { status: 429 });
  if (e instanceof AiUnavailableError) return NextResponse.json({ error: e.message }, { status: 503 });
  console.error(e);
  return NextResponse.json({ error: e instanceof Error ? e.message : "server error" }, { status: 500 });
}

export async function body<T extends z.ZodTypeAny>(req: Request, schema: T): Promise<z.infer<T>> {
  const json = await req.json().catch(() => {
    throw new BadRequestError("invalid JSON body");
  });
  return schema.parse(json);
}

export const LocalDate = z.string().refine(isLocalDate, "date must be YYYY-MM-DD");
export const Uuid = z.string().uuid();
