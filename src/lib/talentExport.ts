/**
 * Builds the game-facing `worlds-cpp/Data/talents.json` from one tree of the
 * editor's talent document, and checks it against the enum names the game
 * resolves. The editor file stays the authoring format (TA §4.13); this is a
 * one-way, flattened export: placed clusters are expanded into path-qualified
 * ids (`p4/n7`), notes and tints are dropped, and each node's flat modifier
 * list is grouped into the script blocks a source script uses
 * (`baseModifiers`, `outgoing.modifiers`, `incoming.modifiers`).
 *
 * Output is deterministic: fixed key order, nodes and edges in natural id
 * order, empty optional fields omitted. The backend pretty-prints it, so
 * re-exporting unchanged data is byte-identical.
 *
 * @see design/talent_tree.md (Export)
 */

import type { Registry } from "@/lib/registry";
import {
  condValueKind,
  flagStage,
  isNumericFlag,
  SCRIPT_ONLY_FLAGS,
  type TalentCondition,
  type TalentModifier,
} from "@/lib/talentModifiers";
import { compareIds, flattenTree, type NodeType, type TalentDoc } from "@/lib/talentTree";

export const TALENT_EXPORT_VERSION = 1;

export type ExportCondition = {
  kind: string;
  value?: string[] | number;
  subject: string;
};

export type ExportModifier = {
  mod: string;
  stat?: string;
  scale?: string;
  value?: number;
  conditions?: ExportCondition[];
};

export type ExportNode = {
  id: string;
  type: NodeType;
  name: string;
  description: string;
  x: number;
  y: number;
  discipline?: string;
  start?: true;
  startName?: string;
  script?: string;
  baseModifiers?: ExportModifier[];
  outgoing?: { modifiers: ExportModifier[] };
  incoming?: { modifiers: ExportModifier[] };
};

export type TalentExportFile = {
  version: number;
  tree: string;
  nodes: ExportNode[];
  /** Undirected links; each pair and the list are in natural id order. */
  edges: [string, string][];
};

/** The Registry lists the export checks names against. */
export type TalentEnums = Pick<
  Registry,
  | "combatMods"
  | "modScales"
  | "modConditions"
  | "disciplines"
  | "creatureStats"
  | "targetRelations"
  | "combatTriggers"
  | "condSubjects"
  | "spellSchools"
  | "combatTags"
>;

export type ExportProblem = { nodeId: string; nodeName: string; message: string };

export type TalentExportResult = {
  file: TalentExportFile;
  /** Anything the game would reject or warn about. Export is refused while
   *  this is non-empty. */
  problems: ExportProblem[];
  /** Things that load but may be mistakes (a tag nothing in the game's data or
   *  the Registry uses yet). Export goes ahead after a confirm. */
  warnings: ExportProblem[];
  /** Nodes with neither modifiers nor a script: they load, but do nothing. */
  emptyNodes: number;
};

function exportCondition(c: TalentCondition): ExportCondition {
  return {
    kind: c.kind,
    ...(c.value !== null ? { value: Array.isArray(c.value) ? [...c.value] : c.value } : {}),
    subject: c.subject,
  };
}

function exportModifier(m: TalentModifier): ExportModifier {
  // Switch-like flags (restraints) carry no number; writing value 0 would be
  // harmless but misleading.
  const numeric = isNumericFlag(m.mod);
  return {
    mod: m.mod,
    ...(m.mod === "CREATURE_STAT" ? { stat: m.stat } : {}),
    ...(m.scale ? { scale: m.scale } : {}),
    ...(numeric ? { value: m.value } : {}),
    ...(m.conditions.length ? { conditions: m.conditions.map(exportCondition) } : {}),
  };
}

/** Problems with one modifier, mirroring what `FCombatModifier::FromTable` and
 *  `ReadConditions` report or reject. */
