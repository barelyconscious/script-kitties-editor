/**
 * guiInteraction — the pure, unit-testable derivation of an element's
 * INTERACTION CAPABILITIES (hit-testable / focusable / capture / modal), mirroring
 * the `worlds-cpp` XGUI runtime so the editor's lints and API reference report what
 * the shipped engine will do at runtime.
 *
 * No React, no IO, no schema dependency. It reads RAW `GuiNode.attrs` strings only,
 * so it is independent of the binding/schema layers.
 *
 * ── Ground truth (`worlds-cpp`, branch `gui-step3`, XGUI v2 step 3) ───────────
 * The rules below follow ENGINE SOURCE, not design-doc prose. The focus model is
 * `design/gui/lld_focus_navigation_prompts.md` §3 (L1, L2) in that repo.
 *
 * Handler presence — `XWidget::Handler`/`On*()` (GUILoader.cpp): each reads
 *   `Node.attribute(name).value()` and returns `nullopt` when the string is empty.
 *   So a handler "counts" IFF its attribute value is NON-EMPTY. A missing attribute
 *   and an explicit empty one both don't count. The engine does NOT trim: a
 *   whitespace-only value counts. We mirror `.empty()` exactly.
 *
 * The ten handlers (`FInputHandlers`, XGUI.h):
 *   - mouse: onMouseMoved / onMouseEntered / onMouseExited / onMouseClicked
 *     (`SupportsMouseEvents` is any of these);
 *   - key: onKeyPressed (`SupportsKeyEvents`);
 *   - navigation focus: onFocus (arrived) / onBlur (left);
 *   - click-to-capture: onCapture (picked up) / onRelease (dropped)
 *     (`CanCapture` is either);
 *   - onDismiss: back pressed while this modal is the visible one.
 *
 * Focusable — `Element::WantsFocus()` (XGUI.h, L2): the `focusable` attribute if
 *   present (pugixml `as_bool`, read pre-binding), else having `onMouseClicked`, a
 *   tooltip, or `onFocus`. Modal and onKeyPressed do NOT make an element focusable.
 *   On a `<Component>` tag, `focusable` goes to the component's top-level elements
 *   (`ApplyComponentFocusable`), which this per-node check doesn't see.
 *
 * Modal — `XWidget::Modal()`: `as_bool` of the LITERAL `modal` attribute, read
 *   pre-binding, so a `{token}` never resolves.
 *
 * pugixml `as_bool` (`get_value_bool`) inspects ONLY the first character and is
 *   truthy for `'1' | 't' | 'T' | 'y' | 'Y'`. So `"on"` is falsy, and so is an
 *   empty value.
 *
 * HasTooltip — non-null only when the tooltip element was built, which needs a
 *   NON-EMPTY `tooltip` attribute (`GUILoader::GetPanel`).
 *
 * Hit-test — `FindTopmostElements` (XGUI.cpp): `SupportsMouseEvents() ||
 *   HasTooltip() || IsModal() || WantsFocus() || CanCapture()`. So a tooltip-only or
 *   `focusable="true"` element with no handlers is hit-testable too.
 *
 * @see design/xgui_ta.md — interaction attributes; but the ENGINE files above
 *   are the source of truth when they disagree.
 */

import type { GuiNode } from "./guiNode";

/** The mouse-input handler attributes that feed `SupportsMouseEvents`. */
export const MOUSE_HANDLER_ATTRS = [
  "onMouseMoved",
  "onMouseEntered",
  "onMouseExited",
  "onMouseClicked",
] as const;

/**
 * The key and navigation-focus handler attributes: `onKeyPressed` (key events while
 * focused, or on the root View while nothing handles them), `onFocus`, `onBlur`.
 * Of these only `onFocus` makes an element focusable (see {@link isFocusable}).
 */
export const FOCUS_HANDLER_ATTRS = ["onKeyPressed", "onFocus", "onBlur"] as const;

/** Click-to-capture handlers: picked up / dropped. Either makes the element capturable. */
export const CAPTURE_HANDLER_ATTRS = ["onCapture", "onRelease"] as const;

/** Runs when back is pressed while this modal is the visible one. */
export const DISMISS_HANDLER_ATTR = "onDismiss";

/** Every handler attribute the engine reads, in `FInputHandlers` order. */
export const ALL_HANDLER_ATTRS: readonly string[] = [
  ...MOUSE_HANDLER_ATTRS,
  ...FOCUS_HANDLER_ATTRS,
  ...CAPTURE_HANDLER_ATTRS,
  DISMISS_HANDLER_ATTR,
];

