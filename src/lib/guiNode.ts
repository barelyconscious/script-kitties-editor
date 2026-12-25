/**
 * GuiNode — the frontend's single source of truth for an open GUI component.
 *
 * The editor edits a parsed in-memory tree of {@link GuiNode}s; XML text is only
 * a serialization boundary (parse at load, serialize at save). Every editor
 * surface — tree, properties, preview, drag-writeback — reads and writes the
 * SAME node objects, joined by {@link GuiNode.nodeId}.
 *
 * This module is the model + parse + serialize ONLY. It does no semantic
 * interpretation of attribute values (tokens, palette names, position/size
 * fields are stored verbatim — those are render-time concerns) and no
 * rendering or UI.
 *
 * @see design/xgui_ta.md — "XML Elements", "Elements in more detail", and the
 *   worked `bag.xml` example, which the round-trip reproduces losslessly.
 */

/**
 * The element tags the editor models. `Glyph`, `PromptBar` and `Prompt` came with
 * the game's XGUI v2 step 3 (`GUILoader.cpp` `schema`): a `<Glyph>` is a Panel that
 * shows the button or key for its `binding`; a `<PromptBar>` is a Panel whose
 * `<Prompt action label/>` children the loader expands into glyph + label pairs.
 * `Stack` came with step 2a (`lld_viewport_layout.md` §4): an element that places its
 * children one after another. `List` and `Empty` came with step 4a (bindings LLD §5):
 * a `<List>` stamps its one template child per item of a bound collection, and shows
 * its optional `<Empty>` child (a Panel) while there are none.
 */
export type GuiTag =
  | "View"
  | "Panel"
  | "Text"
  | "Component"
  | "GridLayout"
  | "Glyph"
  | "PromptBar"
  | "Prompt"
  | "Stack"
  | "List"
  | "Empty";

/** The modeled tags, as a runtime set for parse-time validation. */
const KNOWN_TAGS = new Set<GuiTag>([
  "View",
  "Panel",
  "Text",
  "Component",
  "GridLayout",
  "Glyph",
  "PromptBar",
  "Prompt",
  "Stack",
  "List",
  "Empty",
]);

/**
 * Tags the parser ENCOUNTERS but deliberately IGNORES — dropped along with their
 * whole subtree at parse time, as if they were never in the XML. `<Event>` handling
 * moved entirely into the Lua controller (contract update 2026-07-11): the editor no
 * longer authors, reads, or preserves event registrations, so an `<Event>` in a
 * component's XML is skipped on load and is absent from the re-serialized file.
 */
const IGNORED_TAGS = new Set<string>(["Event"]);

/**
 * The tags a {@link GuiTag GridLayout} may wrap as its single child. The engine
 * stamps any element `AddChildElement` builds; the editor offers the box-producing
 * ones (a grid of prompt bars has no use).
 */
const GRID_CHILD_TAGS = new Set<GuiTag>(["Panel", "Text", "Component", "Glyph", "Stack"]);

/**
 * The tags that may hold a `<GridLayout>`. The engine reads a grid among any
 * Panel-built element's children (`GUILoader::GetPanel`), which includes `<Glyph>`.
 * Not `<Stack>`: its grid's cells would each become a separate Stack child, which the
 * game refuses (`CheckStackChild`); a grid goes in a sized Panel inside the Stack.
 */
const GRID_PARENT_TAGS = new Set<GuiTag | null>(["Panel", "View", "Glyph"]);

/**
 * How an element's opening tag was spaced in its file, so an unedited save keeps
 * attributes wrapped onto their own lines. Layout only: nothing reads it but
 * {@link serializeGui}.
 */
export type TagSpacing = {
  /** The column the tag's `<` sat in, which wrapped lines are indented relative to. */
  column: number;
  /** The whitespace before each attribute, by name; one that isn't here has one space. */
  attrs: Record<string, string>;
  /** The whitespace before the closing `>` or `/>`. */
  close: string;
};

