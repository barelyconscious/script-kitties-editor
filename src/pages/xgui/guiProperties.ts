/**
 * guiProperties — the pure, unit-testable core behind the structure column's
 * PROPERTIES slice (F9b): the computed hierarchical-id derivation, the
 * four-field ↔ comma-string transform for `position`/`size`, literal-vs-token
 * detection, and the per-tag field schema the panel renders. No React, no IO —
 * the {@link PropertiesPanel} reads and dispatches off these.
 *
 * WHY a pure module: the panel's tricky bits are all data transforms — deriving
 * `view.stats.statText` from the parent chain, splitting `relX,relY,absX,absY`
 * into four editable fields and re-joining verbatim, and knowing which props an
 * element exposes. Keeping them here lets each be unit-tested without mounting a
 * component, mirroring `guiTreeEdit.ts`.
 *
 * @see design/xgui_ta.md — "Structure column" (Properties slice), "Data binding"
 *   (per-field tokens, literal-vs-binding), "Colors and the palette".
 */

import { isWholeToken } from "../../lib/guiBinding";
import { ANCHOR_NAMES } from "../../lib/guiDim";
import { BINDING_NAMES } from "../../lib/guiGlyph";
import type { GuiNode, GuiTag } from "../../lib/guiNode";

// ---------------------------------------------------------------------------
// Computed hierarchical id
// ---------------------------------------------------------------------------

/**
 * Derive the READ-ONLY computed hierarchical id for the node at the end of
 * `path` (root → … → target, as {@link nodePath} returns). The design's
 * reference path (`view.stats.statText`) is the dot-joined chain of authored
 * `id` attrs from the root down to the node.
 *
 * Rules:
 *  - Each ancestor (and the node itself) contributes its authored `id` attr,
 *    trimmed. The root `<View>` typically authors `id="view"`, so the chain
 *    reads `view.stats.statText`.
 *  - A node with NO `id` (or a blank one) contributes nothing — it is skipped,
 *    so an unnamed wrapper Panel doesn't inject an empty `..` segment. This
 *    matches the runtime, where only id'd elements are addressable.
 *  - An empty path (or one where no node has an id) yields `""` — the panel
 *    shows a "—" placeholder for an as-yet-unnamed element.
 */
export function computedId(path: readonly GuiNode[]): string {
  const segments: string[] = [];
  for (const node of path) {
    const id = node.attrs.id?.trim();
    if (id) segments.push(id);
  }
  return segments.join(".");
}

// ---------------------------------------------------------------------------
// Four-field ↔ comma-string transform (position / size)
// ---------------------------------------------------------------------------

/** The four labeled fields a `position`/`size` value splits into, in order. */
export type CompoundFields = {
  /** relX — scale-x: a fraction of the parent width (or a `{token}`). */
  scaleX: string;
  /** relY — scale-y: a fraction of the parent height (or a `{token}`). */
  scaleY: string;
  /** absX — offset-x: a pixel offset (or a `{token}`). */
  offsetX: string;
  /** absY — offset-y: a pixel offset (or a `{token}`). */
  offsetY: string;
};

/** The display label for each compound field, in serialized order. */
export const COMPOUND_FIELD_LABELS: ReadonlyArray<{ key: keyof CompoundFields; label: string }> = [
  { key: "scaleX", label: "Relative X" },
  { key: "scaleY", label: "Relative Y" },
  { key: "offsetX", label: "Absolute X" },
  { key: "offsetY", label: "Absolute Y" },
];

/**
 * Split a raw `relX,relY,absX,absY` string into its four editable fields,
 * VERBATIM — each field keeps exactly what was authored (a literal `0.5` or a
 * `{healthRatio}` token), so the panel round-trips bindings untouched. Missing
 * fields (a short or empty value) become empty strings rather than throwing, so
 * a half-authored value still edits.
 */
export function parseCompound(raw: string | undefined): CompoundFields {
  const parts = (raw ?? "").split(",");
  return {
    scaleX: (parts[0] ?? "").trim(),
    scaleY: (parts[1] ?? "").trim(),
    offsetX: (parts[2] ?? "").trim(),
    offsetY: (parts[3] ?? "").trim(),
  };
}

/**
 * Re-join the four fields into the serialized `relX,relY,absX,absY` comma form
 * the attrs store (and the XML) keep. A blank field serializes as `0` so the
 * value always has four well-formed segments — the geometry parser and the
 * runtime both expect four — while a `{token}` field is written through
 * verbatim so the binding survives the round-trip.
 */
export function formatCompound(fields: CompoundFields): string {
  const norm = (v: string) => {
    const t = v.trim();
    return t === "" ? "0" : t;
  };
  return [
    norm(fields.scaleX),
    norm(fields.scaleY),
    norm(fields.offsetX),
    norm(fields.offsetY),
  ].join(",");
}

/**
 * Decide what a LIVE (per-keystroke) edit of one compound field should write to
 * the store — or `null` to DEFER the write (task 521).
 *
 * `current` is the fields as they stand in the store; `key`/`text` is the field
 * the user is editing and its raw in-progress text. A NON-EMPTY edit re-joins
 * through {@link formatCompound} and returns it, so the preview keeps updating as
 * the user types. An EMPTIED field returns `null` — the caller leaves the store
 * untouched so {@link formatCompound}'s blank→0 rule does NOT fire mid-edit and
 * snap a `0` back into the cell. The blur boundary flushes the empty field
 * through `formatCompound` (coercing to a well-formed `0`) at that point.
 *
 * The blank→0 rule itself is unchanged — it is deferred from every-keystroke to
 * the serialize boundary (blur), not removed: the runtime still needs four
 * well-formed segments.
 */
