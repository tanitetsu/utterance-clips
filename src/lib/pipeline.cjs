const fs = require("fs");
const path = require("path");
const { ensureDir, makeProjectDir } = require("./paths.cjs");
const { emptyMeta, writeMeta, makeTitle } = require("./meta.cjs");
const {
  convertToWav,
  collapseLongSilence,
  sliceAudio,
} = require("./ffmpeg.cjs");
const { createClient, transcribeWav } = require("./transcribe.cjs");

/** 今回の処理で作ったフォルダを削除する。成功なら null、失敗ならその内容を返す。 */
function removeDirQuietly(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return null;
  } catch (err) {
    return `${target} (${err.message})`;
  }
}

/**
 * `transcribe` は差し替え可能。テストが OpenAI を呼ばずに一連の処理を
 * 実行できるようにする（既定は本物の文字起こし）。
 */
async function runPipeline({
  sourceFile,
  outputRoot,
  apiKey,
  longSilenceSec,
  keepSilenceSec,
  silenceDb,
  titleMaxChars,
  onProgress,
  transcribe = transcribeWav,
}) {
  if (!sourceFile || !fs.existsSync(sourceFile)) {
    throw new Error("音声ファイルが見つかりません");
  }
  ensureDir(outputRoot);
  const projectDir = makeProjectDir(outputRoot, sourceFile);
  const workDir = ensureDir(path.join(projectDir, "_work"));
  const audioDir = ensureDir(path.join(projectDir, "audio"));

  const report = (payload) => {
    if (onProgress) onProgress(payload);
  };

  let meta;
  try {
    report({ stage: "convert", message: "音声を変換しています…", ratio: 0.05 });
    const rawWav = path.join(workDir, "raw.wav");
    await convertToWav(sourceFile, rawWav);

    report({ stage: "silence", message: "長い無音を短縮しています…", ratio: 0.15 });
    const cleanedWav = path.join(workDir, "cleaned.wav");
    await collapseLongSilence(rawWav, cleanedWav, {
      longSilenceSec,
      keepSilenceSec,
      silenceDb,
    });

    const client = createClient(apiKey);
    const transcript = await transcribe(client, cleanedWav, workDir, (p) => {
      report({
        stage: p.stage || "transcribe",
        message: p.message || "文字起こし中…",
        ratio: 0.25 + (p.ratio || 0) * 0.45,
      });
    });

    if (!transcript.segments.length) {
      throw new Error("発話セグメントが得られませんでした。別の音声で試すか、無音閾値を緩めてください。");
    }

    meta = emptyMeta({ sourceFile });
    const total = transcript.segments.length;

    for (let i = 0; i < total; i++) {
      const seg = transcript.segments[i];
      const id = String(i + 1).padStart(3, "0");
      const rel = `audio/${id}.wav`;
      const abs = path.join(projectDir, rel);
      report({
        stage: "split",
        message: `発話を切り出し中… (${i + 1}/${total})`,
        ratio: 0.7 + (i / total) * 0.25,
      });
      // Cut from the SAME media Whisper timed (usually API mp3), not cleaned.wav.
      // Using WAV timestamps from an MP3 transcript causes title/audio mismatch.
      const mediaPath = seg.mediaPath || cleanedWav;
      const cutStart = Number.isFinite(seg.localStart) ? seg.localStart : seg.start;
      const cutEnd = Number.isFinite(seg.localEnd) ? seg.localEnd : seg.end;
      await sliceAudio(mediaPath, abs, cutStart, cutEnd);
      meta.segments.push({
        id,
        file: rel,
        title: makeTitle(seg.text, titleMaxChars),
        text: seg.text,
        status: "active",
        start: seg.start,
        end: seg.end,
      });
    }

    writeMeta(projectDir, meta);
  } catch (err) {
    // 途中までの成果物を残さない。meta.json は最後に書かれるので、それがない
    // プロジェクトは一度も使える状態になっておらず、フォルダごと削除する。
    const leftover = fs.existsSync(path.join(projectDir, "meta.json"))
      ? removeDirQuietly(workDir)
      : removeDirQuietly(projectDir);
    if (leftover) {
      const reason = err && err.message ? err.message : String(err);
      throw new Error(`${reason}（失敗した処理の中間ファイルを削除できませんでした: ${leftover}）`);
    }
    throw err;
  }

  report({ stage: "done", message: "完了しました", ratio: 1, projectDir });

  // クリップは切り出し済みなので、大きい中間ファイルはもう不要。
  removeDirQuietly(workDir);

  return { projectDir, meta };
}

module.exports = { runPipeline };
