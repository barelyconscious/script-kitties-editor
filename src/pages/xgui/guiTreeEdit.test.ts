import { describe, expect, it } from "vitest";
import type { GuiNode, GuiTag } from "../../lib/guiNode";
import type { GuiFolder } from "./guiTree";
import {
  addChild,
  allowedChildTags,
  canAddChild,
  canDuplicate,
  canMoveTo,
  componentPickItems,
  DEFAULT_TEXT_COLOR_NAME,
  duplicateNode,
  filterPickItems,
  findNode,
  makeChildNode,
  moveNode,
  nextAutoId,
  nodeLabel,
  nodePath,
  pruneNodes,
  removeNode,
  setNodeAttrs,
  treeNodePrimaryLabel,
} from "./guiTreeEdit";

function node(nodeId: string, tag: GuiTag, children: GuiNode[] = []): GuiNode {
  return { nodeId, tag, attrs: {}, children };
}

/** Child nodeIds under the node addressed by `parentId`, for terse assertions. */
function childIds(root: GuiNode, parentId: string): string[] {
  const parent = findNode(root, parentId);
  if (!parent) throw new Error(`no node ${parentId}`);
  return parent.children.map((c) => c.nodeId);
}

/** A node with explicit attrs, for label/attr-sensitive tests. */
function nodeWith(tag: GuiTag, attrs: Record<string, string>): GuiNode {
  return { nodeId: `${tag}-x`, tag, attrs, children: [] };
}

describe("nextAutoId — running auto-id for newly-added elements", () => {
  it("starts at 1 for the tag when no numeric ids exist", () => {
    const root = node("root", "View");
    expect(nextAutoId(root, "Panel")).toBe("Panel1");
    expect(nextAutoId(root, "Text")).toBe("Text1");
  });

  it("uses ONE running counter shared across tags (Panel1 then Text2)", () => {
    const root: GuiNode = {
      nodeId: "root",
      tag: "View",
      attrs: { id: "view" },
      children: [nodeWith("Panel", { id: "Panel1" })],
    };
    // The highest trailing number anywhere is 1, so the next id — whatever tag —
    // is …2, matching the intended Panel1 / Text2 sequence.
    expect(nextAutoId(root, "Text")).toBe("Text2");
  });

  it("scans the WHOLE tree and out-numbers the highest trailing number", () => {
    const root: GuiNode = {
      nodeId: "root",
      tag: "View",
      attrs: { id: "view" },
      children: [
        nodeWith("Panel", { id: "Panel1" }),
        {
          nodeId: "p2",
          tag: "Panel",
          attrs: { id: "Panel2" },
          children: [nodeWith("Text", { id: "Text7" })],
        },
      ],
    };
    expect(nextAutoId(root, "Panel")).toBe("Panel8");
  });

  it("ignores ids that don't end in a number (renamed ids never seed a collision)", () => {
    const root: GuiNode = {
      nodeId: "root",
      tag: "View",
      attrs: { id: "view" },
      children: [nodeWith("Panel", { id: "healthBar" }), nodeWith("Text", { id: "title" })],
    };
    expect(nextAutoId(root, "Panel")).toBe("Panel1");
  });

  it("respects an explicit numbered id so the next auto-id won't collide with it", () => {
    const root: GuiNode = {
      nodeId: "root",
      tag: "View",
      attrs: { id: "view" },
      children: [nodeWith("Panel", { id: "Panel7" })],
    };
    expect(nextAutoId(root, "Panel")).toBe("Panel8");
  });
});