export function compoundLiveWrite(
  current: CompoundFields,
  key: keyof CompoundFields,
  text: string,
): string | null {
  if (text.trim() === "") return null;
  return formatCompound({ ...current, [key]: text });
}

/**
 * Whether a single field value is a `{token}` binding (the whole field is a
 * brace-wrapped token) versus a literal number. The panel styles a bound field
 * distinctly. Delegates to the render-time {@link isWholeToken} so the editor's
 * "is this bound" test is the SAME predicate the preview resolves against —
 * there is one definition of "bound".
 */
export function isBoundField(value: string): boolean {
  return isWholeToken(value);
}

/**
 * Whether a node of `tag` shows id rows in the Properties panel — i.e. whether the
 * panel should render the computed read-only id + the editable local id.
 *
 * `<Panel>`/`<Text>`/`<Component>` do. `<GridLayout>` does NOT: it is a non-visual
 * control element with no `id` and cannot be referenced by Lua (the design's req 2) —
 * keeping it id-less also keeps the missing-id TriangleAlert from firing on it in the
 * tree. The root `<View>` does NOT either: it is the component itself, its `id` is
 * auto-set on create, and the panel shows it no editable properties at all (its
 * `controller` is wired via the Controller tab). Each still carries its `id` on the
 * node where it has one — it's just not edited here, and {@link computedId} still
 * reads it to prefix descendants.
 */
export function nodeHasId(tag: GuiTag): boolean {
  // A <Prompt> has no id of its own either: the loader names the panel it builds
  // after the prompt's `action` (GUILoader::GetPromptBar).
  return tag !== "View" && tag !== "GridLayout" && tag !== "Prompt";
}

// ---------------------------------------------------------------------------
// Per-tag field schema
// ---------------------------------------------------------------------------

/** How the Properties panel should render a given attribute. */
export type FieldKind =
  /** A plain text/number input that also accepts a `{token}`. */
  | "text"
  /**
   * A whole-value BINDING expression (`data`/`dataCollection`/`tooltipData`). The
   * field shows/edits the grammar token VERBATIM (`{$.creatures}`) so it is WYSIWYG
   * with the XML. {@link normalizeBinding} is a convenience on commit: a bare key or
   * `$.`-prefixed path the author types (`creatures` / `$.creatures`) is wrapped into
   * the whole-value token form — the only form the strict resolver + scaffold accept
   * (a bare key resolves to nothing) — while a full hand-typed token is kept exactly.
   * Committed on BLUR/Enter, not per keystroke: every prefix of a token is a throwaway
   * that would otherwise spam the additive scaffold with a model entry per character.
   */
  | "binding"
  /** A `position`/`size` value rendered as four labeled inputs. */
  | "compound"
  /** A color value: palette swatch picker + custom code + `{token}`. */
  | "color"
  /** A sprite name chosen via the sprite selector (also accepts a `{token}`). */
  | "sprite"
  /** A boolean-ish value (true/false) that also accepts a `{token}`. */
  | "boolean"
  /**
   * An interaction HANDLER name (`onMouseClicked`, `onFocus`, …): a LITERAL-only
   * string naming a controller function — NO `{token}` affordance (binding a handler
   * would change WHICH function fires, not how the element looks; a `{}` here is a
   * lint, not a binding). Rendered as a dropdown of the open component's controller
   * function names ({@link import("./controllerScript").exportedFunctionNames}) that
   * still allows free typing (hot reload may add the function later), with a
   * soft-warning state for an unknown name (#504).
   */
  | "handler"
  /**
   * A COMPONENT reference (the `tooltip` attr): a component chosen via the shared
   * {@link import("./ComponentPicker").ComponentPicker}. Literal-only (structural).
   * The stored value is the canonical `.xml`-suffixed ref the engine resolves on
   * (`tooltip="gui.kittypacks-tooltip.xml"`), exactly what the picker emits (#504).
   */
  | "componentRef"
  /**
   * One of a fixed set of values ({@link PropertyField.options}), as a dropdown. The
   * game fails a screen's load on any other value, so a dropdown rather than free text.
   * A "default" choice removes the attribute unless {@link PropertyField.required}.
   */
  | "enum"
  /** A whole number (a `{token}` too unless `literalOnly`). */
  | "int"
  /**
   * Comma-separated numbers (`minSize`, `padding`, `pivot`, `gutter`), one input per
   * {@link PropertyField.parts} label. Whole numbers unless `decimal`.
   */
  | "list";

