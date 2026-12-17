/**
 * guiLints — the pure, unit-testable INTERACTION LINTS surfaced in the structure
 * tree (task 506). Each lint names a way an element's authored attributes would
 * misbehave under the `worlds-cpp` XGUI runtime — a handler name the engine would
 * corrupt, a tooltip wired to a component that can't work as one, a `modal` value
 * that never resolves. The tree renders these the same way it renders the
 * missing-id warning: a per-node badge whose severity (error vs warning) shows at a
 * glance and whose tooltip lists the messages.
 *
 * WHY a pure module: the lint RULES are data predicates over raw attrs — the same
 * split as {@link import("../../lib/guiInteraction")} (engine-mirroring) and
 * {@link guiProperties} (editor-workflow). This lives in `pages/xgui/` because the
 * rules reach into editor-workflow facts the engine layer doesn't know:
 * the controller's exported function names ({@link exportedFunctionNames}) and a
 * lookup of a referenced tooltip component's parsed root. Both are injected via
 * {@link LintContext}, so the rules stay pure and the tree owns the IO.
 *
 * The lint rules below are ADVISORY: the save path doesn't consult them. The tree's
 * badges also carry the game's LOAD problems (`lib/guiValidate.ts`, merged in by
 * {@link lintTree} as errors); those do block saving, through `saveRefusal`, not
 * through these lints.
 *
 * Rules the game's strict loading (step 2a) turned into load errors moved to the
 * validator: non-`true`/`false` literal booleans, unknown navigation `wrap` values,
 * unknown glyph bindings and prompt actions, placement on a grid's cell template, and
 * bound or malformed `rows`/`columns`/`gutter`/`cellSize`.
 *
 * ── Rules (severities pinned to the design + engine ground truth) ──────────────
 *  1. `{`/`}` in any handler-kind attr → ERROR. Handler names are literal; the
 *     engine's scope-prefixing (`WithScopePrefix`) would corrupt a braced value.
 *  2. A handler name absent from the controller's exports → WARNING. Hot reload
 *     may add it later, so it is a soft signal (and skipped entirely when the
 *     controller text isn't loaded — {@link LintContext.exportedFunctions} null).
 *  3. `tooltipData` present without a `tooltip` → WARNING (dead attribute).
 *  4. `tooltipData` that is not a whole-value binding expression → ERROR (it is
 *     resolved as a scope path, so a bare literal never binds).
 *  5. The referenced tooltip component's root `size` not absolute (a non-zero
 *     relative width/height) → WARNING (tooltips should size in pixels).
 *  6. The referenced tooltip component declares a controller → WARNING (v1
 *     tooltip components are presentation-only; the controller won't run).
 *  7. A `{token}` in a literal-only boolean (`modal`, `focusable`, `defaultFocus`,
 *     `tabStrip`, `hideWithMouse`) → ERROR: the load check lets a bound value through,
 *     but it's read pre-binding via pugixml `as_bool`, so it never resolves.
 *  8. A BARE `{token}` (grid-item scope) in a presentational attr OUTSIDE any
 *     GridLayout child subtree → WARNING (bare only resolves for a grid item; the
 *     author likely meant `{$.token}`).
 * 12. A `{token}` in `navUp`/`navDown`/`navLeft`/`navRight`/`returnFocusTo` → ERROR
 *     (read as a plain id at load, no binding).
 *
 * (Rules 9–11, 13 and 14 moved to the validator; their numbers aren't reused.)
 *
 * @see design/xgui_ta.md — interaction attributes; the ENGINE files cited in
 *   {@link import("../../lib/guiInteraction")} are the source of truth on disagreement.
 */

import { isWholeToken, parseScopeRef } from "../../lib/guiBinding";
import {
  ALL_HANDLER_ATTRS,
  hasTooltip,
  LITERAL_BOOL_ATTRS,
  NAV_ID_ATTRS,
  TOOLTIP_ATTR,
} from "../../lib/guiInteraction";
import type { GuiNode } from "../../lib/guiNode";
import { type AssetLookup, issuesByNode, validateGui } from "../../lib/guiValidate";
import { parseCompound, srcBasename } from "./guiProperties";

