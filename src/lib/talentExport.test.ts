import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { collectTags } from "./gameTags";
import { DEFAULT_REGISTRY } from "./registry";
import {
  buildTalentExport,
  modifierProblems,
  modifierWarnings,
  validateTalentFile,
} from "./talentExport";
import {
  flagStage,
  normalizeTag,
  normCondition,
  normModifier,
  serializeModifier,
  type TalentModifier,
  withFlag,
} from "./talentModifiers";
import {
  addNode,
  createTree,
  getTree,
  normalizeDoc,
  patchNodes,
  placeTree,
  serializeDoc,
  type TalentDoc,
  updateTree,
} from "./talentTree";

const enums = DEFAULT_REGISTRY;

/** Opportunist, the TA §4.23 example. */
const opportunist: TalentModifier = {
  mod: "DAMAGE_DONE",
  scale: "INCREASED",
  value: 0.2,
  stat: "",
  conditions: [
    { kind: "DISCIPLINE", subject: "CASTER", value: ["ROGUE"] },
    { kind: "HEALTH_BELOW", subject: "TARGET", value: 0.5 },
  ],
};
const plusAttack: TalentModifier = {
  mod: "CREATURE_STAT",
  scale: "FLAT",
  value: 3,
  stat: "ATTACK",
  conditions: [],
};
const lessDamageTaken: TalentModifier = {
  mod: "DAMAGE_TAKEN",
  scale: "INCREASED",
  value: -0.03,
  stat: "",
  conditions: [],
};

/** A tree with a minor (+3 Attack), a notable (Opportunist), a keystone
 *  (script), a start point, and one link each. */
function sampleDoc(): { doc: TalentDoc; id: string } {
  const created = createTree({ version: 1, seq: 0, trees: [] }, "Draft", "tree");
  let doc = created.doc;
  doc = updateTree(doc, created.id, (t) => {
    let r = addNode(t, 0, 0);
    let tree = patchNodes(r.tree, [r.id], {
      start: true,
      startName: "Adaline",
      discipline: "ROGUE",
      modifiers: [plusAttack],
    });
    r = addNode(tree, 40, 0, "n1");
    tree = patchNodes(r.tree, [r.id], {
      type: "notable",
      title: "Opportunist",
      text: "+20% Rogue damage against enemies below 50% health.",
      discipline: "ROGUE",
      modifiers: [opportunist, lessDamageTaken],
    });
    r = addNode(tree, 80, 0, "n2");
    return patchNodes(r.tree, [r.id], {
      type: "keystone",
      title: "Bulwark",
      script: "keystone_bulwark.lua",
    });
  });
  return { doc, id: created.id };
}

describe("talentModifiers", () => {
  it("maps flags to the game's script blocks", () => {
    expect(flagStage("DAMAGE_DONE")).toBe("outgoing");
    expect(flagStage("EFFECT_DURATION")).toBe("outgoing");
    expect(flagStage("DAMAGE_TAKEN")).toBe("incoming");
    expect(flagStage("STATUS_RESIST")).toBe("incoming");
    expect(flagStage("CREATURE_STAT")).toBe("baseModifiers");
    expect(flagStage("ABILITY_AP_COST")).toBe("baseModifiers");
  });

  it("coerces a hand-edited condition to its kind's value shape", () => {
    expect(normCondition({ kind: "DISCIPLINE", value: "ROGUE" }).value).toEqual(["ROGUE"]);
    expect(normCondition({ kind: "DISCIPLINE", value: 3 }).value).toEqual([]);
    expect(normCondition({ kind: "CHANCE", value: ["x"] }).value).toBe(0);
    expect(normCondition({ kind: "MOVED_THIS_TURN", value: 1 }).value).toBeNull();
    expect(normModifier({ mod: "DAMAGE_DONE", value: "nope" })).toEqual({
      mod: "DAMAGE_DONE",
      scale: "",
      value: 0,
      stat: "",
      conditions: [],
    });
  });
});

