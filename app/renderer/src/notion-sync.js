const desktopNotionSync = window.personalTaskTrack?.notionSync;
const notionLabels = { disconnected: "未连接", pending: "待同步", syncing: "同步中", synced: "已同步", error: "同步失败", expired: "需重连" };
const notionErrors = {
  NOTION_NETWORK: "网络连接失败。待同步更改已保留，可重试。",
  NOTION_UNAUTHORIZED: "请恢复原工作区与目标页面的授权。待同步更改已保留。",
  NOTION_FORBIDDEN: "请在 Notion 中为集成启用读取、插入和修改内容的权限。",
  NOTION_NOT_FOUND: "无法访问目标页面或同步记录。请确认集成仍有权限，再重试。",
  NOTION_OAUTH_UNAVAILABLE: "此版本尚未配置 Notion 授权服务。可以使用内部集成令牌。",
  NOTION_OAUTH_DENIED: "授权未完成。请重新连接。",
  NOTION_OAUTH_EXPIRED: "授权请求已过期。请重新连接。",
  NOTION_PREVIEW_EXPIRED: "预览已过期。请返回并重新选择目标页面。",
  NOTION_PREVIEW_CHANGED: "本机或 Notion 的内容已变化。请核对更新后的预览。",
  NOTION_SNAPSHOT_FAILED: "无法创建保护快照，尚未绑定。请检查本机存储后重试。",
  NOTION_PREVIEW_EDITED: "长文摘要已被修改。请先保留改动，再通过 Edit Markdown 提交完整正文。",
  NOTION_ENCRYPTION_UNAVAILABLE: "系统凭证加密不可用。请解锁系统密钥存储后重试。",
  NOTION_CREDENTIAL_UNREADABLE: "系统无法读取已加密的授权。请清除旧授权后重新连接。",
  NOTION_PAGE_INVALID: "请输入有效的 Notion 父页面链接或 ID。",
  NOTION_TOKEN_INVALID: "请输入有效的 Internal Integration Token。",
  NOTION_BINDING_MISMATCH: "请为原工作区和父页面重新授权。",
  NOTION_CREATE_RETRY: "Notion 尚未确认上一次创建操作。Loop 会先检查该记录是否已创建。",
  NOTION_DUPLICATE_DATABASE: "父页面下发现多个「Loop 同步」数据库。请检查目标页面。",
  NOTION_DUPLICATE_ROW: "Notion 中发现重复的同步记录。请保留数据，并检查重复记录。",
  NOTION_RATE_LIMITED: "Notion 请求频率受限。待同步更改已保留，可稍后重试。",
  NOTION_REMOTE_CHANGED: "Notion 在同步期间发生更改。请重试，以便比较最新版本。",
  NOTION_SCHEMA_CHANGED: "Notion 同步表结构发生更改。请检查原有数据源及字段。",
  NOTION_RECORD_DAMAGED: "Notion 同步记录不完整。Loop 已保留本机数据，请检查同步表。",
  NOTION_RECORD_TOO_LARGE: "有记录超过单项同步容量。原始内容已保留。",
  NOTION_WORKSPACE_PROTECTED: "工作区处于保护状态。恢复本机写入后可连接 Notion。",
  NOTION_RESTORE_UNAVAILABLE: "Notion 中的恢复记录缺少可读取的原始版本。",
  NOTION_BUSY: "正在处理 Notion 操作，请稍后重试。",
  NOTION_CONFLICT_STALE: "此记录已有更新。请先同步，再比较最新冲突。",
  NOTION_RESOLUTION_PENDING: "上一次处理尚未完成。请重试同一版本。",
  NOTION_VIEW_UNAVAILABLE: "无法自动准备视图。请在 Notion 同步数据库中选择或添加视图。",
  NOTION_VIEW_NAME_TAKEN: "数据库中已有同名视图。请在 Notion 中检查原视图。",
  NOTION_VIEW_WAIT: "Notion 尚未确认视图是否创建。请先检查数据库，稍后可重试。",
  NOTION_VIEW_GROUP_UNAVAILABLE: "已打开任务看板。分组名称列暂不可用，分组 ID 已保留。",
};
let notionStatus = { status: "disconnected", preferences: { hours: 12, startup: true, quit: true } };
let notionActionError = "";
let notionWorkspacePending = false;
let notionWorkspaceApplying = false;
let notionAuthMode = "oauth";
let notionAnnounced;
let notionLastResult;
let notionConflictEntries = [];

function notionMessage(code) {
  return code ? notionErrors[code] || "Notion 操作未完成。更改已保留，请重试。" : "";
}

function notionButton(action, label, style = "", disabled = false) {
  return `<button class="set-btn ${style}" type="button" data-notion-action="${action}" ${disabled ? "disabled" : ""}>${label}</button>`;
}

function notionLabel() {
  if (notionStatus.status === "pending" && notionStatus.pendingCount > 0) return `待同步 ${notionStatus.pendingCount} 项`;
  return notionLabels[notionStatus.status] || notionLabels.disconnected;
}

function notionPrimary() {
  const { connection, status, busy, protected: locked } = notionStatus;
  if (!connection) return notionButton("connect", "连接 Notion", "primary", busy || locked);
  if (status === "expired") return notionButton("reconnect", "重新连接", "primary", busy || locked);
  if (["NOTION_FORBIDDEN", "NOTION_NOT_FOUND"].includes(notionStatus.problem)) return notionButton("open", "打开原页面检查权限", "primary") + notionButton("sync", "重试同步", "", busy || locked);
  return notionButton("sync", status === "error" ? "重试同步" : status === "syncing" ? "同步中…" : "立即同步", "primary", busy || locked);
}

