// ============================================================
// Loop -- settings pages
//
// Prototype v2 presentation over the desktop preference and IPC contracts.

const SHELL_SETTINGS_CATEGORIES = [
  ["tasks", "通用与任务", "settings"],
  ["appearance", "外观", "settingsSun"],
  ["data", "数据与备份", "lock"],
  ["updates", "软件更新", "settingsRefresh"],
  ["help", "帮助与反馈", "bug"],
];

const desktopRecentlyDeletedRetention = window.personalTaskTrack?.recentlyDeletedRetention;
const SHELL_RETENTION_CHOICES = { 0: "永久保留", 7: "7 天", 30: "30 天", 90: "90 天" };
let recentlyDeletedRetentionDays = null;
let recentlyDeletedRetentionBusy = false;
let recentlyDeletedRetentionMessage = "";
let loginStartupStatus = null;
let loginStartupBusy = false;
let noteDirectoryBusy = false;

// Native disabled switches lose focus. Restore only the initiating control,
// never a new page or a different control the user moved to while waiting.
function settingsPendingFocus(control) {
  const focused = control && control === document.activeElement;
  return () => {
    if (focused && control.isConnected && document.activeElement === document.body && !shellOverlayIsOpen()) {
      control.focus({ preventScroll: true });
    }
  };
}

function syncSettingsSwitch(control, checked, disabled) {
  if (!control) return;
  control.setAttribute("aria-checked", String(checked === true));
  control.disabled = disabled;
  control.closest(".srow")?.classList.toggle("is-disabled", disabled);
}

async function refreshLoginStartup(enabled) {
  if (loginStartupBusy || !window.personalTaskTrack?.loginStartup) return;
  const selector = '[data-action="toggle-login-startup"]';
  const restore = settingsPendingFocus(document.querySelector(selector));
  loginStartupBusy = true;
  syncSettingsSwitch(document.querySelector(selector), loginStartupStatus?.enabled, true);
  try {
    loginStartupStatus = await window.personalTaskTrack.loginStartup(enabled);
  } catch {
    showWorkspaceError("无法更新开机启动设置");
  } finally {
    loginStartupBusy = false;
    const control = document.querySelector(selector);
    syncSettingsSwitch(control, loginStartupStatus?.enabled, !loginStartupStatus?.supported);
    if (control && loginStartupStatus?.supported === false) control.closest(".srow").querySelector(".l span").textContent = "当前运行环境不可用";
    restore();
  }
}

function syncRecentlyDeletedRetentionControls() {
  const choice = document.querySelector('.set-choice[data-key="recently-deleted-retention"]');
  if (!choice) return;
  const label = SHELL_RETENTION_CHOICES[recentlyDeletedRetentionDays] ?? "—";
  choice.querySelector("span").textContent = label;
  choice.setAttribute("aria-label", `最近删除保留期：${label}`);
  choice.disabled = recentlyDeletedRetentionDays === null || recentlyDeletedRetentionBusy;
  const clean = document.querySelector("[data-retention-clean]");
  clean.disabled = choice.disabled || recentlyDeletedRetentionDays === 0;
  choice.closest(".srow").classList.toggle("is-disabled", choice.disabled);
  clean.closest(".srow").classList.toggle("is-disabled", clean.disabled);
  const status = document.querySelector("[data-retention-status]");
  status.textContent = recentlyDeletedRetentionMessage;
  status.hidden = !recentlyDeletedRetentionMessage;
  status.classList.toggle("ok", /^(已|当前没有)/.test(recentlyDeletedRetentionMessage));
  status.classList.toggle("err", /未能|未完成|无法|暂未/.test(recentlyDeletedRetentionMessage));
  const count = document.querySelector("[data-retention-count]");
  if (count) count.textContent = `${state.recentlyDeleted.length} 项可恢复`;
}

function applyRecentlyDeletedCleanup(removedIds) {
  if (!removedIds.length) return;
  const ids = new Set(removedIds);
  const keep = entry => !ids.has(entry.id);
  state.recentlyDeleted = state.recentlyDeleted.filter(keep);
  if (pendingPayload) pendingPayload.recentlyDeleted = pendingPayload.recentlyDeleted.filter(keep);
  for (const id of ids) recovery26Picked.delete(id);
  if (state.trashOpen) render();
}

async function runRecentlyDeletedRetention(action, days) {
  if (!desktopRecentlyDeletedRetention || recentlyDeletedRetentionBusy || dataProtectionMessage ||
      dataTransferInProgress || taskShareCommitBusy || Recovery26Persisting || recovery26Busy) return false;
  if (action === "set" && days === recentlyDeletedRetentionDays) return true;
  if (action === "automatic" && shellOverlayIsOpen()) return false;
  const restore = settingsPendingFocus(document.querySelector(action === "set" ? '[data-key="recently-deleted-retention"]' : "[data-retention-clean]"));
  recentlyDeletedRetentionBusy = true;
  if (action !== "automatic") recentlyDeletedRetentionMessage = action === "set" ? "正在检查保留期…" : "正在检查过期归档…";
  syncRecentlyDeletedRetentionControls();
  try {
    if (action !== "set") await flushPendingKnowledgeRecoveries({ strict: true });
    if (!await flushSave()) throw new Error("Task data save failed");
    const result = action === "set" ? await desktopRecentlyDeletedRetention.setDays(days)
      : await desktopRecentlyDeletedRetention[action]();
    if (result.canceled) {
      recentlyDeletedRetentionMessage = "";
      return true;
    }
    recentlyDeletedRetentionDays = result.days;
    if (action === "set") {
      recentlyDeletedRetentionMessage = result.days ? `已设置保留 ${result.days} 天。` : "已关闭自动清理。";
      if (state.trashOpen) render();
      return true;
    }
    applyRecentlyDeletedCleanup(result.removedIds);
    if (result.changed) recentlyDeletedRetentionMessage = "过期范围已变化，请重新预览。";
    else if (result.removedIds.length || result.assetBytes) {
      recentlyDeletedRetentionMessage = `已清理 ${result.removedIds.length} 项过期归档，减少本机用量 ${formatBackupBytes(result.recordBytes + result.assetBytes)}。`;
    } else if (action === "clean" || !recentlyDeletedRetentionMessage) {
      recentlyDeletedRetentionMessage = "当前没有需要清理的过期归档。";
    }
    if (result.assetError) {
      const archiveResult = result.removedIds.length ? recentlyDeletedRetentionMessage + " " : "";
      recentlyDeletedRetentionMessage = `${archiveResult}部分托管附件暂未清理，可稍后重试。`;
    }
    if (result.removedIds.length || result.assetBytes) refreshDataBackupOverview(true);
    return true;
  } catch (error) {
    console.error("Recently deleted retention failed.", error);
    recentlyDeletedRetentionMessage = action === "set" ? "保留期未能保存，请重试。"
      : "清理未完成，请检查本地保存状态、磁盘空间或权限后重试。";
    return true;
  } finally {
    recentlyDeletedRetentionBusy = false;
    syncRecentlyDeletedRetentionControls();
    restore();
  }
}

async function startRecentlyDeletedRetention() {
  if (!desktopRecentlyDeletedRetention) return;
  try {
    const result = await desktopRecentlyDeletedRetention.status();
    recentlyDeletedRetentionDays = result.days;
  } catch (error) {
    console.error("Unable to read recently deleted retention.", error);
    recentlyDeletedRetentionMessage = "无法读取保留期设置，自动清理已暂停。";
    syncRecentlyDeletedRetentionControls();
    return;
  }
  syncRecentlyDeletedRetentionControls();
  if (state.trashOpen) render();
  const check = async () => {
    const ran = !recentlyDeletedRetentionDays || await runRecentlyDeletedRetention("automatic");
    window.setTimeout(check, ran ? 60 * 60 * 1000 : 30 * 1000);
  };
  window.setTimeout(check, 45 * 1000);
}

document.addEventListener("click", event => {
  if (event.target.closest?.("[data-retention-clean]")) void runRecentlyDeletedRetention("clean");
});

function shellSettingsRow(label, description, control, disabled = false, descriptionAttributes = "") {
  return `<div class="srow${disabled ? " is-disabled" : ""}"><div class="l"><b>${esc(label)}</b>${description ? `<span ${descriptionAttributes}>${esc(description)}</span>` : ""}</div>${control}</div>`;
}

function shellSettingsChoiceControl(key, label, text, disabled = false, attributes = "") {
  return `<button class="set-choice" type="button" data-action="open-settings-choice" data-key="${escAttr(key)}" aria-haspopup="menu" aria-expanded="false" aria-label="${escAttr(`${label}：${text}`)}" ${disabled ? "disabled" : ""} ${attributes}><span>${esc(text)}</span>${shellIcon("settingsDown", "i xs")}</button>`;
}

function shellSettingsChoice(key, description, disabled = false) {
  const choices = shellSettingsChoiceOptions(key);
  const label = SHELL_SETTINGS_CHOICE_LABELS[key];
  const value = shellSettingsChoiceValue(key);
  const text = value === null ? "—" : choices[value] ?? (key === "task-filter" ? taskFilterLabels[value] : undefined) ?? Object.values(choices)[0] ?? "";
  return shellSettingsRow(label, description, shellSettingsChoiceControl(key, label, text, disabled), disabled);
}