/**
 * A single element in a GUI component tree.
 *
 * - `nodeId` is an editor-internal handle, minted at parse/create time, stable
 *   for the node's lifetime within a session, and NEVER serialized. It is
 *   distinct from the authored `id` attribute (which lives in `attrs.id`).
 * - `attrs` stores every attribute as a RAW VERBATIM string exactly as authored
 *   (`"0.5"`, `"{healthRatio}"`, `"TextDefault"`, `"1,0,0,5"`). Binding / literal
 *   / palette interpretation is a render-time concern, not stored state.
 */
export type GuiNode = {
  /** Editor-internal, stable for the node's lifetime; NOT serialized. */
  nodeId: string;
  tag: GuiTag;
  /** Raw authored attribute strings, in authored order, verbatim. */
  attrs: Record<string, string>;
  children: GuiNode[];
  /**
   * XML comments that sat directly before this element, raw (the text between
   * `<!--` and `-->`), in document order. Kept so saving a component doesn't drop
   * the notes authored in its XML. Absent when there are none.
   */
  comments?: string[];
  /**
   * XML comments after this element's last child, before its closing tag (or, on
   * an element with no children, inside its body). Absent when there are none.
   */
  trailingComments?: string[];
  /**
   * A blank line sat before this element (before its leading comments, when it has
   * any). Kept so a hand-spaced file (`dev/anim8_test.xml`) saves unchanged. Absent
   * when there was none.
   */
  blankBefore?: true;
  /** Absent when the tag is spaced as a new element's is: on one line, single spaces. */
  tagSpacing?: TagSpacing;
  /** Root only: XML comments after the closing `</View>`. Absent when there are none. */
  afterComments?: string[];
};

/** Monotonic counter backing {@link mintNodeId}; session-only. */
let nodeIdCounter = 0;

/**
 * Mint a fresh, session-only node id. Stable within a session, never
 * serialized. Exposed so editor surfaces that create nodes (add-child, paste)
 * mint ids the same way parse does.
 */
export function mintNodeId(): string {
  nodeIdCounter += 1;
  return `n${nodeIdCounter}`;
}

/**
 * `node` with its attributes replaced. An attribute that's gone takes its
 * {@link TagSpacing} with it, so adding it again later puts it on the line before.
 */
export function withNodeAttrs(node: GuiNode, attrs: Record<string, string>): GuiNode {
  if (!node.tagSpacing) return { ...node, attrs };
  const kept = Object.entries(node.tagSpacing.attrs).filter(([name]) => name in attrs);
  return {
    ...node,
    attrs,
    tagSpacing: { ...node.tagSpacing, attrs: Object.fromEntries(kept) },
  };
}

/** An error raised when XML cannot be parsed into a valid GuiNode tree. */
export class GuiParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GuiParseError";
  }
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

/** `blankBefore`: the whitespace before the token held a blank line. */
type Token =
  | {
      kind: "open";
      tag: string;
      attrs: Record<string, string>;
      spacing?: TagSpacing;
      selfClosing: boolean;
      blankBefore: boolean;
    }
  | { kind: "close"; tag: string }
  | { kind: "comment"; text: string; blankBefore: boolean };

const NAME_START = /[A-Za-z_:]/;
const NAME_CHAR = /[A-Za-z0-9_:.-]/;

/**
 * Tokenize the XML into a flat stream of open/close element and comment tokens.
 * XML declarations and processing instructions are skipped. GUI components are
 * pure element trees (no significant text content), so anything between tags that
 * is not whitespace is a parse error.
 */
