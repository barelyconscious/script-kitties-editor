import { describe, expect, it } from "vitest";
import { type ApiItem, GAME_API } from "./gameApi";

/** Depth-first walk over the whole tree. */
function walk(
  items: ApiItem[],
  visit: (item: ApiItem, path: string[]) => void,
  path: string[] = [],
) {
  for (const item of items) {
    const here = [...path, item.name];
    visit(item, here);
    if (item.members) walk(item.members, visit, here);
  }
}

/** Find a top-level item by name. */
function top(name: string): ApiItem | undefined {
  return GAME_API.find((i) => i.name === name);
}

/** Find a member by name within a top-level item. */
function member(parentName: string, memberName: string): ApiItem | undefined {
  return top(parentName)?.members?.find((m) => m.name === memberName);
}

describe("GAME_API well-formedness", () => {
  it("has no duplicate top-level names", () => {
    const names = GAME_API.map((i) => i.name);
    const dupes = names.filter((n, idx) => names.indexOf(n) !== idx);
    expect(dupes).toEqual([]);
  });

  it("gives every item (at any depth) a non-empty name and a type", () => {
    const offenders: string[] = [];
    walk(GAME_API, (item, path) => {
      if (!item.name || item.name.trim() === "") offenders.push(`empty name at ${path.join(".")}`);
      if (!item.type) offenders.push(`missing type at ${path.join(".")}`);
    });
    expect(offenders).toEqual([]);
  });

  it("only allows duplicate member names where the game genuinely overloads", () => {
    // Member names may repeat only as deliberate overloads. We pin the known
    // ones so an accidental copy-paste duplicate elsewhere is caught.
    const allowedOverloads = new Set([
      "BattleState.isFriendly",
      "Area.isTileBlocked",
      "GameManager.swapCreatures",
    ]);
    const offenders: string[] = [];
    walk(GAME_API, (item) => {
      if (!item.members) return;
      const seen = new Map<string, number>();
      for (const m of item.members) seen.set(m.name, (seen.get(m.name) ?? 0) + 1);
      for (const [memberName, count] of seen) {
        if (count > 1 && !allowedOverloads.has(`${item.name}.${memberName}`)) {
          offenders.push(`${item.name}.${memberName} appears ${count} times`);
        }
      }
    });
    expect(offenders).toEqual([]);
  });

  it("gives functions/methods well-formed args (each with name + type)", () => {
    const offenders: string[] = [];
    walk(GAME_API, (item, path) => {
      if (!item.args) return;
      for (const arg of item.args) {
        if (!arg.name || !arg.type) offenders.push(`bad arg on ${path.join(".")}`);
      }
    });
    expect(offenders).toEqual([]);
  });
});

