// ============================================================
// Loop -- task workspace (three-column layout, middle/right pane)
//
// Ported from the frozen Demo baseline:
//   prototypes/baseline/loop-plane-phase15-frozen/loop-plane-phase1.html
//   prototypes/baseline/loop-plane-phase15-frozen/loop-flow-phase11.js
//
// Data comes from the production model; only the presentation and the
// interaction vocabulary are the Demo's. Field mapping:
//   demo state.task/pane/node  -> state.activeTaskId / state.taskPane / state.selectedNodeId
//   demo task.done             -> task.status === "done"
//   demo task.group            -> shellGroupTitle(task.groupId)
//   demo task.progress         -> task.hypothesis
//   demo task.kind === quick   -> task.captureSource === "today-widget"
// ============================================================

const SHELL_PRIORITY_LABELS = { high: "高优先", medium: "中优先", low: "低优先" };
const SHELL_PRIORITY_FILTER_LABELS = { all: "全部优先级", high: "高优先", medium: "中优先", low: "低优先" };
const SHELL_DEADLINE_SCOPE_LABELS = { all: "全部截止", today: "今天截止", week: "本周截止", overdue: "逾期" };
let shellNodeRenameDraft = null;
let shellConclusionDraft = null;
let shellFlowSelectionOnly = false;
let shellLocatingFlowNode = false;
const shellExpandedConclusions = new Set();
const shellExpandedTitles = new Set();
let shellReviewOnly = false;
let shellConclusionObserver = null;
let shellConclusionObserved = null;
const SHELL_HIDE_COMPLETED_KEY = "loop-flow-hide-completed";
let shellHideCompletedNodes = false;
try { shellHideCompletedNodes = localStorage.getItem(SHELL_HIDE_COMPLETED_KEY) === "1"; } catch {}

function shellFlowNodeVisible(node) {
  return node.id === state.focusNodeTitleId || ((!shellHideCompletedNodes || node.status !== "done") && (!shellReviewOnly || shellFlowHasReview(node)));
}

function shellFlowHasReview(node) {
  return node.status === "review" || (node.children || []).some(shellFlowHasReview);
}

function shellFlowBranchVisible(node) {
  return shellFlowNodeVisible(node) || (node.children || []).some(shellFlowBranchVisible);
}

function shellActiveTask() {
  return state.tasks.find((task) => task.id === state.activeTaskId) || null;
}

function shellTaskDone(task) {
  return task?.status === "done";
}

function shellNodeList(task) {
  return flatten(task?.nodes || []);
}

function shellCountDoneNodes(task) {
  return shellNodeList(task).filter((node) => node.status === "done").length;
}

