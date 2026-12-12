// ------------------------------------------------------------
// Phase19 · 桌面提醒
//
// Ported from the frozen Demo's loop-desktop-phase19.js. The Demo simulated the
// operating system (capability switches, window states, sample tasks); the
// product talks to the real reminder controller through
// window.personalTaskTrack.deadlineReminders and only renders what that reports:
// whether notifications are available, what was delivered, and the last failure.
// The scoped surfaces are the deadline reminder row, the reminder status panel,
// its 检查设置 help and the labelled notification content preview.
// ------------------------------------------------------------

const desktopReminderDefaultState = { supported: false, capability: "unknown", pending: 0, delivered: [], error: null, lastRunAt: "" };
let desktopReminderState = { ...desktopReminderDefaultState };
let desktopReminderMessage = "";
// The batch produced by the most recent check — the only thing the labelled
// content preview shows (the cumulative history lives in the status panel).
let desktopReminderPreviewEntries = [];
// Deliveries are made by the running scan, so a manual check must show what was
// delivered since the user last looked instead of claiming nothing is new.
let desktopReminderSeenAt = "";
let desktopReminderSubscribed = false;
let desktopReminderReadFailed = false;
let desktopReminderChecking = false;
let desktopReminderScope = null;
let desktopReminderNavigationPending = false;
let desktopReminderLastNavigation = null;

function desktopReminderCapability() {
  if (desktopReminderUnavailable()) return "unsupported";
  if (desktopReminderReadFailed) return "unknown";
  // The main process probes the platform (Windows toast setting / macOS
  // ncprefs), so "blocked" is a reported fact, never an assumption.
  if (desktopReminderState.capability === "blocked") return "blocked";
  if (!desktopReminderState.supported) return "unsupported";
  if (desktopReminderState.error) return "failed";
  return "supported";
}

function desktopReminderUnavailable() {
  return !desktopDeadlineReminders?.getState;
}

function desktopReminderCopy(capability = desktopReminderCapability()) {
  if (capability === "unknown") return { label: "提醒状态暂时无法读取", hint: "请重新检查。当前尚未确认系统通知能力，截止安排与处理记录保留。" };
  if (capability === "blocked") {
    return { label: "系统通知关闭", hint: "截止安排与处理记录保留，可在系统设置中检查 Loop 的通知权限。" };
  }
  if (capability === "unsupported") {
    return { label: "当前环境不支持通知", hint: "当前环境无法发送系统通知，仍可在今日和日历查看任务。" };
  }
  if (capability === "failed") {
    return { label: "提醒未能发送", hint: "本次未记为已提醒；恢复后可重新检查。截止安排与处理记录保留。" };
  }
  return { label: "通知能力可用", hint: "是否实际显示仍取决于系统通知权限与专注模式。" };
}

async function desktopRefreshReminderState() {
  if (desktopReminderUnavailable()) {
    desktopReminderState = { ...desktopReminderDefaultState };
    return desktopReminderState;
  }
  try {
    const state = await desktopDeadlineReminders.getState();
    desktopReminderReadFailed = false;
    desktopReminderState = { ...desktopReminderDefaultState, ...(state && typeof state === "object" ? state : {}) };
  } catch (error) {
    console.error("Failed to read the deadline reminder state.", error);
    desktopReminderReadFailed = true;
  }
  desktopSyncReminderLabels();
  return desktopReminderState;
}

/** Live updates: a background delivery or failure refreshes the cached state. */
function desktopBindReminderState() {
  if (desktopReminderSubscribed || !desktopDeadlineReminders?.onState) return;
  desktopReminderSubscribed = true;
  desktopDeadlineReminders.onState((state) => {
    if (state && typeof state === "object") {
      desktopReminderReadFailed = false;
      desktopReminderState = { ...desktopReminderDefaultState, ...state };
      desktopSyncReminderLabels();
    }
  });
}

function desktopSyncReminderLabels() {
  const copy = desktopReminderCopy();
  document.querySelectorAll('[data-desktop-reminder-settings] .setting-label, .desk19-deadline-status>span').forEach(node => { node.textContent = copy.label; });

}

