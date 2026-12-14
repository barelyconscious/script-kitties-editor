/**
 * Structured combat modifiers on talent nodes: the editor-side model, its
 * tolerant parse, and the rules that mirror how the game reads a modifier table
 * (worlds-cpp `CombatTypes.cpp`, `FCombatModifier::FromTable`).
 *
 * Enum values are stored as the game's Lua enum NAMES (`DAMAGE_DONE`, `ROGUE`),
 * never their numbers, so the editor file and `talents.json` stay readable and
 * survive enum reordering. The option lists come from the Registry
 * (`combatMods`, `modScales`, …); this module only knows which Registry list
 * each field draws from.
 *
 * @see design/talent_tree.md (Export)
 */

import type { RegistryEnumKey } from "@/lib/registry";

export type TalentCondition = {
  /** A `Cond` name, e.g. `DISCIPLINE`. */
  kind: string;
  /** `CASTER` | `TARGET`, or "" to leave it to the game's default (the
   *  modifier's owner on stat modifiers, the target otherwise; TA §4.5). */
  subject: string;
  /** Shape depends on the kind; see {@link condValueKind}. `null` for kinds
   *  that take no value. */
  value: string[] | number | null;
};

export type TalentModifier = {
  /** A `CombatMod` name, e.g. `DAMAGE_DONE`. */
  mod: string;
  /** A `Scale` name, or "" for flags that take no scale (restraints). */
  scale: string;
  value: number;
  /** A `Stats` name; only meaningful (and required) on `CREATURE_STAT`. */
  stat: string;
  conditions: TalentCondition[];
};

/** The three script blocks a modifier can live in. The game derives the block
 *  from the flag and warns when a modifier sits in the wrong one, so the editor
 *  keeps one flat list and groups it on export. */
export type ModifierStage = "baseModifiers" | "outgoing" | "incoming";

// Mirrors `FlagStage` in worlds-cpp CombatTypes.cpp (as of E8-6). Every flag
// not listed here is a Preflight flag and belongs in `baseModifiers`.
const OUTGOING_FLAGS = new Set([
  "SPELL_SCHOOL_CONVERSION",
  "SPELL_SCHOOL_CONVERSION_DROP_REMAINDER",
  "DAMAGE_DONE",
  "HEALING_DONE",
  "EFFECT_DURATION",
  "EFFECT_STRENGTH",
  "EFFECT_CHANCE",
  "SURFACE_DURATION",
  "SHIELD_ON_OVERHEAL",
]);
const INCOMING_FLAGS = new Set(["DAMAGE_TAKEN", "HEALING_TAKEN", "STATUS_RESIST"]);

export function flagStage(mod: string): ModifierStage {
  if (OUTGOING_FLAGS.has(mod)) return "outgoing";
  if (INCOMING_FLAGS.has(mod)) return "incoming";
  return "baseModifiers";
}

// Mirrors `IsNumericFlag` in CombatTypes.cpp: these need a scale and a value.
// The rest (restraints, shape, repeat, auto-targets, conversion, discipline
// override) are switches or carry their own extra fields.
const NUMERIC_FLAGS = new Set([
  "ABILITY_AP_COST",
  "ABILITY_MAX_NUM_CREATURE_TARGETS",
  "ABILITY_MAX_NUM_GROUND_TARGETS",
  "ABILITY_RADIUS",
  "ABILITY_RANGE",
  "CREATURE_MOVE_AP_COST",
  "CREATURE_STAT",
  "DAMAGE_DONE",
  "DAMAGE_TAKEN",
  "HEALING_DONE",
  "HEALING_TAKEN",
  "ABILITY_HP_COST",
  "ABILITY_MIN_RANGE",
  "EFFECT_DURATION",
  "EFFECT_STRENGTH",
  "EFFECT_CHANCE",
  "SURFACE_DURATION",
  "STATUS_RESIST",
  "SHIELD_ON_OVERHEAL",
  "CREATURE_MAX_AP",
  "CREATURE_AP_RECOVERY",
]);

export function isNumericFlag(mod: string): boolean {
  return NUMERIC_FLAGS.has(mod);
}

/** Flags whose extra fields (shape, repeat count, target selector, conversion
 *  masks, a discipline value) the inspector doesn't author. They are game-legal,
 *  but a node needing one should use a keystone script for now. */
export const SCRIPT_ONLY_FLAGS = new Set([
  "ABILITY_SHAPE",
  "ABILITY_REPEAT_CAST",
  "ABILITY_AUTO_SELECT_ADDITIONAL_TARGETS",
  "SPELL_SCHOOL_CONVERSION",
  "SPELL_SCHOOL_CONVERSION_DROP_REMAINDER",
  "ABILITY_DISCIPLINE_OVERRIDE",
]);

