# Talent Trees

A PoE-style passive-tree editor inside Script Kitties Editor, ported from the
"Talent Forge" prototype artifact. One big shared tree; cats begin at different
named **start points**. Trees are built out of reusable **clusters** that are
placed by reference, so tweaking a cluster updates every tree that uses it.

Status: the editor file is the authoring format. **Export** writes one tree to
the game's `Data/talents.json` (see Export below); the game's loader for it is
combat-v5 story E9-2 (worlds-cpp `design/combat-v5/modifiers_ta.md` §4.13).

## Storage

One committed, editor-owned file: `src-tauri/editor.talents.json` (next to
`editor.registry.json`, relative to the backend cwd; listed in
`src-tauri/.taurignore` so saving doesn't restart `tauri dev`). One file keeps a
cluster and the trees that link into it consistent on every save.

```jsonc
{
  "version": 1,
  "seq": 3,                         // tree-id counter (never reused)
  "trees": [{
    "id": "t1",
    "name": "Rogue",
    "kind": "cluster",              // "cluster" | "tree" — list grouping only
    "seq": 12,                      // node/note/placement id counter (never reused)
    "nodes": [{ "id": "n1", "x": 0, "y": 0, "type": "minor",   // minor | notable | keystone
                "title": "", "text": "", "tint": "none",
                "start": false, "startName": "",
                // game data, each written only when set:
                "discipline": "ROGUE", "script": "keystone_x.lua",
                "modifiers": [{ "mod": "DAMAGE_DONE", "scale": "INCREASED", "value": 0.2,
                                "conditions": [{ "kind": "DISCIPLINE", "value": ["ROGUE"] }] }] }],
    "edges": [["n1", "n2"], ["n2", "p4/n7"]],   // undirected, sorted
    "notes": [{ "id": "n9", "x": 0, "y": 0, "text": "", "size": "m" }],
    "placements": [{ "id": "p4", "treeId": "t2", "x": 320, "y": -40 }]
  }]
}
```

Writes are normalized for minimal diffs: integer coordinates, records sorted by
id, each edge's endpoints sorted, the edge list sorted.

**Start points are walls.** In Preview, a cat's paths can never pass through (or
end on) another cat's start point, so regions meeting at a start node stay
separate. Only the chosen start is ever allocated.

Preview state (chosen start, allocation order, point budget) is play-test state.
It lives in localStorage per tree, not in the file.

## Clusters are placed by reference

Any tree can be **placed** into any other (`kind` only groups the picker). A
placement is `{id, treeId, x, y}`. It is an offset, with no rotation and no
copied nodes.

- **Flattening.** `flattenTree` expands placements recursively into one plain
  graph. Placed node ids are path-qualified (`p4/n7`, or `p4/p1/n7` when nested),
  positions are offset, and the cluster's own edges are re-prefixed. All
  rendering, hit-testing and Preview math run on the flattened graph.
- **Host links** are ordinary edges in the host tree whose endpoints may be
  qualified ids (`["n1", "p4/n7"]`).
- **Placed nodes are locked** in the host. In Build they are hover-only: they
  highlight and show their tooltip, but they can't be selected or edited. A press
  anywhere inside a placement's frame (on its nodes or empty space) selects and
  drags the whole placement; the host's own nodes, notes and links inside the
  frame still take the click first. Double-click inside the frame to open the
  cluster. Link to a placed
  node by dropping one of the host's own nodes onto it, or with `N` while hovering
  it. Two nodes inside the same placement can't be linked from the host, because
  that would be a cluster-internal link. In Preview every node is clickable.
- **Never-reused ids** (`seq` counters) mean a deleted cluster node can never be
  silently replaced by a new one that inherits a host's links.
- **Broken links.** A host edge whose endpoint no longer resolves is kept on
  disk, its surviving end is ringed red, and it is listed in the inspector to
  remove. It is never auto-deleted.
- **Cycles.** Placing a tree into itself, directly or transitively, is refused
  by `canPlace`, and `flattenTree` also guards against cycles.
- **Detach** turns a placement into plain copied nodes with fresh ids,
  rewriting host links onto the copies.