/** One field in the per-tag schema. */
export type PropertyField = {
  /** The attribute name written into `attrs`. */
  name: string;
  /** Human label shown beside the input. */
  label: string;
  /** How to render the field. */
  kind: FieldKind;
  /**
   * Optional grouping key. Fields with no `group` (the default) render inline as
   * before; fields sharing a `group` render together under a collapsible section
   * (e.g. {@link INTERACTION_GROUP}). The group HEADER/collapse UI is the panel's
   * concern (#504) — the schema only tags the membership.
   */
  group?: string;
  /**
   * When set, the field NEVER offers a `{token}` affordance — it is a plain
   * literal. Used for `modal`: the engine reads it via `as_bool` PRE-binding, so a
   * `{token}` there is a lint, not a binding (#504). A generic flag rather than
   * name-matching, so any future literal-only boolean opts in the same way.
   */
  literalOnly?: boolean;
  /**
   * The values an `enum` field offers (in order), or suggestions a `text` field offers
   * through a dropdown that still allows free typing (a glyph's binding, which may be a
   * `{token}`).
   */
  options?: readonly string[];
  /** An `enum` field with no "default" choice: the attribute is always written. */
  required?: boolean;
  /** A `list` field's part labels, one per comma-separated value. */
  parts?: readonly string[];
  /** A `list` field of decimals rather than whole numbers (`pivot`). */
  decimal?: boolean;
};

/**
 * The group key for the mouse/keyboard/tooltip interaction fields. The panel renders
 * these under a collapsible "Interaction" section (#504); the schema just tags them.
 */
export const INTERACTION_GROUP = "Interaction";

/**
 * The group key for the focus and navigation fields the game's focus manager reads
 * (XGUI v2 step 3, `design/gui/lld_focus_navigation_prompts.md` in `worlds-cpp`).
 */
export const FOCUS_GROUP = "Focus & navigation";

/**
 * The shared interaction-attribute schema appended to `<Panel>`, `<Text>`, and
 * `<Component>` (the hit-testable widgets). Mirrors the engine's parsed interaction
 * surface (worlds-cpp@xgui `GUILoader.cpp`/`XGUI.cpp`; ground truth
 * `gui.kittypacks.xml`):
 *
 *  - the ten input HANDLERS — literal-only controller-function names (a `{token}`
 *    in one is a lint, not a binding). `onFocus`/`onBlur` are navigation focus
 *    arriving and leaving; `onCapture`/`onRelease` are click-to-capture (pick up,
 *    drop); `onDismiss` runs when back is pressed while this modal is the visible one;
 *  - `modal` — a plain boolean hit policy. The engine reads it via `as_bool`
 *    PRE-binding, so a `{token}` here never resolves (a lint); the panel drops the
 *    token affordance for it in #504. Kept `boolean` at the schema layer.
 *  - `tooltip` — a `<Component>` basename (a `.xml` ref), chosen via the picker;
 *  - `tooltipData` — the whole-value BINDING seeding the tooltip's model
 *    (`tooltipData="{$.creature}"`), same value-boundary semantics as `data=`.
 */
const INTERACTION_FIELDS: readonly PropertyField[] = [
  { name: "onMouseClicked", label: "onMouseClicked", kind: "handler", group: INTERACTION_GROUP },
  { name: "onMouseEntered", label: "onMouseEntered", kind: "handler", group: INTERACTION_GROUP },
  { name: "onMouseExited", label: "onMouseExited", kind: "handler", group: INTERACTION_GROUP },
  { name: "onMouseMoved", label: "onMouseMoved", kind: "handler", group: INTERACTION_GROUP },
  { name: "onKeyPressed", label: "onKeyPressed", kind: "handler", group: INTERACTION_GROUP },
  { name: "onFocus", label: "onFocus", kind: "handler", group: INTERACTION_GROUP },
  { name: "onBlur", label: "onBlur", kind: "handler", group: INTERACTION_GROUP },
  { name: "onCapture", label: "onCapture", kind: "handler", group: INTERACTION_GROUP },
  { name: "onRelease", label: "onRelease", kind: "handler", group: INTERACTION_GROUP },
  { name: "onDismiss", label: "onDismiss", kind: "handler", group: INTERACTION_GROUP },
  { name: "modal", label: "modal", kind: "boolean", group: INTERACTION_GROUP, literalOnly: true },
  { name: "tooltip", label: "tooltip", kind: "componentRef", group: INTERACTION_GROUP },
  { name: "tooltipData", label: "tooltipData", kind: "binding", group: INTERACTION_GROUP },
];

/** The navigation `wrap` modes (`ReadNavAttributes` in `GUILoader.cpp`). */
const NAV_WRAP_OPTIONS = ["horizontal", "vertical", "both"] as const;

/**
 * The navigation overrides and focus settings both plain elements and `<Component>`
 * tags take (`ReadNavAttributes`, and the `<Component>` branch of
 * `GUILoader::AddChildElement`). All literal except `defaultFocus`, `enabled`
 * and `confirmLabel`, which bind:
 *
 *  - `focusable` — overrides the implicit rule (focusable when it has onMouseClicked,
 *    a tooltip or onFocus). Read with as_bool, pre-binding. On a `<Component>` it goes
 *    to the component's top-level elements.
 *  - `defaultFocus` — where focus starts when the screen or a modal opens; on a
 *    container or `<Component>` it marks every focusable element inside. Bindable
 *    since step 4a (a List template's `defaultFocus="{$selected}"`).
 *  - `enabled` — bindable; a disabled element stays focusable (so its tooltip can say
 *    why) but confirm and click do nothing.
 *  - `navUp`/`navDown`/`navLeft`/`navRight` — the id a direction goes to from here,
 *    resolved within the same component first, then the screen.
 *  - `wrap` — `horizontal`/`vertical`/`both`: edge moves wrap within this container.
 *  - `tabStrip` — this container's children are the screen's tabs (LB/RB, Q/E).
 *  - `returnFocusTo` — the id focus goes to when a modal this element opened closes
 *    and its list cell no longer shows the same item (a deleted row).
 *  - `confirmLabel` — bindable; what the prompt bar's Select prompt says while this
 *    element (or a descendant) has focus. An empty value hides that prompt.
 */
