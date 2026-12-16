/**
 * guiLayoutCss — maps an element's step 2a layout attributes onto CSS for the
 * preview (worlds-cpp `design/gui/lld_viewport_layout.md` §4 and §6).
 *
 * The game places every element itself (`PlaceRect`, `ArrangeStack`, `SizeIn` in
 * `XGUITypes.cpp`, `XGUIStack.h`, `XGUI.cpp`). The preview lets the browser do it,
 * so each game rule becomes the CSS that lands in the same place:
 *
 *  - `position`/`size` → `calc(rel × content + px)` on an absolutely placed box.
 *  - `pivot` → `translate(-px × 100%, -py × 100%)` (a transform's percentages are of
 *    the element's own size, as a pivot's fractions are).
 *  - `anchor` → the anchor point replaces position's relative part, and sets the
 *    pivot unless `pivot` is given; position's pixel part is the offset from it.
 *  - `margin` → a full-stretch size and position, as `ReadPlacement` builds them.
 *  - `minSize`/`maxSize` → `min-width`/`max-width` (CSS lets min win over max, as
 *    `PlacedSize` does).
 *  - `padding` → CSS padding, which insets the element's text and in-flow children;
 *    absolutely placed children are inset by computing against the content box
 *    (CSS would place them against the padding box).
 *  - `<Stack>` → a flex box: `direction`, `spacing` as `gap`, `align` as
 *    `align-items`, `wrap` as `flex-wrap` with lines packed at the start; a child's
 *    `anchor` across the Stack overrides align; position's pixel part along adds a
 *    gap before the child, across it shifts the child.
 *  - `auto` in a size → `max-content`/`fit-content` capped by the parent's content
 *    box (the room the game measures in) and `maxSize`. A Stack and a Text measure
 *    natively. Any other `auto` container becomes a one-cell CSS grid whose children
 *    placed in pixels on both axes are in-flow grid items (offset by margins), so the
 *    grid sizes to their furthest extent, as `MeasureContent` does; children placed
 *    relative to it stay absolute and don't count.
 *  - Text `overflow` → wrapping (`wrap`, `grow`) or one clipped line with an
 *    ellipsis; `wrap="false"` is one unwrapped line.
 *
 * Values here are RESOLVED attribute strings (tokens already bound). A value the
 * game wouldn't accept lays out as its default; the validator reports it.
 *
 * Pure: no DOM, no React at runtime (the CSSProperties import is a type).
 */

import type { CSSProperties } from "react";
import { anchorPoint, parseDoubles, parseInts } from "./guiDim";
import { calcAxis, DEFAULT_POSITION, DEFAULT_SIZE, parseLayoutDim } from "./guiGeometry";

/** Left, top, right, bottom insets in stage pixels. */
export type Insets = readonly [number, number, number, number];

const NO_INSETS: Insets = [0, 0, 0, 0];

/** A Stack's `align` across its direction. */
export type StackAlign = "start" | "center" | "end" | "stretch";

/**
 * How a box lays out its children, which decides how each child places itself:
 *  - `box`: children are absolutely placed against the content box (the box minus
 *    `pad`).
 *  - `stack`: children are flex items.
 *  - `autoBox`: an `auto` container that isn't a Stack; children placed in pixels
 *    are in-flow grid items, the rest are absolutely placed as in `box`.
 */
export type ParentLayout =
  | { kind: "box"; pad: Insets }
  | { kind: "autoBox"; pad: Insets }
  | { kind: "stack"; vertical: boolean; align: StackAlign };

/** The stage, and any box with no padding. */
export const ROOT_LAYOUT: ParentLayout = { kind: "box", pad: NO_INSETS };

/** What {@link layoutBox} works out for one element. */
export type BoxLayout = {
  /** The box's own CSS: where it sits and, for a container, how it lays out. */
  style: CSSProperties;
  /** How this box lays out its children (pass to each child's {@link layoutBox}). */
  childLayout: ParentLayout;
};

/** The parsed placement attributes, with the game's defaults for what's absent or invalid. */
type Placement = {
  position: ReturnType<typeof parseLayoutDim>;
  size: ReturnType<typeof parseLayoutDim>;
  anchored: boolean;
  anchorX: number;
  anchorY: number;
  pivotX: number;
  pivotY: number;
  minW: number;
  minH: number;
  maxW: number;
  maxH: number;
  pad: Insets;
};

