// ============================================================
// Loop -- Phase26 · 删除与恢复 (Recently Deleted)
//
// The archive and confirmation dialogs use the existing atomic write path.
// The v2 Recently Deleted workspace reads the same records and restore rules.

const RECOVERY26_TYPES = { task: "任务", quick: "速记", group: "分组", node: "节点", note: "知识笔记" };
const RECOVERY26_TITLE_MAX = 80;

let recovery26Active = "";
let recovery26Query = "";
let recovery26Filter = "all";
let recovery26Picked = new Set();
let recovery26Pending = null;
let recovery26Undo = null;
let recovery26ReturnFocus = null;
let recovery26ReturnSelector = "";
let recovery26Busy = false;
let recovery26LastGroupChoice = "";
let recovery26LastSourceChoice = "";

// ------------------------------------------------------------
// Local helpers (the project's own names for the Demo's scaffolding)
// ------------------------------------------------------------

const r26 = (selector) => document.querySelector(selector);
const r26Archive = () => (Array.isArray(state.recentlyDeleted) ? state.recentlyDeleted : []);
const r26Task = (taskId) => state.tasks.find((task) => task.id === taskId) || null;
const r26Group = (groupId) => state.taskGroups.find((group) => group.id === groupId) || null;
const r26IsQuick = (task) => shellTaskIsNote(task);
const r26Kind = (task) => (r26IsQuick(task) ? "quick" : "task");
const r26Flatten = nodes => Array.isArray(nodes) ? nodes.flatMap(node => [node, ...r26Flatten(node.children)]) : [];
const r26GroupTitle = (groupId) => (groupId && r26Group(groupId) ? r26Group(groupId).title : "未分组");
const r26Icon = entry => shellIcon(({ group: "folder", note: "note", node: "archiveNode", task: "archiveTask", quick: "archiveTask" })[entry.kind], "i xs");
const r26TransactionId = () => `rd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const r26Escape = (value) => esc(value);

function r26Button(action, label, className = "button", extra = "") {
  return `<button type="button" class="${className}" data-recovery26="${action}" ${extra}>${label}</button>`;
}

/** Stable revision of a record, used to prove an object was untouched since. */
function r26Revision(record) {
  return JSON.stringify(record);
}

/** The Demo's "刚刚 / 今天 09:20 / 昨天 18:10" stamp, from a real timestamp. */
function r26Stamp(iso) {
  const date = safeDate(iso);
  if (!date) return "日期未知";
  const minutes = Math.round((loopNow().getTime() - date.getTime()) / 60000);
  if (minutes < 1) return "刚刚";
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const today = localDateKey(date) === loopTodayKey();
  if (today) return minutes < 60 ? `${minutes} 分钟前` : `今天 ${time}`;
  const yesterday = new Date(loopNow().getTime() - 86400000);
  if (localDateKey(yesterday) === localDateKey(date)) return `昨天 ${time}`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${time}`;
}

function r26NodeCountLabel(task) {
  const total = r26Flatten(task?.nodes).length;
  return `${total} 个节点${String(task?.notes || "").trim() ? " · 含知识笔记" : ""}`;
}

/** The Demo's summary line for a task/quick entry. */
function r26TaskSummary(record) {
  const nodes = r26Flatten(record?.nodes).length;
  return `${nodes} 个节点${String(record?.notes || "").trim() ? " · 含知识笔记" : ""}`;
}

/** The Demo's excerpt source per kind. */
function r26Excerpt(entry) {
  if (entry.kind === "note") return entry.body || "";
  if (entry.kind === "node") return [entry.record?.conclusion, entry.record?.note].filter(Boolean).join("\n\n");
  if (entry.kind === "group") {
    return entry.policy === "delete" ? entry.members.map(member => member.record.title).join("\n") : entry.migrated.map(item => r26Task(item.taskId)?.title).filter(Boolean).join("\n");
  }
  const record = entry.record || {};
  return [record.description, record.hypothesis, record.conclusion].filter(Boolean).join("\n\n") || record.notes || "";
}

// ------------------------------------------------------------
// Capture, transaction and receipt
// ------------------------------------------------------------

/**
 * Fold every mounted editor and node-record draft into the model before a
 * snapshot is taken. Without this a delete would archive stale text.
 */
function recovery26Capture() {
  try { captureMountedMilkdownDrafts(); } catch (error) { /* no editor mounted */ }
  try { flushNodeNoteDrafts({ persist: false }); } catch (error) { /* nothing pending */ }
}

/** Persist the current model and report whether it really reached disk. */
async function recovery26Persist() {
  save();
  if (typeof flushSave !== "function") return true;
  Recovery26Persisting = true;
  const dialog = r26("#overlay .recovery26-confirm");
  const controls = [...(dialog?.querySelectorAll?.("button, input, select, textarea") || [])].map(control => [control, control.disabled]);
  dialog?.setAttribute?.("aria-busy", "true");
  controls.forEach(([control]) => { control.disabled = true; });
  try {
    return (await flushSave()) !== false;
  } finally {
    Recovery26Persisting = false;
    dialog?.setAttribute?.("aria-busy", "false");
    controls.forEach(([control, disabled]) => { control.disabled = disabled; });
  }
}

// A deletion transaction reports write errors in its decision dialog.
// Suppress the ordinary footer error while that transaction is in flight.
let Recovery26Persisting = false;

/**
 * Run a delete or a restore as one transaction: snapshot what will change,
 * mutate, persist, and roll the whole model back if the write failed. Nothing
 * is reported as successful before the data is on disk.
 */
async function recovery26Transaction(mutate) {
  if (recentlyDeletedRetentionBusy) return { ok: false, message: "正在检查或清理最近删除，请稍后重试。" };
  const before = snapshotRecovery26State();
  let outcome;
  try {
    outcome = mutate(before);
  } catch (error) {
    restoreRecovery26State(before);
    console.error("[recovery26] transaction threw", error);
    return { ok: false, message: "操作未完成，内容保持不变" };
  }
  if (outcome?.ok === false) {
    restoreRecovery26State(before);
    return outcome;
  }
  let persisted = false;
  try {
    persisted = await recovery26Persist();
  } catch (error) {
    console.error("[recovery26] persistence threw", error);
  }
  if (!persisted) {
    restoreRecovery26State(before);
    // flushSave keeps failed writes queued. Replace that payload with the
    // rolled-back model before a retry, quit flush or later edit can write it.
    // Keep this rollback queued even if synchronous browser storage fails.
    if (typeof pendingPayload !== "undefined") pendingPayload = null;
    try { save(); } catch (error) { console.error("[recovery26] rollback save failed", error); }
    return { ok: false, message: "未能写入本地数据，内容保持不变" };
  }
  return outcome || { ok: true };
}

function snapshotRecovery26State() {
  return {
    taskTemplates: structuredClone(state.taskTemplates || []),
    dayPlans: structuredClone(state.dayPlans || []),
    tasks: structuredClone(state.tasks),
    knowledgeDocuments: structuredClone(state.knowledgeDocuments || []),
    knowledgeWorkspace: structuredClone(state.knowledgeWorkspace),
    taskGroups: structuredClone(state.taskGroups),
    recentlyDeleted: structuredClone(state.recentlyDeleted || []),
    picked: new Set(recovery26Picked),
    workNavigation: structuredClone(state.workNavigation),
    activeTaskId: state.activeTaskId,
    selectedNodeId: state.selectedNodeId,
    flowSelectionOnly: typeof shellFlowSelectionOnly !== "undefined" && shellFlowSelectionOnly,
    activeGroupId: state.activeGroupId,
    recordDraft: state.recordDraft,
    nodeDetailFullscreen: state.nodeDetailFullscreen,
    nodeDetailPosition: state.nodeDetailPosition,
  };
}

function restoreRecovery26State(before) {
  state.tasks = before.tasks;
  state.taskTemplates = before.taskTemplates;
  state.dayPlans = before.dayPlans;
  state.knowledgeDocuments = before.knowledgeDocuments;
  state.knowledgeWorkspace = before.knowledgeWorkspace;
  state.taskGroups = before.taskGroups;
  state.recentlyDeleted = before.recentlyDeleted;
  recovery26Picked = before.picked;
  state.workNavigation = before.workNavigation;
  state.activeTaskId = before.activeTaskId;
  state.selectedNodeId = before.selectedNodeId;
  if (typeof shellFlowSelectionOnly !== "undefined") shellFlowSelectionOnly = before.flowSelectionOnly;
  state.activeGroupId = before.activeGroupId;
  state.recordDraft = before.recordDraft;
  state.nodeDetailFullscreen = before.nodeDetailFullscreen;
  state.nodeDetailPosition = before.nodeDetailPosition;
}

