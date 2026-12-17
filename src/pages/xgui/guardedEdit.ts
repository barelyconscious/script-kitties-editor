/**
 * guardedEdit — one gate for every edit to the open component's tree: an edit that
 * would introduce a problem the game's loader refuses (`lib/guiValidate.ts`) isn't
 * applied, and the caller gets the game's message to show instead. The Properties
 * panel, the freeform override rows and the structure tree's add / delete / move /
 * duplicate all go through it, so no path writes what Save would then refuse.
 *
 * The check runs the store's own reducer on the action and validates the result, so
 * it sees exactly the tree the edit would produce (auto ids, moved-node attribute
 * changes and all). Problems the file already had don't block an edit; only new ones
 * do (`introducedIssues`).
 */

import { useCallback, useMemo } from "react";
import type { GuiNode } from "../../lib/guiNode";
import { usePaletteNames } from "../../lib/guiPalette";
import {
  introducedIssues,
  type ValidateOptions,
  type ValidationIssue,
  validateGui,
} from "../../lib/guiValidate";
import { useAssetLookup } from "./assetLookup";
import { type EditorAction, type EditorState, editorReducer, useEditorStore } from "./editorState";

/** The palette and file lookups the load checks use, for the open component. */
export function useValidateOptions(root: GuiNode | null): ValidateOptions {
  const paletteNames = usePaletteNames();
  const assets = useAssetLookup(root);
  return useMemo(() => ({ paletteNames, assets }), [paletteNames, assets]);
}

/**
 * What an action would introduce, or `[]`: the reducer's result validated against
 * the current tree's problems. Pure, for tests and {@link useGuardedDispatch}.
 */
export function issuesIntroducedBy(
  state: EditorState,
  action: EditorAction,
  opts: ValidateOptions,
  before: readonly ValidationIssue[],
): ValidationIssue[] {
  if (!state.open) return [];
  const next = editorReducer(state, action);
  if (!next.open || next.open.root === state.open.root) return [];
  const introduced = introducedIssues(before, validateGui(next.open.root, opts));
  // A new Text is seeded with color="TextDefault", which reads as "palette not
  // loaded" while the palette is still loading; that isn't the add's fault, so an
  // add isn't refused for it. The badge shows until the palette loads, and Save
  // waits for the palette before checking.
  if (action.type === "addChildNode") {
    return introduced.filter((i) => !i.problem.startsWith(PALETTE_NOT_LOADED));
  }
  return introduced;
}

/** The start of the validator's problem for a colour name checked without a palette. */
const PALETTE_NOT_LOADED = "palette not loaded";

/**
 * Whether the only problems an add introduces are the new GridLayout's own "no
 * cell template yet": a new grid is always empty, so that one is let through and the
 * add flow says what's needed (see StructureTree).
 */
export function onlyEmptyGridProblem(action: EditorAction, introduced: readonly ValidationIssue[]): boolean {
  return (
    action.type === "addChildNode" &&
    action.child.tag === "GridLayout" &&
    introduced.every(
      (i) => i.nodeId === action.child.nodeId && i.attr === null && i.problem.startsWith("has 0 children"),
    )
  );
}

export type GuardedDispatch = {
  /** The open file's current problems (for display). */
  issues: readonly ValidationIssue[];
  /** The options the checks ran with. */
  opts: ValidateOptions;
  /**
   * Apply `action` unless it introduces a load problem; returns null when applied,
   * else the game's message for the first new problem. `allow` can let specific new
   * problems through (a new, empty GridLayout).
   */
  tryDispatch: (
    action: EditorAction,
    allow?: (introduced: readonly ValidationIssue[]) => boolean,
  ) => string | null;
};

export function useGuardedDispatch(): GuardedDispatch {
  const { state, dispatch } = useEditorStore();
  const root = state.open?.root ?? null;
  const opts = useValidateOptions(root);
  const issues = useMemo(() => (root ? validateGui(root, opts) : []), [root, opts]);
  const tryDispatch = useCallback(
    (action: EditorAction, allow?: (introduced: readonly ValidationIssue[]) => boolean) => {
      const introduced = issuesIntroducedBy(state, action, opts, issues);
      if (introduced.length > 0 && !allow?.(introduced)) return introduced[0].message;
      dispatch(action);
      return null;
    },
    [state, opts, issues, dispatch],
  );
  return { issues, opts, tryDispatch };
}