export function modifierProblems(m: TalentModifier, enums: TalentEnums): string[] {
  const out: string[] = [];
  const has = (key: keyof TalentEnums, v: string) => enums[key].some((e) => e.value === v);
  const label = m.mod || "modifier";

  if (!m.mod) out.push("a modifier has no flag");
  else if (!has("combatMods", m.mod)) out.push(`${m.mod} is not a CombatMod`);
  else if (SCRIPT_ONLY_FLAGS.has(m.mod))
    out.push(`${m.mod} needs fields the inspector doesn't author; use a script`);

  if (m.scale && !has("modScales", m.scale)) out.push(`${label} scale ${m.scale} is not a Scale`);
  if (!m.scale && isNumericFlag(m.mod)) out.push(`${label} has no scale`);
  if (!Number.isFinite(m.value)) out.push(`${label} value is not a number`);
  // The game warns: MORE multiplies by (1 + value), so below -1 it turns negative.
  if (m.scale === "MORE" && m.value < -1) out.push(`${label} MORE value is below -1`);

  if (m.mod === "CREATURE_STAT") {
    if (!m.stat) out.push("CREATURE_STAT has no stat");
    else if (!has("creatureStats", m.stat)) out.push(`${m.stat} is not a Stats`);
  }

  for (const [i, c] of m.conditions.entries()) {
    const where = `${label} condition ${i + 1}`;
    if (!c.kind) {
      out.push(`${where} has no kind`);
      continue;
    }
    if (!has("modConditions", c.kind)) {
      out.push(`${where}: ${c.kind} is not a Cond`);
      continue;
    }
    // The game has no default subject (DEC-55): it rejects the whole modifier.
    if (!c.subject) out.push(`${where} has no subject (CASTER or TARGET)`);
    else if (!has("condSubjects", c.subject))
      out.push(`${where}: ${c.subject} is not a Subject`);
    const k = condValueKind(c.kind);
    if (!k) {
      out.push(`${where}: ${c.kind} has no known value shape`);
      continue;
    }
    if (k.type === "number") {
      if (typeof c.value !== "number" || !Number.isFinite(c.value))
        out.push(`${where} value is not a number`);
      else if (c.kind === "CHANCE" && (c.value < 0 || c.value > 1))
        out.push(`${where} chance is not between 0 and 1`);
    } else if (k.type === "list") {
      const values = Array.isArray(c.value) ? c.value : [];
      if (!values.length) out.push(`${where} (${c.kind}) has no values`);
      // Tag kinds are free-form in the game; modifierWarnings covers them.
      if (k.from && !k.tags) {
        const from = k.from as keyof TalentEnums;
        for (const v of values)
          if (!has(from, v)) out.push(`${where}: ${v} is not a valid ${c.kind} value`);
      }
    }
  }
  return out;
}

/** Tags in ABILITY_TAG / HAS_EFFECT_TAG conditions that neither the Registry's
 *  combat tags nor `knownTags` (tags game data already uses) contain. */
export function modifierWarnings(
  m: TalentModifier,
  enums: TalentEnums,
  knownTags: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const [i, c] of m.conditions.entries()) {
    const k = condValueKind(c.kind);
    if (k?.type !== "list" || !k.tags) continue;
    for (const tag of Array.isArray(c.value) ? c.value : [])
      if (!knownTags.has(tag) && !enums.combatTags.some((e) => e.value === tag))
        out.push(`${m.mod || "modifier"} condition ${i + 1}: tag ${tag} isn't used anywhere yet`);
  }
  return out;
}

export type TalentExportOptions = {
  /** Tags the game's data already uses (abilities, effects, biograms). */
  knownTags?: Iterable<string>;
  /** Whether the game's asset manifest lists a script. Omitted: not checked. */
  scriptExists?: (name: string) => boolean;
};

/** Export `treeId` (with its placed clusters expanded) as talents.json. */
export function buildTalentExport(
  doc: TalentDoc,
  treeId: string,
  enums: TalentEnums,
  opts: TalentExportOptions = {},
): TalentExportResult {
  const knownTags = new Set(opts.knownTags ?? []);
  const warnings: ExportProblem[] = [];
  const g = flattenTree(doc, treeId);
  const treeName = doc.trees.find((t) => t.id === treeId)?.name ?? "";
  const problems: ExportProblem[] = [];
  let emptyNodes = 0;

  const nodes = [...g.nodes.values()]
    .sort((a, b) => compareIds(a.id, b.id))
    .map((n): ExportNode => {
      const name = n.title || n.id;
      const report = (message: string) => problems.push({ nodeId: n.id, nodeName: name, message });

      if (n.discipline && !enums.disciplines.some((d) => d.value === n.discipline))
        report(`${n.discipline} is not a Discipline`);
      if (n.script !== n.script.trim()) report(`script "${n.script}" has stray whitespace`);
      else if (n.script && !n.script.endsWith(".lua"))
        report(`script ${n.script} is not a .lua name`);
      else if (n.script && opts.scriptExists && !opts.scriptExists(n.script))
        report(`script ${n.script} isn't in the game's asset manifest`);
      for (const m of n.modifiers) {
        for (const p of modifierProblems(m, enums)) report(p);
        for (const w of modifierWarnings(m, enums, knownTags))
          warnings.push({ nodeId: n.id, nodeName: name, message: w });
      }
      if (!n.modifiers.length && !n.script) emptyNodes++;

      const byStage = (stage: ReturnType<typeof flagStage>) =>
        n.modifiers.filter((m) => flagStage(m.mod) === stage).map(exportModifier);
      const base = byStage("baseModifiers");
      const outgoing = byStage("outgoing");
      const incoming = byStage("incoming");

      return {
        id: n.id,
        type: n.type,
        name: n.title,
        description: n.text,
        x: Math.round(n.x),
        y: Math.round(n.y),
        ...(n.discipline ? { discipline: n.discipline } : {}),
        ...(n.start ? { start: true as const } : {}),
        ...(n.start && n.startName ? { startName: n.startName } : {}),
        ...(n.script ? { script: n.script } : {}),
        ...(base.length ? { baseModifiers: base } : {}),
        ...(outgoing.length ? { outgoing: { modifiers: outgoing } } : {}),
        ...(incoming.length ? { incoming: { modifiers: incoming } } : {}),
      };
    });

  // flattenTree already resolves endpoints and drops broken links; endpoints
  // come out of edgeKey sorted, so only the list needs ordering.
  const edges = g.edges
    .map((e): [string, string] => (compareIds(e.a, e.b) <= 0 ? [e.a, e.b] : [e.b, e.a]))
    .sort((p, q) => compareIds(p[0], q[0]) || compareIds(p[1], q[1]));

  return {
    file: { version: TALENT_EXPORT_VERSION, tree: treeName, nodes, edges },
    problems,
    warnings,
    emptyNodes,
  };
}

