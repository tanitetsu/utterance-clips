const state = {
  sourceFile: null,
  lastProjectDir: null,
  projectDir: null,
  segments: [],
  diagnostics: null,
  index: 0,
  offProgress: null,
};

const $ = (id) => document.getElementById(id);

function showTab(name) {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === name);
  });
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `panel-${name}`);
  });
  if (name === "viewer") {
    requestAnimationFrame(() => scrollActiveIntoView());
  }
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => showTab(btn.dataset.tab));
});

async function loadSettings() {
  const cfg = await window.api.getConfig();
  $("cfg-api-key").value = cfg.openaiApiKey || "";
  $("cfg-output-root").value = cfg.outputRoot || "";
  $("cfg-long-silence").value = cfg.longSilenceSec;
  $("cfg-keep-silence").value = cfg.keepSilenceSec;
  $("cfg-silence-db").value = cfg.silenceDb;
  $("cfg-merge-pad").value = cfg.mergePadMs;
}

function cleanIpcError(err) {
  const raw = err && (err.message || String(err));
  const m = String(raw).match(/Error invoking remote method '[^']+': Error: (.+)$/s);
  return (m && m[1]) || raw || String(err);
}

$("btn-save-config").addEventListener("click", async () => {
  try {
    await window.api.saveConfig({
      openaiApiKey: $("cfg-api-key").value.trim(),
      outputRoot: $("cfg-output-root").value.trim(),
      longSilenceSec: Number($("cfg-long-silence").value),
      keepSilenceSec: Number($("cfg-keep-silence").value),
      silenceDb: Number($("cfg-silence-db").value),
      mergePadMs: Number($("cfg-merge-pad").value),
    });
    $("cfg-status").textContent = "保存しました";
  } catch (err) {
    $("cfg-status").textContent = cleanIpcError(err);
  }
});

$("btn-test-openai").addEventListener("click", async () => {
  $("cfg-status").textContent = "接続テスト中…";
  try {
    // Save key first so the test uses what is on screen
    await window.api.saveConfig({
      openaiApiKey: $("cfg-api-key").value.trim(),
    });
    const result = await window.api.testOpenAi();
    $("cfg-status").textContent = result.message || "OK";
  } catch (err) {
    $("cfg-status").textContent = cleanIpcError(err);
  }
});

$("btn-pick-audio").addEventListener("click", async () => {
  const file = await window.api.openAudio();
  if (!file) return;
  state.sourceFile = file;
  $("picked-audio").textContent = file;
  $("btn-run").disabled = false;
});

$("btn-run").addEventListener("click", async () => {
  if (!state.sourceFile) return;
  $("btn-run").disabled = true;
  $("progress-bar").style.width = "0%";
  $("progress-text").textContent = "開始…";
  if (state.offProgress) state.offProgress();
  state.offProgress = window.api.onPipelineProgress((p) => {
    const pct = Math.round((p.ratio || 0) * 100);
    $("progress-bar").style.width = `${pct}%`;
    $("progress-text").textContent = p.message || p.stage || "";
  });
  try {
    const result = await window.api.runPipeline(state.sourceFile);
    state.lastProjectDir = result.projectDir;
    $("btn-open-result").disabled = false;
    $("progress-text").textContent = `完了: ${result.projectDir}`;
    await openProjectDir(result.projectDir);
    showTab("viewer");
  } catch (err) {
    $("progress-text").textContent = cleanIpcError(err);
  } finally {
    $("btn-run").disabled = false;
    if (state.offProgress) {
      state.offProgress();
      state.offProgress = null;
    }
  }
});

$("btn-open-result").addEventListener("click", async () => {
  if (state.lastProjectDir) await window.api.revealProject(state.lastProjectDir);
});

function formatEmptyDiagnostics(diag) {
  if (!diag) return "表示できる文がありません";
  const total = diag.total ?? 0;
  if (total === 0) {
    return "meta.json はあるがセグメントが0件です。別の処理済みフォルダを開いてください";
  }
  const parts = [`meta.json はあるが active セグメントが0件（全${total}件中）`];
  if (diag.deleted) parts.push(`削除 ${diag.deleted}`);
  if (diag.merged) parts.push(`結合済み ${diag.merged}`);
  if (diag.other) parts.push(`その他 ${diag.other}`);
  if (diag.audioDirExists === false) parts.push("audio フォルダなし");
  return parts.join(" / ");
}

async function applyProjectPayload(payload) {
  state.projectDir = (payload.meta && payload.meta.projectDir) || state.projectDir;
  state.segments = payload.segments || [];
  state.diagnostics = payload.diagnostics || null;
  if (state.index >= state.segments.length) state.index = Math.max(0, state.segments.length - 1);
  $("project-path").textContent = state.projectDir || "";
  renderList();
  selectIndex(state.index);
}

async function openProjectDir(dir) {
  const payload = await window.api.listProject(dir);
  state.projectDir = dir;
  await applyProjectPayload(payload);
}

$("btn-open-project").addEventListener("click", async () => {
  try {
    const payload = await window.api.openProject();
    if (!payload) return;
    state.projectDir = (payload.meta && payload.meta.projectDir) || state.projectDir;
    state.index = 0;
    await applyProjectPayload(payload);
  } catch (err) {
    const msg = cleanIpcError(err);
    state.projectDir = null;
    state.segments = [];
    state.diagnostics = null;
    state.index = 0;
    $("project-path").textContent = msg;
    $("viewer-status").textContent = msg;
    const empty = $("list-empty");
    if (empty) {
      empty.hidden = false;
      empty.textContent = msg;
    }
    $("segment-list").innerHTML = "";
    ["btn-prev", "btn-play", "btn-next", "btn-save-title", "btn-delete", "btn-merge"].forEach(
      (id) => ($(id).disabled = true),
    );
    $("title-input").value = "";
    $("title-input").disabled = true;
    $("text-view").value = "";
    $("player").removeAttribute("src");
  }
});

