const desktopNotionSync = window.personalTaskTrack?.notionSync;
const notionLabels = { disconnected: "未连接", pending: "待同步", syncing: "同步中…", synced: "已同步", error: "同步失败", expired: "授权过期" };
const notionErrors = {
  NOTION_NETWORK: "网络连接失败。待同步更改已保留，可重试。",
  NOTION_UNAUTHORIZED: "请恢复原工作区与目标页面的授权。待同步更改已保留。",
  NOTION_FORBIDDEN: "请在 Notion 中为集成启用读取、插入和修改内容的权限。",
  NOTION_NOT_FOUND: "无法访问目标页面或同步记录。请确认集成仍有权限，再重试。",
  NOTION_OAUTH_UNAVAILABLE: "此版本尚未配置 Notion 授权服务。可以使用内部集成令牌。",
  NOTION_OAUTH_DENIED: "授权未完成。请重新连接。",
  NOTION_OAUTH_EXPIRED: "授权请求已过期。请重新连接。",
  NOTION_PREVIEW_EXPIRED: "预览已过期。请返回并重新选择目标页面。",
  NOTION_PREVIEW_CHANGED: "本机待同步记录已变化。请核对更新后的预览。",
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
};
let notionStatus = { status: "disconnected", preferences: { hours: 12, startup: true, quit: true } };
let notionActionError = "";
let notionWorkspacePending = false;
let notionWorkspaceApplying = false;
let notionAuthMode = "oauth";

function notionMessage(code) {
  return code ? notionErrors[code] || "Notion 操作未完成。更改已保留，请重试。" : "";
}

function notionButton(action, label, style = "", disabled = false) {
  return `<button class="set-btn ${style}" type="button" data-notion-action="${action}" ${disabled ? "disabled" : ""}>${label}</button>`;
}

function notionLabel() {
  if (notionStatus.status === "pending" && notionStatus.receipt?.pending > 0) return `待同步 ${notionStatus.receipt.pending} 项`;
  return notionLabels[notionStatus.status] || notionLabels.disconnected;
}

function notionPrimary() {
  const { connection, status, busy, protected: locked } = notionStatus;
  if (!connection) return notionButton("connect", "连接 Notion", "primary", busy || locked);
  if (status === "expired") return notionButton("reconnect", "重新连接", "primary", busy || locked);
  return notionButton("sync", status === "error" ? "重试同步" : status === "syncing" ? "同步中…" : "立即同步", "primary", busy || locked);
}

function notionReceipt() {
  const { receipt, due } = notionStatus;
  const stamp = value => new Date(value).toLocaleString("zh-CN", { hour12: false });
  return `<div class="notion-receipt"><b>上次成功</b><span>${receipt?.at ? esc(stamp(receipt.at)) : "暂无"}</span>
    ${receipt?.at ? `<span>推送 ${receipt.pushed} 项 · 拉取 ${receipt.pulled} 项</span>` : ""}
    ${due ? `<span>下次同步 ${esc(stamp(due))}</span>` : ""}</div>`;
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
  ${warning ? `<p class="set-inline-status err" role="status">${esc(warning)}</p>` : ""}`;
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
    <div class="srow"><div class="l"><b>同步范围</b><span>任务与处理树、分组、节点状态、历史、回收站、知识笔记与原始 Markdown</span></div></div>
    <div data-notion-followup>${notionFollowup()}</div>
  `);
}

function notionFollowup() {
  const actions = [];
  if (notionWorkspacePending) actions.push(notionButton("load", "载入云端更新", "", notionWorkspaceApplying));
  if (notionStatus.conflictCount > 0) actions.push(notionButton("conflicts", `查看同步冲突（${notionStatus.conflictCount}）`));
  return actions.length ? `<div class="srow notion-actions">${actions.join("")}</div>` : "";
}

function renderNotionNavigation() {
  if (!desktopNotionSync) return "";
  return `<div class="notion-nav">
    <button class="nav-button" type="button" id="notion-side" data-notion-action="side" aria-haspopup="dialog" aria-expanded="false">
      ${shellIcon("notionCloud")}<span data-notion-side-label>Notion · ${esc(notionLabel())}</span>
    </button>
    <button class="icon-button" type="button" data-notion-action="settings" title="Notion 同步设置" aria-label="Notion 同步设置">${shellIcon("more")}</button>
  </div>`;
}

