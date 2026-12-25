import { describe, expect, it } from "vitest";
import itemSlot from "./__fixtures__/xgui-step3/component_item_slot.xml?raw";
import prompt from "./__fixtures__/xgui-step3/component_prompt.xml?raw";
import promptBar from "./__fixtures__/xgui-step3/component_prompt_bar.xml?raw";
import confirmDeleteSave from "./__fixtures__/xgui-step3/confirm_delete_save_modal.xml?raw";
import abilityRow from "./__fixtures__/xgui-step3/gui_ability_row.xml?raw";
import closeButton from "./__fixtures__/xgui-step3/gui_close_button.xml?raw";
import gamepadDisconnectPause from "./__fixtures__/xgui-step3/gui_gamepad_disconnect_pause.xml?raw";
import kittypacks from "./__fixtures__/xgui-step3/gui_kittypacks.xml?raw";
import saveSlotItem from "./__fixtures__/xgui-step3/gui_save_slot_item.xml?raw";
import screenTabButton from "./__fixtures__/xgui-step3/gui_screen_tab_button.xml?raw";
import terminal from "./__fixtures__/xgui-step3/gui_terminal.xml?raw";
import { type GuiNode, parseGui, serializeGui } from "./guiNode";

/*
 * The fixtures are byte copies of `worlds-cpp/gui/**` files from the game's XGUI v2
 * step 3 (`worlds-cpp` branch `gui-step3` at dfc28129): the screens and components
 * that use the step 3 elements and attributes. The editor reads the live files from
 * the configured game path, so these are a snapshot for the round-trip tests only.
 */
const FIXTURES: Record<string, string> = {
  "component_prompt.xml": prompt,
  "component_prompt_bar.xml": promptBar,
  "gui_close_button.xml": closeButton,
  "gui_kittypacks.xml": kittypacks,
  "confirm_delete_save_modal.xml": confirmDeleteSave,
  "gui_gamepad_disconnect_pause.xml": gamepadDisconnectPause,
  "gui_save_slot_item.xml": saveSlotItem,
  "gui_ability_row.xml": abilityRow,
  "component_item_slot.xml": itemSlot,
  "gui_screen_tab_button.xml": screenTabButton,
  "gui_terminal.xml": terminal,
};

/** The fixture text as the editor's serializer writes it: LF line endings. */
function normalized(xml: string): string {
  return xml.replace(/\r\n/g, "\n");
}

