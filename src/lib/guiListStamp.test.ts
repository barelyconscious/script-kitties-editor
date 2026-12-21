import { describe, expect, it } from "vitest";
import { viewScope } from "./guiBinding";
import { cellScope, stampList, templateCellScope, withListScopes } from "./guiListStamp";
import { parseGui } from "./guiNode";

/** The <List> of a one-List screen. */
function listOf(xml: string) {
  const root = parseGui(`<View>${xml}</View>`);
  return { root, list: root.children[0] };
}

const packs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Pack ${i + 1}` }));

describe("stampList", () => {
  it("stamps one cell per item with $index 1-based in the whole collection", () => {
    const { list } = listOf(
      `<List items="{$.packs}" layout="grid" columns="4" cellSize="0,0,10,10" pageSize="4" page="{$.page}"><Panel/></List>`,
    );
    const stamp = stampList(list, viewScope({ packs: packs(10), page: 2 }));
    expect(stamp.cells.map((c) => c.index)).toEqual([5, 6, 7, 8]);
    expect(stamp.cells[0].item).toEqual({ id: "p5", name: "Pack 5" });
    expect(stamp).toMatchObject({ count: 10, page: 2, pageCount: 3, showEmpty: false });
  });

  it("clamps the page into the page count and reads a non-number page as 0 → 1", () => {
    const { list } = listOf(`<List items="{$.packs}" pageSize="4" page="{$.page}"><Panel/></List>`);
    expect(stampList(list, viewScope({ packs: packs(10), page: 9 })).page).toBe(3);
    expect(stampList(list, viewScope({ packs: packs(10), page: "page" })).page).toBe(1);
    expect(stampList(list, viewScope({ packs: [], page: 2 })).pageCount).toBe(1);
  });

  it("shows <Empty> with no items, and marks a missing items path unresolved", () => {
    const { list } = listOf(`<List items="{$.packs}"><Panel/><Empty/></List>`);
    expect(stampList(list, viewScope({ packs: [] }))).toMatchObject({
      showEmpty: true,
      unresolved: false,
    });
    expect(stampList(list, viewScope({}))).toMatchObject({ showEmpty: true, unresolved: true });
    // A JSON object is a Lua table with no array part: no items.
    expect(stampList(list, viewScope({ packs: { a: 1 } })).count).toBe(0);
  });

  it("makes a count List's items its numbers", () => {
    const { list } = listOf(`<List count="3"><Panel/></List>`);
    expect(stampList(list, viewScope({})).cells.map((c) => c.item)).toEqual([1, 2, 3]);
  });

  it("selects the cell whose key is selectedKey's", () => {
    const { list } = listOf(
      `<List items="{$.packs}" key="{$item.id}" selectedKey="{$.sel}"><Panel/></List>`,
    );
    const stamp = stampList(list, viewScope({ packs: packs(3), sel: "p2" }));
    expect(stamp.cells.map((c) => c.selected)).toEqual([false, true, false]);
  });

  it("selects by item identity without a key, so a copied table doesn't match", () => {
    const items = packs(2);
    const { list } = listOf(`<List items="{$.packs}" selectedKey="{$.sel}"><Panel/></List>`);
    expect(stampList(list, viewScope({ packs: items, sel: items[1] })).cells[1].selected).toBe(
      true,
    );
    expect(
      stampList(list, viewScope({ packs: items, sel: { ...items[1] } })).cells[1].selected,
    ).toBe(false);
  });

  it("gives each cell $item, $index and $selected over the view", () => {
    const { list } = listOf(`<List items="{$.packs}"><Panel/></List>`);
    const view = viewScope({ packs: packs(2), title: "T" });
    const scope = cellScope(view, stampList(list, view).cells[1]);
    expect(scope.lookup("$item.name")).toBe("Pack 2");
    expect(scope.lookup("$index")).toBe(2);
    expect(scope.lookup("$selected")).toBe(false);
    expect(scope.lookup("$.title")).toBe("T");
  });

  it("publishes $<id>.count, pageCount and page into the List's view", () => {
    const { root } = listOf(`<List id="packs" items="{$.packs}" pageSize="4"><Panel/></List>`);
    const scope = withListScopes(root, viewScope({ packs: packs(10) }));
    expect(scope.lookup("$packs.count")).toBe(10);
    expect(scope.lookup("$packs.pageCount")).toBe(3);
    expect(scope.lookup("$packs.page")).toBe(1);
  });
});

describe("static selectedKey and nested List scopes", () => {
  it("reads a static selectedKey as from_chars reads a double: the whole text or it's a string", () => {
    const sel = (key: string) => {
      const { list } = listOf(`<List count="3" selectedKey="${key}"><Panel/></List>`);
      return stampList(list, viewScope({})).cells.map((c) => c.selected);
    };
    expect(sel("2")).toEqual([false, true, false]);
    expect(sel("2.0")).toEqual([false, true, false]);
    // " 2", "+2" and "0x2" are strings, so they match no number.
    expect(sel(" 2")).toEqual([false, false, false]);
    expect(sel("+2")).toEqual([false, false, false]);
    expect(sel("0x2")).toEqual([false, false, false]);
  });

  it("keeps the first List when two in a view share an id", () => {
    const { root } = listOf(
      `<List id="a" count="2"><Panel/></List><List id="a" count="5"><Panel/></List>`,
    );
    expect(withListScopes(root, viewScope({})).lookup("$a.count")).toBe(2);
  });

  it("publishes a List inside <Empty> into the view, and one in a template into its cell", () => {
    const { root } = listOf(
      `<List id="outer" items="{$.none}"><Panel/><Empty><List id="inner" count="4"><Panel/></List></Empty></List>`,
    );
    expect(withListScopes(root, viewScope({ none: [] })).lookup("$inner.count")).toBe(4);
    const { list } = listOf(
      `<List items="{$.rows}"><Panel size="1,0,0,40"><List id="sub" count="3"><Panel/></List></Panel></List>`,
    );
    const view = viewScope({ rows: [1] });
    const stamp = stampList(list, view);
    const scope = templateCellScope(view, list.children[0], stamp.cells[0]);
    expect(scope.lookup("$sub.count")).toBe(3);
  });
});
