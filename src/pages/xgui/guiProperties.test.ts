import { describe, expect, it } from "vitest";
import { parseScopeRef } from "../../lib/guiBinding";
import type { GuiNode } from "../../lib/guiNode";
import {
  compoundLiveWrite,
  computedId,
  FOCUS_GROUP,
  fieldsForTag,
  formatCompound,
  freeformAttrs,
  INTERACTION_GROUP,
  interactionHandlerFields,
  isBoundField,
  nodeHasId,
  normalizeBinding,
  parseCompound,
  removeAttr,
  renameAttr,
  srcBasename,
  withAttr,
} from "./guiProperties";

function node(
  tag: GuiNode["tag"],
  attrs: Record<string, string> = {},
  children: GuiNode[] = [],
): GuiNode {
  return { nodeId: `n-${tag}-${JSON.stringify(attrs)}`, tag, attrs, children };
}

describe("computedId", () => {
  it("dot-joins the authored id chain from root to node", () => {
    const path = [
      node("View", { id: "view" }),
      node("Panel", { id: "stats" }),
      node("Text", { id: "statText" }),
    ];
    expect(computedId(path)).toBe("view.stats.statText");
  });

  it("skips ancestors with no id (no empty segment injected)", () => {
    const path = [
      node("View", { id: "view" }),
      node("Panel", {}), // unnamed wrapper
      node("Text", { id: "statText" }),
    ];
    expect(computedId(path)).toBe("view.statText");
  });

  it("skips blank/whitespace ids", () => {
    const path = [node("View", { id: "view" }), node("Text", { id: "   " })];
    expect(computedId(path)).toBe("view");
  });

  it("returns empty string when no node in the path has an id", () => {
    expect(computedId([node("View"), node("Panel")])).toBe("");
  });

  it("returns empty string for an empty path", () => {
    expect(computedId([])).toBe("");
  });
});

describe("parseCompound / formatCompound round-trip", () => {
  it("splits a four-field comma string into labeled fields verbatim", () => {
    expect(parseCompound("0.5,1,0,5")).toEqual({
      scaleX: "0.5",
      scaleY: "1",
      offsetX: "0",
      offsetY: "5",
    });
  });

  it("preserves {token} fields verbatim", () => {
    expect(parseCompound("{healthRatio},1,0,0")).toEqual({
      scaleX: "{healthRatio}",
      scaleY: "1",
      offsetX: "0",
      offsetY: "0",
    });
  });

  it("trims whitespace around fields", () => {
    expect(parseCompound("0.5, 1 , 0, 5")).toEqual({
      scaleX: "0.5",
      scaleY: "1",
      offsetX: "0",
      offsetY: "5",
    });
  });

  it("fills missing/short fields with empty strings", () => {
    expect(parseCompound("0.5,1")).toEqual({
      scaleX: "0.5",
      scaleY: "1",
      offsetX: "",
      offsetY: "",
    });
    expect(parseCompound(undefined)).toEqual({
      scaleX: "",
      scaleY: "",
      offsetX: "",
      offsetY: "",
    });
  });

  it("re-joins to the comma form, defaulting blanks to 0", () => {
    expect(formatCompound({ scaleX: "0.5", scaleY: "1", offsetX: "", offsetY: "5" })).toBe(
      "0.5,1,0,5",
    );
  });

  it("writes a {token} field through verbatim on format", () => {
    expect(
      formatCompound({ scaleX: "{healthRatio}", scaleY: "1", offsetX: "0", offsetY: "0" }),
    ).toBe("{healthRatio},1,0,0");
  });

  it("round-trips a literal value through parse → format", () => {
    const raw = "0.5,1,0,5";
    expect(formatCompound(parseCompound(raw))).toBe(raw);
  });

  it("round-trips a per-field token value through parse → format", () => {
    const raw = "{healthRatio},1,0,0";
    expect(formatCompound(parseCompound(raw))).toBe(raw);
  });
});

