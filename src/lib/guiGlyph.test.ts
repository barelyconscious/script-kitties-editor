import { describe, expect, it } from "vitest";
import { BINDING_NAMES, keyCapFor } from "./guiGlyph";

describe("keyCapFor", () => {
  it("names the first keyboard key of a binding, as the game's key cap does", () => {
    expect(keyCapFor("UI_SELECT")).toBe("Space");
    expect(keyCapFor("UI_TAB_LEFT")).toBe("Q");
    expect(keyCapFor("UI_TAB_RIGHT")).toBe("E");
  });

  it("shows Escape as Esc (FGlyphService::KeyCap)", () => {
    expect(keyCapFor("UI_BACK")).toBe("Esc");
    expect(keyCapFor("CANCEL")).toBe("Esc");
  });

  it("is empty for a binding with no key", () => {
    expect(keyCapFor("BATTLE_HELP")).toBe("");
  });

  it("shows an unknown name as itself, so a typo is visible", () => {
    expect(keyCapFor("UI_SELCT")).toBe("UI_SELCT");
    expect(keyCapFor("{$.binding}")).toBe("{$.binding}");
  });

  it("lists the bindings in the game's enum order", () => {
    expect(BINDING_NAMES[0]).toBe("MOVE_UP");
    expect(BINDING_NAMES).toContain("UI_SELECT");
    expect(BINDING_NAMES[BINDING_NAMES.length - 1]).toBe("BATTLE_ABILITY_4");
  });
});
