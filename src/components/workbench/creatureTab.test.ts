/**
 * Mounts the real {@link CreatureTabProvider} over a fake backend that holds every
 * response until the test releases it, so a save, its refresh and the file watcher's
 * event can be replayed in any order. The provider renders no elements of its own, so
 * a bare stand-in for the root container is enough DOM.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Creature, saveCreature } from "@/lib/creature";
import { bumpEntityVersion } from "@/lib/entities/dataVersion";

type Pending = { command: string; release: () => void };

const backend = vi.hoisted(() => ({
  invoke: (_command: string, _args?: unknown): Promise<unknown> => Promise.resolve(),
  choice: "cancel" as "reload" | "overwrite" | "cancel",
  prompts: 0,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => backend.invoke(command, args),
}));
vi.mock("./ConflictDialog", () => {
  const prompt = async () => {
    backend.prompts += 1;
    return backend.choice;
  };
  return { useConflictPrompt: () => prompt };
});

import { CreatureTabProvider, useCreatureTab } from "./creatureTab";
import { SaveBusProvider, type SaveTarget } from "./saveBus";
import { UndoRegistryProvider, type UndoTarget } from "./undo";

const CAT = {
  id: "cat",
  name: "Cat",
  sprite: "cat",
  description: "",
  aiController: "ai_default.lua",
  baseStats: { health: 1 },
  baseAbilities: [],
  statGainsPerLevel: { health: 1 },
  abilitiesByLevel: [],
} as unknown as Creature;
const DOG = { ...CAT, id: "dog", name: "Dog" };

/** A record as the Rust backend sends it: its own key order, without the empty strings it skips. */
function asBackendSends(record: Creature): Creature {
  const kept = Object.entries(record).filter(
    ([key, value]) => !(value === "" && ["animationGroup", "homeDiscipline"].includes(key)),
  );
  return Object.fromEntries(kept.sort(([a], [b]) => a.localeCompare(b))) as unknown as Creature;
}

let disk: { records: Creature[]; mtime: number };
let pending: Pending[];
let holding: boolean;
/** Runs as a save's write lands, before anything else can read the file. */
let afterWrite: (() => void) | null;

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
/** Lets React and every promise chain settle without releasing a held response. */
const settle = async () => {
  for (let i = 0; i < 8; i++) await tick();
};

function respond(command: string, args?: unknown): unknown {
  switch (command) {
    case "get_creatures":
      return structuredClone(disk.records);
    case "get_abilities":
      return [];
    case "get_data_mtimes":
      return { creatures: disk.mtime };
    case "save_creature": {
      const { creature } = JSON.parse(JSON.stringify(args)) as { creature: Creature };
      const saved = asBackendSends(creature);
      disk = {
        records: disk.records.map((c) => (c.id === saved.id ? saved : c)),
        mtime: disk.mtime + 1,
      };
      afterWrite?.();
      return undefined;
    }
    default:
      throw new Error(`unexpected command ${command}`);
  }
}

/** Edits the file outside the editor. The watcher reports it with {@link watcherEvent}. */
function editOutside(id: string, change: Partial<Creature>) {
  disk = {
    records: disk.records.map((c) => (c.id === id ? { ...c, ...change } : c)),
    mtime: disk.mtime + 1,
  };
}
function watcherEvent() {
  bumpEntityVersion("creatures");
}

type Tab = ReturnType<typeof useCreatureTab>;
let tab: Tab;
let target: SaveTarget;
let undo: UndoTarget;
let dirtyLog: boolean[];
let unmount: () => void;

