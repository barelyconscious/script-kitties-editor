/**
 * guiValidate — the game's load-time checks on a GUI file, mirrored so the editor
 * never writes a file the game refuses to load.
 *
 * Since step 2a the game validates every static attribute before it builds a screen
 * and fails the load on any problem, with no fallback value (worlds-cpp
 * `design/gui/step2a_execution.md`, scope notes). This module walks a
 * {@link GuiNode} tree with the same rules, in the same order, as
 * `GUILoader::ValidateFile` (`worlds-cpp/GUILoader.cpp`, `CheckLayoutNode` and the
 * checks it calls), and words each problem the way the game does:
 * `<Panel id='bar'> size="1,0,abc,40": field 3: 'abc' isn't a whole number (expected …)`.
 *
 * The checks that need the game's files (`CheckAsset` on `src`, `tooltip` and
 * `texture`, and `CheckTooltipFile`) run when the caller passes
 * {@link ValidateOptions.assets}, which answers from the editor's own lookups. Those
 * differ from the game's in places, listed on {@link AssetLookup}. The View's
 * `controller` isn't checked: the editor creates and saves it with the XML.
 *
 * Pure: no React, no IO. The palette and the asset lookups come in as options.
 */

import {
  anchorPoint,
  containsBinding,
  DIM_FORMAT,
  gameTrim,
  isSingleBinding,
  isWholeBinding,
  MAX_LAYOUT_PIXELS,
  parseDim,
  parseDoubles,
  parseInts,
  SIZE_DIM_FORMAT,
} from "./guiDim";
import { BINDING_NAMES, isKnownBinding } from "./guiGlyph";
import type { GuiNode } from "./guiNode";

/** One problem the game would refuse the file for. */
export type ValidationIssue = {
  /** The node the problem is on (editor handle). */
  nodeId: string;
  /** The attribute it concerns, or null for the element as a whole. */
  attr: string | null;
  /** The game's wording, prefixed with the element and attribute. */
  message: string;
  /** The problem alone, without the element/attribute prefix (for field hints). */
  problem: string;
};

/** What the validator needs beyond the tree. */
export type ValidateOptions = {
  /**
   * The palette's colour names (`Data/palette.json`). `null` when it isn't known
   * (still loading, or the fetch failed); a colour name is then a problem of its
   * own ("can't check"), so a file with one can't be saved unchecked.
   */
  paletteNames: ReadonlySet<string> | null;
  /** The game files the asset checks look at; without it they're skipped. */
  assets?: AssetLookup;
};

/**
 * Answers for the checks that need the game's files. Each returns `undefined` while
 * it doesn't know yet (still loading), and the check is then skipped; the save path
 * waits for every answer first (`resolveAssetLookup` in `pages/xgui`).
 *
 * Where the editor's answer differs from the game's:
 *  - `component`: the editor finds a component by its basename anywhere under
 *    `gui/` (`get_component`); the game looks the name up in `assets.json` and
 *    otherwise reads it as a path. A file under `gui/` that isn't registered in
 *    `assets.json` passes here and fails in the game. A file that exists but doesn't
 *    parse reads as missing here.
 *  - `sprite`: the editor knows the `.png` names in `assets.json` (`list_sprites`),
 *    with `<name>.png` tried for a bare name. The game also takes a path relative to
 *    its folder, `Sprites/<name>.png`, and Aseprite frame names registered when
 *    creature sheets load (`TextureLoader::HasSprite`); a texture that looks like a
 *    path isn't checked, and a frame name would be reported wrongly (none is used as
 *    a static GUI texture today).
 */
export type AssetLookup = {
  /** The parsed root of the component file a `src`/`tooltip` names, or null when none. */
  component: (ref: string) => GuiNode | null | undefined;
  /** Whether a sprite name resolves. */
  sprite: (name: string) => boolean | undefined;
};

const STACK = "Stack";

/** The `Panel`-built tags `CheckLayoutNode` treats alike. */
function isPanelLike(tag: string): boolean {
  return (
    tag === "Panel" || tag === "Text" || tag === "Glyph" || tag === "PromptBar" || tag === STACK
  );
}

