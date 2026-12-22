import { invoke } from "@tauri-apps/api/core";
import { nonZeroStats } from "@/lib/stats";
import { bumpEntityVersion } from "./dataVersion";

/**
 * One member of a season: a creature referenced by `id`, plus the optional
 * draw-time overrides applied when it's drawn from this season. Empty overrides
 * are absent in the data (the backend skips them) — the editor normalizes
 * missing values with `?? ""` / `?? {}` / `?? []`.
 */
export type SeasonCreature = {
  id: string;
  nameOverride?: string;
  descriptionOverride?: string;
  spriteOverride?: string;
  baseStatsOverride?: Record<string, number>;
  abilitiesOverride?: string[];
};

/**
 * One ability granted by a season: an ability referenced by `id`, plus optional
 * draw-time overrides. Empty overrides are absent in the data (the backend skips
 * them); the editor normalizes missing values with `?? ""`.
 */
export type SeasonAbility = {
  id: string;
  nameOverride?: string;
  descriptionOverride?: string;
  spriteOverride?: string;
};

/** One biogram granted by a season. Same shape/semantics as {@link SeasonAbility}. */
export type SeasonBiogram = {
  id: string;
  nameOverride?: string;
  descriptionOverride?: string;
  spriteOverride?: string;
};

/**
 * A gacha season: a named, customizable collection of creatures (seasons &
 * promotions). Mirrors the Rust `Season` (camelCase fields). Lives at
 * `Data/seasons.json` (an array, like every other entity file).
 */
export type Season = {
  id: string;
  name: string;
  description: string;
  sprite?: string;
  creatures: SeasonCreature[];
  abilities: SeasonAbility[];
  biograms: SeasonBiogram[];
};

export function loadSeasons(): Promise<Season[]> {
  return invoke<Season[]>("get_seasons");
}

/**
 * Persist a season, stripping empty overrides so untouched members stay minimal
 * in `seasons.json` — the same spirit as `saveCharm` / `saveCreature`. A member
 * with no overrides serializes as just `{ "id": … }`.
 */
export async function saveSeason(season: Season): Promise<void> {
  // Copy each member and delete its empty overrides, rather than rebuilding it from
  // the known keys, so fields the editor doesn't model are kept.
  const stripOverrides = <T extends SeasonAbility | SeasonBiogram>(m: T): T => {
    const out = { ...m };
    if (!out.nameOverride?.trim()) delete out.nameOverride;
    if (!out.descriptionOverride?.trim()) delete out.descriptionOverride;
    if (!out.spriteOverride?.trim()) delete out.spriteOverride;
    return out;
  };

  const creatures = season.creatures.map((c) => {
    const out = stripOverrides(c);
    const stats = Object.fromEntries(nonZeroStats(c.baseStatsOverride ?? {}));
    if (Object.keys(stats).length > 0) out.baseStatsOverride = stats;
    else delete out.baseStatsOverride;
    if (!out.abilitiesOverride?.length) delete out.abilitiesOverride;
    return out;
  });
  const abilities = (season.abilities ?? []).map(stripOverrides);
  const biograms = (season.biograms ?? []).map(stripOverrides);

  await invoke("save_season", { season: { ...season, creatures, abilities, biograms } });
  // Notify open lists/panes watching seasons to re-fetch.
  bumpEntityVersion("seasons");
}
