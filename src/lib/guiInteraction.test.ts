import { describe, expect, it } from "vitest";
import {
  ALL_HANDLER_ATTRS,
  canCapture,
  FOCUS_HANDLER_ATTRS,
  hasFocusHandlers,
  hasTooltip,
  isFocusable,
  isHitTestable,
  isModal,
  MOUSE_HANDLER_ATTRS,
  supportsMouseEvents,
} from "./guiInteraction";
import type { GuiNode } from "./guiNode";

/** Build a minimal Panel {@link GuiNode} carrying just the given attributes. */
function panel(attrs: Record<string, string>): GuiNode {
  return { nodeId: "n1", tag: "Panel", attrs, children: [] };
}

describe("supportsMouseEvents", () => {
  it("is false with no handlers", () => {
    expect(supportsMouseEvents(panel({}))).toBe(false);
  });

  it.each(MOUSE_HANDLER_ATTRS)("is true when %s is a non-empty handler", (attr) => {
    expect(supportsMouseEvents(panel({ [attr]: "onClick" }))).toBe(true);
  });

  it("ignores non-mouse handlers", () => {
    expect(supportsMouseEvents(panel({ onKeyPressed: "onKey", onFocus: "f" }))).toBe(false);
  });

  it("treats an explicit empty handler as absent (mirrors engine .empty())", () => {
    expect(supportsMouseEvents(panel({ onMouseClicked: "" }))).toBe(false);
  });

  it("treats a whitespace-only handler as present (engine does NOT trim)", () => {
    expect(supportsMouseEvents(panel({ onMouseClicked: " " }))).toBe(true);
  });
});

describe("hasFocusHandlers", () => {
  it("is false with no handlers", () => {
    expect(hasFocusHandlers(panel({}))).toBe(false);
  });

  it.each(FOCUS_HANDLER_ATTRS)("is true when %s is a non-empty handler", (attr) => {
    expect(hasFocusHandlers(panel({ [attr]: "handler" }))).toBe(true);
  });

  it("ignores mouse handlers — they do NOT imply focus", () => {
    for (const attr of MOUSE_HANDLER_ATTRS) {
      expect(hasFocusHandlers(panel({ [attr]: "m" }))).toBe(false);
    }
  });

  it("treats an explicit empty focus handler as absent", () => {
    expect(hasFocusHandlers(panel({ onFocus: "" }))).toBe(false);
  });
});

describe("hasTooltip", () => {
  it("is true for a non-empty tooltip ref", () => {
    expect(hasTooltip(panel({ tooltip: "tip.xml" }))).toBe(true);
  });

  it("is false when absent or empty", () => {
    expect(hasTooltip(panel({}))).toBe(false);
    expect(hasTooltip(panel({ tooltip: "" }))).toBe(false);
  });
});

describe("isModal (pugixml as_bool, first-char only)", () => {
  it.each([
    "1",
    "t",
    "T",
    "true",
    "True",
    "y",
    "Y",
    "yes",
    "Yes",
  ])("treats %s as modal (first char in 1/t/T/y/Y)", (value) => {
    expect(isModal(panel({ modal: value }))).toBe(true);
  });

  it.each(["0", "f", "false", "no", "n", "off", ""])("treats %s as NOT modal", (value) => {
    expect(isModal(panel({ modal: value }))).toBe(false);
  });

  it("does NOT accept 'on' — pugixml checks first char only, 'o' is not truthy", () => {
    // The task/design prose called 'on' truthy; the ENGINE (pugixml as_bool) does not.
    expect(isModal(panel({ modal: "on" }))).toBe(false);
  });

  it("is not modal when the attribute is absent", () => {
    expect(isModal(panel({}))).toBe(false);
  });

  it("does not resolve a bound token — modal is read pre-binding as a literal", () => {
    expect(isModal(panel({ modal: "{isModal}" }))).toBe(false);
  });
});