describe("allowedChildTags / canAddChild — element rules (children-aware)", () => {
  it("an empty View accepts the box elements and a GridLayout", () => {
    expect(allowedChildTags(node("v", "View"))).toEqual([
      "Panel",
      "Text",
      "Component",
      "Glyph",
      "PromptBar",
      "Stack",
      "List",
      "GridLayout",
    ]);
  });

  it("an empty Panel accepts boxes plus a GridLayout", () => {
    const panel = node("p", "Panel");
    expect(allowedChildTags(panel)).toEqual([
      "Panel",
      "Text",
      "Component",
      "Glyph",
      "PromptBar",
      "Stack",
      "List",
      "GridLayout",
    ]);
  });

  it("a Glyph holds children like a Panel (component_prompt.xml nests its label)", () => {
    expect(allowedChildTags(node("g", "Glyph"))).toEqual(allowedChildTags(node("p", "Panel")));
  });

  it("a PromptBar offers only Prompt, and a Prompt is a leaf", () => {
    expect(allowedChildTags(node("b", "PromptBar"))).toEqual(["Prompt"]);
    expect(allowedChildTags(node("p", "Prompt"))).toEqual([]);
    expect(canAddChild(node("v", "View"), "Prompt")).toBe(false);
    expect(canAddChild(node("p", "Panel"), "Prompt")).toBe(false);
  });

  it("Text is a leaf — no children (nesting under a Text is a runtime parse error)", () => {
    const text = node("t", "Text");
    expect(allowedChildTags(text)).toEqual([]);
    expect(canAddChild(text, "Panel")).toBe(false);
    expect(canAddChild(text, "Text")).toBe(false);
    expect(canAddChild(text, "Component")).toBe(false);
    expect(canAddChild(text, "GridLayout")).toBe(false);
  });

  it("Component cannot have children", () => {
    expect(allowedChildTags(node("c", "Component"))).toEqual([]);
    expect(canAddChild(node("c", "Component"), "Panel")).toBe(false);
  });

  it("View is never offered as a child of anything (top-level only)", () => {
    const tags: GuiTag[] = [
      "View",
      "Panel",
      "Text",
      "Component",
      "GridLayout",
      "Glyph",
      "PromptBar",
      "Prompt",
      "Stack",
    ];
    for (const tag of tags) {
      expect(allowedChildTags(node("x", tag))).not.toContain("View");
    }
  });

  it("a Panel/View that ALREADY contains a GridLayout no longer offers GridLayout", () => {
    const panelWithGrid = node("p", "Panel", [node("g", "GridLayout")]);
    const boxes = ["Panel", "Text", "Component", "Glyph", "PromptBar", "Stack", "List"];
    expect(allowedChildTags(panelWithGrid)).toEqual(boxes);
    expect(canAddChild(panelWithGrid, "GridLayout")).toBe(false);

    const viewWithGrid = node("v", "View", [node("g", "GridLayout")]);
    expect(allowedChildTags(viewWithGrid)).toEqual(boxes);
    expect(canAddChild(viewWithGrid, "GridLayout")).toBe(false);
  });

  it("an EMPTY GridLayout offers its single child tags (Panel, Text, Component, Glyph, Stack)", () => {
    expect(allowedChildTags(node("g", "GridLayout"))).toEqual([
      "Panel",
      "Text",
      "Component",
      "Glyph",
      "Stack",
    ]);
  });

  it("a Stack holds the boxes but never a GridLayout (its cells would become Stack children)", () => {
    expect(allowedChildTags(node("s", "Stack"))).toEqual([
      "Panel",
      "Text",
      "Component",
      "Glyph",
      "PromptBar",
      "Stack",
      "List",
    ]);
    expect(canAddChild(node("s", "Stack"), "GridLayout")).toBe(false);
  });

  it("a List offers one cell template and one <Empty>, each only while it has none", () => {
    const template = ["Panel", "Text", "Component", "Glyph", "Stack"];
    expect(allowedChildTags(node("l", "List"))).toEqual([...template, "Empty"]);
    expect(allowedChildTags(node("l", "List", [node("p", "Panel")]))).toEqual(["Empty"]);
    expect(allowedChildTags(node("l", "List", [node("e", "Empty")]))).toEqual(template);
    expect(allowedChildTags(node("l", "List", [node("p", "Panel"), node("e", "Empty")]))).toEqual(
      [],
    );
  });

  it("an <Empty> holds boxes like a Panel, but no GridLayout", () => {
    expect(allowedChildTags(node("e", "Empty"))).not.toContain("GridLayout");
    expect(allowedChildTags(node("e", "Empty"))).toContain("Text");
  });

  it("a GridLayout that already has a child offers NOTHING (no +)", () => {
    const gridWithChild = node("g", "GridLayout", [node("p", "Panel")]);
    expect(allowedChildTags(gridWithChild)).toEqual([]);
    expect(canAddChild(gridWithChild, "Panel")).toBe(false);
  });

  it("never offers a nested GridLayout under a GridLayout", () => {
    expect(allowedChildTags(node("g", "GridLayout"))).not.toContain("GridLayout");
  });
});

describe("nodeLabel — tree row labeling", () => {
  it("labels a tag by its trimmed id", () => {
    expect(nodeLabel(nodeWith("Panel", { id: "  stats " })).secondary).toBe("stats");
    expect(nodeLabel(nodeWith("View", { id: "view" }))).toEqual({ tag: "View", secondary: "view" });
  });

  it("gives a node with no id a null secondary label", () => {
    expect(nodeLabel(nodeWith("Panel", {})).secondary).toBeNull();
    expect(nodeLabel(nodeWith("Text", { id: "  " })).secondary).toBeNull();
  });
});

describe("treeNodePrimaryLabel — id-as-identity tree label", () => {
  it("labels a node by its trimmed id (replacing the tag name)", () => {
    expect(treeNodePrimaryLabel(nodeWith("Panel", { id: " Panel1 " }))).toEqual({
      text: "Panel1",
      placeholder: false,
    });
  });

  it("falls back to the bare tag name when a node has no id", () => {
    expect(treeNodePrimaryLabel(nodeWith("Panel", {}))).toEqual({
      text: "Panel",
      placeholder: false,
    });
    expect(treeNodePrimaryLabel(nodeWith("Text", { id: "  " }))).toEqual({
      text: "Text",
      placeholder: false,
    });
  });
});

