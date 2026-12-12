import test from "node:test";
import assert from "node:assert/strict";
import { TFolder } from "obsidian";
import { attachSort, compatibleExplorer, readNativeSequence } from "../src/native.ts";
import QuietTreePlugin from "../src/main.ts";
import { DataStore } from "../src/data.ts";
import { StableOrder } from "../src/stable-order.ts";

globalThis.window = globalThis;
function explorer() {
  const realm = {
    ResizeObserver() {},
    MutationObserver() {},
    PointerEvent() {},
    requestAnimationFrame() {},
  };
  const root = { ownerDocument: { defaultView: realm }, querySelectorAll() {} };
  const items = ["A.md", "B.canvas", "C.base"].map((name) => ({
    file: { name, path: name },
  }));
  const prototype = {
    getSortedFolderItems() {
      return items;
    },
  };
  const view = Object.assign(Object.create(prototype), {
    navFileContainerEl: root,
    fileItems: Object.fromEntries(items.map((item) => [item.file.path, item])),
    requestSort() {},
  });
  const folder = new TFolder(
    "/",
    items.map((item) => item.file),
  );
  return { view, folder, items, prototype };
}

test("capability checks reject missing sort, observers and detached windows", () => {
  const { view } = explorer();
  assert.equal(compatibleExplorer(view), true);
  for (const patch of [
    { requestSort: null },
    { fileItems: null },
    { getSortedFolderItems: null },
    { navFileContainerEl: {} },
  ])
    assert.equal(compatibleExplorer({ ...view, ...patch }), false);
  view.navFileContainerEl.ownerDocument.defaultView = null;
  assert.equal(compatibleExplorer(view), false);
});

test("normal sorting preserves file extensions, unknown items and inherited method restoration", () => {
  const { view, folder, items, prototype } = explorer();
  const restore = attachSort(view, {
    rules: [],
    order: { "/": ["C.base", "B.canvas"] },
  });
  assert.deepEqual(
    view.getSortedFolderItems(folder).map((item) => item.file.name),
    ["C.base", "B.canvas", "A.md"],
  );
  restore();
  assert.equal(Object.hasOwn(view, "getSortedFolderItems"), false);
  assert.equal(view.getSortedFolderItems, prototype.getSortedFolderItems);
  assert.equal(view.getSortedFolderItems(folder), items);
});

test("native baselines exclude unsupported children and reject incomplete search projections", () => {
  const { view, folder, items } = explorer();
  folder.children.push({ name: "unsupported.bin", path: "unsupported.bin" });
  const stable = new StableOrder();
  const restore = attachSort(view, { rules: [], order: {} }, () => {}, stable);
  view.getSortedFolderItems(folder);
  assert.equal(stable.has("/"), true);
  stable.observe("/", ["B.canvas"], false);
  stable.stage({ kind: "rename", from: "A.md", to: "Z.md" }, {}, []);
  items[0].file.name = "Z.md";
  assert.deepEqual(
    view.getSortedFolderItems(folder).map((item) => item.file.name),
    ["Z.md", "B.canvas", "C.base"],
  );
  restore();
});

test("migration captures unwrapped order only from complete unfiltered views", () => {
  const { view, folder, items } = explorer();
  const restore = attachSort(view, { rules: [], order: { "/": ["C.base", "B.canvas"] } });
  assert.deepEqual(readNativeSequence(view, folder), ["A.md", "B.canvas", "C.base"]);
  view.searchQuery = "A";
  assert.equal(readNativeSequence(view, folder), undefined);
  view.searchQuery = "";
  const missing = { path: "Waiting.md", name: "Waiting.md", extension: "md" };
  folder.children.push(missing);
  assert.equal(readNativeSequence(view, folder), undefined);
  view.fileItems[missing.path] = { file: missing };
  items.push(view.fileItems[missing.path]);
  assert.deepEqual(readNativeSequence(view, folder), ["A.md", "B.canvas", "C.base", "Waiting.md"]);
  restore();
});

test("migration honors an upstream sorter that intentionally hides an indexed sibling", () => {
  const {view, folder, items} = explorer();
  view.getSortedFolderItems = () => [items[2], items[0]];
  const restore = attachSort(view, { rules: [], order: { "/": ["A.md"] } });
  assert.deepEqual(readNativeSequence(view, folder), ["C.base", "A.md"]);
  restore();
});