function refreshNotionSurfaces() {
  const label = document.querySelector("[data-notion-side-label]");
  if (label) label.textContent = `Notion · ${notionLabel()}`;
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
  return `<b>Notion 同步</b><span>${esc(notionLabel())}</span>${notionReceipt()}
    ${issue ? `<p class="set-inline-status err" role="status">${esc(issue)}</p>` : ""}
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
  const anchor = button.getBoundingClientRect();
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
    </form>`, "", 465, opener?.closest("[data-notion-account]")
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
        <dt>目标父页面</dt><dd>${esc(preview.parent.title)}</dd>
        <dt>预计上传</dt><dd>${preview.uploads} 项</dd></dl>
      <p>同步任务与处理树、分组、节点状态、历史、回收站、知识笔记及原始 Markdown。</p>
      <p>本机附件文件和绑定路径留在本机。Markdown 中的链接会随正文同步，其他设备可能无法打开本机链接。</p>
    </section>` : content;
  if (fields.notionMarkup !== markup) updateNotionMarkup(fields, markup);
  const submit = form.querySelector("[data-notion-submit]");
  submit.disabled = Boolean(notionStatus.busy || waiting || busy);
  submit.textContent = preview ? "确认并开始同步" : notionAuthMode === "token" || authorized
    ? reconnect ? "恢复连接" : "预览首次同步" : waiting ? "等待授权…" : "在浏览器授权";
  form.querySelector("[data-notion-auth-issue]").textContent = notionMessage(notionActionError || notionStatus.problem);
}

function closeNotionAuthorization() {
  if (notionStatus.authorizing || notionStatus.authorization || notionStatus.preview) void notionCommand("cancelAuthorization");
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
    if (!await flushSave()) return;
    const fingerprint = lastWrittenPayloadFingerprint;
    const data = await desktopStorage.read();
    if (!data?.tasks || pendingPayload || saveInFlight || focusIsEditing()
      || fingerprint !== lastWrittenPayloadFingerprint || taskShareCommitBusy) return;
    const watches = new Set(knowledgeAllDocuments().filter(item => item.knowledgeNote?.filePath).map(item => item.knowledgeNote.noteId || item.id));
    state.tasks = normalizeTasks(data.tasks, data.knowledgeDocuments);
    state.nodeStates = LoopNodeStates.normalizeDefinitions(data.nodeStates);
    state.taskGroups = normalizeTaskGroups(data.taskGroups, state.tasks);
    state.activeGroupId = normalizeActiveGroupId(state.activeGroupId, state.taskGroups);
    state.knowledgeDocuments = knowledgeDocument.normalizeDocuments(data.knowledgeDocuments, state.tasks);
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

function openNotionConflicts(entries) {
  const lines = entries.map(conflict => {
    const variants = conflict.value?.variants || [];
    const caption = variants.find(item => item.value?.title)?.value.title || variants[0]?.kind || "记录";
    return `<details class="notion-conflict"><summary>${esc(caption)}</summary><pre>${esc(JSON.stringify(conflict.value, null, 2))}</pre></details>`;
  });
  shellKnowledgeDialog("Notion 同步冲突", `<div class="notion-conflicts"><p>每条冲突保留两个完整版本和共同的基线。</p>${lines.join("")}</div>`,
    '<button class="set-btn" type="button" data-action="close-dialog">关闭</button>', 640, '[data-notion-action="conflicts"]');
}

function bindNotionUI() {
  if (!desktopNotionSync) return;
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
    } else if (notionAuthMode === "token") {
      action = "token";
      if (input) {
        payload.token = input.value;
        input.value = "";
      }
    } else if (notionStatus.authorization) action = "finishOAuth";
    form.querySelector("[data-notion-submit]").disabled = true;
    form.setAttribute("aria-busy", "true");
    if (!await flushSave()) {
      form.querySelector("[data-notion-submit]").disabled = false;
      form.removeAttribute("aria-busy");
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