const NAV_FIELDS: readonly PropertyField[] = [
  { name: "focusable", label: "focusable", kind: "boolean", group: FOCUS_GROUP, literalOnly: true },
  { name: "defaultFocus", label: "defaultFocus", kind: "boolean", group: FOCUS_GROUP },
  { name: "enabled", label: "enabled", kind: "boolean", group: FOCUS_GROUP },
  { name: "navUp", label: "navUp", kind: "text", group: FOCUS_GROUP, literalOnly: true },
  { name: "navDown", label: "navDown", kind: "text", group: FOCUS_GROUP, literalOnly: true },
  { name: "navLeft", label: "navLeft", kind: "text", group: FOCUS_GROUP, literalOnly: true },
  { name: "navRight", label: "navRight", kind: "text", group: FOCUS_GROUP, literalOnly: true },
  {
    name: "wrap",
    label: "wrap",
    kind: "enum",
    group: FOCUS_GROUP,
    literalOnly: true,
    options: NAV_WRAP_OPTIONS,
  },
  { name: "tabStrip", label: "tabStrip", kind: "boolean", group: FOCUS_GROUP, literalOnly: true },
  {
    name: "returnFocusTo",
    label: "returnFocusTo",
    kind: "text",
    group: FOCUS_GROUP,
    literalOnly: true,
  },
  { name: "confirmLabel", label: "confirmLabel", kind: "text", group: FOCUS_GROUP },
];

/**
 * The focus fields only plain elements take (`XWidget::GetElement`); a `<Component>`
 * tag doesn't read these:
 *
 *  - `selected` — bindable; marks the current tab of a `tabStrip`.
 *  - `hideWithMouse` — hidden while the mouse is the device in use (the prompt bar).
 */
const ELEMENT_FOCUS_FIELDS: readonly PropertyField[] = [
  ...NAV_FIELDS,
  { name: "selected", label: "selected", kind: "boolean", group: FOCUS_GROUP },
  {
    name: "hideWithMouse",
    label: "hideWithMouse",
    kind: "boolean",
    group: FOCUS_GROUP,
    literalOnly: true,
  },
];

/**
 * `<Text>`'s focus fields. Its `wrap` is also word wrap (`true`/`false`), so the one
 * attribute carries both meanings; the field offers those alongside the navigation
 * modes, which leave word wrap on. (`overflow` replaces word wrap, and the game refuses
 * `true`/`false` beside it.)
 */
const TEXT_FOCUS_FIELDS: readonly PropertyField[] = ELEMENT_FOCUS_FIELDS.map((f) =>
  f.name === "wrap"
    ? { ...f, label: "wrap (word / nav)", options: ["true", "false", ...NAV_WRAP_OPTIONS] }
    : f,
);

/** The group key for the step 2a placement attributes. */
export const LAYOUT_GROUP = "Layout";

/**
 * The placement attributes (`ParsePlacement`, `lld_viewport_layout.md` §4): static
 * only, so all literal. `margin` replaces `size`, `position`, `anchor` and `pivot`.
 */
const PLACEMENT_FIELDS: readonly PropertyField[] = [
  {
    name: "anchor",
    label: "anchor",
    kind: "enum",
    group: LAYOUT_GROUP,
    literalOnly: true,
    options: ANCHOR_NAMES,
  },
  {
    name: "pivot",
    label: "pivot",
    kind: "list",
    group: LAYOUT_GROUP,
    literalOnly: true,
    parts: ["x", "y"],
    decimal: true,
  },
  {
    name: "margin",
    label: "margin",
    kind: "list",
    group: LAYOUT_GROUP,
    literalOnly: true,
    parts: ["left", "top", "right", "bottom"],
  },
  {
    name: "minSize",
    label: "minSize",
    kind: "list",
    group: LAYOUT_GROUP,
    literalOnly: true,
    parts: ["w", "h"],
  },
  {
    name: "maxSize",
    label: "maxSize",
    kind: "list",
    group: LAYOUT_GROUP,
    literalOnly: true,
    parts: ["w", "h"],
  },
  {
    name: "padding",
    label: "padding",
    kind: "list",
    group: LAYOUT_GROUP,
    literalOnly: true,
    parts: ["left", "top", "right", "bottom"],
  },
];

/** The text alignments (`CheckElementAttributes`). */
const TEXT_ALIGN_OPTIONS = ["LEFT", "CENTER", "RIGHT"] as const;

/**
 * `enter="pop"`: the element grows from 95% to full size as its screen opens. Taken by
 * every element with a box of its own, so not by `<Component>`, `<GridLayout>`,
 * `<Prompt>` or the root `<View>` (`CheckElementAttributes`). The preview is static and
 * doesn't play it.
 */
const ENTER_FIELD: PropertyField = {
  name: "enter",
  label: "Enter",
  kind: "enum",
  literalOnly: true,
  options: ["pop"],
};