function Probe() {
  tab = useCreatureTab();
  return null;
}

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
  const container = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document,
    textContent: "",
    addEventListener() {},
    removeEventListener() {},
  };
  const root = createRoot(container as unknown as HTMLElement);
  const saveBus = {
    register: (next: SaveTarget) => {
      target = next;
      if (dirtyLog[dirtyLog.length - 1] !== next.dirty) dirtyLog.push(next.dirty);
    },
    unregister: () => {},
  };
  const undoRegistry = {
    set: (next: UndoTarget | null) => {
      if (next) undo = next;
    },
  };
  root.render(
    createElement(
      SaveBusProvider,
      { value: saveBus },
      createElement(
        UndoRegistryProvider,
        { value: undoRegistry },
        // biome-ignore lint/correctness/noChildrenProp: the provider's type requires `children` in props.
        createElement(CreatureTabProvider, { id: "cat", children: createElement(Probe) }),
      ),
    ),
  );
  unmount = () => {
    // Stops the timer that groups edits, which could fire after the window stub is gone.
    undo.commit();
    root.unmount();
  };
  await settle();
  expect(tab.draft?.name).toBe("Cat");
}

const edit = async (change: Partial<Creature>) => {
  tab.setDraft({ ...(tab.draft as Creature), ...change });
  await settle();
};
const onDisk = (id = "cat") => disk.records.find((c) => c.id === id) as Creature;

async function releaseAll() {
  while (pending.length > 0) {
    pending.shift()?.release();
    await settle();
  }
}

/** Starts a save and stops with its write done and nothing after it answered. */
async function saveUpToWrite() {
  holding = true;
  const done = target.save();
  await settle();
  while (!pending.some((p) => p.command === "save_creature")) {
    pending.shift()?.release();
    await settle();
  }
  const write = pending.findIndex((p) => p.command === "save_creature");
  pending.splice(write, 1)[0].release();
  await settle();
  return { done };
}

function reset() {
  disk = { records: [asBackendSends(CAT), asBackendSends(DOG)], mtime: 1 };
  pending = [];
  holding = false;
  afterWrite = null;
  dirtyLog = [];
}

beforeEach(() => {
  vi.stubGlobal("window", {
    HTMLIFrameElement: class {},
    addEventListener() {},
    removeEventListener() {},
  });
  reset();
  backend.prompts = 0;
  backend.choice = "cancel";
  backend.invoke = (command, args) =>
    new Promise((resolve) => {
      const result = respond(command, args);
      const release = () => resolve(result);
      if (holding) pending.push({ command, release });
      else setImmediate(release);
    });
});

afterEach(async () => {
  holding = false;
  await releaseAll();
  unmount?.();
  await settle();
  vi.unstubAllGlobals();
});

type Order = { refresh: "asked" | "reversed"; guardAt: number; eventAt: number };

/**
 * The orders a finished write can be followed by. Its own version bump starts a refresh
 * of three reads, two at once and the list after its mtime, the save reads the new mtime, and the watcher's event starts a second
 * refresh. `guardAt` and `eventAt` count the refresh responses released before the mtime
 * read's response and before the event.
 */
const ORDERS: Order[] = (["asked", "reversed"] as const).flatMap((refresh) =>
  [0, 1, 2, 3, 4, 5, 6].flatMap((guardAt) =>
    [0, 1, 2, 3].map((eventAt) => ({ refresh, guardAt, eventAt })),
  ),
);

/** Saves, then replays what follows the write in `order`. */
async function saveInOrder(order: Order, afterSaveStarts?: () => Promise<void>) {
  const { done } = await saveUpToWrite();
  // The save asks for the mtime after its bump has started the refresh.
  const guard = pending.pop() as Pending;
  expect(guard.command).toBe("get_data_mtimes");
  expect(pending).toHaveLength(2);
  await afterSaveStarts?.();
  let guardWaiting = true;
  for (let released = 0; released <= 6; released++) {
    if (released === order.eventAt) {
      watcherEvent();
      await settle();
    }
    if (released === order.guardAt) {
      guard.release();
      guardWaiting = false;
      await settle();
    }
    const next = order.refresh === "asked" ? pending.shift() : pending.pop();
    next?.release();
    await settle();
  }
  expect(guardWaiting).toBe(false);
  await releaseAll();
  await done;
  holding = false;
  await settle();
}