describe("talentTree node fields", () => {
  it("round-trips discipline, modifiers and script through the editor file", () => {
    const { doc } = sampleDoc();
    const text = serializeDoc(doc);
    expect(serializeDoc(normalizeDoc(JSON.parse(text)))).toBe(text);
    const n2 = normalizeDoc(JSON.parse(text)).trees[0].nodes[1];
    expect(n2.modifiers[0]).toEqual(opportunist);
  });

  it("leaves nodes without game data byte-identical to the old format", () => {
    const old = {
      version: 1,
      seq: 1,
      trees: [
        {
          id: "t1",
          name: "T",
          kind: "tree",
          seq: 1,
          nodes: [
            {
              id: "n1",
              x: 0,
              y: 0,
              type: "minor",
              title: "",
              text: "",
              tint: "none",
              start: false,
              startName: "",
            },
          ],
          edges: [],
          notes: [],
          placements: [],
        },
      ],
    };
    const text = `${JSON.stringify(old, null, 2)}\n`;
    expect(serializeDoc(normalizeDoc(old))).toBe(text);
  });
});

describe("modifierProblems", () => {
  it("accepts the TA example and plain stat and incoming modifiers", () => {
    expect(modifierProblems(opportunist, enums)).toEqual([]);
    expect(modifierProblems(plusAttack, enums)).toEqual([]);
    expect(modifierProblems(lessDamageTaken, enums)).toEqual([]);
  });

  it("flags what the game would reject or warn about", () => {
    const p = (m: Partial<TalentModifier>) =>
      modifierProblems({ ...plusAttack, conditions: [], ...m }, enums);
    expect(p({ mod: "" })).toContain("a modifier has no flag");
    expect(p({ mod: "DAMAGE_DOEN" })[0]).toMatch(/not a CombatMod/);
    expect(p({ mod: "ABILITY_SHAPE" })[0]).toMatch(/use a script/);
    expect(p({ scale: "" })).toContain("CREATURE_STAT has no scale");
    expect(p({ scale: "PERCENT" })[0]).toMatch(/not a Scale/);
    expect(p({ stat: "" })).toContain("CREATURE_STAT has no stat");
    expect(p({ stat: "MANA" })[0]).toMatch(/not a Stats/);
    expect(p({ scale: "MORE", value: -1.5 })[0]).toMatch(/below -1/);
    expect(p({ conditions: [{ kind: "IN_STEALTH", subject: "CASTER", value: null }] })[0]).toMatch(
      /not a Cond/,
    );
    expect(p({ conditions: [{ kind: "DISCIPLINE", subject: "CASTER", value: [] }] })[0]).toMatch(
      /no values/,
    );
    expect(p({ conditions: [{ kind: "DISCIPLINE", subject: "CASTER", value: ["BARD"] }] })[0]).toMatch(
      /BARD is not a valid DISCIPLINE value/,
    );
    expect(p({ conditions: [{ kind: "CHANCE", subject: "CASTER", value: 1.5 }] })[0]).toMatch(
      /between 0 and 1/,
    );
    expect(p({ conditions: [{ kind: "CHANCE", subject: "SELF", value: 0.5 }] })[0]).toMatch(
      /not a Subject/,
    );
    // DEC-55: the game has no default subject and rejects the modifier.
    expect(p({ conditions: [{ kind: "HEALTH_BELOW", subject: "", value: 0.5 }] })).toEqual([
      "CREATURE_STAT condition 1 has no subject (CASTER or TARGET)",
    ]);
  });

  it("allows switch flags without a scale", () => {
    expect(
      modifierProblems(
        { mod: "CREATURE_RESTRAINT_MOVEMENT", scale: "", value: 0, stat: "", conditions: [] },
        enums,
      ),
    ).toEqual([]);
  });
});