/** The shared look fields of the Panel-built elements. */
const BOX_LOOK_FIELDS: readonly PropertyField[] = [
  { name: "backgroundColor", label: "Background Color", kind: "color" },
  { name: "borderColor", label: "Border Color", kind: "color" },
  { name: "borderSize", label: "Border Size", kind: "int" },
  { name: "visible", label: "Visible", kind: "boolean" },
  { name: "layer", label: "Layer", kind: "int", literalOnly: true },
  ENTER_FIELD,
];

/**
 * A `<Stack>`'s own attributes (`CheckStackAttributes`): static only. Its `wrap`
 * flows children onto new lines, so it takes `true`/`false` and no navigation modes.
 */
const STACK_FIELDS: readonly PropertyField[] = [
  {
    name: "direction",
    label: "direction",
    kind: "enum",
    literalOnly: true,
    options: ["vertical", "horizontal"],
  },
  { name: "spacing", label: "spacing", kind: "int", literalOnly: true },
  {
    name: "align",
    label: "align",
    kind: "enum",
    literalOnly: true,
    options: ["start", "center", "end", "stretch"],
  },
  { name: "wrap", label: "wrap", kind: "enum", literalOnly: true, options: ["true", "false"] },
];

/** The group key for the step 4a condition attributes. */
export const CONDITION_GROUP = "Conditions";

/**
 * `if` and `reserve` (bindings LLD §6; worlds-cpp `CheckConditionAttributes`): `if`
 * takes one bound condition (`{$.x}` or `{!$.x}`) and the element exists only while
 * it's true; `reserve="true"` keeps a hidden element's place in the Stack (or stack
 * List) it's directly in.
 */
const CONDITION_FIELDS: readonly PropertyField[] = [
  { name: "if", label: "if", kind: "text", group: CONDITION_GROUP },
  {
    name: "reserve",
    label: "reserve",
    kind: "enum",
    group: CONDITION_GROUP,
    literalOnly: true,
    options: ["true", "false"],
  },
];

/**
 * A `<List>`'s own attributes (bindings LLD §5; worlds-cpp `CheckListAttributes`):
 * `items` (or a static or bound `count`), the optional `key` and `selectedKey`, the
 * layout (a stack takes {@link STACK_FIELDS}, a grid `columns`, `cellSize` and
 * `gutter`) and paging (`pageSize`, a bindable `page`).
 */
const LIST_FIELDS: readonly PropertyField[] = [
  { name: "items", label: "items", kind: "binding" },
  { name: "count", label: "count", kind: "text" },
  { name: "key", label: "key", kind: "text" },
  { name: "selectedKey", label: "selectedKey", kind: "text" },
  {
    name: "layout",
    label: "layout",
    kind: "enum",
    literalOnly: true,
    options: ["stack", "grid"],
  },
  { name: "columns", label: "columns", kind: "int", literalOnly: true },
  { name: "cellSize", label: "cellSize", kind: "compound", literalOnly: true },
  { name: "gutter", label: "gutter", kind: "list", literalOnly: true, parts: ["x", "y"] },
  { name: "pageSize", label: "pageSize", kind: "int", literalOnly: true },
  { name: "page", label: "page", kind: "int" },
];

// ---------------------------------------------------------------------------
// Binding normalization (data / dataCollection / tooltipData)
// ---------------------------------------------------------------------------

/**
 * Normalize a user-typed model PATH into the whole-value `{token}` the strict binding
 * grammar accepts — the STORED form for a `binding` field (`data`/`dataCollection`/
 * `tooltipData`). The resolver (`resolveWholeTokenValue`) and scaffold (`tokenTarget`)
 * both reject a bare key, so the panel must never store one:
 *
 *   - `""`            → `""`            (clearing removes the attr)
 *   - `creatures`     → `{$.creatures}` (a bare key defaults to the View/local scope)
 *   - `creature.name` → `{$.creature.name}`
 *   - `$.creatures`   → `{$.creatures}` (an explicit `$.`/`$name.` prefix is wrapped)
 *   - `.`             → `{.}`           (the grid-item whole-object shorthand)
 *   - `{$.x}` / `{.}` / `{$.}` / any hand-typed `{…}` → VERBATIM (the author already
 *     wrote grammar — including the whole-object forms and grid-item/named scopes)
 *
 * Uses the shared token predicate so "is this already a token" is the SAME test the
 * resolver applies.
 */
export function normalizeBinding(input: string): string {
  const t = input.trim();
  if (t === "") return "";
  // A hand-typed whole token (incl. `{$.}` / `{.}` whole-object and `{$name.x}`) →
  // verbatim: the author already wrote grammar.
  if (isWholeToken(t)) return t;
  // The grid-item whole-object shorthand typed unbraced.
  if (t === ".") return "{.}";
  // An explicit scope prefix (`$.foo`, `$app.bar`) is wrapped verbatim; a bare key
  // (`foo`, `foo.bar`) defaults to the View/local scope (`$.foo`).
  if (t.startsWith("$")) return `{${t}}`;
  return `{$.${t}}`;
}

