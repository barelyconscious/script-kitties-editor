import { useEffect, useState } from "react";
import { loadAbilities } from "@/lib/entities/abilities";
import { loadBiograms } from "@/lib/entities/biograms";
import { type EntityKind, useEntityVersions } from "@/lib/entities/dataVersion";
import { loadEffects } from "@/lib/entities/effects";

/** Every distinct tag in a set of records, sorted. */
export function collectTags(records: Iterable<{ tags?: string[] }>): string[] {
  const out = new Set<string>();
  for (const r of records) for (const t of r.tags ?? []) if (t) out.add(t);
  return [...out].sort();
}

const KINDS: readonly EntityKind[] = ["abilities", "effects", "biograms"];

/**
 * Tags the game's data already uses on abilities, effects and biograms
 * (`Data/*.json`). Talent tag conditions offer these alongside the Registry's
 * combat tags, since the game matches tags as free strings and the Registry
 * list doesn't cover them all (MOVES_CASTER, SHOCK, …). Tags declared only in
 * an effect's Lua script (`tags = { "STUN" }`) aren't in the JSON, so they
 * aren't here. Empty until loaded, or if a load fails.
 */
export function useGameTags(): string[] {
  const version = useEntityVersions(KINDS);
  const [tags, setTags] = useState<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the re-fetch signal.
  useEffect(() => {
    let live = true;
    Promise.all([loadAbilities(), loadEffects(), loadBiograms()])
      .then(([a, e, b]) => live && setTags(collectTags([...a, ...e, ...b])))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [version]);
  return tags;
}