/** The attribute's static value: undefined when absent or bound (`StaticValue`). */
function staticValue(node: GuiNode, attr: string): string | undefined {
  const value = node.attrs[attr];
  if (value === undefined || containsBinding(value)) return undefined;
  return value;
}

/** "a, b or c" (`OneOf`). */
function oneOf(values: readonly string[]): string {
  return values.reduce(
    (acc, v, i) => acc + (i === 0 ? "" : i + 1 === values.length ? " or " : ", ") + v,
    "",
  );
}

/** Collects issues, formatting each as `FLayoutErrors::Add` does. */
class Issues {
  readonly list: ValidationIssue[] = [];
  add(node: GuiNode, attr: string | null, problem: string): void {
    const id = node.attrs.id ?? "";
    const element = id === "" ? `<${node.tag}>` : `<${node.tag} id='${id}'>`;
    const where = attr !== null ? ` ${attr}="${node.attrs[attr] ?? ""}"` : "";
    this.list.push({ nodeId: node.nodeId, attr, message: `${element}${where}: ${problem}`, problem });
  }
}

type AutoAxes = { w: boolean; h: boolean };
const NO_AUTO: AutoAxes = { w: false, h: false };

/** A Dim that takes static values only (`CheckStaticDim`); size allows `auto`. */
function checkStaticDim(node: GuiNode, attr: string, issues: Issues, allowAuto: boolean): void {
  const value = node.attrs[attr];
  if (value === undefined) return;
  const format = allowAuto ? SIZE_DIM_FORMAT : DIM_FORMAT;
  if (containsBinding(value)) {
    issues.add(node, attr, `can't be bound on a <${node.tag}> (expected ${format})`);
    return;
  }
  const parsed = parseDim(value, allowAuto);
  if (!parsed.ok) issues.add(node, attr, `${parsed.problem} (expected ${format})`);
}

/** The `auto` axes of a static size; none when absent, bound or invalid (`StaticAutoAxes`). */
export function staticAutoAxes(node: GuiNode): AutoAxes {
  const value = node.attrs.size;
  if (value === undefined || value === "" || containsBinding(value)) return NO_AUTO;
  const parsed = parseDim(value, true);
  return parsed.ok ? parsed.value.auto : NO_AUTO;
}

/** One field of a partly bound Dim: a static number or one whole binding (`FieldResolver`). */
function fieldProblem(field: string, index: number, int: boolean): string {
  if (!containsBinding(field)) {
    const parsed = int ? parseInts(field, 1) : parseDoubles(field, 1);
    return parsed.ok ? "" : `field ${index + 1}: ${parsed.problem}`;
  }
  if (isWholeBinding(field)) return "";
  return `field ${index + 1}: '${field}' isn't a single binding`;
}

/** A Panel's, Text's or Glyph's position or size: static, or bound (`CheckBindableDim`). */
function checkBindableDim(node: GuiNode, attr: string, issues: Issues): void {
  const value = node.attrs[attr];
  if (value === undefined) return;
  const isSize = attr === "size";
  if (!containsBinding(value)) {
    checkStaticDim(node, attr, issues, isSize);
    return;
  }
  if (isSize && value.split(",").some((f) => gameTrim(f) === "auto")) {
    issues.add(
      node,
      attr,
      `uses auto with a binding, which a size can't do (expected a static size such as 0,0,auto,32, or ${DIM_FORMAT} with bound numbers)`,
    );
    return;
  }
  // DimRuntimeBinding::FromExpression: commas mean per-field, else one whole binding.
  let problem = "";
  if (value.includes(",")) {
    const parts = value === "" ? [] : value.split(",").map(gameTrim);
    if (parts.length !== 4) {
      problem = `has ${parts.length} comma-separated values, not 4`;
    } else {
      problem = parts
        .map((p, i) => fieldProblem(p, i, i >= 2))
        .filter((p) => p !== "")
        .join("; ");
    }
  } else if (!isWholeBinding(value)) {
    problem = "isn't a single binding to a Dim table";
  }
  if (problem !== "") {
    issues.add(
      node,
      attr,
      `${problem} (expected ${DIM_FORMAT}, each a number or one binding, or one binding to a table of them)`,
    );
  }
}