function tokenize(xml: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = xml.length;
  // Whether the whitespace since the last tag held a blank line (two line breaks).
  let blank = false;

  while (i < n) {
    if (xml[i] !== "<") {
      // Outside a tag: only insignificant whitespace is permitted.
      const start = i;
      while (i < n && xml[i] !== "<") i += 1;
      const text = xml.slice(start, i);
      if (text.trim() !== "") {
        throw new GuiParseError(
          `Unexpected text content outside of a tag: ${JSON.stringify(text.trim())}`,
        );
      }
      blank = /\n[ \t\r]*\n/.test(text);
      continue;
    }
    const blankBefore = blank;
    blank = false;

    // Comments are kept (see GuiNode.comments); declarations / processing
    // instructions are skipped wholesale.
    if (xml.startsWith("<!--", i)) {
      const end = xml.indexOf("-->", i + 4);
      if (end === -1) throw new GuiParseError("Unterminated comment");
      // CRLF inside a multi-line comment becomes LF, matching the "\n" the
      // serializer joins lines with, so a save doesn't write mixed line endings.
      tokens.push({
        kind: "comment",
        text: xml.slice(i + 4, end).replace(/\r\n/g, "\n"),
        blankBefore,
      });
      i = end + 3;
      continue;
    }
    if (xml[i + 1] === "?" || xml[i + 1] === "!") {
      const end = xml.indexOf(">", i);
      if (end === -1) throw new GuiParseError("Unterminated declaration / processing instruction");
      i = end + 1;
      continue;
    }

    // Closing tag: </tag>
    if (xml[i + 1] === "/") {
      i += 2;
      const nameStart = i;
      while (i < n && NAME_CHAR.test(xml[i])) i += 1;
      const tag = xml.slice(nameStart, i);
      while (i < n && /\s/.test(xml[i])) i += 1;
      if (xml[i] !== ">") throw new GuiParseError(`Malformed closing tag for </${tag}>`);
      i += 1;
      tokens.push({ kind: "close", tag });
      continue;
    }

    // Opening (or self-closing) tag.
    const column = i - (xml.lastIndexOf("\n", i) + 1);
    i += 1; // consume '<'
    if (!NAME_START.test(xml[i] ?? "")) throw new GuiParseError("Expected element name after '<'");
    const nameStart = i;
    while (i < n && NAME_CHAR.test(xml[i])) i += 1;
    const tag = xml.slice(nameStart, i);

    const attrs: Record<string, string> = {};
    const attrSpacing: Record<string, string> = {};
    let close = "";
    while (true) {
      const spaceStart = i;
      while (i < n && /\s/.test(xml[i])) i += 1;
      // LF line breaks, as in comments.
      const space = xml.slice(spaceStart, i).replace(/\r\n/g, "\n");
      if (i >= n) throw new GuiParseError(`Unterminated tag <${tag}>`);
      if (xml[i] === ">" || (xml[i] === "/" && xml[i + 1] === ">")) {
        close = space;
        break;
      }

      // Attribute name.
      if (!NAME_START.test(xml[i])) {
        throw new GuiParseError(
          `Malformed attribute in <${tag}> near ${JSON.stringify(xml.slice(i, i + 12))}`,
        );
      }
      const attrNameStart = i;
      while (i < n && NAME_CHAR.test(xml[i])) i += 1;
      const attrName = xml.slice(attrNameStart, i);
      while (i < n && /\s/.test(xml[i])) i += 1;
      if (xml[i] !== "=") {
        throw new GuiParseError(`Attribute "${attrName}" in <${tag}> must have a value`);
      }
      i += 1; // consume '='
      while (i < n && /\s/.test(xml[i])) i += 1;
      const quote = xml[i];
      if (quote !== '"' && quote !== "'") {
        throw new GuiParseError(`Attribute "${attrName}" in <${tag}> must be quoted`);
      }
      i += 1; // consume opening quote
      const valStart = i;
      while (i < n && xml[i] !== quote) i += 1;
      if (i >= n)
        throw new GuiParseError(`Unterminated value for attribute "${attrName}" in <${tag}>`);
      const rawValue = xml.slice(valStart, i);
      i += 1; // consume closing quote
      if (attrName in attrs) {
        throw new GuiParseError(`Duplicate attribute "${attrName}" in <${tag}>`);
      }
      attrs[attrName] = unescapeXml(rawValue);
      if (space !== "" && space !== " ") attrSpacing[attrName] = space;
    }

    let selfClosing = false;
    if (xml[i] === "/") {
      selfClosing = true;
      i += 1; // consume '/'
    }
    if (xml[i] !== ">") throw new GuiParseError(`Malformed tag <${tag}>`);
    i += 1; // consume '>'
    const spaced = close !== "" || Object.keys(attrSpacing).length > 0;
    const spacing = spaced ? { column, attrs: attrSpacing, close } : undefined;
    tokens.push({ kind: "open", tag, attrs, spacing, selfClosing, blankBefore });
  }

  return tokens;
}