function ints(value: string | undefined, count: number): number[] | null {
  if (value === undefined) return null;
  const parsed = parseInts(value, count);
  return parsed.ok && parsed.value.every((v) => v >= 0) ? parsed.value : null;
}

/** Read the placement attributes as `ParsePlacement` + `ReadPlacement` do. */
function readPlacement(
  attrs: Readonly<Record<string, string>>,
  override?: { position: string; size: string },
): Placement {
  let position = parseLayoutDim(override?.position ?? attrs.position ?? DEFAULT_POSITION);
  let size = parseLayoutDim(override?.size ?? attrs.size ?? DEFAULT_SIZE);
  let anchored = false;
  let anchorX = 0;
  let anchorY = 0;
  let pivotX = 0;
  let pivotY = 0;
  // A grid cell's placement is the grid's: only its own min/max/padding apply.
  if (!override) {
    const margin = attrs.margin !== undefined ? parseInts(attrs.margin, 4) : null;
    if (margin?.ok) {
      // left, top, right, bottom → full stretch less the margins, at the top-left
      // margin (ReadPlacement). The validator refuses margin beside the others.
      const [l, t, r, b] = margin.value;
      size = { relX: 1, relY: 1, absX: -(l + r), absY: -(t + b), autoX: false, autoY: false };
      position = { relX: 0, relY: 0, absX: l, absY: t, autoX: false, autoY: false };
    } else {
      const point = attrs.anchor !== undefined ? anchorPoint(attrs.anchor) : null;
      if (point) {
        anchored = true;
        [anchorX, anchorY] = point;
        [pivotX, pivotY] = point;
      }
      const pivot = attrs.pivot !== undefined ? parseDoubles(attrs.pivot, 2) : null;
      if (pivot?.ok) [pivotX, pivotY] = pivot.value;
    }
  }
  const min = ints(attrs.minSize, 2) ?? [0, 0];
  const max = ints(attrs.maxSize, 2) ?? [0, 0];
  const pad = (ints(attrs.padding, 4) ?? NO_INSETS) as unknown as Insets;
  return {
    position,
    size,
    anchored,
    anchorX,
    anchorY,
    pivotX,
    pivotY,
    minW: min[0],
    minH: min[1],
    maxW: max[0],
    maxH: max[1],
    pad,
  };
}

/** `calc(start + rel × (100% − insets) + px)`, or the plain form with no insets. */
function insetCalc(rel: number, abs: number, start: number, total: number): string {
  if (start === 0 && total === 0) return calcAxis(rel, abs);
  return `calc(${start}px + ${rel} * (100% - ${total}px) + ${abs}px)`;
}

/** A length in px, or undefined for "no limit" (0). */
function limit(px: number): string | undefined {
  return px > 0 ? `${px}px` : undefined;
}

/** The pivot as a transform, or undefined at the top-left. */
function pivotTransform(p: Placement): string | undefined {
  if (p.pivotX === 0 && p.pivotY === 0) return undefined;
  return `translate(${-p.pivotX * 100}%, ${-p.pivotY * 100}%)`;
}

/** Whether a child of an `auto` container is placed in pixels on both axes (`MeasureContent`). */
function placedInPixels(p: Placement, attrs: Readonly<Record<string, string>>): boolean {
  if (attrs.margin !== undefined) return false;
  const xInPixels = (p.anchored ? p.anchorX === 0 : p.position.relX === 0) && (p.size.autoX || p.size.relX === 0);
  const yInPixels = (p.anchored ? p.anchorY === 0 : p.position.relY === 0) && (p.size.autoY || p.size.relY === 0);
  return xInPixels && yInPixels;
}

/**
 * The CSS for one element and for its children's layout.
 *
 * @param tag the element's tag (`Stack` and `Text` lay out differently).
 * @param attrs its resolved attributes.
 * @param parent how its parent lays out children (from the parent's {@link layoutBox}).
 * @param override a GridLayout cell's grid-assigned position and size.
 */