describe("makeChildNode", () => {
  it("mints a fresh, unique nodeId per node", () => {
    const a = makeChildNode("Panel");
    const b = makeChildNode("Panel");
    expect(a.nodeId).not.toBe(b.nodeId);
  });

  it("Panel gets default geometry and no children", () => {
    const n = makeChildNode("Panel");
    expect(n.tag).toBe("Panel");
    expect(n.attrs.position).toBe("0,0,0,0");
    // Fills its parent by default (100% relative, no pixel offset).
    expect(n.attrs.size).toBe("1,1,0,0");
    expect(n.children).toEqual([]);
  });

  it("Text gets placeholder text so it paints", () => {
    expect(makeChildNode("Text").attrs.text).toBe("Text");
  });

  it("Text is seeded with the default palette text color", () => {
    expect(makeChildNode("Text").attrs.color).toBe(DEFAULT_TEXT_COLOR_NAME);
  });

  it("Component carries the chosen src basename and stays childless", () => {
    const n = makeChildNode("Component", "bag_slot");
    expect(n.attrs.src).toBe("bag_slot");
    expect(n.children).toEqual([]);
  });

  it("Component defaults src to empty when none supplied", () => {
    expect(makeChildNode("Component").attrs.src).toBe("");
  });

  it("does NOT auto-set the local id attribute (user chooses it in Properties)", () => {
    expect(makeChildNode("Panel").attrs.id).toBeUndefined();
  });

  it("GridLayout gets rows=1/columns=1, no id, and no geometry", () => {
    const n = makeChildNode("GridLayout");
    expect(n.tag).toBe("GridLayout");
    expect(n.attrs).toEqual({ rows: "1", columns: "1" });
    expect(n.attrs.id).toBeUndefined();
    expect(n.attrs.position).toBeUndefined();
    expect(n.attrs.size).toBeUndefined();
    expect(n.children).toEqual([]);
  });

  it("omits default position/size for a child created UNDER a GridLayout", () => {
    const panel = makeChildNode("Panel", undefined, "GridLayout");
    expect(panel.attrs.position).toBeUndefined();
    expect(panel.attrs.size).toBeUndefined();
    expect(panel.attrs).toEqual({});

    const text = makeChildNode("Text", undefined, "GridLayout");
    expect(text.attrs.position).toBeUndefined();
    expect(text.attrs.size).toBeUndefined();
    // Geometry is dropped under a grid, but the presentational color still seeds.
    expect(text.attrs).toEqual({ text: "Text", color: DEFAULT_TEXT_COLOR_NAME });

    const comp = makeChildNode("Component", "bag_slot", "GridLayout");
    expect(comp.attrs.position).toBeUndefined();
    expect(comp.attrs.size).toBeUndefined();
    expect(comp.attrs).toEqual({ src: "bag_slot" });
  });

  it("keeps default geometry for a child created under a non-grid parent", () => {
    const panel = makeChildNode("Panel", undefined, "View");
    expect(panel.attrs.position).toBe("0,0,0,0");
    expect(panel.attrs.size).toBeDefined();
  });
});

describe("addChild — immutable tree mutation", () => {
  it("appends the child under the matching node", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    const child = makeChildNode("Text");
    const next = addChild(root, "a", child);
    const a = next.children[0];
    expect(a.children).toHaveLength(1);
    expect(a.children[0]).toBe(child);
  });

  it("appends to the root itself when the root is the parent", () => {
    const root = node("root", "View");
    const child = makeChildNode("Panel");
    const next = addChild(root, "root", child);
    expect(next.children).toEqual([child]);
    expect(next).not.toBe(root); // fresh root
  });

  it("appends as the LAST child (preserves order)", () => {
    const root = node("root", "View", [node("a", "Panel"), node("b", "Text")]);
    const child = makeChildNode("Panel");
    const next = addChild(root, "root", child);
    expect(next.children.map((c) => c.nodeId)).toEqual(["a", "b", child.nodeId]);
  });

  it("reaches a deeply nested parent", () => {
    const root = node("root", "View", [node("a", "Panel", [node("b", "Panel")])]);
    const child = makeChildNode("Text");
    const next = addChild(root, "b", child);
    expect(next.children[0].children[0].children[0]).toBe(child);
  });

  it("returns the SAME root reference (no-op) when the parent is not found", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    expect(addChild(root, "missing", makeChildNode("Panel"))).toBe(root);
  });

  it("reuses untouched sibling subtrees by reference", () => {
    const sibling = node("sib", "Panel", [node("deep", "Text")]);
    const root = node("root", "View", [node("a", "Panel"), sibling]);
    const next = addChild(root, "a", makeChildNode("Text"));
    // The sibling branch was not on the mutation path — reused as-is.
    expect(next.children[1]).toBe(sibling);
    // The mutated branch is a fresh object.
    expect(next.children[0]).not.toBe(root.children[0]);
  });

  it("does not mutate the original tree", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    addChild(root, "a", makeChildNode("Text"));
    expect(root.children[0].children).toEqual([]);
  });
});

