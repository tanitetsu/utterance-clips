const fs = require("fs");
const os = require("os");
const path = require("path");

const SAMPLE_RATE = 16000;

// 後片付け用に取っておく: テストが fs.rmSync を失敗する版に差し替えることがあるため。
const realRmSync = fs.rmSync;

const tone = (seconds) => ({ seconds, tone: true });
const silence = (seconds) => ({ seconds, tone: false });

/**
 * 16 kHz・モノラル・16bit の WAV を ffmpeg を使わずに作る。
 * 例: writeWav(file, [tone(1), silence(2), tone(1)])。tone は 440 Hz のサイン波で、
 * 無音と判定されない程度の音量にしてある。
 */
function writeWav(file, spans) {
  const samples = [];
  for (const span of spans) {
    const count = Math.round(span.seconds * SAMPLE_RATE);
    for (let k = 0; k < count; k += 1) {
      samples.push(span.tone ? Math.round(Math.sin((2 * Math.PI * 440 * k) / SAMPLE_RATE) * 8000) : 0);
    }
  }
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => data.writeInt16LE(value, i * 2));

  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

/** OS の一時フォルダの下に作るフォルダ。テスト終了時に削除する。 */
function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      realRmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  return dir;
}

module.exports = { writeWav, tempDir, tone, silence };
