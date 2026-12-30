const resourceBridge = window.personalTaskTrack?.knowledgeResources;
const resourceWorkbenchKey = "loop-resource-workbench-v1";
const resourceStored = workspaceReadLocal(resourceWorkbenchKey) || {};
const resourceWorkbench = {
  tabs: Array.isArray(resourceStored.tabs) ? [...new Set(resourceStored.tabs.filter(key => typeof key === "string"))] : [],
  recent: Array.isArray(resourceStored.recent) ? resourceStored.recent.filter(key => typeof key === "string") : [],
  active: typeof resourceStored.active === "string" ? resourceStored.active : "",
  companion: typeof resourceStored.companion === "string" ? resourceStored.companion : "",
  index: typeof resourceStored.index === "boolean" ? resourceStored.index : null,
  width: Number.isFinite(resourceStored.width) ? normalizeSidebarWidth(resourceStored.width) : 276,
  // Use the existing web.favorite as the sole source for legacy web entries.
  favorites: Array.isArray(resourceStored.favorites) ? resourceStored.favorites.filter(key => typeof key === "string") : [],
  aliases: resourceStored.aliases || {},
  opened: resourceStored.opened || {},
  links: resourceStored.links || {},
  web: resourceStored.web || {},
  taskTabs: resourceStored.taskTabs && typeof resourceStored.taskTabs === "object" ? resourceStored.taskTabs : {},
  recentDirs: Array.isArray(resourceStored.recentDirs) ? resourceStored.recentDirs.filter(d => typeof d === "string" && d.trim()) : [],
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
let resourceTaskTabDrag = "";
let resourceTabElements = new Map();
const taskComparisonOrigins = new WeakMap();
let resourceViewFrame = 0;
let resourceViewPayload = "";
let resourceResizeObserver;
let resourceIndexLoading = false;
let resourceIndexLoaded = false;
let resourceIndexQuery = "";
let resourceIndexFilter = "all";
let resourceIndexSort = "opened";
let resourceOnlyFavorites = false;
let resourceOnlyOpen = false;
let resourceIndexSearching = false;
let resourceSearchTimer;
let resourceSearchTerm = "";
let resourceFileMatches = new Set();
const resourceNarrow = matchMedia("(max-width: 1100px)");
let resourceIndexTask = "";
let resourceWorkOmni = "";
let resourceAddressMode = false;
let resourceSplitTaskId = "";
let resourceQuickKey = "";
let resourceQuickRatio = 56;
let resourceListCollapsedAutomatically = false;
let resourceNoteListOwnerId = "";
let resourceStartSaveDir = null; // null = inherit global default; "" = explicit Loop managed; "/path" = explicit dir
let resourceLightReturnTaskId = "";
const resourceQuickBreakpoint = matchMedia("(max-width: 1360px)");
const startResourceKey = "start";

function saveResourceWorkbench() {
  return workspaceWriteLocal(resourceWorkbenchKey, resourceWorkbench);
}

function resourceShortDir(directory) {
  const clean = String(directory || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length <= 2) return clean;
  return "…/" + parts.slice(-2).join("/");
}

function resourceNoteLocationLabel(note) {
  const filePath = note?.knowledgeNote?.filePath;
  if (!filePath) return "Loop 托管";
  const normalized = String(filePath).replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  const dir = slash > 0 ? normalized.slice(0, slash) : "";
  const name = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return dir ? `${resourceShortDir(dir)}/${name}` : name;
}

function resourceRememberSaveDir(directory) {
  const clean = String(directory || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return;
  resourceWorkbench.recentDirs = [clean, ...(resourceWorkbench.recentDirs || []).filter(d => d !== clean)].slice(0, 8);
  saveResourceWorkbench();
}

function resourceDefaultSaveLocation(taskId = "") {
  const taskDir = taskId ? state.knowledgeWorkspace?.saveDirectoriesByTask?.[taskId] : "";
  if (taskDir) return { directory: taskDir, sourceLabel: "本任务默认" };
  const globalDir = state.uiPreferences?.knowledgeDefaultSaveDir || "";
  if (globalDir) return { directory: globalDir, sourceLabel: "全局默认" };
  return { directory: "", sourceLabel: "默认" };
}

function resourceActiveComplexTask() {
  if (state.knowledgeOpen || shellIsWide()) return null;
  const task = shellActiveTask();
  if (!task || shellTaskIsNote(task) || task.kind === "light") return null;
  if (typeof lightFloatTask === "function" && lightFloatTask()) return null;
  return task;
}

function taskUnifiedTabState(task) {
  if (!task?.id) return { openKeys: [], activeKey: "flow", splitWithFlow: false, splitRatio: 38, dualKey: "" };
  const map = resourceWorkbench.taskTabs || (resourceWorkbench.taskTabs = {});
  if (!map[task.id] || typeof map[task.id] !== "object") {
    map[task.id] = { openKeys: [], activeKey: "flow", splitWithFlow: false, splitRatio: 38, dualKey: "" };
  }
  const tt = map[task.id];
  tt.openKeys = Array.isArray(tt.openKeys) ? [...new Set(tt.openKeys.filter(key => Boolean(resourceDescriptor(key))))] : [];
  if (tt.activeKey !== "flow" && !tt.openKeys.includes(tt.activeKey)) {
    tt.activeKey = tt.openKeys[0] || "flow";
  }
  if (tt.dualKey && (!resourceDescriptor(tt.dualKey) || tt.dualKey === tt.activeKey)) tt.dualKey = "";
  if (tt.activeKey === "flow") {
    tt.splitWithFlow = false;
    tt.dualKey = "";
  }
  if (!tt.splitWithFlow) taskComparisonOrigins.delete(tt);
  if (!Number.isFinite(tt.splitRatio)) tt.splitRatio = 38;
  return tt;
}

function taskUnifiedCanvasState(task = resourceActiveComplexTask()) {
  // A remembered tab stays open while the legacy notebook owns the editor.
  if (!task || state.taskPane === "notes") return null;
  const tt = taskUnifiedTabState(task);
  return tt.activeKey === "flow" ? null : tt;
}

function isTaskUnifiedNoteCanvas(task) {
  return Boolean(taskUnifiedCanvasState(task));
}

function resourceWorkbenchVisible() {
  return state.knowledgeOpen || isTaskUnifiedNoteCanvas() || Boolean(resourceQuickItem(shellActiveTask()) && !shellIsWide());
}

function resourceVisibleKey() {
  if (state.knowledgeOpen) return resourceWorkbench.active;
  return taskUnifiedCanvasState()?.activeKey || resourceQuickItem(shellActiveTask())?.key || "";
}

function resourceKeepsView(key) {
  if (resourceWorkbench.tabs.includes(key) || resourceQuickKey === key) return true;
  const task = resourceActiveComplexTask();
  if (task) {
    const tt = taskUnifiedTabState(task);
    if (tt.openKeys.includes(key) || tt.dualKey === key) return true;
  }
  return false;
}

function resourceIsDisplayed(key) {
  if (!resourceWorkbenchVisible()) return false;
  if (resourceVisibleKey() === key) return true;
  if (state.knowledgeOpen && resourceWorkbench.companion === key) return true;
  const tt = taskUnifiedCanvasState();
  return Boolean(tt && !tt.splitWithFlow && tt.dualKey === key);
}

function resourceNoteKey(noteId) { return "note:" + noteId; }

function resourceNote(key) {
  if (!key?.startsWith("note:")) return null;
  const note = knowledgeFindDocument(key.slice(5));
  return note?.knowledgeNote?.isDeleted ? null : note;
}

function resourceWorkbenchNote() {
  return resourceNote(resourceVisibleKey())
    || resourceNote(state.knowledgeOpen ? resourceWorkbench.companion : taskUnifiedCanvasState()?.dualKey);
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
  const alias = resourceWorkbench.aliases[key];
  if (Object.hasOwn(resourceWorkbench.web, key)) {
    const web = resourceWorkbench.web[key];
    return { kind: "web", ...web, ...resourceViews.get(key), key, title: alias || resourceViews.get(key)?.title || web.title };
  }
  if (key?.startsWith("local_")) {
    return { key, title: "本地文件", kind: "local", local: true, ...resourceLocal.get(key), ...resourceViews.get(key), ...(alias ? { title: alias } : {}) };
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
    ...Object.keys(resourceWorkbench.web).map(resourceDescriptor)];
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
  const context = task.tags?.blocked && task.status !== "done" && LoopTaskClosure.blockedContext(task);
  if (!items.length && !context) return "";
  const quickKey = resourceQuickItem(task, items)?.key;
  return `<div class="task-material-row" role="group" aria-label="${context ? "跟进与关联资料" : "任务关联资料"}">
    ${context ? `<button type="button" class="day-wrap pd-context" data-action="day-follow" data-task-id="${escAttr(task.id)}" title="调整跟进">${esc(context)}</button>` : ""}
    ${items.map(item => {
      const key = escAttr(item.key);
      const title = escAttr(item.title);
      return `<span class="task-material-chip" data-resource-kind="${resourceKind(item)}">
        <button type="button" data-resource-action="quick-open" data-key="${key}" aria-pressed="${item.key === quickKey}" title="${title}">
          ${resourceKindIcon(item)}<span>${esc(item.title)}</span></button>
        <button type="button" data-resource-action="task-unlink" data-key="${key}" aria-label="解除关联 ${title}" title="解除关联（保留原资料）">${shellIcon("close")}</button>
      </span>`;
    }).join("")}
    ${items.length ? renderTaskMaterialAdd(task) : ""}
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
  if (key !== startResourceKey) resourceWorkbench.opened[key] = Date.now();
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
  if (resourceNarrow.matches || resourceWorkbench.companion) resourceWorkbench.index = false;
  if (resourceWorkbench.companion === key && key !== resourceWorkbench.active) {
    resourceWorkbench.companion = resourceWorkbench.active;
  }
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
  if (result.local) resourceLocal.set(key, { ...resourceLocal.get(key), id: key, title: result.title,
    kind: result.kind, local: true, lastSavedMtime: result.lastSavedMtime });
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
    if (!state.knowledgeOpen && (lightFloatTask() || shellActiveTask())?.id === taskId) openResourceQuick(result.id);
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

function renderTaskTopbarTabs(task) {
  if (!task || shellTaskIsNote(task) || task.kind === "light") return "";
  const tt = taskUnifiedTabState(task);
  const items = resourceTaskItems(task);
  if (!tt.openKeys.length && !items.length) return "";
  const flowSelected = tt.activeKey === "flow";
  const shortcut = desktopPlatform === "darwin" ? "⌘" : "Ctrl+";
  const flowTab = `<div class="resource-tab task-flow-tab" role="presentation">
    <button type="button" role="tab" data-resource-action="task-tab-select" data-key="flow" aria-selected="${flowSelected}" tabindex="${flowSelected ? 0 : -1}" aria-description="返回处理流" title="${escAttr(task.title)} · 返回处理流 (${shortcut}1)">
      ${shellIcon("taskList")}<span>${esc(task.title || "未命名任务")}</span>
    </button>
  </div>`;
  const docTabs = tt.openKeys.map((key, idx) => {
    const tab = resourceDescriptor(key);
    if (!tab) return "";
    const selected = tt.activeKey === tab.key;
    return `<div class="resource-tab" role="presentation" draggable="true" data-resource-kind="${resourceKind(tab)}" data-task-tab-drag="${escAttr(tab.key)}">
      <button type="button" role="tab" data-resource-tab="${escAttr(tab.key)}" data-resource-action="task-tab-select" data-key="${escAttr(tab.key)}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" title="${escAttr(tab.title)}${idx < 8 ? ` (${shortcut}${idx + 2})` : ""}">${resourceKindIcon(tab)}<span>${esc(tab.title)}</span></button>
      <button type="button" data-resource-action="task-tab-close" data-key="${escAttr(tab.key)}" aria-label="关闭 ${escAttr(tab.title)}" title="关闭页签（不解除任务关联）">${shellIcon("close")}</button></div>`;
  }).join("");
  return `<div class="resource-tabbar resource-tabbar-inline task-unified-tabbar">
    <div class="resource-tabstrip" role="tablist" aria-label="任务与资料页签">${flowTab}${docTabs}</div>
    <button type="button" class="icon-button" data-resource-action="task-add" data-task-id="${escAttr(task.id)}" aria-haspopup="dialog" title="新建笔记或打开关联资料" aria-label="新建笔记或打开关联资料">${shellIcon("plus")}</button>
    ${tt.splitWithFlow ? `<button type="button" class="task-split-flow-toggle" data-resource-action="task-toggle-split" title="结束与处理流对照，返回笔记">${shellIcon("columns")}<span>退出对照</span></button>` : ""}
  </div>`;
}

function renderTaskWorkbenchCanvas(task, tt) {
  const item = resourceDescriptor(tt.activeKey);
  if (!item) return "";
  const key = item.key;
  const other = !tt.splitWithFlow && tt.dualKey && tt.dualKey !== key ? resourceDescriptor(tt.dualKey) : null;
  const note = item.note;
  return `<section class="resource-workbench task-unified-workbench" data-resource-workbench aria-label="知识笔记工作台">
    <div class="resource-workbench-main">
      <div class="resource-canvas${other ? " resource-dual" : ""}">
        <div class="resource-float-tools" aria-label="笔记工具">
          ${note ? `<button type="button" class="icon-button" data-resource-action="find" data-key="${escAttr(key)}" title="查找当前笔记 (⌘F)" aria-label="查找当前笔记">${shellIcon("search")}</button>` : ""}
          ${other ? `<button type="button" class="icon-button" data-resource-action="task-close-dual" title="合并为单栏" aria-label="合并为单栏">${shellIcon("close")}</button>` : ""}
          <button type="button" class="icon-button" data-resource-action="note-menu" data-key="${escAttr(key)}" title="更多笔记操作" aria-label="更多笔记操作" aria-haspopup="menu" aria-expanded="false">${shellIcon("moreHorizontal")}</button>
        </div>
        ${other ? `<div class="resource-reader">${renderWorkbenchItem(other, { primary: false })}</div>` : ""}
        <div class="resource-reader">${renderWorkbenchItem(item)}</div>
      </div>
    </div>
  </section>`;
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
    ${resourceIconButton("new-tab", "plus", resourceIndexVisible() ? "新建笔记" : "打开起始页")}
  </div>`;
}

function renderResourceWorkbench() {
  const item = resourceDescriptor(resourceWorkbench.active) || resourceDescriptor(startResourceKey);
  const key = item.key;
  const other = key !== resourceWorkbench.companion ? resourceDescriptor(resourceWorkbench.companion) : null;
  return `<section class="resource-workbench${resourceIndexDrawer() ? " is-drawer" : ""}" data-resource-workbench aria-label="知识笔记工作台">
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


function resourceFavorite(key) {
  return Boolean(resourceWorkbench.web[key]?.favorite || resourceWorkbench.favorites.includes(key));
}

function resourceModified(item) {
  return item.lastSavedMtime || Date.parse(item.note?.updatedAt || item.updatedAt) || 0;
}

function resourceMatches(item, term) {
  if (!term) return true;
  const fields = [item.title, item.url, item.displayPath, resourceLocal.get(item.key)?.title,
    item.note?.knowledgeNote.filePath, item.note && knowledgeText(item.note),
    resourceDrafts.get(item.key)?.content ?? item.content];
  return fields.some(text => text?.toLocaleLowerCase().includes(term))
    || (term === resourceSearchTerm && resourceFileMatches.has(item.key));
}

function searchResourceFiles(value) {
  clearTimeout(resourceSearchTimer);
  const term = resourceSearchTerm = value.trim().toLocaleLowerCase();
  resourceFileMatches.clear();
  if (!term || !resourceBridge?.searchLocal) return;
  resourceSearchTimer = setTimeout(async () => {
    const result = await resourceBridge.searchLocal(term).catch(() => null);
    if (term !== resourceSearchTerm) return;
    if (!result?.success) return shellToast("本地文件检索失败，请重试。");
    resourceFileMatches = new Set(result.ids);
    paintResourceIndex();
    paintWorkbenchResults();
  }, 140);
}

function renderResourceRow(item, { indexed = false } = {}) {
  const { key, title } = item;
  const category = item.kind === "web" ? new URL(item.url).hostname
    : item.local ? item.displayPath || "仅本机" : "Loop 笔记";
  const stamp = resourceIndexSort === "opened" && resourceWorkbench.opened[key] || resourceModified(item);
  const time = stamp ? new Date(stamp).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "—";
  const open = resourceWorkbench.tabs.includes(key);
  const favorite = resourceFavorite(key);
  const row = `<button type="button" class="resource-index-row" data-resource-kind="${resourceKind(item)}" data-resource-action="open" data-key="${escAttr(key)}"
    aria-current="${resourceWorkbench.active === key}" title="${escAttr(title)}">${resourceKindIcon(item)}
    ${indexed ? `<span class="resource-index-row-text"><span>${esc(title)}</span>
      <small><span>${esc(category)}</span><time>${esc(time)}</time></small></span>
      ${open ? '<i class="resource-open-dot" aria-label="已打开"></i>' : ""}` : `<span>${esc(title)}</span><small>${esc(category)}</small>`}</button>`;
  if (!indexed) return row;
  return `<div class="resource-index-entry">${row}
    <button type="button" class="resource-star" data-resource-action="favorite" data-key="${escAttr(key)}"
      aria-pressed="${favorite}" aria-label="${favorite ? "取消收藏" : "收藏"} ${escAttr(title)}">${shellIcon("star")}</button></div>`;
}

function resourceIndexItems() {
  const task = state.tasks.find(task => task.id === resourceIndexTask);
  const keys = task ? new Set(resourceTaskItems(task).map(item => item.key)) : null;
  const query = resourceIndexQuery.trim().toLocaleLowerCase();
  const order = new Map(resourceWorkbench.recent.map((key, i) => [key, i]));
  const items = resourceCatalog().filter(item =>
    (resourceIndexFilter === "all" || (resourceIndexFilter === "local" ? item.local : item.kind === resourceIndexFilter))
    && (!keys || keys.has(item.key)) && (!resourceOnlyOpen || resourceWorkbench.tabs.includes(item.key))
    && (!resourceOnlyFavorites || resourceFavorite(item.key)) && resourceMatches(item, query));
  return items.sort((a, b) => {
    if (resourceIndexSort === "title") return a.title.localeCompare(b.title, "zh-CN", { numeric: true });
    if (resourceIndexSort === "updated") return resourceModified(b) - resourceModified(a);
    return (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity)
      || (resourceWorkbench.opened[b.key] || 0) - (resourceWorkbench.opened[a.key] || 0);
  });
}

function resourceIndexDrawer() {
  return resourceNarrow.matches || Boolean(resourceWorkbench.companion && resourceWorkbench.companion !== resourceWorkbench.active);
}

function renderResourceIndexHeader() {
  const filtered = Boolean(resourceOnlyFavorites || resourceOnlyOpen || resourceIndexTask || resourceIndexSort !== "opened");
  return `<div class="resource-index-tools list-heading">
    ${resourceIndexSearching ? `<label class="resource-index-search">${shellIcon("search")}
      <input type="search" data-resource-index-query aria-label="搜索资料" autocomplete="off" placeholder="搜索资料" value="${escAttr(resourceIndexQuery)}"></label>
      ${resourceIconButton("index-search", "close", "关闭资料搜索")}`
    : `<h2><span class="list-title">知识笔记</span><span class="count" data-index-count>${resourceIndexItems().length}</span></h2>
       ${resourceIconButton("index-search", "search", "搜索资料")}`}
    ${resourceIconButton("index-task-filter", "filter", "资料排序与筛选", "", filtered)}
    ${resourceIconButton("create-index-note", "plus", "添加资料")}
  </div>`;
}

function renderWorkbenchIndex() {
  const filters = [["all", "全部"], ["note", "笔记"], ["local", "文件"], ["web", "网页"]];
  return `<aside class="resource-index" aria-label="资料索引">
    <div class="resource-index-filters" role="group" aria-label="资料筛选">${filters.map(([filter, label]) =>
      `<button type="button" data-resource-index-filter="${filter}" aria-pressed="${resourceIndexFilter === filter}">${label}</button>`).join("")}</div>
    <div class="resource-index-list" data-resource-index-results>${renderResourceIndexRows(resourceIndexItems())}</div>
    <span class="list-resizer" data-index-resizer role="separator" tabindex="0" aria-orientation="vertical"
      aria-label="调整资料索引宽度" aria-valuemin="230" aria-valuemax="460" aria-valuenow="${resourceWorkbench.width}"></span>
  </aside>`;
}

function renderResourceIndexRows(items) {
  if (!items.length) return "<p>暂无匹配资料</p>";
  const pinned = [], remaining = [];
  for (const item of items) (resourceFavorite(item.key) ? pinned : remaining).push(item);
  const section = (group, label) => {
    if (!group.length) return "";
    const heading = label ? `<p>${label} <span>${group.length}</span></p>` : "";
    return heading + group.map(item => renderResourceRow(item, { indexed: true })).join("");
  };
  const sortLabel = { opened: "最近打开", updated: "最近修改", title: "按标题" };
  return section(pinned, "已置顶 · 收藏") + section(remaining, pinned.length ? sortLabel[resourceIndexSort] : "");
}

function paintResourceIndex() {
  const results = document.querySelector("[data-resource-index-results]");
  if (!results) return;
  const items = resourceIndexItems();
  const count = document.querySelector("[data-index-count]");
  if (count) count.textContent = items.length;
  results.innerHTML = renderResourceIndexRows(items);
  for (const button of document.querySelectorAll("[data-resource-index-filter]")) {
    button.setAttribute("aria-pressed", String(button.dataset.resourceIndexFilter === resourceIndexFilter));
  }
}

function bindResourceIndexResize(handle) {
  if (!handle || handle.dataset.bound) return;
  handle.dataset.bound = "true";
  function resize(value) {
    resourceWorkbench.width = normalizeSidebarWidth(value);
    handle.closest(".app").style.setProperty("--resource-index-width", resourceWorkbench.width + "px");
    handle.setAttribute("aria-valuenow", resourceWorkbench.width);
  }
  handle.addEventListener("keydown", event => {
    const value = { Home: 230, End: 460, ArrowLeft: resourceWorkbench.width - 10, ArrowRight: resourceWorkbench.width + 10 }[event.key];
    if (value === undefined) return;
    event.preventDefault();
    resize(value);
    saveResourceWorkbench();
  });
  handle.addEventListener("pointerdown", event => {
    if (event.button || !event.isPrimary) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const initial = resourceWorkbench.width;
    const move = next => resize(initial + next.clientX - event.clientX);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", () => {
      handle.removeEventListener("pointermove", move);
      saveResourceWorkbench();
    }, { once: true });
  });
}

function renderWorkbenchStart() {
  const effectiveDir = resourceStartSaveDir === null
    ? (state.uiPreferences?.knowledgeDefaultSaveDir || "")
    : resourceStartSaveDir;
  const locText = effectiveDir ? resourceShortDir(effectiveDir) : "Loop 托管";
  return `<div class="resource-start"><div class="resource-start-inner">
    <header><h2>打开一份资料，或直接开始记录</h2>
      <p>Loop 笔记、本地文档与参考网页统一工作台 · 外部文件默认只读</p></header>
    <form class="resource-omni"><label class="resource-visually-hidden" for="resource-omni">搜索、输入网址或笔记标题</label>
      ${shellIcon("search")}<input data-resource-omni id="resource-omni" type="text" autocomplete="off" placeholder="${resourceAddressMode ? "输入网址或域名" : "搜索资料、输入网址或新笔记标题"}" value="${escAttr(resourceWorkOmni)}">
      <span class="resource-omni-hint">⌘O 打开文件</span>
      <button type="submit" data-resource-submit hidden></button>
    </form>
    <div class="resource-start-loc">
      <span>新建保存位置：</span>
      <button type="button" class="resource-loc-pill${effectiveDir ? " is-local" : ""}" data-resource-action="start-location" title="${escAttr(effectiveDir || "Loop 本地工作区（支持 Notion 同步）")}">
        ${shellIcon(effectiveDir ? "folder" : "note")}<span>${esc(locText)}</span>${shellIcon("down")}
      </button>
    </div>
    <div class="resource-entry-cards">
      <button type="button" data-resource-action="create" aria-label="新建笔记"><span class="resource-card-icon">${shellIcon("note")}</span><span><b>新建笔记</b><small>无框直写 · 自动保存</small></span></button>
      <button type="button" data-resource-action="file" aria-label="打开本地文件"><span class="resource-card-icon">${shellIcon("folder")}</span><span><b>打开本地文件</b><small>.md / .pdf / 代码只读</small></span></button>
      <button type="button" data-resource-action="url-focus" aria-label="打开网页"><span class="resource-card-icon">${shellIcon("link")}</span><span><b>打开网页</b><small>轻量页签 · 支持分屏对照</small></span></button>
    </div>
    <p class="resource-drop-hint">拖入本地文件即可打开</p>
    <h3 data-resource-results-heading hidden>搜索结果</h3><div data-resource-results></div>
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
  const bound = Boolean(note.knowledgeNote?.filePath);
  const locPill = `<button class="resource-loc-pill${bound ? " is-local" : ""}" type="button" data-resource-action="note-location" data-key="${escAttr(key)}" aria-haspopup="menu" title="${escAttr(bound ? `保存位置：${note.knowledgeNote.filePath}（点击更改位置或移动）` : "保存在 Loop 本地工作区（点击保存到本机文件夹…）")}">${shellIcon(bound ? "folder" : "note")}<span>${esc(resourceNoteLocationLabel(note))}</span>${shellIcon("down")}</button>`;
  const origin = node ? `<button class="resource-pill" type="button" data-resource-action="origin" data-key="${escAttr(key)}">来源 · ${esc(node.title)}</button>` : "";
  const activeTaskId = resourceActiveComplexTask()?.id || "";
  const taskLinks = resourceLinkedTasks(key)
    .filter(item => item.id !== activeTaskId)
    .map(item => `<button type="button" class="resource-pill" data-resource-action="linked-task" data-key="${escAttr(key)}" data-task-id="${escAttr(item.id)}">${esc(item.title)}</button>`)
    .join("");
  return `<header class="resource-doc-head resource-doc-head-lite">
    <input class="resource-doc-title" data-resource-title="${escAttr(note.id)}" aria-label="笔记标题" value="${escAttr(resourceNoteTitle(note))}">
    ${quick ? `<div class="resource-meta resource-meta-single">${locPill}${origin}</div>` : `
      <div class="resource-meta resource-meta-single">
        ${locPill}
        <span data-resource-note-status data-state="${escAttr(status.state)}">${esc(status.text)}</span>
        ${origin}
        ${taskLinks}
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
  if (item.kind === "pdf") {
    if (item.status !== "failed") return '<p role="status">正在打开 PDF…</p>';
    return `<div class="resource-native-error"><p role="alert">${esc(item.message || "PDF 无法载入。")}</p>
      ${resourceActionButton("pdf-external", "使用系统应用打开", item.key)}</div>`;
  }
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
        <div class="resource-meta resource-file-meta"><span class="resource-path" title="${escAttr(updated)}">${esc(item.displayPath || resourceLocal.get(item.key)?.title || item.title)}</span>
          <span>仅本机 · ${draft?.unlocked ? "可写回" : "只读"}</span>${renderWorkbenchTaskLinks(item.key)}${resourceActionButton("link-task", "关联任务", item.key)}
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
  if (!term) return [];
  return resourceCatalog().filter(item => resourceMatches(item, term)).slice(0, 24);
}

function resourceOmniTarget(query, matches) {
  const url = resourceWebAddress(query);
  const match = matches[0];
  // A known filename such as 配置.yaml can also look like a domain.
  if (!resourceAddressMode && match && match.title.toLocaleLowerCase() === query.toLocaleLowerCase() &&
      !/^https?:\/\//i.test(query)) return { match };
  return url || resourceAddressMode ? { url } : { match };
}

function paintWorkbenchResults() {
  const field = document.querySelector("[data-resource-omni]");
  if (!field) return;
  const query = field.value.trim();
  const matches = resourceWorkbenchMatches(query);
  const list = document.querySelector("[data-resource-results]");
  list.innerHTML = matches.map(renderResourceRow).join("") || (query ? "<p>没有匹配资料</p>" : "");
  document.querySelector("[data-resource-results-heading]").hidden = !query;
  const submit = document.querySelector("[data-resource-submit]");
  submit.hidden = !query;
  document.querySelector(".resource-omni-hint").hidden = Boolean(query);
  const { url, match } = resourceOmniTarget(query, matches);
  submit.textContent = !query ? "" : url || resourceAddressMode ? "↵ 打开网页" : match ? "↵ 打开" : "↵ 新建笔记";
}


function resourceMenuItem(action, label, key = "", attributes = "") {
  return `<button type="button" role="menuitem" data-resource-action="${action}" data-key="${escAttr(key)}" ${attributes}><span>${esc(label)}</span></button>`;
}

function mountResourceMenu(button, label, groups, width = 202) {
  const rows = groups.filter(group => group.length).map(group => group.join("")).join('<div class="menu-divider"></div>');
  return shellMountSurface(`<div class="surface-popover wb-menu resource-menu list-action-menu" role="menu" aria-label="${label}">
    <div class="wb-menu-list">${rows}</div></div>`, button, width, { alignRight: true });
}

function showResourceIndexTaskFilter(button) {
  const option = (action, key, title, checked, type = "radio") =>
    `<button type="button" role="menuitem${type}" aria-checked="${checked}" data-resource-action="${action}" data-key="${escAttr(key)}">
      <span>${esc(title)}</span>${checked ? shellIcon("check") : ""}</button>`;
  const tasks = state.tasks.filter(task => !shellTaskIsNote(task) && resourceTaskItems(task).length);
  mountResourceMenu(button, "资料排序与筛选", [
    [["opened", "最近打开"], ["updated", "最近修改"], ["title", "按标题"]].map(([key, title]) =>
      option("index-sort", key, title, resourceIndexSort === key)),
    [option("only-starred", "", "仅看收藏", resourceOnlyFavorites, "checkbox"),
      option("only-open", "", "仅看已打开", resourceOnlyOpen, "checkbox")],
    [option("filter-task", "", "全部关联任务", !resourceIndexTask),
      ...tasks.map(task => option("filter-task", task.id, task.title, resourceIndexTask === task.id))],
  ], 218);
}

function showResourceAddMenu(button) {
  mountResourceMenu(button, "添加资料", [[resourceMenuItem("create-blank", "新建笔记"),
    resourceMenuItem("file", "打开本地文件…"), resourceMenuItem("index-open-address", "打开参考网页…")]]);
}

function showResourceContext(button) {
  const key = button.dataset.key || button.dataset.resourceTab;
  const item = resourceDescriptor(key);
  if (!item || item.kind === "start") return;
  const command = (action, label) => resourceMenuItem(action, label, key);
  mountResourceMenu(button, "资料操作", [
    [command("open", "在新页签打开"), command("open-right", "在右侧分屏打开")],
    [command("favorite", resourceFavorite(key) ? "取消收藏" : "收藏"),
      command("rename-resource", item.note ? "重命名" : "重命名显示名称"), command("link-task", "关联任务…")],
    ...(button.dataset.resourceTab && item.note ? [[command("copy-note", "复制 Markdown"), command("companion", "设为对照笔记")]] : []),
    [command("delete-resource", item.note ? "移至最近删除" : "从工作台删除…")],
  ]);
}

function resourcePreventEdit(item) {
  if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy ||
      item?.note && (knowledgeFileWriteBusy.has(item.note.id) || knowledgeMembershipBusy.size)) {
    shellToast("工作区正在处理其他操作，请稍后再试。");
    return true;
  }
  return false;
}

function renameResource(key, button) {
  const item = resourceDescriptor(key);
  if (!item || resourcePreventEdit(item)) return;
  const label = item.note ? "重命名笔记" : "重命名显示名称";
  const dialog = shellMountSurface(`<div class="surface-popover resource-menu" role="dialog" aria-label="${label}">
    ${shellSurfaceHeader(label)}<form><input type="text" autofocus aria-label="${label}" required value="${escAttr(item.title)}">
    <button class="button" type="submit">保存</button></form></div>`, button, 280);
  const field = dialog.querySelector("input");
  field.select();
  dialog.querySelector("form").addEventListener("submit", event => {
    event.preventDefault();
    const title = field.value.trim();
    if (!title || resourcePreventEdit(item)) return;
    if (item.note) {
      if (resourceNote(key) !== item.note) return;
      field.dataset.resourceTitle = item.note.id;
      saveWorkbenchTitle(field);
    } else {
      const previous = resourceWorkbench.aliases[key];
      resourceWorkbench.aliases[key] = title;
      if (!saveResourceWorkbench()) {
        resourceWorkbench.aliases[key] = previous;
        return shellToast("显示名称保存失败，请重试。");
      }
    }
    shellCloseOverlay({ restoreFocus: false });
    render();
    focusResourceRow(key);
  });
}

function focusResourceRow(key) {
  document.querySelector(`.resource-index-row[data-key="${CSS.escape(key)}"], [data-resource-tab="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function removeResourceTabReferences(key) {
  resourceWorkbench.tabs = resourceWorkbench.tabs.filter(tab => tab !== key);
  resourceWorkbench.recent = resourceWorkbench.recent.filter(tab => tab !== key);
  if (resourceWorkbench.active === key) resourceWorkbench.active = resourceWorkbench.tabs.at(-1) || "";
  if (resourceWorkbench.companion === key || resourceWorkbench.companion === resourceWorkbench.active) resourceWorkbench.companion = "";
  if (resourceQuickKey === key) resourceQuickKey = "";
}

async function forgetResource(key, button) {
  const item = resourceDescriptor(key);
  if (!item || item.note || button.disabled || resourcePreventEdit(item)) return;
  const draft = resourceDrafts.get(key);
  if (draft?.busy || draft?.error || draft?.conflict || workspaceReadLocal(workbenchDraftStorageKey(key)) || resourceLoads.has(key)) {
    return shellToast("文件仍在读取或有暂存草稿，请先处理。");
  }
  button.disabled = true;
  try {
    if (item.local) {
      const result = await resourceBridge.forgetLocal(key);
      if (!result?.success) throw Error(result?.message || "文件授权移除失败。");
    }
    releaseWorkbenchView(key);
    removeResourceTabReferences(key);
    resourceLocal.delete(key);
    resourceDrafts.delete(key);
    for (const map of [resourceWorkbench.aliases, resourceWorkbench.opened, resourceWorkbench.links, resourceWorkbench.web]) delete map[key];
    resourceWorkbench.favorites = resourceWorkbench.favorites.filter(id => id !== key);
    if (!saveResourceWorkbench()) shellToast("工作台变更未能保存，请检查本机存储。");
    shellCloseOverlay({ restoreFocus: false });
    render();
    document.querySelector('[data-resource-action="index"]')?.focus();
  } finally { button.disabled = false; }
}

function toggleResourceFavorite(key) {
  const web = resourceWorkbench.web[key];
  const was = resourceFavorite(key);
  const previous = resourceWorkbench.favorites;
  if (web) web.favorite = !was;
  else resourceWorkbench.favorites = was ? previous.filter(id => id !== key) : [...previous, key];
  if (!saveResourceWorkbench()) {
    if (web) web.favorite = was;
    resourceWorkbench.favorites = previous;
    return shellToast("收藏保存失败，请重试。");
  }
  const viewer = document.querySelector(`.resource-browser-bar [data-resource-action="favorite"][data-key="${CSS.escape(key)}"]`);
  viewer?.setAttribute("aria-pressed", String(!was));
  paintResourceIndex();
  paintWorkbenchResults();
  const star = document.querySelector(`.resource-star[data-key="${CSS.escape(key)}"]`);
  (star || viewer || document.querySelector('[data-resource-action="index-task-filter"]'))?.focus({ preventScroll: true });
}

async function createWorkbenchNote(title, { markdown = "", owner, sourceNode, saveDirectory, focusBody = false } = {}) {
  if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) {
    shellToast("工作区暂时无法写入。");
    return null;
  }
  const name = String(title || "").trim() || "未命名";
  const note = knowledgeAddDocument(name, markdown, owner);
  const key = resourceNoteKey(note.id);
  if (sourceNode && owner) note.sourceNodeId = sourceNode.id;
  resourceModes.set(key, "edit");
  knowledgeDidEdit(note.id);
  save();
  const targetDir = saveDirectory !== undefined
    ? String(saveDirectory || "")
    : (state.knowledgeOpen
      ? (resourceStartSaveDir === null ? (state.uiPreferences?.knowledgeDefaultSaveDir || "") : resourceStartSaveDir)
      : resourceDefaultSaveLocation(owner?.id).directory);
  const inComplexTask = Boolean(owner && !state.knowledgeOpen && resourceActiveComplexTask()?.id === owner.id);
  if (inComplexTask) openInTaskUnifiedTab(owner.id, key, { focus: true });
  else if (owner && !state.knowledgeOpen && lightFloatTask()?.id === owner.id && owner.kind === "light") {
    resourceLightReturnTaskId = owner.id;
    openResourceWorkbench(key);
  } else {
    openResourceWorkbench(key);
    requestAnimationFrame(() => {
      if (resourceWorkbenchNote()?.id !== note.id) return;
      if (focusBody) return knowledgeCurrentEntry(note.id)?.focusEditingSurface?.();
      const field = document.querySelector(`[data-resource-title="${CSS.escape(note.id)}"]`);
      field?.focus({ preventScroll: true });
      if (!title) field?.select();
    });
  }
  if (targetDir && desktopKnowledgeFile?.save) {
    const saved = await saveKnowledgeTask(note.id, { createInDirectory: targetDir });
    if (saved?.success) {
      resourceRememberSaveDir(targetDir);
      render();
    }
  }
  return note;
}

function saveWorkbenchTitle(field, { commitDisk = false } = {}) {
  if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) return;
  const note = knowledgeFindDocument(field.dataset.resourceTitle);
  if (!note) return;
  const title = field.value.trim() || "未命名";
  const changed = resourceNoteTitle(note) !== title;
  if (changed) {
    if (!state.tasks.includes(note)) note.title = title;
    note.updatedAt = now();
    note.knowledgeNote = { ...note.knowledgeNote, title, updatedAt: note.updatedAt };
    for (const tab of document.querySelectorAll(`[data-resource-tab="${CSS.escape(resourceNoteKey(note.id))}"]`)) {
      tab.title = title;
      const span = tab.querySelector("span");
      if (span) span.textContent = title;
      tab.nextElementSibling?.setAttribute("aria-label", "关闭 " + title);
    }
    paintResourceTitle(resourceNoteKey(note.id), title);
    paintResourceIndex();
    knowledgeDidEdit(note.id);
    save();
  }
  if (commitDisk && desktopKnowledgeFile?.rename) {
    void knowledgeSaveQueue.run(note.id, async () => {
      if (!knowledgeHasDocument(note) || !note.knowledgeNote?.filePath || resourceNoteTitle(note) !== title) return;
      const currentFile = note.knowledgeNote.filePath;
      const result = await desktopKnowledgeFile.rename({
        noteId: note.knowledgeNote.noteId || note.id,
        filePath: currentFile,
        title,
        boundPaths: boundKnowledgeFilePaths(note.id),
        lastSavedHash: note.knowledgeNote.lastSavedHash,
        lastSavedMtime: note.knowledgeNote.lastSavedMtime,
      });
      if (!result?.success) return showWorkspaceError(knowledgeRenameFailureText(result));
      if (result.unchanged || !knowledgeHasDocument(note) || note.knowledgeNote.filePath !== currentFile) return;
      note.knowledgeNote = {
        ...note.knowledgeNote,
        filePath: result.filePath,
        fileName: result.fileName,
        lastSavedMtime: result.lastSavedMtime ?? note.knowledgeNote.lastSavedMtime,
      };
      save();
      const locBtn = document.querySelector(`[data-resource-action="note-location"][data-key="${CSS.escape(resourceNoteKey(note.id))}"]`);
      if (locBtn) {
        const span = locBtn.querySelector("span");
        if (span) span.textContent = resourceNoteLocationLabel(note);
        locBtn.title = `保存位置：${result.filePath}（点击更改位置或移动）`;
      }
    }).catch(error => showWorkspaceError(knowledgeRenameFailureText(error)));
  }
}

function returnToTaskFlow(task) {
  workspaceRememberScroll();
  const tt = taskUnifiedTabState(task);
  tt.activeKey = "flow";
  tt.splitWithFlow = false;
  tt.dualKey = "";
  state.taskPane = "flow";
  saveResourceWorkbench();
  render();
}

function openInTaskUnifiedTab(taskId, key, { splitWithFlow, focus = false } = {}) {
  const task = state.tasks.find(item => item.id === taskId);
  const item = task && resourceDescriptor(key);
  if (!task || !item) return;
  workspaceRememberScroll();
  if (state.taskPane === "notes" && state.activeTaskId === taskId) {
    workbenchSetFocus(false);
    state.taskPane = "flow";
  }
  const tt = taskUnifiedTabState(task);
  if (!tt.openKeys.includes(key)) tt.openKeys.push(key);
  tt.activeKey = key;
  if (splitWithFlow !== undefined) tt.splitWithFlow = Boolean(splitWithFlow);
  if (tt.splitWithFlow) tt.dualKey = "";
  rememberWorkbenchRecent(key);
  saveResourceWorkbench();
  shellCloseOverlay({ restoreFocus: false });
  render();
  if (focus && item.note) focusNewResourceNote(item.note.id);
  if (item.note?.knowledgeNote.filePath) {
    knowledgePresentedConflicts.delete(item.note);
    void knowledgeInspectFileChange(item.note);
  }
  void loadWorkbenchResource(key);
}

function closeTaskUnifiedTab(taskId, key) {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return;
  const tt = taskUnifiedTabState(task);
  const index = tt.openKeys.indexOf(key);
  if (index < 0) return;
  const desc = resourceDescriptor(key);
  tt.openKeys = tt.openKeys.filter(id => id !== key);
  if (tt.dualKey === key) tt.dualKey = "";
  if (tt.activeKey === key) {
    tt.activeKey = tt.openKeys[index] || tt.openKeys[index - 1] || "flow";
    if (tt.activeKey === "flow") tt.splitWithFlow = false;
  }
  if (!resourceKeepsView(key)) releaseWorkbenchView(key);
  saveResourceWorkbench();
  render();
  if (desc) shellToast(`已关闭页签「${desc.title}」（仍保留在本任务关联资料中）`);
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

function openResourceQuick(key, { focus = false, splitWithFlow } = {}) {
  // A floating light item keeps a different complex task active underneath it.
  const light = lightFloatTask();
  if (!state.knowledgeOpen && light && resourceTaskItems(light).some(item => item.key === key)) {
    resourceLightReturnTaskId = light.id;
    openResourceWorkbench(key);
    return;
  }
  const task = shellActiveTask();
  if (!state.knowledgeOpen && task && task.kind !== "light" && !shellTaskIsNote(task) && resourceDescriptor(key)) {
    openInTaskUnifiedTab(task.id, key, { splitWithFlow, focus });
    return;
  }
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
  const task = resourceActiveComplexTask();
  if (task && isTaskUnifiedNoteCanvas(task)) {
    returnToTaskFlow(task);
    return;
  }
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
  const openSet = new Set(taskUnifiedTabState(task).openKeys);
  const matches = resourceCatalog()
    .filter(item => !term || [item.title, item.url, item.note?.knowledgeNote?.filePath].some(value => value?.toLocaleLowerCase().includes(term)))
    .sort((a, b) => (linked.has(b.key) ? 1 : 0) - (linked.has(a.key) ? 1 : 0));
  return matches.slice(0, 24).map(item => {
    const associated = linked.has(item.key);
    const label = associated ? (openSet.has(item.key) ? "已打开" : "本任务 · 打开") : { note: "笔记", local: "本机", pdf: "PDF", web: "网页" }[resourceKind(item)];
    return `<button type="button" data-resource-action="task-attach" data-task-id="${escAttr(task.id)}" data-key="${escAttr(item.key)}"
      data-resource-kind="${resourceKind(item)}" ${associated ? 'class="is-linked"' : ""}>
      ${resourceKindIcon(item)}<span>${esc(item.title)}</span><small>${label}</small></button>`;
  }).join("") || "<p>无匹配已有资料</p>";
}

function showResourceTaskAdd(task, button) {
  if (!task) return;
  const taskId = escAttr(task.id);
  let draftLoc = resourceDefaultSaveLocation(task.id);
  const locMarkup = () => {
    const hasDir = Boolean(draftLoc.directory);
    return `<span>保存到：</span>
      <button type="button" class="resource-loc-pill${hasDir ? " is-local" : ""}" data-resource-add-loc title="${escAttr(hasDir ? draftLoc.directory : "Loop 本地工作区（支持 Notion 同步）")}">
        ${shellIcon(hasDir ? "folder" : "note")}<span>${esc(hasDir ? resourceShortDir(draftLoc.directory) : "Loop 托管")}</span>${shellIcon("down")}
      </button>
      <small class="resource-loc-src">${esc(draftLoc.sourceLabel || "")}</small>`;
  };
  const popup = shellMountSurface(`<div class="surface-popover resource-add-popover" role="dialog" aria-label="添加关联资料" data-task-id="${taskId}" data-light-dismiss>
    <header><strong>添加关联资料</strong><button class="icon-button" type="button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></header>
    <form data-resource-add="note">
      <label for="resource-add-note">${shellIcon("note")}新建关联笔记</label>
      <div class="resource-add-line"><div class="resource-add-field"><input autofocus type="text" id="resource-add-note" placeholder="输入标题，或留空直接新建…" autocomplete="off"></div>
        <button type="submit" class="button primary">新建</button></div>
      <div class="resource-add-loc-row" data-resource-add-loc-row>${locMarkup()}</div>
    </form>
    <section>
      <label for="resource-add-filter">${shellIcon("search")}关联已有笔记 / 资料</label>
      <div class="resource-add-field">${shellIcon("search")}<input type="search" id="resource-add-filter" placeholder="筛选已有笔记、文件或网页…" autocomplete="off"></div>
      <div class="resource-add-results">${resourceTaskAddResults(task)}</div>
    </section>
    <section>
      <span class="resource-add-label">${shellIcon("folder")}打开本地文件并关联</span>
      <div class="resource-add-local-pair">
        <button type="button" class="button resource-add-local" data-resource-action="task-bind-md" data-task-id="${taskId}" title="关联本地 Markdown 笔记">
          ${shellIcon("note")}<span>.md 笔记…</span><small>可编辑</small></button>
        <button type="button" class="button resource-add-local" data-resource-action="task-file" data-task-id="${taskId}" title="选择 .md / .pdf / .ts / .log 等文件">
          ${shellIcon("file")}<span>本地文件…</span><small>只读</small></button>
      </div>
    </section>
    <form data-resource-add="web">
      <label for="resource-add-web">${shellIcon("globe")}添加参考网页链接</label>
      <div class="resource-add-line"><div class="resource-add-field"><input type="text" id="resource-add-web" placeholder="粘贴 https:// 网址回车挂载…" autocomplete="off" spellcheck="false"></div>
        <button type="submit" class="button">添加</button></div>
    </form>
    <p class="resource-add-error" role="alert" data-kn-membership-status hidden></p>
  </div>`, button, 336, { flipAbove: true });
  if (!popup) return;
  popup.dataset.saveDirectory = draftLoc.directory || "";
  const filter = popup.querySelector("#resource-add-filter");
  const paint = () => { popup.querySelector(".resource-add-results").innerHTML = resourceTaskAddResults(task, filter.value); };
  filter?.addEventListener("input", event => { if (!event.isComposing) paint(); });
  filter?.addEventListener("compositionend", paint);
  popup.addEventListener("click", async event => {
    const locBtn = event.target.closest?.("[data-resource-add-loc]");
    if (!locBtn) return;
    event.preventDefault();
    event.stopPropagation();
    if (!desktopKnowledgeFile?.chooseDirectory) {
      shellToast("请在桌面应用中选择本地保存文件夹。");
      return;
    }
    const existing = draftLoc.directory;
    const savedTitle = popup.querySelector("#resource-add-note")?.value || "";
    const pick = await desktopKnowledgeFile.chooseDirectory({
      title: "选择新笔记的保存文件夹",
      defaultDirectory: existing || state.uiPreferences?.knowledgeDefaultSaveDir || "",
    });
    if (pick?.success && pick.directory) {
      draftLoc = { directory: pick.directory, sourceLabel: "已选目录" };
      resourceRememberSaveDir(pick.directory);
      const dirs = (state.knowledgeWorkspace.saveDirectoriesByTask ||= {});
      dirs[task.id] = pick.directory;
      save();
      if (!popup.isConnected) {
        showResourceTaskAdd(task, button);
        const reopened = document.querySelector(".resource-add-popover");
        if (reopened) {
          reopened.dataset.saveDirectory = pick.directory;
          const titleField = reopened.querySelector("#resource-add-note");
          if (titleField) { titleField.value = savedTitle; titleField.focus(); }
        }
      } else {
        popup.dataset.saveDirectory = pick.directory;
        const row = popup.querySelector("[data-resource-add-loc-row]");
        if (row) row.innerHTML = locMarkup();
        popup.querySelector("#resource-add-note")?.focus();
      }
      shellToast(`已设为本任务默认保存位置：${resourceShortDir(pick.directory)}`);
    }
  });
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
  const tt = taskUnifiedTabState(task);
  if (tt.openKeys.includes(key)) {
    tt.openKeys = tt.openKeys.filter(id => id !== key);
    if (tt.dualKey === key) tt.dualKey = "";
    if (tt.activeKey === key) {
      tt.activeKey = tt.openKeys[0] || "flow";
      if (tt.activeKey === "flow") tt.splitWithFlow = false;
    }
    saveResourceWorkbench();
  }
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
  const current = new Set(resourceLinkedTasks(key).map(item => item.id));
  const tasks = state.tasks.filter(task => !shellTaskIsNote(task));
  const renderRows = (query = "") => {
    const term = query.trim().toLocaleLowerCase();
    const filtered = tasks
      .filter(task => !term || String(task.title || "").toLocaleLowerCase().includes(term))
      .sort((a, b) => (current.has(b.id) ? 1 : 0) - (current.has(a.id) ? 1 : 0));
    return filtered.map(task => `<button type="button" role="menuitemcheckbox" aria-checked="${current.has(task.id)}" data-resource-action="membership"
      data-key="${escAttr(key)}" data-task-id="${escAttr(task.id)}">${current.has(task.id) ? shellIcon("check") : ""}<span>${esc(task.title)}</span></button>`).join("") || "<p>无匹配任务</p>";
  };
  const pop = shellMountSurface(`<div class="surface-popover wb-menu resource-menu resource-task-picker" role="menu" aria-label="关联任务">
    <div class="resource-add-field resource-task-picker-search">${shellIcon("search")}<input type="search" placeholder="搜索任务…" aria-label="搜索任务" autocomplete="off"></div>
    <div class="wb-menu-list">${renderRows()}</div>
  </div>`, button, 268);
  const input = pop?.querySelector("input");
  const list = pop?.querySelector(".wb-menu-list");
  if (input && list) {
    input.addEventListener("input", event => { if (!event.isComposing) list.innerHTML = renderRows(input.value); });
    input.addEventListener("compositionend", () => { list.innerHTML = renderRows(input.value); });
    input.focus({ preventScroll: true });
  }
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
  const tt = taskUnifiedTabState(task);
  tt.activeKey = "flow";
  tt.splitWithFlow = false;
  saveResourceWorkbench();
  shellCommandRevealTask(task, { nodeId });
  if (nodeId) {
    shellFlowSelectionOnly = true;
    shellPrepareFlowReveal(task, nodeId);
  }
  render();
  if (nodeId) requestAnimationFrame(() => shellFocusFlowNode(nodeId));
}

function showResourceLocationMenu(button, key) {
  const note = resourceNote(key);
  if (!note) return;
  const bound = Boolean(note.knowledgeNote?.filePath);
  const ownerTask = resourceActiveComplexTask() || resourceLinkedTasks(key)[0] || null;
  const item = (action, label) => resourceMenuItem(action, label, key);
  const currentDir = bound ? String(note.knowledgeNote.filePath).replace(/[\\/][^\\/]+$/, "") : "";
  const isTaskDefault = Boolean(ownerTask && currentDir && state.knowledgeWorkspace?.saveDirectoriesByTask?.[ownerTask.id] === currentDir);
  if (bound) {
    mountResourceMenu(button, "保存位置操作", [
      [
        item("loc-move", "更改保存位置（移动文件）…"),
        item("loc-save-as", "另存为副本…"),
      ],
      [
        ...(desktopKnowledgeFile?.reveal ? [item("loc-reveal", desktopPlatform === "darwin" ? "在 Finder 中显示" : "在文件夹中显示")] : []),
        item("loc-copy-path", "复制完整路径"),
        ...(ownerTask ? [item("loc-set-task-default", isTaskDefault ? "✓ 已设为本任务默认目录" : "将当前目录设为本任务默认")] : []),
      ],
      [item("loc-unbind", "转为 Loop 托管（保留磁盘原件）")],
    ], 244);
  } else {
    mountResourceMenu(button, "保存位置操作", [
      [item("loc-bind", "保存到本机文件夹…")],
      ...(ownerTask ? [[item("loc-pick-task-default", "设置本任务默认保存目录…")]] : []),
      [item("export-note", "导出一次性副本…")],
    ], 232);
  }
}

function showResourceStartLocationMenu(button) {
  const globalDir = state.uiPreferences?.knowledgeDefaultSaveDir || "";
  const activeDir = resourceStartSaveDir === null ? globalDir : resourceStartSaveDir;
  const recent = (resourceWorkbench.recentDirs || []).slice(0, 5);
  mountResourceMenu(button, "新建保存位置", [
    [resourceMenuItem("start-loc-managed", activeDir === "" ? "✓ Loop 托管" : "Loop 托管")],
    ...(recent.length ? [recent.map(dir => resourceMenuItem("start-loc-dir", `${activeDir === dir ? "✓ " : ""}${resourceShortDir(dir)}`, dir))] : []),
    [resourceMenuItem("start-loc-choose", "选择本机文件夹…")],
  ], 240);
}

function showResourceNoteMenu(button, key) {
  const item = (action, label) => resourceMenuItem(action, label, key);
  const desc = resourceDescriptor(key);
  const note = desc?.note;
  const bound = Boolean(note?.knowledgeNote?.filePath);
  const source = note && shellKnowledgeMode(note.id) === "source";
  const tt = taskUnifiedCanvasState();
  const inTaskCanvas = Boolean(tt);
  const other = inTaskCanvas
    ? (tt.dualKey && tt.dualKey !== key && resourceDescriptor(tt.dualKey))
    : (key !== resourceWorkbench.companion && resourceDescriptor(resourceWorkbench.companion));
  const locGroup = note ? (bound ? [
    item("loc-move", "更改保存位置（移动文件）…"),
    item("loc-save-as", "另存为副本…"),
    ...(desktopKnowledgeFile?.reveal ? [item("loc-reveal", desktopPlatform === "darwin" ? "在 Finder 中显示" : "在文件夹中显示")] : []),
    item("loc-unbind", "转为 Loop 托管（保留原件）"),
  ] : [
    item("loc-bind", "保存到本机文件夹…"),
  ]) : [];
  mountResourceMenu(button, "更多笔记操作", [
    [
      inTaskCanvas ? item("task-add", "打开 / 新建本任务资料…") : item("index", "打开 / 最近打开…"),
      ...(note ? [item("find", "页面内查找 (⌘F)")] : []),
    ],
    [
      ...(note ? [item("source", source ? "返回正文排版" : "切换 Markdown 源码")] : []),
      ...(desc?.local && desc.kind === "markdown" && resourceDrafts.get(key)?.unlocked && !desc.mixedLineEndings
        ? [item("file-source", resourceModes.get(key) === "source" ? "返回正文排版" : "切换 Markdown 源码")] : []),
      ...(inTaskCanvas ? [
        item("task-toggle-split", tt.splitWithFlow ? "退出对照处理流" : "对照处理流"),
        item(other ? "task-close-dual" : "task-open-dual", other ? "合并双文档为单栏" : "与另一份资料左右对照"),
      ] : [
        item(other ? "exit-dual" : "split", other ? "合并为单栏视图" : "开启左右双栏对照"),
        ...(other ? [item("swap", "左右互换分屏")] : []),
      ]),
      ...(note ? [item("outline", knowledgePanels.has(note.id) ? "隐藏目录大纲" : "显示目录大纲")] : []),
    ],
    ...(locGroup.length ? [locGroup] : []),
    [
      ...(key !== startResourceKey ? [item("link-task", "关联任务…")] : []),
      ...(inTaskCanvas ? [item("expand", "在独立知识工作台打开")] : []),
      ...(note ? [item("export-note", "导出笔记…")] : []),
    ],
    [
      ...(inTaskCanvas ? [item("task-tab-close", "关闭当前页签")] : (resourceWorkbench.tabs.includes(key) ? [item("close-tab", "关闭当前页签")] : [])),
      ...(note ? [item("delete-resource", "移至最近删除")] : []),
    ],
  ], 238);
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
  return Boolean(resourceIndexVisible() && resourceIndexDrawer() && state.knowledgeOpen || document.querySelector("#overlay > *, #context-menu-root > *, [data-task-menu], .feedback-panel, #notion-popover:popover-open"));
}

function keepResourceTabVisible(tabs, tab) {
  const item = tab?.closest(".resource-tab");
  if (!item) return;
  // Leave room for the raised edge and the narrow-window overflow fade.
  const inset = 2;
  const left = item.offsetLeft - inset;
  const end = item.offsetLeft + item.offsetWidth + inset;
  const fade = resourceNarrow.matches && end < tabs.scrollWidth && tabs.clientWidth >= item.offsetWidth + 18 ? 14 : 0;
  if (left < tabs.scrollLeft || item.offsetWidth + inset * 2 > tabs.clientWidth) tabs.scrollLeft = left;
  else if (end + fade > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = end + fade - tabs.clientWidth;
}

function updateResourceTabOverflow(tabs) {
  tabs.toggleAttribute("data-overflow-right", tabs.scrollWidth - tabs.clientWidth - tabs.scrollLeft > 1);
}

function reuseResourceTabs(strip) {
  const next = new Map();
  for (const tab of [...strip.children]) {
    const key = tab.dataset.resourceDrag || tab.dataset.taskTabDrag || (tab.classList.contains("task-flow-tab") ? "task:flow" : "");
    if (!key) continue;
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
  const tabs = document.querySelector(".topbar .resource-tabstrip");
  resourceResizeObserver?.disconnect();
  const syncTabs = () => {
    keepResourceTabVisible(tabs, tabs.querySelector("[aria-selected='true']"));
    updateResourceTabOverflow(tabs);
  };
  if (tabs) {
    reuseResourceTabs(tabs);
    syncTabs();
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
  // The task's tab strip survives while the flow or history owns the body.
  // Layout can shrink after the initial render as the column widths settle.
  if ((element || tabs) && typeof ResizeObserver === "function") {
    const split = element?.closest(".task-unified-split");
    resourceResizeObserver = new ResizeObserver(entries => {
      if (tabs?.isConnected && entries.some(({ target }) => target === tabs || target.parentElement === tabs)) syncTabs();
      if (split?.isConnected && !syncTaskComparisonSize(split)) return;
      if (element?.isConnected) scheduleWorkbenchView();
    });
    if (tabs) {
      resourceResizeObserver.observe(tabs);
      for (const tab of tabs.children) resourceResizeObserver.observe(tab);
    }
    if (split) resourceResizeObserver.observe(split);
    if (element) {
      resourceResizeObserver.observe(element);
      for (const viewport of element.querySelectorAll("[data-resource-view]")) resourceResizeObserver.observe(viewport);
    }
  }
  if (!element) {
    if (resourceViewPayload) {
      resourceViewPayload = "";
      void resourceBridge?.show({}).catch(() => {});
    }
    return;
  }
  bindResourceIndexResize(element.querySelector("[data-index-resizer]"));
  bindResourceQuickDivider();
  bindTaskUnifiedSplitDivider();
  bindWorkbenchFiles();
  paintWorkbenchResults();
  void refreshWorkbenchIndex();
  const dualKey = taskUnifiedCanvasState()?.dualKey;
  for (const key of [resourceVisibleKey(), state.knowledgeOpen && resourceWorkbench.companion, dualKey]) {
    if (key && !resourceViews.has(key)) void loadWorkbenchResource(key);
  }
  scheduleWorkbenchView();
}

// Keep both panes readable inside the *available* workspace, even with a
// resized task list. A narrower window must not change saved sidebar choices.
function taskComparisonRange(width) {
  if (!width) return null;
  const flowMin = 360, noteMin = 480, divider = 1;
  const min = Math.max(26, Math.ceil(flowMin * 100 / width));
  const max = Math.min(54, Math.floor((width - noteMin - divider) * 100 / width));
  return min <= max ? { min, max } : null;
}

// An explicit pane toggle supersedes the temporary narrow-window layout.
function releaseTaskComparisonPanes() {
  const origin = taskComparisonOrigins.get(taskUnifiedCanvasState());
  if (origin) origin.compact = false;
}

function toggleTaskComparison(task, { resized = false } = {}) {
  const tt = taskUnifiedTabState(task);
  if (!tt.splitWithFlow) {
    if (tt.activeKey === "flow") return;
    const compact = !taskComparisonRange(document.querySelector(".workspace")?.clientWidth);
    if (compact && !taskComparisonRange(document.querySelector(".app")?.clientWidth)) {
      shellToast("对照需要更多空间，请加宽窗口。");
      document.querySelector('.task-unified-workbench [data-resource-action="note-menu"]')?.focus({ preventScroll: true });
      return;
    }
    const note = resourceNote(tt.activeKey);
    taskComparisonOrigins.set(tt, {
      compact, key: tt.activeKey, dualKey: tt.dualKey, nodeId: state.selectedNodeId,
      editor: note && knowledgeCurrentEntry(note.id)?.captureNavigationState?.(),
      updatedAt: note?.updatedAt,
    });
    tt.dualKey = "";
    tt.splitWithFlow = true;
    saveResourceWorkbench();
    render();
    document.querySelector(".task-split-flow-toggle")?.focus({ preventScroll: true });
    return;
  }

  const origin = taskComparisonOrigins.get(tt);
  const focusedEditor = resized && document.activeElement?.closest?.(".task-unified-workbench .milkdown-editor-host");
  taskComparisonOrigins.delete(tt);
  tt.splitWithFlow = false;
  if (!resized && origin) {
    if (tt.openKeys.includes(origin.key)) tt.activeKey = origin.key;
    if (origin.dualKey && tt.openKeys.includes(origin.dualKey) && origin.dualKey !== tt.activeKey) tt.dualKey = origin.dualKey;
    if (!origin.nodeId || findNode(task.nodes, origin.nodeId)) state.selectedNodeId = origin.nodeId;
  }
  saveResourceWorkbench();
  render();
  if (resized) {
    if (focusedEditor?.isConnected) knowledgeCurrentEntry(focusedEditor.dataset.taskId)?.focusEditingSurface?.();
    shellToast("已返回单栏。加宽窗口后可重新对照。");
    return;
  }
  document.querySelector('.task-unified-workbench [data-resource-action="note-menu"]')?.focus({ preventScroll: true });
  const note = resourceNote(tt.activeKey);
  if (!origin?.editor || origin.key !== tt.activeKey || !note) return;
  // The renderer settles the cached editor's viewport over two frames.
  // New edits, scrolling or a different destination take precedence.
  const revision = renderViewportEpoch;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (revision !== renderViewportEpoch || taskUnifiedCanvasState() !== tt || tt.splitWithFlow ||
        tt.activeKey !== origin.key || note.updatedAt !== origin.updatedAt) return;
    const editor = knowledgeCurrentEntry(note.id);
    if (editor?.getSelection?.().doc === origin.editor.selection?.doc) editor?.restoreNavigationState?.(origin.editor);
  }));
}

function syncTaskComparisonSize(split, requested) {
  const task = resourceActiveComplexTask();
  if (!task) return false;
  const tt = taskUnifiedTabState(task);
  const range = taskComparisonRange(split.clientWidth);
  if (!range) {
    if (tt.splitWithFlow && split.clientWidth) toggleTaskComparison(task, { resized: true });
    return false;
  }
  const divider = split.querySelector(".task-unified-split-divider");
  const value = Math.round(Math.max(range.min, Math.min(range.max, requested ?? tt.splitRatio)));
  split.style.setProperty("--task-unified-left", value + "%");
  divider.setAttribute("aria-valuemin", range.min);
  divider.setAttribute("aria-valuemax", range.max);
  divider.setAttribute("aria-valuenow", value);
  if (requested !== undefined && value !== tt.splitRatio) {
    tt.splitRatio = value;
    saveResourceWorkbench();
  }
  return true;
}

function bindTaskUnifiedSplitDivider() {
  const divider = document.querySelector(".task-unified-split-divider");
  if (!divider || !bindRenderElement(divider, "task-unified-split-divider")) return;
  const split = divider.parentElement;
  const apply = value => syncTaskComparisonSize(split, value);
  divider.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener("pointermove", event => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const box = split.getBoundingClientRect();
    if (box.width) apply((event.clientX - box.left) / box.width * 100);
  });
  divider.addEventListener("dblclick", () => apply(38));
  divider.addEventListener("keydown", event => {
    const ratio = Number(divider.getAttribute("aria-valuenow"));
    const value = { ArrowLeft: ratio - 4, ArrowRight: ratio + 4, Home: 26, End: 54 }[event.key];
    if (event.isComposing || value === undefined) return;
    event.preventDefault();
    apply(value);
  });
}

async function bindLocalMarkdownToTask(taskId) {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task || !desktopKnowledgeFile?.choose) return false;
  const result = await desktopKnowledgeFile.choose({ boundPaths: boundKnowledgeFilePaths(), purpose: "open" });
  if (result?.canceled) return false;
  if (!result?.success) {
    shellToast(result?.code === "DUPLICATE_BINDING" ? "该 Markdown 文件已绑定到另一篇笔记。" : (result?.message || "无法打开本地 Markdown 文件。"));
    return false;
  }
  const title = String(result.filePath || "").replace(/\\/g, "/").split("/").at(-1)?.replace(/\.(md|markdown)$/i, "") || "未命名";
  const doc = knowledgeAddDocument(title, result.content || "", task);
  doc.knowledgeNote = knowledgeDocument.markDocumentSaved(doc.knowledgeNote, result);
  if (result.readOnly || result.unsupportedEncoding) doc.knowledgeNote = knowledgeDocument.markDocumentReadOnly(doc.knowledgeNote);
  rememberKnowledgeAssetFiles(result.assetFiles, doc.knowledgeNote.noteId, { replace: true });
  if (typeof knowledgeRememberSaveDirectory === "function") knowledgeRememberSaveDirectory(doc, result.filePath, task.id);
  const dir = String(result.filePath || "").replace(/[\\/][^\\/]+$/, "");
  if (dir) resourceRememberSaveDir(dir);
  save();
  await flushSave();
  try { await syncKnowledgeFileWatcher(doc); } catch {}
  const key = resourceNoteKey(doc.id);
  if (task.kind === "light") {
    resourceLightReturnTaskId = task.id;
    openResourceWorkbench(key);
  } else {
    openInTaskUnifiedTab(task.id, key);
  }
  shellToast(`已将「${knowledgeFileName(result.filePath)}」绑定为${result.readOnly || result.unsupportedEncoding ? "只读" : "可编辑"}任务笔记`);
  return true;
}

async function resourceClick(command, button) {
  if (button?.closest?.(".resource-menu") && !["link-task", "rename-resource", "delete-resource", "forget", "note-location", "start-location", "task-add"].includes(command)) {
    shellCloseOverlay({ restoreFocus: false });
  }
  const { key = resourceVisibleKey(), taskId } = button.dataset;
  const note = resourceNote(key);
  switch (command) {
    case "enter":
      resourceLightReturnTaskId = "";
      enterResourceWorkbench();
      if (!resourceWorkbench.tabs.length) resourceRememberTab(startResourceKey);
      render();
      break;
    case "open": openResourceWorkbench(key); break;
    case "light-open": {
      const owner = state.tasks.find(item => item.id === taskId) || shellActiveTask();
      if (owner) resourceLightReturnTaskId = owner.id;
      openResourceWorkbench(key);
      break;
    }
    case "light-return": {
      const targetId = resourceLightReturnTaskId;
      resourceLightReturnTaskId = "";
      const target = state.tasks.find(item => item.id === targetId);
      if (target) resourceReturnToTask(target.id);
      break;
    }
    case "task-tab-select": {
      const task = resourceActiveComplexTask();
      if (!task) break;
      if (key === "flow") returnToTaskFlow(task);
      else openInTaskUnifiedTab(task.id, key);
      break;
    }
    case "task-tab-close": {
      const task = resourceActiveComplexTask();
      if (task) closeTaskUnifiedTab(task.id, key);
      break;
    }
    case "task-toggle-split": {
      const task = resourceActiveComplexTask();
      if (task && isTaskUnifiedNoteCanvas(task)) toggleTaskComparison(task);
      break;
    }
    case "task-open-dual": {
      const task = resourceActiveComplexTask();
      if (!task) break;
      const tt = taskUnifiedTabState(task);
      const other = [...tt.openKeys, ...resourceTaskItems(task).map(i => i.key), ...resourceCatalog().map(i => i.key)]
        .find(id => id && id !== tt.activeKey && id !== startResourceKey && resourceDescriptor(id));
      if (!other) { shellToast("再新建或关联一份资料即可左右对照。"); break; }
      if (!tt.openKeys.includes(other)) tt.openKeys.push(other);
      tt.splitWithFlow = false;
      tt.dualKey = other;
      saveResourceWorkbench();
      render();
      break;
    }
    case "task-close-dual": {
      const task = resourceActiveComplexTask();
      if (!task) break;
      taskUnifiedTabState(task).dualKey = "";
      saveResourceWorkbench();
      render();
      break;
    }
    case "note-location": showResourceLocationMenu(button, key); break;
    case "start-location": showResourceStartLocationMenu(button); break;
    case "start-loc-managed":
      resourceStartSaveDir = "";
      render();
      break;
    case "start-loc-dir":
      resourceStartSaveDir = key || "";
      render();
      break;
    case "start-loc-choose": {
      if (!desktopKnowledgeFile?.chooseDirectory) break;
      const pick = await desktopKnowledgeFile.chooseDirectory({
        title: "选择新笔记保存文件夹",
        defaultDirectory: state.uiPreferences?.knowledgeDefaultSaveDir || "",
      });
      if (pick?.success && pick.directory) {
        resourceStartSaveDir = pick.directory;
        resourceRememberSaveDir(pick.directory);
        render();
      }
      break;
    }
    case "loc-bind":
      if (note) {
        const res = await saveKnowledgeTask(note.id, { saveAs: true });
        if (res?.success && res.filePath) {
          resourceRememberSaveDir(res.filePath.replace(/[\\/][^\\/]+$/, ""));
          render();
          shellToast("已保存到本机文件夹并建立自动同步");
        }
      }
      break;
    case "loc-move":
      if (note && typeof moveKnowledgeTask === "function") {
        const res = await moveKnowledgeTask(note.id);
        if (res?.success && res.filePath) resourceRememberSaveDir(res.filePath.replace(/[\\/][^\\/]+$/, ""));
      }
      break;
    case "loc-save-as":
      if (note) {
        const res = await saveKnowledgeTask(note.id, { saveAs: true });
        if (res?.success && res.filePath) {
          resourceRememberSaveDir(res.filePath.replace(/[\\/][^\\/]+$/, ""));
          render();
          shellToast("已另存为新路径（原文件保留）");
        }
      }
      break;
    case "loc-reveal":
      if (note?.knowledgeNote?.filePath && desktopKnowledgeFile?.reveal) {
        await desktopKnowledgeFile.reveal(note.knowledgeNote.filePath);
      }
      break;
    case "loc-copy-path":
      if (note?.knowledgeNote?.filePath) {
        try { await navigator.clipboard.writeText(note.knowledgeNote.filePath); shellToast("已复制文件路径"); }
        catch { shellToast("未能访问剪贴板"); }
      }
      break;
    case "loc-set-task-default": {
      const ownerTask = resourceActiveComplexTask() || resourceLinkedTasks(key)[0];
      const dir = note?.knowledgeNote?.filePath?.replace(/[\\/][^\\/]+$/, "");
      if (ownerTask && dir) {
        (state.knowledgeWorkspace.saveDirectoriesByTask ||= {})[ownerTask.id] = dir;
        resourceRememberSaveDir(dir);
        save();
        shellToast(`已将 ${resourceShortDir(dir)} 设为本任务默认保存目录`);
      }
      break;
    }
    case "loc-pick-task-default": {
      const ownerTask = resourceActiveComplexTask() || resourceLinkedTasks(key)[0];
      if (!ownerTask || !desktopKnowledgeFile?.chooseDirectory) break;
      const pick = await desktopKnowledgeFile.chooseDirectory({
        title: `设置「${ownerTask.title}」的默认笔记目录`,
        defaultDirectory: state.knowledgeWorkspace?.saveDirectoriesByTask?.[ownerTask.id] || state.uiPreferences?.knowledgeDefaultSaveDir || "",
      });
      if (pick?.success && pick.directory) {
        (state.knowledgeWorkspace.saveDirectoriesByTask ||= {})[ownerTask.id] = pick.directory;
        resourceRememberSaveDir(pick.directory);
        save();
        shellToast(`已设置本任务默认目录：${resourceShortDir(pick.directory)}`);
      }
      break;
    }
    case "loc-unbind":
      if (note) {
        const res = await removeKnowledgeBinding(note.id);
        if (res?.success) { render(); shellToast("已转为 Loop 托管（原磁盘文件保留）"); }
      }
      break;
    case "task-bind-md": {
      if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) break;
      button.disabled = true;
      try { await bindLocalMarkdownToTask(taskId || resourceActiveComplexTask()?.id); }
      finally { if (button.isConnected) button.disabled = false; }
      break;
    }
    case "new-tab":
      if (resourceIndexVisible()) createWorkbenchNote("", { focusBody: true });
      else {
        resourceWorkbench.companion = "";
        resourceWorkOmni = "";
        resourceAddressMode = false;
        openResourceWorkbench(startResourceKey, { focus: true });
      }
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
    case "filter-task": case "only-starred": case "only-open": case "index-sort":
      if (command === "filter-task") resourceIndexTask = key;
      if (command === "only-starred") resourceOnlyFavorites = !resourceOnlyFavorites;
      if (command === "only-open") resourceOnlyOpen = !resourceOnlyOpen;
      if (command === "index-sort") resourceIndexSort = key;
      render();
      document.querySelector('[data-resource-action="index-task-filter"]')?.focus({ preventScroll: true });
      break;
    case "index-search":
      resourceIndexSearching = !resourceIndexSearching;
      resourceIndexQuery = "";
      searchResourceFiles("");
      render();
      document.querySelector('[data-resource-index-query], [data-resource-action="index-search"]')?.focus();
      break;
    case "create-index-note": showResourceAddMenu(button); break;
    case "create-blank": createWorkbenchNote(); break;
    case "task-add": showResourceTaskAdd(state.tasks.find(task => task.id === taskId) || resourceActiveComplexTask() || shellActiveTask(), button); break;
    case "task-file": {
      if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) break;
      button.disabled = true;
      try { await chooseWorkbenchFile(taskId); }
      finally { if (button.isConnected) button.disabled = false; }
      break;
    }
    case "task-attach": {
      const task = state.tasks.find(task => task.id === taskId);
      if (await setTaskResourceMembership(key, task, true, button) && !state.knowledgeOpen && (lightFloatTask() || shellActiveTask())?.id === taskId) {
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
      resourceWorkbench.index = false;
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
    case "favorite": toggleResourceFavorite(key); break;
    case "rename-resource": renameResource(key, button); break;
    case "delete-resource": {
      const item = resourceDescriptor(key);
      if (!item || resourcePreventEdit(item)) break;
      if (note) {
        recovery26ReviewRemoveNote(note.id);
        break;
      }
      shellMountSurface(`<div class="surface-popover resource-menu" role="dialog" aria-label="从工作台删除">
        ${shellSurfaceHeader("从工作台删除")}<p>${esc(item.title)} 将从索引和关联任务中移除。${item.local ? "停止访问此文件，保留磁盘原件。" : "保留网页登录数据。"}</p>
        ${resourceActionButton("forget", "确认移除", key)}</div>`, button, 280);
      break;
    }
    case "forget": await forgetResource(key, button); break;
    case "swap": openResourceWorkbench(resourceWorkbench.companion); break;
    case "open-right": {
      const current = resourceWorkbench.active;
      const left = current && current !== key && current !== startResourceKey ? current
        : [...resourceWorkbench.tabs, ...resourceCatalog().map(item => item.key)]
            .find(id => id !== key && id !== startResourceKey && resourceDescriptor(id));
      if (!left) { shellToast("再打开或新建一份资料即可分屏对照。"); break; }
      if (!resourceWorkbench.tabs.includes(left)) resourceWorkbench.tabs.push(left);
      resourceWorkbench.companion = left;
      openResourceWorkbench(key);
      break;
    }
    case "web-back": case "web-forward": case "web-reload":
      await resourceWebCommand(key, command.slice(4));
      break;
    case "pdf-external": {
      const item = resourceDescriptor(key);
      if (item?.kind !== "pdf" || !item.viewId) break;
      const result = await resourceBridge.external({ id: item.viewId });
      if (!result?.success) shellToast(result?.message || "无法使用系统应用打开 PDF。");
      break;
    }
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
  if (button.dataset.resourceAction) {
    void resourceClick(button.dataset.resourceAction, button).catch(error => shellToast(error.message));
  } else if (button.dataset.resourceTab) {
    if (button.dataset.resourceTab !== resourceWorkbench.active) openResourceWorkbench(button.dataset.resourceTab);
    document.querySelector("[data-resource-tab][aria-selected='true']")?.focus({ preventScroll: true });
  }
});

document.addEventListener("input", event => {
  if (event.target.matches?.("[data-resource-index-query]") && !event.isComposing) {
    resourceIndexQuery = event.target.value;
    searchResourceFiles(resourceIndexQuery);
    paintResourceIndex();
  }
  if (event.target.matches?.("[data-resource-title]") && !event.isComposing && event.target.value.trim()) {
    saveWorkbenchTitle(event.target);
  }
  if (!event.target.matches?.("[data-resource-omni]") || event.isComposing) return;
  resourceWorkOmni = event.target.value;
  searchResourceFiles(resourceWorkOmni);
  paintWorkbenchResults();
});

document.addEventListener("compositionend", event => {
  if (event.target.matches?.("[data-resource-omni]")) {
    resourceWorkOmni = event.target.value;
    searchResourceFiles(resourceWorkOmni);
    paintWorkbenchResults();
    return;
  }
  if (!event.target.matches?.("[data-resource-index-query]")) return;
  resourceIndexQuery = event.target.value;
  searchResourceFiles(resourceIndexQuery);
  paintResourceIndex();
});

document.addEventListener("change", event => {
  if (event.target.matches?.("[data-resource-title]")) saveWorkbenchTitle(event.target, { commitDisk: true });
});

function resourceContextAction(event) {
  const target = event.target.closest?.('[data-resource-action="create-index-note"], .resource-index-row, [data-resource-tab]');
  if (!target || target.dataset.resourceTab === startResourceKey) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (target.dataset.resourceAction === "create-index-note") createWorkbenchNote();
  else showResourceContext(target);
}

window.addEventListener("contextmenu", resourceContextAction, true);
window.addEventListener("keydown", event => {
  if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) resourceContextAction(event);
}, true);

document.addEventListener("dblclick", event => {
  const tab = event.target.closest?.("[data-resource-tab]");
  const note = resourceNote(tab?.dataset.resourceTab);
  if (!note) return;
  const title = document.querySelector(`[data-resource-title="${CSS.escape(note.id)}"]`);
  title?.focus();
  title?.select();
});

document.addEventListener("dragstart", event => {
  resourceTaskTabDrag = event.target.closest?.("[data-task-tab-drag]")?.dataset.taskTabDrag || "";
  if (resourceTaskTabDrag) { event.dataTransfer.setData("application/x-loop-task-tab", resourceTaskTabDrag); return; }
  resourceTabDrag = event.target.closest?.("[data-resource-drag]")?.dataset.resourceDrag || "";
  if (resourceTabDrag) event.dataTransfer.setData("application/x-loop-resource-tab", resourceTabDrag);
});
document.addEventListener("dragend", () => { resourceTabDrag = ""; resourceTaskTabDrag = ""; });
document.addEventListener("dragover", event => {
  if (resourceTaskTabDrag && event.target.closest?.("[data-task-tab-drag]")) event.preventDefault();
  if (resourceTabDrag && event.target.closest?.("[data-resource-drag]")) event.preventDefault();
});
document.addEventListener("drop", event => {
  const taskTarget = event.target.closest?.("[data-task-tab-drag]")?.dataset.taskTabDrag;
  if (resourceTaskTabDrag && taskTarget && taskTarget !== resourceTaskTabDrag) {
    event.preventDefault();
    const task = resourceActiveComplexTask();
    if (task) {
      const tt = taskUnifiedTabState(task);
      const index = tt.openKeys.indexOf(taskTarget);
      tt.openKeys = tt.openKeys.filter(key => key !== resourceTaskTabDrag);
      tt.openKeys.splice(index, 0, resourceTaskTabDrag);
      saveResourceWorkbench();
      render();
    }
    resourceTaskTabDrag = "";
    return;
  }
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
    if (!raw) return;
    const { url, match } = resourceOmniTarget(raw, resourceWorkbenchMatches(raw));
    if (url) { resourceWorkOmni = ""; resourceAddressMode = false; openWorkbenchWeb(url); return; }
    if (resourceAddressMode) { shellToast("请输入有效的网址或域名。"); return; }
    resourceWorkOmni = "";
    if (raw && match) openResourceWorkbench(match.key);
    else void createWorkbenchNote(raw);
  }
  if (form.matches("[data-resource-add]")) {
    event.preventDefault();
    const popup = form.closest(".resource-add-popover");
    const task = state.tasks.find(item => item.id === popup.dataset.taskId) || shellActiveTask();
    if (!task || state.knowledgeOpen) return;
    const input = form.querySelector("input");
    if (form.dataset.resourceAdd === "note") {
      void createWorkbenchNote(input.value, { owner: task, saveDirectory: popup.dataset.saveDirectory ?? undefined });
    } else if (!dataProtectionMessage && !dataTransferInProgress && !taskShareCommitBusy) {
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
  const mod = event.metaKey || event.ctrlKey;
  if (mod && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key) && !shellOverlayIsOpen()) {
    const task = !state.taskFocus && state.taskPane !== "notes" && resourceActiveComplexTask();
    if (task) {
      const tt = taskUnifiedTabState(task);
      if (tt.openKeys.length || resourceTaskItems(task).length) {
        const num = Number(event.key);
        if (num === 1) {
          event.preventDefault();
          returnToTaskFlow(task);
          return;
        }
        const targetKey = tt.openKeys[num - 2];
        if (targetKey) {
          event.preventDefault();
          openInTaskUnifiedTab(task.id, targetKey);
          return;
        }
      }
    }
  }
  if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "w" && !shellOverlayIsOpen()) {
    const task = resourceActiveComplexTask();
    if (task && isTaskUnifiedNoteCanvas(task)) {
      event.preventDefault();
      closeTaskUnifiedTab(task.id, taskUnifiedTabState(task).activeKey);
      return;
    }
  }
  if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f" && !shellOverlayIsOpen()) {
    const task = resourceActiveComplexTask();
    if (task && isTaskUnifiedNoteCanvas(task)) {
      const note = resourceWorkbenchNote();
      if (note) {
        event.preventDefault();
        knowledgeCurrentEntry(note.id)?.openSearch();
        return;
      }
    }
  }
  if (event.key === "Escape" && !shellOverlayIsOpen() && state.knowledgeOpen && resourceIndexVisible()) {
    if (resourceIndexSearching || resourceIndexDrawer()) {
      event.preventDefault();
      document.querySelector(resourceIndexSearching ? '[data-resource-action="index-search"]' : '.topbar [data-resource-action="index"]')?.click();
      return;
    }
  }
  if (control.matches?.("[data-resource-title]") && event.key === "Enter") {
    event.preventDefault();
    control.blur(); // Commit once through the same change event as a pointer blur.
    knowledgeCurrentEntry(control.dataset.resourceTitle)?.view.focus();
    return;
  }
  if (control.matches?.("[data-resource-omni]") && event.key === "Enter" && event.shiftKey) {
    const url = resourceWebAddress(control.value);
    if (url) { event.preventDefault(); void openWorkbenchWeb(url, { external: true }); }
  }
  if (control.matches?.('[data-resource-action="task-tab-select"]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    const tabs = [...control.closest('[role="tablist"]').querySelectorAll('[role="tab"]')];
    const offset = tabs.indexOf(control);
    const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1)
      : tabs[(offset + (event.key === "ArrowLeft" ? tabs.length - 1 : 1)) % tabs.length];
    event.preventDefault();
    next.click();
    document.querySelector('.task-unified-tabbar [aria-selected="true"]')?.focus({ preventScroll: true });
    return;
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
    const title = resourceDescriptor(key).title;
    if (tab && title) tab.textContent = title;
    paintResourceTitle(key, title);
    paintResourceIndex();
    const viewport = document.querySelector(`[data-resource-view="${CSS.escape(key)}"]`);
    if (viewport) {
      const markup = renderResourceNativeStatus(resourceDescriptor(key));
      if (viewport.innerHTML !== markup) viewport.innerHTML = markup;
    }
    scheduleWorkbenchView();
  }
});
resourceBridge?.onShortcut?.(key => {
  if (key === "n") createWorkbenchNote();
  if (key === "o") void chooseWorkbenchFile();
  if (key === "k") shellOpenCommandPalette();
});
resourceNarrow.addEventListener("change", ({ matches }) => {
  // Do not cover the document the user is editing when a dock becomes a drawer.
  if (matches && state.knowledgeOpen && resourceIndexVisible()) {
    resourceWorkbench.index = false;
    render();
  }
  document.querySelector(".resource-workbench")?.classList.toggle("is-drawer", resourceIndexDrawer());
  scheduleWorkbenchView();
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
