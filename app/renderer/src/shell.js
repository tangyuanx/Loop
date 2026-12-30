// ============================================================
// Loop -- three-column application shell
//
// Ported from the frozen Demo baseline:
//   prototypes/baseline/loop-plane-phase15-frozen/loop-plane-phase1.html
//   prototypes/baseline/loop-plane-phase15-frozen/loop-flow-phase11.js
//   prototypes/baseline/loop-plane-phase15-frozen/loop-shell-refinement.js
//
// The markup and class names below are the visual contract. Keep them in
// sync with src/shell.css, src/refinement.css and src/flow.css, which are
// byte-identical copies of the Demo stylesheets. When a Demo rule and a
// project need collide, add the override to src/bridge.css instead of
// touching the copied files.
//
// This file only *renders*; every data-* attribute it emits reuses the
// vocabulary already handled by app.js (bindTaskRepositoryRows / action /
// edit), so behaviour stays with the existing command layer while the
// presentation is the Demo's.
// ============================================================

const SHELL_ICON_PATHS = {
  notionCloud: "M6.5 18a4.5 4.5 0 0 1-.3-9 6 6 0 0 1 11.4 1.2 4 4 0 1 1 .4 7.8Z",
  loop: "M17.5 6.5a7 7 0 1 0 1.7 8.1M17.5 6.5H13m4.5 0V2",
  home: "m3 10 9-7 9 7M5 9v12h14V9M9 21v-8h6v8",
  tasks: "M9 6h12M9 12h12M9 18h12m-18-12 1 1 2-2m-3 7 1 1 2-2m-3 7 1 1 2-2",
  calendar: "M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2",
  history: "M3 4v5h5M3 9a9 9 0 1 1 1.7 9M12 7v5l3 2",
  search: "M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  plus: "M12 5v14M5 12h14",
  lock: "M7 10.5h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM8.5 10.5v-3a3.5 3.5 0 0 1 7 0v3",
  settingsDown: "M7 9.5l5 5 5-5",
  settingsSun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4",
  settingsRefresh: "M20 12a8 8 0 1 1-2.4-5.7L20 8.5M20 4v4.5h-4.5",
  archiveTask: "M3 13l2.5-7.5A2 2 0 0 1 7.4 4h9.2a2 2 0 0 1 1.9 1.5L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 13h5l1.5 2.5h5L16 13h5",
  archiveNode: "M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5M3.5 4v4.5H8M12 7.5V12l3 2",
  bug: "M12 7a4.5 4.5 0 0 1 4.5 4.5v4a4.5 4.5 0 0 1-9 0v-4A4.5 4.5 0 0 1 12 7zM9.5 7a2.5 2.5 0 0 1 5 0M3.5 13h4M16.5 13h4M5 8l2.5 1.5M19 8l-2.5 1.5M5 19l2.5-2M19 19l-2.5-2",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  indent: "M5 4v8h14m-5-5 5 5-5 5",
  note23Outline: "M4 5h2m4 0h10M4 12h2m4 0h10M4 19h2m4 0h10",
  backChevron: "m15 5-7 7 7 7",
  chevron: "m9 5 7 7-7 7",
  down: "m5 9 7 7 7-7",
  panel: "M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5zM9.5 4.5v15",
  taskDetails: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M14 4v16M7 8h4M7 12h4",
  check: "m5 12 4 4L19 6",
  circle: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v6M12 7h.01",
  alert: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v6M12 17h.01",
  done: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0m-12 0 3 3 5-6",
  blocked: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M8 12h8",
  later: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 8v4l2 2",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  close: "m6 6 12 12M6 18 18 6",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  moon: "M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10",
  settings: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  folder: "M3 7h7l2 2h9v11H3zM3 7V4h7l2 3",
  folderOutline: "M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2h7.2a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
  review: "M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5M3.5 4v4.5H8M12 7.5V12l3 2",
  pauseCircle: "M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM10 9v6M14 9v6",
  upload: "M12 20V9M7.5 13.5L12 9l4.5 4.5M5 4h14",
  pause: "M9 5v14M15 5v14",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  filter: "M4 6h16M7 12h10M10 18h4",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  arrowBack: "M19 12H5m6-6-6 6 6 6",
  flag: "M5.5 21V4M5.5 4.5h11l-2 4 2 4h-11",
  note: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
  edit: "m15 4 5 5M4 20l4-1L21 6l-4-4L4 15z",
  download: "M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4",
  minus: "M5 12h14",
  repeat: "M20 7v5h-5M4 17v-5h5M6 9a7 7 0 0 1 12-2l2 2M4 15l2 2a7 7 0 0 0 12-2",
  expandRecord: "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5",
  restoreRecord: "M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5",
  share: "M4.5 13v5.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V13M16 7.5l-4-4-4 4M12 3.5V15",
  taskList: "M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5zM8.5 4.5v15M14.5 4.5v15",
  listMore: "M5 12h.01M12 12h.01M19 12h.01",
  grip: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  expandBranches: "m8 9 4-4 4 4m-8 6 4 4 4-4",
  collapseBranches: "m8 5 4 4 4-4m-8 14 4-4 4 4",
  bolt: "M13 3.5L5 13.5h6l-1 7 8-10h-6z",
  widget: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zm4 4h6v4H7V9z",
  moon: "M20 14.5A7.5 7.5 0 0 1 9.5 4a7.5 7.5 0 1 0 10.5 10.5z",
  sun: "M12 3v2M12 19v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3 12h2M19 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
};

const SHELL_NODE_STATUS_LABELS = { todo: "未完成", done: "已完成", review: "待确认" };
const SHELL_TASK_TAG_LABELS = { blocked: "卡住", later: "稍后" };
const SHELL_WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function shellIcon(name, className = "") {
  const sprite = { nodeTodo: "square", nodeDone: "check", flowPath: "git-branch", copy: "copy",
    moreHorizontal: "more-horizontal", star: "star", file: "file-text", external: "external-link", link: "link", code: "code", columns: "columns", globe: "globe" }[name];
  if (sprite) return `<svg${className ? ` class="${escAttr(className)}"` : ""} viewBox="0 0 24 24" aria-hidden="true"><use href="./src/assets/feather/feather-sprite.svg#${sprite}"></use></svg>`;
  const path = SHELL_ICON_PATHS[name] || SHELL_ICON_PATHS.circle;
  return `<svg${className ? ` class="${escAttr(className)}"` : ""} viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"></path></svg>`;
}

/** A 速记 (quick capture) is a task created from the desktop today widget. */
function shellTaskIsNote(task) {
  return task?.captureSource === "today-widget";
}

function shellGroupTitle(groupId) {
  if (groupId === UNGROUPED_TASKS_GROUP_ID) return "未分组";
  return state.taskGroups.find((group) => group.id === groupId)?.title || "未分组";
}

/** Demo route vocabulary: today | tasks | calendar | review | settings. */
function shellRoute() {
  if (state.trashOpen) return "trash";
  if (state.settingsOpen) return "settings";
  if (state.reviewOpen) return "review";
  if (state.calendarOpen) return "calendar";
  if (state.knowledgeOpen) return "knowledge";
  if (state.taskFilter === "today") return "today";
  return "tasks";
}

function shellIsWide() {
  return ["calendar", "review", "settings", "trash", "knowledge"].includes(shellRoute());
}