describe("compoundLiveWrite (task 521 — defer blank→0 to blur)", () => {
  const current = parseCompound("5,0,0,0");

  it("DEFERS (returns null) when the edited field is emptied — no mid-edit 0", () => {
    expect(compoundLiveWrite(current, "scaleX", "")).toBeNull();
  });

  it("defers on a whitespace-only field (formatCompound would coerce it to 0)", () => {
    expect(compoundLiveWrite(current, "scaleX", "   ")).toBeNull();
  });

  it("commits a non-empty edit live, re-joined through formatCompound", () => {
    // Clearing then typing `23`: the cleared keystroke deferred, so `23` lands on
    // its own and serializes as `23` — not `023`.
    expect(compoundLiveWrite(current, "scaleX", "23")).toBe("23,0,0,0");
  });

  it("commits a partial numeric edit live so the preview keeps updating", () => {
    expect(compoundLiveWrite(current, "scaleX", "2")).toBe("2,0,0,0");
  });

  it("commits a {token} field verbatim (bindings survive the live write)", () => {
    expect(compoundLiveWrite(current, "offsetX", "{x}")).toBe("5,0,{x},0");
  });

  it("preserves the OTHER fields on a live write", () => {
    const c = parseCompound("0.5,1,4,9");
    expect(compoundLiveWrite(c, "scaleY", "2")).toBe("0.5,2,4,9");
  });
});

describe("isBoundField", () => {
  it("treats a whole {token} as bound", () => {
    expect(isBoundField("{healthRatio}")).toBe(true);
    expect(isBoundField("  {x}  ")).toBe(true);
  });

  it("treats a literal number as not bound", () => {
    expect(isBoundField("0.5")).toBe(false);
    expect(isBoundField("0")).toBe(false);
  });

  it("treats partial/embedded tokens as not bound (whole-value only)", () => {
    expect(isBoundField("a{x}")).toBe(false);
    expect(isBoundField("{x}{y}")).toBe(false);
    expect(isBoundField("")).toBe(false);
  });
});