const SHELL_SETTINGS_CHOICE_LABELS = {
  "zh-font": "中文字体",
  "en-font": "英文字体",
  "task-filter": "默认任务范围",
  "priority-filter": "默认优先级筛选",
  "new-task-group": "新任务默认分组",
  "new-task-priority": "新任务默认优先级",
  "reminder-lead": "提前提醒时间",
  "knowledge-mode": "笔记默认视图",
  "resource-open-mode": "链接打开方式",
  "recently-deleted-retention": "最近删除保留期",
  "recovery-target": "恢复到分组",
};

function shellSettingsChoiceOptions(key) {
  if (key === "zh-font") return zhFontLabels;
  if (key === "en-font") return enFontLabels;
  if (key === "task-filter") return { active: "进行中", all: "全部任务", done: "已完成" };
  if (key === "priority-filter") return priorityFilterLabels;
  if (key === "new-task-group") return { "": "跟随当前分组", [UNGROUPED_TASKS_GROUP_ID]: "未分组",
    ...Object.fromEntries(sort(state.taskGroups).map(group => [group.id, group.title])) };
  if (key === "new-task-priority") return priorityLabels;
  if (key === "reminder-lead") return { 15: "截止前 15 分钟", 30: "截止前 30 分钟", 60: "截止前 1 小时" };
  if (key === "knowledge-mode") return SHELL_NOTE_MODE_NAMES;
  if (key === "resource-open-mode") return { internal: "Loop 内部页签", external: "系统默认应用 / 浏览器" };
  if (key === "recently-deleted-retention") return SHELL_RETENTION_CHOICES;
  if (key === "recovery-target") return { "": "未分组", ...Object.fromEntries(sort(state.taskGroups).map(group => [group.id, group.title])) };
  return {};
}

function shellSettingsChoiceValue(key) {
  if (key === "zh-font") return state.zhFont;
  if (key === "en-font") return state.enFont;
  if (key === "task-filter") return state.taskFilter;
  if (key === "priority-filter") return state.priorityFilter;
  if (key === "new-task-group") return state.uiPreferences.newTaskGroup;
  if (key === "new-task-priority") return state.newTaskPriority;
  if (key === "reminder-lead") return state.uiPreferences.deadlineReminderLead ?? defaultDeadlineReminderMinutes;
  if (key === "knowledge-mode") return shellKnowledgeMode();
  if (key === "resource-open-mode") return state.knowledgeWorkspace.resourceOpenMode;
  if (key === "recently-deleted-retention") return recentlyDeletedRetentionDays;
  if (key === "recovery-target") return recovery26TargetValue();
  return "";
}

function shellSettingsToggle(label, description, checked, attributes, disabled = false) {
  return shellSettingsRow(label, description, `<button class="switch" type="button" role="switch" aria-label="${escAttr(label)}" aria-checked="${checked === true}" ${attributes} ${disabled ? "disabled" : ""}></button>`, disabled);
}

function shellSettingsAction(label, description, text, attributes, { disabled = false, style = "", icon = "" } = {}) {
  return shellSettingsRow(label, description, `<button class="set-btn ${style}" type="button" ${attributes} ${disabled ? "disabled" : ""}>${icon ? shellIcon(icon, "i sm") : ""}${esc(text)}</button>`, disabled);
}

function shellSettingsHead(title, description) {
  return `<header class="set-head"><h2>${esc(title)}</h2><p class="desc">${esc(description)}</p></header>`;
}

function shellSettingsGroup(id, title, rows) {
  return `<section class="set-group" aria-labelledby="prefs-${id}">
    <header class="set-group-h"><h3 id="prefs-${id}">${esc(title)}</h3></header>
    <div class="set-card">${rows}</div>
  </section>`;
}

function shellSettingsSegments(label, key, options, current) {
  return `<div class="set-seg" role="group" aria-label="${escAttr(label)}">${options.map(([value, text]) =>
    `<button type="button" data-setting-button="${key}" data-value="${value}" aria-pressed="${current === value}">${text}</button>`).join("")}</div>`;
}

const setAdvOpen = {};
const setScroll = new Map();
function shellSettingsAdvancedSection(key, title, body) {
  return `<details class="set-adv" data-adv="${key}" ${setAdvOpen[key] ? "open" : ""}><summary><span>${esc(title)}</span>${shellIcon("settingsDown", "i xs")}</summary><div class="set-adv-body">${body}</div></details>`;
}

function shellSettingsSyncAppearance() {
  const body = document.querySelector(".set-body");
  const top = body?.scrollTop;
  applyDocumentAppearance();
  const selected = {
    theme: state.theme,
    "font-scale": state.fontScale === "largest" ? "large" : state.fontScale,
    "knowledge-width": shellNoteWidth() === "full" ? "wide" : shellNoteWidth(),
  };
  const check = body?.querySelector(".tcard-lbl svg");
  for (const button of document.querySelectorAll("[data-settings-document] [data-setting-button]")) {
    const pressed = selected[button.dataset.settingButton] === button.dataset.value;
    button.setAttribute("aria-pressed", String(pressed));
    if (button.dataset.settingButton === "theme") {
      button.classList.toggle("on", pressed);
      if (pressed && check && !button.contains(check)) button.querySelector(".tcard-lbl").append(check);
    }
  }
  if (body) body.scrollTop = top;
  window.LoopWindow25?.publishChromeColors();
  publishTodayWidgetSnapshot();
}

function shellSettingsAppearance() {
  const themes = [
    ["light", "浅色", ["#F7F7F8", "#FBFBFC", "#FFFFFF"]],
    ["dark", "深色", ["#1D1E21", "#1A1B1E", "#18191C"]],
    ["system", "跟随系统", ["#F7F7F8", "#1D1E21"]],
  ];
  const prefs = state.uiPreferences;
  const scale = [["current", "小"], ["larger", "标准"], ["large", "大"]];
  const width = [["narrow", "窄"], ["default", "标准"], ["wide", "宽"]];
  return `${shellSettingsHead("外观", "默认浅色。深色主题沿用同一套层级、间距与中性焦点体系，仅替换表面与文字色值。")}
  <div class="set-stack">
    ${shellSettingsGroup("theme", "主题", `<div class="theme-cards" role="group" aria-label="主题">${themes.map(([value, title, colors]) => `<button class="tcard ${state.theme === value ? "on" : ""}" type="button" data-setting-button="theme" data-value="${value}" aria-pressed="${state.theme === value}"><span class="pv ${value === "system" ? "sys" : ""}" aria-hidden="true">${colors.map(color => `<i style="background:${color}"></i>`).join("")}</span><span class="tcard-lbl"><span>${title}</span>${state.theme === value ? shellIcon("check", "i xs") : ""}</span></button>`).join("")}</div>`)}
    ${shellSettingsGroup("typography", "字体与字号", `
      ${shellSettingsRow("界面字号", "实时调整整体字号以适配高分屏或远距阅读", shellSettingsSegments("界面字号", "font-scale", scale, state.fontScale === "largest" ? "large" : state.fontScale))}
      ${shellSettingsChoice("zh-font", "自选字体需先在操作系统中安装")}
      ${shellSettingsChoice("en-font", "用于英文、路径行号与数据指标")}
      <div class="font-preview">
        <div class="font-preview-h"><span>实时排版预览</span><span class="mono">0123456789 · 2.2.1</span></div>
        <div class="font-preview-sample">排查 Windows 升级后今日浮窗不再置顶 · Loop Workspace</div>
        <div class="font-preview-serif" data-serif="${prefs.briefSerif}">任务简报：在 ready-to-show 之后重新应用置顶，补充升级测试验证。</div>
      </div>`)}
    ${shellSettingsGroup("reading", "阅读与排版", `
      ${shellSettingsToggle("简报正文使用衬线字体", "背景、进展与结论采用宋体，与界面操控文字区分", prefs.briefSerif, 'data-action="toggle-brief-serif"')}
      ${shellSettingsToggle("知识笔记显示文件名", "在笔记目录和切换器中显示文件名、扩展名与相对目录", prefs.knowledgeShowFilename, 'data-action="toggle-knowledge-show-filename"')}
      ${shellSettingsRow("知识笔记页宽", "控制正文区域的最大阅读行宽", shellSettingsSegments("知识笔记页宽", "knowledge-width", width, (shellNoteWidth() === "full" ? "wide" : shellNoteWidth())))}`)}
    ${shellSettingsAdvancedSection("look", "更多外观与知识笔记编辑选项", `
      ${shellSettingsChoice("knowledge-mode", "打开知识笔记时的默认呈现模式")}
      ${shellSettingsToggle("中英文自动加空格", "在知识笔记与结论编辑时自动规范中英文混排间距", prefs.knowledgeAutoSpacing, 'data-action="toggle-knowledge-auto-spacing"')}
      ${shellSettingsChoice("resource-open-mode", "点击笔记中的文档或外部资源链接时的打开行为")}
      ${window.LoopContinuity28?.settings({ inSettings: true }) || ""}`)}
    <footer class="set-foot-row"><button class="set-btn ghost" type="button" data-action="reset-appearance">恢复默认外观</button></footer>
  </div>`;
}

