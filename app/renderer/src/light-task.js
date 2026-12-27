// Keep the processing workspace on a real complex task. Only the repository
// selection and the floating controls refer to the light task.
let lastComplexTaskId = "";
let lightFloatGroup = "";
let lightFloat = null;
let taskKindUndo = null;
let taskKindBusy = false;
const focusTimer = { open: false, mode: "pomodoro", running: false, sec: 25 * 60, handle: 0 };

function formatFocusTimer(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function stopFocusTimerTick() {
  if (focusTimer.handle) {
    window.clearInterval(focusTimer.handle);
    focusTimer.handle = 0;
  }
}

function syncFocusTimerDom() {
  const pill = document.getElementById("focus-timer-pill");
  if (!pill) return;
  pill.classList.toggle("is-running", Boolean(focusTimer.running));
  const clock = pill.querySelector(".ft-clock");
  if (clock) clock.textContent = formatFocusTimer(focusTimer.sec);
  const toggle = pill.querySelector('[data-action="focus-timer-toggle"]');
  if (toggle) {
    toggle.title = focusTimer.running ? "暂停计时" : "开始计时";
    toggle.setAttribute("aria-label", focusTimer.running ? "暂停计时" : "开始计时");
    toggle.setAttribute("aria-pressed", String(Boolean(focusTimer.running)));
    toggle.textContent = focusTimer.running ? "暂停" : "开始";
  }
}

function startFocusTimerTick() {
  stopFocusTimerTick();
  focusTimer.handle = window.setInterval(() => {
    if (!focusTimer.running) {
      stopFocusTimerTick();
      return;
    }
    if (focusTimer.mode === "pomodoro") {
      if (focusTimer.sec > 0) focusTimer.sec -= 1;
      if (focusTimer.sec <= 0) {
        focusTimer.running = false;
        stopFocusTimerTick();
        shellToast("25 分钟专注时段已完成，休息一下吧");
      }
    } else {
      focusTimer.sec += 1;
    }
    syncFocusTimerDom();
  }, 1000);
}

function renderFocusTimerControl() {
  if (!state.taskFocus) return "";
  if (!focusTimer.open) {
    return `<button type="button" class="focus-timer-trigger" data-action="focus-timer-open" title="开启极简专注计时胶囊（番茄 25m / 正向计时）">${shellIcon("clock")}<span>计时</span></button>`;
  }
  const modeLabel = focusTimer.mode === "pomodoro" ? "番茄" : "正向";
  return `<div class="focus-timer-pill ${focusTimer.running ? "is-running" : ""}" id="focus-timer-pill" role="group" aria-label="专注计时">
    <span class="ft-dot" aria-hidden="true"></span>
    <button type="button" class="ft-clock" data-action="focus-timer-toggle" title="${focusTimer.running ? "点击暂停" : "点击开始"}">${formatFocusTimer(focusTimer.sec)}</button>
    <button type="button" class="ft-mode-btn" data-action="focus-timer-mode" title="切换番茄倒计时 / 正向计时">${modeLabel}</button>
    <button type="button" class="ft-act-btn" data-action="focus-timer-toggle" aria-pressed="${Boolean(focusTimer.running)}" title="${focusTimer.running ? "暂停计时" : "开始计时"}">${focusTimer.running ? "暂停" : "开始"}</button>
    <button type="button" class="icon-button ft-icon-btn" data-action="focus-timer-reset" aria-label="重置计时" title="重置计时">${shellIcon("settingsRefresh")}</button>
    <button type="button" class="icon-button ft-icon-btn" data-action="focus-timer-close" aria-label="收起计时胶囊" title="收起计时胶囊">${shellIcon("close")}</button>
  </div>`;
}

function handleFocusTimerAction(actionName) {
  if (actionName === "focus-timer-open") {
    focusTimer.open = true;
    focusTimer.running = true;
    startFocusTimerTick();
    render();
    return true;
  }
  if (actionName === "focus-timer-toggle") {
    focusTimer.running = !focusTimer.running;
    if (focusTimer.running) startFocusTimerTick();
    else stopFocusTimerTick();
    syncFocusTimerDom();
    return true;
  }
  if (actionName === "focus-timer-mode") {
    focusTimer.running = false;
    stopFocusTimerTick();
    focusTimer.mode = focusTimer.mode === "pomodoro" ? "stopwatch" : "pomodoro";
    focusTimer.sec = focusTimer.mode === "pomodoro" ? 25 * 60 : 0;
    render();
    return true;
  }
  if (actionName === "focus-timer-reset") {
    focusTimer.running = false;
    stopFocusTimerTick();
    focusTimer.sec = focusTimer.mode === "pomodoro" ? 25 * 60 : 0;
    syncFocusTimerDom();
    return true;
  }
  if (actionName === "focus-timer-close") {
    focusTimer.running = false;
    focusTimer.open = false;
    stopFocusTimerTick();
    render();
    return true;
  }
  return false;
}

function toggleTaskFocusMode() {
  shellCloseTaskMenu();
  state.taskFocus = !state.taskFocus;
  if (!state.taskFocus) {
    focusTimer.running = false;
    stopFocusTimerTick();
  }
  render();
}

function openTaskInspector(task, trigger) {
  if (!task) return;
  shellCloseTaskMenu();
  const isLight = task.kind === "light";
  const done = shellTaskDone(task);
  const groupTitle = shellGroupTitle(task.groupId);
  const counts = typeof countNodes === "function" ? countNodes(task.nodes || []) : { total: (task.nodes || []).length, completed: 0, review: 0 };
  const matCount = typeof resourceTaskItems === "function" ? resourceTaskItems(task).length : 0;
  const memoLen = (task.memo || "").trim().length;
  const curRem = task.deadlineReminderMinutes === null || task.deadlineReminderMinutes === undefined ? "none" : String(task.deadlineReminderMinutes);
  const curEst = Number(task.estimateMinutes) || 0;
  const curFreq = normalizeTaskRecurrence(task.recurrence).frequency || "none";
  const remOpts = [["none", "不提醒"], ["0", "准时"], ["15", "提前 15 分"], ["30", "提前 30 分"], ["60", "提前 1 小时"]];
  const estOpts = [[0, "未设"], [15, "15m"], [30, "30m"], [60, "1h"], [120, "2h"]];
  const recOpts = [["none", "不循环"], ["daily", "每天"], ["weekly", "每周"], ["monthly", "每月"]];
  const statsHtml = isLight
    ? `<span class="ti-stat-chip">${shellIcon("folder")}<span>${esc(groupTitle)}</span></span>
       <span class="ti-stat-chip"><span>备注</span><span class="mono">${memoLen} 字</span></span>`
    : `<span class="ti-stat-chip">${shellIcon("folder")}<span>${esc(groupTitle)}</span></span>
       <span class="ti-stat-chip"><span>处理流</span><span class="mono">${counts.completed ?? counts.done ?? 0}/${counts.total ?? 0}</span></span>
       ${(counts.review || 0) ? `<span class="ti-stat-chip warn"><span>${counts.review} 待确认</span></span>` : ""}
       <span class="ti-stat-chip"><span>资料</span><span class="mono">${matCount}</span></span>`;
  const anchor = trigger?.isConnected && !trigger.closest("[data-task-menu]") ? trigger
    : shellTaskMenuTrigger() || document.querySelector(".topbar [data-action='show-task-metadata']");
  const surface = shellMountSurface(`<section class="surface-popover ti-pop" role="dialog" aria-label="任务信息与属性" data-light-dismiss data-inspector-task="${escAttr(task.id)}">
    <div class="ti-head">
      <span class="ti-head-title">任务信息</span>
      <span class="ti-kind-tag">${isLight ? "轻事项" : "复杂事项"}</span>
      ${done ? '<span class="ti-kind-tag is-done">✓ 已完成</span>' : ""}
      <button type="button" class="icon-button ti-close-btn" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button>
    </div>
    <div class="ti-sec">
      <div class="ti-stats">${statsHtml}</div>
      <div class="ti-times">
        <div class="ti-time-cell"><span>创建时间</span><b>${esc(r26Stamp(task.createdAt))}</b></div>
        <div class="ti-time-cell"><span>最后更新</span><b>${esc(r26Stamp(task.updatedAt))}</b></div>
      </div>
    </div>
    <div class="ti-sec">
      <div class="ti-sec-lbl">高级属性 · 点击即保存</div>
      <div class="ti-prop-row">
        <span class="ti-prop-name">${shellIcon("clock")}<span>提醒提前量</span></span>
        <div class="ti-pills">${remOpts.map(([val, lbl]) => `<button type="button" class="ti-pill ${curRem === val ? "on" : ""}" data-ti-field="reminder" data-ti-val="${val}" aria-pressed="${curRem === val}">${lbl}</button>`).join("")}</div>
      </div>
      <div class="ti-prop-row">
        <span class="ti-prop-name">${shellIcon("history")}<span>预计耗时</span></span>
        <div class="ti-pills">${estOpts.map(([val, lbl]) => `<button type="button" class="ti-pill ${curEst === val ? "on" : ""}" data-ti-field="estimate" data-ti-val="${val}" aria-pressed="${curEst === val}">${lbl}</button>`).join("")}</div>
      </div>
      <div class="ti-prop-row">
        <span class="ti-prop-name">${shellIcon("repeat")}<span>循环周期</span></span>
        <div class="ti-pills">${recOpts.map(([val, lbl]) => `<button type="button" class="ti-pill ${curFreq === val ? "on" : ""}" data-ti-field="recurrence" data-ti-val="${val}" aria-pressed="${curFreq === val}">${lbl}</button>`).join("")}</div>
      </div>
    </div>
    <div class="ti-foot">
      <button type="button" class="ti-foot-btn" data-action="copy-task-link" data-task-id="${escAttr(task.id)}">${shellIcon("loop")}<span>复制链接</span></button>
      <button type="button" class="ti-foot-btn" data-action="copy-task-markdown" data-task-id="${escAttr(task.id)}">${shellIcon("note")}<span>Markdown</span></button>
      <button type="button" class="ti-foot-btn ti-foot-more" data-manage24="properties" data-task-id="${escAttr(task.id)}">更多属性…</button>
    </div>
  </section>`, anchor, 336);
  if (!surface) return;
  surface.addEventListener("click", event => {
    const pill = event.target.closest?.("[data-ti-field]");
    if (!pill) return;
    event.preventDefault();
    event.stopPropagation();
    const field = pill.dataset.tiField;
    const val = pill.dataset.tiVal;
    if (field === "reminder") {
      if (val !== "none" && !task.deadlineAt) {
        const d = new Date();
        task.deadlineAt = `${localDateKey(d)}T18:00:00`;
      }
      task.deadlineReminderMinutes = val === "none" ? null : Number(val);
    } else if (field === "estimate") {
      task.estimateMinutes = Number(val) || 0;
    } else if (field === "recurrence") {
      task.recurrence = normalizeTaskRecurrence({ ...task.recurrence, frequency: val, interval: 1 });
    }
    task.updatedAt = now();
    save();
    render();
    openTaskInspector(task, anchor);
  });
}

function lightFloatTask() {
  return state.lightFloatId ? state.tasks.find(task => task.id === state.lightFloatId) : null;
}

function findVisibleComplexFallback() {
  const candidates = filteredTasks().filter(task => task.kind !== "light" && !shellTaskIsNote(task));
  return candidates.find(task => task.id === lastComplexTaskId)
    || candidates.find(task => task.status !== "done") || candidates[0] || null;
}

function resolveLightFloatSelection() {
  if (shellIsWide()) {
    state.lightFloatId = "";
    return;
  }
  const selected = activeTask();
  const opening = selected?.kind === "light" && !shellTaskIsNote(selected);
  if (opening && state.activeTaskId) {
    state.lightFloatId = selected.id;
    lightFloatGroup = state.activeGroupId;
  } else if (state.lightFloatId && (lightFloatGroup !== state.activeGroupId
      || !lightFloatTask() || (state.activeTaskId && state.activeTaskId !== lastComplexTaskId))) {
    state.lightFloatId = "";
  }
  if (!state.lightFloatId && !opening) {
    if (selected && !shellTaskIsNote(selected)) lastComplexTaskId = selected.id;
    return;
  }
  const fallback = findVisibleComplexFallback();
  if (fallback?.id !== lastComplexTaskId || !fallback) {
    state.selectedNodeId = "";
    state.taskPane = "flow";
  }
  state.activeTaskId = fallback?.id || null;
  if (fallback) lastComplexTaskId = fallback.id;
}

function closeLightFloat() {
  if (!state.lightFloatId) return;
  clearFilteredTasksCache();
  const id = state.lightFloatId;
  state.lightFloatId = "";
  state.activeTaskId = findVisibleComplexFallback()?.id || null;
  shellCloseTaskMenu();
  render();
  document.querySelector(`.task-select[data-task-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

function promoteQuickToLight(task) {
  const text = shellQuickText(task);
  task.captureSource = "";
  task.todayQuickCaptureOrder = 0;
  if (task.nodes.length || task.knowledgeNote?.filePath || task.knowledgeNoteIds?.some(id => id !== task.id)) {
    task.kind = "complex";
    return;
  }
  const title = text.trim().split(/\r?\n/, 1)[0].slice(0, 160);
  task.title = title || task.title;
  const body = text === task.title ? "" : text;
  const background = task.notes && task.description !== body ? task.description : "";
  task.memo = [task.memo, body, background].filter(Boolean).join("\n\n");
  task.description = "";
  task.notes = "";
  task.kind = "light";
  task.knowledgeNote.title = task.title;
  task.knowledgeNoteIds = [];
}

function hasTaskMaterials(task) {
  return Boolean(task.notes?.trim() || task.knowledgeNote?.filePath || task.knowledgeNoteIds?.length
    || task.knowledgeLinks?.length || resourceTaskItems(task).length
    || Object.values(resourceWorkbench.links).some(ids => ids.includes(task.id)));
}

async function changeTaskKind(task, undo = null) {
  if (!task || taskKindBusy || !state.tasks.includes(task) || shellTaskIsNote(task)) return;
  if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy || pendingTaskCompletions.has(task.id)) {
    showWorkspaceError("暂时无法保存事项类型，请稍后重试", "task-save");
    return;
  }
  const upgrade = task.kind === "light";
  const draft = undo?.nodeId && task.nodes.find(node => node.id === undo.nodeId);
  const blankDraft = draft && state.focusNodeTitleId === draft.id && !draft.children.length
    && !draft.downstreamNodeIds?.length && !["title", "note", "hypothesis", "conclusion"].some(key => draft[key]?.trim());
  if (!upgrade && (hasTaskMaterials(task) || (task.nodes.length && !(task.nodes.length === 1 && blankDraft)))) {
    showWorkspaceFeedback("已有处理流节点或关联资料、笔记，清空后可转为轻事项");
    return;
  }
  if (undo && (task.kind !== undo.after.kind || task.description !== undo.after.description
      || task.memo !== undo.after.memo)) {
    showWorkspaceFeedback("事项已有新的编辑，已保留当前内容");
    return;
  }
  const before = { kind: task.kind, memo: task.memo, description: task.description };
  const previousNodes = task.nodes;
  const previousUpdatedAt = task.updatedAt;
  if (undo) {
    Object.assign(task, undo.before);
    if (blankDraft) task.nodes = [];
  } else if (upgrade) {
    task.kind = "complex";
    if (!task.description.trim() && task.memo.trim()) task.description = task.memo;
  } else {
    task.kind = "light";
    if (!task.memo && task.description) task.memo = task.description;
  }
  task.updatedAt = now();
  taskKindBusy = true;
  let saved = false;
  try {
    save();
    saved = await flushSave();
  } catch (error) {
    console.error("Could not save task kind", error);
  } finally {
    taskKindBusy = false;
  }
  if (!saved) {
    Object.assign(task, before, { nodes: previousNodes, updatedAt: previousUpdatedAt });
    save();
    showWorkspaceError("事项类型保存失败，请重试", "task-save");
    return;
  }
  if (blankDraft) state.focusNodeTitleId = "";
  state.lightFloatId = "";
  state.activeTaskId = task.id;
  state.selectedNodeId = "";
  state.taskPane = "flow";
  if (task.kind === "complex") {
    shellReviewOnly = false;
    brief21SetOpen(task.id, Boolean(task.description.trim()));
    if (!undo && !task.nodes.length) addNode(task.id, null);
  }
  if (undo) {
    clearWorkspaceFeedback("task-kind");
  } else {
    const change = {
      id: task.id, before,
      after: { kind: task.kind, memo: task.memo, description: task.description },
      nodeId: upgrade ? state.focusNodeTitleId : "",
    };
    taskKindUndo = change;
    showWorkspaceFeedback(upgrade ? "已升级为复杂事项" : "已转为轻事项",
      '<button type="button" data-action="undo-task-kind">撤销</button>',
      { source: "task-kind", onDismiss: () => { if (taskKindUndo === change) taskKindUndo = null; } });
  }
}

async function undoTaskKindChange() {
  const change = taskKindUndo;
  if (change) await changeTaskKind(state.tasks.find(task => task.id === change.id), change);
}

const LIGHT_FLOAT_MARGIN = 16;

function lightFloatSizeKey() {
  return state.taskFocus ? "loop.lightFloat.focusSize" : "loop.lightFloat.size";
}

function restoreLightFloatSize(sheet, key) {
  let size;
  try {
    size = JSON.parse(localStorage.getItem(key));
  } catch {
    // Storage may be unavailable or contain an invalid preference.
  }
  for (const axis of ["width", "height"]) {
    const value = size?.[axis];
    if (Number.isFinite(value) && value > 0) {
      const minimum = axis === "width" ? 360 : 320;
      sheet.style.setProperty(`--lt-${axis}`, `${Math.max(minimum, value)}px`);
    } else sheet.style.removeProperty(`--lt-${axis}`);
  }
}

function positionLightFloatSheet(workspace, sheet) {
  const bounds = workspace.getBoundingClientRect();
  const arrow = sheet.querySelector(".lt-float-arrow");
  if (lightFloat.position) {
    const clamp = (value, available) => {
      const margin = Math.min(LIGHT_FLOAT_MARGIN, available / 2);
      return Math.max(margin, Math.min(value, available - margin));
    };
    const { x, y } = lightFloat.position;
    sheet.style.left = `${clamp(x, workspace.clientWidth - sheet.offsetWidth)}px`;
    sheet.style.top = `${clamp(y, workspace.clientHeight - sheet.offsetHeight)}px`;
    arrow.style.opacity = "0";
    return;
  }
  const list = document.querySelector(".tasks-scroll");
  const row = list?.querySelector(`[data-task-row="${CSS.escape(state.lightFloatId)}"]`);
  const centered = bounds.width < 480 || !row?.getClientRects().length || state.taskListCollapsed || state.taskFocus;
  const height = sheet.offsetHeight;
  const pad = Math.min(24, Math.max(0, (bounds.height - height) / 2));
  let top = (bounds.height - height) / 2;
  let visible = false;
  if (!centered) {
    const rect = row.getBoundingClientRect();
    const scroll = list.getBoundingClientRect();
    const middle = rect.top + rect.height / 2 - bounds.top;
    const safe = Math.min(36, height / 2);
    top = Math.min(Math.max(top, middle - height + safe), middle - safe);
    top = Math.max(pad, Math.min(bounds.height - height - pad, top));
    const center = Math.max(26, Math.min(height - 26, middle - top));
    arrow.style.top = `${center - 6}px`;
    visible = rect.bottom > scroll.top + 4 && rect.top < scroll.bottom - 4;
  }
  sheet.style.top = `${Math.round(top)}px`;
  sheet.style.left = centered ? `${Math.round((bounds.width - sheet.offsetWidth) / 2)}px` : "13px";
  arrow.style.opacity = visible ? "1" : "0";
}

function bindLightFloatGestures(sheet, position, signal) {
  let gesture;
  sheet.addEventListener("pointerdown", event => {
    if (gesture || !event.isPrimary || event.button !== 0) return;
    const handle = event.target.closest("[data-lt-resize], .lt-float-head");
    if (!handle || event.target.closest("button, a, input, [role=button], [data-action]")) return;
    event.preventDefault();
    sheet.setPointerCapture(event.pointerId);
    gesture = {
      id: event.pointerId, edge: handle.dataset.ltResize || "",
      x: event.clientX, y: event.clientY, left: sheet.offsetLeft, top: sheet.offsetTop,
      width: sheet.offsetWidth, height: sheet.offsetHeight,
    };
    sheet.dataset.gesture = gesture.edge || "move";
  }, { signal });
  sheet.addEventListener("pointermove", event => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!dx && !dy && !gesture.changed) return;
    gesture.changed = true;
    const { edge, left, top, width, height } = gesture;
    if (edge) {
      const nextWidth = edge.includes("e") ? width + dx : width;
      const nextHeight = edge.includes("s") ? height + dy : height;
      sheet.style.setProperty("--lt-width", `${Math.max(360, nextWidth)}px`);
      sheet.style.setProperty("--lt-height", `${Math.max(320, nextHeight)}px`);
    }
    lightFloat.position = { x: edge ? left : left + dx, y: edge ? top : top + dy };
    position();
  }, { signal });
  function finish(event) {
    if (!gesture || (event && event.pointerId !== gesture.id)) return;
    if (gesture.changed && gesture.edge) {
      const size = { width: sheet.offsetWidth, height: sheet.offsetHeight };
      try {
        localStorage.setItem(lightFloat.sizeKey, JSON.stringify(size));
      } catch {
        // Keep the current size even if the preference cannot be saved.
      }
    }
    gesture = null;
    delete sheet.dataset.gesture;
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    sheet.addEventListener(type, finish, { signal });
  }
  signal.addEventListener("abort", () => finish(), { once: true });
}

function lightFloatMarkup(task) {
  const id = escAttr(task.id);
  const done = shellTaskDone(task);
  return `<div class="lt-float-head">
    <button type="button" class="lt-grp-btn" data-action="toggle-task-group-select" data-task-id="${id}" title="切换所属分组">
      ${shellIcon("folder")}<span>${esc(shellGroupTitle(task.groupId))}</span>${shellIcon("down")}
    </button>
    <span class="lt-head-sep" aria-hidden="true"></span>
    <div class="lt-head-props brief-h">${renderTaskPropertyDock(task, 0)}</div>
    <button type="button" class="icon-button task-menu-action" data-action="open-task-menu" data-task-id="${id}" aria-haspopup="menu" aria-label="任务操作">${shellIcon("moreHorizontal")}</button>
    <button type="button" class="icon-button" data-action="close-light-float" aria-label="关闭浮窗" title="关闭浮窗（Esc）">${shellIcon("close")}</button>
  </div>
  <div class="lt-float-body">
    <div class="lt-float-title-row">
      <textarea rows="1" class="lt-float-title ${done ? "is-done" : ""}" aria-label="任务标题" maxlength="160"></textarea>
    </div>
    <textarea rows="5" class="lt-memo-textarea" aria-label="轻事项备注" placeholder="记下备注、链接或随手想法…"></textarea>
  </div>
  <div class="lt-float-foot">
    <span class="lt-foot-meta"><span>${done ? "✓ 已完成 · " : ""}轻事项</span><span>保留备注，开启处理流与关联笔记</span></span>
    <button type="button" class="lt-upgrade-pill" data-action="upgrade-light-task">${shellIcon("panel")}升级为复杂事项${shellIcon("arrow", "lt-up-arr")}</button>
  </div>`;
}

function bindLightFloatEditors(sheet, task) {
  const title = sheet.querySelector(".lt-float-title");
  const memo = sheet.querySelector(".lt-memo-textarea");
  title.value = task.title;
  memo.value = task.memo;
  function fit(editor) {
    editor.style.height = "auto";
    editor.style.height = `${editor.scrollHeight}px`;
  }
  function update(field, value) {
    if (task[field] === value) return;
    task[field] = value;
    task.updatedAt = now();
    save();
  }
  title.addEventListener("input", () => {
    fit(title);
    const value = title.value.trim().replace(/[\r\n]+/g, " ");
    if (!value) return;
    update("title", value);
    const row = document.querySelector(`.task-select[data-task-id="${CSS.escape(task.id)}"]`);
    sheet.setAttribute("aria-label", `轻事项：${value}`);
    if (row) {
      row.title = value;
      row.querySelector(".task-item-title").textContent = value;
    }
  });
  title.addEventListener("blur", () => { title.value = task.title; fit(title); });
  title.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    memo.focus();
  });
  memo.addEventListener("input", () => {
    update("memo", memo.value);
  });
  memo.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!shellTaskDone(task)) runTaskCompletion(task.id, { trigger: memo });
  });
  fit(title);
}

function mountLightFloatOverlay() {
  const workspace = document.querySelector(".workspace");
  const task = lightFloatTask();
  lightFloat?.observer.disconnect();
  lightFloat?.events.abort();
  if (!task || !workspace) {
    lightFloat?.scrim.remove();
    lightFloat?.sheet.remove();
    lightFloat = null;
    for (const child of workspace?.querySelectorAll("[data-lt-inert]") || []) {
      child.inert = false;
      delete child.dataset.ltInert;
    }
    return;
  }
  if (lightFloat) {
    lightFloat.scrim.style.animation = "none";
    lightFloat.sheet.style.animation = "none";
  } else {
    const scrim = document.createElement("div");
    scrim.className = "lt-float-scrim";
    scrim.dataset.action = "close-light-float";
    scrim.title = "点击空白处或按 Esc 关闭浮窗";
    const sheet = document.createElement("section");
    sheet.className = "lt-float-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.innerHTML = '<span class="lt-float-arrow" aria-hidden="true"></span><div class="lt-float-inner"></div>';
    for (const edge of ["e", "s", "se"]) {
      const handle = document.createElement("span");
      handle.dataset.ltResize = edge;
      handle.setAttribute("aria-hidden", "true");
      sheet.append(handle);
    }
    lightFloat = { scrim, sheet };
  }
  const { sheet, scrim } = lightFloat;
  const sizeKey = lightFloatSizeKey();
  if (lightFloat.sizeKey !== sizeKey || lightFloat.task?.id !== task.id) {
    lightFloat.sizeKey = sizeKey;
    lightFloat.position = null;
    restoreLightFloatSize(sheet, sizeKey);
  }
  for (const child of workspace.children) {
    if (child === sheet || child === scrim || child.inert) continue;
    child.inert = true;
    child.dataset.ltInert = "";
  }
  if (sheet.parentElement !== workspace) workspace.append(scrim, sheet);
  sheet.setAttribute("aria-label", `轻事项：${task.title}`);
  const inner = sheet.querySelector(".lt-float-inner");
  const markup = lightFloatMarkup(task);
  if (lightFloat.task !== task || lightFloat.markup !== markup) {
    inner.innerHTML = markup;
    lightFloat.task = task;
    lightFloat.markup = markup;
    bindLightFloatEditors(sheet, task);
  }
  const position = () => positionLightFloatSheet(workspace, sheet);
  const alignDock = () => {
    const dock = shellOverlay()?.querySelector(".prop-pop");
    if (dock) shellLayoutDockPanel(dock);
  };
  const list = document.querySelector(".tasks-scroll");
  const observer = new ResizeObserver(position);
  const events = new AbortController();
  lightFloat.observer = observer;
  lightFloat.events = events;
  bindLightFloatGestures(sheet, position, events.signal);
  // A render can move the sheet after the dock has measured its new button.
  sheet.addEventListener("transitionend", event => {
    if (event.target === sheet && ["left", "top"].includes(event.propertyName)) alignDock();
  }, { signal: events.signal });
  sheet.querySelector(".lt-head-props").addEventListener("scroll", alignDock, { signal: events.signal });
  observer.observe(workspace);
  observer.observe(sheet);
  if (list) {
    observer.observe(list);
    list.addEventListener("scroll", position, { passive: true, signal: events.signal });
  }
  window.addEventListener("resize", position, { signal: events.signal });
  position();
}

// The root rewrite detaches the focused editor even when the sheet is reused.
function restoreLightEditorFocus(selection) {
  const task = lightFloatTask();
  if (!task || !lightFloat || shellOverlayIsOpen()) return false;
  if (state.focusLightMemoId === task.id) {
    state.focusLightMemoId = "";
    if (task.memo.trim()) return false;
    lightFloat.sheet.querySelector(".lt-memo-textarea").focus({ preventScroll: true });
    return true;
  }
  if (selection?.taskId !== task.id || !lightFloat.sheet.contains(selection.editor)) return false;
  selection.editor.focus({ preventScroll: true });
  selection.editor.setSelectionRange(selection.start, selection.end, selection.direction);
  return true;
}