/**
 * Auto-migrate legacy attribute names at parse time.
 *
 * The editor historically wrote `textColor` on `<Text>` — but that was a typo:
 * the shipped C++ engine reads `color` for every widget (`GUILoader.cpp:713`),
 * so an authored `textColor` is silently dropped in-game. We rewrite it to
 * `color` here (preserving its authored position) so a loaded component upgrades
 * on its next save, and emit a WARN-ONLY lint so any straggler in the live gui
 * tree — which isn't visible from this repo — is surfaced rather than dropped
 * silently. If a node somehow carries both, the authored `color` wins and the
 * legacy `textColor` is discarded.
 */
function normalizeLegacyAttrs(tag: string, attrs: Record<string, string>): Record<string, string> {
  if (!("textColor" in attrs)) return attrs;

  const idPart = attrs.id ? ` id="${attrs.id}"` : "";
  console.warn(
    `[xgui] <${tag}${idPart}> uses legacy "textColor"; the engine reads "color". ` +
      'Migrating to "color" — save the component to persist the fix.',
  );

  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "textColor") {
      // Slot `color` into `textColor`'s position — unless an authored `color`
      // already exists, in which case keep that and drop the legacy alias.
      if (!("color" in attrs)) next.color = value;
    } else {
      next[key] = value;
    }
  }
  return next;
}

/**
 * Parse XML text into a GuiNode tree.
 *
 * Mints a fresh session-only `nodeId` per node and stores every attribute as a
 * raw verbatim string. Comments are kept on the nearest element (see
 * {@link GuiNode.comments}). Enforces the structural rules:
 * - exactly one top-level element, which MUST be `<View>`;
 * - `<Event>` elements (and their subtrees) are IGNORED wherever they appear —
 *   skipped at parse time so they never enter the tree (see {@link IGNORED_TAGS});
 * - `<Component>` and `<Prompt>` may not have children;
 * - `<Prompt>` appears only under `<PromptBar>`, and a `<PromptBar>` holds only
 *   `<Prompt>`s (the engine logs and skips anything else there);
 * - `<GridLayout>` is a non-visual control element that repeats a single child:
 *   it may appear ONLY as a child of `<Panel>`, `<Glyph>` or `<View>` (so it can
 *   never nest inside another GridLayout); it may have AT MOST ONE child, whose tag
 *   must be `<Panel>`, `<Text>`, `<Component>`, `<Glyph>` or `<Stack>`; and a container may hold
 *   at most ONE `<GridLayout>` among its children (a grid fills its container, so
 *   sibling grids are meaningless). Lenient repair is NOT wanted — invalid
 *   hand-authored XML throws here, and the tree editor prevents authoring it.
 */