/**
 * The ordered list of well-known property fields a node of the given tag
 * exposes, BEYOND the always-present `id` (which the panel renders specially as
 * the computed read-only id + the editable local id). `src` on `<Component>` is
 * also handled specially (read-only basename + picker), so it is excluded here.
 *
 * These are the design's documented properties per element. Any attribute the
 * node carries that is NOT in this schema is still editable as a freeform
 * override row (see {@link freeformAttrs}) — this list just gives the common
 * ones first-class, labeled, correctly-typed inputs.
 *
 * `parentTag` lets a child suppress fields its parent OWNS. A child of a
 * `<GridLayout>` does not own its own `position`/`size` — the grid lays its
 * repeated child out (the design's req 4) — so those two rows are filtered out
 * for any node whose parent is a GridLayout. (The {@link makeChildNode} factory
 * also omits the default geometry when inserting under a grid, so a grid child
 * carries no `position`/`size` attr to begin with.)
 */
export function fieldsForTag(
  tag: GuiTag,
  parentTag?: GuiTag,
  parentAttrs?: Readonly<Record<string, string>>,
): PropertyField[] {
  const fields = [...fieldsForTagInner(tag), ...(CONDITION_TAGS.has(tag) ? CONDITION_FIELDS : [])];
  if (parentTag === "GridLayout") {
    // The grid places and sizes its cells; the game refuses placement on a template.
    const owned = new Set(["position", "size", "margin", "anchor", "pivot"]);
    return fields.filter((f) => !owned.has(f.name));
  }
  if (parentTag === "Stack") {
    // A Stack places its children: no margin or pivot, and an anchor only names a
    // point across the Stack (`CheckStackChild`).
    const across =
      parentAttrs?.direction === "horizontal"
        ? ["top", "center", "bottom"]
        : ["left", "center", "right"];
    return fields
      .filter((f) => f.name !== "margin" && f.name !== "pivot")
      .map((f) => (f.name === "anchor" ? { ...f, options: across } : f));
  }
  return fields;
}

/** The tags that take `if` and `reserve` (every element `CheckLayoutNode` builds). */
const CONDITION_TAGS = new Set<GuiTag>([
  "Panel",
  "Text",
  "Component",
  "Glyph",
  "PromptBar",
  "Stack",
  "List",
]);

