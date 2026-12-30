// User-initiated edits use the same guarded save and rollback path as recovery.
// Record only changed fields for Undo, so unrelated typing survives the edit.
let workActionBusy = false;
let workUndo = null;
const workCollections = ["tasks", "knowledgeDocuments", "recentlyDeleted", "taskTemplates", "dayPlans"];

function workPatches(before) {
  const patches = [];
  for (const key of workCollections) {
    const prior = new Map(before[key].map((item, index) => [item.id, { item, index }]));
    const current = new Map(state[key].map(item => [item.id, item]));
    for (const id of new Set([...prior.keys(), ...current.keys()])) {
      const item = prior.get(id)?.item;
      const result = current.get(id);
      if (!item || !result) {
        patches.push({ key, id, index: prior.get(id)?.index, item, result: structuredClone(result) });
        continue;
      }
      for (const field of new Set([...Object.keys(item), ...Object.keys(result)])) {
        if (JSON.stringify(item[field]) === JSON.stringify(result[field])) continue;
        patches.push({ key, id, field, item: item[field], result: structuredClone(result[field]) });
      }
    }
  }
  return patches;
}

function workSame(a, b) {
  // Expanding a transferred branch is a view change, not a content edit.
  const content = value => JSON.stringify(value, (key, child) => key === "collapsed" ? undefined : child);
  return content(a) === content(b);
}

async function undoWorkAction() {
  const change = workUndo;
  if (!change || workActionBusy || !workWritable()) return;
  recovery26Capture();
  for (const { key, id, field, result } of change.patches) {
    const live = state[key].find(item => item.id === id);
    if (field !== "updatedAt" && !workSame(field ? live?.[field] : live, result)) {
      showWorkspaceFeedback("内容已发生变化，已保留新的编辑");
      return;
    }
  }
  const result = await workTransaction(() => {
    for (const { key, id, field, index, item } of change.patches) {
      const items = state[key];
      const at = items.findIndex(record => record.id === id);
      if (field) {
        if (item === undefined) delete items[at][field];
        else items[at][field] = item;
      } else if (item) items.splice(index, 0, item);
      else if (at !== -1) items.splice(at, 1);
    }
    return { ok: true };
  }, false);
  if (!result.ok) return showWorkspaceError(result.message, "task-save");
  clearWorkspaceFeedback("work-action");
  if (change.restore) change.restore();
  else render();
}

function workWritable() {
  return !dataProtectionMessage && !dataTransferInProgress && !taskShareCommitBusy && !recovery26Busy
    && !shellBulkSaving && !taskKindBusy && !shellStatusSaving && !pendingTaskCompletions.size;
}

async function workTransaction(mutate, record = true) {
  if (workActionBusy || !workWritable()) return { ok: false, message: "工作区正忙或只读，请稍后重试" };
  workActionBusy = true;
  try {
    recovery26Capture();
    let patches;
    const result = await recovery26Transaction(before => {
      const outcome = mutate();
      if (record && outcome?.ok !== false) patches = workPatches(before);
      clearFilteredTasksCache();
      return outcome;
    });
    return { ...result, patches };
  } finally {
    workActionBusy = false;
  }
}

function workReceipt(result, message, restore, extra = "") {
  const change = { patches: result.patches, restore };
  workUndo = change;
  showWorkspaceFeedback(message, extra + '<button class="text-button" type="button" data-action="undo-work-action">撤销</button>',
    { source: "work-action", onDismiss: () => { if (change === workUndo) workUndo = null; } });
}