describe("fieldsForTag", () => {
  it("gives Panel position/size/texture/colors", () => {
    const names = fieldsForTag("Panel").map((f) => f.name);
    expect(names).toContain("position");
    expect(names).toContain("size");
    expect(names).toContain("texture");
    expect(names).toContain("backgroundColor");
    expect(names).toContain("borderColor");
  });

  it("gives Text a color and text field", () => {
    const names = fieldsForTag("Text").map((f) => f.name);
    expect(names).toContain("text");
    expect(names).toContain("color");
  });

  it("does not list id or src among schema fields (handled specially)", () => {
    for (const tag of ["View", "Panel", "Text", "Component"] as const) {
      const names = fieldsForTag(tag).map((f) => f.name);
      expect(names).not.toContain("id");
      expect(names).not.toContain("src");
    }
  });

  it("types texture as sprite and colors as color", () => {
    const panel = fieldsForTag("Panel");
    expect(panel.find((f) => f.name === "texture")?.kind).toBe("sprite");
    expect(panel.find((f) => f.name === "backgroundColor")?.kind).toBe("color");
    expect(panel.find((f) => f.name === "position")?.kind).toBe("compound");
  });

  it("exposes a whole-number layer field on Component (task 486)", () => {
    // A Component renders as a leaf in the parent tree, so the F5b z-order applies
    // its layer; the schema just makes it editable. The game reads layer once at
    // load, so it's a literal whole number.
    const fields = fieldsForTag("Component");
    const layer = fields.find((f) => f.name === "layer");
    expect(layer).toBeDefined();
    expect(layer?.kind).toBe("int");
    expect(layer?.literalOnly).toBe(true);
  });

  it("gives the root View a scopeName text field first, then an onKeyPressed handler", () => {
    // scopeName publishes the View's frame under a name for `{$name.x}` reach
    // (engine parses it on the root <View>). It is the FIRST panel field the View
    // shows; id (auto-set) and controller (Controller tab) stay handled elsewhere.
    // The View is ALSO a real onKeyPressed target (engine dispatches unfocused key
    // events to Root), so it gains an Interaction group with that ONE handler.
    const fields = fieldsForTag("View");
    expect(fields.map((f) => f.name)).toEqual(["scopeName", "onKeyPressed"]);
    expect(fields[0].kind).toBe("text");
    expect(fields[0].group).toBeUndefined();
    const onKeyPressed = fields[1];
    expect(onKeyPressed.kind).toBe("handler");
    expect(onKeyPressed.group).toBe(INTERACTION_GROUP);
  });

  it("gives GridLayout dataCollection (binding) + rows/columns (int) + gutter (list) + cellSize (literal compound), in order", () => {
    const fields = fieldsForTag("GridLayout");
    expect(fields.map((f) => f.name)).toEqual([
      "dataCollection",
      "rows",
      "columns",
      "gutter",
      "cellSize",
    ]);
    // dataCollection is a whole-value binding — committed on blur (not per keystroke) so
    // a half-typed path doesn't spam the additive scaffold. rows/columns are whole
    // numbers, gutter an x,y pair; cellSize is a full UDim2 edited through the four-input
    // `compound` UI (same as position/size), with literalOnly suppressing the per-field
    // token affordance.
    expect(fields.map((f) => f.kind)).toEqual(["binding", "int", "int", "list", "compound"]);
    // Grid STRUCTURE is stamped at load — it cannot bind — so all four structural attrs are
    // literalOnly; only dataCollection (grammar, resolved at stamp time) is not.
    const byName = new Map(fields.map((f) => [f.name, f]));
    expect(byName.get("dataCollection")?.literalOnly).toBeUndefined();
    expect(byName.get("rows")?.literalOnly).toBe(true);
    expect(byName.get("columns")?.literalOnly).toBe(true);
    expect(byName.get("gutter")?.literalOnly).toBe(true);
    expect(byName.get("cellSize")?.literalOnly).toBe(true);
  });

  it("never exposes position/size on a GridLayout (it's a non-visual control)", () => {
    const names = fieldsForTag("GridLayout").map((f) => f.name);
    expect(names).not.toContain("position");
    expect(names).not.toContain("size");
  });

  it("suppresses position/size for a child whose parent is a GridLayout", () => {
    // The grid owns its child's geometry (design req 4), so a grid child's panel
    // shows no position/size rows. Other fields (text, colors, …) remain.
    const panelUnderGrid = fieldsForTag("Panel", "GridLayout").map((f) => f.name);
    expect(panelUnderGrid).not.toContain("position");
    expect(panelUnderGrid).not.toContain("size");
    expect(panelUnderGrid).toContain("texture");

    const textUnderGrid = fieldsForTag("Text", "GridLayout").map((f) => f.name);
    expect(textUnderGrid).not.toContain("position");
    expect(textUnderGrid).not.toContain("size");
    expect(textUnderGrid).toContain("text");
  });

  it("keeps position/size for a child under a non-grid parent", () => {
    const panelUnderView = fieldsForTag("Panel", "View").map((f) => f.name);
    expect(panelUnderView).toContain("position");
    expect(panelUnderView).toContain("size");
  });

  it("gives Component a `data` binding field (not a bare-key)", () => {
    // `data` seats the mounted child's root; its stored form is a whole-value grammar
    // token (kind `binding`), never a bare key the strict resolver rejects.
    const data = fieldsForTag("Component").find((f) => f.name === "data");
    expect(data?.kind).toBe("binding");
    expect(data?.group).toBeUndefined();
  });
});

