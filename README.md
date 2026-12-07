# Mise

A private, single-user calorie journal for Indian home food. You write lines like a note
("2 roti", "1 katori dal", "rajma chawal") and each line gets its calories on the right.
Every number is computed in TypeScript from a named source, and you can open any line to see
where it came from.

## What's built (P0)

- **Journal.** Notes-style lines, one food per line, calories right-aligned, `#` headings,
  stable line ids, day navigation (`?d=YYYY-MM-DD`) and days in your timezone. Each line shows
  pending, done, failed (with Retry) or low confidence.
- **Deterministic-first pipeline** (`src/lib/pipeline/analyze.ts`):
  1. Normalise, including a Hindi/English synonym table and Indian portion units.
  2. Check memory: aliases, saved meals, "use this next time" foods, then an identical recent line.
  3. Look up the whole line as one food in INDB, or in USDA FDC for plain ingredients
     (`2 roti`, `dal makhani`, `1 medium banana`). The line is only split on explicit separators
     (`,` `+` `;` `&` `and` `with`), and each part must match as a whole. Code never guesses that
     two words are two foods.
  4. Otherwise Gemini 2.5 Flash-Lite decides whether the line is one dish or several foods
     (`dal makhani` is one, `dal chawal` is dal + rice) and returns each item's name, quantity,
     unit and size, using a strict JSON schema (never nutrients).
  5. Resolve each item via your memory, INDB, FDC, then Perplexity Sonar research for restaurant
     or packaged food, with zod validation and a Flash-Lite repair step.

  Without an OpenRouter key, step 4 is skipped: each part is matched as a single item (fuzzy
  INDB match at most) and fails with Retry if nothing matches.

  A size word (small, medium, large, big) is a portion modifier, never a food. It scales the piece
  or serving weight: small × 0.75, large × 1.25 of the default, or published per-size weights for
  eggs and bananas (USDA: a large egg is 50 g, a medium banana 118 g). Stated grams and ml are
  never scaled. The factor is shown in the detail panel's "how".

  Portion maths, totals, the Atwater check, plausibility flags and confidence are all
  TypeScript. No model is ever asked for arithmetic or for its own confidence.
- **Detail panel.** Shows per-item source, database code, grams and how they were derived,
  flags, sources and confidence.
- **Editing:**
  - Edit the text: the line is re-analysed.
  - Edit with AI: the model returns a structured plan (scale, set grams, remove, add, rename),
    TypeScript applies it, and you accept or discard the before/after diff.
  - Edit manually: macros rescale exactly.
  - Recalculate, Delete and Undo (⌘Z).
- **Memory.** "Use this next time" stores your version of a phrase. Saved meals can have a
  nickname and aliases, and you can log them from the meal picker.
- **Goals.** Calorie and macro goals, with a goal bar on phones and a goal card on desktop.
- **Settings.** Goals, timezone, your own katori, glass and ladle grams, saved meals,
  remembered foods, today's AI usage, and sign out.
- **Cost log.** Every model call is recorded in `ai_calls` with tokens, cost, latency and status.

## Setup

Requirements: Node 20.9+ and a Postgres 14+ database (Supabase works).

```bash
npm install
cp .env.example .env.local     # then fill it in (see below)
npm run db:setup               # migrations + seed (downloads INDB, ~1 min)
npm run dev                    # http://localhost:3000
```

Sign in with the email in `OWNER_EMAIL`. That device stays signed in for 400 days.

### Environment variables

| Variable | Required | What it does |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. On Supabase, use the **transaction pooler** string (port 6543); Mise connects with `prepare: false`. |
| `OWNER_EMAIL` | yes | The only email the gate accepts. |
| `OPENROUTER_API_KEY` | recommended | Turns on AI parsing, research and Edit with AI. Without it, lines the deterministic path can't resolve fail with Retry. |
| `MISE_PARSE_MODEL` | no | Default `google/gemini-2.5-flash-lite`. |
| `MISE_RESEARCH_MODEL` | no | Default `perplexity/sonar`. |
| `FDC_API_KEY` | no | USDA FoodData Central key. Falls back to `DEMO_KEY`, which is rate-limited. |
| `DAILY_AI_CALL_CAP` | no | Max model calls per local day (default 150). |
| `DAILY_AI_COST_CAP_USD` | no | Max model spend per local day (default 0.50). |
| `INDB_XLSX_PATH` | no | A local INDB.xlsx to use instead of downloading it. |
| `APP_URL` | no | Public URL when deployed. |

### Supabase

1. Create a project.
2. In **Connect → Transaction pooler**, copy the URI and put your database password in it.
3. Set that URI as `DATABASE_URL`, then run `npm run db:setup`.

Mise uses Supabase only as Postgres. No Supabase client or keys reach the browser.

### Seed data and licensing

