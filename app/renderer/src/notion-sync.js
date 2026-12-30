const desktopNotionSync = window.personalTaskTrack?.notionSync;
const notionLabels = { disconnected: "未连接", pending: "待同步", syncing: "同步中", synced: "已同步", error: "同步失败", expired: "需重连" };
const notionErrors = {
  NOTION_BATCH_INCOMPLETE: "另一台设备的上传还没完成。本机未接收这批更改，请先在发送设备核对结果。",
  NOTION_BATCH_STALE: "原文已修改，旧续传已暂停。请保留两份内容，重新核对后再发送。",
  NOTION_RESUME_REQUIRED: "已找到未完成的上传。补齐前会重新核对原文、工作区和云端版本。",
  NOTION_SCOPE_REQUIRED: "这份专页已使用新版接续。请先核对同步范围。",
  NOTION_REQUEST_BLOCKED: "Notion 已阻止请求，自动重试已暂停。请检查连接权限。",
  NOTION_LOCAL_LINK: "内容含本机绝对路径或疑似凭证。请移除后重新核对。",
  NOTION_STORAGE_FULL: "本机空间不足，接收记录尚未确认。释放空间后请先核对同步结果。",
  NOTION_ROW_MOVED: "记录已移出原同步表。请恢复原位置后再核对。",
  NOTION_EXCESS_ACCESS: "检测到专页以外的访问权限。请在 Notion 中缩小授权范围，再连接原专页。",
  NOTION_NODE_MISSING: "所选下一步不在所选处理树中。请核对基础版本。",
  NOTION_NETWORK: "网络连接失败。待同步更改已保留，可重试。",
  NOTION_UNAUTHORIZED: "请恢复原工作区与目标页面的授权。待同步更改已保留。",
  NOTION_FORBIDDEN: "请在 Notion 中为集成启用读取、插入和修改内容的权限。",
  NOTION_NOT_FOUND: "无法访问目标页面或同步记录。请确认集成仍有权限，再重试。",
  NOTION_OAUTH_UNAVAILABLE: "原授权服务不可用。请配置 OAuth 应用后重新登录，或使用内部集成令牌。",
  NOTION_OAUTH_CANCELLED: "已取消 Notion 授权。可重新登录或改用系统浏览器。",
  NOTION_OAUTH_PORT_BUSY: "本机回调端口已被占用。请在 Loop 内登录，或更换端口并更新 Notion 中登记的回调地址。",
  NOTION_OAUTH_APP_INVALID: "请检查 Client ID、Client Secret 和回调地址。地址需使用 http://127.0.0.1 加端口和路径，并与 Notion 登记的一致。",
  NOTION_OAUTH_BROWSER_REQUIRED: "当前登录方式需要在系统浏览器中完成。请改用系统浏览器登录。",
  NOTION_INVALID_RESPONSE: "无法验证 Notion 返回的信息。请重试。",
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
  if (notionStatus.status === "synced" && notionStatus.conflictCount) return `待处理冲突 ${notionStatus.conflictCount} 项`;
  if (notionStatus.status === "synced" && notionWorkspacePending) return "待载入";
  if (notionStatus.status === "pending" && notionStatus.pendingCount > 0) return `待同步 ${notionStatus.pendingCount} 项`;
  return notionLabels[notionStatus.status] || notionLabels.disconnected;
}

function notionPrimary() {
  const { connection, status, busy, protected: locked } = notionStatus;
  if (!connection) return notionButton("connect", "连接 Notion", "primary", busy || locked);
  if (notionStatus.problem === "NOTION_RATE_LIMITED" && notionStatus.retryAt > Date.now())
    return notionButton("sync", "等待限流结束", "", true);
  if (status === "syncing") return notionButton("pause", "暂停同步");
  if (status === "expired") return notionButton("reconnect", "重新连接", "primary", busy || locked);
  if (["NOTION_FORBIDDEN", "NOTION_NOT_FOUND", "NOTION_REQUEST_BLOCKED"].includes(notionStatus.problem))
    return notionButton("open", "打开原页面检查权限", "primary") + notionButton("verify", "检查原授权与专页", "", busy || locked);
  if (notionStatus.recovery?.receiving) return notionButton("receive", "重试接收", "primary", busy || locked);
  if (["NOTION_ENCRYPTION_UNAVAILABLE", "NOTION_STORAGE_FULL", "NOTION_ROW_MOVED"].includes(notionStatus.problem))
    return notionButton("verify", "重新检查", "primary", busy || locked);
  if (notionStatus.problem === "NOTION_BATCH_STALE") return notionButton("replan", "重新核对当前内容", "primary", busy || locked);
  if (notionStatus.problem === "NOTION_RESUME_REQUIRED") return notionButton("resume", "补齐并核对", "primary", busy || locked);
  if (notionStatus.recovery?.operations) return notionButton("verify", "只核对结果", "primary", busy || locked);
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
  if (notionStatus.pendingCount > 0) rows.push(["本机待同步", notionStatus.pendingCount + " 项"]);
  if (notionStatus.recovery?.operations) rows.push(["待核对写入", notionStatus.recovery.operations + " 项"]);
  if (notionWorkspacePending || notionStatus.recovery?.receiving) rows.push(["云端更新", "待应用"]);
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
      : "连接后先预览任务、分组与知识笔记的变更，确认后开始同步。"}</span>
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