const notionStamp = value => new Date(value).toLocaleString("zh-CN", { hour12: false });

function notionShortTime(value) {
  const date = new Date(value);
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const time = date.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return time;
  return (date.toDateString() === tomorrow.toDateString() ? "明天" : date.toLocaleDateString("zh-CN")) + " " + time;
}

function notionLocalSaveLabel() {
  return dataProtectionMessage || localSaveOutcome === "failed" ? "需要处理"
    : saveInFlight || pendingPayload ? "保存中" : localSaveOutcome === "saved" ? "已保存" : "就绪";
}

function refreshNotionLocalSave() {
  for (const node of document.querySelectorAll("[data-notion-local-save]")) node.textContent = notionLocalSaveLabel();
}

function notionReceipt(compact = false) {
  const { receipt, due, retryAt, waitingUntil, latestAttempt } = notionStatus;
  const local = notionLocalSaveLabel();
  const stamp = compact ? notionShortTime : notionStamp;
  const rows = [["本地保存", local], ["上次成功", compact && receipt?.at ? stamp(receipt.at) : receipt?.at
    ? `${notionStamp(receipt.at)} · 推送 ${receipt.pushed} 项 · 拉取 ${receipt.pulled} 项` : "暂无"]];
  if (["error", "expired"].includes(latestAttempt?.outcome)) rows.push(["最近失败", stamp(latestAttempt.finishedAt)]);
  if (waitingUntil) rows.push(["限流等待至", stamp(waitingUntil)]);
  else if (retryAt && retryAt > Date.now()) rows.push([due ? "自动重试" : "建议重试时间", stamp(retryAt)]);
  else if (due) rows.push(["下次自动同步", stamp(due)]);
  if (notionWorkspacePending) rows.push(["云端更新", "待应用"]);
  return `<dl class="notion-receipt">${rows.map(([name, value], index) => `<dt>${name}</dt><dd${index === 0 ? " data-notion-local-save" : ""}>${esc(value)}</dd>`).join("")}</dl>`;
}

function notionAccount() {
  const { connection, busy, encryption, protected: locked, status } = notionStatus;
  let warning = notionMessage(notionActionError || notionStatus.problem);
  if (!warning && (locked || !encryption)) warning = notionMessage(locked ? "NOTION_WORKSPACE_PROTECTED" : "NOTION_ENCRYPTION_UNAVAILABLE");
  return `<div class="notion-account srow">
    <span class="notion-mark" aria-hidden="true">N</span>
    <div class="l notion-account-id">
      <div><b>${esc(connection?.account || "Notion 账号")}</b><span class="notion-state" data-notion-state="${status}">${esc(notionLabel())}</span></div>
      <span>${connection ? `${connection.method === "token" ? "内部集成令牌" : "OAuth"} · 工作区 ${esc(connection.workspace)} · ${esc(connection.parent.title)}`
      : "连接后可同步任务、分组与知识笔记。"}</span>
    </div>
    <div class="notion-actions">${connection
      ? notionButton("open", "在 Notion 中打开") + notionButton("disconnect", "断开", "ghost", busy || locked)
      : notionPrimary()}</div>
  </div>
  ${connection ? `<div class="srow notion-run-row">${notionReceipt()}${notionPrimary()}</div>` : ""}
  ${!connection && status === "error" && notionStatus.problem === "NOTION_CREDENTIAL_UNREADABLE"
    ? '<div class="srow">' + notionButton("disconnect", "清除旧授权") + '</div>' : ""}
  ${warning ? `<p class="set-inline-status err">${esc(warning)}</p>` : ""}`;
}

function renderNotionSettings() {
  if (!desktopNotionSync) return "";
  const { preferences, protected: locked } = notionStatus;
  const manual = preferences.hours === 0;
  const prefControl = (key, label) => shellSettingsToggle(label, "", preferences[key],
    `data-notion-action="preference" data-notion-preference="${key}"`, manual || locked);
  return shellSettingsGroup("notion-sync", "Notion 云同步", `
    <div data-notion-account>${notionAccount()}</div>
    <div class="srow"><div class="l"><b><label for="notion-sync-hours">自动同步间隔</label></b>
      <span id="notion-schedule-note">${manual ? "定时、启动和退出同步已暂停。切回定时后恢复勾选偏好。" : "按选定间隔同步，也可分别在启动和退出时同步。"}</span></div>
      <select class="field notion-select" id="notion-sync-hours" aria-describedby="notion-schedule-note" ${locked ? "disabled" : ""}>
        ${[0, 1, 6, 12, 24].map(hours => `<option value="${hours}" ${preferences.hours === hours ? "selected" : ""}>${hours ? `每 ${hours} 小时` : "仅手动"}</option>`).join("")}
      </select></div>
    ${prefControl("startup", "启动时同步")}${prefControl("quit", "退出时同步")}
    <div class="srow"><div class="l"><b>同步范围</b><span>包括全部任务、速记、处理树、分组、节点状态、历史、回收站和笔记原文。请检查 Notion 目标页共享权限。断开后云端副本仍保留。</span></div></div>
    <div data-notion-followup>${notionFollowup()}</div>
  `);
}

function notionFollowup() {
  const actions = [];
  if (notionWorkspacePending) actions.push(notionButton("load", "载入云端更新", "", notionWorkspaceApplying));
  if (notionStatus.connection) {
    actions.push(notionButton("history", "同步记录"));
    actions.push(notionButton("views", "Notion 查看"));
  }
  if (notionStatus.hasConflicts) actions.push(notionButton("conflicts", notionStatus.conflictCount ? `同步冲突（${notionStatus.conflictCount}）` : "冲突记录"));
  return actions.length ? `<div class="srow notion-actions">${actions.join("")}</div>` : "";
}