/** anchor, pivot, minSize, maxSize, padding and margin (`ParsePlacement`). */
function checkPlacement(node: GuiNode, issues: Issues): void {
  const stat = (attr: string): string | undefined => {
    const value = node.attrs[attr];
    if (value === undefined) return undefined;
    if (containsBinding(value)) {
      issues.add(node, attr, "can't be bound: placement attributes take static values only");
      return undefined;
    }
    return value;
  };
  const anchor = stat("anchor");
  if (anchor !== undefined && anchorPoint(anchor) === null) {
    issues.add(
      node,
      "anchor",
      "isn't an anchor (expected one of top-left, top, top-right, left, center, right, bottom-left, bottom, bottom-right)",
    );
  }
  const pivot = stat("pivot");
  if (pivot !== undefined) {
    const parsed = parseDoubles(pivot, 2);
    if (!parsed.ok) {
      issues.add(
        node,
        "pivot",
        `${parsed.problem} (expected 2 comma-separated fractions of the element's own size: x,y)`,
      );
    }
  }
  const nonNegative = (attr: string, count: number, expected: string) => {
    const value = stat(attr);
    if (value === undefined) return;
    const parsed = parseInts(value, count);
    let problem = parsed.ok ? "" : parsed.problem;
    if (parsed.ok && parsed.value.some((v) => v < 0)) problem = "has a negative value";
    if (problem !== "") issues.add(node, attr, `${problem} (expected ${expected})`);
  };
  const sizeLimit = "2 comma-separated pixel sizes, 0 or more, 0 for no limit: w,h";
  nonNegative("minSize", 2, sizeLimit);
  nonNegative("maxSize", 2, sizeLimit);
  nonNegative("padding", 4, "4 comma-separated pixel sizes, 0 or more: left,top,right,bottom");
  const margin = stat("margin");
  if (margin !== undefined) {
    const parsed = parseInts(margin, 4);
    if (!parsed.ok) {
      issues.add(
        node,
        "margin",
        `${parsed.problem} (expected 4 comma-separated pixel margins: left,top,right,bottom)`,
      );
    } else {
      for (const other of ["size", "position", "anchor", "pivot"]) {
        if (other in node.attrs) {
          issues.add(
            node,
            other,
            "can't be combined with margin, which sets the size and position itself",
          );
        }
      }
    }
  }
}

function checkEnum(node: GuiNode, attr: string, allowed: readonly string[], issues: Issues): void {
  const value = staticValue(node, attr);
  if (value === undefined || allowed.includes(value)) return;
  issues.add(node, attr, `isn't allowed (expected ${oneOf(allowed)})`);
}

function checkInt(
  node: GuiNode,
  attr: string,
  min: number,
  max: number,
  what: string,
  issues: Issues,
): void {
  const value = staticValue(node, attr);
  if (value === undefined) return;
  const parsed = parseInts(value, 1);
  let problem = parsed.ok ? "" : parsed.problem;
  if (parsed.ok && (parsed.value[0] < min || parsed.value[0] > max)) problem = "is out of range";
  if (problem !== "") issues.add(node, attr, `${problem} (expected ${what}, ${min} to ${max})`);
}