function shellDisplayDate(value) {
  const date = value instanceof Date ? value : safeDate(value);
  if (!date) return "";
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function shellTimeLabel(value) {
  const date = safeDate(value);
  if (!date) return "18:00";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function shellTodayReason(task) {
  if (normalizeTaskTags(task.tags).today) return "今日";
  const deadline = safeDate(task.deadlineAt);
  if (deadline && localDateKey(deadline) === loopTodayKey()) return "今日截止";
  if (isRecurringTaskDue(task)) return "今日循环";
  return "加入今日";
}

function shellDeadlineLabel(task) {
  const deadline = safeDate(task.deadlineAt);
  if (!deadline) return "设置截止时间";
  return `${shellDisplayDate(deadline)} ${shellTimeLabel(deadline)}`;
}

/**
 * Phase18 (frozen Demo loop-time-phase18.js): temporal information stays in the
 * existing property row — a neutral date, a restrained orange state when the
 * deadline is within the hour or already past, and never a task-row tag.
 */
function shellDeadlineProperty(task) {
  const deadline = safeDate(task.deadlineAt);
  if (!deadline) return { classes: "", text: "设置截止时间", title: "设置截止时间" };
  const done = shellTaskDone(task);
  const minutes = Math.round((deadline.getTime() - loopNow().getTime()) / 60000);
  const near = !done && minutes >= 0 && minutes <= 60;
  const late = !done && minutes < 0;
  const time = shellTimeLabel(deadline);
  const sameDay = localDateKey(deadline) === loopTodayKey();
  let text = `${sameDay ? "今天" : shellDisplayDate(deadline)} ${time}`;
  if (near) text = `${minutes ? `还剩 ${minutes} 分钟` : "即将截止"} · ${time}`;
  if (late) {
    const overdueMinutes = -minutes;
    const span = overdueMinutes < 60
      ? `${overdueMinutes} 分钟`
      : overdueMinutes < 1440
        ? `${Math.floor(overdueMinutes / 60)} 小时`
        : `${Math.floor(overdueMinutes / 1440)} 天`;
    text = `逾期 ${span} · ${sameDay ? time : shellDisplayDate(deadline)}`;
  }
  const reminder = task.deadlineReminderMinutes === null || task.deadlineReminderMinutes === undefined
    ? deadlineReminderLabels.none
    : deadlineReminderLabels[task.deadlineReminderMinutes] || `提前 ${task.deadlineReminderMinutes} 分钟提醒`;
  return {
    classes: [late ? "overdue" : "", near ? "time18-soon" : ""].filter(Boolean).join(" "),
    text,
    title: `${localDateKey(deadline)} ${time} · ${reminder}`,
  };
}

function shellRecurrenceLabel(recurrence) {
  return recurrenceSummaryLabel(recurrence);
}

// ------------------------------------------------------------
// Heading, properties, brief
// ------------------------------------------------------------

function renderShellTaskTitle(task) {
  const note = shellTaskIsNote(task);
  return `<h1 class="task-title"><button class="title-edit" type="button" data-action="edit-task-title" aria-label="编辑${note ? "速记" : "任务"}标题" title="${escAttr(task.title || "未命名任务")}"><span>${esc(task.title || "未命名任务")}</span>${shellIcon("edit")}</button></h1>`;
}

function renderShellTaskProperties(task, { all = false } = {}) {
  const showContext = all || shellRoute() !== "today";
  const tags = normalizeTaskTags(task.tags);
  const deadlineProperty = shellDeadlineProperty(task);
  return `<div class="task-properties">
    ${showContext ? `<button class="badge ${isTaskScheduledForToday(task) ? "green" : ""}" type="button" data-action="toggle-task-tag" data-tag="today" data-task-id="${escAttr(task.id)}" aria-pressed="${tags.today}">${esc(shellTodayReason(task))}</button>
    <button class="property" type="button" data-action="toggle-task-priority-menu" data-task-id="${escAttr(task.id)}" aria-label="修改任务优先级">${shellIcon("flag")}${SHELL_PRIORITY_LABELS[normalizePriority(task.priority)]}${shellIcon("down")}</button>` : ""}
    <button class="property ${deadlineProperty.classes}" type="button" data-action="toggle-deadline-picker" data-task-id="${escAttr(task.id)}" aria-haspopup="dialog" title="${escAttr(deadlineProperty.title)}">${shellIcon("calendar")}${esc(deadlineProperty.text)}${shellIcon("down")}</button>
    <button class="property" type="button" data-action="open-task-recurrence" aria-haspopup="dialog">${shellIcon("repeat")}${esc(shellRecurrenceLabel(task.recurrence))}${shellIcon("down")}</button>
  </div>`;
}

function shellBriefFields(task) {
  return [
    ["description", "背景", "补充背景"],
    ["hypothesis", "进展", "写下进展"],
    ["conclusion", "结论", "写下结论"],
  ].map(([field, label, placeholder]) => ({ field, label, placeholder, value: String(task[field] || "") }));
}

function renderShellBrief(task) {
  return `<section class="brief" aria-label="任务简报">${shellBriefFields(task).map(({ field, label, placeholder, value }) => {
    const key = `${task.id}:${field}`;
    const editing = Object.hasOwn(state.shellDrafts, key);
    return `<div class="brief-row">
      <label id="label-${field}" ${editing ? `for="draft-${field}"` : ""}>${label}</label>
      ${editing
        ? `<div class="brief-editing"><textarea class="brief-editor" id="draft-${field}" data-shell-draft="${escAttr(key)}" aria-labelledby="label-${field}" placeholder="${placeholder}">${esc(state.shellDrafts[key])}</textarea>${renderShellEditActions(key)}</div>`
        : `<button class="brief-value ${value ? "" : "muted"}" type="button" data-action="shell-edit-brief" data-field="${field}" data-task-id="${escAttr(task.id)}" aria-label="编辑${label}" title="点击编辑${label}">${esc(value || placeholder)}</button><button class="brief-edit" type="button" data-action="shell-edit-brief" data-field="${field}" data-task-id="${escAttr(task.id)}" aria-label="编辑${label}" title="编辑${label}">${shellIcon("edit")}</button>`}
    </div>`;
  }).join("")}</section>`;
}

function renderShellEditActions(key) {
  return `<div class="edit-actions"><button class="button" type="button" data-action="shell-cancel-draft" data-key="${escAttr(key)}">取消</button><button class="button primary" type="button" data-action="shell-save-draft" data-key="${escAttr(key)}">保存</button></div>`;
}

// ------------------------------------------------------------
// Tabs and flow
// ------------------------------------------------------------

function renderShellTabs(task, flowToolbar = "") {
  const nodes = shellNodeList(task);
  const total = nodes.length;
  const doneCount = shellCountDoneNodes(task);
  const noteCount = knowledgeTaskNotes(task).length;
  const historyCount = Array.isArray(task.history) ? task.history.length : 0;
  const panes = [
    ["flow", "处理流", total ? `${doneCount}/${total}` : "0"],
    ["notes", "知识笔记", String(noteCount)],
    ["history", "处理历史", historyCount ? String(historyCount) : ""],
  ];
  return `<div class="tabs-bar ${typeof brief21Open === "function" && !brief21Open(task.id) ? "compact-top" : ""}">
    <nav class="pane-tabs" aria-label="任务内容">
      ${panes.map(([pane, label, count]) => `<button class="pane-tab ${state.taskPane === pane ? "active" : ""}" type="button" data-action="switch-task-pane" data-pane="${pane}" aria-pressed="${state.taskPane === pane}">${label}${count ? `<span class="pane-count">${count}</span>` : ""}</button>`).join("")}
    </nav>
    ${flowToolbar}
  </div>`;
}

function shellNodeStatusLabel(status) {
  return SHELL_NODE_STATUS_LABELS[status] || state.nodeStates.find(item => item.id === status)?.name || '未完成';
}

function shellNodeStatusStyle(status) {
  const custom = state.nodeStates.find(item => item.id === status);
  const color = custom?.color || (status === "done" ? "#378252" : "#747d88");
  return `style="--node-status-color:${escAttr(color)}"`;
}

function shellNodeStatusChip(status) {
  return `<span class="node-status-chip" ${shellNodeStatusStyle(status)}>${esc(shellNodeStatusLabel(status))}</span>`;
}

function shellNodeStatusButtonLabel(node) {
  return `${node.title}：${shellNodeStatusLabel(node.status)}，切换为${shellNodeStatusLabel(nextNodeStatus(node.status))}`;
}

// Keep the first levels distinct, then use shorter steps without changing the
// actual tree depth. Cap visual offset at depth 8 so very deep trees never crush text.
function shellFlowIndentStyle(depth) {
  const offset = level => `calc(${Math.min(level, 4)} * var(--flow-indent) + ${Math.min(Math.max(0, level - 4), 4)} * var(--flow-deep-indent))`;
  return `--node-depth:${depth};--node-offset:${offset(depth)};--node-parent-offset:${offset(Math.max(0, depth - 1))};--node-step:var(${depth > 4 ? '--flow-deep-indent' : '--flow-indent'})`;
}

function shellFormatNodePath(path) {
  const text = String(path || "");
  if (text.length <= 5) return text;
  const parts = text.split(".");
  if (parts.length <= 2) return text;
  return `…${parts.slice(-2).join(".")}`;
}

function renderShellNodeDraft(task, depth = 0) {
  const parentId = state.focusNodeTitleId ? shellParentIdOf(task, state.focusNodeTitleId) : null;
  return `<li class="flow-item node-draft" style="${shellFlowIndentStyle(depth)}"><div class="flow-row adding"><div class="flow-node-main"><span class="node-gutter-zone"></span><span class="collapse empty" aria-hidden="true"></span><span class="node-status-slot"><span class="node-status todo" role="img" aria-label="未完成">${briefFieldIcon('circle')}</span></span><textarea class="node-title-input" id="node-title-draft" rows="1" aria-label="${parentId ? "子节点标题" : "节点标题"}" placeholder="输入节点标题" maxlength="160" autocomplete="off" data-shell-node-draft="1" data-node-id="${escAttr(state.focusNodeTitleId)}">${esc(shellNodeTitle(task,state.focusNodeTitleId))}</textarea></div></div></li>`;
}

function shellNodeTitle(task, nodeId) {
  return shellNodeList(task).find((node) => node.id === nodeId)?.title || "";
}

function shellParentIdOf(task, nodeId) {
  return shellNodeList(task).find((node) => node.id === nodeId)?.parentId || null;
}

function shellIsDraftNode(task, node) {
  return state.focusNodeTitleId === node.id;
}

function renderShellNodeTitle(task, node, selected = node.id === state.selectedNodeId) {
  if (shellNodeRenameDraft?.taskId === task.id && shellNodeRenameDraft.nodeId === node.id) {
    return `<textarea class="node-title-input node-title-rename" data-shell-node-rename="1" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" rows="1" aria-label="修改节点标题" maxlength="160" autocomplete="off">${esc(shellNodeRenameDraft.value)}</textarea>`;
  }
  return `<button class="node-title" type="button" data-action="select-flow-node" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" title="${escAttr(node.title)}" aria-pressed="${selected}">${esc(node.title)}</button>`;
}

function shellConclusionKey(taskId, nodeId) {
  return JSON.stringify([taskId, nodeId]);
}

function shellNodeConclusionValue(node) {
  const conclusion = String(node.conclusion || ""), note = String(node.note || "");
  if (!conclusion.trim()) return note;
  if (!note.trim() || conclusion.includes(note)) return conclusion;
  return note.includes(conclusion) ? note : `${conclusion}\n\n${note}`;
}

function shellToggleCompletedTitle(taskId, nodeId) {
  const node = findNode(state.tasks.find(task => task.id === taskId)?.nodes || [], nodeId);
  if (node?.status !== "done") return;
  const key = shellConclusionKey(taskId, nodeId);
  if (shellExpandedTitles.has(key)) shellExpandedTitles.delete(key); else shellExpandedTitles.add(key);
  document.querySelector(`.flow-row[data-node-id="${CSS.escape(nodeId)}"]`)?.classList.toggle("expanded-title", shellExpandedTitles.has(key));
}

function noteSummary(raw) {
  const line = raw.split(/\r?\n/).map(text => text.trim()).find(text =>
    text && !/^(?:```|~~~)/.test(text) && !/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/.test(text)
  ) || "";
  const plain = line.replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^(?:[>#]+\s*|[-+*]\s+|\d+\.\s+)/, "")
    .replace(/[`*_~]/g, "").replace(/\s*\|\s*/g, " · ").replace(/\s+/g, " ").replace(/^ · | · $/g, "").trim();
  const chars = Array.from(plain);
  return chars.length > 160 ? chars.slice(0, 159).join("") + "…" : plain || "查看结论";
}

function renderShellNodeConclusion(task, node) {
  const attrs = `data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}"`;
  const host = `data-conclusion-node="${escAttr(node.id)}"`;
  const draft = shellConclusionDraft;
  if (draft?.taskId === task.id && draft.nodeId === node.id) {
    return `<div class="flow-conclusion editing" ${host}><textarea class="node-conclusion-editor" data-shell-node-conclusion ${attrs} rows="1" placeholder="写下结论…" aria-label="节点结论：${escAttr(node.title)}">${esc(draft.value)}</textarea></div>`;
  }
  const value = shellNodeConclusionValue(node);
  if (!value.trim()) return `<div class="flow-conclusion is-empty" ${host}></div>`;
  const done = node.status === "done";
  if (done && !shellExpandedConclusions.has(shellConclusionKey(task.id, node.id))) {
    return `<button class="flow-conclusion nnote-fold" ${host} type="button" data-action="toggle-done-conclusion" ${attrs} aria-expanded="false" title="点击展开完整结论"><span class="nf-lbl">结论</span><span class="nf-txt">${esc(noteSummary(value))}</span><span class="nf-act">展开</span></button>`;
  }
  const rendered = typeof renderMarkdown === "function" ? renderMarkdown(value, { editableTableCells: true }) : esc(value);
  return `<div class="flow-conclusion" ${host}>
    <div class="node-conclusion-text" ${attrs} title="双击编辑结论"><div class="node-conclusion-preview md-concl">${rendered}</div></div>
    <div class="nnote-bar">${done ? `<button type="button" data-action="toggle-done-conclusion" ${attrs} aria-expanded="true">收起</button>` : ""}<button type="button" data-action="edit-node-conclusion" ${attrs}>编辑</button></div>
  </div>`;
}

function shellSyncConclusionLayout() {
  const editor = document.querySelector("[data-shell-node-conclusion]");
  if (editor) {
    editor.style.overflowY = "hidden";
    editor.style.height = "auto";
    const height = editor.value ? editor.scrollHeight : parseFloat(getComputedStyle(editor).lineHeight) || 22;
    const style = getComputedStyle(editor);
    editor.style.height = `${Math.max(22, Math.ceil(height + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)))}px`;
  }
}

function renderShellFlowNode(task, node, depth = 0, path = "") {
  if (!shellFlowNodeVisible(node)) {
    // Keep the actual indentation and ancestry; a completed parent's collapse
    // state must never conceal unfinished descendants while its row is hidden.
    const nested = sort(node.children || []).map((child, idx) => renderShellFlowNode(task, child, depth + 1, path ? `${path}.${idx + 1}` : String(idx + 1))).join("");
    return nested ? `<li class="flow-item flow-hidden-parent" style="${shellFlowIndentStyle(depth)}"><ol class="flow-children">${nested}</ol></li>` : "";
  }
  if (shellIsDraftNode(task, node)) {
    const children = node.children || [];
    const inner = children.length && !node.collapsed ? `<ol class="flow-children">${children.map((child, idx) => renderShellFlowNode(task, child, depth + 1, path ? `${path}.${idx + 1}` : String(idx + 1))).join("")}</ol>` : "";
    return `${renderShellNodeDraft(task, depth)}${inner}`;
  }
  const children = sort(node.children || []);
  const hasChildren = children.some(shellFlowBranchVisible);
  const selected = node.id === state.selectedNodeId;
  const key = shellConclusionKey(task.id, node.id);
  const displayCollapsed = node.collapsed && !shellReviewOnly;
  const customState = state.nodeStates.find((item) => item.id === node.status);
  const statusClass = customState ? `${node.status} custom-status` : node.status;
  const statusStyle = customState ? ` style="--node-custom-color:${escAttr(customState.color)}"` : "";
  const statusTag = node.status === "review"
    ? '<span class="node-status-tag is-review" aria-hidden="true">待确认</span>'
    : customState
      ? `<span class="node-status-tag is-custom" style="--node-custom-color:${escAttr(customState.color)}" aria-hidden="true">${esc(customState.name)}</span>`
      : "";
  const collapsedSummary = displayCollapsed && hasChildren
    ? (() => {
        const sub = flatten(node.children || []);
        const subDone = sub.filter((item) => item.status === "done").length;
        const review = sub.filter((item) => item.status === "review").length;
        return `<span class="node-collapsed-count">${subDone}/${sub.length}</span>${review ? `<span class="node-collapsed-review">${node.status === "review" ? "含 " : ""}${review} 待确认</span>` : ""}`;
      })()
    : "";
  const gutterText = shellFormatNodePath(path);
  const gutterCompact = gutterText !== path;
  const body = `<div class="flow-row ${statusClass} ${hasChildren ? "is-parent" : ""} ${selected ? "selected" : ""} ${shellExpandedTitles.has(key) ? "expanded-title" : ""}" data-context="node" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" data-flow-drag-source data-flow-drag-target>
    <div class="flow-node-main">
      <span class="node-gutter-zone" title="拖动调整节点位置（层级 ${escAttr(path)}）" aria-hidden="true">
        <span class="node-gutter${gutterCompact ? " is-compact" : ""}">${esc(gutterText)}</span>
        <span class="flow-grip">${shellIcon("grip")}</span>
      </span>
      ${hasChildren && !shellReviewOnly
        ? `<button class="collapse${displayCollapsed ? " is-folded" : ""}" type="button" data-action="toggle-node-collapse" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" aria-label="${displayCollapsed ? "展开" : "收起"} ${escAttr(node.title)}" aria-expanded="${!displayCollapsed}">${shellIcon("down")}</button>`
        : '<span class="collapse empty" aria-hidden="true"></span>'}
      <span class="node-status-slot"><button class="node-status ${statusClass}"${statusStyle} type="button" data-action="cycle-node-status" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" title="${escAttr(shellNodeStatusLabel(node.status))} · 点击切换为${escAttr(shellNodeStatusLabel(nextNodeStatus(node.status)))} · Shift+点击选择状态" aria-label="${escAttr(shellNodeStatusButtonLabel(node))}"><span class="st-dot" aria-hidden="true">${node.status === "done" ? shellIcon("check") : ""}</span></button></span>
      ${renderShellNodeTitle(task, node, selected)}
      ${collapsedSummary}${statusTag}
      <div class="flow-row-actions">
        <button class="icon-button" type="button" data-action="edit-node-conclusion" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" aria-label="编辑结论" title="编辑结论">${shellIcon("note")}</button>
        <button class="icon-button" type="button" data-action="add-child-node" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" aria-label="新增下级节点" title="新增下级节点">${shellIcon("indent")}</button>
        <button class="icon-button" type="button" data-action="open-node-operations" data-node-id="${escAttr(node.id)}" aria-label="节点操作" title="节点操作" aria-haspopup="menu">${shellIcon("more")}</button>
      </div>
    </div>
    ${renderShellNodeConclusion(task, node)}
    </div>`;
  const keepChildren = !displayCollapsed || shellFlowClosing.has(node.id);
  const nested = hasChildren
    ? `<div class="flow-branch" data-branch-node="${escAttr(node.id)}" data-expanded="${!displayCollapsed}" ${displayCollapsed ? 'inert aria-hidden="true"' : ""}>${keepChildren ? `<ol class="flow-children">${children.map((child, idx) => renderShellFlowNode(task, child, depth + 1, path ? `${path}.${idx + 1}` : String(idx + 1))).join("")}</ol>` : ""}</div>`
    : "";
  return `<li class="flow-item" data-flow-id="${escAttr(node.id)}" data-flow-depth="${depth}" style="${shellFlowIndentStyle(depth)}">${body}${nested}</li>`;
}

function shellFlowDepth(nodes) {
  return Math.max(0, ...nodes.filter(shellFlowBranchVisible).map((node) =>
    node.children?.length && (!node.collapsed || shellReviewOnly || !shellFlowNodeVisible(node)) ? 1 + shellFlowDepth(node.children) : 0));
}

function shellNumberedNodePath(task, nodeId) {
  let siblings = task.nodes;
  let number = "";
  return (nodeId ? shellNodePath(task, nodeId) : []).map(node => {
    const position = sort(siblings).indexOf(node) + 1;
    number = number ? `${number}.${position}` : String(position);
    siblings = node.children;
    return { node, number };
  });
}

function shellFlowPathbarContent(task) {
  const focused = state.flowFocusBranchNodeId;
  const selected = state.selectedNodeId || focused;
  const trail = shellNumberedNodePath(task, selected);
  if (!trail.length) {
    const nodes = shellNodeList(task);
    const done = nodes.filter(node => node.status === "done").length;
    const review = nodes.filter(node => node.status === "review").length;
    return {
      current: "",
      crumbs: `<span>全部节点</span><span aria-hidden="true">·</span><span class="fp-num">${done}/${nodes.length} 完成</span>
        ${review ? `<span aria-hidden="true">·</span><span class="fp-review">${review} 待确认</span>` : ""}`,
      actions: review ? '<button class="fp-act" type="button" data-flow-path-action="review">定位待确认</button>' : "",
    };
  }
  const shown = trail.length > 3 ? [trail[0], null, ...trail.slice(-2)] : trail;
  const last = trail.at(-1);
  const branch = last.node.children?.length ? last : trail.at(-2);
  const crumbs = shown.map(entry => `<span class="fp-sep" aria-hidden="true">›</span>${entry
    ? `<button class="fp-btn ${entry === last ? "cur" : ""}" type="button" data-flow-nav-id="${escAttr(entry.node.id)}"
        title="${escAttr(entry.node.title)}" aria-label="${escAttr(entry.number + " " + entry.node.title)}" ${entry === last ? 'aria-current="location"' : ""}>
        <span class="fp-num">${esc(shellFormatNodePath(entry.number))}</span><span class="fp-txt">${esc(entry.node.title || "未命名节点")}</span>
      </button>`
    : '<button class="fp-btn fp-overflow" type="button" data-flow-nav-overflow aria-haspopup="dialog" aria-expanded="false" aria-label="查看完整节点路径">…</button>'}`).join("");
  return {
    current: last.node.id,
    crumbs: '<button class="fp-btn fp-root" type="button" data-flow-path-action="root">全部</button>' + crumbs,
    actions: `${branch || focused ? `<button class="fp-act ${focused ? "on" : ""}" type="button" data-flow-path-action="branch"
      data-node-id="${escAttr(branch?.node.id || focused)}" aria-pressed="${Boolean(focused)}">${focused ? "退出分支" : "专注分支"}</button>` : ""}
      <button class="fp-act" type="button" data-flow-path-action="copy">${shellIcon("copy")}复制路径</button>`,
  };
}

function renderShellFlowPathbar(task) {
  const { current, crumbs, actions } = shellFlowPathbarContent(task);
  return `<div id="flowPathbar" class="flow-pathbar">
    <nav class="flow-breadcrumb fp-crumbs" aria-label="当前节点层级" data-flow-breadcrumb data-current-node="${escAttr(current)}">${crumbs}</nav>
    <div class="fp-acts">${actions}</div>
  </div>`;
}

function renderShellFlow(task) {
  const list = shellNodeList(task);
  const filters = [shellReviewOnly && "仅待确认", shellHideCompletedNodes && "隐藏已完成"].filter(Boolean);
  const optionsLabel = filters.length ? `处理流选项（${filters.join("、")}）` : "处理流选项";
  // The first draft is a temporary node. Keep the empty entry mounted beneath
  // it so cancelling a blank draft in place can reveal the same entry again.
  const empty = !list.length || (list.length === 1 && list[0].id === state.focusNodeTitleId);
  const branch = shellNumberedNodePath(task, state.flowFocusBranchNodeId).at(-1);
  const roots = branch ? [branch.node] : sort(task.nodes || []);
  const scoped = branch ? flatten(roots) : list;
  const addButton = `<button class="add-node" type="button" data-action="add-root-node" data-task-id="${escAttr(task.id)}"${empty ? ' aria-describedby="flow-start-hint"' : ""}>${shellIcon("plus")}${empty ? "添加第一个节点" : "添加节点"}</button>`;
  const maxDepth = shellFlowDepth(roots);
  const branches = scoped.filter(node => shellFlowNodeVisible(node) && node.children?.some(shellFlowBranchVisible) && node.id !== state.focusNodeTitleId);
  const countVisible = nodes => nodes.reduce((count, node) => {
    const visible = shellFlowNodeVisible(node);
    return count + Number(visible) + (!visible || !node.collapsed || shellReviewOnly ? countVisible(node.children || []) : 0);
  }, 0);
  const filterBar = filters.length ? `<div class="flow-filterbar">
    <span class="flow-filter-tags">${filters.map(label => `<span class="flow-filter-tag${label === "仅待确认" ? " review" : ""}">${label === "隐藏已完成" ? "已隐藏完成" : label}</span>`).join("")}</span>
    <span class="flow-filter-count">显示 ${countVisible(roots)}/${scoped.length}</span>
    <button type="button" data-action="reset-flow-filters">清除筛选</button>
  </div>` : "";
  const toolbar = `<div class="flow-toolbar">
      <div class="flow-tools">
        <button class="icon-button" type="button" data-action="open-flow-locator" aria-label="定位处理流节点" title="定位节点" aria-haspopup="dialog">${shellIcon("search")}</button>
        <button class="icon-button flow-options-trigger" type="button" data-action="open-flow-options" aria-haspopup="dialog" aria-expanded="false" aria-label="${escAttr(optionsLabel)}" title="${escAttr(optionsLabel)}" ${filters.length ? 'data-filter-active' : ''}>${shellIcon("filter")}</button>
        <button class="icon-button" type="button" data-action="set-all-nodes-collapsed" data-value="false" aria-label="展开全部" title="展开全部" ${branches.some(node => node.collapsed) && !shellReviewOnly ? "" : "disabled"}>${shellIcon("expandBranches")}</button>
        <button class="icon-button" type="button" data-action="set-all-nodes-collapsed" data-value="true" aria-label="折叠全部" title="折叠全部" ${branches.some(node => !node.collapsed) && !shellReviewOnly ? "" : "disabled"}>${shellIcon("collapseBranches")}</button>
        <button class="icon-button flow-toolbar-add" type="button" data-action="add-root-node" data-task-id="${escAttr(task.id)}" aria-label="新增节点" title="新增节点">${shellIcon("plus")}<span>节点</span></button>
      </div>
    </div>`;
  const content = `<section class="flow-pane${empty ? " flow-empty" : ""}" aria-label="层级处理流">
    <div class="flow-scroll" data-context="flow-root" data-task-id="${escAttr(task.id)}" data-processing-flow-scroll data-processing-flow-view="${escAttr(processingFlowViewKey(task))}">
      ${empty ? "" : renderShellFlowPathbar(task)}
      <div class="flow-outline${maxDepth === 0 ? " flow-flat" : ""}" style="--flow-depth:${maxDepth};${shellFlowIndentStyle(maxDepth)};--flow-title-track:${state.flowWidths.title}fr;--flow-note-track:${state.flowWidths.note}fr">
      ${filterBar}
      <ol class="flow-tree">
        ${roots.map((node, idx) => renderShellFlowNode(task, node, 0, branch?.number || String(idx + 1))).join("")}
      </ol>
      ${!empty && shellReviewOnly && !scoped.some(node => node.status === "review") ? '<p class="flow-filter-empty" role="status">没有待确认的节点</p>' : ""}
      ${empty ? `<div class="flow-start">${addButton}
        <p id="flow-start-hint">用层级节点把任务拆成具体步骤，每一步都可以附带判断与证据。</p>
        <div class="flow-start-keys">
          <span><kbd>↵</kbd> 同级节点</span><span><kbd>⇧↵</kbd> 子节点</span>
          <span><kbd>Space</kbd> 切换状态</span><span><kbd>N</kbd> 记录结论</span>
        </div>
      </div>` : ""}
      ${!shellReviewOnly && shellHideCompletedNodes && scoped.length && scoped.every((node) => !shellFlowNodeVisible(node)) ? '<p class="flow-filter-empty" role="status">所有节点均已完成，已隐藏</p>' : ""}
      ${empty ? "" : addButton}
      </div>
    </div>
    </section>`;
  return { toolbar, content };
}

// ------------------------------------------------------------
// Node record window
// ------------------------------------------------------------

function shellNodePath(task, nodeId) {
  const walk = (nodes, trail) => {
    for (const node of nodes || []) {
      const next = [...trail, node];
      if (node.id === nodeId) return next;
      const hit = walk(node.children, next);
      if (hit.length) return hit;
    }
    return [];
  };
  return walk(task.nodes || [], []);
}

function renderShellRecord(note) {
  if (!String(note || "").trim()) return '<p class="record-empty">记录你的判断、验证方法和结果，方便下次继续。</p>';
  return String(note).split(/\n\s*\n/).map((part) => {
    const lines = part.split("\n");
    if (lines.length > 1 && lines[0].length <= 10) {
      const heading = lines.shift();
      return `<h3>${esc(heading)}</h3><p>${esc(lines.join("\n"))}</p>`;
    }
    return `<p>${esc(part)}</p>`;
  }).join("");
}

function renderShellNodeRecord(task, node) {
  const record = nodeNoteDrafts.get(noteDraftKey(task.id, node.id))?.markdown ?? node.note ?? "";
  const updatedAt = node.updatedAt || node.createdAt;
  const status = node.status;
  return `<section class="node-record-window" role="dialog" aria-modal="false" aria-labelledby="node-record-window-title" data-node-id="${escAttr(node.id)}">
    <header class="node-record-window-head" data-record-window-handle>
      <h2 id="node-record-window-title" title="${escAttr(node.title || "未命名节点")}">${esc(node.title || "未命名节点")}</h2>
      <button class="icon-button node-record-window-close" type="button" data-action="close-node-detail" aria-label="关闭节点记录" title="关闭">${briefFieldIcon("x")}</button>
    </header>
    <textarea class="record-editor" id="record-draft" data-shell-node-record="${escAttr(node.id)}" aria-label="处理记录：${escAttr(node.title)}">${esc(record)}</textarea>
    <footer class="node-record-window-foot">
      <div class="node-record-window-meta"><span class="node-record-window-status ${status}"><i aria-hidden="true"></i>${esc(shellNodeStatusLabel(status))}</span><span aria-hidden="true">·</span><time data-record-updated-at datetime="${escAttr(updatedAt || "")}">${esc(shellNodeRecordTime(updatedAt))}</time></div>
      <span data-record-count>${Array.from(record).length} 字</span>
    </footer>
    ${["n", "e", "s", "w", "ne", "nw", "sw"].map(edge => `<span class="node-record-window-resize" data-record-window-resize="${edge}" aria-hidden="true"></span>`).join("")}
    <button class="node-record-window-resize" data-record-window-resize="se" type="button" aria-label="调整浮窗大小" title="拖动调整大小，或使用方向键"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 12l6-6M10 12l2-2"/></svg></button>
  </section>`;
}

function shellNodeRecordTime(value) {
  if (!safeDate(value)) return "";
  return `${isToday(value) ? "今天" : shellDisplayDate(value)} ${shellTimeLabel(value)}`;
}

function shellSyncNodeRecordMeta(editor, updatedAt) {
  const panel = editor.closest(".node-record-window");
  const count = panel?.querySelector("[data-record-count]");
  if (count) count.textContent = `${Array.from(editor.value).length} 字`;
  const time = panel?.querySelector("[data-record-updated-at]");
  if (time && updatedAt) {
    time.dateTime = updatedAt;
    time.textContent = shellNodeRecordTime(updatedAt);
  }
}

// ------------------------------------------------------------
// Post-render flow behaviour
//
// Ported from loop-flow-phase11.js: expand the ancestors of a newly selected
// node before rendering, then restore the Demo's drawer/reading classes,
// keyboard focus and scroll position afterwards.
// ------------------------------------------------------------

let shellFlowFocus = null;
let shellLastFlowTaskId = null;
let shellLastFlowNodeId = null;
let shellRecordCursor = null;
const shellRecordEditors = new Map();
const shellRecordModels = new WeakMap();

// Grid transitions share continuity28's render boundary. Closed trees are
// pruned normally; only a small, outgoing branch lives for the 200ms exit.
const shellFlowClosing = new Set();
const shellBranchAnimations = new Set();
const SHELL_BRANCH_ANIMATION_LIMIT = 160;

function shellCancelBranchMotion() {
  for (const animation of shellBranchAnimations) {
    const branch = animation.effect?.target;
    animation.cancel();
    if (branch?.dataset.expanded === "false") branch.replaceChildren();
  }
  shellBranchAnimations.clear();
  shellFlowClosing.clear();
}

function shellCaptureBranches(animate) {
  const previous = new Map();
  const task = shellActiveTask();
  const sameTask = document.querySelector(".workspace")?.dataset.taskId === task?.id && state.taskPane === "flow";
  const nodes = new Map(sameTask ? shellNodeList(task).map(node => [node.id, node]) : []);
  for (const branch of document.querySelectorAll(".flow-branch")) {
    const id = branch.dataset.branchNode, node = nodes.get(id);
    if (!node) continue;
    const expanded = branch.dataset.expanded === "true";
    if (expanded === !node.collapsed && !branch.getAnimations().length) continue;
    const rows = branch.querySelectorAll(".flow-row").length;
    const fullHeight = branch.firstElementChild?.scrollHeight || 0;
    const fraction = fullHeight ? Math.min(1, branch.getBoundingClientRect().height / fullHeight) : 0;
    previous.set(id, { expanded, rows, fraction });
    if (node.collapsed && branch.contains(document.activeElement)) {
      document.querySelector(`.collapse[data-node-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    }
  }
  shellCancelBranchMotion();
  if (animate) for (const [id, before] of previous) {
    if (nodes.get(id)?.collapsed && before.rows > 0 && before.rows <= SHELL_BRANCH_ANIMATION_LIMIT) shellFlowClosing.add(id);
  }
  return previous;
}