export function parseGui(xml: string): GuiNode {
  const tokens = tokenize(xml);
  if (!tokens.some((t) => t.kind === "open")) {
    throw new GuiParseError("Empty document — expected a <View> root element");
  }

  let pos = 0;

  /** Consume consecutive comment tokens at `pos`, returning their texts. */
  function takeComments(): string[] {
    const out: string[] = [];
    while (pos < tokens.length) {
      const t = tokens[pos];
      if (t.kind !== "comment") break;
      out.push(t.text);
      pos += 1;
    }
    return out;
  }

  /**
   * Consume an IGNORED element (e.g. `<Event>`) and its entire subtree from the token
   * stream WITHOUT emitting a node — the element is treated as if it weren't in the
   * XML. Balances open/close depth (a self-closing open needs no matching close), so a
   * nested body is skipped wholesale, comments inside it included.
   */
  function skipIgnoredElement(): void {
    const open = tokens[pos];
    pos += 1; // consume the opening token
    if (open.kind !== "open" || open.selfClosing) return;
    let depth = 1;
    while (pos < tokens.length && depth > 0) {
      const t = tokens[pos];
      pos += 1;
      if (t.kind === "open") {
        if (!t.selfClosing) depth += 1;
      } else if (t.kind === "close") {
        depth -= 1;
      }
    }
  }

  /** Check `tag` may sit under `parentTag` (null = top level). Throws if not. */
  function checkPlacement(tag: GuiTag, parentTag: GuiTag | null): void {
    if (tag === "View" && parentTag !== null) {
      throw new GuiParseError("<View> may only appear as the top-level element");
    }
    if (tag === "GridLayout" && !GRID_PARENT_TAGS.has(parentTag)) {
      // A GridLayout fills its container, so it lives ONLY under a Panel-built
      // element or the View. This also forbids nesting a GridLayout inside another
      // GridLayout (a GridLayout's only legal children are GRID_CHILD_TAGS).
      throw new GuiParseError(
        "<GridLayout> may only appear as a child of <Panel>, <Glyph> or <View>",
      );
    }
    if (tag === "Prompt" && parentTag !== "PromptBar") {
      throw new GuiParseError("<Prompt> may only appear as a child of <PromptBar>");
    }
    if (parentTag === "PromptBar" && tag !== "Prompt") {
      throw new GuiParseError(`<PromptBar> may only contain <Prompt> children, found <${tag}>`);
    }
  }

  function parseElement(parentTag: GuiTag | null, comments: string[]): GuiNode {
    const token = tokens[pos];
    if (!token || token.kind !== "open") {
      throw new GuiParseError("Expected an opening element");
    }
    pos += 1;

    if (!KNOWN_TAGS.has(token.tag as GuiTag)) {
      throw new GuiParseError(`Unknown element <${token.tag}>`);
    }
    const tag = token.tag as GuiTag;
    checkPlacement(tag, parentTag);

    const node: GuiNode = {
      nodeId: mintNodeId(),
      tag,
      attrs: normalizeLegacyAttrs(tag, token.attrs),
      children: [],
    };
    if (token.spacing) {
      const { textColor, ...rest } = token.spacing.attrs;
      // The migrated `textColor` keeps its place, so it keeps its spacing too.
      const migrated = textColor !== undefined && !("color" in token.attrs);
      node.tagSpacing = {
        ...token.spacing,
        attrs: migrated ? { ...rest, color: textColor } : rest,
      };
    }
    if (comments.length > 0) node.comments = comments;
    // The blank line, if any, sits before the first of the comments taken just before
    // this element (or before the element itself).
    const first = tokens[pos - 1 - comments.length];
    if (first && first.kind !== "close" && first.blankBefore) node.blankBefore = true;

    if (token.selfClosing) return node;

    const childless = tag === "Component" || tag === "Prompt";
    // Comments before an ignored <Event> carry over to the next real element.
    let carried: string[] = [];
    while (pos < tokens.length) {
      const pending = [...carried, ...takeComments()];
      carried = [];
      const next = tokens[pos];
      if (!next) break;
      if (next.kind === "close") {
        if (next.tag !== tag) {
          throw new GuiParseError(`Mismatched closing tag </${next.tag}> (expected </${tag}>)`);
        }
        pos += 1;
        if (pending.length > 0) node.trailingComments = pending;
        return node;
      }
      if (next.kind === "open" && IGNORED_TAGS.has(next.tag)) {
        // Ignored elements (e.g. <Event>) are dropped wholesale — never a child.
        // Comments before one stay pending for the next real element.
        skipIgnoredElement();
        carried = pending;
        continue;
      }
      if (childless) throw new GuiParseError(`<${tag}> cannot have children`);

      const child = parseElement(tag, pending);
      node.children.push(child);

      if (tag === "GridLayout") {
        // A GridLayout repeats a SINGLE child of one of GRID_CHILD_TAGS.
        if (!GRID_CHILD_TAGS.has(child.tag)) {
          throw new GuiParseError(
            `<GridLayout> may only contain a <Panel>, <Text>, <Component>, <Glyph> or <Stack> child, found <${child.tag}>`,
          );
        }
        if (node.children.length > 1) {
          throw new GuiParseError("<GridLayout> may have at most one child element");
        }
      } else if (child.tag === "GridLayout") {
        // A container may hold at most ONE GridLayout among its children (a grid
        // fills its container, so sibling grids are meaningless).
        if (node.children.filter((c) => c.tag === "GridLayout").length > 1) {
          throw new GuiParseError(`<${tag}> may contain at most one <GridLayout> child`);
        }
      }
    }

    throw new GuiParseError(`Unclosed <${tag}>`);
  }

  const leading = takeComments();
  const root = parseElement(null, leading);
  if (root.tag !== "View") {
    throw new GuiParseError(`Top-level element must be <View>, found <${root.tag}>`);
  }
  const after = takeComments();
  if (pos !== tokens.length) {
    throw new GuiParseError("Unexpected content after the top-level element");
  }
  if (after.length > 0) root.afterComments = after;
  return root;
}

