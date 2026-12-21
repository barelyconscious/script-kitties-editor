/**
 * The shared binding corpus (bindings LLD R9): binding strings, a model and what the
 * game shows, in the game repo's `WorldsTest/fixtures/xgui_binding_corpus.json`
 * (`sk-binding-corpus` v1). WorldsTest's `XGUIBindingCorpus` checks the engine
 * against it; this checks the editor's evaluator (`guiBindingEval.ts`) against the
 * same file, so the preview and the game can't drift.
 *
 * The file lives in the game repo and isn't copied here. The test looks for it at
 * `SK_BINDING_CORPUS`, then in the sibling checkouts the editor is usually developed
 * beside (`../worlds-cpp-gui`, `../worlds-cpp`), as `guiShippedXml.test.ts` finds the
 * game's GUI files, and is skipped when none has it.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileBinding, evaluateBool, evaluateText, rootsResolver } from "./guiBindingEval";

type CorpusCase = {
  type: "text" | "bool";
  binding: string;
  model: unknown;
  expect: string | boolean;
};
type CorpusError = { type: "text" | "bool"; binding: string; error: string };
type Corpus = {
  format: string;
  version: number;
  cases: CorpusCase[];
  errors: CorpusError[];
};

const FIXTURE = path.join("WorldsTest", "fixtures", "xgui_binding_corpus.json");

function findCorpus(): string | null {
  const candidates = [
    process.env.SK_BINDING_CORPUS,
    path.resolve(__dirname, "../../../worlds-cpp-gui", FIXTURE),
    path.resolve(__dirname, "../../../worlds-cpp", FIXTURE),
  ];
  for (const file of candidates) {
    if (file && existsSync(file)) return file;
  }
  return null;
}

const corpusFile = findCorpus();
const corpus: Corpus | null = corpusFile
  ? (JSON.parse(readFileSync(corpusFile, "utf8")) as Corpus)
  : null;

describe.skipIf(corpus === null)("shared binding corpus", () => {
  it("is the format and version this test reads", () => {
    expect(corpus?.format).toBe("sk-binding-corpus");
    expect(corpus?.version).toBe(1);
  });

  for (const c of corpus?.cases ?? []) {
    it(`${c.type} ${c.binding} with ${JSON.stringify(c.model)} shows ${JSON.stringify(c.expect)}`, () => {
      const compiled = compileBinding(c.binding, c.type);
      if (!compiled.ok) throw new Error(`doesn't compile: ${compiled.problem}`);
      const roots = rootsResolver((scope) => (scope === "$" ? c.model : undefined));
      if (c.type === "text") {
        expect(evaluateText(compiled.segments, roots).text).toBe(c.expect);
      } else {
        expect(evaluateBool(compiled.segments, roots).value).toBe(c.expect);
      }
    });
  }

  for (const e of corpus?.errors ?? []) {
    it(`${e.type} ${e.binding} fails to load (${e.error})`, () => {
      const compiled = compileBinding(e.binding, e.type);
      expect(compiled.ok).toBe(false);
      if (!compiled.ok) expect(compiled.problem).toContain(e.error);
    });
  }
});
