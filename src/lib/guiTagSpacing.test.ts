import { describe, expect, it } from "vitest";
import { type EditorState, editorReducer } from "../pages/xgui/editorState";
import {
  addChild,
  duplicateNode,
  makeChildNode,
  moveNode,
  setNodeAttrs,
} from "../pages/xgui/guiTreeEdit";
import { type GuiNode, parseGui, serializeGui } from "./guiNode";
import { validateGui } from "./guiValidate";

/** A file with attributes wrapped onto new lines, and one tag closed on its own line. */
const FILE = `<View>
  <Panel id="box" size="1,1,0,0"
         frame="a.png" hover.frame="b.png"
         pressed.frame="c.png">
    <Text id="label" text="{$.t}"
          color="Black"/>
  </Panel>
  <Panel id="other"
    size="0,0,1,1"
  />
</View>
`;

const box = (root: GuiNode) => root.children[0];

/** `FILE` with the box's attributes changed by `edit`, saved. */
function saveEdited(edit: (attrs: Record<string, string>) => void): string {
  const root = parseGui(FILE);
  const attrs = { ...box(root).attrs };
  edit(attrs);
  return serializeGui(setNodeAttrs(root, box(root).nodeId, attrs));
}

describe("an opening tag's spacing", () => {
  it("survives an unedited save, with CRLF line breaks written as LF", () => {
    expect(serializeGui(parseGui(FILE))).toBe(FILE);
    expect(serializeGui(parseGui(FILE.replace(/\n/g, "\r\n")))).toBe(FILE);
  });

  it("keeps extra spaces, blank lines and tabs inside a tag", () => {
    const xml = `<View  id="v" >\n  <Panel   id="p"\n\n\t size="0,0,1,1" />\n</View>\n`;
    expect(serializeGui(parseGui(xml))).toBe(xml);
  });

  it("separates attributes written with no space between them", () => {
    expect(serializeGui(parseGui(`<View id="v"scopeName="s"/>`))).toBe(
      `<View id="v" scopeName="s"/>\n`,
    );
  });

  it("stays with an attribute whose value changes", () => {
    const saved = saveEdited((a) => {
      a.frame = "z.png";
    });
    expect(saved).toBe(FILE.replace("a.png", "z.png"));
  });

  it("goes with a removed attribute, and doesn't come back when it's added again", () => {
    const root = parseGui(FILE);
    const { "pressed.frame": _, ...without } = box(root).attrs;
    const removed = setNodeAttrs(root, box(root).nodeId, without);
    expect(serializeGui(removed)).toBe(FILE.replace(`\n         pressed.frame="c.png"`, ""));
    const again = setNodeAttrs(removed, box(root).nodeId, { ...without, "pressed.frame": "d.png" });
    expect(serializeGui(again)).toBe(
      FILE.replace(`\n         pressed.frame="c.png"`, ` pressed.frame="d.png"`),
    );
  });

  it("puts an added attribute on the line of the one before it", () => {
    const saved = saveEdited((a) => {
      a.enter = "pop";
    });
    expect(saved).toBe(FILE.replace(`"c.png"`, `"c.png" enter="pop"`));
  });

  it("moves wrapped lines sideways with an element moved deeper or shallower", () => {
    const root = parseGui(FILE);
    const [first, other] = root.children;
    const deeper = moveNode(root, first.nodeId, other.nodeId, 0);
    const saved = serializeGui(deeper);
    expect(saved).toBe(`<View>
  <Panel id="other"
    size="0,0,1,1"
  >
    <Panel id="box" size="1,1,0,0"
           frame="a.png" hover.frame="b.png"
           pressed.frame="c.png">
      <Text id="label" text="{$.t}"
            color="Black"/>
    </Panel>
  </Panel>
</View>
`);
    // Saving what was saved changes nothing, so a save isn't taken for an outside edit.
    expect(serializeGui(parseGui(saved))).toBe(saved);
    const label = first.children[0];
    expect(serializeGui(moveNode(root, label.nodeId, root.nodeId, 2))).toContain(
      `\n  <Text id="label" text="{$.t}"\n        color="Black"/>\n`,
    );
  });

  it("drops the spacing of attributes a move into a Stack removes", () => {
    const root = parseGui(`<View>
  <Stack id="s" size="0,0,9,9"/>
  <Panel id="p"
         pivot="0,0"
         size="0,0,1,1"/>
</View>`);
    const moved = moveNode(root, root.children[1].nodeId, root.children[0].nodeId, 0);
    expect(moved.children[0].children[0].tagSpacing?.attrs).toEqual({ size: "\n         " });
  });

  it("never indents a wrapped line below the left edge", () => {
    const root = parseGui(
      `<View>\n  <Panel id="a">\n    <Panel id="b"\n size="1"/></Panel>\n</View>`,
    );
    const b = root.children[0].children[0];
    expect(serializeGui(moveNode(root, b.nodeId, root.nodeId, 1))).toContain(
      `\n  <Panel id="b"\nsize="1"/>\n`,
    );
  });

  it("is copied with a duplicated element", () => {
    const root = parseGui(FILE);
    expect(serializeGui(duplicateNode(root, box(root).nodeId))).toContain(
      `  <Panel id="box-copy" size="1,1,0,0"
         frame="a.png" hover.frame="b.png"
         pressed.frame="c.png">
    <Text id="label-copy" text="{$.t}"
          color="Black"/>
  </Panel>
`,
    );
  });

  it("is restored by undo and redo", () => {
    const root = parseGui(FILE);
    const initial = {
      open: { root },
      past: [],
      future: [],
      selectedNodeId: null,
    } as unknown as EditorState;
    const text = (s: EditorState) => (s.open ? serializeGui(s.open.root) : "");
    const edited = editorReducer(initial, {
      type: "setNodeAttrs",
      nodeId: box(root).nodeId,
      attrs: { id: "box" },
    });
    expect(text(edited)).toContain(`  <Panel id="box">\n`);
    const undone = editorReducer(edited, { type: "undo" });
    expect(text(undone)).toBe(FILE);
    expect(text(editorReducer(undone, { type: "redo" }))).toBe(text(edited));
  });

  it("isn't an attribute or a validation problem, and new elements have none", () => {
    const root = parseGui(FILE);
    const flat = parseGui(FILE.replace(/\n\s+(?=[\w.]+=)/g, " ").replace(/"\s+\/>/g, '"/>'));
    expect(box(root).attrs).toEqual(box(flat).attrs);
    const check = (r: GuiNode) => validateGui(r, { paletteNames: null }).map((i) => i.message);
    expect(check(root)).toEqual(check(flat));
    const added = makeChildNode("Panel");
    expect(added.tagSpacing).toBeUndefined();
    expect(serializeGui(addChild(root, root.nodeId, added))).toMatch(
      /\n {2}<Panel [^\n]*\/>\n<\/View>\n$/,
    );
  });

  it("follows a legacy textColor to color", () => {
    const xml = `<View>\n  <Text id="t"\n        textColor="Black"/>\n</View>\n`;
    expect(serializeGui(parseGui(xml))).toBe(xml.replace("textColor", "color"));
  });
});