function shellAnimateBranches(previous, animate) {
  shellFlowClosing.clear();
  if (!animate || !previous.size) return;
  for (const branch of document.querySelectorAll(".flow-branch")) {
    const before = previous.get(branch.dataset.branchNode);
    // A draft inside a reopening branch must have stable layout before the
    // first keystroke, including when Chromium inserts text through an IME.
    if (!before || branch.querySelector("[data-shell-node-draft]")) continue;
    const expanded = branch.dataset.expanded === "true";
    const rows = branch.querySelectorAll(".flow-row").length;
    if (Math.max(before.rows, rows) > SHELL_BRANCH_ANIMATION_LIMIT || !rows) continue;
    const animation = branch.animate({ gridTemplateRows: [`${before.fraction}fr`, expanded ? "1fr" : "0fr"] },
      { duration: 200, easing: "cubic-bezier(.215,.61,.355,1)" });
    shellBranchAnimations.add(animation);
    const clean = () => {
      if (!shellBranchAnimations.delete(animation)) return;
      if (branch.dataset.expanded === "false") branch.replaceChildren();
    };
    animation.finished.then(clean, clean);
  }
}

const SHELL_FOCUS_KEYS = ["data-node-id", "data-action", "data-complete-source", "data-bulk-action", "data-field", "data-flow-nav-id", "data-flow-nav-overflow", "data-flow-path-action", "data-activity-compare", "data-activity-event"];
const SHELL_REPOSITORY_FOCUS_KEYS = [...SHELL_FOCUS_KEYS, "data-group-id", "data-task-id", "data-bulk-id", "data-value", "data-tag", "data-setting-button"];

