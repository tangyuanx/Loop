const shellCommandScopes = [
  ["all", "全部"], ["task", "任务"], ["node", "节点与结论"],
  ["note", "知识笔记"], ["quick", "速记"], ["cmd", "命令"],
];
const shellCommandPrefixes = { ">": ["cmd", "命令模式"], "#": ["node", "节点与结论"], "@": ["note", "知识笔记"] };
const shellRecentJumps = [];
let shellCommandOrigin = null;

function shellCommandActions(owner) {
  const mod = desktopPlatform === "darwin" ? "⌘" : "Ctrl+";
  const run = (name) => () => void action({ action: name });
  const go = (filter) => () => {
    state.taskFocus = false;
    workbenchSetFocus(false);
    shellSetTaskListCollapsed(false);
    document.querySelector(`.navigation [data-setting-button="task-filter"][data-value="${filter}"]`)?.click();
  };
  const focused = state.taskFocus || Workbench.focus;
  const items = [
    ["create", "新建任务或速记", "打开统一新建窗口", "plus", run("add-task"), `${mod}N`],
    ["widget", todayWidgetWindowState.visible ? "隐藏今日浮窗" : "打开今日浮窗", "显示或收起桌面今日清单", "widget", run("toggle-today-widget-visibility")],
    ["theme", "切换明暗主题", "切换浅色与深色外观", "moon", run("toggle-theme"), desktopPlatform === "darwin" ? "⇧⌘L" : "Ctrl+Shift+L"],
    ["focus", focused ? "退出专注模式" : "进入专注模式", "专注当前工作区", "expandRecord", () => {
      if (focused) {
        state.taskFocus = false;
        workbenchSetFocus(false);
        render();
      } else if (state.taskPane === "notes" && !shellIsWide() && knowledgeCurrentEntry()) workbenchSetFocus(true);
      else void action({ action: "toggle-task-focus" });
    }],
    ["today", "前往「今日」视图", "查看今日安排与待办", "sun", go("today")],
    ["through", todayWidgetWindowState.clickThrough ? "退出浮窗穿透模式" : "开启浮窗穿透模式", "让鼠标操作穿过今日浮窗", "widget", async () => {
      if (!todayWidgetWindowState.visible) await action({ action: "toggle-today-widget-visibility" });
      await action({ action: "toggle-today-widget-click-through" });
    }],
    ["tasks", "前往「任务」列表", "查看任务与分组", "tasks", go("active")],
    ["calendar", "前往「日历」", "按日期查看截止与循环安排", "calendar", () => { if (!state.calendarOpen) run("toggle-calendar")(); }],
    ["review", "前往「回顾」", "查看阶段闭环统计与未闭环项", "history", () => { if (!state.reviewOpen) run("toggle-review")(); }],
    ["trash", "前往「最近删除」", "查看可恢复的条目", "trash", () => recovery26Open()],
    ["backup", "导出加密备份", "导出 .loopbak 文件", "download", run("open-encrypted-backup")],
  ];
  if (window.personalTaskTrack?.taskShare?.importDefaultExample) {
    items.push(["example", "载入经典示例任务（#127）", "导入完整示例，含 20 节点与 4 篇知识笔记", "note", run("import-default-example")]);
  }
  if (owner) {
    const session = state.knowledgeWorkspace;
    const notes = knowledgeDocument.normalizeNoteLinks([
      ...(session.tabsByTask[owner.id] || []),
      ...knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments),
    ]).map(knowledgeFindDocument).filter(note => note && !note.knowledgeNote?.isDeleted);
    const split = knowledgeSplitLayout(owner);
    const mode = split ? split[split.active + "Mode"] : shellKnowledgeMode();
    const inTask = (callback) => () => {
      if (shellIsWide() || shellActiveTask()?.id !== owner.id) shellCommandRevealTask(owner);
      callback();
    };
    items.push(
      ["review-nodes", shellReviewOnly ? "显示全部处理流节点" : "仅看待确认节点", owner.title, "filter", inTask(() => {
        state.taskPane = "flow";
        void action({ action: "toggle-review-nodes" });
      })],
      ["new-note", "在当前任务新建知识笔记", owner.title, "note", inTask(() => void knowledgeCreate())],
      ["note-mode", mode === "source" ? "切回知识笔记富文本模式" : "切换知识笔记源码模式", owner.title, "note", inTask(() => {
        state.taskPane = "notes";
        knowledgeSetMode(mode === "source" ? "edit" : "source", knowledgeActiveDocument(owner)?.id);
      })],
    );
    if (split || notes.length > 1) {
      items.push(["note-split", split ? "合并知识笔记为单栏" : "开启知识笔记双栏分屏", owner.title, "panel", inTask(() => {
        state.taskPane = "notes";
        const current = knowledgeActiveDocument(owner);
        if (knowledgeSplitLayout(owner)) knowledgeMergeSplit();
        else {
          if (!current || !notes.some(note => note.id === current.id)) knowledgeAttach(notes[0]);
          const target = notes.find(note => note.id !== knowledgeActiveDocument(owner)?.id);
          if (target) knowledgeSplitOpen(target.id);
        }
      })]);
    }
  }
  return items.map(([id, title, description, icon, run, shortcut]) => ({
    type: "cmd", key: id, title, description, icon, run, shortcut, context: [description],
    kind: "命令", meta: [shortcut || "即时执行"], body: description, hint: "回车执行命令",
  }));
}