describe("GAME_API merged surface coverage", () => {
  // Globals from both predecessor sources.
  it("includes GetBag (in both sources) with completion + return info", () => {
    const getBag = top("GetBag");
    expect(getBag).toBeDefined();
    expect(getBag?.returns?.type).toBe("Inventory"); // from gameApi.ts
    expect(getBag?.insertText).toContain("GetBag"); // from CompletionProvider
  });

  it("includes GetParty (only in CompletionProvider) — not dropped", () => {
    expect(top("GetParty")).toBeDefined();
  });

  // Combat / battle surface, reconciled into Combat and BattleState.
  it("exposes combat.caster as a member of Combat", () => {
    const caster = member("Combat", "caster");
    expect(caster).toBeDefined();
    expect(caster?.detail).toBe("BattleCreature");
  });

  it("exposes combat:findCreatures as a member of Combat", () => {
    const find = member("Combat", "findCreatures");
    expect(find).toBeDefined();
    expect(find?.returns?.type).toBe("BattleCreature[]");
  });

  it("keeps battle:isSelected (only in CompletionProvider) on BattleState", () => {
    expect(member("BattleState", "isSelected")).toBeDefined();
  });

  // Enums / constant namespaces.
  it("includes the full CombatAction enum values", () => {
    const ca = top("CombatAction");
    const values = (ca?.members ?? []).map((m) => m.name);
    for (const v of [
      "DAMAGE",
      "HEALING",
      "APPLY_EFFECT",
      "REMOVE_EFFECT",
      "MOVE",
      "MODIFY_AP",
      "SHIELD",
    ]) {
      expect(values).toContain(v);
    }
  });

  it("includes the full Element enum values", () => {
    const dt = top("Element");
    const values = (dt?.members ?? []).map((m) => m.name);
    for (const v of ["PHYSICAL", "FIRE", "WATER", "ELECTRIC", "POISON", "FROST", "SHADOW"]) {
      expect(values).toContain(v);
    }
  });

  // Lua language surface (only in CompletionProvider).
  it("includes Lua keywords", () => {
    const kw = top("keywords");
    const names = (kw?.members ?? []).map((m) => m.name);
    for (const k of ["function", "local", "end", "return", "then"]) {
      expect(names).toContain(k);
    }
  });

  it("includes the Lua stdlib (string/table/math libraries + globals)", () => {
    expect(top("string")?.members?.some((m) => m.name === "find")).toBe(true);
    expect(top("table")?.members?.some((m) => m.name === "insert")).toBe(true);
    expect(top("math")?.members?.some((m) => m.name === "floor")).toBe(true);
    expect(top("print")).toBeDefined();
  });

  // Per-entity self.* surface (only in CompletionProvider).
  it("includes the self namespace with entity-scoped members", () => {
    const self = top("self");
    expect(self).toBeDefined();
    const names = (self?.members ?? []).map((m) => m.name);
    expect(names).toContain("name");
    expect(names).toContain("cost"); // ability-only
    const cost = self?.members?.find((m) => m.name === "cost");
    expect(cost?.tags).toContain("ability");
  });

  // Core game types present.
  it("includes the core game types", () => {
    for (const t of ["Creature", "BattleCreature", "Ability", "Item", "Combat", "BattleState"]) {
      expect(top(t)).toBeDefined();
    }
  });

  // XGUI interaction reference (task 507).
  it("includes the XGUI Interaction section with attributes, elements, derivation, and tooltips", () => {
    const xgui = top("XGUI Interaction");
    expect(xgui).toBeDefined();
    const groups = (xgui?.members ?? []).map((m) => m.name);
    expect(groups).toEqual(["attributes", "elements", "derivation", "tooltips"]);
  });

  it("documents the step 3 handlers, focus and navigation attributes", () => {
    const attrs = top("XGUI Interaction")?.members?.find((m) => m.name === "attributes");
    const names = (attrs?.members ?? []).map((m) => m.name);
    for (const n of [
      "onCapture",
      "onRelease",
      "onDismiss",
      "focusable",
      "defaultFocus",
      "enabled",
      "itemKey",
      "navUp",
      "navDown",
      "navLeft",
      "navRight",
      "wrap",
      "tabStrip",
      "selected",
      "returnFocusTo",
      "confirmLabel",
      "hideWithMouse",
    ]) {
      expect(names).toContain(n);
    }
  });

  it("documents the Glyph, PromptBar and Prompt elements", () => {
    const elements = top("XGUI Interaction")?.members?.find((m) => m.name === "elements");
    expect((elements?.members ?? []).map((m) => m.name)).toEqual(["Glyph", "PromptBar", "Prompt"]);
  });

  it("documents the seven handlers plus modal / tooltip / tooltipData", () => {
    const attrs = top("XGUI Interaction")?.members?.find((m) => m.name === "attributes");
    const names = (attrs?.members ?? []).map((m) => m.name);
    for (const n of [
      "onMouseClicked",
      "onMouseEntered",
      "onMouseExited",
      "onMouseMoved",
      "onKeyPressed",
      "onFocus",
      "onBlur",
      "modal",
      "tooltip",
      "tooltipData",
    ]) {
      expect(names).toContain(n);
    }
  });

  it("documents the two derivation rules", () => {
    const derivation = top("XGUI Interaction")?.members?.find((m) => m.name === "derivation");
    const names = (derivation?.members ?? []).map((m) => m.name);
    expect(names).toContain("hit-testable");
    expect(names).toContain("focusable");
  });
});

