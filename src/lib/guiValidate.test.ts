import { describe, expect, it } from "vitest";
import { anchorPoint, containsBinding, isWholeBinding, parseDim, parseInts } from "./guiDim";
import { type GuiNode, parseGui, serializeGui } from "./guiNode";
import { type AssetLookup, validateGui } from "./guiValidate";

const palette = new Set(["TextDefault", "Black"]);

/** The validator's messages for a file whose View holds `body`. */
function problems(body: string, paletteNames: ReadonlySet<string> | null = palette): string[] {
  return validateGui(parseGui(`<View id="v">${body}</View>`), { paletteNames }).map(
    (i) => i.message,
  );
}

describe("guiDim strict parsing (XGUITypes.cpp)", () => {
  it("trims fields and reads whole pixels and fractional rels", () => {
    expect(parseDim(" 0.5, 0 , -185 ,578")).toEqual({
      ok: true,
      value: { dim: { rel1: 0.5, rel2: 0, abs1: -185, abs2: 578 }, auto: { w: false, h: false } },
    });
  });

  it("refuses what the game refuses, with its wording", () => {
    expect(parseDim("1,0,12.5,40")).toEqual({
      ok: false,
      problem: "field 3: '12.5' isn't a whole number",
    });
    expect(parseDim("nan,0,0,0")).toEqual({
      ok: false,
      problem: "field 1: 'nan' isn't a finite number",
    });
    expect(parseDim("0,0,0")).toEqual({
      ok: false,
      problem: "has 3 comma-separated values, not 4",
    });
    expect(parseDim("0,0,0,")).toEqual({
      ok: false,
      problem: "has 3 comma-separated values, not 4",
    });
    expect(parseDim("0,0,0,200000").ok).toBe(false);
    expect(parseDim("+1,0,0,0").ok).toBe(false);
    expect(parseDim("0x1,0,0,0").ok).toBe(false);
    expect(parseDim("").ok).toBe(false);
  });

  it("takes auto only in a size's pixel slot beside a zero rel", () => {
    expect(parseDim("0,0,auto,32", true)).toMatchObject({
      ok: true,
      value: { auto: { w: true, h: false } },
    });
    expect(parseDim("0,0,auto,32").ok).toBe(false);
    expect(parseDim("1,0,auto,32", true)).toEqual({
      ok: false,
      problem:
        "field 3: 'auto' needs this axis's relative part (field 1) to be 0, since the size then comes from the content",
    });
    expect(parseDim("auto,0,0,0", true).ok).toBe(false);
  });

  it("reads ints, anchors and bindings as the game does", () => {
    expect(parseInts("1,2", 2)).toEqual({ ok: true, value: [1, 2] });
    expect(parseInts("1", 2).ok).toBe(false);
    expect(anchorPoint("bottom-right")).toEqual([1, 1]);
    expect(anchorPoint("Center")).toBeNull();
    expect(containsBinding("x{y}z")).toBe(true);
    expect(containsBinding("}{")).toBe(false);
    expect(isWholeBinding("{$.a}")).toBe(true);
    expect(isWholeBinding("{$.a}x")).toBe(false);
  });
});