function notionNeedsFooterAttention() {
  return ["error", "expired"].includes(notionStatus.status) || notionStatus.hasConflicts;
}

function renderNotionNavigation() {
  if (!desktopNotionSync || !notionNeedsFooterAttention()) return "";
  return `<div class="notion-nav" data-notion-attention>
    <button class="nav-button" type="button" id="notion-side" data-notion-action="side" aria-haspopup="dialog" aria-expanded="false" aria-label="Notion 同步 · ${escAttr(notionLabel())}">
      ${shellIcon("notionCloud")}<span class="notion-brand">Notion</span><span data-notion-side-label>${esc(notionLabels[notionStatus.status])}</span>
    </button>
    <button class="icon-button" type="button" data-notion-action="settings" title="Notion 同步设置" aria-label="Notion 同步设置">${shellIcon("more")}</button>
  </div>`;
}

function refreshNotionSurfaces() {
  for (const status of document.querySelectorAll?.("[data-resource-note-sync]") || []) status.textContent = "Notion " + notionLabel();
  const label = document.querySelector("[data-notion-side-label]");
  if (label) {
    label.textContent = notionLabels[notionStatus.status] || notionLabels.disconnected;
    label.closest(".notion-nav")?.toggleAttribute("data-notion-attention", Boolean(notionNeedsFooterAttention()));
    label.parentElement.setAttribute("aria-label", `Notion 同步 · ${notionLabel()}`);
  }
  const account = document.querySelector("[data-notion-account]");
  if (account) updateNotionMarkup(account, notionAccount());
  const followup = document.querySelector("[data-notion-followup]");
  if (followup) updateNotionMarkup(followup, notionFollowup());
  const select = document.querySelector("#notion-sync-hours");
  if (select) {
    select.value = notionStatus.preferences.hours;
    select.disabled = Boolean(notionStatus.protected);
    document.querySelector("#notion-schedule-note").textContent = notionStatus.preferences.hours === 0
      ? "定时、启动和退出同步已暂停。切回定时后恢复勾选偏好。" : "按选定间隔同步，也可分别在启动和退出时同步。";
  }
  for (const toggle of document.querySelectorAll("[data-notion-preference]")) {
    toggle.disabled = Boolean(notionStatus.preferences.hours === 0 || notionStatus.protected);
    toggle.setAttribute("aria-checked", notionStatus.preferences[toggle.dataset.notionPreference] === true);
  }
  const popup = document.querySelector("#notion-popover");
  if (popup?.matches(":popover-open")) updateNotionMarkup(popup, notionPopoverContent());
  const announcement = document.querySelector("#notion-announcement");
  const result = notionStatus.latestAttempt?.outcome;
  const event = notionStatus.latestAttempt?.finishedAt;
  if (announcement && (event || "") !== notionAnnounced) {
    const manual = notionStatus.latestAttempt?.trigger === "manual";
    if (notionAnnounced !== undefined && (["error", "expired"].includes(result) && (manual || result !== notionLastResult)
        || manual && ["synced", "pending"].includes(result))) {
      announcement.textContent = `Notion 同步${{ expired: "需重连", error: "失败", synced: "完成", pending: "完成，仍有待同步项" }[result]}`;
    }
    notionAnnounced = event || "";
    notionLastResult = result;
  }
  refreshNotionAuthorization();
}

function updateNotionMarkup(host, html) {
  if (host.notionMarkup === html) return;
  const active = host.contains(document.activeElement) ? document.activeElement.dataset.notionAction : "";
  host.notionMarkup = html;
  host.innerHTML = html;
  if (active) host.querySelector(`[data-notion-action="${active}"]:not(:disabled)`)?.focus({ preventScroll: true });
}

function notionPopoverContent() {
  const issue = notionMessage(notionActionError || notionStatus.problem);
  return `<div class="notion-pop-head"><b>Notion 同步</b><span>${esc(notionLabel())}</span></div>${notionReceipt(true)}
    ${issue ? `<p class="set-inline-status err">${esc(issue)}</p>` : ""}
    <div class="notion-actions">${notionPrimary()}${notionButton("settings", "同步设置")}</div>${notionFollowup()}`;
}

function openNotionPopover(button) {
  let popup = document.querySelector("#notion-popover");
  if (popup?.matches(":popover-open")) return popup.hidePopover();
  if (!popup) {
    popup = document.createElement("div");
    popup.id = "notion-popover";
    popup.setAttribute("popover", "auto");
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "Notion 同步状态");
    popup.addEventListener("toggle", event => document.querySelector("#notion-side")?.setAttribute("aria-expanded", event.newState === "open"));
    document.body.append(popup);
  }
  updateNotionMarkup(popup, notionPopoverContent());
  const target = button || document.querySelector('.nav-bottom [data-action="toggle-settings"]') || document.querySelector(".topbar");
  const anchor = target ? target.getBoundingClientRect() : { left: 16, top: window.innerHeight - 44 };
  popup.style.left = `${Math.min(anchor.left, window.innerWidth - 310)}px`;
  popup.style.bottom = `${window.innerHeight - anchor.top + 8}px`;
  popup.showPopover();
  popup.querySelector("button:not(:disabled)")?.focus();
}