test("bad custom order falls back to native array, without affecting other folders or storage", () => {
  const { view, folder, items } = explorer();
  const order = { "/": { length: 1 }, Other: ["C.base"] };
  const errors = [];
  const restore = attachSort(view, { rules: [], order }, (error) => errors.push(error));
  assert.equal(view.getSortedFolderItems(folder), items);
  assert.equal(view.getSortedFolderItems(folder), items);
  assert.equal(errors.length, 1);
  assert.equal(view.getSortedFolderItems(new TFolder("Other"))[0].file.name, "C.base");
  assert.deepEqual(order["/"], { length: 1 });
  restore();
});

test("throwing or incompatible upstream sort preserves known native items", () => {
  for (const broken of [
    () => {
      throw Error("upstream");
    },
    () => null,
  ]) {
    const { view, folder, items } = explorer();
    view.getSortedFolderItems = broken;
    const restore = attachSort(view, { rules: [], order: {} }, () => {});
    assert.deepEqual(view.getSortedFolderItems(folder), items);
    restore();
    assert.equal(view.getSortedFolderItems, broken);
  }
});

test("unload leaves later wrappers intact and disables only our ordering", () => {
  const { view, folder, items } = explorer();
  const restore = attachSort(view, { rules: [], order: { "/": ["C.base"] } });
  const quiet = view.getSortedFolderItems;
  const later = function (folder) {
    return quiet.call(this, folder);
  };
  view.getSortedFolderItems = later;
  restore();
  assert.equal(view.getSortedFolderItems, later);
  assert.equal(view.getSortedFolderItems(folder), items);
});

test("attachment failure restores original method", () => {
  const { view, prototype } = explorer();
  view.requestSort = () => {
    throw Error("requestSort changed");
  };
  assert.throws(() => attachSort(view, { rules: [], order: {} }, () => {}));
  assert.equal(view.getSortedFolderItems, prototype.getSortedFolderItems);
  assert.equal(Object.hasOwn(view, "getSortedFolderItems"), false);
});

test("stale sorting plugin IDs neither detach the explorer nor block moves", async () => {
  const { plugin } = await pluginFixture({ "/": ["A.md"] });
  const { view } = explorer();
  let destroyed = 0,
    restored = 0;
  const binding = {
    root: view.navFileContainerEl,
    drag: {
      destroy() {
        destroyed++;
      },
    },
    restore() {
      restored++;
    },
  };
  plugin.alive = true;
  plugin.views.set(view, binding);
  let vaultReads = 0;
  plugin.app = {
    plugins: {
      enabledPlugins: new Set([
        "manual-sorting",
        "flexplorer",
        "custom-sort",
        "file-explorer-plus",
      ]),
      plugins: {},
    },
    workspace: {
      layoutReady: true,
      getLeavesOfType() {
        return [{ isDeferred: false, view }];
      },
    },
    vault: {
      getAbstractFileByPath() {
        vaultReads++;
        return null;
      },
    },
  };
  plugin.syncViews();
  assert.equal(plugin.views.get(view), binding);
  assert.equal(destroyed, 0);
  assert.equal(restored, 0);
  const errors = [];
  plugin.report = (error) => errors.push(error.message);
  plugin.refresh = () => {};
  // A missing source must reach normal move validation, not a plugin-ID gate.
  await plugin.move(view, "missing.md", {
    parentId: null,
    beforeId: null,
    kind: "insert",
    depth: 0,
  });
  assert.ok(vaultReads > 0);
  assert.deepEqual(errors, ["changed"]);
});

async function pluginFixture(initial) {
  let content = {
    dataVersion: 1,
    orderState: [1, Object.entries(initial)],
    excluded: [],
  };
  const stats = { writes: 0 };
  const plugin = new QuietTreePlugin();
  const io = {
    async load() {
      return structuredClone(content);
    },
    async save(data) {
      stats.writes++;
      content = structuredClone(data);
    },
  };
  plugin.store = new DataStore(io, []);
  await plugin.store.load();
  plugin.settings = plugin.store.settings;
  return {
    plugin,
    stats,
    io,
    content: () => Object.fromEntries(content.orderState[1]),
    external(order) {
      content.orderState = [1, Object.entries(order)];
    },
  };
}

test("restore rereads sync, refuses stale previews and preserves changes outside the backup", async () => {
  const { plugin, content, external, io } = await pluginFixture({ A: ["B", "A"], Other: ["K"] });
  const backup = await plugin.exportOrder();
  backup.folders = { A: ["A", "B"] };
  const first = await plugin.previewBackup(backup);
  external({ A: ["C", "B", "A"], Other: ["L"] });
  await assert.rejects(plugin.restoreBackup(backup, first.signature), /previewChanged/);
  const second = await plugin.previewBackup(backup);
  const save = io.save;
  io.save = async () => {
    throw Error("disk full");
  };
  await assert.rejects(plugin.restoreBackup(backup, second.signature), /disk full/);
  assert.deepEqual(content().A, ["C", "B", "A"]);
  io.save = save;
  await plugin.restoreBackup(backup, second.signature);
  assert.deepEqual(content(), { A: ["A", "B", "C"], Other: ["L"] });
});

