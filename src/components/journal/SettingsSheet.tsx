"use client";

import { useEffect, useState } from "react";
import type { Goals, MealDTO } from "@/lib/nutrition/types";
import { endpoints, type MemoryRow, type Profile, type Unit, type Usage } from "./api";
import { fmtKcal } from "./format";
import { Sheet } from "./Sheet";

export function SettingsSheet({ open, onClose, onGoals }: { open: boolean; onClose: () => void; onGoals: (g: Goals & { timezone: string }) => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ai, setAi] = useState<{ configured: boolean; parseModel: string; researchModel: string } | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [meals, setMeals] = useState<MealDTO[]>([]);
  const [memory, setMemory] = useState<MemoryRow[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    (async () => {
      try {
        const [p, u, m, mem, us] = await Promise.all([endpoints.profile(), endpoints.units(), endpoints.meals(), endpoints.memory(), endpoints.usage()]);
        if (!alive) return;
        setProfile(p.profile);
        setAi(p.ai);
        setUnits(u.units);
        setMeals(m.meals);
        setMemory(mem.memory);
        setUsage(us);
      } catch (e) {
        if (alive) setMsg(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [open]);

  const timezones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [profile?.timezone ?? "Asia/Kolkata"];

  return (
    <Sheet open={open} onClose={onClose} title="Settings" wide>
      {!profile ? (
        <p className="py-8 text-muted">Loading…</p>
      ) : (
        <div className="flex flex-col gap-8 pt-2 pb-6">
          <Section title="Daily goals">
            <form
              className="grid grid-cols-2 gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const patch = {
                  goal_kcal: Number(f.get("goal_kcal")),
                  goal_protein_g: Number(f.get("goal_protein_g")),
                  goal_carbs_g: Number(f.get("goal_carbs_g")),
                  goal_fat_g: Number(f.get("goal_fat_g")),
                  timezone: String(f.get("timezone")),
                };
                try {
                  const r = await endpoints.saveProfile(patch);
                  setProfile(r.profile);
                  onGoals(r.profile);
                  setMsg("Saved.");
                } catch (err) {
                  setMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              <NumInput name="goal_kcal" label="Calories (kcal)" value={profile.goal_kcal} />
              <NumInput name="goal_protein_g" label="Protein (g)" value={profile.goal_protein_g} />
              <NumInput name="goal_carbs_g" label="Carbs (g)" value={profile.goal_carbs_g} />
              <NumInput name="goal_fat_g" label="Fat (g)" value={profile.goal_fat_g} />
              <label className="col-span-2 flex flex-col gap-1 text-sm text-muted">
                Timezone (decides where each day starts)
                <select name="timezone" defaultValue={profile.timezone} className="rounded-xl border border-rule-strong bg-paper px-3 py-2 text-ink">
                  {timezones.map((tz) => (
                    <option key={tz}>{tz}</option>
                  ))}
                </select>
              </label>
              <button className="col-span-2 justify-self-start rounded-xl bg-ink px-4 py-2 font-medium text-paper">Save goals</button>
            </form>
            {msg && <p className="mt-2 text-sm text-muted">{msg}</p>}
          </Section>

          <Section title="Your portions" hint="Household measures used when you write “1 katori dal” or “a glass of milk”. Setting one marks it as yours.">
            <ul className="flex flex-col divide-y divide-rule">
              {units.map((u) => (
                <UnitRow key={u.unit} unit={u} onSaved={(nu) => setUnits((us) => us.map((x) => (x.unit === nu.unit ? nu : x)))} />
              ))}
            </ul>
          </Section>

          <Section title="Saved meals" hint="Type a meal's name or nickname on any line to log it with no AI call. Save one from a line's details.">
            {meals.length === 0 ? (
              <p className="text-sm text-muted">None yet.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {meals.map((m) => (
                  <MealRow key={m.id} meal={m} onChange={(nm) => setMeals((ms) => (nm ? ms.map((x) => (x.id === nm.id ? nm : x)) : ms.filter((x) => x.id !== m.id)))} />
                ))}
              </ul>
            )}
          </Section>

          <Section title="Remembered foods" hint="Lines you marked “Use this next time”. These skip the AI entirely.">
            {memory.length === 0 ? (
              <p className="text-sm text-muted">None yet.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-rule">
                {memory.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span>
                      <span className="font-medium">{m.phrase}</span>
                      <span className="num ml-2 text-muted">
                        {fmtKcal(m.items.reduce((s, i) => s + i.kcal, 0))} kcal for {m.default_quantity}
                      </span>
                    </span>
                    <button
                      className="text-chili"
                      onClick={async () => {
                        await endpoints.forget(m.phrase);
                        setMemory((ms) => ms.filter((x) => x.id !== m.id));
                      }}
                    >
                      Forget
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="AI usage today">
            {usage && (
              <div className="text-sm">
                <p className="num">
                  {usage.today.calls} of {usage.today.cap_calls} calls · ${usage.today.cost_usd.toFixed(4)} of ${usage.today.cap_cost_usd.toFixed(2)}
                </p>
                <p className="mt-1 text-muted">
                  {ai?.configured ? `Parser: ${ai.parseModel} · Research: ${ai.researchModel}` : "AI is off: OPENROUTER_API_KEY is not set. Database matching still works."}
                </p>
                {usage.recent.length > 0 && (
                  <ul className="num mt-3 flex flex-col gap-1 text-[12px] text-muted">
                    {usage.recent.slice(0, 8).map((c, i) => (
                      <li key={i} className={c.ok ? "" : "text-chili"}>
                        {new Date(c.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {c.purpose} · {c.model.split("/")[1]} ·{" "}
                        {c.cost_usd != null ? `$${c.cost_usd.toFixed(5)}` : "–"} · {c.latency_ms ?? "–"} ms{c.error ? ` · ${c.error}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Section>

          <Section title="This device">
            <button
              className="rounded-xl border border-rule-strong px-4 py-2 text-sm text-ink-soft hover:text-chili"
              onClick={async () => {
                await endpoints.signOut();
                window.location.reload();
              }}
            >
              Sign out of this device
            </button>
          </Section>
        </div>
      )}
    </Sheet>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-semibold tracking-wide text-ink-soft uppercase">{title}</h3>
      {hint && <p className="mt-1 text-[13px] text-muted">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function NumInput({ name, label, value }: { name: string; label: string; value: number }) {
  return (
    <label className="flex flex-col gap-1 text-sm text-muted">
      {label}
      <input name={name} defaultValue={value} inputMode="numeric" className="num rounded-xl border border-rule-strong bg-paper px-3 py-2 text-ink outline-none focus:border-ink/50" />
    </label>
  );
}

function UnitRow({ unit, onSaved }: { unit: Unit; onSaved: (u: Unit) => void }) {
  const current = unit.kind === "household" ? unit.grams : unit.ml;
  const [v, setV] = useState(String(current ?? ""));
  const dirty = v !== String(current ?? "");
  return (
    <li className="flex items-center justify-between gap-3 py-2 text-sm">
      <span>
        <span className="font-medium">{unit.label}</span>
        {unit.confirmed ? <span className="ml-2 rounded-full bg-leaf-soft px-2 py-0.5 text-[11px] text-leaf">yours</span> : <span className="ml-2 text-[12px] text-muted">default</span>}
        {unit.note && <span className="block text-[12px] text-muted">{unit.note}</span>}
      </span>
      <span className="flex items-center gap-2">
        <input value={v} onChange={(e) => setV(e.target.value)} inputMode="decimal" className="num w-20 rounded-lg border border-rule bg-paper px-2 py-1 text-right" />
        <span className="w-6 text-muted">{unit.kind === "household" ? "g" : "ml"}</span>
        <button
          disabled={!dirty || !(Number(v) > 0)}
          onClick={async () => onSaved((await endpoints.saveUnit(unit.unit, Number(v))).unit)}
          className="rounded-lg px-2 py-1 text-ink-soft disabled:opacity-30"
        >
          Set
        </button>
      </span>
    </li>
  );
}

function MealRow({ meal, onChange }: { meal: MealDTO; onChange: (m: MealDTO | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [nickname, setNickname] = useState(meal.nickname ?? "");
  const [aliases, setAliases] = useState(meal.aliases.filter((a) => a !== (meal.nickname ?? "").toLowerCase()).join(", "));
  const [error, setError] = useState<string | null>(null);
  return (
    <li className="rounded-2xl border border-rule p-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium">{meal.name}</p>
          <p className="num text-muted">
            {fmtKcal(meal.kcal)} kcal · {meal.items.length} item{meal.items.length === 1 ? "" : "s"}
            {meal.nickname ? ` · “${meal.nickname}”` : ""} · used {meal.use_count}×
          </p>
        </div>
        <div className="flex gap-2">
          <button className="text-ink-soft" onClick={() => setEditing((e) => !e)}>
            {editing ? "Close" : "Edit"}
          </button>
          <button
            className="text-chili"
            onClick={async () => {
              await endpoints.deleteMeal(meal.id);
              onChange(null);
            }}
          >
            Delete
          </button>
        </div>
      </div>
      {editing && (
        <form
          className="mt-3 flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              const m = await endpoints.updateMeal(meal.id, {
                nickname: nickname || null,
                aliases: aliases.split(",").map((s) => s.trim()).filter(Boolean),
              });
              onChange(m);
              setEditing(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <input value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Nickname" className="rounded-lg border border-rule bg-paper px-2 py-1.5" />
          <input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="Other names, comma separated" className="rounded-lg border border-rule bg-paper px-2 py-1.5" />
          {error && <p className="text-chili">{error}</p>}
          <button className="self-start rounded-lg bg-ink px-3 py-1.5 text-paper">Save</button>
        </form>
      )}
    </li>
  );
}
