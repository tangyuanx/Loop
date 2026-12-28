// ============================================================
// Loop -- task multi-select and batch management
//
const shellBulk = { active: false, ids: new Set(), anchor: null, scope: "", undo: null };

function shellBulkScopeKey() {
  return JSON.stringify([
    shellRoute(), state.taskFilter, state.todayFilter, state.activeGroupId, state.captureSourceFilter,
    state.priorityFilter, state.taskDeadlineFilter, state.taskDateFilter, state.taskListState, state.taskListTag, state.quickInboxOpen, state.query,
  ]);
}

function shellBulkSelected() {
  return state.tasks.filter((task) => shellBulk.ids.has(task.id));
}

function shellBulkTaskOnly() {
  return shellBulkSelected().filter((task) => !shellTaskIsNote(task));
}

function shellBulkStop() {
  shellBulk.active = false;
  shellBulk.ids.clear();
  shellBulk.anchor = null;
}

/** Drop selections that left the visible scope, and leave multi-select if the scope changed. */
function shellBulkPrune() {
  if (!shellBulk.active) return;
  if (shellBulk.scope !== shellBulkScopeKey()) {
    shellBulkStop();
    return;
  }
  const visible = new Set(filteredTasks().map((task) => task.id));
  shellBulk.ids.forEach((id) => { if (!visible.has(id)) shellBulk.ids.delete(id); });
  if (!visible.has(shellBulk.anchor)) shellBulk.anchor = null;
}

function shellBulkFocus(id) {
  document.querySelector(`.bulk-check[data-bulk-id="${CSS.escape(String(id))}"]`)?.focus({ preventScroll: true });
}

function shellBulkAction(value, label, extra = "") {
  return `<button type="button" class="button" data-bulk-action="${value}" ${extra}>${label}</button>`;
}

function shellBulkReason(task) {
  if (task.status === "done") return "已完成";
  if (shellTaskIsNote(task)) return "";
  if (!taskCompletionBlocker(task)) return "";
  const unfinished = shellNodeList(task).filter((node) => node.status !== "done").length;
  if (unfinished) return `保留 ${unfinished} 个未完成节点的进度`;
  return "未写结论（选填）";
}

// ------------------------------------------------------------
// Rendering
// ------------------------------------------------------------

function renderShellBulkRows(list) {
  return `<ol class="task-rows" aria-label="任务列表">${list.map((task, index) => renderShellTaskRow(task, index + 1, "batch")).join("")}</ol>`;
}

/** Content appended to the task list footer: the entry button or the batch dock. */
function shellBulkFooter() {
  if (!shellBulk.active) {
    return `<button class="text-button bulk-entry" type="button" data-bulk-action="start" ${filteredTasks().length ? "" : "disabled"}>${shellIcon("tasks")}多选</button>`;
  }
  const visible = filteredTasks();
  const count = shellBulk.ids.size;
  const all = visible.length > 0 && visible.length === count;
  return `<div class="batch-top">
      <b role="status" aria-live="polite">${count ? `已选 ${count} 项` : "未选择任务"}</b>
      <button class="batch-link" type="button" data-bulk-action="all" ${visible.length ? "" : "disabled"}>${all ? "取消全选" : "全选列表"}</button>
      <button class="icon-button" type="button" data-bulk-action="exit" aria-label="退出多选" title="退出多选">${shellIcon("close")}</button>
    </div>
    <div class="batch-acts">
      ${shellBulkAction("complete", `${shellIcon("check")}完成`, count ? "" : "disabled")}
      ${shellBulkAction("group", `${shellIcon("folderOutline")}分组`, count ? 'aria-haspopup="menu"' : "disabled")}
      <button class="button bulk-more" type="button" data-bulk-action="more" aria-label="更多批量操作" aria-haspopup="menu" ${count ? "" : "disabled"}>${shellIcon("moreHorizontal")}</button>
    </div>`;
}

// ------------------------------------------------------------
// Mutations
// ------------------------------------------------------------

function shellBulkShowResult(message, undo) {
  shellBulk.undo = undo;
  showWorkspaceFeedback(message, '<button class="text-button" type="button" data-bulk-action="undo">撤销</button>', { source: "bulk", onDismiss: () => {
    if (shellBulk.undo === undo) shellBulk.undo = null;
  } });
}

