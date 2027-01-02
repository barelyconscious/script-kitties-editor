import { invoke } from "@tauri-apps/api/core";
import { bumpEntityVersion } from "@/lib/entities/dataVersion";
import { CREATURE_STATS, nonZeroStats } from "@/lib/stats";

/** A level threshold at which a creature unlocks new abilities. */
export type CreatureLevelUp = {
  level: number;
  abilitiesGained: string[];
};

export type Creature = {
  id: string;
  name: string;
  sprite: string;
  /** Aseprite animation-group file (e.g. `javaline_test.json`) driving the in-battle
   *  flipbook. Empty when the creature has no animation. */
  animationGroup: string;
  description: string;
  /** Mislabelled in the data — it's the creature's script, not an "ai controller". */
  aiController: string;
  /** Gacha rarity (a Registry `creatureRarities` value). The game needs one, but a
   *  file can lack it; {@link rarityProblem} reports that. */
  rarity?: string;
  /** Home discipline (a Discipline name, e.g. `ROGUE`) the game uses for talents.
   *  Kept so saving a creature doesn't drop it; no form field yet. */
  homeDiscipline?: string;
  /** The game needs this on every creature, but a file can lack it. A save keeps what
   *  the file had, and no form field edits it yet. */
  collectible?: boolean;
  baseStats: Record<string, number>;
  baseAbilities: string[];
  statGainsPerLevel: Record<string, number>;
  abilitiesByLevel: CreatureLevelUp[];
};

/** Structural equality for two creatures — the dirty check compares un-normalized drafts. */
export function sameCreature(a: Creature, b: Creature): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A creature as a save sends it: every base stat present, zero gains left out. */
function normalizedForSave(creature: Creature): Creature {
  // Start from the creature's own maps so a stat missing from CREATURE_STATS is kept.
  const baseStats = { ...creature.baseStats };
  for (const key of CREATURE_STATS) baseStats[key] ??= 0;
  const statGainsPerLevel = Object.fromEntries(nonZeroStats(creature.statGainsPerLevel));
  return { ...creature, baseStats, statGainsPerLevel };
}

/**
 * Whether two creatures are the same record once saved. Unlike {@link sameCreature}
 * it ignores what a round trip through the file changes: key order, the save's stat
 * normalization, and the empty strings the backend leaves out.
 */
export function sameSavedCreature(a: Creature, b: Creature): boolean {
  const saved = (creature: Creature) =>
    JSON.stringify(
      {
        ...normalizedForSave(creature),
        animationGroup: creature.animationGroup || undefined,
        homeDiscipline: creature.homeDiscipline || undefined,
      },
      (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)))
          : value,
    );
  return saved(a) === saved(b);
}

/** Whether a sprite is a 32-px battle bake. The game derives a bake's name from the
 *  full-size sprite's, so a creature must never name the bake itself. */
export function isBattleBake(sprite: string): boolean {
  return /_32(\.png)?$/.test(sprite);
}

/** What the user must do by hand before the game accepts new or changed creature art. */
export function battleBakeHint(id: string): string {
  return `After adding or changing this creature's art, run "python tools/art/battle.py bake ${id || "<id>"}" in the game repo, or the game won't start.`;
}

/** What's wrong with a creature's rarity, or null when it's one of `rarities`. */
export function rarityProblem(rarity: string | undefined, rarities: string[]): string | null {
  if (!rarity) return "No rarity set. The game won't start until this creature has one.";
  if (rarities.includes(rarity)) return null;
  return `"${rarity}" isn't in the Registry's creature rarities. The game won't start if it doesn't know a creature's rarity.`;
}

/** Highest level we project to in the progression chart / previews. */
export const MAX_LEVEL = 25;

/** Levels 1..MAX_LEVEL — the x-axis of every projection. */
export const LEVELS = Array.from({ length: MAX_LEVEL }, (_, i) => i + 1);

/**
 * A stat's value at a given level. Growth is linear: the base value at level 1
 * plus the per-level gain for each level beyond the first. (Verified against the
 * game: attack 12 + 120·15 = 1812 at level 16.)
 */
export function projectStat(base: number, gainPerLevel: number, level: number): number {
  return base + gainPerLevel * (level - 1);
}

/** A creature's projected value for `stat` across every level (index 0 = L1). */
export function projectStatSeries(creature: Creature, stat: string): number[] {
  const base = creature.baseStats[stat] ?? 0;
  const gain = creature.statGainsPerLevel[stat] ?? 0;
  return LEVELS.map((level) => projectStat(base, gain, level));
}

export type StatProgressionPoint = {
  level: number;
  value: number;
  average: number;
  max: number;
};

/**
 * Per-level progression for one creature's stat, alongside the population's
 * average and max at each level — the balancing reference. The population
 * includes every creature (so a creature can legitimately *be* the max).
 */
export function buildProgression(
  creature: Creature,
  population: Creature[],
  stat: string,
): StatProgressionPoint[] {
  const self = projectStatSeries(creature, stat);
  const others = population.map((c) => projectStatSeries(c, stat));

  return LEVELS.map((level, i) => {
    const atLevel = others.map((series) => series[i]);
    const sum = atLevel.reduce((a, b) => a + b, 0);
    return {
      level,
      value: self[i],
      average: atLevel.length ? sum / atLevel.length : 0,
      max: atLevel.length ? Math.max(...atLevel) : 0,
    };
  });
}

export async function loadCreatures(): Promise<Creature[]> {
  return invoke<Creature[]>("get_creatures");
}

/**
 * The population used for the progression chart's average/max, with the live
 * `draft` swapped in for its persisted counterpart (matched by id) so the
 * reference lines reflect in-progress edits. A `null` draft (nothing selected)
 * returns the population unchanged. Pure so both the standalone editor and the
 * Workbench pane share one definition and stay in sync.
 */
export function populationWithDraft(population: Creature[], draft: Creature | null): Creature[] {
  if (!draft) return population;
  return population.map((c) => (c.id === draft.id ? draft : c));
}

/**
 * Persist a creature. Mirrors the source data's conventions: `baseStats` keeps
 * its full ordered block (zeros included) while `statGainsPerLevel` carries only
 * the non-zero gains, so untouched stats don't churn the file.
 */
export async function saveCreature(creature: Creature): Promise<void> {
  await invoke("save_creature", { creature: normalizedForSave(creature) });
  // Notify open lists (e.g. the season editor's creature picker) to re-fetch.
  bumpEntityVersion("creatures");
}
