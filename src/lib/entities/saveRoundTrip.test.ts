/**
 * Loads and saves records through the frontend's per-domain functions and checks
 * what reaches the backend: fields the editor doesn't model must come back as they
 * were loaded. The Rust half of the round trip is `src-tauri/src/dal/save_tests.rs`.
 *
 * The shipped-data cases read the game's Data files from `SK_GAME_DATA_DIR` or the
 * sibling `worlds-cpp` checkout, and are skipped when neither exists.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Json = Record<string, unknown>;

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => invokeMock(command, args),
}));

import { createObject } from "@/components/workbench/newObject";
import { loadCreatures, saveCreature } from "@/lib/creature";
import { loadItemRows, saveItemRow } from "@/lib/items";
import { CREATURE_STATS } from "@/lib/stats";
import { loadAbilities, saveAbility } from "./abilities";
import { loadArenaSurfaces, saveArenaSurface } from "./arenaSurfaces";
import { loadBiograms, saveBiogram } from "./biograms";
import { loadCharms, saveCharm } from "./charms";
import { loadEffects, saveEffect } from "./effects";
import { loadPacks, savePack } from "./packs";
import { loadSeasons, saveSeason } from "./seasons";

const resave =
  <T>(load: () => Promise<T[]>, save: (record: T) => Promise<void>) =>
  async () => {
    for (const record of await load()) await save(record);
  };

type Source = { file: string; get: string; save: string; arg: string };
type Domain = { name: string; sources: Source[]; resaveAll: () => Promise<void> };

const single = (file: string, get: string, save: string, arg: string): Source[] => [
  { file, get, save, arg },
];

const DOMAINS: Domain[] = [
  {
    name: "abilities",
    sources: single("abilities.json", "get_abilities", "save_ability", "ability"),
    resaveAll: resave(loadAbilities, saveAbility),
  },
  {
    name: "arena surfaces",
    sources: single("arena_surfaces.json", "get_arena_surfaces", "save_arena_surface", "surface"),
    resaveAll: resave(loadArenaSurfaces, saveArenaSurface),
  },
  {
    name: "biograms",
    sources: single("biograms.json", "get_biograms", "save_biogram", "biogram"),
    resaveAll: resave(loadBiograms, saveBiogram),
  },
  {
    name: "charms",
    sources: single("charms.json", "get_charms", "save_charm", "charm"),
    resaveAll: resave(loadCharms, saveCharm),
  },
  {
    name: "creatures",
    sources: single("creatures.json", "get_creatures", "save_creature", "creature"),
    resaveAll: resave(loadCreatures, saveCreature),
  },
  {
    name: "effects",
    sources: single("effects.json", "get_effects", "save_effect", "effect"),
    resaveAll: resave(loadEffects, saveEffect),
  },
  {
    name: "items",
    sources: [
      { file: "items.json", get: "get_items", save: "save_item", arg: "item" },
      {
        file: "itemDropTable.json",
        get: "get_item_drops",
        save: "save_item_drop",
        arg: "itemDrop",
      },
    ],
    resaveAll: resave(loadItemRows, saveItemRow),
  },
  {
    name: "packs",
    sources: single("packs.json", "get_packs", "save_pack", "pack"),
    resaveAll: resave(loadPacks, savePack),
  },
  {
    name: "seasons",
    sources: single("seasons.json", "get_seasons", "save_season", "season"),
    resaveAll: resave(loadSeasons, saveSeason),
  },
];

/** Serves `records` by get command, re-saves them all, and returns what was sent. */
async function savedRecords(domain: Domain, records: Record<string, Json[]>) {
  invokeMock.mockImplementation(async (command: string) => structuredClone(records[command]));
  await domain.resaveAll();
  return Object.fromEntries(
    domain.sources.map(({ get, save, arg }) => [
      get,
      invokeMock.mock.calls
        .filter(([command]) => command === save)
        // Tauri sends arguments as JSON, which leaves out undefined values.
        .map(([, args]) => JSON.parse(JSON.stringify(args[arg]))),
    ]),
  );
}

const zeroStats = Object.fromEntries(CREATURE_STATS.map((stat) => [stat, 0]));
const base = { id: "a", name: "A", sprite: "s", script: "s.lua", description: "d" };
const castAnimation = { zeta: 1.5, alpha: [null, { deep: true }] };

const SAMPLES: Record<string, Json> = {
  get_abilities: { ...base, tags: [], castAnimation },
  get_arena_surfaces: { ...base, id: "own", kind: "FROZEN", tags: [], castAnimation },
  get_biograms: { ...base, tags: [], castAnimation },
  get_charms: { ...base, stats: { luck: 1, newStat: 2 }, castAnimation },
  get_creatures: {
    ...base,
    baseStats: { ...zeroStats, health: 1, newStat: 2 },
    statGainsPerLevel: { health: 0.5, newStat: 2 },
    abilitiesByLevel: [{ level: 2, abilitiesGained: [], castAnimation }],
    castAnimation,
  },
  get_effects: { ...base, tags: [], castAnimation },
  get_items: {
    ...base,
    itemTags: [],
    sounds: { cast: "x" },
    // Named like fields of the drop entry the row is joined with.
    value: 99,
    rarity: { own: true },
    castAnimation,
  },
  get_item_drops: { id: "a", rarity: "COMMON", value: 1, biomes: [], sounds: "drop" },
  get_packs: {
    ...base,
    slots: [{ drawRules: { seasons: {}, rarity: {}, castAnimation }, castAnimation }],
    castAnimation,
  },
  get_seasons: {
    ...base,
    creatures: [{ id: "c", nameOverride: "C", castAnimation }],
    abilities: [{ id: "a", castAnimation }],
    biograms: [{ id: "b", castAnimation }],
    castAnimation,
  },
};

