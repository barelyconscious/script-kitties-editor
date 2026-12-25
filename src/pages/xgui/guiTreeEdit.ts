/**
 * guiTreeEdit — the pure, testable core behind the structure column's TREE slice
 * (F9a): the element-rule table, the add-child tree mutation, and the component
 * picker's basename source list. No React, no IO — the {@link StructureTree}
 * panel and {@link ComponentPicker} render and dispatch off these.
 *
 * The structure tree mutates the open component's {@link GuiNode} root through the
 * shared editor store (`replaceRoot`). To keep that mutation correct and testable,
 * the actual "append a child under nodeId" transform lives HERE as a pure
 * immutable function, returning a fresh root (the store's `replaceRoot` reducer
 * marks dirty). The panel is then a thin shell that calls this and dispatches.
 *
 * SCOPE: grew from ADD-only (F9a) to the full structural edit set — {@link addChild}
 * (append), {@link removeNode} (delete a subtree), and {@link moveNode} /
 * {@link canMoveTo} (re-parent/reorder via drag-and-drop, task 512). Each is a pure
 * immutable transform returning a fresh root; the store wraps them with dirty/history.
 *
 * @see design/xgui_ta.md — "Structure column" (the tree slice) and "XML Elements"
 *   (the element rules: View top-level, Component childless).
 */

import { type GuiNode, type GuiTag, mintNodeId, withNodeAttrs } from "../../lib/guiNode";
import { staticAutoAxes } from "../../lib/guiValidate";
import type { GuiFolder } from "./guiTree";

/**
 * The secondary label for a tree row, beside its tag chip: the element's authored
 * `id` (trimmed) when present, or `null` when it has none (the panel then shows just
 * the tag chip).
 *
 * Pure (no React) so the labeling rule is unit-tested without rendering the tree;
 * the {@link StructureTree} row is a thin consumer of this.
 */
export function nodeLabel(node: GuiNode): { tag: GuiTag; secondary: string | null } {
  const id = node.attrs.id?.trim();
  return { tag: node.tag, secondary: id ? id : null };
}

/**
 * The PRIMARY label a tree row shows — the element's IDENTITY rather than its tag
 * (the tag is conveyed by the row's per-tag icon + color), so e.g. a `<Panel
 * id="Panel1">` reads as `Panel1`, not `Panel`. A tag labels by its authored `id`
 * (trimmed) when present, and falls back to the bare tag name when it has none — so
 * the row is never empty (an idless id-bearing element is additionally flagged by the
 * tree's missing-id warning).
 *
 * Pure (no React) so the labeling rule is unit-tested without rendering the tree.
 */
export function treeNodePrimaryLabel(node: GuiNode): { text: string; placeholder: boolean } {
  // A <Prompt> has no id; its action and label are what tell prompts apart.
  if (node.tag === "Prompt") {
    const action = node.attrs.action?.trim() || "Prompt";
    const label = node.attrs.label?.trim();
    return { text: label ? `${action} · ${label}` : action, placeholder: false };
  }
  const id = node.attrs.id?.trim();
  return id ? { text: id, placeholder: false } : { text: node.tag, placeholder: false };
}

/**
 * The tags a user can ADD as a child under the given parent NODE, honoring the
 * phase-1 structural rules. This is CHILDREN-AWARE — some rules depend not just on
 * the parent's tag but on what it already contains (a GridLayout holds one child; a
 * Panel/View holds at most one GridLayout), so it takes the parent node, not just
 * its tag.
 *
 *  - `<View>` is the TOP-LEVEL element only — it is never added as a child, so it
 *    never appears in any parent's allow-list.
 *  - `<Component>` cannot have children (design: "Components cannot have
 *    children"), so its allow-list is empty.
 *  - `<Text>` is a LEAF — it carries text content and cannot hold children (nesting
 *    under it is a runtime parse error), so its allow-list is empty too.
 *  - `<Panel>`, `<Glyph>` and `<View>` are ordinary visual containers: they may hold
 *    `<Panel>`/`<Text>`/`<Component>`/`<Glyph>`/`<PromptBar>` and a single
 *    `<GridLayout>` (only when they don't ALREADY contain one — a grid fills its
 *    container, so sibling grids are meaningless). A `<Glyph>` is built as a Panel
 *    by the engine (`GUILoader::GetGlyph`), so it holds children the same way
 *    (`component_prompt.xml` nests its label in one).
 *  - `<GridLayout>` repeats a SINGLE child of tag Panel/Text/Component/Glyph/Stack — so
 *    it offers those ONLY while it is empty, and offers NOTHING once it has its
 *    one child (no `+`).
 *  - `<Stack>` holds the same boxes as a Panel but no `<GridLayout>` (its cells would
 *    become separate Stack children, which the game refuses).
 *  - `<PromptBar>` holds `<Prompt>`s only; a `<Prompt>` is a leaf.
 *
 * Returned in a stable, human-sensible order (containers first, then GridLayout) so
 * the context menu reads the same every time.
 */
