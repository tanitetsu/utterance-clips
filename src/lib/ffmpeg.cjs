const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

let ffmpegPath;
try {
  ffmpegPath = require("ffmpeg-static");
} catch {
  ffmpegPath = "ffmpeg";
}

function runFfmpeg(args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (buf) => {
      const text = buf.toString();
      stderr += text;
      if (onStderr) onStderr(text);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg failed (${code}): ${stderr.slice(-800)}`));
    });
  });
}

async function convertToWav(inputPath, outputPath) {
  await runFfmpeg([
    "-y",
    "-i",
    inputPath,
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    outputPath,
  ]);
  return outputPath;
}

/**
 * minSec 秒以上の無音を [開始, 終了]（秒）の組で返す。ファイル末尾まで
 * 続く無音は end === null になる。
 */
async function detectSilences(inputPath, { minSec, silenceDb }) {
  const stderr = await runFfmpeg([
    "-i",
    inputPath,
    "-af",
    `silencedetect=noise=${silenceDb}dB:d=${minSec}`,
    "-f",
    "null",
    "-",
  ]);
  const silences = [];
  let start = null;
  for (const line of stderr.split(/\r?\n/)) {
    const match = line.match(/silence_(start|end): (-?[\d.]+)/);
    if (!match) continue;
    if (match[1] === "start") {
      start = Math.max(0, Number(match[2]));
    } else if (start !== null) {
      silences.push([start, Number(match[2])]);
      start = null;
    }
  }
  if (start !== null) silences.push([start, null]);
  return silences;
}

/**
 * longSilenceSec 秒以上の無音を keepSilenceSec 秒のポーズに短縮する。ポーズは
 * 次の発話の直前に置く。これより短いポーズはそのまま残す。
 * silenceremove ではできない: stop_silence は stop_duration に上乗せして残るため、
 * ポーズが longSilenceSec + keepSilenceSec 秒になってしまう。
 * まず無音を検出し、音声を「残す区間」と「削る区間」に交互に分けて、残す側だけを
 * 1パスでつなぎ直す。
 */
async function collapseLongSilence(inputWav, outputWav, {
  longSilenceSec = 0.8,
  keepSilenceSec = 0.18,
  silenceDb = -40,
} = {}) {
  let silences = await detectSilences(inputWav, { minSec: longSilenceSec, silenceDb });
  if (silences.some(([, end]) => end === null)) {
    // ファイル末尾まで続く無音は、ffmpeg によっては終了位置が報告されないことがある。
    const totalSec = await probeDurationSec(inputWav);
    silences = silences.map(([start, end]) => [start, end === null ? totalSec : end]);
  }

  // 削る区間。両端は無音の内側にあり、下のグラフの 10 ms フレームに合わせて
  // ずらす。発話は削られず、残るポーズは keepSilenceSec〜keepSilenceSec + 20 ms になる。
  const snapUp = (sec) => Math.ceil(sec * 100 - 1e-6) / 100;
  const snapDown = (sec) => Math.floor(sec * 100 + 1e-6) / 100;
  const drops = [];
  for (const [start, end] of silences) {
    const from = snapUp(start);
    const to = snapDown(end - keepSilenceSec);
    // 残すポーズより短い無音には触らない。
    if (to > from && (!drops.length || from > drops[drops.length - 1][1])) drops.push([from, to]);
  }

  if (drops.length === 0) {
    fs.copyFileSync(inputWav, outputWav);
    return outputWav;
  }

  // asegment はタイムスタンプごとに1出力と、最初のタイムスタンプより前の音声用に
  // 1出力を作る。出力は「残す」「削る」が交互になる。
  const timestamps = drops.flat();
  const startsKept = timestamps[0] !== 0;
  if (!startsKept) timestamps.shift();
  const padCount = timestamps.length + 1;
  const kept = [];
  const removed = [];
  for (let i = 0; i < padCount; i += 1) {
    ((i % 2 === 0) === startsKept ? kept : removed).push(i);
  }

  const scriptFile = path.join(path.dirname(outputWav), `_trim_${Date.now()}.txt`);
  try {
    // グラフはファイルで渡す: 長い録音には無音が数百か所あり、Windows の
    // コマンドライン長の上限を超えるため。
    const pads = Array.from({ length: padCount }, (_, i) => `[g${i}]`).join("");
    const graph = [
      `[0:a]asetnsamples=n=160:p=0,asegment=timestamps=${timestamps.join("|")}${pads}`,
      ...removed.map((i) => `[g${i}]anullsink`),
      ...kept.map((i) => `[g${i}]asetpts=PTS-STARTPTS[k${i}]`),
      `${kept.map((i) => `[k${i}]`).join("")}concat=n=${kept.length}:v=0:a=1[out]`,
    ].join(";");
    fs.writeFileSync(scriptFile, graph, "utf8");

    await runFfmpeg([
      "-y",
      "-i",
      inputWav,
      "-filter_complex_script",
      scriptFile,
      "-map",
      "[out]",
      "-c:a",
      "pcm_s16le",
      outputWav,
    ]);
  } finally {
    try {
      fs.unlinkSync(scriptFile);
    } catch {
      /* ignore */
    }
  }
  return outputWav;
}

async function exportMp3ForApi(inputWav, outputMp3, { bitrate = "48k" } = {}) {
  await runFfmpeg([
    "-y",
    "-i",
    inputWav,
    "-ac",
    "1",
    "-ar",
    "16000",
    "-b:a",
    bitrate,
    outputMp3,
  ]);
  return outputMp3;
}

/**
 * Accurate cut: decode then seek (-ss after -i). Works for wav/mp3/etc.
 * Output is always 16 kHz mono PCM wav when outPath ends with .wav.
 */
async function sliceAudio(inputPath, outputPath, startSec, endSec) {
  const duration = Math.max(0.05, endSec - startSec);
  const args = [
    "-y",
    "-i",
    inputPath,
    "-ss",
    String(Math.max(0, startSec)),
    "-t",
    String(duration),
  ];
  if (String(outputPath).toLowerCase().endsWith(".wav")) {
    args.push("-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le");
  } else {
    args.push("-c", "copy");
  }
  args.push(outputPath);
  await runFfmpeg(args);
  return outputPath;
}

/** @deprecated prefer sliceAudio; kept for callers that already pass wav */
async function sliceWav(inputWav, outputWav, startSec, endSec) {
  return sliceAudio(inputWav, outputWav, startSec, endSec);
}

async function concatWavs(inputPaths, outputWav, { padMs = 0, sampleRate = 16000 } = {}) {
  if (inputPaths.length === 0) throw new Error("concat: no inputs");
  if (inputPaths.length === 1 && padMs <= 0) {
    fs.copyFileSync(inputPaths[0], outputWav);
    return outputWav;
  }

  const dir = path.dirname(outputWav);
  const listFile = path.join(dir, `_concat_${Date.now()}.txt`);
  const padFile = path.join(dir, `_pad_${Date.now()}.wav`);
  const lines = [];

  try {
    if (padMs > 0) {
      await runFfmpeg([
        "-y",
        "-f",
        "lavfi",
        "-i",
        `anullsrc=r=${sampleRate}:cl=mono`,
        "-t",
        String(padMs / 1000),
        "-c:a",
        "pcm_s16le",
        padFile,
      ]);
    }

    inputPaths.forEach((p, i) => {
      lines.push(`file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`);
      if (padMs > 0 && i < inputPaths.length - 1) {
        lines.push(`file '${padFile.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`);
      }
    });
    fs.writeFileSync(listFile, lines.join("\n"), "utf8");

    await runFfmpeg([
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listFile,
      "-c:a",
      "pcm_s16le",
      outputWav,
    ]);
  } finally {
    for (const f of [listFile, padFile]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
  }
  return outputWav;
}

