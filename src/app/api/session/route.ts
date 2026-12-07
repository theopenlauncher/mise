import { NextResponse } from "next/server";
import { z } from "zod";
import { signIn, signOut } from "@/lib/server/auth";
import { body, errorResponse } from "@/lib/server/http";

export async function POST(req: Request) {
  try {
    const { email } = await body(req, z.object({ email: z.string().trim().max(320) }));
    const ok = await signIn(email, {
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
      userAgent: req.headers.get("user-agent"),
    });
    if (!ok) return NextResponse.json({ error: "That email isn't on the list for this journal." }, { status: 403 });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE() {
  try {
    await signOut();
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