function shellBulkSnapshot(items, fields) {
  const keys = [...fields, "updatedAt"];
  return items.map((task) => ({ id: task.id, values: Object.fromEntries(keys.map((key) => [key, structuredClone(task[key])])) }));
}

let shellBulkSaving = false;

function shellBulkRestore(snapshots) {
  const tasks = new Map(state.tasks.map(task => [task.id, task]));
  snapshots.forEach(({ id, values }) => {
    if (tasks.has(id)) Object.assign(tasks.get(id), values);
  });
  clearFilteredTasksCache();
}

async function shellBulkApply(items, fields, patch, message) {
  if (!items.length || shellBulkSaving) return;
  const snapshots = shellBulkSnapshot(items, fields);
  items.forEach((task) => {
    patch(task);
    task.updatedAt = now();
  });
  if (!await shellBulkPersist(snapshots)) return;
  shellCloseOverlay({ restoreFocus: false });
  shellBulkStop();
  clearFilteredTasksCache();
  if (!filteredTasks().some((task) => task.id === state.activeTaskId)) state.activeTaskId = "";
  render();
  document.querySelector('[data-bulk-action="start"]:not(:disabled), .task-list-pane [data-action="add-task"]')?.focus({ preventScroll: true });
  shellBulkShowResult(message, async () => {
    const restored = state.tasks.filter(task => snapshots.some(snapshot => snapshot.id === task.id));
    const beforeUndo = shellBulkSnapshot(restored, fields);
    shellBulkRestore(snapshots);
    if (!await shellBulkPersist(beforeUndo)) return false;
    render();
    return true;
  });
}

async function shellBulkPersist(rollback) {
  shellBulkSaving = true;
  try {
    clearFilteredTasksCache();
    save();
    if (await flushSave()) return true;
  } catch (error) {
    console.error("Failed to save batch change.", error);
  } finally {
    shellBulkSaving = false;
  }
  shellBulkRestore(rollback);
  save();
  showWorkspaceError("批量修改未能保存，请重试。", "task-save");
  return false;
}

function shellBulkPopup(trigger, title, body) {
  const surface = shellMountSurface(
    `<section class="surface-popover list-action-menu bulk-menu" role="menu" aria-label="${escAttr(title)}" data-light-dismiss><p class="list-menu-label">${esc(title)}</p>${body}</section>`,
    trigger, 200, { alignRight: true },
  );
  if (surface) surface.dataset.returnFocus = `[data-bulk-action="${trigger.dataset.bulkAction}"]`;
}

function shellBulkMore(trigger) {
  const list = shellBulkSelected();
  const hasTasks = list.some((task) => !shellTaskIsNote(task));
  const divider = '<div class="menu-divider"></div>';
  const item = (action, label, icon, value = "", enabled = hasTasks) => `<button type="button" role="menuitem" data-bulk-action="${action}" data-bulk-value="${value}" ${action === "delete" ? 'class="danger"' : ""} ${enabled ? "" : "disabled"}>${shellListMenuLabel(label, icon)}</button>`;
  shellBulkPopup(trigger, `批量操作 · ${list.length} 项`,
    item("today-add", "加入今日", "sun")
    + item("today-remove", "移出今日", "close") + divider
    + item("deadline-preset", "今天截止", "calendar", "0")
    + item("deadline-preset", "明天截止", "calendar", "1")
    + item("clear-deadline", "清除截止时间", "close")
    + item("deadline", "设置截止时间…", "clock") + divider
    + item("choose-priority", "设为高优先级", "flag", "high")
    + item("choose-priority", "设为中优先级", "flag", "medium")
    + item("choose-priority", "设为低优先级", "flag", "low") + divider
    + item("tag", "标记为卡住", "pauseCircle", "blocked")
    + item("tag", "标记为稍后", "clock", "later")
    + item("tag", "清除标记", "close", "clear")
    + item("tag", "清除所有标签", "close", "clear-all")
    + (list.some((task) => task.status === "done") ? divider + item("restore", "恢复为进行中", "history", "", true) : "")
    + divider + item("delete", `移到最近删除（${list.length} 项）`, "trash", "", true));
}