test("a burst of renames/deletions commits once and keeps event chronology", async () => {
  const { plugin, stats, content } = await pluginFixture({
    "/": ["A", "AA"],
    A: ["1.md", "2.md"],
    "A/Sub": ["3.md"],
    AA: ["keep.md"],
  });
  plugin.changes.push(
    { kind: "rename", from: "A", to: "B" },
    { kind: "delete", path: "B/1.md" },
    { kind: "rename", from: "B/2.md", to: "B/4.base" },
    { kind: "delete", path: "B/Sub" },
  );
  await plugin.flushChanges();
  assert.equal(stats.writes, 1);
  assert.deepEqual(content(), {
    "/": ["B", "AA"],
    B: ["4.base"],
    AA: ["keep.md"],
  });
});

test("thousands of unrelated deletes cause no writes or startup cleanup of absent entries", async () => {
  const { plugin, stats, content } = await pluginFixture({
    Offline: ["not-loaded-yet.md"],
  });
  for (let i = 0; i < 3000; i++) plugin.changes.push({ kind: "delete", path: `Images/${i}.png` });
  await plugin.flushChanges();
  assert.equal(stats.writes, 0);
  assert.deepEqual(content(), { Offline: ["not-loaded-yet.md"] });
});

test("batched event save preserves external edits and atomic settings on failure", async () => {
  const { plugin, content, external, io } = await pluginFixture({
    A: ["1.md"],
  });
  external({ A: ["1.md"], Other: ["manual.md"] });
  plugin.changes.push({ kind: "rename", from: "A/1.md", to: "A/2.md" });
  await plugin.flushChanges();
  assert.deepEqual(content(), { A: ["2.md"], Other: ["manual.md"] });
  await plugin.store.saveSettings({ excluded: ["Images"] });
  io.save = async () => {
    throw Error("disk full");
  };
  plugin.changes.push({ kind: "rename", from: "Images", to: "Assets" });
  await assert.rejects(plugin.flushChanges(), /disk full/);
  assert.deepEqual(plugin.settings.excluded, ["Images"]);
});

test("unsaved creates and renames remain visible after failure and can be retried once", async () => {
  const { plugin, content, io, stats } = await pluginFixture({});
  plugin.stable.observe("A", ["B.md", "D.md"], true);
  plugin.queueChange({ kind: "create", path: "A/Z.md" });
  plugin.queueChange({ kind: "create", path: "A/A.md" });
  plugin.queueChange({ kind: "rename", from: "A/Z.md", to: "A/C.md" });
  assert.deepEqual(plugin.stable.names("A"), ["B.md", "D.md", "C.md", "A.md"]);
  const save = io.save;
  io.save = async () => {
    throw Error("disk full");
  };
  await assert.rejects(plugin.flushChanges(), /disk full/);
  assert.deepEqual(content(), {});
  assert.equal(plugin.changes.length, 3);
  assert.deepEqual(plugin.stable.names("A"), ["B.md", "D.md", "C.md", "A.md"]);
  io.save = save;
  await plugin.flushChanges();
  assert.deepEqual(content().A, ["B.md", "D.md", "C.md", "A.md"]);
  assert.equal(plugin.changes.length, 0);
  assert.equal(stats.writes, 1);
});

test("new events during an asynchronous save form the next complete transaction", async () => {
  const { plugin, content, io, stats } = await pluginFixture({});
  plugin.stable.observe("A", ["B.md", "D.md"], true);
  const save = io.save;
  let release, started;
  const saving = new Promise((resolve) => {
    started = resolve;
  });
  io.save = async (data) => {
    started();
    await new Promise((resolve) => {
      release = resolve;
    });
    await save(data);
  };
  plugin.queueChange({ kind: "rename", from: "A/B.md", to: "A/Z.md" });
  const flushing = plugin.flushChanges();
  await saving;
  plugin.queueChange({ kind: "rename", from: "A/Z.md", to: "A/C.md" });
  plugin.queueChange({ kind: "create", path: "A/A.md" });
  io.save = save;
  release();
  await flushing;
  await plugin.flushChanges();
  assert.deepEqual(content().A, ["C.md", "D.md", "A.md"]);
  assert.equal(stats.writes, 2);
});