describe("buildTalentExport", () => {
  it("writes one node of each type in the proposed schema", () => {
    const { doc, id } = sampleDoc();
    const r = buildTalentExport(doc, id, enums);
    expect(r.problems).toEqual([]);
    expect(r.emptyNodes).toBe(0);
    expect(r.file).toEqual({
      version: 1,
      tree: "Draft",
      nodes: [
        {
          id: "n1",
          type: "minor",
          name: "",
          description: "",
          x: 0,
          y: 0,
          discipline: "ROGUE",
          start: true,
          startName: "Adaline",
          baseModifiers: [{ mod: "CREATURE_STAT", stat: "ATTACK", scale: "FLAT", value: 3 }],
        },
        {
          id: "n2",
          type: "notable",
          name: "Opportunist",
          description: "+20% Rogue damage against enemies below 50% health.",
          x: 40,
          y: 0,
          discipline: "ROGUE",
          outgoing: {
            modifiers: [
              {
                mod: "DAMAGE_DONE",
                scale: "INCREASED",
                value: 0.2,
                conditions: [
                  { kind: "DISCIPLINE", value: ["ROGUE"], subject: "CASTER" },
                  { kind: "HEALTH_BELOW", value: 0.5, subject: "TARGET" },
                ],
              },
            ],
          },
          incoming: { modifiers: [{ mod: "DAMAGE_TAKEN", scale: "INCREASED", value: -0.03 }] },
        },
        {
          id: "n3",
          type: "keystone",
          name: "Bulwark",
          description: "",
          x: 80,
          y: 0,
          script: "keystone_bulwark.lua",
        },
      ],
      edges: [
        ["n1", "n2"],
        ["n2", "n3"],
      ],
    });
    expect(validateTalentFile(JSON.parse(JSON.stringify(r.file)))).toEqual([]);
  });

  it("keeps a fixed key order so re-exports serialize identically", () => {
    const { doc, id } = sampleDoc();
    const a = JSON.stringify(buildTalentExport(doc, id, enums).file);
    const b = JSON.stringify(
      buildTalentExport(normalizeDoc(JSON.parse(serializeDoc(doc))), id, enums).file,
    );
    expect(b).toBe(a);
    expect(Object.keys(JSON.parse(a).nodes[1])).toEqual([
      "id",
      "type",
      "name",
      "description",
      "x",
      "y",
      "discipline",
      "outgoing",
      "incoming",
    ]);
  });

  it("omits restraint values and reports problems per node", () => {
    const { doc, id } = sampleDoc();
    const bad = updateTree(doc, id, (t) =>
      patchNodes(t, ["n3"], {
        discipline: "BARD",
        script: "bulwark",
        modifiers: [
          { mod: "CREATURE_RESTRAINT_MOVEMENT", scale: "", value: 0, stat: "", conditions: [] },
          { ...plusAttack, stat: "" },
        ],
      }),
    );
    const r = buildTalentExport(bad, id, enums);
    expect(r.file.nodes[2].baseModifiers?.[0]).toEqual({ mod: "CREATURE_RESTRAINT_MOVEMENT" });
    expect(r.problems.map((p) => p.message)).toEqual([
      "BARD is not a Discipline",
      "script bulwark is not a .lua name",
      "CREATURE_STAT has no stat",
    ]);
    expect(r.problems.every((p) => p.nodeId === "n3" && p.nodeName === "Bulwark")).toBe(true);
  });

  it("refuses a condition without a subject", () => {
    const { doc, id } = sampleDoc();
    const next = updateTree(doc, id, (t) =>
      patchNodes(t, ["n1"], {
        modifiers: [
          { ...lessDamageTaken, conditions: [{ kind: "ELEMENT", subject: "", value: ["FIRE"] }] },
        ],
      }),
    );
    const r = buildTalentExport(next, id, enums);
    expect(r.problems.map((p) => [p.nodeId, p.message])).toEqual([
      ["n1", "DAMAGE_TAKEN condition 1 has no subject (CASTER or TARGET)"],
    ]);
  });

  it("expands placed clusters into path-qualified ids", () => {
    const { doc, id } = sampleDoc();
    const c = createTree(doc, "Cluster", "cluster");
    let next = updateTree(c.doc, c.id, (t) => addNode(t, 0, 0).tree);
    const placed = placeTree(next, id, c.id, 200, 0);
    if (!placed) throw new Error("place failed");
    next = updateTree(placed.doc, id, (t) => ({
      ...t,
      edges: [...t.edges, ["n3", `${placed.id}/n1`]],
    }));
    const r = buildTalentExport(next, id, enums);
    expect(r.file.nodes.map((n) => n.id)).toEqual(["n1", "n2", "n3", `${placed.id}/n1`]);
    expect(r.file.nodes[3]).toMatchObject({ x: 200, y: 0 });
    expect(r.file.edges).toContainEqual(["n3", `${placed.id}/n1`]);
    expect(r.emptyNodes).toBe(1);
    expect(validateTalentFile(r.file)).toEqual([]);
  });
});

