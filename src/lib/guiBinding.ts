/**
 * guiBinding — the pure, unit-testable render-time value resolver for the XGUI
 * preview (F3).
 *
 * A `GuiNode`'s attributes are stored verbatim as raw strings (see `guiNode.ts`):
 * a value may be a LITERAL (`"0.5"`, `"185,178,165,255"`, `"TextDefault"`) or a
 * BINDING (`"{healthRatio}"`, `"Health: {health}/{maxHealth}"`). This module
 * turns those raw strings into the concrete values the renderer paints, applying
 * the design's resolution order:
 *
 *   1. a `{token}` binds from the data model
 *        - whole-value for TYPED props (colors, numbers, booleans, a single
 *          position/size field): the token must be the ENTIRE value, e.g.
 *          `backgroundColor="{barColor}"`, `visible="{isOpen}"`;
 *        - interpolation for STRING props (`text`, `texture`): tokens embedded
 *          in a string are substituted in place, e.g.
 *          `text="Health: {health}/{maxHealth}"` → `"Health: 15/25"`.
 *   2. a PALETTE NAME (a bare identifier matching a palette key) resolves to its
 *      color code — applies to color props only.
 *   3. otherwise the value is a LITERAL, passed through unchanged.
 *
 * Compound `position`/`size` resolve PER FIELD: each of the four comma-separated
 * fields is independently a `{token}` (whole-value bind) or a literal, e.g.
 * `size="{healthRatio},1,0,0"` binds scale-x and leaves the rest literal.
 *
 * UNRESOLVED tokens (a `{token}` with no matching model field, or a palette name
 * that the palette doesn't define) render LITERALLY-BUT-STYLED — the "waiting for
 * a binding" affordance. This module's job is to REPORT whether a value resolved;
 * the styling lives in the renderer.
 *
 * SCOPE: resolution follows the XGUI binding grammar (three scopes, each with a
 * dotted field-access and a whole-object form):
 *
 *   - **View / local** — `$.` prefix. `{$.creature.sprite}` walks the component's
 *     model by dotted path; `{$.}` is the whole model. Valid anywhere (see
 *     {@link viewScope}).
 *   - **Grid item** — bare (no prefix). `{sprite}` reads the CURRENT GridLayout
 *     item; `{.}` is the whole item. Valid ONLY inside a GridLayout child — a bare
 *     token anywhere else names a scope that doesn't exist, which the game reads as
 *     nil (empty text, false), and so does the preview. Inside a grid child the item and View frames are BOTH live at
 *     once, so `{sprite}` hits the item AND `{$.x}` still reaches the View model
 *     (see {@link gridItemScope}).
 *   - **Named** — `$name.` prefix. `{$app.theme}` / `{$app.}` reach an ancestor
 *     frame published under `name`. Recognized but DEFERRED (zero shipped usage,
 *     no ancestor to resolve against in an isolated preview) — always unresolved,
 *     never a crash.
 *
 * Every resolve entry point takes a {@link ResolveScope} — an opaque lookup of
 * token → value — rather than a bare object, so the resolution rules stay
 * independent of how the lookup is sourced (View frame, grid item, or a composite
 * of the two).
 *
 * This module is PURE (no React, no DOM, no palette fetching). Palette fetching
 * is the caller's job (it passes a resolved palette map in); see `guiPalette.ts`
 * for the module-cached fetch hook.
 *
 * @see design/xgui_ta.md — "Data binding (`{token}` on properties)" and
 *   "Colors and the palette".
 */

import {
  asWhole,
  type BindingPath,
  type BoundType,
  compileBinding,
  evaluateWhole,
  formatDefaultNumber,
  isInt,
  type Leaf,
  parseColorKey,
  pathStepOf,
  segmentText,
  splitCommas,
  textAlignOf,
  truthy,
  walkSteps,
} from "./guiBindingEval";
import { containsBinding } from "./guiDim";