/** A lint's severity — drives the badge color (error = red, warning = amber). */
export type LintSeverity = "error" | "warning";

/** One diagnostic on a node: which attribute it points at, plus a message. */
export type Lint = {
  severity: LintSeverity;
  /** The attribute the lint concerns (for display/anchoring). */
  attr: string;
  /** Human-readable, actionable message shown in the badge tooltip. */
  message: string;
};

/**
 * The editor-workflow facts the lint rules need but can't derive from the node
 * alone, injected so the rules stay pure (the structure tree owns the IO that
 * produces these).
 */
export type LintContext = {
  /**
   * The controller's exported function names (task 504's {@link exportedFunctionNames}),
   * or `null` when the controller text isn't loaded (or the component has none). When
   * `null`, the handler-exists lint (rule 2) is SKIPPED — an unknown-name warning is
   * only trustworthy once we actually have the controller to check against.
   */
  exportedFunctions: readonly string[] | null;
  /**
   * Resolve a `tooltip` attribute value (a `.xml`-suffixed component ref) to the
   * referenced component's parsed root, or `null` when it isn't available (missing,
   * still loading, or unparseable). When `null`, the tooltip-component lints
   * (rules 5–6) are SKIPPED.
   */
  resolveComponent: (tooltipRef: string) => GuiNode | null;
  /**
   * The palette's colour names, for the load checks' colour rule; absent or `null`
   * while unknown, and then a colour name badges as "palette not loaded".
   */
  paletteNames?: ReadonlySet<string> | null;
  /** The file lookups for the load checks on `src`, `tooltip` and `texture`; absent skips them. */
  assets?: AssetLookup;
};

/** The handler-kind attributes: every input handler the engine reads. */
const HANDLER_ATTRS: readonly string[] = ALL_HANDLER_ATTRS;

/**
 * The attributes the bare-token lint (rule 8) IGNORES — the structural / literal-only
 * ones the engine never binds (so a bare token in them is not a dead binding), plus the
 * interaction attrs that carry their own dedicated lints (handlers → rule 1, `modal` →
 * rule 7, `tooltip` → rules 5–6). Everything else is presentational and gets scanned.
 * Built from the shared engine constants rather than a hand-listed set of names.
 */
const BARE_TOKEN_EXCLUDED = new Set<string>([
  "id",
  "src",
  "controller",
  ...ALL_HANDLER_ATTRS,
  ...LITERAL_BOOL_ATTRS,
  ...NAV_ID_ATTRS,
  TOOLTIP_ATTR,
]);

/** Matches each embedded `{token}` (mirrors guiBinding's interpolation grammar). */
const EMBEDDED_TOKEN = /\{([^{}]+)\}/g;

/** The handler-valued attribute names present on a node. */
function handlerAttrNames(node: GuiNode): string[] {
  return HANDLER_ATTRS.filter((n) => n in node.attrs);
}

/** Rule 1 + 2: braces in a handler are corruption (ERROR); an unknown name is soft (WARNING). */
function handlerLints(node: GuiNode, ctx: LintContext, out: Lint[]): void {
  for (const attr of handlerAttrNames(node)) {
    const value = node.attrs[attr];
    if (value === "") continue; // empty = no handler wired
    if (value.includes("{") || value.includes("}")) {
      out.push({
        severity: "error",
        attr,
        message: `Handler names are literal — the "{"/"}" in ${attr}="${value}" would be corrupted by the engine's scope-prefixing. Remove the braces.`,
      });
      continue; // a braced value isn't a real name; don't also warn "not found"
    }
    if (ctx.exportedFunctions != null && !ctx.exportedFunctions.includes(value.trim())) {
      out.push({
        severity: "warning",
        attr,
        message: `${attr}="${value}" isn't a function in the controller (hot reload may add it later).`,
      });
    }
  }
}