function shellDateLabel(date = loopNow()) {
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function shellTodayCount() {
  return state.tasks
    .filter((task) => task.status !== "done")
    .filter((task) => !shellTaskIsNote(task))
    .filter((task) => isTaskInTodayList(task))
    .length;
}

/** Mirrors tasksInActiveGroup(): ungrouped means "no groupId at all". */
function shellTasksInGroup(groupId) {
  if (groupId === ALL_TASKS_GROUP_ID) return state.tasks;
  if (groupId === UNGROUPED_TASKS_GROUP_ID) return state.tasks.filter((task) => !task.groupId);
  return state.tasks.filter((task) => task.groupId === groupId);
}

function shellGroupOpenCount(groupId) {
  return shellTasksInGroup(groupId).filter((task) => task.status !== "done" && !shellTaskIsNote(task)).length;
}

// ------------------------------------------------------------
// Appearance
//
// The Demo drives typography through a numeric --font-scale multiplier and a
// --sans stack built from the built-in TaskTrack families
// (loop-settings-phase9-refinement.js:23). The project stores four named
// steps. They are kept as the user-facing ladder, anchored so that the
// project default "large" renders exactly like the Demo default (1.08).
// ------------------------------------------------------------

// The Demo offers 1 / 1.08 / 1.16 / 1.24 (紧凑 / 标准（推荐）/ 较大 / 特大).
// The four stored keys map onto those steps by rank, so the ladder is the
// Demo's and no stored value is lost. Existing "large" users move 1.12 -> 1.16.
const SHELL_FONT_SCALE_VALUES = { current: "1", larger: "1.08", large: "1.16", largest: "1.24" };

const SHELL_ZH_FAMILIES = {
  system: "System", noto: "Noto", yahei: "YaHei", pingfang: "PingFang", songti: "Songti",
  simsun: "SimSun", fangsong: "FangSong", heiti: "Heiti", kaiti: "KaiTi",
};

const SHELL_EN_FAMILIES = {
  system: "System", inter: "Inter", segoe: "Segoe", arial: "Arial", helvetica: "Helvetica",
  verdana: "Verdana", trebuchet: "Trebuchet", tahoma: "Tahoma", times: "Times",
  georgia: "Georgia", courier: "Courier", mono: "Mono",
};

function shellFontScaleValue(value) {
  return SHELL_FONT_SCALE_VALUES[normalizeFontScale(value)] || SHELL_FONT_SCALE_VALUES.large;
}

function applyLoopAppearance() {
  const root = document.documentElement;
  if (!root?.style?.setProperty) return;
  root.style.setProperty("--font-scale", shellFontScaleValue(state.fontScale));
  const english = `"TaskTrack English ${SHELL_EN_FAMILIES[state.enFont] || "Inter"}"`;
  const chinese = `"TaskTrack Chinese ${SHELL_ZH_FAMILIES[state.zhFont] || "Heiti"}"`;
  const heiti = state.zhFont === "heiti";
  const chineseStack = heiti ? `var(--windows-heiti, ${chinese})` : chinese;
  const stack = `${english},${chineseStack},-apple-system,BlinkMacSystemFont,sans-serif`;
  // The platform defaults follow the shared CSS even if the first render
  // precedes the deferred platform and display probe.
  root.style.setProperty("--sans", heiti && state.enFont === "times" ? `var(--windows-ui-sans, ${stack})` : stack);
}

// ------------------------------------------------------------
// Navigation column
// ------------------------------------------------------------

function shellUpdateNeedsFooterAttention() {
  return ["checking", "downloading", "preparing", "installing", "error"].includes(appUpdateState.status) || Boolean(appUpdateState.preferenceError);
}

function shellBrandUpdateAttributes() {
  const update = appUpdateState;
  const skipped = Boolean(update.skippedVersion && update.version && update.skippedVersion === update.version);
  const detected = !skipped && ["available", "downloading", "downloaded", "preparing", "installing", "error"].includes(update.status);
  const busy = ["preparing", "installing"].includes(update.status);
  const labels = {
    checking: "正在检查更新",
    latest: "已是最新版本",
    error: "更新失败",
    available: "更新可用",
    downloading: `下载 ${Math.round(update.percent || 0)}%`,
    downloaded: "待安装",
    preparing: "准备更新",
    installing: "正在安装",
  };
  const label = !skipped && labels[update.status] ? `软件更新 · ${labels[update.status]}` : "软件更新";
  return {
    "aria-label": label,
    title: label,
    "data-update-state": update.status,
    "data-update-available": detected ? "" : null,
    "aria-busy": busy ? "true" : null,
    disabled: busy ? "" : null,
  };
}

function renderShellBrandUpdate() {
  const attrs = Object.entries(shellBrandUpdateAttributes())
    .filter(([, value]) => value !== null)
    .map(([key, value]) => `${key}="${escAttr(value)}"`).join(" ");
  return `<button class="icon-button shell-update brand-update" type="button" data-action="open-update-panel" aria-haspopup="dialog" ${attrs}>${shellIcon("download")}</button>`;
}

/** Keep the same button across progress ticks so focus and the pulse survive. */
function refreshShellBrandUpdate() {
  const slot = document.querySelector("[data-brand-update-slot]");
  const trigger = slot?.querySelector(".brand-update");
  if (!trigger) return;
  for (const [key, value] of Object.entries(shellBrandUpdateAttributes())) {
    if (value === null) trigger.removeAttribute(key);
    else trigger.setAttribute(key, value);
  }
  slot.toggleAttribute("data-update-attention", shellUpdateNeedsFooterAttention());
}

function shellNavDateLabel() {
  const date = loopNow();
  return `${date.getMonth() + 1}/${date.getDate()} ${SHELL_WEEKDAY_NAMES[date.getDay()]}`;
}

function refreshShellNavDate() {
  const date = document.querySelector(".nav-footer-date:not(.is-preview)");
  if (!date) return;
  const label = shellNavDateLabel();
  if (date.textContent !== label) date.textContent = label;
}

function renderShellNavDate() {
  const preview = typeof loopClockIsPreview === "function" && loopClockIsPreview();
  if (!preview) return "";
  const date = esc(loopStamp().slice(0, 10));
  return `<button class="nav-footer-date is-preview" aria-label="预览 ${date}" type="button" data-action="time18-clock" title="正在预览界面时间，点击修改或恢复">预览 <span>${date.slice(0, 5)}</span>${date.slice(5)}</button>`;
}

function shellOverdueCount() {
  const nowMs = loopNow().getTime();
  return state.tasks
    .filter((task) => task.status !== "done" && !shellTaskIsNote(task))
    .filter((task) => {
      const deadline = safeDate(task.deadlineAt);
      return deadline && deadline.getTime() < nowMs;
    })
    .length;
}

function shellNavButton(route, text, image) {
  const current = shellRoute();
  const active = current === route;
  const scoped = active && route === "tasks" && state.activeGroupId !== ALL_TASKS_GROUP_ID;
  const attributes = route === "knowledge" ? 'data-resource-action="enter"' : route === "tasks"
    ? 'data-setting-button="task-filter" data-value="active"'
    : route === "today"
      ? 'data-setting-button="task-filter" data-value="today"'
      : route === "calendar"
        ? 'data-action="toggle-calendar"'
        : route === "review"
          ? 'data-action="toggle-review"'
          : 'data-action="toggle-settings"';
  const overdue = route === "calendar" ? shellOverdueCount() : 0;
  const count = route === "calendar" && overdue > 0
    ? `<span class="count overdue-badge">${overdue} 逾期</span>`
    : "";
  return `<button class="nav-button ${active ? (scoped ? "parent-active" : "active") : ""}" type="button" ${attributes} title="${escAttr(text)}" aria-label="${escAttr(text)}" aria-current="${active && !scoped ? "page" : "false"}">${shellIcon(image)}<span>${esc(text)}</span>${count}</button>`;
}

function renderShellGroupNavigation() {
  const editing = state.editingGroupId;
  const editingGroup = state.taskGroups.find((group) => group.id === editing);
  const draft = `
    <div class="nav-group-editor">
      <input id="group-title" aria-label="${editing ? "重命名分组" : "新建分组名称"}" value="${escAttr(editingGroup?.title || "")}" />
      <button type="button" data-action="commit-group-edit" aria-label="保存分组">${shellIcon("check")}</button>
      <button type="button" data-action="cancel-group-edit" aria-label="取消分组编辑">${shellIcon("close")}</button>
    </div>`;
  const rows = sort(state.taskGroups).map((group) => {
    if (editing === group.id) return draft;
    const active = shellRoute() === "tasks" && state.activeGroupId === group.id;
    return `
      <div class="group-nav-row">
        <button class="nav-button ${active ? "active" : ""}" type="button" data-action="select-nav-group" data-group-id="${escAttr(group.id)}" title="${escAttr(group.title)}" aria-label="分组：${escAttr(group.title)}" aria-current="${active ? "page" : "false"}">
          <i class="group-mark"></i><span>${esc(group.title)}</span><span class="count">${shellGroupOpenCount(group.id)}</span>
        </button>
      </div>`;
  }).join("");
  const ungroupedActive = shellRoute() === "tasks" && state.activeGroupId === UNGROUPED_TASKS_GROUP_ID;
  const ungrouped = `
    <div class="group-nav-row">
      <button class="nav-button ${ungroupedActive ? "active" : ""}" type="button" data-action="select-nav-group" data-group-id="${UNGROUPED_TASKS_GROUP_ID}" title="未分组" aria-label="未分组" aria-current="${ungroupedActive ? "page" : "false"}">
        <i class="group-mark"></i><span>未分组</span><span class="count">${shellGroupOpenCount(UNGROUPED_TASKS_GROUP_ID)}</span>
      </button>
    </div>`;
  return `
    <div class="nav-groups">
      <div class="nav-section-heading">
        <span>分组</span>
        <button class="icon-button" type="button" data-action="add-group" aria-label="新建分组" title="新建分组">${shellIcon("plus")}</button>
      </div>
      ${rows}
      ${editing && !editingGroup ? draft : ""}
      ${ungrouped}
    </div>`;
}

function renderShellSidebarToggle(expanded) {
  const label = expanded ? "收起侧栏" : "展开侧栏";
  return `<button class="icon-button nav-toggle shell-pane-toggle" type="button" data-action="toggle-nav" aria-controls="primary-navigation" aria-expanded="${expanded}" aria-label="${label}" title="${label}"${expanded ? "" : " hidden"}>${shellIcon("panel")}</button>`;
}

function renderShellNavigation() {
  return `
    <aside class="navigation" id="primary-navigation" aria-label="主导航">
      <div class="brand">
        ${renderShellSidebarToggle(true)}
      </div>
      ${shellNavButton("today", "今日", "sun")}
      ${shellNavButton("tasks", "任务", "tasks")}
      ${shellNavButton("knowledge", "知识笔记", "note")}
      ${shellNavButton("calendar", "日历", "calendar")}
      ${renderShellGroupNavigation()}
      ${typeof renderNotionNavigation === "function" ? renderNotionNavigation() : ""}
      <div class="nav-bottom">
        <div class="nav-bottom-actions">${shellNavButton("settings", "设置", "settings")}<button class="sb-btn" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="查看保存与快照状态"></button><span class="brand-update-slot" data-brand-update-slot ${shellUpdateNeedsFooterAttention() ? "data-update-attention" : ""}>${renderShellBrandUpdate()}</span>${renderShellNavDate()}</div>
      </div>
    </aside>`;
}

// ------------------------------------------------------------
// Top bar
// ------------------------------------------------------------

function renderShellTaskListToggle(expanded) {
  const label = expanded ? "收起任务列表" : "展开任务列表";
  return `<button class="icon-button shell-pane-toggle shell-list-toggle" type="button" data-action="toggle-task-list" aria-controls="task-list-panel" aria-expanded="${expanded}" aria-label="${label}" title="${label}"${expanded ? "" : " hidden"}>${shellIcon("taskList")}</button>`;
}

function renderShellTopbar(task = shellActiveTask()) {
  const route = shellRoute();
  const routeNames = { today: "今日", tasks: "任务", knowledge: "知识笔记", calendar: "日历", review: "回顾", settings: "设置", trash: "最近删除" };
  const grouped = route === "tasks" && state.activeGroupId !== ALL_TASKS_GROUP_ID;
  const crumb = grouped ? shellGroupTitle(state.activeGroupId) : routeNames[route];
  const floatingLight = !shellIsWide() && typeof lightFloatTask === "function" ? lightFloatTask() : null;
  const workspaceTask = !shellIsWide() ? (floatingLight || task) : null;
  const groupTitle = workspaceTask ? shellGroupTitle(workspaceTask.groupId) : crumb;
  const kbTabsHtml = route === "knowledge" && typeof renderResourceTopbarTabs === "function" ? renderResourceTopbarTabs() : "";
  const lightReturnTask = route === "knowledge" && typeof resourceLightReturnTaskId === "string" && resourceLightReturnTaskId
    ? state.tasks.find(item => item.id === resourceLightReturnTaskId) : null;
  const lightReturnHtml = lightReturnTask
    ? `<button class="light-return-chip" type="button" data-resource-action="light-return" title="返回轻事项：${escAttr(lightReturnTask.title || "未命名任务")}">${shellIcon("arrowBack")}<span>返回轻事项</span></button>`
    : "";
  // Notebook fullscreen toggles in place, so its editable title must already
  // be mounted before Workbench.focus changes.
  const taskTabsHtml = state.taskPane !== "notes" && !state.taskFocus
    && !floatingLight && workspaceTask && !shellTaskIsNote(workspaceTask) && workspaceTask.kind !== "light"
    && typeof renderTaskTopbarTabs === "function"
    ? renderTaskTopbarTabs(workspaceTask) : "";
  const hasTopbarTabs = Boolean(kbTabsHtml || taskTabsHtml);
  const settingsBackHtml = route === "settings" ? `<button class="text-button topbar-back-btn" type="button" data-action="close-settings">${shellIcon("arrowBack")}<span>返回工作区</span></button>` : "";
  const taskFocusExitHtml = state.taskFocus && workspaceTask && !shellTaskIsNote(workspaceTask)
    ? `<button class="tb-focus-exit" type="button" data-action="toggle-task-focus" title="退出专注模式（Esc / ⌘⇧F）">${shellIcon("backChevron")}<span>退出专注</span><span class="kbd">Esc</span></button>`
    : "";
  const focusActionsHtml = state.taskFocus && workspaceTask && !shellTaskIsNote(workspaceTask)
    ? `${typeof renderFocusTimerControl === "function" ? renderFocusTimerControl() : ""}<button class="icon-button topbar-util-btn" type="button" data-action="show-task-metadata" title="任务信息与高级属性 (⌘I)" aria-label="任务信息">${shellIcon("info")}</button>`
    : "";
  return `
    <header class="topbar">
      ${!shellIsWide() ? '<div class="shell-list-header" aria-hidden="true"></div>' : ""}
      ${kbTabsHtml && resourceIndexVisible() ? renderResourceIndexHeader() : ""}
      <div class="breadcrumb${hasTopbarTabs ? " is-kb-tabs" : ""}">
        ${taskFocusExitHtml}
        ${workspaceTask && !shellTaskIsNote(workspaceTask) ? `<button class="kn-focus-exit" type="button" data-wb-action="focus-exit">${shellIcon("knPrevious")}退出全屏</button><button class="kn-focus-side" type="button" data-kn-action="focus-side" hidden></button>` : ""}
        ${route === "settings" ? settingsBackHtml : renderShellSidebarToggle(false)}
        ${!shellIsWide() ? renderShellTaskListToggle(false) : ""}
        ${route === "knowledge" ? `<button class="icon-button topbar-util-btn" type="button" data-resource-action="index" title="资料索引" aria-label="资料索引" aria-pressed="${typeof resourceIndexVisible === "function" ? resourceIndexVisible() : false}">${shellIcon("taskList")}</button>` : ""}
        <div class="workspace-navigation" role="group" aria-label="浏览历史">
          <button type="button" class="icon-button topbar-util-btn" data-action="workspace-back" aria-label="后退" title="${escAttr(workspaceBackLabel())}" ${workspaceCanMove(-1) ? "" : "disabled"}>${shellIcon("backChevron")}</button>
          <button type="button" class="icon-button topbar-util-btn" data-action="workspace-forward" aria-label="前进" title="前进" ${workspaceCanMove(1) ? "" : "disabled"}>${shellIcon("chevron")}</button>
        </div>
        ${route === "tasks" && state.globalListReturn ? `<button class="text-button" type="button" data-action="return-global-page">返回${state.globalListReturn.route === "calendar" ? "日历" : "回顾"}</button>${shellIcon("chevron")}` : ""}
        ${lightReturnHtml}
        ${kbTabsHtml ? kbTabsHtml : taskTabsHtml ? taskTabsHtml : workspaceTask ? `<span class="shell-task-path" aria-label="任务分组：${escAttr(groupTitle)}" title="${escAttr(groupTitle)}"><span class="shell-group-context">${shellIcon("folder")}<span>${esc(groupTitle)}</span></span></span><span class="topbar-focus-title${state.taskFocus ? " is-scrolled" : ""}">${shellIcon("chevron")}${renderShellTaskTitle(workspaceTask, "topbar")}</span>` : `<b>${esc(crumb)}</b>`}
      </div>
      <div class="shell-actions">
        ${focusActionsHtml}
        <button class="icon-button topbar-util-btn tb-cmdk" type="button" data-action="open-command-palette" title="全局搜索与命令 (⌘K)" aria-label="全局搜索与命令" aria-haspopup="dialog" aria-expanded="false">${shellIcon("search")}</button>
        <button class="icon-button topbar-util-btn" type="button" data-action="toggle-today-widget-visibility" aria-label="今日浮窗" title="今日浮窗">${shellIcon("widget")}</button>
      </div>
    </header>`;
}

// Visibility changes keep the list and workspace mounted. In particular, a
// knowledge editor must retain its View, Undo journal, selection and draft.
let shellTaskListViewport = null;

function shellSetNavCollapsed(collapsed) {
  if (collapsed === state.navCollapsed) return;
  state.navCollapsed = collapsed;
  try { localStorage.setItem(NAV_COLLAPSED_KEY, collapsed ? "1" : "0"); } catch {}
  shellSyncPaneVisibility();
  updateWorkspaceSaveStatus();
}

function shellSetTaskListCollapsed(collapsed, { persist = true } = {}) {
  const next = collapsed === true;
  const inNoteCanvas = typeof isTaskUnifiedNoteCanvas === "function" && isTaskUnifiedNoteCanvas();
  if (inNoteCanvas && persist) {
    resourceNoteListOwnerId = next ? "" : state.activeTaskId;
    state.taskListCollapsed = next;
    try { localStorage.setItem(TASK_LIST_COLLAPSED_KEY, next ? "1" : "0"); } catch {}
    shellSyncPaneVisibility();
    return;
  }
  if (next === state.taskListCollapsed) return;
  const list = document.querySelector("#task-results");
  if (next && list) shellTaskListViewport = { view: taskRepositoryViewKey(), top: list.scrollTop, left: list.scrollLeft };
  state.taskListCollapsed = next;
  if (persist) {
    resourceListCollapsedAutomatically = false;
    try { localStorage.setItem(TASK_LIST_COLLAPSED_KEY, next ? "1" : "0"); } catch {}
  }
  shellSyncPaneVisibility();
}

// The initial grid and subsequent pane toggles must agree before any layout read.
function shellPaneVisibility() {
  const route = shellRoute();
  const canvas = typeof taskUnifiedCanvasState === "function" && taskUnifiedCanvasState();
  const noteCanvas = Boolean(canvas);
  const compact = canvas?.splitWithFlow && taskComparisonOrigins.get(canvas)?.compact;
  const autoHideSide = route === "settings" || Boolean(compact);
  const autoHideList = compact || !shellIsWide() && (noteCanvas ? resourceNoteListOwnerId !== state.activeTaskId : state.taskPane === "history");
  const sidebarClosed = state.navCollapsed === true || autoHideSide;
  const listClosed = state.taskListCollapsed === true || autoHideList;
  return { sidebarClosed, listClosed, noteCanvas };
}

function shellSyncPaneVisibility() {
  const { sidebarClosed, listClosed, noteCanvas } = shellPaneVisibility();
  // Settings only covers the note. Keep an explicit list reveal scoped to that task.
  if (!noteCanvas && !state.settingsOpen && typeof resourceNoteListOwnerId !== "undefined") resourceNoteListOwnerId = "";
  const sidebar = document.querySelector(".navigation");
  const pane = document.querySelector(".task-list-pane");
  const closeNav = document.querySelector(".brand .nav-toggle");
  const restoreNavInList = pane?.querySelector(".nav-toggle");
  const restoreNavInWork = document.querySelector(".breadcrumb .nav-toggle");
  const collapseToggle = pane?.querySelector(".shell-list-toggle");
  const restoreToggle = document.querySelector(".breadcrumb .shell-list-toggle");
  const sidebarButtons = [closeNav, restoreNavInList, restoreNavInWork];
  const listButtons = [collapseToggle, restoreToggle];
  const sidebarButton = !sidebarClosed ? closeNav : (listClosed || !pane ? restoreNavInWork : restoreNavInList);
  const listButton = listClosed ? restoreToggle : collapseToggle;
  const active = document.activeElement;
  let focus;
  if (active && (sidebarButtons.includes(active) || (sidebarClosed && sidebar?.contains(active)))) focus = sidebarButton;
  else if (active && (listButtons.includes(active) || (listClosed && pane?.contains(active)))) focus = listButton;

  const app = document.querySelector(".app");
  app?.classList.toggle("sidebar-hidden", sidebarClosed);
  app?.classList.toggle("list-collapsed", listClosed);
  if (sidebar) sidebar.inert = sidebarClosed;
  if (pane) pane.inert = listClosed;
  for (const button of sidebarButtons) if (button) button.hidden = button !== sidebarButton;
  for (const button of listButtons) if (button) button.hidden = button !== listButton;
  if (focus && active !== focus) focus.focus({ preventScroll: true });
  if (!listClosed && shellTaskListViewport) {
    const list = document.querySelector("#task-results");
    if (list && shellTaskListViewport.view === taskRepositoryViewKey()) {
      list.scrollTop = shellTaskListViewport.top;
      list.scrollLeft = shellTaskListViewport.left;
    }
    shellTaskListViewport = null;
  }
  const unified = document.querySelector(".task-work-main.is-unified-scroll");
  if (unified && unified.dataset.stickyBound !== "1") {
    unified.dataset.stickyBound = "1";
    const syncSticky = () => {
      document.querySelector(".topbar-focus-title")?.classList.toggle("is-scrolled", state.taskFocus || unified.scrollTop > 48);
    };
    unified.addEventListener("scroll", syncSticky, { passive: true });
    syncSticky();
  }
}

// ------------------------------------------------------------
// Task list column
// ------------------------------------------------------------

function shellListTitle() {
  if (shellRoute() === "today") {
    return state.captureSourceFilter === "quick" ? "今日速记" : "今日";
  }
  if (state.activeGroupId !== ALL_TASKS_GROUP_ID) return shellGroupTitle(state.activeGroupId);
  return "任务";
}

function shellShowsTodayList() {
  return shellRoute() === "today" && state.captureSourceFilter !== "quick";
}

function shellShowsQuickInbox() {
  return state.quickInboxOpen && !state.query.trim() && !shellIsWide()
    && state.captureSourceFilter !== "quick";
}

function shellOpenQuickTasks() {
  return state.tasks.filter(task => shellTaskIsNote(task) && task.status !== "done")
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

function shellCompactDueLabel(task) {
  const deadline = safeDate(task.deadlineAt);
  if (!deadline) return null;
  const now = loopNow();
  const todayKey = localDateKey(now);
  const tomorrowKey = localDateKey(new Date(now.getTime() + 86400000));
  const key = localDateKey(deadline);
  const overdue = task.status !== "done"
    && (shellShowsTodayList() ? key < todayKey : deadline.getTime() < now.getTime());
  const time = typeof shellTimeLabel === "function" ? shellTimeLabel(deadline) : "";
  const mmdd = `${deadline.getMonth() + 1}/${String(deadline.getDate()).padStart(2, "0")}`;
  let text = key === todayKey
    ? `今天 ${time}`
    : key === tomorrowKey
      ? `明天 ${time}`
      : mmdd;
  if (overdue && key !== todayKey) text = mmdd;
  return { text, classes: overdue ? "overdue" : "" };
}

function shellCompactRecurLabel(recurrence) {
  return recurrenceCompactLabel(recurrence);
}

function shellTaskRowMeta(task) {
  if (shellTaskIsNote(task)) return "";
  const nodes = typeof shellNodeList === "function"
    ? shellNodeList(task).filter(node => node.id !== state.focusNodeTitleId) : [];
  const doneN = nodes.filter((node) => node.status === "done").length;
  const reviewCount = nodes.filter((node) => node.status === "review").length;
  const hoverProg = task.status !== "done" && nodes.length
    ? `<span class="task-row-hover-prog">${doneN}/${nodes.length}</span>` : "";
  if (task.status === "done") {
    const rd = task.resolvedAt ? safeDate(task.resolvedAt) : null;
    const label = rd ? `${rd.getMonth() + 1}/${String(rd.getDate()).padStart(2, "0")}` : "";
    return label ? `<span class="task-row-inline-meta"><span class="task-meta-due">${esc(label)}</span></span>` : "";
  }
  const tags = normalizeTaskTags(task.tags);
  const due = shellCompactDueLabel(task);
  let badge = "";
  if (tags.blocked) badge = '<span class="task-meta-tag is-blocked">卡住</span>';
  else if (due?.classes === "overdue") badge = `<span class="task-meta-due overdue">${esc(due.text)}</span>`;
  else if (reviewCount) badge = `<span class="task-meta-review">${reviewCount} 待确认</span>`;
  else if (due && due.text.startsWith("今天")) badge = '<span class="task-meta-due">今天</span>';
  return (hoverProg || badge) ? `<span class="task-row-inline-meta">${hoverProg}${badge}</span>` : "";
}

function shellTaskRowSignals(task) {
  if (task.status === "done" || shellTaskIsNote(task)) return "";
  const p = normalizePriority(task.priority);
  if (p !== "high") return "";
  return '<span class="pri-dot-hi" aria-hidden="true" title="高优先级"></span>';
}

function shellTodayRowAction(task, section, at) {
  if (section === "overdue") {
    return `<button class="task-row-qact" type="button" data-action="defer-task-today" data-task-id="${escAttr(task.id)}" title="顺延截止日期到今天">顺延</button>`;
  }
  if (section === "planned" && canUnpinTaskToday(task, at)) {
    return `<button class="task-row-qact" type="button" data-action="unpin-task-today" data-task-id="${escAttr(task.id)}" aria-label="移出今日安排" title="移出今日安排">${shellIcon("close")}</button>`;
  }
  return "";
}

function taskCompletionButton(task, source) {
  const done = task.status === "done";
  const heading = source === "heading";
  return `<button class="task-complete${heading ? " ws-title-complete" : ""}" type="button" data-action="toggle-task-done" data-task-id="${escAttr(task.id)}" aria-label="${done ? "恢复任务" : "完成任务"}：${escAttr(task.title)}" aria-pressed="${done}" ${taskCompletionAttributes(task, source)}><span class="task-check-ring">${shellIcon("check")}</span></button>`;
}

function renderShellTaskRow(task, displayOrder, section = "", at) {
  const selected = task.id === (state.lightFloatId || state.activeTaskId);
  const done = task.status === "done";
  const note = shellTaskIsNote(task);
  const inbox = section === "quick";
  const batch = shellBulk.active && !inbox;
  const picked = batch && shellBulk.ids.has(task.id);
  const quickAction = batch ? "" : shellTodayRowAction(task, section, at);
  const title = (inbox ? shellQuickText(task) : task.title) || (inbox ? "未命名速记" : "未命名任务");
  const captured = inbox && safeDate(task.createdAt);
  const time = captured ? `<time datetime="${captured.toISOString()}">${shellTimeLabel(captured)}</time>` : "";
  return `
    <li class="task-item ${batch ? `bulk-row ${picked ? "bulk-selected " : ""}` : ""}${inbox ? "qrow " : ""}${selected ? "selected" : ""} ${done ? "done" : ""} ${note ? "is-note" : ""}${section === "overdue" ? " is-today-overdue" : ""}${quickAction ? " has-row-qact" : ""}" data-task-row="${escAttr(task.id)}" data-task-id="${escAttr(task.id)}" data-context="task" ${batch ? `data-bulk-id="${escAttr(task.id)}"` : `draggable="true" data-task-drag-target="${escAttr(task.id)}"`}>
      ${batch ? `<button type="button" class="bulk-check" role="checkbox" aria-checked="${picked}" aria-label="选择：${escAttr(title)}" data-bulk-id="${escAttr(task.id)}"><span class="bulk-check-box">${shellIcon("check")}</span></button>` : inbox ? "" : `<span class="task-sequence-action">
        <span class="task-sequence" aria-hidden="true">${note ? shellIcon("note") : String(displayOrder).padStart(2, "0")}</span>
        ${taskCompletionButton(task, "list")}
      </span>`}
      <button class="task-select" type="button" data-task-id="${escAttr(task.id)}" aria-pressed="${selected}" title="${escAttr(task.title)}">
        <span class="task-select-main"><span class="task-item-title">${esc(title)}</span>${time}${shellTaskRowSignals(task)}</span>${shellTaskRowMeta(task)}
      </button>
      ${batch || inbox ? "" : dayFollowButton(task) + workNextButton(task)}
      ${inbox ? `<span class="acts">
        <button type="button" data-action="quick-merge" data-task-id="${escAttr(task.id)}" title="归入已有任务">归入</button>
        <button type="button" data-action="quick-convert" data-task-id="${escAttr(task.id)}">转任务</button>
        <button type="button" data-action="quick-delete" data-task-id="${escAttr(task.id)}" aria-label="删除速记" title="删除速记">${shellIcon("close")}</button>
      </span>` : quickAction}
    </li>`;
}

const SHELL_TASK_LIST_SORTS = {
  deadline: "按截止时间", priority: "按优先级", title: "按标题", recent: "按最近创建",
};
const SHELL_TASK_LIST_STATES = {
  overdue: "已逾期", review: "有待确认", recur: "周期任务", nodue: "无截止日期",
};

function shellListFilterChips() {
  return [
    ["query", state.query.trim() ? `搜索「${state.query.trim()}」` : ""],
    ["priority", state.priorityFilter !== "all" ? `优先级 ${priorityFilterLabels[state.priorityFilter]}` : ""],
    ["tag", SHELL_TASK_TAG_LABELS[state.taskListTag]],
    ["state", SHELL_TASK_LIST_STATES[state.taskListState]],
    ["sort", state.taskListSort !== "deadline" ? `排序：${SHELL_TASK_LIST_SORTS[state.taskListSort] || "手动顺序"}` : ""],
    ["source", state.captureSourceFilter !== "all" && captureSourceFilterLabels[state.captureSourceFilter]],
    ["scope", ["blocked", "later"].includes(state.taskFilter) && taskFilterLabels[state.taskFilter]],
    ["deadline", state.taskDeadlineFilter !== "all" && taskDeadlineFilterLabels[state.taskDeadlineFilter]],
  ].filter(([, label]) => label);
}

function shellActiveFilterLabels() {
  return shellListFilterChips().filter(([key]) => key !== "sort").map(([, label]) => label);
}

function renderShellFilterChips(chips) {
  if (!chips.length) return "";
  return `<div class="chips">${chips.map(([key, label]) => `<span class="chip${key === "sort" ? " sort-chip" : ""}"><span>${esc(label)}</span><button type="button" data-action="clear-list-chip" data-value="${key}" aria-label="清除${escAttr(label)}">${shellIcon("close")}</button></span>`).join("")}
    ${chips.length > 1 ? '<button type="button" class="chip-clear" data-action="clear-list-filters">清除</button>' : ""}</div>`;
}

function shellTodaySections(list, todayKey) {
  const sections = { overdue: [], dueToday: [], follow: [], planned: [], done: [] };
  for (const task of list) {
    const section = task.status === "done" ? "done" : todayDeadlineSection(task, todayKey) || (LoopTaskClosure.followDue(task, todayKey) ? "follow" : "planned");
    sections[section].push(task);
  }
  return dayFocusSections(sections, todayKey);
}

function renderShellTodayRows({ overdue, dueToday, follow, planned, done, focus, folded }, filtered, at) {
  let displayOrder = 0;
  const renderRows = (tasks, label, section) => `<ol class="task-rows" aria-label="${label}">${tasks.map((task) => renderShellTaskRow(task, ++displayOrder, section, at)).join("")}</ol>`;
  const renderSection = (tasks, label, section, extra = "") => tasks.length ? `
    <section class="today-list-section">
      <div class="list-section-head${extra ? " is-warn" : ""}"><span>${label}</span>${shellBulk.active ? "" : extra}</div>
      ${renderRows(tasks, label, section)}
    </section>` : "";
  const cleared = done.length && !overdue.length && !dueToday.length && !follow.length && !focus.length && !planned.length
    && !filtered && state.todayFilter === "all";
  const deferAll = '<button class="list-section-act" type="button" data-action="defer-all-overdue" title="将所有逾期任务顺延到今天">全部顺延</button>';
  return renderDayFocus(focus, folded, renderRows) + renderSection(overdue, "已逾期", "overdue", deferAll)
    + renderSection(follow, "待跟进", "follow")
    + renderSection(dueToday, "今日到期", "dueToday")
    + renderSection(planned, "今日安排", "planned")
    + (cleared ? `<div class="today-clear">${shellIcon("check")}<span>今日待办已全部完成</span></div>` : "")
    + (done.length ? `<section class="today-list-section">
        <button class="list-section-head is-done-toggle${state.todayDoneOpen ? "" : " is-folded"}" type="button" data-action="toggle-today-done" aria-expanded="${state.todayDoneOpen}">
          <span>今天完成</span><span class="n">${done.length}</span>${shellIcon("down")}
        </button>
        ${state.todayDoneOpen ? renderRows(done, "今天完成", "done") : ""}
      </section>` : "");
}

function renderShellTaskRows(list, todaySections, at) {
  if (!todaySections && shellBulk.active && list.length) return renderShellBulkRows(list);
  const filtered = shellActiveFilterLabels().length > 0 || Boolean(state.taskDateFilter);
  if (todaySections && list.length) return renderShellTodayRows(todaySections, filtered, at);
  if (!list.length) {
    const today = Boolean(todaySections);
    if (!today && !filtered) {
      if (state.activeGroupId !== ALL_TASKS_GROUP_ID && !tasksInActiveGroup().length) {
        return '<div class="repository-empty"><p role="status">暂无任务</p></div>';
      }
      if (!state.tasks.length) return "";
    }
    const create = label => `<button class="button" type="button" data-action="add-task">${shellIcon("plus")}新建${label}</button>`;
    if (today && !filtered && state.todayFilter !== "done") {
      return `<div class="repository-empty today-empty"><p role="status">今天还没有安排任务</p>
        <div class="repository-empty-actions">${create("任务")}<button class="text-button" type="button" data-action="select-nav-group" data-group-id="${ALL_TASKS_GROUP_ID}">去任务挑选</button></div>
      </div>`;
    }
    const noun = state.captureSourceFilter === "quick" ? "速记" : "任务";
    const message = filtered ? `没有匹配的${noun}` : today
      ? (state.todayFilter === "done" ? "今天暂无完成任务" : "暂无待办")
      : state.taskFilter === "done" ? `暂无已完成${noun}` : `这里还没有${noun}`;
    const recovery = typeof recovery26Open === "function" && state.recentlyDeleted?.length && !today && !filtered
      ? '<button class="text-button" type="button" data-recovery26="open">最近删除</button>'
      : "";
    return `<div class="repository-empty"><p role="status">${message}</p>
      <div class="repository-empty-actions">${filtered ? '<button class="text-button" type="button" data-action="clear-list-filters">清除筛选</button>'
        : create(noun) + recovery}</div>
    </div>`;
  }
  return `<ol class="task-rows" aria-label="任务列表">${list.map((task, index) => renderShellTaskRow(task, index + 1)).join("")}</ol>`;
}

function renderShellTodayStrip() {
  return "";
}

function renderShellListFilter(todaySections, count) {
  if (todaySections) return "";
  const options = shellRoute() === "today" ? [] : [["active", "进行中"], ["all", "全部"], ["done", "已完成"]];
  return `<div class="list-filter">${options.map(([value, text]) => `<button class="filter-tab ${state.taskFilter === value ? "active" : ""}" type="button" data-setting-button="task-filter" data-value="${value}" aria-pressed="${state.taskFilter === value}">${text}</button>`).join("")}
    ${shellQuickInboxButton(count)}
  </div>`;
}

function shellQuickInboxButton(count) {
  return `<button class="icon-button quick-inbox-button" type="button" data-action="toggle-quick-inbox" aria-label="速记 ${count}" title="${state.quickInboxOpen ? "关闭速记" : "打开速记"}" aria-pressed="${state.quickInboxOpen}">${shellIcon("bolt")}<span>速记</span><span class="mono">${count}</span></button>`;
}

function renderShellQuickInbox() {
  if (!shellShowsQuickInbox() || shellBulk.active) return "";
  const quick = shellOpenQuickTasks();
  return quick.length ? `${quick.length > 1 ? '<div class="quick-inbox-actions"><button type="button" class="text-button" data-action="quick-batch-convert">批量转为任务</button></div>' : ""}<ol class="task-rows inbox today-quick-inbox" aria-label="速记">${quick.map((task) => renderShellTaskRow(task, 0, "quick")).join("")}</ol>` : "";
}

function shellQuickText(task) {
  return task.notes || [task.title, task.description].filter(Boolean).join("\n");
}

function renderShellScopeChip() {
  const date = state.taskDateFilter;
  if (!date) return "";
  const parsed = safeDate(date);
  return `<div class="scope-chip">${shellIcon("calendar")}${parsed ? `${parsed.getMonth() + 1} 月 ${parsed.getDate()} 日` : esc(date)} 截止<button class="icon-button" type="button" data-action="clear-list-date-filter" aria-label="清除截止日期筛选">${shellIcon("close")}</button></div>`;
}

function renderShellTaskList(list) {
  if (desktopReminderScope) return desktopReminderScopeList();
  const note = state.captureSourceFilter === "quick";
  const at = loopNow();
  const todaySections = shellRoute() === "today" ? shellTodaySections(list, localDateKey(at)) : null;
  const quickCount = state.tasks.filter(task => shellTaskIsNote(task) && task.status !== "done").length;
  const chips = shellListFilterChips();
  const searching = Boolean(state.searchOpen || state.query.trim());
  return `
    <aside id="task-list-panel" class="task-list-pane ${shellRoute() === "today" ? "today-clean " : ""}" aria-label="任务列表">
      <span class="list-resizer" data-action="resize-list-column" role="separator" tabindex="0" aria-orientation="vertical" aria-label="调整任务列表宽度" aria-valuemin="230" aria-valuemax="460" aria-valuenow="${normalizeSidebarWidth(state.sidebarWidth)}" title="拖动调整任务列表宽度"></span>
      <div class="list-heading ${searching ? "is-searching" : ""}">
        ${renderShellSidebarToggle(false)}
        ${renderShellTaskListToggle(true)}
        <div class="list-heading-label">
          <h2 title="${escAttr(shellListTitle())}"><span class="list-title">${esc(shellListTitle())}</span></h2>
        </div>
        <div class="list-search" role="search">
          ${shellIcon("search")}
          <input id="search" type="search" placeholder="搜索" aria-label="搜索${escAttr(shellListTitle())}中的任务、节点、速记" aria-controls="task-results" autocomplete="off" value="${escAttr(state.query)}" />
          <span class="list-search-end">
            <button class="search-clear" type="button" data-action="clear-search" aria-label="关闭搜索" title="关闭搜索">${shellIcon("close")}</button>
          </span>
        </div>
        <div class="heading-list-actions">
          ${shellRoute() === "today" ? `<button class="icon-button day-star" type="button" data-action="day-focus" aria-label="调整今日重点" title="今日重点">☆</button><button type="button" class="day-wrap" data-action="day-wrap" title="今日收尾">收尾</button><button class="icon-button" type="button" data-action="toggle-review" aria-label="回顾" title="查看回顾">${shellIcon("history")}</button>` : ""}
          <button class="icon-button scope-filter ${chips.length ? "fdot on" : ""}" type="button" data-action="open-combined-filter" aria-label="筛选记录" aria-haspopup="menu" title="${chips.length ? escAttr(`筛选记录：${chips.map(([, label]) => label).join(" · ")}`) : "筛选记录"}">${shellIcon("filter")}</button>
          <button class="icon-button" type="button" data-action="add-task" aria-label="新建${note ? "速记" : "任务"}" title="新建${note ? "速记" : "任务"}">${shellIcon("plus")}</button>
        </div>
      </div>
      ${renderShellListFilter(todaySections, quickCount)}
      ${renderShellFilterChips(chips)}
      ${renderShellScopeChip()}
      <div id="task-results" class="tasks-scroll" data-context="task-list">${renderShellQuickInbox()}${renderShellTaskRows(list, shellShowsTodayList() ? todaySections : null, at)}</div>
      ${shellBulk.active
        ? `<footer class="list-foot bulk-dock batch" aria-label="批量操作">${shellBulkFooter()}</footer>`
        : `<footer class="list-foot">${todaySections && quickCount && !state.query.trim() && state.captureSourceFilter !== "quick" ? shellQuickInboxButton(quickCount) : ""}${shellBulkFooter()}</footer>`}
    </aside>`;
}

/** Bind each retained search node once. IME drafts are applied on commit. */
function shellBindRepository() {
  const heading = document.querySelector(".task-list-pane .list-heading");
  const input = document.querySelector(".list-search #search");
  if (input && input.dataset.repositoryBound !== "1") {
    input.dataset.repositoryBound = "1";
    let composing = false;
    const closeIfEmpty = () => {
      if (!input.value.trim()) {
        state.searchOpen = false;
        heading?.classList.remove("is-searching");
      }
    };
    const update = () => {
      if (state.query === input.value) return;
      state.query = input.value;
      state.searchOpen = true;
      state.searchCursor = input.selectionStart ?? input.value.length;
      state.focusSearch = true;
      render();
    };
    input.addEventListener("focus", () => {
      state.searchOpen = true;
      heading?.classList.add("is-searching");
    });
    input.addEventListener("blur", () => {
      setTimeout(() => {
        if (document.activeElement !== input && !input.value.trim()) closeIfEmpty();
      }, 120);
    });
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => { composing = false; update(); });
    input.addEventListener("input", (event) => { if (!composing && !event.isComposing) update(); });
    input.addEventListener("search", () => { if (!composing) update(); });
    input.addEventListener("keydown", (event) => {
      if (composing || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeGlobalSearch({ restoreFocus: true });
      } else if (["ArrowDown", "Enter"].includes(event.key)) {
        event.preventDefault();
        document.querySelector(".task-rows .task-select")?.focus();
      }
    });
  }
  if (typeof document.addEventListener !== "function" || window.__loopRepositoryKeysBound) return;
  window.__loopRepositoryKeysBound = true;
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || shellOverlayIsOpen()) return;
    const row = event.target.closest?.(".task-rows .task-select");
    if (!row || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const rows = [...document.querySelectorAll(".task-rows .task-select")];
    const index = rows.indexOf(row);
    const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
      : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
    event.preventDefault();
    rows[next]?.focus({ preventScroll: true });
    rows[next]?.scrollIntoView({ block: "nearest" });
  });
}