describe("GAME_API step 3 input surface (ScriptLibraryInput.h)", () => {
  it("drops IsGamepadConnected, which the game no longer registers", () => {
    expect(top("IsGamepadConnected")).toBeUndefined();
  });

  it("lists IsUsingGamepad returning a bool", () => {
    expect(top("IsUsingGamepad")?.type).toBe("function");
    expect(top("IsUsingGamepad")?.returns?.type).toBe("bool");
  });

  it("lists Input.activeDevice", () => {
    expect(member("Input", "activeDevice")?.returns?.type).toBe("string");
  });

  it("lists the Glyph library with image and text", () => {
    expect(top("Glyph")?.type).toBe("library");
    expect(member("Glyph", "image")?.returns?.type).toBe("string?");
    expect(member("Glyph", "text")?.returns?.type).toBe("string");
  });
});

// Combat sprint 16b's Lua API cleanup (worlds-cpp E20-2..E20-6, E19-6 / DEC-104,
// DEC-107, DEC-115). Names the game stopped registering stay out of the
// catalogue, so completion never offers one that fails the game's LuaGuardTest.
describe("GAME_API after the E20 / E19-6 Lua API cleanup", () => {
  it("drops the top-level names the game no longer registers", () => {
    for (const name of [
      "SpellSchool",
      "ArenaEffects",
      "ArenaEffect",
      "Biome",
      "KeyBinding",
      "Player",
      "GlobalStore",
      "LocalState",
      "Renderer",
      "FColor",
      "Box",
      "TimerHandle",
      "RandomItemProps",
      "GetStore",
      "GetPlayer",
      "GetAbilityLibrary",
      "GetItemById",
      "IsPlayerOwned",
      "GetNearestEnemy",
      "GetNearestFriendly",
      "CreateTimer",
      "Npc",
    ]) {
      expect(top(name), name).toBeUndefined();
    }
  });

  it("drops the members the game no longer registers", () => {
    const gone: [string, string][] = [
      ["CombatAction", "SET_ARENA_EFFECT"],
      ["CombatAction", "SPRITE_ANIMATION"],
      ["CombatAction", "CREATE_ENTITY"],
      ["CombatAction", "spellSchool"],
      ["Creature", "attacks"],
      ["Creature", "levelUpExp"],
      ["Creature", "applyEffect"],
      ["Creature", "removeEffect"],
      ["Creature", "takeDamage"],
      ["Creature", "takeHealing"],
      ["BattleCreature", "attacks"],
      ["BattleCreature", "takeDamage"],
      ["BattleCreature", "explicitlyTakeDamage"],
      ["BattleCreature", "explicitlySetPosition"],
      ["CreatureEffect", "duration"],
      ["Inventory", "getItem"],
      ["Party", "releaseCreature"],
      ["Party", "isFull"],
      ["Area", "biome"],
      ["Area", "getTilesAt"],
      ["CreatureEntry", "highestLevelSeen"],
      ["BattleState", "findCreatures"],
      ["BattleState", "getArenaEffect"],
      ["BattleState", "setArenaEffect"],
      ["BattleState", "createEntity"],
      ["Combat", "new"],
      ["Combat", "addAction"],
      ["Combat", "addArenaEffect"],
      ["Combat", "addEntity"],
      ["Combat", "getActions"],
      ["Input", "isDown"],
      ["Input", "isUp"],
      ["MessageBroker", "Broadcast"],
      ["Alert", "DisplayInfo"],
    ];
    for (const [parent, name] of gone) {
      expect(member(parent, name), `${parent}.${name}`).toBeUndefined();
    }
  });

  it("uses the Element names (DEC-104)", () => {
    expect(member("Element", "FIRE")?.insertText).toBe("Element.FIRE");
    expect(member("CombatAction", "element")?.detail).toBe("Element");
    // The XGUI element handle is GuiElement, since the global Element is the enum.
    expect(top("GuiElement")?.type).toBe("object");
    expect(top("Element")?.type).toBe("enum");
  });

  it("lists the canonical names DEC-107 kept", () => {
    expect(member("BattleCreature", "abilities")?.detail).toBe("AbilityAttack[]");
    expect(member("Creature", "abilities")).toBeDefined();
    expect(member("BattleState", "isPlayerOwned")?.returns?.type).toBe("bool");
    expect(member("GameManager", "getAbilityLibrary")?.returns?.type).toBe("AbilityData[]");
    expect(top("CreateItem")).toBeDefined();
  });

  it("documents one variadic publish call and a cancellable Subscription", () => {
    const broadcastArgs = top("Broadcast")?.args?.map((a) => a.name);
    expect(broadcastArgs).toEqual(["topic", "..."]);
    expect(member("View", "broadcast")?.args?.map((a) => a.name)).toEqual(["topic", "..."]);
    expect(member("MessageBroker", "Subscribe")?.returns?.type).toBe("Subscription");
    expect(member("Subscription", "cancel")?.type).toBe("method");
  });

  it("lists the Task library and its handle", () => {
    expect(member("Task", "StartTask")?.returns?.type).toBe("TaskHandle");
    expect(member("Task", "CancelTask")).toBeDefined();
    expect(top("TaskHandle")?.type).toBe("object");
  });
});