export function allowedChildTags(parent: GuiNode): GuiTag[] {
  const hasGrid = parent.children.some((c) => c.tag === "GridLayout");
  switch (parent.tag) {
    case "View":
    case "Panel":
    case "Empty":
    case "Glyph": {
      // Visual container: any box-producing child plus a single <GridLayout>.
      const boxes: GuiTag[] = ["Panel", "Text", "Component", "Glyph", "PromptBar", "Stack", "List"];
      return hasGrid || parent.tag === "Empty" ? boxes : [...boxes, "GridLayout"];
    }
    case "Stack":
      return ["Panel", "Text", "Component", "Glyph", "PromptBar", "Stack", "List"];
    case "List": {
      // One cell template while it has none, and one <Empty> while it has none.
      const hasTemplate = parent.children.some((c) => c.tag !== "Empty");
      const hasEmpty = parent.children.some((c) => c.tag === "Empty");
      return [
        ...(hasTemplate ? [] : (["Panel", "Text", "Component", "Glyph", "Stack"] as GuiTag[])),
        ...(hasEmpty ? [] : (["Empty"] as GuiTag[])),
      ];
    }
    case "Text":
      // A <Text> is a LEAF: it carries text content and cannot hold child elements
      // (nesting children under a <Text> is a parse error in the runtime). Empty.
      return [];
    case "GridLayout":
      // A grid repeats ONE child; offer its legal child tags only while empty.
      return parent.children.length === 0 ? ["Panel", "Text", "Component", "Glyph", "Stack"] : [];
    case "Component":
    case "Prompt":
      // <Component> and <Prompt> are childless by rule.
      return [];
    case "PromptBar":
      return ["Prompt"];
    default: {
      const _never: never = parent.tag;
      return _never;
    }
  }
}

/** Whether a child of `childTag` may be added under the given parent NODE. */
export function canAddChild(parent: GuiNode, childTag: GuiTag): boolean {
  return allowedChildTags(parent).includes(childTag);
}

/**
 * The palette color name a freshly-added `<Text>` is seeded with — the project's
 * standard text color, defined in `Data/palette.json`. Referenced by name (not a
 * literal `r,g,b,a` code) so a new label follows the palette and re-themes when the
 * palette is recolored; if the entry is ever renamed/removed, the field simply lints
 * as a dangling palette name rather than baking in a stale code.
 */
export const DEFAULT_TEXT_COLOR_NAME = "TextDefault";

/**
 * Mint a fresh {@link GuiNode} for a newly-added element, with the minimal
 * sensible default attributes so it is visible/selectable in the preview the
 * instant it is added (the Properties slice F9b edits the rest):
 *
 *  - `<Panel>` gets `position="0,0,0,0"` `size="1,1,0,0"` — it FILLS its parent
 *    (100% relative, no pixel offset), the sensible default for a container box.
 *  - `<Text>` gets a small fixed default `position`/`size` so the new label is a
 *    visible, clickable target rather than a zero/full-bleed surprise, plus
 *    placeholder `text` so it paints something and `color="TextDefault"` (see
 *    {@link DEFAULT_TEXT_COLOR_NAME}) so it lands on the project's standard text
 *    palette color out of the box instead of the renderer's fallback grey. The
 *    color is presentational (not geometry), so it is set even under a GridLayout.
 *  - `<Component>` carries the chosen `src` basename (the picker supplies it) plus
 *    the same default geometry; it has NO children by rule.
 *  - `<GridLayout>` gets `rows="1"`/`columns="1"` (without them the game stamps no
 *    cells); `gutter` is left to the game's default of 5,5, and
 *    `dataCollection` is left empty for the user to fill. A grid is a non-visual
 *    control element — it gets NO `position`/`size` and NO auto-id.
 *  - `<Glyph>` gets `binding="UI_SELECT"` and a position; its size is left to the
 *    engine's 20x20 default.
 *  - `<PromptBar>` gets the shared bar's geometry and look plus Select and Back
 *    `<Prompt>`s, so a new bar previews as the screens' one does. A `<Prompt>` gets
 *    an action and label and no id (the loader names its panel after the action).
 *
 * When the new node is being inserted UNDER a `<GridLayout>` (`parentTag` is
 * "GridLayout"), its default `position`/`size` are OMITTED — the grid owns that
 * child's geometry (design req 4), so a default would only serialize as an ignored
 * attr. Pass the parent's tag so the factory can drop them at creation time.
 *
 * Two more parents change the defaults, so a new node never starts as a load error:
 *  - Under a `<Stack>` no `position` is written: the Stack places its children, and
 *    the PromptBar's relative corner position would be refused there.
 *  - Under a parent whose size is `auto` (pass `parentAttrs`), a Panel gets a pixel
 *    size (100×40) rather than filling the parent: a child sized relative to an `auto`
 *    parent can't give it a size, which the game refuses when nothing else can.
 *
 * `id` is left UNSET here — the auto-id (`Panel1`, `Text2`, …) is assigned at
 * INSERTION time by the store's `addChildNode` action (which needs the whole tree
 * to pick a free running number), not minted in this per-node factory. The user
 * then renames it in the Properties panel (F9b). `<GridLayout>` and the root `<View>`
 * get no auto-id (see {@link nextAutoId} / {@link nodeHasId}).
 */