describe("isHitTestable (mouse || tooltip || modal || WantsFocus || CanCapture — FindTopmostElements)", () => {
  it("is false for an inert element", () => {
    expect(isHitTestable(panel({ id: "x" }))).toBe(false);
  });

  it("mouse-only element is hit-testable", () => {
    expect(isHitTestable(panel({ onMouseClicked: "click" }))).toBe(true);
  });

  it("tooltip-only element is hit-testable (no handlers needed)", () => {
    expect(isHitTestable(panel({ tooltip: "tip.xml" }))).toBe(true);
  });

  it("modal-only element is hit-testable", () => {
    expect(isHitTestable(panel({ modal: "true" }))).toBe(true);
  });

  it("a focusable element is hit-testable, so hover can focus it", () => {
    expect(isHitTestable(panel({ onFocus: "f" }))).toBe(true);
    expect(isHitTestable(panel({ focusable: "true" }))).toBe(true);
  });

  it("a capture handler makes the element hit-testable", () => {
    expect(isHitTestable(panel({ onCapture: "c" }))).toBe(true);
    expect(isHitTestable(panel({ onRelease: "r" }))).toBe(true);
  });

  it("key and blur handlers alone don't make an element hit-testable", () => {
    expect(isHitTestable(panel({ onKeyPressed: "key" }))).toBe(false);
    expect(isHitTestable(panel({ onBlur: "b" }))).toBe(false);
    expect(isHitTestable(panel({ onDismiss: "d" }))).toBe(false);
  });
});

describe("isFocusable (WantsFocus, L2)", () => {
  it.each([
    ["onMouseClicked", { onMouseClicked: "click" }],
    ["a tooltip", { tooltip: "tip.xml" }],
    ["onFocus", { onFocus: "f" }],
  ])("is focusable with %s", (_label, attrs) => {
    expect(isFocusable(panel(attrs))).toBe(true);
  });

  it.each([
    ["onKeyPressed", { onKeyPressed: "k" }],
    ["onBlur", { onBlur: "b" }],
    ["modal", { modal: "true" }],
    ["hover handlers", { onMouseEntered: "e", onMouseExited: "x" }],
    ["capture handlers", { onCapture: "c", onRelease: "r" }],
  ])("is NOT focusable with only %s", (_label, attrs) => {
    expect(isFocusable(panel(attrs))).toBe(false);
  });

  it('focusable="false" takes a clickable element off the focus graph (the close X)', () => {
    expect(isFocusable(panel({ onMouseClicked: "clicked", focusable: "false" }))).toBe(false);
  });

  it('focusable="true" makes an element with no handlers focusable', () => {
    expect(isFocusable(panel({ focusable: "true" }))).toBe(true);
  });

  it("reads focusable with as_bool: an empty or unrecognised value is false", () => {
    expect(isFocusable(panel({ onMouseClicked: "c", focusable: "" }))).toBe(false);
    expect(isFocusable(panel({ onMouseClicked: "c", focusable: "on" }))).toBe(false);
    expect(isFocusable(panel({ focusable: "yes" }))).toBe(true);
  });

  it("inert element is not focusable", () => {
    expect(isFocusable(panel({}))).toBe(false);
  });
});

describe("canCapture", () => {
  it("is true with onCapture or onRelease, false otherwise", () => {
    expect(canCapture(panel({ onCapture: "c" }))).toBe(true);
    expect(canCapture(panel({ onRelease: "r" }))).toBe(true);
    expect(canCapture(panel({ onFocus: "f", onBlur: "b" }))).toBe(false);
    expect(canCapture(panel({ onCapture: "" }))).toBe(false);
  });
});

describe("ALL_HANDLER_ATTRS", () => {
  it("lists the engine's ten handlers in FInputHandlers order", () => {
    expect(ALL_HANDLER_ATTRS).toEqual([
      "onMouseMoved",
      "onMouseEntered",
      "onMouseExited",
      "onMouseClicked",
      "onKeyPressed",
      "onFocus",
      "onBlur",
      "onCapture",
      "onRelease",
      "onDismiss",
    ]);
  });
});
