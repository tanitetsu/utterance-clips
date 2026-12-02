const fs = require("fs");
const path = require("path");
const {
  readMeta,
  writeMeta,
  activeSegments,
  isActiveStatus,
  summarizeSegments,
  nextSegmentId,
  makeTitle,
} = require("./meta.cjs");
const { concatWavs } = require("./ffmpeg.cjs");
const { ensureDir } = require("./paths.cjs");

/**
 * 音声を audio/_archived/ へ移す。移せたものは `moved` に記録し、
 * restoreMovedFiles() で元に戻せるようにする。
 */
function archiveFile(projectDir, relFile, moved = []) {
  const src = path.join(projectDir, relFile);
  if (!fs.existsSync(src)) return null;
  const archivedDir = ensureDir(path.join(projectDir, "audio", "_archived"));
  const dest = path.join(archivedDir, path.basename(relFile));
  let finalDest = dest;
  let i = 1;
  while (fs.existsSync(finalDest)) {
    const ext = path.extname(dest);
    const stem = path.basename(dest, ext);
    finalDest = path.join(archivedDir, `${stem}_${i}${ext}`);
    i += 1;
  }
  fs.renameSync(src, finalDest);
  moved.push({ from: src, to: finalDest });
  return path.relative(projectDir, finalDest).replace(/\\/g, "/");
}

/**
 * アーカイブへ移した音声を元の位置へ戻す。meta.json は writeMeta() の最後の
 * リネームでだけ置き換わるため、書き込みに失敗したあとも元のパスを指したまま。
 * そのとおりの配置に戻す。戻せなかった移動を返す。
 */
function restoreMovedFiles(moved) {
  const failures = [];
  for (const { from, to } of [...moved].reverse()) {
    try {
      fs.renameSync(to, from);
    } catch {
      failures.push(`${to} → ${from}`);
    }
  }
  return failures;
}

/**
 * meta.json は更新前のままなので、戻せなかったファイルは画面に出して
 * 利用者に元の位置へ戻してもらう（中途半端な active を黙って残さない）。
 */
function rollbackError(err, failures) {
  if (failures.length === 0) return err;
  return new Error(
    `${err.message}（元に戻せなかったファイルがあります。meta.json は更新前の内容です。次のファイルを元の位置へ移動してください: ${failures.join("、")}）`,
  );
}

function updateTitle(projectDir, segmentId, title) {
  const meta = readMeta(projectDir);
  const seg = meta.segments.find((s) => s.id === segmentId && isActiveStatus(s.status));
  if (!seg) throw new Error(`セグメントが見つかりません: ${segmentId}`);
  seg.title = String(title || "").trim() || makeTitle(seg.text);
  writeMeta(projectDir, meta);
  return meta;
}

function deleteSegment(projectDir, segmentId) {
  const meta = readMeta(projectDir);
  const seg = meta.segments.find((s) => s.id === segmentId && isActiveStatus(s.status));
  if (!seg) throw new Error(`セグメントが見つかりません: ${segmentId}`);
  // 失敗時は meta もファイルもロールバック（design §6.4-5 と同じ規則）
  const moved = [];
  try {
    seg.status = "deleted";
    if (seg.file) {
      const archived = archiveFile(projectDir, seg.file, moved);
      if (archived) seg.archivedFile = archived;
    }
    writeMeta(projectDir, meta);
  } catch (err) {
    throw rollbackError(err, restoreMovedFiles(moved));
  }
  return meta;
}

/**
 * Merge two adjacent active segments into a NEW audio file.
 * Originals are archived; never overwritten (design §6.4).
 */
async function mergeSegments(projectDir, leftId, rightId, { padMs = 200, titleMaxChars = 24 } = {}) {
  const meta = readMeta(projectDir);
  const actives = activeSegments(meta);
  const leftIndex = actives.findIndex((s) => s.id === leftId);
  if (leftIndex < 0) throw new Error(`左セグメントが見つかりません: ${leftId}`);
  const left = actives[leftIndex];
  const right = actives[leftIndex + 1];
  if (!right || right.id !== rightId) {
    throw new Error("結合は隣り合う2つの文だけできます");
  }

  const newId = nextSegmentId(meta);
  const audioDir = ensureDir(path.join(projectDir, "audio"));
  const newRel = `audio/${newId}.wav`;
  const newAbs = path.join(projectDir, newRel);
  const leftAbs = path.join(projectDir, left.file);
  const rightAbs = path.join(projectDir, right.file);

  await concatWavs([leftAbs, rightAbs], newAbs, { padMs });

  const mergedText = `${left.text || ""} ${right.text || ""}`.replace(/\s+/g, " ").trim();
  const newSeg = {
    id: newId,
    file: newRel,
    title: makeTitle(mergedText, titleMaxChars),
    text: mergedText,
    status: "active",
    mergedFrom: [left.id, right.id],
  };

  // ここから先で失敗したらすべて取り消す: 新規ファイルを削除し、アーカイブへ
  // 移した元ファイルを戻して、meta.json（まだ未更新）の内容どおりにする。
  const moved = [];
  try {
    const archivedLeft = archiveFile(projectDir, left.file, moved);
    const archivedRight = archiveFile(projectDir, right.file, moved);
    left.status = "merged";
    right.status = "merged";
    if (archivedLeft) left.archivedFile = archivedLeft;
    if (archivedRight) right.archivedFile = archivedRight;

    const insertAt = meta.segments.findIndex((s) => s.id === left.id);
    meta.segments.splice(insertAt + 1, 0, newSeg);
    // Keep history but viewer uses active only; move newSeg to replace visual order:
    // Ensure newSeg appears where left was among actives by placing it right after left entry.
    writeMeta(projectDir, meta);
  } catch (err) {
    try {
      if (fs.existsSync(newAbs)) fs.unlinkSync(newAbs);
    } catch {
      /* ignore */
    }
    throw rollbackError(err, restoreMovedFiles(moved));
  }

  return meta;
}

function listActiveForUi(projectDir) {
  if (!projectDir || !fs.existsSync(projectDir)) {
    throw new Error(`フォルダが見つかりません: ${projectDir || "(空)"}`);
  }
  const metaPath = path.join(projectDir, "meta.json");
  if (!fs.existsSync(metaPath)) {
    throw new Error(`このフォルダに meta.json がありません: ${projectDir}`);
  }
  const meta = readMeta(projectDir);
  const counts = summarizeSegments(meta);
  const audioDir = path.join(projectDir, "audio");
  const active = activeSegments(meta);
  return {
    meta: { ...meta, projectDir },
    segments: active.map((s) => ({
      id: s.id,
      title: s.title,
      text: s.text,
      file: s.file,
      absFile: path.join(projectDir, s.file || ""),
    })),
    diagnostics: {
      projectDir,
      metaPath,
      audioDirExists: fs.existsSync(audioDir),
      ...counts,
    },
  };
}

module.exports = {
  updateTitle,
  deleteSegment,
  mergeSegments,
  listActiveForUi,
};