function workDialog({ title, icon = "tasks", body, confirm, trigger, focus, bind, submit, className = "" }) {
  const reference = shellFocusReference(trigger || document.activeElement);
  const dialog = shellListCompactDialog({
    title, icon, body: body + '<p class="work-error" role="alert" hidden></p>',
    formId: "work-form", className: "work-dialog " + className, returnFocus: reference?.selector || "",
    footer: SHELL_LIST_MODAL_CANCEL + (confirm ? `<button class="button primary" type="submit">${esc(confirm)}</button>` : ""),
  });
  const button = dialog.querySelector('.modal-f [type="submit"]');
  const error = dialog.querySelector(".work-error");
  const fail = message => { error.textContent = message; error.hidden = false; };
  const accept = async event => {
    event.preventDefault();
    if (dialog.ariaBusy === "true" || button?.disabled || !submit) return;
    dialog.ariaBusy = "true";
    error.hidden = true;
    try {
      const result = await submit(dialog, event.submitter);
      dialog.ariaBusy = "false";
      if (!result?.ok) return fail(result?.message || "内容或目标已更改，请重新选择");
      shellCloseOverlay({ restoreFocus: !result.reveal });
      result.reveal?.();
      if (result.patches) workReceipt(result, result.message, result.restore, result.extra);
    } finally {
      dialog.ariaBusy = "false";
    }
  };
  dialog.addEventListener("submit", accept);
  dialog.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && button) {
      event.preventDefault();
      event.stopPropagation();
      dialog.requestSubmit(button);
    }
  });
  bind?.(dialog, button);
  (dialog.querySelector(focus || "[autofocus]") || dialog.querySelector(".modal-b :is(input,select,textarea,button)") || button)?.focus();
  return dialog;
}

function workField(label, control) {
  return `<label class="work-field"><span>${esc(label)}</span>${control}</label>`;
}

function workOptions(items, empty = "") {
  return (empty ? `<option value="">${esc(empty)}</option>` : "") + items.map(item =>
    `<option value="${escAttr(item.id)}">${esc(item.title || "未命名")}</option>`).join("");
}

function workTarget(id) {
  return state.tasks.find(task => task.id === id && !shellTaskIsNote(task) && task.kind !== "light");
}

function workDestination(exclude = "") {
  const tasks = state.tasks.filter(task => task.id !== exclude && task.kind !== "light" && !shellTaskIsNote(task));
  return workField("目标事项", `<select name="target">${workOptions(tasks, "选择目标事项")}</select>`)
    + workField("放入位置", '<select name="parent"><option value="">处理流末尾</option></select>');
}

function workBindDestination(form) {
  const { target, parent } = form.elements;
  const refresh = () => {
    const task = workTarget(target.value);
    const items = task ? flatten(task.nodes).map(node => ({ id: node.id, title: workPath(task, node) })) : [];
    parent.innerHTML = workOptions(items, "处理流末尾");
    parent.disabled = !task;
  };
  target.addEventListener("change", refresh);
  refresh();
}

function workPath(task, node) {
  return shellNodePath(task, node.id).map(item => item.title || "未命名节点").join(" › ");
}

function workAppend(task, parentId, nodes) {
  const parent = parentId && findNode(task.nodes, parentId);
  if (parentId && !parent) return false;
  const ids = new Set(flatten(task.nodes).map(node => node.id));
  for (const node of flatten(nodes)) {
    if (!node.id || ids.has(node.id) || !node.title.trim()) return false;
    ids.add(node.id);
  }
  const list = parent ? parent.children : task.nodes;
  let order = list.reduce((max, node) => Math.max(max, node.order), 0);
  const assign = (node, owner) => {
    node.taskId = task.id;
    node.parentId = owner?.id || null;
    node.type = owner ? "subtask" : "step";
    node.children.forEach(child => assign(child, node));
  };
  for (const node of nodes) {
    assign(node, parent);
    node.order = ++order;
    list.push(node);
  }
  if (parent) parent.collapsed = false;
  task.updatedAt = now();
  return true;
}

function workReveal(task, nodeId = "") {
  if (!state.tasks.includes(task)) return;
  shellCloseOverlay({ restoreFocus: false });
  state.lightFloatId = "";
  shellCommandRevealTask(task, { nodeId, keepToday: true });
  shellFlowSelectionOnly = true;
  if (nodeId) shellPrepareFlowReveal(task, nodeId);
  render();
  if (nodeId) requestAnimationFrame(() => shellFocusFlowNode(nodeId, { reveal: true }));
}

