/**
 * guiBindingEval — the game's binding compiler and value formatting, ported so the
 * preview shows a bound attribute exactly as the game does.
 *
 * Ground truth: worlds-cpp `XGUIBinding.cpp` (`CompileBinding`, `ParseValue`,
 * `FBinding::Resolve`, `AppendNumber`) from XGUI v2 step 4a (bindings LLD §4). An
 * attribute such as `text="HP {$.hp|int}/{$.max|int}"` compiles into literal and
 * value segments; each value segment is a path with an optional `!` or formatter.
 * The shared corpus (`WorldsTest/fixtures/xgui_binding_corpus.json`, read by
 * `guiBindingCorpus.test.ts`) pins this module to the game's output.
 *
 * What's mirrored and how:
 *  - Compile errors use the game's wording, so the validator can report them as the
 *    loader does (`<Text> text="{$.n|bogus}": has an unknown formatter ...`).
 *  - Paths walk the sample data model as the game walks Lua tables made from it
 *    (JSON arrays are 1-based Lua arrays; a numeric step indexes an array only, a
 *    name step reads an object only; nothing indexes into a string).
 *  - Numbers print as the game prints them, not as JavaScript does: with no
 *    formatter, the shortest round-trip text in fixed notation, never an exponent
 *    (100000 is "100000", 1e-7 is "0.0000001"); `fixed:N` rounds the exact binary
 *    value half to even (2.5 → "2"), `int` and `pct` round half away from zero
 *    (`llround`), `upper`/`lower` change ASCII letters only (the C locale).
 *  - A whole number in the model counts as a Lua integer (the corpus's convention:
 *    "whole numbers are Lua integers"); JSON can't tell 3 from 3.0 apart anyway.
 *
 * One deliberate difference from the game: a path that doesn't resolve is reported
 * to the caller (`missing`), so the preview can keep its waiting-for-binding styling.
 * The value it evaluates to is still the game's (nil: empty text, false).
 *
 * Pure: no React, no DOM.
 */

/**
 * What a binding produces (`EBoundType`). Text joins any number of segments; texture
 * is text that takes no formatter or `!`; the rest take one segment and no literal text.
 */
export type BoundType =
  | "text"
  | "texture"
  | "bool"
  | "int"
  | "number"
  | "dimTable"
  | "colorKey"
  | "textAlign"
  | "data";

/** A text segment's formatter (`EFormatter`), without its argument. */
export type Formatter =
  | "int"
  | "floor"
  | "ceil"
  | "fixed"
  | "pct"
  | "thousands"
  | "upper"
  | "lower";

/** One step of a path: a name, or a 1-based whole-number index (`FBindingStep`). */
export type PathStep = { kind: "key"; key: string } | { kind: "index"; index: number };

/** A compiled path: the scope it starts from (`$`, `$item`, `$packs`, …) and its steps. */
export type BindingPath = {
  scope: string;
  steps: PathStep[];
  /** The path as written (`$.hp`), without `!` or the formatter. */
  source: string;
};

/** A compiled segment: literal text, or a value (`FBindingSegment`). */
export type BindingSegment =
  | { kind: "literal"; text: string }
  | {
      kind: "value";
      /** `{!path}`: the value's truthiness, negated. */
      negate: boolean;
      formatter: Formatter | null;
      /** fixed:N's N (0 to 10); 0 for other formatters. */
      digits: number;
      path: BindingPath;
      /** The text between the braces, as written (`!$.v`, `$.n|fixed:1`). */
      inner: string;
    };

export type CompileResult =
  | { ok: true; segments: BindingSegment[] }
  | { ok: false; problem: string };

const FORMATTERS: readonly Formatter[] = [
  "int",
  "floor",
  "ceil",
  "fixed",
  "pct",
  "thousands",
  "upper",
  "lower",
];

const EXPECTED_FORMATTERS = "expected int, floor, ceil, fixed:N, pct, thousands, upper or lower";