function shellBeforeRender() {
  if (shellFlowTableEdit) shellFlowTableEdit.hadFocus = document.activeElement === shellFlowTableEdit.input;
  const task = shellActiveTask();
  const visibleNodeId = state.selectedNodeId || state.focusNodeTitleId;
  if (state.flowFocusBranchNodeId && (task?.id !== shellLastFlowTaskId || !task
      || !findNode(task.nodes, state.flowFocusBranchNodeId)
      || visibleNodeId && !shellNodePath(task, visibleNodeId).some(node => node.id === state.flowFocusBranchNodeId))) {
    state.flowFocusBranchNodeId = "";
  }
  if (state.focusNodeTitleId) {
    const owner = state.tasks.find(item => findNode(item.nodes, state.focusNodeTitleId));
    const draft = owner && findNode(owner.nodes, state.focusNodeTitleId);
    if (!draft) state.focusNodeTitleId = "";
    else if (owner.id !== task?.id || state.taskPane !== "flow") {
      if (!draft.title.trim() && !draft.children.length) owner.nodes = removeNode(owner.nodes, draft.id);
      else draft.title = draft.title.trim();
      state.focusNodeTitleId = "";
      save();
    }
  }
  if (shellConclusionDraft) {
    const draftNode = task?.id === shellConclusionDraft.taskId && findNode(task.nodes, shellConclusionDraft.nodeId);
    if (!draftNode || state.taskPane !== "flow" || draftNode.id !== state.selectedNodeId || !shellFlowNodeVisible(draftNode)) {
      shellFinishNodeConclusionEdit(true);
    } else {
      shellConclusionDraft.rendering = true;
      const editor = shellConclusionDraft.editor;
      shellConclusionDraft.cursor = editor && document.activeElement === editor
        ? { start: editor.selectionStart, end: editor.selectionEnd, direction: editor.selectionDirection, top: editor.scrollTop } : null;
    }
  }
  if (task && shellHideCompletedNodes && shellNodeList(task).some((node) => node.id === state.selectedNodeId && !shellFlowNodeVisible(node))) {
    flushNodeNoteDrafts?.({ persist: true });
    state.selectedNodeId = "";
    state.nodeDetailFullscreen = false;
  }
  if (shellNodeRenameDraft && (shellNodeRenameDraft.taskId !== task?.id || state.taskPane !== "flow")) {
    shellFinishNodeTitleEdit(true);
  }
  if (shellNodeRenameDraft) shellNodeRenameDraft.rendering = true;
  const changed = task?.id !== shellLastFlowTaskId || state.selectedNodeId !== shellLastFlowNodeId;
  if (task && state.selectedNodeId && (changed || shellLocatingFlowNode)) {
    shellNodePath(task, state.selectedNodeId).slice(0, -1).forEach((node) => { node.collapsed = false; });
  }
  shellFlowFocus = null;
  const active = document.activeElement;
  const mountedRecord = document.querySelector("[data-shell-node-record]");
  if (mountedRecord) {
    const key = `${mountedRecord.closest(".workspace")?.dataset.taskId}:${mountedRecord.dataset.shellNodeRecord}`;
    shellRecordEditors.delete(key);
    shellRecordEditors.set(key, { editor: mountedRecord, node: shellRecordModels.get(mountedRecord) });
    while (shellRecordEditors.size > 24) shellRecordEditors.delete(shellRecordEditors.keys().next().value);
  }
  shellRecordCursor = active?.matches?.("[data-shell-node-record]")
    ? { node: active.dataset.shellNodeRecord, task: active.closest(".workspace")?.dataset.taskId,
      start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection, top: active.scrollTop } : null;
  if (active && document.querySelector("#root")?.contains(active)) {
    const repository = Boolean(active.closest?.(".navigation, .task-list-pane"));
    const keys = repository ? SHELL_REPOSITORY_FOCUS_KEYS : [...SHELL_FOCUS_KEYS, "data-pane", "data-task-id", "data-key"];
    const identity = keys.filter((key) => active.hasAttribute(key))
      .map((key) => `[${key}="${CSS.escape(active.getAttribute(key))}"]`).join("");
    // Repeated actions (group navigation, status tabs, bulk checkboxes) need
    // their object/value identity as well as the shared action name.
    if (identity) shellFlowFocus = `${active.tagName.toLowerCase()}${repository && active.classList.contains("task-select") ? ".task-select" : ""}${!repository && active.classList.contains("node-title") ? ".node-title" : ""}${identity}`;
  }
}

function shellLayoutRecordWindow(position = state.nodeDetailPosition) {
  const panel = document.querySelector(".node-record-window");
  if (!panel?.offsetWidth || !panel.offsetHeight) return;
  const margin = 16;
  const size = state.nodeDetailSize;
  panel.style.width = size ? `${Math.min(size.width, innerWidth - margin * 2)}px` : "";
  panel.style.height = size ? `${Math.min(size.height, innerHeight - margin * 2)}px` : "";
  const workspace = document.querySelector(".workspace")?.getBoundingClientRect();
  const flow = document.querySelector(".flow-pane")?.getBoundingClientRect();
  const toolbar = document.querySelector(".flow-toolbar")?.getBoundingClientRect();
  panel.style.maxHeight = "";
  const fitsAbove = flow && flow.top >= panel.offsetHeight + margin + 12;
  const belowTop = toolbar ? toolbar.bottom + 12 : (flow ? flow.top + 54 : null);
  if (!size && !position && !fitsAbove && belowTop != null) {
    panel.style.maxHeight = `${Math.max(120, innerHeight - belowTop - margin)}px`;
  }
  const left = position?.x ?? (workspace ? workspace.right - panel.offsetWidth - 24 : (innerWidth - panel.offsetWidth) / 2);
  // Prefer the space above the flow when the full float fits there, so the
  // completed filter and node locator remain reachable without moving it.
  const defaultTop = flow
    ? (fitsAbove ? flow.top - panel.offsetHeight - 12 : belowTop)
    : (innerHeight - panel.offsetHeight) / 2;
  const top = position?.y ?? defaultTop;
  const x = Math.max(margin, Math.min(innerWidth - panel.offsetWidth - margin, left));
  const y = Math.max(margin, Math.min(innerHeight - panel.offsetHeight - margin, top));
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
  if (position) state.nodeDetailPosition = { x, y };
}

function shellResizeRecordWindow(rect, edge, dx, dy) {
  const margin = 16;
  const minWidth = Math.min(280, innerWidth - margin * 2);
  const minHeight = Math.min(200, innerHeight - margin * 2);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  let { left, top, right, bottom } = rect;
  if (edge.includes("w")) left = clamp(left + dx, margin, right - minWidth);
  if (edge.includes("e")) right = clamp(right + dx, left + minWidth, innerWidth - margin);
  if (edge.includes("n")) top = clamp(top + dy, margin, bottom - minHeight);
  if (edge.includes("s")) bottom = clamp(bottom + dy, top + minHeight, innerHeight - margin);
  state.nodeDetailSize = { width: right - left, height: bottom - top };
  shellLayoutRecordWindow({ x: left, y: top });
}
window.addEventListener("resize", () => shellLayoutRecordWindow());