function openNotionSettings() {
  document.querySelector("#notion-popover")?.hidePopover();
  state.settingsOpen = true;
  activeSettingsPage = "data";
  settingsMotion = "open";
  state.calendarOpen = false;
  state.reviewOpen = false;
  state.trashOpen = false;
  render();
  const section = document.querySelector('[aria-labelledby="prefs-notion-sync"]');
  if (section) {
    section.scrollIntoView({ block: "nearest" });
    (section.querySelector("button:not(:disabled)") || section.querySelector("select:not(:disabled)"))?.focus({ preventScroll: true });
  }
}

function openNotionConnect(reconnect = false, opener = null) {
  notionActionError = "";
  notionAuthMode = notionStatus.oauth && notionStatus.connection?.method !== "token" ? "oauth" : "token";
  document.querySelector("#notion-popover")?.hidePopover();
  shellKnowledgeDialog(reconnect ? "重新连接 Notion" : "连接 Notion", `
    <form class="notion-form" data-notion-dialog data-reconnect="${reconnect}">
      <div class="notion-actions" data-notion-modes aria-label="连接方式">
        ${notionButton("mode-oauth", "Notion 授权", "", !notionStatus.oauth)}
        ${notionButton("mode-token", "内部集成令牌")}
      </div>
      ${!notionStatus.oauth ? `<p class="set-inline-status" data-notion-oauth-unavailable>${notionMessage("NOTION_OAUTH_UNAVAILABLE")}</p>` : ""}
      ${reconnect && notionStatus.connection ? `<p>原绑定 · ${esc(notionStatus.connection.workspace)} · ${esc(notionStatus.connection.parent.title)}</p>` : ""}
      <div data-notion-fields></div>
      <p class="set-inline-status err" data-notion-auth-issue role="status"></p>
      <div class="notion-actions"><button type="button" class="button" data-action="close-dialog">取消</button>
        <button type="button" hidden class="button" data-notion-action="change-target">更改目标</button>
        <button type="submit" class="button primary" data-notion-submit></button></div>
    </form>`, "", 518, opener?.closest("[data-notion-account]")
      ? `[data-notion-account] [data-notion-action="${reconnect ? "reconnect" : "connect"}"]` : "#notion-side");
  refreshNotionAuthorization();
}

function refreshNotionAuthorization() {
  const form = document.querySelector("[data-notion-dialog]");
  if (!form) return;
  const reconnect = form.dataset.reconnect === "true";
  const authorized = notionStatus.authorization?.method === "oauth" ? notionStatus.authorization : null;
  const tokenReady = notionStatus.authorization?.method === "token";
  const waiting = notionAuthMode === "oauth" && notionStatus.authorizing;
  const preview = notionStatus.preview;
  const busy = form.getAttribute("aria-busy") === "true";
  form.querySelector("[data-notion-modes]").hidden = Boolean(preview);
  const unavailable = form.querySelector("[data-notion-oauth-unavailable]");
  if (unavailable) unavailable.hidden = Boolean(preview);
  const change = form.querySelector('[data-notion-action="change-target"]');
  change.hidden = !preview;
  change.disabled = busy || notionStatus.busy;
  for (const button of form.querySelectorAll('[data-notion-action^="mode-"]')) {
    button.setAttribute("aria-pressed", button.dataset.notionAction === "mode-" + notionAuthMode);
    button.disabled = busy || notionStatus.busy || (button.dataset.notionAction === "mode-oauth" && !notionStatus.oauth);
  }
  const parent = reconnect ? "" : `<label for="notion-parent">目标父页面</label>
    ${authorized?.pages?.length ? `<select id="notion-parent-picker" class="field" aria-label="已授权页面"><option value="">选择页面或输入链接</option>
      ${authorized.pages.map(page => `<option value="${escAttr(page.id)}">${esc(page.title)}</option>`).join("")}</select>` : ""}
    <input id="notion-parent" class="field" name="parent" autocomplete="off" placeholder="Notion 页面链接或 ID" required>`;
  const content = notionAuthMode === "token"
    ? tokenReady ? `<p>已验证内部集成令牌。</p>${parent}`
      : `<p>先在 Notion 的父页面连接内部集成，再输入该集成的令牌。</p>
      <label for="notion-token">Internal Integration Token</label>
      <input id="notion-token" class="field" name="token" type="password" autocomplete="off" spellcheck="false" required>${parent}`
    : authorized ? `<p>工作区 ${esc(authorized.workspace || "Notion")}</p>${parent}`
      : waiting ? "<p role='status'>请在浏览器完成 Notion 授权，然后返回 Loop。</p>"
        : "<p>在浏览器选择工作区并授权目标页面，然后返回 Loop。</p>";
  const fields = form.querySelector("[data-notion-fields]");
  const markup = preview ? `
    <section class="notion-preview" aria-labelledby="notion-preview-title" data-notion-preview="${escAttr(preview.id)}">
      <h3 id="notion-preview-title" tabindex="-1">首次同步预览</h3>
      <dl><dt>工作区</dt><dd>${esc(preview.workspace || "Notion")}</dd>
        <dt>目标父页面</dt><dd>${esc(preview.parent.title)} <small>· ${esc(preview.parent.id.slice(-8))}</small>
          ${preview.parent.ancestorId ? `<small>上级页面 · ${esc(preview.parent.ancestorTitle || preview.parent.ancestorId.slice(-8))}</small>` : ""}</dd>
        <dt>预计上传</dt><dd>${preview.uploads} 项 <small>任务 ${preview.breakdown.tasks} · 笔记 ${preview.breakdown.notes} · 其他 ${preview.breakdown.other}</small></dd>
        <dt>预计下载</dt><dd>${preview.downloads} 项 · 可能冲突 ${preview.conflicts} 项</dd>
        <dt>其中</dt><dd>删除 ${preview.deletions} 项 · 恢复 ${preview.restores} 项</dd>
        <dt>本机链接</dt><dd>检测到 ${preview.localLinks} 处疑似本机引用</dd></dl>
      <p>将同步全部任务、速记、处理树、分组、节点状态、历史、回收站及笔记原文。有目标页访问权限的人可能看到这些内容。</p>
      <p>附件与绑定路径留在本机。正文中的链接会上传，其他设备可能无法打开。</p>
      <label class="notion-backup"><input type="checkbox" name="backup"> 同步前创建本机保护快照（不含外部文件）</label>
    </section>` : content;
  if (fields.notionMarkup !== markup) {
    const backup = form.elements.backup?.checked;
    updateNotionMarkup(fields, markup);
    if (preview && backup) form.elements.backup.checked = true;
  }
  if (preview) form.elements.backup.disabled = busy || notionStatus.busy;
  const submit = form.querySelector("[data-notion-submit]");
  submit.disabled = Boolean(notionStatus.busy || waiting || busy);
  submit.textContent = busy ? "正在核对…" : preview ? "确认并开始同步" : notionAuthMode === "token" || authorized
    ? reconnect ? "恢复连接" : "预览首次同步" : waiting ? "等待授权…" : "在浏览器授权";
  form.querySelector("[data-notion-auth-issue]").textContent = notionMessage(notionActionError || notionStatus.problem);
}