/**
 * Structural check of a parsed talents.json against the proposed schema
 * (types and required fields only; enum names are checked by
 * {@link modifierProblems} at build time). Returns problems, empty when valid.
 * Used by tests to pin the shape the game's loader (E9-2) reads.
 */
export function validateTalentFile(raw: unknown): string[] {
  const out: string[] = [];
  const isRec = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (!isRec(raw)) return ["file is not an object"];
  if (raw.version !== TALENT_EXPORT_VERSION) out.push("version is not 1");
  if (typeof raw.tree !== "string") out.push("tree is not a string");
  if (!Array.isArray(raw.nodes)) return [...out, "nodes is not an array"];
  if (!Array.isArray(raw.edges)) out.push("edges is not an array");

  const ids = new Set<string>();
  const checkMods = (where: string, mods: unknown) => {
    if (!Array.isArray(mods)) {
      out.push(`${where} is not an array`);
      return;
    }
    for (const [i, m] of mods.entries()) {
      const w = `${where}[${i}]`;
      if (!isRec(m) || typeof m.mod !== "string") {
        out.push(`${w} has no mod`);
        continue;
      }
      if (m.scale !== undefined && typeof m.scale !== "string") out.push(`${w} scale`);
      if (m.value !== undefined && typeof m.value !== "number") out.push(`${w} value`);
      if (m.stat !== undefined && typeof m.stat !== "string") out.push(`${w} stat`);
      if (m.conditions === undefined) continue;
      if (!Array.isArray(m.conditions)) {
        out.push(`${w} conditions`);
        continue;
      }
      for (const [j, c] of m.conditions.entries()) {
        const cw = `${w}.conditions[${j}]`;
        if (!isRec(c) || typeof c.kind !== "string") {
          out.push(`${cw} has no kind`);
          continue;
        }
        const v = c.value;
        const okValue =
          v === undefined ||
          typeof v === "number" ||
          (Array.isArray(v) && v.every((x) => typeof x === "string"));
        if (!okValue) out.push(`${cw} value`);
        if (typeof c.subject !== "string") out.push(`${cw} has no subject`);
      }
    }
  };

  for (const [i, n] of raw.nodes.entries()) {
    const w = `nodes[${i}]`;
    if (!isRec(n)) {
      out.push(`${w} is not an object`);
      continue;
    }
    if (typeof n.id !== "string" || !n.id) {
      out.push(`${w} has no id`);
      continue;
    }
    if (ids.has(n.id)) out.push(`${w} duplicate id ${n.id}`);
    ids.add(n.id);
    if (!["minor", "notable", "keystone"].includes(n.type as string)) out.push(`${w} type`);
    for (const k of ["name", "description"] as const)
      if (typeof n[k] !== "string") out.push(`${w} ${k}`);
    for (const k of ["x", "y"] as const)
      if (!Number.isInteger(n[k])) out.push(`${w} ${k} is not an integer`);
    for (const k of ["discipline", "startName", "script"] as const)
      if (n[k] !== undefined && typeof n[k] !== "string") out.push(`${w} ${k}`);
    if (n.start !== undefined && n.start !== true) out.push(`${w} start`);
    if (n.baseModifiers !== undefined) checkMods(`${w}.baseModifiers`, n.baseModifiers);
    for (const block of ["outgoing", "incoming"] as const) {
      if (n[block] === undefined) continue;
      const b = n[block];
      if (!isRec(b)) out.push(`${w}.${block} is not an object`);
      else checkMods(`${w}.${block}.modifiers`, b.modifiers);
    }
  }

  if (Array.isArray(raw.edges))
    for (const [i, e] of raw.edges.entries()) {
      if (!Array.isArray(e) || e.length !== 2 || !e.every((x) => typeof x === "string")) {
        out.push(`edges[${i}] is not a pair of ids`);
        continue;
      }
      for (const id of e) if (!ids.has(id)) out.push(`edges[${i}] names unknown node ${id}`);
    }
  return out;
}