function openNextActions(taskId, trigger) {
  const task = workTarget(taskId);
  if (!task) return;
  const nodes = LoopTaskClosure.nextActions(task);
  if (nodes.length < 2) return workReveal(task, nodes[0]?.id);
  const selected = task.id === state.activeTaskId && nodes.find(node => node.id === state.selectedNodeId);
  const current = selected || nodes.at(-1);
  workDialog({ title: "选择下一步", icon: "arrow", trigger, focus: '[aria-current="true"]',
    body: nodes.map(node => `<button type="button" class="work-choice" aria-current="${node === current}" data-next-id="${escAttr(node.id)}">${esc(workPath(task, node))}</button>`).join(""),
    bind(dialog) {
      dialog.addEventListener("click", event => {
        const id = event.target.closest("[data-next-id]")?.dataset.nextId;
        if (id && LoopTaskClosure.nextActions(task).some(node => node.id === id)) workReveal(task, id);
      });
    },
  });
}

function workNodeMenu(task, node) {
  const item = (action, label, icon) => `<button type="button" class="button" role="menuitem" data-action="${action}" data-node-id="${escAttr(node.id)}" data-task-id="${escAttr(task.id)}">${shellIcon(icon)}<span>${label}</span></button>`;
  return item("use-flow-template", "插入下级模板…", "indent")
    + item("save-flow-template", "保存分支为模板…", "note") + item("transfer-node", "移动到其他任务…", "folder") + (!node.linkedTaskId ? item("promote-node", "升级为独立任务…", "plus") : "");
}

function transferWorkNode(source, nodeId, promote) {
  const node = source && findNode(source.nodes, nodeId);
  if (!node) return;
  const trigger = document.querySelector(`.flow-row[data-node-id="${CSS.escape(nodeId)}"] [data-action="open-node-operations"]`);
  closeContextMenu();
  shellCloseOverlay({ restoreFocus: false });
  const total = flatten([node]).length;
  workDialog({ title: promote ? "升级为独立任务" : "移动到其他任务", trigger,
    body: promote ? workField("任务标题", `<input name="title" required value="${escAttr(node.title)}">`)
      + `<p>保留节点内容和 ${total - 1} 个下级，在「${esc(source.title)}」保留关联入口。</p>`
      : `<p>${esc(node.title)} · 共 ${total} 个节点，保留状态、结论和下级。</p>` + workDestination(source.id),
    confirm: promote ? "升级为任务" : "移动节点",
    bind(form, button) {
      if (!promote) workBindDestination(form);
      const update = () => { button.disabled = !(promote ? form.elements.title.value.trim() : form.elements.target.value); };
      form.addEventListener("input", update);
      update();
    },
    submit(form) {
      const title = form.elements.title?.value.trim();
      const target = promote ? makeTask(title) : workTarget(form.elements.target.value);
      const parentId = form.elements.parent?.value || "";
      if (!target || source === target || workTarget(source.id) !== source || findNode(source.nodes, nodeId) !== node
        || (promote && (!title || node.linkedTaskId))) return;
      return workTransaction(() => {
        const { siblings, index } = shellNodeSiblings(source, nodeId);
        const marks = LoopTaskClosure.nextActions(source).map(n => n.id);
        const other = LoopTaskClosure.nextActions(target).map(n => n.id);
        const moved = new Set(flatten(promote ? node.children : [node]).map(item => item.id));
        if (promote) {
          Object.assign(target, { groupId: source.groupId, description: node.note, conclusion: node.conclusion,
            hypothesis: node.hypothesis, promotedFrom: { taskId: source.id, nodeId } });
          state.tasks.push(target);
          node.linkedTaskId = target.id;
        } else siblings.splice(index, 1);
        if (!workAppend(target, parentId, promote ? node.children : [node])) {
          return { ok: false, message: "目标位置已失效、标题为空或节点 ID 重复，未执行移动" };
        }
        if (promote) node.children = [];
        source.updatedAt = now();
        LoopTaskClosure.setNextActions(source, marks);
        LoopTaskClosure.setNextActions(target, other.concat(marks.filter(id => moved.has(id))));
        return { ok: true, message: promote ? "已升级为独立任务" : `已移动 ${total} 个节点`,
          reveal() {
            if (!findNode(source.nodes, state.selectedNodeId)) state.selectedNodeId = "";
            render();
            trigger?.focus();
          },
          restore: () => workReveal(source, nodeId),
          extra: `<button class="text-button" type="button" data-action="linked-task" data-task-id="${escAttr(target.id)}">查看目标</button>` };
      });
    },
  });
}