describe("validateGui (GUILoader::ValidateFile)", () => {
  it("passes a clean file", () => {
    expect(
      problems(
        '<Panel id="p" anchor="top" position="0,0,0,578" size="0,0,370,70" backgroundColor="0,0,0,170"><Text id="t" size="0,0,auto,32" text="Hi" color="TextDefault"/></Panel>',
      ),
    ).toEqual([]);
  });

  it("flags the story 1 verifier's free-text values", () => {
    expect(problems('<Panel id="p" size="1,0,12.5,40"/>')).toEqual([
      `<Panel id='p'> size="1,0,12.5,40": field 3: '12.5' isn't a whole number (expected 4 comma-separated numbers: rel,rel,px,px, where a px can be auto when its rel is 0)`,
    ]);
    expect(problems('<Panel id="p" visible="True"/>')).toEqual([
      `<Panel id='p'> visible="True": isn't allowed (expected true or false)`,
    ]);
    expect(problems('<Panel id="p" enabled="1"/>')).toHaveLength(1);
    expect(problems('<Text id="t" textAlign="center"/>')).toEqual([
      `<Text id='t'> textAlign="center": isn't allowed (expected LEFT, CENTER or RIGHT)`,
    ]);
    expect(problems('<Panel id="p" backgroundColor="#ff0000"/>')).toEqual([
      `<Panel id='p'> backgroundColor="#ff0000": isn't a colour in palette.json (expected a palette name or r,g,b,a)`,
    ]);
    expect(problems('<Panel id="p" backgroundColor="255,0,0"/>')).toHaveLength(1);
    expect(problems('<Panel id="p" backgroundColor="255,0,0,300"/>')).toHaveLength(1);
    expect(problems('<Text id="t" fontSize="12.5"/>')).toHaveLength(1);
    expect(problems('<Panel id="p" layer="nan"/>')).toHaveLength(1);
  });

  it("refuses colour names while the palette isn't known, but not r,g,b,a", () => {
    expect(problems('<Panel id="p" backgroundColor="Whatever"/>', null)).toEqual([
      `<Panel id='p'> backgroundColor="Whatever": palette not loaded, can't check colours (expected the palette to load, or r,g,b,a)`,
    ]);
    expect(problems('<Panel id="p" backgroundColor="1,2,3,4"/>', null)).toEqual([]);
  });

  it("trims a partly bound Dim's fields as the game does", () => {
    expect(problems('<Panel id="p" size="0,0,{$.w}, 20"/>')).toEqual([]);
    // A non-breaking space isn't trimmed. "field 4: field 1:" is the game's own
    // wording (FieldResolver wraps ParseInts' message).
    expect(problems('<Panel id="p" size="0,0,{$.w}, 20"/>')).toEqual([
      `<Panel id='p'> size="0,0,{$.w}, 20": field 4: field 1: ' 20' isn't a whole number (expected 4 comma-separated numbers: rel,rel,px,px, each a number or one binding, or one binding to a table of them)`,
    ]);
  });

  it("trims only the game's whitespace, so NBSP fails as it does in the game", () => {
    expect(parseDim("0, 0 ,\t4,\n5").ok).toBe(true);
    expect(parseDim("0,0, 4,5")).toEqual({
      ok: false,
      problem: "field 3: ' 4' isn't a whole number",
    });
  });

  it("leaves bound values to the game's runtime checks", () => {
    expect(
      problems('<Panel id="p" visible="{$.shown}" backgroundColor="{$.c}" size="0,0,{$.w},20"/>'),
    ).toEqual([]);
    expect(problems('<Panel id="p" size="0,0,{$.w}x,20"/>')).toHaveLength(1);
  });

  it("refuses margin beside size, position, anchor or pivot", () => {
    expect(problems('<Panel id="p" margin="8,8,8,8" position="0,0,3,4"/>')).toEqual([
      `<Panel id='p'> position="0,0,3,4": can't be combined with margin, which sets the size and position itself`,
    ]);
  });

  it("refuses placement on a grid's cell template and counts its children", () => {
    expect(
      problems('<GridLayout rows="1" columns="1"><Panel id="c" position="0,0,1,1"/></GridLayout>'),
    ).toEqual([
      `<Panel id='c'> position="0,0,1,1": can't be set on a GridLayout's cell template, or a <List layout="grid">'s; the grid places and sizes its cells (cellSize, gutter)`,
    ]);
    expect(problems('<GridLayout rows="1" columns="1"/>')).toEqual([
      "<GridLayout>: has 0 children (expected exactly 1, the cell template)",
    ]);
    expect(problems('<GridLayout rows="-1" columns="x"><Panel id="c"/></GridLayout>')).toHaveLength(
      2,
    );
  });

  it("wants an action on every Prompt", () => {
    expect(problems('<PromptBar id="b" size="0,0,10,10"><Prompt label="Go"/></PromptBar>')).toEqual(
      ["<Prompt>: has no action (expected a binding name such as UI_SELECT)"],
    );
    expect(problems('<PromptBar id="b"><Prompt action="NOPE"/></PromptBar>')).toHaveLength(1);
  });

  it("applies the Stack rules", () => {
    expect(
      problems(
        '<Stack id="s" direction="vertical"><Panel id="a" anchor="top" size="0,0,10,10"/><Panel id="b" margin="1,1,1,1"/><Panel id="c" pivot="0.5,0.5" size="0,0,10,10"/><Panel id="d" position="0.5,0,0,0" size="0,0,10,10"/></Stack>',
      ),
    ).toEqual([
      `<Panel id='a'> anchor="top": doesn't name a point across this vertical <Stack>, which places its children down it itself (expected left, center or right)`,
      `<Panel id='b'> margin="1,1,1,1": can't be used in a <Stack>: margin stretches a child over its parent both ways, and a Stack places its children itself (expected size, and position's pixel part for gaps)`,
      `<Panel id='c'> pivot="0.5,0.5": can't be used in a <Stack>, which places its children itself (expected an anchor across the Stack, which sets the matching pivot)`,
      `<Panel id='d'> position="0.5,0,0,0": has a relative part, which a child of a <Stack> doesn't use (expected 0,0,px,px: the Stack places it; the pixel part along the Stack adds a gap before it, across it shifts it)`,
    ]);
    expect(problems('<Stack id="s" wrap="both"/>')).toHaveLength(1);
    expect(problems('<Panel id="p" direction="vertical"/>')).toHaveLength(1);
    expect(
      problems(
        '<Stack id="s" size="0,0,100,auto" wrap="true"><Panel id="a" size="0,0,10,10"/></Stack>',
      ),
    ).toHaveLength(1);
  });

  it("applies the auto rules", () => {
    expect(problems('<Glyph id="g" binding="UI_SELECT" size="0,0,auto,20"/>')).toHaveLength(1);
    expect(
      problems('<Panel id="p" size="0,0,auto,20"><Panel id="c" size="1,0,0,10"/></Panel>'),
    ).toEqual([
      `<Panel id='p'> size="0,0,auto,20": is auto in width, but none of its children can give it one: each is hidden, sized or placed relative to it, or anchored past its start (expected a child sized and placed in pixels or auto that way, or a width in pixels)`,
    ]);
    expect(problems('<Panel id="p" size="0,0,{$.w},auto"/>')).toHaveLength(1);
  });

  it("refuses overflow beside a text wrap, and off a Text", () => {
    expect(problems('<Text id="t" overflow="ellipsis" wrap="false" text="x"/>')).toHaveLength(1);
    expect(problems('<Text id="t" overflow="ellipsis" wrap="both" text="x"/>')).toEqual([]);
    expect(problems('<Panel id="p" overflow="wrap"/>')).toHaveLength(1);
    expect(problems('<Text id="t" overflow="grow" size="0,0,100,30" text="x"/>')).toHaveLength(1);
  });

  it("wants a src and a static size on a Component", () => {
    expect(problems('<Component id="c"/>')).toEqual([
      "<Component id='c'>: has no src (expected the component's XML file)",
    ]);
    expect(problems('<Component id="c" src="x.xml" size="0,0,{$.w},10"/>')).toHaveLength(1);
    expect(problems('<Component id="c" src="x.xml" data="$.x"/>')).toHaveLength(1);
  });
});

