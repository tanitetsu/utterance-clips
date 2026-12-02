const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { collapseLongSilence, probeDurationSec, runFfmpeg } = require("../src/lib/ffmpeg.cjs");
const { writeWav, tempDir, tone, silence } = require("./helpers.cjs");

// silencedetect は 20 ms 単位で判定するため、多少の誤差を許して比べる。
const TOLERANCE_SEC = 0.06;

/** ファイル内のポーズ（50 ms 以上）の長さ（秒）を返す。 */
async function pauseLengths(file) {
  const stderr = await runFfmpeg(["-i", file, "-af", "silencedetect=noise=-40dB:d=0.05", "-f", "null", "-"]);
  const pauses = [];
  let start = null;
  for (const line of stderr.split(/\r?\n/)) {
    const match = line.match(/silence_(start|end): (-?[\d.]+)/);
    if (!match) continue;
    if (match[1] === "start") {
      start = Number(match[2]);
    } else if (start !== null) {
      pauses.push(Number(match[2]) - start);
      start = null;
    }
  }
  return pauses;
}

function assertNear(actual, expected, what) {
  assert.ok(
    Math.abs(actual - expected) <= TOLERANCE_SEC,
    `${what}: expected about ${expected}s, got ${actual}s`,
  );
}

test("collapseLongSilence shortens long silences to the kept pause and leaves short ones", async (t) => {
  const dir = tempDir(t, "uc-silence-");
  const src = writeWav(path.join(dir, "src.wav"), [
    silence(2), // before the first utterance
    tone(1),
    silence(0.3),
    tone(1),
    silence(2), // between utterances
    tone(1),
    silence(0.85), // just over the threshold
    tone(1),
    silence(0.7), // just under the threshold
    tone(1),
    silence(3), // after the last utterance
  ]);
  const out = path.join(dir, "out.wav");

  await collapseLongSilence(src, out, { longSilenceSec: 0.8, keepSilenceSec: 0.18, silenceDb: -40 });

  // 合計: 0.18 + 1 + 0.3 + 1 + 0.18 + 1 + 0.18 + 1 + 0.7 + 1 + 0.18
  assertNear(await probeDurationSec(out), 6.72, "total length");
  const pauses = await pauseLengths(out);
  assert.equal(pauses.length, 6);
  [0.18, 0.3, 0.18, 0.18, 0.7, 0.18].forEach((expected, i) => assertNear(pauses[i], expected, `pause ${i + 1}`));
});

test("collapseLongSilence keeps the pause length from the settings", async (t) => {
  const dir = tempDir(t, "uc-silence-");
  const src = writeWav(path.join(dir, "src.wav"), [tone(1), silence(2), tone(1)]);
  const out = path.join(dir, "out.wav");

  await collapseLongSilence(src, out, { longSilenceSec: 0.8, keepSilenceSec: 0.5, silenceDb: -40 });

  const pauses = await pauseLengths(out);
  assert.equal(pauses.length, 1);
  assertNear(pauses[0], 0.5, "pause");
});

test("collapseLongSilence copies the audio unchanged when no pause is long enough", async (t) => {
  const dir = tempDir(t, "uc-silence-");
  const src = writeWav(path.join(dir, "src.wav"), [tone(1), silence(0.79), tone(1)]);
  const out = path.join(dir, "out.wav");

  await collapseLongSilence(src, out, { longSilenceSec: 0.8, keepSilenceSec: 0.18, silenceDb: -40 });

  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(src)));
});
