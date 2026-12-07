// Deterministic text normalisation and quantity parsing (case study §7.2 step 1).
// Pure functions: no I/O, safe on server, in scripts and in tests.

import { SYNONYMS } from "./seed-data";

const UNICODE_FRACTIONS: Record<string, string> = {
  "½": " 1/2", "¼": " 1/4", "¾": " 3/4", "⅓": " 1/3", "⅔": " 2/3", "⅛": " 1/8",
};

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, dozen: 12, couple: 2, half: 0.5, quarter: 0.25,
  // Hindi (romanised)
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, aadha: 0.5, adha: 0.5, aadhi: 0.5,
  dedh: 1.5, derh: 1.5, dhai: 2.5, dhaai: 2.5,
};

/** Unit aliases → canonical unit keys (keys of portion_units, plus "piece" and "serving"). */
const UNIT_ALIASES: Record<string, string> = {
  g: "g", gm: "g", gms: "g", gram: "g", grams: "g", gr: "g", grm: "g",
  kg: "kg", kgs: "kg", kilo: "kg", kilogram: "kg", kilograms: "kg",
  ml: "ml", mls: "ml", millilitre: "ml", millilitres: "ml", milliliter: "ml", milliliters: "ml",
  l: "l", ltr: "l", litre: "l", litres: "l", liter: "l", liters: "l",
  tsp: "tsp", tsps: "tsp", teaspoon: "tsp", teaspoons: "tsp", chammach: "tsp", chamach: "tsp",
  spoon: "tsp", spoons: "tsp",
  tbsp: "tbsp", tbsps: "tbsp", tbs: "tbsp", tablespoon: "tbsp", tablespoons: "tbsp",
  cup: "cup", cups: "cup",
  katori: "katori", katoris: "katori", katoriyan: "katori", vati: "katori", wati: "katori",
  bowl: "bowl", bowls: "bowl",
  glass: "glass", glasses: "glass", gilas: "glass",
  ladle: "ladle", ladles: "ladle", karchi: "ladle", kadchi: "ladle",
  plate: "plate", plates: "plate",
  slice: "slice", slices: "slice",
  handful: "handful", handfuls: "handful", mutthi: "handful", muthi: "handful",
  pinch: "pinch", pinches: "pinch",
  scoop: "scoop", scoops: "scoop",
  piece: "piece", pieces: "piece", pc: "piece", pcs: "piece", nos: "piece",
  serving: "serving", servings: "serving", portion: "serving", portions: "serving",
};

export const KNOWN_UNITS = new Set(Object.values(UNIT_ALIASES));

export function canonicalUnit(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase().replace(/\.$/, "");
  if (k === "tea cup" || k === "teacup") return "tea_cup";
  if (k === "small bowl") return "katori";
  return UNIT_ALIASES[k] ?? null;
}

