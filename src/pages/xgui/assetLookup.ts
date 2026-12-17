/**
 * assetLookup — the editor's answers to the load checks that need the game's files
 * (`AssetLookup` in `lib/guiValidate.ts`): whether a `src`/`tooltip` names a
 * component file (and its parsed tree, for the tooltip sizing check), and whether a
 * `texture` names a sprite.
 *
 * Two forms: {@link useAssetLookup} for the panel and tree, which answers `undefined`
 * (skip) while a file is still loading; and {@link resolveAssetLookup} for Save,
 * which waits for every file the tree names first, so a save is never checked
 * against half-loaded answers.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { loadSpriteNames, useSpriteNamesVersion } from "../../components/spriteNamesCache";
import {
  componentsVersion,
  loadComponentTree,
  peekComponent,
  subscribeComponents,
} from "../../lib/guiComponentCache";
import { srcBasename } from "../../lib/guiComponentMount";
import { containsBinding } from "../../lib/guiDim";
import type { GuiNode } from "../../lib/guiNode";
import type { AssetLookup } from "../../lib/guiValidate";

/** The component basenames a tree's static `src` and `tooltip` values name. */
export function referencedComponents(root: GuiNode): string[] {
  const names = new Set<string>();
  const walk = (node: GuiNode) => {
    for (const attr of ["src", "tooltip"]) {
      const value = node.attrs[attr];
      if (value && !containsBinding(value)) names.add(srcBasename(value));
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return [...names].sort();
}

/**
 * A sprite check over the manifest's sprite names: the name itself, or `<name>.png`
 * for a bare name (as `resolve_asset` falls back). `null` names (not loaded, or the
 * fetch failed and returned nothing) answer `undefined`, so textures aren't flagged
 * against an empty list.
 */
function spriteCheck(names: ReadonlySet<string> | null): AssetLookup["sprite"] {
  return (name) => {
    if (names === null) return undefined;
    return names.has(name) || (!name.includes(".") && names.has(`${name}.png`));
  };
}

function spriteSet(list: string[]): ReadonlySet<string> | null {
  return list.length === 0 ? null : new Set(list);
}

/** The lookup for the panel and tree; files still loading answer `undefined`. */
export function useAssetLookup(root: GuiNode | null): AssetLookup {
  const componentsVer = useSyncExternalStore(subscribeComponents, componentsVersion);
  const spritesVer = useSpriteNamesVersion();
  const namesKey = useMemo(() => (root ? referencedComponents(root).join("\n") : ""), [root]);
  const [sprites, setSprites] = useState<ReadonlySet<string> | null>(null);
  // Settled loads bump this so the lookup (and what depends on it) recomputes.
  const [loaded, setLoaded] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `componentsVer` re-runs the loads after an invalidation
  useEffect(() => {
    let cancelled = false;
    const names = namesKey === "" ? [] : namesKey.split("\n");
    Promise.all(names.map((n) => loadComponentTree(n))).then(() => {
      if (!cancelled) setLoaded((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [namesKey, componentsVer]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `spritesVer` re-fetches after an asset rescan
  useEffect(() => {
    let cancelled = false;
    loadSpriteNames().then((list) => {
      if (!cancelled) setSprites(spriteSet(list));
    });
    return () => {
      cancelled = true;
    };
  }, [spritesVer]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `loaded` and `componentsVer` mark when peekComponent's answers changed
  return useMemo<AssetLookup>(
    () => ({
      component: (ref) => {
        const entry = peekComponent(srcBasename(ref));
        if (entry === undefined) return undefined;
        return entry.status === "ok" ? entry.root : null;
      },
      sprite: spriteCheck(sprites),
    }),
    [sprites, loaded, componentsVer],
  );
}

/** The lookup for Save: waits for every component the tree names and the sprite list. */
export async function resolveAssetLookup(root: GuiNode): Promise<AssetLookup> {
  const names = referencedComponents(root);
  const [trees, list] = await Promise.all([
    Promise.all(names.map((n) => loadComponentTree(n))),
    loadSpriteNames(),
  ]);
  const byName = new Map(names.map((n, i) => [n, trees[i]]));
  return {
    component: (ref) => byName.get(srcBasename(ref)) ?? null,
    sprite: spriteCheck(spriteSet(list)),
  };
}
