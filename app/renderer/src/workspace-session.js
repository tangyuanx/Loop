// Local view state is independent of the task store and its sync/backup format.
const workspaceSessionKey = "loop-workspace-session";
const workspaceNavigation = LoopWorkspaceSession.createHistory();
const workspaceScrollSelectors = {
  flow: "[data-processing-flow-scroll]",
  note: "[data-knowledge-scroll]",
  workspace: ".workspace",
  repository: "[data-task-repository-scroll]",
  agenda: ".agenda-scroll",
  review: ".review-content",
};
let workspaceSessionPosition;
let workspaceSessionRestoring = false;
let workspaceSessionScrollFrame = 0;
const workspaceFocusByPosition = new WeakMap();
// The return label belongs to one pair of history entries.
const workspaceResourceExpansions = new WeakMap();

function workspaceReadLocal(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function workspaceWriteLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

function workspaceLocation() {
  const route = shellRoute();
  if (desktopReminderScope) return null;
  const task = state.tasks.find(item => item.id === state.activeTaskId);
  const pane = shellTaskIsNote(task) ? "flow" : state.taskPane;
  const quick = ["tasks", "today"].includes(route) && resourceQuickItem(task);
  return LoopWorkspaceSession.normalizePosition({
    route,
    groupId: state.activeGroupId,
    taskFilter: state.taskFilter,
    taskId: task?.id,
    pane,
    nodeId: state.selectedNodeId,
    noteId: pane === "notes" ? state.knowledgeWorkspace.activeId : "",
    resourceKey: route === "knowledge" ? resourceWorkbench.active : quick?.key || "",
    resourceSplit: Boolean(quick),
    resourceListAuto: Boolean(quick && resourceListCollapsedAutomatically),
    listCollapsed: state.taskListCollapsed,
    month: route === "calendar" ? state.calendarMonth : "",
    date: route === "calendar" ? state.calendarSelectedDate : "",
  });
}

function workspaceScrollElement(key, position) {
  if (key === "note" && position.noteId) {
    return document.querySelector(`.knowledge-pane[data-task-id="${CSS.escape(position.noteId)}"] [data-knowledge-scroll]`);
  }
  return document.querySelector(workspaceScrollSelectors[key]);
}

function workspaceRememberScroll() {
  if (!workspaceSessionPosition || workspaceSessionRestoring) return;
  for (const key of Object.keys(workspaceScrollSelectors)) {
    workspaceSessionPosition.scroll[key] = workspaceScrollElement(key, workspaceSessionPosition)?.scrollTop || 0;
  }
  const focused = document.activeElement;
  const host = focused?.closest(".milkdown-editor-host");
  const editor = host && milkdownEditors.get(noteDraftKey(host.dataset.taskId, host.dataset.nodeId || ""))?.instance;
  const reference = shellFocusReference(focused);
  if (editor || reference?.selector) workspaceFocusByPosition.set(workspaceSessionPosition, {
    selector: reference?.selector, editor: editor?.captureNavigationState?.(), taskId: host?.dataset.taskId, nodeId: host?.dataset.nodeId,
  });
  workspaceSessionPosition.listCollapsed = state.taskListCollapsed;
  workspaceSessionPosition.resourceListAuto = Boolean(workspaceSessionPosition.resourceSplit && resourceListCollapsedAutomatically);
  workspaceWriteLocal(workspaceSessionKey, workspaceSessionPosition);
}

function workspaceObserveLocation() {
  if (!workspaceLoaded || workspaceSessionRestoring) return;
  const next = workspaceLocation();
  if (!next) return;
  if (workspaceSessionPosition && LoopWorkspaceSession.positionKey(next) === LoopWorkspaceSession.positionKey(workspaceSessionPosition)) return;
  workspaceSessionPosition = next;
  workspaceNavigation.record(next);
  workspaceRememberScroll();
  workspaceUpdateNavigationButtons();
}

function workspacePositionAvailable(position) {
  if (position.route === "knowledge") return !position.resourceKey || Boolean(resourceDescriptor(position.resourceKey));
  if (!position.taskId || ["calendar", "review"].includes(position.route)) return true;
  const task = state.tasks.find(item => item.id === position.taskId);
  if (!task || (position.nodeId && !findNode(task.nodes, position.nodeId))) return false;
  const note = position.noteId && knowledgeFindDocument(position.noteId);
  return !position.noteId || Boolean(note && !note.knowledgeNote?.isDeleted);
}

function workspaceApplyPosition(position) {
  if (!position) return;
  const { route, groupId, taskFilter, taskId, pane, noteId, nodeId } = position;
  const task = state.tasks.find(item => item.id === taskId);
  state.calendarOpen = route === "calendar";
  state.reviewOpen = route === "review";
  state.settingsOpen = route === "settings";
  state.trashOpen = route === "trash";
  state.knowledgeOpen = route === "knowledge";
  state.taskListCollapsed = position.listCollapsed === true;
  if (state.knowledgeOpen) {
    if (!position.resourceKey) {
      resourceWorkbench.active = "";
      saveResourceWorkbench();
    } else if (resourceDescriptor(position.resourceKey)) resourceRememberTab(position.resourceKey);
  } else {
    const quickKey = position.resourceSplit && task && resourceTaskItems(task).find(item => item.key === position.resourceKey)?.key;
    setResourceQuickPosition(taskId, quickKey || "");
    resourceListCollapsedAutomatically = Boolean(quickKey && position.resourceListAuto);
    if (resourceListCollapsedAutomatically && !resourceQuickBreakpoint.matches) {
      state.taskListCollapsed = false;
      resourceListCollapsedAutomatically = false;
    }
  }
  state.globalListReturn = null;
  state.taskFilter = route === "today" ? "today" : taskFilter === "today" ? "all" : taskFilter;
  state.activeGroupId = groupId === UNGROUPED_TASKS_GROUP_ID || state.taskGroups.some(group => group.id === groupId) ? groupId : ALL_TASKS_GROUP_ID;
  if (/^\d{4}-\d{2}$/.test(position.month)) state.calendarMonth = position.month;
  if (/^\d{4}-\d{2}-\d{2}$/.test(position.date)) state.calendarSelectedDate = position.date;
  state.activeTaskId = task?.id || (taskId ? tasksInActiveGroup()[0]?.id : "") || "";
  state.quickInboxOpen = Boolean(task && shellTaskIsNote(task));
  state.selectedNodeId = task && findNode(task.nodes, nodeId) ? nodeId : "";
  shellFlowSelectionOnly = Boolean(state.selectedNodeId);
  shellFlowReveal = null;
  shellPendingFlow = null;
  state.flowFocusBranchNodeId = "";
  state.taskPane = task && !shellTaskIsNote(task) ? pane : "flow";
  if (task && state.selectedNodeId && state.taskPane === "flow") {
    shellPrepareFlowReveal(task, state.selectedNodeId);
  }
  if (task && state.taskPane === "notes") {
    const note = knowledgeFindDocument(noteId);
    const session = state.knowledgeWorkspace;
    // Honor existing ownership and open-tab links when restoring a document.
    if (note && !note.knowledgeNote?.isDeleted && (knowledgeTaskNotes(task).includes(note)
      || (session.tabsByTask[task.id] || []).includes(note.id) || session.taskId === task.id && session.openIds.includes(note.id))) {
      knowledgeActiveDocument(task);
      session.openIds = knowledgeDocument.normalizeNoteLinks([...session.openIds, note.id]);
      session.lastByTask[task.id] = session.activeId = note.id;
      session.tabsByTask[task.id] = session.openIds.slice();
      const split = knowledgeSplitLayout(task);
      const side = split?.leftTabs.includes(note.id) ? "left" : split?.rightTabs.includes(note.id) ? "right" : "";
      if (side) {
        split.active = side;
        split[side + "Id"] = note.id;
      }
    }
  }
}

function workspaceRestoreScroll(position) {
  const revision = renderViewportEpoch;
  const offsets = { ...position.scroll };
  let attempts = 0;
  const restore = () => {
    if (workspaceSessionPosition !== position || revision !== renderViewportEpoch) return;
    for (const [key, top] of Object.entries(offsets)) {
      const element = workspaceScrollElement(key, position);
      if (element) element.scrollTop = top;
    }
    if (position.noteId && offsets.note && !knowledgeCurrentEntry(position.noteId)?.root?.isConnected && attempts++ < 45) {
      requestAnimationFrame(restore);
    }
  };
  restore();
  requestAnimationFrame(() => requestAnimationFrame(restore));
}

function workspaceRestoreTarget(position) {
  workspaceSessionPosition = position;
  workspaceRestoreScroll(position);
  const saved = workspaceFocusByPosition.get(position);
  const revision = renderViewportEpoch;
  let attempts = 0;
  const focus = () => {
    if (revision !== renderViewportEpoch || workspaceSessionPosition !== position) return;
    if (saved?.taskId) {
      const editor = milkdownEditors.get(noteDraftKey(saved.taskId, saved.nodeId || ""))?.instance;
      if (editor?.root?.isConnected) {
        editor.restoreNavigationState?.(saved.editor);
        editor.view.focus();
        return;
      }
      if (attempts++ < 60) { requestAnimationFrame(focus); return; }
    }
    const target = saved?.selector && document.querySelector(saved.selector);
    if (target?.getClientRects().length) target.focus({ preventScroll: true });
    else if (position.nodeId && !state.knowledgeOpen) shellFocusFlowNode(position.nodeId);
    else document.querySelector("[data-resource-tab][aria-selected='true']")?.focus({ preventScroll: true });
  };
  requestAnimationFrame(() => requestAnimationFrame(focus));
}

function workspaceUpdateNavigationButtons() {
  for (const [action, direction] of [["workspace-back", -1], ["workspace-forward", 1]]) {
    const button = document.querySelector(`[data-action="${action}"]`);
    if (button) {
      button.disabled = !workspaceCanMove(direction);
      if (direction < 0) button.title = workspaceBackLabel();
    }
  }
}

function workspaceRecordResourceExpansion(source) {
  const entry = workspaceNavigation.current();
  if (!source?.resourceSplit || entry?.route !== "knowledge" || entry.resourceKey !== source.resourceKey) return;
  workspaceResourceExpansions.set(entry, source);
  workspaceUpdateNavigationButtons();
}

function workspaceBackLabel() {
  if (shellRoute() !== "knowledge") return "后退";
  const source = workspaceResourceExpansions.get(workspaceNavigation.current());
  if (!source || workspaceNavigation.peek(-1, workspacePositionAvailable) !== source) return "后退";
  const task = state.tasks.find(item => item.id === source.taskId);
  return task ? `返回任务：${task.title}` : "后退";
}

function workspaceCanMove(direction) {
  return workspaceNavigation.canMove(direction, workspacePositionAvailable);
}

function workspaceMove(direction) {
  if (shellOverlayIsOpen() || dataTransferInProgress || recovery26Busy || desktopReminderScope) return;
  workspaceRememberScroll();
  const position = workspaceNavigation.move(direction, workspacePositionAvailable);
  if (!position) return;
  shellFinishNodeConclusionEdit(true);
  captureMountedMilkdownDrafts();
  flushNodeNoteDrafts();
  state.query = state.taskDateFilter = state.taskListTag = state.taskListState = "";
  state.priorityFilter = state.taskDeadlineFilter = state.captureSourceFilter = "all";
  workspaceSessionRestoring = true;
  try {
    workspaceApplyPosition(position);
    render();
    workspaceRestoreTarget(position);
    workspaceWriteLocal(workspaceSessionKey, position);
    workspaceUpdateNavigationButtons();
  } finally {
    workspaceSessionRestoring = false;
  }
}

function workspaceStartSession() {
  const position = LoopWorkspaceSession.normalizePosition(workspaceReadLocal(workspaceSessionKey));
  if (!position) {
    render();
    return;
  }
  if (position.pane === "notes" && typeof resourceWorkbench !== "undefined" && !resourceWorkbench.tabs.length) {
    const session = state.knowledgeWorkspace;
    const tabs = (session.tabsByTask[position.taskId] || session.openIds).map(resourceNoteKey).filter(resourceNote);
    resourceWorkbench.tabs = tabs;
    resourceWorkbench.recent = session.recentIds.map(resourceNoteKey).filter(resourceNote);
    position.resourceKey = resourceNoteKey(position.noteId);
    position.route = "knowledge";
    position.noteId = "";
    position.pane = "flow";
    saveResourceWorkbench();
  }
  workspaceSessionRestoring = true;
  try {
    workspaceApplyPosition(position);
    render();
    workspaceSessionPosition = workspaceLocation() || position;
    if (workspaceSessionPosition.taskId === position.taskId && workspaceSessionPosition.noteId === position.noteId) {
      workspaceSessionPosition.scroll = position.scroll;
    }
    workspaceNavigation.record(workspaceSessionPosition);
    workspaceRestoreScroll(workspaceSessionPosition);
    workspaceWriteLocal(workspaceSessionKey, workspaceSessionPosition);
  } finally {
    workspaceSessionRestoring = false;
  }
}

document.addEventListener("loop-work-navigation:rendered", workspaceObserveLocation);
const workspaceScrollSelector = Object.values(workspaceScrollSelectors).join(",");
document.addEventListener("scroll", event => {
  if (workspaceSessionScrollFrame || !event.target.matches?.(workspaceScrollSelector)) return;
  const position = workspaceSessionPosition;
  workspaceSessionScrollFrame = requestAnimationFrame(() => {
    workspaceSessionScrollFrame = 0;
    if (position === workspaceSessionPosition) workspaceRememberScroll();
  });
}, true);
window.addEventListener("pagehide", workspaceRememberScroll);
window.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
  const command = (event.metaKey || event.ctrlKey) && !event.altKey;
  const alt = event.altKey && !event.metaKey && !event.ctrlKey;
  const direction = command && event.key === "[" || alt && event.key === "ArrowLeft" ? -1
    : command && event.key === "]" || alt && event.key === "ArrowRight" ? 1 : 0;
  if (!direction || alt && event.target?.closest?.("input, textarea, select, [contenteditable]")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat) workspaceMove(direction);
}, true);
