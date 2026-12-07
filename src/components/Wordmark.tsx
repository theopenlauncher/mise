export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`font-display font-semibold tracking-tight text-ink ${className}`} style={{ fontVariationSettings: '"SOFT" 100, "opsz" 72' }}>
      mise<span className="text-saffron">.</span>
    </span>
  );
}
