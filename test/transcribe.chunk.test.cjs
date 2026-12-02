const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { transcribeWav } = require("../src/lib/transcribe.cjs");
const { writeWav, tempDir, tone } = require("./helpers.cjs");

/** ダミーの OpenAI クライアント。アップロードするファイル名から応答を組み立て、API には接続しない。 */
function fakeClient(calls, segmentsFor) {
  return {
    audio: {
      transcriptions: {
        create: async (params) => {
          // アップロード用ストリームを最後まで読み、ファイルハンドルを解放する。
          params.file.resume();
          if (!params.file.closed) {
            await new Promise((resolve) => params.file.on("close", resolve));
          }
          calls.push(params.file.path);
          return { text: "fake", segments: segmentsFor(params.file.path) };
        },
      },
    },
  };
}

test("transcribeWav uploads one file when it fits the size limit", async (t) => {
  const dir = tempDir(t, "uc-transcribe-");
  const wav = writeWav(path.join(dir, "src.wav"), [tone(6)]);
  const calls = [];
  const client = fakeClient(calls, () => [{ start: 0.5, end: 2.0, text: "一つ目" }]);

  const result = await transcribeWav(client, wav, dir, null);

  assert.deepEqual(calls, [path.join(dir, "for-api.mp3")]);
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].start, 0.5);
  assert.equal(result.segments[0].localStart, 0.5);
  assert.equal(result.segments[0].mediaPath, calls[0]);
});

test("transcribeWav splits an oversized upload into chunks and offsets their times", async (t) => {
  const dir = tempDir(t, "uc-transcribe-");
  const wav = writeWav(path.join(dir, "src.wav"), [tone(6)]);
  const calls = [];
  // 分割後の mp3 は開始秒をファイル名に持つ: chunk-00002.mp3 → 2秒から。
  const client = fakeClient(calls, (file) => {
    const chunkStart = Number(path.basename(file, ".mp3").replace(/\D/g, ""));
    return [{ start: 0.25, end: 1.5, text: `chunk starting at ${chunkStart}` }];
  });
  const progress = [];

  // 6秒・32 kbps は約24 KB。上限を1 KBにすれば分割送信の経路になり、2秒×3件に分かれる。
  const result = await transcribeWav(client, wav, dir, (p) => progress.push(p), {
    maxUploadBytes: 1024,
    chunkSec: 2,
  });

  assert.deepEqual(
    calls,
    [0, 2, 4].map((s) => path.join(dir, `chunk-${String(s).padStart(5, "0")}.mp3`)),
  );
  // 絶対時刻はチャンクの開始位置へずれる。切り出し用の時刻はチャンク内の相対時刻のまま。
  assert.deepEqual(result.segments.map((s) => s.start), [0.25, 2.25, 4.25]);
  assert.deepEqual(result.segments.map((s) => s.end), [1.5, 3.5, 5.5]);
  assert.deepEqual(result.segments.map((s) => s.localStart), [0.25, 0.25, 0.25]);
  assert.deepEqual(result.segments.map((s) => s.mediaPath), calls);
  assert.deepEqual(
    progress.filter((p) => p.stage === "transcribe").map((p) => p.message),
    ["文字起こし中… (1/3)", "文字起こし中… (2/3)", "文字起こし中… (3/3)"],
  );
});