describe("interaction fields (B1)", () => {
  const HANDLERS = [
    "onMouseClicked",
    "onMouseEntered",
    "onMouseExited",
    "onMouseMoved",
    "onKeyPressed",
    "onFocus",
    "onBlur",
    "onCapture",
    "onRelease",
    "onDismiss",
  ];

  for (const tag of ["Panel", "Text", "Component", "Glyph"] as const) {
    it(`exposes the 10 handlers + modal + tooltip + tooltipData on ${tag}, all grouped Interaction`, () => {
      const fields = fieldsForTag(tag);
      const byName = new Map(fields.map((f) => [f.name, f]));

      // Every handler is a literal-only `handler` kind (no {token} affordance).
      for (const h of HANDLERS) {
        expect(byName.get(h)?.kind).toBe("handler");
        expect(byName.get(h)?.group).toBe(INTERACTION_GROUP);
      }
      // modal is a plain boolean flagged literalOnly so the panel drops its {token}
      // affordance (the engine reads it pre-binding — a token there is a lint, #504).
      expect(byName.get("modal")?.kind).toBe("boolean");
      expect(byName.get("modal")?.group).toBe(INTERACTION_GROUP);
      expect(byName.get("modal")?.literalOnly).toBe(true);
      // tooltip is a component ref (a `.xml` basename via the picker).
      expect(byName.get("tooltip")?.kind).toBe("componentRef");
      expect(byName.get("tooltip")?.group).toBe(INTERACTION_GROUP);
      // tooltipData is a whole-value binding (same as data=).
      expect(byName.get("tooltipData")?.kind).toBe("binding");
      expect(byName.get("tooltipData")?.group).toBe(INTERACTION_GROUP);
    });
  }

  it("View exposes onKeyPressed only (no mouse handlers, no tooltip)", () => {
    const names = fieldsForTag("View")
      .filter((f) => f.group === INTERACTION_GROUP)
      .map((f) => f.name);
    expect(names).toEqual(["onKeyPressed"]);
  });

  it("does NOT add interaction fields to GridLayout", () => {
    const grouped = fieldsForTag("GridLayout").filter((f) => f.group === INTERACTION_GROUP);
    expect(grouped).toEqual([]);
  });

  it("the default (ungrouped) fields carry no group tag", () => {
    // Grouping is opt-in; the well-known geometry/color/etc. fields stay ungrouped so
    // they render inline exactly as before.
    const position = fieldsForTag("Panel").find((f) => f.name === "position");
    expect(position?.group).toBeUndefined();
  });
});

describe("normalizeBinding", () => {
  it("view-scopes a bare key", () => {
    expect(normalizeBinding("creatures")).toBe("{$.creatures}");
    expect(normalizeBinding("creature.name")).toBe("{$.creature.name}");
  });

  it("wraps an explicit $. / $name. prefix verbatim", () => {
    expect(normalizeBinding("$.creatures")).toBe("{$.creatures}");
    expect(normalizeBinding("$app.theme")).toBe("{$app.theme}");
  });

  it("stores a hand-typed whole token verbatim (incl. whole-object forms)", () => {
    expect(normalizeBinding("{$.creature}")).toBe("{$.creature}");
    expect(normalizeBinding("{$.}")).toBe("{$.}");
    expect(normalizeBinding("{.}")).toBe("{.}");
    expect(normalizeBinding("{sprite}")).toBe("{sprite}");
    expect(normalizeBinding("{$app.theme}")).toBe("{$app.theme}");
  });

  it("maps the bare grid-item whole-object shorthand `.` to {.}", () => {
    expect(normalizeBinding(".")).toBe("{.}");
  });

  it("trims surrounding whitespace before normalizing", () => {
    expect(normalizeBinding("  creatures  ")).toBe("{$.creatures}");
    expect(normalizeBinding("  {$.creature}  ")).toBe("{$.creature}");
  });

  it("keeps an empty value empty (clearing removes the attr)", () => {
    expect(normalizeBinding("")).toBe("");
    expect(normalizeBinding("   ")).toBe("");
  });

  it("produces a form the resolver + scaffold both accept for a bare key", () => {
    // {$.key} is a single-segment view path — resolveWholeTokenValue walks it and
    // tokenTarget seats it at the root. This is the round-trip contract with A1/A1s.
    const stored = normalizeBinding("creatures");
    const ref = parseScopeRef(stored.slice(1, -1));
    expect(ref).toEqual({ frame: "view", path: ["creatures"] });
  });
});

