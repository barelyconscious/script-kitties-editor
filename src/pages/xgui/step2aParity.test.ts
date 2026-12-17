/**
 * Editor parity with XGUI step 2a (worlds-cpp `design/gui/lld_viewport_layout.md` §6):
 * the `<Stack>` element, the edits that used to write values the game's strict
 * loading refuses, and the save refusal that keeps such a file from being written.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { autoTextHeightAdjust, baconSansHeight } from "../../lib/guiLayoutCss";
import { parseGui, serializeGui } from "../../lib/guiNode";
import { introducedIssues, validateGui } from "../../lib/guiValidate";
import { type EditorAction, type EditorState, editorReducer, type OpenComponent } from "./editorState";
import { issuesIntroducedBy, onlyEmptyGridProblem } from "./guardedEdit";
import { fieldsForTag, withEditedAttr } from "./guiProperties";
import { adaptToParent, makeChildNode, moveNode } from "./guiTreeEdit";
import { saveOpenComponent, saveRefusal } from "./saveComponent";

const NO_PALETTE = { paletteNames: null };

function open(xml: string): OpenComponent {
  return {
    name: "screen",
    path: "screen.xml",
    controllerFileName: null,
    root: parseGui(xml),
    modelText: "{}",
    controllerText: null,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
});

describe("<Stack>", () => {
  it("parses and serializes like the game's files", () => {
    const xml =
      '<View id="v">\n  <Stack id="row" direction="horizontal" spacing="6" size="0,0,auto,auto">\n    <Text id="label" size="0,0,auto,20" text="Hi"/>\n  </Stack>\n</View>\n';
    expect(serializeGui(parseGui(xml))).toBe(xml);
  });

  it("refuses a GridLayout directly inside a Stack at parse", () => {
    expect(() =>
      parseGui('<View><Stack id="s"><GridLayout rows="1" columns="1"/></Stack></View>'),
    ).toThrow(/GridLayout/);
  });

  it("is created as a visible, valid box", () => {
    const stack = makeChildNode("Stack");
    expect(stack.attrs).toMatchObject({ direction: "vertical", size: "0,0,200,100" });
    const root = parseGui('<View id="v"/>');
    root.children.push({ ...stack, attrs: { ...stack.attrs, id: "Stack1" } });
    expect(validateGui(root, NO_PALETTE)).toEqual([]);
  });

  it("offers its own attributes, and narrows a child's anchor to the cross axis", () => {
    const names = fieldsForTag("Stack").map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["direction", "spacing", "align", "wrap"]));
    const childFields = fieldsForTag("Panel", "Stack", { direction: "horizontal" });
    expect(childFields.find((f) => f.name === "anchor")?.options).toEqual([
      "top",
      "center",
      "bottom",
    ]);
    expect(childFields.map((f) => f.name)).not.toContain("margin");
    expect(childFields.map((f) => f.name)).not.toContain("pivot");
  });
});

describe("moving a node drops what its new parent doesn't allow", () => {
  it("strips placement from a node moved under a GridLayout", () => {
    const root = parseGui(
      '<View id="v"><Panel id="p" position="0,0,5,5" size="0,0,10,10" anchor="top"/><GridLayout rows="1" columns="1"/></View>',
    );
    const [panel, grid] = root.children;
    const moved = moveNode(root, panel.nodeId, grid.nodeId, 0);
    const template = moved.children[0].children[0];
    expect(template.attrs).toEqual({ id: "p" });
    expect(validateGui(moved, NO_PALETTE)).toEqual([]);
  });

  it("keeps a Stack child's pixel offset and anchor across, and drops the rest", () => {
    const stack = parseGui('<View><Stack direction="vertical"/></View>').children[0];
    const node = parseGui(
      '<View><Panel id="p" position="0.5,0,4,6" pivot="0.5,0" margin="1,1,1,1" anchor="right"/></View>',
    ).children[0];
    expect(adaptToParent(node, stack).attrs).toEqual({
      id: "p",
      position: "0,0,4,6",
      anchor: "right",
    });
  });
});

describe("edits that used to write values the game refuses", () => {
  it("setting margin removes size, position, anchor and pivot", () => {
    expect(
      withEditedAttr({ size: "1,1,0,0", position: "0,0,1,1", anchor: "top", id: "p" }, "margin", "8,8,8,8"),
    ).toEqual({ id: "p", margin: "8,8,8,8" });
  });

  it("an edit that introduces a load problem is told apart from existing ones", () => {
    const root = parseGui('<View id="v"><Panel id="p" visible="True"/></View>');
    const before = validateGui(root, NO_PALETTE);
    expect(before).toHaveLength(1);
    // Renaming the element keeps its existing problem: nothing new.
    const renamed = parseGui('<View id="v"><Panel id="q" visible="True"/></View>');
    renamed.children[0].nodeId = root.children[0].nodeId;
    expect(introducedIssues(before, validateGui(renamed, NO_PALETTE))).toEqual([]);
    // Adding a bad colour is new.
    const worse = parseGui(
      '<View id="v"><Panel id="p" visible="True" backgroundColor="255,0,0"/></View>',
    );
    worse.children[0].nodeId = root.children[0].nodeId;
    expect(introducedIssues(before, validateGui(worse, NO_PALETTE)).map((i) => i.attr)).toEqual([
      "backgroundColor",
    ]);
  });

  it("a Prompt's action is a required dropdown (no default that removes it)", () => {
    const action = fieldsForTag("Prompt").find((f) => f.name === "action");
    expect(action?.kind).toBe("enum");
    expect(action?.required).toBe(true);
  });

  it("enums the game checks are dropdowns, numbers are int fields", () => {
    const text = new Map(fieldsForTag("Text").map((f) => [f.name, f]));
    expect(text.get("textAlign")?.kind).toBe("enum");
    expect(text.get("overflow")?.options).toEqual(["wrap", "grow", "ellipsis"]);
    expect(text.get("fontSize")?.kind).toBe("int");
    const panel = new Map(fieldsForTag("Panel").map((f) => [f.name, f]));
    expect(panel.get("anchor")?.kind).toBe("enum");
    expect(panel.get("padding")?.parts).toEqual(["left", "top", "right", "bottom"]);
    expect(panel.get("borderSize")?.kind).toBe("int");
    expect(panel.get("layer")?.kind).toBe("int");
  });
});

describe("saving a file the game would refuse", () => {
  it("lists the problems and writes nothing", async () => {
    const component = open(
      '<View id="v"><Panel id="p" size="1,0,12.5,40"/><GridLayout rows="1" columns="1"/></View>',
    );
    const refusal = saveRefusal(component, NO_PALETTE);
    expect(refusal).toContain("Not saved: the game would refuse to load screen (2 problems).");
    expect(refusal).toContain(`<Panel id='p'> size="1,0,12.5,40"`);
    await expect(saveOpenComponent(component, NO_PALETTE)).rejects.toThrow(/Not saved/);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("saves a valid file", async () => {
    await saveOpenComponent(open('<View id="v"><Panel id="p" size="0,0,10,10"/></View>'));
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});

describe("the tree-edit guard (guardedEdit.ts)", () => {
  const stateFor = (xml: string): EditorState =>
    editorReducer(editorReducer({} as EditorState, { type: "close" }), {
      type: "open",
      component: open(xml),
    });
  const introduced = (state: EditorState, action: EditorAction) =>
    issuesIntroducedBy(state, action, NO_PALETTE, validateGui(state.open?.root ?? parseGui("<View/>"), NO_PALETTE));

  it("refuses a delete that leaves an auto parent nothing to measure", () => {
    const state = stateFor(
      '<View id="v"><Panel id="p" size="0,0,auto,30"><Panel id="c" size="0,0,40,10"/><Panel id="r" size="1,0,0,4"/></Panel></View>',
    );
    const child = state.open?.root.children[0].children[0];
    const found = introduced(state, { type: "removeNode", nodeId: child?.nodeId ?? "" });
    expect(found.map((i) => i.attr)).toEqual(["size"]);
  });

  it("refuses moving a growing Text into a grid's cell template", () => {
    const state = stateFor(
      '<View id="v"><Text id="t" size="0,0,100,auto" overflow="grow" text="x"/><Panel id="p"><GridLayout rows="1" columns="1"/></Panel></View>',
    );
    const [text, panel] = state.open?.root.children ?? [];
    const grid = panel.children[0];
    const found = introduced(state, {
      type: "moveNode",
      nodeId: text.nodeId,
      targetParentId: grid.nodeId,
      index: 0,
    });
    expect(found.map((i) => i.attr)).toContain("overflow");
  });

  it("lets a new, empty GridLayout through and nothing else", () => {
    const state = stateFor('<View id="v"><Panel id="p"/></View>');
    const panel = state.open?.root.children[0];
    const action: EditorAction = {
      type: "addChildNode",
      parentNodeId: panel?.nodeId ?? "",
      child: makeChildNode("GridLayout"),
    };
    const found = introduced(state, action);
    expect(found).toHaveLength(1);
    expect(onlyEmptyGridProblem(action, found)).toBe(true);
  });

  it("doesn't refuse adding a Text while the palette is loading", () => {
    // NO_PALETTE is "not loaded": the new Text's color="TextDefault" can't be checked yet.
    const state = stateFor('<View id="v"/>');
    const action: EditorAction = {
      type: "addChildNode",
      parentNodeId: state.open?.root.nodeId ?? "",
      child: makeChildNode("Text"),
    };
    expect(introduced(state, action)).toEqual([]);
  });

  it("seeds new nodes the game accepts in a Stack and in an auto parent", () => {
    const bar = makeChildNode("PromptBar", undefined, "Stack", { direction: "vertical" });
    expect(bar.attrs.position).toBeUndefined();
    const panel = makeChildNode("Panel", undefined, "Panel", { size: "0,0,auto,auto" });
    expect(panel.attrs.size).toBe("0,0,100,40");
    const state = stateFor('<View id="v"><Panel id="p" size="0,0,auto,auto"/></View>');
    const parent = state.open?.root.children[0];
    expect(
      introduced(state, { type: "addChildNode", parentNodeId: parent?.nodeId ?? "", child: panel }),
    ).toEqual([]);
  });
});

describe("auto-height Text matches the game's height", () => {
  it("uses BaconSans' SDL_ttf height for the last line", () => {
    expect(baconSansHeight(18)).toBe(22);
    expect(baconSansHeight(22)).toBe(27);
    expect(autoTextHeightAdjust(18)).toBe(-2);
    expect(autoTextHeightAdjust(16)).toBe(-3);
  });
});
