import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Creature } from "@/lib/creature";
import { CreatureIdentityFields } from "./CreatureIdentityFields";

// Its sprite caches read the backend and have no server snapshot.
vi.mock("@/components/data-tables/SpritePicker", () => ({ SpritePicker: () => null }));

const CREATURE: Creature = {
  id: "bitlynx",
  name: "Bitlynx",
  sprite: "bitlynx",
  animationGroup: "",
  description: "",
  aiController: "ai_default.lua",
  baseStats: {},
  baseAbilities: [],
  statGainsPerLevel: {},
  abilitiesByLevel: [],
};

const render = (rarity?: string) =>
  renderToStaticMarkup(
    createElement(CreatureIdentityFields, {
      creature: { ...CREATURE, rarity },
      onChange: vi.fn(),
    }),
  );

describe("CreatureIdentityFields rarity", () => {
  it("shows a missing or empty rarity as an error on the field", () => {
    for (const html of [render(), render("")]) {
      expect(html).toContain("No rarity set");
      expect(html).toContain('aria-invalid="true"');
    }
  });

  it("names an unknown rarity", () => {
    const html = render("LEGENDARY");
    expect(html).toContain("LEGENDARY");
    expect(html).toContain('aria-invalid="true"');
  });

  it("shows no error for a known rarity", () => {
    for (const rarity of ["COMMON", "EPIC"]) {
      const html = render(rarity);
      expect(html).not.toContain("text-destructive");
      expect(html).not.toContain('aria-invalid="true"');
    }
  });
});
