/**
 * Round-trips every GUI file the game ships through the editor: parse, serialize,
 * parse again, and check the tree is unchanged and passes the editor's validator.
 * The validator mirrors the game's loader, which loads every one of these files
 * (worlds-cpp `XGUIShippedScreens.EveryGuiXmlFileHasValidLayout`), so a problem
 * reported here is a gap in the mirror, not in the file.
 *
 * The files live in the game repo. The test looks for them at `SK_GAME_GUI_DIR`,
 * then at the sibling checkouts the editor is usually developed beside
 * (`../worlds-cpp-gui/worlds-cpp/gui`, `../worlds-cpp/worlds-cpp/gui`), and is
 * skipped when none exists, so CI without the game repo still passes.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type GuiNode, parseGui, serializeGui } from "./guiNode";
import { type AssetLookup, paletteNameSet, validateGui } from "./guiValidate";

function findGuiDir(): string | null {
  const candidates = [
    process.env.SK_GAME_GUI_DIR,
    path.resolve(__dirname, "../../../worlds-cpp-gui/worlds-cpp/gui"),
    path.resolve(__dirname, "../../../worlds-cpp/worlds-cpp/gui"),
  ];
  for (const dir of candidates) {
    if (dir && existsSync(dir) && statSync(dir).isDirectory()) return dir;
  }
  return null;
}

function xmlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...xmlFiles(full));
    else if (entry.name.endsWith(".xml")) out.push(full);
  }
  return out.sort();
}

/** The tree without editor-only node ids, for comparing two parses. */
function shape(node: GuiNode): unknown {
  return {
    tag: node.tag,
    attrs: Object.entries(node.attrs),
    comments: node.comments ?? [],
    trailingComments: node.trailingComments ?? [],
    afterComments: node.afterComments ?? [],
    children: node.children.map(shape),
  };
}

const guiDir = findGuiDir();
const files = guiDir ? xmlFiles(guiDir) : [];
// The palette the game's colour names resolve against: `<game>/Data/palette.json`.
const palettePath = guiDir ? path.join(guiDir, "..", "Data", "palette.json") : null;
const paletteNames =
  palettePath && existsSync(palettePath)
    ? paletteNameSet(
        Object.fromEntries(
          (JSON.parse(readFileSync(palettePath, "utf8")) as { name: string }[]).map((c) => [
            c.name,
            "",
          ]),
        ),
      )
    : null;

// The file checks answered as the editor answers them (pages/xgui/assetLookup.ts):
// components by basename anywhere under gui/, sprites by the .png names in the
// game's assets.json (with `<name>.png` for a bare name).
const manifestPath = guiDir ? path.join(guiDir, "..", "assets.json") : null;
const spriteNames: ReadonlySet<string> =
  manifestPath && existsSync(manifestPath)
    ? new Set(
        Object.entries(
          JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, { filepath: string }>,
        )
          .filter(([, e]) => e.filepath.toLowerCase().endsWith(".png"))
          .map(([name]) => name),
      )
    : new Set();
const byBasename = new Map(files.map((f) => [path.basename(f, ".xml"), f]));
const assets: AssetLookup = {
  component: (ref) => {
    const file = byBasename.get(path.basename(ref.replace(/\\/g, "/"), ".xml"));
    return file ? parseGui(readFileSync(file, "utf8")) : null;
  },
  sprite: (name) => spriteNames.has(name) || (!name.includes(".") && spriteNames.has(`${name}.png`)),
};

describe.skipIf(guiDir === null)("shipped GUI files", () => {
  it("finds the game's GUI files", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(paletteNames).not.toBeNull();
    expect(spriteNames.size).toBeGreaterThan(100);
  });

  it.each(files.map((f) => [path.relative(guiDir ?? "", f), f]))(
    "%s round-trips and validates",
    (_name, file) => {
      const text = readFileSync(file, "utf8");
      const first = parseGui(text);
      const saved = serializeGui(first);
      const second = parseGui(saved);
      expect(shape(second)).toEqual(shape(first));
      // Byte-identical apart from line endings: the serializer writes LF, and a
      // Windows checkout may have CRLF. If a hand-formatted file is ever added,
      // this line is the one to relax to the shape check above.
      expect(saved).toBe(text.replace(/\r\n/g, "\n"));
      expect(validateGui(first, { paletteNames, assets }).map((i) => i.message)).toEqual([]);
    },
  );
});