describe("setNodeAttrs — immutable attr replace", () => {
  function attrNode(
    nodeId: string,
    tag: GuiTag,
    attrs: Record<string, string>,
    children: GuiNode[] = [],
  ): GuiNode {
    return { nodeId, tag, attrs, children };
  }

  it("replaces the matching node's attrs, preserving tag/nodeId/children", () => {
    const child = attrNode("c", "Text", {});
    const root = attrNode("root", "View", { id: "view" }, [
      attrNode("a", "Panel", { id: "old" }, [child]),
    ]);
    const next = setNodeAttrs(root, "a", { id: "new", position: "0,0,0,0" });
    const a = next.children[0];
    expect(a.attrs).toEqual({ id: "new", position: "0,0,0,0" });
    expect(a.tag).toBe("Panel");
    expect(a.nodeId).toBe("a");
    expect(a.children[0]).toBe(child); // untouched subtree reused
  });

  it("replaces the root's attrs when the root matches", () => {
    const root = attrNode("root", "View", { id: "view" });
    const next = setNodeAttrs(root, "root", { id: "view", controller: "x.lua" });
    expect(next.attrs).toEqual({ id: "view", controller: "x.lua" });
    expect(next).not.toBe(root);
  });

  it("returns the SAME root reference (no-op) when the node is not found", () => {
    const root = attrNode("root", "View", {}, [attrNode("a", "Panel", {})]);
    expect(setNodeAttrs(root, "missing", { id: "x" })).toBe(root);
  });

  it("reuses untouched sibling subtrees by reference", () => {
    const sib = attrNode("sib", "Panel", { id: "sib" });
    const root = attrNode("root", "View", {}, [attrNode("a", "Panel", { id: "a" }), sib]);
    const next = setNodeAttrs(root, "a", { id: "changed" });
    expect(next.children[1]).toBe(sib);
    expect(next.children[0]).not.toBe(root.children[0]);
  });

  it("does not mutate the original node's attrs", () => {
    const root = attrNode("root", "View", {}, [attrNode("a", "Panel", { id: "a" })]);
    setNodeAttrs(root, "a", { id: "b" });
    expect(root.children[0].attrs).toEqual({ id: "a" });
  });
});

describe("removeNode — immutable detach (tree delete)", () => {
  it("removes a matching child, preserving sibling order", () => {
    const root = node("root", "View", [
      node("e1", "Panel"),
      node("e2", "Panel"),
      node("e3", "Panel"),
    ]);
    const next = removeNode(root, "e2");
    expect(next.children.map((c) => c.nodeId)).toEqual(["e1", "e3"]);
  });

  it("removes a deeply nested node", () => {
    const root = node("root", "View", [node("a", "Panel", [node("b", "Text")])]);
    const next = removeNode(root, "b");
    expect(next.children[0].children).toEqual([]);
  });

  it("never removes the root itself (returns the SAME reference)", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    expect(removeNode(root, "root")).toBe(root);
  });

  it("returns the SAME root reference (no-op) when the node is not found", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    expect(removeNode(root, "missing")).toBe(root);
  });

  it("reuses untouched sibling subtrees by reference", () => {
    const sib = node("sib", "Panel", [node("deep", "Text")]);
    const root = node("root", "View", [node("a", "Panel", [node("target", "Text")]), sib]);
    const next = removeNode(root, "target");
    // The sibling branch was not on the removal path — reused as-is.
    expect(next.children[1]).toBe(sib);
    // The mutated branch is a fresh object.
    expect(next.children[0]).not.toBe(root.children[0]);
  });

  it("does not mutate the original tree", () => {
    const root = node("root", "View", [node("a", "Panel"), node("b", "Text")]);
    removeNode(root, "b");
    expect(root.children.map((c) => c.nodeId)).toEqual(["a", "b"]);
  });
});

describe("pruneNodes — multi-node render-only prune (editor visibility)", () => {
  it("drops every listed node AND its subtree, keeping the rest in order", () => {
    const root = node("root", "View", [
      node("a", "Panel", [node("a1", "Text")]),
      node("b", "Panel"),
      node("c", "Panel"),
    ]);
    const next = pruneNodes(root, new Set(["a", "c"]));
    expect(next.children.map((n) => n.nodeId)).toEqual(["b"]);
  });

  it("prunes a deeply nested node without touching its siblings", () => {
    const root = node("root", "View", [node("a", "Panel", [node("x", "Text"), node("y", "Text")])]);
    const next = pruneNodes(root, new Set(["x"]));
    expect(next.children[0].children.map((n) => n.nodeId)).toEqual(["y"]);
  });

  it("returns the SAME root reference when nothing is hidden (empty set or no match)", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    expect(pruneNodes(root, new Set())).toBe(root);
    expect(pruneNodes(root, new Set(["missing"]))).toBe(root);
  });

  it("reuses untouched sibling subtrees by reference; does not mutate the original", () => {
    const sib = node("sib", "Panel", [node("deep", "Text")]);
    const root = node("root", "View", [node("a", "Panel", [node("t", "Text")]), sib]);
    const next = pruneNodes(root, new Set(["t"]));
    expect(next.children[1]).toBe(sib);
    expect(root.children[0].children.map((n) => n.nodeId)).toEqual(["t"]); // original intact
  });
});