function findGameDataDir(): string | undefined {
  return [
    process.env.SK_GAME_DATA_DIR,
    path.resolve(__dirname, "../../../../worlds-cpp/worlds-cpp/Data"),
  ].find((dir) => dir && existsSync(dir));
}

/** The one normalization that changes a shipped record: charms save without zero stats. */
function withoutZeroCharmStats(command: string, record: Json): Json {
  if (command !== "get_charms") return record;
  const stats = Object.entries(record.stats as Record<string, number>);
  return { ...record, stats: Object.fromEntries(stats.filter(([, value]) => value !== 0)) };
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe("fields the editor doesn't model", () => {
  it.each(DOMAINS)("$name keep them through a load and save", async (domain) => {
    const records = Object.fromEntries(
      domain.sources.map(({ get }) => [get, [JSON.parse(JSON.stringify(SAMPLES[get]))]]),
    );
    expect(await savedRecords(domain, records)).toEqual(records);
  });
});

describe("clearing a field", () => {
  const sent = (command: string) =>
    JSON.parse(
      JSON.stringify(invokeMock.mock.calls.find(([name]) => name === command)?.[1] ?? null),
    );

  it("removes a season member's emptied overrides", async () => {
    const overrides = { nameOverride: "", descriptionOverride: " ", spriteOverride: "" };
    await saveSeason({
      id: "s",
      name: "S",
      description: "",
      creatures: [{ id: "c", ...overrides, baseStatsOverride: { luck: 0 }, abilitiesOverride: [] }],
      abilities: [{ id: "a", ...overrides }],
      biograms: [{ id: "b", ...overrides }],
    });
    const { season } = sent("save_season");
    expect(season.creatures).toEqual([{ id: "c" }]);
    expect(season.abilities).toEqual([{ id: "a" }]);
    expect(season.biograms).toEqual([{ id: "b" }]);
  });

  it("removes an item's emptied shape", async () => {
    invokeMock.mockImplementation(async (command: string) =>
      command === "get_items" ? [{ ...base, itemTags: [], shape: "SINGLE" }] : [],
    );
    const [row] = await loadItemRows();
    await saveItemRow({ ...row, shape: "" });
    expect(sent("save_item").item).toEqual({ ...base, itemTags: [] });
  });

  it("removes a creature's zero stat gains", async () => {
    invokeMock.mockResolvedValue([structuredClone(SAMPLES.get_creatures)]);
    const [creature] = await loadCreatures();
    await saveCreature({ ...creature, statGainsPerLevel: { health: 0, attack: 2 } });
    expect(sent("save_creature").creature.statGainsPerLevel).toEqual({ attack: 2 });
  });
});

const savedCreature = () =>
  JSON.parse(JSON.stringify(invokeMock.mock.calls.find(([name]) => name === "save_creature")?.[1]))
    .creature;

describe("a creature's rarity", () => {
  it("is COMMON in the record a new creature saves", async () => {
    invokeMock.mockResolvedValue([]);
    await createObject("Creature", { id: "newcat", name: "New Cat" });
    expect(savedCreature().rarity).toBe("COMMON");
  });

  it.each([{}, { rarity: "" }, { rarity: "LEGENDARY" }])("is saved as loaded: %j", async (own) => {
    invokeMock.mockResolvedValue([{ ...structuredClone(SAMPLES.get_creatures), ...own }]);
    const [creature] = await loadCreatures();
    await saveCreature(creature);
    expect(savedCreature()).toEqual({ ...SAMPLES.get_creatures, ...own });
  });
});

describe("a creature's collectible and immovable", () => {
  it("are true and absent in the record a new creature saves", async () => {
    invokeMock.mockResolvedValue([]);
    await createObject("Creature", { id: "newcat", name: "New Cat" });
    expect(savedCreature().collectible).toBe(true);
    expect(savedCreature()).not.toHaveProperty("immovable");
  });

  it.each([
    {},
    { collectible: false, immovable: true },
    { collectible: true, immovable: false },
  ])("are saved as loaded after an unrelated edit: %j", async (own) => {
    invokeMock.mockResolvedValue([{ ...structuredClone(SAMPLES.get_creatures), ...own }]);
    const [creature] = await loadCreatures();
    await saveCreature({ ...creature, name: "Edited" });
    expect(savedCreature()).toEqual({ ...SAMPLES.get_creatures, ...own, name: "Edited" });
  });
});

describe("a pack's cost", () => {
  it("is 0 in the record a new pack saves", async () => {
    invokeMock.mockResolvedValue([]);
    await createObject("Pack", { id: "freebie", name: "Freebie" });
    const { pack } = JSON.parse(
      JSON.stringify(invokeMock.mock.calls.find(([name]) => name === "save_pack")?.[1]),
    );
    expect(pack.cost).toBe(0);
  });
});

const dataDir = findGameDataDir();

describe.skipIf(!dataDir)("shipped data", () => {
  it.each(DOMAINS)("$name are sent back as loaded", async (domain) => {
    const records: Record<string, Json[]> = Object.fromEntries(
      domain.sources.map(({ get, file }) => [
        get,
        JSON.parse(readFileSync(path.join(dataDir as string, file), "utf8")),
      ]),
    );
    const expected = Object.fromEntries(
      Object.entries(records).map(([get, list]) => [
        get,
        list.map((record) => withoutZeroCharmStats(get, record)),
      ]),
    );
    expect(await savedRecords(domain, records)).toEqual(expected);
  });
});
