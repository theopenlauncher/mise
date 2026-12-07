// Shared types for nutrition snapshots. Safe to import from client components (types only).

export type SourceType =
  | "database_indb"
  | "database_fdc"
  | "user_memory"
  | "saved_meal"
  | "recent_line"
  | "ai_estimate_web"
  | "ai_estimate_model"
  | "manual";

export type Confidence = "high" | "medium" | "low";

export type LineStatus = "pending" | "done" | "failed" | "needs_clarification";

export type Nutrients = {
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  sugar_g: number | null;
  sodium_mg: number | null;
};

/** One resolved item, as stored on a line (a snapshot: never a live reference). */
export type ItemSnapshot = Nutrients & {
  name: string;
  original_text: string | null;
  quantity: number | null;
  unit: string | null;
  grams: number | null;
  food_id: string | null;
  source_type: SourceType;
  source_ref: string | null;
  source_urls: string[];
  confidence: Confidence;
  explanation: string | null;
  flags: string[];
};

export type LineTotals = {
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
};

export type LineDTO = {
  id: string;
  position: number;
  visible_text: string;
  kind: "food" | "heading" | "note";
  status: LineStatus;
  error: string | null;
  analysis_version: number;
  items_edited: boolean;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  confidence: Confidence | null;
  path: string | null;
  eaten_at: string;
  logged_at: string;
  updated_at: string;
  items: (ItemSnapshot & { id: string })[];
};

export type Goals = {
  goal_kcal: number;
  goal_protein_g: number;
  goal_carbs_g: number;
  goal_fat_g: number;
};

export type MealDTO = {
  id: string;
  name: string;
  nickname: string | null;
  aliases: string[];
  kcal: number;
  items: ItemSnapshot[];
  use_count: number;
};