/** `r,g,b,a` (each 0 to 255) or a palette name (`CheckColor`). */
function checkColor(node: GuiNode, attr: string, issues: Issues, opts: ValidateOptions): void {
  const value = staticValue(node, attr);
  if (value === undefined) return;
  if (value.includes(",")) {
    const parsed = parseInts(value, 4);
    let problem = parsed.ok ? "" : parsed.problem;
    if (parsed.ok && parsed.value.some((c) => c < 0 || c > 255)) {
      problem = "has a value outside 0 to 255";
    }
    if (problem !== "") {
      issues.add(
        node,
        attr,
        `${problem} (expected 4 comma-separated values 0 to 255: r,g,b,a, or a palette.json colour name)`,
      );
    }
    return;
  }
  if (opts.paletteNames === null) {
    // Not the game's wording: the game always has its palette. Refusing here keeps
    // an unknown name from being saved while the editor's palette is loading or
    // failed to load.
    issues.add(
      node,
      attr,
      "palette not loaded, can't check colours (expected the palette to load, or r,g,b,a)",
    );
  } else if (!opts.paletteNames.has(value)) {
    issues.add(node, attr, "isn't a colour in palette.json (expected a palette name or r,g,b,a)");
  }
}

/** A static `src` or `tooltip` naming a file that has to exist (`CheckAsset`). */
function checkComponentFile(node: GuiNode, attr: string, what: string, issues: Issues, opts: ValidateOptions): void {
  const value = staticValue(node, attr);
  if (value === undefined || value === "" || !opts.assets) return;
  if (opts.assets.component(value) === null) {
    issues.add(node, attr, `names no file the game can find (expected ${what})`);
  }
}

/** A static `texture` naming a sprite the game can find (`CheckLayoutNode`). */
function checkTexture(node: GuiNode, issues: Issues, opts: ValidateOptions): void {
  const value = staticValue(node, "texture");
  // A path (`gui/x.png`) can resolve in the game without being an asset name, and
  // the editor can't see the game's folder to check it.
  if (value === undefined || value === "" || !opts.assets || /[\\/]/.test(value)) return;
  if (opts.assets.sprite(value) === false) {
    issues.add(
      node,
      "texture",
      "names no sprite the game can find (expected an asset name or a file in Sprites/)",
    );
  }
}

/**
 * A static `tooltip` whose file has no top-level element that can give it a width or
 * height (`CheckTooltipFile`): the game sizes a tooltip `auto` both ways to them.
 */
function checkTooltipFile(node: GuiNode, issues: Issues, opts: ValidateOptions): void {
  const value = staticValue(node, "tooltip");
  if (value === undefined || value === "" || !opts.assets) return;
  const root = opts.assets.component(value);
  if (!root || root.tag !== "View") return;
  const empty = root.children.length === 0;
  const axis = unsizableAutoAxis(root, { w: true, h: true }, false);
  if (empty || axis !== "") {
    issues.add(
      node,
      "tooltip",
      `names a tooltip sized to its top-level elements, but none of them can give it a ${empty ? "size" : axis}: each is hidden, sized or placed relative to it, or anchored past its start (expected one sized and placed in pixels or auto)`,
    );
  }
}

/** An input binding's name (`CheckBindingName`). */
function checkBindingName(node: GuiNode, attr: string, issues: Issues): void {
  const value = staticValue(node, attr);
  if (value === undefined || isKnownBinding(value)) return;
  issues.add(node, attr, `isn't a binding name (expected one of ${BINDING_NAMES.join(", ")})`);
}

/** `{.}` or `{$.path}` (`CheckDataReference`). */
function checkDataReference(node: GuiNode, attr: string, issues: Issues): void {
  const value = node.attrs[attr];
  if (value === undefined) return;
  if (value.length < 3 || !value.startsWith("{") || !value.endsWith("}") || !isSingleBinding(value)) {
    issues.add(node, attr, "isn't a data reference (expected {.} or {$.path})");
  }
}