describe("validateTalentFile", () => {
  it("rejects shapes the loader can't read", () => {
    expect(validateTalentFile([])).toEqual(["file is not an object"]);
    const problems = validateTalentFile({
      version: 2,
      tree: "T",
      nodes: [
        { id: "a", type: "big", name: "", description: "", x: 0.5, y: 0 },
        { id: "a", type: "minor", name: "", description: "", x: 0, y: 0, start: false },
        {
          id: "b",
          type: "minor",
          name: "",
          description: "",
          x: 0,
          y: 0,
          outgoing: {
            modifiers: [
              { scale: "FLAT" },
              { mod: "DAMAGE_DONE", conditions: [{}, { kind: "ELEMENT", value: ["FIRE"] }] },
            ],
          },
        },
      ],
      edges: [["a", "zzz"], ["a"]],
    });
    expect(problems).toEqual([
      "version is not 1",
      "nodes[0] type",
      "nodes[0] x is not an integer",
      "nodes[1] duplicate id a",
      "nodes[1] start",
      "nodes[2].outgoing.modifiers[0] has no mod",
      "nodes[2].outgoing.modifiers[1].conditions[0] has no kind",
      "nodes[2].outgoing.modifiers[1].conditions[1] has no subject",
      "edges[0] names unknown node zzz",
      "edges[1] is not a pair of ids",
    ]);
  });
});

describe("flag changes", () => {
  it("clear the fields the new flag doesn't read", () => {
    const stat = withFlag({ ...plusAttack, conditions: opportunist.conditions }, "DAMAGE_DONE");
    expect(stat).toEqual({
      mod: "DAMAGE_DONE",
      scale: "FLAT",
      value: 3,
      stat: "",
      conditions: opportunist.conditions,
    });
    expect(withFlag(plusAttack, "CREATURE_RESTRAINT_MOVEMENT")).toEqual({
      mod: "CREATURE_RESTRAINT_MOVEMENT",
      scale: "",
      value: 0,
      stat: "",
      conditions: [],
    });
    expect(withFlag(opportunist, "CREATURE_STAT").stat).toBe("");
  });

  it("leave no stale fields in the editor file", () => {
    expect(serializeModifier({ ...lessDamageTaken, stat: "ATTACK" })).toEqual({
      mod: "DAMAGE_TAKEN",
      scale: "INCREASED",
      value: -0.03,
    });
    expect(
      serializeModifier({
        mod: "CREATURE_RESTRAINT_MOVEMENT",
        scale: "",
        value: 5,
        stat: "",
        conditions: [],
      }),
    ).toEqual({ mod: "CREATURE_RESTRAINT_MOVEMENT" });
    expect(serializeModifier({ ...lessDamageTaken, mod: "" })).toMatchObject({ value: -0.03 });
  });
});