function closeNotionAuthorization() {
  if (notionStatus.busy || notionStatus.authorizing || notionStatus.authorization || notionStatus.preview) void notionCommand("cancelAuthorization");
}

async function notionCommand(action, payload) {
  notionActionError = "";
  let result;
  try { result = await desktopNotionSync.invoke(action, payload); }
  catch { result = { actionError: "NOTION_NETWORK" }; }
  if (result?.preferences) notionStatus = result;
  notionActionError = result?.actionError || "";
  refreshNotionSurfaces();
  return result;
}

async function applyNotionWorkspace() {
  if (!notionWorkspacePending || notionWorkspaceApplying || !workspaceLoaded || dataTransferInProgress || taskShareCommitBusy) return;
  const focusIsEditing = () => document.activeElement?.closest("input, textarea, select, [contenteditable='true']");
  if (focusIsEditing() || document.querySelector("#create-form")) return;
  notionWorkspaceApplying = true;
  try {
    captureMountedMilkdownDrafts();
    flushNodeNoteDrafts({ persist: true });
    if (!await flushSave()) return;
    const fingerprint = lastWrittenPayloadFingerprint;
    const data = await desktopStorage.read();
    if (!data?.tasks || pendingPayload || saveInFlight || nodeNoteDrafts.size || focusIsEditing()
      || fingerprint !== lastWrittenPayloadFingerprint || taskShareCommitBusy) return;
    const watches = new Set(knowledgeAllDocuments().filter(item => item.knowledgeNote?.filePath).map(item => item.knowledgeNote.noteId || item.id));
    const tasks = normalizeTasks(data.tasks, data.knowledgeDocuments);
    const documents = knowledgeDocument.normalizeDocuments(data.knowledgeDocuments, tasks);
    invalidateCloudReplacedEditors([...tasks, ...documents]);
    state.tasks = tasks;
    state.nodeStates = LoopNodeStates.normalizeDefinitions(data.nodeStates);
    state.taskGroups = normalizeTaskGroups(data.taskGroups, state.tasks);
    state.activeGroupId = normalizeActiveGroupId(state.activeGroupId, state.taskGroups);
    state.knowledgeDocuments = documents;
    persistedKnowledgeReceipts = knowledgeReceiptSnapshot(data);
    state.knowledgeWorkspace = knowledgeDocument.normalizeWorkspace(state.knowledgeWorkspace, state.tasks, state.knowledgeDocuments);
    state.recentlyDeleted = normalizeRecentlyDeleted(data.recentlyDeleted);
    state.activeTaskId = state.tasks.some(task => task.id === state.activeTaskId) ? state.activeTaskId : tasksInActiveGroup()[0]?.id || "";
    taskShareRevision = data.shareRevision || 0;
    lastWrittenPayloadFingerprint = "";
    notionWorkspacePending = false;
    render();
    for (const item of knowledgeAllDocuments()) if (item.knowledgeNote?.filePath) watches.delete(item.knowledgeNote.noteId || item.id);
    for (const noteId of watches) void desktopKnowledgeFile?.unwatch({ noteId });
    await startKnowledgeFileWatchers();
  } finally {
    notionWorkspaceApplying = false;
    refreshNotionSurfaces();
  }
}

function invalidateCloudReplacedEditors(documents) {
  const before = new Map(knowledgeAllDocuments().map(note => [note.id, note]));
  const after = new Map(documents.map(note => [note.id, note]));
  const changed = (old, incoming) => !incoming || old?.notes !== incoming.notes
    || JSON.stringify(old?.knowledgeNote) !== JSON.stringify(incoming.knowledgeNote);
  for (const [noteId, old] of before) {
    if (!changed(old, after.get(noteId))) continue;
    retainedRegionMarkup.delete("workspace");
    discardMountedKnowledgeEditor(noteId);
    clearTimeout(knowledgeAutosaveTimers.get(noteId));
    knowledgeAutosaveTimers.delete(noteId);
    knowledgeSaveResults.delete(noteId);
  }
  for (const [key, entry] of [...milkdownEditors, ...pendingMilkdownMounts]) {
    const { taskId, nodeId } = entry.host.dataset;
    if (!nodeId) continue;
    const old = findNode(before.get(taskId)?.nodes || [], nodeId);
    const incoming = findNode(after.get(taskId)?.nodes || [], nodeId);
    if (incoming && old?.note === incoming.note) continue;
    retainedRegionMarkup.delete("workspace");
    entry.invalidated = true;
    entry.host.remove();
    entry.instance?.destroy?.().catch?.(() => {});
    milkdownEditors.delete(key);
  }
}