function workTaskLink(taskId, nodeId = "") {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return "";
  return `<button type="button" class="work-link" data-action="linked-task" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(nodeId)}" title="${escAttr(task.title)}">${nodeId ? "来源" : task.status === "done" ? "已完成" : task.tags.blocked ? "卡住" : "进行中"} ↗</button>`;
}

function openOrganizer(task, trigger) {
  const memo = task.kind === "light";
  const original = memo ? task.memo : shellQuickText(task);
  const editor = document.querySelector(memo ? ".lt-memo-textarea" : "#quickBody");
  const start = editor?.selectionStart || 0;
  const end = editor?.selectionEnd || 0;
  const selection = original.slice(start, end);
  const initial = selection.trim() ? selection : original;
  const remainder = selection.trim() ? original.slice(0, start) + original.slice(end) : "";
  const options = [["light", "拆成轻事项"], ["complex", "创建复杂事项"], ["flow", "加入已有处理流"], ["note", "转为知识笔记"]];
  if (!memo) options.push(["whole", "整段转为轻事项"]);
  const tasks = state.tasks.filter(item => !shellTaskIsNote(item));
  workDialog({ title: memo ? "整理轻事项备注" : "整理速记", icon: "bolt", trigger, confirm: "确认整理", focus: "[name=lines]",
    body: `<p>${memo ? "整理后保留原备注" : remainder.trim() ? "仅整理选中的内容，保留其余原文" : "可直接粘贴多行内容，确认后归档原速记"}</p>`
      + workField("整理到", `<select name="mode">${workOptions(options.map(([id, title]) => ({ id, title })))}</select>`)
      + workField("新事项标题", `<input name="title" value="${escAttr(initial.trim().split("\n")[0])}">`)
      + `<div data-destination>${workDestination()}</div>`
      + workField("关联任务（选填）", `<select name="owner">${workOptions(tasks, "不关联任务")}</select>`)
      + workField("整理预览", `<textarea name="lines" rows="6">${esc(initial)}</textarea>`)
      + '<p data-summary aria-live="polite"></p>',
    bind(form, button) {
      workBindDestination(form);
      const { mode, title, lines, target, owner } = form.elements;
      const update = () => {
        title.parentElement.hidden = mode.value !== "complex";
        owner.parentElement.hidden = mode.value !== "note";
        form.querySelector("[data-destination]").hidden = mode.value !== "flow";
        const count = ["note", "whole"].includes(mode.value) ? Number(Boolean(lines.value.trim())) : LoopTaskClosure.splitLines(lines.value).length;
        form.querySelector("[data-summary]").textContent = ({
          note: `${count} 篇知识笔记 · 保留换行`, whole: `${count} 项轻事项 · 保留原文`,
          light: `${count} 项轻事项 · 忽略空行和列表符号`,
          complex: `1 项复杂事项 · ${count} 个节点`, flow: `${count} 个处理流节点`,
        })[mode.value];
        button.disabled = !count || (mode.value === "flow" && !target.value) || (mode.value === "complex" && !title.value.trim());
      };
      form.addEventListener("input", update);
      update();
    },
    submit(form) {
      const { mode, title, lines, target, parent, owner } = form.elements;
      const value = lines.value;
      const rows = LoopTaskClosure.splitLines(value);
      const kind = mode.value;
      if (!state.tasks.includes(task) || original !== (memo ? task.memo : shellQuickText(task))
        || !value.trim() || (!["whole", "note"].includes(kind) && !rows.length)) return;
      return workTransaction(() => {
        let count = 1;
        if (kind === "note") {
          const linked = tasks.find(item => item.id === owner.value);
          if (owner.value && (!linked || !state.tasks.includes(linked))) return { ok: false };
          knowledgeAddDocument(value.trim().split("\n")[0], value, linked);
          if (linked) linked.updatedAt = now();
        } else if (kind === "flow" || kind === "complex") {
          const dest = kind === "flow" ? workTarget(target.value) : makeTask(title.value.trim());
          if (!dest || !dest.title.trim()) return { ok: false };
          if (kind === "complex") state.tasks.push(dest);
          const nodes = rows.map(text => ({ ...makeNode(dest.id, null, 1), title: text }));
          if (!workAppend(dest, kind === "flow" ? parent.value : "", nodes)) return { ok: false };
          count = rows.length;
        } else {
          const titles = kind === "whole" ? [value.trim().split("\n")[0]] : rows;
          for (const text of titles) state.tasks.push({ ...makeTask(text), kind: "light", memo: kind === "whole" ? value : "" });
          count = titles.length;
        }
        if (!memo) {
          if (remainder.trim()) {
            task.notes = remainder;
            task.title = remainder.trim().split("\n")[0];
            task.updatedAt = now();
          } else {
            const archived = recovery26DeleteRecords([task.id]);
            if (!archived.ok) return archived;
          }
        }
        return { ok: true, message: kind === "note" ? "已创建知识笔记" : `已整理 ${count} ${["complex", "flow"].includes(kind) ? "个节点" : "项轻事项"}`,
          reveal: () => render(), restore: () => restoreCapture(task.id) };
      });
    },
  });
}

