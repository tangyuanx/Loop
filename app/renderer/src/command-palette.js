const shellCommandScopes = [
  ["all", "全部"], ["task", "任务"], ["node", "节点与结论"],
  ["note", "知识笔记"], ["resource", "文件与网页"], ["quick", "速记"], ["cmd", "命令"],
];
const shellCommandPrefixes = { ">": ["cmd", "命令模式"], "#": ["node", "节点与结论"], "@": ["note", "知识笔记"] };
const SHELL_RECENT_JUMPS_KEY = "loop-command-recent-jumps";
let shellRecentJumps = LoopWorkspaceSession.normalizeRecentJumps(workspaceReadLocal(SHELL_RECENT_JUMPS_KEY));
let shellCommandOrigin = null;

function shellCommandActions(owner) {
  const run = (name) => () => void action({ action: name });
  const go = (filter) => () => {
    state.taskFocus = false;
    workbenchSetFocus(false);
    shellSetTaskListCollapsed(false);
    document.querySelector(`.navigation [data-setting-button="task-filter"][data-value="${filter}"]`)?.click();
  };
  const focused = state.taskFocus || Workbench.focus;
  const items = [
    ["open-file", "打开本地文件", "打开 Markdown、文本、PDF 或图片", "folder", () => void chooseWorkbenchFile()],
    ["create-note", "新建知识笔记", "新建笔记 · 不关联任务", "note", () => createWorkbenchNote()],
    ["recent-work", "最近工作", "继续任务、节点或知识笔记", "history", () => openRecentWork()],
    ["append-progress", "追加记录", "给任务追加进展", "note", () => openProgress(owner, document.activeElement)],
    ["flow-template", "使用模板", "预览处理流并新建或插入任务", "panel", () => useFlowTemplate(owner)],
    ["create", "新建任务或速记", "打开统一新建窗口", "plus", run("add-task")],
    ["widget", todayWidgetWindowState.visible ? "隐藏今日浮窗" : "打开今日浮窗", "显示或收起桌面今日清单", "widget", run("toggle-today-widget-visibility")],
    ["theme", "切换明暗主题", "切换浅色与深色外观", "moon", run("toggle-theme")],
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
  if (!shellIsWide()) items.push(["list-search", "搜索当前列表", "在当前任务或今日列表中查找", "search", run("open-list-search")]);
  if (window.personalTaskTrack?.taskShare?.importDefaultExample) {
    items.push(["example", "载入经典示例任务（#127）", "导入完整示例，含 20 节点与 4 篇知识笔记", "note", run("import-default-example")]);
  }
  const currentNote = resourceWorkbenchVisible() ? resourceWorkbenchNote() : null;
  if (currentNote) {
    const mode = shellKnowledgeMode(currentNote.id);
    const split = Boolean(resourceWorkbench.companion);
    const beside = resourceWorkbench.tabs.map(resourceNote).find(note => note && note.id !== currentNote.id);
    items.push(["note-mode", mode === "source" ? "切回知识笔记富文本模式" : "切换知识笔记源码模式", currentNote.title, "note",
      () => knowledgeSetMode(mode === "source" ? "edit" : "source", currentNote.id)]);
    if (split || beside) items.push(["note-split", split ? "合并知识笔记为单栏" : "开启知识笔记双栏分屏", currentNote.title, "panel", () => {
      resourceWorkbench.companion = split ? "" : resourceNoteKey(beside.id);
      saveResourceWorkbench();
      render();
    }]);
  }
  if (owner) {
    const inTask = (callback) => () => {
      if (shellIsWide() || shellActiveTask()?.id !== owner.id) shellCommandRevealTask(owner);
      callback();
    };
    items.push(
      ["review-nodes", shellReviewOnly ? "显示全部处理流节点" : "仅看待确认节点", owner.title, "filter", inTask(() => {
        state.taskPane = "flow";
        void action({ action: "set-flow-mode", value: shellReviewOnly ? "all" : "review" });
      })],
      ["new-note", "在当前任务新建知识笔记", owner.title, "note", inTask(() => createWorkbenchNote("", { owner }))],
    );
  }
  return items.map(([id, title, description, icon, run]) => ({
    type: "cmd", key: id, title, description, icon, run, context: [description],
    kind: "命令", meta: [], body: description,
  }));
}

function shellCommandEntries() {
  const entries = { task: [], node: [], note: [], resource: [], quick: [], cmd: shellCommandActions(shellActiveTask()) };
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
      meta: [absoluteTime, "待整理"], context: [time, absoluteTime],
    });
  }

  const session = state.knowledgeWorkspace;
  const recent = new Set([...session.recentIds, ...session.openIds]);
  const defaultOwner = shellActiveTask() || tasks[0];
  const notes = knowledgeAllDocuments().filter(note => note.knowledgeNote && !note.knowledgeNote.isDeleted)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  for (const note of notes) {
    const member = memberships.get(note.id);
    if (!member && !recent.has(note.id) && !state.knowledgeDocuments.includes(note)) continue;
    const owner = member || shellActiveTask() || documents.get(note.creatorTaskId) || defaultOwner;
    const file = note.knowledgeNote.filePath;
    const name = knowledgeDisplayName(note);
    const title = name.name + name.extension;
    const fileName = knowledgeFileName(file);
    const body = knowledgeText(note);
    entries.note.push({
      type: "note", key: note.id, task: owner, note, title, body, icon: "note",
      kind: !member && file ? "本地最近笔记" : "知识笔记",
      description: [member?.title, knowledgeRelativePath(note)].filter(Boolean).join(" · "),
      meta: [member?.title || (!member && file ? "最近打开" : owner?.title)].filter(Boolean),
      context: [fileName, knowledgeDisplayName(note, false).name, knowledgeRelativePath(note)], badge: !member && file ? "本地最近" : "Markdown",
    });
  }
  for (const item of resourceCatalog()) {
    if (!item.local && !(item.kind === "web" && item.favorite)) continue;
    const kind = item.local ? "本地文件" : "网页收藏";
    entries.resource.push({ type: "resource", key: item.key, title: item.title, kind,
      description: kind, meta: [], icon: item.local ? "folder" : "link", context: [item.url || ""], webUrl: item.url });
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
  }
  if (entry.type === "note") {
    const heading = bodyMatch ? shellCommandHeading(entry.body, pattern) : "";
    if (heading) view.badge = heading;
    view.meta = [...entry.meta, heading ? `章节：${heading}` : `${entry.body.length} 字符`];
    view.snippet = shellCommandSnippet(entry.body, pattern, 78);
    view.body = shellCommandNoteContext(entry.body, pattern);
  }
  if (entry.type === "quick" && entry.body) view.snippet = shellCommandSnippet(entry.body, pattern, 74);
  return view;
}

