import { invoke } from "@tauri-apps/api/core";
import type { EntityField } from "@/components/data-tables/EntityEditDialog";
import { bumpEntityVersion } from "./dataVersion";

export type Effect = {
  id: string;
  name: string;
  sprite: string;
  script: string;
  description: string;
  tags: string[];
  // Optional engine fields with no form field yet; kept so a save round-trips
  // them (see the Rust `Effect` model).
  stacking?: string;
  maxStacks?: number;
};

// SINGLE SOURCE OF TRUTH for the effect edit schema. Consumed by both the Data
// Tables page (EffectsDataTable) and the Workbench DATA pane. Tags come from the
// shared combat-tags Registry enum (see src/lib/registry).
export const EFFECT_FIELDS: EntityField<Effect>[] = [
  { key: "id", label: "ID", kind: "text", readOnly: true },
  { key: "name", label: "Name", kind: "text" },
  { key: "sprite", label: "Sprite", kind: "sprite" },
  { key: "script", label: "Script", kind: "text" },
  { key: "description", label: "Description", kind: "textarea", full: true },
  { key: "tags", label: "Tags", kind: "tags", optionsFrom: "combatTags", full: true },
];

export function loadEffects(): Promise<Effect[]> {
  return invoke<Effect[]>("get_effects");
}

export async function saveEffect(effect: Effect): Promise<void> {
  await invoke("save_effect", { effect });
  // Notify open lists/panes watching effects to re-fetch.
  bumpEntityVersion("effects");
}