function shellBulkGroup(trigger) {
  const groups = sort(state.taskGroups).map((group) => ({ value: group.id, label: group.title }));
  groups.push({ value: "", label: "未分组" });
  shellBulkPopup(trigger, "移动到分组", groups.map(({ value, label }) =>
    `<button type="button" role="menuitem" data-bulk-action="choose-group" data-bulk-value="${escAttr(value)}" ${shellBulkTaskOnly().length ? "" : "disabled"}>${shellListMenuLabel(label, "folderOutline")}</button>`
  ).join(""));
}

function shellListCompactDialog({ title, icon, body, footer, returnFocus, formId, className = "" }) {
  const overlay = shellOverlay();
  if (!overlay) return null;
  const tag = formId ? "form" : "section";
  overlay.innerHTML = `<div class="dialog-backdrop list-modal-backdrop" data-return-focus="${escAttr(returnFocus)}">
    <${tag} class="dialog compact-modal list-modal ${className}" ${formId ? `id="${formId}"` : ""} role="dialog" aria-modal="true" aria-label="${escAttr(title)}">
      <header class="modal-h">${shellIcon(icon)}<h2>${esc(title)}</h2><button class="icon-button" type="button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></header>
      <div class="modal-b">${body}</div><footer class="modal-f">${footer}</footer>
    </${tag}>
  </div>`;
  return overlay.querySelector(".list-modal");
}

const SHELL_LIST_MODAL_CANCEL = '<button class="button ghost" type="button" data-action="close-dialog">取消</button>';

function shellBulkDeadline() {
  const count = shellBulkTaskOnly().length;
  const form = shellListCompactDialog({
    title: `批量设置截止时间（${count} 项）`,
    icon: "clock",
    formId: "bulk-date-form",
    className: "bulk-form",
    returnFocus: '[data-bulk-action="more"]',
    body: `<div class="bulk-fields">
      <div><label for="bdDate">日期</label><div class="list-modal-field"><input id="bdDate" name="date" type="date" value="${localDateKey(loopNow())}"></div></div>
      <div><label for="bdTime">时间（可选）</label><div class="list-modal-field"><input id="bdTime" name="time" type="time" value="18:00"></div></div>
    </div><p class="bulk-deadline-hint">将统一更新所选 ${count} 项任务的截止时间，原有分组、处理流与今日标记保持不变。</p>`,
    footer: `<button type="button" class="button ghost modal-start" data-bulk-action="clear-deadline">清除截止时间</button>${SHELL_LIST_MODAL_CANCEL}<button class="button primary" type="submit">应用</button>`,
  });
  form.querySelector("#bdDate").focus();
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const stamp = safeDate(`${data.get("date") || localDateKey(loopNow())}T${data.get("time") || "18:00"}`);
    if (!stamp) return;
    const list = shellBulkTaskOnly();
    shellBulkApply(list, ["deadlineAt"], (task) => { task.deadlineAt = stamp.toISOString(); }, `已更新 ${list.length} 项任务的截止时间`);
  });
}

function shellBulkReviewComplete() {
  const list = shellBulkSelected();
  const checks = list.map((task) => ({ task, reason: shellBulkReason(task) }));
  const eligible = checks.filter(({ task }) => task.status !== "done").length;
  const blocked = list.length - eligible;
  const modal = shellListCompactDialog({
    title: "完成所选任务",
    icon: "check",
    className: "bulk-review",
    returnFocus: '[data-bulk-action="complete"]',
    body: `<p class="bulk-review-count">共选 <span class="mono">${list.length}</span> 项：<strong>${eligible} 项可直接完成</strong>（保留节点进度，结论选填）${blocked ? `，${blocked} 项已完成，保持原状` : ""}。</p>
    <ul class="bulk-rev-list">${checks.map(({ task, reason }) => `<li><div class="br-t"><b>${esc(task.title)}</b><span class="${reason ? "warn" : "ok"}">${esc(reason || (shellTaskIsNote(task) ? "速记可直接完成" : "处理流与结论检查通过"))}</span></div>
      ${reason && task.status !== "done" ? `<button type="button" class="button ghost bulk-inspect" data-bulk-action="inspect" data-bulk-value="${escAttr(task.id)}">查看</button>` : ""}</li>`).join("")}</ul>`,
    footer: `${SHELL_LIST_MODAL_CANCEL}<button type="button" class="button primary" data-bulk-action="confirm-complete" ${eligible ? "" : "disabled"}>直接完成 ${eligible} 项</button>`,
  });
  modal.querySelector('.modal-f [data-action="close-dialog"]').focus();
}

