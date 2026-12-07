"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useEffect } from "react";

/** Bottom sheet on phones, right-hand drawer on desktop. */
export function Sheet({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={title}>
          <motion.div
            className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            className={`absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col rounded-t-3xl border border-rule bg-raised shadow-2xl lg:inset-y-3 lg:right-3 lg:left-auto lg:max-h-none lg:rounded-3xl ${wide ? "lg:w-[34rem]" : "lg:w-[28rem]"}`}
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 38 }}
          >
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-rule-strong lg:hidden" />
            <div className="flex items-center justify-between px-5 pt-3 pb-2">
              <h2 className="font-display text-xl font-semibold">{title}</h2>
              <button onClick={onClose} className="rounded-full px-3 py-1 text-sm text-muted hover:bg-rule" aria-label="Close">
                Close
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