function shellSettingsSyncWidget() {
  const group = document.querySelector('[aria-labelledby="prefs-today-widget"]');
  if (!group) return;
  const { visible, clickThrough, alwaysOnTop } = todayWidgetWindowState;
  const disabled = !desktopTodayWidget || widgetPreferenceBusy;
  syncSettingsSwitch(group.querySelector('[data-action="toggle-today-widget-visibility"]'), visible, disabled);
  syncSettingsSwitch(group.querySelector('[data-action="toggle-today-widget-click-through"]'), clickThrough, disabled || !visible);
  syncSettingsSwitch(group.querySelector('[data-action="toggle-today-widget-always-on-top"]'), alwaysOnTop, disabled || !visible);
}

function shellSettingsTasks() {
  const widgetUnavailable = !desktopTodayWidget || widgetPreferenceBusy;
  const widgetInactive = widgetUnavailable || !todayWidgetWindowState.visible;
  const remindersAvailable = !desktopReminderUnavailable();
  const remindersDisabled = !remindersAvailable || !state.uiPreferences.deadlineReminders;
  return `${shellSettingsHead("通用与任务", "管理应用启动、任务默认规则、今日浮窗与桌面提醒行为。")}
  <div class="set-stack">
    ${shellSettingsGroup("startup", "启动与提醒", `
      ${shellSettingsToggle("开机时启动 Loop", loginStartupStatus?.supported === false ? "当前运行环境不可用" : "登录系统后自动启动，并恢复上次的工作区窗口", loginStartupStatus?.enabled === true,
        'data-action="toggle-login-startup"', loginStartupBusy || !loginStartupStatus?.supported)}
      ${shellSettingsToggle("桌面截止提醒", remindersAvailable ? "任务接近截止时间时发送系统通知" : desktopReminderCopy().hint,
        state.uiPreferences.deadlineReminders && remindersAvailable, 'data-action="toggle-deadline-reminders"', !remindersAvailable)}
      ${shellSettingsChoice("reminder-lead", "决定截止通知的触发提前量", remindersDisabled)}
      ${desktopReminderSettingsRow()}`)}
    ${shellSettingsGroup("task-lists", "任务列表与新建默认", `
      ${shellSettingsChoice("task-filter", "打开「任务」视图时的初始状态筛选")}
      ${shellSettingsChoice("priority-filter", "打开列表时的默认优先级范围")}
      ${shellSettingsChoice("new-task-group", "新建任务时的默认归属")}
      ${shellSettingsChoice("new-task-priority", "新建任务时的初始优先级")}
      ${shellSettingsAction("节点状态", `内置 3 项状态（未完成 / 待确认 / 已完成），已添加 ${state.nodeStates.length} 个自定义状态`, "管理状态", 'data-action="manage-node-states"')}`)}
    ${shellSettingsGroup("today-widget", "今日浮窗", `
      ${shellSettingsToggle("显示今日浮窗", "常驻桌面余光清单，支持贴边折叠与快速速记", todayWidgetWindowState.visible, 'data-action="toggle-today-widget-visibility"', widgetUnavailable)}
      ${shellSettingsToggle("始终置顶", "浮窗保持在其他普通应用窗口之上", todayWidgetWindowState.alwaysOnTop, 'data-action="toggle-today-widget-always-on-top"', widgetInactive)}
      ${shellSettingsToggle("鼠标穿透", "点击直接穿过浮窗作用于下方窗口", todayWidgetWindowState.clickThrough, 'data-action="toggle-today-widget-click-through"', widgetInactive)}`)}
  </div>`;
}

const managedNoteDirectory = "Loop 托管（新建与写作时仍可随时切换为本机目录）";

function syncNoteDirectory() {
  const path = document.querySelector("[data-global-note-dir]");
  if (!path) return;
  const directory = state.uiPreferences.knowledgeDefaultSaveDir;
  path.textContent = directory || managedNoteDirectory;
  const row = path.closest(".srow");
  row.querySelector('[data-action="choose-global-note-dir"]').disabled = noteDirectoryBusy || !desktopKnowledgeFile?.chooseDirectory;
  const reset = row.querySelector('[data-action="reset-global-note-dir"]');
  reset.disabled = noteDirectoryBusy;
  reset.hidden = !directory;
}

function shellSettingsData() {
  const data = dataBackupOverview;
  const notes = new Set(state.tasks.filter(task => !task.knowledgeNote?.isDeleted && (task.notes?.trim() || task.knowledgeNote?.filePath))
    .map(task => task.knowledgeNote?.noteId || task.id));
  for (const document of state.knowledgeDocuments) {
    if (!document.knowledgeNote?.isDeleted) notes.add(document.knowledgeNote?.noteId || document.id);
  }
  const restoreUnavailable = !desktopDataBackup || dataBackupOperation.busy || dataTransferInProgress || Boolean(dataProtectionMessage);
  const retention = recentlyDeletedRetentionDays;
  return `${shellSettingsHead("数据与备份", "数据默认保存在本机。启用 Notion 同步后，任务、历史和笔记原文也会上传。Loop 不保存备份密码。")}
  <div class="set-stack">
    ${typeof renderNotionSettings === "function" ? renderNotionSettings() : ""}
    ${shellSettingsGroup("reference-web", "参考网页", shellSettingsAction(
      "网页登录数据", "清除参考网页使用的登录状态、站点数据及缓存", "清除网页登录数据",
      'data-resource-action="clear-web"', { disabled: !window.personalTaskTrack?.knowledgeResources?.clearWebData }
    ))}
    ${shellSettingsGroup("data-summary", "数据概况", `
      <div class="data-usage-grid">
        <div class="data-stat"><div class="k">任务总数</div><div class="v">${state.tasks.length}</div><div class="sub">${state.tasks.filter(task => task.status === "active").length} 项进行中</div></div>
        <div class="data-stat"><div class="k">知识笔记</div><div class="v">${notes.size}</div><div class="sub">含托管附件与历史</div></div>
        <div class="data-stat"><div class="k">本机占用</div><div class="v" data-backup-usage>—</div><div class="sub" data-backup-count>正在读取快照</div></div>
      </div>
      ${shellSettingsRow("数据目录", data?.directory || "正在读取数据目录…", `<button class="set-btn" type="button" data-action="reveal-workspace" ${desktopDataBackup?.reveal ? "" : "disabled"}>${desktopPlatform === "darwin" ? "在 Finder 中显示" : "在文件夹中显示"}</button>`, false, "data-backup-directory class=mono")}
      ${shellSettingsRow("知识笔记默认保存位置", state.uiPreferences.knowledgeDefaultSaveDir || managedNoteDirectory, `<span class="set-row-actions">
        <button class="set-btn" type="button" data-action="choose-global-note-dir" ${desktopKnowledgeFile?.chooseDirectory && !noteDirectoryBusy ? "" : "disabled"}>选择文件夹…</button>
        <button class="set-btn ghost" type="button" data-action="reset-global-note-dir" ${state.uiPreferences.knowledgeDefaultSaveDir ? "" : "hidden"} ${noteDirectoryBusy ? "disabled" : ""}>恢复托管</button>
      </span>`, false, "data-global-note-dir class=mono")}`)}
    ${shellSettingsGroup("data-backup", "备份与自动快照", `
      ${shellSettingsAction("加密备份", "导出加密文件，包含任务、处理历史、笔记与附件", "导出备份…", 'data-action="open-encrypted-backup"', { disabled: restoreUnavailable, style: "primary", icon: "download" })}
      ${shellSettingsAction("从备份恢复", "恢复前会自动为当前工作区创建一份保护备份", "选择备份文件…", 'data-action="open-backup-restore"', { disabled: restoreUnavailable, icon: "share" })}
      ${shellSettingsToggle("自动快照", "每日备份，最多保留 3 份，约 512 MiB 轮转", data?.automatic?.enabled,
        'data-action="toggle-auto-snapshots" data-backup-automatic', !data?.automatic || restoreUnavailable)}
      <div class="snaps"><div class="snaps-h"><span>最近已校验快照</span><span class="mono" data-backup-overview>正在读取备份状态…</span></div><div data-verified-snapshots></div></div>
      <p class="set-inline-status" data-backup-status="export" role="status"></p>`)}
    ${window.personalTaskTrack?.taskShare ? shellSettingsGroup("data-import", "任务导入", `
      ${shellSettingsAction("导入分享任务包", "核对内容后导入任务和关联笔记", "导入任务包…", 'data-action="import-task-share"', { icon: "upload" })}
      ${window.personalTaskTrack.taskShare.importDefaultExample ? shellSettingsAction("经典示例任务", "载入完整排障案例", "载入示例任务", 'data-action="import-default-example"', { icon: "note" }) : ""}`) : ""}
    ${shellSettingsGroup("data-deleted", "最近删除与保留策略", `
      ${shellSettingsRow("恢复单项内容", `${state.recentlyDeleted.length} 项可恢复`, '<button class="set-btn" type="button" data-recovery26="open">查看最近删除</button>', false, "data-retention-count")}
      ${shellSettingsChoice("recently-deleted-retention", "从删除时间起计算，仅在本机生效", retention === null || recentlyDeletedRetentionBusy)}
      ${shellSettingsAction("清理过期归档", "扫描并清理超过保留期的归档及其托管附件", "预览并清理…", "data-retention-clean", { disabled: !retention || recentlyDeletedRetentionBusy })}
      <p class="set-inline-status" data-retention-status role="status" hidden></p>`)}
    ${shellSettingsAdvancedSection("data", "更多恢复选项", `
      ${shellSettingsAction("备份目录恢复", "从历史版本或升级前自动备份目录导入", "选择目录…", 'data-backup-action="import-directory"', { disabled: restoreUnavailable })}
      ${shellSettingsAction("最近本机备份", "恢复前会保护当前工作区", "恢复…", 'data-action="restore-latest-snapshot"', { disabled: restoreUnavailable || !data?.snapshots?.length })}
      ${renderUpgradeVerification()}
      <p class="set-inline-status" data-backup-status="restore" role="status"></p>`)}
  </div>`;
}

