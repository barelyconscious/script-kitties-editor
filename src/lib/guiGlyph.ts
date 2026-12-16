/**
 * guiGlyph — what a `<Glyph>` (and each `<Prompt>` of a `<PromptBar>`) shows in the
 * editor preview: the KEYBOARD key cap for its binding.
 *
 * The game picks a glyph per device at runtime (`worlds-cpp` `Glyph.cpp`
 * `FGlyphService::Lookup`): pad art from `Sprites/glyphs/<family>_<button>.png` while a
 * pad is in use, else a runtime-drawn key cap naming the binding's FIRST bound key.
 * The editor has no device, so it previews the keyboard look, which needs no art.
 *
 * Ground truth for the table below (`worlds-cpp`, branch `gui-step3`):
 *  - binding names: `InputMapping.cpp` `BindingNames` (the enum without `B_`, as XML
 *    and Lua name them);
 *  - first keys: `InputMapping::Init`'s `KeyboardBindings`, named as
 *    `SDL_GetScancodeName` prints them, except Escape, which `FGlyphService::KeyCap`
 *    shows as "Esc".
 * The keys are the defaults compiled into the game today; there is no rebinding yet,
 * so if `InputMapping::Init` changes, this table goes stale with it.
 */

/**
 * Every binding name the game knows, in the game's enum order, mapped to the cap
 * text of its first keyboard key. An empty string means no key is bound (the game's
 * glyph is then blank on keys).
 */
export const BINDING_KEY_CAPS: Readonly<Record<string, string>> = {
  MOVE_UP: "W",
  MOVE_DOWN: "S",
  MOVE_LEFT: "A",
  MOVE_RIGHT: "D",
  MOVE_RUN: "Left Shift",
  MOVE_CROUCH: "Left Ctrl",
  INTERACT: "Space",
  CANCEL: "Esc",
  OPEN_MAP: "M",
  OPEN_BAG: "B",
  OPEN_PARTY: "C",
  OPEN_PROFILE: "P",
  OPEN_HELP: "F1",
  LOOK: "K",
  DROP_ITEM: "X",
  UI_UP: "W",
  UI_DOWN: "S",
  UI_LEFT: "A",
  UI_RIGHT: "D",
  UI_SELECT: "Space",
  UI_BACK: "Esc",
  UI_TAB_LEFT: "Q",
  UI_TAB_RIGHT: "E",
  OVERWORLD_REGENERATE_MAP: "R",
  OVERWORLD_PREVIEW_AREA: "Z",
  ABILITYEDITOR_UNSOCKET_BIOGRAM: "R",
  ABILITYEDITOR_SWAP_MUTAGEN: "M",
  ABILITYEDITOR_SWAP_BIOGRAM: "B",
  ABILITYTRAINING_FORGET_ABILITY: "R",
  KENNEL_RELEASE: "X",
  BATTLE_LOOK: "K",
  BATTLE_AUTO_EXPLORE: "G",
  BATTLE_RUN: "R",
  BATTLE_LOG: "L",
  BATTLE_HELP: "",
  BATTLE_ABILITY_1: "1",
  BATTLE_ABILITY_2: "2",
  BATTLE_ABILITY_3: "3",
  BATTLE_ABILITY_4: "4",
};

/** The binding names, in the game's enum order (for pickers). */
export const BINDING_NAMES: readonly string[] = Object.keys(BINDING_KEY_CAPS);

const KNOWN_BINDINGS: ReadonlySet<string> = new Set(BINDING_NAMES);

/** Whether `name` is a binding the game knows (exact, case-sensitive, as the game matches). */
export function isKnownBinding(name: string): boolean {
  return KNOWN_BINDINGS.has(name);
}

/**
 * The key cap text a glyph for `binding` previews. An unknown name shows as itself,
 * as the game draws it (`GUI::ApplyGlyph`), so a typo is visible in the preview too.
 * A known binding with no key gives `""` (the game draws nothing).
 */
export function keyCapFor(binding: string): string {
  const name = binding.trim();
  return isKnownBinding(name) ? BINDING_KEY_CAPS[name] : name;
}

/** The engine's `text::FontSizes::XSmall`: a glyph's default font size (`GUILoader::GetGlyph`). */
export const GLYPH_DEFAULT_FONT_SIZE = 16;

/** A glyph's default box when `size` is absent: the pad art's 20x20 (`GUILoader::GetGlyph`). */
export const GLYPH_DEFAULT_SIZE = "0,0,20,20";

/**
 * Space between a key cap's text and each side of its frame, in canvas units
 * (`LayoutKeyCap`'s `PAD_X`). The cap is at least as wide as the glyph's box.
 */
export const KEY_CAP_PAD_X = 4;

/**
 * Prompt bar layout constants from `GUI::LayoutPromptBar` (`XGUI.cpp`): padding inside
 * the backing, the gap between prompts, the gap between a glyph and its label, and how
 * far the label sits above the glyph's top so their baselines match.
 */
export const PROMPT_BAR_PAD = 8;
export const PROMPT_BAR_SPACING = 16;
export const PROMPT_GLYPH_GAP = 6;
export const PROMPT_LABEL_DROP = -3;