/**
 * A resolution scope: the lookup a `{token}` resolves against — a View frame (see
 * {@link viewScope}), a composite grid-item frame ({@link gridItemScope}), or an
 * empty-cell frame ({@link emptyItemScope}). The resolver only ever calls
 * `lookup(token)`, so the rules here stay independent of how the lookup is sourced.
 *
 * `lookup` returns the bound value for a token body (the text BETWEEN the braces,
 * e.g. `"$.creature.name"` for `{$.creature.name}`), or `undefined` when the token
 * is unbound. The scope interprets the binding grammar (`$.`/bare/`.`/`$name.`); the
 * returned value is stringified by the resolver for interpolation/whole-value use.
 */
export type ResolveScope = {
  lookup(token: string): unknown;
};

/** A resolved palette: a flat `name → "r,g,b,a"` color-code map. */
export type Palette = Record<string, string>;

/** Own-property check that works regardless of the TS lib target (`Object.hasOwn` is es2022). */
function hasOwn(obj: object, key: string): boolean {
  // biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs es2022 lib; the build's tsc target is lower.
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * The binding grammar parsed from the text BETWEEN a token's braces: which frame it
 * names (`view`/`item`/`named`) and the dotted path into that frame (an empty path
 * is the whole-object form).
 *
 * Exported so the model scaffold (`guiModelScaffold.ts`) classifies tokens through
 * the SAME grammar the resolver binds against — one grammar, one classifier.
 */
export type ScopeRef =
  | { frame: "view"; path: string[] }
  | { frame: "item"; path: string[] }
  | { frame: "named"; name: string; path: string[] };

/**
 * Parse a token body into a {@link ScopeRef}. Pure string grammar — no model access:
 *
 *   `$.`              → view, whole   (path `[]`)
 *   `$.creature.name` → view, path `["creature","name"]`
 *   `$app.theme`      → named "app", path `["theme"]`
 *   `$app.`           → named "app", whole (path `[]`)
 *   `.`               → item, whole   (path `[]`)
 *   `sprite`          → item, path `["sprite"]`
 *
 * `$.` (view) is distinguished from `$name.` (named) by the character after `$`: a
 * dot means the anonymous View frame, anything else starts a scope name.
 */
export function parseScopeRef(token: string): ScopeRef {
  // Split as the game's ParseValue splits, with nothing trimmed: `{ $.hp }` names the
  // scope " $", which no frame has, so it reads as nil there too.
  if (token === ".") return { frame: "item", path: [] };
  const parts = splitPath(token);
  const scope = parts[0] ?? "";
  const path = parts.slice(1);
  if (scope === "$") return { frame: "view", path };
  if (scope.startsWith("$")) return { frame: "named", name: scope.slice(1), path };
  return { frame: "item", path: parts };
}

/**
 * Split a dotted path body into keys as the game does (`UString::Split`): one trailing
 * empty part is dropped, so `""` (the whole-object form) is `[]`.
 */
function splitPath(body: string): string[] {
  if (body === "") return [];
  const parts = body.split(".");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/**
 * Walk `root` by a dotted path the way the game walks the Lua tables the model becomes
 * ({@link walkSteps}): a numeric key indexes an array, 1-based; a name reads an
 * object's own key. An empty path yields `root` itself (the whole-object form). A key
 * that finds nothing yields `undefined` (→ unresolved).
 */
function walkPath(root: unknown, path: string[]): unknown {
  const leaf = walkSteps(root, path.map(pathStepOf));
  return leaf.missing ? undefined : leaf.value;
}

/**
 * Layer NAMED frames over a scope: `{$item.name}` reads `named.item`, `{$index}` reads
 * `named.index`, and so on; any other token goes to `base`. A `<List>` cell uses this
 * for `$item`, `$index` and `$selected`, and a List's enclosing view for `$<id>` (its
 * `count`, `pageCount` and `page`). Names are given without the `$`.
 */
export function namedScope(
  base: ResolveScope,
  named: Readonly<Record<string, unknown>>,
): ResolveScope {
  return {
    lookup(token: string): unknown {
      const ref = parseScopeRef(token);
      if (ref.frame === "named" && hasOwn(named, ref.name)) {
        return walkPath(named[ref.name], ref.path);
      }
      return base.lookup(token);
    },
  };
}

/**
 * Build a {@link ResolveScope} for a `<View>` frame — the component's own data
 * model. This is the default scope for every component and for anything OUTSIDE a
 * GridLayout child.
 *
 *   - `{$.a.b}` → `model.a.b` (dotted walk); `{$.}` → the whole model.
 *   - bare `{x}` / `{.}` → nil (`null`): a bare token only resolves inside a grid
 *     item (see {@link gridItemScope}); at the View level the game finds no such
 *     scope and reads nil. The bare-token lint warns about it.
 *   - `{$name.x}` → UNRESOLVED (named scopes are recognized but deferred — there is
 *     no ancestor to resolve against in an isolated preview).
 */
export function viewScope(model: unknown): ResolveScope {
  return {
    lookup(token: string): unknown {
      const ref = parseScopeRef(token);
      if (ref.frame === "view") return walkPath(model, ref.path);
      // A named scope the preview doesn't have ($app, $input, a scopeName) may exist
      // in the game: unresolved. A bare scope outside a grid cell ({name},
      // { $.hp }) exists nowhere, so the game reads nil (empty text, false); the
      // bare-token lint warns about it.
      return ref.frame === "named" ? undefined : null;
    },
  };
}

/**
 * Build a COMPOSITE {@link ResolveScope} for a GridLayout child: the current grid
 * `item` frame layered OVER the enclosing `view` frame. Both frames are live at
 * once — the crux of the grid grammar:
 *
 *   - bare `{x}` / `{.}` → the grid ITEM (`item.x` / the whole item);
 *   - `{$.x}` / `{$.}` and `{$name.x}` → DELEGATE to the enclosing View frame. The
 *     item does NOT shadow `$.`, so a grid child can still read the component model.
 *
 * `view` is the enclosing {@link viewScope} (delegating to it — rather than
 * re-reading a raw model — keeps the two-frame layering explicit and composable).
 */
export function gridItemScope(item: unknown, view: ResolveScope): ResolveScope {
  return {
    lookup(token: string): unknown {
      const ref = parseScopeRef(token);
      return ref.frame === "item" ? walkPath(item, ref.path) : view.lookup(token);
    },
  };
}

/**
 * Build a {@link ResolveScope} for an EMPTY grid cell (a `null` grid item — e.g. an
 * empty inventory slot).
 *
 * Every token resolves to `null` (Lua's nil) rather than `undefined`. In the game an
 * empty GridLayout cell's bindings read past the end of the collection and get nil,
 * so this is what the game shows: text and textures empty, colours transparent,
 * conditions false (a `visible="{x}"` element in an empty cell is hidden), Dim fields
 * 0. And a `null` is a successful resolution, so nothing in the cell renders the
 * amber waiting-for-binding affordance; the template's literal chrome (a slot's
 * `backgroundColor="50,50,50,255"`) still paints.
 *
 * Contrast with a live `viewScope`/`gridItemScope`, whose `lookup` returns
 * `undefined` for an unbound token — that marks each token UNRESOLVED, which is
 * exactly the waiting affordance an empty cell must NOT show. See
 * design/gridLayout_element_design_prompt.md (caveat 5).
 */
export function emptyItemScope(): ResolveScope {
  return {
    lookup(): unknown {
      return null;
    },
  };
}

/** Matches a whole-value binding: the entire string is a single `{token}`. */
const WHOLE_TOKEN = /^\{([^{}]+)\}$/;

/** Matches each embedded `{token}` for string interpolation. */
const EMBEDDED_TOKEN = /\{([^{}]+)\}/g;

/**
 * Whether a raw value is a whole-value `{token}` binding (the entire string is a
 * single brace-wrapped token, no surrounding text). `"{x}"` is; `"a {x}"` and
 * `"{x}{y}"` are not.
 */
export function isWholeToken(raw: string): boolean {
  return WHOLE_TOKEN.test(raw.trim());
}

/** Whether a raw value contains at least one `{token}` anywhere. */
export function hasToken(raw: string): boolean {
  EMBEDDED_TOKEN.lastIndex = 0;
  return EMBEDDED_TOKEN.test(raw);
}

/**
 * Resolve a whole-value `{token}` to its BOUND VALUE (unstringified) — for the
 * object-valued consumers that need the raw bound object/array rather than a
 * rendered string: a `<Component data="{$.x}">` base model and a
 * `<GridLayout dataCollection="{$.items}">` collection.
 *
 * Returns the bound value, or `undefined` when `raw` is not a single whole `{token}`
 * or the token is unbound. Unlike {@link resolveStringProp} it does NOT stringify,
 * so an object/array binding survives intact. The token body obeys the full binding
 * grammar, so `data="{$.creature}"`, `data="{.}"` (whole grid item), and
 * `dataCollection="{$.creatures}"` all resolve through the passed scope.
 */
export function resolveWholeTokenValue(raw: string, scope: ResolveScope): unknown {
  const whole = WHOLE_TOKEN.exec(raw.trim());
  return whole ? scope.lookup(whole[1]) : undefined;
}

/**
 * The game's binding type for a bound attribute (`ShapeOf` in `XGUIBinding.cpp` plus
 * the List's and `if`'s own): conditions are `bool`, font and border sizes `int`,
 * `textAlign` its own, `texture` a texture path, everything else text.
 */
function boundTypeOf(name: string): BoundType {
  if (BOOL_PROPS.has(name)) return "bool";
  if (name === "fontSize" || name === "borderSize") return "int";
  if (name === "textAlign") return "textAlign";
  if (name === "texture") return "texture";
  return "text";
}

/** Resolve a compiled path through a {@link ResolveScope}: undefined means it missed. */
function scopeResolver(scope: ResolveScope): (path: BindingPath) => Leaf {
  return (path) => {
    const value = scope.lookup(path.source);
    return value === undefined ? { value: undefined, missing: true } : { value, missing: false };
  };
}

/**
 * The outcome of resolving one raw value: the concrete `value` to render plus
 * whether every token in it resolved.
 *
 * - `resolved: true` — the value is fully concrete (a literal, a fully-bound
 *   token, or a string whose every embedded token bound). Render it normally.
 * - `resolved: false` — at least one token did not bind (or a color value matched
 *   neither a palette key nor a literal code, or the binding doesn't compile). The
 *   renderer paints `value` but styles it as a waiting-for-binding affordance.
 *   `value` is the best-effort literal: the raw text with bound tokens substituted
 *   and unbound tokens left as their literal `{token}` form.
 */
export type Resolved = {
  value: string;
  resolved: boolean;
};

/**
 * Resolve a STRING-typed property (`text`, `texture`) as the game evaluates it
 * (`guiBindingEval.ts`): any number of `{path}` segments with literal text around
 * them, each with an optional `!` or formatter (`{$.hp|int}`, `{$.n|fixed:1}`,
 * `{!$.done}`), and `{{`/`}}` for literal braces. Numbers print as the game prints
 * them (100000 is "100000", 1e-7 is "0.0000001", never an exponent).
 *
 * A segment whose path finds nothing in the model is left as its literal `{…}` and
 * marks the value unresolved (styled-but-literal); the game would show nothing there.
 * A value that doesn't compile (a load error the validator reports) is shown raw and
 * unresolved.
 *
 * Examples (model `{health:15,maxHealth:25}`):
 *   `"Health: {$.health}/{$.maxHealth}"` → `{ value: "Health: 15/25", resolved: true }`
 *   `"icon_{$.type}.png"` (no `type`)   → `{ value: "icon_{$.type}.png", resolved: false }`
 *   `"Bag"` (no tokens)                 → `{ value: "Bag", resolved: true }`
 */
export function resolveStringProp(
  raw: string,
  scope: ResolveScope,
  type: "text" | "texture" = "text",
): Resolved {
  if (!containsBinding(raw)) return { value: raw, resolved: true };
  const compiled = compileBinding(raw, type);
  if (!compiled.ok) return { value: raw, resolved: false };
  const resolve = scopeResolver(scope);
  let value = "";
  let allResolved = true;
  for (const seg of compiled.segments) {
    if (seg.kind === "literal") {
      value += seg.text;
      continue;
    }
    const leaf = resolve(seg.path);
    if (leaf.missing) {
      allResolved = false;
      value += `{${seg.inner}}`;
    } else {
      value += segmentText(seg, leaf.value);
    }
  }
  return { value, resolved: allResolved };
}

/**
 * Resolve a TYPED non-color property — WHOLE-VALUE only. `type` is the game's binding
 * type for the attribute:
 *
 *   - `bool` (`visible`, `enabled`, `selected`, `wrap`, `defaultFocus`, `if`): Lua
 *     truthiness (nil and false are false), `!` negating → `"true"`/`"false"`;
 *   - `int` (`fontSize`, `borderSize`): a number rounded as the game rounds it, or
 *     `"0"` for anything else;
 *   - `textAlign`: `"CENTER"` or `"RIGHT"` as bound, else `"LEFT"`;
 *   - otherwise (the editor-only `layer`, a GridLayout's own attributes) the bound
 *     value as text.
 *
 * A value that isn't a whole binding is a literal, passed through. A path that finds
 * nothing leaves the raw token and is unresolved: an unresolved `visible` or `if`
 * therefore still shows its element (with the waiting styling), where the game would
 * hide it, so a field missing from the sample model never hides what's being edited.
 */
export function resolveTypedProp(
  raw: string,
  scope: ResolveScope,
  type: BoundType = "text",
): Resolved {
  if (!containsBinding(raw)) return { value: raw, resolved: true };
  const compiled = compileBinding(raw, type === "text" ? "data" : type);
  if (!compiled.ok) {
    // `x{$.n}` and friends: a load error, so the game never shows it; the preview
    // keeps the literal.
    return { value: raw, resolved: !WHOLE_TOKEN.test(raw.trim()) };
  }
  const seg = compiled.segments[0];
  if (seg.kind !== "value") return { value: raw, resolved: true };
  const leaf = scopeResolver(scope)(seg.path);
  if (leaf.missing) return { value: raw, resolved: false };
  switch (type) {
    case "bool":
      return { value: String(truthy(leaf.value) !== seg.negate), resolved: true };
    case "int":
      return { value: String(asWhole(leaf.value)), resolved: true };
    case "number":
      return {
        value: typeof leaf.value === "number" ? formatDefaultNumber(leaf.value) : "0",
        resolved: true,
      };
    case "textAlign":
      return { value: textAlignOf(leaf.value), resolved: true };
    default:
      return { value: stringifyBound(leaf.value), resolved: true };
  }
}

/**
 * A bound value as text for an attribute the game doesn't type: a number as the game
 * prints it, a string as it is, a boolean as "true"/"false", nil or a table as "".
 */
function stringifyBound(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return formatDefaultNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return "";
}

/**
 * Resolve a COLOR property (`backgroundColor`, `borderColor`, `color`) to an
 * `r,g,b,a` code string, as the game does:
 *
 *   1. one `{token}` (a `ColorKey` binding): the bound text is a code when it has
 *      exactly four comma-separated parts (each a whole number taken modulo 256, or
 *      0), else a palette name, else transparent black (`ParseColorKey`);
 *      field by field (`"{$.r},40,40,255"`): each field a whole number or one
 *      binding to a number;
 *   2. else a PALETTE NAME resolves to that key's code;
 *   3. else a LITERAL code (`"185,178,165,255"`), passed through.
 *
 * A static value that is neither a known palette key nor a numeric code is
 * UNRESOLVED (a typo'd or removed palette reference), as is a token that misses.
 *
 * @param palette the resolved `name → code` map (empty map = no named colors).
 */
export function resolveColorProp(
  raw: string,
  scope: ResolveScope,
  palette: Readonly<Palette>,
): Resolved {
  const trimmed = raw.trim();
  if (containsBinding(raw)) {
    if (raw.includes(",")) {
      const fields = splitCommas(raw);
      if (fields.length !== 4) return { value: raw, resolved: false };
      let allResolved = true;
      const channels = fields.map((field) => {
        if (!containsBinding(field)) {
          // A static field beside a binding is an unsigned char in the game (300 is
          // 44); a field that isn't a whole number fails the load.
          if (!isInt(field)) allResolved = false;
          return isInt(field) ? String(((Number(field) % 256) + 256) % 256) : "0";
        }
        const r = resolveTypedProp(field, scope, "int");
        if (!r.resolved) allResolved = false;
        return r.resolved ? String(((Number(r.value) % 256) + 256) % 256) : "0";
      });
      return allResolved
        ? { value: channels.join(","), resolved: true }
        : { value: raw, resolved: false };
    }
    const compiled = compileBinding(raw, "colorKey");
    if (!compiled.ok) return { value: raw, resolved: false };
    const seg = compiled.segments[0];
    if (seg.kind !== "value") return { value: raw, resolved: false };
    const leaf = scopeResolver(scope)(seg.path);
    if (leaf.missing) return { value: raw, resolved: false };
    return { value: parseColorKey(segmentText(seg, leaf.value), palette), resolved: true };
  }

  // (2) Palette-name lookup. Palette keys are identifiers; a numeric code can't
  // be a key, so a numeric value falls straight through to the literal branch.
  if (hasOwn(palette, trimmed)) {
    return { value: palette[trimmed], resolved: true };
  }

  // (3) Literal color code, or an UNRESOLVED palette reference.
  if (isColorCode(trimmed)) {
    return { value: trimmed, resolved: true };
  }
  return { value: raw, resolved: false };
}

/** Whether a trimmed string is an `r,g,b,a` (or `r,g,b`) numeric color code. */
function isColorCode(value: string): boolean {
  if (value === "") return false;
  const parts = value.split(",");
  if (parts.length < 3 || parts.length > 4) return false;
  return parts.every((p) => {
    const n = Number(p.trim());
    return Number.isFinite(n);
  });
}

/**
 * Convert a resolved `r,g,b,a` (or `r,g,b`) color code into a CSS `rgba(...)`
 * string the renderer can apply directly.
 *
 * - `"185,178,165,255"` → `"rgba(185,178,165,1)"` (alpha 0–255 → 0–1).
 * - `"0,0,0"` (no alpha) → `"rgba(0,0,0,1)"` (opaque).
 * - `undefined`/empty/non-code (e.g. a still-unresolved `{token}` left literal) →
 *   `undefined`, so the caller leaves the property unset (transparent default).
 *
 * Kept here next to {@link isColorCode} so color parsing lives in one place; the
 * renderer never hand-parses codes.
 */
export function colorCodeToCss(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!isColorCode(trimmed)) return undefined;
  const parts = trimmed.split(",").map((p) => Number(p.trim()));
  const [r, g, b, a = 255] = parts;
  const alpha = Math.max(0, Math.min(1, a / 255));
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * Resolve a COMPOUND `position`/`size` value PER FIELD, as the game binds a Dim
 * (`FAttributeBinding::Compile`):
 *
 *   - with commas, each of the four fields (`relX,relY,absX,absY`) is a literal or one
 *     binding to a number: the relative fields take it as it is, the pixel fields
 *     round it to a whole number, and anything that isn't a number reads 0;
 *   - without a comma, one binding to a table of four numbers (a Lua array, as the
 *     model's `[rel, rel, px, px]`), missing fields reading 0.
 *
 * Returns the re-joined comma string (bound fields substituted, unbound `{token}`
 * fields left literal) plus whether EVERY field resolved. The renderer feeds the
 * joined string into the geometry parser, so an unbound field's literal `{token}`
 * falls back to `0` for layout while the value is flagged unresolved for styling.
 *
 * Examples (model `{healthRatio:0.5}`):
 *   `"{$.healthRatio},1,0,0"` → `{ value: "0.5,1,0,0", resolved: true }`
 *   `"{$.missing},1,0,0"`     → `{ value: "{$.missing},1,0,0", resolved: false }`
 *   `"0.5,1,0,0"` (literal)   → `{ value: "0.5,1,0,0", resolved: true }`
 */
export function resolveCompoundProp(raw: string, scope: ResolveScope): Resolved {
  if (!raw.includes(",") && containsBinding(raw)) {
    const compiled = compileBinding(raw.trim(), "dimTable");
    if (!compiled.ok) return { value: raw, resolved: false };
    const leaf = evaluateWhole(compiled.segments, scopeResolver(scope));
    if (leaf.missing) return { value: raw, resolved: false };
    const table = Array.isArray(leaf.value) ? leaf.value : [];
    const fields = [0, 1, 2, 3].map((i) => {
      const v = table[i];
      if (typeof v !== "number") return "0";
      return formatDefaultNumber(i < 2 ? v : asWhole(v));
    });
    return { value: fields.join(","), resolved: true };
  }
  // Split as the game splits (one trailing empty part dropped).
  const fields = splitCommas(raw);
  let allResolved = true;
  const resolvedFields = fields.map((field, i) => {
    if (!containsBinding(field)) return field; // literal field — preserve verbatim
    const r = resolveTypedProp(field.trim(), scope, i < 2 ? "number" : "int");
    if (!r.resolved) {
      allResolved = false;
      return field; // leave the literal {token} so geometry falls back + styling triggers
    }
    return r.value;
  });
  return { value: resolvedFields.join(","), resolved: allResolved };
}

/**
 * The set of attribute names that are COLOR-typed — resolved via the palette
 * three-step rule rather than as plain typed values.
 */
const COLOR_PROPS = new Set(["backgroundColor", "borderColor", "color"]);

/** The set of attribute names that are STRING-typed — interpolation, not whole-value. */
const STRING_PROPS = new Set(["text", "texture", "confirmLabel"]);

/** The set of COMPOUND attribute names — per-field resolution. */
const COMPOUND_PROPS = new Set(["position", "size"]);

/**
 * The attributes the game binds as conditions (`EAttrShape::Bool`, plus `if`): Lua
 * truthiness, `!` negating.
 */
const BOOL_PROPS = new Set(["visible", "enabled", "selected", "wrap", "defaultFocus", "if"]);

/**
 * The set of LITERAL-ONLY (structural / identity) attributes — never resolved,
 * always passed through verbatim. Binding these would change WHO an element is or
 * WHAT it is wired to, not how it looks (see design "presentation vs. structure").
 * A `<List>`'s own bindings (`items`, `key`, `page`, …) are read by the List
 * renderer, not as attributes.
 */
const LITERAL_ONLY_PROPS = new Set([
  "id",
  "src",
  "controller",
  "name",
  "handler",
  "onKeyPressed",
  "onMouseMoved",
  "onMouseEntered",
  "onMouseExited",
  "onMouseClicked",
  "items",
  "key",
  "selectedKey",
  "count",
  "page",
  "pageSize",
]);

/**
 * Resolve a single attribute by NAME, dispatching to the right resolution rule:
 * literal-only → verbatim; color prop → palette three-step; string prop →
 * interpolation; compound prop → per-field; everything else → whole-value typed.
 *
 * This is the one entry point the renderer calls per attribute; the per-kind
 * functions above are exported for direct unit testing and reuse.
 */
export function resolveAttr(
  name: string,
  raw: string,
  scope: ResolveScope,
  palette: Readonly<Palette>,
): Resolved {
  if (LITERAL_ONLY_PROPS.has(name)) return { value: raw, resolved: true };
  if (COLOR_PROPS.has(name)) return resolveColorProp(raw, scope, palette);
  if (STRING_PROPS.has(name)) {
    return resolveStringProp(raw, scope, name === "texture" ? "texture" : "text");
  }
  if (COMPOUND_PROPS.has(name)) return resolveCompoundProp(raw, scope);
  return resolveTypedProp(raw, scope, boundTypeOf(name));
}

/**
 * A node's attributes resolved into the concrete strings the renderer paints,
 * plus the names of any attributes that did not fully resolve (so the renderer
 * can apply the waiting-for-binding affordance where it matters — e.g. dimmed
 * text, a styled box).
 */
export type ResolvedAttrs = {
  /** Resolved attribute values, keyed by attribute name. */
  attrs: Record<string, string>;
  /** Attribute names that contained at least one unresolved token/reference. */
  unresolved: Set<string>;
};

/**
 * Resolve every attribute of a node against the scope + palette, returning the
 * concrete attribute bag plus the set of attributes that didn't fully resolve.
 *
 * Pure and order-preserving: the returned `attrs` has the same keys as the input.
 */
export function resolveAttrs(
  rawAttrs: Readonly<Record<string, string>>,
  scope: ResolveScope,
  palette: Readonly<Palette>,
): ResolvedAttrs {
  const attrs: Record<string, string> = {};
  const unresolved = new Set<string>();
  for (const [name, raw] of Object.entries(rawAttrs)) {
    const result = resolveAttr(name, raw, scope, palette);
    attrs[name] = result.value;
    if (!result.resolved) unresolved.add(name);
  }
  return { attrs, unresolved };
}