/** Depth-first list of every node in the tree. */
function allNodes(root: GuiNode): GuiNode[] {
  const out: GuiNode[] = [];
  const walk = (n: GuiNode) => {
    out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

function byId(root: GuiNode, id: string): GuiNode {
  const found = allNodes(root).find((n) => n.attrs.id === id);
  if (!found) throw new Error(`no node with id ${id}`);
  return found;
}

describe("step 3 screens round-trip through parse + serialize", () => {
  it.each(Object.entries(FIXTURES))("%s saves back byte for byte", (_name, xml) => {
    // Every one of these files is written in the serializer's own style (two-space
    // indent, self-closing leaves), so an unedited save must not change a byte. A
    // dropped attribute, element or comment shows up as a diff here.
    expect(serializeGui(parseGui(xml))).toBe(normalized(xml));
  });
});

describe("step 3 elements and attributes survive parsing", () => {
  it("<Glyph> keeps its binding and holds its label child (component_prompt.xml)", () => {
    const root = parseGui(prompt);
    const glyph = root.children[0];
    expect(glyph.tag).toBe("Glyph");
    expect(glyph.attrs.binding).toBe("{$.binding}");
    expect(glyph.children.map((c) => c.attrs.id)).toEqual(["label"]);
  });

  it("<PromptBar> keeps its <Prompt> children in order (component_prompt_bar.xml)", () => {
    const bar = parseGui(promptBar).children[0];
    expect(bar.tag).toBe("PromptBar");
    expect(bar.attrs.hideWithMouse).toBe("true");
    expect(bar.children.map((c) => [c.tag, c.attrs.action, c.attrs.label])).toEqual([
      ["Prompt", "UI_SELECT", "Select"],
      ["Prompt", "UI_BACK", "Back"],
    ]);
    // The bar's explanatory comment rides along with it.
    expect(bar.comments?.[0]).toContain("The screen's prompt bar");
  });

  it("keeps Kittypacks' tabStrip, focusable tabs, inline Glyph and comment", () => {
    const root = parseGui(kittypacks);
    expect(byId(root, "tabBarContainer").attrs.tabStrip).toBe("true");
    expect(byId(root, "screenTabs").attrs.focusable).toBe("false");
    expect(byId(root, "tabLeftGlyph").tag).toBe("Glyph");
    expect(byId(root, "tabLeftGlyph").attrs.binding).toBe("UI_TAB_LEFT");
    expect(byId(root, "promptBar").comments?.[0]).toContain("bottom-right corner");
  });

  it("keeps focusable, defaultFocus, onDismiss, returnFocusTo, confirmLabel and capture handlers", () => {
    expect(parseGui(closeButton).children[0].attrs.focusable).toBe("false");
    expect(byId(parseGui(terminal), "kennelBtn").attrs.defaultFocus).toBe("true");
    const modal = parseGui(confirmDeleteSave);
    expect(byId(modal, "mouseCapture").attrs.onDismiss).toBe("requestClose");
    expect(byId(modal, "denyButton").attrs.defaultFocus).toBe("true");
    expect(byId(parseGui(saveSlotItem), "deleteContainer").attrs.returnFocusTo).toBe("container");
    expect(byId(parseGui(abilityRow), "abilityRow").attrs.confirmLabel).toBe("{$.confirmLabel}");
    const slot = byId(parseGui(itemSlot), "container");
    expect(slot.attrs.onCapture).toBe("captured");
    expect(slot.attrs.onRelease).toBe("released");
    expect(byId(parseGui(screenTabButton), "background").attrs.selected).toBe("{$.selected}");
  });

  it("an edit elsewhere in the tree keeps the step 3 parts on save", () => {
    const root = parseGui(kittypacks);
    // Simulate a Properties-panel edit: the store replaces one node's attrs.
    byId(root, "bytesText").attrs = { ...byId(root, "bytesText").attrs, text: "{$.credits}" };
    const reparsed = parseGui(serializeGui(root));
    expect(byId(reparsed, "bytesText").attrs.text).toBe("{$.credits}");
    expect(byId(reparsed, "tabLeftGlyph").tag).toBe("Glyph");
    expect(byId(reparsed, "tabBarContainer").attrs.tabStrip).toBe("true");
    expect(byId(reparsed, "promptBar").comments?.[0]).toContain("bottom-right corner");
  });
});

describe("Glyph / PromptBar / Prompt structural rules", () => {
  it("rejects a <Prompt> outside a <PromptBar>", () => {
    expect(() => parseGui(`<View><Prompt action="UI_BACK" label="Back"/></View>`)).toThrow(
      /<Prompt> may only appear as a child of <PromptBar>/,
    );
  });

  it("rejects a non-Prompt child of a <PromptBar>", () => {
    expect(() => parseGui(`<View><PromptBar id="b"><Panel id="p"/></PromptBar></View>`)).toThrow(
      /<PromptBar> may only contain <Prompt> children/,
    );
  });

  it("rejects children under a <Prompt>", () => {
    expect(() =>
      parseGui(
        `<View><PromptBar id="b"><Prompt action="UI_BACK"><Panel id="p"/></Prompt></PromptBar></View>`,
      ),
    ).toThrow(/<Prompt> cannot have children/);
  });

  it("accepts a <Glyph> as a GridLayout's template and a GridLayout under a <Glyph>", () => {
    const root = parseGui(
      `<View><Panel id="p"><GridLayout rows="1" columns="2"><Glyph id="g" binding="UI_UP"/></GridLayout></Panel><Glyph id="h" binding="UI_DOWN"><GridLayout><Panel id="c"/></GridLayout></Glyph></View>`,
    );
    expect(root.children[0].children[0].children[0].tag).toBe("Glyph");
    expect(root.children[1].children[0].tag).toBe("GridLayout");
  });
});

describe("XML comments", () => {
  it("keeps comments before elements, before a closing tag and around the root", () => {
    const xml = [
      "<!-- file note -->",
      "<View>",
      "  <!-- before panel -->",
      '  <Panel id="p">',
      '    <Text id="t"/>',
      "    <!-- end of panel -->",
      "  </Panel>",
      "</View>",
      "<!-- trailer -->",
      "",
    ].join("\n");
    const root = parseGui(xml);
    expect(root.comments).toEqual([" file note "]);
    expect(root.children[0].comments).toEqual([" before panel "]);
    expect(root.children[0].trailingComments).toEqual([" end of panel "]);
    expect(root.afterComments).toEqual([" trailer "]);
    expect(serializeGui(root)).toBe(xml);
  });

  it("writes an element whose only content is a comment with open and close tags", () => {
    const xml = [
      "<View>",
      '  <Panel id="p">',
      "    <!-- empty for now -->",
      "  </Panel>",
      "</View>",
      "",
    ].join("\n");
    expect(serializeGui(parseGui(xml))).toBe(xml);
  });

  it("moves a comment before an ignored <Event> onto the next element", () => {
    const root = parseGui(`<View><!-- note --><Event name="x"/><Panel id="p"/></View>`);
    expect(root.children).toHaveLength(1);
    expect(root.children[0].comments).toEqual([" note "]);
  });

  it("still rejects a document that is only comments", () => {
    expect(() => parseGui("<!-- nothing here -->")).toThrow(/Empty document/);
  });
});