function shellCommandEntries() {
  const entries = { task: [], node: [], note: [], quick: [], cmd: shellCommandActions(shellActiveTask()) };
  const tasks = state.tasks.slice().sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  const memberships = new Map();
  const documents = new Map();
  for (const task of tasks) {
    documents.set(task.id, task);
    for (const id of knowledgeDocument.taskNoteIds(task, state.knowledgeDocuments)) {
      if (!memberships.has(id) || task.id === state.activeTaskId) memberships.set(id, task);
    }
    let done = 0, review = 0, total = 0;
    const visit = (nodes, parentPath = "") => sort(nodes).forEach((node, index) => {
      const path = parentPath ? `${parentPath}.${index + 1}` : String(index + 1);
      const status = shellNodeStatusLabel(node.status);
      const body = shellNodeConclusionValue(node);
      const taskTitle = task.title || "未命名任务";
      const title = node.title || "未命名节点";
      const meta = [taskTitle, status, body ? "含结论" : "无结论"];
      total++;
      if (node.status === "done") done++;
      if (node.status === "review") review++;
      const color = state.nodeStates.find(item => item.id === node.status)?.color;
      entries.node.push({
        type: "node", key: JSON.stringify([task.id, node.id]), task, node,
        title, body, kind: `处理流节点 · ${path}`, meta, description: meta.join(" · "),
        badge: path, review: node.status === "review", done: node.status === "done",
        color, featured: node.status === "review" || Boolean(body),
      });
      visit(node.children || [], path);
    });
    visit(task.nodes);
    const group = shellGroupTitle(task.groupId);
    const due = task.deadlineAt ? `截止 ${shellDeadlineLabel(task)}` : "";
    const tags = Object.entries(normalizeTaskTags(task.tags)).filter(([, enabled]) => enabled)
      .map(([key]) => key === "today" ? "今日" : taskTagLabels[key]);
    const content = [["背景", task.description], ["进展", task.hypothesis], ["结论", task.conclusion]];
    const context = [group, ...tags];
    const entry = {
      type: "task", key: task.id, task, title: task.title || "未命名任务",
      icon: task.status === "done" ? "done" : "tasks", kind: "任务", done: task.status === "done",
      meta: [group, task.status === "done" ? "已完成" : "进行中", total ? `节点 ${done}/${total}` : "无节点", due].filter(Boolean),
      description: [group, due, ...tags].filter(Boolean).join(" · "), context, content,
      badge: review ? `${review} 待确认` : total ? `${done}/${total}` : "", review: Boolean(review),
      hint: "回车打开任务处理流",
    };
    // Quick capture is stored as a task. Preserve its task link while giving
    // unfinished captures their own search results and inbox destination.
    entry.quick = shellTaskIsNote(task) && task.status !== "done";
    entries.task.push(entry);
  }

  for (const task of shellOpenQuickTasks()) {
    const time = r26Stamp(task.createdAt);
    const absoluteTime = `${localDateKey(task.createdAt)} ${shellTimeLabel(task.createdAt)}`;
    entries.quick.push({
      type: "quick", key: task.id, task, title: task.title || "未命名速记", icon: "bolt",
      description: "速记收件箱 · 待整理", badge: time, kind: "速记收件箱", body: task.description,
      meta: [absoluteTime, "待整理"], context: [time, absoluteTime], hint: "回车在速记收件箱定位",
    });
  }

  const session = state.knowledgeWorkspace;
  const recent = new Set([...session.recentIds, ...session.openIds]);
  const defaultOwner = shellActiveTask() || tasks[0];
  const notes = knowledgeAllDocuments().filter(note => note.knowledgeNote && !note.knowledgeNote.isDeleted)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  for (const note of notes) {
    const member = memberships.get(note.id);
    if (!member && !recent.has(note.id)) continue;
    const owner = member || shellActiveTask() || documents.get(note.creatorTaskId) || defaultOwner;
    if (!owner) continue;
    const file = note.knowledgeNote.filePath;
    const name = knowledgeDisplayName(note);
    const title = name.name + name.extension;
    const fileName = knowledgeFileName(file);
    const body = knowledgeText(note);
    entries.note.push({
      type: "note", key: note.id, task: owner, note, title, body, icon: "note",
      kind: !member && file ? "本地最近笔记" : "知识笔记",
      description: [member?.title, knowledgeRelativePath(note)].filter(Boolean).join(" · "),
      meta: [member?.title || (!member && file ? "最近打开" : owner.title)].filter(Boolean),
      context: [fileName, knowledgeDisplayName(note, false).name, knowledgeRelativePath(note)], badge: !member && file ? "本地最近" : "Markdown",
    });
  }
  return entries;
}

