import test from "node:test";
import assert from "node:assert/strict";
import { makeBackup, parseBackup, planRestore } from "../src/backup.ts";
import { OrderEditor } from "../src/stable-order.ts";
import { loadSettings } from "../src/settings-data.ts";

const settings = loadSettings({ excluded: ["Assets"] }, []);

test("portable backup round trips only order and independent format metadata", () => {
  const order = Object.fromEntries([
    ["/", ["Daily"]],
    ["constructor", ["x"]],
  ]);
  const backup = makeBackup(order);
  order["/"].push("Later");
  assert.deepEqual(Object.keys(backup).sort(), ["exportedAt", "folders", "format", "version"]);
  const parsed = parseBackup("\uFEFF" + JSON.stringify(backup));
  assert.deepEqual(parsed.folders["/"], ["Daily"]);
  assert.deepEqual(parsed.folders.constructor, ["x"]);
});

test("unsupported, malformed and duplicate entries are rejected", () => {
  const good = makeBackup({ A: ["B.md"] });
  for (const raw of [
    null,
    {},
    { ...good, version: 2 },
    { ...good, exportedAt: "" },
    { ...good, folders: null },
    { ...good, folders: { "../A": [] } },
    { ...good, folders: { A: ["B", "B"] } },
    { ...good, folders: { A: ["A/B"] } },
  ]) {
    assert.throws(() => parseBackup(JSON.stringify(raw)), /invalidBackup/);
  }
});

test("restore preserves offline ranks, local additions, unlisted folders and exclusions", () => {
  const backup = makeBackup({
    A: ["B", "offline", "C"],
    Daily: ["X"],
    "Daily/Sub": ["B"],
    "Assets/Sub": ["A"],
  });
  const current = { A: ["C", "D", "B", "E"], Other: ["untouched"] };
  const plan = planRestore(backup, current, settings);
  assert.deepEqual(
    { ...plan.updates },
    { A: ["B", "offline", "C", "D", "E"], Daily: ["X"], "Daily/Sub": ["B"] },
  );
  assert.equal(plan.skipped, 1);
  assert.deepEqual(current.Other, ["untouched"]);
  assert.deepEqual(
    Object.keys(planRestore(backup, { ...current, ...plan.updates }, settings).updates),
    [],
  );
  assert.notEqual(
    planRestore(backup, { ...current, A: ["C", "E", "B", "D"] }, settings).signature,
    plan.signature,
  );
});

test("restoring over an unrecorded directory fixes local would-be extras in their displayed order", () => {
  const backup = makeBackup({ A: ["B", "A", "offline"] });
  const plan = planRestore(backup, {}, settings, () => ["C", "E", "A", "D", "B"]);
  assert.deepEqual(plan.updates.A, ["B", "A", "offline", "C", "E", "D"]);
});

test("pending migration paths follow offline folder renames and deletions", () => {
  const editor = new OrderEditor({ "Daily/Sub": ["B", "A"] }, [], ["Daily", "Daily/Sub"]);
  editor.apply({ kind: "create", path: "Daily/X", destination: [] });
  editor.apply({ kind: "rename", from: "Daily/Sub/B", to: "Daily/Sub/C" });
  editor.apply({ kind: "rename", from: "Daily", to: "New" });
  assert.deepEqual(editor.pendingNativeFolders, ["New", "New/Sub"]);
  assert.deepEqual({ ...editor.result() }, { "New/Sub": ["C", "A"] });
  editor.apply({ kind: "delete", path: "New/Sub" });
  assert.deepEqual(editor.pendingNativeFolders, ["New"]);
  editor.apply({ kind: "delete", path: "New" });
  assert.deepEqual(editor.pendingNativeFolders, []);
});