/** Rules 3–6: the tooltip / tooltipData diagnostics. */
function tooltipLints(node: GuiNode, ctx: LintContext, out: Lint[]): void {
  const tooltipData = node.attrs.tooltipData;
  if (tooltipData !== undefined && tooltipData !== "") {
    // (3) dead without a tooltip to seed.
    if (!hasTooltip(node)) {
      out.push({
        severity: "warning",
        attr: "tooltipData",
        message:
          "tooltipData has no effect without a tooltip — add a tooltip component, or remove tooltipData.",
      });
    }
    // (4) resolved as a binding expression, so a non-binding literal never binds.
    if (!isWholeToken(tooltipData)) {
      out.push({
        severity: "error",
        attr: "tooltipData",
        message: `tooltipData is resolved as a binding expression — "${tooltipData}" isn't one. Wrap the model path as {$.path}.`,
      });
    }
  }

  const ref = node.attrs[TOOLTIP_ATTR];
  if (ref === undefined || ref === "") return;
  const root = ctx.resolveComponent(ref);
  if (root === null) return; // missing / loading / unparseable → can't inspect
  const name = srcBasename(ref);
  // (5) tooltips should size in absolute pixels — a relative root size is suspect.
  if (!rootSizeIsAbsolute(root)) {
    out.push({
      severity: "warning",
      attr: TOOLTIP_ATTR,
      message: `Tooltip component "${name}" has a relative root size — tooltips should size in absolute pixels (relative width/height won't lay out predictably).`,
    });
  }
  // (6) v1 tooltip components are presentation-only.
  if (root.tag === "View" && root.attrs.controller?.trim()) {
    out.push({
      severity: "warning",
      attr: TOOLTIP_ATTR,
      message: `Tooltip component "${name}" declares a controller — v1 tooltip components are presentation-only, so its controller won't run.`,
    });
  }
}

/**
 * Whether a component root's `size` is absolute — both relative fields (scaleX,
 * scaleY) are zero. A missing size, or a relative field that is a token /
 * non-numeric (can't be proven non-zero), is treated as NOT a violation, so the
 * lint only fires on a clearly non-zero relative dimension.
 */
function rootSizeIsAbsolute(root: GuiNode): boolean {
  const size = root.attrs.size;
  if (size === undefined || size === "") return true;
  const { scaleX, scaleY } = parseCompound(size);
  return relIsZeroOrUnknown(scaleX) && relIsZeroOrUnknown(scaleY);
}

/** A relative field counts as "not a violation" when it is zero or non-numeric (unknowable). */
function relIsZeroOrUnknown(field: string): boolean {
  const n = Number(field);
  return !Number.isFinite(n) || n === 0;
}

/**
 * Rule 7: the literal-only booleans (`modal`, `focusable`, …) are read pre-binding
 * via `as_bool`, so a non-literal value misbehaves.
 */
function literalBoolLints(node: GuiNode, out: Lint[]): void {
  for (const attr of LITERAL_BOOL_ATTRS) {
    const value = node.attrs[attr];
    if (value === undefined || value === "") continue;
    // A literal other than true/false fails the load (the validator's errors); a
    // token passes the load check but is read pre-binding, so it never resolves.
    if (isWholeToken(value)) {
      out.push({
        severity: "error",
        attr,
        message: `${attr} is read pre-binding (as_bool) — a {token} never resolves. Use a literal true or false.`,
      });
    }
  }
}

/** Rule 12: the navigation id attributes are plain ids, never bindings. */
function navIdLints(node: GuiNode, out: Lint[]): void {
  for (const attr of NAV_ID_ATTRS) {
    const value = node.attrs[attr];
    if (value === undefined || !(value.includes("{") || value.includes("}"))) continue;
    out.push({
      severity: "error",
      attr,
      message: `${attr} names an element id and is read once at load — "${value}" can't bind. Use a literal id.`,
    });
  }
}

/** Rule 8: a bare grid-item token used outside any GridLayout subtree is likely a `$.` mistake. */
function bareTokenLints(node: GuiNode, insideGrid: boolean, out: Lint[]): void {
  if (insideGrid) return; // bare tokens are legitimate item scope inside a grid
  for (const [attr, value] of Object.entries(node.attrs)) {
    if (BARE_TOKEN_EXCLUDED.has(attr)) continue;
    if (!value.includes("{")) continue;
    const bare = firstBareItemToken(value);
    if (bare === null) continue;
    const suggestion = bare === "." ? "{$.}" : `{$.${bare}}`;
    out.push({
      severity: "warning",
      attr,
      message: `${attr} uses a bare {${bare}} — bare tokens only resolve inside a GridLayout item. Did you mean ${suggestion}?`,
    });
  }
}