export function makeChildNode(
  tag: GuiTag,
  src?: string,
  parentTag?: GuiTag,
  parentAttrs?: Readonly<Record<string, string>>,
): GuiNode {
  const node: GuiNode = { nodeId: mintNodeId(), tag, attrs: {}, children: [] };
  // A child laid out by a grid (a GridLayout's, or a grid List's template) does not
  // own its own geometry — omit defaults.
  const underGrid =
    parentTag === "GridLayout" ||
    (parentTag === "List" && parentAttrs?.layout === "grid" && tag !== "Empty");
  const parentAuto = parentAttrs ? staticAutoAxes({ ...node, attrs: parentAttrs }) : null;
  const inAutoParent = parentAuto !== null && (parentAuto.w || parentAuto.h);
  switch (tag) {
    case "Panel":
      node.attrs = underGrid
        ? {}
        : { position: "0,0,0,0", size: inAutoParent ? "0,0,100,40" : "1,1,0,0" };
      break;
    case "Text":
      // `color` is presentational, so it is seeded in BOTH cases; only the geometry
      // is grid-dependent.
      node.attrs = underGrid
        ? { text: "Text", color: DEFAULT_TEXT_COLOR_NAME }
        : { position: "0,0,0,0", size: "0,0,100,32", text: "Text", color: DEFAULT_TEXT_COLOR_NAME };
      break;
    case "Component":
      node.attrs = underGrid
        ? { src: src ?? "" }
        : { src: src ?? "", position: "0,0,0,0", size: "0,0,100,100" };
      break;
    case "GridLayout":
      // Non-visual control element: documented defaults, no geometry, no id.
      node.attrs = { rows: "1", columns: "1" };
      break;
    case "Glyph":
      // The engine defaults a glyph's size to the pad art's 20x20 when `size` is
      // absent (GUILoader::GetGlyph), so only position and a binding are seeded.
      node.attrs = underGrid
        ? { binding: "UI_SELECT" }
        : { binding: "UI_SELECT", position: "0,0,0,0" };
      break;
    case "PromptBar":
      // The shared bar's look (component_prompt_bar.xml): anchored bottom right,
      // hidden while the mouse is in use, with Select then Back.
      node.attrs = {
        position: "1,1,-604,-32",
        size: "0,0,600,28",
        hideWithMouse: "true",
        backgroundColor: "0,0,0,200",
      };
      node.children = [
        {
          nodeId: mintNodeId(),
          tag: "Prompt",
          attrs: { action: "UI_SELECT", label: "Select" },
          children: [],
        },
        {
          nodeId: mintNodeId(),
          tag: "Prompt",
          attrs: { action: "UI_BACK", label: "Back" },
          children: [],
        },
      ];
      break;
    case "Prompt":
      node.attrs = { action: "UI_SELECT", label: "Select" };
      break;
    case "Stack":
      // A fixed box rather than `auto`, so a new, empty Stack is visible and can be
      // grabbed in the preview before it has children to measure.
      node.attrs = underGrid
        ? { direction: "vertical", spacing: "4" }
        : { position: "0,0,0,0", size: "0,0,200,100", direction: "vertical", spacing: "4" };
      break;
    case "List":
      // A stack List over `{$.items}` with a template row, so it loads as soon as
      // it's added (the game refuses a List with no template).
      node.attrs = {
        position: "0,0,0,0",
        size: "0,0,300,200",
        items: "{$.items}",
        direction: "vertical",
        spacing: "4",
      };
      node.children = [
        { nodeId: mintNodeId(), tag: "Panel", attrs: { size: "1,0,0,40" }, children: [] },
      ];
      break;
    case "Empty":
      node.attrs = { position: "0,0,0,0", size: "1,0,0,40" };
      break;
    case "View":
      // A <View> is never created as a child (it is top-level only); guarded by
      // allowedChildTags, but keep the switch exhaustive.
      node.attrs = {};
      break;
    default: {
      const _never: never = tag;
      return _never;
    }
  }
  if (parentTag === "Stack") delete node.attrs.position;
  return node;
}