/** Append one archive entry, newest first. */
function recovery26Archive(entry) {
  const record = {
    id: `rd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    deletedAt: new Date().toISOString(),
    ...entry,
  };
  r26Archive().unshift(record);
  return record;
}

function recovery26RemoveArchive(entry) {
  const list = r26Archive();
  // A failed sibling transaction replaces the archive with cloned objects.
  // Identity is the stable archive id, never the pre-rollback object reference.
  const index = list.findIndex((item) => item.id === entry.id);
  if (index >= 0) list.splice(index, 1);
  recovery26Picked.delete(entry.id);
}

/** The Demo's receipt: message, optional Undo, optional Recently Deleted. */
function recovery26Receipt(message, entries = [], action = null) {
  recovery26Undo = action || (entries.length
    ? () => recovery26RestoreMany(entries.map((entry) => entry.id), { restoreMoved: true })
    : null);
  const undo = recovery26Undo;
  const actions = `${undo ? r26Button("undo", "撤销", "text-button") : ""}${entries.length ? r26Button("open", "最近删除", "text-button") : ""}`;
  showWorkspaceFeedback(message, actions, { source: "recovery", onDismiss: () => {
    if (recovery26Undo === undo) recovery26Undo = null;
  } });
}

// ------------------------------------------------------------
// Unified confirmation surface (the Demo's `.recovery26-confirm`)
// ------------------------------------------------------------

function recovery26OpenConfirm(title, body, footer, { form = false, compact = false, icon = "" } = {}) {
  recovery26RememberReturnFocus();
  if (typeof shellCloseOverlay === "function") shellCloseOverlay({ restoreFocus: false });
  state.taskMenuOpen = false;
  state.contextMenu = null;
  const tag = form ? "form" : "section";
  const overlay = r26("#overlay");
  if (!overlay) return;
  overlay.innerHTML = `<div class="dialog-backdrop"><${tag} class="dialog recovery26-confirm${compact ? " compact-modal" : ""}" ${form ? 'id="recovery26-delete-form"' : ""} role="dialog" aria-modal="true" aria-label="${r26Escape(title)}">${shellSurfaceHeader(title, icon)}${body}<p id="recovery26-confirm-error" class="recovery26-error" role="alert"></p><footer>${footer}</footer></${tag}></div>`;
  const focus = r26("#overlay .recovery26-confirm [autofocus]") || r26("#overlay .recovery26-confirm button, #overlay .recovery26-confirm input, #overlay .recovery26-confirm select");
  focus?.focus({ preventScroll: true });
}

function recovery26RememberReturnFocus() {
  const active = document.activeElement;
  if (!active || active === document.body || active.closest?.("#overlay")) return;
  recovery26ReturnFocus = active;
  const names = ["data-action", "data-recovery26", "data-task-id", "data-node-id", "data-group-id", "data-id"];
  recovery26ReturnSelector = names.filter(name => active.hasAttribute?.(name))
    .map(name => `[${name}="${CSS.escape(active.getAttribute(name))}"]`).join("");
}

// ------------------------------------------------------------
// Delete: records (task / quick capture), single or batch
// ------------------------------------------------------------

/**
 * The one confirmation every record delete goes through (single task, quick
 * capture, widget quick capture and batch selection).
 */
function recovery26ReviewDelete(ids) {
  recovery26Capture();
  const tasks = ids.map(r26Task).filter(Boolean);
  if (!tasks.length) return false;
  recovery26Pending = { mode: "records", ids: tasks.map((task) => task.id) };
  state.taskMenuOpen = false;
  state.contextMenu = null;
  const single = tasks.length === 1;
  const task = tasks[0];
  const noun = single ? (r26IsQuick(task) ? "速记" : "任务") : "所选记录";
  const name = single ? task.title || `未命名${noun}` : `${tasks.length} 项记录`;
  const impact = single
    ? `${noun}的简报、处理流、知识笔记和历史会一起保留。`
    : "所选记录及其简报、处理流、知识笔记和历史会一起保留。";
  const list = single ? "" : `<ul class="recovery26-impact-list">${tasks.map((item) => `<li>${r26Escape(item.title || "未命名记录")}<small>${r26Escape(r26GroupTitle(item.groupId))} · ${r26Escape(r26IsQuick(item) ? "速记" : r26NodeCountLabel(item))}</small></li>`).join("")}</ul>`;
  recovery26OpenConfirm(
    `删除${noun}？`,
    `<p><strong>${r26Escape(name)}</strong></p>
     <p class="recovery26-hint">${r26Escape(impact)}</p>
     ${list}
     <p class="recovery26-hint">可在最近删除中恢复。磁盘中的笔记文件和附件会保留。</p>`,
    r26Button("cancel", "取消") + r26Button("commit-delete", "移到最近删除", "button danger-action"),
    { form: true },
  );
  return true;
}

function recovery26DeleteRecords(ids) {
  const tasks = ids.map(r26Task).filter(Boolean);
  if (!tasks.length) return { ok: false, message: "记录已不存在" };
  const transactionId = r26TransactionId();
  const entries = [];
  for (const task of tasks) {
    const position = state.tasks.indexOf(task);
    entries.push(recovery26Archive({
      kind: r26Kind(task),
      transactionId,
      objectId: task.id,
      title: task.title || "未命名记录",
      groupId: task.groupId || "",
      groupTitle: r26GroupTitle(task.groupId),
      position: position + 1,
      record: structuredClone(task),
      noteId: task.knowledgeNote?.noteId || task.id,
    }));
  }
  const removed = new Set(tasks.map((task) => task.id));
  state.tasks = state.tasks.filter((task) => !removed.has(task.id));
  const navigation = normalizeCurrentWorkNavigation();
  for (const taskId of removed) {
    if (navigation.runtime.activeWorkTaskId === taskId) navigation.runtime.activeWorkTaskId = "";
    if (navigation.runtime.activeGrowthTaskId === taskId) navigation.runtime.activeGrowthTaskId = "";
  }
  for (const task of tasks) recovery26ReleaseTaskResources(task);
  reorder(state.tasks);
  if (removed.has(state.activeTaskId)) {
    state.activeTaskId = "";
    state.selectedNodeId = "";
    state.recordDraft = "";
  }
  return { ok: true, entries };
}

/** Release everything that points at a task that is leaving the live model. */
function recovery26ReleaseTaskResources(task) {
  if (typeof knowledgePreserveTaskNote === 'function' && knowledgePreserveTaskNote(task)) {
    try { discardMountedKnowledgeEditor(task.id); } catch { /* no editor mounted */ }
    return;
  }
  const noteId = task.knowledgeNote?.noteId || task.id;
  try { discardMountedKnowledgeEditor(task.id); } catch (error) { /* no editor mounted */ }
  try { discardPendingKnowledgeRecovery?.(noteId); } catch (error) { /* nothing pending */ }
  try { knowledgeExternalSnapshots?.delete(noteId); } catch (error) { /* optional in this build */ }
  try { delete state.knowledgeFileIssues?.[noteId]; } catch (error) { /* optional in this build */ }
  if (task.knowledgeNote?.filePath && desktopKnowledgeFile?.unwatch) {
    void desktopKnowledgeFile.unwatch({ noteId });
  }
}

// ------------------------------------------------------------
// Delete: a flow node and its whole subtree
// ------------------------------------------------------------

function recovery26ReviewDeleteNode(taskId, nodeId) {
  recovery26Capture();
  const task = r26Task(taskId);
  const node = task ? findNode(task.nodes, nodeId) : null;
  if (!task || !node) return false;
  recovery26Pending = { mode: "node", taskId, nodeId, ids: [taskId] };
  state.taskMenuOpen = false;
  state.contextMenu = null;
  const children = r26Flatten(node.children).length;
  const impact = children
    ? `包含当前节点及 ${children} 个子节点和所有处理记录。`
    : "包含当前节点和所有处理记录。";
  recovery26OpenConfirm(
    "删除节点？",
    `<p><strong>${r26Escape(node.title || "未命名节点")}</strong></p>
     <p class="recovery26-hint">${r26Escape(impact)}</p>
     <p class="recovery26-hint">可在最近删除中恢复。所属任务、其它节点与磁盘文件不受影响。</p>`,
    r26Button("cancel", "取消") + r26Button("commit-delete", "移到最近删除", "button danger-action"),
    { form: true },
  );
  return true;
}

/** Locate a node inside a task tree: its parent, its sibling list and index. */
function recovery26NodeLocation(nodes, nodeId) {
  for (let index = 0; index < (nodes || []).length; index += 1) {
    const node = nodes[index];
    if (node.id === nodeId) return { parent: null, siblings: nodes, index, node };
    const hit = recovery26NodeLocation(node.children, nodeId);
    if (hit) return { parent: hit.parent || node, siblings: hit.siblings, index: hit.index, node: hit.node };
  }
  return null;
}

async function recovery26DeleteFlowNode(taskId, nodeId) {
  if (recovery26Busy) return;
  recovery26Capture();
  recovery26Busy = true;
  const outcome = await recovery26Transaction(() => recovery26DeleteNode(taskId, nodeId));
  recovery26Busy = false;
  if (!outcome.ok) {
    render();
    if (state.activeTaskId === taskId) shellFocusFlowNode(nodeId);
    showWorkspaceError(outcome.message);
    return;
  }
  recovery26AfterRemoval(outcome.entries, "1 项已移到最近删除");
  if (state.activeTaskId === taskId && state.taskPane === "flow" && state.selectedNodeId === outcome.nextNodeId) {
    shellFocusFlowNode(outcome.nextNodeId, { reveal: true });
  }
}

function recovery26DeleteNode(taskId, nodeId) {
  const task = r26Task(taskId);
  const located = task ? recovery26NodeLocation(task.nodes, nodeId) : null;
  if (!task || !located) return { ok: false, message: "节点已不存在" };
  const subtree = r26Flatten([located.node]);
  const entry = recovery26Archive({
    kind: "node",
    transactionId: r26TransactionId(),
    objectId: located.node.id,
    title: located.node.title || "未命名节点",
    ownerTaskId: task.id,
    ownerTaskTitle: task.title || "未命名任务",
    groupId: task.groupId || "",
    groupTitle: r26GroupTitle(task.groupId),
    parentNodeId: located.parent?.id || "",
    parentNodeTitle: located.parent?.title || "",
    position: located.index + 1,
    nodeCount: subtree.length,
    record: structuredClone(located.node),
  });
  located.siblings.splice(located.index, 1);
  reorder(located.siblings);
  task.updatedAt = now();
  const removedIds = new Set(subtree.map((item) => item.id));
  if (task.nextActionNodeId) LoopTaskClosure.setNextActions(task, LoopTaskClosure.nextActions(task).filter(n => !removedIds.has(n.id)).map(n => n.id));
  let nextNodeId;
  if (removedIds.has(state.selectedNodeId)) {
    nextNodeId = state.activeTaskId === taskId && state.taskPane === "flow"
      ? shellAdjacentFlowNode(nodeId, removedIds)
      : "";
    state.selectedNodeId = nextNodeId;
    shellFlowSelectionOnly = Boolean(nextNodeId);
    state.recordDraft = "";
    state.nodeDetailFullscreen = false;
    state.nodeDetailPosition = null;
  }
  if (state.focusNodeTitleId && removedIds.has(state.focusNodeTitleId)) state.focusNodeTitleId = "";
  for (const id of removedIds) {
    try { nodeNoteDrafts?.delete(noteDraftKey(task.id, id)); } catch (error) { /* optional */ }
    window.clearTimeout(nodeNoteSaveTimers?.get(noteDraftKey(task.id, id)));
    try { nodeNoteSaveTimers?.delete(noteDraftKey(task.id, id)); } catch (error) { /* optional */ }
  }
  return { ok: true, entries: [entry], nextNodeId };
}

// ------------------------------------------------------------
// Delete: a group, with the Demo's two policies and growth-source choice
// ------------------------------------------------------------

function recovery26ReviewDeleteGroup(groupId) {
  recovery26Capture();
  const group = r26Group(groupId);
  if (!group) return false;
  const members = state.tasks.filter((task) => (task.groupId || "") === groupId);
  const wasGrowthSource = normalizeCurrentWorkNavigation().config.growth.sourceGroupId === groupId;
  const targets = state.taskGroups.filter((item) => item.id !== groupId);
  const target = targets.some((item) => item.id === recovery26LastGroupChoice) ? recovery26LastGroupChoice : "";
  const replacement = targets.some((item) => item.id === recovery26LastSourceChoice) ? recovery26LastSourceChoice : "";
  recovery26Pending = { mode: "group", groupId, ids: members.map((task) => task.id) };
  state.taskMenuOpen = false;
  state.contextMenu = null;
  const options = (list, current) => list.map((item) => `<option value="${r26Escape(item.id)}" ${item.id === current ? "selected" : ""}>${r26Escape(item.title)}</option>`).join("");
  const totalNodes = r26Flatten(members.flatMap((task) => task.nodes)).length;
  recovery26OpenConfirm(
    "删除分组？",
    `<p><strong>${r26Escape(group.title)}</strong></p>
     <p class="recovery26-hint">${members.filter((task) => !r26IsQuick(task)).length} 个任务 · ${members.filter(r26IsQuick).length} 条速记</p>
     <label class="recovery26-option"><input type="radio" name="groupPolicy26" value="keep" checked><span>保留其中的内容<small>任务与速记移到下方选择的分组，处理流与知识笔记保持。</small></span></label>
     <div class="recovery26-field" id="recovery26-target-field"><label for="recovery26-target">移动到</label><select id="recovery26-target"><option value="" ${target === "" ? "selected" : ""}>未分组</option>${options(targets, target)}</select>${totalNodes ? `<p class="recovery26-hint">其中 ${totalNodes} 个处理流节点会随记录一起保留。</p>` : ""}</div>
     <label class="recovery26-option"><input type="radio" name="groupPolicy26" value="delete"><span>同时删除其中的内容<small>连同分组一起进入最近删除，可整体恢复。</small></span></label>
     ${wasGrowthSource ? `<div class="recovery26-field"><label for="recovery26-source">此分组是增长模式来源</label><select id="recovery26-source"><option value="">选择新的来源或停止增长</option><option value="stop" ${replacement === "stop" ? "selected" : ""}>停止增长</option>${options(targets, replacement)}</select></div>` : ""}
     <p class="recovery26-error" id="recovery26-error" role="alert"></p>`,
    r26Button("cancel", "取消") + r26Button("commit-delete", "删除分组", "button danger-action"),
    { form: true },
  );
  return true;
}

function recovery26DeleteGroup(groupId, { policy = "keep", targetGroupId = "", replacement = null } = {}) {
  const group = r26Group(groupId);
  if (!group) return { ok: false, message: "分组已不存在" };
  const remove = policy === "delete";
  const navigation = normalizeCurrentWorkNavigation();
  const wasGrowthSource = navigation.config.growth.sourceGroupId === groupId;
  if (wasGrowthSource && replacement === null) return { ok: false, message: "请选择新的来源或停止增长" };
  const members = state.tasks.filter((task) => (task.groupId || "") === groupId);
  const entry = recovery26Archive({
    kind: "group",
    transactionId: r26TransactionId(),
    objectId: group.id,
    groupId: group.id,
    title: group.title,
    groupOrder: group.order || state.taskGroups.indexOf(group) + 1,
    policy: remove ? "delete" : "keep",
    targetGroupId: remove ? "" : (targetGroupId || ""),
    wasGrowthSource,
    groupReplacementId: wasGrowthSource ? (replacement === "stop" ? "" : replacement || "") : "",
    members: remove
      ? members.map((task) => ({
        record: structuredClone(task),
        position: state.tasks.indexOf(task) + 1,
        groupId: task.groupId || "",
      }))
      : [],
    migrated: [],
  });
  if (remove) {
    const removed = new Set(members.map((task) => task.id));
    state.tasks = state.tasks.filter((task) => !removed.has(task.id));
    for (const task of members) recovery26ReleaseTaskResources(task);
    if (removed.has(state.activeTaskId)) {
      state.activeTaskId = "";
      state.selectedNodeId = "";
      state.recordDraft = "";
    }
  } else {
    for (const task of members) {
      task.groupId = targetGroupId || "";
      task.updatedAt = now();
      entry.migrated.push({
        taskId: task.id,
        direction: "ungrouped",
        revision: r26Revision(task),
      });
    }
  }
  state.taskGroups = state.taskGroups.filter((item) => item.id !== groupId);
  state.taskGroups = normalizeTaskGroups(state.taskGroups, state.tasks);
  if (wasGrowthSource) {
    const next = normalizeCurrentWorkNavigation();
    next.config.growth.sourceGroupId = replacement === "stop" ? "" : replacement || "";
    if (!next.config.growth.sourceGroupId) next.runtime.activeGrowthTaskId = "";
    state.workNavigation = next;
  }
  if (state.activeGroupId === groupId) {
    state.activeGroupId = remove ? ALL_TASKS_GROUP_ID : (targetGroupId || UNGROUPED_TASKS_GROUP_ID);
    state.activeTaskId = tasksInActiveGroup()[0]?.id || "";
    state.selectedNodeId = "";
  }
  state.editingGroupId = "";
  state.focusGroupTitleId = "";
  return { ok: true, entries: [entry] };
}

// ------------------------------------------------------------
// Delete: knowledge note (unlink the binding / remove the note body)
// ------------------------------------------------------------

function recovery26ReviewUnlinkNote(taskId) {
  recovery26Capture();
  const task = knowledgeFindDocument(taskId);
  const note = task?.knowledgeNote;
  if (!task || !note?.filePath) return false;
  recovery26Pending = {
    mode: "unlink",
    ids: [task.id],
    body: String(task.notes || ""),
    before: structuredClone(note),
  };
  state.taskMenuOpen = false;
  state.contextMenu = null;
  recovery26OpenConfirm(
    "解除文件关联？",
    `<p class="recovery26-hint">保留当前正文，转为未落盘草稿。磁盘文件不会被修改。</p>
     <p>${r26Escape(note.filePath)}</p>`,
    r26Button("cancel", "取消") + r26Button("unlink-confirm", "解除关联", "button primary"),
    { form: true },
  );
  return true;
}

function recovery26UnlinkNote(taskId) {
  const task = knowledgeFindDocument(taskId);
  const note = task?.knowledgeNote;
  if (!task || !note?.filePath) return { ok: false, message: "文件关联已不存在" };
  const before = {
    noteId: note.noteId || task.id,
    knowledgeNote: structuredClone(note),
    filePath: note.filePath,
    body: String(task.notes || ""),
  };
  if (desktopKnowledgeFile?.unwatch) void desktopKnowledgeFile.unwatch({ noteId: before.noteId });
  try { knowledgeExternalSnapshots?.delete(before.noteId); } catch (error) { /* optional */ }
  task.knowledgeNote = knowledgeDocument.normalizeKnowledgeNote({
    ...note,
    filePath: null,
    documentState: "DRAFT",
    dirty: false,
    lastSavedHash: null,
    lastSavedMtime: null,
    updatedAt: now(),
  }, { taskId: task.id, title: task.title });
  task.updatedAt = now();
  // The body stays a draft; the binding can only come back while nothing about
  // the text or the file state changed.
  return { ok: true, entries: [], unlink: { taskId: task.id, before } };
}

/** Give the association back, but never over a later edit or a new binding. */
function recovery26UndoUnlink(payload) {
  const task = knowledgeFindDocument(payload.taskId);
  if (!task) {
    recovery26Receipt("所属任务已不存在，无法恢复文件关联");
    return;
  }
  const noteId = payload.before.noteId;
  if (String(task.notes || "") !== payload.before.body || task.knowledgeNote?.filePath) {
    recovery26Receipt("当前笔记已变更，请重新选择文件关联");
    return;
  }
  if (task.knowledgeNote?.noteId !== noteId) {
    recovery26Receipt("当前笔记已变更，请重新选择文件关联");
    return;
  }
  task.knowledgeNote = knowledgeDocument.normalizeKnowledgeNote(payload.before.knowledgeNote, {
    taskId: task.id,
    title: task.title,
  });
  task.updatedAt = now();
  render();
  void recovery26Persist();
  recovery26Receipt("文件关联已恢复");
}

function recovery26ReviewRemoveNote(taskId) {
  recovery26Capture();
  const task = knowledgeFindDocument(taskId);
  if (!task || task.knowledgeNote?.isDeleted) return false;
  recovery26Pending = { mode: "note", ids: [task.id] };
  state.taskMenuOpen = false;
  state.contextMenu = null;
  recovery26OpenConfirm(
    "移除软件内笔记？",
    `<p><strong>${r26Escape(task.title || "未命名任务")}</strong></p>
     <p class="recovery26-hint">当前正文将进入最近删除，软件内的文件关联会解除。磁盘中的 Markdown 和附件会保留。</p>`,
    r26Button("cancel", "取消") + r26Button("commit-delete", "移到最近删除", "button danger-action"),
    { form: true },
  );
  return true;
}

function recovery26RemoveNote(taskId) {
  recovery26Capture();
  const task = knowledgeFindDocument(taskId);
  if (!task || task.knowledgeNote?.isDeleted) return { ok: false, message: "笔记已移除" };
  if (typeof knowledgeFileWriteBusy !== "undefined" && knowledgeFileWriteBusy.has(task.id)) {
    return { ok: false, message: "文件正在保存，请稍后重试。" };
  }
  const noteId = task.knowledgeNote?.noteId || task.id;
  discardMountedKnowledgeEditor(task.id);
  const entry = recovery26Archive({
    kind: "note",
    transactionId: r26TransactionId(),
    objectId: noteId,
    title: `${task.title || "未命名任务"} · 知识笔记`,
    ownerTaskId: task.id,
    ownerTaskTitle: task.title || "未命名任务",
    groupId: task.groupId || "",
    groupTitle: r26GroupTitle(task.groupId),
    body: String(task.notes || ""),
    sourcePath: task.knowledgeNote?.filePath || "",
    knowledgeNote: structuredClone(task.knowledgeNote || null),
    hadFileBinding: Boolean(task.knowledgeNote?.filePath),
  });
  if (task.knowledgeNote?.filePath && desktopKnowledgeFile?.unwatch) {
    void desktopKnowledgeFile.unwatch({ noteId });
  }
  try { discardPendingKnowledgeRecovery?.(noteId); } catch (error) { /* nothing pending */ }
  try { knowledgeExternalSnapshots?.delete(noteId); } catch (error) { /* optional */ }
  void clearKnowledgeRecoveryRecord(noteId);
  task.notes = "";
  task.knowledgeNote = knowledgeDocument.normalizeKnowledgeNote({
    ...(task.knowledgeNote || {}),
    isDeleted: true,
    filePath: null,
    documentState: "DRAFT",
    dirty: false,
    lastSavedHash: null,
    lastSavedMtime: null,
    updatedAt: now(),
  }, { taskId: task.id, title: task.title });
  task.updatedAt = now();
  return { ok: true, entries: [entry] };
}

// ------------------------------------------------------------
// Commit: the Demo's single "commit-delete" action
// ------------------------------------------------------------

async function recovery26CommitDelete() {
  const pending = recovery26Pending;
  if (!pending || recovery26Busy) return;
  if (pending.mode === "group") {
    const group = r26Group(pending.groupId);
    if (!group) return;
    const replacementSelect = r26("#recovery26-source");
    const replacement = replacementSelect ? replacementSelect.value : null;
    const wasGrowthSource = normalizeCurrentWorkNavigation().config.growth.sourceGroupId === pending.groupId;
    if (wasGrowthSource && !replacement) {
      const error = r26("#recovery26-error");
      if (error) error.textContent = "请选择新的来源或停止增长";
      return;
    }
    const policy = r26('input[name="groupPolicy26"]:checked')?.value === "delete" ? "delete" : "keep";
    const target = r26("#recovery26-target")?.value || "";
    recovery26LastGroupChoice = target;
    recovery26LastSourceChoice = wasGrowthSource ? replacement : recovery26LastSourceChoice;
    recovery26Busy = true;
    const outcome = await recovery26Transaction(() => recovery26DeleteGroup(pending.groupId, {
      policy,
      targetGroupId: target,
      replacement: wasGrowthSource ? replacement : null,
    }));
    recovery26Busy = false;
    if (!outcome.ok) {
      recovery26ShowConfirmError(outcome.message);
      return;
    }
    if (recovery26Pending === pending) recovery26Pending = null;
    recovery26AfterRemoval(outcome.entries, outcome.entries.length === 1 ? "1 项已移到最近删除" : `${outcome.entries.length} 项已移到最近删除`);
    return;
  }
  if (pending.mode === "records") {
    const quickIds = shellOpenQuickTasks().map(task => task.id);
    const currentQuick = pending.ids.find(id => quickIds.includes(id));
    const removedActive = pending.ids.includes(state.activeTaskId) && !r26IsQuick(r26Task(state.activeTaskId))
      ? state.activeTaskId : "";
    const wasTriagingQuick = currentQuick && (state.quickInboxOpen || state.activeTaskId === currentQuick);
    recovery26Busy = true;
    const outcome = await recovery26Transaction(() => recovery26DeleteRecords(pending.ids));
    recovery26Busy = false;
    if (!outcome.ok) {
      recovery26ShowConfirmError(outcome.message);
      return;
    }
    if (recovery26Pending === pending) recovery26Pending = null;
    if (typeof shellBulk !== "undefined" && shellBulk.active) shellBulkStop();
    if (wasTriagingQuick) shellSelectQuickNext(shellQuickNext(quickIds, pending.ids, currentQuick), quickIds);
    recovery26AfterRemoval(outcome.entries, `${outcome.entries.length} 项已移到最近删除`, removedActive);
    return;
  }
  if (pending.mode === "node") {
    recovery26Busy = true;
    const outcome = await recovery26Transaction(() => recovery26DeleteNode(pending.taskId, pending.nodeId));
    recovery26Busy = false;
    if (!outcome.ok) {
      recovery26ShowConfirmError(outcome.message);
      return;
    }
    if (recovery26Pending === pending) recovery26Pending = null;
    recovery26AfterRemoval(outcome.entries, "1 项已移到最近删除");
    if (outcome.nextNodeId !== undefined && state.activeTaskId === pending.taskId && state.taskPane === "flow") {
      shellFocusFlowNode(outcome.nextNodeId, { reveal: true });
    }
    return;
  }
  if (pending.mode === "note") {
    recovery26Busy = true;
    const outcome = await recovery26Transaction(() => recovery26RemoveNote(pending.ids[0]));
    recovery26Busy = false;
    if (!outcome.ok) {
      recovery26ShowConfirmError(outcome.message);
      return;
    }
    if (recovery26Pending === pending) recovery26Pending = null;
    if (typeof removeResourceTabReferences === "function") {
      removeResourceTabReferences(resourceNoteKey(pending.ids[0]));
      saveResourceWorkbench();
    }
    recovery26AfterRemoval(outcome.entries, "1 项已移到最近删除");
  }
}

function recovery26ShowConfirmError(message) {
  const host = r26("#recovery26-error") || r26("#recovery26-confirm-error");
  if (host) {
    host.textContent = message || "操作未完成";
    return;
  }
  showWorkspaceError(message || "操作未完成");
}

/** Close the confirmation, resync the workspace, then report the result. */
function recovery26AfterRemoval(entries, message, removedActive = "") {
  if (typeof shellCloseOverlay === "function") shellCloseOverlay({ restoreFocus: false });
  state.taskMenuOpen = false;
  state.contextMenu = null;
  if (!state.tasks.some((task) => task.id === state.activeTaskId)) {
    state.activeTaskId = state.tasks[0]?.id || "";
    state.selectedNodeId = "";
  }
  render();
  // Undo stays available until dismissed or superseded by another operation.
  const fallback = state.activeTaskId;
  recovery26Receipt(message, entries, () => recovery26UndoEntries(entries, removedActive, fallback));
}

// ------------------------------------------------------------
// Restore rules
// ------------------------------------------------------------

/**
 * The receipt's 撤销 is a *restore*, not a second delete path: it runs the same
 * validated restore as 最近删除 (including the group rules about members and
 * about content that was moved and later changed), then re-reports the result.
 */
function recovery26UndoEntries(entries, removedActive, fallback) {
  const ids = (entries || []).map((entry) => entry.id);
  if (!ids.length) return Promise.resolve();
  return recovery26RestoreMany(ids, { restoreMoved: true }).then((results) => {
    // An explicit switch during or after deletion takes priority over Undo.
    if (removedActive && state.activeTaskId === fallback && results.every(result => result.ok) && r26Task(removedActive)) {
      activateRepositoryTask(removedActive);
    }
    render();
    if (results.some((result) => !result.ok)) {
      recovery26ShowResults(results);
      return;
    }
    recovery26Receipt(results.length === 1 ? results[0].message : `已恢复 ${results.length} 项`);
  });
}

/** Everything that blocks a restore of this entry, in the Demo's wording. */
function recovery26RestoreProblem(entry) {
  if (entry.kind === "task" || entry.kind === "quick") {
    // A stable id is never overwritten or silently merged.
    return r26Task(entry.record?.id) ? "此记录已存在，未覆盖现有内容。" : "";
  }
  if (entry.kind === "node") {
    const task = r26Task(entry.ownerTaskId);
    if (!task) return "所属任务已删除，请先恢复任务。";
    const ids = new Set(r26Flatten(task.nodes).map((node) => node.id));
    return r26Flatten([entry.record]).some((node) => ids.has(node.id))
      ? "现有处理流中已存在同 ID 节点，未覆盖现有内容。"
      : "";
  }
  if (entry.kind === "group") {
    if (entry.groupId && r26Group(entry.groupId)) return "此分组已存在，未覆盖现有内容。";
    if (entry.members.some((member) => r26Task(member.record?.id))) {
      return "组内有记录已存在，需先处理冲突再整体恢复。";
    }
    return "";
  }
  return "";
}

function recovery26RestoreTarget(entry) {
  const groupId = entry.groupId || "";
  if (groupId && r26Group(groupId)) return groupId;
  return "";
}

/**
 * A note whose owner is gone (or already has text) becomes a copy in a new
 * task: the existing text is never overwritten, and the new task starts with
 * no flow, schedule, deadline, reminder or recurrence from the old one.
 */
function recovery26NewNoteTask(entry) {
  const taskId = id("task");
  const groupId = entry.groupId && r26Group(entry.groupId) ? entry.groupId : "";
  const task = {
    id: taskId,
    order: state.tasks.length + 1,
    todayTaskOrder: 0,
    todayQuickCaptureOrder: 0,
    groupId,
    title: `${entry.ownerTaskTitle || "未命名任务"} · 恢复的笔记`,
    knowledgeNote: knowledgeDocument.createKnowledgeNoteMetadata({
      noteId: taskId,
      taskId,
      title: `${entry.ownerTaskTitle || "未命名任务"} · 恢复的笔记`,
      createdAt: now(),
      updatedAt: now(),
    }),
    description: "",
    status: "active",
    priority: "medium",
    tags: { today: false, later: false, blocked: false },
    recurrence: normalizeTaskRecurrence(null),
    notes: entry.body || "",
    hypothesis: "",
    hypothesisUpdatedAt: "",
    conclusion: "",
    history: [[r26Stamp(new Date().toISOString()), "从最近删除恢复笔记"]],
    navigationRecovery: workNavigationModel.normalizeRecovery(null),
    estimateMinutes: 0,
    origin: null,
    createdAt: now(),
    updatedAt: now(),
    deadlineAt: "",
    // A restore does not re-fire an old reminder or start work/growth; the note
    // arrives as a draft and the deadline is simply absent until it is set
    // again through the existing entry points.
    deadlineReminderMinutes: null,
    resolvedAt: "",
    nodes: [],
  };
  state.tasks.push(task);
  reorder(state.tasks);
  // The note text is protected as an unsaved draft, exactly like a new note.
  try {
    scheduleKnowledgeRecovery(taskId, task.notes);
  } catch (error) { /* recovery is optional in this build */ }
  return task;
}

/**
 * Restore one archive entry in place. `restoreMoved` is the immediate Undo
 * path: only then may content that the delete moved away be moved back, and
 * only while it is provably unchanged.
 */
function recovery26RestoreEntry(entry, { target, name, restoreMoved = false } = {}) {
  const problem = recovery26RestoreProblem(entry);
  if (problem) return { ok: false, title: entry.title, message: problem };
  let message = "已恢复";
  let destination;
  if (entry.kind === "task" || entry.kind === "quick") {
    const record = normalizeTasks([structuredClone(entry.record)], state.knowledgeDocuments)[0];
    if (typeof knowledgeRejoinTaskNote === 'function') knowledgeRejoinTaskNote(record);
    const resolved = target === "" || (target && r26Group(target)) ? target : recovery26RestoreTarget(entry);
    record.groupId = resolved;
    record.updatedAt = now();
    state.tasks.splice(Math.min(Math.max(0, (entry.position || 1) - 1), state.tasks.length), 0, record);
    reorder(state.tasks);
    if (String(record.notes || "").trim() && record.knowledgeNote?.documentState === "DRAFT") {
      try { scheduleKnowledgeRecovery(record.id, record.notes); } catch (error) { /* optional */ }
    }
    destination = { taskId: record.id };
    message = resolved === (entry.groupId || "") ? "已恢复到原分组" : `已恢复到 ${r26GroupTitle(resolved)}`;
  } else if (entry.kind === "node") {
    const task = r26Task(entry.ownerTaskId);
    if (!task) return { ok: false, title: entry.title, message: "所属任务已删除，请先恢复任务。" };
    const parent = entry.parentNodeId ? findNode(task.nodes, entry.parentNodeId) : null;
    const siblings = parent ? (parent.children = parent.children || []) : task.nodes;
    const record = normalizeNodes([structuredClone(entry.record)], task.id, parent?.id || null)[0];
    siblings.splice(Math.min(Math.max(0, (entry.position || 1) - 1), siblings.length), 0, record);
    reorder(siblings);
    task.updatedAt = now();
    destination = { taskId: task.id, nodeId: record.id };
    if (entry.parentNodeId && !parent) {
      message = "原父节点已不存在，已恢复到处理流根层";
    } else {
      message = "节点已恢复";
    }
  } else if (entry.kind === "group") {
    const title = String(name ?? entry.title ?? "").trim();
    const nameProblem = recovery26GroupNameProblem(title);
    if (nameProblem) return { ok: false, title: entry.title, message: nameProblem };
    const group = { id: entry.groupId || id("group"), title, order: entry.groupOrder || state.taskGroups.length + 1 };
    state.taskGroups.splice(Math.min(Math.max(0, (entry.groupOrder || 1) - 1), state.taskGroups.length), 0, group);
    state.taskGroups = normalizeTaskGroups(state.taskGroups, state.tasks);
    // Only an archive that removed its members restores them. An archive that
    // kept them restores the group structure alone.
    let restored = 0;
    for (const member of entry.members || []) {
      if (r26Task(member.record.id)) continue;
      const record = normalizeTasks([structuredClone(member.record)])[0];
      if (typeof knowledgeRejoinTaskNote === 'function') knowledgeRejoinTaskNote(record);
      record.groupId = group.id;
      record.updatedAt = now();
      state.tasks.splice(Math.min(Math.max(0, (member.position || 1) - 1), state.tasks.length), 0, record);
      restored += 1;
    }
    reorder(state.tasks);
    let returned = 0;
    if (restoreMoved) {
      for (const item of entry.migrated || []) {
        const task = r26Task(item.taskId);
        if (!task || r26Revision(task) !== item.revision) continue;
        task.groupId = group.id;
        task.updatedAt = now();
        returned += 1;
      }
    }
    destination = { groupId: group.id };
    // 恢复分组 does not restart growth and does not reselect a source.
    message = restored
      ? `已恢复分组及 ${restored} 项内容`
      : returned
        ? "分组已恢复，未再次变更的内容已放回"
        : "分组已恢复，保留的内容仍在当前分组";
  } else if (entry.kind === "note") {
    if (entry.id.startsWith("notion-") && entry.record?.id === entry.objectId && !knowledgeFindDocument(entry.objectId)) {
      const restored = knowledgeDocument.normalizeDocuments([{
        ...entry.record, knowledgeNote: { ...entry.knowledgeNote, isDeleted: false, filePath: null, documentState: "DRAFT" },
      }], state.tasks)[0];
      if (restored) {
        state.knowledgeDocuments.push(restored);
        destination = { taskId: restored.creatorTaskId || restored.id, noteId: restored.id };
        recovery26RemoveArchive(entry);
        return { ok: true, title: entry.title, message: "笔记已恢复为草稿", destination };
      }
    }
    const task = knowledgeFindDocument(entry.ownerTaskId);
    if (!task || String(task.notes || "").trim()) {
      const created = recovery26NewNoteTask(entry);
      destination = { taskId: created.id, noteId: created.id };
      message = `已恢复为新任务中的笔记副本：${created.title}`;
    } else {
      task.notes = entry.body || "";
      task.knowledgeNote = knowledgeDocument.normalizeKnowledgeNote({
        ...(entry.knowledgeNote || task.knowledgeNote || {}),
        isDeleted: false,
        filePath: null,
        documentState: "DRAFT",
        dirty: false,
        lastSavedHash: null,
        lastSavedMtime: null,
        updatedAt: now(),
      }, { taskId: task.id, title: task.title });
      task.updatedAt = now();
      try { scheduleKnowledgeRecovery(task.id, task.notes); } catch (error) { /* optional */ }
      destination = { taskId: task.creatorTaskId || task.id, noteId: task.id };
      message = "笔记已恢复为草稿";
    }
  } else {
    return { ok: false, title: entry.title, message: "未知的归档类型" };
  }
  recovery26RemoveArchive(entry);
  return { ok: true, title: entry.title, message, destination };
}

/** Restore several entries, dependencies first, each one transactionally. */
async function recovery26RestoreMany(ids, { restoreMoved = false, useDrafts = false } = {}) {
  recovery26Capture();
  const order = ["group", "task", "quick", "note", "node"];
  const entries = ids
    .map((entryId) => r26Archive().find((entry) => entry.id === entryId))
    .filter(Boolean)
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const results = [];
  for (const original of entries) {
    const entry = r26Archive().find((item) => item.id === original.id);
    if (!entry) continue;
    const target = useDrafts ? recovery26Targets.get(entry.id) : undefined;
    const name = useDrafts ? recovery26Names.get(entry.id) : undefined;
    const outcome = await recovery26Transaction(() => recovery26RestoreEntry(entry, { restoreMoved, target, name }));
    if (outcome.ok) {
      recovery26Targets.delete(entry.id);
      recovery26Names.delete(entry.id);
    }
    results.push({ ok: outcome.ok, title: entry.title, message: outcome.message || "已恢复", destination: outcome.destination });
  }
  // Dependency order is group -> task/quick -> note -> node, so a restored task
  // is already present by the time its archived node is put back.
  return results;
}

// ------------------------------------------------------------
// Recently Deleted manager (the Demo's `.recovery26-manager`)
// ------------------------------------------------------------

const RECOVERY26_FILTERS = [["all", "全部"], ["task", "任务"], ["group", "分组"], ["node", "节点"], ["note", "笔记"]];
const recovery26Targets = new Map();
const recovery26Names = new Map();
const recovery26Scroll = [0, 0];
let recovery26Composing = false;
let recovery26DeferredRender = false;

function recovery26Type(entry) {
  return entry.kind === "quick" ? "task" : entry.kind;
}

function recovery26Source(entry) {
  if (entry.kind === "group") return entry.title || "未命名分组";
  if (entry.kind === "node") return [entry.ownerTaskTitle, entry.parentNodeTitle].filter(Boolean).join(" / ") || "原所属任务";
  return entry.ownerTaskTitle || entry.groupTitle || entry.sourcePath || "未分组";
}

function recovery26Visible() {
  const query = recovery26Query.trim().toLowerCase();
  return r26Archive().filter(entry => {
    if (recovery26Filter !== "all" && recovery26Type(entry) !== recovery26Filter) return false;
    return !query || [entry.title, recovery26Source(entry), entry.sourcePath, r26Excerpt(entry)]
      .some(value => String(value || "").toLowerCase().includes(query));
  });
}

function recovery26Remaining(entry) {
  if (recentlyDeletedRetentionDays === null) return "—";
  if (recentlyDeletedRetentionDays === 0) return "永久";
  const remaining = Math.ceil((Date.parse(entry.deletedAt) + recentlyDeletedRetentionDays * 86400000 - Date.now()) / 86400000);
  return Number.isFinite(remaining) ? `剩 ${Math.max(0, remaining)} 天` : "—";
}

function recovery26RetentionLabel() {
  return recentlyDeletedRetentionDays === null ? "保留策略"
    : recentlyDeletedRetentionDays ? `保留 ${recentlyDeletedRetentionDays} 天后自动清除` : "当前设为永久保留";
}

function recovery26TargetValue(entry = r26Archive().find(item => item.id === recovery26Active)) {
  if (!entry) return "";
  const target = recovery26Targets.get(entry.id);
  if (target === "" || (target && r26Group(target))) return target;
  return recovery26RestoreTarget(entry);
}

function recovery26Notice(message, tone = "", attrs = "") {
  return `<p class="tr-notice ${tone}" ${attrs}>${shellIcon("info", "i xs")}<span>${esc(message)}</span></p>`;
}

function recovery26GroupNameProblem(name) {
  const title = String(name ?? "").trim();
  if (!title) return "分组名称不能为空";
  return "";
}

function recovery26DetailsMarkup(entry) {
  if (!entry) return '<div class="tr-empty-detail">选择左侧条目查看归档详情与恢复位置</div>';
  const kind = entry.kind;
  const owner = entry.ownerTaskId ? (kind === "note" ? knowledgeFindDocument(entry.ownerTaskId) : r26Task(entry.ownerTaskId)) : null;
  const copy = kind === "note" && (!owner || String(owner.notes || "").trim());
  const name = recovery26Names.get(entry.id) ?? entry.title;
  const problem = recovery26RestoreProblem(entry);
  const nameError = kind === "group" ? recovery26GroupNameProblem(name) : "";
  const summary = kind === "group" ? (entry.policy === "delete" ? `包含 ${entry.members.length} 项记录` : `${entry.migrated.length} 项内容保留在 ${r26GroupTitle(entry.targetGroupId)}`)
    : kind === "node" ? `${r26Flatten([entry.record]).length} 个节点及处理记录`
      : kind === "note" ? `${String(entry.body || "").length} 字符 · 正文快照` : r26TaskSummary(entry.record);
  let config = "";
  let footTarget = "";
  if (kind === "task" || kind === "quick") {
    const options = shellSettingsChoiceOptions("recovery-target");
    footTarget = `<span class="tr-foot-target"><span>恢复到</span>${shellSettingsChoiceControl("recovery-target", "恢复到分组", options[recovery26TargetValue(entry)])}</span>`;
    if (entry.groupId && !r26Group(entry.groupId)) {
      config = recovery26Notice("原分组已不存在，默认恢复到「未分组」，可在下方改选其他分组。", "warn");
    }
  }
  if (kind === "group") {
    config = `<div class="tr-restore-row"><label for="trGrpNameIn">恢复后的分组名称</label><div class="field"><input id="trGrpNameIn" maxlength="${RECOVERY26_TITLE_MAX}" value="${escAttr(name)}" placeholder="输入分组名称" aria-invalid="${Boolean(nameError)}" aria-describedby="tr-group-notice"></div></div>
      ${recovery26Notice(nameError || recovery26GroupPolicy(entry), nameError ? "err" : "", 'id="tr-group-notice" role="status"')}`;
  }
  if (kind === "node" && owner) {
    const missingParent = entry.parentNodeId && !findNode(owner.nodes, entry.parentNodeId);
    config = recovery26Notice(missingParent
      ? `原父节点已不存在，将恢复到所属任务「${owner.title}」的处理流根层。`
      : `将恢复到所属任务「${owner.title}」的处理流中。`, missingParent ? "warn" : "");
  }
  if (kind === "note") {
    config = recovery26Notice(!owner ? "原所属任务已删除，将自动新建任务承载该笔记副本。"
      : copy ? "原任务已有正文，将恢复为新任务中的笔记副本，保留现有正文。"
        : "恢复到原任务并作为草稿保留。原外部文件关联需重新选择。", copy ? "warn" : "");
  }
  const ownerEntry = kind === "node" && !owner
    ? r26Archive().find(item => recovery26Type(item) === "task" && item.record?.id === entry.ownerTaskId)
    : null;
  const excerpt = r26Excerpt(entry);
  const cells = [["删除时间", r26Stamp(entry.deletedAt), true], ["保留状态", recovery26Remaining(entry), true],
    [entry.ownerTaskId ? "所属任务" : "原来源", recovery26Source(entry)], ["包含内容", summary]];
  const restore = kind !== "note" ? "恢复" : copy ? "恢复为新任务副本" : "恢复到原任务";
  const hasRestoreBox = Boolean(config || problem || ownerEntry);
  return `<div class="tr-detail-scroll"><div class="tr-detail-doc">
    <div class="tr-d-kicker">${r26Icon(entry)}<span>${RECOVERY26_TYPES[kind]}</span></div>
    <h3>${esc(entry.title)}</h3>
    <div class="tr-meta">${cells.map(([label, value, mono]) => `<div class="tr-meta-cell"><div class="k">${label}</div><div class="v${mono ? " mono" : ""}">${esc(value)}</div></div>`).join("")}</div>
    ${excerpt ? `<div class="tr-excerpt-box"><div class="tr-sec-lbl">归档内容预览</div><div class="tr-excerpt">${esc(excerpt.slice(0, 8000))}</div></div>` : ""}
    ${hasRestoreBox ? `<div class="tr-restore-box">${config}${problem ? recovery26Notice(problem, "err") : ""}
      ${ownerEntry ? r26Button("owner", "先查看所属任务", "set-btn ghost", `data-id="${escAttr(ownerEntry.id)}"`) : ""}
      <p class="tr-notice err" id="recovery26-restore-error" role="alert" hidden></p>
    </div>` : '<p class="tr-notice err" id="recovery26-restore-error" role="alert" hidden></p>'}
  </div></div>
  <div class="tr-detail-foot">${footTarget}${r26Button("restore", shellIcon("restoreRecord", "i sm") + restore, "set-btn primary", problem || nameError ? "disabled" : "")}
    ${r26Button("purge", shellIcon("trash", "i sm") + "永久移除…", "set-btn ghost danger")}<span class="tr-safe-note">仅影响应用内归档</span>
  </div>`;
}

function recovery26GroupPolicy(entry) {
  const policy = entry.policy === "delete" ? "将同时恢复随分组一并归档的任务与速记。" : "仅恢复分组本身，原保留的任务维持当前位置。";
  return entry.wasGrowthSource ? `${policy}增长来源需另行选择。` : policy;
}

function recovery26ValidateGroupInput(input) {
  const entry = r26Archive().find(item => item.id === recovery26Active);
  if (!entry || entry.kind !== "group") return;
  recovery26Names.set(entry.id, input.value);
  const problem = recovery26GroupNameProblem(input.value);
  input.setAttribute("aria-invalid", String(Boolean(problem)));
  const notice = r26("#tr-group-notice");
  notice.classList.toggle("err", Boolean(problem));
  notice.querySelector("span").textContent = problem || recovery26GroupPolicy(entry);
  r26('[data-recovery26="restore"]').disabled = Boolean(problem || recovery26RestoreProblem(entry));
  r26("#recovery26-restore-error").hidden = true;
}

function recovery26ListMarkup(list) {
  return list.length ? list.map(entry => `<div class="tr-item ${entry.id === recovery26Active ? "on" : ""}">
    <input type="checkbox" data-recovery26-check="${escAttr(entry.id)}" aria-label="选择 ${escAttr(entry.title)}" ${recovery26Picked.has(entry.id) ? "checked" : ""}>
    <button class="tr-item-body" type="button" data-recovery26="select" data-id="${escAttr(entry.id)}" aria-pressed="${entry.id === recovery26Active}">
      <span class="tr-item-top"><span class="tr-kind-pill">${RECOVERY26_TYPES[entry.kind]}</span><span class="tr-item-title">${esc(entry.title)}</span></span>
      <span class="tr-item-sub"><span class="tr-item-from">${esc(recovery26Source(entry))}</span><span class="tr-item-left">${esc(recovery26Remaining(entry))}</span></span>
    </button>
  </div>`).join("") : `<div class="tr-list-empty"><p>没有匹配的内容</p>${r26Button("clear-search", "清除筛选", "set-btn ghost")}</div>`;
}

function recovery26DrawList({ refreshDetails = true } = {}) {
  const host = r26(".tr-list-scroll");
  if (!host) return;
  const list = recovery26Visible();
  const previous = recovery26Active;
  if (!list.some(entry => entry.id === recovery26Active)) recovery26Active = list[0]?.id || "";
  const scroll = host.scrollTop;
  host.innerHTML = recovery26ListMarkup(list);
  host.scrollTop = scroll;
  if (previous !== recovery26Active || refreshDetails) recovery26DrawDetail();
  recovery26UpdateFooter();
}

function recovery26DrawDetail() {
  const host = r26(".tr-detail-col");
  if (!host) return;
  host.innerHTML = recovery26DetailsMarkup(r26Archive().find(item => item.id === recovery26Active));
}

function recovery26UpdateFooter() {
  const selected = recovery26Picked.size;
  const list = recovery26Visible();
  const visibleSelected = list.filter(entry => recovery26Picked.has(entry.id)).length;
  const all = r26("#recovery26-all");
  if (all) {
    all.checked = list.length > 0 && visibleSelected === list.length;
    all.indeterminate = visibleSelected > 0 && visibleSelected < list.length;
    all.disabled = list.length === 0;
  }
  const count = r26(".recovery26-footer-count");
  if (count) count.textContent = selected ? `已选 ${selected} 项` : `共 ${list.length} 项`;
  const actions = r26(".tr-batch-acts");
  if (actions) actions.hidden = !selected;
  const clear = r26('[data-recovery26="clear-query"]');
  if (clear) clear.hidden = !recovery26Query;
}

function recovery26CaptureView() {
  const view = r26(".tr-wrap");
  if (!view) return null;
  recovery26Scroll[0] = view.querySelector(".tr-list-scroll")?.scrollTop || 0;
  recovery26Scroll[1] = view.querySelector(".tr-detail-scroll")?.scrollTop || 0;
  const input = document.activeElement;
  if (!view.contains(input) || !["trashSearch", "trGrpNameIn"].includes(input.id)) return null;
  return { id: input.id, start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection };
}

function recovery26RestoreView(focus) {
  const list = r26(".tr-list-scroll");
  const details = r26(".tr-detail-scroll");
  if (list) list.scrollTop = recovery26Scroll[0];
  if (details) details.scrollTop = recovery26Scroll[1];
  if (focus && !shellOverlayIsOpen()) {
    const input = document.getElementById(focus.id);
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(focus.start, focus.end, focus.direction);
  }
  recovery26UpdateFooter();
}

function renderShellTrash() {
  const archive = r26Archive();
  const counts = new Map(RECOVERY26_FILTERS.map(([key]) => [key, 0]));
  counts.set("all", archive.length);
  for (const entry of archive) counts.set(recovery26Type(entry), (counts.get(recovery26Type(entry)) || 0) + 1);
  const list = recovery26Visible();
  if (!list.some(entry => entry.id === recovery26Active)) recovery26Active = list[0]?.id || "";
  const head = `<header class="tr-head"><div class="tr-head-title"><h2>最近删除</h2><button class="tr-ret-link" type="button" data-recovery26="retention">${recovery26RetentionLabel()}</button></div>
    <div class="tr-tools"><div class="set-seg" role="group" aria-label="内容类型">${RECOVERY26_FILTERS.map(([value, label]) => `<button type="button" data-recovery26="filter" data-value="${value}" aria-pressed="${value === recovery26Filter}">${label}${counts.get(value) ? `<span class="tr-count">${counts.get(value)}</span>` : ""}</button>`).join("")}</div>
      <div class="field tr-search">${shellIcon("search", "i sm")}<input id="trashSearch" aria-label="搜索最近删除" placeholder="搜索名称或来源" value="${escAttr(recovery26Query)}" autocomplete="off">${r26Button("clear-query", shellIcon("close", "i xs"), "tr-clear", `aria-label="清除搜索" ${recovery26Query ? "" : "hidden"}`)}</div>
      ${archive.length ? r26Button("purge-all", "清空…", "set-btn ghost danger") : ""}
    </div></header>`;
  if (!archive.length) {
    return `<section class="tr-wrap" aria-label="最近删除">${head}<div class="ws-empty"><div class="ws-empty-card">
      <div class="ws-empty-head"><span class="ws-empty-mark">${shellIcon("trash", "i")}</span><span class="ws-empty-kicker">RECENTLY DELETED</span></div>
      <h2>最近没有删除的内容</h2><p class="ws-empty-desc">删除的任务、分组、节点与知识笔记会先保留在这里，随时可以查看内容并无损恢复。</p>
    </div></div></section>`;
  }
  return `<section class="tr-wrap" aria-label="最近删除">${head}<div class="tr-main">
    <div class="tr-list-col"><div class="tr-list-bar"><label><input type="checkbox" id="recovery26-all" aria-label="选择当前结果"><span class="recovery26-footer-count"></span></label>
      <div class="tr-batch-acts" hidden>${r26Button("restore-selected", "恢复所选", "set-btn")}${r26Button("purge-selected", "永久移除…", "set-btn ghost danger", 'aria-label="永久移除所选…"')}</div></div>
      <div class="tr-list-scroll" aria-label="最近删除内容">${recovery26ListMarkup(list)}</div>
    </div><div class="tr-detail-col">${recovery26DetailsMarkup(list.find(entry => entry.id === recovery26Active))}</div>
  </div></section>`;
}

/** The Demo's restore-results dialog, used whenever something needs attention. */
function recovery26ShowResults(results) {
  const ok = results.filter((result) => result.ok).length;
  if (results.some((result) => !result.ok)) {
    recovery26OpenConfirm(
      "恢复结果",
      `<p>${ok} 项已恢复，${results.length - ok} 项需要处理。</p><ul class="recovery26-impact-list">${results.map((result) => `<li>${r26Escape(result.title)}<small>${r26Escape(result.message)}</small></li>`).join("")}</ul>`,
      r26Button("open", "返回最近删除", "button primary"),
    );
    return;
  }
  recovery26RestoreReceipt(results.length === 1 ? results[0].message : `已恢复 ${ok} 项`, results.length === 1 ? results[0].destination : null);
}

function recovery26RestoreReceipt(message, destination) {
  if (!destination) {
    recovery26Receipt(message);
    return;
  }
  const attributes = Object.entries(destination).map(([key, value]) => {
    const name = key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    return `data-${name}="${escAttr(value)}"`;
  }).join(" ");
  showWorkspaceFeedback(message, r26Button("view-restored", "前往查看", "text-button", attributes), { source: "recovery" });
}

async function recovery26RestoreActive() {
  const entry = r26Archive().find(item => item.id === recovery26Active);
  if (!entry || recovery26Busy) return;
  recovery26Capture();
  const target = recovery26Targets.get(entry.id);
  const name = recovery26Names.get(entry.id);
  recovery26Busy = true;
  const outcome = await recovery26Transaction(() => recovery26RestoreEntry(entry, { target, name }));
  recovery26Busy = false;
  if (!outcome.ok) {
    const errorHost = r26("#recovery26-restore-error");
    if (errorHost && entry.id === recovery26Active) {
      errorHost.textContent = outcome.message;
      errorHost.hidden = false;
    } else recovery26Receipt(outcome.message);
    return;
  }
  recovery26Targets.delete(entry.id);
  recovery26Names.delete(entry.id);
  render();
  recovery26RestoreReceipt(outcome.message, outcome.destination);
}

function recovery26PurgeReview(ids) {
  const list = ids.map((entryId) => r26Archive().find((entry) => entry.id === entryId)).filter(Boolean);
  if (!list.length) return;
  recovery26Pending = { mode: "purge", ids: list.map((entry) => entry.id) };
  const scope = list.length === 1 ? r26Escape(list[0].title) : `${list.length} 项内容`;
  recovery26OpenConfirm(
    "永久移除",
    `<p>确定永久移除${list.length === 1 ? `「${scope}」` : `这 ${scope}`}吗？</p>
     <p class="recovery26-hint">移除后将无法通过「最近删除」找回。此操作仅清理应用内归档，已有加密备份、本机快照和磁盘外部文件会保留。</p>
     <label class="purge-check"><input id="recovery26-purge-agree" type="checkbox"><span>我确认永久移除${list.length === 1 ? "该归档内容" : `这 ${list.length} 项归档内容`}，且了解不可撤销</span></label>`,
    r26Button("cancel", "取消", "set-btn ghost") + r26Button("purge-confirm", shellIcon("trash", "i sm") + "永久移除", "set-btn danger", "disabled"),
    { compact: true, icon: "trash" },
  );
}

async function recovery26PurgeConfirm() {
  const pending = recovery26Pending;
  if (!pending || pending.mode !== "purge" || recovery26Busy) return;
  if (!r26("#recovery26-purge-agree")?.checked) return;
  const ids = new Set(pending.ids);
  const confirm = r26('[data-recovery26="purge-confirm"]');
  const dialog = confirm?.closest(".recovery26-confirm");
  recovery26Busy = true;
  if (confirm) confirm.disabled = true;
  dialog?.setAttribute("aria-busy", "true");
  const outcome = await recovery26Transaction(() => {
    state.recentlyDeleted = r26Archive().filter((entry) => !ids.has(entry.id));
    for (const entryId of ids) recovery26Picked.delete(entryId);
    return { ok: true };
  });
  recovery26Busy = false;
  dialog?.removeAttribute("aria-busy");
  if (!outcome.ok) {
    if (confirm) confirm.disabled = !r26("#recovery26-purge-agree")?.checked;
    recovery26ShowConfirmError(outcome.message);
    return;
  }
  recovery26Pending = null;
  recovery26Undo = null;
  for (const id of ids) {
    recovery26Targets.delete(id);
    recovery26Names.delete(id);
  }
  shellCloseOverlay({ restoreFocus: false });
  render();
  recovery26Receipt(ids.size === 1 ? "所选归档已永久移除" : `已永久移除 ${ids.size} 项归档`);
}

// ------------------------------------------------------------
// Public entry points
// ------------------------------------------------------------

function recovery26Open({ entryId = "" } = {}) {
  recovery26Capture();
  shellCloseOverlay({ restoreFocus: false });
  desktopReminderRestoreScope();
  if (entryId) {
    recovery26Active = entryId;
    recovery26Query = "";
    recovery26Filter = "all";
  }
  state.taskMenuOpen = false;
  state.contextMenu = null;
  state.settingsOpen = state.reviewOpen = state.calendarOpen = false;
  state.trashOpen = true;
  render();
}

function recovery26OpenFromTaskMenu() {
  recovery26Open();
}

function recovery26ReviewDeleteTask(taskId) {
  return recovery26ReviewDelete([taskId]);
}

function recovery26ReviewDeleteBulk(ids) {
  return recovery26ReviewDelete(ids);
}

function recovery26DeleteQuickFromWidget(taskId) {
  const task = r26Task(taskId);
  if (!task) return Promise.resolve({ success: false, code: "TASK_NOT_FOUND", taskId });
  return recovery26Transaction(() => recovery26DeleteRecords([taskId])).then((outcome) => {
    if (!outcome.ok) return { success: false, code: "DELETE_FAILED", taskId };
    state.taskMenuOpen = false;
    render();
    recovery26Receipt("1 项已移到最近删除", outcome.entries);
    return { success: true, code: "DELETED", taskId };
  });
}

// ------------------------------------------------------------
// Bindings
// ------------------------------------------------------------

function recovery26OnClick(event) {
  const overlay = r26("#overlay");
  if (overlay?.querySelector(".recovery26-confirm") && !event.target.closest?.(".recovery26-confirm")) return;
  const notebook = event.target.closest?.('[data-knowledge-action="remove-binding"]');
  if (notebook) {
    if (!r26Task(event.target.closest?.("[data-task-id]")?.dataset.taskId || state.activeTaskId)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    recovery26ReviewUnlinkNote(state.activeTaskId);
    return;
  }
  const button = event.target.closest?.("[data-recovery26]");
  if (!button || button.disabled) return;
  if (recovery26Busy) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  const action = button.dataset.recovery26;
  if (["retention", "filter", "select", "owner", "clear-query", "purge-all", "view-restored"].includes(action)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (action === "retention") {
      state.trashOpen = false;
      state.settingsOpen = true;
      activeSettingsPage = "data";
      render();
    } else if (action === "filter") {
      recovery26Filter = button.dataset.value;
      button.closest(".set-seg").querySelectorAll("button").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
      recovery26DrawList({ refreshDetails: false });
    } else if (action === "select" || action === "owner") {
      if (action === "owner") {
        recovery26Query = "";
        recovery26Filter = "all";
      }
      recovery26Active = button.dataset.id;
      if (action === "owner") render();
      else recovery26DrawList({ refreshDetails: true });
      r26(`[data-recovery26="select"][data-id="${CSS.escape(recovery26Active)}"]`)?.focus({ preventScroll: true });
    } else if (action === "clear-query") {
      const input = r26("#trashSearch");
      input.value = recovery26Query = "";
      recovery26DrawList({ refreshDetails: false });
      input.focus();
    } else if (action === "purge-all") {
      recovery26PurgeReview(r26Archive().map(entry => entry.id));
    } else {
      const { taskId, groupId, nodeId, noteId } = button.dataset;
      const owner = r26Task(taskId) || (noteId && state.tasks.find(task => task.knowledgeNoteIds?.includes(noteId)));
      if (groupId && r26Group(groupId)) {
        state.trashOpen = false;
        state.taskFilter = state.priorityFilter = state.captureSourceFilter = "all";
        selectGroup(groupId);
      } else if (owner) {
        state.taskPane = "flow";
        openTaskFromGlobalList(owner.id, nodeId || "");
        const note = noteId && knowledgeFindDocument(noteId);
        if (note && typeof knowledgeAttach === "function") {
          knowledgeAttach(note);
          return;
        }
      }
      render();
    }
    return;
  }
  if (action === "undo") {
    event.preventDefault();
    event.stopImmediatePropagation();
    const undo = recovery26Undo;
    clearWorkspaceFeedback("recovery");
    recovery26Undo = null;
    if (typeof undo === "function") {
      Promise.resolve(undo()).catch((error) => console.error("[recovery26] undo failed", error));
    }
    return;
  }
  if (!["open", "cancel", "clear-search", "commit-delete", "restore", "restore-selected", "purge", "purge-selected", "purge-confirm", "unlink-confirm", "remove-note", "delete-bulk"].includes(action)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (action === "open") {
    recovery26Open();
    return;
  }
  if (action === "cancel") {
    recovery26Pending = null;
    shellCloseOverlay();
    return;
  }
  if (action === "clear-search") {
    recovery26Query = "";
    recovery26Filter = "all";
    render();
    r26("#trashSearch")?.focus();
    return;
  }
  if (action === "commit-delete") {
    void recovery26CommitDelete();
    return;
  }
  if (action === "remove-note") {
    // The file menu's own entry carries the task id; the legacy action path has
    // none, so fall back to the active task.
    const taskId = button.dataset.taskId || state.activeTaskId;
    state.taskMenuOpen = false;
    recovery26ReviewRemoveNote(taskId);
    return;
  }
  if (action === "delete-bulk") {
    // Real selected ids only, and every object is re-verified before it is
    // archived: a record that vanished since the selection is simply skipped.
    const ids = [...document.querySelectorAll('[data-bulk-id][aria-checked="true"]')]
      .map((element) => element.dataset.bulkId)
      .filter((taskId) => Boolean(r26Task(taskId)));
    recovery26ReviewDeleteBulk(ids);
    return;
  }
  if (action === "restore") {
    void recovery26RestoreActive();
    return;
  }
  if (action === "restore-selected") {
    const ids = [...recovery26Picked];
    if (!ids.length) return;
    recovery26Busy = true;
    recovery26RestoreMany(ids, { useDrafts: true }).then((results) => {
      recovery26Busy = false;
      render();
      recovery26ShowResults(results);
    }).catch((error) => {
      recovery26Busy = false;
      console.error("[recovery26] batch restore failed", error);
      recovery26Receipt("恢复未完成，请重试");
    });
    return;
  }
  if (action === "purge") {
    recovery26PurgeReview([recovery26Active]);
    return;
  }
  if (action === "purge-selected") {
    recovery26PurgeReview([...recovery26Picked]);
    return;
  }
  if (action === "purge-confirm") {
    void recovery26PurgeConfirm();
    return;
  }
  if (action === "unlink-confirm") {
    const pending = recovery26Pending;
    if (!pending || pending.mode !== "unlink") return;
    const taskId = pending.ids[0];
    const body = pending.body;
    const before = pending.before;
    recovery26Busy = true;
    recovery26Transaction(() => recovery26UnlinkNote(taskId)).then((outcome) => {
      recovery26Busy = false;
      if (!outcome.ok) {
        recovery26ShowConfirmError(outcome.message);
        return;
      }
      recovery26Pending = null;
      shellCloseOverlay({ restoreFocus: false });
      render();
      const target = knowledgeFindDocument(taskId);
      const note = target?.knowledgeNote;
      if (!target || String(target.notes || "") !== body || note?.filePath) {
        recovery26Receipt("当前笔记已变更，请重新选择文件关联");
        return;
      }
      recovery26Receipt("文件关联已解除，正文保留", [], async () => {
        const live = knowledgeFindDocument(taskId);
        if (!live || String(live.notes || "") !== body || knowledgeFindDocument(taskId)?.knowledgeNote?.filePath) {
          recovery26Receipt("当前笔记已变更，请重新选择文件关联");
          return;
        }
        const restored = await recovery26Transaction(() => {
          live.knowledgeNote = knowledgeDocument.normalizeKnowledgeNote(before, { taskId: live.id, title: live.title });
          live.updatedAt = now();
          return { ok: true };
        });
        render();
        if (restored.ok) recovery26Receipt("文件关联已恢复");
        else showWorkspaceError(restored.message);
      });
    });
  }
}

function recovery26OnInput(event) {
  const target = event.target;
  if (!["trashSearch", "trGrpNameIn"].includes(target.id) || recovery26Composing || event.isComposing || event.keyCode === 229) return;
  if (target.id === "trGrpNameIn") {
    recovery26ValidateGroupInput(target);
  } else {
    recovery26Query = target.value;
    recovery26DrawList({ refreshDetails: false });
  }
}

function recovery26OnChange(event) {
  const target = event.target;
  if (target.id === "recovery26-all") {
    for (const entry of recovery26Visible()) {
      if (target.checked) recovery26Picked.add(entry.id);
      else recovery26Picked.delete(entry.id);
    }
    r26(".tr-list-scroll").querySelectorAll("[data-recovery26-check]").forEach(input => { input.checked = target.checked; });
    recovery26UpdateFooter();
    return;
  }
  if (target.id === "recovery26-purge-agree") {
    const confirm = r26('[data-recovery26="purge-confirm"]');
    if (confirm) confirm.disabled = recovery26Busy || !target.checked;
    return;
  }
  if (target.name === "groupPolicy26") {
    const field = r26("#recovery26-target-field");
    if (field) field.hidden = target.value === "delete";
    return;
  }
  if (target.dataset?.recovery26Check) {
    const id = target.dataset.recovery26Check;
    if (target.checked) recovery26Picked.add(id);
    else recovery26Picked.delete(id);
    recovery26UpdateFooter();
  }
}

/**
 * The batch footer's selection state is owned by bulk.js, so the phase26
 * confirmation reads the real selected ids from the DOM and re-verifies each
 * object before it is archived.
 */
function recovery26Bind() {
  window.addEventListener("click", recovery26OnClick, true);
  document.addEventListener("input", recovery26OnInput);
  document.addEventListener("change", recovery26OnChange);
  document.addEventListener("compositionstart", event => {
    if (["trashSearch", "trGrpNameIn"].includes(event.target.id)) recovery26Composing = true;
  });
  document.addEventListener("compositionend", event => {
    if (!["trashSearch", "trGrpNameIn"].includes(event.target.id)) return;
    recovery26Composing = false;
    recovery26OnInput(event);
    if (recovery26DeferredRender) {
      recovery26DeferredRender = false;
      queueMicrotask(render);
    }
  });
}

recovery26Bind();

// Shared outside-click and Escape dismissal must return focus just like the
// explicit cancel button. Keep the original element instead of guessing a
// selector for the many task, group, note and settings entry points.
const recovery26PreviousCloseOverlay = shellCloseOverlay;
shellCloseOverlay = function recovery26CloseOverlay(options = {}) {
  const isRecovery = Boolean(r26("#overlay .recovery26-confirm"));
  if (isRecovery && recovery26Busy) return;
  const trigger = recovery26ReturnFocus;
  recovery26PreviousCloseOverlay(options);
  if (isRecovery && options.restoreFocus !== false) {
    const target = trigger?.isConnected ? trigger : recovery26ReturnSelector ? r26(recovery26ReturnSelector) : null;
    target?.focus({ preventScroll: true });
    if (recovery26ReturnSelector) {
      const selector = recovery26ReturnSelector;
      window.requestAnimationFrame(() => {
        if (document.activeElement === document.body || !document.activeElement?.isConnected) r26(selector)?.focus({ preventScroll: true });
      });
    }
  }
};