/** `overflow` on Text only, never beside a text `wrap` (`CheckOverflow`). */
function checkOverflow(node: GuiNode, issues: Issues): void {
  const value = node.attrs.overflow;
  if (value === undefined) return;
  if (node.tag !== "Text") {
    issues.add(node, "overflow", "is only for <Text> (expected no overflow here)");
    return;
  }
  if (containsBinding(value)) {
    issues.add(node, "overflow", "can't be bound (expected wrap, grow or ellipsis)");
    return;
  }
  if (value !== "wrap" && value !== "grow" && value !== "ellipsis") {
    issues.add(node, "overflow", "isn't allowed (expected wrap, grow or ellipsis)");
  }
  if (value === "grow" && !staticAutoAxes(node).h) {
    issues.add(
      node,
      "overflow",
      "grows the Text's height to fit its wrapped lines, so its size needs auto there (expected a size such as 0,0,200,auto or 1,0,-16,auto)",
    );
  }
  const wrap = node.attrs.wrap ?? "";
  if (wrap === "true" || wrap === "false" || containsBinding(wrap)) {
    issues.add(
      node,
      "wrap",
      'can\'t be combined with overflow, which replaces it (expected one of them: overflow="wrap" for wrapped lines, or wrap="false" alone for one unwrapped line)',
    );
  }
}

const BOOLEAN = ["true", "false"] as const;

/** Booleans, enums, numbers and colours (`CheckElementAttributes`). */
function checkElementAttributes(
  node: GuiNode,
  isComponent: boolean,
  issues: Issues,
  opts: ValidateOptions,
): void {
  for (const attr of ["visible", "enabled", "focusable", "defaultFocus", "tabStrip"]) {
    checkEnum(node, attr, BOOLEAN, issues);
  }
  // On a Stack, wrap is checked by checkStackAttributes.
  if (node.tag !== STACK) {
    checkEnum(node, "wrap", ["true", "false", "horizontal", "vertical", "both"], issues);
  }
  checkOverflow(node, issues);
  if (isComponent) {
    checkDataReference(node, "data", issues);
    return;
  }
  for (const attr of ["selected", "modal", "hideWithMouse"]) checkEnum(node, attr, BOOLEAN, issues);
  checkEnum(node, "textAlign", ["LEFT", "CENTER", "RIGHT"], issues);
  checkInt(node, "fontSize", 1, 200, "a font size in pixels", issues);
  checkInt(node, "borderSize", 0, 1000, "a border width in pixels", issues);
  checkInt(node, "layer", -1000, 1000, "a whole-number layer", issues);
  for (const attr of ["color", "backgroundColor", "borderColor"]) checkColor(node, attr, issues, opts);
  if ("tooltipData" in node.attrs) checkDataReference(node, "tooltipData", issues);
  if (node.tag === "Glyph") checkBindingName(node, "binding", issues);
}

/** A Stack's direction, spacing, align and wrap, and its two `auto` dead ends (`CheckStackAttributes`). */
function checkStackAttributes(node: GuiNode, issues: Issues): void {
  for (const attr of ["direction", "spacing", "align", "wrap"]) {
    if (containsBinding(node.attrs[attr] ?? "")) {
      issues.add(node, attr, "can't be bound: a <Stack>'s attributes take static values only");
    }
  }
  checkEnum(node, "direction", ["vertical", "horizontal"], issues);
  checkEnum(node, "align", ["start", "center", "end", "stretch"], issues);
  checkInt(node, "spacing", 0, MAX_LAYOUT_PIXELS, "a gap in pixels", issues);
  const wrap = staticValue(node, "wrap");
  if (wrap === "horizontal" || wrap === "vertical" || wrap === "both") {
    issues.add(
      node,
      "wrap",
      "is a navigation wrap, which a <Stack> doesn't take: on a Stack, wrap flows children onto new lines (expected true or false; for navigation wrap, put it on a <Panel> around the Stack)",
    );
  } else {
    checkEnum(node, "wrap", BOOLEAN, issues);
  }
  if ("text" in node.attrs) {
    issues.add(
      node,
      "text",
      "isn't drawn by a <Stack>, which only holds children (expected a <Text> inside the Stack)",
    );
  }
  const auto = staticAutoAxes(node);
  const vertical = node.attrs.direction !== "horizontal";
  const autoAlong = vertical ? auto.h : auto.w;
  const autoAcross = vertical ? auto.w : auto.h;
  if (autoAlong && node.attrs.wrap === "true") {
    issues.add(
      node,
      "wrap",
      `has nothing to wrap at: the Stack's size is auto along its direction, so it grows to fit one line (expected wrap="false", or a ${vertical ? "height" : "width"} in size)`,
    );
  }
  if (autoAcross && node.attrs.align === "stretch" && node.attrs.wrap !== "true") {
    const anyChild = node.children.length > 0;
    const anyAnchored = node.children.some((c) => "anchor" in c.attrs);
    if (anyChild && !anyAnchored) {
      const axis = vertical ? "width" : "height";
      issues.add(
        node,
        "align",
        `stretches every child to the Stack's ${axis}, which is auto, so nothing gives it a size (expected another align, a child with an anchor across, or a ${axis} in size)`,
      );
    }
  }
}