function notionScopeText() {
  const base = "同步全部任务、速记、处理树、分组、节点状态、处理历史、最近删除、冲突版本和笔记原文。";
  const extended = !notionStatus.connection || notionStatus.connection.extended;
  return base + (extended ? "包括今日重点、日程时段、处理流模板与接续位置。" : "今日重点、时段、模板与接续位置尚未启用。")
    + "附件文件、绑定路径和检测到敏感内容的处理历史留在本机。断开后云端副本仍保留。";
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
    <div class="srow"><div class="l"><b>同步范围</b><span data-notion-scope>${notionScopeText()}</span></div></div>
    <div data-notion-followup>${notionFollowup()}</div>
  `);
}

function notionFollowup() {
  const actions = [];
  if (notionWorkspacePending) actions.push(notionButton("load", "载入云端更新", "", notionWorkspaceApplying));
  if (notionStatus.connection) {
    actions.push(notionButton("pending", "核对待同步内容", "", notionStatus.busy));
    if (notionStatus.connection.extended) actions.push(notionButton("continue", "跨端接续", "", notionStatus.busy));
    if (!notionStatus.connection.extended) actions.push(notionButton("extend", "核对新版同步范围"));
    actions.push(notionButton("receive", "只接收", "", notionStatus.busy || notionStatus.status === "expired" ||
      notionStatus.problem === "NOTION_RATE_LIMITED" && notionStatus.retryAt > Date.now()));
    actions.push(notionButton("history", "同步记录"));
    actions.push(notionButton("views", "Notion 查看"));
  }
  if (notionStatus.hasConflicts) actions.push(notionButton("conflicts", notionStatus.conflictCount ? `同步冲突（${notionStatus.conflictCount}）` : "冲突记录"));
  return actions.length ? `<div class="srow notion-actions">${actions.join("")}</div>` : "";
}

function notionNeedsFooterAttention() {
  return ["error", "expired"].includes(notionStatus.status) || notionStatus.conflictCount > 0
    || notionWorkspacePending || notionStatus.recovery?.receiving || notionStatus.recovery?.operations > 0
    || (notionStatus.preferences.hours === 0 && notionStatus.pendingCount > 0);
}

function notionSideLabel() {
  if (notionStatus.status === "synced" && notionStatus.conflictCount) return "有冲突";
  if (notionStatus.status === "synced" && notionWorkspacePending) return "待载入";
  return notionLabels[notionStatus.status] || notionLabels.disconnected;
}

function renderNotionNavigation() {
  if (!desktopNotionSync || !notionNeedsFooterAttention()) return "";
  return `<div class="notion-nav" data-notion-attention>
    <button class="nav-button" type="button" id="notion-side" data-notion-action="side" aria-haspopup="dialog" aria-expanded="false" aria-label="Notion 同步 · ${escAttr(notionLabel())}">
      ${shellIcon("notionCloud")}<span class="notion-brand">Notion</span><span data-notion-side-label>${esc(notionSideLabel())}</span>
    </button>
    <button class="icon-button" type="button" data-notion-action="settings" title="Notion 同步设置" aria-label="Notion 同步设置">${shellIcon("more")}</button>
  </div>`;
}

let notionRetryRefresh;
function refreshNotionSurfaces() {
  clearTimeout(notionRetryRefresh);
  const remaining = notionStatus.retryAt - Date.now();
  if (notionStatus.problem === "NOTION_RATE_LIMITED" && remaining > 0)
    notionRetryRefresh = setTimeout(refreshNotionSurfaces, Math.min(remaining + 50, 2147483647));
  for (const status of document.querySelectorAll?.("[data-resource-note-sync]") || []) status.textContent = "Notion " + notionLabel();
  // The status event can arrive after the navigation was rendered.
  const nav = document.querySelector("#primary-navigation");
  const existing = nav?.querySelector(".notion-nav");
  const popoverOpen = document.querySelector("#notion-popover")?.matches(":popover-open");
  if (!existing && notionNeedsFooterAttention()) {
    nav?.querySelector(".nav-bottom")?.insertAdjacentHTML("beforebegin", renderNotionNavigation());
  } else if (existing && !notionNeedsFooterAttention() && !popoverOpen && !existing.contains(document.activeElement)) {
    existing.remove();
  }
  const scope = document.querySelector("[data-notion-scope]");
  if (scope) scope.textContent = notionScopeText();
  const label = document.querySelector("[data-notion-side-label]");
  if (label) {
    label.textContent = notionSideLabel();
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
  state.knowledgeOpen = false;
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

function notionHandoffTarget(task, { noteId, nodeId }) {
  // Resolve against the current task, including explicit removals and deleted notes.
  const note = noteId && knowledgeTaskNotes(task).find(item => item.id === noteId);
  const node = nodeId && findNode(task.nodes, nodeId);
  return { note, node };
}

function notionCurrentHandoff(task) {
  const location = workspaceLocation();
  if (location?.taskId !== task.id) return {};
  // Settings hides the task canvas. Its active tab still belongs to this task.
  const key = location.route === "settings" && location.pane !== "notes"
    ? taskUnifiedCanvasState(task)?.activeKey || resourceQuickItem(task)?.key
    : location.resourceKey;
  return notionHandoffTarget(task, {
    noteId: key ? resourceNote(key)?.id : location.noteId,
    nodeId: location.nodeId,
  });
}

function openNotionContinuity(message = "") {
  document.querySelector("#notion-popover")?.hidePopover();
  const task = state.tasks.find(item => item.id === state.activeTaskId);
  const items = state.tasks.filter(item => LoopTaskClosure.continuation(item)?.target === "desktop")
    .sort((a, b) => Date.parse(b.continuation.at) - Date.parse(a.continuation.at));
  const receive = items.map(item => {
    const place = LoopTaskClosure.continuation(item);
    const { note, node } = notionHandoffTarget(item, place);
    const label = note ? "笔记「" + resourceNoteTitle(note) + "」"
      : place.noteId ? "原笔记不可用，" + (node ? "打开节点「" + node.title + "」" : "打开事项")
      : node?.title || (place.nodeId ? "原节点不可用，可打开事项" : notionStamp(place.at));
    return `<button class="set-btn" type="button" data-notion-action="go-to" data-task="${escAttr(item.id)}">${esc(item.title || "未命名事项")} · ${esc(label)}</button>`;
  }).join("");
  const target = notionStatus.connection.parent;
  const { note, node } = task ? notionCurrentHandoff(task) : {};
  const destination = note ? "笔记「" + resourceNoteTitle(note) + "」" : node ? "节点「" + node.title + "」" : "当前事项";
  shellKnowledgeDialog("跨端接续", `<div class="notion-dialog-content" data-notion-handoff="${escAttr(task?.id || "")}">
    <div class="notion-handoff-heading"><h3>在电脑继续</h3>
      ${notionButton("handoff-receive", notionWorkspacePending ? "载入更新" : "只接收更新")}</div>
    <p data-notion-dialog-status role="status">${esc(message)}</p>
    <div class="notion-actions">${receive || "<p>暂无接续。接收会载入专页上的更改，不会上传本机改动。</p>"}</div>
    ${task ? `<div class="notion-handoff-send"><h3>接着处理「${esc(task.title)}」</h3>
    <p>接续位置为${esc(destination)}。发送会将全部待传改动同步到「${esc(target.title)}」，有页面权限的人也能看到。另一台设备接收后才能继续。</p>
    <div class="notion-actions">${notionButton("to-phone", "在手机继续")}${notionButton("to-tablet", "在 iPad 继续")}</div></div>` : ""}
    </div>`,
    '<button class="button" type="button" data-action="close-dialog">关闭</button>', 490, notionDialogFocus("continue"));
}

async function receiveNotionHandoff(button, handoff) {
  const status = handoff.querySelector("[data-notion-dialog-status]");
  const previous = notionStatus.latestAttempt?.finishedAt;
  let message = "已载入接续更新。";
  if (!notionWorkspacePending) {
    if (notionStatus.recovery?.operations) {
      status.textContent = "上次上传尚未确认，请先在同步设置核对结果。";
      return;
    }
    if (notionStatus.busy || notionStatus.protected || notionStatus.status === "expired" || notionStatus.retryAt > Date.now()) {
      status.textContent = notionMessage(notionStatus.problem) || "暂时无法接收，请在同步设置核对当前状态。";
      return;
    }
    status.textContent = "正在接收专页更新…";
    const result = await runNotionDialogAction(button, "receive", undefined, true);
    if (!result || result.actionError || !handoff.isConnected) return;
    if (result.problem || !["synced", "pending"].includes(result.status)) {
      status.textContent = notionMessage(result.problem) || "本次接收未完成，请稍后重试。";
      return;
    }
    const attempt = result.latestAttempt;
    if (attempt?.trigger !== "receive" || attempt.finishedAt === previous || attempt.outcome === "interrupted") {
      status.textContent = "接收未完成，请核对同步状态后重试。";
      return;
    }
    message = result.conflictCount ? "有冲突需要在同步设置中核对，两份内容均已保留。"
      : notionWorkspacePending ? "已接收专页更新，本机改动未上传。"
      : "本次没有可载入的新内容。";
  }
  try {
    await applyNotionWorkspace();
  } catch {
    status.textContent = "本机载入失败，请重试。";
    if (notionWorkspacePending) button.textContent = "重新载入";
    return;
  }
  if (!handoff.isConnected) return;
  if (notionWorkspacePending || notionWorkspaceApplying) {
    status.textContent = "更新已保存在本机。请先完成当前操作，再载入更新。";
    button.textContent = "载入更新";
    return;
  }
  openNotionContinuity(message);
  document.querySelector('[data-notion-action="handoff-receive"]')?.focus({ preventScroll: true });
}

function openNotionConnect(reconnect = false, opener = null) {
  notionActionError = "";
  notionAuthMode = notionStatus.connection?.method !== "token" ? "oauth" : "token";
  document.querySelector("#notion-popover")?.hidePopover();
  shellKnowledgeDialog(reconnect ? "重新连接 Notion" : "连接 Notion", `
    <form class="notion-form" data-notion-dialog data-reconnect="${reconnect}">
      <div class="notion-actions" data-notion-modes aria-label="连接方式">
        ${notionButton("mode-oauth", "Notion 授权")}
        ${notionButton("mode-token", "内部集成令牌")}
      </div>
      ${reconnect && notionStatus.connection ? `<p>原绑定 · ${esc(notionStatus.connection.workspace)} · ${esc(notionStatus.connection.parent.title)}</p>` : ""}
      <div data-notion-fields></div>
      <p class="set-inline-status err" data-notion-auth-issue role="status"></p>
      <div class="notion-actions">
        <button type="button" class="button" data-notion-action="browser-login">改用系统浏览器登录</button>
        <button type="button" class="button" data-action="close-dialog">取消</button>
        <button type="button" hidden class="button" data-notion-action="change-target">更改目标</button>
        <button type="submit" class="button primary" data-notion-submit></button></div>
    </form>`, "", 518, opener?.closest("[data-notion-account]")
      ? `[data-notion-account] [data-notion-action="${reconnect ? "reconnect" : "connect"}"]` : "#notion-side");
  refreshNotionAuthorization();
}

function notionLocateButton(record, previewId = "") {
  if (!["task", "note"].includes(record?.kind) || !/^[a-f0-9]{64}$/.test(record.key)) return "";
  const label = record.kind === "task" ? "任务" : "笔记";
  const first = record.count > 1 ? "首条" : "";
  return `<button class="set-btn" type="button" data-notion-action="locate" data-notion-key="${record.key}"
    data-preview-id="${escAttr(previewId)}">定位${first}${label}</button>`;
}

const notionRecordLabels = { task: "任务", note: "笔记", archive: "最近删除", group: "分组", state: "节点状态",
  template: "模板", history: "处理历史", plan: "日程", conflict: "冲突记录" };

async function openNotionPending() {
  document.querySelector("#notion-popover")?.hidePopover();
  shellKnowledgeDialog("核对待同步内容", `<div class="notion-dialog-content notion-pending" data-notion-pending>
    <div data-notion-summary></div><p role="status" data-notion-dialog-status>正在核对本机改动…</p></div>`,
    notionButton("pending", "重新核对") + '<button class="button" type="button" data-action="close-dialog">关闭</button>',
    490, notionDialogFocus("pending"));
  const dialog = document.querySelector("[data-notion-pending]");
  const status = dialog.querySelector("[data-notion-dialog-status]");
  const refresh = dialog.closest('[role="dialog"]').querySelector('[data-notion-action="pending"]');
  const result = await runNotionDialogAction(refresh, "pending", undefined, true);
  if (!dialog.isConnected || !result?.pending) return;
  const { groups, total, protectedCount } = result.pending;
  const changes = { added: "新增", edited: "修改", removed: "删除", verify: "待核对" };
  const rows = groups.map(group => {
    const counts = Object.entries(changes).filter(([key]) => group[key]).map(([key, name]) => name + " " + group[key]);
    return `<li><div><b>${notionRecordLabels[group.kind] || "其他"} · ${group.count} 项</b>
      <span>${counts.join(" · ")}${group.protected ? " · 需检查 " + group.protected : ""}</span></div>
      ${notionLocateButton(group)}</li>`;
  }).join("");
  dialog.querySelector("[data-notion-summary]").innerHTML = `<p>本机有 <b>${total} 项</b>待同步到「${esc(result.connection.parent.title)}」。</p>
    ${rows ? `<ul>${rows}</ul>` : ""}
    ${localNotionHistoryNotice(result.pending)}
    ${protectedCount ? `<p role="alert">${protectedCount} 项含本机路径或疑似凭证，上传会暂停。定位时优先打开需要检查的内容。</p>` : ""}
    <p>仅对比本机与上次同步的记录。核对不会读写 Notion，实际同步时还会检查云端改动和冲突。</p>`;
  status.textContent = "";
}

function localNotionHistoryNotice({ localHistoryCount }) {
  return localHistoryCount ? `<p>另有 ${localHistoryCount} 条处理历史含本机路径或疑似凭证，仅保留在这台设备上。</p>` : "";
}

function notionProtectedPreview(preview) {
  if (!preview.protectedCount) return "";
  const rows = preview.protectedGroups.map(group => `<div class="notion-actions">
    <span>${notionRecordLabels[group.kind] || "其他"} · ${group.count} 项</span>${notionLocateButton(group, preview.id)}</div>`);
  return `<p role="alert">有 ${preview.protectedCount} 项含本机路径或疑似凭证。请在本机修正后重新预览。</p>
    <div class="notion-actions">${rows.join("")}</div>${preview.protectedGroups.some(group => group.key) ? "<p>定位会退出本次连接，不会上传内容。</p>" : ""}`;
}

function notionOAuthFields(waiting, reconnect) {
  const { oauthApp, oauthConfigured, oauthMode, authorizationTransport } = notionStatus;
  if (waiting) return authorizationTransport === "browser"
    ? '<p role="status">请在系统浏览器中完成 Notion 授权，然后返回 Loop。</p>'
    : '<p role="status">正在 Loop 内完成 Notion 授权…</p><p>如果 Google 或 Apple 登录受限，可改用系统浏览器。</p>';
  const guide = (oauthMode === "relay" ? "将在系统浏览器中授权。" : "") + (reconnect
    ? "请重新授权原工作区和父页面。恢复连接后将立即同步。"
    : "只授权一个私有父页面。首次同步先预览，确认后才会写入。");
  const config = oauthApp?.managed
    ? "<p>OAuth 应用由当前环境提供。</p>"
    : `<details class="notion-oauth-app" ${oauthConfigured ? "" : "open"}>
        <summary>${oauthApp?.clientId ? "修改 OAuth 应用配置" : "配置 Notion OAuth 应用"}</summary>
        <div class="notion-oauth-fields">
          <p>在 Notion 开发者门户创建 OAuth 应用，登记下方回调地址。凭据仅在本机加密保存。</p>
          <label for="notion-client-id">Client ID</label>
          <input class="field" id="notion-client-id" name="clientId" autocomplete="off" spellcheck="false" value="${escAttr(oauthApp?.clientId || "")}">
          <label for="notion-client-secret">Client Secret</label>
          <input class="field" id="notion-client-secret" name="clientSecret" type="password" autocomplete="off" spellcheck="false"
            placeholder="${oauthApp?.clientId ? "已加密保存，修改配置时请重新输入" : "输入应用密钥"}">
          <label for="notion-redirect-uri">回调地址</label>
          <div class="notion-oauth-redirect">
            <input class="field" id="notion-redirect-uri" name="redirectUri" autocomplete="off" spellcheck="false" value="${escAttr(oauthApp?.redirectUri || "")}">
            ${notionButton("copy-redirect", "复制")}
          </div>
          <div class="notion-actions"><span role="status" data-notion-config-status></span>${notionButton("save-app", "保存配置")}</div>
        </div>
      </details>`;
  return `<p>${guide}</p>${config}`;
}

async function startNotionLogin(form, transport) {
  if (notionStatus.busy || form.getAttribute("aria-busy") === "true") return;
  const config = form.querySelector(".notion-oauth-app");
  if (config && (!notionStatus.oauthConfigured || form.elements.clientSecret.value
      || form.elements.clientId.value !== notionStatus.oauthApp.clientId
      || form.elements.redirectUri.value !== notionStatus.oauthApp.redirectUri)) {
    config.open = true;
    config.querySelector("[data-notion-config-status]").textContent = "请先填写并保存应用配置。";
    const empty = [...config.querySelectorAll("input")].find(input => !input.value.trim());
    (empty || config.querySelector('[data-notion-action="save-app"]')).focus();
    return;
  }
  await notionCommand("beginOAuth", { transport });
}

async function saveNotionOAuthApp(form) {
  if (form.getAttribute("aria-busy") === "true") return;
  const { clientId, clientSecret, redirectUri } = form.elements;
  form.setAttribute("aria-busy", "true");
  refreshNotionAuthorization();
  const result = await notionCommand("saveOAuthApp", {
    clientId: clientId.value, clientSecret: clientSecret.value, redirectUri: redirectUri.value,
  });
  form.removeAttribute("aria-busy");
  refreshNotionAuthorization();
  if (!result.actionError && form.isConnected) {
    clientSecret.value = "";
    form.elements.clientId.value = result.oauthApp.clientId;
    form.elements.redirectUri.value = result.oauthApp.redirectUri;
    form.querySelector(".notion-oauth-app").open = false;
    form.querySelector("[data-notion-auth-issue]").textContent = "配置已加密保存，可以登录 Notion。";
    form.querySelector("[data-notion-submit]").focus();
  }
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
  const browser = form.querySelector('[data-notion-action="browser-login"]');
  browser.hidden = Boolean(preview || authorized || notionAuthMode !== "oauth" || notionStatus.oauthMode === "relay"
    || notionStatus.authorizationTransport === "browser");
  browser.disabled = busy || notionStatus.busy;
  const change = form.querySelector('[data-notion-action="change-target"]');
  change.hidden = !preview;
  change.disabled = busy || notionStatus.busy;
  for (const button of form.querySelectorAll('[data-notion-action^="mode-"]')) {
    button.setAttribute("aria-pressed", button.dataset.notionAction === "mode-" + notionAuthMode);
    button.disabled = busy || notionStatus.busy;
  }
  const parent = reconnect ? "<p>恢复连接会核对原工作区和父页面，并立即同步待处理的改动。</p>"
    : `<label for="notion-parent">目标父页面</label>
    ${authorized?.pages?.length ? `<select id="notion-parent-picker" class="field" aria-label="已授权页面"><option value="">选择页面或输入链接</option>
      ${authorized.pages.map(page => `<option value="${escAttr(page.id)}">${esc(page.title)}</option>`).join("")}</select>` : ""}
    <input id="notion-parent" class="field" name="parent" autocomplete="off" placeholder="Notion 页面链接或 ID" required>
    <p>下一步只读预览，暂不绑定或写入。确认后才会同步到这个页面。</p>`;
  const content = notionAuthMode === "token"
    ? tokenReady ? `<p>已验证内部集成令牌。</p>${parent}`
      : `<p>建议为 Loop 单独创建内部集成，只连接一个私有父页面，授予读取、插入和更新内容权限。令牌由本机系统加密保存。</p>
      <label for="notion-token">Internal Integration Token</label>
      <input id="notion-token" class="field" name="token" type="password" autocomplete="off" spellcheck="false" required>${parent}`
    : authorized ? `<p>已授权 · ${esc(authorized.workspace || "Notion")}${reconnect ? "" : " · 尚未绑定"}</p>${parent}`
      : notionOAuthFields(waiting, reconnect);
  const fields = form.querySelector("[data-notion-fields]");
  const markup = preview ? `
    <section class="notion-preview" aria-labelledby="notion-preview-title" data-notion-preview="${escAttr(preview.id)}">
      <h3 id="notion-preview-title" tabindex="-1">首次同步预览</h3>
      <p>当前为只读预览。点击「确认并开始同步」后，Loop 才会绑定父页面并双向写入。</p>
      <dl><dt>工作区</dt><dd>${esc(preview.workspace || "Notion")}</dd>
        <dt>目标父页面</dt><dd>${esc(preview.parent.title)} <small>· ${esc(preview.parent.id.slice(-8))}</small>
          ${preview.parent.ancestorId ? `<small>上级页面 · ${esc(preview.parent.ancestorTitle || preview.parent.ancestorId.slice(-8))}</small>` : ""}</dd>
        <dt>预计上传</dt><dd>${preview.uploads} 项 <small>任务 ${preview.breakdown.tasks} · 笔记 ${preview.breakdown.notes} · 其他 ${preview.breakdown.other}</small></dd>
        <dt>预计下载</dt><dd>${preview.downloads} 项 · 可能冲突 ${preview.conflicts} 项</dd>
        <dt>其中</dt><dd>删除 ${preview.deletions} 项 · 恢复 ${preview.restores} 项</dd>
        ${preview.protectedCount && !preview.localLinks ? "" : `<dt>本机链接</dt><dd>检测到 ${preview.localLinks} 处疑似本机引用</dd>`}</dl>
      ${notionProtectedPreview(preview)}
      <label class="notion-backup"><input type="checkbox" name="backup"> 同步前创建本机保护快照（不含外部文件）</label>
      ${localNotionHistoryNotice(preview)}
      <p>将同步全部任务、速记、处理树、分组、今日重点、日程时段、模板、节点状态、历史、回收站及笔记原文。请先升级其他设备，旧版无法读取新版批次。有目标页访问权限的人可能看到这些内容。</p>
      <p>请核对专页及子页面的共享范围。Loop 无法列出全部授权。附件与绑定路径留在本机，正文中的相对链接会上传。</p>
    </section>` : content;
  if (fields.notionMarkup !== markup) {
    const backup = form.elements.backup?.checked;
    updateNotionMarkup(fields, markup);
    if (preview && backup) form.elements.backup.checked = true;
  }
  for (const control of form.querySelectorAll(".notion-oauth-fields input, .notion-oauth-fields button")) {
    control.disabled = busy || notionStatus.busy;
  }
  if (preview) form.elements.backup.disabled = busy || notionStatus.busy;
  const submit = form.querySelector("[data-notion-submit]");
  submit.disabled = Boolean(notionStatus.busy || waiting || busy || preview?.protectedCount);
  submit.textContent = busy ? "正在核对…" : preview ? "确认并开始同步" : notionAuthMode === "token" || authorized
    ? reconnect ? "恢复连接并同步" : "预览首次同步" : waiting ? "等待授权…" : "登录 Notion";
  const issue = form.querySelector("[data-notion-auth-issue]");
  const error = notionActionError || (notionAuthMode === "oauth" && !authorized &&
    (notionStatus.authorizationError || notionStatus.oauthApp?.error));
  issue.classList.toggle("err", Boolean(error));
  issue.textContent = error === "NOTION_NETWORK" && notionStatus.authorizationError
    ? "无法连接 Notion，请检查网络后重新登录。" : notionMessage(error);
  if (error === "NOTION_OAUTH_APP_INVALID" && form.querySelector(".notion-oauth-app")) {
    form.querySelector(".notion-oauth-app").open = true;
  }
  if (waiting) form.dataset.waiting = "true";
  else if (form.dataset.waiting) {
    delete form.dataset.waiting;
    (form.querySelector("#notion-parent-picker, #notion-parent") || submit).focus({ preventScroll: true });
  }
}

function closeNotionAuthorization() {
  void notionCommand("cancelAuthorization");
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
    const data = LoopNodeStates.migrateDuplicateBuiltInStates(await desktopStorage.read());
    if (!data?.tasks || pendingPayload || saveInFlight || nodeNoteDrafts.size || focusIsEditing()
      || fingerprint !== lastWrittenPayloadFingerprint || taskShareCommitBusy) return;
    const watches = new Set(knowledgeAllDocuments().filter(item => item.knowledgeNote?.filePath).map(item => item.knowledgeNote.noteId || item.id));
    const tasks = normalizeTasks(data.tasks, data.knowledgeDocuments);
    const documents = knowledgeDocument.normalizeDocuments(data.knowledgeDocuments, tasks);
    invalidateCloudReplacedEditors([...tasks, ...documents]);
    state.tasks = tasks;
    state.dayPlans = LoopTaskClosure.normalizeDayPlans(data.dayPlans);
    state.taskTemplates = LoopTaskTemplates.normalize(data.taskTemplates);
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
  replan: "重新核对", verify: "核对结果", resume: "补齐上传", receive: "只接收", retry: "自动重试", binding: "首次同步", reconnect: "重连同步", resolution: "处理冲突" };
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
    const locate = notionLocateButton(entry.record);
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
    <div class="notion-actions">${notionButton("view-tasks", "任务看板")}${notionButton("view-notes", "知识笔记")}${notionStatus.connection?.extended ? notionButton("view-inbox", "Loop 收件箱") : ""}${notionButton("open-database", "打开同步数据库")}</div>
    <p>从 Notion 收需求时，在「Loop 收件箱」新建一行，类型选 inbox。Loop 会按原页面接收为一条速记。</p><p>也可在数据库中新建看板，筛选 Type 为 task 并按 Status 分组。知识笔记使用表格视图，筛选 Type 为 note。两个视图均可排除 Deleted。</p>
    <p class="set-inline-status" data-notion-dialog-status role="status"></p></div>`,
  '<button class="button" type="button" data-action="close-dialog">关闭</button>', 490, notionDialogFocus("views"));
}

