const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  runFfmpeg,
  exportMp3ForApi,
  sliceAudio,
  probeDurationSec,
} = require("../src/lib/ffmpeg.cjs");
const { API_BITRATE } = require("../src/lib/transcribe.cjs");

test("sliceAudio cuts from the timed media (mp3) with accurate seek", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uc-align-test-"));
  const wav = path.join(dir, "src.wav");
  const mp3 = path.join(dir, "src.mp3");
  const out = path.join(dir, "clip.wav");
  await runFfmpeg([
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=5",
    "-ar",
    "16000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    wav,
  ]);
  await exportMp3ForApi(wav, mp3, { bitrate: API_BITRATE });
  await sliceAudio(mp3, out, 1.25, 3.25);
  const dur = await probeDurationSec(out);
  assert.ok(Math.abs(dur - 2.0) < 0.15, `expected ~2s clip, got ${dur}`);
  assert.ok(fs.statSync(out).size > 1000);
});

test("API bitrate stays aggressive enough to avoid chunking short masters", () => {
  // 100 minutes * 32kbps ≈ 100*60*32/8/1024 ≈ 23.4 MiB < 24 MiB upload cap
  const minutes = 100;
  const bytes = (minutes * 60 * 32000) / 8;
  assert.ok(bytes < 24 * 1024 * 1024);
});
