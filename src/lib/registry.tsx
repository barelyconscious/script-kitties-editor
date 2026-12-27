import { invoke } from "@tauri-apps/api/core";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

/**
 * The editor's source of truth for tweakable enums (tags, ability shapes,
 * rarities, biomes, elements). Persisted by the backend in an editor-owned
 * config file (editor.registry.json) — see src-tauri/src/registry. The forms'
 * dropdowns read their options FROM here, so editing the Registry tab changes
 * them everywhere.
 */

/** One enum value plus an editor-only description. `value` is what's written
 *  into game data; `description` documents it for the Registry tab. */
export type RegistryEntry = { value: string; description: string };

export type Registry = {
  /** Shared by abilities, biograms, and effects. */
  combatTags: RegistryEntry[];
  itemTags: RegistryEntry[];
  abilityShapes: RegistryEntry[];
  rarities: RegistryEntry[];
  biomes: RegistryEntry[];
  /** The game's `Element` enum (damage elements). */
  elements: RegistryEntry[];
  /** Card rarity tiers for gacha draws (editable, unlike `rarities`). */
  creatureRarities: RegistryEntry[];
  /** Arena-surface kinds (uppercase tokens) chosen when authoring a surface. */
  surfaces: RegistryEntry[];
  // Talent modifier enums. Each mirrors a Lua enum the game registers
  // (CombatLuaRegistration.cpp, ScriptLibraryDataTypes.cpp), named in the
  // comment, so exported talents.json names resolve in the game.
  /** `CombatMod` flags. */
  combatMods: RegistryEntry[];
  /** `Scale` (PERCENT left out: the game converts it with a legacy warning). */
  modScales: RegistryEntry[];
  /** `Cond` kinds the game evaluates today. */
  modConditions: RegistryEntry[];
  /** `Discipline`. */
  disciplines: RegistryEntry[];
  /** `Stats`, for CREATURE_STAT modifiers. */
  creatureStats: RegistryEntry[];
  /** `Relation`, for TARGET_RELATION conditions. */
  targetRelations: RegistryEntry[];
  /** `Trigger`, for TRIGGER conditions. */
  combatTriggers: RegistryEntry[];
  /** `Subject`, a condition's subject. */
  condSubjects: RegistryEntry[];
};

export type RegistryEnumKey = keyof Registry;

const v = (value: string): RegistryEntry => ({ value, description: "" });

/**
 * A values-only fallback used until the backend responds (and if it ever
 * fails). The descriptions and the authoritative lists live on disk; this just
 * keeps dropdowns populated for the brief moment before the load resolves.
 */
export const DEFAULT_REGISTRY: Registry = {
  combatTags: [
    "AREA",
    "AUTO_TARGET",
    "BENEFICIAL",
    "BLEED",
    "BUFF",
    "BURN",
    "CONJURE",
    "CONTACT",
    "DEBUFF",
    "ELECTRIFIED",
    "HARMFUL",
    "HELPFUL",
    "PROJECTILE",
    "REQUIRES_TARGET",
    "SET_LOCATION",
  ].map(v),
  itemTags: [
    "CONSUMABLE",
    "HARMFUL",
    "HELPFUL",
    "REQUIRES_TARGET",
    "STACKABLE",
    "USABLE_IN_COMBAT",
    "USABLE_OUTSIDE_COMBAT",
  ].map(v),
  abilityShapes: ["POINT", "SPHERE", "CONE", "SELF"].map(v),
  rarities: ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC", "UNIQUE"].map(v),
  biomes: ["DESERT", "FOREST", "MOUNTAINS", "PLAINS", "SWAMP"].map(v),
  elements: ["PHYSICAL", "FIRE", "WATER", "ELECTRIC", "POISON", "FROST", "SHADOW"].map(v),
  creatureRarities: ["COMMON", "UNCOMMON", "RARE", "EPIC", "MYTHIC"].map(v),
  surfaces: ["BURNING", "WET", "ELECTRIFIED", "POISONED", "FROZEN"].map(v),
  combatMods: [
    "ABILITY_AP_COST",
    "ABILITY_MAX_NUM_CREATURE_TARGETS",
    "ABILITY_MAX_NUM_GROUND_TARGETS",
    "ABILITY_RADIUS",
    "ABILITY_RANGE",
    "ABILITY_SHAPE",
    "ABILITY_REPEAT_CAST",
    "ABILITY_AUTO_SELECT_ADDITIONAL_TARGETS",
    "CREATURE_MOVE_AP_COST",
    "CREATURE_STAT",
    "CREATURE_RESTRAINT_CAST_ABILITY",
    "CREATURE_RESTRAINT_MOVEMENT",
    "ELEMENT_CONVERSION",
    "ELEMENT_CONVERSION_DROP_REMAINDER",
    "DAMAGE_DONE",
    "DAMAGE_TAKEN",
    "HEALING_DONE",
    "HEALING_TAKEN",
    "ABILITY_HP_COST",
    "ABILITY_MIN_RANGE",
    "ABILITY_DISCIPLINE_OVERRIDE",
    "EFFECT_DURATION",
    "EFFECT_STRENGTH",
    "EFFECT_CHANCE",
    "SURFACE_DURATION",
    "STATUS_RESIST",
    "SHIELD_ON_OVERHEAL",
    "CREATURE_MAX_AP",
    "CREATURE_AP_RECOVERY",
  ].map(v),
  modScales: ["FLAT", "INCREASED", "MORE", "OVERRIDE"].map(v),
  modConditions: [
    "ELEMENT",
    "DISCIPLINE",
    "ABILITY_TAG",
    "TARGET_RELATION",
    "HEALTH_BELOW",
    "HEALTH_ABOVE",
    "HAS_EFFECT",
    "HAS_EFFECT_TAG",
    "DISTANCE_AT_MOST",
    "DISTANCE_AT_LEAST",
    "TRIGGER",
    "MOVED_THIS_TURN",
    "CHANCE",
  ].map(v),
  disciplines: [
    "MERCENARY",
    "ROGUE",
    "TRICKSTER",
    "CRUSADER",
    "PALADIN",
    "CLERIC",
    "DIVINER",
    "SORCERER",
    "NECROMANCER",
    "WARLOCK",
  ].map(v),
  creatureStats: [
    "HEALTH",
    "MAX_HEALTH",
    "ATTACK",
    "DEFENSE",
    "SPEED",
    "LUCK",
    "FIRE_DAMAGE",
    "FIRE_DEFENSE",
    "WATER_DAMAGE",
    "WATER_DEFENSE",
    "FROST_DAMAGE",
    "FROST_DEFENSE",
    "ELECTRIC_DAMAGE",
    "ELECTRIC_DEFENSE",
    "POISON_DAMAGE",
    "POISON_DEFENSE",
    "SHADOW_DAMAGE",
    "SHADOW_DEFENSE",
  ].map(v),
  targetRelations: ["FRIENDLY", "ENEMY", "SELF"].map(v),
  combatTriggers: ["HIT", "PERIODIC_EFFECT", "PROC", "REFLECT", "REDIRECT", "REPEAT", "COST"].map(
    v,
  ),
  condSubjects: ["CASTER", "TARGET"].map(v),
};