export function layoutBox(
  tag: string,
  attrs: Readonly<Record<string, string>>,
  parent: ParentLayout,
  override?: { position: string; size: string },
): BoxLayout {
  const p = readPlacement(attrs, override);
  const style: CSSProperties = {};
  const isText = tag === "Text";

  if (parent.kind === "stack") {
    placeInStack(style, p, attrs, parent);
  } else if (parent.kind === "autoBox" && !override && placedInPixels(p, attrs)) {
    placeInAutoBox(style, p);
  } else {
    placeAbsolute(style, p, parent.pad);
  }

  // Padding insets the element's own text and in-flow children; absolute children
  // are inset through the child layout's `pad` (see insetCalc).
  if (p.pad.some((v) => v !== 0)) {
    style.padding = `${p.pad[1]}px ${p.pad[2]}px ${p.pad[3]}px ${p.pad[0]}px`;
  }
  style.boxSizing = "border-box";

  let childLayout: ParentLayout = { kind: "box", pad: p.pad };
  if (tag === "Stack") {
    childLayout = stackContainer(style, attrs);
  } else if ((p.size.autoX || p.size.autoY) && !isText && !override) {
    // One cell, so every in-flow child overlaps at the content box's origin and the
    // grid is as big as the furthest of them.
    style.display = "grid";
    style.gridTemplateColumns = "auto";
    style.gridTemplateRows = "auto";
    childLayout = { kind: "autoBox", pad: p.pad };
  }

  if (isText) textOverflow(style, attrs);
  return { style, childLayout };
}

/** An absolutely placed box in a parent whose content box is the parent less `pad`. */
function placeAbsolute(style: CSSProperties, p: Placement, pad: Insets): void {
  const [pl, pt, pr, pb] = pad;
  const padW = pl + pr;
  const padH = pt + pb;
  style.position = "absolute";
  style.left = insetCalc(p.anchored ? p.anchorX : p.position.relX, p.position.absX, pl, padW);
  style.top = insetCalc(p.anchored ? p.anchorY : p.position.relY, p.position.absY, pt, padH);
  // An `auto` width measures within the parent's content box, capped by maxSize
  // (SizeIn's room), whatever the position's offset.
  const room = padW === 0 ? "100%" : `calc(100% - ${padW}px)`;
  if (p.size.autoX) {
    style.width = "max-content";
    style.maxWidth = p.maxW > 0 ? `min(${room}, ${p.maxW}px)` : room;
  } else {
    style.width = insetCalc(p.size.relX, p.size.absX, 0, padW);
    style.maxWidth = limit(p.maxW);
  }
  if (p.size.autoY) {
    style.height = "auto";
  } else {
    style.height = insetCalc(p.size.relY, p.size.absY, 0, padH);
  }
  style.maxHeight = limit(p.maxH);
  style.minWidth = limit(p.minW);
  style.minHeight = limit(p.minH);
  style.transform = pivotTransform(p);
}

/**
 * A pixel-placed child of an `auto` container: an in-flow item of its one-cell grid,
 * offset by margins so the grid's size is its furthest edge.
 */
function placeInAutoBox(style: CSSProperties, p: Placement): void {
  style.position = "relative";
  style.gridArea = "1 / 1";
  style.justifySelf = "start";
  style.alignSelf = "start";
  style.marginLeft = `${p.position.absX}px`;
  style.marginTop = `${p.position.absY}px`;
  style.width = p.size.autoX ? "fit-content" : `${p.size.absX}px`;
  style.height = p.size.autoY ? "auto" : `${p.size.absY}px`;
  style.minWidth = limit(p.minW);
  style.minHeight = limit(p.minH);
  style.maxWidth = limit(p.maxW);
  style.maxHeight = limit(p.maxH);
  style.transform = pivotTransform(p);
}