/**
 * The next auto-assigned local `id` for a newly-added element of `tag` — e.g.
 * `Panel1`, `Text2`, `Component3`. Numbering is a single running counter SHARED
 * across tags (the second element added is `…2` whatever its tag, matching the
 * intended `Panel1` / `Text2` sequence), derived by scanning every existing `id`
 * in the tree for a trailing number and returning one more than the highest found.
 *
 * That scheme makes the new id unique tree-wide (it always out-numbers every
 * existing numeric id) AND deterministic — it needs no persisted counter, so it
 * survives reload/undo without drift. Ids that don't end in a number (a
 * user-renamed `healthBar`, the root `view`) simply don't contribute to the max,
 * so renaming away from the auto scheme never seeds a future collision; an
 * explicit `Panel7` pushes the next number past 7.
 *
 * This computes the value only; the store's `addChildNode` decides WHICH tags get
 * one (id-bearing tags — not `<GridLayout>` or the root `<View>`) and assigns it at
 * insertion time, when the whole tree is in hand.
 */
export function nextAutoId(root: GuiNode, tag: GuiTag): string {
  let max = 0;
  const visit = (node: GuiNode): void => {
    const id = node.attrs.id?.trim();
    if (id) {
      const match = /(\d+)$/.exec(id);
      if (match) {
        const num = Number.parseInt(match[1], 10);
        if (num > max) max = num;
      }
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return `${tag}${max + 1}`;
}

/**
 * Append `child` as the last child of the node identified by `parentNodeId`,
 * returning a NEW root (immutable — untouched subtrees are reused by reference, so
 * React can diff cheaply and the store's `replaceRoot` swaps one object).
 *
 * If `parentNodeId` is not found, the original root is returned UNCHANGED (same
 * reference) — callers can treat an unchanged reference as "no-op". The structural
 * rules are NOT re-checked here (the menu only offers legal tags via
 * {@link allowedChildTags}); pass {@link canAddChild} at the call site if a tag
 * could arrive from an untrusted path.
 */
export function addChild(root: GuiNode, parentNodeId: string, child: GuiNode): GuiNode {
  if (root.nodeId === parentNodeId) {
    return { ...root, children: [...root.children, child] };
  }
  let changed = false;
  const children = root.children.map((c) => {
    const next = addChild(c, parentNodeId, child);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...root, children } : root;
}

/**
 * Replace the `attrs` of the node identified by `nodeId`, returning a NEW root
 * (immutable — untouched subtrees are reused by reference, so React diffs cheaply
 * and the store's `setNodeAttrs` reducer swaps one object). The node's `tag`,
 * `nodeId`, and `children` are preserved; only `attrs` is swapped.
 *
 * If `nodeId` is not found, the original root is returned UNCHANGED (same
 * reference) — callers (and the store) treat an unchanged reference as a no-op
 * (don't dirty on a phantom write). This is the Properties-panel (F9b) and
 * drag-writeback (F7) write path: both edit one node's attrs by id.
 */
export function setNodeAttrs(
  root: GuiNode,
  nodeId: string,
  attrs: Record<string, string>,
): GuiNode {
  if (root.nodeId === nodeId) {
    return withNodeAttrs(root, attrs);
  }
  let changed = false;
  const children = root.children.map((c) => {
    const next = setNodeAttrs(c, nodeId, attrs);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...root, children } : root;
}

/**
 * Remove the node identified by `nodeId` from the tree, returning a NEW root
 * (immutable — untouched subtrees are reused by reference, so React diffs cheaply
 * and the store's `removeNode` reducer swaps one object). Only DESCENDANTS are
 * removable: the root itself is never removed (removing the `<View>` root is
 * meaningless), so a `nodeId` equal to the root's is a no-op.
 *
 * If `nodeId` is not found (or is the root), the original root is returned
 * UNCHANGED (same reference) — callers (and the store) treat an unchanged
 * reference as a no-op (don't dirty on a phantom remove).
 *
 * The structure TREE exposes this on every non-root row (right-click "Delete" /
 * the inline trash button) — removing the element and its whole subtree. This
 * function is the shared immutable primitive; root-protection lives here (a root
 * `nodeId` is a no-op).
 */
export function removeNode(root: GuiNode, nodeId: string): GuiNode {
  // The root is never removable — only descendants.
  if (root.nodeId === nodeId) return root;
  let changed = false;
  const children: GuiNode[] = [];
  for (const child of root.children) {
    if (child.nodeId === nodeId) {
      changed = true;
      continue; // drop this child
    }
    const next = removeNode(child, nodeId);
    if (next !== child) changed = true;
    children.push(next);
  }
  return changed ? { ...root, children } : root;
}

/**
 * Insert `child` at `index` among the children of the node identified by
 * `parentNodeId`, returning a NEW root (immutable — untouched subtrees are reused
 * by reference). `index` is a splice position into the parent's children array:
 * `0` prepends, `children.length` appends, values outside `[0, length]` clamp. If
 * `parentNodeId` is not found, the original root is returned UNCHANGED (same
 * reference). Internal helper behind {@link moveNode}; the public add-child path is
 * {@link addChild} (append-only).
 */
function insertChildAt(
  root: GuiNode,
  parentNodeId: string,
  child: GuiNode,
  index: number,
): GuiNode {
  if (root.nodeId === parentNodeId) {
    const at = Math.max(0, Math.min(index, root.children.length));
    const children = [...root.children];
    children.splice(at, 0, child);
    return { ...root, children };
  }
  let changed = false;
  const children = root.children.map((c) => {
    const next = insertChildAt(c, parentNodeId, child, index);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...root, children } : root;
}

/**
 * Move the node identified by `nodeId` (and its whole subtree) so it becomes a
 * child of `targetParentId` at `index`, returning a NEW root (immutable — untouched
 * subtrees are reused by reference, and the MOVED subtree's node objects — and thus
 * its `nodeId`s — are preserved by reference, so selection / locks / badges keyed by
 * nodeId survive the move).
 *
 * INDEX CONVENTION — `index` is a position in the target parent's CURRENT children
 * array (the array as it stands BEFORE the move), i.e. "place the moved node at this
 * slot among the children you can see right now". `0` is first, and the target's
 * current `children.length` (or more) appends; out-of-range values clamp. For a
 * SAME-PARENT reorder the moved node is still in that current array, so this function
 * compensates for the remove-then-insert shift internally: dropping the node first
 * shifts every later sibling down by one, so a requested `index` PAST the node's own
 * current position lands one slot earlier after removal (the classic off-by-one). The
 * caller therefore always reasons in current-array terms and never subtracts itself —
 * keeping that arithmetic here is what lets #513's drop-plan helper stay a pure
 * pointer→index mapping. A move that would leave the node exactly where it already is
 * returns the SAME root reference (a no-op, so callers don't dirty on a null move).
 *
 * This function is MECHANICAL: it guards only against structurally-impossible moves
 * (unknown node/target, moving the root, or a cycle where the target is the node or
 * one of its descendants), returning the original root unchanged for those. The
 * element-RULE legality (allow-lists, one-grid, self-exclusion) lives in
 * {@link canMoveTo}; the store validates with that BEFORE calling this. A move to a
 * different parent drops what the new parent doesn't allow ({@link adaptToParent}).
 */
export function moveNode(
  root: GuiNode,
  nodeId: string,
  targetParentId: string,
  index: number,
): GuiNode {
  // The root never moves; an unknown node/target or a self-target is a no-op.
  if (root.nodeId === nodeId || nodeId === targetParentId) return root;
  const moving = findNode(root, nodeId);
  if (!moving) return root;
  const targetParent = findNode(root, targetParentId);
  if (!targetParent) return root;
  // No-cycle: the target must not live inside the moved subtree.
  if (findNode(moving, targetParentId) != null) return root;

  // Same-parent reorder? Then the moved node is a direct child of the target, and
  // its current slot governs the remove-then-insert shift.
  const from = targetParent.children.findIndex((c) => c.nodeId === nodeId);
  const sameParent = from !== -1;
  const clamped = Math.max(0, Math.min(index, targetParent.children.length));
  // Post-removal insertion index: only a same-parent move PAST the node's own slot
  // needs the -1 (removing the node shifts later siblings down by one).
  const insertAt = sameParent && clamped > from ? clamped - 1 : clamped;
  // Landing right back on the current slot changes nothing — signal a no-op.
  if (sameParent && insertAt === from) return root;

  const detached = removeNode(root, nodeId);
  const placed = sameParent ? moving : adaptToParent(moving, targetParent);
  return insertChildAt(detached, targetParentId, placed, insertAt);
}

/**
 * The attributes a node moving under `parent` can't keep, because the game refuses
 * them there (`GUILoader.cpp`): a GridLayout's cell template has no placement (the
 * grid places and sizes its cells), and a Stack's child has no margin or pivot, no
 * relative part in its position, and only an anchor across the Stack. Dropped on the
 * move so a drag in the tree doesn't leave a file the game won't load. The pixel part
 * of a Stack child's position is kept (it reads as a gap and an across shift there).
 *
 * Dropping a size can itself leave a problem: a Text with `overflow="grow"` needs
 * `auto` in its size, which a grid's cell template can't have. Such a move isn't
 * patched up here; the tree's guarded dispatch (`guardedEdit.ts`) refuses it with the
 * game's message.
 */
export function adaptToParent(node: GuiNode, parent: GuiNode): GuiNode {
  const attrs = { ...node.attrs };
  if (parent.tag === "GridLayout") {
    for (const attr of ["size", "position", "margin", "anchor", "pivot"]) delete attrs[attr];
  } else if (parent.tag === "Stack") {
    delete attrs.margin;
    delete attrs.pivot;
    const across =
      parent.attrs.direction === "horizontal"
        ? ["top", "center", "bottom"]
        : ["left", "center", "right"];
    if (attrs.anchor !== undefined && !across.includes(attrs.anchor)) delete attrs.anchor;
    if (attrs.position !== undefined && !attrs.position.includes("{")) {
      const parts = attrs.position.split(",");
      if (parts.length === 4) attrs.position = `0,0,${parts[2].trim()},${parts[3].trim()}`;
    }
  } else {
    return node;
  }
  return withNodeAttrs(node, attrs);
}

/**
 * Whether the node identified by `nodeId` may be MOVED to become a child of
 * `targetParentId` — the drop-legality predicate behind the structure tree's
 * drag-and-drop. Built ON {@link allowedChildTags} / {@link canAddChild} (so every
 * element rule — one-grid-per-container, leaves reject children, an occupied
 * `<GridLayout>` takes nothing) plus three rules the add-child allow-list cannot
 * express:
 *
 *  - NO-CYCLE — the target may not be the node itself nor any descendant of it (you
 *    cannot drop a subtree inside itself).
 *  - ROOT IMMOVABLE — the `<View>` root never moves; and since the root has no parent
 *    to target, nothing can be dropped as a sibling of the root either.
 *  - SELF-EXCLUSION — the target's allow-list is evaluated as if the dragged node were
 *    ALREADY removed from it, so reordering a `<GridLayout>` within its own parent
 *    doesn't fail the one-grid-per-container check against ITSELF (a same-parent move
 *    would otherwise see the container as "already has a grid" and reject the move).
 *
 * Keeping ALL of this here (rather than in the pointer/UI layer) means the drop UI
 * never re-derives a rule — it asks this and honors the answer. {@link moveNode}
 * performs the mechanical move; the store validates with this first.
 */
export function canMoveTo(root: GuiNode, nodeId: string, targetParentId: string): boolean {
  // Root immovable, and a self-target is never legal.
  if (root.nodeId === nodeId || nodeId === targetParentId) return false;
  const moving = findNode(root, nodeId);
  if (!moving) return false;
  const targetParent = findNode(root, targetParentId);
  if (!targetParent) return false;
  // No-cycle: the target must not live inside the moved subtree.
  if (findNode(moving, targetParentId) != null) return false;
  // Self-exclusion: judge the allow-list against the target as if the dragged node
  // were already gone (a no-op for a cross-parent move, since it isn't a child there).
  const targetExcludingNode: GuiNode = {
    ...targetParent,
    children: targetParent.children.filter((c) => c.nodeId !== nodeId),
  };
  return allowedChildTags(targetExcludingNode).includes(moving.tag);
}

/**
 * Collect every authored `id` (trimmed, non-empty) anywhere in the tree into
 * `into`. Backs {@link duplicateNode}'s uniqueness check — the clone's re-suffixed
 * ids must collide with neither the existing tree nor each other.
 */
function collectAuthoredIds(node: GuiNode, into: Set<string>): void {
  const id = node.attrs.id?.trim();
  if (id) into.add(id);
  for (const child of node.children) collectAuthoredIds(child, into);
}

/**
 * A unique `{baseId}-copy` id, disambiguating with a trailing number on collision:
 * `Panel1-copy`, then `Panel1-copy-2`, `Panel1-copy-3`, … The `usedIds` set is the
 * live set of ids already spoken for (the existing tree PLUS clone ids minted so
 * far in the same duplication), so a subtree holding several id-bearing nodes never
 * mints the same id twice.
 */
function uniqueCopyId(baseId: string, usedIds: ReadonlySet<string>): string {
  const first = `${baseId}-copy`;
  if (!usedIds.has(first)) return first;
  let n = 2;
  while (usedIds.has(`${first}-${n}`)) n += 1;
  return `${first}-${n}`;
}

/**
 * Deep-clone a subtree for {@link duplicateNode}: every node — top to leaf — gets a
 * FRESH {@link mintNodeId} (the clone is NEW nodes, so nothing may share a nodeId
 * with the source; two nodes sharing one would make selecting/locking the copy also
 * hit the original), and every id-bearing node's authored `attrs.id` is re-suffixed
 * to a unique `{id}-copy` (preserving the editor's tree-wide-unique-id invariant).
 * `usedIds` is mutated as ids are claimed so sibling/descendant clones stay distinct.
 *
 * Id-less nodes (`<GridLayout>`, or a node whose `id` is blank) are left as-is.
 * Controller code and binding tokens that referenced the old id are NOT
 * rewritten — the editor is deliberately thin about runtime semantics, so a
 * duplicated `Panel1`→`Panel1-copy` leaving the controller knowing only `Panel1` is
 * the same expected outcome as adding any fresh element.
 */
function cloneSubtreeFresh(node: GuiNode, usedIds: Set<string>): GuiNode {
  const attrs = { ...node.attrs };
  const id = node.attrs.id?.trim();
  if (id) {
    const newId = uniqueCopyId(id, usedIds);
    usedIds.add(newId);
    attrs.id = newId;
  }
  return {
    nodeId: mintNodeId(),
    tag: node.tag,
    attrs,
    ...(node.tagSpacing && { tagSpacing: node.tagSpacing }),
    children: node.children.map((child) => cloneSubtreeFresh(child, usedIds)),
  };
}

/**
 * Duplicate the node identified by `nodeId` (and its WHOLE subtree), inserting the
 * clone as the original's NEXT SIBLING (its index + 1 among the parent's children),
 * and returning a NEW root (immutable — untouched subtrees, including the original
 * itself, are reused by reference; only the ancestor spine down to the parent is
 * rebuilt). The clone is a set of NEW nodes: {@link cloneSubtreeFresh} re-mints every
 * `nodeId` and re-suffixes every authored `id` to a tree-unique `{id}-copy`.
 *
 * The root `<View>` cannot be duplicated (it has no parent to hold a sibling), and an
 * unknown `nodeId` is a no-op — both return the original root UNCHANGED (same
 * reference), so callers (and the store) treat an unchanged reference as a no-op. The
 * element-RULE legality (may the clone be a legal sibling of the original?) lives in
 * {@link canDuplicate}; the store validates with that BEFORE calling this.
 */
export function duplicateNode(root: GuiNode, nodeId: string): GuiNode {
  // The root has no parent to take a sibling clone → no-op.
  if (root.nodeId === nodeId) return root;
  const path = nodePath(root, nodeId);
  // Not found, or somehow the root (no parent) → no-op.
  if (!path || path.length < 2) return root;
  const original = path[path.length - 1];
  const parent = path[path.length - 2];
  // Seed the used-id set with every authored id already in the WHOLE tree, so the
  // clone's `-copy` ids collide with neither the originals nor one another.
  const usedIds = new Set<string>();
  collectAuthoredIds(root, usedIds);
  const clone = cloneSubtreeFresh(original, usedIds);
  const index = parent.children.findIndex((c) => c.nodeId === nodeId);
  // insertChildAt clamps, so an original in the last slot appends the clone.
  return insertChildAt(root, parent.nodeId, clone, index + 1);
}

/**
 * Whether the node identified by `nodeId` may be DUPLICATED — the legality predicate
 * behind the structure tree's Duplicate affordance. The clone becomes a SECOND child
 * of the original's parent (the original stays), so this asks {@link allowedChildTags}
 * whether the parent may hold ANOTHER child of the node's tag — with NO self-exclusion
 * (contrast {@link canMoveTo}, where the moved node LEAVES its slot). That difference
 * is load-bearing: the sole child of a `<GridLayout>` (a grid holds exactly one child)
 * and a `<GridLayout>` under a container already capped at one grid are BOTH rejected,
 * because adding a second such child is illegal. The root `<View>` (no parent) and an
 * unknown node are rejected too. The rules are NOT re-derived in the UI — the tree
 * asks this and honors the answer.
 */
export function canDuplicate(root: GuiNode, nodeId: string): boolean {
  if (root.nodeId === nodeId) return false;
  const path = nodePath(root, nodeId);
  if (!path || path.length < 2) return false;
  const node = path[path.length - 1];
  const parent = path[path.length - 2];
  // No self-exclusion: the original remains, so the clone is genuinely an ADDITIONAL
  // child — judge the parent's allow-list exactly as it stands.
  return allowedChildTags(parent).includes(node.tag);
}

/**
 * Drop every node in `nodeIds` (and its whole subtree) from the tree, returning a
 * NEW root — the multi-node analogue of {@link removeNode}, used by the preview's
 * EDITOR-VISIBILITY prune (hidden elements are pruned before rendering, not removed
 * from the document). Immutable + structure-sharing: an empty set, or a tree with no
 * hidden nodes, returns the SAME root reference (so a no-op never churns the preview
 * memo). The root itself is never pruned (the `<View>` stage always renders); to hide
 * everything, the caller empties the root's children. Unlike a save-time edit, this is
 * a render-only transform — the store keeps the full tree.
 */
export function pruneNodes(root: GuiNode, nodeIds: ReadonlySet<string>): GuiNode {
  if (nodeIds.size === 0) return root;
  let changed = false;
  const children: GuiNode[] = [];
  for (const child of root.children) {
    if (nodeIds.has(child.nodeId)) {
      changed = true;
      continue; // drop this child and its whole subtree
    }
    const next = pruneNodes(child, nodeIds);
    if (next !== child) changed = true;
    children.push(next);
  }
  return changed ? { ...root, children } : root;
}

/**
 * The chain of nodes from the root DOWN TO (and including) the node identified by
 * `nodeId`, or `null` if the node is not in the tree. Used to derive the computed
 * hierarchical id (the parent chain of authored `id` attrs) for the Properties
 * panel — index 0 is the root `<View>`, the last entry is the target node.
 */
export function nodePath(root: GuiNode, nodeId: string): GuiNode[] | null {
  if (root.nodeId === nodeId) return [root];
  for (const child of root.children) {
    const sub = nodePath(child, nodeId);
    if (sub) return [root, ...sub];
  }
  return null;
}

/**
 * Find a node by `nodeId` anywhere in the tree, or `null`. The structure panel
 * uses it to resolve the right-clicked node's tag for the add-child menu.
 */
export function findNode(root: GuiNode, nodeId: string): GuiNode | null {
  if (root.nodeId === nodeId) return root;
  for (const child of root.children) {
    const found = findNode(child, nodeId);
    if (found) return found;
  }
  return null;
}

/**
 * One pickable component for the add-`<Component>` picker: the bare basename it
 * writes into `src`, plus the folder it lives in as a human disambiguating hint.
 *
 * Per design subsection (3), `<Component src>` resolves by BASENAME across the
 * whole tree (the manifest is basename-keyed and basenames are unique tree-wide),
 * so the picker spans every folder and writes only the bare basename — the folder
 * is shown to the user but never written into `src`.
 */
export type ComponentPickItem = {
  /** Bare basename written into `src`, e.g. "bag_slot". */
  name: string;
  /** gui-relative folder the component lives in ("" = gui/ root), a UI hint only. */
  folder: string;
};

/**
 * Flatten a {@link GuiFolder} tree into the sorted basename list the component
 * picker renders. Spans the WHOLE tree (every subfolder), since `src` is a
 * tree-wide basename lookup. Sorted by basename so the searchable list is stable.
 */
export function componentPickItems(tree: GuiFolder): ComponentPickItem[] {
  const items: ComponentPickItem[] = [];
  function walk(folder: GuiFolder): void {
    for (const component of folder.components) {
      items.push({ name: component.name, folder: folder.path });
    }
    for (const sub of folder.folders) walk(sub);
  }
  walk(tree);
  items.sort((a, b) => a.name.localeCompare(b.name));
  return items;
}

/**
 * Filter the pick list by a case-insensitive substring over the basename (and the
 * folder hint, so a user can narrow by where it lives). An empty query returns the
 * full list unchanged.
 */
export function filterPickItems(items: ComponentPickItem[], query: string): ComponentPickItem[] {
  const q = query.trim().toLowerCase();
  if (q === "") return items;
  return items.filter(
    (item) => item.name.toLowerCase().includes(q) || item.folder.toLowerCase().includes(q),
  );
}