/** The scoped row inside the deadline panel (Demo desk19-deadline-status). */
function desktopReminderStatusRow() {
  const copy = desktopReminderCopy();
  return `<div class="desk19-deadline-status">${shellIcon("bell")}<span>${esc(copy.label)}</span><button type="button" class="text-button" data-action="desk19-status">查看</button></div>`;
}

/** Compact capability link below the reminder preferences. */
function desktopReminderSettingsRow() {
  const copy = desktopReminderCopy();
  return `<div class="set-foot-row reminder-status" data-desktop-reminder-settings><span class="setting-label">${esc(copy.label)}</span><button class="set-btn ghost" type="button" data-action="desk19-status">查看状态</button></div>`;
}

function desktopReminderMount(markup, trigger, width = 370) {
  return shellMountSurface(markup, trigger?.isConnected ? trigger : document.body, width);
}

function desktopReminderStatusPanel(trigger) {
  const capability = desktopReminderCapability();
  const copy = desktopReminderCopy(capability);
  const retry = capability === "failed";
  desktopReminderMount(
    `<section class="surface-popover entry16-panel desk19-panel" role="dialog" aria-modal="true" aria-label="桌面提醒">${shellSurfaceHeader("桌面提醒")}
      <div class="desk19-status ${capability === "supported" ? "" : "warning"}">${shellIcon(capability === "supported" ? "bell" : "blocked")}<div><strong>${esc(copy.label)}</strong><p>${esc(copy.hint)}</p></div></div>
      <p class="schedule-hint">Loop 运行时检查截止提醒。关闭主窗口会退出软件并停止提醒。</p>
      <div class="desk19-status-actions">
        <button class="button" type="button" data-action="desk19-check" ${desktopReminderChecking ? "disabled" : ""}>${desktopReminderChecking ? "检查中…" : retry ? "重试提醒" : "检查提醒"}</button>
        <button class="button" type="button" data-action="desk19-calendar">查看日历</button>
        ${desktopReminderState.delivered.length ? '<button class="button" type="button" data-action="desk19-history">已发送提醒</button>' : ""}
        <button class="text-button" type="button" data-action="desk19-help">检查设置</button>
      </div>
      ${desktopReminderMessage ? `<p class="desk19-result" role="status">${esc(desktopReminderMessage)}</p>` : ""}
      ${desktopReminderState.lastRunAt ? `<p class="schedule-hint" style="margin-top:17px">上次检查：${esc(String(desktopReminderState.lastRunAt).replace("T", " ").slice(0, 16))}</p>` : ""}
    </section>`,
    trigger,
  );
}

/** What the platform actually reported, so a wrong reading is diagnosable. */
function desktopReminderPermissionDetail() {
  const permission = desktopReminderState.permission || {};
  if (!permission.source || permission.source === "none") return "";
  const labels = {
    "windows-toast": "Windows 通知设置",
    "macos-ncprefs": "macOS 通知记录",
    "platform-unsupported": "当前平台不提供通知设置",
  };
  const label = labels[permission.source] || permission.source;
  const detail = permission.detail && permission.detail !== "not-registered" ? ` · ${permission.detail}` : "";
  const stateText = permission.state === "blocked" ? "已关闭" : permission.state === "allowed" ? "已允许" : permission.detail === "not-registered" ? "未注册" : "未能确认";
  return `<p class="schedule-hint" style="margin-top:14px">读取自${esc(label)}：${esc(stateText)}${esc(detail)}</p>`;
}

function desktopReminderHelpPanel(trigger) {
  desktopReminderMount(
    `<section class="surface-popover entry16-panel desk19-panel" role="dialog" aria-modal="true" aria-label="检查通知设置">${shellSurfaceHeader("检查通知设置")}
      <div class="desk19-status"><div>
        <strong>检查系统通知权限</strong><p>在系统设置中确认 Loop 允许显示通知。</p>
        <strong style="margin-top:14px">检查专注模式</strong><p>专注模式可能静默或暂缓显示通知。</p>
        <strong style="margin-top:14px">保持 Loop 运行</strong><p>最小化主窗口后仍可提醒；关闭主窗口会退出软件。</p>
      </div></div>
      ${desktopReminderPermissionDetail()}
      <p class="schedule-hint">以上检查需在系统设置中完成，Loop 不会打开或更改系统设置。</p>
    </section>`,
    trigger,
  );
}