function shellCommandSnippet(body, pattern, length) {
  const lines = body.split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^(?:```|~~~|\|[\s:|-]+$)/.test(line));
  const line = (pattern && lines.find(value => pattern.test(value))) || lines[0] || "";
  const index = pattern ? line.search(pattern) : 0;
  const start = Math.max(0, index - 22);
  return `${start ? "…" : ""}${line.slice(start, start + length)}${line.length > start + length ? "…" : ""}`;
}

function shellCommandHeading(body, pattern) {
  let heading = "", fence = null;
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
    const text = !fence && /^ {0,3}#{1,3}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (text) heading = text;
    if (pattern.test(line)) return heading;
  }
  return "";
}

function shellCommandNoteContext(body, pattern) {
  const text = body.replaceAll("\r\n", "\n");
  const match = pattern ? text.search(pattern) : -1;
  if (match < 0) return shellCommandSnippet(text, null, 260);
  const before = text.lastIndexOf("\n\n", match);
  const after = text.indexOf("\n\n", match);
  const paragraphStart = before < 0 ? 0 : before + 2;
  const paragraphEnd = after < 0 ? text.length : after;
  const start = Math.max(paragraphStart, match - 84);
  const end = Math.min(paragraphEnd, start + 260);
  return `${start > paragraphStart ? "…" : ""}${text.slice(start, end).trim()}${end < paragraphEnd ? "…" : ""}`;
}

function shellCommandPresentation(entry, pattern) {
  const bodyMatch = Boolean(pattern?.test(entry.body || ""));
  const view = { ...entry, snippet: "", bodyMatch };
  if (entry.type === "task") {
    const fields = entry.content;
    const match = pattern && fields.find(([, value]) => pattern.test(value));
    const field = match || fields.findLast(([, value]) => value.trim());
    if (field) {
      view.body = `${field[0]}：\n${field[1]}`;
      if (match || field[0] === "结论") view.snippet = `${field[0]}：${shellCommandSnippet(field[1], pattern, 74)}`;
    }
  }
  if (entry.type === "node") {
    if (entry.body) view.snippet = `结论：${shellCommandSnippet(entry.body, pattern, 74)}`;
    view.mono = /(?:```|~~~)|^\s*\|[-: |]+\|/m.test(entry.body);
    view.hint = bodyMatch ? "回车展开并定位到节点结论" : "回车定位并高亮节点";
  }
  if (entry.type === "note") {
    const heading = bodyMatch ? shellCommandHeading(entry.body, pattern) : "";
    if (heading) view.badge = heading;
    view.meta = [...entry.meta, heading ? `章节：${heading}` : `${entry.body.length} 字符`];
    view.snippet = shellCommandSnippet(entry.body, pattern, 78);
    view.body = shellCommandNoteContext(entry.body, pattern);
    view.hint = pattern ? "回车打开笔记并查找匹配" : "回车打开此知识笔记";
  }
  if (entry.type === "quick" && entry.body) view.snippet = shellCommandSnippet(entry.body, pattern, 74);
  return view;
}