describe("nodeHasId — id rows hidden for GridLayout and View", () => {
  it("child structural/visual tags have an id", () => {
    for (const tag of ["Panel", "Text", "Component"] as const) {
      expect(nodeHasId(tag)).toBe(true);
    }
  });

  it("GridLayout has NO id (non-visual control element, not Lua-addressable)", () => {
    expect(nodeHasId("GridLayout")).toBe(false);
  });

  it("the root View has NO id rows (no editable properties at all)", () => {
    // The View is the component itself; its id is auto-set on create and not edited
    // in the panel. computedId still reads the attr to prefix descendants.
    expect(nodeHasId("View")).toBe(false);
  });

  it("GridLayout has NO id (non-visual control, not Lua-addressable)", () => {
    // Design req 2 — a GridLayout has no id and cannot be referenced by Lua. Keeping
    // it id-less also keeps the missing-id TriangleAlert from firing on it.
    expect(nodeHasId("GridLayout")).toBe(false);
  });
});

describe("freeformAttrs", () => {
  it("a stray id on a GridLayout surfaces as freeform, not special", () => {
    // GridLayout has no id row, so `id` is not special for it — a stray authored `id`
    // should appear as an editable freeform row rather than vanish silently.
    const n = node("GridLayout", { rows: "1", columns: "1", id: "oops" });
    expect(freeformAttrs(n)).toEqual(["id"]);
  });

  it("returns Component attrs that are neither schema nor special", () => {
    const n = node("Component", {
      id: "slot",
      src: "bag_slot",
      position: "0,0,0,0",
      label: "Potions", // override
      count: "{n}", // override
    });
    expect(freeformAttrs(n)).toEqual(["label", "count"]);
  });

  it("returns unrecognized attrs on a Panel as freeform", () => {
    const n = node("Panel", { id: "p", position: "0,0,0,0", customThing: "x" });
    expect(freeformAttrs(n)).toEqual(["customThing"]);
  });

  it("preserves authored order", () => {
    const n = node("Component", { src: "x", zebra: "1", alpha: "2" });
    expect(freeformAttrs(n)).toEqual(["zebra", "alpha"]);
  });

  it("does not surface the View's id or controller as freeform (managed elsewhere)", () => {
    // The View's structural attrs must be preserved on the node — not leaked into
    // the freeform 'other properties' rows.
    const n = node("View", { id: "view", controller: "bag_controller.lua" });
    expect(freeformAttrs(n)).toEqual([]);
  });

  it("does not surface the View's scopeName as freeform (it's a schema field now)", () => {
    // scopeName is a real schema field on the View, so it must render as a typed
    // field — not fall through to the freeform 'other properties' rows.
    const n = node("View", { id: "view", scopeName: "bag" });
    expect(freeformAttrs(n)).toEqual([]);
  });

  it("does not surface a Component's data as freeform (now a schema binding field)", () => {
    const n = node("Component", { id: "btn", src: "gui.button", data: "{$.buttonData}" });
    expect(freeformAttrs(n)).toEqual([]);
  });

  it("does not surface interaction attrs as freeform (they are schema fields)", () => {
    // Handlers / modal / tooltip / tooltipData are first-class fields now, so an
    // authored one must render as its typed field, never as a freeform override row.
    const n = node("Panel", {
      id: "p",
      onMouseClicked: "handleClick",
      modal: "true",
      tooltip: "gui.kittypacks-tooltip.xml",
      tooltipData: "{$.creature}",
      customThing: "x",
    });
    expect(freeformAttrs(n)).toEqual(["customThing"]);
  });
});

describe("srcBasename", () => {
  it("returns the bare basename when already clean", () => {
    expect(srcBasename("bag_slot")).toBe("bag_slot");
  });

  it("strips a path and .xml extension defensively", () => {
    expect(srcBasename("widgets/bag_slot.xml")).toBe("bag_slot");
  });

  it("returns empty for undefined/empty", () => {
    expect(srcBasename(undefined)).toBe("");
    expect(srcBasename("")).toBe("");
  });
});

describe("withAttr", () => {
  it("sets a value, preserving order", () => {
    expect(withAttr({ a: "1", b: "2" }, "b", "9")).toEqual({ a: "1", b: "9" });
  });

  it("appends a new key", () => {
    expect(withAttr({ a: "1" }, "c", "3")).toEqual({ a: "1", c: "3" });
  });

  it("removes the attr when value is empty", () => {
    expect(withAttr({ a: "1", b: "2" }, "b", "")).toEqual({ a: "1" });
  });

  it("does not mutate the input", () => {
    const input = { a: "1" };
    withAttr(input, "a", "2");
    expect(input).toEqual({ a: "1" });
  });
});

