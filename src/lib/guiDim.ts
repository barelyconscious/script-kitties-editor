/**
 * guiDim — the game's strict parsing of layout values, mirrored for the editor.
 *
 * The game fails a screen's load on any malformed layout value (worlds-cpp
 * `design/gui/step2a_execution.md`, "Invalid GUI data fails the screen's load"),
 * so the editor parses with the same rules to preview what the game draws and to
 * refuse to save what the game would refuse to load. The sources of truth are
 * `worlds-cpp/XGUITypes.cpp` (`ParseField`, `SplitFields`, `ParseDim`,
 * `ParseInts`, `ParseDoubles`, `AnchorPoint`) and `XGUIRuntimeBinding.h`
 * (`ContainsBindingExpression`, `IsSingleParameterizedString`). The problem
 * strings match the game's so an author sees the same message in either place.
 *
 * Pure: no React, no IO.
 */

/** The largest pixel value (either sign) a layout field takes (`MAX_LAYOUT_PIXELS`). */
export const MAX_LAYOUT_PIXELS = 100000;
/** The largest relative fraction (either sign) a layout field takes (`MAX_LAYOUT_FRACTION`). */
export const MAX_LAYOUT_FRACTION = 1000;

/** What a Dim looks like, for messages (`DIM_FORMAT`). */
export const DIM_FORMAT = "4 comma-separated numbers: rel,rel,px,px";
/** What a size looks like, for messages (`SIZE_DIM_FORMAT`). */
export const SIZE_DIM_FORMAT =
  "4 comma-separated numbers: rel,rel,px,px, where a px can be auto when its rel is 0";

/** A parsed Dim: relative fractions and whole-pixel offsets. */
export type Dim = { rel1: number; rel2: number; abs1: number; abs2: number };

/** Which axes of a size say `auto` in their pixel slot. */
export type AutoAxes = { w: boolean; h: boolean };

// `std::from_chars` grammar: an optional leading minus (no plus), digits, and for
// doubles an optional fraction and exponent. `inf`/`nan` parse there and are then
// refused as not finite, which the second pattern catches for the message.
const INT_PATTERN = /^-?\d+$/;
const DOUBLE_PATTERN = /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const NON_FINITE_PATTERN = /^-?(inf|infinity|nan(\([A-Za-z0-9_]*\))?)$/i;

/**
 * One field (already trimmed) as the game reads it: "" on success with `out.value`
 * set, else the problem. Mirrors `ParseField<T>`.
 */
function parseField(field: string, int: boolean, out: { value: number }): string {
  const kind = int ? "a whole number" : "a number";
  if (!int && NON_FINITE_PATTERN.test(field)) return `'${field}' isn't a finite number`;
  if (field === "" || !(int ? INT_PATTERN : DOUBLE_PATTERN).test(field)) {
    return `'${field}' isn't ${kind}`;
  }
  const value = Number(field);
  const limit = int ? MAX_LAYOUT_PIXELS : MAX_LAYOUT_FRACTION;
  if (!Number.isFinite(value) || Math.abs(value) > limit) {
    return `'${field}' is out of range (at most ${limit} either way)`;
  }
  out.value = value;
  return "";
}

/**
 * Split on commas and trim each field, as `SplitFields` does. The game's
 * `UString::Split` returns nothing for "" and drops an empty last segment
 * ("1,2," has 2), so the counts here match its messages.
 */
function splitFields(str: string): string[] {
  if (str === "") return [];
  const fields = str.split(",").map(gameTrim);
  if (fields.length > 0 && fields[fields.length - 1] === "" && str.endsWith(",")) fields.pop();
  return fields;
}

/**
 * Trim as the game's `UString::Trim` does: only space, tab, newline, carriage
 * return, form feed and vertical tab. JS `trim()` also strips Unicode spaces such as
 * NBSP, which the game keeps (and then refuses as not a number).
 */
export function gameTrim(s: string): string {
  return s.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, "");
}

/** "field 3: 'abc' isn't a number", joined with "; " when several are bad. */
function noteField(errors: string[], index: number, problem: string): void {
  if (problem !== "") errors.push(`field ${index + 1}: ${problem}`);
}

/** The result of a strict parse: the values, or the game's problem text. */
export type ParseResult<T> = { ok: true; value: T } | { ok: false; problem: string };