- **Deleting a tree** that other trees place is refused, with the list of users.
- **Notes** of a placed cluster are not shown in the host.

## UI

A NavRail tool, **Talent Trees**, laid out like the GUI Editor: a collapsible
tree list on the left (search; TREES and CLUSTERS sections with hover create /
delete; unsaved dots; the rail icon toggles it), a Build/Preview segmented tab
bar (plus name, Place cluster, undo/redo, Save), a full-bleed dark SVG
star-chart canvas, and an inspector on the right.

- **Interactions** are ported from the forge: double-click to add or edit,
  `N`, drag-onto-node to link, `L`, shift-select/box, `1`/`2`/`3`, `S`, `T`,
  `Del`, `Ctrl+D`, `G`, `F`, `P`, and pan/zoom.
- **Snap to grid** (`G`) is on by default and remembered across sessions
  (localStorage `talents.grid`).
- **Saving** is manual (`Ctrl+S` / Save), per the editor's no-auto-save
  convention.
- **Undo** has one history over the whole document.

Engine: `src/lib/talentTree.ts` (pure, vitest-covered). UI:
`src/pages/talent-trees/`.

## Game data and export

A node carries three game-facing fields, edited in the inspector:

- **Discipline**: a `Discipline` name, or none.
- **Modifiers**: a flat list of `{mod, stat, scale, value, conditions}`. The game
  decides a modifier's stage from its flag (`FlagStage` in worlds-cpp
  `CombatTypes.cpp`), so the inspector shows which block each one lands in and
  the export groups them. Flags that need fields the inspector doesn't author
  (shape, repeat, auto-targets, element conversion, discipline override) are
  hidden from the picker and refused on export; use a keystone script.
- **Script** (keystones): the Lua script's logical asset name.

Every enum option comes from the Registry (`combatMods`, `modScales`,
`modConditions`, `disciplines`, `creatureStats`, `targetRelations`,
`combatTriggers`, `condSubjects`, plus `spellSchools` and `combatTags`), seeded
with the names the game's Lua enums register. The eight talent lists are built
in: shown read-only, never read from or written to `editor.registry.json`, so a
saved file can't mask an update. Values are stored as names, never numbers. Tag
conditions (ABILITY_TAG, HAS_EFFECT_TAG) are free-form, as in the game: they
suggest the Registry's combat tags plus the tags abilities, effects and biograms
already use, accept any other, and the export only warns on an unused one.

**Export** (toolbar) writes the open tree to `<gameInstallPath>/Data/talents.json`
via `export_talents`. It reads the live document, saved or not. Placed clusters
are flattened (path-qualified ids), notes and tints are dropped. The export is
refused, with a list, while any node has a problem the game would reject or warn
about, including a keystone script the asset manifest doesn't list (`modifierProblems` in `src/lib/talentExport.ts`). Output is 4-space JSON in
a fixed key order, so re-exporting unchanged data is byte-identical.

```jsonc
{
  "version": 1,
  "tree": "Full tree draft",
  "nodes": [{
    "id": "n70", "type": "notable", "name": "Opportunist", "description": "…",
    "x": 0, "y": 0,
    "discipline": "ROGUE",                 // optional
    "start": true, "startName": "Adaline", // optional, start points only
    "script": "keystone_x.lua",            // optional
    "baseModifiers": [ … ],                // optional; Preflight flags
    "outgoing": { "modifiers": [ … ] },    // optional
    "incoming": { "modifiers": [ … ] }     // optional
  }],
  "edges": [["n11", "n12"]]                // undirected, natural id order
}
```

A modifier is `{ "mod", "stat"? (CREATURE_STAT only), "scale"?, "value"?
(numeric flags only), "conditions"? }`; a condition is `{ "kind", "value"?,
"subject"? }`. Condition values: a list of names for ELEMENT, DISCIPLINE,
TARGET_RELATION, TRIGGER (any-of masks), ABILITY_TAG, HAS_EFFECT_TAG (tags) and
HAS_EFFECT (effect ids); a number for HEALTH_*, DISTANCE_* and CHANCE; none for
MOVED_THIS_TURN.