const notionAttemptLabels = { manual: "手动同步", timer: "定时同步", startup: "启动同步", quit: "退出同步",
  retry: "自动重试", binding: "首次同步", reconnect: "重连同步", resolution: "处理冲突" };
const notionAttemptResults = { synced: "成功", pending: "完成，仍有待同步项", error: "失败", expired: "需重连", interrupted: "已中断" };

function notionDialogFocus(action) {
  const available = document.querySelector(`[data-notion-followup] [data-notion-action="${action}"]`);
  return available ? `[data-notion-followup] [data-notion-action="${action}"]` : "#notion-side";
}

function openNotionHistory(entries) {
  document.querySelector("#notion-popover")?.hidePopover();
  const rows = entries.map(entry => {
    const counts = ["pushed", "pulled", "pending"].some(field => entry[field] !== null)
      ? `<span>推送 ${entry.pushed ?? "—"} · 拉取 ${entry.pulled ?? "—"} · 待同步 ${entry.pending ?? "—"}</span>` : "";
    const locate = entry.record?.kind === "task" && /^[a-f0-9]{64}$/.test(entry.record.key)
      ? `<button class="set-btn" type="button" data-notion-action="locate" data-notion-key="${entry.record.key}">定位任务</button>` : "";
    return `<li><div><b>${esc(notionAttemptLabels[entry.trigger] || "同步")}</b><span>${esc(notionAttemptResults[entry.outcome] || "")}</span></div>
      <time datetime="${escAttr(entry.finishedAt)}">${esc(notionStamp(entry.finishedAt))}</time>${counts}
      ${entry.code ? `<span>${esc(notionMessage(entry.code))}</span>` : ""}${locate}</li>`;
  });
  shellKnowledgeDialog("Notion 同步记录", `<div class="notion-dialog-content">
    ${rows.length ? `<ol class="notion-attempts">${rows.join("")}</ol>` : "<p>暂无同步记录。</p>"}
    <p class="set-inline-status err" data-notion-dialog-status role="status"></p></div>`,
  '<button class="button" type="button" data-action="close-dialog">关闭</button>', 530, notionDialogFocus("history"));
}

function openNotionViews() {
  document.querySelector("#notion-popover")?.hidePopover();
  shellKnowledgeDialog("在 Notion 中查看", `<div class="notion-dialog-content">
    <div class="notion-actions">${notionButton("view-tasks", "任务看板")}${notionButton("view-notes", "知识笔记")}${notionButton("open-database", "打开同步数据库")}</div>
    <p>也可在数据库中新建看板，筛选 Type 为 task 并按 Status 分组。知识笔记使用表格视图，筛选 Type 为 note。两个视图均可排除 Deleted。</p>
    <p class="set-inline-status" data-notion-dialog-status role="status"></p></div>`,
  '<button class="button" type="button" data-action="close-dialog">关闭</button>', 490, notionDialogFocus("views"));
}

const notionConflictFields = [
  ["title", "标题"], ["status", "状态"], ["priority", "优先级"], ["groupId", "分组 ID"], ["deadlineAt", "截止时间"],
  ["description", "描述"], ["hypothesis", "假设"], ["conclusion", "结论"], ["notes", "正文"], ["knowledgeNoteIds", "知识笔记关联"],
];

function notionFieldText(value, field) {
  if (Array.isArray(value)) return value.map(id => field === "knowledgeNoteIds" ? knowledgeFindDocument(id)?.title || id : id).join(" · ") || "空";
  if (value === undefined || value === null || value === "") return "空";
  const labels = { active: "进行中", done: "已完成", high: "高", medium: "中", low: "低" };
  return ["status", "priority"].includes(field) ? labels[value] || String(value) : String(value);
}

function notionDiffText(value, other) {
  if (value === other) return esc(value);
  let start = 0;
  let end = 0;
  const limit = Math.min(value.length, other.length);
  while (start < limit && value[start] === other[start]) start++;
  while (end < limit - start && value.at(-1 - end) === other.at(-1 - end)) end++;
  if (/[\uD800-\uDBFF]/.test(value[start - 1] || "")) start--;
  if (/[\uDC00-\uDFFF]/.test(value[value.length - end] || "")) end--;
  const stop = value.length - end;
  return (start > 80 ? "…" : "") + esc(value.slice(Math.max(0, start - 80), start))
    + "<mark>" + esc(value.slice(start, Math.min(start + 900, stop)) || "∅") + (stop - start > 900 ? "…" : "") + "</mark>"
    + esc(value.slice(stop, stop + 80)) + (end > 80 ? "…" : "");
}