// Workspace save status follows acknowledged writes and the active note's file state.
const SAVE_STATUS_LABELS = {
  saved: ["已保存到本机", "本机数据已同步保存"],
  saving: ["正在保存到本机…", "正在写入本机工作区…"],
  error: ["本机保存失败", "最近一次保存未能完成"],
  conflict: ["检测到笔记外部修改", "检测到外部文件修改冲突"],
  pending: ["等待保存到本机", "等待保存"],
  protected: ["只读保护 · 未写入", "工作区处于只读保护"],
  transferring: ["数据处理中…", "正在处理工作区数据"],
};
const SAVE_STATUS_CLOCK = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
let saveStatusAction = "";
let saveStatusActionError = "";

function workspaceSaveStatus() {
  const session = state.knowledgeWorkspace;
  const activeId = session?.taskId === state.activeTaskId ? session.activeId : session?.lastByTask?.[state.activeTaskId];
  const note = typeof resourceWorkbenchVisible === "function" && resourceWorkbenchVisible()
    ? resourceWorkbenchNote() : activeId ? knowledgeFindDocument(activeId) : null;
  const metadata = note?.knowledgeNote;
  const receipt = metadata && !metadata.isDeleted && typeof knowledgeReceiptState === "function" ? knowledgeReceiptState(note) : null;
  const issue = metadata && state.knowledgeFileIssues?.[metadata.noteId];
  const knowledgeError = receipt?.state === "failed"
    ? knowledgeSaveStatus(note)?.error || issue?.message || "" : "";
  const recoveryError = knowledgeRecoveryWriteErrors.values().next().value;
  const acknowledged = Boolean(localSavedAt || localSaveOutcome === "saved");
  let kind = acknowledged ? "saved" : "pending";
  if (dataProtectionMessage) kind = "protected";
  else if (dataTransferInProgress) kind = "transferring";
  else if (receipt && metadata.documentState === "EXTERNAL_CHANGED") kind = "conflict";
  else if (localSaveOutcome === "failed" || recoveryError || receipt?.state === "failed" || receipt?.state === "conflict") kind = "error";
  else if (saveInFlight || receipt?.state === "saving" || knowledgeRecoveryInFlight.size) kind = "saving";
  else if (pendingPayload || nodeNoteDrafts.size || knowledgeRecoveryTimers.size || receipt?.state === "pending"
    || (note && typeof knowledgeAutosaveTimers !== "undefined" && knowledgeAutosaveTimers.has(note.id))) kind = "pending";
  const time = kind === "saved" && localSavedAt ? SAVE_STATUS_CLOCK.format(localSavedAt) : "";
  let labels = SAVE_STATUS_LABELS[kind];
  if (kind === "pending" && receipt?.state === "pending") labels = [receipt.text, receipt.text];
  else if (kind === "pending" && !pendingPayload && !nodeNoteDrafts.size && !acknowledged) labels = ["本地工作区", "本地工作区"];
  return { kind, note, time, labels, knowledgeError, recoveryError, fileUnavailable: receipt?.state === "conflict" && kind === "error" };
}