function shellCommandRevealTask(task, { nodeId = "", keepToday = false, keepReminderScope = false } = {}) {
  state.knowledgeOpen = false;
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
  if (entry.type === "note" ? !knowledgeHasDocument(entry.note) : entry.type !== "resource" && !state.tasks.includes(entry.task)) return;
  shellRecentJumps = LoopWorkspaceSession.normalizeRecentJumps([entry, ...shellRecentJumps]);
  workspaceWriteLocal(SHELL_RECENT_JUMPS_KEY, shellRecentJumps);

  if (entry.type === "resource") { openResourceWorkbench(entry.key, { independent: true }); return; }
  if (entry.type === "note") {
    openResourceWorkbench(resourceNoteKey(entry.note.id), { independent: true });
    if (query && entry.bodyMatch) resourceLocateNoteMatch(entry.note.id, query);
    return;
  }
  shellCommandRevealTask(entry.task, { nodeId: entry.node?.id, keepToday: entry.type === "task" });
  if (entry.type === "quick") state.quickInboxOpen = true;
  if (entry.type === "node") {
    const { node, task } = entry;
    shellFlowReveal = null;
    shellPendingFlow = null;
    shellPrepareFlowReveal(task, node.id);
    if (entry.bodyMatch && node.status === "done") shellExpandedConclusions.add(shellConclusionKey(task.id, node.id));
    shellFlowSelectionOnly = true;
  }

  save();
  if (entry.node) shellRenderFlowLocation();
  else render();
  const taskId = CSS.escape(entry.task.id);
  requestAnimationFrame(() => {
    if (state.activeTaskId !== entry.task.id) return;
    if (entry.node) {
      if (state.taskPane !== "flow" || state.selectedNodeId !== entry.node.id) return;
      shellFlowNavigationRuntime?.reveal(entry.node.id, entry.bodyMatch);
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
  workspaceRememberScroll();
  shellCommandOrigin = trigger || document.activeElement || document.body;
  document.querySelector(".tb-cmdk")?.setAttribute("aria-expanded", "true");
  captureMountedMilkdownDrafts();
  const entries = shellCommandEntries();
  const validateRecent = jump => entries[jump.type].some(entry => entry.key === jump.key);
  const currentRecent = LoopWorkspaceSession.normalizeRecentJumps(shellRecentJumps, validateRecent);
  if (currentRecent.length !== shellRecentJumps.length) {
    shellRecentJumps = currentRecent;
    workspaceWriteLocal(SHELL_RECENT_JUMPS_KEY, shellRecentJumps);
  }
  overlay.innerHTML = `<div class="dialog-backdrop command-backdrop" data-light-dismiss><section class="dialog command-palette" role="dialog" aria-modal="true" aria-label="全局搜索与命令">
    <div class="command-search">${shellIcon("search")}<span class="pal-prefix" hidden></span><input type="search" role="combobox" aria-expanded="true" aria-controls="command-results" aria-autocomplete="list" aria-label="搜索任务、节点、知识笔记、速记或命令" placeholder="搜索任务、节点、知识笔记、速记或命令" autocomplete="off" spellcheck="false"><button type="button" class="pal-clear" tabindex="-1" aria-label="清除搜索" hidden>${shellIcon("close")}</button></div>
    <div class="pal-scopes" role="group" aria-label="搜索范围">${shellCommandScopes.map(([key, label]) => `<button type="button" data-scope="${key}" tabindex="-1" aria-pressed="false">${label}<span class="pal-count"></span></button>`).join("")}</div>
    <div class="pal-body"><div id="command-results" class="pal-list" role="listbox" aria-label="搜索结果"></div><aside class="pal-pv" aria-label="结果预览"></aside></div>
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
    const goLabels = { task: "打开任务", node: "定位节点", note: "打开文档", quick: "查看速记", cmd: "执行命令" };
    const goLabel = goLabels[entry.type] || "前往";
    const subText = entry.description || entry.kind;
    preview.innerHTML = `<div class="pal-pv-kind">${esc(entry.kind)}</div>
      <div class="pal-pv-title">${mark(entry.title)}</div>
      ${entry.meta.length ? `<div class="pal-pv-meta">${entry.meta.map(value => `<span>${mark(value)}</span>`).join("")}</div>` : ""}
      <div class="pal-pv-box${entry.mono ? " mono" : ""}">${mark(entry.body || "暂无内容")}</div>
      <div class="pal-pv-hint"><span>${esc(subText)}</span><button type="button" class="pal-pv-go" data-pal-go>${goLabel}${shellIcon("arrow")}</button></div>`;
    preview.querySelector("[data-pal-go]")?.addEventListener("click", () => {
      shellCloseOverlay();
      shellCommandJump(entry, query);
    });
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
    const address = activeScope === "all" ? resourceWebAddress(query) : "";
    if (address) sections.push(["网页地址", [{
      type: "cmd", key: address, title: address, meta: [], kind: "网页", icon: "link",
      description: "Enter 在工作台打开 · Shift+Enter 在系统浏览器打开",
      run: () => openWorkbenchWeb(address),
    }]]);
    if (!query && activeScope === "all") {
      const recent = shellRecentJumps.map(({ type, key }) => entries[type].find(entry => entry.key === key)).filter(Boolean);
      sections.push(["打开或新建", buckets.cmd.slice(0, 2)], ["最近工作", buckets.cmd.slice(2, 4)]);
      sections.push(["最近访问", recent]);
      sections.push(["任务", buckets.task.slice(0, 4)], ["待确认与含结论节点", buckets.node.filter(entry => entry.featured).slice(0, 4)],
        ["知识笔记", buckets.note.slice(0, 3)], ["常用命令", buckets.cmd.slice(4, 9)]);
    } else {
      const limits = { task: 5, node: 6, note: 5, resource: 5, quick: 3, cmd: 5 };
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
          <span class="pal-sub">${mark(entry.description)}</span>${entry.snippet ? `<span class="pal-snip">${mark(entry.snippet)}</span>` : ""}</span>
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
      const url = resourceWebAddress(input.value) || (event.shiftKey ? rows[selected]?.webUrl : null);
      if (url && !event.repeat) {
        shellCloseOverlay({ restoreFocus: false });
        void openWorkbenchWeb(url, { external: event.shiftKey });
        return;
      }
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