function renderList() {
  const ul = $("segment-list");
  const empty = $("list-empty");
  ul.innerHTML = "";
  if (!state.segments.length) {
    if (empty) {
      empty.hidden = false;
      empty.textContent = state.projectDir
        ? formatEmptyDiagnostics(state.diagnostics)
        : "フォルダを開くと文一覧が表示されます";
    }
    scrollActiveIntoView();
    return;
  }
  if (empty) empty.hidden = true;
  state.segments.forEach((seg, i) => {
    const li = document.createElement("li");
    li.dataset.index = String(i);
    if (i === state.index) li.classList.add("active");
    li.innerHTML = `<span class="id">${seg.id}</span> <span class="title"></span>`;
    li.querySelector(".title").textContent = seg.title || "(無題)";
    li.addEventListener("click", () => selectIndex(i, true));
    ul.appendChild(li);
  });
  scrollActiveIntoView();
}

function syncActiveListItem() {
  const ul = $("segment-list");
  const items = ul.querySelectorAll("li");
  if (items.length !== state.segments.length) {
    renderList();
    return;
  }
  items.forEach((li, i) => {
    li.classList.toggle("active", i === state.index);
  });
  scrollActiveIntoView();
}

function scrollActiveIntoView() {
  const active = $("segment-list")?.querySelector("li.active");
  if (!active) return;
  active.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function selectIndex(i, autoplay = false) {
  if (!state.segments.length) {
    $("title-input").value = "";
    $("title-input").disabled = true;
    $("text-view").value = "";
    $("player").removeAttribute("src");
    ["btn-prev", "btn-play", "btn-next", "btn-save-title", "btn-delete", "btn-merge"].forEach(
      (id) => ($(id).disabled = true),
    );
    $("viewer-status").textContent = state.projectDir
      ? formatEmptyDiagnostics(state.diagnostics)
      : "フォルダ未選択";
    renderList();
    return;
  }
  state.index = Math.max(0, Math.min(i, state.segments.length - 1));
  const seg = state.segments[state.index];
  $("title-input").disabled = false;
  $("title-input").value = seg.title || "";
  $("text-view").value = seg.text || "";
  $("player").src = pathToFileUrl(seg.absFile);
  $("btn-prev").disabled = state.index <= 0;
  $("btn-next").disabled = state.index >= state.segments.length - 1;
  $("btn-play").disabled = false;
  $("btn-save-title").disabled = false;
  $("btn-delete").disabled = false;
  $("btn-merge").disabled = state.index >= state.segments.length - 1;
  $("viewer-status").textContent = `${state.index + 1} / ${state.segments.length}`;
  syncActiveListItem();
  if (autoplay) playCurrent();
}

function pathToFileUrl(absPath) {
  const normalized = String(absPath).replace(/\\/g, "/");
  if (/^[A-Za-z]:/.test(normalized)) {
    return `file:///${normalized}`;
  }
  return `file://${normalized}`;
}

function playCurrent() {
  const player = $("player");
  player.currentTime = 0;
  player.play().catch(() => {});
}

$("btn-play").addEventListener("click", () => playCurrent());
$("btn-prev").addEventListener("click", () => selectIndex(state.index - 1, true));
$("btn-next").addEventListener("click", () => selectIndex(state.index + 1, true));

window.addEventListener("keydown", (e) => {
  if (!$("panel-viewer").classList.contains("active")) return;
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (e.key === "ArrowUp") {
    e.preventDefault();
    selectIndex(state.index - 1, true);
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    selectIndex(state.index + 1, true);
  } else if (e.key === " ") {
    e.preventDefault();
    const player = $("player");
    if (player.paused) playCurrent();
    else player.pause();
  }
});

$("btn-save-title").addEventListener("click", async () => {
  const seg = state.segments[state.index];
  if (!seg) return;
  try {
    const payload = await window.api.updateTitle(state.projectDir, seg.id, $("title-input").value);
    await applyProjectPayload(payload);
    $("viewer-status").textContent = "タイトルを保存しました";
  } catch (err) {
    $("viewer-status").textContent = cleanIpcError(err);
  }
});

$("btn-delete").addEventListener("click", async () => {
  const seg = state.segments[state.index];
  if (!seg) return;
  if (!confirm(`「${seg.title}」を削除しますか？\n音声は _archived に移します。`)) return;
  try {
    const payload = await window.api.deleteSegment(state.projectDir, seg.id);
    await applyProjectPayload(payload);
  } catch (err) {
    $("viewer-status").textContent = cleanIpcError(err);
  }
});

$("btn-merge").addEventListener("click", async () => {
  const left = state.segments[state.index];
  const right = state.segments[state.index + 1];
  if (!left || !right) return;
  if (!confirm(`「${left.title}」と「${right.title}」を結合します。\n新規ファイルを作成し、元ファイルはアーカイブします。`)) {
    return;
  }
  try {
    $("viewer-status").textContent = "結合中…";
    const payload = await window.api.mergeSegments(state.projectDir, left.id, right.id);
    await applyProjectPayload(payload);
    $("viewer-status").textContent = "結合しました（新規ファイル）";
  } catch (err) {
    $("viewer-status").textContent = cleanIpcError(err);
  }
});

loadSettings().catch((err) => {
  $("cfg-status").textContent = cleanIpcError(err);
});