/** Runs `run` from a fresh tab in every order, and lists the orders that fail it. */
async function failingOrders(run: (order: Order) => Promise<boolean>) {
  const failing: string[] = [];
  for (const order of ORDERS) {
    reset();
    await mount();
    if (!(await run(order))) failing.push(JSON.stringify(order));
    unmount();
    await settle();
  }
  return failing;
}

describe("a creature tab's own save", () => {
  it("is never reloaded, whatever order its responses and the event arrive in", async () => {
    const failing = await failingOrders(async (order) => {
      // Adding a rarity puts it last in the draft and elsewhere in the backend's record.
      await edit({ rarity: "EPIC", animationGroup: "" });
      await saveInOrder(order);
      const saved = onDisk().rarity === "EPIC" && tab.draft?.rarity === "EPIC";
      // Going dirty again would clear the "Saved" message.
      return saved && undo.canUndo && dirtyLog.join() === "false,true,false";
    });
    expect(failing).toEqual([]);
    expect(backend.prompts).toBe(0);
  });

  it("stays its own when edits and a second save follow at once", async () => {
    const failing = await failingOrders(async (order) => {
      await edit({ name: "First" });
      undo.commit();
      await saveInOrder(order, () => edit({ name: "Second" }));
      const between = [tab.draft?.name, onDisk().name].join();
      await saveInOrder(order);
      undo.undo();
      await settle();
      const undone = [tab.draft?.name, onDisk().name].join();
      return between === "Second,First" && undone === "First,Second" && undo.canUndo;
    });
    expect(failing).toEqual([]);
    expect(backend.prompts).toBe(0);
  });

  it("never asks when more saves and typing follow before it ends", async () => {
    await mount();
    await edit({ name: "First" });
    holding = true;
    const first = target.save();
    await settle();
    pending.shift()?.release();
    await settle();
    expect(pending.map((p) => p.command)).toEqual(["save_creature"]);
    const second = target.save();
    await edit({ name: "Second" });
    const third = target.save();
    await settle();
    // Answers anything a later save asked for before the first one's write.
    while (pending.length > 1) {
      pending.pop()?.release();
      await settle();
    }
    await releaseAll();
    await Promise.all([first, second, third]);
    await settle();
    expect(backend.prompts).toBe(0);
    expect(onDisk().name).toBe("Second");
    expect([target.dirty, undo.canUndo]).toEqual([false, true]);
  });

  it("doesn't write again for a second save with nothing new", async () => {
    await mount();
    await edit({ name: "Mine" });
    await Promise.all([target.save(), target.save()]);
    expect(onDisk().name).toBe("Mine");
    expect(disk.mtime).toBe(2);
    expect(backend.prompts).toBe(0);
  });

  it("doesn't stop a second save by failing", async () => {
    await mount();
    await edit({ name: "Mine" });
    const invoke = backend.invoke;
    backend.invoke = (command, args) => {
      if (command !== "save_creature") return invoke(command, args);
      backend.invoke = invoke;
      return Promise.reject("disk full");
    };
    const [first, second] = await Promise.allSettled([target.save(), target.save()]);
    expect([first.status, second.status]).toEqual(["rejected", "fulfilled"]);
    expect(onDisk().name).toBe("Mine");
    expect(backend.prompts).toBe(0);
  });

  it("can fail without stopping later refreshes", async () => {
    await mount();
    await edit({ name: "Mine" });
    const invoke = backend.invoke;
    backend.invoke = (command, args) =>
      command === "save_creature" ? Promise.reject("disk full") : invoke(command, args);
    await expect(target.save()).rejects.toBe("disk full");
    backend.invoke = invoke;
    await edit({ name: "Cat" });
    editOutside("cat", { name: "Theirs" });
    watcherEvent();
    await settle();
    expect(tab.draft?.name).toBe("Theirs");
  });
});