function desktopReminderPreviewPanel(trigger, entries) {
  desktopReminderPreviewEntries = entries;
  const rows = entries.map((entry, index) => {
    const count = desktopReminderBinding(entry).items.length;
    const cta = count > 1 ? `查看关联任务（${count} 项）` : count === 1 ? "打开任务" : "此提醒没有关联任务信息";
    const time = String(entry.at || "").replace("T", " ").slice(11, 16);
    return `<article class="desk19-notification">
      <button class="desk19-notification-open" type="button" data-action="desk19-preview-open" data-index="${index}">
        <span class="desk19-notification-head"><img src="./src/assets/loop-icon.png" alt="" /><span>Loop</span><time>${esc(time)}</time></span>
        <strong>${esc(entry.title || "任务截止提醒")}</strong>
        <span class="desk19-notification-body">${esc(entry.body || "")}</span>
        <small>${cta}${count ? shellIcon("arrow") : ""}</small>
      </button>
      <button class="icon-button desk19-notification-close" type="button" data-action="desk19-preview-dismiss" data-index="${index}" aria-label="关闭此提醒">${shellIcon("close")}</button>
    </article>`;
  }).join("");
  desktopReminderMount(
    `<section class="surface-popover entry16-panel desk19-panel" role="dialog" aria-modal="true" aria-label="通知内容预览">${shellSurfaceHeader("通知内容预览")}
      <p class="schedule-hint">内容预览 · 实际通知外观由系统提供。</p>
      <div class="desk19-notifications">${rows}</div>
    </section>`,
    trigger,
  );
  const panel = document.querySelector(".desk19-panel");
  if (panel) {
    panel.style.left = `${Math.max(12, window.innerWidth - panel.offsetWidth - 22)}px`;
    panel.style.top = "70px";
  }
}

/** 检查提醒 / 重试提醒 — the only path that asks the main process to scan. */
async function desktopReminderCheck(trigger) {
  if (desktopReminderChecking) return;
  desktopReminderChecking = true;
  const returnSelector = document.querySelector(".desk19-panel")?.dataset.returnFocus || '[data-action="desk19-status"]';
  const anchor = () => document.querySelector(returnSelector) || trigger;
  desktopReminderMessage = "正在读取系统能力并检查截止提醒…";
  desktopReminderStatusPanel(anchor());
  try {
    await desktopRefreshReminderState();
    const capability = desktopReminderCapability();
    if (capability === "unknown") {
      desktopReminderMessage = "提醒状态读取失败，请重新检查；未将任何任务标记为已提醒。";
      return;
    }
    if (capability === "unsupported") {
      desktopReminderMessage = "当前环境无法发送系统通知，仍可在今日和日历查看任务。";
      return;
    }
    let response = null;
    try {
      response = await desktopDeadlineReminders.check();
    } catch (error) {
      console.error("Failed to check deadline reminders.", error);
      desktopReminderMessage = "本次检查未能完成，截止安排与处理记录保留。";
      return;
    }
    const outcome = response?.outcome || {};
    desktopReminderState = { ...desktopReminderDefaultState, ...(response?.state || {}) };
    desktopSyncReminderLabels();
    if (outcome.error) {
      desktopReminderMessage = "提醒未能发送；本次未记为已提醒，可重试。";
      return;
    }
    const delivered = Array.isArray(outcome.delivered) && outcome.delivered.length
      ? outcome.delivered
      : (desktopReminderState.delivered || []).filter((entry) => String(entry.at || "") > desktopReminderSeenAt);
    if (!delivered.length) {
      desktopReminderPreviewEntries = [];
      desktopReminderSeenAt = (desktopReminderState.delivered || []).reduce((latest, entry) => (String(entry.at || "") > latest ? String(entry.at) : latest), desktopReminderSeenAt);
      desktopReminderMessage = "暂无新的提醒；已提醒、已完成和不提醒的任务会跳过。";
      return;
    }
    desktopReminderPreviewEntries = delivered;
    desktopReminderSeenAt = delivered.reduce((latest, entry) => (String(entry.at || "") > latest ? String(entry.at) : latest), desktopReminderSeenAt);
    desktopReminderMessage = `已发送 ${delivered.length} 条提醒；再次检查不会重复。`;
    if (document.querySelector('.desk19-panel')) desktopReminderPreviewPanel(anchor(), delivered);
  } finally {
    desktopReminderChecking = false;
    if (document.querySelector('.desk19-panel [data-action="desk19-check"]')) desktopReminderStatusPanel(anchor());
  }
}