function shellCommandRevealTask(task, { nodeId = "", keepToday = false, keepReminderScope = false } = {}) {
  knowledgeCapturePosition();
  captureMountedMilkdownDrafts();
  flushNodeNoteDrafts({ persist: true });
  shellFinishNodeConclusionEdit(true);
  closeContextMenu();
  shellCloseTaskMenu();
  const today = keepToday && shellRoute() === "today" && !shellTaskIsNote(task)
    && (task.status === "done" ? shellCompletedToday().includes(task) : isTaskInTodayList(task));
  openTaskFromGlobalList(task.id, nodeId, { keepToday: today, keepReminderScope });
  if (today) {
    state.todayFilter = "all";
    if (task.status === "done") state.todayDoneOpen = true;
  }
  state.priorityFilter = state.taskDeadlineFilter = "all";
  state.taskDateFilter = state.taskListTag = "";
  state.searchOpen = state.focusSearch = state.taskFocus = false;
  workbenchSetFocus(false);
  state.taskPane = "flow";
  shellSetTaskListCollapsed(false, { persist: !keepReminderScope });
  state.revealTaskId = task.id;
}

function shellCommandJump(entry, query) {
  if (entry.type === "cmd") {
    void entry.run();
    return;
  }
  if (!state.tasks.includes(entry.task) || (entry.note && !knowledgeHasDocument(entry.note))) return;
  const recentId = JSON.stringify([entry.type, entry.key]);
  const existing = shellRecentJumps.findIndex(jump => jump.id === recentId);
  if (existing >= 0) shellRecentJumps.splice(existing, 1);
  shellRecentJumps.unshift({ id: recentId, type: entry.type, key: entry.key });
  shellRecentJumps.length = Math.min(8, shellRecentJumps.length);

  shellCommandRevealTask(entry.task, { nodeId: entry.node?.id, keepToday: entry.type === "task" });
  if (entry.type === "note") {
    knowledgeOpenFromPalette(entry.note, query, entry.bodyMatch);
    return;
  }
  if (entry.type === "quick") state.quickInboxOpen = true;
  if (entry.type === "node") {
    const { node, task } = entry;
    if (node.status === "done" && shellHideCompletedNodes) {
      shellHideCompletedNodes = false;
      try { localStorage.setItem(SHELL_HIDE_COMPLETED_KEY, "0"); } catch {}
    }
    if (node.status !== "review") shellReviewOnly = false;
    for (const ancestor of shellNodePath(task, node.id).slice(0, -1)) ancestor.collapsed = false;
    if (entry.bodyMatch && node.status === "done") shellExpandedConclusions.add(shellConclusionKey(task.id, node.id));
    shellFlowSelectionOnly = true;
  }
  save();
  render();
  const taskId = CSS.escape(entry.task.id);
  requestAnimationFrame(() => {
    if (state.activeTaskId !== entry.task.id) return;
    if (entry.node) {
      if (state.taskPane !== "flow" || state.selectedNodeId !== entry.node.id) return;
      const row = document.querySelector(`.flow-row[data-task-id="${taskId}"][data-node-id="${CSS.escape(entry.node.id)}"]`);
      const target = (entry.bodyMatch && row?.querySelector(".node-conclusion-preview")) || row;
      row?.querySelector(".node-title")?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
      target?.classList.add("jump-flash");
      if (target) setTimeout(() => target.classList.remove("jump-flash"), 1400);
    } else {
      document.querySelector(`[data-task-row="${taskId}"] .task-select`)?.focus({ preventScroll: true });
    }
  });
}