/** The attribute naming a tooltip component ref; non-empty ⟺ the element has a tooltip. */
export const TOOLTIP_ATTR = "tooltip";

/** The literal boolean attribute declaring an element modal (read pre-binding via `as_bool`). */
export const MODAL_ATTR = "modal";

/** The literal boolean override of the implicit focus rule (read pre-binding via `as_bool`). */
export const FOCUSABLE_ATTR = "focusable";

/**
 * The boolean attributes the engine reads with `as_bool` straight off the XML, so a
 * `{token}` never binds in them: `modal`, `focusable`, `defaultFocus`, `tabStrip`,
 * `hideWithMouse`. (`enabled` and `selected` are bindable and compare against
 * "false"/"true" instead.)
 */
export const LITERAL_BOOL_ATTRS = [
  MODAL_ATTR,
  FOCUSABLE_ATTR,
  "defaultFocus",
  "tabStrip",
  "hideWithMouse",
] as const;

/**
 * The attributes naming another element by id, read as plain strings with no
 * binding (`ReadNavAttributes`): the direction overrides and `returnFocusTo`.
 */
export const NAV_ID_ATTRS = ["navUp", "navDown", "navLeft", "navRight", "returnFocusTo"] as const;

/**
 * Mirror the engine's `!HandlerName.empty()` test: an attribute "counts" iff its
 * value is a non-empty string. Whitespace is NOT trimmed.
 */
function hasNonEmptyAttr(node: GuiNode, attr: string): boolean {
  const raw = node.attrs[attr];
  return raw !== undefined && raw !== "";
}

/**
 * pugixml `as_bool`: truthy iff the first character is one of `1 t T y Y`. A missing
 * or empty value is false.
 */
export function pugiAsBool(value: string | undefined): boolean {
  const first = value?.[0];
  return first === "1" || first === "t" || first === "T" || first === "y" || first === "Y";
}

/** `SupportsMouseEvents()` — any mouse handler attribute is non-empty. */
export function supportsMouseEvents(node: GuiNode): boolean {
  return MOUSE_HANDLER_ATTRS.some((attr) => hasNonEmptyAttr(node, attr));
}

/**
 * Whether any key or navigation-focus handler (`onKeyPressed` / `onFocus` /
 * `onBlur`) is non-empty. A wiring signal only: whether focus can land here is
 * {@link isFocusable}.
 */
export function hasFocusHandlers(node: GuiNode): boolean {
  return FOCUS_HANDLER_ATTRS.some((attr) => hasNonEmptyAttr(node, attr));
}

/** `CanCapture()` — `onCapture` or `onRelease` is non-empty. */
export function canCapture(node: GuiNode): boolean {
  return CAPTURE_HANDLER_ATTRS.some((attr) => hasNonEmptyAttr(node, attr));
}

/** `HasTooltip()` — the `tooltip` attribute is non-empty. */
export function hasTooltip(node: GuiNode): boolean {
  return hasNonEmptyAttr(node, TOOLTIP_ATTR);
}

/** `IsModal()` — pugixml `as_bool` of the LITERAL `modal` attribute. */
export function isModal(node: GuiNode): boolean {
  return pugiAsBool(node.attrs[MODAL_ATTR]);
}

/**
 * `WantsFocus()` (L2): an authored `focusable` attribute decides (by `as_bool`, so
 * `focusable=""` is false); otherwise `onMouseClicked`, a tooltip, or `onFocus`
 * makes the element focusable. Modal and `onKeyPressed` don't. Visibility and modal
 * scope also gate focus at runtime; this is the per-element rule only.
 */
export function isFocusable(node: GuiNode): boolean {
  const override = node.attrs[FOCUSABLE_ATTR];
  if (override !== undefined) return pugiAsBool(override);
  return (
    hasNonEmptyAttr(node, "onMouseClicked") || hasTooltip(node) || hasNonEmptyAttr(node, "onFocus")
  );
}

/**
 * `FindTopmostElements`'s hit test: `SupportsMouseEvents() || HasTooltip() ||
 * IsModal() || WantsFocus() || CanCapture()`.
 */
export function isHitTestable(node: GuiNode): boolean {
  return (
    supportsMouseEvents(node) ||
    hasTooltip(node) ||
    isModal(node) ||
    isFocusable(node) ||
    canCapture(node)
  );
}