describe("nodePath", () => {
  it("returns the root→target chain", () => {
    const target = node("deep", "Text");
    const root = node("root", "View", [node("a", "Panel", [target])]);
    const path = nodePath(root, "deep");
    expect(path?.map((n) => n.nodeId)).toEqual(["root", "a", "deep"]);
  });

  it("returns just the root when the root is the target", () => {
    const root = node("root", "View");
    expect(nodePath(root, "root")).toEqual([root]);
  });

  it("returns null when the node is absent", () => {
    expect(nodePath(node("root", "View"), "nope")).toBeNull();
  });
});

describe("findNode", () => {
  it("finds the root", () => {
    const root = node("root", "View");
    expect(findNode(root, "root")).toBe(root);
  });

  it("finds a nested node", () => {
    const target = node("deep", "Text");
    const root = node("root", "View", [node("a", "Panel", [target])]);
    expect(findNode(root, "deep")).toBe(target);
  });

  it("returns null when absent", () => {
    expect(findNode(node("root", "View"), "nope")).toBeNull();
  });
});

describe("componentPickItems / filterPickItems", () => {
  const tree: GuiFolder = {
    name: "",
    path: "",
    folders: [
      {
        name: "widgets",
        path: "widgets",
        folders: [],
        components: [
          {
            name: "bag_slot",
            fileName: "bag_slot.xml",
            path: "widgets/bag_slot.xml",
            kind: "widget",
            controllerFileName: null,
          },
        ],
      },
    ],
    components: [
      {
        name: "battle",
        fileName: "battle.xml",
        path: "battle.xml",
        kind: "view",
        controllerFileName: null,
      },
    ],
  };

  it("spans the whole tree and sorts by basename", () => {
    const items = componentPickItems(tree);
    expect(items.map((i) => i.name)).toEqual(["bag_slot", "battle"]);
  });

  it("carries the folder hint (root is empty string)", () => {
    const items = componentPickItems(tree);
    expect(items.find((i) => i.name === "bag_slot")?.folder).toBe("widgets");
    expect(items.find((i) => i.name === "battle")?.folder).toBe("");
  });

  it("filters by basename substring (case-insensitive)", () => {
    const items = componentPickItems(tree);
    expect(filterPickItems(items, "BAG").map((i) => i.name)).toEqual(["bag_slot"]);
  });

  it("filters by folder hint too", () => {
    const items = componentPickItems(tree);
    expect(filterPickItems(items, "widgets").map((i) => i.name)).toEqual(["bag_slot"]);
  });

  it("returns the full list for an empty query", () => {
    const items = componentPickItems(tree);
    expect(filterPickItems(items, "  ")).toEqual(items);
  });
});