function openNotionConflicts(entries, expanded = "") {
  document.querySelector("#notion-popover")?.hidePopover();
  notionConflictEntries = entries;
  const lines = entries.map(conflict => {
    const variants = conflict.value?.variants || [];
    if (variants.length !== 2) return "";
    const caption = variants.find(item => item.value?.title)?.value.title || variants[0].kind;
    const resolved = conflict.value.resolution;
    const comparison = ["task", "note"].includes(variants[0].kind) ? notionConflictFields.filter(([field]) =>
      JSON.stringify(variants[0].value?.[field]) !== JSON.stringify(variants[1].value?.[field])) : [];
    const labels = variants.map((item, index) => {
      const source = [0, 1].includes(conflict.remoteIndex) ? (index === conflict.remoteIndex ? "当时云端" : "当时本地") : "来源未记录";
      const time = item.value?.updatedAt;
      return "版本" + (index ? "二" : "一") + " · " + source + (Number.isFinite(Date.parse(time)) ? " · " + notionStamp(time) : "");
    });
    const canMerge = !resolved && variants.every(item => item.value);
    const fields = comparison.map(([field, label]) => {
      const values = variants.map(item => item.value ? notionFieldText(item.value[field], field) : "记录已删除");
      const picker = canMerge && (variants[0].kind === "task" || ["title", "notes"].includes(field))
        ? `<select class="field" data-notion-field="${field}" aria-label="${label}取值">
          <option value="">跟随整版</option><option value="0">版本一</option><option value="1">版本二</option></select>` : "";
      const kept = resolved?.fields?.[field];
      return `<tr><th scope="row">${label}${picker}${[0, 1].includes(kept) ? (kept ? " · 版本二" : " · 版本一") : ""}</th>${values.map((value, index) =>
        `<td><pre>${notionDiffText(value, values[1 - index])}</pre>${value.length > 80
          ? `<details data-notion-full="${index}" data-field="${field}"><summary>查看全文</summary><pre></pre></details>` : ""}</td>`).join("")}</tr>`;
    }).join("");
    const options = variants.map((item, index) =>
      `<label><input type="radio" name="notion-choice-${escAttr(conflict.id)}" value="${index}"> 版本${index === 0 ? "一" : "二"}${item.value ? "" : "（删除记录）"}</label>`).join("");
    const merged = resolved?.fields && Object.keys(resolved.fields).length > 0;
    return `<details class="notion-conflict" data-notion-conflict="${escAttr(conflict.id)}" ${expanded === conflict.id ? "open" : ""}>
      <summary>${esc(caption)} · ${resolved ? "已处理" : "待处理"}</summary>
      ${resolved ? `<p>${[0, 1].includes(resolved.choice) ? `${merged ? "合并至" : "已保留"}版本${resolved.choice === 0 ? "一" : "二"} · ` : ""}已处理于 ${esc(notionStamp(resolved.at))}，两份版本仍可查看。</p>` : ""}
      ${fields ? `<table class="notion-conflict-fields"><thead><tr><th>字段</th>${labels.map(label => `<th>${esc(label)}</th>`).join("")}</tr></thead><tbody>${fields}</tbody></table>`
        : "<p>该记录按完整版本比较。可打开原始记录查看差异。</p>"}
      <details data-notion-raw><summary>查看两个原始版本与基线</summary><pre></pre></details>
      ${!resolved ? `<fieldset><legend>选择基础版本，单独指定的字段优先。两份原始版本都会保留。</legend>${options}</fieldset>
        ${notionButton("resolve", "确认并同步", "primary", true)}` : ""}
    </details>`;
  });
  shellKnowledgeDialog("Notion 同步冲突",
    `<div class="notion-dialog-content">${lines.join("") || "<p>暂无冲突。</p>"}
      <p class="set-inline-status err" data-notion-dialog-status role="status"></p></div>`,
    notionButton("refresh-conflicts", "同步并刷新") + '<button class="button" type="button" data-action="close-dialog">关闭</button>',
    650, notionDialogFocus("conflicts"));
  if (expanded) document.querySelector(`[data-notion-conflict="${CSS.escape(expanded)}"] > summary`)?.focus({ preventScroll: true });
}

async function runNotionDialogAction(button, action, payload, requiresSave = false) {
  const dialog = button.closest("[role='dialog']");
  if (!dialog || dialog.getAttribute("aria-busy") === "true") return null;
  dialog.setAttribute("aria-busy", "true");
  button.disabled = true;
  try {
    const status = dialog.querySelector("[data-notion-dialog-status]");
    if (requiresSave && !await flushSave()) {
      if (status) status.textContent = "本地更改尚未保存。请重试保存后继续。";
      return null;
    }
    const result = await notionCommand(action, payload);
    if (status) status.textContent = notionMessage(result.actionError || (result.status === "error" ? result.problem : ""));
    return result;
  } finally {
    dialog.removeAttribute("aria-busy");
    button.disabled = false;
  }
}

