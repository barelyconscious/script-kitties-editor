/**
 * guiListStamp — which cells a `<List>` shows for the sample data model, worked out
 * as the game's binding pass works them out.
 *
 * Ground truth: worlds-cpp `XGUIList.cpp` (`GUI::UpdateList`, `DiffList`, `CountOf`,
 * `PageRangeOf`, `SelectListCells`) and `GUILoader::GetList`, step 4a story 8
 * (bindings LLD §5). A List is `items="{$.path}"` over an array, or `count` for one
 * cell per number; it shows one page of `pageSize` cells when paged (`page` clamped
 * into the page count); each cell sees `$item`, `$index` (1-based in the whole
 * collection) and `$selected` (its key is `selectedKey`'s); the List publishes
 * `$<id>.count`, `.pageCount` and `.page` into its view; and its `<Empty>` shows
 * while the collection has no items.
 *
 * Pure: the renderer (`GuiPreview.tsx`) lays the cells out.
 */

import { namedScope, type ResolveScope } from "./guiBinding";
import { asWhole, type BindingSegment, compileBinding, fromCharsDouble } from "./guiBindingEval";
import { containsBinding, parseInts } from "./guiDim";
import type { GuiNode } from "./guiNode";

/** The most cells a `count` makes (`MAX_LIST_COUNT`). */
const MAX_LIST_COUNT = 1000;

/** One cell the List shows. */
export type ListCell = {
  /** `$item`: the collection's item, or for a `count` list its number. */
  item: unknown;
  /** `$index`: the item's 1-based place in the whole collection. */
  index: number;
  /** `$selected`: the cell's key is `selectedKey`'s. */
  selected: boolean;
};

/** What a List shows for the sample model. */
export type ListStamp = {
  /** The cells on the page shown, in order. */
  cells: ListCell[];
  /** Items in the whole collection (`$<id>.count`). */
  count: number;
  /** The page shown, after clamping (`$<id>.page`). */
  page: number;
  /** `$<id>.pageCount`: 1 without paging or with no items. */
  pageCount: number;
  /** The `<Empty>` child shows: the collection has no items. */
  showEmpty: boolean;
  /** `items` (or a bound `count`) didn't resolve in the sample model. */
  unresolved: boolean;
};

/** The value a one-segment binding reads through `scope`, or undefined when it misses. */
function lookupWhole(raw: string, scope: ResolveScope): unknown {
  if (!containsBinding(raw)) return undefined;
  const compiled = compileBinding(raw, "data");
  if (!compiled.ok) return undefined;
  const seg = compiled.segments[0] as Extract<BindingSegment, { kind: "value" }>;
  return scope.lookup(seg.path.source);
}

/** A static whole-number attribute, or `fallback` when absent or not one. */
function staticInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || containsBinding(raw)) return fallback;
  const parsed = parseInts(raw, 1);
  return parsed.ok ? parsed.value[0] : fallback;
}

/**
 * Whether two keys are the same (`FListKey::Same`): scalars by value (a NaN number is
 * the same as a NaN), tables by identity (the same model object), nil as nil.
 */
function sameKey(a: unknown, b: unknown): boolean {
  const nil = (v: unknown) => v === undefined || v === null;
  if (nil(a) || nil(b)) return nil(a) && nil(b);
  if (typeof a === "number" && typeof b === "number") {
    return a === b || (Number.isNaN(a) && Number.isNaN(b));
  }
  return a === b;
}

/**
 * The cells a `<List>` node shows against `scope` (the view the List is in).
 *
 * A missing `items` path (a field the sample model doesn't have) shows the `<Empty>`
 * view, as the game would with nil, and reports `unresolved` so the preview can mark
 * the List as waiting for data.
 */