/**
 * Whether a child can add to its `auto` parent's size on one axis, judged from its
 * static attributes (`CouldSizeAutoParent`). A bound or invalid value counts.
 */
function couldSizeAutoParent(child: GuiNode, x: boolean, inStack: boolean): boolean {
  if (child.attrs.visible === "false") return false;
  const relPart = (attr: string, fallback: string): number | null => {
    const value = child.attrs[attr] || fallback;
    if (containsBinding(value)) return null;
    const parsed = parseDim(value, true);
    if (!parsed.ok) return null;
    return x ? parsed.value.dim.rel1 : parsed.value.dim.rel2;
  };
  if (child.tag === "GridLayout") {
    const rel = relPart("cellSize", "1,1,0,0");
    return rel === null || rel === 0;
  }
  if ("margin" in child.attrs) return false;
  const size = relPart("size", child.tag === "Glyph" ? "0,0,20,20" : "1,1,0,0");
  if (size !== null && size !== 0) return false;
  if (inStack) return true;
  const anchor = staticValue(child, "anchor");
  if (anchor !== undefined) {
    const point = anchorPoint(anchor);
    return point === null || (x ? point[0] : point[1]) === 0;
  }
  const position = relPart("position", "0,0,0,0");
  return position === null || position === 0;
}

/** An `auto` axis nothing in `parent`'s children can size, or "" (`UnsizableAutoAxis`). */
function unsizableAutoAxis(parent: GuiNode, auto: AutoAxes, inStack: boolean): string {
  if (parent.children.length === 0) return "";
  const w = parent.children.some((c) => couldSizeAutoParent(c, true, inStack));
  const h = parent.children.some((c) => couldSizeAutoParent(c, false, inStack));
  if (auto.w && !w) return "width";
  if (auto.h && !h) return "height";
  return "";
}

/** `auto` where nothing measures it (`CheckAutoTag`). */
function checkAutoTag(node: GuiNode, issues: Issues): void {
  const auto = staticAutoAxes(node);
  if (!auto.w && !auto.h) return;
  if (node.tag === "Glyph") {
    issues.add(
      node,
      "size",
      "can't be auto on a <Glyph>, whose box is its art's size; a key cap widens itself to fit (expected a size in pixels)",
    );
    return;
  }
  if (node.tag === "PromptBar") {
    issues.add(
      node,
      "size",
      "can't be auto on a <PromptBar>, which shrinks to its prompts itself (expected the box the bar may use)",
    );
    return;
  }
  if ("text" in node.attrs || node.tag === "Component") return;
  const axis = unsizableAutoAxis(node, auto, node.tag === STACK);
  if (axis !== "") {
    issues.add(
      node,
      "size",
      `is auto in ${axis}, but none of its children can give it one: each is hidden, sized or placed relative to it, or anchored past its start (expected a child sized and placed in pixels or auto that way, or a ${axis} in pixels)`,
    );
  }
}

/** direction, spacing and align anywhere but a Stack (`CheckNotStackAttributes`). */
function checkNotStackAttributes(node: GuiNode, issues: Issues): void {
  for (const attr of ["direction", "spacing", "align"]) {
    if (attr in node.attrs) {
      issues.add(node, attr, `is only for <Stack> (expected no ${attr} on a <${node.tag}>)`);
    }
  }
}