describe("tag conditions", () => {
  const tagMod = (kind: string, value: string[]): TalentModifier => ({
    ...lessDamageTaken,
    conditions: [{ kind, subject: "CASTER", value }],
  });

  it("normalize free tags without mangling a colon", () => {
    expect(normalizeTag("  immune:shadow ")).toBe("IMMUNE:SHADOW");
    expect(normalizeTag("moves caster")).toBe("MOVES_CASTER");
  });

  it("accept any tag, warning only on one nothing uses", () => {
    const known = new Set(collectTags([{ tags: ["MOVES_CASTER"] }, { tags: ["SHOCK", ""] }, {}]));
    expect([...known]).toEqual(["MOVES_CASTER", "SHOCK"]);
    const m = tagMod("ABILITY_TAG", ["CONTACT", "MOVES_CASTER", "IMMUNE:SHADOW"]);
    expect(modifierProblems(m, enums)).toEqual([]);
    expect(modifierWarnings(m, enums, known)).toEqual([
      "DAMAGE_TAKEN condition 1: tag IMMUNE:SHADOW isn't used anywhere yet",
    ]);
    expect(modifierWarnings(tagMod("HAS_EFFECT_TAG", ["SHOCK"]), enums, known)).toEqual([]);
    // Mask kinds stay strict.
    expect(modifierWarnings(tagMod("ELEMENT", ["NOPE"]), enums, known)).toEqual([]);
    expect(modifierProblems(tagMod("ELEMENT", ["NOPE"]), enums)[0]).toMatch(/not a valid/);
  });

  it("export a node with an unknown tag, reporting a warning", () => {
    const { doc, id } = sampleDoc();
    const next = updateTree(doc, id, (t) =>
      patchNodes(t, ["n1"], { modifiers: [tagMod("HAS_EFFECT_TAG", ["STUN"])] }),
    );
    const r = buildTalentExport(next, id, enums, { knownTags: ["SHOCK"] });
    expect(r.problems).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ nodeId: "n1", message: expect.stringMatching(/STUN/) });
  });
});

describe("keystone scripts", () => {
  it("are refused when the asset manifest lacks them or they have stray whitespace", () => {
    const { doc, id } = sampleDoc();
    const exists = (name: string) => name === "keystone_bulwark.lua";
    expect(buildTalentExport(doc, id, enums, { scriptExists: exists }).problems).toEqual([]);
    const missing = updateTree(doc, id, (t) =>
      patchNodes(t, ["n3"], { script: "keystone_bulwrak.lua" }),
    );
    expect(
      buildTalentExport(missing, id, enums, { scriptExists: exists }).problems.map(
        (p) => p.message,
      ),
    ).toEqual(["script keystone_bulwrak.lua isn't in the game's asset manifest"]);
    const spaced = updateTree(doc, id, (t) =>
      patchNodes(t, ["n3"], { script: " keystone_bulwark.lua" }),
    );
    expect(buildTalentExport(spaced, id, enums).problems.map((p) => p.message)).toEqual([
      'script " keystone_bulwark.lua" has stray whitespace',
    ]);
  });
});

