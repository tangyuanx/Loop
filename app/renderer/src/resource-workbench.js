const resourceBridge = window.personalTaskTrack?.knowledgeResources;
const resourceWorkbenchKey = "loop-resource-workbench-v1";
const resourceStored = workspaceReadLocal(resourceWorkbenchKey) || {};
const resourceWorkbench = {
  tabs: Array.isArray(resourceStored.tabs) ? [...new Set(resourceStored.tabs.filter(key => typeof key === "string"))] : [],
  recent: Array.isArray(resourceStored.recent) ? resourceStored.recent.filter(key => typeof key === "string") : [],
  active: typeof resourceStored.active === "string" ? resourceStored.active : "",
  companion: typeof resourceStored.companion === "string" ? resourceStored.companion : "",
  index: typeof resourceStored.index === "boolean" ? resourceStored.index : null,
  links: resourceStored.links || {},
  web: resourceStored.web || {},
};
const resourceLocal = new Map();
const resourceViews = new Map();
const resourceLoads = new Map();
const resourceLocalEditors = new Map();
const resourceDrafts = new Map();
const resourceModes = new Map();
const resourceScrollPositions = new Map();
let resourcePickerBusy = false;
let resourceTabDrag = "";
let resourceTabElements = new Map();
let resourceViewFrame = 0;
let resourceViewPayload = "";
let resourceResizeObserver;
let resourceIndexLoading = false;
let resourceIndexLoaded = false;
let resourceIndexQuery = "";
let resourceIndexFilter = "recent";
let resourceIndexTask = "";
let resourceWorkOmni = "";
let resourceAddressMode = false;
let resourceSplitTaskId = "";
let resourceQuickKey = "";
let resourceQuickRatio = 56;
let resourceListCollapsedAutomatically = false;
const resourceQuickBreakpoint = matchMedia("(max-width: 1360px)");
const startResourceKey = "start";

function saveResourceWorkbench() {
  return workspaceWriteLocal(resourceWorkbenchKey, resourceWorkbench);
}

function resourceWorkbenchVisible() {
  return state.knowledgeOpen || Boolean(resourceQuickItem(shellActiveTask()) && !shellIsWide());
}

function resourceVisibleKey() {
  return state.knowledgeOpen ? resourceWorkbench.active : resourceQuickItem(shellActiveTask())?.key || "";
}

function resourceKeepsView(key) {
  return resourceWorkbench.tabs.includes(key) || resourceQuickKey === key;
}

function resourceIsDisplayed(key) {
  return resourceWorkbenchVisible() && (resourceVisibleKey() === key ||
    state.knowledgeOpen && resourceWorkbench.companion === key);
}

function resourceNoteKey(noteId) { return "note:" + noteId; }

function resourceNote(key) {
  if (!key?.startsWith("note:")) return null;
  const note = knowledgeFindDocument(key.slice(5));
  return note?.knowledgeNote?.isDeleted ? null : note;
}

function resourceWorkbenchNote() {
  return resourceNote(resourceVisibleKey()) || (state.knowledgeOpen && resourceNote(resourceWorkbench.companion)) || null;
}