/** Opening a reminder: one task, or the calendar when it was merged. */
function desktopReminderDismissEntry(index) {
  const panel = document.querySelector(".desk19-panel");
  if (!panel || shellOverlayDismissBlocked()) return;
  const trigger = document.querySelector(panel.dataset.returnFocus || '[data-action="desk19-status"]');
  const remaining = desktopReminderPreviewEntries.filter((_entry, position) => position !== Number(index));
  desktopReminderPreviewEntries = remaining;
  if (remaining.length) {
    desktopReminderPreviewPanel(trigger, remaining);
    const buttons = document.querySelectorAll('[data-action="desk19-preview-dismiss"]');
    buttons[Math.min(Number(index), buttons.length - 1)]?.focus({ preventScroll: true });
  } else shellCloseOverlay();
}

function desktopReminderArchiveMatch(id) {
  for (const entry of state.recentlyDeleted) {
    if (["task", "quick"].includes(entry.kind) && entry.objectId === id) return { entry, title: entry.title };
    if (entry.kind !== "group") continue;
    const member = entry.members?.find(({ record }) => record.id === id);
    if (member) return { entry, title: member.record.title };
  }
  return null;
}

function desktopReminderLegacyId(id) {
  if (!id.startsWith("loop-cycle:") || state.tasks.some(task => task.id === id) || desktopReminderArchiveMatch(id)) return id;
  const ids = [...state.tasks.map(task => task.id), ...state.recentlyDeleted.flatMap(entry =>
    ["task", "quick"].includes(entry.kind) ? [entry.objectId] : (entry.members || []).map(member => member.record.id))];
  const targets = [...new Set(ids.filter(candidate => recurringReminderId({ id: candidate }) === id))];
  return targets.length === 1 ? targets[0] : id;
}

function desktopReminderBinding(entry = {}) {
  const legacy = !Array.isArray(entry.taskIds);
  const snapshots = Array.isArray(entry.tasks) ? entry.tasks : [];
  const ids = legacy ? [...snapshots.map(task => task?.id), entry.taskId] : entry.taskIds;
  const items = new Map();
  for (const rawId of ids) {
    if (typeof rawId !== "string" || !rawId.trim()) continue;
    const id = legacy ? desktopReminderLegacyId(rawId) : rawId;
    if (!items.has(id)) items.set(id, { id, title: snapshots.find(task => task?.id === rawId)?.title || "" });
  }
  return {
    key: entry.notificationId || JSON.stringify([entry.at, entry.stage, entry.reminderMinutes, [...items.keys()]]),
    items: [...items.values()],
    title: entry.title || "到期提醒",
  };
}

function desktopReminderOpenEntry(index) {
  return desktopReminderNavigate(desktopReminderPreviewEntries[Number(index)]);
}

function desktopReminderScopeTasks() {
  const current = new Map(state.tasks.map(task => [task.id, task]));
  return desktopReminderScope.items.map(({ id }) => current.get(id)).filter(Boolean);
}