function restoreCapture(id) {
  const task = state.tasks.find(item => item.id === id);
  if (task && shellTaskIsNote(task)) {
    state.activeTaskId = id;
    state.quickInboxOpen = true;
  }
  render();
}

function openProgress(task, trigger) {
  const list = state.tasks.filter(item => !shellTaskIsNote(item) && item.kind !== "light");
  workDialog({ title: "给任务追加进展", icon: "note", confirm: "追加进展", trigger,
    body: workField("目标事项", `<select name="target" required>${workOptions(list, "选择目标事项")}</select>`)
      + workField("进展", '<textarea name="progress" rows="5" placeholder="写下本次进展…" required></textarea>')
      + "<p>追加到任务进展并记入处理历史，提交后回到原处。</p>",
    bind(form, button) {
      const { target, progress } = form.elements;
      target.value = list.includes(task) ? task.id : "";
      const update = () => { button.disabled = !target.value || !progress.value.trim(); };
      form.addEventListener("input", update);
      update();
    },
    submit(form) {
      const dest = workTarget(form.elements.target.value);
      const text = form.elements.progress.value.trim();
      if (!dest || !text) return;
      return workTransaction(() => {
        dest.hypothesis = [dest.hypothesis, text].filter(Boolean).join("\n\n");
        dest.hypothesisUpdatedAt = dest.updatedAt = now();
        dest.history = [["刚刚", "追加任务进展"], ...(dest.history || [])].slice(0, BRIEF21_HISTORY_LIMIT);
        const refresh = () => { if (!shellIsWide() && shellActiveTask() === dest) render(); };
        return { ok: true, message: `已向「${dest.title}」追加进展`,
          reveal() { refresh(); shellRestoreFocus("", shellFocusReference(trigger)); }, restore: refresh };
      });
    },
  });
}

function workNextButton(task) {
  if (task.kind === "light" || !task.nextActionNodeId || task.status === "done") return "";
  const nodes = LoopTaskClosure.nextActions(task);
  return nodes.length ? `<button type="button" class="task-meta-next-action" data-action="show-next-actions" data-task-id="${escAttr(task.id)}" title="${escAttr(LoopTaskClosure.nextActionSummary(task))}" aria-label="下一步行动 ${nodes.length} 项">${shellIcon("arrow")}${nodes.length > 1 ? nodes.length : ""}</button>` : "";
}