/** `TypeName`: how a load error names what a whole-value attribute takes. */
function typeName(type: BoundType): string {
  switch (type) {
    case "text":
      return "text";
    case "texture":
      return "a texture path";
    case "bool":
      return "a condition (true or false)";
    case "int":
      return "a whole number";
    case "number":
      return "a number";
    case "dimTable":
      return "a table of 4 numbers (rel, rel, px, px)";
    case "colorKey":
      return "a colour (a palette name or r,g,b,a)";
    case "textAlign":
      return "LEFT, CENTER or RIGHT";
    case "data":
      return "data";
  }
}

/**
 * `std::from_chars` into an int: an optional `-`, then digits, all of the text, in
 * int range. Undefined when it doesn't parse that way (`+1`, ` 1`, `1.0`, `1e3`).
 */
function fromCharsInt(text: string): number | undefined {
  if (!/^-?\d+$/.test(text)) return undefined;
  const value = Number(text);
  if (value < -2147483648 || value > 2147483647) return undefined;
  return value;
}

/**
 * One path part as a step (`ParseValue`): a whole number that fits an int
 * (`std::from_chars`) indexes; anything else, `99999999999` included, is a name.
 */
export function pathStepOf(part: string): PathStep {
  const index = fromCharsInt(part);
  return index !== undefined ? { kind: "index", index } : { kind: "key", key: part };
}

/**
 * `UString::Split`: the parts between each `.`, dropping one trailing empty part, so
 * `$.` is the scope alone and `$.a..b` keeps its empty middle part.
 */