function shellOpenEncryptedBackup(returnFocus = '[data-action="open-encrypted-backup"]') {
  if (!desktopDataBackup || dataBackupOperation.busy || dataTransferInProgress || dataProtectionMessage) return;
  shellKnowledgeDialog("导出加密备份", `<form id="encrypted-backup-fields" class="prefs-backup-fields" novalidate>
    <p class="bak-scope">${shellIcon("lock", "i sm")}<span>加密备份包含任务、处理历史、笔记与附件。恢复时需要相同密码，Loop 不会保存该密码。</span></p>
    <div class="bak-field">
      <label for="backup-export-password">备份密码</label>
      <div class="field pw-row"><input id="backup-export-password" type="password" name="password" autocomplete="new-password" placeholder="至少 6 位" required aria-describedby="backup-export-validation"><button class="pw-toggle" type="button" data-password-visibility aria-pressed="false">显示</button></div>
    </div>
    <div class="bak-field">
      <label for="backup-export-confirmation">再次输入</label>
      <div class="field pw-row"><input id="backup-export-confirmation" type="password" name="confirmation" autocomplete="new-password" placeholder="再次输入确认密码" required aria-describedby="backup-export-validation"></div>
    </div>
    <p id="backup-export-validation" class="set-inline-status" role="status" data-backup-validation></p><p class="set-inline-status" role="status" data-backup-status="export"></p></form>`,
    '<button type="button" class="set-btn ghost" data-action="close-dialog">取消</button><button type="submit" form="encrypted-backup-fields" class="set-btn primary" disabled>导出</button>', 420, returnFocus);
  const form = document.querySelector("#encrypted-backup-fields");
  const { password, confirmation } = form.elements;
  const submit = document.querySelector('button[form="encrypted-backup-fields"]');
  const validation = form.querySelector("[data-backup-validation]");
  shellBindBackupPassword(form, [password, confirmation]);
  let composing = false;
  const validate = () => {
    const short = password.value.length > 0 && password.value.length < 6;
    const mismatch = Boolean(confirmation.value) && password.value !== confirmation.value;
    const ready = password.value.length >= 6 && password.value === confirmation.value;
    validation.textContent = short ? "密码长度需不少于 6 位。" : mismatch ? "两次输入的密码不一致。" : ready ? "两次输入一致。" : "";
    validation.classList.toggle("ok", ready);
    validation.classList.toggle("err", short || mismatch);
    password.setAttribute("aria-invalid", String(short));
    confirmation.setAttribute("aria-invalid", String(mismatch));
    submit.disabled = !ready || dataBackupOperation.busy;
    return ready;
  };
  form.addEventListener("input", validate);
  form.addEventListener("compositionstart", () => { composing = true; });
  form.addEventListener("compositionend", () => { composing = false; validate(); });
  form.addEventListener("keydown", event => {
    if (!composing && !event.isComposing && event.keyCode !== 229) return;
    if (event.key === "Enter") shellIgnoreImplicitSubmit(form);
    event.stopPropagation();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (composing || shellSuppressImplicitSubmit.has(form) || dataBackupOperation.busy || !validate()) return;
    submit.disabled = password.readOnly = confirmation.readOnly = true;
    const result = await runDataBackupAction("export", { password: password.value });
    if (!form.isConnected) return;
    password.readOnly = confirmation.readOnly = false;
    if (result?.encrypted && !result.canceled) form.reset();
    validate();
  });
}

function shellBindBackupPassword(form, inputs = [form.elements.password]) {
  form.closest(".dialog").classList.add("compact-modal", "settings-backup-modal");
  const button = form.querySelector("[data-password-visibility]");
  button.addEventListener("click", () => {
    const visible = inputs[0].type === "password";
    for (const input of inputs) input.type = visible ? "text" : "password";
    button.textContent = visible ? "隐藏" : "显示";
    button.setAttribute("aria-pressed", String(visible));
  });
  inputs[0].focus({ preventScroll: true });
}

function shellOpenBackupRestore() {
  if (!desktopDataBackup || dataBackupOperation.busy || dataTransferInProgress) return;
  shellKnowledgeDialog("从备份恢复", `<form id="backup-restore-fields" class="prefs-backup-fields">
    <p class="bak-scope">${shellIcon("lock", "i sm")}<span>恢复将替换当前工作区。执行前会自动为当前数据创建一份保护备份。</span></p>
    <div class="bak-field">
      <label for="backup-import-password">解锁密码</label>
      <div class="field pw-row"><input id="backup-import-password" type="password" name="password" placeholder="仅加密备份需要" autocomplete="off"><button class="pw-toggle" type="button" data-password-visibility aria-pressed="false">显示</button></div>
    </div>
    <p class="set-inline-status" role="status" data-backup-status="restore"></p></form>`,
    '<button type="button" class="set-btn ghost" data-action="close-dialog">取消</button><button type="submit" form="backup-restore-fields" class="set-btn primary">选择备份文件…</button>', 420, '[data-action="open-backup-restore"]');
  const form = document.querySelector("#backup-restore-fields");
  shellBindBackupPassword(form);
  form.addEventListener("submit", event => {
    event.preventDefault();
    void runDataBackupAction("import-file", { password: form.elements.password.value });
  });
}

function shellOpenSnapshotRestore(snapshotId, returnFocus) {
  const snapshot = dataBackupOverview?.snapshots?.find(item => item.id === snapshotId);
  if (!snapshot || dataBackupOperation.busy || dataTransferInProgress) return;
  shellKnowledgeDialog("恢复本机快照", `<div class="prefs-backup-fields">
    <p class="bak-scope">${shellIcon("clock", "i sm")}<span>将恢复至 <strong class="mono">${esc(r26Stamp(snapshot.at))}</strong>（自动快照 · ${esc(formatBackupBytes(snapshot.bytes))}）</span></p>
    <p>恢复将替换当前工作区，执行前会先创建保护备份。</p><p class="set-inline-status" data-backup-status="restore" role="status"></p></div>`,
    '<button type="button" class="set-btn ghost" data-action="close-dialog">取消</button><button type="button" class="set-btn primary" data-confirm-snapshot>保护当前并恢复</button>',
    420, returnFocus);
  const button = document.querySelector("[data-confirm-snapshot]");
  button.closest(".dialog").classList.add("compact-modal", "settings-backup-modal");
  button.addEventListener("click", async () => {
    button.disabled = true;
    await runDataBackupAction("import-recent", { snapshotId: snapshot.id });
    if (button.isConnected) button.disabled = dataTransferInProgress;
  });
}