function desktopReminderCaptureScope() {
  return {
    previous: {
      ...shellCaptureJourneyContext(),
      settingsOpen: state.settingsOpen, trashOpen: state.trashOpen, quickInboxOpen: state.quickInboxOpen,
      taskListSort: state.taskListSort, taskListState: state.taskListState, taskListTag: state.taskListTag,
      todayFilter: state.todayFilter, todayDoneOpen: state.todayDoneOpen,
      searchOpen: state.searchOpen, searchCursor: state.searchCursor, taskListCollapsed: state.taskListCollapsed,
      globalListReturn: state.globalListReturn, recordDraft: state.recordDraft,
      nodeDetailFullscreen: state.nodeDetailFullscreen, nodeDetailPosition: state.nodeDetailPosition,
    },
    knowledgeVisible: state.knowledgeWorkspace.visible,
  };
}

function desktopReminderRestoreScope() {
  if (!desktopReminderScope) return null;
  const { previous } = desktopReminderScope;
  desktopReminderScope = null;
  const { scroll, ...values } = previous;
  Object.assign(state, values);
  return previous;
}

function desktopReminderScopeList() {
  const { items } = desktopReminderScope;
  const tasks = new Map(desktopReminderScopeTasks().map(task => [task.id, task]));
  const rows = items.map(({ id, title }) => {
    const task = tasks.get(id);
    if (task) {
      const due = safeDate(task.deadlineAt);
      const dueLabel = due ? `截止 ${localDateKey(due)} ${shellTimeLabel(due)}` : "无截止日期";
      const detail = `${shellGroupTitle(task.groupId)} · ${dueLabel}${task.status === "done" ? " · 已完成" : ""}`;
      return `<li class="task-item desk19-scope-row ${task.id === state.activeTaskId ? "selected" : ""}" data-task-id="${escAttr(id)}">
        <button class="task-select" type="button" data-action="desk19-scope-task" data-task-id="${escAttr(id)}" aria-pressed="${task.id === state.activeTaskId}">
          <span class="task-item-title">${esc(task.title || "未命名任务")}</span><span class="task-row-sub">${esc(detail)}</span></button>
        </li>`;
    }
    const deleted = desktopReminderArchiveMatch(id);
    return `<li class="desk19-scope-missing" data-reminder-missing-id="${escAttr(id)}">
      <strong>${esc(deleted?.title || title || "原任务")}</strong>
      <span>${deleted ? "已移至最近删除" : "任务已不存在或不可用"}</span>
      ${deleted ? desktopReminderArchiveButton(id) : ""}
    </li>`;
  }).join("");
  return `<aside id="task-list-panel" class="task-list-pane" aria-label="关联任务">
    <span class="list-resizer" data-action="resize-list-column" role="separator" tabindex="0" aria-orientation="vertical" aria-label="调整任务列表宽度" aria-valuemin="230" aria-valuemax="460" aria-valuenow="${normalizeSidebarWidth(state.sidebarWidth)}"></span>
    <div class="list-heading">${renderShellSidebarToggle(false)}${renderShellTaskListToggle(true)}
      <div class="list-heading-label"><h2><span class="list-title">关联任务</span></h2></div></div>
    <div class="scope-chip desk19-scope-chip">${shellIcon("clock")}
      <span role="status"><strong>到期提醒</strong> · 关联 ${items.length} 项</span>
      <button class="icon-button" type="button" data-action="desk19-scope-exit" aria-label="退出提醒关联列表" title="退出提醒关联列表">${shellIcon("close")}</button>
    </div>
    <div id="task-results" class="tasks-scroll"><ol class="task-rows desk19-scope-rows" aria-label="提醒关联任务">${rows}</ol></div>
  </aside>`;
}

function desktopReminderArchiveButton(id) {
  return `<button class="text-button" type="button" data-action="desk19-archive" data-task-id="${escAttr(id)}">前往最近删除</button>`;
}

function desktopReminderTaskUnavailable({ id, title }) {
  const deleted = desktopReminderArchiveMatch(id);
  const name = deleted?.title || title;
  showWorkspaceFeedback(
    `${name ? `原任务「${name}」` : "原任务"}${deleted ? "已移至最近删除" : "已不存在或不可用，无法定位"}。`,
    deleted ? desktopReminderArchiveButton(id) : "",
    { source: "deadline-reminder" },
  );
}