describe("validateGui: the file checks (CheckAsset, CheckTooltipFile)", () => {
  const tooltipOk = parseGui(
    '<View><Panel id="c" size="0,0,auto,auto"><Text id="t" size="0,0,auto,auto" text="x"/></Panel></View>',
  );
  const tooltipRelative = parseGui('<View><Panel id="c" size="1,1,0,0"/></View>');
  const tooltipEmpty = parseGui("<View/>");
  const files: Record<string, GuiNode> = {
    ok: tooltipOk,
    relative: tooltipRelative,
    empty: tooltipEmpty,
  };
  const assets: AssetLookup = {
    component: (ref) =>
      ref === "loading.xml" ? undefined : (files[ref.replace(/\.xml$/, "")] ?? null),
    sprite: (name) => (name === "loading.png" ? undefined : name === "known.png"),
  };
  const check = (body: string) =>
    validateGui(parseGui(`<View id="v">${body}</View>`), { paletteNames: palette, assets }).map(
      (i) => i.message,
    );

  it("refuses a src or tooltip naming no file", () => {
    expect(check('<Component id="c" src="nope.xml"/>')).toEqual([
      `<Component id='c'> src="nope.xml": names no file the game can find (expected the component's XML file)`,
    ]);
    expect(check('<Panel id="p" tooltip="nope.xml"/>')).toEqual([
      `<Panel id='p'> tooltip="nope.xml": names no file the game can find (expected the tooltip's XML file)`,
    ]);
    expect(check('<Component id="c" src="ok.xml"/><Panel id="p" tooltip="ok.xml"/>')).toEqual([]);
  });

  it("refuses a tooltip whose file can't size itself", () => {
    expect(check('<Panel id="p" tooltip="relative.xml"/>')).toHaveLength(1);
    expect(check('<Panel id="p" tooltip="empty.xml"/>')[0]).toContain("can give it a size");
  });

  it("refuses a texture that isn't a sprite, skipping paths and unknowns", () => {
    expect(check('<Panel id="p" texture="missing.png"/>')).toEqual([
      `<Panel id='p'> texture="missing.png": names no sprite the game can find (expected an asset name or a file in Sprites/)`,
    ]);
    expect(check('<Panel id="p" texture="known.png"/>')).toEqual([]);
    expect(check('<Panel id="p" texture="gui/x.png"/>')).toEqual([]);
    expect(
      check('<Panel id="p" texture="loading.png"/><Component id="c" src="loading.xml"/>'),
    ).toEqual([]);
    expect(check('<Panel id="p" texture="{$.t}"/>')).toEqual([]);
  });
});

