import { z } from "zod";
import { db } from "@/lib/db";
import { body, owner } from "@/lib/server/http";

// Household units (katori, ladle, glass...). Setting a value marks it confirmed: "your katori".
export const GET = owner(async () => ({
  units: await db()`select unit, label, kind, grams, ml, confirmed, note from portion_units
                    where kind in ('household','volume') order by kind, unit`,
}));

export const PATCH = owner(async (req: Request) => {
  const { unit, grams } = await body(req, z.object({ unit: z.string().max(40), grams: z.number().positive().max(2000) }));
  const [row] = await db()`update portion_units set
      grams = case when kind = 'household' then ${grams} else grams end,
      ml = case when kind = 'volume' or ml is not null then ${grams} else ml end,
      confirmed = true where unit = ${unit} returning unit, label, kind, grams, ml, confirmed, note`;
  return { unit: row ?? null };
});