/**
 * Normalize free text into the registry's `UPPER_SNAKE_CASE` token form — the
 * shape every enum value uses. `"on fire!"` → `"ON_FIRE"`, `"fire-damage"` →
 * `"FIRE_DAMAGE"`. Returns "" for input with no usable characters.
 */
export function normalizeToken(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "_") // non-alphanumeric runs → a single underscore
    .replace(/^_+|_+$/g, "") // no leading/trailing underscores
    .toUpperCase();
}

export function loadRegistry(): Promise<Registry> {
  return invoke<Registry>("get_registry");
}

export function saveRegistry(registry: Registry): Promise<void> {
  // Arg key must match the Rust parameter name (new_registry → newRegistry).
  return invoke("save_registry", { newRegistry: registry });
}

type RegistryContextValue = {
  registry: Registry;
  loading: boolean;
  /** Persist a new registry; on success the context (and every dropdown) updates. */
  save: (next: Registry) => Promise<void>;
  /**
   * Append a value to one enum and persist, so a tag/option created inline (e.g.
   * from a tags field) becomes a first-class Registry entry everywhere. The
   * value is normalized to `UPPER_SNAKE_CASE`; adding an existing token is a
   * no-op. Returns the normalized token so the caller can store the same form.
   */
  addEnumValue: (key: RegistryEnumKey, value: string) => Promise<string>;
  reload: () => Promise<void>;
};

const RegistryContext = createContext<RegistryContextValue>({
  registry: DEFAULT_REGISTRY,
  loading: false,
  save: async () => {},
  addEnumValue: async (_key, value) => normalizeToken(value),
  reload: async () => {},
});

/**
 * Loads the registry once and shares it app-wide. Mount at the app root so the
 * edit forms (Data Tables dialog, Workbench data pane) and the Registry tab all
 * read the same values.
 */
export function RegistryProvider({ children }: { children: ReactNode }) {
  const [registry, setRegistry] = useState<Registry>(DEFAULT_REGISTRY);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setRegistry(await loadRegistry());
    } catch {
      // Keep whatever we have (defaults or last-loaded) so dropdowns still work.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = useCallback(async (next: Registry) => {
    await saveRegistry(next);
    setRegistry(next);
  }, []);

  const addEnumValue = useCallback(
    async (key: RegistryEnumKey, rawValue: string): Promise<string> => {
      const token = normalizeToken(rawValue);
      if (token && !registry[key].some((e) => e.value === token)) {
        await save({ ...registry, [key]: [...registry[key], { value: token, description: "" }] });
      }
      return token;
    },
    [registry, save],
  );

  const value = useMemo<RegistryContextValue>(
    () => ({ registry, loading, save, addEnumValue, reload }),
    [registry, loading, save, addEnumValue, reload],
  );

  return <RegistryContext.Provider value={value}>{children}</RegistryContext.Provider>;
}

export function useRegistry(): RegistryContextValue {
  return useContext(RegistryContext);
}

/** The plain value list for one enum — what a select/tags control needs. */
export function useEnumValues(key: RegistryEnumKey): string[] {
  const { registry } = useRegistry();
  return useMemo(() => registry[key].map((e) => e.value), [registry, key]);
}