/** A child of a Stack: a flex item (`ArrangeStack`). */
function placeInStack(
  style: CSSProperties,
  p: Placement,
  attrs: Readonly<Record<string, string>>,
  stack: { vertical: boolean; align: StackAlign },
): void {
  const { vertical } = stack;
  style.position = "relative";
  style.flexShrink = 0;
  // Along: the size as written; position's pixel part is a gap before the child.
  // Across: align (or the child's own anchor across), and the pixel part shifts it.
  const along = vertical
    ? { rel: p.size.relY, abs: p.size.absY, auto: p.size.autoY }
    : { rel: p.size.relX, abs: p.size.absX, auto: p.size.autoX };
  const across = vertical
    ? { rel: p.size.relX, abs: p.size.absX, auto: p.size.autoX }
    : { rel: p.size.relY, abs: p.size.absY, auto: p.size.autoY };
  const alongKey = vertical ? "height" : "width";
  const acrossKey = vertical ? "width" : "height";

  if (along.auto) {
    // An `auto` child gets what's left of the line (step 2a deviations, story 5),
    // so it may shrink to fit; its text then wraps.
    style[alongKey] = "auto";
    if (!vertical) {
      style.flexShrink = 1;
      style.minWidth = 0;
    }
  } else {
    style[alongKey] = calcAxis(along.rel, along.abs);
  }

  const anchor = attrs.anchor !== undefined ? anchorPoint(attrs.anchor) : null;
  const anchorAcross = anchor ? (vertical ? anchor[0] : anchor[1]) : null;
  const stretched = stack.align === "stretch" && anchorAcross === null;
  if (stretched) {
    // Stretch replaces the size across, then min/max apply (ArrangeStack).
    style[acrossKey] = undefined;
  } else if (across.auto) {
    style[acrossKey] = vertical ? "fit-content" : "auto";
  } else {
    style[acrossKey] = calcAxis(across.rel, across.abs);
  }
  if (anchorAcross !== null) {
    style.alignSelf = anchorAcross === 0 ? "flex-start" : anchorAcross === 1 ? "flex-end" : "center";
  }

  const gap = vertical ? p.position.absY : p.position.absX;
  const shift = vertical ? p.position.absX : p.position.absY;
  if (gap !== 0) style[vertical ? "marginTop" : "marginLeft"] = `${gap}px`;
  if (shift !== 0) style[vertical ? "left" : "top"] = `${shift}px`;

  style.minWidth = limit(p.minW) ?? style.minWidth;
  style.minHeight = limit(p.minH);
  style.maxWidth = limit(p.maxW);
  style.maxHeight = limit(p.maxH);
}

/** A Stack's own flex settings, and the layout its children get. */
function stackContainer(style: CSSProperties, attrs: Readonly<Record<string, string>>): ParentLayout {
  const vertical = attrs.direction !== "horizontal";
  const align: StackAlign =
    attrs.align === "center" || attrs.align === "end" || attrs.align === "stretch"
      ? attrs.align
      : "start";
  const spacing = ints(attrs.spacing, 1)?.[0] ?? 0;
  style.display = "flex";
  style.flexDirection = vertical ? "column" : "row";
  style.flexWrap = attrs.wrap === "true" ? "wrap" : "nowrap";
  // Wrapped lines pack at the start, each as thick as its thickest child.
  style.alignContent = "flex-start";
  style.justifyContent = "flex-start";
  style.alignItems =
    align === "center"
      ? "center"
      : align === "end"
        ? "flex-end"
        : align === "stretch"
          ? "stretch"
          : "flex-start";
  if (spacing > 0) style.gap = `${spacing}px`;
  return { kind: "stack", vertical, align };
}

/**
 * BaconSans' height at a font size, as SDL_ttf 2.22 reports it (`TTF_FontHeight`):
 * `ceil((ascender − descender) × size / unitsPerEm)`, with the font's hhea ascender
 * 1792, descender −640 and 2048 units per em (read from the bundled .ttf). 22 at the
 * default size 18.
 */
export function baconSansHeight(fontSize: number): number {
  return Math.ceil((fontSize * (1792 + 640)) / 2048);
}

/**
 * How much shorter than CSS an `auto`-height Text is in the game. The game measures
 * `(lines − 1) × (fontSize + 6) + fontHeight` (`GUI::MeasureText`), where CSS with a
 * `fontSize + 6` line height gives `lines × (fontSize + 6)`; the difference is the
 * last line's, applied as a negative bottom margin on the text (−2 px at 18).
 */
export function autoTextHeightAdjust(fontSize: number): number {
  return baconSansHeight(fontSize) - (fontSize + 6);
}

/** Text `overflow` and the legacy `wrap="false"` (LLD §4, LAY-6). */
function textOverflow(style: CSSProperties, attrs: Readonly<Record<string, string>>): void {
  if (attrs.overflow === "ellipsis") {
    style.whiteSpace = "nowrap";
    style.overflow = "hidden";
    style.textOverflow = "ellipsis";
  } else if (attrs.overflow === undefined && attrs.wrap === "false") {
    style.whiteSpace = "nowrap";
  }
}