const notionConflictFields = [
  ["title", "标题"], ["status", "状态"], ["priority", "优先级"], ["groupId", "分组 ID"], ["deadlineAt", "截止时间"],
  ["description", "描述"], ["hypothesis", "假设"], ["conclusion", "结论"], ["notes", "正文"], ["knowledgeNoteIds", "知识笔记关联"],
  ["plannedDate", "安排日期"], ["blockedReason", "等待原因"], ["blockedFollowUpAt", "下次跟进"], ["nextActionNodeIds", "下一步"],
];

function notionFieldText(value, field) {
  if (field === "slots" && Array.isArray(value)) return value.map(slot => slot.start + "–" + slot.end + " " + slot.title).join("\n") || "空";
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
    const kind = variants[0].kind;
    const candidates = kind === "plan" ? [["focus", "今日重点"], ["slots", "日程时段"]]
      : ["task", "note"].includes(kind) ? notionConflictFields : [];
    const fieldValue = (item, field) => field === "blockedFollowUpAt"
      ? [item.value?.blockedFollowUpAt, item.value?.blockedFollowUpTime].filter(Boolean).join(" ")
      : field === "nextActionNodeIds" ? item.value?.nextActionNodeIds || [item.value?.nextActionNodeId].filter(Boolean) : item.value?.[field];
    const comparison = candidates.filter(([field]) =>
      JSON.stringify(fieldValue(variants[0], field)) !== JSON.stringify(fieldValue(variants[1], field)));
    const labels = variants.map((item, index) => {
      const source = [0, 1].includes(conflict.remoteIndex) ? (index === conflict.remoteIndex ? "当时云端" : "当时本地") : "来源未记录";
      const time = item.value?.updatedAt;
      return "版本" + (index ? "二" : "一") + " · " + source + (Number.isFinite(Date.parse(time)) ? " · " + notionStamp(time) : "");
    });
    const canMerge = !resolved && variants.every(item => item.value);
    const fields = comparison.map(([field, label]) => {
      const values = variants.map(item => item.value ? notionFieldText(fieldValue(item, field), field) : "记录已删除");
      const picker = canMerge && (["task", "plan"].includes(kind) || ["title", "notes"].includes(field))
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
    const status = dialog.querySelector("[data-notion-dialog-status], [data-notion-auth-issue]");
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
    const handoff = button.closest("[data-notion-handoff]");
    if (handoff && handoff.closest('[role="dialog"]')?.getAttribute("aria-busy") === "true") return;
    if (handoff && action === "handoff-receive") {
      await receiveNotionHandoff(button, handoff);
      return;
    }
    if (handoff && (notionWorkspacePending || notionWorkspaceApplying)) {
      handoff.querySelector('[data-notion-action="handoff-receive"]').textContent = "载入更新";
      handoff.querySelector("[data-notion-dialog-status]").textContent = "有新的云端更改，请先载入更新。";
      return;
    }
    if (action === "side") {
      if (notionStatus.connection || !notionStatus.encryption) openNotionPopover(button);
      else openNotionConnect(false, button);
    } else if (action === "settings") openNotionSettings();
    else if (action === "connect" || action === "reconnect") openNotionConnect(action === "reconnect", button);
    else if (action === "browser-login") await startNotionLogin(button.form, "browser");
    else if (action === "save-app") await saveNotionOAuthApp(button.form);
    else if (action === "copy-redirect") {
      const field = button.form.elements.redirectUri;
      const hint = button.form.querySelector("[data-notion-config-status]");
      try {
        await navigator.clipboard.writeText(field.value.trim());
        hint.textContent = "已复制，请粘贴到 Notion 的回调地址。";
      } catch {
        field.select();
        hint.textContent = "已选中回调地址，请手动复制。";
      }
    } else if (action === "mode-token" || action === "mode-oauth") {
      notionAuthMode = action.slice(5);
      await notionCommand("cancelAuthorization");
      refreshNotionAuthorization();
    } else if (action === "change-target") {
      const result = await notionCommand("changeTarget");
      if (!result.actionError) document.querySelector("#notion-parent")?.focus({ preventScroll: true });
    } else if (action === "disconnect") {
      shellKnowledgeDialog("断开 Notion 同步？", '<p class="knowledge-dialog-copy">Loop 将停止同步。本机待传及未确认记录会保留，重新连接原专页后可核对。Notion 中已有副本仍保留。若要撤销共享访问，请在 Notion 中移除连接。</p>',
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
    } else if (action === "pending") {
      await openNotionPending();
    } else if (action === "history") {
      const result = await notionCommand("history");
      if (result.attempts) openNotionHistory(result.attempts);
    } else if (action === "views") openNotionViews();
    else if (["view-tasks", "view-notes", "view-inbox"].includes(action)) await runNotionDialogAction(button, "view", { mode: action.slice(5) });
    else if (action === "open-database") await runNotionDialogAction(button, "openDatabase");
    else if (action === "locate") {
      const result = await runNotionDialogAction(button, "locate", {
        key: button.dataset.notionKey, previewId: button.dataset.previewId,
        pending: Boolean(button.closest("[data-notion-pending]")),
      }, true);
      if (!result || result.actionError || !button.isConnected) return;
      if (result.taskId && state.tasks.some(task => task.id === result.taskId)) {
        shellCloseOverlay({ restoreFocus: false });
        openTaskFromGlobalList(result.taskId);
      } else if (result.noteId && resourceNote(resourceNoteKey(result.noteId))) {
        openResourceWorkbench(resourceNoteKey(result.noteId));
      } else {
        const status = button.closest("[role='dialog']").querySelector("[data-notion-dialog-status], [data-notion-auth-issue]");
        if (status) status.textContent = "此项已变动，请重新核对本机内容。";
      }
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
    } else if (action === "continue") openNotionContinuity();
    else if (action === "go-to") {
      const task = state.tasks.find(item => item.id === button.dataset.task);
      const place = LoopTaskClosure.continuation(task);
      if (place?.target !== "desktop") return;
      if (!await flushSave()) {
        handoff.querySelector("[data-notion-dialog-status]").textContent = "本地更改尚未保存。请重试保存后继续。";
        return;
      }
      const { note, node } = notionHandoffTarget(task, place);
      const position = LoopWorkspaceSession.normalizePosition({ route: "tasks", taskId: task.id, groupId: task.groupId,
        taskFilter: "all", nodeId: node?.id || "",
        resourceSplit: Boolean(note), resourceKey: note ? resourceNoteKey(note.id) : "" });
      shellCloseOverlay();
      resumeWorkPosition(position);
    } else if (action === "to-phone" || action === "to-tablet") {
      const task = state.tasks.find(item => item.id === state.activeTaskId);
      if (!task || task.id !== handoff?.dataset.notionHandoff || notionStatus.busy) return;
      const status = handoff.querySelector("[data-notion-dialog-status]");
      if (notionStatus.protected || notionStatus.status === "expired" || !notionStatus.connection?.extended) {
        status.textContent = notionMessage(notionStatus.problem) || "请在同步设置中核对连接和工作区状态。";
        return;
      }
      const previous = notionStatus.latestAttempt?.finishedAt;
      const { note, node } = notionCurrentHandoff(task);
      const at = new Date().toISOString();
      task.continuation = { at, target: action.slice(3), nodeId: node?.id || "", noteId: note?.id || "" };
      task.updatedAt = at;
      save();
      const result = await runNotionDialogAction(button, "sync", undefined, true);
      if (result && !result.actionError && handoff.isConnected) {
        const confirmed = result.status === "synced" && !result.conflictCount && result.latestAttempt?.trigger === "manual"
          && result.latestAttempt.finishedAt !== previous && result.latestAttempt.outcome === "synced";
        const message = confirmed ? "已写入专页，请在另一台设备接收。"
          : "已保存在本机。" + (notionMessage(result.problem) || "请在同步设置核对待传改动和冲突。");
        if (notionWorkspacePending || !notionStatus.connection) status.textContent = message;
        else openNotionContinuity(message);
      }
    } else if (action === "extend") {
      const parent = notionStatus.connection.parent;
      shellKnowledgeDialog("启用跨端接续", '<p class="knowledge-dialog-copy">将把今日重点、日程时段和处理流模板一同同步至「' +
        esc(parent.title) + '」。页面成员可能看到这些内容。请先升级其他设备，旧版无法读取新版批次。启用前会自动创建本机保护快照。</p>',
        '<button class="set-btn ghost" type="button" data-action="close-dialog">取消</button>' +
        notionButton("confirm-extend", "创建快照并启用", "primary"), 460, '[data-notion-action="extend"]');
      document.querySelector('[data-notion-action="confirm-extend"]').dataset.parent = parent.id;
    } else if (action === "confirm-extend") {
      const result = await runNotionDialogAction(button, "extend", { parent: button.dataset.parent }, true);
      if (result && !result.actionError) shellCloseOverlay();
    } else if (action === "pause") await notionCommand("pause");
    else if (["sync", "verify", "receive", "resume", "replan"].includes(action)) {
      if (await flushSave()) {
        await notionCommand(action);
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
    let action;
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
    else return startNotionLogin(form, "window");
    form.querySelector("[data-notion-submit]").disabled = true;
    form.setAttribute("aria-busy", "true");
    refreshNotionAuthorization();
    if (!await flushSave()) {
      form.querySelector("[data-notion-submit]").disabled = false;
      form.removeAttribute("aria-busy");
      refreshNotionAuthorization();
      return;
    }
    if (!form.isConnected) return;
    const result = await notionCommand(action, payload);
    form.removeAttribute("aria-busy");
    refreshNotionAuthorization();
    if (result.preview) form.querySelector("#notion-preview-title")?.focus({ preventScroll: true });
    if (form.isConnected && !result.actionError && result.connection) {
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