function parseFields(str: string, count: number, int: boolean): ParseResult<number[]> {
  const fields = splitFields(str);
  if (fields.length !== count) {
    return { ok: false, problem: `has ${fields.length} comma-separated values, not ${count}` };
  }
  const errors: string[] = [];
  const values: number[] = [];
  fields.forEach((f, i) => {
    const out = { value: 0 };
    noteField(errors, i, parseField(f, int, out));
    values.push(out.value);
  });
  return errors.length > 0 ? { ok: false, problem: errors.join("; ") } : { ok: true, value: values };
}

/** Exactly `count` comma-separated whole numbers (`ParseInts`). */
export function parseInts(str: string, count: number): ParseResult<number[]> {
  return parseFields(str, count, true);
}

/** Exactly `count` comma-separated decimals (`ParseDoubles`). */
export function parseDoubles(str: string, count: number): ParseResult<number[]> {
  return parseFields(str, count, false);
}

/**
 * Parse `rel1,rel2,abs1,abs2` as the game's `ParseDim`. With `allowAuto` (a size)
 * a pixel slot may be `auto` when its axis's relative part is 0; the result then
 * says which axes are auto and reads that pixel part as 0.
 */
export function parseDim(
  str: string,
  allowAuto = false,
): ParseResult<{ dim: Dim; auto: AutoAxes }> {
  const fields = splitFields(str);
  if (fields.length !== 4) {
    return { ok: false, problem: `has ${fields.length} comma-separated values, not 4` };
  }
  const errors: string[] = [];
  const autoOnlyInPixels = "'auto' only goes in a size's pixel part (field 3 or 4)";
  const rel = [0, 0];
  const relOk = [false, false];
  for (const i of [0, 1]) {
    if (fields[i] === "auto") {
      noteField(errors, i, autoOnlyInPixels);
      continue;
    }
    const out = { value: 0 };
    const problem = parseField(fields[i], false, out);
    noteField(errors, i, problem);
    rel[i] = out.value;
    relOk[i] = problem === "";
  }
  const abs = [0, 0];
  const auto: AutoAxes = { w: false, h: false };
  for (const i of [2, 3]) {
    if (fields[i] !== "auto") {
      const out = { value: 0 };
      noteField(errors, i, parseField(fields[i], true, out));
      abs[i - 2] = out.value;
      continue;
    }
    if (!allowAuto) {
      noteField(errors, i, autoOnlyInPixels);
      continue;
    }
    if (relOk[i - 2] && rel[i - 2] !== 0) {
      noteField(
        errors,
        i,
        `'auto' needs this axis's relative part (field ${i - 1}) to be 0, since the size then comes from the content`,
      );
      continue;
    }
    if (i === 2) auto.w = true;
    else auto.h = true;
  }
  if (errors.length > 0) return { ok: false, problem: errors.join("; ") };
  return { ok: true, value: { dim: { rel1: rel[0], rel2: rel[1], abs1: abs[0], abs2: abs[1] }, auto } };
}

/** The anchor names and the parent point each stands for (`AnchorPoint`). */
export const ANCHOR_POINTS: Readonly<Record<string, readonly [number, number]>> = {
  "top-left": [0, 0],
  top: [0.5, 0],
  "top-right": [1, 0],
  left: [0, 0.5],
  center: [0.5, 0.5],
  right: [1, 0.5],
  "bottom-left": [0, 1],
  bottom: [0.5, 1],
  "bottom-right": [1, 1],
};

/** The anchor names in the game's order, for pickers and messages. */
export const ANCHOR_NAMES: readonly string[] = Object.keys(ANCHOR_POINTS);

/** The point an `anchor` names, or null for any other value. Case-sensitive, like the game. */
export function anchorPoint(name: string): readonly [number, number] | null {
  return ANCHOR_NAMES.includes(name) ? ANCHOR_POINTS[name] : null;
}

/**
 * Whether a value contains a binding expression: a `{` with a `}` after it
 * (`ContainsBindingExpression`). The game decides "static or bound" with this, so
 * `"a}{b"` is static and `"x{y}z"` is bound.
 */
export function containsBinding(value: string): boolean {
  const open = value.indexOf("{");
  const close = value.indexOf("}");
  return open !== -1 && close !== -1 && close > open;
}

/** Exactly one `{`, exactly one `}`, in that order (`IsSingleParameterizedString`). */
export function isSingleBinding(value: string): boolean {
  const count = (c: string) => value.split(c).length - 1;
  return count("{") === 1 && count("}") === 1 && containsBinding(value);
}

/** A single binding that is the whole value, `{$.w}` but not `{$.w}x`. */
export function isWholeBinding(value: string): boolean {
  return isSingleBinding(value) && value.startsWith("{") && value.endsWith("}");
}