function shellOpenCommandPalette(trigger) {
  const overlay = shellOverlay();
  if (!overlay) return;
  if (overlay.querySelector(".command-backdrop")) {
    shellCloseOverlay();
    return;
  }
  if (shellOverlayIsOpen() || dataTransferInProgress) return;
  shellCommandOrigin = trigger || document.activeElement || document.body;
  document.querySelector(".tb-cmdk")?.setAttribute("aria-expanded", "true");
  captureMountedMilkdownDrafts();
  const entries = shellCommandEntries();
  overlay.innerHTML = `<div class="dialog-backdrop command-backdrop" data-light-dismiss><section class="dialog command-palette" role="dialog" aria-modal="true" aria-label="全局搜索与命令">
    <div class="command-search">${shellIcon("search")}<span class="pal-prefix" hidden></span><input type="search" role="combobox" aria-expanded="true" aria-controls="command-results" aria-autocomplete="list" aria-label="搜索任务、节点、知识笔记、速记或命令" placeholder="搜索任务、节点、知识笔记、速记，或输入 &gt; 执行命令" autocomplete="off" spellcheck="false"><button type="button" class="pal-clear" tabindex="-1" aria-label="清除搜索" hidden>${shellIcon("close")}</button><kbd>Esc</kbd></div>
    <div class="pal-scopes" role="group" aria-label="搜索范围">${shellCommandScopes.map(([key, label]) => `<button type="button" data-scope="${key}" tabindex="-1" aria-pressed="false">${label}<span class="pal-count"></span></button>`).join("")}</div>
    <div class="pal-body"><div id="command-results" class="pal-list" role="listbox" aria-label="搜索结果"></div><aside class="pal-pv" aria-label="结果预览"></aside></div>
    <div class="pal-foot"><span><kbd>↑↓</kbd>选择</span><span><kbd>↵</kbd>直达</span><span><kbd>Tab</kbd>切换范围</span><i></i><span><kbd>&gt;</kbd>命令</span><span><kbd>#</kbd>节点结论</span><span><kbd>@</kbd>知识笔记</span></div>
  </section></div>`;
  const dialog = overlay.querySelector(".command-palette");
  const input = dialog.querySelector("input");
  const results = dialog.querySelector(".pal-list");
  const preview = dialog.querySelector(".pal-pv");
  const scopes = dialog.querySelector(".pal-scopes");
  const prefix = dialog.querySelector(".pal-prefix");
  const clear = dialog.querySelector(".pal-clear");
  const keys = shellCommandScopes.map(([key]) => key);
  let query = "", pattern = null, markPattern = null, scope = "all", activeScope = "all";
  let rows = [], buttons = [], selected = -1, composing = false;

  function mark(value = "") {
    if (!markPattern) return esc(value);
    let output = "", previous = 0;
    for (const match of value.matchAll(markPattern)) {
      output += esc(value.slice(previous, match.index)) + `<mark>${esc(match[0])}</mark>`;
      previous = match.index + match[0].length;
    }
    return output + esc(value.slice(previous));
  }

  function select(index, scroll = true) {
    buttons[selected]?.classList.remove("selected");
    buttons[selected]?.setAttribute("aria-selected", "false");
    selected = index;
    const entry = rows[index], button = buttons[index];
    if (!entry || !button) {
      input.removeAttribute("aria-activedescendant");
      preview.innerHTML = '<p class="pal-empty">选中一条结果以预览</p>';
      return;
    }
    button.classList.add("selected");
    button.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", button.id);
    if (scroll) button.scrollIntoView({ block: "nearest" });
    preview.innerHTML = `<div class="pal-pv-kind">${esc(entry.kind)}</div>
      <div class="pal-pv-title">${mark(entry.title)}</div>
      <div class="pal-pv-meta">${entry.meta.map(value => `<span>${mark(value)}</span>`).join("")}</div>
      <div class="pal-pv-box${entry.mono ? " mono" : ""}">${mark(entry.body || "暂无内容")}</div>
      <div class="pal-pv-hint">${esc(entry.hint)}<kbd>↵</kbd></div>`;
    preview.scrollTop = 0;
  }

  function draw() {
    const raw = input.value.trim();
    const mode = shellCommandPrefixes[raw[0]];
    query = mode ? raw.slice(1).trim() : raw;
    activeScope = mode?.[0] || scope;
    const taskLink = /^loop:\/\/task\/([^/?#]+)$/i.exec(query);
    let linkedId;
    if (taskLink) {
      try { linkedId = decodeURIComponent(taskLink[1]); } catch {}
      if (!mode) activeScope = "task";
    }
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = query && !taskLink ? new RegExp(escaped, "iu") : null;
    markPattern = pattern ? new RegExp(pattern.source, "giu") : null;
    prefix.hidden = !mode;
    prefix.textContent = mode ? `${raw[0]} ${mode[1]}` : "";
    clear.hidden = !input.value;
    const buckets = Object.fromEntries(Object.entries(entries).map(([type, values]) => [type, values.filter(entry => {
      if (taskLink) return type === "task" && entry.task.id === linkedId;
      if (entry.quick) return false;
      if (!pattern) return true;
      return pattern.test(entry.title) || pattern.test(entry.body || "") || entry.context?.some(text => pattern.test(text))
        || entry.content?.some(([, value]) => pattern.test(value));
    })]));
    const count = Object.values(buckets).reduce((sum, bucket) => sum + bucket.length, 0);
    for (const button of scopes.children) {
      const key = button.dataset.scope;
      const current = key === activeScope;
      button.classList.toggle("on", current);
      button.setAttribute("aria-pressed", String(current));
      button.lastElementChild.textContent = key === "all" ? count : buckets[key].length;
    }

    const sections = [];
    if (!query && activeScope === "all") {
      const recent = shellRecentJumps.map(({ type, key }) => entries[type].find(entry => entry.key === key)).filter(Boolean);
      sections.push(["最近访问", recent]);
      sections.push(["任务", buckets.task.slice(0, 4)], ["待确认与含结论节点", buckets.node.filter(entry => entry.featured).slice(0, 4)],
        ["知识笔记", buckets.note.slice(0, 3)], ["常用命令", buckets.cmd.slice(0, 5)]);
    } else {
      const limits = { task: 5, node: 6, note: 5, quick: 3, cmd: 5 };
      for (const [key, label] of shellCommandScopes.slice(1)) {
        if (activeScope === "all" || activeScope === key) sections.push([label, buckets[key].slice(0, activeScope === "all" ? limits[key] : undefined)]);
      }
    }
    rows = [];
    results.innerHTML = sections.map(([label, items]) => {
      if (!items.length) return "";
      return `<div role="group" aria-label="${label}"><div class="pal-group" aria-hidden="true">${label}<span>${items.length}</span></div>${items.map(item => {
        const entry = shellCommandPresentation(item, pattern);
        const i = rows.push(entry) - 1;
        const dot = entry.color ? `style="--node-status-color:${escAttr(entry.color)}"` : "";
        return `<button id="pal-result-${i}" type="button" class="pal-item" data-result="${i}" data-kind="${entry.type}" tabindex="-1" role="option" aria-selected="false">
          <span class="pal-ic">${entry.type === "node" ? `<i class="pal-dot${entry.review ? " review" : ""}${entry.done ? " done" : ""}${entry.color ? " custom" : ""}" ${dot}></i>` : shellIcon(entry.icon)}</span>
          <span class="pal-main"><span class="pal-row"><span class="pal-title${entry.done ? " done" : ""}">${mark(entry.title)}</span>${entry.badge ? `<span class="pal-badge${entry.review ? " review" : ""}" title="${escAttr(entry.badge)}">${mark(entry.badge)}</span>` : ""}</span>
          <span class="pal-sub">${mark(entry.description)}</span>${entry.snippet ? `<span class="pal-snip">${mark(entry.snippet)}</span>` : ""}</span>${entry.shortcut ? `<kbd>${esc(entry.shortcut)}</kbd>` : ""}
        </button>`;
      }).join("")}</div>`;
    }).join("") || `<div class="pal-empty" role="status">${query ? `没有找到「${esc(query)}」` : "这个范围暂无结果"}</div>`;
    buttons = [...results.querySelectorAll(".pal-item")];
    selected = -1;
    results.scrollTop = 0;
    select(rows.length ? 0 : -1, false);
  }

  function changeScope(next) {
    scope = next;
    if (shellCommandPrefixes[input.value.trim()[0]]) input.value = query;
    draw();
    input.focus({ preventScroll: true });
  }

  function commit(index) {
    if (composing || dataTransferInProgress || !rows[index]) return;
    shellCloseOverlay({ restoreFocus: rows[index].type === "cmd" });
    shellCommandJump(rows[index], query);
  }

  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; draw(); });
  input.addEventListener("input", () => { if (!composing) draw(); });
  dialog.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229 || composing) return;
    if (event.key === "Tab") {
      event.preventDefault();
      changeScope(keys[(keys.indexOf(activeScope) + (event.shiftKey ? keys.length - 1 : 1)) % keys.length]);
    } else if (["ArrowUp", "ArrowDown"].includes(event.key) && rows.length) {
      event.preventDefault();
      select((selected + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
    } else if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      if (!event.repeat) commit(selected);
    }
  });
  // Prevent pointer interactions from moving focus out of the combobox.
  dialog.addEventListener("mousedown", event => { if (event.target.closest("button")) event.preventDefault(); });
  scopes.addEventListener("click", event => {
    const scope = event.target.closest("[data-scope]");
    if (scope) changeScope(scope.dataset.scope);
  });
  clear.addEventListener("click", () => { input.value = ""; draw(); input.focus(); });
  results.addEventListener("pointermove", event => {
    const row = event.target.closest("[data-result]");
    if (row && Number(row.dataset.result) !== selected) select(Number(row.dataset.result), false);
  });
  results.addEventListener("click", event => {
    const row = event.target.closest("[data-result]");
    if (row) commit(Number(row.dataset.result));
  });
  draw();
  input.focus({ preventScroll: true });
}