function desktopReminderCloseSurfaces() {
  shellCloseOverlay({ restoreFocus: false });
  closeContextMenu();
  shellCloseTaskMenu();
  shellBulkStop();
  state.taskFocus = false;
  if (Workbench.focus) workbenchSetFocus(false);
  closeBugReport();
  taskPriorityMenu = null;
  recurrencePopoverTaskId = taskGroupSelectTaskId = deadlinePopoverTaskId = "";
  repositoryGroupPickerOpen = repositoryFilterMenuOpen = repositoryPriorityFilterMenuOpen = false;
  clearWorkspaceFeedback("deadline-reminder");
}

function desktopReminderReveal(task, { scoped = false } = {}) {
  shellCommandRevealTask(task, { keepReminderScope: scoped });
  state.activeGroupId = task.groupId || UNGROUPED_TASKS_GROUP_ID;
  state.globalListReturn = null;
  render();
  const row = document.querySelector(`#task-results .task-item[data-task-id="${CSS.escape(task.id)}"]`);
  row?.classList.add("jump-flash");
  row?.querySelector(".task-select")?.focus({ preventScroll: true });
  if (row) window.setTimeout(() => row.classList.remove("jump-flash"), 1400);
}

async function desktopReminderNavigate(entry) {
  if (!entry || !workspaceLoaded || desktopReminderNavigationPending) return;
  const binding = desktopReminderBinding(entry);
  if (!binding.items.length) {
    showWorkspaceFeedback("此提醒缺少关联任务信息，无法定位原任务。", "", { source: "deadline-reminder" });
    return;
  }
  const [item] = binding.items;
  const multiple = binding.items.length > 1;
  const singleTarget = multiple ? null : state.tasks.find(task => task.id === item.id);
  if (!multiple && !singleTarget) {
    desktopReminderTaskUnavailable(item);
    return;
  }
  const targetLabel = multiple ? `到期提醒关联列表（${binding.items.length} 项）` : singleTarget.title || item.title || binding.title;
  await desktopReminderRunNavigation(binding.key, targetLabel, () => {
    if (!multiple) {
      const target = state.tasks.find(task => task.id === item.id);
      if (!target) { desktopReminderTaskUnavailable(item); return false; }
      desktopReminderRestoreScope();
      desktopReminderCloseSurfaces();
      desktopReminderReveal(target);
      return true;
    }
    const context = desktopReminderScope || desktopReminderCaptureScope();
    desktopReminderCloseSurfaces();
    desktopReminderScope = { ...context, ...binding };
    const first = desktopReminderScopeTasks()[0];
    if (first) desktopReminderReveal(first, { scoped: true });
    else {
      state.trashOpen = state.calendarOpen = state.reviewOpen = state.settingsOpen = state.quickInboxOpen = false;
      state.taskPane = "flow";
      state.taskFilter = state.captureSourceFilter = "all";
      state.activeTaskId = null;
      state.selectedNodeId = "";
      state.globalListReturn = null;
      shellSetTaskListCollapsed(false, { persist: false });
      render();
      document.querySelector('[data-action="desk19-scope-exit"]')?.focus({ preventScroll: true });
    }
    return true;
  });
}

async function desktopReminderOpenScopedTask(id) {
  if (!desktopReminderScope?.items.some(item => item.id === id) || id === state.activeTaskId) return;
  const scope = desktopReminderScope;
  await desktopReminderRunNavigation(`${scope.key}:${id}`, "关联任务", () => {
    if (desktopReminderScope !== scope) return false;
    const task = state.tasks.find(item => item.id === id);
    if (!task) { desktopReminderTaskUnavailable(scope.items.find(item => item.id === id)); render(); return false; }
    desktopReminderCloseSurfaces();
    desktopReminderReveal(task, { scoped: true });
    return true;
  });
}