describe("every block and condition value shape", () => {
  it("exports exactly as pinned", () => {
    const created = createTree({ version: 1, seq: 0, trees: [] }, "Shapes", "tree");
    const doc = updateTree(created.doc, created.id, (t) => {
      let tree = t;
      const add = (patch: Parameters<typeof patchNodes>[2]) => {
        const r = addNode(tree, 0, 0);
        tree = patchNodes(r.tree, [r.id], patch);
      };
      add({
        title: "A",
        modifiers: [
          {
            mod: "ABILITY_AP_COST",
            scale: "FLAT",
            value: -1,
            stat: "",
            conditions: [{ kind: "ABILITY_TAG", subject: "CASTER", value: ["CONTACT", "MOVES_CASTER"] }],
          },
          {
            mod: "CREATURE_STAT",
            scale: "MORE",
            value: 0.3,
            stat: "MAX_HEALTH",
            conditions: [{ kind: "MOVED_THIS_TURN", subject: "CASTER", value: null }],
          },
          {
            mod: "DAMAGE_DONE",
            scale: "INCREASED",
            value: 0.2,
            stat: "",
            conditions: [
              { kind: "DISCIPLINE", subject: "CASTER", value: ["ROGUE", "TRICKSTER"] },
              { kind: "ELEMENT", subject: "CASTER", value: ["FIRE"] },
              { kind: "TARGET_RELATION", subject: "TARGET", value: ["ENEMY"] },
              { kind: "TRIGGER", subject: "CASTER", value: ["HIT", "PROC"] },
              { kind: "DISTANCE_AT_LEAST", subject: "TARGET", value: 3 },
              { kind: "CHANCE", subject: "CASTER", value: 0.25 },
            ],
          },
        ],
      });
      add({
        title: "B",
        modifiers: [
          {
            mod: "DAMAGE_TAKEN",
            scale: "MORE",
            value: -0.2,
            stat: "",
            conditions: [
              { kind: "HAS_EFFECT", subject: "TARGET", value: ["chill"] },
              { kind: "HAS_EFFECT_TAG", subject: "CASTER", value: ["HARMFUL"] },
              { kind: "HEALTH_BELOW", subject: "TARGET", value: 0.5 },
            ],
          },
          {
            mod: "CREATURE_RESTRAINT_MOVEMENT",
            scale: "",
            value: 0,
            stat: "",
            conditions: [],
          },
          { mod: "HEALING_DONE", scale: "INCREASED", value: 0.05, stat: "", conditions: [] },
        ],
      });
      return tree;
    });
    const r = buildTalentExport(doc, created.id, enums, { knownTags: ["MOVES_CASTER"] });
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(JSON.parse(JSON.stringify(r.file.nodes))).toEqual([
      {
        id: "n1",
        type: "minor",
        name: "A",
        description: "",
        x: 0,
        y: 0,
        baseModifiers: [
          {
            mod: "ABILITY_AP_COST",
            scale: "FLAT",
            value: -1,
            conditions: [{ kind: "ABILITY_TAG", value: ["CONTACT", "MOVES_CASTER"], subject: "CASTER" }],
          },
          {
            mod: "CREATURE_STAT",
            stat: "MAX_HEALTH",
            scale: "MORE",
            value: 0.3,
            conditions: [{ kind: "MOVED_THIS_TURN", subject: "CASTER" }],
          },
        ],
        outgoing: {
          modifiers: [
            {
              mod: "DAMAGE_DONE",
              scale: "INCREASED",
              value: 0.2,
              conditions: [
                { kind: "DISCIPLINE", value: ["ROGUE", "TRICKSTER"], subject: "CASTER" },
                { kind: "ELEMENT", value: ["FIRE"], subject: "CASTER" },
                { kind: "TARGET_RELATION", value: ["ENEMY"], subject: "TARGET" },
                { kind: "TRIGGER", value: ["HIT", "PROC"], subject: "CASTER" },
                { kind: "DISTANCE_AT_LEAST", value: 3, subject: "TARGET" },
                { kind: "CHANCE", value: 0.25, subject: "CASTER" },
              ],
            },
          ],
        },
      },
      {
        id: "n2",
        type: "minor",
        name: "B",
        description: "",
        x: 0,
        y: 0,
        baseModifiers: [{ mod: "CREATURE_RESTRAINT_MOVEMENT" }],
        outgoing: { modifiers: [{ mod: "HEALING_DONE", scale: "INCREASED", value: 0.05 }] },
        incoming: {
          modifiers: [
            {
              mod: "DAMAGE_TAKEN",
              scale: "MORE",
              value: -0.2,
              conditions: [
                { kind: "HAS_EFFECT", value: ["chill"], subject: "TARGET" },
                { kind: "HAS_EFFECT_TAG", value: ["HARMFUL"], subject: "CASTER" },
                { kind: "HEALTH_BELOW", value: 0.5, subject: "TARGET" },
              ],
            },
          ],
        },
      },
    ]);
    expect(validateTalentFile(r.file)).toEqual([]);
  });
});

describe("Full tree draft", () => {
  // The committed editor file, read as-is: the export of the real draft has to
  // build and validate even before its modifiers are authored (E14-2).
  const file = path.resolve(__dirname, "../../src-tauri/editor.talents.json");
  const doc = normalizeDoc(JSON.parse(readFileSync(file, "utf-8")));
  const draft = doc.trees.find((t) => t.name === "Full tree draft");

  it("exports without problems and passes the schema check", () => {
    expect(draft).toBeDefined();
    if (!draft) return;
    const r = buildTalentExport(doc, draft.id, enums);
    expect(r.problems).toEqual([]);
    expect(validateTalentFile(JSON.parse(JSON.stringify(r.file)))).toEqual([]);
    expect(r.file.nodes.length).toBe(getTree(doc, draft.id)?.nodes.length);
    expect(r.file.nodes.filter((n) => n.start).length).toBeGreaterThan(0);
  });
});