describe("GAME_API after XGUI v2 step 4a (bindings)", () => {
  it("lists the View's scoped events and the methods the game registers", () => {
    for (const name of ["setModel", "getModel", "getScope", "patch", "registerEvent"]) {
      expect(member("View", name), name).toBeDefined();
    }
    for (const name of ["broadcast", "on", "dispatch", "find"]) {
      expect(member("View", name), name).toBeDefined();
    }
    expect(member("View", "dispatch")?.returns?.type).toBe("bool");
    // Never registered by the game.
    expect(member("View", "getState")).toBeUndefined();
    expect(member("View", "setState")).toBeUndefined();
  });

  it("takes a Color or a palette name in the GuiElement colour setters", () => {
    for (const name of ["setColor", "setBackgroundColor", "setBorderColor"]) {
      expect(member("GuiElement", name)?.args?.[0].type, name).toBe("Color | string");
    }
  });

  it("lists GuiElement getData, getNumber and focus, and no data property", () => {
    for (const name of ["getData", "getNumber", "focus"]) {
      expect(member("GuiElement", name), name).toBeDefined();
    }
    expect(member("GuiElement", "data")).toBeUndefined();
    expect(member("GuiElement", "setText")?.args?.[0].type).toBe("string | number");
  });

  it("lists learnAbility with its optional slot", () => {
    const learn = member("Creature", "learnAbility");
    expect(learn?.args?.map((a) => a.type)).toEqual(["AbilityData", "int?"]);
    expect(member("Creature", "unlearnAbility")).toBeDefined();
    expect(member("Creature", "effects")).toBeUndefined();
  });

  it("lists the bound engine lists and the Kittypack and save types", () => {
    expect(member("Inventory", "kittypacks")?.detail).toBe("Kittypack[]");
    expect(member("Inventory", "drawCollection")?.detail).toBe("KittypackDrawItem[]");
    expect(member("GameManager", "currentPull")?.detail).toBe("KittypackPull");
    expect(member("KittypackPull", "isAllDrawn")?.type).toBe("property");
    expect(member("KittypackPull", "allDrawn")).toBeUndefined();
    expect(member("SaveData", "path")).toBeDefined();
    expect(member("SaveController", "listSaves")?.documentation).toContain("read-only list view");
  });
});

describe("GAME_API: bond, computed stats and the world controller's Kittypack calls", () => {
  it("lists Creature.computedStats, getBond and raiseBondLevel", () => {
    expect(member("Creature", "computedStats")?.detail).toBe("CreatureStats");
    expect(member("Creature", "getBond")?.returns?.type).toBe("table");
    expect(member("Creature", "raiseBondLevel")?.returns?.type).toBe("bool");
  });

  it("lists the world controller's Kittypack calls", () => {
    for (const name of [
      "buyKittypack",
      "getCurrentPull",
      "openKittypack",
      "drawCard",
      "isAllResultsPulled",
      "acceptDrawResults",
      "redeemCard",
    ]) {
      expect(member("PlayerController", name), name).toBeDefined();
    }
  });
});
