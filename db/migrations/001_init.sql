-- Mise schema, v1. Single owner: no user_id columns (see README, "Single user").
-- All access is server-side through DATABASE_URL; the browser never talks to Postgres.

create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

-- Owner profile and goals (exactly one row, id = 1).
create table if not exists profile (
  id              int primary key default 1 check (id = 1),
  timezone        text not null default 'Asia/Kolkata',
  units           text not null default 'metric' check (units in ('metric')),
  goal_kcal       int not null default 2000,
  goal_protein_g  int not null default 90,
  goal_carbs_g    int not null default 230,
  goal_fat_g      int not null default 65,
  updated_at      timestamptz not null default now()
);

-- One row per signed-in device. Only a hash of the cookie token is stored.
create table if not exists devices (
  id            uuid primary key default gen_random_uuid(),
  token_hash    text not null unique,
  label         text,
  user_agent    text,
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  revoked_at    timestamptz
);

-- Nutrition cache: INDB dishes, FDC ingredients, AI research results.
-- Keyed on food identity (source_type + source_ref), never on line text.
create table if not exists foods (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  normalized_name  text not null,
  brand            text,
  source_type      text not null check (source_type in
                     ('database_indb','database_fdc','ai_estimate_web','ai_estimate_model','user_custom')),
  source_ref       text not null,
  source_urls      text[] not null default '{}',
  kcal_100g        double precision not null,
  protein_100g     double precision not null default 0,
  carbs_100g       double precision not null default 0,
  fat_100g         double precision not null default 0,
  fiber_100g       double precision,
  sugar_100g       double precision,
  sodium_mg_100g   double precision,
  default_serving_unit  text,
  default_serving_g     double precision,
  meta             jsonb not null default '{}',
  fetched_at       timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (source_type, source_ref)
);

-- All names a food answers to (primary, slash variants, Hindi names in brackets, generic defaults).
create table if not exists food_names (
  id          bigserial primary key,
  food_id     uuid not null references foods(id) on delete cascade,
  name        text not null,
  normalized  text not null,
  kind        text not null default 'primary' check (kind in ('primary','variant','hindi','generic','user')),
  unique (food_id, normalized)
);
create index if not exists food_names_trgm on food_names using gin (normalized gin_trgm_ops);
create index if not exists food_names_norm on food_names (normalized);

-- Food-specific portions ("1 roti" of this roti = 40 g).
create table if not exists food_portions (
  id        bigserial primary key,
  food_id   uuid not null references foods(id) on delete cascade,
  unit      text not null,
  label     text not null,
  grams     double precision not null check (grams > 0),
  source    text not null default 'indb' check (source in ('indb','fdc','seed','user','ai')),
  unique (food_id, unit)
);

-- Generic household units with seeded gram/ml weights (katori, ladle, glass...).
create table if not exists portion_units (
  unit       text primary key,
  label      text not null,
  kind       text not null check (kind in ('mass','volume','household','count')),
  grams      double precision,   -- for mass/household units
  ml         double precision,   -- for volume units (converted with density 1 unless food says otherwise)
  confirmed  boolean not null default false,
  note       text
);

-- Spelling variants and Hindi/English synonyms, applied during normalisation.
create table if not exists synonyms (
  variant    text primary key,
  canonical  text not null,
  note       text
);

create table if not exists journal_days (
  id          uuid primary key default gen_random_uuid(),
  local_date  date not null unique,
  timezone    text not null,
  created_at  timestamptz not null default now()
);

create table if not exists journal_lines (
  id                uuid primary key default gen_random_uuid(),
  day_id            uuid not null references journal_days(id) on delete cascade,
  position          double precision not null,
  visible_text      text not null,
  analysis_text     text not null,
  normalized_text   text not null default '',
  kind              text not null default 'food' check (kind in ('food','heading','note')),
  status            text not null default 'pending' check (status in ('pending','done','failed','needs_clarification')),
  error             text,
  analysis_version  int not null default 0,
  items_edited      boolean not null default false,
  kcal              double precision,
  protein_g         double precision,
  carbs_g           double precision,
  fat_g             double precision,
  fiber_g           double precision,
  confidence        text check (confidence in ('high','medium','low')),
  path              text,           -- how it was resolved: memory | saved_meal | recent_line | deterministic | ai_parse
  meal_label        text,
  eaten_at          timestamptz not null default now(),
  logged_at         timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz
);
create index if not exists journal_lines_day on journal_lines (day_id, position) where deleted_at is null;
create index if not exists journal_lines_norm on journal_lines (normalized_text) where deleted_at is null and status = 'done';