describe("moveNode — immutable re-parent / reorder", () => {
  // A flat View with four Panel siblings, for reorder-within-parent cases.
  const flat = (): GuiNode =>
    node("root", "View", [
      node("a", "Panel"),
      node("b", "Panel"),
      node("c", "Panel"),
      node("d", "Panel"),
    ]);

  it("reorders EARLIER within a parent (index in the current array)", () => {
    // Move d (idx 3) to index 1 → before b.
    const next = moveNode(flat(), "d", "root", 1);
    expect(childIds(next, "root")).toEqual(["a", "d", "b", "c"]);
  });

  it("reorders LATER within a parent, handling the remove-then-insert shift", () => {
    // Move a (idx 0) to index 2 (current-array slot of c) → a lands before c.
    const next = moveNode(flat(), "a", "root", 2);
    expect(childIds(next, "root")).toEqual(["b", "a", "c", "d"]);
  });

  it("appends within a parent when index is the current length (later move)", () => {
    // Move b (idx 1) to index 4 (== length) → append.
    const next = moveNode(flat(), "b", "root", 4);
    expect(childIds(next, "root")).toEqual(["a", "c", "d", "b"]);
  });

  it("clamps an over-large index to append", () => {
    const next = moveNode(flat(), "a", "root", 99);
    expect(childIds(next, "root")).toEqual(["b", "c", "d", "a"]);
  });

  it("is a NO-OP (same root reference) when the node would land on its own slot", () => {
    const root = flat();
    // Move b (idx 1) to index 1 (before itself) and to index 2 (before c) — both
    // leave b exactly where it is.
    expect(moveNode(root, "b", "root", 1)).toBe(root);
    expect(moveNode(root, "b", "root", 2)).toBe(root);
  });

  it("re-parents a node ACROSS parents at the requested index", () => {
    const root = node("root", "View", [
      node("p1", "Panel", [node("x", "Text"), node("y", "Text")]),
      node("p2", "Panel", [node("z", "Text")]),
    ]);
    // Move x out of p1 and into p2 at index 0 → before z.
    const next = moveNode(root, "x", "p2", 0);
    expect(childIds(next, "p1")).toEqual(["y"]);
    expect(childIds(next, "p2")).toEqual(["x", "z"]);
  });

  it("moves the WHOLE subtree and preserves its node objects (nodeIds survive)", () => {
    const grandchild = node("gc", "Text");
    const movingSubtree = node("p1", "Panel", [grandchild]);
    const root = node("root", "View", [movingSubtree, node("p2", "Panel")]);
    const next = moveNode(root, "p1", "p2", 0);
    const moved = findNode(next, "p1");
    // Same object identity for the moved subtree AND its descendant.
    expect(moved).toBe(movingSubtree);
    expect(moved?.children[0]).toBe(grandchild);
    expect(childIds(next, "p2")).toEqual(["p1"]);
  });

  it("re-parents a node UP to an ancestor (target unaffected by the removal)", () => {
    const root = node("root", "View", [
      node("p1", "Panel", [node("inner", "Panel", [node("t", "Text")])]),
    ]);
    // Move t up two levels to become a child of root at index 0.
    const next = moveNode(root, "t", "root", 0);
    expect(childIds(next, "root")).toEqual(["t", "p1"]);
    expect(childIds(next, "inner")).toEqual([]);
  });

  it("does not mutate the original tree", () => {
    const root = flat();
    moveNode(root, "a", "root", 3);
    expect(childIds(root, "root")).toEqual(["a", "b", "c", "d"]);
  });

  it("is a no-op for the root, an unknown node, an unknown target, or a cycle", () => {
    const root = node("root", "View", [node("p", "Panel", [node("t", "Text")])]);
    expect(moveNode(root, "root", "p", 0)).toBe(root); // root immovable
    expect(moveNode(root, "ghost", "p", 0)).toBe(root); // unknown node
    expect(moveNode(root, "t", "ghost", 0)).toBe(root); // unknown target
    expect(moveNode(root, "p", "p", 0)).toBe(root); // self-target
    expect(moveNode(root, "p", "t", 0)).toBe(root); // into own descendant
  });
});

describe("canMoveTo — drop-legality predicate", () => {
  it("rejects moving the root", () => {
    const root = node("root", "View", [node("p", "Panel")]);
    expect(canMoveTo(root, "root", "p")).toBe(false);
  });

  it("rejects a self-target and a deep-descendant target (cycle)", () => {
    const root = node("root", "View", [
      node("p", "Panel", [node("inner", "Panel", [node("t", "Text")])]),
    ]);
    expect(canMoveTo(root, "p", "p")).toBe(false); // into itself
    expect(canMoveTo(root, "p", "inner")).toBe(false); // into a child
    expect(canMoveTo(root, "p", "t")).toBe(false); // into a deep descendant
  });

  it("allows an ordinary re-parent into a Panel", () => {
    const root = node("root", "View", [
      node("p1", "Panel", [node("t", "Text")]),
      node("p2", "Panel"),
    ]);
    expect(canMoveTo(root, "t", "p2")).toBe(true);
  });

  it("allows reordering a GridLayout within its OWN parent (self-exclusion)", () => {
    // The View already holds this grid; a same-parent reorder must not fail the
    // one-grid-per-container rule against the grid ITSELF.
    const root = node("root", "View", [node("g", "GridLayout"), node("p", "Panel")]);
    expect(canMoveTo(root, "g", "root")).toBe(true);
  });

  it("rejects moving a GridLayout into a container that ALREADY has a different grid", () => {
    const root = node("root", "View", [
      node("g1", "GridLayout"),
      node("p", "Panel", [node("g2", "GridLayout")]),
    ]);
    // p already has g2, so g1 cannot join it (one grid per container).
    expect(canMoveTo(root, "g1", "p")).toBe(false);
  });

  it("allows moving a Panel into an EMPTY grid but not an OCCUPIED one", () => {
    const root = node("root", "View", [
      node("panelA", "Panel"),
      node("empty", "GridLayout"),
      node("full", "GridLayout", [node("kid", "Panel")]),
    ]);
    expect(canMoveTo(root, "panelA", "empty")).toBe(true);
    expect(canMoveTo(root, "panelA", "full")).toBe(false);
  });

  it("rejects any child under a leaf (Text / Component)", () => {
    const root = node("root", "View", [
      node("t", "Text"),
      node("c", "Component"),
      node("p", "Panel"),
    ]);
    expect(canMoveTo(root, "p", "t")).toBe(false);
    expect(canMoveTo(root, "p", "c")).toBe(false);
  });

  it("rejects an unknown node or an unknown target", () => {
    const root = node("root", "View", [node("p", "Panel")]);
    expect(canMoveTo(root, "ghost", "root")).toBe(false);
    expect(canMoveTo(root, "p", "ghost")).toBe(false);
  });
});