/** The anchors that name a point across a Stack of the given direction. */
export function stackCrossAnchors(vertical: boolean): readonly string[] {
  return vertical ? ["left", "center", "right"] : ["top", "center", "bottom"];
}

/** A child of a Stack: what would place it itself is refused (`CheckStackChild`). */
function checkStackChild(node: GuiNode, stack: GuiNode, issues: Issues): void {
  if (node.tag === "GridLayout") {
    issues.add(
      node,
      null,
      "can't be directly inside a <Stack>: its cells would each become a separate Stack child (expected the GridLayout inside a sized <Panel> in the Stack)",
    );
    return;
  }
  const position = staticValue(node, "position");
  if (position !== undefined) {
    const parsed = parseDim(position);
    if (parsed.ok && (parsed.value.dim.rel1 !== 0 || parsed.value.dim.rel2 !== 0)) {
      issues.add(
        node,
        "position",
        "has a relative part, which a child of a <Stack> doesn't use (expected 0,0,px,px: the Stack places it; the pixel part along the Stack adds a gap before it, across it shifts it)",
      );
    }
  }
  if ("margin" in node.attrs) {
    issues.add(
      node,
      "margin",
      "can't be used in a <Stack>: margin stretches a child over its parent both ways, and a Stack places its children itself (expected size, and position's pixel part for gaps)",
    );
  }
  if ("pivot" in node.attrs) {
    issues.add(
      node,
      "pivot",
      "can't be used in a <Stack>, which places its children itself (expected an anchor across the Stack, which sets the matching pivot)",
    );
  }
  const anchor = staticValue(node, "anchor");
  const direction = stack.attrs.direction ?? "";
  if (anchor === undefined || !["", "vertical", "horizontal"].includes(direction)) return;
  const vertical = direction !== "horizontal";
  const across = stackCrossAnchors(vertical);
  if (anchorPoint(anchor) === null || across.includes(anchor)) return;
  issues.add(
    node,
    "anchor",
    `doesn't name a point across this ${vertical ? "vertical" : "horizontal"} <Stack>, which places its children ${vertical ? "down it" : "along it"} itself (expected ${oneOf(across)})`,
  );
}