-- Per-item nutrition snapshot. History never changes when memories or foods change.
create table if not exists line_items (
  id             uuid primary key default gen_random_uuid(),
  line_id        uuid not null references journal_lines(id) on delete cascade,
  position       int not null,
  name           text not null,
  original_text  text,
  quantity       double precision,
  unit           text,
  grams          double precision,
  kcal           double precision not null,
  protein_g      double precision not null default 0,
  carbs_g        double precision not null default 0,
  fat_g          double precision not null default 0,
  fiber_g        double precision,
  sugar_g        double precision,
  sodium_mg      double precision,
  food_id        uuid references foods(id) on delete set null,
  source_type    text not null check (source_type in
                   ('database_indb','database_fdc','user_memory','saved_meal','recent_line',
                    'ai_estimate_web','ai_estimate_model','manual')),
  source_ref     text,
  source_urls    text[] not null default '{}',
  confidence     text not null check (confidence in ('high','medium','low')),
  explanation    text,
  flags          text[] not null default '{}',
  created_at     timestamptz not null default now()
);
create index if not exists line_items_line on line_items (line_id, position);

-- Personal food memory: "your version" of a phrase, stored as a snapshot for quantity = default_quantity.
create table if not exists user_foods (
  id                uuid primary key default gen_random_uuid(),
  phrase            text not null unique,      -- normalised phrase, without leading quantity
  display_name      text not null,
  default_quantity  double precision not null default 1,
  items             jsonb not null,            -- ItemSnapshot[] for default_quantity
  confirmed         boolean not null default false,
  use_count         int not null default 0,
  last_used_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Saved meals.
create table if not exists meal_templates (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  normalized  text not null unique,
  nickname    text,
  items       jsonb not null,                 -- ItemSnapshot[]
  kcal        double precision not null,
  use_count   int not null default 0,
  last_used_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Phrase -> target (saved meal or user food). Nicknames live here too.
create table if not exists aliases (
  id           uuid primary key default gen_random_uuid(),
  phrase       text not null unique,          -- normalised
  target_type  text not null check (target_type in ('meal_template','user_food')),
  target_id    uuid not null,
  confirmed    boolean not null default true,
  created_at   timestamptz not null default now()
);

create table if not exists corrections (
  id                 uuid primary key default gen_random_uuid(),
  line_id            uuid references journal_lines(id) on delete set null,
  kind               text not null check (kind in ('manual','ai_plan','recalculate','undo')),
  instruction        text,
  before             jsonb not null,
  after              jsonb not null,
  scope              text not null default 'this_entry' check (scope in ('this_entry','always')),
  applied_to_memory  boolean not null default false,
  created_at         timestamptz not null default now()
);

create table if not exists preferences (
  key         text primary key,
  value       jsonb not null,
  source      text not null default 'explicit' check (source in ('explicit','inferred')),
  confirmed   boolean not null default true,
  updated_at  timestamptz not null default now()
);

-- Every model call, for cost visibility and the daily cap.
create table if not exists ai_calls (
  id                 bigserial primary key,
  purpose            text not null,
  model              text not null,
  prompt_tokens      int,
  completion_tokens  int,
  cost_usd           double precision,
  latency_ms         int,
  ok                 boolean not null,
  error              text,
  line_id            uuid,
  created_at         timestamptz not null default now()
);
create index if not exists ai_calls_created on ai_calls (created_at);

create table if not exists login_attempts (
  id          bigserial primary key,
  ip          text,
  ok          boolean not null,
  created_at  timestamptz not null default now()
);
create index if not exists login_attempts_created on login_attempts (created_at);

insert into profile (id) values (1) on conflict do nothing;