function saveStatusButton(label, action, classes, disabled) {
  return `<button class="${classes}" type="button" data-sb="${action}" ${disabled ? "disabled" : ""}>${label}</button>`;
}

function renderSaveStatusActions({ kind, note, fileUnavailable, recoveryError }, classes, primary, inPopover = false) {
  const blocked = Boolean(saveStatusAction || dataTransferInProgress);
  if (kind === "error") {
    const retryDisabled = blocked || (fileUnavailable && !recoveryError && localSaveOutcome !== "failed");
    return saveStatusButton(inPopover ? "立即重试保存" : "重试保存", "retry", primary, retryDisabled)
      + saveStatusButton("导出备份…", "backup", classes, blocked || dataBackupOperation.busy || !desktopDataBackup);
  }
  if (kind === "conflict") {
    return saveStatusButton("保留本机版本", "keep-local", primary, blocked || !knowledgeExternalSnapshots.get(note.knowledgeNote.noteId)?.lastSavedHash)
      + saveStatusButton("载入磁盘版本", "load-disk", classes, blocked);
  }
  return kind === "protected" && !inPopover ? saveStatusButton("数据与备份", "data-set", primary, false) : "";
}

function renderWorkspaceSaveAlert(status) {
  const { kind, labels, fileUnavailable } = status;
  if (!["error", "conflict", "protected"].includes(kind)) return "";
  const message = kind === "protected" ? dataProtectionMessage
    : kind === "conflict" ? "请选择要保留的版本。"
    : fileUnavailable ? "请检查笔记文件位置或权限。" : "请重试保存或导出备份。";
  return `<div class="workspace-save-alert" data-kind="${kind}">
    <span class="workspace-save-alert-message" role="alert">${shellIcon("alert")}<span><strong>${esc(labels[0])}</strong> · ${esc(message)}</span></span>
    <div class="workspace-save-alert-actions">${renderSaveStatusActions(status, "sb-act", "sb-act primary")}</div>
  </div>`;
}