/** The changing part of 软件更新, re-rendered in place on every state change. */
function shellSettingsUpdateCardBody() {
  const update = appUpdateState;
  const status = update.status;
  const checkedAt = update.lastCheckedAt ? new Date(update.lastCheckedAt) : null;
  const checkedLabel = checkedAt && !Number.isNaN(checkedAt.getTime())
    ? `上次检查 · ${checkedAt.getHours()}:${String(checkedAt.getMinutes()).padStart(2, "0")}`
    : "";
  const titles = {
    available: "发现新版本",
    downloading: `正在下载更新 · ${Math.round(update.percent || 0)}%`,
    downloaded: "更新已就绪，等待安装",
    preparing: "正在保存并准备升级…",
    installing: update.macInstaller ? "正在退出并打开安装包…" : "正在完成升级…",
    error: update.retryAction === "check" ? "检查更新失败" : "更新未完成",
    unsupported: update.unsupportedReason === "development" ? "开发版不支持应用内更新" : "当前构建不支持应用内更新",
    latest: "当前已是最新版本",
    checking: "正在检查更新…",
    idle: "尚未检查更新",
  };
  const bodies = {
    available: update.macInstaller ? "下载后将备份并退出。安装包打开后，把 Loop 拖入「应用程序」。" : "下载完成后可以备份当前工作区并重启安装。",
    downloading: "正在从发布源获取更新包，下载期间可继续正常处理任务。",
    checking: "正在连接发布通道检查最新版本…",
    downloaded: update.errorCode ? "升级前保存或备份未完成。请检查磁盘空间或目录权限后重试。" : "安装包已下载，安装前会保存并保护当前数据。",
    error: updateErrorPresentation(update.errorCode).detail,
    latest: checkedLabel,
    idle: checkedLabel,
    unsupported: update.unsupportedReason === "development" ? "" : "请从发布页获取安装包。",
  };
  const percent = Math.max(0, Math.min(100, Math.round(Number(update.percent) || 0)));
  const progress = status === "downloading"
    ? `<div class="upd-prog" role="progressbar" aria-label="更新下载进度" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percent}%"></i></div>`
    : "";
  const retryCheck = status === "error" && update.retryAction === "check";
  const upgradeAction = status === "available" ? `<button class="set-btn primary" type="button" data-update-action="download">${shellIcon("download", "i sm")}${update.macInstaller ? "下载并更新" : "下载更新"}</button>`
    : status === "downloaded" ? `<button class="set-btn primary" type="button" data-update-action="install">${shellIcon("settingsRefresh", "i sm")}${update.macInstaller ? "备份并退出" : "安装并重启"}</button>`
      : status === "error" && !retryCheck ? `<button class="set-btn primary" type="button" data-update-action="${update.retryAction}">${shellIcon("settingsRefresh", "i sm")}${update.retryAction === "install" ? "重试安装" : "重试下载"}</button>`
        : "";
  const currentVersion = String(update.currentVersion || APP_VERSION || "");
  const hasTarget = ["available", "downloading", "downloaded", "preparing", "installing"].includes(status)
    || (status === "error" && update.retryAction !== "check");
  const targetVersion = hasTarget && update.version && update.version !== currentVersion ? String(update.version) : "";
  const versions = `<div class="upd-ver"><span aria-label="${escAttr(`当前版本 v${currentVersion}`)}">当前 v${esc(currentVersion)}</span>${targetVersion ? `<span class="prefs-version-arrow" aria-hidden="true">→</span><strong aria-label="${escAttr(`更新版本 v${targetVersion}`)}">v${esc(targetVersion)}</strong>` : ""}</div>`;
  const badge = {
    available: ["有更新", "accent"], downloading: ["下载中", "accent"],
    downloaded: ["待安装", "ok"], checking: ["检查中", ""],
    latest: ["最新", "ok"], error: ["更新异常", "err"],
  }[status];
  const check = renderUpdateCheckButton(update, { primary: retryCheck, settings: true });
  const notes = renderUpdateReleaseNotes(update);
  return `<div class="upd-top"><div>
    <div class="upd-title"><span>${esc(titles[status] || "当前版本")}</span>${badge ? `<span class="upd-badge ${badge[1]}">${badge[0]}</span>` : ""}</div>
    ${versions}
  </div><div class="upd-acts">${check}${upgradeAction}</div></div>
    ${status === "available" && update.sameVersionOnRecheck ? `<p class="upd-desc">${UPDATE_SAME_VERSION_MESSAGE}</p>` : ""}
    ${bodies[status] ? `<p class="upd-desc">${esc(bodies[status])}</p>` : ""}
    ${progress}${notes ? `<div class="upd-notes">${notes}</div>` : ""}`;
}

/** Cheap in-place sync used by app.js whenever appUpdateState changes. */
function shellSettingsSyncUpdateCard() {
  const dot = document.querySelector(".set-nav-dot");
  const skipped = Boolean(appUpdateState.skippedVersion && appUpdateState.version && appUpdateState.skippedVersion === appUpdateState.version);
  if (dot) dot.hidden = skipped || !["available", "downloaded"].includes(appUpdateState.status);
  if (activeSettingsPage !== "updates") return;
  const node = document.querySelector("[data-shell-update-detail]");
  if (!node) return;
  replaceUpdateSurfaceContent(node, shellSettingsUpdateCardBody());
  const toggle = document.querySelector("[data-update-automatic]");
  if (toggle) {
    toggle.setAttribute("aria-checked", String(appUpdateState.automaticChecks === true));
    toggle.disabled = !appUpdateState.supported || updatePreferenceInFlight;
  }
  const promptToggle = document.querySelector("[data-update-active-prompt]");
  if (promptToggle) {
    promptToggle.setAttribute("aria-checked", String(appUpdateState.activePrompt !== false));
    promptToggle.disabled = !appUpdateState.supported || updatePreferenceInFlight;
  }
  const skipSlot = document.querySelector("[data-update-skipped-slot]");
  if (skipSlot) {
    skipSlot.innerHTML = appUpdateState.skippedVersion
      ? shellSettingsAction(`已跳过版本 v${esc(appUpdateState.skippedVersion)}`, "不再主动弹出该版本提示，仍可随时手动查看并安装", "恢复提醒", 'data-update-prompt-action="restore-skip"')
      : "";
  }
  const status = document.querySelector("[data-update-preference-status]");
  if (status) status.textContent = shellSettingsUpdatePreferenceMessage();
}

function shellSettingsUpdatePreferenceMessage() {
  return appUpdateState.preferenceError ? "设置未保存，请检查目录权限后重试。" : "";
}

function shellSettingsUpdates() {
  const update = appUpdateState;
  const options = shellSettingsToggle("自动检查更新", "启动后、窗口重新聚焦及唤醒时按冷却间隔静默检查", update.automaticChecks,
    "data-update-automatic", !update.supported || updatePreferenceInFlight);
  const promptOption = shellSettingsToggle("发现新版本时主动弹出提示", "在窗口右下角浮出非模态轻提示，不抢占输入焦点；关闭后仅保留左下角提示", update.activePrompt !== false,
    "data-update-active-prompt", !update.supported || updatePreferenceInFlight);
  const skippedRow = update.skippedVersion
    ? shellSettingsAction(`已跳过版本 v${esc(update.skippedVersion)}`, "不再主动弹出该版本提示，仍可随时手动查看并安装", "恢复提醒", 'data-update-prompt-action="restore-skip"')
    : "";
  const navigation = globalThis.LoopWork?.settingsBody({ inSettings: true }) || "";
  const previewActive = loopClockIsPreview();
  return `${shellSettingsHead("软件更新", "应用内自动检查并校验发布包。升级前会自动保存并保护本机数据。")}
  <div class="set-stack">
    ${shellSettingsGroup("version", "版本与更新", `<div class="upd-card">
      <div data-shell-update-detail aria-live="polite">${shellSettingsUpdateCardBody()}</div>
      ${renderUpdateReleaseLink()}
    </div>`)}
    ${shellSettingsGroup("update-preferences", "更新偏好", `${options}${promptOption}
      <div data-update-skipped-slot>${skippedRow}</div>
      <p class="set-inline-status err" data-update-preference-status role="status">${esc(shellSettingsUpdatePreferenceMessage())}</p>`)}
    ${shellSettingsGroup("advanced", "高级与调试", `
      ${navigation}
      ${shellSettingsAction("界面时间预览", previewActive ? `当前预览日期：${loopStamp()}（仅影响界面展示）` : "用于验证跨日、逾期与回顾区间展示，不修改系统时钟", previewActive ? "修改预览…" : "设置预览…", 'data-action="time18-clock" aria-haspopup="dialog" aria-expanded="false"')}
      ${previewActive ? shellSettingsAction("退出预览", "", "恢复真实时间", 'data-action="time18-clear"', { style: "ghost" }) : ""}`)}
  </div>`;
}

const SHELL_HELP_TOPICS = [
  ["今日、任务库和分组有什么关系？", "任务库保存全部任务，分组用于按领域或项目归类。加入今日不会改变任务原本所属的分组。今日浮窗与主窗口的今日视图和速记保持联动。"],
  ["如何完整保留一个问题的排查与处理过程？", "在处理流中按阶段逐层拆分节点，为关键步骤记录验证结论并维护状态（未完成 / 待确认 / 已完成 / 自定义状态）。任务简报承载整体背景、进展与结论，知识笔记用于沉淀可复用的方案和对照表。"],
  ["本地数据和知识笔记如何保证安全？", "任务、处理历史与知识笔记默认保存在本机。启用 Notion 后请检查目标页的共享权限。开启自动快照后，每日备份并按本地容量轮转。导出加密备份可携带任务、笔记与附件，恢复备份前会先保护当前工作区。"],
];
let shellIssueDraftStatus = "";
let shellIssueCopyPending = false;
let shellIssueRevision = 0;

// The dialog and the inline Issue form edit the same draft.
function syncIssueDraft() {
  shellIssueRevision++;
  shellIssueDraftStatus = "";
  const form = document.querySelector("[data-issue-draft]");
  if (!form) return;
  for (const name of ["title", "description", "category", "includeEnvironment"]) {
    const field = form.elements[name];
    const key = field.type === "checkbox" ? "checked" : "value";
    if (field[key] !== state.feedbackDraft[name]) field[key] = state.feedbackDraft[name];
  }
  form.querySelector("[data-issue-status]").textContent = "";
}