function fieldsForTagInner(tag: GuiTag): PropertyField[] {
  switch (tag) {
    case "View":
      // `scopeName` publishes the View's frame under a name so descendants (and
      // sibling components) can reach it via `{$name.x}` — the engine parses it on
      // the root <View> (worlds-cpp GUILoader.cpp:154). It is a plain literal,
      // stored verbatim, and is the FIRST panel field the View row shows (the B1
      // interaction schema extends this with onKeyPressed later). The View's `id`
      // (auto-set on create) and `controller` (wired via the Controller tab) are
      // still handled elsewhere and stay preserved-only (see specialAttrs).
      // scopeName (a plain literal) is the FIRST field; the View is ALSO a real
      // onKeyPressed target (the engine dispatches unfocused key events to Root —
      // XGUI.cpp:138), so it gains an Interaction group carrying that ONE handler.
      // id (auto-set) and controller (Controller tab) stay handled elsewhere.
      return [
        { name: "scopeName", label: "scopeName", kind: "text" },
        { name: "onKeyPressed", label: "onKeyPressed", kind: "handler", group: INTERACTION_GROUP },
      ];
    case "Panel":
      return [
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        { name: "texture", label: "texture", kind: "sprite" },
        ...BOX_LOOK_FIELDS,
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...ELEMENT_FOCUS_FIELDS,
      ];
    case "List":
      // A Panel-like box that stamps its template per item (step 4a, LLD §5).
      return [
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        ...LIST_FIELDS,
        ...STACK_FIELDS,
        { name: "texture", label: "texture", kind: "sprite" },
        ...BOX_LOOK_FIELDS,
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...ELEMENT_FOCUS_FIELDS.filter((f) => f.name !== "wrap"),
      ];
    case "Empty":
      // A Panel the List shows while it has no items; the List owns its visibility.
      return [
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        { name: "texture", label: "texture", kind: "sprite" },
        ...BOX_LOOK_FIELDS.filter((f) => f.name !== "visible"),
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...ELEMENT_FOCUS_FIELDS,
      ];
    case "Stack":
      // A Panel that places its children one after another (LLD §4, LAY-4). No text
      // and no navigation `wrap` (its `wrap` flows children); see STACK_FIELDS.
      return [
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        ...STACK_FIELDS,
        { name: "texture", label: "texture", kind: "sprite" },
        ...BOX_LOOK_FIELDS,
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...ELEMENT_FOCUS_FIELDS.filter((f) => f.name !== "wrap"),
      ];
    case "Text":
      // `overflow` says what text that doesn't fit does (LAY-6): wrap, grow (needs
      // `auto` in the size's height) or one line with an ellipsis.
      return [
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        { name: "text", label: "text", kind: "text" },
        { name: "color", label: "Text Color", kind: "color" },
        { name: "textAlign", label: "Text Align", kind: "enum", options: TEXT_ALIGN_OPTIONS },
        { name: "fontSize", label: "Font Size", kind: "int" },
        {
          name: "overflow",
          label: "overflow",
          kind: "enum",
          literalOnly: true,
          options: ["wrap", "grow", "ellipsis"],
        },
        { name: "visible", label: "Visible", kind: "boolean" },
        { name: "layer", label: "Layer", kind: "int", literalOnly: true },
        ENTER_FIELD,
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...TEXT_FOCUS_FIELDS,
      ];
    case "Glyph":
      // A Panel the engine fills each update from `binding` (pad art, else a key cap
      // drawn with `color`/`fontSize`), so `texture`/`text` aren't offered: the glyph
      // overwrites them. `size` defaults to 20x20, `fontSize` to 16 (XSmall) and
      // `color` to TextDefault when absent. `textAlign` CENTER/RIGHT makes a wide key
      // cap grow about its centre or leftwards.
      // A bound binding names the glyph at runtime, so it stays free text; a literal
      // one is checked against the game's names (the validator flags anything else).
      return [
        { name: "binding", label: "binding", kind: "text", options: BINDING_NAMES },
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        { name: "color", label: "Cap Color", kind: "color" },
        { name: "fontSize", label: "Font Size", kind: "int" },
        { name: "textAlign", label: "Text Align", kind: "enum", options: TEXT_ALIGN_OPTIONS },
        ...BOX_LOOK_FIELDS,
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...ELEMENT_FOCUS_FIELDS,
      ];
    case "PromptBar":
      // A Panel whose box is where the bar may go: the game lays its prompts out
      // right to left from the box's right edge and shrinks the backing to fit. It
      // spaces its prompts itself, so no padding.
      return [
        { name: "position", label: "position", kind: "compound" },
        { name: "size", label: "size", kind: "compound" },
        ...BOX_LOOK_FIELDS,
        ...PLACEMENT_FIELDS.filter((f) => f.name !== "padding"),
        {
          name: "hideWithMouse",
          label: "hideWithMouse",
          kind: "boolean",
          group: FOCUS_GROUP,
          literalOnly: true,
        },
      ];
    case "Prompt":
      // Static: the loader copies both into the panel it builds. A UI_SELECT prompt
      // shows the focused element's confirmLabel instead of `label` when one is set.
      // `action` is required (a Prompt without one fails the load), so its dropdown
      // has no "default" choice that would remove it.
      return [
        {
          name: "action",
          label: "action",
          kind: "enum",
          literalOnly: true,
          required: true,
          options: BINDING_NAMES,
        },
        { name: "label", label: "label", kind: "text", literalOnly: true },
      ];
    case "Component":
      // `src` and `id` are handled specially by the panel; the rest of the
      // documented <Component> props plus freeform overrides cover the body.
      // `data` seats the mounted child's root model — a whole-value binding (its
      // stored form is the grammar token, NOT a bare key; see `binding`). `layer`
      // is exposed (like Panel/Text) so a Component's z-order among its siblings is
      // editable — a Component renders as a leaf in the parent tree, so the global
      // F5b z-order already applies its layer (task 486).
      // Its position and size are static (`AddChildElement` reads them with ReadDim),
      // unlike a Panel's, so they're literal only.
      return [
        { name: "data", label: "data", kind: "binding" },
        { name: "position", label: "position", kind: "compound", literalOnly: true },
        { name: "size", label: "size", kind: "compound", literalOnly: true },
        { name: "visible", label: "visible", kind: "boolean" },
        { name: "layer", label: "layer", kind: "int", literalOnly: true },
        ...PLACEMENT_FIELDS,
        ...INTERACTION_FIELDS,
        ...NAV_FIELDS,
      ];
    case "GridLayout":
      // A non-visual control element: no id, no position/size of its OWN (the grid
      // fills its parent). `dataCollection` is a whole-value BINDING
      // (`dataCollection="{$.creatures}"`) — the field edits the path and stores the
      // grammar token (a bare key is unresolvable under the strict grammar).
      // rows/columns/gutter/cellSize are `literalOnly` LITERALS: grid structure is
      // stamped once at load, OUTSIDE the runtime binding system, so a `{token}` in any
      // of them can never resolve (it is an ERROR lint). `cellSize` is a full UDim2
      // `"relX,relY,absX,absY"` — the system's ONE dimension grammar, edited through the
      // same four-input `compound` UI as `position`/`size` (literalOnly suppresses the
      // per-field token affordance) — that fixes each cell's size; absent/blank, the engine
      // defaults it to `1,1,0,0` (each cell fills the parent box — it does NOT divide the
      // parent among cells). Only `dataCollection` is grammar (a scope
      // path resolved at stamp time). All of this is layout policy on the one element that
      // IS the layout (design req 5 + design/gridlayout_cell_geometry.md, "Grid structure
      // is LITERAL-ONLY").
      return [
        { name: "dataCollection", label: "dataCollection", kind: "binding" },
        { name: "rows", label: "rows", kind: "int", literalOnly: true },
        { name: "columns", label: "columns", kind: "int", literalOnly: true },
        // Absent, the game's gutter is 5,5 (`CheckGutter`).
        { name: "gutter", label: "gutter", kind: "list", literalOnly: true, parts: ["x", "y"] },
        { name: "cellSize", label: "cellSize", kind: "compound", literalOnly: true },
      ];
    default: {
      const _never: never = tag;
      return _never;
    }
  }
}