/** The first embedded token in `value` that classifies as the grid-item scope, or `null`. */
function firstBareItemToken(value: string): string | null {
  EMBEDDED_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null = EMBEDDED_TOKEN.exec(value);
  while (match !== null) {
    const token = match[1].trim();
    if (parseScopeRef(token).frame === "item") return token;
    match = EMBEDDED_TOKEN.exec(value);
  }
  return null;
}

/**
 * The GridLayout context a node sits in, threaded by {@link lintTree}:
 *   - `insideGrid` — the node is a DESCENDANT of a GridLayout (its whole template
 *     subtree), so bare `{item}` tokens are legitimate (rule 8 stands down).
 *   - `isGridTemplate` — the node is the DIRECT child of a GridLayout (the template
 *     itself), so its own `position`/`size` is dead geometry (rule 9).
 */
export type GridLintContext = { insideGrid: boolean; isGridTemplate: boolean };

/**
 * All lints on a single node, given its {@link GridLintContext} (for the grid-scoped
 * rules 8 + 9) and the injected {@link LintContext}. Exported for direct unit testing;
 * the tree drives {@link lintTree}, which threads the grid context.
 */
export function nodeLints(node: GuiNode, grid: GridLintContext, ctx: LintContext): Lint[] {
  const out: Lint[] = [];
  handlerLints(node, ctx, out);
  tooltipLints(node, ctx, out);
  literalBoolLints(node, out);
  navIdLints(node, out);
  bareTokenLints(node, grid.insideGrid, out);
  return out;
}

/**
 * Lint the whole tree, returning a map of `nodeId → lints` for every node that has
 * any (nodes with none are absent from the map, so the tree renders a badge only
 * where there's something to say). Threads the GridLayout context: a node is
 * "inside a grid" when it is a descendant of a GridLayout (the item template) — the
 * GridLayout element itself is NOT (its `dataCollection` binds the View scope).
 *
 * Every problem the game's loader refuses the file for (`lib/guiValidate.ts`) comes
 * first on its node, as an error: those block saving.
 */
export function lintTree(root: GuiNode, ctx: LintContext): Map<string, Lint[]> {
  const out = new Map<string, Lint[]>();
  const opts = { paletteNames: ctx.paletteNames ?? null, assets: ctx.assets };
  for (const [nodeId, issues] of issuesByNode(validateGui(root, opts))) {
    out.set(
      nodeId,
      issues.map((i) => ({
        severity: "error",
        attr: i.attr ?? "",
        message: `The game won't load this: ${i.message}`,
      })),
    );
  }
  const walk = (node: GuiNode, insideGrid: boolean, isGridTemplate: boolean): void => {
    const lints = nodeLints(node, { insideGrid, isGridTemplate }, ctx);
    if (lints.length > 0) out.set(node.nodeId, [...(out.get(node.nodeId) ?? []), ...lints]);
    const isGrid = node.tag === "GridLayout";
    // The whole subtree of a grid is "inside a grid" for the bare-token rule (rule 8).
    for (const child of node.children) walk(child, insideGrid || isGrid, isGrid);
  };
  walk(root, false, false);
  return out;
}

/**
 * The distinct tooltip component basenames referenced anywhere in the tree (each
 * `tooltip` attr's `.xml`-stripped basename), sorted. The structure tree uses this
 * to know which components to fetch for the tooltip lints (rules 5–6).
 */
export function collectTooltipBasenames(root: GuiNode): string[] {
  const names = new Set<string>();
  const walk = (node: GuiNode): void => {
    const ref = node.attrs[TOOLTIP_ATTR];
    if (ref !== undefined && ref !== "") names.add(srcBasename(ref));
    for (const child of node.children) walk(child);
  };
  walk(root);
  return [...names].sort();
}

/**
 * The worst severity among a set of lints (`error` wins over `warning`), or `null`
 * when there are none. Drives the badge's icon + color in one place.
 */
export function worstSeverity(lints: readonly Lint[]): LintSeverity | null {
  if (lints.length === 0) return null;
  return lints.some((l) => l.severity === "error") ? "error" : "warning";
}
