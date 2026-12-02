const fs = require("fs");
const path = require("path");

// projectDir はあえて保存しない: フォルダは移動でき、視聴画面には開いた時点の
// パスを渡すため。
function emptyMeta({ sourceFile }) {
  return {
    version: 1,
    sourceFile: path.basename(sourceFile),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    segments: [],
  };
}

function readMeta(projectDir) {
  const file = path.join(projectDir, "meta.json");
  if (!fs.existsSync(file)) {
    throw new Error(`meta.json がありません: ${file}`);
  }
  const raw = fs.readFileSync(file, "utf8");
  // Windows Notepad などが付ける BOM を除去
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  let meta;
  try {
    meta = JSON.parse(text);
  } catch (err) {
    throw new Error(`meta.json の形式が不正です: ${err.message}`);
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    throw new Error("meta.json の形式が不正です（オブジェクトではありません）");
  }
  if (!Array.isArray(meta.segments)) {
    meta.segments = [];
  }
  // status 未設定は視聴対象として扱う（旧データ・手編集への耐性）
  for (const seg of meta.segments) {
    if (seg && (seg.status == null || seg.status === "")) {
      seg.status = "active";
    }
  }
  return meta;
}

function writeMeta(projectDir, meta) {
  meta.updatedAt = new Date().toISOString();
  const file = path.join(projectDir, "meta.json");
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return meta;
}

function isActiveStatus(status) {
  return status == null || status === "" || status === "active";
}

function activeSegments(meta) {
  return (meta.segments || []).filter((s) => s && isActiveStatus(s.status));
}

function summarizeSegments(meta) {
  const all = meta.segments || [];
  const counts = { total: all.length, active: 0, deleted: 0, merged: 0, other: 0 };
  for (const seg of all) {
    if (!seg) {
      counts.other += 1;
      continue;
    }
    if (isActiveStatus(seg.status)) counts.active += 1;
    else if (seg.status === "deleted") counts.deleted += 1;
    else if (seg.status === "merged") counts.merged += 1;
    else counts.other += 1;
  }
  return counts;
}

function nextSegmentId(meta) {
  let max = 0;
  for (const s of meta.segments || []) {
    const n = Number.parseInt(String(s.id).replace(/\D/g, ""), 10);
    if (!Number.isNaN(n)) max = Math.max(max, n);
  }
  return String(max + 1).padStart(3, "0");
}

function makeTitle(text, maxChars = 24) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (!compact) return "(無音)";
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars)}…`;
}

module.exports = {
  emptyMeta,
  readMeta,
  writeMeta,
  isActiveStatus,
  activeSegments,
  summarizeSegments,
  nextSegmentId,
  makeTitle,
};