describe("duplicateNode — clone a subtree as the next sibling", () => {
  /** A node with an authored `id` (or none when `id` is null), for id-suffix tests. */
  function idNode(
    nodeId: string,
    tag: GuiTag,
    id: string | null,
    children: GuiNode[] = [],
  ): GuiNode {
    return { nodeId, tag, attrs: id ? { id } : {}, children };
  }

  /** Every nodeId in a subtree, root-first, for disjointness assertions. */
  function collectNodeIds(n: GuiNode): string[] {
    return [n.nodeId, ...n.children.flatMap(collectNodeIds)];
  }

  it("inserts the clone as the original's NEXT sibling (index + 1)", () => {
    const root = node("root", "View", [node("a", "Panel"), node("b", "Panel"), node("c", "Panel")]);
    const ids = childIds(duplicateNode(root, "b"), "root");
    // a, b, <clone of b>, c — the clone sits right after b.
    expect(ids).toHaveLength(4);
    expect(ids[0]).toBe("a");
    expect(ids[1]).toBe("b");
    expect(ids[3]).toBe("c");
    expect(ids[2]).not.toBe("b"); // a fresh node, not the original
  });

  it("appends the clone when the original is the LAST child", () => {
    const root = node("root", "View", [node("a", "Panel"), node("b", "Panel")]);
    const ids = childIds(duplicateNode(root, "b"), "root");
    expect(ids.slice(0, 2)).toEqual(["a", "b"]);
    expect(ids).toHaveLength(3); // clone appended
  });

  it("clones the WHOLE subtree (the clone mirrors the original's shape)", () => {
    const root = node("root", "View", [
      node("p", "Panel", [node("t1", "Text"), node("t2", "Text")]),
    ]);
    const clone = duplicateNode(root, "p").children[1];
    expect(clone.tag).toBe("Panel");
    expect(clone.children.map((c) => c.tag)).toEqual(["Text", "Text"]);
  });

  it("is a no-op (SAME reference) for the root and an unknown node", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    expect(duplicateNode(root, "root")).toBe(root);
    expect(duplicateNode(root, "missing")).toBe(root);
  });

  it("reuses untouched subtrees — including the ORIGINAL — by reference", () => {
    const sib = node("sib", "Panel", [node("deep", "Text")]);
    const original = node("orig", "Panel", [node("inner", "Text")]);
    const root = node("root", "View", [original, sib]);
    const next = duplicateNode(root, "orig");
    // Children are now [orig, clone, sib]; the original and the sibling are untouched.
    expect(next.children[0]).toBe(original);
    expect(next.children[2]).toBe(sib);
    // The clone is a fresh object.
    expect(next.children[1]).not.toBe(original);
  });

  it("does not mutate the original tree", () => {
    const root = node("root", "View", [node("a", "Panel")]);
    duplicateNode(root, "a");
    expect(childIds(root, "root")).toEqual(["a"]);
  });

  it("re-mints a FRESH nodeId at every level of the clone (disjoint from the source)", () => {
    const root = node("root", "View", [
      node("p", "Panel", [node("t1", "Text"), node("t2", "Text", [node("t3", "Text")])]),
    ]);
    const next = duplicateNode(root, "p");
    const source = next.children[0]; // the untouched original
    const clone = next.children[1];
    const srcIds = collectNodeIds(source);
    const cloneIds = collectNodeIds(clone);
    // Same shape → same node count.
    expect(cloneIds).toHaveLength(srcIds.length);
    // Every clone nodeId is fresh — none overlaps the source.
    expect(cloneIds.some((id) => srcIds.includes(id))).toBe(false);
    // And the clone's own nodeIds are internally unique.
    expect(new Set(cloneIds).size).toBe(cloneIds.length);
  });

  it("re-suffixes every id-bearing node's authored id to {id}-copy", () => {
    const root = idNode("root", "View", "view", [
      idNode("p", "Panel", "Panel1", [idNode("t", "Text", "Text2")]),
    ]);
    const clone = duplicateNode(root, "p").children[1];
    expect(clone.attrs.id).toBe("Panel1-copy");
    expect(clone.children[0].attrs.id).toBe("Text2-copy");
  });

  it("disambiguates -copy-2, -copy-3 on collision with the EXISTING tree", () => {
    const root = idNode("root", "View", "view", [
      idNode("p", "Panel", "Panel1"),
      idNode("pc", "Panel", "Panel1-copy"),
    ]);
    // Panel1-copy already exists → the clone of Panel1 becomes Panel1-copy-2.
    const next = duplicateNode(root, "p");
    expect(next.children[1].attrs.id).toBe("Panel1-copy-2");

    // Add Panel1-copy-2 too, and the next duplication climbs to -copy-3.
    const root2 = idNode("root", "View", "view", [
      idNode("p", "Panel", "Panel1"),
      idNode("pc", "Panel", "Panel1-copy"),
      idNode("pc2", "Panel", "Panel1-copy-2"),
    ]);
    expect(duplicateNode(root2, "p").children[1].attrs.id).toBe("Panel1-copy-3");
  });

  it("keeps clone ids unique against OTHER newly-minted clone ids", () => {
    // Two descendants share the base id "Dup" — cloning the wrapper, the first
    // becomes Dup-copy and the second must consult the ids minted so far and land on
    // Dup-copy-2 rather than colliding.
    const root = idNode("root", "View", "view", [
      idNode("wrap", "Panel", "wrap", [idNode("a", "Panel", "Dup"), idNode("b", "Panel", "Dup")]),
    ]);
    const clone = duplicateNode(root, "wrap").children[1];
    expect(clone.children.map((c) => c.attrs.id)).toEqual(["Dup-copy", "Dup-copy-2"]);
  });

  it("leaves id-less nodes (GridLayout) unchanged while suffixing their id-bearing kids", () => {
    const root = idNode("root", "View", "view", [
      idNode("p", "Panel", "Panel1", [
        {
          nodeId: "g",
          tag: "GridLayout",
          attrs: { rows: "1", columns: "1" },
          children: [idNode("cell", "Panel", "Cell1")],
        },
      ]),
    ]);
    const clone = duplicateNode(root, "p").children[1];
    const grid = clone.children[0];
    expect(grid.tag).toBe("GridLayout");
    // No id was injected onto the id-less GridLayout.
    expect(grid.attrs).toEqual({ rows: "1", columns: "1" });
    // But its id-bearing child was suffixed.
    expect(grid.children[0].attrs.id).toBe("Cell1-copy");
  });

  it("duplicates an id-less node, copying its attrs verbatim and minting a fresh nodeId", () => {
    const panel: GuiNode = {
      nodeId: "e",
      tag: "Panel",
      attrs: { position: "0,0,0,0", size: "1,1,0,0" },
      children: [],
    };
    const root = node("root", "View", [panel]);
    const clone = duplicateNode(root, "e").children[1];
    expect(clone.tag).toBe("Panel");
    expect(clone.attrs).toEqual({ position: "0,0,0,0", size: "1,1,0,0" }); // no id added
    expect(clone.nodeId).not.toBe("e");
  });
});

