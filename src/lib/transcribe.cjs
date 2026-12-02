const fs = require("fs");
const path = require("path");
const OpenAI = require("openai");
const { exportMp3ForApi, sliceWav, probeDurationSec } = require("./ffmpeg.cjs");
const { explainOpenAiError } = require("./openaiErrors.cjs");

const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
const CHUNK_SEC = 10 * 60;
/** Prefer staying under the upload limit for ~80–100 min speech without chunking. */
const API_BITRATE = "32k";

function createClient(apiKey) {
  if (!apiKey) throw new Error("OpenAI API キーが設定されていません");
  return new OpenAI({ apiKey });
}

/**
 * Transcribe with utterance-level segments.
 * Timestamps are always relative to the same media file we return for cutting
 * (MP3 sent to the API), never remapped onto a different WAV timeline.
 * `maxUploadBytes` / `chunkSec` は本番と同じ上限を既定値にしてある。テストで
 * 短い音声でも分割送信の経路を通せるようにするための差し替え口。
 */
async function transcribeWav(client, wavPath, workDir, onProgress, {
  maxUploadBytes = MAX_UPLOAD_BYTES,
  chunkSec = CHUNK_SEC,
} = {}) {
  const mp3Path = path.join(workDir, "for-api.mp3");
  if (onProgress) onProgress({ stage: "compress", message: "API送信用に圧縮しています…" });
  await exportMp3ForApi(wavPath, mp3Path, { bitrate: API_BITRATE });

  const size = fs.statSync(mp3Path).size;
  if (size <= maxUploadBytes) {
    if (onProgress) onProgress({ stage: "transcribe", message: "文字起こし中…" });
    const part = await transcribeFile(client, mp3Path);
    return {
      text: part.text,
      segments: part.segments.map((seg) => ({
        ...seg,
        mediaPath: mp3Path,
        localStart: seg.start,
        localEnd: seg.end,
      })),
    };
  }

  const duration = await probeDurationSec(wavPath);
  const chunks = [];
  for (let start = 0; start < duration; start += chunkSec) {
    const end = Math.min(duration, start + chunkSec);
    const chunkWav = path.join(workDir, `chunk-${String(start).padStart(5, "0")}.wav`);
    const chunkMp3 = path.join(workDir, `chunk-${String(start).padStart(5, "0")}.mp3`);
    // Cut chunk from WAV for export only; Whisper times stay on the chunk MP3.
    await sliceWav(wavPath, chunkWav, start, end);
    await exportMp3ForApi(chunkWav, chunkMp3, { bitrate: API_BITRATE });
    chunks.push({ start, file: chunkMp3 });
  }

  const all = [];
  for (let i = 0; i < chunks.length; i++) {
    if (onProgress) {
      onProgress({
        stage: "transcribe",
        message: `文字起こし中… (${i + 1}/${chunks.length})`,
        ratio: i / chunks.length,
      });
    }
    const part = await transcribeFile(client, chunks[i].file);
    for (const seg of part.segments) {
      all.push({
        text: seg.text,
        // Absolute times are approximate (for meta only); cutting uses local* + mediaPath.
        start: seg.start + chunks[i].start,
        end: seg.end + chunks[i].start,
        mediaPath: chunks[i].file,
        localStart: seg.start,
        localEnd: seg.end,
      });
    }
  }

  return {
    text: all.map((s) => s.text).join(""),
    segments: all,
  };
}

async function transcribeFile(client, filePath) {
  let response;
  try {
    response = await client.audio.transcriptions.create({
      file: fs.createReadStream(filePath),
      model: "whisper-1",
      language: "ja",
      response_format: "verbose_json",
      timestamp_granularities: ["segment"],
    });
  } catch (err) {
    throw new Error(explainOpenAiError(err));
  }

  const segments = (response.segments || []).map((s) => ({
    start: Number(s.start) || 0,
    end: Number(s.end) || 0,
    text: String(s.text || "").trim(),
  })).filter((s) => s.text && s.end > s.start);

  return {
    text: String(response.text || ""),
    segments,
  };
}

module.exports = {
  createClient,
  transcribeWav,
  API_BITRATE,
  MAX_UPLOAD_BYTES,
};
