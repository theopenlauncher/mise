"use client";

import { motion } from "framer-motion";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Wordmark } from "./Wordmark";

export function Gate() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        setError(b.error ?? "Couldn't sign in.");
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-6">
      <motion.form
        onSubmit={submit}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: "easeOut" }}
        className="w-full max-w-sm"
      >
        <Wordmark className="text-5xl" />
        <p className="mt-3 text-ink-soft">Everything in its place. Write what you ate; the numbers follow.</p>
        <label htmlFor="email" className="mt-10 block text-sm text-muted">
          Your email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-2 w-full rounded-xl border border-rule-strong bg-raised px-4 py-3 text-lg outline-none focus:border-ink"
          placeholder="you@example.com"
        />
        {error && <p className="mt-3 text-sm text-chili">{error}</p>}
        <button
          disabled={busy || !email}
          className="mt-5 w-full rounded-xl bg-ink px-4 py-3 font-medium text-paper transition-opacity disabled:opacity-40"
        >
          {busy ? "Opening…" : "Open journal"}
        </button>
        <p className="mt-6 text-xs leading-relaxed text-muted">
          This device stays signed in. Only the owner&apos;s email opens this journal.
        </p>
      </motion.form>
    </main>
  );
}