describe("canDuplicate — duplicate-legality predicate", () => {
  it("rejects the root <View> (no parent to hold a sibling)", () => {
    const root = node("root", "View", [node("p", "Panel")]);
    expect(canDuplicate(root, "root")).toBe(false);
  });

  it("rejects an unknown node", () => {
    const root = node("root", "View", [node("p", "Panel")]);
    expect(canDuplicate(root, "missing")).toBe(false);
  });

  it("allows an ordinary Panel/Text under a View or Panel", () => {
    const root = node("root", "View", [node("p", "Panel", [node("t", "Text")])]);
    expect(canDuplicate(root, "p")).toBe(true);
    expect(canDuplicate(root, "t")).toBe(true);
  });

  it("rejects the sole child of a GridLayout (a grid holds exactly one child)", () => {
    const root = node("root", "View", [node("g", "GridLayout", [node("cell", "Panel")])]);
    expect(canDuplicate(root, "cell")).toBe(false);
  });

  it("rejects a GridLayout whose parent already caps at one grid (no self-exclusion)", () => {
    // Duplicating g would add a SECOND grid under the View — unlike a move, the
    // original stays, so the clone is genuinely an illegal extra grid.
    const viewGrid = node("root", "View", [node("g", "GridLayout"), node("p", "Panel")]);
    expect(canDuplicate(viewGrid, "g")).toBe(false);

    const panelGrid = node("root", "View", [node("p", "Panel", [node("g", "GridLayout")])]);
    expect(canDuplicate(panelGrid, "g")).toBe(false);
  });
});

describe("step 3 elements in the tree", () => {
  it("a new Glyph gets a binding and a position, and leaves its size to the engine", () => {
    const glyph = makeChildNode("Glyph");
    expect(glyph.attrs).toEqual({ binding: "UI_SELECT", position: "0,0,0,0" });
    expect(makeChildNode("Glyph", undefined, "GridLayout").attrs).toEqual({ binding: "UI_SELECT" });
  });

  it("a new PromptBar comes with the shared bar's look and Select/Back prompts", () => {
    const bar = makeChildNode("PromptBar");
    expect(bar.attrs.hideWithMouse).toBe("true");
    expect(bar.children.map((c) => [c.tag, c.attrs.action, c.attrs.label])).toEqual([
      ["Prompt", "UI_SELECT", "Select"],
      ["Prompt", "UI_BACK", "Back"],
    ]);
    expect(new Set(bar.children.map((c) => c.nodeId)).size).toBe(2);
  });

  it("labels a Prompt row by its action and label", () => {
    const prompt = node("p", "Prompt");
    prompt.attrs = { action: "UI_BACK", label: "Back" };
    expect(treeNodePrimaryLabel(prompt)).toEqual({ text: "UI_BACK · Back", placeholder: false });
    prompt.attrs = {};
    expect(treeNodePrimaryLabel(prompt).text).toBe("Prompt");
  });
});