/**
 * How a condition kind's value is authored, following `ReadConditionValue`:
 * - `list` with `from`: enum names from that Registry list. Mask kinds
 *   (ELEMENT, DISCIPLINE, TARGET_RELATION) and TRIGGER are OR-ed any-of masks
 *   in the game, so a name outside the list can't load.
 * - `list` with `tags`: ABILITY_TAG and HAS_EFFECT_TAG. The game matches tags
 *   as free-form strings, so `from` only seeds suggestions (alongside the tags
 *   game data already uses) and an unlisted tag is a warning, not an error.
 * - `list` without `from`: free names (HAS_EFFECT takes effect ids).
 * - `number`: health fraction, tiles, or a 0..1 chance.
 * - `none`: no value (MOVED_THIS_TURN).
 */
export type CondValueKind =
  | { type: "list"; from?: RegistryEnumKey; tags?: true }
  | { type: "number"; hint: string }
  | { type: "none" };

const COND_VALUE: Record<string, CondValueKind> = {
  ELEMENT: { type: "list", from: "spellSchools" },
  DISCIPLINE: { type: "list", from: "disciplines" },
  TARGET_RELATION: { type: "list", from: "targetRelations" },
  TRIGGER: { type: "list", from: "combatTriggers" },
  ABILITY_TAG: { type: "list", from: "combatTags", tags: true },
  HAS_EFFECT_TAG: { type: "list", from: "combatTags", tags: true },
  HAS_EFFECT: { type: "list" },
  HEALTH_BELOW: { type: "number", hint: "Health fraction, 0.5 = 50%" },
  HEALTH_ABOVE: { type: "number", hint: "Health fraction, 0.5 = 50%" },
  DISTANCE_AT_MOST: { type: "number", hint: "Tiles" },
  DISTANCE_AT_LEAST: { type: "number", hint: "Tiles" },
  CHANCE: { type: "number", hint: "0 to 1" },
  MOVED_THIS_TURN: { type: "none" },
};

/** The value shape for a condition kind, or null for a kind the editor doesn't
 *  know (the export flags it). */
export function condValueKind(kind: string): CondValueKind | null {
  return COND_VALUE[kind] ?? null;
}

/** The empty value a condition gets when its kind changes. */
export function defaultCondValue(kind: string): TalentCondition["value"] {
  const k = condValueKind(kind);
  if (!k || k.type === "none") return null;
  return k.type === "number" ? 0 : [];
}

/** Flags that take a scale and a value: the numeric ones. Restraints are
 *  switches, and script-only flags aren't authored here. */
export function takesScaleAndValue(mod: string): boolean {
  return isNumericFlag(mod);
}

/** Switch a modifier to `mod`, clearing the fields the new flag doesn't read so
 *  a hidden stale stat, scale or value can't ride along into the export. */
export function withFlag(m: TalentModifier, mod: string): TalentModifier {
  const numeric = takesScaleAndValue(mod);
  return {
    ...m,
    mod,
    stat: mod === "CREATURE_STAT" ? m.stat : "",
    scale: numeric ? m.scale : "",
    value: numeric ? m.value : 0,
  };
}

/** Free-form tag token, as the game stores tags: trimmed and upper-cased with
 *  inner spaces as `_`. Unlike the Registry's `normalizeToken` it keeps `:`,
 *  so `IMMUNE:SHADOW` survives. */
export function normalizeTag(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "_");
}

export function newModifier(): TalentModifier {
  return { mod: "", scale: "", value: 0, stat: "", conditions: [] };
}

export function newCondition(): TalentCondition {
  return { kind: "", subject: "", value: null };
}

// ---------------------------------------------------------------------------
// Tolerant parse (the editor file may be hand-edited)
// ---------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

export function normCondition(raw: unknown): TalentCondition {
  const c = rec(raw);
  const kind = str(c.kind);
  const k = condValueKind(kind);
  let value: TalentCondition["value"] = null;
  if (Array.isArray(c.value)) value = c.value.map(String);
  else if (typeof c.value === "string") value = [c.value];
  else if (typeof c.value === "number") value = c.value;
  // Coerce to the kind's shape so the form never sees, e.g., a number on a list kind.
  if (k?.type === "list" && !Array.isArray(value)) value = [];
  if (k?.type === "number" && typeof value !== "number") value = 0;
  if (k?.type === "none") value = null;
  return { kind, subject: str(c.subject), value };
}

export function normModifier(raw: unknown): TalentModifier {
  const m = rec(raw);
  return {
    mod: str(m.mod),
    scale: str(m.scale),
    value: num(m.value),
    stat: str(m.stat),
    conditions: Array.isArray(m.conditions) ? m.conditions.map(normCondition) : [],
  };
}

/** Editor-file form: drop empty optional fields so a node's JSON stays short. */
export function serializeModifier(m: TalentModifier): Record<string, unknown> {
  return {
    mod: m.mod,
    ...(m.stat && m.mod === "CREATURE_STAT" ? { stat: m.stat } : {}),
    ...(m.scale ? { scale: m.scale } : {}),
    // A flag-less draft keeps its number; switch flags never carry one.
    ...(!m.mod || takesScaleAndValue(m.mod) ? { value: m.value } : {}),
    ...(m.conditions.length
      ? {
          conditions: m.conditions.map((c) => ({
            kind: c.kind,
            ...(c.value !== null ? { value: c.value } : {}),
            ...(c.subject ? { subject: c.subject } : {}),
          })),
        }
      : {}),
  };
}