function updateWorkspaceSaveStatus() {
  const anchor = document.querySelector(".nav-bottom .sb-btn");
  const alert = document.querySelector("[data-workspace-save-alert]");
  if (!anchor && !alert) return;
  const status = workspaceSaveStatus();
  const { kind, time, labels: [label] } = status;
  const pop = shellOverlay()?.querySelector(".sb-pop");
  if (alert) {
    const markup = renderWorkspaceSaveAlert(status);
    if (alert.saveStatusMarkup !== markup) {
      alert.innerHTML = markup;
      alert.saveStatusMarkup = markup;
    }
  }
  if (!anchor) return;
  anchor.className = `sb-btn ${kind}`;
  const title = [label, time, "查看快照与备份"].filter(Boolean).join(" · ");
  if (anchor.title !== title) {
    anchor.title = title;
    anchor.setAttribute("aria-label", title);
  }
  anchor.setAttribute("aria-expanded", String(Boolean(pop)));
  if (pop && (state.navCollapsed || !anchor.getClientRects().length)) shellCloseOverlay({ restoreFocus: false });
  else if (pop) drawSaveStatusPopover(pop, status, anchor);
}

function drawSaveStatusPopover(pop, status, anchor) {
  const { kind, note, time, labels, knowledgeError, recoveryError, fileUnavailable } = status;
  const metadata = note?.knowledgeNote;
  const fileName = metadata?.filePath?.split(/[\\\\/]/).at(-1);
  const writeError = localSaveError.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "");
  const explanations = {
    saved: "任务、处理流、简报与当前知识笔记已保存在本机目录。",
    saving: "正在将刚刚的修改安全落盘至本机存储目录…",
    error: [writeError, knowledgeError, recoveryError?.message, fileUnavailable ? `「${fileName}」无法写入，请在笔记中检查文件位置或权限。` : "", "退出应用前请先重试保存或导出备份。"].filter(Boolean).join(" "),
    conflict: `「${fileName || note?.title || "当前笔记"}」在外部编辑器被修改。你可以保留当前 Loop 版本覆盖，或重新载入磁盘版本。`,
    pending: labels[0],
    protected: dataProtectionMessage,
    transferring: "正在处理备份或恢复，请等待操作完成。",
  };
  const latest = safeDate(dataBackupOverview?.automatic?.latestAt);
  const snapshotTime = latest
    ? `${latest.toDateString() === new Date().toDateString() ? "今天" : `${latest.getMonth() + 1} 月 ${latest.getDate()} 日`} ${SAVE_STATUS_CLOCK.format(latest)}`
    : "暂无";
  const overview = dataBackupOverview
    ? `${snapshotTime} · ${dataBackupOverview.snapshots?.length || 0} 份`
    : dataBackupOverviewPending ? "正在读取…" : "暂时无法读取";
  const blocked = Boolean(saveStatusAction || dataTransferInProgress);
  const backupDisabled = blocked || dataBackupOperation.busy || !desktopDataBackup || Boolean(dataProtectionMessage);
  const controls = renderSaveStatusActions(status, "sb-pop-button", "sb-pop-button primary", true);
  const markup = `<div class="sb-pop-h"><span class="sb-pop-dot ${kind}"></span><b id="sb-pop-title">${esc(labels[1])}</b><span class="sb-time">${esc(time)}</span></div>
    <p class="sb-pop-desc">${esc(explanations[kind])}</p>
    <div class="sb-pop-meta"><span>最近自动快照</span><span class="mono">${esc(overview)}</span></div>
    ${controls ? `<div class="sb-pop-options">${controls}</div>` : ""}
    ${saveStatusActionError ? `<p class="sb-pop-error" role="alert">${esc(saveStatusActionError)}</p>` : ""}
    <div class="sb-pop-acts">
      ${saveStatusButton(shellIcon("clock") + "<span>立即创建保护快照</span>", "snap", "mi", backupDisabled || !desktopDataBackup?.createSnapshot)}
      ${saveStatusButton(shellIcon("lock") + "<span>导出加密备份…</span>", "backup", "mi", backupDisabled)}
      ${saveStatusButton(shellIcon("settings") + "<span>打开数据与备份设置</span>", "data-set", "mi", Boolean(saveStatusAction))}
    </div>`;
  if (pop.saveStatusMarkup !== markup) {
    const focus = pop.contains(document.activeElement) ? document.activeElement : null;
    const focusAction = focus?.dataset.sb ? [...pop.querySelectorAll("[data-sb]")].indexOf(focus) : -1;
    pop.innerHTML = markup;
    pop.saveStatusMarkup = markup;
    if (focus) {
      const buttons = [...pop.querySelectorAll("[data-sb]")];
      const replacement = buttons[focusAction];
      if (replacement && replacement.dataset.sb === focus.dataset.sb && !replacement.disabled) replacement.focus({ preventScroll: true });
      else pop.focus({ preventScroll: true });
    }
  }
  if (!CSS.supports("left: anchor(--save-status-trigger left)")) {
    const rect = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(12, Math.min(window.innerWidth - pop.offsetWidth - 12, rect.left))}px`;
    pop.style.bottom = Math.max(12, window.innerHeight - rect.top + 8) + "px";
  }
}

function openSaveStatusPopover() {
  if (shellOverlay()?.querySelector(".sb-pop")) {
    shellCloseOverlay();
    return;
  }
  if (shellOverlayDismissBlocked()) return;
  shellCloseOverlay({ restoreFocus: false });
  saveStatusActionError = "";
  const pop = document.createElement("div");
  pop.className = "sb-pop";
  pop.tabIndex = -1;
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-labelledby", "sb-pop-title");
  pop.dataset.lightDismiss = "";
  pop.dataset.returnFocus = ".nav-bottom .sb-btn";
  pop.addEventListener("click", event => {
    event.stopPropagation();
    const button = event.target.closest("[data-sb]");
    if (button && !button.disabled) void runSaveStatusAction(button.dataset.sb, pop);
  });
  shellOverlay().append(pop);
  updateWorkspaceSaveStatus();
  pop.focus({ preventScroll: true });
  void refreshDataBackupOverview(true);
}

async function runSaveStatusAction(action, pop = null) {
  if (saveStatusAction) return;
  const { note, kind, knowledgeError } = workspaceSaveStatus();
  if (action === "backup" || action === "data-set") {
    shellCloseOverlay({ restoreFocus: false });
    if (action === "backup") shellOpenEncryptedBackup(pop ? ".nav-bottom .sb-btn" : '[data-workspace-save-alert] [data-sb="backup"]');
    else {
      state.settingsOpen = true;
      state.calendarOpen = state.reviewOpen = state.trashOpen = state.feedbackOpen = false;
      state.globalListReturn = null;
      activeSettingsPage = "data";
      settingsMotion = "page";
      render();
    }
    return;
  }

  saveStatusAction = action;
  saveStatusActionError = "";
  const feedbackBefore = workspaceFeedback;
  updateWorkspaceSaveStatus();
  try {
    if (action === "retry") {
      if (!await flushSave()) throw new Error("本机保存仍未完成，请检查工作区和磁盘后重试。");
      await flushPendingKnowledgeRecoveries({ strict: true });
      if (note && knowledgeError) {
        const result = note.knowledgeNote.filePath
          ? await saveKnowledgeTask(note.id) : await knowledgeAutoSave(note.id);
        if (!result?.success) throw new Error(result?.message || "笔记保存仍未完成。");
      }
      if (workspaceFeedback === feedbackBefore && feedbackBefore?.source === "error") clearWorkspaceFeedback();
      shellToast("本机保存已恢复正常");
    } else if (action === "snap") {
      await flushAllDataForTransfer();
      const result = await desktopDataBackup.createSnapshot();
      if (!result.success) throw new Error(result.message);
      await dataBackupOverviewPending;
      await refreshDataBackupOverview(true);
      shellToast("已创建一份本机保护快照");
    } else if (kind === "conflict") {
      const hash = knowledgeExternalSnapshots.get(note.knowledgeNote.noteId)?.lastSavedHash;
      if (action === "keep-local" && (!hash || !await confirmDestructiveAction("用当前 Loop 笔记覆盖磁盘上的外部修改？", "overwrite-knowledge"))) return;
      const result = action === "keep-local" ? await saveKnowledgeTask(note.id, { confirmedExternalHash: hash }) : await reloadKnowledgeTask(note.id);
      if (result?.canceled) return;
      if (!result?.success) throw new Error(result?.message || "冲突处理未完成，请重试。");
      if (pop?.isConnected) shellCloseOverlay();
      render();
      shellToast(action === "keep-local" ? "已保留 Loop 当前版本" : "已载入磁盘版本");
    }
  } catch (error) {
    if (pop?.isConnected) saveStatusActionError = error.message;
    else showWorkspaceError(error.message);
  } finally {
    saveStatusAction = "";
    updateWorkspaceSaveStatus();
  }
}

document.addEventListener("click", event => {
  const button = event.target.closest?.(".nav-bottom .sb-btn, [data-workspace-save-alert] [data-sb]");
  if (!button || button.disabled) return;
  if (button.dataset.sb) void runSaveStatusAction(button.dataset.sb);
  else openSaveStatusPopover();
});
window.addEventListener("resize", () => {
  if (document.querySelector(".sb-pop")) updateWorkspaceSaveStatus();
});