// ------------------------------------------------------------
// Dispatcher
// ------------------------------------------------------------

/** Phase26: batch delete goes through the same archive service as a single
 *  delete, using the real selected ids and the same impact dialog. */
function shellBulkActionRun(action, element) {
  if (shellBulkSaving) return true;
  const list = shellBulkSelected();
  switch (action) {
    case "start":
      shellCloseOverlay({ restoreFocus: false });
      state.taskMenuOpen = false;
      shellBulk.active = true;
      shellBulk.scope = shellBulkScopeKey();
      render();
      shellBulkFocus(filteredTasks()[0]?.id);
      return true;
    case "exit":
      shellBulkStop();
      render();
      document.querySelector('[data-bulk-action="start"]')?.focus();
      return true;
    case "all": {
      const visible = filteredTasks();
      shellBulk.ids = shellBulk.ids.size === visible.length ? new Set() : new Set(visible.map((task) => task.id));
      render();
      document.querySelector('[data-bulk-action="all"]')?.focus({ preventScroll: true });
      return true;
    }
    case "more":
      shellBulkMore(element);
      return true;
    case "group":
      shellBulkGroup(element);
      return true;
    case "choose-group":
      shellBulkApply(shellBulkTaskOnly(), ["groupId"], (task) => { task.groupId = element.dataset.bulkValue; }, `已将 ${shellBulkTaskOnly().length} 项移至「${element.dataset.bulkValue ? shellGroupTitle(element.dataset.bulkValue) : "未分组"}」`);
      return true;
    case "choose-priority": {
      const tasks = shellBulkTaskOnly();
      shellBulkApply(tasks, ["priority"], (task) => { task.priority = normalizePriority(element.dataset.bulkValue); }, `已更新 ${tasks.length} 个任务的优先级`);
      return true;
    }
    case "today-add":
    case "today-remove": {
      const tasks = shellBulkTaskOnly();
      const add = action === "today-add";
      shellBulkApply(tasks, ["tags", "plannedDate"], (task) => {
        task.plannedDate = "";
        task.tags = normalizeTaskTags({ ...normalizeTaskTags(task.tags), today: add });
      }, add ? `已将 ${tasks.length} 个任务加入今日` : `已移除 ${tasks.length} 个任务的手动今日安排`);
      return true;
    }
    case "tag": {
      const tasks = shellBulkTaskOnly();
      const tag = element.dataset.bulkValue;
      const label = SHELL_TASK_TAG_LABELS[tag];
      shellBulkApply(tasks, ["tags"], (task) => {
        task.tags = normalizeTaskTags(task.tags);
        if (label) task.tags[tag] = true;
        else if (tag === "clear-all") task.tags = normalizeTaskTags({});
        else Object.assign(task.tags, { blocked: false, later: false });
      }, label ? `已标记 ${tasks.length} 项为「${label}」` : `已清除 ${tasks.length} 项的标记`);
      return true;
    }
    case "deadline":
      shellBulkDeadline();
      return true;
    case "deadline-preset": {
      const tasks = shellBulkTaskOnly();
      const date = shellCreateDate(Number(element.dataset.bulkValue));
      const stamp = safeDate(`${date}T18:00`).toISOString();
      void shellBulkApply(tasks, ["deadlineAt"], task => { task.deadlineAt = stamp; }, `已更新 ${tasks.length} 项任务的截止时间`);
      return true;
    }
    case "clear-deadline": {
      const tasks = shellBulkTaskOnly();
      shellBulkApply(tasks, ["deadlineAt", "deadlineReminderMinutes"], (task) => {
        task.deadlineAt = "";
        task.deadlineReminderMinutes = null;
      }, `已清除 ${tasks.length} 个任务的截止时间`);
      return true;
    }
    case "complete":
      shellBulkReviewComplete();
      return true;
    case "confirm-complete": {
      const eligible = list.filter(task => task.status !== "done");
      shellBulkApply(eligible, ["status", "recurrence", "resolvedAt"], (task) => {
        const occurrence = recurringOccurrenceKey(task);
        task.status = "done";
        task.resolvedAt = now();
        if (occurrence) task.recurrence = { ...normalizeTaskRecurrence(task.recurrence), lastCompletedOccurrence: occurrence };
      }, `已完成 ${eligible.length} 项${list.length > eligible.length ? "，其余保持原状" : ""}`);
      return true;
    }
    case "restore": {
      const done = list.filter((task) => task.status === "done");
      shellBulkApply(done, ["status", "recurrence", "resolvedAt"], (task) => {
        const occurrence = recurringOccurrenceKey(task);
        task.status = "active";
        task.resolvedAt = "";
        task.recurrence = normalizeTaskRecurrence(task.recurrence);
        if (occurrence && task.recurrence.lastCompletedOccurrence === occurrence) task.recurrence.lastCompletedOccurrence = "";
      }, `已恢复 ${done.length} 项记录`);
      return true;
    }
    case "inspect": {
      const id = element.dataset.bulkValue;
      shellCloseOverlay({ restoreFocus: false });
      shellBulkStop();
      openTaskFromGlobalList(id);
      state.taskPane = "flow";
      brief21SetOpen(id, true);
      render();
      document.querySelector(".ws-task-head .title-edit")?.focus({ preventScroll: true });
      return true;
    }
    case "delete":
      shellCloseOverlay({ restoreFocus: false });
      recovery26ReviewDeleteBulk(list.map((task) => task.id));
      return true;
    case "undo": {
      const undo = shellBulk.undo;
      if (undo) void undo().then(saved => {
        if (!saved) return;
        clearWorkspaceFeedback("bulk");
        if (document.activeElement === document.body) {
          document.querySelector('[data-bulk-action="start"]:not(:disabled)')?.focus({ preventScroll: true });
        }
      });
      return true;
    }
    default:
      return false;
  }
}