function shellSettingsHelp() {
  const open = Number(state.helpTopicOpen);
  const draft = state.feedbackDraft;
  const topics = `<ul class="faq-list">${SHELL_HELP_TOPICS.map(([title, body], index) => `<li class="faq-item ${index === open ? "open" : ""}">
    <button class="faq-q" type="button" data-action="toggle-help-topic" data-topic="${index}" aria-expanded="${index === open}"><span>${esc(title)}</span>${shellIcon("settingsDown", "i xs")}</button>
    <p class="faq-a" ${index === open ? "" : "hidden"}>${esc(body)}</p>
  </li>`).join("")}</ul>`;
  return `${shellSettingsHead("帮助与反馈", "查阅内置使用手册与快捷键，载入经典示例任务，或生成 Issue 草稿向开发者反馈。")}
  <div class="set-stack">
    ${shellSettingsGroup("guide", "使用指南与示例", `
      ${globalThis.LoopManual27?.entry() || ""}
      ${LoopFeatureGuides.helpEntries()}
      ${shellSettingsAction("首次启动设置向导", "重新调整外观、今日浮窗、笔记位置与起步方式", "重新打开向导", 'data-action="open-onboarding"', { icon: "settings" })}
      ${shellSettingsAction("经典示例任务（#127）", "载入「排查搜索结果回退」完整排障案例（20 节点 · 4 篇知识笔记），可随时编辑或删除", "载入示例任务", 'data-action="load-classic-example"', { icon: "plus" })}`)}
    ${shellSettingsGroup("feedback", "问题反馈（Issue 草稿）", `<form class="fb" data-issue-draft novalidate>
      <div class="row2">
        <div><label class="fb-label" for="fbTitle">一句话描述</label><div class="field"><input id="fbTitle" name="title" placeholder="例如：Windows 升级后浮窗未自动置顶" maxlength="100" value="${escAttr(draft.title)}" required></div></div>
        <div><label class="fb-label" for="fbCat">反馈类型</label><select id="fbCat" class="sel field" name="category"><option value="" ${draft.category ? "" : "selected"} disabled>请选择</option>${Object.entries(bugCategoryLabels).map(([value, label]) => shellOption(value, label, draft.category)).join("")}</select></div>
      </div>
      <label class="fb-label" for="fbDesc">详细说明</label>
      <div class="field"><textarea id="fbDesc" name="description" placeholder="发生了什么？复现步骤或你期望的结果是什么？" maxlength="5000" required>${esc(draft.description)}</textarea></div>
      <label class="fb-environment"><input name="includeEnvironment" type="checkbox" ${draft.includeEnvironment ? "checked" : ""}>附带应用版本（v${esc(APP_VERSION)}）与系统环境信息（不含任务内容）</label>
      <div class="fb-foot">
        <button class="set-btn primary" type="submit" ${shellIssueCopyPending ? "disabled" : ""}>生成并复制 Issue 草稿</button>
        <button class="set-btn ghost" type="button" data-action="open-log-folder">打开日志文件夹</button>
        <span class="srow-meta" role="status" data-issue-status>${esc(shellIssueDraftStatus)}</span>
      </div>
    </form>`)}
    ${shellSettingsGroup("faq", "常见问题", topics)}
    <div class="set-foot-row"><button class="set-btn ghost" type="button" data-action="open-help-feedback">提交在线反馈…</button></div>
  </div>`;
}

document.addEventListener("input", event => {
  const field = event.target;
  if (!field.closest?.("[data-issue-draft]")) return;
  if (["title", "category", "description", "includeEnvironment"].includes(field.name)) {
    state.feedbackDraft[field.name] = field.type === "checkbox" ? field.checked : field.value;
    syncIssueDraft();
  }
});

document.addEventListener("submit", async event => {
  if (!event.target.matches?.("[data-issue-draft]")) return;
  event.preventDefault();
  if (shellIssueCopyPending) return;
  const form = event.target;
  const values = new FormData(form);
  const title = String(values.get("title")).trim();
  const description = String(values.get("description")).trim();
  const category = String(values.get("category") || "");
  const status = form.querySelector("[data-issue-status]");
  const errors = validateBugReportDraft({ title, description, category, reproductionSteps: "", contact: "", confirmed: true });
  if (Object.keys(errors).length) {
    const key = Object.keys(errors)[0];
    status.textContent = shellIssueDraftStatus = errors[key];
    form.elements[key]?.focus();
    return;
  }
  const environment = values.has("includeEnvironment") ? `\n\n## 环境\n${feedbackEnvironmentSummary()}` : "";
  const revision = shellIssueRevision;
  const submit = '[data-issue-draft] [type="submit"]';
  const restore = settingsPendingFocus(document.querySelector(submit));
  shellIssueCopyPending = true;
  document.querySelector(submit).disabled = true;
  try {
    await navigator.clipboard.writeText(`# ${title}\n\n类型：${bugCategoryLabels[category]}\n\n${description}${environment}`);
    if (revision === shellIssueRevision) shellIssueDraftStatus = "Issue 草稿已复制。";
  } catch {
    if (revision === shellIssueRevision) shellIssueDraftStatus = "无法写入剪贴板。";
  } finally {
    shellIssueCopyPending = false;
    const button = document.querySelector(submit);
    if (button) button.disabled = false;
    restore();
  }
  const current = document.querySelector("[data-issue-status]");
  if (current) current.textContent = shellIssueDraftStatus;
});