// ---------------------------------------------------------------------------
// Serialize
// ---------------------------------------------------------------------------

const INDENT = "  ";

/**
 * Whitespace from inside a tag, with its last line's indentation moved by `by` columns
 * (never below none). Whitespace with no line break is unchanged.
 */
function shiftIndent(space: string, by: number): string {
  if (by === 0 || !space.includes("\n")) return space;
  if (by > 0) return space + " ".repeat(by);
  return space.replace(new RegExp(` {0,${-by}}$`), "");
}

/**
 * Serialize a GuiNode tree back to XML text. Attributes are written back
 * verbatim (escaped only as needed for XML validity), comments are written where
 * they were parsed, and `nodeId` is omitted. A tag keeps the spacing it was loaded
 * with ({@link TagSpacing}); its wrapped lines move sideways with the tag when that is
 * written at another column, as after a move to another depth. A node with no children (and no
 * trailing comments) is written as a self-closing tag.
 */
export function serializeGui(root: GuiNode): string {
  const lines: string[] = [];

  function writeComments(comments: string[] | undefined, pad: string): void {
    for (const text of comments ?? []) lines.push(`${pad}<!--${text}-->`);
  }

  function write(node: GuiNode, depth: number): void {
    const pad = INDENT.repeat(depth);
    const spacing = node.tagSpacing;
    const shift = spacing ? pad.length - spacing.column : 0;
    const attrs = Object.entries(node.attrs)
      .map(([key, value]) => {
        const space = shiftIndent(spacing?.attrs[key] ?? " ", shift);
        return `${space}${key}="${escapeXml(value)}"`;
      })
      .join("");
    const close = shiftIndent(spacing?.close ?? "", shift);

    if (node.blankBefore) lines.push("");
    writeComments(node.comments, pad);
    if (node.children.length === 0 && !node.trailingComments?.length) {
      lines.push(`${pad}<${node.tag}${attrs}${close}/>`);
      return;
    }

    lines.push(`${pad}<${node.tag}${attrs}${close}>`);
    for (const child of node.children) write(child, depth + 1);
    writeComments(node.trailingComments, INDENT.repeat(depth + 1));
    lines.push(`${pad}</${node.tag}>`);
  }

  write(root, 0);
  writeComments(root.afterComments, "");
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// XML entity escaping
// ---------------------------------------------------------------------------

/** Decode the five predefined XML entities found in an attribute value. */
function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Encode the characters that must be escaped inside a double-quoted attribute
 * value. `&` is escaped first so it does not double-encode the others.
 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