describe("renameAttr", () => {
  it("renames a key in place, preserving order and value", () => {
    expect(renameAttr({ a: "1", b: "2", c: "3" }, "b", "bee")).toEqual({
      a: "1",
      bee: "2",
      c: "3",
    });
  });

  it("is a no-op on a blank new name", () => {
    expect(renameAttr({ a: "1" }, "a", "")).toEqual({ a: "1" });
  });

  it("is a no-op when the new name collides with a different key", () => {
    expect(renameAttr({ a: "1", b: "2" }, "a", "b")).toEqual({ a: "1", b: "2" });
  });

  it("is a no-op when renaming to the same name", () => {
    expect(renameAttr({ a: "1" }, "a", "a")).toEqual({ a: "1" });
  });
});

describe("removeAttr", () => {
  it("removes the named attr", () => {
    expect(removeAttr({ a: "1", b: "2" }, "a")).toEqual({ b: "2" });
  });
});

describe("interactionHandlerFields", () => {
  it("offers the ten interaction handlers on hit-testable widgets", () => {
    const names = interactionHandlerFields("Panel").map((f) => f.name);
    expect(names).toEqual([
      "onMouseClicked",
      "onMouseEntered",
      "onMouseExited",
      "onMouseMoved",
      "onKeyPressed",
      "onFocus",
      "onBlur",
      "onCapture",
      "onRelease",
      "onDismiss",
    ]);
    // Text, Component and Glyph carry the same interaction handler set.
    expect(interactionHandlerFields("Text").map((f) => f.name)).toEqual(names);
    expect(interactionHandlerFields("Component").map((f) => f.name)).toEqual(names);
    expect(interactionHandlerFields("Glyph").map((f) => f.name)).toEqual(names);
  });

  it("offers only onKeyPressed on the root View", () => {
    expect(interactionHandlerFields("View").map((f) => f.name)).toEqual(["onKeyPressed"]);
  });

  it("returns every field tagged as a grouped handler kind", () => {
    for (const field of interactionHandlerFields("Panel")) {
      expect(field.kind).toBe("handler");
      expect(field.group).toBe(INTERACTION_GROUP);
    }
  });

  it("offers nothing for tags with no interaction handlers", () => {
    // GridLayout is a non-visual control element — no interaction handlers.
    expect(interactionHandlerFields("GridLayout")).toEqual([]);
  });
});

describe("focus and navigation fields (XGUI v2 step 3)", () => {
  const NAV = [
    "focusable",
    "defaultFocus",
    "enabled",
    "navUp",
    "navDown",
    "navLeft",
    "navRight",
    "wrap",
    "tabStrip",
    "returnFocusTo",
    "confirmLabel",
  ];
  const ELEMENT_ONLY = ["selected", "hideWithMouse"];

  for (const tag of ["Panel", "Text", "Glyph"] as const) {
    it(`${tag} exposes every focus attribute under the focus group`, () => {
      const byName = new Map(fieldsForTag(tag).map((f) => [f.name, f]));
      for (const name of [...NAV, ...ELEMENT_ONLY]) {
        expect(byName.get(name)?.group, name).toBe(FOCUS_GROUP);
      }
    });
  }

  it("a <Component> tag takes the navigation fields but not the element-only ones", () => {
    // GUILoader's <Component> branch reads enabled, defaultFocus, focusable,
    // confirmLabel and ReadNavAttributes; selected/hideWithMouse are XWidget-only.
    const names = new Set(fieldsForTag("Component").map((f) => f.name));
    for (const name of NAV) expect(names.has(name), name).toBe(true);
    for (const name of ELEMENT_ONLY) expect(names.has(name), name).toBe(false);
  });

  it("marks the as_bool and id attributes literal-only and leaves the bindable ones open", () => {
    const byName = new Map(fieldsForTag("Panel").map((f) => [f.name, f]));
    for (const name of [
      "focusable",
      "tabStrip",
      "hideWithMouse",
      "navUp",
      "navDown",
      "navLeft",
      "navRight",
      "returnFocusTo",
      "wrap",
    ]) {
      expect(byName.get(name)?.literalOnly, name).toBe(true);
    }
    for (const name of ["enabled", "selected", "confirmLabel", "defaultFocus"]) {
      expect(byName.get(name)?.literalOnly, name).toBeUndefined();
    }
  });

  it("offers the navigation wrap modes, plus word wrap's true/false on Text, as a dropdown", () => {
    const panelWrap = fieldsForTag("Panel").find((f) => f.name === "wrap");
    expect(panelWrap?.kind).toBe("enum");
    expect(panelWrap?.options).toEqual(["horizontal", "vertical", "both"]);
    const textWrap = fieldsForTag("Text").find((f) => f.name === "wrap");
    expect(textWrap?.options).toEqual(["true", "false", "horizontal", "vertical", "both"]);
  });
});

