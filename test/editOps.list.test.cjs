const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { writeMeta, emptyMeta } = require("../src/lib/meta.cjs");
const { listActiveForUi } = require("../src/lib/editOps.cjs");

function tempProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "uc-list-"));
}

test("listActiveForUi returns active segments and diagnostics", () => {
  const dir = tempProject();
  const meta = emptyMeta({ sourceFile: "a.wav", projectDir: dir });
  meta.segments.push({ id: "001", file: "audio/001.wav", title: "a", text: "a", status: "active" });
  meta.segments.push({ id: "002", file: "audio/002.wav", title: "b", text: "b", status: "deleted" });
  meta.segments.push({ id: "003", file: "audio/003.wav", title: "c", text: "c", status: "merged" });
  writeMeta(dir, meta);

  const payload = listActiveForUi(dir);
  assert.equal(payload.segments.length, 1);
  assert.equal(payload.segments[0].id, "001");
  assert.equal(payload.meta.projectDir, dir);
  assert.equal(payload.diagnostics.total, 3);
  assert.equal(payload.diagnostics.active, 1);
  assert.equal(payload.diagnostics.deleted, 1);
  assert.equal(payload.diagnostics.merged, 1);
});

test("listActiveForUi treats missing status as active", () => {
  const dir = tempProject();
  const meta = emptyMeta({ sourceFile: "a.wav", projectDir: dir });
  meta.segments.push({ id: "065", file: "audio/065.wav", title: "x", text: "x" });
  writeMeta(dir, meta);

  const payload = listActiveForUi(dir);
  assert.equal(payload.segments.length, 1);
  assert.equal(payload.segments[0].id, "065");
  assert.equal(payload.diagnostics.active, 1);
});

test("listActiveForUi explains empty active set", () => {
  const dir = tempProject();
  const meta = emptyMeta({ sourceFile: "a.wav", projectDir: dir });
  meta.segments.push({ id: "001", file: "audio/001.wav", title: "a", text: "a", status: "deleted" });
  writeMeta(dir, meta);

  const payload = listActiveForUi(dir);
  assert.equal(payload.segments.length, 0);
  assert.equal(payload.diagnostics.total, 1);
  assert.equal(payload.diagnostics.active, 0);
  assert.equal(payload.diagnostics.deleted, 1);
});

test("listActiveForUi rejects folder without meta.json", () => {
  const dir = tempProject();
  assert.throws(() => listActiveForUi(dir), /meta\.json/);
});

test("readMeta tolerates UTF-8 BOM", () => {
  const { readMeta } = require("../src/lib/meta.cjs");
  const dir = tempProject();
  const meta = emptyMeta({ sourceFile: "a.wav", projectDir: dir });
  meta.segments.push({ id: "001", file: "audio/001.wav", title: "t", text: "t", status: "active" });
  const file = path.join(dir, "meta.json");
  fs.writeFileSync(file, `\uFEFF${JSON.stringify(meta, null, 2)}`, "utf8");
  const loaded = readMeta(dir);
  assert.equal(loaded.segments.length, 1);
});