function bindNotionUI() {
  if (!desktopNotionSync) return;
  const announcement = document.createElement("div");
  announcement.id = "notion-announcement";
  announcement.setAttribute("role", "status");
  announcement.setAttribute("aria-live", "polite");
  document.body.append(announcement);
  document.addEventListener("toggle", event => {
    const details = event.target;
    if (!details.matches?.("[data-notion-raw][open], [data-notion-full][open]")) return;
    const record = notionConflictEntries.find(item => item.id === details.closest("[data-notion-conflict]")?.dataset.notionConflict);
    if (!record) return;
    const { notionFull, field } = details.dataset;
    details.querySelector("pre").textContent = notionFull === undefined ? JSON.stringify(record.value, null, 2)
      : notionFieldText(record.value.variants[Number(notionFull)].value[field], field);
  }, true);
  document.addEventListener("click", async event => {
    const button = event.target.closest?.("[data-notion-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.notionAction;
    if (action === "side") {
      if (notionStatus.connection || !notionStatus.encryption) openNotionPopover(button);
      else openNotionConnect(false, button);
    } else if (action === "settings") openNotionSettings();
    else if (action === "connect" || action === "reconnect") openNotionConnect(action === "reconnect", button);
    else if (action === "mode-token" || action === "mode-oauth") {
      notionAuthMode = action.slice(5);
      await notionCommand("cancelAuthorization");
      refreshNotionAuthorization();
    } else if (action === "change-target") {
      const result = await notionCommand("changeTarget");
      if (!result.actionError) document.querySelector("#notion-parent")?.focus({ preventScroll: true });
    } else if (action === "disconnect") {
      shellKnowledgeDialog("断开 Notion 同步？", '<p class="knowledge-dialog-copy">Loop 将停止同步。本机和 Notion 中已有的记录会保留。</p>',
        '<button class="set-btn ghost" type="button" data-action="close-dialog">取消</button>' + notionButton("confirm-disconnect", "断开", "primary"),
        420, '[data-notion-action="disconnect"]');
    } else if (action === "confirm-disconnect") {
      const result = await notionCommand("disconnect");
      if (!result.actionError) shellCloseOverlay();
    } else if (action === "preference") {
      const key = button.dataset.notionPreference;
      await notionCommand("preferences", { [key]: !notionStatus.preferences[key] });
    } else if (action === "conflicts") {
      const result = await notionCommand("conflicts");
      if (result.conflicts) openNotionConflicts(result.conflicts);
    } else if (action === "history") {
      const result = await notionCommand("history");
      if (result.attempts) openNotionHistory(result.attempts);
    } else if (action === "views") openNotionViews();
    else if (action === "view-tasks" || action === "view-notes") await runNotionDialogAction(button, "view", { mode: action.slice(5) });
    else if (action === "open-database") await runNotionDialogAction(button, "openDatabase");
    else if (action === "locate") {
      const result = await runNotionDialogAction(button, "locate", { key: button.dataset.notionKey });
      if (result?.taskId) {
        shellCloseOverlay();
        openTaskFromGlobalList(result.taskId);
      } else if (result) button.closest("[role='dialog']").querySelector("[data-notion-dialog-status]").textContent = "本机没有可定位的这项任务。";
    } else if (action === "resolve") {
      const surface = button.closest("[data-notion-conflict]");
      const conflict = notionConflictEntries.find(record => record.id === surface.dataset.notionConflict);
      const selection = surface.querySelector("input:checked");
      if (!conflict || !selection) return;
      const fields = Object.fromEntries([...surface.querySelectorAll("[data-notion-field]")]
        .filter(field => field.value !== "").map(field => [field.dataset.notionField, Number(field.value)]));
      const result = await runNotionDialogAction(button, "resolve", { id: conflict.id, version: conflict.version, choice: Number(selection.value), fields }, true);
      if (result?.resolution) {
        await applyNotionWorkspace();
        const refreshed = await notionCommand("conflicts");
        if (refreshed.conflicts) openNotionConflicts(refreshed.conflicts, conflict.id);
      }
    } else if (action === "refresh-conflicts") {
      const result = await runNotionDialogAction(button, "sync", undefined, true);
      if (result && !result.actionError && ["synced", "pending"].includes(result.status)) {
        await applyNotionWorkspace();
        const refreshed = await notionCommand("conflicts");
        if (refreshed.conflicts) openNotionConflicts(refreshed.conflicts);
      }
    } else if (action === "sync") {
      if (await flushSave()) {
        await notionCommand("sync");
        await applyNotionWorkspace();
      }
    } else if (action === "load") await applyNotionWorkspace();
    else if (action === "open") await notionCommand("open");
  });
  document.addEventListener("change", event => {
    if (event.target.id === "notion-sync-hours") void notionCommand("preferences", { hours: Number(event.target.value) });
    if (event.target.id === "notion-parent-picker") document.querySelector("#notion-parent").value = event.target.value;
    const conflict = event.target.closest?.("[data-notion-conflict]");
    if (conflict && event.target.matches("input[type='radio']")) conflict.querySelector("[data-notion-action='resolve']").disabled = false;
  });
  document.addEventListener("submit", async event => {
    const form = event.target.closest?.("[data-notion-dialog]");
    if (!form) return;
    event.preventDefault();
    if (!form.reportValidity() || form.querySelector("[data-notion-submit]").disabled) return;
    const input = form.elements.token;
    const payload = { parent: form.elements.parent?.value, reconnect: form.dataset.reconnect === "true" };
    let action = "beginOAuth";
    if (notionStatus.preview) {
      action = "confirmBinding";
      payload.id = notionStatus.preview.id;
      payload.backup = form.elements.backup.checked;
    } else if (notionAuthMode === "token") {
      action = "token";
      if (input) {
        payload.token = input.value;
        input.value = "";
      }
    } else if (notionStatus.authorization) action = "finishOAuth";
    form.querySelector("[data-notion-submit]").disabled = true;
    form.setAttribute("aria-busy", "true");
    refreshNotionAuthorization();
    if (!await flushSave()) {
      form.querySelector("[data-notion-submit]").disabled = false;
      form.removeAttribute("aria-busy");
      refreshNotionAuthorization();
      return;
    }
    const result = await notionCommand(action, payload);
    form.removeAttribute("aria-busy");
    refreshNotionAuthorization();
    if (result.preview) form.querySelector("#notion-preview-title")?.focus({ preventScroll: true });
    if (action !== "beginOAuth" && !result.actionError && result.connection) {
      shellCloseOverlay();
      if (notionWorkspacePending) await applyNotionWorkspace();
    }
  });
  desktopNotionSync.onStatus(status => {
    notionStatus = status;
    refreshNotionSurfaces();
  });
  desktopNotionSync.onWorkspace(() => {
    notionWorkspacePending = true;
    refreshNotionSurfaces();
    if (!document.querySelector("#overlay [role='dialog']")) void applyNotionWorkspace().catch(() => {});
  });
  void notionCommand("ready");
}