describe("an outside edit", () => {
  it("just after our own save is taken quietly when nothing is unsaved", async () => {
    const failing = await failingOrders(async (order) => {
      await edit({ name: "Mine" });
      afterWrite = () => editOutside("cat", { name: "Theirs" });
      await saveInOrder(order);
      return tab.draft?.name === "Theirs" && !target.dirty && onDisk().name === "Theirs";
    });
    expect(failing).toEqual([]);
    expect(backend.prompts).toBe(0);
  });

  it("just after our own save is asked about when edits followed the save", async () => {
    const failing = await failingOrders(async (order) => {
      backend.prompts = 0;
      await edit({ name: "Mine" });
      afterWrite = () => editOutside("cat", { name: "Theirs" });
      await saveInOrder(order, () => edit({ name: "Mine again" }));
      const kept = tab.draft?.name === "Mine again" && backend.prompts === 0;
      await target.save().catch(() => {});
      await settle();
      return kept && backend.prompts === 1 && onDisk().name === "Theirs";
    });
    expect(failing).toEqual([]);
  });

  it("just after our own save is asked about by a save already waiting", async () => {
    await mount();
    await edit({ name: "First" });
    afterWrite = () => editOutside("cat", { description: "Theirs" });
    const { done } = await saveUpToWrite();
    await edit({ name: "Second" });
    const waiting = target.save().catch(() => {});
    // Newest first, so both saves end before the first one's refresh is answered.
    while (pending.length > 0) {
      pending.pop()?.release();
      await settle();
    }
    await Promise.all([done, waiting]);
    expect(backend.prompts).toBe(1);
    expect([onDisk().name, onDisk().description]).toEqual(["First", "Theirs"]);
  });

  it("just after our own save is asked about when the save couldn't read it", async () => {
    await mount();
    await edit({ name: "First" });
    const invoke = backend.invoke;
    afterWrite = () => {
      editOutside("cat", { description: "Theirs" });
      backend.invoke = (command, args) =>
        command === "get_creatures" ? Promise.reject("half written") : invoke(command, args);
    };
    await target.save();
    await settle();
    expect(target.dirty).toBe(false);
    backend.invoke = invoke;
    await edit({ name: "Second" });
    await target.save().catch(() => {});
    expect(backend.prompts).toBe(1);
    expect([onDisk().name, onDisk().description]).toEqual(["First", "Theirs"]);
  });

  it("is taken quietly when nothing is unsaved", async () => {
    await mount();
    editOutside("cat", { rarity: "RARE" });
    watcherEvent();
    await settle();
    expect(tab.draft?.rarity).toBe("RARE");
    expect(target.dirty).toBe(false);
    expect(backend.prompts).toBe(0);
  });

  it.each([
    ["cancel", "Mine", "Theirs"],
    ["reload", "Theirs", "Theirs"],
    ["overwrite", "Mine", "Mine"],
  ] as const)("under unsaved edits asks on save: %s", async (choice, shown, written) => {
    await mount();
    await edit({ name: "Mine" });
    editOutside("cat", { name: "Theirs" });
    watcherEvent();
    await settle();
    expect(tab.draft?.name).toBe("Mine");
    expect(backend.prompts).toBe(0);

    backend.choice = choice;
    await target.save().catch(() => {});
    await settle();
    expect(backend.prompts).toBe(1);
    expect(tab.draft?.name).toBe(shown);
    expect(onDisk().name).toBe(written);
  });

  it.each([
    ["cancel", "Mine", "Theirs", ["rejected", "rejected"]],
    ["reload", "Theirs", "Theirs", ["fulfilled", "fulfilled"]],
    ["overwrite", "Mine", "Mine", ["fulfilled", "fulfilled"]],
  ] as const)("is asked about once for two saves at once: %s", async (choice, shown, written, ends) => {
    await mount();
    await edit({ name: "Mine" });
    editOutside("cat", { name: "Theirs" });
    backend.choice = choice;
    const saves = await Promise.allSettled([target.save(), target.save()]);
    await settle();
    expect(saves.map((s) => s.status)).toEqual(ends);
    expect(backend.prompts).toBe(1);
    expect([tab.draft?.name, onDisk().name]).toEqual([shown, written]);

    // Neither answer carries over to a later save.
    backend.choice = "overwrite";
    await edit({ name: "Later" });
    await target.save();
    expect(onDisk().name).toBe("Later");
  });

  it.each([
    ["saved in another tab", () => saveCreature({ ...DOG, name: "Rex" })],
    [
      "changed outside",
      async () => {
        editOutside("dog", { name: "Rex" });
        watcherEvent();
      },
    ],
    ["changed outside and not reported yet", async () => editOutside("dog", { name: "Rex" })],
  ])("to another creature, %s, isn't asked about under unsaved edits", async (_how, change) => {
    await mount();
    await edit({ name: "Mine" });
    await change();
    await settle();
    expect(tab.draft?.name).toBe("Mine");
    await target.save();
    expect(backend.prompts).toBe(0);
    expect([onDisk().name, onDisk("dog").name]).toEqual(["Mine", "Rex"]);
  });

  it("is still asked about after another creature changes too", async () => {
    await mount();
    await edit({ name: "Mine" });
    editOutside("cat", { name: "Theirs" });
    watcherEvent();
    await settle();
    await saveCreature({ ...DOG, name: "Rex" });
    await settle();
    await target.save().catch(() => {});
    expect(backend.prompts).toBe(1);
    expect(onDisk().name).toBe("Theirs");
  });

  it("is never overwritten unasked, wherever it lands in a refresh", async () => {
    // The refresh has three reads, so the edit can land before, between or after them.
    for (const reads of [0, 1, 2, 3]) {
      reset();
      await mount();
      holding = true;
      const dogSaved = saveCreature({ ...DOG, name: "Rex" });
      pending.shift()?.release();
      await dogSaved;
      await settle();
      for (let i = 0; i < reads; i++) {
        pending.shift()?.release();
        await settle();
      }
      editOutside("cat", { description: "Theirs" });
      await releaseAll();
      holding = false;
      await edit({ name: "Mine" });
      await target.save().catch(() => {});
      expect([reads, onDisk().description]).toEqual([reads, "Theirs"]);
      unmount();
      await settle();
    }
  });

  it("to another creature keeps this one's undo history and asks nothing", async () => {
    await mount();
    await edit({ name: "Mine" });
    await target.save();
    editOutside("dog", { name: "Rex" });
    watcherEvent();
    await settle();
    expect(undo.canUndo).toBe(true);
    expect(tab.population.map((c) => c.name)).toEqual(["Mine", "Rex"]);

    await edit({ name: "Mine again" });
    await target.save();
    expect(backend.prompts).toBe(0);
    expect([onDisk().name, onDisk("dog").name]).toEqual(["Mine again", "Rex"]);
  });

  it("that removes the creature isn't undone by a second save after Reload", async () => {
    await mount();
    await edit({ name: "Mine" });
    disk = { records: [asBackendSends(DOG)], mtime: 2 };
    backend.choice = "reload";
    await Promise.all([target.save(), target.save()]);
    await settle();
    expect(tab.state.kind).toBe("notFound");
    expect(disk.mtime).toBe(2);
    expect(backend.prompts).toBe(1);
  });

  it("that removes the creature is shown, and undone when it comes back", async () => {
    await mount();
    const before = disk.records;
    disk = { records: [asBackendSends(DOG)], mtime: 2 };
    watcherEvent();
    await settle();
    expect(tab.state.kind).toBe("notFound");
    disk = { records: before, mtime: 3 };
    watcherEvent();
    await settle();
    expect(tab.state.kind).toBe("loaded");
    expect(tab.draft?.name).toBe("Cat");
  });
});
