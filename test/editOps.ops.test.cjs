const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { emptyMeta, writeMeta, readMeta, activeSegments } = require("../src/lib/meta.cjs");
const { deleteSegment, mergeSegments } = require("../src/lib/editOps.cjs");
const { probeDurationSec } = require("../src/lib/ffmpeg.cjs");
const { writeWav, tempDir, tone } = require("./helpers.cjs");

/** active な1秒のクリップ 001〜003 があるプロジェクトを作る。 */
function makeProject(t) {
  const dir = tempDir(t, "uc-ops-");
  const meta = emptyMeta({ sourceFile: "a.wav" });
  for (const id of ["001", "002", "003"]) {
    writeWav(path.join(dir, "audio", `${id}.wav`), [tone(1)]);
    meta.segments.push({ id, file: `audio/${id}.wav`, title: id, text: id, status: "active" });
  }
  writeMeta(dir, meta);
  return dir;
}

const audio = (dir, ...names) => path.join(dir, "audio", ...names);

function clips(dir) {
  return fs.readdirSync(audio(dir, "")).filter((name) => name.endsWith(".wav")).sort();
}

function archived(dir) {
  return fs.existsSync(audio(dir, "_archived")) ? fs.readdirSync(audio(dir, "_archived")).sort() : [];
}

/** `where` が true を返すリネームを失敗させる（Windows でファイルがロックされた状態の再現）。 */
function failRenames(t, where) {
  const realRename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (where(String(from), String(to))) {
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), {
        code: "EPERM",
      });
    }
    return realRename(from, to);
  });
}

const metaJson = (dir) => fs.readFileSync(path.join(dir, "meta.json"), "utf8");

test("mergeSegments adds a new clip, archives the originals and keeps their place", async (t) => {
  const dir = makeProject(t);

  const meta = await mergeSegments(dir, "001", "002", { padMs: 200 });

  assert.deepEqual(
    meta.segments.map((s) => `${s.id}:${s.status}`),
    ["001:merged", "004:active", "002:merged", "003:active"],
  );
  // 視聴画面は配列順に active を並べる。結合後のクリップは 001/002 の位置に来る。
  assert.deepEqual(activeSegments(meta).map((s) => s.id), ["004", "003"]);
  assert.deepEqual(meta.segments[1].mergedFrom, ["001", "002"]);
  assert.equal(meta.segments[1].text, "001 002");
  // 1秒 + 200ms のパッド + 1秒
  const duration = await probeDurationSec(audio(dir, "004.wav"));
  assert.ok(Math.abs(duration - 2.2) < 0.1, `expected a ~2.2s merged clip, got ${duration}s`);
  assert.deepEqual(clips(dir), ["003.wav", "004.wav"]);
  assert.deepEqual(archived(dir), ["001.wav", "002.wav"]);
  assert.equal(readMeta(dir).segments[0].archivedFile, "audio/_archived/001.wav");
});

test("mergeSegments refuses segments that are not neighbours and changes nothing", async (t) => {
  const dir = makeProject(t);
  const before = metaJson(dir);

  await assert.rejects(mergeSegments(dir, "001", "003"), /隣り合う/);

  assert.equal(metaJson(dir), before);
  assert.deepEqual(clips(dir), ["001.wav", "002.wav", "003.wav"]);
  assert.deepEqual(archived(dir), []);
});

const mergeFailures = [
  ["the first original cannot be archived", (_from, to) => to.includes("_archived") && to.endsWith("001.wav")],
  ["the second original cannot be archived", (_from, to) => to.includes("_archived") && to.endsWith("002.wav")],
  ["meta.json cannot be replaced", (_from, to) => to.endsWith("meta.json")],
];

for (const [what, where] of mergeFailures) {
  test(`mergeSegments rolls back when ${what}`, async (t) => {
    const dir = makeProject(t);
    const before = metaJson(dir);
    failRenames(t, where);

    await assert.rejects(mergeSegments(dir, "001", "002", { padMs: 200 }), /EPERM/);

    // meta.json は変わらず 001/002 が active のまま。クリップはすべて元の位置に戻っていないと矛盾する
    assert.equal(metaJson(dir), before);
    assert.deepEqual(clips(dir), ["001.wav", "002.wav", "003.wav"]);
    assert.deepEqual(archived(dir), []);
  });
}

test("mergeSegments names the clips it could not put back", async (t) => {
  const dir = makeProject(t);
  // meta の書き込みが失敗し、さらに 002 をアーカイブから戻すのも失敗する。
  failRenames(
    t,
    (from, to) => to.endsWith("meta.json") || (from.includes("_archived") && to.endsWith("002.wav")),
  );

  await assert.rejects(
    mergeSegments(dir, "001", "002", { padMs: 200 }),
    (err) => /元に戻せなかったファイル/.test(err.message) && err.message.includes(path.join("_archived", "002.wav")),
  );
  assert.ok(fs.existsSync(audio(dir, "001.wav")), "001 is put back even though 002 was not");
  assert.ok(fs.existsSync(audio(dir, "_archived", "002.wav")));
});

test("deleteSegment archives the clip and drops it from the active list", (t) => {
  const dir = makeProject(t);

  deleteSegment(dir, "002");

  const meta = readMeta(dir);
  assert.deepEqual(
    meta.segments.map((s) => `${s.id}:${s.status}`),
    ["001:active", "002:deleted", "003:active"],
  );
  assert.equal(meta.segments[1].archivedFile, "audio/_archived/002.wav");
  assert.deepEqual(clips(dir), ["001.wav", "003.wav"]);
  assert.deepEqual(archived(dir), ["002.wav"]);
});

test("deleteSegment rolls back when meta.json cannot be replaced", (t) => {
  const dir = makeProject(t);
  const before = metaJson(dir);
  failRenames(t, (_from, to) => to.endsWith("meta.json"));

  assert.throws(() => deleteSegment(dir, "002"), /EPERM/);

  assert.equal(metaJson(dir), before);
  assert.deepEqual(clips(dir), ["001.wav", "002.wav", "003.wav"]);
  assert.deepEqual(archived(dir), []);
});

test("archiving never overwrites an older file of the same name", (t) => {
  const dir = makeProject(t);
  const older = audio(dir, "_archived", "002.wav");
  fs.mkdirSync(path.dirname(older));
  fs.writeFileSync(older, "older");

  deleteSegment(dir, "002");

  assert.equal(readMeta(dir).segments[1].archivedFile, "audio/_archived/002_1.wav");
  assert.equal(fs.readFileSync(older, "utf8"), "older");
  assert.deepEqual(archived(dir), ["002.wav", "002_1.wav"]);
});