function shellBulkSelect(id, range) {
  const list = Array.from(document.querySelectorAll("#task-results li[data-bulk-id]"), row => row.dataset.bulkId);
  if (!list.includes(id)) return;
  const checked = !shellBulk.ids.has(id);
  if (range && list.includes(shellBulk.anchor)) {
    const from = list.indexOf(shellBulk.anchor);
    const to = list.indexOf(id);
    list.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((value) => { if (checked) shellBulk.ids.add(value); else shellBulk.ids.delete(value); });
  } else if (checked) {
    shellBulk.ids.add(id);
  } else {
    shellBulk.ids.delete(id);
  }
  shellBulk.anchor = id;
  render();
  shellBulkFocus(id);
}

function shellBindBulk() {
  if (typeof document.addEventListener !== "function") return;
  if (window.__loopBulkKeysBound) return;
  window.__loopBulkKeysBound = true;
  // One owner for retained rows and newly rendered receipts. The overlay has
  // its own delegate and stops propagation before this listener.
  document.addEventListener("click", (event) => {
    const element = event.target.closest?.("[data-bulk-action],[data-bulk-id]");
    if (!element || element.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    if (element.dataset.bulkId) {
      shellBulkSelect(element.dataset.bulkId, event.shiftKey);
      return;
    }
    shellBulkActionRun(element.dataset.bulkAction, element);
  });
  document.addEventListener("keydown", (event) => {
    if (!shellBulk.active || event.isComposing || event.keyCode === 229) return;
    if (shellOverlayIsOpen()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      shellBulkStop();
      render();
      document.querySelector('[data-bulk-action="start"]')?.focus();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a" && event.target.closest?.(".task-rows, .list-foot")) {
      event.preventDefault();
      event.stopPropagation();
      shellBulk.ids = new Set(filteredTasks().map((task) => task.id));
      render();
    }
  }, true);
  document.addEventListener("focusin", (event) => {
    if (event.target.id === "search" && shellBulk.active) {
      shellBulkStop();
      render();
      document.querySelector("#search")?.focus();
    }
  });
}