/** Every element in the subtree under `node`, as `CheckLayoutNode` walks it. */
function checkLayoutNode(
  node: GuiNode,
  issues: Issues,
  opts: ValidateOptions,
  gridTemplate: boolean,
  stack: GuiNode | null,
): void {
  const tag = node.tag;
  const panelLike = isPanelLike(tag);
  const isComponent = tag === "Component";
  if (stack) checkStackChild(node, stack, issues);
  if (tag === STACK) checkStackAttributes(node, issues);
  else if (panelLike || isComponent) checkNotStackAttributes(node, issues);
  if (panelLike || isComponent) {
    if (panelLike) {
      checkBindableDim(node, "position", issues);
      checkBindableDim(node, "size", issues);
    } else {
      checkStaticDim(node, "position", issues, false);
      checkStaticDim(node, "size", issues, true);
    }
    checkAutoTag(node, issues);
    checkPlacement(node, issues);
    checkElementAttributes(node, isComponent, issues, opts);
    if (isComponent) {
      if (!node.attrs.src) issues.add(node, null, "has no src (expected the component's XML file)");
      checkComponentFile(node, "src", "the component's XML file", issues, opts);
    } else {
      checkComponentFile(node, "tooltip", "the tooltip's XML file", issues, opts);
      checkTooltipFile(node, issues, opts);
      checkTexture(node, issues, opts);
    }
    if (gridTemplate) {
      for (const attr of ["size", "position", "margin", "anchor", "pivot"]) {
        if (attr in node.attrs) {
          issues.add(
            node,
            attr,
            "can't be set on a GridLayout's cell template; the grid places and sizes its cells (cellSize, gutter)",
          );
        }
      }
    }
    if (tag === "PromptBar") {
      if ("padding" in node.attrs) {
        issues.add(node, "padding", "isn't supported on a <PromptBar>, which spaces its prompts itself");
      }
      for (const prompt of node.children) {
        if (prompt.tag !== "Prompt") {
          issues.add(
            prompt,
            null,
            'isn\'t allowed in a <PromptBar> (expected <Prompt action="..." label="..."/>)',
          );
          continue;
        }
        if (!prompt.attrs.action) {
          issues.add(prompt, null, "has no action (expected a binding name such as UI_SELECT)");
        }
        checkBindingName(prompt, "action", issues);
      }
    }
  } else if (tag === "GridLayout") {
    checkStaticDim(node, "cellSize", issues, false);
    const gutter = node.attrs.gutter;
    if (gutter !== undefined) {
      const parsed = parseInts(gutter, 2);
      if (!parsed.ok) {
        issues.add(node, "gutter", `${parsed.problem} (expected 2 comma-separated pixel gaps: x,y)`);
      }
    }
    if ("dataCollection" in node.attrs) checkDataReference(node, "dataCollection", issues);
    for (const attr of ["rows", "columns"]) {
      const value = node.attrs[attr];
      if (value === undefined) continue;
      const parsed = parseInts(value, 1);
      if (!parsed.ok || parsed.value[0] < 0) issues.add(node, attr, "isn't a whole number, 0 or more");
    }
    if (node.children.length !== 1) {
      issues.add(
        node,
        null,
        `has ${node.children.length} children (expected exactly 1, the cell template)`,
      );
    }
    for (const child of node.children) checkLayoutNode(child, issues, opts, true, null);
    return;
  } else {
    issues.add(
      node,
      null,
      "isn't an element a screen can hold (expected Panel, Text, Glyph, PromptBar, Stack, Component or GridLayout)",
    );
    return;
  }
  if (isComponent || tag === "PromptBar") return;
  for (const child of node.children) {
    checkLayoutNode(child, issues, opts, false, tag === STACK ? node : null);
  }
}

/**
 * Every problem the game's loader would report for this file, in document order.
 * An empty list means the game loads it (as far as the XML alone can tell; see the
 * module comment for what isn't checked).
 */
export function validateGui(root: GuiNode, opts: ValidateOptions): ValidationIssue[] {
  const issues = new Issues();
  if (root.tag !== "View") {
    issues.add(root, null, "is the root element (expected <View>)");
    return issues.list;
  }
  for (const child of root.children) checkLayoutNode(child, issues, opts, false, null);
  return issues.list;
}

/** A loaded palette's names as {@link ValidateOptions.paletteNames} wants them. */
export function paletteNameSet(palette: Readonly<Record<string, string>>): ReadonlySet<string> {
  return new Set(Object.keys(palette));
}

/**
 * The issues in `after` that `before` doesn't have: what an edit would introduce. An
 * issue is identified by its node, attribute and problem (not its message, which
 * names the element's id, so renaming an element with an old problem isn't "new").
 * Counted, so a second copy of an existing problem is new.
 */
export function introducedIssues(
  before: readonly ValidationIssue[],
  after: readonly ValidationIssue[],
): ValidationIssue[] {
  const key = (i: ValidationIssue) => `${i.nodeId}\u0000${i.attr ?? ""}\u0000${i.problem}`;
  const counts = new Map<string, number>();
  for (const i of before) counts.set(key(i), (counts.get(key(i)) ?? 0) + 1);
  const out: ValidationIssue[] = [];
  for (const i of after) {
    const left = counts.get(key(i)) ?? 0;
    if (left > 0) counts.set(key(i), left - 1);
    else out.push(i);
  }
  return out;
}

/** Group issues by node, for per-row badges and per-field hints. */
export function issuesByNode(issues: readonly ValidationIssue[]): Map<string, ValidationIssue[]> {
  const out = new Map<string, ValidationIssue[]>();
  for (const issue of issues) {
    const list = out.get(issue.nodeId);
    if (list) list.push(issue);
    else out.set(issue.nodeId, [issue]);
  }
  return out;
}