function shellClassicExampleData() {
  const N = (title, status = "todo", children = [], note = "") => ({ id: id("node"), title, status, children, note,
    completedAt: status === "done" ? now() : "" });
  const seqTable=`| 时间（ms） | 事件 | 请求 | 查询或返回值 |
| ---: | :--- | :---: | :--- |
| 0 | 输入 | — | \`ap\` |
| 100 | 发送请求 | A | \`ap\` |
| 120 | 输入 | — | \`app\` |
| 220 | 发送请求 | B | \`app\` |
| 275 | 响应成功 | B | Apple |
| 450 | 响应成功 | A | Apple、Apricot |`;
  const regTable=`| 场景 | 种下的时序 | 最后应看到的界面 |
| :--- | :--- | :--- |
| 慢旧请求和快新请求 | 先输入 \`ap\`，再输入 \`app\`，B 成功后才让 A 成功 | 搜索框仍是 \`app\`，只显示 Apple |
| 清空输入时仍有请求 | 发送 B 后清空输入框，然后让 B 成功 | 搜索框和列表保持为空 |
| 旧请求失败得更晚 | B 已成功并显示 Apple，随后 A 失败 | Apple 保持可见，旧失败不显示为当前错误 |`;
  return {
    title: '示例：排查搜索结果为什么跳回旧查询',
    brief:{
      bg:'搜索框先输入 ap，再改为 app，列表先显示 Apple，随后又出现 Apricot。找出覆盖列表的异步回调、修复并补回归。可从知识笔记「排查路线」开始。',
      judge:'关闭缓存仍可复现，两次输入都发出了请求。后发的 B 先返回，先发的 A 晚到。下一步核对哪次回调写入了当前列表。',
      concl:''
    },
    nodes:[
      N('复现搜索结果回退','done',[
        N('固定输入顺序和预期结果','done',[],'先输入 `ap`，再输入 `app`。最后只有 `Apple` 应出现在列表。'),
        N('保存两次请求的时间线','done',[],'浏览器缓存关闭后仍能复现。完整请求日志保存在知识笔记「排查证据」。')
      ],'输入框保持 `app`，列表在显示 `Apple` 后又多出了 `Apricot`。'),
      N('并行排查三个假设','todo',[
        N('缓存键混用了？','done',[
          N('禁用缓存后复测','done',[],'A 返回 `Apple、Apricot`，B 只返回 `Apple`，响应数据本身与查询一致。'),
          N('暂记：怀疑浏览器仍在使用旧构建','done',[],'刷新后检查构建标识与测试构建一致，已排除。')
        ],'已排除。禁用缓存仍复现，A 和 B 都收到了符合各自查询的新响应。'),
        N('防抖把后一次输入丢了？','done',[
          N('核对两次输入间隔与发送时刻','done',[],'0 ms 输入 `ap` → 100 ms 发 A；120 ms 输入 `app` → 220 ms 发 B。')
        ],'已排除。日志显示 B 用 `app` 查询实际发出并成功，问题发生在这之后。'),
        N('先发的请求晚到后覆盖了结果？','review',[
          N('比对请求发出和返回的顺序','done',[],seqTable),
          N('验证迟到的旧响应会覆盖列表','review',[],'请核对 450 ms 时刻请求 A 返回后的界面写入，确认后标为「已完成」。')
        ],'B 在 275 ms 先写入 `Apple`，A 在 450 ms 迟到后把 `Apple、Apricot` 覆盖回了当前列表。')
      ]),
      N('修复并补回归测试','todo',[
        N('确定失效旧响应的方案（请求序号 / AbortController）','todo'),
        N('验证慢旧请求与快新请求回归','todo',[],'先发 A 后发 B，B 先成功、A 后成功时，界面仅保留 `Apple`。'),
        N('清空输入时丢弃在途结果','todo'),
        N('旧请求失败不会覆盖新结果','todo')
      ]),
      N('沉淀经验和跟进','todo',[
        N('把异步竞态测试写法整理进「排查复盘」','todo'),
        N('另建跟进任务：搜索无匹配时缺少空态提示','todo',[],'搜索 `zz` 正常返回空数组时列表一片空白，独立拆出跟进，避免阻塞本次闭环。')
      ])
    ],
    notes:[
      {title:'排查路线',md:`# 排查路线\n\n在一个示例应用的搜索框输入 \`ap\`，再输入 \`app\`。列表短暂显示了 \`app\` 的结果 \`Apple\`，随后却多出只匹配 \`ap\` 的 \`Apricot\`。搜索框里仍然是 \`app\`。\n\n## 先把问题查清\n\n- [x] 展开「2 并行排查三个假设」，读完「2.1 缓存键混用」和「2.2 防抖漏发」的排除依据\n- [x] 对照 [[排查证据]] 中的基础复现时序表\n- [ ] 给「2.3.2 验证迟到的旧响应会覆盖列表」补齐结论，并将状态改为已完成\n\n## 新线索出现时怎么拆\n\n- 在「3 修复并补回归测试」下写出你的修复方案，并对照 [[排查证据]] 的三组回归场景逐条验证。\n- 如果想单独跟进「搜索无匹配时没有空态提示」，可以先在今日浮窗记一条速记，再升级为独立任务。\n\n## 收尾与复盘\n\n1. 将根因、修复思路和回归结果写进顶部任务简报的「结论」。\n2. 在 [[排查复盘]] 记下哪条证据改变了你的判断。\n3. 进阶体验入口见 [[功能练习]]。\n`},
      {title:'排查证据',md:`# 排查证据\n\n示例应用搜索本地测试目录里的水果名。日志时钟相对第一次输入，单位为毫秒；防抖间隔 100 ms，浏览器缓存已关闭。\n\n## 基础复现时序\n\n${seqTable}\n\n> 两条请求本身都成功了。先用时间线判断哪一次完成还应该有权修改界面。\n\n## 已检查过什么\n\n- [x] 关闭浏览器缓存后仍能复现，A、B 返回均匹配各自查询\n- [x] 两次输入都发出了各自请求（100 ms 与 220 ms）\n- [ ] 找出第一次错误的界面写入并验证修复\n\n## 三组回归对照\n\n${regTable}\n\n返回 [[排查路线]]。\n`},
      {title:'排查复盘',md:`# 排查复盘\n\n## 哪条证据改变了判断\n\n- 最初怀疑缓存或防抖，但在 [[排查证据]] 里把发送与返回时间并排后，发现 450 ms 的迟到响应才是覆盖写入的直接原因。\n\n## 下次怎么写可控异步测试\n\n\`\`\`js\n// 用可控 deferred 手动决定 A、B 的返回顺序，避免依赖 setTimeout 竞态\nconst reqA = createDeferred();\nconst reqB = createDeferred();\nsearch('ap');\nsearch('app');\nreqB.resolve(['Apple']);\nreqA.resolve(['Apple', 'Apricot']); // 应被丢弃\n\`\`\`\n`},
      {title:'功能练习',md:`# 功能练习\n\n完成主线排查后，可以借这份任务熟悉 Loop 的主要能力：\n\n- **处理流**：拖拽调整节点顺序、\`Space\` 切换状态、\`N\` 编辑 Markdown 结论、点击顶部路径栏「专注分支」\n- **知识笔记**：尝试右上角「⋯ → 左右分屏对比」同时对照 [[排查路线]] 与 [[排查证据]]，或在正文按 \`⌘F\` 查找\n- **今日与浮窗**：将任务加入「今日」，在右上角打开桌面浮窗体验速记与穿透\n- **全局跳转**：按 \`⌘K\` 搜索节点结论、笔记或直接执行命令\n`}
    ],
  };
}

async function shellLoadClassicExample() {
  const example = shellClassicExampleData();
  const task = makeTask(example.title);
  const documents = example.notes.map(({ title, md }) => {
    const documentId = id("document");
    const stamp = now();
    return { id: documentId, title, creatorTaskId: task.id, notes: md, createdAt: stamp, updatedAt: stamp,
      knowledgeNote: knowledgeDocument.createKnowledgeNoteMetadata({ taskId: documentId, title, createdAt: stamp, updatedAt: stamp }) };
  });
  Object.assign(task, {
    description: example.brief.bg, hypothesis: example.brief.judge, conclusion: example.brief.concl,
    priority: "medium", nodes: normalizeNodes(example.nodes, task.id),
    knowledgeNoteIds: documents.map(document => document.id), activeKnowledgeId: documents[0].id,
  });
  recovery26Capture();
  const outcome = await recovery26Transaction(() => {
    state.tasks.push(task);
    state.knowledgeDocuments.push(...documents);
    return { ok: true };
  });
  if (!outcome.ok) {
    showWorkspaceError(outcome.message);
    return;
  }
  for (const document of documents) scheduleKnowledgeRecovery(document.id, document.notes);
  openTaskFromGlobalList(task.id);
  showWorkspaceFeedback("已载入经典示例任务（独立副本）");
}

function shellHelpFeedbackField(key, label, optional = false, textarea = false, rows = 3) {
  const draft = state.feedbackDraft;
  const error = state.feedbackErrors[key];
  const size = key === "title" ? 100 : key === "contact" ? 200 : 5000;
  const attrs = `id="help14-${key}" data-feedback-field="${key}" maxlength="${size}" aria-invalid="${Boolean(error)}"${error ? ` aria-describedby="help14-${key}-error"` : ""}`;
  const hint = optional ? "可选" : key === "title" ? "3–100 字" : key === "description" ? "10–5000 字" : "";
  const control = textarea
    ? `<textarea ${attrs} rows="${rows}">${esc(draft[key] || "")}</textarea>`
    : `<input ${attrs} value="${escAttr(draft[key] || "")}" autocomplete="off" />`;
  return `<div class="help14-field">
    <label for="help14-${key}">${esc(label)}${hint ? `<small>${hint}</small>` : ""}</label>
    ${control}
    ${error ? `<p id="help14-${key}-error" class="help14-error" role="alert">${esc(error)}</p>` : ""}
  </div>`;
}

function shellHelpFeedbackResult() {
  const result = state.feedbackResult || {};
  return `<div class="help14-result" role="status">
    ${shellIcon("check")}
    <h3>反馈提交成功</h3>
    ${result.reportId ? `<p>反馈编号 <strong>${esc(result.reportId)}</strong></p>` : ""}
    ${result.issueNumber ? `<p>GitHub Issue：${result.issueUrl ? `<a href="${escAttr(result.issueUrl)}" target="_blank" rel="noreferrer">#${esc(String(result.issueNumber))}</a>` : `#${esc(String(result.issueNumber))}`}</p>` : ""}
    <footer><button class="button primary" type="button" data-action="close-help-feedback">完成</button></footer>
  </div>`;
}