function resourceWebAddress(value) {
  const raw = String(value || "").trim();
  if (/\s|[\u0000-\u001f]/.test(raw)) return "";
  const explicit = /^https?:\/\//i.test(raw);
  if (!explicit && !/^(?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+[\p{L}\d-]{2,}(?::\d+)?(?:[/?#]|$)/u.test(raw)) return "";
  try {
    const url = new URL(explicit ? raw : "https://" + raw);
    return url.username || url.password ? "" : url.href;
  } catch { return ""; }
}

function resourceDescriptor(key) {
  if (key === startResourceKey) return { key, title: "起始页", kind: "start" };
  const note = resourceNote(key);
  if (note) return { key, title: resourceNoteTitle(note), kind: "note", note };
  if (Object.hasOwn(resourceWorkbench.web, key)) return { kind: "web", ...resourceWorkbench.web[key], ...resourceViews.get(key), key };
  if (key?.startsWith("local_")) {
    return { key, title: "本地文件", kind: "local", local: true, ...resourceLocal.get(key), ...resourceViews.get(key) };
  }
  return null;
}

function resourceNoteTitle(note) {
  if (state.tasks.includes(note)) return note.knowledgeNote.title?.trim() || LoopKnowledgeCore.noteTitle(note);
  return note.title?.trim() || LoopKnowledgeCore.noteTitle(note);
}

function resourceCatalog() {
  const notes = knowledgeNotes().filter(note => state.knowledgeDocuments.includes(note) || note.notes?.trim() || note.knowledgeNote?.filePath);
  return [...notes.map(note => resourceDescriptor(resourceNoteKey(note.id))),
    ...[...resourceLocal.keys()].map(resourceDescriptor),
    ...Object.keys(resourceWorkbench.web).filter(key => resourceWorkbench.web[key].favorite || resourceWorkbench.links[key]?.length || resourceWorkbench.recent.includes(key)).map(resourceDescriptor)];
}

function resourceLinkedTasks(key) {
  const note = resourceNote(key);
  return state.tasks.filter(task => !shellTaskIsNote(task) && (note
    ? knowledgeDocument.taskNoteIds(task, state.knowledgeDocuments).includes(note.id)
    : resourceWorkbench.links[key]?.includes(task.id)));
}

function resourceTaskItems(task) {
  if (!task) return [];
  return [...knowledgeTaskNotes(task).map(note => resourceNoteKey(note.id)),
    ...Object.keys(resourceWorkbench.links).filter(key => resourceWorkbench.links[key].includes(task.id))].map(resourceDescriptor).filter(Boolean);
}

function resourceQuickItem(task, items) {
  return task && !shellTaskIsNote(task) && resourceSplitTaskId === task.id
    ? (items || resourceTaskItems(task)).find(item => item.key === resourceQuickKey) || null : null;
}

function renderTaskMaterialAdd(task, empty = false) {
  return `<button type="button" class="${empty ? "pd task-material-empty-add" : "icon-button task-material-add"}"
    data-resource-action="task-add" data-task-id="${escAttr(task.id)}" aria-haspopup="dialog" aria-label="添加关联资料" title="添加关联资料">
    ${shellIcon("plus")}${empty ? "<span>资料</span>" : ""}</button>`;
}

function renderTaskMaterials(task, items) {
  if (!items.length) return "";
  const quickKey = resourceQuickItem(task, items)?.key;
  return `<div class="task-material-row" role="group" aria-label="任务关联资料">
    ${items.map(item => {
      const key = escAttr(item.key);
      const title = escAttr(item.title);
      return `<span class="task-material-chip" data-resource-kind="${resourceKind(item)}">
        <button type="button" data-resource-action="quick-open" data-key="${key}" aria-pressed="${item.key === quickKey}" title="${title}">
          ${resourceKindIcon(item)}<span>${esc(item.title)}</span></button>
        <button type="button" data-resource-action="task-unlink" data-key="${key}" aria-label="解除关联 ${title}" title="解除关联（保留原资料）">${shellIcon("close")}</button>
      </span>`;
    }).join("")}
    ${renderTaskMaterialAdd(task)}
  </div>`;
}

function resourceIndexVisible() {
  return resourceWorkbench.index === true;
}

function resourceSourceNotes(taskId, nodeId) {
  return state.knowledgeDocuments.filter(note => note.creatorTaskId === taskId && note.sourceNodeId === nodeId)
    .map(note => resourceDescriptor(resourceNoteKey(note.id))).filter(Boolean);
}

function resourceRememberTab(key) {
  if (!resourceWorkbench.tabs.includes(key)) resourceWorkbench.tabs.push(key);
  resourceWorkbench.active = key;
  rememberWorkbenchRecent(key);
}

function rememberWorkbenchRecent(key) {
  if (key !== startResourceKey) resourceWorkbench.recent = [key, ...resourceWorkbench.recent.filter(item => item !== key)].slice(0, 80);
  saveResourceWorkbench();
}

function enterResourceWorkbench() {
  if (state.knowledgeOpen) return;
  if (["tasks", "today"].includes(shellRoute()) && state.activeTaskId) {
    workspaceRememberScroll();
  }
  state.knowledgeOpen = true;
  if (state.taskPane === "notes") state.taskPane = "flow";
  state.settingsOpen = state.reviewOpen = state.calendarOpen = state.trashOpen = false;
}

function openResourceWorkbench(key, { focus = false } = {}) {
  const item = resourceDescriptor(key);
  if (!item) return;
  workspaceRememberScroll();
  enterResourceWorkbench();
  resourceRememberTab(key);
  shellCloseOverlay({ restoreFocus: false });
  render();
  if (item.note?.knowledgeNote.filePath) {
    knowledgePresentedConflicts.delete(item.note);
    void knowledgeInspectFileChange(item.note);
  }
  if (focus && key === startResourceKey) document.querySelector("[data-resource-omni]")?.focus({ preventScroll: true });
  void loadWorkbenchResource(key);
}

function openWorkbenchWeb(href, { external = false } = {}) {
  const url = resourceWebAddress(href);
  if (!url) { shellToast("请输入有效的 HTTP 或 HTTPS 网址。"); return; }
  if (external) return resourceBridge?.open({ href: url, external: true }).then(result => {
    if (!result?.success) shellToast(result?.message || "无法打开系统浏览器。");
  });
  openResourceWorkbench(resourceRegisterWeb(url));
}

function resourceRegisterWeb(url) {
  const existing = Object.keys(resourceWorkbench.web).find(key => resourceWorkbench.web[key].url === url || resourceViews.get(key)?.url === url);
  if (existing) return existing;
  const key = "web:" + url;
  resourceWorkbench.web[key] = { href: url, url, title: new URL(url).hostname, favorite: false };
  return key;
}

function applyWorkbenchView(key, result) {
  const previous = resourceViews.get(key) || {};
  if (result.local) resourceLocal.set(key, { id: key, title: result.title, kind: result.kind, local: true });
  const { id, ...snapshot } = result;
  resourceViews.set(key, { ...previous, ...snapshot, viewId: result.viewId || (result.local ? previous.viewId : id) });
  if (resourceIsDisplayed(key)) render();
}

async function loadWorkbenchResource(key, { force = false } = {}) {
  const item = resourceDescriptor(key);
  if (!item || !resourceBridge || !item.local && item.kind !== "web" || resourceViews.has(key) && !force) return;
  if (resourceLoads.has(key)) return resourceLoads.get(key);
  const pending = (async () => {
    let result;
    try {
      result = item.local ? await resourceBridge.readLocal(key) : await resourceBridge.open({ href: item.url, workbenchKey: key });
    } catch (error) { result = { success: false, message: error.message }; }
    if (!resourceKeepsView(key)) {
      const viewId = result.viewId || (!item.local && result.id);
      if (viewId) await resourceBridge.close({ id: viewId });
      if (item.local) await resourceBridge.lockLocal(key);
      return;
    }
    if (item.local) {
      if (result.success) restoreResourceDraft(key, result);
      applyWorkbenchView(key, { ...result, local: true, title: result.title || item.title, kind: result.kind || item.kind });
    } else applyWorkbenchView(key, result.success ? result : { ...result, status: "failed" });
  })();
  resourceLoads.set(key, pending);
  try { return await pending; }
  finally { resourceLoads.delete(key); }
}

async function refreshWorkbenchIndex() {
  if (!resourceBridge || resourceIndexLoading || resourceIndexLoaded) return;
  resourceIndexLoading = true;
  try {
    const result = await resourceBridge.listLocal();
    if (!result?.success) return;
    for (const item of result.items) resourceLocal.set(item.id, item);
    resourceIndexLoaded = true;
    if (resourceWorkbenchVisible() && !document.activeElement?.closest(".knowledge-pane")) render();
  } finally { resourceIndexLoading = false; }
}

function handleWorkbenchLocal(result, taskId = "") {
  if (!result?.success) { if (!result?.canceled) shellToast(result?.message || "无法打开本地文件。"); return false; }
  restoreResourceDraft(result.id, result);
  applyWorkbenchView(result.id, result);
  if (taskId) {
    if (!state.tasks.some(task => task.id === taskId) || !setLocalResourceMembership(result.id, taskId, true)) {
      if (!resourceKeepsView(result.id)) releaseWorkbenchView(result.id);
      return false;
    }
    if (!state.knowledgeOpen && shellActiveTask()?.id === taskId) openResourceQuick(result.id);
    else render();
  } else openResourceWorkbench(result.id);
  return true;
}

async function chooseWorkbenchFile(taskId = "") {
  if (!resourceBridge || resourcePickerBusy) return;
  resourcePickerBusy = true;
  try { return handleWorkbenchLocal(await resourceBridge.chooseLocal(), taskId); }
  catch (error) { shellToast(error.message); }
  finally { resourcePickerBusy = false; }
}

function workbenchDraftStorageKey(key) { return "loop-workbench-draft:" + key; }

function restoreResourceDraft(key, result) {
  const current = resourceDrafts.get(key);
  if (current?.unlocked) {
    if (current.expected !== result.lastSavedHash) current.conflict = true;
    return;
  }
  const draft = current || workspaceReadLocal(workbenchDraftStorageKey(key));
  if (!draft || typeof draft.content !== "string" || draft.content === result.content) return;
  resourceDrafts.set(key, { ...draft, unlocked: false, conflict: draft.expected !== result.lastSavedHash });
}

function editResourceFile(key, content) {
  const draft = resourceDrafts.get(key);
  if (!draft?.unlocked) return;
  draft.content = content;
  draft.error = "";
  try {
    localStorage.setItem(workbenchDraftStorageKey(key), JSON.stringify({ content, expected: draft.expected }));
  } catch { draft.error = "本机草稿写入失败，请保存原文件或复制当前内容。"; }
  paintResourceFileStatus(key);
}

async function unlockResourceFile(key, keepDraft = false) {
  const result = await resourceBridge.unlockLocal(key);
  if (!result?.success || !result.editable) { shellToast(result?.message || "此文件的编码、换行或权限需要保留在只读模式。"); return; }
  const previous = resourceDrafts.get(key);
  const content = keepDraft || previous?.expected === result.lastSavedHash ? previous?.content ?? result.content : result.content;
  resourceDrafts.set(key, { unlocked: true, content, expected: result.lastSavedHash });
  applyWorkbenchView(key, result);
  if (content !== result.content) editResourceFile(key, content);
}

function clearResourceDraft(key) {
  resourceDrafts.delete(key);
  try { localStorage.removeItem(workbenchDraftStorageKey(key)); } catch {}
}

async function saveWorkbenchFile(key) {
  const draft = resourceDrafts.get(key);
  if (!draft?.unlocked || draft.busy || draft.conflict) return false;
  draft.busy = true;
  const { expected, content } = draft;
  paintResourceFileStatus(key);
  try {
    const result = await resourceBridge.saveLocal({ id: key, content, expected });
    if (!result?.success) {
      draft.conflict = result?.code === "EXTERNAL_CHANGE";
      draft.error = result?.message || "保存失败，已保留当前草稿。";
      return false;
    }
    const snapshot = resourceViews.get(key);
    Object.assign(snapshot, result, { content });
    draft.expected = result.lastSavedHash;
    if (draft.content === content) {
      try { localStorage.removeItem(workbenchDraftStorageKey(key)); } catch {}
    } else editResourceFile(key, draft.content);
    return true;
  } catch (error) {
    draft.error = error.message;
    return false;
  } finally {
    draft.busy = false;
    paintResourceFileStatus(key);
    if (!resourceKeepsView(key)) releaseWorkbenchView(key);
  }
}

async function closeWorkbenchTab(key) {
  const item = resourceDescriptor(key);
  if (!item) return;
  if (resourceDrafts.get(key)?.busy) return;
  if (resourceDrafts.get(key)?.error && !workspaceReadLocal(workbenchDraftStorageKey(key))) {
    shellToast("草稿仍在本页，请先保存或复制正文。");
    return;
  }
  const index = resourceWorkbench.tabs.indexOf(key);
  resourceWorkbench.tabs = resourceWorkbench.tabs.filter(tab => tab !== key);
  if (resourceWorkbench.active === key) resourceWorkbench.active = resourceWorkbench.tabs[Math.max(0, index - 1)] || "";
  if (resourceWorkbench.companion === key) resourceWorkbench.companion = "";
  if (resourceQuickKey !== key) releaseWorkbenchView(key);
  saveResourceWorkbench();
  render();
  document.querySelector("[data-resource-tab][aria-selected='true'], [data-resource-action='new-tab']")?.focus({ preventScroll: true });
}

function releaseWorkbenchView(key) {
  const item = resourceDescriptor(key);
  const draft = resourceDrafts.get(key);
  if (!item || draft?.busy || draft?.error && !workspaceReadLocal(workbenchDraftStorageKey(key))) return;
  if (item.viewId) void resourceBridge?.close({ id: item.viewId }).catch(() => {});
  if (item.local) {
    if (draft) draft.unlocked = false;
    void resourceBridge?.lockLocal(key).catch(() => {});
    resourceLocalEditors.get(key)?.editor?.destroy?.();
    resourceLocalEditors.delete(key);
  }
  resourceViews.delete(key);
}

function resourceIconButton(action, icon, label, key = "", pressed) {
  return `<button type="button" class="icon-button" data-resource-action="${action}" data-key="${escAttr(key)}"
    title="${escAttr(label)}" aria-label="${escAttr(label)}" ${pressed === undefined ? "" : `aria-pressed="${pressed}"`}>${shellIcon(icon)}</button>`;
}

function renderResourceTopbarTabs() {
  const item = resourceDescriptor(resourceWorkbench.active) || resourceDescriptor(startResourceKey);
  const key = item.key;
  const tabs = resourceWorkbench.tabs.map(resourceDescriptor).filter(Boolean).map(tab => {
    const selected = key === tab.key;
    return `<div class="resource-tab" role="presentation" draggable="true" data-resource-kind="${resourceKind(tab)}" data-resource-drag="${escAttr(tab.key)}">
      <button type="button" role="tab" data-resource-tab="${escAttr(tab.key)}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" title="${escAttr(tab.title)}">${resourceKindIcon(tab)}<span>${esc(tab.title)}</span></button>
      <button type="button" data-resource-action="close-tab" data-key="${escAttr(tab.key)}" aria-label="关闭 ${escAttr(tab.title)}">${shellIcon("close")}</button></div>`;
  }).join("");
  return `<div class="resource-tabbar resource-tabbar-inline">
    <div class="resource-tabstrip" role="tablist" aria-label="资料页签">${tabs}</div>
    ${resourceIconButton("new-tab", "plus", "新建笔记")}
  </div>`;
}

function renderResourceWorkbench() {
  const item = resourceDescriptor(resourceWorkbench.active) || resourceDescriptor(startResourceKey);
  const key = item.key;
  const other = key !== resourceWorkbench.companion ? resourceDescriptor(resourceWorkbench.companion) : null;
  return `<section class="resource-workbench" data-resource-workbench aria-label="知识笔记工作台">
    ${resourceIndexVisible() ? renderWorkbenchIndex() : ""}
    <div class="resource-workbench-main">
      <div class="resource-canvas${other ? " resource-dual" : ""}">
        <div class="resource-float-tools" aria-label="笔记工具">
          <button type="button" class="icon-button" data-resource-action="note-menu" data-key="${escAttr(key)}"
            title="更多笔记操作" aria-label="更多笔记操作" aria-haspopup="menu" aria-expanded="false">${shellIcon("moreHorizontal")}</button>
        </div>
        ${other ? `<div class="resource-reader">${renderWorkbenchItem(other, { primary: false })}</div>` : ""}
        <div class="resource-reader">${renderWorkbenchItem(item)}</div>
      </div>
    </div>
  </section>`;
}

function renderTaskResourceQuick(item, items) {
  const note = item.note;
  const source = note && shellKnowledgeMode(note.id) === "source";
  const unlocked = item.local && resourceDrafts.get(item.key)?.unlocked;
  const status = note ? resourceNoteSavePresentation(note) : item.local
    ? { text: unlocked ? "仅本机可写回" : "仅本机只读", state: unlocked ? "editable" : "readonly" }
    : { text: new URL(item.url).hostname, state: "web" };
  const key = escAttr(item.key);
  return `<section class="resource-workbench resource-task-panel" data-resource-workbench aria-label="任务资料速览">
    <header class="resource-quick-bar">
      <button type="button" class="resource-quick-title" data-resource-kind="${resourceKind(item)}" data-resource-action="quick-switch"
        aria-haspopup="menu" title="切换任务资料" ${items.length < 2 ? "disabled" : ""}>
        ${resourceKindIcon(item)}<span data-resource-quick-title>${esc(item.title)}</span>${items.length > 1 ? shellIcon("down") : ""}
      </button>
      <span class="resource-quick-status" role="status" title="${escAttr(status.text)}" aria-label="${escAttr(status.text)}"
        data-state="${status.state}" ${note ? "data-resource-note-status" : ""}>${resourceQuickStatusContents(status)}</span>
      <div class="resource-quick-tools">
        ${note ? resourceIconButton("source", "code", source ? "返回正文" : "切换 Markdown 源码", key, source) : ""}
        <button type="button" class="resource-quick-expand" data-resource-action="expand" data-key="${key}"
          title="在知识笔记中打开" aria-label="在知识笔记中打开">${shellIcon("external")}<span>在知识笔记中打开</span></button>
        ${resourceIconButton("quick-close", "close", "关闭速览")}
      </div>
    </header>
    <div class="resource-reader">${renderWorkbenchItem(item, { quick: true })}</div>
  </section>`;
}

function resourceQuickStatusContents({ text, state }) {
  const icon = { saved: "check", failed: "alert", conflict: "alert", readonly: "lock", editable: "edit", web: "globe" }[state] || "clock";
  return `${shellIcon(icon, "resource-quick-status-icon")}<span>${esc(text === "已保存在 Loop" ? "已保存" : text)}</span>`;
}

function resourceKind(item) {
  return item.kind === "web" || item.kind === "pdf" || item.kind === "note" || item.kind === "start" ? item.kind : "local";
}

function resourceKindIcon(item) {
  return shellIcon({ web: "globe", start: "plus", note: "note", pdf: "file", local: "file" }[resourceKind(item)]);
}

function renderResourceRow(item, { indexed = false } = {}) {
  const category = item.kind === "web" ? (resourceWorkbench.web[item.key]?.favorite ? "网页收藏" : "网页")
    : item.local ? item.kind === "pdf" ? "PDF · 仅本机" : "仅本机" : "Loop 笔记";
  const detail = item.kind === "web" ? new URL(item.url).hostname
    : item.note ? knowledgeDetail(item.note).split(" · ").at(-1) : "";
  const contents = `<span>${esc(item.title)}</span><small>${category}${detail ? " · " + esc(detail) : ""}</small>`;
  return `<button type="button" class="resource-index-row" data-resource-kind="${resourceKind(item)}" data-resource-action="open" data-key="${escAttr(item.key)}"
    aria-current="${resourceWorkbench.active === item.key}">${resourceKindIcon(item)}${indexed ? `<span class="resource-index-row-text">${contents}</span>` : contents}</button>`;
}

function resourceIndexItems() {
  const filter = resourceIndexFilter;
  const catalog = resourceCatalog();
  const items = filter === "recent"
    ? [...new Set([...resourceWorkbench.recent, ...catalog.map(item => item.key)])].map(resourceDescriptor).filter(Boolean)
    : catalog.filter(item => filter === "notes" ? item.kind === "note" : filter === "local" ? item.local : item.kind === "web" && item.favorite);
  const task = state.tasks.find(task => task.id === resourceIndexTask);
  const keys = task ? new Set(resourceTaskItems(task).map(item => item.key)) : null;
  const query = resourceIndexQuery.trim().toLocaleLowerCase();
  return items.filter(item => (!keys || keys.has(item.key)) &&
    (!query || [item.title, item.url].some(value => value?.toLocaleLowerCase().includes(query))));
}

function renderWorkbenchIndex() {
  const task = state.tasks.find(task => task.id === resourceIndexTask);
  const filters = [["recent", "最近"], ["notes", "笔记"], ["local", "文件"], ["web", "收藏"]];
  return `<aside class="resource-index" aria-label="资料索引">
    <div class="resource-index-tools">
      <label class="resource-index-search">${shellIcon("search")}<input type="search" data-resource-index-query aria-label="筛选资料" autocomplete="off" placeholder="筛选资料" value="${escAttr(resourceIndexQuery)}"></label>
      <div class="resource-index-actions">
          <button type="button" class="button" data-resource-action="create-index-note">${shellIcon("plus")}新建</button>
      </div>
      <div class="resource-index-filters" role="group" aria-label="资料筛选">${filters.map(([filter, label]) =>
        `<button type="button" data-resource-index-filter="${filter}" aria-pressed="${resourceIndexFilter === filter}">${label}</button>`).join("")}</div>
      <button type="button" class="resource-index-task-filter" data-resource-action="index-task-filter" aria-haspopup="menu">
        ${shellIcon("filter")}<span>${task ? "任务：" + esc(task.title) : "按关联任务过滤"}</span>${shellIcon("down")}
      </button>
    </div>
    <div class="resource-index-list" data-resource-index-results>${renderResourceIndexRows(resourceIndexItems())}</div></aside>`;
}

function renderResourceIndexRows(items) {
  return items.map(item => renderResourceRow(item, { indexed: true })).join("") || "<p>暂无匹配资料</p>";
}

function paintResourceIndex() {
  const results = document.querySelector("[data-resource-index-results]");
  if (results) results.innerHTML = renderResourceIndexRows(resourceIndexItems());
  for (const button of document.querySelectorAll("[data-resource-index-filter]")) {
    button.setAttribute("aria-pressed", String(button.dataset.resourceIndexFilter === resourceIndexFilter));
  }
}

function renderWorkbenchStart() {
  return `<div class="resource-start"><div class="resource-start-inner">
    <h2>打开资料</h2>
    <form class="resource-omni"><label class="resource-visually-hidden" for="resource-omni">搜索、输入网址或笔记标题</label>
      ${shellIcon("search")}<input data-resource-omni id="resource-omni" type="text" autocomplete="off" placeholder="${resourceAddressMode ? "输入网址或域名" : "搜索资料、输入网址或新笔记标题"}" value="${escAttr(resourceWorkOmni)}">
      <button type="submit" class="button" data-resource-submit>打开</button>
    </form>
    <div class="resource-entry-cards">
      <button type="button" data-resource-action="create">${shellIcon("note")}<b>新建笔记</b></button>
      <button type="button" data-resource-action="file">${shellIcon("folder")}<b>打开本地文件</b></button>
      <button type="button" data-resource-action="url-focus">${shellIcon("link")}<b>打开网页</b></button>
    </div>
    <p class="resource-drop-hint">拖入本地文件即可打开</p>
    <h3 data-resource-results-heading>最近打开</h3><div data-resource-results></div>
  </div></div>`;
}

function renderWorkbenchItem(item, { primary = true, quick = false } = {}) {
  if (item.note) return renderKnowledgeDocument(item.note, primary, { workbench: true, quick });
  if (item.kind === "start") return renderWorkbenchStart();
  if (item.kind === "web") return renderWorkbenchWeb(item);
  return renderWorkbenchFile(item);
}

function resourceActionButton(action, label, key = "") {
  return `<button class="button" type="button" data-resource-action="${action}" data-key="${escAttr(key)}">${label}</button>`;
}

function renderWorkbenchNoteHead(note, quick = false) {
  const key = resourceNoteKey(note.id);
  const task = state.tasks.find(task => task.id === note.creatorTaskId);
  const node = task && findNode(task.nodes, note.sourceNodeId);
  const stamp = knowledgeDetail(note).split(" · ").at(-1);
  const status = resourceNoteSavePresentation(note);
  const showStatus = status.state !== "saved";
  const origin = node ? `<button class="resource-pill" type="button" data-resource-action="origin" data-key="${escAttr(key)}">来源 · ${esc(node.title)}</button>` : "";
  return `<header class="resource-doc-head resource-doc-head-lite">
    <input class="resource-doc-title" data-resource-title="${escAttr(note.id)}" aria-label="笔记标题" value="${escAttr(resourceNoteTitle(note))}" maxlength="160">
    ${quick ? (origin ? `<div class="resource-meta">${origin}</div>` : "") : `
      <div class="resource-meta resource-meta-single">
        <span data-resource-note-status data-state="${escAttr(status.state)}">${esc(status.text)}</span>
        ${origin}${renderWorkbenchTaskLinks(key)}
        <span class="resource-note-stamp">${esc(stamp)}</span>
      </div>`}
  </header>`;
}

function resourceNoteSavePresentation(note) {
  if (note.knowledgeNote.filePath) return knowledgeReceipt(note);
  const draft = nodeNoteDrafts.get(noteDraftKey(note.id, ""));
  const acknowledged = persistedKnowledgeReceipts.get(note.id);
  const edited = knowledgeReceiptValue(note, draft?.markdown ?? note.notes);
  if (acknowledged?.notes === edited.notes && acknowledged.attributes === edited.attributes) return { text: "已保存在 Loop", state: "saved" };
  if (localSaveOutcome === "failed" || knowledgeSaveStatus(note)?.error) return { text: "本地保存失败 · 当前内容仍在本页", state: "failed" };
  return { text: saveInFlight ? "正在保留草稿…" : "等待保存…", state: "pending" };
}

function resourceNoteSyncLabel() {
  return "Notion " + (typeof notionLabel === "function" ? notionLabel() : "未连接");
}

function renderWorkbenchTaskLinks(key) {
  return resourceLinkedTasks(key).map(task => `<button type="button" class="resource-pill" data-resource-action="linked-task" data-key="${escAttr(key)}" data-task-id="${escAttr(task.id)}">${esc(task.title)}</button>`).join("");
}

function renderWorkbenchWeb(item) {
  const key = escAttr(item.key);
  return `<section class="resource-web" aria-label="网页">
    <form class="resource-browser-bar" data-resource-address="${key}">
      <button type="button" class="icon-button" data-resource-action="web-back" data-key="${key}" title="网页后退" aria-label="网页后退" ${item.canBack ? "" : "disabled"}>${shellIcon("arrowBack")}</button>
      <button type="button" class="icon-button" data-resource-action="web-forward" data-key="${key}" title="网页前进" aria-label="网页前进" ${item.canForward ? "" : "disabled"}>${shellIcon("arrow")}</button>
      <button type="button" class="icon-button" data-resource-action="web-reload" data-key="${key}" title="刷新网页" aria-label="刷新网页">${shellIcon("repeat")}</button>
      <input aria-label="网址" autocomplete="off" spellcheck="false" value="${escAttr(item.url || "")}">
      <button type="button" class="icon-button" data-resource-action="favorite" data-key="${key}" aria-label="收藏网页" aria-pressed="${Boolean(resourceWorkbench.web[item.key].favorite)}">${shellIcon("star")}</button>
      <button type="button" class="icon-button" data-resource-action="link-task" data-key="${key}" aria-label="关联任务" title="关联任务">${shellIcon("link")}</button>
      <button type="button" class="icon-button" data-resource-action="web-external" data-key="${key}" aria-label="在系统浏览器中打开" title="在系统浏览器中打开">${shellIcon("external")}</button>
    </form>
    <div class="resource-native-viewport" data-resource-view="${key}">
      ${renderResourceNativeStatus(item)}
    </div></section>`;
}

function renderResourceNativeStatus(item) {
  if (item.status === "ready") return "";
  if (item.kind === "pdf") return `<p role="status">${item.status === "failed" ? "PDF 无法载入" : "正在打开 PDF…"}</p>`;
  if (item.status !== "failed" && item.success !== false) return '<p role="status">正在打开网页…</p>';
  const external = resourceWebAddress(item.url);
  return `<div class="resource-native-error"><p role="status">${esc(item.message || "网页无法载入。")}</p>
    ${external ? resourceActionButton("web-external", "在系统浏览器中打开", item.key) : ""}</div>`;
}

function renderWorkbenchFile(item) {
  const key = escAttr(item.key);
  const draft = resourceDrafts.get(item.key);
  const text = item.kind === "markdown" || item.kind === "code";
  const updated = item.lastSavedMtime ? new Date(item.lastSavedMtime).toLocaleString("zh-CN") : "";
  return `<section class="resource-file" data-resource-file="${key}" aria-label="本地资料">
    <div class="resource-file-scroll">
      <div class="resource-paper">
      <header class="resource-doc-head"><h2>${esc(item.title)}</h2>
        <div class="resource-meta"><span>本地原文件</span><span>仅本机 · ${draft?.unlocked ? "可写回" : "只读"}</span><span>${esc(updated)}</span></div>
        <div class="resource-meta">${renderWorkbenchTaskLinks(item.key)}${resourceActionButton("link-task", "关联任务", item.key)}
          ${item.editable && !draft?.unlocked && !draft?.conflict ? resourceActionButton("unlock", "编辑原文件", item.key) : ""}
          ${draft?.unlocked ? resourceActionButton("file-save", "保存原文件", item.key) + resourceActionButton("file-lock", "锁定只读", item.key) : ""}
          ${item.kind === "markdown" && draft?.unlocked && !item.mixedLineEndings ? resourceActionButton("file-source", resourceModes.get(item.key) === "source" ? "返回正文" : "源码", item.key) : ""}
          ${text && item.success ? resourceActionButton("import", "导入托管副本", item.key) : ""}
        </div>
        <div class="resource-file-status" role="status"></div>
      </header>
      ${item.success === false ? `<p role="alert">${esc(item.message)}</p>${resourceActionButton("reload", "重试", item.key)}`
        : item.kind === "pdf" ? "" : item.kind === "image" && item.dataUrl ? `<img class="resource-image" src="${escAttr(item.dataUrl)}" alt="${escAttr(item.title)}">`
        : text && item.success ? (item.kind === "code" && !draft?.unlocked ? `<pre class="resource-code"><code>${esc(item.content)}</code></pre>`
          : `<div class="resource-local-editor" data-resource-local-editor="${key}"></div>`) : "<p>正在读取文件…</p>"}
      </div>
    </div>
    ${item.kind === "pdf" && item.success ? `<div class="resource-native-viewport" data-resource-view="${key}">${renderResourceNativeStatus(item)}</div>` : ""}
    </section>`;
}

function paintResourceFileStatus(key) {
  const panel = document.querySelector(`[data-resource-file="${CSS.escape(key)}"]`);
  const status = panel?.querySelector(".resource-file-status");
  if (!status) return;
  const draft = resourceDrafts.get(key);
  const changed = draft && draft.content !== resourceViews.get(key)?.content;
  const message = draft?.error || (draft?.conflict ? "原文件已变化，本机草稿已保留。" : draft?.busy ? "正在写入…" : changed ? "本机草稿待保存" : "");
  status.replaceChildren();
  if (message) {
    const label = document.createElement("span");
    label.textContent = message;
    status.append(label);
  }
  if (draft?.conflict) {
    status.insertAdjacentHTML("beforeend", resourceActionButton("recover-draft", "保留草稿继续编辑", key)
      + resourceActionButton("import", "另存为托管副本", key)
      + resourceActionButton("use-disk", "舍弃草稿并读取原文件", key));
  }
  const save = panel.querySelector("[data-resource-action='file-save']");
  if (save) save.disabled = !changed || Boolean(draft?.busy || draft?.conflict);
}

function bindWorkbenchFiles() {
  for (const host of document.querySelectorAll("[data-resource-local-editor]")) {
    const key = host.dataset.resourceLocalEditor;
    const item = resourceViews.get(key);
    const draft = resourceDrafts.get(key);
    const unlocked = draft?.unlocked;
    const mode = unlocked ? resourceModes.get(key) || (item.kind === "markdown" ? "edit" : "source") : "preview";
    const content = unlocked ? draft.content : item.content;
    let entry = resourceLocalEditors.get(key);
    if (entry) {
      if (entry.host !== host) host.replaceWith(entry.host);
      const editor = entry.editor;
      if (editor && !editor.composing) {
        if (editor.getMarkdown() !== content) {
          entry.hydrating = true;
          editor.replaceMarkdown(content);
          entry.hydrating = false;
        }
        editor.setMode(mode);
      }
      continue;
    }
    entry = { host, hydrating: true };
    resourceLocalEditors.set(key, entry);
    LoopKnowledgeEditor.create({
      root: host, markdown: content, sourceMarkdown: content, mode,
      allowEditing: () => resourceDrafts.get(key)?.unlocked === true,
      sourceOnly: () => resourceViews.get(key)?.kind !== "markdown" || resourceViews.get(key)?.mixedLineEndings,
      onChange: markdown => { if (!entry.hydrating) editResourceFile(key, markdown); },
      onSave: () => void saveWorkbenchFile(key),
      onExternalLink: href => openWorkbenchWeb(href),
      onRelativeLink: async href => {
        try {
          const result = await resourceBridge.openLocalLink({ id: key, href });
          if (resourceIsDisplayed(key)) handleWorkbenchLocal(result);
        } catch (error) {
          if (resourceIsDisplayed(key)) shellToast(error.message);
        }
      },
      onFeedback: shellToast,
      uploadImage: async (data, name) => `![${String(name || "图片").replace(/[\[\]\r\n]/g, " ")}](${data})`,
    }).then(editor => {
      if (resourceLocalEditors.get(key) !== entry) { editor.destroy(); return; }
      entry.editor = editor;
      entry.hydrating = false;
      const current = resourceDrafts.get(key);
      editor.setMode(current?.unlocked ? resourceModes.get(key) || (item.kind === "markdown" ? "edit" : "source") : "preview");
    }).catch(error => {
      resourceLocalEditors.delete(key);
      host.textContent = error.message;
    });
  }
  for (const panel of document.querySelectorAll("[data-resource-file]")) {
    const key = panel.dataset.resourceFile;
    paintResourceFileStatus(key);
    const scroll = panel.querySelector(".resource-file-scroll");
    const restore = () => {
      const position = resourceScrollPositions.get(key);
      if (position && scroll?.isConnected) scroll.scrollTo(position.left, position.top);
    };
    restore();
    requestAnimationFrame(restore);
  }
}

function captureWorkbenchFileScroll() {
  for (const file of document.querySelectorAll("[data-resource-file]")) {
    const scroll = file.querySelector(".resource-file-scroll");
    if (scroll?.getClientRects().length) resourceScrollPositions.set(file.dataset.resourceFile, { left: scroll.scrollLeft, top: scroll.scrollTop });
  }
}

function resourceWorkbenchMatches(query) {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return resourceWorkbench.recent.map(resourceDescriptor).filter(Boolean).slice(0, 12);
  return resourceCatalog().filter(item => [item.title, item.url, item.note && knowledgeText(item.note)]
    .some(value => value?.toLocaleLowerCase().includes(term))).slice(0, 24);
}

function paintWorkbenchResults() {
  const field = document.querySelector("[data-resource-omni]");
  if (!field) return;
  const query = field.value.trim();
  const matches = resourceWorkbenchMatches(query);
  const list = document.querySelector("[data-resource-results]");
  list.innerHTML = matches.map(renderResourceRow).join("") || (query ? "<p>没有匹配资料</p>" : "");
  document.querySelector("[data-resource-results-heading]").textContent = query ? "搜索结果" : "最近打开";
  document.querySelector("[data-resource-submit]").textContent = resourceAddressMode || resourceWebAddress(query) ? "打开网页" : matches.length ? "打开" : "新建笔记";
}

function showResourceIndexTaskFilter(button) {
  const row = (id, title) => `<button type="button" role="menuitemradio" aria-checked="${resourceIndexTask === id}"
    data-resource-action="filter-task" data-task-id="${escAttr(id)}"><span>${esc(title)}</span></button>`;
  const rows = state.tasks.filter(task => !shellTaskIsNote(task) && resourceTaskItems(task).length).map(task => row(task.id, task.title));
  shellMountSurface(`<div class="surface-popover wb-menu resource-menu" role="menu" aria-label="按关联任务过滤"><div class="wb-menu-list">
    ${row("", "全部关联任务")}${rows.join("")}</div></div>`, button, 218);
}

function createWorkbenchNote(title, { markdown = "", owner, sourceNode } = {}) {
  if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) {
    shellToast("工作区暂时无法写入。");
    return null;
  }
  const name = String(title || "").trim().slice(0, 160) || "未命名";
  const note = knowledgeAddDocument(name, markdown, owner);
  const key = resourceNoteKey(note.id);
  if (sourceNode && owner) note.sourceNodeId = sourceNode.id;
  resourceModes.set(key, "edit");
  knowledgeDidEdit(note.id);
  save();
  const quick = owner && !state.knowledgeOpen && shellActiveTask()?.id === owner.id;
  if (quick) openResourceQuick(key);
  else openResourceWorkbench(key);
  if (quick) focusNewResourceNote(note.id);
  else requestAnimationFrame(() => {
    const field = document.querySelector(`[data-resource-title="${CSS.escape(note.id)}"]`);
    field?.focus({ preventScroll: true });
    if (!title) field?.select();
  });
  return note;
}

function saveWorkbenchTitle(field) {
  if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) return;
  const note = knowledgeFindDocument(field.dataset.resourceTitle);
  if (!note) return;
  const title = field.value.trim() || "未命名";
  if (resourceNoteTitle(note) === title) return;
  if (!state.tasks.includes(note)) note.title = title;
  note.updatedAt = now();
  note.knowledgeNote = { ...note.knowledgeNote, title, updatedAt: note.updatedAt };
  const tab = document.querySelector(`[data-resource-tab="${CSS.escape(resourceNoteKey(note.id))}"]`);
  if (tab) {
    tab.title = title;
    tab.querySelector("span").textContent = title;
    tab.nextElementSibling?.setAttribute("aria-label", "关闭 " + title);
  }
  paintResourceTitle(resourceNoteKey(note.id), title);
  knowledgeDidEdit(note.id);
  save();
}

function paintResourceTitle(key, title) {
  if (!title) return;
  const chip = document.querySelector(`[data-resource-action="quick-open"][data-key="${CSS.escape(key)}"]`);
  if (chip) {
    chip.title = title;
    chip.querySelector("span").textContent = title;
    chip.nextElementSibling?.setAttribute("aria-label", "解除关联 " + title);
  }
  if (resourceQuickKey === key) {
    const heading = document.querySelector("[data-resource-quick-title]");
    if (heading) heading.textContent = title;
  }
}

function focusNewResourceNote(noteId) {
  const focus = (attempts = 0) => {
    if (resourceVisibleKey() !== resourceNoteKey(noteId)) return;
    const entry = knowledgeCurrentEntry(noteId);
    if (entry?.root?.isConnected) entry.view.focus();
    else if (attempts < 60) requestAnimationFrame(() => focus(attempts + 1));
  };
  requestAnimationFrame(() => focus());
}

function setResourceQuickPosition(taskId, key) {
  const previous = resourceQuickKey;
  resourceSplitTaskId = key ? taskId : "";
  resourceQuickKey = key;
  if (previous && !resourceKeepsView(previous)) releaseWorkbenchView(previous);
}

function openResourceQuick(key, { focus = false } = {}) {
  const task = shellActiveTask();
  const item = !state.knowledgeOpen && task && resourceTaskItems(task).find(item => item.key === key);
  if (!item) return;
  workspaceRememberScroll();
  const opening = resourceSplitTaskId !== task.id;
  setResourceQuickPosition(task.id, key);
  rememberWorkbenchRecent(key);
  if (opening && resourceQuickBreakpoint.matches && !state.taskListCollapsed) {
    resourceListCollapsedAutomatically = true;
    shellSetTaskListCollapsed(true, { persist: false });
  }
  shellCloseOverlay({ restoreFocus: false });
  render();
  if (focus) document.querySelector(".resource-quick-title:not(:disabled)")?.focus({ preventScroll: true });
  if (item.note?.knowledgeNote.filePath) {
    knowledgePresentedConflicts.delete(item.note);
    void knowledgeInspectFileChange(item.note);
  }
  void loadWorkbenchResource(key);
}

function closeResourceQuick() {
  const key = resourceQuickKey;
  workspaceRememberScroll();
  setResourceQuickPosition("", "");
  if (resourceListCollapsedAutomatically) shellSetTaskListCollapsed(false, { persist: false });
  resourceListCollapsedAutomatically = false;
  render();
  document.querySelector(`[data-resource-action="quick-open"][data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function syncResourceTaskScope(task) {
  if (!resourceSplitTaskId || state.knowledgeOpen || shellIsWide() || resourceQuickItem(task)) return;
  setResourceQuickPosition("", "");
  if (resourceListCollapsedAutomatically) shellSetTaskListCollapsed(false, { persist: false });
  resourceListCollapsedAutomatically = false;
}

resourceQuickBreakpoint.addEventListener("change", ({ matches }) => {
  if (state.knowledgeOpen || shellIsWide() || !resourceQuickItem(shellActiveTask())) return;
  if (matches && !state.taskListCollapsed) {
    resourceListCollapsedAutomatically = true;
    shellSetTaskListCollapsed(true, { persist: false });
  } else if (!matches && resourceListCollapsedAutomatically) {
    resourceListCollapsedAutomatically = false;
    shellSetTaskListCollapsed(false, { persist: false });
  }
});
window.addEventListener("resize", scheduleWorkbenchView);

function bindResourceQuickDivider() {
  const divider = document.querySelector(".task-quick-divider");
  if (!divider || !bindRenderElement(divider, "task-quick-divider")) return;
  const split = divider.parentElement;
  const apply = value => {
    const width = split.clientWidth;
    const minimum = Math.max(36, 220 / width * 100);
    const maximum = Math.min(72, (width - 267) / width * 100);
    const next = Math.round(Math.max(minimum, Math.min(maximum, value)));
    resourceQuickRatio = Math.min(72, next);
    split.style.setProperty("--resource-quick-left", resourceQuickRatio + "%");
    divider.setAttribute("aria-valuenow", resourceQuickRatio);
    scheduleWorkbenchView();
  };
  divider.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener("pointermove", event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const box = split.getBoundingClientRect();
    if (box.width) apply((event.clientX - box.left) / box.width * 100);
  });
  divider.addEventListener("dblclick", () => apply(56));
  divider.addEventListener("keydown", event => {
    const value = { ArrowLeft: resourceQuickRatio - 4, ArrowRight: resourceQuickRatio + 4, Home: 36, End: 72 }[event.key];
    if (event.isComposing || value === undefined) return;
    event.preventDefault();
    apply(value);
  });
}

function resourceTaskAddResults(task, query = "") {
  const term = query.trim().toLocaleLowerCase();
  const linked = new Set(resourceTaskItems(task).map(item => item.key));
  const matches = resourceCatalog().filter(item => !term || [item.title, item.url].some(value => value?.toLocaleLowerCase().includes(term)));
  return matches.slice(0, 24).map(item => {
    const associated = linked.has(item.key);
    const label = associated ? "已关联" : { note: "笔记", local: "本机", pdf: "PDF", web: "网页" }[resourceKind(item)];
    return `<button type="button" data-resource-action="task-attach" data-task-id="${escAttr(task.id)}" data-key="${escAttr(item.key)}"
      data-resource-kind="${resourceKind(item)}" ${associated ? 'class="is-linked"' : ""}>
      ${resourceKindIcon(item)}<span>${esc(item.title)}</span><small>${label}</small></button>`;
  }).join("") || "<p>无匹配已有资料</p>";
}

function showResourceTaskAdd(task, button) {
  if (!task) return;
  const taskId = escAttr(task.id);
  const popup = shellMountSurface(`<div class="surface-popover resource-add-popover" role="dialog" aria-label="添加关联资料" data-task-id="${taskId}" data-light-dismiss>
    <header><strong>添加关联资料</strong><button class="icon-button" type="button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></header>
    <form data-resource-add="note">
      <label for="resource-add-note">${shellIcon("note")}新建关联笔记</label>
      <div class="resource-add-line"><div class="resource-add-field"><input autofocus type="text" id="resource-add-note" maxlength="160" placeholder="输入标题，或留空直接新建…" autocomplete="off"></div>
        <button type="submit" class="button primary">新建</button></div>
    </form>
    <section>
      <label for="resource-add-filter">${shellIcon("search")}关联已有笔记 / 资料</label>
      <div class="resource-add-field">${shellIcon("search")}<input type="search" id="resource-add-filter" placeholder="筛选已有笔记、文件或网页…" autocomplete="off"></div>
      <div class="resource-add-results">${resourceTaskAddResults(task)}</div>
    </section>
    <section>
      <span class="resource-add-label">${shellIcon("folder")}打开本地文件并关联</span>
      <button type="button" class="button resource-add-local" data-resource-action="task-file" data-task-id="${taskId}">
        ${shellIcon("file")}选择 .md / .pdf / .ts / .log…<small>仅本机只读</small></button>
    </section>
    <form data-resource-add="web">
      <label for="resource-add-web">${shellIcon("globe")}添加参考网页链接</label>
      <div class="resource-add-line"><div class="resource-add-field"><input type="text" id="resource-add-web" placeholder="粘贴 https:// 网址回车挂载…" autocomplete="off" spellcheck="false"></div>
        <button type="submit" class="button">添加</button></div>
    </form>
    <p class="resource-add-error" role="alert" data-kn-membership-status hidden></p>
  </div>`, button, 328, { flipAbove: true });
  const filter = popup?.querySelector("#resource-add-filter");
  const paint = () => { popup.querySelector(".resource-add-results").innerHTML = resourceTaskAddResults(task, filter.value); };
  filter?.addEventListener("input", event => { if (!event.isComposing) paint(); });
  filter?.addEventListener("compositionend", paint);
}

function showResourceQuickSwitch(task, button) {
  const rows = resourceTaskItems(task).map(item => `<button type="button" role="menuitemradio"
    aria-checked="${item.key === resourceQuickKey}" data-resource-action="quick-open" data-key="${escAttr(item.key)}" data-resource-kind="${resourceKind(item)}">
    ${resourceKindIcon(item)}<span>${esc(item.title)}</span></button>`).join("");
  shellMountSurface(`<div class="surface-popover wb-menu resource-menu" role="menu" aria-label="切换任务资料"><div class="wb-menu-list">${rows}</div></div>`, button, 238);
}

function setLocalResourceMembership(key, taskId, joined) {
  const previous = resourceWorkbench.links[key];
  const next = (previous || []).filter(id => id !== taskId);
  if (joined) next.push(taskId);
  if (next.length) resourceWorkbench.links[key] = next;
  else delete resourceWorkbench.links[key];
  if (saveResourceWorkbench()) return true;
  if (previous) resourceWorkbench.links[key] = previous;
  else delete resourceWorkbench.links[key];
  shellToast("资料关联未能写入本机，请重试。");
  return false;
}

async function setTaskResourceMembership(key, task, joined, button) {
  if (!task || !resourceDescriptor(key) || dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) return false;
  const note = resourceNote(key);
  if (note) {
    const already = resourceLinkedTasks(key).includes(task);
    if (already === joined) return true;
    try {
      return Boolean((await knowledgeSetMembership(task.id, note.id, joined, button))?.success);
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  }
  return setLocalResourceMembership(key, task.id, joined);
}

async function unlinkTaskResource(key, task, button) {
  if (!task) return;
  const keys = resourceTaskItems(task).map(item => item.key);
  if (!await setTaskResourceMembership(key, task, false, button)) return;
  if (shellActiveTask()?.id !== task.id) { render(); return; }
  const remaining = resourceTaskItems(task);
  if (key === resourceQuickKey) {
    const next = remaining[Math.max(0, keys.indexOf(key) - 1)] || remaining.at(-1);
    if (next) openResourceQuick(next.key);
    else closeResourceQuick();
  } else render();
  const target = remaining.find(item => item.key === resourceQuickKey) || remaining[0];
  document.querySelector(target ? `[data-resource-action="quick-open"][data-key="${CSS.escape(target.key)}"]`
    : '[data-resource-action="task-add"]')?.focus({ preventScroll: true });
}

function showResourceTaskPicker(key, button) {
  const current = resourceLinkedTasks(key);
  const tasks = state.tasks.filter(task => !shellTaskIsNote(task));
  const rows = tasks.map(task => `<button type="button" role="menuitemcheckbox" aria-checked="${current.includes(task)}" data-resource-action="membership"
    data-key="${escAttr(key)}" data-task-id="${escAttr(task.id)}">${current.includes(task) ? shellIcon("check") : ""}<span>${esc(task.title)}</span></button>`).join("");
  shellMountSurface(`<div class="surface-popover wb-menu resource-menu" role="menu" aria-label="关联任务"><div class="wb-menu-list">${rows || "<p>暂无任务</p>"}</div></div>`, button, 260);
}

async function toggleResourceMembership(key, taskId, button) {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return;
  const joined = resourceLinkedTasks(key).includes(task);
  if (!await setTaskResourceMembership(key, task, !joined, button)) return;
  shellCloseOverlay({ restoreFocus: false });
  render();
}

function resourceReturnToTask(taskId, nodeId) {
  const task = state.tasks.find(task => task.id === taskId);
  if (!task) return;
  workspaceRememberScroll();
  state.knowledgeOpen = false;
  state.calendarOpen = state.reviewOpen = state.settingsOpen = state.trashOpen = false;
  shellCommandRevealTask(task, { nodeId });
  if (nodeId) {
    shellFlowSelectionOnly = true;
    shellPrepareFlowReveal(task, nodeId);
  }
  render();
  if (nodeId) requestAnimationFrame(() => shellFocusFlowNode(nodeId));
}

function showResourceNoteMenu(button, key) {
  const item = (action, label) => `<button type="button" role="menuitem" data-resource-action="${action}" data-key="${escAttr(key)}"><span>${label}</span></button>`;
  const desc = resourceDescriptor(key);
  const note = resourceNote(key);
  const source = note && shellKnowledgeMode(note.id) === "source";
  const other = key !== resourceWorkbench.companion ? resourceDescriptor(resourceWorkbench.companion) : null;
  const groups = [
    [item("create", "新建笔记"), item("file", "打开本地文件…"), item("index-open-address", "打开网页…"), item("open-recent", "最近打开…"), item("index", resourceIndexVisible() ? "收起资料索引" : "显示资料索引")],
    [
      ...(note ? [item("source", source ? "返回正文排版" : "切换 Markdown 源码")] : []),
      ...(desc?.local && desc.kind === "markdown" && resourceDrafts.get(key)?.unlocked && !desc.mixedLineEndings
        ? [item("file-source", resourceModes.get(key) === "source" ? "返回正文排版" : "切换 Markdown 源码")] : []),
      item(other ? "exit-dual" : "split", other ? "退出分屏对照" : "开启左右双栏对照"),
      ...(note && !source ? [item("outline", knowledgePanels.has(note.id) ? "隐藏目录大纲" : "显示目录大纲")] : []),
    ],
    ...(note ? [[item("find", "查找当前笔记"), item("link-task", "关联任务"),
      item("companion", "设为对照笔记"), item("copy-note", "复制 Markdown"),
      item("export-note", "导出笔记…")]] : []),
    ...(key !== startResourceKey || resourceWorkbench.tabs.includes(key) ? [[item("close-tab", "关闭页签")]] : []),
  ].filter(group => group.length);
  shellMountSurface(`<div class="surface-popover wb-menu resource-menu" role="menu" aria-label="更多笔记操作"><div class="wb-menu-list">
    ${groups.map(group => group.join("")).join('<div class="menu-divider"></div>')}</div></div>`, button, 220, { alignRight: true });
}

async function resourceWebCommand(key, action, href) {
  const item = resourceDescriptor(key);
  if (!item?.viewId) { await loadWorkbenchResource(key, { force: true }); return; }
  const result = await resourceBridge.webCommand({ id: item.viewId, action, href });
  if (!result?.success) shellToast(result?.message || "网页操作失败。");
}

function scheduleWorkbenchView() {
  if (!resourceBridge || resourceViewFrame) return;
  resourceViewFrame = requestAnimationFrame(() => {
    resourceViewFrame = 0;
    if (document.querySelector("[data-resource-workbench]")) updateWorkbenchView();
  });
}

function updateWorkbenchView(obscured = resourceWorkbenchViewObscured()) {
  if (!resourceBridge) return;
  const views = [...document.querySelectorAll("[data-resource-workbench] [data-resource-view]")].flatMap(viewport => {
    const item = resourceDescriptor(viewport.dataset.resourceView);
    const rect = viewport.getBoundingClientRect();
    if (!item?.viewId || rect.width <= 0 || rect.height <= 0) return [];
    const show = item.status === "ready" || (item.kind === "pdf" && item.status === "loading");
    return [show && !obscured
      ? { id: item.viewId, bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }
      : { id: item.viewId }];
  });
  const placement = views.length > 1 ? { views } : views[0] || {};
  const serialized = JSON.stringify(placement);
  if (serialized === resourceViewPayload) return;
  resourceViewPayload = serialized;
  void resourceBridge.show(placement).catch(() => {});
}

function resourceWorkbenchViewObscured() {
  return Boolean(document.querySelector("#overlay > *, #context-menu-root > *, [data-task-menu], .feedback-panel, #notion-popover:popover-open"));
}

function keepResourceTabVisible(tabs, tab) {
  const item = tab?.closest(".resource-tab");
  if (!item) return;
  if (item.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = item.offsetLeft;
  else if (item.offsetLeft + item.offsetWidth > tabs.scrollLeft + tabs.clientWidth) {
    tabs.scrollLeft = item.offsetLeft + item.offsetWidth - tabs.clientWidth;
  }
}

function updateResourceTabOverflow(tabs) {
  tabs.toggleAttribute("data-overflow-right", tabs.scrollWidth - tabs.clientWidth - tabs.scrollLeft > 1);
}

function reuseResourceTabs(strip) {
  const next = new Map();
  for (const tab of [...strip.children]) {
    const key = tab.dataset.resourceDrag;
    const previous = resourceTabElements.get(key);
    if (previous && previous !== tab) {
      const button = previous.firstElementChild;
      const replacement = tab.firstElementChild;
      button.setAttribute("aria-selected", replacement.getAttribute("aria-selected"));
      button.tabIndex = replacement.tabIndex;
      if (previous.outerHTML === tab.outerHTML) {
        // Preserve the tab's pointer target between the two clicks of a rename.
        tab.replaceWith(previous);
        next.set(key, previous);
        continue;
      }
    }
    next.set(key, tab);
  }
  resourceTabElements = next;
}

function bindResourceWorkbench() {
  const element = document.querySelector("[data-resource-workbench]");
  resourceResizeObserver?.disconnect();
  if (!element) {
    resourceTabElements.clear();
    if (resourceViewPayload) {
      resourceViewPayload = "";
      void resourceBridge?.show({}).catch(() => {});
    }
    return;
  }
  const tabs = element.querySelector(".resource-tabstrip") || document.querySelector(".topbar .resource-tabstrip");
  if (tabs) {
    reuseResourceTabs(tabs);
    keepResourceTabVisible(tabs, tabs.querySelector("[aria-selected='true']"));
    updateResourceTabOverflow(tabs);
  } else resourceTabElements.clear();
  if (tabs && !tabs.dataset.resourceScrollBound) {
    tabs.dataset.resourceScrollBound = "true";
    tabs.addEventListener("wheel", event => {
      if (event.ctrlKey || event.deltaX || !event.deltaY || tabs.scrollWidth <= tabs.clientWidth) return;
      const before = tabs.scrollLeft;
      tabs.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? tabs.clientWidth : 1);
      if (tabs.scrollLeft !== before) event.preventDefault();
    }, { passive: false });
    tabs.addEventListener("focusin", event => keepResourceTabVisible(tabs, event.target));
    tabs.addEventListener("scroll", () => updateResourceTabOverflow(tabs), { passive: true });
  }
  bindResourceQuickDivider();
  bindWorkbenchFiles();
  paintWorkbenchResults();
  void refreshWorkbenchIndex();
  for (const key of [resourceVisibleKey(), state.knowledgeOpen && resourceWorkbench.companion]) {
    if (key && !resourceViews.has(key)) void loadWorkbenchResource(key);
  }
  if (typeof ResizeObserver === "function") {
    resourceResizeObserver = new ResizeObserver(() => {
      if (tabs) updateResourceTabOverflow(tabs);
      scheduleWorkbenchView();
    });
    resourceResizeObserver.observe(element);
    if (tabs) {
      resourceResizeObserver.observe(tabs);
      for (const tab of tabs.children) resourceResizeObserver.observe(tab);
    }
    for (const viewport of element.querySelectorAll("[data-resource-view]")) resourceResizeObserver.observe(viewport);
  }
  scheduleWorkbenchView();
}

async function resourceClick(command, button) {
  if (button?.closest?.(".resource-menu") && command !== "link-task") {
    shellCloseOverlay({ restoreFocus: false });
  }
  const { key = resourceVisibleKey(), taskId } = button.dataset;
  const note = resourceNote(key);
  switch (command) {
    case "enter": enterResourceWorkbench(); render(); break;
    case "open": openResourceWorkbench(key); break;
    case "new-tab": createWorkbenchNote(""); break;
    case "open-recent":
      resourceWorkbench.companion = "";
      resourceWorkOmni = "";
      resourceAddressMode = false;
      openResourceWorkbench(startResourceKey, { focus: true });
      break;
    case "index-open-address":
      resourceWorkOmni = "";
      resourceAddressMode = true;
      openResourceWorkbench(startResourceKey, { focus: true });
      break;
    case "close-tab": shellCloseOverlay({ restoreFocus: false }); await closeWorkbenchTab(key); break;
    case "create": createWorkbenchNote(document.querySelector("[data-resource-omni]")?.value); break;
    case "file": shellCloseOverlay({ restoreFocus: false }); await chooseWorkbenchFile(); break;
    case "url-focus": {
      resourceAddressMode = true;
      const field = document.querySelector("[data-resource-omni]");
      if (field) { field.placeholder = "输入网址或域名"; field.focus(); field.select(); }
      paintWorkbenchResults();
      break;
    }
    case "index":
      resourceWorkbench.index = !resourceIndexVisible();
      saveResourceWorkbench();
      render();
      document.querySelector('[data-resource-action="index"]')?.focus({ preventScroll: true });
      break;
    case "index-task-filter": showResourceIndexTaskFilter(button); break;
    case "filter-task":
      resourceIndexTask = taskId;
      shellCloseOverlay({ restoreFocus: false });
      render();
      document.querySelector('[data-resource-action="index-task-filter"]')?.focus({ preventScroll: true });
      break;
    case "create-index-note": createWorkbenchNote(""); break;
    case "task-add": showResourceTaskAdd(state.tasks.find(task => task.id === taskId), button); break;
    case "task-file": {
      if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) break;
      button.disabled = true;
      try { await chooseWorkbenchFile(taskId); }
      finally { if (button.isConnected) button.disabled = false; }
      break;
    }
    case "task-attach": {
      const task = state.tasks.find(task => task.id === taskId);
      if (await setTaskResourceMembership(key, task, true, button) && !state.knowledgeOpen && shellActiveTask()?.id === taskId) {
        openResourceQuick(key);
      }
      break;
    }
    case "task-unlink": await unlinkTaskResource(key, shellActiveTask(), button); break;
    case "quick-open": openResourceQuick(key, { focus: button.getAttribute("role") === "menuitemradio" }); break;
    case "quick-switch": showResourceQuickSwitch(shellActiveTask(), button); break;
    case "quick-close": closeResourceQuick(); break;
    case "expand": {
      const source = workspaceNavigation.current();
      openResourceWorkbench(key);
      workspaceRecordResourceExpansion(source);
      break;
    }
    case "split": {
      const candidate = [...resourceWorkbench.tabs, ...resourceCatalog().map(item => item.key)]
        .find(other => other !== key && other !== startResourceKey && resourceDescriptor(other));
      if (!candidate) { shellToast("再打开或新建一份资料即可分屏对照。"); break; }
      if (!resourceWorkbench.tabs.includes(candidate)) resourceWorkbench.tabs.push(candidate);
      resourceWorkbench.companion = candidate;
      saveResourceWorkbench();
      render();
      document.querySelector('[data-resource-action="exit-dual"]')?.focus({ preventScroll: true });
      break;
    }
    case "exit-dual":
      resourceWorkbench.companion = "";
      saveResourceWorkbench();
      render();
      document.querySelector("[data-resource-tab][aria-selected='true']")?.focus({ preventScroll: true });
      break;
    case "linked-task": resourceReturnToTask(taskId); break;
    case "origin": {
      if (note?.sourceNodeId) resourceReturnToTask(note.creatorTaskId, note.sourceNodeId);
      break;
    }
    case "membership": await toggleResourceMembership(key, taskId, button); break;
    case "link-task": showResourceTaskPicker(key, button); break;
    case "note-menu": showResourceNoteMenu(button, key); break;
    case "source":
      if (note) {
        shellCloseOverlay({ restoreFocus: false });
        captureMountedMilkdownDrafts();
        resourceModes.set(key, shellKnowledgeMode(note.id) === "source" ? "edit" : "source");
        knowledgeCurrentEntry(note.id)?.setMode(resourceModes.get(key));
        render();
      }
      break;
    case "outline":
      if (note) {
        shellCloseOverlay({ restoreFocus: false });
        if (knowledgePanels.has(note.id)) knowledgePanels.delete(note.id); else knowledgePanels.add(note.id);
        knowledgeRefreshPanels(note);
        button.setAttribute("aria-pressed", String(knowledgePanels.has(note.id)));
      }
      break;
    case "find":
      shellCloseOverlay({ restoreFocus: false });
      if (note) knowledgeCurrentEntry(note.id)?.openSearch();
      break;
    case "companion":
      if (note) {
        resourceWorkbench.companion = key;
        openResourceWorkbench(startResourceKey, { focus: true });
      }
      break;
    case "copy-note":
      shellCloseOverlay({ restoreFocus: false });
      if (note) await navigator.clipboard.writeText(knowledgeText(note));
      break;
    case "export-note": shellCloseOverlay({ restoreFocus: false }); if (note) shellKnowledgeExportNote(note); break;
    case "reload": await loadWorkbenchResource(key, { force: true }); break;
    case "unlock": await unlockResourceFile(key); break;
    case "file-save": await saveWorkbenchFile(key); break;
    case "file-lock": {
      const draft = resourceDrafts.get(key);
      if (draft?.busy) break;
      if (draft) draft.unlocked = false;
      await resourceBridge.lockLocal(key);
      await loadWorkbenchResource(key, { force: true });
      break;
    }
    case "file-source":
      resourceModes.set(key, resourceModes.get(key) === "source" ? "edit" : "source");
      render();
      break;
    case "recover-draft": case "use-disk": {
      const recover = command === "recover-draft";
      const title = recover ? "继续编辑暂存草稿" : "舍弃暂存草稿";
      const message = recover ? "草稿会载入编辑器。只有再次保存才会替换原文件。" : "将舍弃本机暂存草稿并读取当前磁盘内容。";
      shellMountSurface(`<div class="surface-popover resource-menu" role="dialog" aria-label="${title}">${shellSurfaceHeader(title)}
        <p class="knowledge-dialog-copy">${message}</p>${resourceActionButton(command + "-confirm", title, key)}</div>`, button, 272);
      break;
    }
    case "use-disk-confirm":
      shellCloseOverlay({ restoreFocus: false });
      clearResourceDraft(key);
      await resourceBridge.lockLocal(key);
      await loadWorkbenchResource(key, { force: true });
      break;
    case "recover-draft-confirm":
      shellCloseOverlay({ restoreFocus: false });
      await unlockResourceFile(key, true);
      break;
    case "import": {
      const item = resourceDescriptor(key);
      const content = resourceDrafts.get(key)?.content ?? workspaceReadLocal(workbenchDraftStorageKey(key))?.content ?? item?.content;
      if (typeof content === "string") {
        const longest = (content.match(/~{3,}/g) || []).reduce((length, run) => Math.max(length, run.length), 2);
        const fence = "~".repeat(longest + 1);
        createWorkbenchNote(item.title.replace(/\.[^.]+$/, ""), {
          markdown: item.kind === "code" && content ? fence + "text\n" + content + "\n" + fence + "\n" : content,
          owner: !state.knowledgeOpen && resourceSplitTaskId ? shellActiveTask() : null,
        });
      }
      break;
    }
    case "favorite": {
      const web = resourceWorkbench.web[key];
      web.favorite = !web.favorite;
      saveResourceWorkbench();
      render();
      break;
    }
    case "web-back": case "web-forward": case "web-reload":
      await resourceWebCommand(key, command.slice(4));
      break;
    case "web-external": await openWorkbenchWeb(resourceDescriptor(key)?.url, { external: true }); break;
    case "clear-web":
      shellMountSurface(`<div class="surface-popover resource-menu" role="dialog" aria-label="清除网页登录数据">
        ${shellSurfaceHeader("清除网页登录数据")}<p class="knowledge-dialog-copy">参考网页的登录状态和站点数据将清除。</p>
        ${resourceActionButton("clear-web-confirm", "清除登录数据")}</div>`, button, 278, { alignRight: true });
      break;
    case "clear-web-confirm": {
      button.disabled = true;
      const result = await resourceBridge?.clearWebData();
      if (!result?.success) { button.disabled = false; shellToast(result?.message || "无法清除网页登录数据。"); break; }
      for (const webKey of Object.keys(resourceWorkbench.web)) resourceViews.delete(webKey);
      resourceViewPayload = "";
      shellCloseOverlay({ restoreFocus: true });
      shellToast("已清除网页登录数据");
      break;
    }
  }
}

document.addEventListener("click", event => {
  const filter = event.target.closest?.("[data-resource-index-filter]");
  if (filter) {
    resourceIndexFilter = filter.dataset.resourceIndexFilter;
    paintResourceIndex();
    return;
  }
  const button = event.target.closest?.("[data-resource-action], [data-resource-tab]");
  if (!button) return;
  if (button.dataset.resourceTab) {
    if (button.dataset.resourceTab !== resourceWorkbench.active) openResourceWorkbench(button.dataset.resourceTab);
    document.querySelector("[data-resource-tab][aria-selected='true']")?.focus({ preventScroll: true });
  } else void resourceClick(button.dataset.resourceAction, button).catch(error => shellToast(error.message));
});

document.addEventListener("input", event => {
  if (event.target.matches?.("[data-resource-index-query]") && !event.isComposing) {
    resourceIndexQuery = event.target.value;
    paintResourceIndex();
  }
  if (event.target.matches?.("[data-resource-title]") && !event.isComposing && event.target.value.trim()) {
    saveWorkbenchTitle(event.target);
  }
  if (!event.target.matches?.("[data-resource-omni]") || event.isComposing) return;
  resourceWorkOmni = event.target.value;
  paintWorkbenchResults();
});

document.addEventListener("compositionend", event => {
  if (!event.target.matches?.("[data-resource-index-query]")) return;
  resourceIndexQuery = event.target.value;
  paintResourceIndex();
});

document.addEventListener("change", event => {
  if (event.target.matches?.("[data-resource-title]")) saveWorkbenchTitle(event.target);
});

document.addEventListener("dblclick", event => {
  const tab = event.target.closest?.("[data-resource-tab]");
  const note = resourceNote(tab?.dataset.resourceTab);
  if (!note) return;
  const title = document.querySelector(`[data-resource-title="${CSS.escape(note.id)}"]`);
  title?.focus();
  title?.select();
});

document.addEventListener("dragstart", event => {
  resourceTabDrag = event.target.closest?.("[data-resource-drag]")?.dataset.resourceDrag || "";
  if (resourceTabDrag) event.dataTransfer.setData("application/x-loop-resource-tab", resourceTabDrag);
});
document.addEventListener("dragend", () => { resourceTabDrag = ""; });
document.addEventListener("dragover", event => {
  if (resourceTabDrag && event.target.closest?.("[data-resource-drag]")) event.preventDefault();
});
document.addEventListener("drop", event => {
  const target = event.target.closest?.("[data-resource-drag]")?.dataset.resourceDrag;
  if (!resourceTabDrag || !target || target === resourceTabDrag) return;
  event.preventDefault();
  const index = resourceWorkbench.tabs.indexOf(target);
  resourceWorkbench.tabs = resourceWorkbench.tabs.filter(key => key !== resourceTabDrag);
  resourceWorkbench.tabs.splice(index, 0, resourceTabDrag);
  resourceTabDrag = "";
  saveResourceWorkbench();
  render();
});

document.addEventListener("submit", event => {
  const form = event.target;
  if (form.matches(".resource-omni")) {
    event.preventDefault();
    const input = form.querySelector("input");
    const raw = input.value.trim();
    const url = resourceWebAddress(raw);
    if (url) { resourceWorkOmni = ""; resourceAddressMode = false; openWorkbenchWeb(url); return; }
    if (resourceAddressMode) { shellToast("请输入有效的网址或域名。"); return; }
    const [match] = resourceWorkbenchMatches(raw);
    resourceWorkOmni = "";
    if (raw && match) openResourceWorkbench(match.key);
    else createWorkbenchNote(raw);
  }
  if (form.matches("[data-resource-add]")) {
    event.preventDefault();
    const task = shellActiveTask();
    const popup = form.closest(".resource-add-popover");
    if (!task || task.id !== popup.dataset.taskId || state.knowledgeOpen) return;
    const input = form.querySelector("input");
    if (form.dataset.resourceAdd === "note") createWorkbenchNote(input.value, { owner: task });
    else if (!dataProtectionMessage && !dataTransferInProgress && !taskShareCommitBusy) {
      const url = resourceWebAddress(input.value);
      const error = popup.querySelector("[role='alert']");
      if (url) {
        const key = resourceRegisterWeb(url);
        if (setLocalResourceMembership(key, task.id, true)) openResourceQuick(key);
      } else {
        error.textContent = "请输入有效的 HTTP 或 HTTPS 网址。";
        error.hidden = false;
        input.focus();
      }
    }
  }
  if (form.matches("[data-resource-address]")) {
    event.preventDefault();
    const url = resourceWebAddress(form.querySelector("input").value);
    if (url) void resourceWebCommand(form.dataset.resourceAddress, "go", url);
    else shellToast("请输入有效的网址。");
  }
});

document.addEventListener("keydown", event => {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
  const control = event.target;
  if (control.matches?.("[data-resource-title]") && event.key === "Enter") {
    event.preventDefault();
    saveWorkbenchTitle(control);
    knowledgeCurrentEntry(control.dataset.resourceTitle)?.view.focus();
    return;
  }
  if (control.matches?.("[data-resource-omni]") && event.key === "Enter" && event.shiftKey) {
    const url = resourceWebAddress(control.value);
    if (url) { event.preventDefault(); void openWorkbenchWeb(url, { external: true }); }
  }
  if (control.matches?.("[data-resource-tab]") && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    const tabs = resourceWorkbench.tabs;
    const offset = tabs.indexOf(control.dataset.resourceTab);
    const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1)
      : tabs[(offset + (event.key === "ArrowLeft" ? tabs.length - 1 : 1)) % tabs.length];
    if (next) {
      event.preventDefault();
      openResourceWorkbench(next);
      document.querySelector("[data-resource-tab][aria-selected='true']")?.focus({ preventScroll: true });
    }
  }
});

resourceBridge?.onLocalDrop?.(results => {
  for (const result of Array.isArray(results) ? results : [results]) handleWorkbenchLocal(result);
});
resourceBridge?.onLocalChange?.(change => {
  const key = change.noteId;
  const item = resourceViews.get(key);
  if (!item || !resourceKeepsView(key)) return;
  const draft = resourceDrafts.get(key);
  if (draft?.busy || change.type === "baseline") return;
  if (draft && draft.content !== item.content) {
    draft.conflict = true;
    paintResourceFileStatus(key);
    return;
  }
  if (draft) {
    draft.unlocked = false;
    void resourceBridge.lockLocal(key);
  }
  void loadWorkbenchResource(key, { force: true });
});
resourceBridge?.onChange?.(change => {
  const key = [...resourceViews.keys()].find(key => resourceViews.get(key).viewId === change.id);
  if (!key) return;
  const item = resourceViews.get(key);
  const { id, url, ...update } = change;
  Object.assign(item, update, url ? { url } : {});
  const web = resourceWorkbench.web[key];
  if (web) {
    web.title = item.title;
    if (url && resourceWebAddress(url)) web.url = url;
    saveResourceWorkbench();
  }
  if (resourceIsDisplayed(key)) {
    const form = document.querySelector(`[data-resource-address="${CSS.escape(key)}"]`);
    const field = form?.querySelector("input");
    if (field && field !== document.activeElement && item.url) field.value = item.url;
    if (form) {
      form.querySelector("[data-resource-action='web-back']").disabled = !item.canBack;
      form.querySelector("[data-resource-action='web-forward']").disabled = !item.canForward;
    }
    const tab = document.querySelector(`[data-resource-tab="${CSS.escape(key)}"] span`);
    if (tab && item.title) tab.textContent = item.title;
    paintResourceTitle(key, item.title);
    const viewport = document.querySelector(`[data-resource-view="${CSS.escape(key)}"]`);
    if (viewport) {
      const markup = renderResourceNativeStatus(resourceDescriptor(key));
      if (viewport.innerHTML !== markup) viewport.innerHTML = markup;
    }
    scheduleWorkbenchView();
  }
});
resourceBridge?.onShortcut?.(key => {
  if (key === "o") void chooseWorkbenchFile();
  if (key === "k") shellOpenCommandPalette();
});
void refreshWorkbenchIndex().catch(() => {});

new MutationObserver(() => {
  if (document.querySelector("[data-resource-workbench]")) scheduleWorkbenchView();
}).observe(document.body, { childList: true, subtree: true });

document.addEventListener("beforetoggle", event => {
  if (event.target?.id !== "notion-popover") return;
  if (document.querySelector("[data-resource-workbench]")) {
    if (event.newState === "open") updateWorkbenchView(true);
    else scheduleWorkbenchView();
  } else knowledgeScheduleResourceView();
}, true);

function resourceLocateNoteMatch(noteId, query) {
  let attempts = 0;
  const locate = () => {
    if (resourceWorkbenchNote()?.id !== noteId) return;
    const editor = knowledgeCurrentEntry(noteId);
    if (!editor?.root.isConnected) {
      if (attempts++ < 60) requestAnimationFrame(locate);
      return;
    }
    editor.openSearch(query, { locate: true });
  };
  requestAnimationFrame(locate);
}