describe("validateGui: step 4a List, Empty, if and reserve", () => {
  const issues = (body: string) =>
    validateGui(parseGui(`<View>${body}</View>`), { paletteNames: new Set() }).map(
      (i) => i.message,
    );

  it("passes a stack List and a grid List with an <Empty>", () => {
    expect(
      issues(
        `<List id="l" items="{$.packs}" direction="vertical" spacing="4"><Panel size="1,0,0,40"/><Empty size="1,0,0,40"/></List>`,
      ),
    ).toEqual([]);
    expect(
      issues(
        `<List items="{$.packs}" layout="grid" columns="4" cellSize="0,0,64,64" pageSize="8" page="{$.page}"><Panel/></List>`,
      ),
    ).toEqual([]);
  });

  it("refuses the List problems the game's loader refuses", () => {
    expect(issues(`<List><Panel/></List>`)).toEqual([
      `<List>: has neither items nor count (expected items="{$.path}" bound to a Lua array or an engine list, or count)`,
    ]);
    expect(issues(`<List items="{$.a}" layout="grid" cellSize="0,0,1,1"><Panel/></List>`)).toEqual([
      `<List>: has layout="grid" but no columns (expected columns="N")`,
    ]);
    expect(issues(`<List items="{$.a}" page="2"><Panel/></List>`)).toEqual([
      `<List> page="2": needs pageSize, the number of cells a page shows`,
    ]);
    expect(issues(`<List id="item" items="$.a"><Panel/><Panel/></List>`)).toEqual([
      `<List id='item'> items="$.a": isn't bound (expected {$.path} to a Lua array or an engine list, such as {$.bag.kittypacks})`,
      `<List id='item'> id="item": would publish the list's count and pageCount as $item, a scope bindings already use (expected another id)`,
      "<List id='item'>: has 2 cell templates (expected exactly 1, plus an optional <Empty>)",
    ]);
    expect(issues(`<List items="{$.a}"><Panel/><Empty visible="false"/></List>`)).toEqual([
      `<Empty> visible="false": is set by the List, which shows <Empty> only while it has no items (expected no visible)`,
    ]);
    expect(issues(`<Empty/>`)).toEqual([
      "<Empty>: can only be a <List>'s child (expected <Empty> directly inside a <List>)",
    ]);
  });

  it("refuses placement and if on a grid List's template", () => {
    expect(
      issues(
        `<List items="{$.a}" layout="grid" columns="2" cellSize="0,0,1,1"><Panel size="0,0,1,1" if="{$.x}"/></List>`,
      ),
    ).toEqual([
      `<Panel> if="{$.x}": can't be on a GridLayout's cell template, or a <List layout="grid">'s: the grid makes one cell per item (expected a <List> with the items filtered in the model, or the if on an element inside the template)`,
      `<Panel> size="0,0,1,1": can't be set on a GridLayout's cell template, or a <List layout="grid">'s; the grid places and sizes its cells (cellSize, gutter)`,
    ]);
  });

  it("checks if and reserve as CheckConditionAttributes does", () => {
    expect(issues(`<Panel if="true"/>`)).toEqual([
      `<Panel> if="true": isn't bound (expected {$.path} or {!$.path}, true while the element should exist; for one that's always there, leave if out)`,
    ]);
    expect(issues(`<Panel if="{$.a|int}"/>`)).toEqual([
      `<Panel> if="{$.a|int}": has a formatter, but takes the bound value as it is (a condition (true or false)); formatters only go in text (expected {$.path} or {!$.path})`,
    ]);
    expect(issues(`<Panel if="{!$.a}"/>`)).toEqual([]);
    expect(issues(`<Panel reserve="true"/>`)).toEqual([
      `<Panel> reserve="true": keeps a hidden element's place in a <Stack> (or a <List> laid out as a stack), but this element isn't directly in one, and elsewhere nothing moves when it hides (expected no reserve)`,
    ]);
    expect(
      issues(
        `<Stack size="0,0,100,100"><Panel size="0,0,10,10" reserve="true" visible="{$.v}"/></Stack>`,
      ),
    ).toEqual([]);
  });

  it("refuses a formatter on a bound whole-value attribute, and a bound src", () => {
    expect(issues(`<Panel visible="{$.x|int}"/>`)).toEqual([
      `<Panel> visible="{$.x|int}": has a formatter, but takes the bound value as it is (a condition (true or false)); formatters only go in text`,
    ]);
    expect(issues(`<Text text="{$.n|bogus}"/>`)[0]).toContain("has an unknown formatter 'bogus'");
    expect(issues(`<Component src="{$.f}"/>`)).toContain(
      `<Component> src="{$.f}": can't be bound (expected the component's XML file by name)`,
    );
  });
});

