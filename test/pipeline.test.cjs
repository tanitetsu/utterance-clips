const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { runPipeline } = require("../src/lib/pipeline.cjs");
const { readMeta } = require("../src/lib/meta.cjs");
const { probeDurationSec } = require("../src/lib/ffmpeg.cjs");
const { writeWav, tempDir, tone, silence } = require("./helpers.cjs");

/**
 * テスト用のダミー文字起こし: 短縮後の音声を前半・後半の2発話に分ける。
 * OpenAI は呼ばない。
 */
async function fakeTranscribe(_client, cleanedWav) {
  const duration = await probeDurationSec(cleanedWav);
  const half = duration / 2;
  return {
    text: "",
    segments: [
      { start: 0, end: half, text: "前半の発話です" },
      { start: half, end: duration, text: "後半の発話です" },
    ],
  };
}

function sourceAudio(root) {
  // 発話1秒、短いポーズ、発話1秒、長い無音2秒、発話1秒
  return writeWav(path.join(root, "source.wav"), [tone(1), silence(0.3), tone(1), silence(2), tone(1)]);
}

function run(sourceFile, outputRoot, transcribe) {
  return runPipeline({
    sourceFile,
    outputRoot,
    apiKey: "test-key",
    longSilenceSec: 0.8,
    keepSilenceSec: 0.18,
    silenceDb: -40,
    titleMaxChars: 24,
    transcribe,
  });
}

test("runPipeline writes meta.json and clips, and leaves no intermediates", async (t) => {
  const root = tempDir(t, "uc-pipeline-");
  const sourceFile = sourceAudio(root);
  const outputRoot = path.join(root, "out");

  const result = await run(sourceFile, outputRoot, fakeTranscribe);

  const projectDir = result.projectDir;
  assert.deepEqual(fs.readdirSync(outputRoot), [path.basename(projectDir)]);
  assert.ok(!fs.existsSync(path.join(projectDir, "_work")), "_work/ is removed");
  assert.ok(!fs.existsSync(path.join(projectDir, "cleaned-master.wav")), "no master copy is kept");

  const meta = readMeta(projectDir);
  assert.equal(meta.version, 1);
  assert.equal(meta.sourceFile, "source.wav");
  assert.equal("projectDir" in meta, false, "meta.json does not store the folder's absolute path");
  assert.deepEqual(
    meta.segments.map((s) => [s.id, s.status, s.title]),
    [
      ["001", "active", "前半の発話です"],
      ["002", "active", "後半の発話です"],
    ],
  );

  // 長い無音は削られ、2つのクリップで短縮後の音声を覆う。
  const clipDurations = [];
  for (const seg of meta.segments) {
    const clip = path.join(projectDir, seg.file);
    assert.ok(fs.existsSync(clip), `${seg.file} exists`);
    clipDurations.push(await probeDurationSec(clip));
  }
  const cleaned = clipDurations.reduce((a, b) => a + b, 0);
  assert.ok(cleaned < 4.6, `long silence should be shortened: clips total ${cleaned}s`);
  assert.ok(cleaned > 3.3, `the short pause should be kept: clips total ${cleaned}s`);
  assert.ok(Math.abs(clipDurations[0] - clipDurations[1]) < 0.15, "clips split the audio in half");
});

test("runPipeline removes the half-built project when transcription fails", async (t) => {
  const root = tempDir(t, "uc-pipeline-");
  const sourceFile = sourceAudio(root);
  const outputRoot = path.join(root, "out");

  await assert.rejects(
    run(sourceFile, outputRoot, async () => {
      throw new Error("APIが混雑しています");
    }),
    /APIが混雑しています/,
  );

  assert.deepEqual(fs.readdirSync(outputRoot), []);
});

test("runPipeline removes the half-built project when no utterance is found", async (t) => {
  const root = tempDir(t, "uc-pipeline-");
  const sourceFile = sourceAudio(root);
  const outputRoot = path.join(root, "out");

  await assert.rejects(
    run(sourceFile, outputRoot, async () => ({ text: "", segments: [] })),
    /発話セグメントが得られませんでした/,
  );

  assert.deepEqual(fs.readdirSync(outputRoot), []);
});

test("runPipeline says so when the intermediates cannot be removed", async (t) => {
  const root = tempDir(t, "uc-pipeline-");
  const sourceFile = sourceAudio(root);
  const outputRoot = path.join(root, "out");
  // すべての削除が失敗する（ファイルが開かれたままの状態の再現）。
  t.mock.method(fs, "rmSync", (target) => {
    throw Object.assign(new Error(`EBUSY: resource busy or locked, rm '${target}'`), { code: "EBUSY" });
  });

  await assert.rejects(
    run(sourceFile, outputRoot, async () => {
      throw new Error("APIが混雑しています");
    }),
    (err) => /APIが混雑しています/.test(err.message) && /中間ファイルを削除できませんでした/.test(err.message),
  );
});
