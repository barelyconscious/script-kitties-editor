/**
 * guiTooltipPlacement — the pure, unit-testable math behind the XGUI preview's
 * tooltip simulation (tasks 515/516). It owns two concerns, both coordinate math and
 * neither React/DOM:
 *
 *   1. HIT-TESTING (`rectContainsPoint` / `pickTopmostRect`) — given the pointer in
 *      SCREEN coordinates and the registered tooltip providers' screen rects, pick
 *      the provider under the cursor. Screen space is used because
 *      `getBoundingClientRect` is already screen-space, so the pointer test is free
 *      of zoom/pan. "Topmost" v1 = the LAST registered match (≈ paint order — a
 *      later sibling / a mounted child registers after, so it wins over an
 *      overlapping earlier provider). Refined via z-order later if needed.
 *
 *   2. SCREEN→STAGE CONVERSION (`screenRectToStageRect`) — convert a provider's
 *      screen rect into the stage's LOGICAL 1280×768 space (the one place the
 *      zoom/pan transform is undone), so downstream math is trivial and testable in a
 *      single coordinate space. The stage is drawn `translate(pan) scale(scale)` from
 *      its top-left, so `logical = (screen - stageScreenOrigin) / scale`.
 *
 *   3. PLACEMENT (`placeTooltip`) — where the game puts a tooltip of a given size
 *      beside its owner (`XGUI::PlaceTooltip`, worlds-cpp `XGUI.cpp`, step 3's FOC-7):
 *      right, left, below, then above, the first that fits on the canvas, else the
 *      roomiest side slid onto it. Since step 2a a tooltip is sized to its content
 *      (`auto` both ways, with the canvas as its room); the preview measures the
 *      rendered card and places it with this.
 */

/** The gap between a tooltip and its owner, in stage pixels (`TOOLTIP_GAP`, `XGUI.h`). */
export const TOOLTIP_GAP = 8;

/**
 * Where a `w`×`h` tooltip goes beside `owner` on a `canvasW`×`canvasH` canvas, as
 * `XGUI::PlaceTooltip` decides.
 */
export function placeTooltip(
  owner: StageRect,
  w: number,
  h: number,
  canvasW: number,
  canvasH: number,
): { x: number; y: number } {
  // Slides start so [start, start + size) lies in [0, limit), or to 0 when it can't.
  const clamp = (start: number, size: number, lim: number) =>
    Math.max(0, Math.min(start, lim - size));
  const onCanvas = (x: number, y: number) =>
    x >= 0 && y >= 0 && x + w <= canvasW && y + h <= canvasH;
  const alongY = clamp(owner.y, h, canvasH);
  const alongX = clamp(owner.x, w, canvasW);
  const rightX = owner.x + owner.width + TOOLTIP_GAP;
  const belowY = owner.y + owner.height + TOOLTIP_GAP;
  // In preference order; room is the space on that side as a share of the
  // tooltip's size along the same axis.
  const sides = [
    { x: rightX, y: alongY, room: (canvasW - rightX) / Math.max(w, 1) },
    { x: owner.x - TOOLTIP_GAP - w, y: alongY, room: (owner.x - TOOLTIP_GAP) / Math.max(w, 1) },
    { x: alongX, y: belowY, room: (canvasH - belowY) / Math.max(h, 1) },
    { x: alongX, y: owner.y - TOOLTIP_GAP - h, room: (owner.y - TOOLTIP_GAP) / Math.max(h, 1) },
  ];
  let roomiest = sides[0];
  for (const side of sides) {
    if (onCanvas(side.x, side.y)) return { x: side.x, y: side.y };
    if (side.room > roomiest.room) roomiest = side;
  }
  return { x: clamp(roomiest.x, w, canvasW), y: clamp(roomiest.y, h, canvasH) };
}

/** A rect in stage-logical space: top-left `x`/`y` plus `width`/`height`. */
export type StageRect = { x: number; y: number; width: number; height: number };

/**
 * The subset of a `DOMRect` the hit-test reads — screen-space edges. A real
 * `DOMRect` satisfies this, so a provider's `getBoundingClientRect()` is passed
 * straight through.
 */
export type ScreenRectEdges = { left: number; top: number; right: number; bottom: number };

/** The subset of a `DOMRect` the screen→stage conversion reads. */
export type ScreenRectOrigin = { left: number; top: number; width: number; height: number };

/**
 * Convert a provider's SCREEN rect into the stage's LOGICAL 1280×768 space. The stage
 * is rendered `translate(pan) scale(scale)` from its top-left, so a child painted at
 * logical `(lx, ly)` sits on screen at `stageOrigin + logical * scale`; inverting
 * gives `logical = (screen - stageOrigin) / scale`. `stageOrigin` is the stage
 * element's own `getBoundingClientRect()` (its transformed top-left), so pan is baked
 * in and only the scale division remains.
 *
 * A non-finite/non-positive `scale` falls back to a 1:1 mapping (defense-in-depth; the
 * caller passes the clamped view scale, always > 0).
 */
export function screenRectToStageRect(
  child: ScreenRectOrigin,
  stageOrigin: { left: number; top: number },
  scale: number,
): StageRect {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    x: (child.left - stageOrigin.left) / s,
    y: (child.top - stageOrigin.top) / s,
    width: child.width / s,
    height: child.height / s,
  };
}

/** Whether a screen point lies within a screen rect (edges inclusive). */
export function rectContainsPoint(rect: ScreenRectEdges, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * Pick the TOPMOST provider whose screen rect contains the pointer, or `null` when
 * none do. Topmost v1 = the LAST match in registration order (≈ paint order): later
 * siblings and mounted children register after their neighbours, so the last
 * containing rect is the one painted on top. Entries are scanned in order and the
 * final match wins.
 *
 * Generic over the entry shape (only `rect` is read) so the caller can carry `src` /
 * `data` / a key on each entry and get the chosen one back whole.
 */
export function pickTopmostRect<T extends { rect: ScreenRectEdges }>(
  entries: readonly T[],
  x: number,
  y: number,
): T | null {
  let hit: T | null = null;
  for (const entry of entries) {
    if (rectContainsPoint(entry.rect, x, y)) hit = entry;
  }
  return hit;
}

/**
 * The tooltip simulation's Alt-gated hover decision (task 519): the preview only
 * peeks a tooltip while Alt/Option is held, so the target is the topmost provider
 * under the pointer ONLY when `altHeld` is true and a pointer position is known.
 * A released Alt (`altHeld === false`) or an unknown pointer (`null`, e.g. the
 * cursor has never entered the stage) yields `null` → hide.
 *
 * Extracted from the React controller so the gating is a pure, unit-testable step
 * shared by BOTH entry points that drive the peek: the pointermove handler and the
 * window Alt keydown/keyup re-evaluation from the last stored pointer.
 */
export function pickHoverTarget<T extends { rect: ScreenRectEdges }>(
  entries: readonly T[],
  pointer: { x: number; y: number } | null,
  altHeld: boolean,
): T | null {
  if (!altHeld || !pointer) return null;
  return pickTopmostRect(entries, pointer.x, pointer.y);
}
