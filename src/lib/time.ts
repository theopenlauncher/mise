// Timezone-correct calendar days. A journal day is a local date in the owner's timezone,
// never a UTC date (Amy found timezones essential early, case study V2).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isLocalDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Local calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDateOf(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

export function todayIn(timeZone: string): string {
  return localDateOf(new Date(), timeZone);
}

/** Offset (ms) of a timezone at an instant: local wall time − UTC. */
function tzOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** UTC instant of a local wall-clock time (handles DST by re-checking the offset). */
export function zonedToUtc(localDate: string, time: string, timeZone: string): Date {
  const naive = new Date(`${localDate}T${time}Z`).getTime();
  let guess = naive - tzOffsetMs(new Date(naive), timeZone);
  guess = naive - tzOffsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

export function startOfLocalDay(localDate: string, timeZone: string): Date {
  return zonedToUtc(localDate, "00:00:00", timeZone);
}

export function addDays(localDate: string, days: number): string {
  const d = new Date(`${localDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** When a line logged on `localDate` was eaten: now if it's today, else local noon of that day. */
export function defaultEatenAt(localDate: string, timeZone: string): Date {
  if (localDate === todayIn(timeZone)) return new Date();
  return zonedToUtc(localDate, "12:00:00", timeZone);
}
