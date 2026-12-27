import { describe, expect, it } from "vitest";
import {
  battleBakeHint,
  type Creature,
  isBattleBake,
  populationWithDraft,
  rarityProblem,
  sameSavedCreature,
} from "./creature";
import { DEFAULT_REGISTRY } from "./registry";

function creature(id: string, attack: number): Creature {
  return {
    id,
    name: id,
    sprite: "",
    animationGroup: "",
    description: "",
    aiController: "",
    rarity: "",
    baseStats: { attack },
    baseAbilities: [],
    statGainsPerLevel: {},
    abilitiesByLevel: [],
  };
}

describe("battle bakes", () => {
  it("recognizes bakes and leaves full-size sprites alone", () => {
    for (const bake of ["bitlynx_32.png", "adaline_anim_32.png", "bitlynx_32"]) {
      expect(isBattleBake(bake), bake).toBe(true);
    }
    for (const master of ["bitlynx.png", "bitlynx", "tile_132.png", "x_32_alt.png"]) {
      expect(isBattleBake(master), master).toBe(false);
    }
  });

  it("names the creature in the bake command, or a placeholder before it has an id", () => {
    expect(battleBakeHint("bitlynx")).toBe(
      `After adding or changing this creature's art, run "python tools/art/battle.py bake bitlynx" in the game repo, or the game won't start.`,
    );
    expect(battleBakeHint("")).toContain("battle.py bake <id>");
  });
});

describe("rarityProblem", () => {
  const rarities = DEFAULT_REGISTRY.creatureRarities.map((r) => r.value);

  it("accepts every rarity the game has, EPIC included", () => {
    expect(rarities).toEqual(["COMMON", "UNCOMMON", "RARE", "EPIC", "MYTHIC"]);
    for (const rarity of rarities) expect(rarityProblem(rarity, rarities), rarity).toBeNull();
  });

  it("reports a missing or empty rarity", () => {
    expect(rarityProblem(undefined, rarities)).toContain("No rarity set");
    expect(rarityProblem("", rarities)).toContain("No rarity set");
  });

  it("names a rarity that isn't on the list", () => {
    expect(rarityProblem("LEGENDARY", rarities)).toContain('"LEGENDARY" isn\'t in');
  });
});

describe("sameSavedCreature", () => {
  const base = creature("a", 10);

  it("ignores what a save normalizes and the order of keys", () => {
    const read = Object.fromEntries(
      Object.entries({ ...base, baseStats: { luck: 0, attack: 10 } })
        .filter(([key]) => key !== "animationGroup")
        .reverse(),
    ) as unknown as Creature;
    const draft = { ...base, homeDiscipline: "", statGainsPerLevel: { attack: 0 } };
    expect(sameSavedCreature(draft, read)).toBe(true);
  });

  it("sees every real change", () => {
    const changes: Partial<Creature>[] = [
      { rarity: "" },
      { rarity: "RARE" },
      { baseStats: { attack: 11 } },
      { statGainsPerLevel: { attack: 0.5 } },
      { animationGroup: "a.json" },
      { baseAbilities: ["bite"] },
      { abilitiesByLevel: [{ level: 2, abilitiesGained: [] }] },
      { castAnimation: "x" } as Partial<Creature>,
    ];
    const plain = { ...base, rarity: undefined };
    for (const change of changes) {
      expect(sameSavedCreature(plain, { ...plain, ...change }), JSON.stringify(change)).toBe(false);
    }
  });
});

describe("populationWithDraft", () => {
  const pop = [creature("a", 10), creature("b", 20), creature("c", 30)];

  it("returns the population unchanged when the draft is null", () => {
    expect(populationWithDraft(pop, null)).toBe(pop);
  });

  it("swaps the live draft in for its persisted counterpart by id", () => {
    const draft = creature("b", 999);
    const result = populationWithDraft(pop, draft);
    expect(result).toHaveLength(3);
    expect(result[0]).toBe(pop[0]);
    expect(result[1]).toBe(draft);
    expect(result[2]).toBe(pop[2]);
  });

  it("preserves ordering and replaces only the matching id", () => {
    const draft = creature("b", 999);
    const result = populationWithDraft(pop, draft);
    expect(result.map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(result.filter((c) => c === draft)).toHaveLength(1);
  });

  it("leaves the population effectively unchanged when the draft id is absent", () => {
    const draft = creature("z", 999);
    const result = populationWithDraft(pop, draft);
    expect(result).toEqual(pop);
    expect(result).not.toContain(draft);
  });

  it("does not mutate the input population", () => {
    const draft = creature("a", 999);
    populationWithDraft(pop, draft);
    expect(pop[0].baseStats.attack).toBe(10);
  });
});