async function desktopReminderOpenArchive(id) {
  await desktopReminderRunNavigation(`archive:${id}`, "最近删除", () => {
    const deleted = desktopReminderArchiveMatch(id);
    if (!deleted) { desktopReminderTaskUnavailable({ id }); return false; }
    desktopReminderRestoreScope();
    desktopReminderCloseSurfaces();
    clearWorkspaceFeedback("deadline-reminder");
    recovery26Open({ entryId: deleted.entry.id });
    return true;
  });
}

async function desktopReminderExitScope() {
  if (!desktopReminderScope) return;
  await desktopReminderRunNavigation("", "原任务列表", () => {
    desktopReminderCloseSurfaces();
    shellRestoreJourneyContext(desktopReminderRestoreScope());
    return true;
  });
}

function desktopReminderControl(target) {
  return target.closest?.('.desk19-guard, [data-action="desk19-preview-open"], [data-action="desk19-scope-task"], [data-action="desk19-scope-exit"], [data-action="desk19-archive"]');
}

// Starting a guarded click must not commit an editor through pointer focusout.
document.addEventListener?.("mousedown", (event) => {
  const control = desktopReminderControl(event.target);
  if (control?.matches("button") && event.button === 0) event.preventDefault();
}, true);

function desktopReminderDrafts() {
  const drafts = globalThis.LoopManagementDrafts?.() || [];
  const brief = typeof brief21ReminderDraft === "function" && brief21ReminderDraft();
  if (brief) drafts.push(brief);
  const node = document.querySelector("[data-shell-node-draft]");
  if (node) drafts.push({
    label: "新建处理流节点",
    save: () => {
      if (!node.value.trim()) return false;
      shellCommitNodeDraft(state.activeTaskId, node.dataset.nodeId);
      return !state.focusNodeTitleId;
    },
    discard: () => shellCancelNodeDraft({ renderView: false }),
  });
  if (shellNodeRenameDraft) drafts.push({
    label: "节点标题",
    save: () => {
      if (!document.querySelector("[data-shell-node-rename]")?.value.trim()) return false;
      shellFinishNodeTitleEdit(true);
    },
    discard: () => shellFinishNodeTitleEdit(false),
  });
  if (shellConclusionDraft) drafts.push({
    label: "节点结论",
    save: () => shellFinishNodeConclusionEdit(true),
    discard: () => shellFinishNodeConclusionEdit(false),
  });
  for (const field of document.querySelectorAll("[data-shell-draft]")) {
    drafts.push({
      label: "任务简报",
      save: () => shellFinishBriefDraft(field.dataset.shellDraft, true),
      discard: () => shellFinishBriefDraft(field.dataset.shellDraft, false),
    });
  }
  captureMountedMilkdownDrafts();
  if (state.taskPane === "notes" && !shellIsWide()) {
    const notes = new Set([...document.querySelectorAll(".knowledge-pane[data-task-id]")]
      .map(pane => knowledgeAllDocuments().find(note => note.id === pane.dataset.taskId)));
    for (const note of notes) {
      if (!note?.knowledgeNote || !knowledgeHasUnsavedContent(note)) continue;
      drafts.push({
        label: `知识笔记「${LoopKnowledgeCore.noteTitle(note)}」`,
        ...(note.knowledgeNote.filePath && note.knowledgeNote.documentState === "DIRTY" ? {
          save: async () => (await saveKnowledgeTask(note.id))?.success && !note.knowledgeNote.dirty,
        } : {}),
        keep: true,
      });
    }
  }
  if (document.querySelector("[data-shell-node-record]")?.recordEditing && nodeNoteDrafts.size) {
    drafts.push({ label: "节点记录", keep: true });
  }
  if (shellHasUnsubmittedCreateDraft()) {
    const form = document.querySelector("#create-form");
    drafts.push({
      label: "新建任务或速记",
      ...(form ? { save: async () => (await shellSubmitCreateDialog({ preventDefault() {}, currentTarget: form })) === true } : {}),
      keep: true,
      discard: () => { state.createDraft = null; state.createError = ""; state.createResumed = false; },
    });
  }
  const title = document.querySelector("#editable-title, #manage24-settings-title");
  if (title && title.value !== title.defaultValue) drafts.push({ label: "标题修改", discard() {} });
  // These editors hold staged control values until their own save action.
  if (document.querySelector("#manage24-property-form, #help14-form, [data-knowledge-conflict], [data-knowledge-close]")) {
    drafts.push({ label: "当前弹层中的编辑", discard() {} });
  }
  return drafts;
}