describe("validateGui: enter and a <Component>'s confirmLabel", () => {
  it("accepts enter=pop on every element with a box of its own", () => {
    for (const tag of ["Panel", "Text", "Glyph", "PromptBar", "Stack"]) {
      expect(problems(`<${tag} size="0,0,10,10" enter="pop"/>`), tag).toEqual([]);
    }
    expect(
      problems(
        `<List id="a" count="1" size="0,0,10,10" enter="pop"><Panel size="0,0,10,10" enter="pop"/><Empty size="0,0,10,10" enter="pop"/></List>`,
      ),
    ).toEqual([]);
    expect(problems(`<GridLayout><Panel enter="pop"/></GridLayout>`)).toEqual([]);
  });

  it("refuses any other value, a binding and an empty one included", () => {
    for (const value of ["fade", "Pop", "{$.enter}", ""]) {
      expect(problems(`<Panel enter="${value}"/>`)).toEqual([
        `<Panel> enter="${value}": isn't allowed (expected pop)`,
      ]);
    }
  });

  it("refuses enter where there's no element to animate, with the game's messages", () => {
    expect(problems(`<Component src="c.xml" enter="pop"/>`)).toEqual([
      `<Component> enter="pop": isn't read on a <Component> (expected it on an element inside the component's own file)`,
    ]);
    expect(problems(`<GridLayout enter="pop"><Panel/></GridLayout>`)).toEqual([
      `<GridLayout> enter="pop": isn't allowed on a <GridLayout>, which adds its cells to its parent and has no element of its own (expected it on the cell template, or on a <Panel> around the GridLayout)`,
    ]);
    expect(
      problems(`<PromptBar><Prompt action="UI_BACK" label="Back" enter="pop"/></PromptBar>`),
    ).toEqual([`<Prompt> enter="pop": isn't read on a <Prompt>, which the bar draws itself`]);
    expect(
      validateGui(parseGui(`<View enter="pop"/>`), { paletteNames: palette }).map((i) => i.message),
    ).toEqual([
      `<View> enter="pop": isn't read on a file's root <View> (expected it on an element inside the View)`,
    ]);
  });

  it("keeps enter through load and save", () => {
    const xml = `<View>\n  <Stack id="box" size="0,0,600,auto" enter="pop">\n    <Text id="t" size="0,0,10,10"/>\n  </Stack>\n</View>\n`;
    expect(serializeGui(parseGui(xml))).toBe(xml);
  });

  it("takes a static, empty or bound confirmLabel on a <Component>, and checks its binding", () => {
    for (const value of ["Redeem", "", "{$.label|upper}"]) {
      expect(problems(`<Component src="c.xml" confirmLabel="${value}"/>`)).toEqual([]);
    }
    expect(problems(`<Component src="c.xml" confirmLabel="{$.n|bogus}"/>`)[0]).toContain(
      "has an unknown formatter 'bogus'",
    );
  });
});

describe("validateGui: List ids per view", () => {
  const issues = (body: string) =>
    validateGui(parseGui(`<View>${body}</View>`), { paletteNames: new Set() }).map(
      (i) => i.message,
    );
  const dup =
    "<List id='a'>: another List in the same view already publishes $a (expected each List in a view to have its own id)";

  it("refuses two Lists with one id in a view, with the game's message", () => {
    expect(
      issues(`<List id="a" count="1"><Panel/></List><List id="a" count="1"><Panel/></List>`),
    ).toEqual([dup]);
    // A List inside another's <Empty> is in the same view.
    expect(
      issues(
        `<List id="a" count="1"><Panel/><Empty><List id="a" count="1"><Panel/></List></Empty></List>`,
      ),
    ).toEqual([dup]);
  });

  it("lets ids differ, and checks a cell template's List against the enclosing view", () => {
    expect(
      issues(`<List id="a" count="1"><Panel/></List><List id="b" count="1"><Panel/></List>`),
    ).toEqual([]);
    expect(
      issues(
        `<List id="a" count="1"><Panel size="1,0,0,40"><List id="a" count="1"><Panel/></List></Panel></List>`,
      ),
    ).toEqual([dup]);
    expect(
      issues(
        `<List id="a" count="1"><Panel size="1,0,0,40"><List id="b" count="1"><Panel/></List></Panel></List>`,
      ),
    ).toEqual([]);
  });
});