function shellHelpFeedbackDialog() {
  const overlay = shellOverlay();
  if (!overlay) return;
  const draft = state.feedbackDraft;
  const errors = state.feedbackErrors;
  const busy = state.feedbackSubmitting === true;
  const body = state.feedbackResult
    ? shellHelpFeedbackResult()
    : `<p class="help14-caption">说明发生了什么，以及你希望的结果。</p>
      ${shellHelpFeedbackField("title", "问题标题")}
      <div class="help14-field">
        <label for="help14-category">问题类型</label>
        <select id="help14-category" data-feedback-field="category" aria-invalid="${Boolean(errors.category)}"${errors.category ? ' aria-describedby="help14-category-error"' : ""}>
          <option value="">请选择</option>
          ${Object.entries(bugCategoryLabels).map(([value, label]) => `<option value="${value}" ${draft.category === value ? "selected" : ""}>${esc(label)}</option>`).join("")}
        </select>
        ${errors.category ? `<p id="help14-category-error" class="help14-error" role="alert">${esc(errors.category)}</p>` : ""}
      </div>
      ${shellHelpFeedbackField("description", "问题描述", false, true, 4)}
      ${shellHelpFeedbackField("reproductionSteps", "复现步骤", true, true, 3)}
      ${shellHelpFeedbackField("contact", "联系方式", true)}
      <div class="help14-privacy">
        <label><input type="checkbox" data-feedback-field="includeEnvironment" ${draft.includeEnvironment ? "checked" : ""} />附带基本环境信息</label>
        <p data-feedback-environment ${draft.includeEnvironment ? "" : "hidden"}>${esc(feedbackEnvironmentSummary())}</p>
        <label><input id="help14-confirmed" type="checkbox" data-feedback-field="confirmed" ${draft.confirmed ? "checked" : ""} aria-invalid="${Boolean(errors.confirmed)}"${errors.confirmed ? ' aria-describedby="help14-confirmed-error"' : ""} />我知道反馈将成为公开的 GitHub Issue，并已检查不含敏感信息。</label>
        ${errors.confirmed ? `<p id="help14-confirmed-error" class="help14-error" role="alert">${esc(errors.confirmed)}</p>` : ""}
      </div>
      <footer>
        ${state.feedbackMessage ? `<p class="help14-error" data-feedback-message role="alert">${esc(state.feedbackMessage)}</p>` : ""}
        <small data-feedback-progress tabindex="-1" role="status">${busy ? "正在提交，请稍候…" : "提交后可继续处理任务"}</small>
        <button class="button" type="button" data-action="close-help-feedback" ${busy ? "disabled" : ""}>取消</button>
        <button class="button primary" type="button" data-action="submit-feedback" ${busy ? "disabled" : ""}>${busy ? "正在提交…" : state.feedbackMessage ? "重试提交" : "提交反馈"}</button>
      </footer>`;
  const previous = document.activeElement;
  const previousId = previous?.closest?.("#help14-form") ? previous.id : "";
  const selection = previousId && typeof previous.selectionStart === "number" ? [previous.selectionStart, previous.selectionEnd] : null;
  overlay.innerHTML = `<div class="dialog-backdrop" data-return-focus="[data-action='open-help-feedback']">
    <form class="dialog help14-form" id="help14-form" role="dialog" aria-modal="true" aria-busy="${busy}" aria-label="问题与建议" novalidate>
      <div class="dialog-head"><h2>问题与建议</h2><button class="icon-button" type="button" data-action="close-help-feedback" aria-label="关闭" ${busy ? "disabled" : ""}>${shellIcon("close")}</button></div>
      ${body}
    </form>
  </div>`;
  if (busy) overlay.querySelectorAll("input,select,textarea").forEach((element) => { element.disabled = true; });
  requestAnimationFrame(() => {
    if (!document.querySelector("#help14-form")) return;
    const target = busy ? overlay.querySelector("[data-feedback-progress]") : state.feedbackResult
      ? overlay.querySelector("[data-action='close-help-feedback']")
      : overlay.querySelector('[aria-invalid="true"]') || (previousId && document.getElementById(previousId)) || document.querySelector("#help14-title");
    target?.focus({ preventScroll: true });
    if (selection && target?.id === previousId) target.setSelectionRange?.(...selection);
  });
}

// ------------------------------------------------------------
// Page
// ------------------------------------------------------------

const SHELL_SETTINGS_BODIES = {
  appearance: shellSettingsAppearance, tasks: shellSettingsTasks, data: shellSettingsData,
  updates: shellSettingsUpdates, help: shellSettingsHelp,
};

function renderShellSettings() {
  const page = Object.hasOwn(SHELL_SETTINGS_BODIES, activeSettingsPage) ? activeSettingsPage : "data";
  const hasUpdate = ["available", "downloaded"].includes(appUpdateState.status);
  return `<div class="set" data-current-settings="${page}">
    <nav class="set-nav" aria-label="设置分类">
      ${SHELL_SETTINGS_CATEGORIES.map(([value, label, image]) => `<button class="nav-item ${page === value ? "on" : ""}" type="button" data-action="set-settings-page" data-page="${value}" aria-current="${page === value ? "page" : "false"}">${shellIcon(image, "i")}<span>${label}</span>${value === "updates" ? `<span class="set-nav-dot" title="有可用更新" ${hasUpdate ? "" : "hidden"}></span>` : ""}</button>`).join("")}
      <div class="set-nav-foot"><span>Loop 桌面版</span><span class="mono">v${esc(APP_VERSION)}</span></div>
    </nav>
    <section class="set-body"><div class="set-doc" data-settings-document>${SHELL_SETTINGS_BODIES[page]()}</div></section>
  </div>`;
}

function shellSettingsCaptureView() {
  const settings = document.querySelector("[data-current-settings]");
  if (!settings) return;
  for (const details of settings.querySelectorAll(".set-adv")) setAdvOpen[details.dataset.adv] = details.open;
  const page = settings.dataset.currentSettings;
  setScroll.set(page, settings.querySelector(".set-body")?.scrollTop || 0);
  // The schedule is edited in the form until explicitly saved. Clock previews
  // and background refreshes can update this same page during an edit.
  const schedule = settings.querySelector("#work15-config");
  const draft = schedule ? new FormData(schedule) : null;
  const active = document.activeElement;
  if (!settings.contains(active)) return draft ? { page, draft } : null;
  const keys = ["id", "name", "data-action", "data-id", "data-page", "data-topic", "data-key", "data-setting-button",
    "data-value", "data-continuity28", "data-manual27", "data-adv", "data-work15", "data-update-automatic",
    "data-update-active-prompt", "data-update-action", "data-backup-action", "data-notion-action", "data-notion-preference"];
  if (active.type === "checkbox") keys.push("value");
  const selector = keys.filter(key => active.hasAttribute(key)).map(key => `[${key}="${CSS.escape(active.getAttribute(key))}"]`).join("");
  const details = active.matches("summary") ? active.parentElement.dataset.adv : "";
  const control = selector || (details && `.set-adv[data-adv="${CSS.escape(details)}"] > summary`);
  const selection = typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
  return control || draft ? { page, control, selection, draft } : null;
}

function shellSettingsRestoreView(focus) {
  const settings = document.querySelector("[data-current-settings]");
  if (!settings) return;
  const page = settings.dataset.currentSettings;
  if (focus?.page === page && focus.draft) {
    for (const field of settings.querySelectorAll("#work15-config [name]")) {
      if (field.type === "checkbox") field.checked = focus.draft.getAll(field.name).includes(field.value);
      else if (focus.draft.has(field.name)) field.value = focus.draft.get(field.name);
    }
  }
  settings.querySelector(".set-body").scrollTop = setScroll.get(page) || 0;
  if (!focus?.control || shellOverlayIsOpen()) return;
  const control = settings.querySelector(focus.page === page ? focus.control : `.set-nav [data-page="${CSS.escape(page)}"]`);
  if (control && control !== document.activeElement) control.focus({ preventScroll: true });
  if (focus.selection && focus.page === page) control?.setSelectionRange?.(...focus.selection);
}

function shellSettingsChoiceMenu(trigger, key) {
  const options = shellSettingsChoiceOptions(key);
  const value = shellSettingsChoiceValue(key);
  const rect = trigger.getBoundingClientRect();
  const width = rect.width;
  shellMountSurface(
    `<div class="surface-popover prefs-menu" role="menu" aria-label="${escAttr(SHELL_SETTINGS_CHOICE_LABELS[key] || key)}">
      ${Object.entries(options).map(([optionValue, label]) => `<button type="button" role="menuitemradio" aria-checked="${String(value) === optionValue}" data-action="set-settings-choice" data-key="${escAttr(key)}" data-value="${escAttr(optionValue)}"><span>${esc(label)}</span>${String(value) === optionValue ? shellIcon("check") : "<span></span>"}</button>`).join("")}
    </div>`,
    trigger,
    width,
  );
  const menu = document.querySelector(".prefs-menu");
  if (menu) {
    menu.dataset.returnFocus = `[data-action="open-settings-choice"][data-key="${CSS.escape(key)}"]`;
    menu.style.width = "max-content";
    menu.style.minWidth = `${width}px`;
    menu.style.maxWidth = `${Math.max(0, window.innerWidth - 24)}px`;
    menu.style.left = `${rect.right - menu.offsetWidth}px`;
    menu.style.top = `${Math.min(rect.bottom + 7, window.innerHeight - menu.offsetHeight - 12)}px`;
    shellClampFloatingSurface(menu);
  }
  menu?.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  menu?.addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')];
    const index = items.indexOf(document.activeElement);
    items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }, true);
}

function shellSettingsSwitchPage(page) {
  const settings = document.querySelector(".set[data-current-settings]");
  if (shellRoute() !== "settings" || !settings || page === settings.dataset.currentSettings ||
      !Object.hasOwn(SHELL_SETTINGS_BODIES, page)) return;

  const focus = shellSettingsCaptureView();
  activeSettingsPage = page;
  settings.dataset.currentSettings = page;
  for (const button of settings.querySelectorAll(".set-nav button[data-page]")) {
    const current = button.dataset.page === page;
    button.classList.toggle("on", current);
    button.setAttribute("aria-current", current ? "page" : "false");
  }
  shellSettingsSyncControls(focus);
}

/** Refresh the live settings document without replacing its navigation or scroll container. */
function shellSettingsSyncControls(focus = shellSettingsCaptureView()) {
  const body = document.querySelector("[data-settings-document]");
  if (!body || !Object.hasOwn(SHELL_SETTINGS_BODIES, activeSettingsPage)) return;
  body.innerHTML = SHELL_SETTINGS_BODIES[activeSettingsPage]();
  bindSettingButtons(body);
  if (activeSettingsPage === "data" || activeSettingsPage === "tasks") bindDataBackupControls(body);
  shellSettingsRestoreView(focus);
}