function desktopReminderConfirmDrafts(drafts, target) {
  const originalFocus = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "dialog desk19-guard";
  dialog.setAttribute("aria-labelledby", "desk19-guard-title");
  const labels = [...new Set(drafts.map(draft => draft.label))].join("、");
  const canSave = drafts.every(draft => draft.save || draft.keep);
  const canDiscard = drafts.every(draft => draft.discard);
  const keep = drafts.some(draft => !draft.save && draft.keep);
  dialog.innerHTML = `<header class="dialog-head"><h2 id="desk19-guard-title">当前有未保存的编辑内容</h2>
    <button type="button" class="icon-button" data-reminder-choice="cancel" aria-label="取消跳转">${shellIcon("close")}</button></header>
    <div class="desk19-guard-body"><p>即将跳转到「${esc(target)}」。取消将保留当前编辑。</p>
      <p class="desk19-guard-drafts">${esc(labels)}</p><p class="error" role="alert" hidden></p></div>
    <footer>
      <button class="button" type="button" data-reminder-choice="cancel" autofocus>取消</button>
      ${canDiscard ? '<button class="button" type="button" data-reminder-choice="discard">放弃修改并跳转</button>' : ""}
      ${canSave ? `<button class="button primary" type="button" data-reminder-choice="save">${keep ? "保留草稿并跳转" : "保存并跳转"}</button>` : ""}
    </footer>`;
  return new Promise((resolve) => {
    let busy = false;
    const finish = (proceed) => {
      dialog.close();
      dialog.remove();
      if (!proceed && originalFocus?.isConnected) originalFocus.focus({ preventScroll: true });
      resolve(proceed);
    };
    const cancel = event => {
      event.preventDefault();
      if (!busy) finish(false);
    };
    dialog.addEventListener("cancel", cancel);
    dialog.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape" && !event.isComposing) cancel(event);
    });
    dialog.addEventListener("click", async event => {
      event.stopPropagation();
      const choice = event.target.closest("[data-reminder-choice]")?.dataset.reminderChoice;
      if (!choice || busy) return;
      if (choice === "cancel") { finish(false); return; }
      if (shellOverlayDismissBlocked()) return;
      busy = true;
      dialog.setAttribute("aria-busy", "true");
      const error = dialog.querySelector("[role=alert]");
      error.hidden = true;
      try {
        for (const draft of drafts) {
          if (await draft[choice]?.() === false) throw new Error("请检查当前编辑，再尝试保存。");
        }
        await flushAllDataForTransfer();
        finish(true);
      } catch (failure) {
        error.textContent = "未能完成当前编辑，请取消返回检查后重试。";
        error.hidden = false;
      } finally {
        busy = false;
        dialog.removeAttribute("aria-busy");
      }
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

async function desktopReminderRunNavigation(key, target, navigate) {
  if (desktopReminderNavigationPending) return;
  if (key && desktopReminderLastNavigation?.key === key && performance.now() - desktopReminderLastNavigation.at < 500) return;
  if (shellOverlayDismissBlocked() || state.knowledgeDraftPrompt || document.querySelector("[data-committing='true']")) {
    shellToast("当前操作尚未完成，请稍后再打开提醒。");
    return;
  }
  desktopReminderNavigationPending = true;
  try {
    const drafts = desktopReminderDrafts();
    if (drafts.length && !await desktopReminderConfirmDrafts(drafts, target)) return;
    if (shellOverlayDismissBlocked()) return;
    if (navigate() && key) desktopReminderLastNavigation = { key, at: performance.now() };
  } catch (error) {
    console.error("Failed to navigate from a deadline reminder.", error);
    shellToast("暂时无法定位到期提醒，请重试。");
  } finally {
    desktopReminderNavigationPending = false;
  }
}