/**
 * The interaction HANDLER fields a node of `tag` exposes — the mouse/key/focus
 * handlers grouped under {@link INTERACTION_GROUP} in the per-tag schema. Derived
 * FROM the schema (not a re-listed set of attr names) so the structure tree's
 * "Add handler" menu and the Properties panel never drift: whatever handlers a tag
 * shows in the panel are exactly the ones the menu offers. Only the interaction-group
 * handlers count, so `<GridLayout>` returns an empty list.
 */
export function interactionHandlerFields(tag: GuiTag): PropertyField[] {
  return fieldsForTag(tag).filter((f) => f.kind === "handler" && f.group === INTERACTION_GROUP);
}

/**
 * The attribute names a node of `tag` handles SPECIALLY (rendered outside the
 * schema-driven field list): always `id`; plus `src` on `<Component>`. Used to
 * compute {@link freeformAttrs} — anything not in the schema and not special is
 * a freeform override.
 */
function specialAttrs(tag: GuiTag): Set<string> {
  // `id` is special only for tags that HAVE an id row (475): a tag that shows no id
  // rows (e.g. `<GridLayout>`) should surface a stray `id` attr as a freeform row
  // rather than let it vanish.
  const special = new Set<string>(nodeHasId(tag) ? ["id"] : []);
  if (tag === "Component") {
    special.add("src");
    // NB: `data` is now a first-class schema field (kind `binding`), so it is already
    // excluded from freeform via the known-field set — it no longer needs to be listed
    // special here. The interaction attrs (handlers/modal/tooltip/tooltipData) are
    // schema fields too, so they likewise stay out of the freeform rows automatically.
  }
  if (tag === "View") {
    // The View shows no fields at all, but its structural attrs are managed
    // elsewhere (id auto-set on create; controller via the Controller tab). Mark
    // them special so they are PRESERVED on the node rather than leaking into the
    // freeform "other properties" rows.
    special.add("id");
    special.add("controller");
  }
  return special;
}

/**
 * The freeform override attribute names on a node: attributes it carries that
 * are neither in the well-known schema for its tag nor handled specially. These
 * render as editable name→value rows so a `<Component>`'s arbitrary override
 * props (per the design — "other properties … translate to overrides") and any
 * unrecognized attribute remain editable rather than hidden.
 *
 * Returned in authored order (the `attrs` insertion order) so the panel is
 * stable and matches the XML.
 */
export function freeformAttrs(node: GuiNode): string[] {
  const known = new Set(fieldsForTag(node.tag).map((f) => f.name));
  const special = specialAttrs(node.tag);
  return Object.keys(node.attrs).filter((name) => !known.has(name) && !special.has(name));
}

/**
 * The basename shown read-only for a `<Component>`'s `src` (the attr stores the
 * bare basename already; this just trims any path/extension defensively so the
 * panel shows a clean name even if an authored value carried a folder or `.xml`).
 */
export function srcBasename(src: string | undefined): string {
  if (!src) return "";
  const noPath = src.split("/").pop() ?? src;
  return noPath.replace(/\.xml$/i, "");
}

// ---------------------------------------------------------------------------
// Attr write helpers (immutable, for the panel's dispatch)
// ---------------------------------------------------------------------------

/**
 * Return a NEW attrs map with `name` set to `value`. An empty `value` REMOVES
 * the attribute (so clearing a field doesn't churn the XML with `attr=""`),
 * EXCEPT for attributes that are structurally required to exist — which the
 * panel decides; this helper is the generic "set or clear" primitive. The
 * authored key ORDER is preserved (a re-set keeps its slot; a new key appends).
 */
export function withAttr(
  attrs: Readonly<Record<string, string>>,
  name: string,
  value: string,
): Record<string, string> {
  const next: Record<string, string> = { ...attrs };
  if (value === "") {
    delete next[name];
  } else {
    next[name] = value;
  }
  return next;
}

/**
 * {@link withAttr} for a Properties-panel edit. Setting `margin` also removes `size`,
 * `position`, `anchor` and `pivot`: margin sets the size and position itself, and
 * the game refuses a file that has both (`ParsePlacement`), so choosing margins
 * replaces the placement rather than leaving a file that can't be saved.
 */
export function withEditedAttr(
  attrs: Readonly<Record<string, string>>,
  name: string,
  value: string,
): Record<string, string> {
  const next = withAttr(attrs, name, value);
  if (name === "margin" && value !== "") {
    for (const replaced of ["size", "position", "anchor", "pivot"]) delete next[replaced];
  }
  return next;
}

/**
 * Rename a freeform override key from `oldName` to `newName`, preserving its
 * value and its POSITION in the authored order (so renaming an override row
 * doesn't reshuffle the XML). A blank `newName`, or one that collides with an
 * existing different key, leaves the map unchanged (the panel surfaces the
 * collision; this stays a pure no-op rather than clobbering).
 */
export function renameAttr(
  attrs: Readonly<Record<string, string>>,
  oldName: string,
  newName: string,
): Record<string, string> {
  const trimmed = newName.trim();
  if (trimmed === "" || trimmed === oldName) return { ...attrs };
  if (trimmed in attrs) return { ...attrs }; // collision → no-op
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(attrs)) {
    next[k === oldName ? trimmed : k] = v;
  }
  return next;
}

/** Remove an attribute entirely, returning a new map. */
export function removeAttr(
  attrs: Readonly<Record<string, string>>,
  name: string,
): Record<string, string> {
  const next = { ...attrs };
  delete next[name];
  return next;
}
