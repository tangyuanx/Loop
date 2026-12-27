// Keep the processing workspace on a real complex task. Only the repository
// selection and the floating controls refer to the light task.
let lastComplexTaskId = "";
let lightFloatGroup = "";
let lightFloat = null;
let taskKindUndo = null;
let taskKindBusy = false;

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

function positionLightFloatSheet(workspace, sheet) {
  const bounds = workspace.getBoundingClientRect();
  const list = document.querySelector(".tasks-scroll");
  const row = list?.querySelector(`[data-task-row="${CSS.escape(state.lightFloatId)}"]`);
  const centered = bounds.width < 480 || !row?.getClientRects().length || state.taskListCollapsed;
  const height = sheet.offsetHeight;
  const pad = Math.min(24, Math.max(0, (bounds.height - height) / 2));
  let top = (bounds.height - height) / 2;
  const arrow = sheet.querySelector(".lt-float-arrow");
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

function lightFloatMarkup(task) {
  const id = escAttr(task.id);
  const done = shellTaskDone(task);
  return `<div class="lt-float-head">
    <button type="button" class="lt-grp-btn" data-action="toggle-task-group-select" data-task-id="${id}" title="切换所属分组">
      ${shellIcon("folder")}<span>${esc(shellGroupTitle(task.groupId))}</span>${shellIcon("down")}
    </button>
    <button type="button" class="icon-button task-menu-action" data-action="open-task-menu" data-task-id="${id}" aria-haspopup="menu" aria-label="任务操作">${shellIcon("moreHorizontal")}</button>
    <button type="button" class="icon-button" data-action="close-light-float" aria-label="关闭浮窗" title="关闭浮窗（Esc）">${shellIcon("close")}</button>
  </div>
  <div class="lt-float-body">
    <div class="lt-float-title-row">
      <button type="button" class="ws-complete-check ${done ? "done" : ""}" data-action="toggle-task-done" data-task-id="${id}" aria-label="${done ? "恢复任务" : "完成任务"}" aria-pressed="${done}" ${taskCompletionAttributes(task, "detail")}>${done ? shellIcon("check") : ""}</button>
      <textarea rows="1" class="lt-float-title ${done ? "is-done" : ""}" aria-label="任务标题" maxlength="160"></textarea>
    </div>
    <div class="lt-float-props brief-h">${renderTaskPropertyDock(task, 0)}</div>
    <textarea rows="5" class="lt-memo-textarea" aria-label="轻事项备注" placeholder="记下备注、链接或随手想法…"></textarea>
  </div>
  <div class="lt-float-foot">
    <span class="lt-foot-meta"><span>${done ? "✓ 已完成 · " : ""}轻事项</span><span>保留备注，开启处理流与关联笔记</span></span>
    <button type="button" class="lt-upgrade-pill" data-action="upgrade-light-task">升级为复杂事项 <span aria-hidden="true">↗</span></button>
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
    fit(memo);
  });
  memo.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!shellTaskDone(task)) sheet.querySelector(".ws-complete-check").click();
  });
  fit(title);
  fit(memo);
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
    lightFloat = { scrim, sheet };
  }
  const { sheet, scrim } = lightFloat;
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
  const list = document.querySelector(".tasks-scroll");
  const observer = new ResizeObserver(position);
  const events = new AbortController();
  lightFloat.observer = observer;
  lightFloat.events = events;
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