export function stampList(node: GuiNode, scope: ResolveScope): ListStamp {
  const a = node.attrs;
  let items: unknown[] = [];
  let unresolved = false;
  if (a.items !== undefined) {
    const value = lookupWhole(a.items, scope);
    if (value === undefined) unresolved = true;
    // A Lua table made from a JSON object has no array part, so `#t` is 0.
    if (Array.isArray(value)) items = value;
  } else if (a.count !== undefined) {
    let counted: number;
    if (containsBinding(a.count)) {
      const value = lookupWhole(a.count, scope);
      if (value === undefined) unresolved = true;
      counted = asWhole(value);
    } else {
      counted = staticInt(a.count, 0);
    }
    const n = !Number.isFinite(counted) || counted <= 0 ? 0 : Math.min(counted, MAX_LIST_COUNT);
    items = Array.from({ length: Math.floor(n) }, (_, i) => i + 1);
  }

  const count = items.length;
  const pageSize = Math.max(0, staticInt(a.pageSize, 0));
  const pageCount = pageSize > 0 ? Math.max(1, Math.ceil(count / pageSize)) : 1;
  let wanted = containsBinding(a.page ?? "")
    ? asWhole(lookupWhole(a.page ?? "", scope))
    : staticInt(a.page, 1);
  if (!Number.isFinite(wanted)) wanted = 1;
  const page = Math.min(Math.max(Math.floor(wanted), 1), pageCount);
  const first = pageSize > 0 ? Math.min(count, (page - 1) * pageSize) : 0;
  const last = pageSize > 0 ? Math.min(count, first + pageSize) : count;

  // selectedKey: bound, or static (a number when it reads as one, else the text).
  let hasSelected = false;
  let selectedKey: unknown;
  if (a.selectedKey !== undefined) {
    hasSelected = true;
    if (containsBinding(a.selectedKey)) {
      selectedKey = lookupWhole(a.selectedKey, scope);
    } else {
      // A number when the whole text reads as one (`std::from_chars`), else the text.
      selectedKey = fromCharsDouble(a.selectedKey) ?? a.selectedKey;
    }
  }

  const cells: ListCell[] = [];
  for (let i = first; i < last; i += 1) {
    const item = items[i];
    const index = i + 1;
    // A cell's key is `key` resolved with $item and $index set, else the item itself.
    const key = a.key !== undefined ? lookupWhole(a.key, namedScope(scope, { item, index })) : item;
    cells.push({ item, index, selected: hasSelected && sameKey(key, selectedKey) });
  }
  return { cells, count, page, pageCount, showEmpty: count === 0, unresolved };
}

/**
 * The scope a cell's elements bind through: the List's view plus `$item`, `$index`
 * and `$selected` (`ViewHandle::MakeCellView`).
 */
export function cellScope(listScope: ResolveScope, cell: ListCell): ResolveScope {
  return namedScope(listScope, { item: cell.item, index: cell.index, selected: cell.selected });
}

/** What a List publishes as `$<id>` in its view (`count`, `pageCount`, `page`). */
export function publishedCounts(stamp: ListStamp): Record<string, number> {
  return { count: stamp.count, pageCount: stamp.pageCount, page: stamp.page };
}

/**
 * Each `<List id>` in the view under `root`, in document order: the Lists among its
 * children and their descendants, including those inside a List's `<Empty>` (a Panel
 * in the List's own view), but not inside a `<Component>` (another view) or a List's
 * cell template (each cell is a view of its own).
 */
export function listsInView(root: GuiNode): GuiNode[] {
  const lists: GuiNode[] = [];
  const walk = (node: GuiNode) => {
    for (const child of node.children) {
      if (child.tag === "Component") continue;
      if (child.tag === "List") {
        if (child.attrs.id) lists.push(child);
        for (const empty of child.children.filter((c) => c.tag === "Empty")) walk(empty);
        continue;
      }
      walk(child);
    }
  };
  walk(root);
  return lists;
}

/**
 * `scope` with each `<List id>` in the view under `root` published as `$<id>` (its
 * `count`, `pageCount` and `page`), so elements anywhere in that view read them, as
 * the game adds the scope to the List's view when it loads. Returns `scope` itself
 * when the view has no List with an id. Two Lists with one id in a view fail the
 * game's load (the validator reports it); here the first keeps the name.
 */
export function withListScopes(root: GuiNode, scope: ResolveScope): ResolveScope {
  const lists = listsInView(root);
  if (lists.length === 0) return scope;
  const published: Record<string, unknown> = {};
  for (const list of lists) {
    if (list.attrs.id in published) continue;
    published[list.attrs.id] = publishedCounts(stampList(list, scope));
  }
  return namedScope(scope, published);
}

/**
 * The scope a `<Panel>`-like cell template's elements bind through: the cell's
 * frames ({@link cellScope}) plus the `$<id>` of each List inside the template, which
 * the game publishes into the cell's own view.
 */
export function templateCellScope(
  listScope: ResolveScope,
  template: GuiNode,
  cell: ListCell,
): ResolveScope {
  const scope = cellScope(listScope, cell);
  if (template.tag === "Component") return scope;
  return withListScopes({ ...template, children: [template] }, scope);
}