async function probeDurationSec(inputPath) {
  return new Promise((resolve, reject) => {
    const ffprobe = ffmpegPath.includes("ffmpeg")
      ? ffmpegPath.replace(/ffmpeg(\.exe)?$/i, "ffprobe$1")
      : "ffprobe";
    const child = spawn(
      fs.existsSync(ffprobe) ? ffprobe : "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", inputPath],
      { windowsHide: true },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (b) => {
      out += b.toString();
    });
    child.stderr.on("data", (b) => {
      err += b.toString();
    });
    child.on("error", () => {
      // fallback via ffmpeg -i
      runFfmpeg(["-i", inputPath])
        .then(() => resolve(0))
        .catch((e) => {
          const m = String(e.message).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
          if (!m) return reject(e);
          resolve(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
        });
    });
    child.on("close", (code) => {
      if (code === 0) {
        const n = Number.parseFloat(out.trim());
        if (!Number.isNaN(n)) return resolve(n);
      }
      runFfmpeg(["-i", inputPath])
        .then(() => resolve(0))
        .catch((e) => {
          const m = String(e.message).match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
          if (!m) return reject(new Error(err || e.message));
          resolve(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
        });
    });
  });
}

module.exports = {
  ffmpegPath,
  runFfmpeg,
  convertToWav,
  collapseLongSilence,
  exportMp3ForApi,
  sliceAudio,
  sliceWav,
  concatWavs,
  probeDurationSec,
};