function shellAfterRender() {
  shellSyncPaneVisibility();
  window.requestAnimationFrame(shellLayoutTaskMenu);
  const task = shellActiveTask();
  if (shellConclusionDraft) {
    const draft = shellConclusionDraft;
    const fresh = document.querySelector("[data-shell-node-conclusion]");
    if (fresh && draft.editor && fresh !== draft.editor) fresh.replaceWith(draft.editor);
    if (!fresh) shellFinishNodeConclusionEdit(true);
    else {
      if (draft.cursor) {
        draft.editor.focus({ preventScroll: true });
        draft.editor.setSelectionRange(draft.cursor.start, draft.cursor.end, draft.cursor.direction);
        draft.editor.scrollTop = draft.cursor.top;
      }
      draft.rendering = false;
    }
  }
  shellBindFlowConclusionTables();
  shellSyncConclusionLayout();
  const outline = document.querySelector(".flow-outline");
  if (outline !== shellConclusionObserved && typeof ResizeObserver === "function") {
    shellConclusionObserver?.disconnect();
    shellConclusionObserver ||= new ResizeObserver(shellSyncConclusionLayout);
    if (outline) shellConclusionObserver.observe(outline);
    shellConclusionObserved = outline;
  }
  const panel = document.querySelector(".node-record-window");
  shellLayoutRecordWindow();
  if (panel) {
    let fresh = panel.querySelector("[data-shell-node-record]");
    const cached = shellRecordEditors.get(`${task?.id}:${state.selectedNodeId}`);
    const model = task && findNode(task.nodes, state.selectedNodeId);
    if (fresh && shellRecordModels.has(fresh) && shellRecordModels.get(fresh) !== model) {
      // Unchanged markup may retain the whole workspace across an import.
      // Replace this control too, so its old bound journal cannot survive.
      const replacement = fresh.cloneNode(true);
      replacement.value = fresh.value;
      fresh.replaceWith(replacement);
      fresh = replacement;
    }
    const retained = cached?.node === model ? cached.editor : null;
    // A restored/imported model starts a fresh journal, even if IDs/text match.
    // Ordinary redraws and node switches keep the control's edit history.
    if (fresh && retained && fresh !== retained && fresh.value === retained.value) fresh.replaceWith(retained);
    const current = panel.querySelector("[data-shell-node-record]");
    if (current) shellRecordModels.set(current, model);
  }
  if (shellFlowFocus) {
    const target = document.querySelector(`${shellFlowFocus}:not([hidden])`);
    if (target && !target.disabled && !target.closest("[inert]") && target.getClientRects().length) target.focus({ preventScroll: true });
  }
  if (shellRecordCursor && shellRecordCursor.task === task?.id && shellRecordCursor.node === state.selectedNodeId) {
    const editor = panel?.querySelector("[data-shell-node-record]");
    if (editor) {
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(shellRecordCursor.start, shellRecordCursor.end, shellRecordCursor.direction);
      editor.scrollTop = shellRecordCursor.top;
    }
  }
  const changed = task?.id !== shellLastFlowTaskId || state.selectedNodeId !== shellLastFlowNodeId;
  if (!shellLocatingFlowNode && changed && task && state.selectedNodeId && state.taskPane === "flow" && typeof document.querySelector === "function") {
    document.querySelector(`.node-title[data-node-id="${CSS.escape(state.selectedNodeId)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  shellLastFlowTaskId = task?.id || null;
  shellLastFlowNodeId = state.selectedNodeId;
  if (shellNodeRenameDraft) shellNodeRenameDraft.rendering = false;
}

function shellVisibleFlowTitles() {
  return [...document.querySelectorAll(".flow-scroll .node-title")].filter(title =>
    !title.closest("[inert]") && title.getClientRects().length);
}

function shellSelectFlowNode(nodeId) {
  if (state.selectedNodeId && (!shellFlowSelectionOnly || state.selectedNodeId !== nodeId)) {
    flushNodeNoteDrafts({ persist: true });
    exitNodeDetail({ refreshFlowPath: false });
  }
  state.selectedNodeId = nodeId;
  shellFlowSelectionOnly = Boolean(nodeId);
  document.querySelectorAll(".flow-row.selected").forEach(row => {
    row.classList.remove("selected");
    row.querySelector(".node-title")?.setAttribute("aria-pressed", "false");
  });
  const title = document.querySelector(`.flow-scroll .node-title[data-node-id="${CSS.escape(nodeId)}"]`);
  title?.setAttribute("aria-pressed", "true");
  title?.closest(".flow-row")?.classList.add("selected");
  shellFlowNavigationRuntime?.refresh();
  return title;
}

function shellFocusFlowNode(nodeId, { reveal = false } = {}) {
  const title = shellVisibleFlowTitles().find(item => item.dataset.nodeId === nodeId);
  const target = title || document.querySelector(".flow-tools [data-action='add-root-node']");
  target?.focus({ preventScroll: true });
  if (reveal) title?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function shellRenderFlowLocation() {
  shellLocatingFlowNode = true;
  try {
    render();
  } finally {
    shellLocatingFlowNode = false;
  }
}

function shellRevealLocatedFlowNode(nodeId) {
  shellRenderFlowLocation();
  shellFocusFlowNode(nodeId, { reveal: true });
}

function shellAdjacentFlowNode(nodeId, excludedIds, { previousOnly = false } = {}) {
  const rows = [...document.querySelectorAll(".flow-scroll .flow-row")].filter(row =>
    !row.closest("[inert]") && row.getClientRects().length);
  const index = rows.findIndex(row => row.dataset.nodeId === nodeId || row.querySelector("[data-shell-node-draft]")?.dataset.nodeId === nodeId);
  if (index < 0) return "";
  const candidates = [...(previousOnly ? [] : rows.slice(index + 1)), ...rows.slice(0, index).reverse()];
  return candidates.find(row => row.dataset.nodeId && !excludedIds.has(row.dataset.nodeId))?.dataset.nodeId || "";
}

/** Navigation shortcuts belong to the focused node title, outside editors and menus. */
function shellBindFlowKeyboard() {
  if (typeof document.addEventListener !== "function" || window.__loopFlowKeysBound) return;
  window.__loopFlowKeysBound = true;
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const title = event.target.closest?.(".flow-scroll .node-title");
    if (!title || event.defaultPrevented || event.ctrlKey || event.metaKey || shellOverlayIsOpen()
        || state.contextMenu || state.taskMenuOpen || flowNodeDragState?.active) return;
    if (typeof recovery26Busy === "undefined" || recovery26Busy) return;
    const task = shellActiveTask();
    if (!task || title.dataset.taskId !== task.id) return;
    const nodeId = title.dataset.nodeId;
    const key = event.key.toLowerCase();
    const vertical = key === "arrowdown" || key === "arrowup";
    if (event.altKey && !vertical) return;
    const arrow = vertical || key === "arrowleft" || key === "arrowright";
    if (!arrow && (nodeId !== state.selectedNodeId || !["enter", "tab", " ", "e", "f2", "n", "backspace", "delete"].includes(key))) return;
    if (event.altKey && nodeId !== state.selectedNodeId) return;
    if (key === "tab") {
      const { index, parent } = shellNodeSiblings(task, nodeId);
      if (event.shiftKey ? !parent : index <= 0) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat && (!arrow || event.altKey)) return;
    const dispatch = (name, extra) => action({ action: name, taskId: task.id, nodeId, ...extra });
    if (event.altKey || key === "tab") {
      const direction = event.altKey ? (key === "arrowdown" ? "down" : "up") : (event.shiftKey ? "out" : "in");
      void dispatch("move-node", { direction });
    } else if (key === "enter") {
      void dispatch(event.shiftKey ? "add-child-node" : "add-sibling-node");
    } else if (key === " ") {
      const node = findNode(task.nodes, nodeId);
      if (!node) return;
      const status = { todo: "review", review: "done", done: "todo" }[node.status] || "todo";
      const nextId = shellAdjacentFlowNode(nodeId, new Set([nodeId]));
      void dispatch("mark-node-status", { status }).then(() => {
        if (task.id !== state.activeTaskId || (state.selectedNodeId && state.selectedNodeId !== nodeId)
            || shellVisibleFlowTitles().some(item => item.dataset.nodeId === nodeId)) return;
        shellSelectFlowNode(nextId);
        shellFocusFlowNode(nextId);
      });
    } else if (key === "e" || key === "f2") {
      shellStartNodeTitleEdit(title);
    } else if (key === "n") {
      shellStartNodeConclusionEdit(task.id, nodeId);
    } else if (key === "delete" || key === "backspace") {
      void recovery26DeleteFlowNode(task.id, nodeId);
    } else if (vertical) {
      const visible = shellVisibleFlowTitles();
      const index = visible.indexOf(title);
      const next = visible[Math.max(0, Math.min(visible.length - 1, index + (key === "arrowdown" ? 1 : -1)))];
      if (next) {
        shellSelectFlowNode(next.dataset.nodeId);
        shellFocusFlowNode(next.dataset.nodeId, { reveal: true });
      }
    } else {
      const row = title.closest(".flow-row");
      const collapse = row.querySelector("button.collapse");
      const right = key === "arrowright";
      if (collapse?.getAttribute("aria-expanded") === String(!right)) {
        void dispatch("toggle-node-collapse");
        return;
      }
      const path = shellNodePath(task, nodeId);
      const visible = shellVisibleFlowTitles();
      const branch = row.nextElementSibling;
      const next = right
        ? visible.find(item => branch?.contains(item))
        : path.slice(0, -1).reverse().map(node => visible.find(item => item.dataset.nodeId === node.id)).find(Boolean);
      if (next) {
        shellSelectFlowNode(next.dataset.nodeId);
        shellFocusFlowNode(next.dataset.nodeId, { reveal: true });
      }
    }
  }, true);
}

// ------------------------------------------------------------
// Workspace assembly
// ------------------------------------------------------------

function renderShellHistory(task) {
  const filters = [["all", "全部"], ["task", "任务"], ["node", "节点"], ["brief", "简报与结论"]];
  return `<section class="task-activity-pane" data-task-activity="${escAttr(task.id)}" aria-label="处理历史">
    <div class="task-activity-sidebar">
      <div class="segmented" aria-label="事件类型">${filters.map(([kind, label]) => `<button type="button" data-activity-filter="${kind}" class="${kind === "all" ? "active" : ""}" aria-pressed="${kind === "all"}">${label}</button>`).join("")}</div>
      <div data-task-activity-events></div>
      <p data-task-activity-status role="status"></p>
      <button class="button" type="button" data-task-activity-more hidden>加载更早记录</button>
    </div>
    <div class="task-activity-detail" data-activity-detail></div>
  </section>`;
}

function taskActivityCategory(event) {
  return event.legacy || event.changes?.some(item => ["description", "hypothesis", "conclusion"].includes(item.field))
    ? "brief" : event.targetKind;
}

const taskActivityFields = {
  title: "标题", status: "状态", group: "分组", priority: "优先级", deadlineAt: "截止时间",
  placement: "位置", description: "背景", hypothesis: "进展", conclusion: "结论", notes: "笔记",
  note: "记录", body: "正文", tags: "标签", knowledgeNoteIds: "所属笔记", downstreamNodeIds: "关联节点",
};
const taskActivityDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

function taskActivityValue(field, value, targetKind) {
  if (field === "placement") return `${value?.parentId ? value.parentTitle || "未命名父节点" : "顶层"} · 第 ${value?.order || 1} 项`;
  if (field === "group") return value?.id ? value.title || "分组" : "未分组";
  if (field === "status") {
    const id = value?.id || value;
    if (targetKind === "node") return value?.title || nodeStatusText(id);
    return id === "done" ? "已完成" : "进行中";
  }
  if (field === "priority") return { high: "高", medium: "中", low: "低" }[value] || "未设置";
  if (field === "deadlineAt" && Number.isFinite(Date.parse(value))) return taskActivityDate.format(new Date(value));
  if (field === "knowledgeNoteIds" || field === "downstreamNodeIds") return `${value?.length || 0} 项`;
  if (field === "tags" && Array.isArray(value)) return value.map(tag => ({today: "今日", later: "稍后", blocked: "阻塞"})[tag] || tag).join("、") || "空";
  return Array.isArray(value) ? value.join("、") || "空" : typeof value === "string" && value ? value : "空";
}

function taskActivityHeading(event) {
  if (event.legacy) return event.title;
  const { targetKind, changes = [] } = event;
  const targetLabel = { task: "任务", node: "节点", note: "笔记" }[targetKind] || "内容";
  let action = { created: "创建", imported: "导入", deleted: "删除", restored: "恢复", "restored-version": "恢复版本" }[event.kind];
  if (!action) {
    const fields = changes.map(item => item.field);
    if (fields.includes("status")) {
      const status = changes.find(item => item.field === "status");
      const before = status.before?.id || status.before;
      const after = status.after?.id || status.after;
      action = after === "done" ? "完成" : before === "done" ? "重新打开" : "变更状态";
    } else if (fields.includes("placement") || fields.includes("group")) action = "移动";
    else action = fields.length === 1 ? `更新${taskActivityFields[fields[0]] || "内容"}` : "更新";
  }
  return `${action} · ${targetLabel}「${event.title || "未命名"}」`;
}

function taskActivityTarget(event, task) {
  if (event.targetKind === "task") return task;
  if (event.targetKind === "node") return findNode(task.nodes, event.targetId);
  if (event.targetKind === "note") return knowledgeFindDocument(event.targetId);
  return null;
}

function taskActivityCurrentValue(event, task, target, field) {
  if (field === "tags") {
    const tags = normalizeTaskTags(target.tags);
    return ["today", "later", "blocked"].filter(tag => tags[tag]);
  }
  if (field === "group") return { id: task.groupId || "", title: shellGroupTitle(task.groupId) };
  if (field === "status" && event.targetKind === "node") return { id: target.status, title: shellNodeStatusLabel(target.status) };
  if (field === "placement") {
    const trail = shellNumberedNodePath(task, target.id);
    const parent = trail.at(-2)?.node;
    return { parentId: parent?.id || "", parentTitle: parent?.title || "", order: Number(trail.at(-1)?.number.split(".").at(-1)) || 1 };
  }
  if (field === "body") return target.notes || "";
  if (field === "knowledgeNoteIds") return (task.knowledgeNoteIds || []).filter(id => id !== task.id && knowledgeFindDocument(id));
  if (field === "downstreamNodeIds") return target.downstreamNodeIds || [];
  return target[field] ?? "";
}

function sameTaskActivityValue(field, current, historical) {
  if (field === "status" || field === "group") return (current?.id ?? current) === (historical?.id ?? historical);
  if (field === "placement") return current?.parentId === historical?.parentId && current?.order === historical?.order;
  if (field === "deadlineAt" && current && historical) return Date.parse(current) === Date.parse(historical);
  return JSON.stringify(current) === JSON.stringify(historical);
}

function taskActivityRestorable(event, field, value) {
  if (event.targetKind === "task") {
    if (["description", "hypothesis", "conclusion"].includes(field)) return typeof value === "string";
    if (field === "deadlineAt") return typeof value === "string" && (!value || Number.isFinite(Date.parse(value)));
    if (field === "tags") return Array.isArray(value) && value.every(tag => ["today", "later", "blocked"].includes(tag));
  }
  if (event.targetKind !== "node") return false;
  if (["note", "conclusion"].includes(field)) return typeof value === "string";
  const status = value?.id || value;
  return field === "status" && (nodeStatusValues.has(status) || state.nodeStates.some(item => item.id === status));
}

function taskActivityChunkLabel(event, task, field) {
  const label = taskActivityFields[field] || "内容";
  if (event.targetKind === "node") {
    const number = shellNumberedNodePath(task, event.targetId).at(-1)?.number;
    return number ? `节点 ${number} · ${label}` : `节点 · ${label}`;
  }
  if (["description", "hypothesis", "conclusion"].includes(field)) return `简报 · ${label}`;
  return field === "tags" ? "任务标记" : label;
}

function renderTaskActivityDetail(event, task, isCurrent) {
  if (!event) return '<p class="task-activity-empty">选择一条记录查看变更</p>';
  const compareCurrent = state.taskActivityCompareMode === "current";
  const target = taskActivityTarget(event, task);
  const canRestore = Boolean(target && window.personalTaskTrack?.taskHistory?.restore);
  const changes = (event.changes || []).map(change => {
    const { field, before, after } = change;
    const current = target ? taskActivityCurrentValue(event, task, target, field) : undefined;
    const same = current !== undefined && sameTaskActivityValue(field, current, before);
    const restorable = canRestore && taskActivityRestorable(event, field, before);
    return { field, before, after, current, same, restorable };
  });
  const changedCount = changes.filter(change => !change.same).length;
  const restorableCount = changes.filter(change => change.restorable && !change.same).length;
  const time = event.legacy ? event.at : taskActivityDate.format(new Date(event.at));
  const count = changes.length;
  const impact = !changedCount ? "此历史记录涉及的字段与当前版本完全一致。"
    : restorableCount ? `有 ${restorableCount} 项可以恢复。局部恢复只更新所选字段。` : "此记录有历史差异，当前没有可恢复的字段。";
  const restoreButton = (field, side, label, className) => `<button class="${className}" type="button" data-task-activity-restore="${escAttr(event.id)}"
    ${field ? `data-field="${escAttr(field)}"` : ""} data-side="${side}">${label}</button>`;
  const cards = changes.map(({ field, before, after, current, same, restorable }) => {
    const label = taskActivityChunkLabel(event, task, field);
    const version = (name, value, tone) => `<div class="task-activity-version ${tone}">
      <span>${name}</span><pre>${(value === undefined ? "当前对象不存在" : taskActivityValue(field, value, event.targetKind)).split("\n")
        .map(line => `<span data-diff-mark="${tone === "version-before" ? "−" : tone === "version-after" ? "+" : ""}">${esc(line) || " "}</span>`).join("")}</pre>
      ${!compareCurrent && tone === "version-after" && canRestore && event.kind !== "deleted" && taskActivityRestorable(event, field, after)
        && !sameTaskActivityValue(field, current, after) ? restoreButton(field, "after", "恢复变更后版本", "text-button activity-restore-after") : ""}</div>`;
    return `<section class="task-activity-change diff">
      <header class="diff-h"><strong class="chunk-title" title="${escAttr(label)}">${esc(label)}</strong>
        <span class="chunk-direction">${compareCurrent ? "当前内容 → 目标历史版本" : "上一版本 → 此版本"}</span>
        ${same && (compareCurrent || !isCurrent && restorable) ? '<span class="chunk-same">与当前一致</span>'
          : !isCurrent && !same && restorable ? restoreButton(field, "before", "仅恢复此项", "chunk-restore") : ""}
      </header>
      ${compareCurrent && same ? version("目标历史版本", before, "version-same")
        : compareCurrent ? version("当前版本", current, "version-before") + version("变更前的历史版本", before, "version-after")
        : version(event.kind === "deleted" ? "删除前" : "上一版本", before, "version-before")
          + (event.kind === "deleted" ? "" : version("变更后", after, "version-after"))}
    </section>`;
  }).join("");
  return `<header class="hist-head">
      <div><h3>${esc(taskActivityHeading(event))}</h3><time>${esc(time)}</time>${count ? `<small> · ${count} 项变更</small>` : ""}</div>
      ${count ? `<div class="segmented hist-compare" role="group" aria-label="版本对比">
        ${[["prev", "对比上一版"], ["current", "对比当前版"]].map(([key, label]) => `<button type="button" class="${state.taskActivityCompareMode === key ? "active" : ""}" data-activity-compare="${key}" aria-pressed="${state.taskActivityCompareMode === key}">${label}</button>`).join("")}
      </div>` : ""}
    </header>
    ${count && compareCurrent && !isCurrent ? `<p class="hist-impact" role="status">${esc(impact)}</p>` : ""}
    ${count ? `<div class="diff-stack">${cards}</div>` : `<p class="task-activity-empty">${event.legacy ? "此记录只有编辑摘要" : "此事件没有字段变更"}</p>`}
    ${!isCurrent && restorableCount ? `<footer class="hist-acts">
      ${restoreButton("", "before", "恢复此记录全部变更", "button primary")}
      <small>恢复前自动保留当前快照，可随时撤销</small>
    </footer>` : isCurrent ? '<footer class="hist-acts"><small>当前最新版本</small></footer>' : ""}`;
}

let shellTaskActivityUndo = null;
let shellActivityRestoring = false;

async function shellRestoreTaskActivity(request) {
  const bridge = window.personalTaskTrack?.taskHistory;
  if (!bridge?.restore || shellActivityRestoring || taskShareCommitBusy || dataTransferInProgress || dataProtectionMessage) return null;
  shellActivityRestoring = true;
  try {
    captureMountedMilkdownDrafts();
    flushNodeNoteDrafts({ persist: false });
    save();
    if (!(await flushSave()) || taskShareCommitBusy || dataTransferInProgress || dataProtectionMessage) {
      showWorkspaceError("请先成功保存当前修改，再恢复历史版本。");
      return null;
    }
    taskShareCommitBusy = true;
    try {
      const receipt = await bridge.restore({ ...request, revision: taskShareRevision });
      taskShareRevision = receipt.revision;
      const task = state.tasks.find(item => item.id === request.taskId);
      const target = receipt.targetKind === "node" ? findNode(task?.nodes || [], receipt.targetId) : task;
      if (target && receipt.fields?.length) {
        Object.assign(target, receipt.patch);
        task.updatedAt = receipt.updatedAt;
      }
      return receipt;
    } finally {
      taskShareCommitBusy = false;
    }
  } catch (error) {
    console.error("恢复任务历史版本失败", error);
    showWorkspaceError(request.undo ? "无法撤销恢复。请检查这些字段是否已有新修改。" : "未能恢复历史版本，请检查存储后重试。");
    return null;
  } finally {
    shellActivityRestoring = false;
  }
}

async function shellUndoTaskActivity() {
  const request = shellTaskActivityUndo;
  if (!request) return;
  const receipt = await shellRestoreTaskActivity({ ...request, side: "before", undo: true });
  if (!receipt) return;
  showWorkspaceFeedback("已撤销历史恢复");
  render();
  document.querySelector(`[data-task-activity="${CSS.escape(request.taskId)}"]`)?.reloadTaskActivity?.(receipt.restoredEventId);
}

function bindTaskActivityPane() {
  const pane = document.querySelector("[data-task-activity]");
  const bridge = window.personalTaskTrack?.taskHistory;
  if (!pane) return;
  if (pane.dataset.historyBound) {
    pane.refreshTaskActivity?.();
    return;
  }
  const taskId = pane.dataset.taskActivity;
  const events = pane.querySelector("[data-task-activity-events]");
  const status = pane.querySelector("[data-task-activity-status]");
  const more = pane.querySelector("[data-task-activity-more]");
  if (!events || !status || !more) return;
  pane.dataset.historyBound = "true";
  pane.taskActivityRecord = state.tasks.find(item => item.id === taskId);
  let cursor = null;
  let loading = false;
  let restoring = false;
  let filter = "all";
  let selectedId = "";
  let selected;
  let detailRequest = 0;
  let detailState = "";
  let detailMarkup = "";
  let loaded = [];
  let rows = new Map();
  let days = new Map();
  const labels = new WeakMap();
  const detail = pane.querySelector("[data-activity-detail]");
  const task = () => state.tasks.find(item => item.id === taskId);
  const legacy = () => (task()?.history || []).map(([at, title], i) => ({ id: `summary-${i}`, at, title, legacy: true }));

  function drawDetail(record = task()) {
    if (!record || restoring) return;
    const markup = detailState === "loading" ? '<p role="status">正在读取变更…</p>'
      : detailState === "failed" ? '<p role="status">未能读取变更</p><button class="button" type="button" data-activity-retry>重试</button>'
      : renderTaskActivityDetail(selected, record, loaded[0]?.id === selected?.id);
    if (markup === detailMarkup) return;
    detailMarkup = markup;
    const compare = detail.contains(document.activeElement) && document.activeElement.dataset.activityCompare;
    detail.innerHTML = markup;
    if (compare) detail.querySelector(`[data-activity-compare="${compare}"]`)?.focus({ preventScroll: true });
  }

  async function select(summary, refresh = false) {
    const id = summary?.id || "";
    if (id === selectedId && !refresh) return;
    rows.get(selectedId)?.setAttribute("aria-pressed", "false");
    selectedId = id;
    rows.get(id)?.setAttribute("aria-pressed", "true");
    const request = ++detailRequest;
    selected = summary?.legacy ? summary : undefined;
    detailState = id && !summary.legacy ? "loading" : "";
    drawDetail();
    if (!detailState) return;
    try {
      const record = await bridge.event(taskId, id);
      if (!pane.isConnected || request !== detailRequest) return;
      if (!record || record.id !== id) throw new Error("历史记录已无法读取");
      selected = record;
      detailState = "";
    } catch (error) {
      if (!pane.isConnected || request !== detailRequest) return;
      console.error("读取任务历史详情失败", error);
      detailState = "failed";
    }
    drawDetail();
  }

  function buildRow(event, label, current) {
    const row = document.createElement("button");
    row.className = "task-activity-event";
    row.type = "button";
    row.dataset.activityEvent = event.id;
    row.dataset.kind = taskActivityCategory(event);
    row.setAttribute("aria-pressed", String(event.id === selectedId));
    row.innerHTML = `<span>${esc(taskActivityHeading(event))}</span><span class="task-activity-event-meta"><time>${esc(label)}</time></span>`;
    updateCurrentRow(row, current);
    return row;
  }

  function updateCurrentRow(row, current) {
    if (row.classList.contains("is-current") === current) return;
    row.classList.toggle("is-current", current);
    const meta = row.lastElementChild;
    if (current) {
      const badge = document.createElement("small");
      badge.className = "cur-badge";
      badge.textContent = "当前";
      meta.prepend(badge);
    } else meta.querySelector(".cur-badge")?.remove();
  }

  function drawList({ refresh = false, preferredId = selectedId } = {}) {
    const nextRows = new Map();
    const nextDays = new Map();
    const ordered = [];
    let previousDay;
    let first;
    let requested;
    for (const event of [...loaded, ...legacy()]) {
      if (filter !== "all" && taskActivityCategory(event) !== filter) continue;
      first ??= event;
      if (event.id === preferredId) requested = event;
      let label = labels.get(event);
      if (!label) {
        const date = event.legacy ? null : safeDate(event.at);
        label = { day: date ? shellDisplayDate(date).replaceAll(" ", "") : "简报编辑摘要",
          time: date ? shellTimeLabel(date) : event.at };
        labels.set(event, label);
      }
      const { day, time } = label;
      if (day !== previousDay) {
        const key = event.id;
        const heading = days.get(key) || document.createElement("h4");
        heading.className = "task-activity-day";
        if (heading.textContent !== day) heading.textContent = day;
        nextDays.set(key, heading);
        ordered.push(heading);
        previousDay = day;
      }
      const current = event === loaded[0];
      const row = rows.get(event.id) || buildRow(event, time, current);
      if (refresh && rows.has(event.id)) {
        row.dataset.kind = taskActivityCategory(event);
        row.firstElementChild.textContent = taskActivityHeading(event);
        row.querySelector("time").textContent = time;
      }
      updateCurrentRow(row, current);
      nextRows.set(event.id, row);
      ordered.push(row);
    }
    for (const [id, row] of rows) if (!nextRows.has(id)) row.remove();
    for (const [id, heading] of days) if (!nextDays.has(id)) heading.remove();
    const focused = events.contains(document.activeElement) ? document.activeElement : null;
    let previous = null;
    for (const node of ordered) {
      const next = previous ? previous.nextSibling : events.firstChild;
      if (node !== next) events.insertBefore(node, next);
      previous = node;
    }
    rows = nextRows;
    days = nextDays;
    if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    void select(requested ?? first, refresh);
    if (!detailMarkup) drawDetail();
  }

  let resetAfterLoad;
  let failedLoad;
  async function load(reset = false, preferredId) {
    if (loading || restoring || !bridge?.read) {
      if (loading && reset) resetAfterLoad = { preferredId };
      return;
    }
    loading = true;
    more.disabled = true;
    status.textContent = "正在读取历史…";
    try {
      const saved = !reset || await flushSave();
      if (!pane.isConnected) return;
      const result = await bridge.read(taskId, reset ? null : cursor);
      if (!pane.isConnected) return;
      const list = Array.isArray(result?.events) ? result.events : [];
      loaded = reset ? list : [...loaded, ...list];
      drawList({ refresh: reset, preferredId });
      cursor = result?.beforeId || null;
      status.textContent = !saved && !dataProtectionMessage ? "显示已保存的记录，当前修改尚未写入" : "";
      more.hidden = !cursor;
      more.textContent = "加载更早记录";
      failedLoad = null;
    } catch (error) {
      if (!pane.isConnected) return;
      console.error("读取任务历史失败", error);
      failedLoad = { reset, preferredId };
      status.textContent = "未能读取历史记录";
      more.textContent = "重试";
      more.hidden = false;
    } finally {
      loading = false;
      more.disabled = false;
      if (resetAfterLoad && pane.isConnected) {
        const { preferredId } = resetAfterLoad;
        resetAfterLoad = null;
        void load(true, preferredId);
      }
    }
  }

  const pickRow = row => {
    const id = row.dataset.activityEvent;
    if (id !== selectedId) void select(loaded.find(event => event.id === id) ?? legacy().find(event => event.id === id));
    row.focus({ preventScroll: true });
  };
  events.addEventListener("keydown", event => {
    const row = event.target.closest("[data-activity-event]");
    if (!row || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const buttons = [...rows.values()];
    const index = buttons.indexOf(row);
    const next = event.key === "ArrowDown" ? buttons[index + 1] : event.key === "ArrowUp" ? buttons[index - 1]
      : event.key === "Home" ? buttons[0] : event.key === "End" ? buttons.at(-1) : null;
    if (!next) return;
    event.preventDefault();
    pickRow(next);
    next.scrollIntoView({ block: "nearest" });
  });
  more.addEventListener("click", () => void load(failedLoad?.reset ?? !cursor, failedLoad?.preferredId));
  pane.addEventListener("click", async (event) => {
    const filterButton = event.target.closest("[data-activity-filter]");
    if (filterButton) {
      filter = filterButton.dataset.activityFilter;
      pane.querySelectorAll("[data-activity-filter]").forEach(button => {
        const active = button === filterButton;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      drawList();
      return;
    }
    const row = event.target.closest("[data-activity-event]");
    if (row) {
      pickRow(row);
      return;
    }
    if (event.target.closest("[data-activity-retry]")) {
      void select(loaded.find(item => item.id === selectedId), true);
      return;
    }
    const compare = event.target.closest("[data-activity-compare]");
    if (compare) {
      state.taskActivityCompareMode = compare.dataset.activityCompare;
      drawDetail();
      return;
    }
    const button = event.target.closest("[data-task-activity-restore]");
    if (!button || loading || restoring || shellActivityRestoring || taskShareCommitBusy || dataTransferInProgress || dataProtectionMessage) return;
    const { taskActivityRestore: eventId, field, side } = button.dataset;
    const record = task();
    const label = field ? taskActivityChunkLabel(selected, record, field) : "";
    restoring = true;
    button.disabled = true;
    let receipt;
    try {
      if (!field && !(await confirmDestructiveAction("恢复此记录中可恢复的全部变更？当前内容会作为新记录保留。", "restore-task-history"))) return;
      if (pane.isConnected) receipt = await shellRestoreTaskActivity({ taskId, eventId, field, side });
    } finally {
      restoring = false;
      button.disabled = false;
      drawDetail();
    }
    if (!receipt?.restoredEventId) return;
    const message = field ? `已局部恢复「${label}」（其余内容保持不变）` : `已恢复 ${receipt.fields.length} 项变更`;
    showWorkspaceFeedback(message, '<button type="button" data-action="undo-task-activity">撤销</button>',
      { source: "task-activity-restore", onDismiss: () => { shellTaskActivityUndo = null; } });
    shellTaskActivityUndo = { taskId, eventId: receipt.restoredEventId };
    render();
    document.querySelector(`[data-task-activity="${CSS.escape(taskId)}"]`)?.reloadTaskActivity?.(receipt.restoredEventId);
  });
  pane.refreshTaskActivity = () => drawDetail();
  pane.reloadTaskActivity = eventId => void load(true, eventId);
  drawList();
  void load(true);
}

document.addEventListener?.("loop-work-navigation:rendered", bindTaskActivityPane);

function renderShellTaskActions(task) {
  return `<div class="task-heading-actions" role="group" aria-label="任务操作区" data-task-id="${escAttr(task.id)}">
    <button class="button task-share-action" type="button" data-action="share-task" data-task-id="${escAttr(task.id)}" aria-label="分享／导出任务" title="分享／导出任务">${shellIcon("share")}<span>分享</span></button>
    <button class="icon-button task-menu-action" type="button" data-action="open-task-menu" aria-label="任务操作" title="任务操作" aria-haspopup="menu" aria-expanded="${state.taskMenuOpen === true}">${shellIcon("moreHorizontal")}</button>
  </div>`;
}

const shellTaskInfoCollapsed = new Set();
const shellTaskInfoChoices = new Set();

function shellFitTaskInfoToFlow() {
  const card = document.querySelector("[data-task-info]");
  const toolbar = document.querySelector(".flow-toolbar");
  if (!card || !toolbar || shellTaskInfoChoices.has(card.dataset.taskInfo) || shellTaskInfoCollapsed.has(card.dataset.taskInfo)) return;
  // An automatically opened card must not cover the processing controls.
  // An explicitly opened card remains under the user's control.
  if (card.getBoundingClientRect().bottom > toolbar.getBoundingClientRect().top - 8) {
    shellSetTaskInfoCollapsed(card.dataset.taskInfo, true);
  }
}

function renderShellTaskInfoIcon() {
  return '<svg class="task-info-symbol" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 10.5v6"/><circle cx="12" cy="7.2" r=".9" fill="currentColor" stroke="none"/></svg>';
}

function renderShellTaskInfo(task) {
  const collapsed = shellTaskInfoCollapsed.has(task.id);
  const tags = normalizeTaskTags(task.tags);
  const deadline = shellDeadlineProperty(task);
  const groupTitle = state.taskGroups.find(group => group.id === task.groupId)?.title || '';
  const recurrence = normalizeTaskRecurrence(task.recurrence);
  const row = (label, icon, value, action, { className = "", attributes = "", title = "" } = {}) => `
    <button class="task-info-row ${className}" type="button" data-action="${action}" data-task-id="${escAttr(task.id)}" title="${escAttr(title || (value ? `${label}：${value}` : `设置${label}`))}" ${attributes}>
      <span class="task-info-label">${shellIcon(icon)}<span>${label}</span></span>
      <span class="task-info-value">${esc(value)}</span>${shellIcon("down", "task-info-chevron")}
    </button>`;
  return `<aside class="task-info-card" aria-label="任务详情" data-task-info="${escAttr(task.id)}">
    <header class="task-info-head"><span>任务详情</span><button class="icon-button" type="button" data-action="toggle-task-info" data-task-id="${escAttr(task.id)}" aria-expanded="${!collapsed}" aria-controls="task-info-body" aria-label="${collapsed ? "展开任务详情" : "收起任务详情"}" title="${collapsed ? "展开任务详情" : "收起任务详情"}">${collapsed ? renderShellTaskInfoIcon() : shellIcon("close")}</button></header>
    <div class="task-info-body" id="task-info-body" ${collapsed ? "hidden" : ""}>
      <div class="task-info-section" role="group" aria-label="任务属性">
        ${row('分组', 'folder', groupTitle, 'toggle-task-group-select', { className: 'task-info-group', attributes: `aria-haspopup="dialog" aria-label="${groupTitle ? `修改任务分组：${escAttr(groupTitle)}` : '设置任务分组'}"` })}
        ${row('优先级', 'flag', SHELL_PRIORITY_LABELS[normalizePriority(task.priority)], 'toggle-task-priority-menu', { attributes: 'aria-haspopup="menu" aria-label="修改任务优先级"' })}
      </div>
      <div class="task-info-section" role="group" aria-label="时间安排">
        ${row('截止时间', 'calendar', task.deadlineAt ? deadline.text : '', 'toggle-deadline-picker', { className: deadline.classes, attributes: 'aria-haspopup="dialog"', title: deadline.title })}
        ${row('循环', 'repeat', recurrence.frequency === 'none' ? '' : shellRecurrenceLabel(recurrence), 'open-task-recurrence', { attributes: 'aria-haspopup="dialog"' })}
      </div>
      <div class="task-info-section">
        <button class="task-info-row task-info-today" type="button" data-action="toggle-task-tag" data-tag="today" data-task-id="${escAttr(task.id)}" aria-pressed="${tags.today}" aria-label="${tags.today ? '取消手动加入今日' : '手动加入今日'}" title="只调整手动加入，不影响截止与循环安排">
          <span class="task-info-label">${shellIcon('home')}<span>今日</span></span><span class="task-info-value">${tags.today ? '已手动加入' : ''}</span>${shellIcon(tags.today ? 'check' : 'plus', 'task-info-chevron')}
        </button>
      </div>
    </div>
  </aside>`;
}

function shellSetTaskInfoCollapsed(taskId, collapsed) {
  if (collapsed) shellTaskInfoCollapsed.add(taskId);
  else shellTaskInfoCollapsed.delete(taskId);
  const card = document.querySelector("[data-task-info]");
  if (card?.dataset.taskInfo !== taskId) return;
  card.closest(".task-work-area")?.classList.toggle("task-info-collapsed", collapsed);
  card.querySelector(".task-info-body").hidden = collapsed;
  const button = card.querySelector('[data-action="toggle-task-info"]');
  const label = collapsed ? "展开任务详情" : "收起任务详情";
  button.setAttribute("aria-expanded", String(!collapsed));
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = collapsed ? renderShellTaskInfoIcon() : shellIcon("close");
  if (!collapsed) brief21ResizeAll?.();
}

function renderTaskPropertyDock(task) {
  const { today, blocked, later } = normalizeTaskTags(task.tags);
  const priority = normalizePriority(task.priority);
  const priorityLabel = SHELL_PRIORITY_LABELS[priority].replace("优先", "");
  const deadline = safeDate(task.deadlineAt);
  const due = deadline ? `${deadline.getMonth() + 1}/${deadline.getDate()} ${shellTimeLabel(deadline)}` : "";
  const overdue = deadline && !shellTaskDone(task) && deadline < loopNow();
  const cycle = recurrenceCompactLabel(task.recurrence);
  const schedule = [due && `截止 ${due}`, cycle && `循环 ${recurrenceSummaryLabel(task.recurrence)}`].filter(Boolean).join(" · ");
  const marks = [blocked && "卡住", later && "稍后"].filter(Boolean).join(" · ");
  const slot = (key, icon, value, tone, title) => {
    const action = key === "today" ? "toggle-dock-today" : `open-dock-${key}`;
    const expanded = typeof shellOverlay === "function" && shellOverlay()?.querySelector(".prop-pop")?.dataset.mode === key;
    return `<button class="pd ${value ? "set" : ""} ${tone}" type="button" data-action="${action}" data-slot="${key}"
      aria-label="${escAttr(title)}" title="${escAttr(title)}" ${key === "today" ? `aria-pressed="${today}"` : `aria-haspopup="dialog" aria-expanded="${Boolean(expanded)}"`}>
      ${shellIcon(icon)}${value ? `<span class="pv">${value}</span>` : ""}
    </button>`;
  };
  return `<div class="pdock" role="group" aria-label="任务属性">
    ${slot("schedule", !deadline && cycle ? "repeat" : "clock", due ? `<span class="mono">${esc(due)}</span>${cycle ? shellIcon("repeat", "pd-repeat") : ""}` : esc(cycle), overdue ? "over" : "", schedule || "设置截止与循环")}
    ${slot("priority", "flag", priorityLabel, priority === "high" ? "high" : "", `优先级：${priorityLabel}`)}
    ${slot("today", "sun", today ? "今日" : "", today ? "today" : "", today ? "已在今日，点击移出" : "加入今日")}
    ${slot("marks", "pause", esc(marks), blocked ? "stuck" : "", marks ? `标记：${marks}` : "标记卡住 / 稍后")}
  </div>`;
}

function renderShellWorkspaceHead(task) {
  const done = shellTaskDone(task);
  const exampleBanner = task.isExample === true && !state.uiPreferences.dismissedExampleBanners?.includes(task.id)
    ? `<div class="ex-banner">
      <span class="ex-tag">示例任务</span>
      <span class="ex-msg">用于熟悉处理流、简报与知识笔记的完整排障案例，可自由编辑或删除。</span>
      ${state.taskPane !== "notes" && !task.knowledgeNote?.isDeleted ? `<button class="ex-link" type="button" data-action="open-example-guide">查看排查路线 ${shellIcon("arrow")}</button>` : ""}
      <button class="icon-button ex-x" type="button" data-action="dismiss-example-banner" aria-label="隐藏提示" title="隐藏提示">${shellIcon("close")}</button>
    </div>` : "";
  return `<header class="ws-task-head work-head">
    ${exampleBanner}
    <div class="ws-title-row">
      <button class="ws-complete-check ${done ? "done" : ""}" type="button" data-action="toggle-task-done" data-task-id="${escAttr(task.id)}" aria-label="${done ? "恢复任务" : "完成任务"}" aria-pressed="${done}" ${taskCompletionAttributes(task, "detail")}>${done ? shellIcon("check") : ""}</button>
      ${renderShellTaskTitle(task)}
    </div>
    ${renderShellBrief(task, { dock: true })}
  </header>`;
}

function renderShellQuickWorkspace(task) {
  const taskId = escAttr(task.id);
  const stamp = safeDate(task.createdAt);
  const text = shellQuickText(task);
  const disabled = text.trim() ? "" : "disabled";
  return `<section class="note-ws" aria-label="速记编辑">
    <header class="note-ws-head">
      <span class="note-ws-tag">${shellIcon("bolt")}速记${stamp ? ` · ${shellTimeLabel(stamp)}` : ""}</span>
      <button class="button" type="button" data-action="quick-merge" data-task-id="${taskId}" ${disabled}>${shellIcon("folderOutline")}归入已有任务…</button>
      <button class="button primary" type="button" data-action="quick-convert" data-task-id="${taskId}" ${disabled}>${shellIcon("plus")}升级为任务</button>
      <button class="button ghost danger" type="button" data-action="quick-delete" data-task-id="${taskId}">删除</button>
    </header>
    <div class="note-ws-field"><textarea id="quickBody" data-task-id="${taskId}" aria-label="速记内容" placeholder="随手记录，稍后整理">${esc(text)}</textarea></div>
  </section>
  ${renderStatusbar(`<span class="mono" data-quick-word-count>${text.length} 字</span><span>可升级为新任务，或归入已有任务</span>`)}`;
}

function shellBindQuickWorkspace() {
  const input = document.querySelector("#quickBody");
  if (!input || !bindRenderElement(input, "quick-workspace")) return;
  let composing = false;
  const update = () => {
    const task = state.tasks.find((item) => item.id === input.dataset.taskId && shellTaskIsNote(item));
    if (!task || shellQuickText(task) === input.value) return;
    if (!task.notes) task.description = "";
    task.notes = input.value;
    task.title = task.notes.trim().split(/\r?\n/, 1)[0].slice(0, 160);
    task.knowledgeNote.title = task.title;
    task.updatedAt = now();
    document.querySelector("[data-quick-word-count]").textContent = `${task.notes.length} 字`;
    const row = document.querySelector(`.qrow[data-task-id="${CSS.escape(task.id)}"]`);
    const rowTitle = row?.querySelector(".task-item-title");
    if (rowTitle) rowTitle.textContent = task.notes || "未命名速记";
    for (const button of document.querySelectorAll(`:is([data-action="quick-merge"], [data-action="quick-convert"])[data-task-id="${CSS.escape(task.id)}"]`)) {
      button.disabled = !task.notes.trim();
    }
    save();
  };
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; update(); });
  input.addEventListener("input", (event) => {
    if (!composing && !event.isComposing) update();
  });
}

function renderShellWorkspace(task, visibleTaskCount) {
  if (!task) return renderShellEmptyWorkspace(visibleTaskCount);
  if (shellTaskIsNote(task)) return renderShellQuickWorkspace(task);
  const pane = state.taskPane === "notes" ? "notes" : state.taskPane === "history" ? "history" : "flow";
  const flow = pane === "flow" ? renderShellFlow(task) : null;
  return `<section class="task-work-area ${shellTaskInfoCollapsed.has(task.id) ? "task-info-collapsed" : ""}">
      <div class="task-work-main">
        ${renderShellWorkspaceHead(task)}
        ${renderShellTabs(task, flow?.toolbar)}
        <div class="tab-content">
          ${flow ? flow.content : pane === "notes" ? renderShellNotes(task) : renderShellHistory(task)}
        </div>
      </div>
      ${renderShellTaskInfo(task)}
    </section>
    ${renderShellWorkspaceFooter(flow && !task.nodes.length ? "" : pane)}`;
}

function renderShellFlowShortcuts() {
  if (shellConclusionDraft?.taskId === state.activeTaskId) {
    return '<span><kbd>↵</kbd> 保存</span><span><kbd>⇧↵</kbd> 换行</span><span><kbd>Esc</kbd> 取消</span><span class="sb-md-tag">支持 Markdown</span>';
  }
  return `<span><kbd>↵</kbd> 同级</span><span><kbd>⇧↵</kbd> 下级</span><span><kbd>Space</kbd> 状态</span><span><kbd>N</kbd> 结论</span><span><kbd>${desktopPlatform === "darwin" ? "⌥↑↓" : "Alt ↑↓"}</kbd> 移动</span>`;
}

function shellSyncFlowShortcuts() {
  const shortcuts = document.querySelector("[data-flow-shortcuts]");
  if (shortcuts) shortcuts.innerHTML = renderShellFlowShortcuts();
}

function renderShellWorkspaceFooter(pane = "") {
  const keys = pane === "flow" ? renderShellFlowShortcuts()
    : pane === "history" ? "<span>恢复会保留当前版本</span>"
    : pane === "empty" ? `<span><kbd>${desktopPlatform === "darwin" ? "⌘N" : "Ctrl+N"}</kbd> 新建</span><span><kbd>${desktopPlatform === "darwin" ? "⌘K" : "Ctrl+K"}</kbd> 命令面板</span>`
    : "";
  return renderStatusbar(keys, { flowShortcuts: pane === "flow", knowledge: pane === "notes" });
}

function renderShellEmptyPrompt(icon, kicker, title, description, actions = "", extra = "") {
  return `<div class="workspace-empty-prompt">
    <div class="workspace-empty-head">
      <span class="workspace-empty-icon">${shellIcon(icon)}</span>
      <span class="workspace-empty-kicker">${kicker}</span>
    </div>
    <h2>${esc(title)}</h2>
    <p class="workspace-empty-description">${esc(description)}</p>
    ${actions ? `<div class="workspace-empty-actions">${actions}</div>` : ""}
    ${extra}
  </div>`;
}

function renderShellFirstTaskHints() {
  const modifier = desktopPlatform === "darwin" ? "⌘" : "Ctrl+";
  const preview = window.personalTaskTrack?.taskShare?.importDefaultExample
    ? `<button class="workspace-empty-preview" type="button" data-action="import-default-example">
      <span class="example-preview-path" aria-hidden="true">1 → 2.3</span>
      <span class="example-preview-copy">
        <strong>示例：排查搜索结果为什么跳回旧查询</strong>
        <small>前端异步排障 · <span>20 节点 · 4 篇笔记</span> · 可随时删除</small>
      </span>
      <span class="example-preview-action">载入示例 ${shellIcon("arrow")}</span>
    </button>` : "";
  return preview + `<div class="workspace-empty-hints">
    <span><kbd>${modifier}N</kbd> 新建任务</span>
    <span><kbd>${modifier}K</kbd> 全局搜索与命令</span>
  </div>`;
}

function renderShellEmptyWorkspace(visibleTaskCount) {
  const filtered = shellActiveFilterLabels().length || state.taskDateFilter;
  const today = shellRoute() === "today";
  const firstTask = !state.tasks.length;
  const noun = state.captureSourceFilter === "quick" ? "速记" : "任务";
  const create = `<button class="button primary" type="button" data-action="add-task">${shellIcon("plus")}新建${today ? "今日任务" : "任务"}</button>`;
  const allTasks = label => `<button class="text-button" type="button" data-action="select-nav-group" data-group-id="${ALL_TASKS_GROUP_ID}" data-task-scope="all">${label}${shellIcon("arrow")}</button>`;
  let prompt;
  if (visibleTaskCount) {
    prompt = renderShellEmptyPrompt("tasks", "WORKSPACE", `选择一项${noun}开始`, `在左侧列表中点击任意${noun}，继续推进处理流或查阅知识笔记。`);
  } else if (filtered) {
    prompt = renderShellEmptyPrompt("filter", "FILTERED", `没有匹配的${noun}`, "当前搜索词或筛选条件下没有结果，清除条件后可查看全部记录。",
      '<button class="button primary" type="button" data-action="clear-list-filters">清除筛选</button>');
  } else if (today && state.todayFilter === "done") {
    prompt = renderShellEmptyPrompt("check", "TODAY", "今天暂无完成任务", "查看今日待办，继续处理任务。",
      '<button class="button" type="button" data-action="show-today-active">查看待办</button>');
  } else if (today) {
    const completed = shellCompletedToday().length;
    prompt = completed
      ? renderShellEmptyPrompt("check", "TODAY", "今日任务已完成", `今天已完成 ${completed} 项任务。`,
        '<button class="button" type="button" data-action="show-today-completed">查看完成任务</button>')
      : firstTask
        ? renderShellEmptyPrompt("sun", "TODAY", "今天暂无待办", "新建一项今日任务开始推进，或先载入经典示例熟悉处理流与笔记。", create, renderShellFirstTaskHints())
        : renderShellEmptyPrompt("sun", "TODAY", "今天暂无待办", "从任务列表将正在推进的项加入今日，或直接新建一项今日安排。", create + allTasks("前往任务列表"));
  } else if (firstTask) {
    const recover = state.recentlyDeleted.length
      ? '<button class="text-button" type="button" data-recovery26="open">从最近删除恢复</button>' : "";
    prompt = renderShellEmptyPrompt("loop", "LOOP · 本地思考本", "从第一项任务开始",
      "把复杂问题拆成处理流节点，在同一处沉淀判断、证据与知识笔记。", create + recover, renderShellFirstTaskHints());
  } else if (state.activeGroupId !== ALL_TASKS_GROUP_ID && !tasksInActiveGroup().length) {
    prompt = renderShellEmptyPrompt("folder", "GROUP", `「${shellGroupTitle(state.activeGroupId)}」还没有任务`,
      "可以直接在此分组新建任务，或返回全部任务将已有条目移入。", create + allTasks("查看全部任务"));
  } else if (state.taskFilter === "done") {
    prompt = renderShellEmptyPrompt("check", "WORKSPACE", "暂无已完成任务", "完成任务并补齐结论后，可以在回顾中查看。",
      '<button class="button" type="button" data-setting-button="task-filter" data-value="active">查看进行中</button>');
  } else {
    prompt = renderShellEmptyPrompt("tasks", "WORKSPACE", "开始一项新任务", "新建任务后，可以拆分步骤、记录进展。", create);
  }
  return `<div class="workspace-empty">${prompt}</div>${renderShellWorkspaceFooter("empty")}`;
}

// The knowledge pane still runs on the project's own renderer: the Demo's
// knowledge stylesheet is already loaded, so the visual port lands in the next
// stage without taking the Milkdown editor, file binding, conflict and
// recovery flows offline in the meantime.
function renderShellNotes(task) {
  return renderTaskKnowledge(task);
}

function renderShellTaskMenu(task) {
  const tags = normalizeTaskTags(task.tags);
  return `<div class="popover" data-task-menu role="menu" aria-label="任务操作">
    <button type="button" role="menuitem" data-action="toggle-task-tag" data-tag="today" data-task-id="${escAttr(task.id)}">${shellIcon("home")}${tags.today ? "移出今日" : "加入今日"}</button>
    <button type="button" role="menuitem" data-action="toggle-task-group-select" data-task-id="${escAttr(task.id)}">${shellIcon("folder")}移动至分组</button>
    ${["blocked", "later"].map((tag) => `<button type="button" data-action="toggle-task-tag" data-tag="${tag}" data-task-id="${escAttr(task.id)}" role="menuitemcheckbox" aria-checked="${Boolean(tags[tag])}">${shellIcon(tag)}${tags[tag] ? "取消" : "标记"}${SHELL_TASK_TAG_LABELS[tag]}</button>`).join("")}
    <div class="popover-separator"></div>
    <button type="button" role="menuitem" data-action="share-task" data-task-id="${escAttr(task.id)}">${shellIcon("note")}分享／导出任务…</button>
    <button type="button" role="menuitem" data-action="copy-task-summary">${shellIcon("note")}复制任务摘要</button>
    <button class="danger-action" type="button" role="menuitem" data-action="delete-task" data-task-id="${escAttr(task.id)}">${shellIcon("close")}删除任务…</button>
  </div>`;
}