`npm run db:seed` downloads the Indian Nutrient Databank (INDB) from
[its GitHub repo](https://github.com/lindsayjaacks/Indian-Nutrient-Databank-INDB-) into
`data/cache/`, which is gitignored. That repo has no licence file, so the data is used
privately and never committed. The seed also loads the portion units, the synonym table and
"generic defaults" (for example, plain "dal" means washed moong dal). You can re-run it safely:
your confirmed unit sizes and your own portions are kept.

INDB brackets are either a real name, kept as a searchable name ("Boiled egg (Ubla anda)" →
"ubla anda"), or a qualifier, which only extends the main name ("White sauce (medium)" →
"white sauce medium"). Qualifiers such as medium, thick, toasted or "with cream" are never food
names on their own. Databases seeded before this fix still hold those rows; migration
`002_drop_indb_qualifier_names.sql` removes them (`npm run db:migrate`).

Two INDB quirks are handled in the seed or pipeline and shown as flags in the detail panel:

- **Cooking water counts toward recipe weight.** INDB weighs recipes including their cooking
  water, so wet dishes look very dilute per 100 g (a "glass" of lassi weighs 442 g). For
  bowl, glass and cup servings, the seed keeps INDB's per-serving nutrients and spreads them
  over a realistic weight: an INDB bowl is treated as one katori (150 g), and a glass as 250 ml.
  The published values are kept in `foods.meta.indb_reweight`.
- **Some fried snacks count all the frying oil.** Where fat is above 30 g/100 g, the item is
  flagged and its confidence lowered.

## Email-only access: safeguards

There is deliberately no auth flow. Instead:

- **Owner allowlist.** `POST /api/session` accepts only `OWNER_EMAIL` (timing-safe comparison).
  Failed attempts are throttled: after 10 failures in 15 minutes the gate locks, and every
  failure waits 400 ms.
- **Device cookie.** A successful sign-in sets `mise_device`, a random 256-bit token in an
  httpOnly, SameSite=Lax cookie (Secure in production) that lasts 400 days. Only its SHA-256
  hash is stored. Signing out revokes that device. Every API route requires a live device.
- **Daily AI caps in code.** Before every model call, Mise checks that day's `ai_calls` count
  and cost against `DAILY_AI_CALL_CAP` and `DAILY_AI_COST_CAP_USD`, and refuses the call if
  either is reached.
- **OpenRouter credit cap.** In [OpenRouter → Settings → Keys](https://openrouter.ai/settings/keys),
  edit the key Mise uses and set a **credit limit** (for example $5). This is the backstop if
  the email ever leaks: OpenRouter itself stops the key at that amount. Only put a small amount
  of credit on the account.
- **Not indexed.** Every response sends `X-Robots-Tag: noindex, nofollow, noarchive`, pages
  carry `robots` noindex metadata, and `robots.txt` disallows everything. Mise also sends
  `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`.
- **Server-only keys.** The OpenRouter, FDC and database credentials are used only in route
  handlers and server modules.

Treat the owner email like a password. Anyone who knows it can sign in.

## Eval

```bash
npm run eval               # uses FDC, and OpenRouter if configured
npm run eval -- --offline  # no network; skips FDC and AI-only cases
```

`evals/fixtures.json` holds 27 lines, mostly Indian. Each has a reference kcal from common
Indian or USDA values and a tolerance (±15% for plain foods, ±20–35% for home-cooked dishes).
Scoring is deterministic. The eval reports:

- how many lines land within tolerance (a case with `expect_items` must also be split into
  that many items, so `1 medium banana` must be one item and `dal chawal` two);
- mean absolute % error;
- whether every item snapshot is valid;
- which path answered each line;
- the number of AI calls.

Current deterministic result, without an OpenRouter key: **16/22 within tolerance, mean
absolute error 19%**; the 5 AI-only cases (multi-food lines such as `rajma chawal` and
`dal chawal`, plus restaurant food) are skipped. With a key: 19/27. The misses are real disagreements
between the data and common references, not tuned away:

| Line | Mise | Reference | Why they differ |
| --- | --- | --- | --- |
| roti | 81 kcal each | ~120 | INDB's chapati is 202 kcal/100 g |
| samosa | 577 | ~260 | INDB counts the frying oil (flagged) |
| chai | 34 | ~90 | INDB's tea has little sugar |
| curd | 117 | ~90 | Whole-milk yoghurt vs. toned |
| sweet lassi | 158 | ~250 | INDB's lassi is light on sugar |
| veg biryani | 527 | ~400 | INDB's default serving is 302 g |

"Use this next time" exists to fix exactly this kind of miss for your own kitchen.

## Architecture

```
src/app/                 pages (page.tsx gates on the device cookie) and /api route handlers
src/components/          Gate, Journal, LineRow, DetailPanel, GoalBar, SettingsSheet, Sheet
src/lib/nutrition/       normalisation, quantity parsing, maths, validation, seed tables
src/lib/pipeline/        analyze (the line pipeline), lookup (INDB/FDC), portion (grams)
src/lib/ai/              OpenRouter client with caps + logging, parse, research, edit plans
src/lib/server/          auth, journal service (lines, memory, meals, corrections), edits
db/migrations/           SQL schema
scripts/                 migrate, seed, eval
```

Design notes:

- Mise is single-user by design, so there's no `user_id` anywhere and the profile is one row.
- Line items are stored as full snapshots: name, grams, nutrients, source, flags and
  explanation. Changing the database later never rewrites past days.
- Every change to a line's items is logged in `corrections` (manual, AI plan, recalculate,
  undo). Text edits bump `analysis_version` so stale analyses are discarded.

## Not built yet

These are later phases from the plan:

- clarifying-question chips;
- reference resolution ("same as yesterday's lunch");
- an offline queue;
- photo logging;
- weekly views;
- exports.

The AI paths (Gemini parse, Sonar research, Edit with AI) are implemented and schema-checked,
but they have not been exercised against the live API yet.