/** Lowercase, unify fractions and punctuation, collapse whitespace. Keeps digits, "/", "." and "%". */
export function basicClean(text: string): string {
  let s = text.normalize("NFKC");
  for (const [k, v] of Object.entries(UNICODE_FRACTIONS)) s = s.split(k).join(v);
  s = s.toLowerCase();
  s = s.replace(/[’']/g, "");
  s = s.replace(/(\d)\s*x\b/g, "$1 x "); // "2x" → "2 x"
  s = s.replace(/[^a-z0-9/.%&+,;\s-]/g, " ");
  s = s.replace(/(\d)([a-z])/g, "$1 $2"); // "200g" → "200 g"
  s = s.replace(/\s+-\s+/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/** Apply spelling variants / Hindi synonyms token by token. */
export function applySynonyms(text: string, extra?: Record<string, string>): string {
  return text
    .split(" ")
    .map((t) => extra?.[t] ?? SYNONYMS[t] ?? t)
    .join(" ");
}

/** Normalise a whole line (case study §7.2 step 1). Used for memory keys and matching. */
export function normalizeLine(text: string, extra?: Record<string, string>): string {
  let s = basicClean(text);
  s = s.replace(/\b(\d+)\s+(?:and\s+)?(?:a\s+)?half\b/g, (_, n) => String(Number(n) + 0.5));
  s = s.replace(/\bone and a half\b/g, "1.5");
  s = s.replace(/\bhalf an?\b/g, "0.5");
  s = s.replace(/\ba couple of\b/g, "2");
  s = applySynonyms(s, extra);
  return s.replace(/\s+/g, " ").trim();
}

/** Normalise a food name for indexing/matching (no quantities expected). */
export function normalizeName(name: string, extra?: Record<string, string>): string {
  return applySynonyms(basicClean(name).replace(/[,;&+/%.]/g, " ").replace(/\s+/g, " ").trim(), extra)
    .split(" ")
    .filter((t) => t && !NAME_STOPWORDS.has(t))
    .join(" ");
}

// Hindi connectives ("aloo ka paratha" = "aloo paratha") dropped when matching names.
const NAME_STOPWORDS = new Set(["ka", "ki", "ke", "aur"]);

function parseNumberToken(tok: string): number | null {
  if (/^\d+(\.\d+)?$/.test(tok)) return Number(tok);
  if (/^\.\d+$/.test(tok)) return Number(tok);
  const frac = tok.match(/^(\d+)\/(\d+)$/);
  if (frac && Number(frac[2]) !== 0) return Number(frac[1]) / Number(frac[2]);
  if (tok in NUMBER_WORDS) return NUMBER_WORDS[tok];
  return null;
}

export type SimpleQuantity = {
  quantity: number | null;
  unit: string | null;
  name: string;
};

/**
 * Parse "2 roti", "1 katori dal", "200 g paneer", "a glass of milk", "paneer 200 g", "dal 1 katori".
 * Input must already be normalised with normalizeLine(). Returns name without the quantity.
 */
export function parseQuantity(normalized: string): SimpleQuantity {
  let toks = normalized.split(" ").filter(Boolean);
  let quantity: number | null = null;
  let unit: string | null = null;

  const takeLeading = () => {
    if (toks.length === 0) return;
    let i = 0;
    let q: number | null = null;
    // "a" / "an" only as a leading article
    if ((toks[0] === "a" || toks[0] === "an") && toks.length > 1) {
      q = 1;
      i = 1;
    } else {
      const n0 = parseNumberToken(toks[0]);
      // Hindi "do" (= 2) only when followed by more words
      if (n0 === null && toks[0] === "do" && toks.length > 1) q = 2;
      else q = n0;
      if (q !== null) {
        i = 1;
        // "1 1/2"
        const n1 = toks[1] ? parseNumberToken(toks[1]) : null;
        if (n1 !== null && n1 < 1 && /\//.test(toks[1])) {
          q += n1;
          i = 2;
        }
      }
    }
    if (q === null) return;
    if (toks[i] === "x") i++;
    // unit, optionally two words ("tea cup", "small bowl")
    const two = toks.slice(i, i + 2).join(" ");
    let u = canonicalUnit(two);
    if (u && two.includes(" ")) {
      i += 2;
    } else {
      u = toks[i] ? canonicalUnit(toks[i]) : null;
      if (u) i++;
    }
    if (toks[i] === "of") i++;
    quantity = q;
    unit = u;
    toks = toks.slice(i);
  };

  takeLeading();

  // Trailing quantity: "paneer 200 g", "dal 1 katori", "roti x2", "roti 2"
  if (quantity === null && toks.length >= 2) {
    const last = toks[toks.length - 1];
    const prev = toks[toks.length - 2];
    const lastUnit = canonicalUnit(last);
    const prevNum = parseNumberToken(prev);
    if (lastUnit && prevNum !== null && toks.length >= 3) {
      quantity = prevNum;
      unit = lastUnit;
      toks = toks.slice(0, -2);
    } else if (prev === "x" && parseNumberToken(last) !== null) {
      quantity = parseNumberToken(last);
      toks = toks.slice(0, -2);
    } else if (/^\d+(\.\d+)?$/.test(last)) {
      quantity = Number(last);
      toks = toks.slice(0, -1);
    }
  }

  const name = toks.join(" ").replace(/^(of|the)\s+/, "").trim();
  return { quantity, unit, name };
}

/** Split a line into item segments on unambiguous separators (",", "+", ";", "&", " and "). */
export function splitSegments(normalized: string): string[] {
  return normalized
    .split(/\s*(?:,|\+|;|&|\band\b|\bwith\b)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** True when a line is a heading ("# Breakfast") rather than food. */
export function isHeading(text: string): boolean {
  return /^\s*#/.test(text);
}

export type Size = "small" | "medium" | "large";

const SIZE_WORDS: Record<string, Size> = { small: "small", medium: "medium", large: "large", big: "large" };

/** True when a name is nothing but a size word ("medium"): a modifier with no food. */
export function isSizeWord(name: string): boolean {
  return name.trim() in SIZE_WORDS;
}

/**
 * Peel a leading size word off a food name ("medium banana" → banana, medium). A size is a portion
 * modifier, never a food: it scales the count weight in portion maths.
 */
export function extractSize(name: string): { name: string; size: Size | null } {
  const toks = name.split(" ").filter(Boolean);
  if (toks.length >= 2 && toks[0] in SIZE_WORDS) return { name: toks.slice(1).join(" "), size: SIZE_WORDS[toks[0]] };
  return { name, size: null };
}
