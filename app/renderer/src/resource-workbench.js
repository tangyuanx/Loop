const resourceBridge = window.personalTaskTrack?.knowledgeResources;
const resourceWorkbenchKey = "loop-resource-workbench-v1";
const resourceStored = workspaceReadLocal(resourceWorkbenchKey) || {};
const resourceWorkbench = {
  tabs: Array.isArray(resourceStored.tabs) ? [...new Set(resourceStored.tabs.filter(key => typeof key === "string"))] : [],
  recent: Array.isArray(resourceStored.recent) ? resourceStored.recent.filter(key => typeof key === "string") : [],
  active: typeof resourceStored.active === "string" ? resourceStored.active : "",
  companion: typeof resourceStored.companion === "string" ? resourceStored.companion : "",
  index: typeof resourceStored.index === "boolean" ? resourceStored.index : null,
  canvas: resourceStored.canvas !== false,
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
let resourceWorkbenchAnchor = null;
let resourcePickerBusy = false;
let resourceTabDrag = "";
let resourceViewFrame = 0;
let resourceViewPayload = "";
let resourceResizeObserver;
let resourceIndexLoading = false;
let resourceIndexLoaded = false;
let resourceIndexQuery = "";
let resourceIndexFilter = "recent";
let resourceNarrowIndexOpen = false;
const resourceIndexBreakpoint = matchMedia("(max-width: 1120px)");
let resourceWorkOmni = "";
let resourceAddressMode = false;
let resourceSplitTaskId = "";
let resourceListCollapsedAutomatically = false;
let resourceWasNarrow = innerWidth <= 1400;
const startResourceKey = "start";

function saveResourceWorkbench() {
  workspaceWriteLocal(resourceWorkbenchKey, resourceWorkbench);
}

function resourceWorkbenchVisible() {
  return state.knowledgeOpen || Boolean(resourceSplitTaskId && resourceSplitTaskId === state.activeTaskId
    && !shellIsWide() && !shellTaskIsNote(shellActiveTask()));
}

function resourceNoteKey(noteId) { return "note:" + noteId; }

function resourceNote(key) {
  if (!key?.startsWith("note:")) return null;
  const note = knowledgeFindDocument(key.slice(5));
  return note?.knowledgeNote?.isDeleted ? null : note;
}

function resourceWorkbenchNote() {
  return resourceNote(resourceWorkbench.active) || (state.knowledgeOpen && resourceNote(resourceWorkbench.companion)) || null;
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
  return [...knowledgeTaskNotes(task).map(note => resourceNoteKey(note.id)),
    ...Object.keys(resourceWorkbench.links).filter(key => resourceWorkbench.links[key].includes(task.id))].map(resourceDescriptor).filter(Boolean);
}

function resourceTaskCapsule(task) {
  const count = resourceTaskItems(task).length;
  return `<button type="button" class="resource-capsule" data-resource-action="task-panel" aria-pressed="${resourceSplitTaskId === task.id}">${shellIcon("note")}关联资料${count ? ` <span>${count}</span>` : ""}</button>`;
}

function renderResourceReturnCapsule() {
  const task = state.tasks.find(item => item.id === resourceWorkbenchAnchor?.taskId);
  if (!state.knowledgeOpen || !task) return "";
  return `<button type="button" class="resource-capsule resource-return" data-resource-action="return"
    aria-label="返回任务 · ${escAttr(task.title)}" title="返回任务 · ${escAttr(task.title)}">${shellIcon("arrowBack")}<span>返回任务 · ${esc(task.title)}</span></button>`;
}

function resourceIndexVisible() {
  return resourceIndexBreakpoint.matches ? resourceNarrowIndexOpen : resourceWorkbench.index !== false;
}

function resourceSourceNotes(taskId, nodeId) {
  return state.knowledgeDocuments.filter(note => note.creatorTaskId === taskId && note.sourceNodeId === nodeId)
    .map(note => resourceDescriptor(resourceNoteKey(note.id))).filter(Boolean);
}

function resourceRememberTab(key) {
  if (!resourceWorkbench.tabs.includes(key)) resourceWorkbench.tabs.push(key);
  resourceWorkbench.active = key;
  if (key !== startResourceKey) resourceWorkbench.recent = [key, ...resourceWorkbench.recent.filter(item => item !== key)].slice(0, 80);
  resourceWorkbench.canvas = true;
  saveResourceWorkbench();
}

function enterResourceWorkbench() {
  if (state.knowledgeOpen) return;
  if (["tasks", "today"].includes(shellRoute()) && state.activeTaskId) {
    workspaceRememberScroll();
    resourceWorkbenchAnchor = workspaceSessionPosition || workspaceLocation();
  }
  state.knowledgeOpen = true;
  if (state.taskPane === "notes") state.taskPane = "flow";
  state.settingsOpen = state.reviewOpen = state.calendarOpen = state.trashOpen = false;
}

function openResourceWorkbench(key, { independent = false, focus = false } = {}) {
  const item = resourceDescriptor(key);
  if (!item) return;
  workspaceRememberScroll();
  if (state.knowledgeOpen !== true && (independent || !resourceWorkbenchVisible())) enterResourceWorkbench();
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
  const existing = Object.keys(resourceWorkbench.web).find(key => resourceWorkbench.web[key].url === url || resourceViews.get(key)?.url === url);
  const key = existing || "web:" + url;
  if (!existing) resourceWorkbench.web[key] = { href: url, url, title: new URL(url).hostname, favorite: false };
  openResourceWorkbench(key);
}

function applyWorkbenchView(key, result) {
  const previous = resourceViews.get(key) || {};
  if (result.local) resourceLocal.set(key, { id: key, title: result.title, kind: result.kind, local: true });
  const { id, ...snapshot } = result;
  resourceViews.set(key, { ...previous, ...snapshot, viewId: result.viewId || (result.local ? previous.viewId : id) });
  if (resourceWorkbenchVisible() && [resourceWorkbench.active, resourceWorkbench.companion].includes(key)) render();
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
    if (!resourceWorkbench.tabs.includes(key)) {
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

function handleWorkbenchLocal(result) {
  if (!result?.success) { if (!result?.canceled) shellToast(result?.message || "无法打开本地文件。"); return; }
  restoreResourceDraft(result.id, result);
  applyWorkbenchView(result.id, result);
  openResourceWorkbench(result.id);
}

async function chooseWorkbenchFile() {
  if (!resourceBridge || resourcePickerBusy) return;
  resourcePickerBusy = true;
  try { handleWorkbenchLocal(await resourceBridge.chooseLocal()); }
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
  } finally { draft.busy = false; paintResourceFileStatus(key); }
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
  if (item.viewId) void resourceBridge?.close({ id: item.viewId });
  if (item.local) {
    const draft = resourceDrafts.get(key);
    if (draft) draft.unlocked = false;
    void resourceBridge?.lockLocal(key);
    resourceLocalEditors.get(key)?.editor?.destroy?.();
    resourceLocalEditors.delete(key);
  }
  resourceViews.delete(key);
  saveResourceWorkbench();
  render();
  document.querySelector("[data-resource-tab][aria-selected='true'], [data-resource-action='new-tab']")?.focus({ preventScroll: true });
}

function renderResourceWorkbench({ split = false } = {}) {
  const key = resourceWorkbench.active || startResourceKey;
  const item = resourceDescriptor(key) || resourceDescriptor(startResourceKey);
  const other = !split && key !== resourceWorkbench.companion ? resourceDescriptor(resourceWorkbench.companion) : null;
  const tabs = resourceWorkbench.tabs.map(resourceDescriptor).filter(Boolean).map(tab => {
    const selected = key === tab.key;
    return `<div class="resource-tab" role="presentation" draggable="true" data-resource-drag="${escAttr(tab.key)}">
      <button type="button" role="tab" data-resource-tab="${escAttr(tab.key)}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" title="${escAttr(tab.title)}">${resourceKindIcon(tab)}<span>${esc(tab.title)}</span></button>
      <button type="button" data-resource-action="close-tab" data-key="${escAttr(tab.key)}" aria-label="关闭 ${escAttr(tab.title)}">${shellIcon("close")}</button></div>`;
  }).join("");
  const index = !split && resourceIndexVisible() ? renderWorkbenchIndex() : "";
  return `<section class="resource-workbench${split ? " resource-task-panel" : ""}" data-resource-workbench aria-label="${split ? "任务资料工作台" : "知识笔记工作台"}">
    <header class="resource-tabbar">
      <button type="button" class="icon-button" data-resource-action="${split ? "task-index" : "index"}" aria-label="${split ? "关联资料列表" : "资料索引"}" aria-pressed="${!split && resourceIndexVisible()}">${shellIcon("taskList")}</button>
      <div class="resource-tabstrip" role="tablist" aria-label="资料页签">${tabs}</div>
      <button type="button" class="icon-button resource-tab-add" data-resource-action="new-tab" title="新建笔记或打开资料" aria-label="新建笔记或打开资料">${shellIcon("plus")}</button>
      <button type="button" class="icon-button" data-resource-action="${split ? "expand" : "canvas"}" title="${split ? "全宽打开" : "显示或收起画布"}" aria-label="${split ? "全宽打开" : "显示或收起画布"}" aria-pressed="${resourceWorkbench.canvas}">${shellIcon("expandRecord")}</button>
      ${other ? '<button type="button" class="resource-exit-split" data-resource-action="exit-dual">退出分屏</button>' : ""}
      ${split ? `<button type="button" class="icon-button" data-resource-action="task-panel" aria-label="关闭任务资料">${shellIcon("close")}</button>` : ""}
    </header>
    <div class="resource-workbench-body">${index}
      <div class="resource-canvas${other ? " resource-dual" : ""}" ${!resourceWorkbench.canvas ? "hidden" : ""}>
        ${other ? `<div class="resource-reader">${renderWorkbenchItem(other, false, false)}</div>` : ""}
        <div class="resource-reader">${renderWorkbenchItem(item, split)}</div>
      </div>
    </div>
  </section>`;
}

function resourceKindIcon(item) {
  return shellIcon(item.kind === "web" ? "link" : item.kind === "start" ? "plus" : item.kind === "note" ? "note" : "file");
}

function renderResourceRow(item) {
  const category = item.kind === "web" ? (resourceWorkbench.web[item.key]?.favorite ? "网页收藏" : "网页") : item.local ? "仅本机" : "托管笔记";
  return `<button type="button" class="resource-index-row" data-resource-action="open" data-key="${escAttr(item.key)}" aria-current="${resourceWorkbench.active === item.key}">${resourceKindIcon(item)}<span>${esc(item.title)}</span><small>${category}</small></button>`;
}

function resourceIndexItems() {
  const filter = resourceIndexFilter;
  const catalog = resourceCatalog();
  const items = filter === "recent"
    ? [...new Set([...resourceWorkbench.recent, ...catalog.map(item => item.key)])].map(resourceDescriptor).filter(Boolean)
    : catalog.filter(item => filter === "notes" ? item.kind === "note" : filter === "local" ? item.local : item.kind === "web" && item.favorite);
  const query = resourceIndexQuery.trim().toLocaleLowerCase();
  return query ? items.filter(item => [item.title, item.url].some(value => value?.toLocaleLowerCase().includes(query))) : items;
}

function renderWorkbenchIndex(items = null) {
  const filters = [["recent", "最近"], ["notes", "笔记"], ["local", "文件"], ["web", "收藏"]];
  return `<aside class="resource-index" aria-label="资料索引">${items ? "<header>关联资料</header>" : `
    <div class="resource-index-tools">
      <label class="resource-index-search">${shellIcon("search")}<input type="search" data-resource-index-query aria-label="筛选资料" autocomplete="off" placeholder="筛选资料" value="${escAttr(resourceIndexQuery)}"></label>
      <div class="resource-index-actions">
        <button type="button" class="button" data-resource-action="index-open" aria-haspopup="menu">${shellIcon("folder")}打开</button>
        <button type="button" class="button" data-resource-action="create-index-note">${shellIcon("plus")}新建</button>
      </div>
      <div class="resource-index-filters" role="group" aria-label="资料筛选">${filters.map(([filter, label]) =>
        `<button type="button" data-resource-index-filter="${filter}" aria-pressed="${resourceIndexFilter === filter}">${label}</button>`).join("")}</div>
    </div>`}
    <div class="resource-index-list" ${items ? "" : "data-resource-index-results"}>${renderResourceIndexRows(items || resourceIndexItems())}</div></aside>`;
}

function renderResourceIndexRows(items) {
  return items.map(renderResourceRow).join("") || "<p>暂无匹配资料</p>";
}

function paintResourceIndex() {
  const results = document.querySelector("[data-resource-index-results]");
  if (results) results.innerHTML = renderResourceIndexRows(resourceIndexItems());
  for (const button of document.querySelectorAll("[data-resource-index-filter]")) {
    button.setAttribute("aria-pressed", String(button.dataset.resourceIndexFilter === resourceIndexFilter));
  }
}

function renderWorkbenchStart(split) {
  const associated = split ? resourceTaskItems(shellActiveTask()) : [];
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
    ${associated.length ? `<h3>当前任务</h3><div>${associated.map(renderResourceRow).join("")}</div>` : ""}
    <h3 data-resource-results-heading>最近打开</h3><div data-resource-results></div>
  </div></div>`;
}

function renderWorkbenchItem(item, split, primary = true) {
  if (item.note) return renderKnowledgeDocument(item.note, primary, { workbench: true });
  if (item.kind === "start") return renderWorkbenchStart(split);
  if (item.kind === "web") return renderWorkbenchWeb(item);
  return renderWorkbenchFile(item);
}

function resourceActionButton(action, label, key = "") {
  return `<button class="button" type="button" data-resource-action="${action}" data-key="${escAttr(key)}">${label}</button>`;
}

function renderWorkbenchNoteHead(note) {
  const key = resourceNoteKey(note.id);
  const task = state.tasks.find(task => task.id === note.creatorTaskId);
  const node = task && findNode(task.nodes, note.sourceNodeId);
  const stamp = knowledgeDetail(note).split(" · ").at(-1);
  return `<header class="resource-doc-head">
    <input class="resource-doc-title" data-resource-title="${escAttr(note.id)}" aria-label="笔记标题" value="${escAttr(resourceNoteTitle(note))}" maxlength="160">
    <div class="resource-meta"><span>${note.knowledgeNote.filePath ? "历史关联文件" : "Loop 笔记"}</span><span data-resource-note-status>${esc(resourceNoteSaveLabel(note))}</span>
      <span data-resource-note-sync>${esc(resourceNoteSyncLabel())}</span><span>${esc(stamp)}</span></div>
    <div class="resource-meta">${node ? `<button class="resource-pill" type="button" data-resource-action="origin" data-key="${escAttr(key)}">来源 · ${esc(node.title)}</button>` : ""}
      ${renderWorkbenchTaskLinks(key)}${resourceActionButton("link-task", "关联任务", key)}
      ${resourceActionButton("source", shellKnowledgeMode(note.id) === "source" ? "返回正文" : "源码", key)}
    </div>
  </header>`;
}

function resourceNoteSaveLabel(note) {
  if (note.knowledgeNote.filePath) return knowledgeReceipt(note).text;
  const draft = nodeNoteDrafts.get(noteDraftKey(note.id, ""));
  const acknowledged = persistedKnowledgeReceipts.get(note.id);
  const edited = knowledgeReceiptValue(note, draft?.markdown ?? note.notes);
  if (acknowledged?.notes === edited.notes && acknowledged.attributes === edited.attributes) return "已保存在 Loop";
  if (localSaveOutcome === "failed" || knowledgeSaveStatus(note)?.error) return "本地保存失败 · 当前内容仍在本页";
  return saveInFlight ? "正在保留草稿…" : "等待保存…";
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
          if (resourceWorkbenchVisible() && resourceWorkbench.active === key) handleWorkbenchLocal(result);
        } catch (error) {
          if (resourceWorkbenchVisible() && resourceWorkbench.active === key) shellToast(error.message);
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
  openResourceWorkbench(key, { independent: !owner });
  requestAnimationFrame(() => {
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
  if (tab) { tab.title = title; tab.querySelector("span").textContent = title; }
  knowledgeDidEdit(note.id);
  save();
}

function resourceTaskPanel() {
  const task = shellActiveTask();
  if (!task || shellTaskIsNote(task)) return;
  if (resourceSplitTaskId === task.id) {
    resourceSplitTaskId = "";
    if (resourceListCollapsedAutomatically && state.taskListCollapsed) shellSetTaskListCollapsed(false, { persist: false });
    resourceListCollapsedAutomatically = false;
    render();
    return;
  }
  workspaceRememberScroll();
  resourceSplitTaskId = task.id;
  resourceWorkbench.canvas = true;
  if (state.taskPane === "notes") state.taskPane = "flow";
  if (innerWidth <= 1400 && !state.taskListCollapsed) {
    resourceListCollapsedAutomatically = true;
    shellSetTaskListCollapsed(true, { persist: false });
  }
  const first = resourceTaskItems(task)[0];
  if (first) openResourceWorkbench(first.key);
  else openResourceWorkbench(startResourceKey);
}

window.addEventListener("resize", () => {
  const narrow = innerWidth <= 1400;
  if (narrow && !resourceWasNarrow && resourceSplitTaskId === state.activeTaskId && !state.knowledgeOpen && !state.taskListCollapsed) {
    resourceListCollapsedAutomatically = true;
    shellSetTaskListCollapsed(true, { persist: false });
  }
  resourceWasNarrow = narrow;
  scheduleWorkbenchView();
});

function showResourceTaskPicker(key, button) {
  const current = resourceLinkedTasks(key);
  const tasks = state.tasks.filter(task => !shellTaskIsNote(task));
  const rows = tasks.map(task => `<button type="button" role="menuitemcheckbox" aria-checked="${current.includes(task)}" data-resource-action="membership"
    data-key="${escAttr(key)}" data-task-id="${escAttr(task.id)}">${current.includes(task) ? shellIcon("check") : ""}<span>${esc(task.title)}</span></button>`).join("");
  shellMountSurface(`<div class="surface-popover wb-menu resource-menu" role="menu" aria-label="关联任务"><div class="wb-menu-list">${rows || "<p>暂无任务</p>"}</div></div>`, button, 260);
}

async function toggleResourceMembership(key, taskId, button) {
  const note = resourceNote(key);
  const task = state.tasks.find(task => task.id === taskId);
  if (!task) return;
  const joined = resourceLinkedTasks(key).includes(task);
  if (note) {
    if (!(await knowledgeSetMembership(taskId, note.id, !joined, button))?.success) return;
  } else {
    const ids = resourceWorkbench.links[key] || [];
    resourceWorkbench.links[key] = joined ? ids.filter(id => id !== taskId) : [...ids, taskId];
    saveResourceWorkbench();
  }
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
  const groups = [
    [item("create", "新建笔记"), item("file", "打开本地文件…"), item("new-tab", "最近打开…")],
    [item("source", "切换源码"), item("outline", "大纲"), item("companion", resourceWorkbench.companion === key ? "取消对照笔记" : "设为对照笔记"), item("link-task", "关联任务")],
    [item("copy-note", "复制 Markdown"), item("export-note", "导出笔记…"), item("close-tab", "关闭页签")],
  ];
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
  return Boolean(document.querySelector("#overlay > *, #context-menu-root > *, .task-menu, .feedback-panel, #notion-popover:popover-open"));
}

function keepResourceTabVisible(tabs, tab) {
  const item = tab?.closest(".resource-tab");
  if (!item) return;
  if (item.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = item.offsetLeft;
  else if (item.offsetLeft + item.offsetWidth > tabs.scrollLeft + tabs.clientWidth) {
    tabs.scrollLeft = item.offsetLeft + item.offsetWidth - tabs.clientWidth;
  }
}

function bindResourceWorkbench() {
  const element = document.querySelector("[data-resource-workbench]");
  resourceResizeObserver?.disconnect();
  if (!element) {
    if (resourceViewPayload) {
      resourceViewPayload = "";
      void resourceBridge?.show({}).catch(() => {});
    }
    return;
  }
  const tabs = element.querySelector(".resource-tabstrip");
  keepResourceTabVisible(tabs, tabs.querySelector("[aria-selected='true']"));
  if (!tabs.dataset.resourceScrollBound) {
    tabs.dataset.resourceScrollBound = "true";
    tabs.addEventListener("wheel", event => {
      if (event.ctrlKey || event.deltaX || !event.deltaY || tabs.scrollWidth <= tabs.clientWidth) return;
      const before = tabs.scrollLeft;
      tabs.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? tabs.clientWidth : 1);
      if (tabs.scrollLeft !== before) event.preventDefault();
    }, { passive: false });
    tabs.addEventListener("focusin", event => keepResourceTabVisible(tabs, event.target));
  }
  bindWorkbenchFiles();
  paintWorkbenchResults();
  void refreshWorkbenchIndex();
  const key = resourceWorkbench.active;
  if (key && !resourceViews.has(key)) void loadWorkbenchResource(key);
  if (typeof ResizeObserver === "function") {
    resourceResizeObserver = new ResizeObserver(scheduleWorkbenchView);
    resourceResizeObserver.observe(element);
    for (const viewport of element.querySelectorAll("[data-resource-view]")) resourceResizeObserver.observe(viewport);
  }
  scheduleWorkbenchView();
}

async function resourceClick(command, button) {
  const { key = resourceWorkbench.active, taskId } = button.dataset;
  const note = resourceNote(key);
  switch (command) {
    case "enter": enterResourceWorkbench(); render(); break;
    case "open": openResourceWorkbench(key); break;
    case "new-tab":
      if (state.knowledgeOpen) resourceWorkbench.companion = "";
      resourceWorkOmni = "";
      resourceAddressMode = false;
      openResourceWorkbench(startResourceKey, { focus: true });
      break;
    case "index-open":
      shellMountSurface(`<div class="surface-popover wb-menu resource-menu" role="menu" aria-label="打开资料"><div class="wb-menu-list">
        <button type="button" role="menuitem" data-resource-action="file">${shellIcon("folder")}打开本地文件…</button>
        <button type="button" role="menuitem" data-resource-action="index-open-address">${shellIcon("link")}打开网页…</button>
        <button type="button" role="menuitem" data-resource-action="new-tab">${shellIcon("search")}浏览最近打开</button>
      </div></div>`, button, 180);
      break;
    case "index-open-address":
      resourceWorkOmni = "";
      resourceAddressMode = true;
      openResourceWorkbench(startResourceKey, { focus: true });
      break;
    case "close-tab": shellCloseOverlay({ restoreFocus: false }); await closeWorkbenchTab(key); break;
    case "create":
      createWorkbenchNote(document.querySelector("[data-resource-omni]")?.value,
        { owner: !state.knowledgeOpen && resourceSplitTaskId ? shellActiveTask() : null });
      break;
    case "file": shellCloseOverlay({ restoreFocus: false }); await chooseWorkbenchFile(); break;
    case "url-focus": {
      resourceAddressMode = true;
      const field = document.querySelector("[data-resource-omni]");
      if (field) { field.placeholder = "输入网址或域名"; field.focus(); field.select(); }
      paintWorkbenchResults();
      break;
    }
    case "index":
      if (resourceIndexBreakpoint.matches) resourceNarrowIndexOpen = !resourceNarrowIndexOpen;
      else { resourceWorkbench.index = !resourceIndexVisible(); saveResourceWorkbench(); }
      render();
      document.querySelector('[data-resource-action="index"]')?.focus({ preventScroll: true });
      break;
    case "create-index-note": createWorkbenchNote(""); break;
    case "task-index":
      shellMountSurface(`<div class="surface-popover resource-menu" role="dialog" aria-label="关联资料">${renderWorkbenchIndex(resourceTaskItems(shellActiveTask()))}</div>`, button, 260);
      break;
    case "canvas": resourceWorkbench.canvas = !resourceWorkbench.canvas; saveResourceWorkbench(); render(); break;
    case "exit-dual":
      resourceWorkbench.companion = "";
      saveResourceWorkbench();
      render();
      document.querySelector("[data-resource-tab][aria-selected='true']")?.focus({ preventScroll: true });
      break;
    case "task-panel": resourceTaskPanel(); break;
    case "expand": enterResourceWorkbench(); render(); break;
    case "return":
      if (resourceWorkbenchAnchor) {
        workspaceRememberScroll();
        workspaceApplyPosition(resourceWorkbenchAnchor);
        render();
        workspaceRestoreTarget(resourceWorkbenchAnchor);
      }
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
      }
      break;
    case "companion":
      if (note) {
        if (resourceWorkbench.companion === key) {
          resourceWorkbench.companion = "";
          saveResourceWorkbench();
          shellCloseOverlay({ restoreFocus: false });
          render();
        } else {
          resourceWorkbench.companion = key;
          openResourceWorkbench(startResourceKey, { independent: true, focus: true });
        }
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
    openResourceWorkbench(button.dataset.resourceTab);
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
    else createWorkbenchNote(raw, { owner: !state.knowledgeOpen && resourceSplitTaskId ? shellActiveTask() : null });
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
  if (!item || !resourceWorkbench.tabs.includes(key)) return;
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
  if (resourceWorkbenchVisible() && [resourceWorkbench.active, resourceWorkbench.companion].includes(key)) {
    const form = document.querySelector(`[data-resource-address="${CSS.escape(key)}"]`);
    const field = form?.querySelector("input");
    if (field && field !== document.activeElement && item.url) field.value = item.url;
    if (form) {
      form.querySelector("[data-resource-action='web-back']").disabled = !item.canBack;
      form.querySelector("[data-resource-action='web-forward']").disabled = !item.canForward;
    }
    const tab = document.querySelector(`[data-resource-tab="${CSS.escape(key)}"] span`);
    if (tab && item.title) tab.textContent = item.title;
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

resourceIndexBreakpoint.addEventListener("change", () => {
  resourceNarrowIndexOpen = false;
  if (state.knowledgeOpen) render();
});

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