function splitPath(text: string): string[] {
  if (text === "") return [];
  const parts = text.split(".");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** `ParseValue`: one value segment's text (between the braces). "" on success. */
function parseValue(inner: string): { problem: string } | { segment: BindingSegment } {
  let rest = inner;
  let negate = false;
  if (rest.startsWith("!")) {
    negate = true;
    rest = rest.slice(1);
  }
  const bar = rest.indexOf("|");
  const pathText = bar === -1 ? rest : rest.slice(0, bar);
  const formatText = bar === -1 ? "" : rest.slice(bar + 1);
  if (pathText === "") {
    return { problem: "has an empty binding (expected a path such as {$.name})" };
  }
  const parts = splitPath(pathText);
  if (parts.length === 0) return { problem: `has the path '${pathText}', which names nothing` };
  const steps: PathStep[] = [];
  for (const part of parts.slice(1)) {
    if (part === "") return { problem: `has an empty name in the path '${pathText}'` };
    steps.push(pathStepOf(part));
  }
  const path: BindingPath = { scope: parts[0], steps, source: pathText };

  let formatter: Formatter | null = null;
  let digits = 0;
  if (bar !== -1) {
    const colon = formatText.indexOf(":");
    const name = colon === -1 ? formatText : formatText.slice(0, colon);
    const arg = colon === -1 ? "" : formatText.slice(colon + 1);
    formatter = FORMATTERS.find((f) => f === name) ?? null;
    if (formatter === null) {
      return { problem: `has an unknown formatter '${formatText}' (${EXPECTED_FORMATTERS})` };
    }
    if (formatter === "fixed") {
      const n = fromCharsInt(arg);
      if (colon === -1 || n === undefined || n < 0 || n > 10) {
        return {
          problem: `has '${formatText}', but fixed needs a number of decimals from 0 to 10 (fixed:2)`,
        };
      }
      digits = n;
    } else if (colon !== -1) {
      return {
        problem: `has '${formatText}', but ${name} takes no argument (${EXPECTED_FORMATTERS})`,
      };
    }
    if (negate) {
      return {
        problem: `has both ! and the formatter '${formatText}'; ! gives true or false, which formatters don't take`,
      };
    }
  }
  return { segment: { kind: "value", negate, formatter, digits, path, inner } };
}

/**
 * Compile an attribute value holding at least one binding as a `type` binding
 * (`CompileBinding`). Literal braces are written `{{` and `}}`. On failure, `problem`
 * is the game's load-error text for the attribute.
 */
export function compileBinding(source: string, type: BoundType): CompileResult {
  const segments: BindingSegment[] = [];
  let literal = "";
  let values = 0;
  const flush = () => {
    if (literal === "") return;
    segments.push({ kind: "literal", text: literal });
    literal = "";
  };
  for (let i = 0; i < source.length; ) {
    const c = source[i];
    if (c !== "{" && c !== "}") {
      literal += c;
      i += 1;
      continue;
    }
    if (i + 1 < source.length && source[i + 1] === c) {
      literal += c;
      i += 2;
      continue;
    }
    if (c === "}") {
      return { ok: false, problem: "has a } that closes nothing (write }} for a literal brace)" };
    }
    const close = source.indexOf("}", i + 1);
    if (close === -1) {
      return { ok: false, problem: "has a { that isn't closed (write {{ for a literal brace)" };
    }
    const inner = source.slice(i + 1, close);
    if (inner.includes("{")) {
      return { ok: false, problem: "has a { inside a binding (write {{ for a literal brace)" };
    }
    flush();
    const parsed = parseValue(inner);
    if ("problem" in parsed) return { ok: false, problem: parsed.problem };
    segments.push(parsed.segment);
    values += 1;
    i = close + 1;
  }
  flush();

  if (type === "text") return { ok: true, segments };
  if (type === "texture") {
    for (const seg of segments) {
      if (seg.kind !== "value") continue;
      if (seg.formatter !== null) {
        return {
          ok: false,
          problem: `has a formatter in {${seg.path.source}}, but a texture takes its bound text as it is; formatters only go in text`,
        };
      }
      if (seg.negate) {
        return {
          ok: false,
          problem: `uses ! in {!${seg.path.source}}, which only goes in text and conditions, but this takes ${typeName(type)}`,
        };
      }
    }
    return { ok: true, segments };
  }
  const what = typeName(type);
  if (values === 0) return { ok: false, problem: `has no binding, but takes ${what} from one` };
  if (values > 1) return { ok: false, problem: `binds ${values} values, but takes one: ${what}` };
  if (segments.length !== 1) {
    return {
      ok: false,
      problem: `has text around its binding, but takes the bound value alone: ${what}`,
    };
  }
  const only = segments[0];
  if (only.kind === "value" && only.formatter !== null) {
    return {
      ok: false,
      problem: `has a formatter, but takes the bound value as it is (${what}); formatters only go in text`,
    };
  }
  if (only.kind === "value" && only.negate && type !== "bool") {
    return {
      ok: false,
      problem: `uses !, which only goes in text and conditions, but this takes ${what}`,
    };
  }
  return { ok: true, segments };
}

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

/**
 * Where a binding's scopes come from: the value at the root of a scope (`$` is the
 * view model, `$item` a list cell's item, `$packs` a List's published counts), or
 * undefined when the scope doesn't exist there.
 */
export type ScopeRoots = (scope: string) => unknown;

/** A resolved value plus whether the path stopped short (the editor's waiting cue). */
export type Leaf = { value: unknown; missing: boolean };

/** Whether a value is a Lua table as the model turns into one (an object or array). */
function isTable(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === "object";
}

/** Own-property check that works regardless of the TS lib target. */
function hasOwn(obj: object, key: string): boolean {
  // biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs es2022 lib; the build's tsc target is lower.
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Walk `steps` from `root` as the game walks a Lua table made from the model (`Walk`):
 * a numeric step indexes an array (1-based), a name step reads an object's own key.
 * Anything else, a step into a string or number included, reads as nil. `missing` is
 * true when a step found nothing; a final step landing on `null` isn't missing.
 */
export function walkSteps(root: unknown, steps: readonly PathStep[]): Leaf {
  let cur: unknown = root;
  for (const step of steps) {
    if (!isTable(cur)) return { value: undefined, missing: true };
    if (step.kind === "index") {
      if (!Array.isArray(cur) || step.index < 1 || step.index > cur.length) {
        return { value: undefined, missing: true };
      }
      cur = cur[step.index - 1];
    } else {
      if (Array.isArray(cur) || !hasOwn(cur, step.key)) return { value: undefined, missing: true };
      cur = (cur as Record<string, unknown>)[step.key];
    }
  }
  return { value: cur, missing: false };
}

/** Resolve a compiled path against the scope roots. */
export function resolvePath(path: BindingPath, roots: ScopeRoots): Leaf {
  const root = roots(path.scope);
  if (root === undefined) return { value: undefined, missing: true };
  return walkSteps(root, path.steps);
}

/**
 * How the evaluators below look a path up. {@link rootsResolver} walks scope roots;
 * the preview passes one that asks its `ResolveScope` (`guiBinding.ts`).
 */
export type PathResolver = (path: BindingPath) => Leaf;

/** A {@link PathResolver} over scope roots. */
export function rootsResolver(roots: ScopeRoots): PathResolver {
  return (path) => resolvePath(path, roots);
}

/** Lua truthiness (`Truthy`): nil and false are false, everything else true. */
export function truthy(value: unknown): boolean {
  return !(value === undefined || value === null || value === false);
}

/** Whether a model value is a Lua integer (a whole number, per the corpus). */
function isLuaInteger(value: number): boolean {
  return Number.isInteger(value);
}

/** `FitsWhole`: rounding to a whole number needs it to fit a long long. */
function fitsWhole(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) < 9.0e18;
}

/** A whole-valued double as `std::to_chars(long long)` prints it (exact digits). */
function wholeText(value: number): string {
  return BigInt(value).toString();
}

/** `std::llround`: nearest, halves away from zero. */
function llround(value: number): number {
  const r = Math.round(Math.abs(value));
  return value < 0 ? -r : r;
}

/** inf, -inf and nan as MSVC's `std::to_chars` prints them. */
function nonFiniteText(value: number): string {
  if (Number.isNaN(value)) return "nan";
  return value < 0 ? "-inf" : "inf";
}

/** The shortest round-trip digits of |value| (no sign, no point) and its exponent. */
function shortestDigits(value: number): { digits: string; exp: number } {
  const [mantissa, exp] = Math.abs(value).toExponential().split("e");
  return { digits: mantissa.replace(".", ""), exp: Number(exp) };
}

/** |value| in fixed notation from its shortest digits; integers print exactly. */
function shortestFixed(value: number): string {
  const abs = Math.abs(value);
  // An integral double prints its exact digits: of two texts the same length, C++
  // picks the one closest to the value, and past 2^53 the shortest digits padded
  // with zeros aren't the value (2^70 is 1180591620717411303424).
  if (Number.isInteger(abs)) return wholeText(abs);
  const { digits, exp } = shortestDigits(abs);
  if (exp >= 0) return `${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
  return `0.${"0".repeat(-exp - 1)}${digits}`;
}

/**
 * A number with no formatter (`AppendDefaultNumber`): the shortest text that reads
 * back as the same double, in FIXED notation (`std::to_chars(..., chars_format::fixed)`).
 * A whole number prints as a plain integer at any size, its double's exact digits
 * (100000 is "100000", 2^70 is "1180591620717411303424", 1e21 all 22 digits); a
 * fraction never takes an exponent (1e-7 is "0.0000001", 1/3 is
 * "0.3333333333333333"). -0 is "0", any NaN "nan", infinities "inf" and "-inf".
 * JavaScript's `String()` switches to exponents from 1e21 and below 1e-6, and
 * `toFixed` rounds to a fixed count, so neither gives this.
 */
export function formatDefaultNumber(value: number): string {
  if (!Number.isFinite(value)) return nonFiniteText(value);
  if (value === 0) return "0";
  return (value < 0 ? "-" : "") + shortestFixed(value);
}

/** The exact value of a finite double as numerator / 2^shift (both BigInt, num ≥ 0). */
function exactBinary(value: number): { num: bigint; shift: bigint } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(value));
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const biased = (hi >>> 20) & 0x7ff;
  const fraction = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  const mantissa = biased === 0 ? fraction : fraction | (1n << 52n);
  const exp = (biased === 0 ? 1 : biased) - 1075;
  return exp >= 0
    ? { num: mantissa << BigInt(exp), shift: 0n }
    : { num: mantissa, shift: BigInt(-exp) };
}

/**
 * `fixed:N`: `std::to_chars(value, chars_format::fixed, N)`, which rounds the exact
 * binary value and breaks an exact tie to even (2.5 → "2", 3.5 → "4"); JavaScript's
 * `toFixed` breaks it upwards. A negative value keeps its sign even when it rounds
 * to zero (-0.4 → "-0"), as printf does.
 */
export function formatFixed(value: number, digits: number): string {
  // nan and inf take the default text, as in the game.
  if (!Number.isFinite(value)) return formatDefaultNumber(value);
  const sign = value < 0 || Object.is(value, -0) ? "-" : "";
  const { num, shift } = exactBinary(value);
  const scaled = num * 10n ** BigInt(digits);
  const denominator = 1n << shift;
  let q = scaled / denominator;
  const twice = (scaled % denominator) * 2n;
  if (twice > denominator || (twice === denominator && q % 2n === 1n)) q += 1n;
  let text = q.toString().padStart(digits + 1, "0");
  if (digits > 0) text = `${text.slice(0, text.length - digits)}.${text.slice(-digits)}`;
  return sign + text;
}

/**
 * `thousands`: the default number text ({@link formatDefaultNumber}) with the digits
 * before the point grouped in threes: 1250.5 → "1,250.5", -1234567.5 →
 * "-1,234,567.5", 1e21 → all 22 digits grouped. nan and inf have nothing to group.
 */
export function formatThousands(value: number): string {
  const text = formatDefaultNumber(value);
  const sign = text.startsWith("-") ? "-" : "";
  const body = text.slice(sign.length);
  const point = body.indexOf(".");
  const whole = point === -1 ? body : body.slice(0, point);
  if (!/^\d+$/.test(whole)) return text;
  const rest = point === -1 ? "" : body.slice(point);
  let grouped = "";
  for (let i = 0; i < whole.length; i += 1) {
    if (i > 0 && (whole.length - i) % 3 === 0) grouped += ",";
    grouped += whole[i];
  }
  return sign + grouped + rest;
}

/** `AppendNumber`: a number under a formatter (or none). */
export function formatNumber(value: number, formatter: Formatter | null, digits: number): string {
  switch (formatter) {
    case "int":
      if (fitsWhole(value)) return wholeText(llround(value));
      break;
    case "floor":
      if (fitsWhole(value)) return wholeText(Math.floor(value));
      break;
    case "ceil":
      if (fitsWhole(value)) return wholeText(Math.ceil(value));
      break;
    case "fixed":
      return formatFixed(value, digits);
    case "pct":
      if (fitsWhole(value * 100)) return `${wholeText(llround(value * 100))}%`;
      break;
    case "thousands":
      return formatThousands(value);
    default:
      break;
  }
  return formatDefaultNumber(value);
}

/** ASCII-only case change, as `std::toupper`/`std::tolower` in the C locale. */
function asciiCase(text: string, upper: boolean): string {
  return upper
    ? text.replace(/[a-z]/g, (c) => c.toUpperCase())
    : text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * One value segment as text (`FBinding::Resolve`, the text case): `!` gives "true" or
 * "false"; nil shows nothing; a boolean shows "true"/"false"; a number goes through
 * its formatter; a string shows as it is (a numeric formatter leaves it alone); a
 * table shows nothing. `upper`/`lower` then change what was shown.
 */
export function segmentText(
  seg: Extract<BindingSegment, { kind: "value" }>,
  value: unknown,
): string {
  if (seg.negate) return truthy(value) ? "false" : "true";
  let shown = "";
  if (typeof value === "boolean") shown = value ? "true" : "false";
  else if (typeof value === "number") shown = formatNumber(value, seg.formatter, seg.digits);
  else if (typeof value === "string") shown = value;
  if (seg.formatter === "upper") return asciiCase(shown, true);
  if (seg.formatter === "lower") return asciiCase(shown, false);
  return shown;
}

/** The result of evaluating compiled text: the game's text, and which segments missed. */
export type TextEval = {
  /** What the game shows. */
  text: string;
  /** Each value segment's resolved leaf, in order. */
  leaves: Leaf[];
};

/** Evaluate compiled text segments against the scope roots. */
export function evaluateText(segments: readonly BindingSegment[], resolve: PathResolver): TextEval {
  let text = "";
  const leaves: Leaf[] = [];
  for (const seg of segments) {
    if (seg.kind === "literal") {
      text += seg.text;
      continue;
    }
    const leaf = resolve(seg.path);
    leaves.push(leaf);
    text += segmentText(seg, leaf.value);
  }
  return { text, leaves };
}

/**
 * The value of a one-segment binding (a whole-value attribute, a condition, a List's
 * `items`): the bound value as the game reads it, and whether it missed. Expects a
 * binding compiled as a whole-value type; a condition's `!` is applied by
 * {@link evaluateBool}, not here.
 */
export function evaluateWhole(segments: readonly BindingSegment[], resolve: PathResolver): Leaf {
  const seg = segments[0];
  if (seg === undefined || seg.kind !== "value") return { value: undefined, missing: true };
  return resolve(seg.path);
}

/** A condition (`visible`, `if`, `enabled`…): Lua truthiness of the value, `!` negating. */
export function evaluateBool(
  segments: readonly BindingSegment[],
  resolve: PathResolver,
): { value: boolean; missing: boolean } {
  const seg = segments[0];
  if (seg === undefined || seg.kind !== "value") return { value: false, missing: true };
  const leaf = resolve(seg.path);
  return { value: truthy(leaf.value) !== seg.negate, missing: leaf.missing };
}

/**
 * A number used as a whole number (`AsWhole`, an `Int` binding): an integer as it is,
 * a float rounded half away from zero, clamped to ±9e18 first. Anything that isn't a
 * number reads 0, as the game reads it (and logs).
 */
export function asWhole(value: unknown): number {
  if (typeof value !== "number") return 0;
  if (isLuaInteger(value) || !Number.isFinite(value)) return value;
  const limit = 9.0e18;
  if (value >= limit) return limit;
  if (value <= -limit) return -limit;
  return llround(value);
}

/**
 * `ParseColorKey`: exactly four comma-separated parts (one trailing empty part
 * dropped) are r,g,b,a, each a trimmed whole number taken modulo 256 (an unsigned
 * char), or 0 when it isn't one; anything else is a palette name, or transparent
 * black when the palette hasn't one. Returns "r,g,b,a".
 */
export function parseColorKey(key: string, palette: Readonly<Record<string, string>>): string {
  const parts: string[] = [];
  if (key !== "") {
    let start = 0;
    while (parts.length < 5) {
      const comma = key.indexOf(",", start);
      if (comma === -1) {
        if (start < key.length) parts.push(key.slice(start));
        break;
      }
      parts.push(key.slice(start, comma));
      start = comma + 1;
    }
  }
  if (parts.length === 4) {
    return parts
      .map((p) => {
        const n = fromCharsInt(p.trim());
        return n === undefined ? 0 : ((n % 256) + 256) % 256;
      })
      .join(",");
  }
  return palette[key] ?? "0,0,0,0";
}

/**
 * `std::from_chars` into a double over the whole text (`chars_format::general`): an
 * optional `-` (no `+`, no spaces), then digits with an optional point and exponent,
 * or `inf`, `infinity` or `nan`. Undefined when the text isn't all one number, so
 * " 2", "+2" and "0x2" aren't numbers and "inf" is.
 */
export function fromCharsDouble(text: string): number | undefined {
  const m =
    /^(-?)(?:(inf(?:inity)?)|(nan(?:\([A-Za-z0-9_]*\))?)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?))$/i.exec(
      text,
    );
  if (!m) return undefined;
  const sign = m[1] === "-" ? -1 : 1;
  if (m[2]) return sign * Number.POSITIVE_INFINITY;
  if (m[3]) return Number.NaN;
  return sign * Number(m[4]);
}

/** A text alignment value (`TextAlign`): "CENTER" or "RIGHT" as written, else LEFT. */
export function textAlignOf(value: unknown): "LEFT" | "CENTER" | "RIGHT" {
  if (value === "CENTER" || value === "RIGHT") return value;
  return "LEFT";
}

// ---------------------------------------------------------------------------
// Attribute bindings (load checks)
// ---------------------------------------------------------------------------

/** How a bound attribute is shaped (`EAttrShape`): its binding type, or a Dim/colour. */
type AttrShape = "bool" | "int" | "text" | "texture" | "textAlign" | "color" | "dim";

/** The attributes `FAttributeBinding::Compile` takes, by name, and their shape. */
const ATTR_SHAPES: Readonly<Record<string, AttrShape>> = {
  visible: "bool",
  enabled: "bool",
  selected: "bool",
  wrap: "bool",
  defaultFocus: "bool",
  borderSize: "int",
  fontSize: "int",
  texture: "texture",
  text: "text",
  binding: "text",
  confirmLabel: "text",
  textAlign: "textAlign",
  backgroundColor: "color",
  color: "color",
  borderColor: "color",
  position: "dim",
  size: "dim",
};

/** `UString::IsInt`: the whole text is a whole number (`std::from_chars`). */
export function isInt(text: string): boolean {
  return fromCharsInt(text) !== undefined;
}

/**
 * `UString::Split(text, ',')`: nothing for "", and one trailing empty part dropped.
 */
export function splitCommas(text: string): string[] {
  if (text === "") return [];
  const parts = text.split(",");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/**
 * Compile a bound attribute's value as the element will (`FAttributeBinding::Compile`):
 * "" when it compiles, else the game's problem text. `parseNumber` checks a static
 * Dim field (`ParseDoubles`/`ParseInts` with one value), returning its problem or "".
 * An attribute the game doesn't bind compiles as text.
 */
export function compileAttribute(
  attr: string,
  value: string,
  parseNumber: (field: string, int: boolean) => string,
): string {
  const shape = ATTR_SHAPES[attr] ?? "text";
  const whole = (type: BoundType): string => {
    const r = compileBinding(value, type);
    return r.ok ? "" : r.problem;
  };
  switch (shape) {
    case "bool":
      return whole("bool");
    case "int":
      return whole("int");
    case "text":
      return whole("text");
    case "texture":
      return whole("texture");
    case "textAlign":
      return whole("textAlign");
    default:
      break;
  }
  if (!value.includes(",")) return whole(shape === "color" ? "colorKey" : "dimTable");
  // Field by field: a Dim's fields are trimmed and parsed like a static Dim's; a
  // colour's aren't trimmed and are whole numbers.
  let fields = splitCommas(value);
  if (shape === "dim")
    fields = fields.map((f) => f.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, ""));
  if (fields.length !== 4) return `has ${fields.length} comma-separated values, not 4`;
  const problems: string[] = [];
  fields.forEach((field, i) => {
    const int = !(shape === "dim" && i < 2);
    let problem = "";
    const open = field.indexOf("{");
    const close = field.indexOf("}");
    if (!(open !== -1 && close !== -1 && close > open)) {
      if (shape === "color")
        problem = isInt(field) ? "" : `'${field}' isn't a whole number or a binding`;
      else problem = parseNumber(field, int);
    } else {
      const r = compileBinding(field, int ? "int" : "number");
      problem = r.ok ? "" : r.problem;
    }
    if (problem !== "") problems.push(`field ${i + 1}: ${problem}`);
  });
  return problems.join("; ");
}