describe("enter field", () => {
  it.each([
    "Panel",
    "Text",
    "Glyph",
    "PromptBar",
    "Stack",
    "List",
    "Empty",
  ] as const)("%s offers pop as a literal choice that can be cleared", (tag) => {
    const enter = fieldsForTag(tag).filter((f) => f.name === "enter");
    expect(enter).toHaveLength(1);
    expect(enter[0].kind).toBe("enum");
    expect(enter[0].options).toEqual(["pop"]);
    expect(enter[0].literalOnly).toBe(true);
    expect(enter[0].required).toBeUndefined();
  });

  it.each(["View", "Component", "GridLayout", "Prompt"] as const)("%s doesn't offer it", (tag) => {
    expect(fieldsForTag(tag).map((f) => f.name)).not.toContain("enter");
  });

  it("clearing it removes the attribute", () => {
    expect(withAttr({ id: "box", enter: "pop" }, "enter", "")).toEqual({ id: "box" });
  });
});

describe("Glyph / PromptBar / Prompt schema", () => {
  it("Glyph offers a binding with the game's binding names", () => {
    const binding = fieldsForTag("Glyph").find((f) => f.name === "binding");
    expect(binding?.kind).toBe("text");
    expect(binding?.options).toContain("UI_SELECT");
    expect(binding?.options).toContain("UI_TAB_LEFT");
    // Bindable: component_prompt.xml binds it as {$.binding}.
    expect(binding?.literalOnly).toBeUndefined();
  });

  it("Glyph doesn't offer texture or text, which the glyph overwrites each update", () => {
    const names = fieldsForTag("Glyph").map((f) => f.name);
    expect(names).not.toContain("texture");
    expect(names).not.toContain("text");
    expect(names).toContain("textAlign");
  });

  it("PromptBar offers its box, look and hideWithMouse", () => {
    const names = fieldsForTag("PromptBar").map((f) => f.name);
    expect(names).toEqual(
      expect.arrayContaining(["position", "size", "backgroundColor", "hideWithMouse"]),
    );
  });

  it("Prompt has literal action and label fields and no id rows", () => {
    const byName = new Map(fieldsForTag("Prompt").map((f) => [f.name, f]));
    expect(byName.get("action")?.literalOnly).toBe(true);
    expect(byName.get("action")?.options).toContain("UI_BACK");
    expect(byName.get("label")?.literalOnly).toBe(true);
    expect(nodeHasId("Prompt")).toBe(false);
    expect(nodeHasId("Glyph")).toBe(true);
    expect(nodeHasId("PromptBar")).toBe(true);
  });

  it("an unschema'd attribute on a Prompt still shows as a freeform row", () => {
    const prompt: GuiNode = {
      nodeId: "n1",
      tag: "Prompt",
      attrs: { action: "UI_BACK", label: "Back", mouseLabel: "Close" },
      children: [],
    };
    expect(freeformAttrs(prompt)).toEqual(["mouseLabel"]);
  });
});
