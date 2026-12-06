// Today widget renderer. The desktop bridge owns window geometry and mutations.
(() => {
  const bridge = window.personalTaskTrack?.todayWidget;
  if (!bridge) return;

  document.body.classList.add("widget-runtime");

  const paths = {
    check: "m5 12 4 4L19 6",
    arrow: "M5 12h14m-6-6 6 6-6 6",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    close: "m6 6 12 12M6 18 18 6",
    note: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
    down: "m5 9 7 7 7-7",
    bolt: "m13 2-8 12h6l-1 8 9-12h-6l1-8z",
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  const settingsIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></g></svg>';
  const gripIcon = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 3h.01M5 8h.01M5 13h.01M10 3h.01M10 8h.01M10 13h.01" stroke-linecap="round"/></svg>';

  const host = document.querySelector("#widget-host");
  const toastHost = document.querySelector("#toast");
  const root = document.documentElement;

  let prefs = {
    position: "top-right", fadeMode: "off", docked: false,
    clickThrough: false, launchWithApp: true, autoHeight: true, height: 0, customBounds: null,
  };
  let snapshot = { date: "", activeTaskId: "", completedToday: 0, completedItems: [], appearance: {}, items: [], quickCaptures: [], groups: [] };
  let lane = "task";
  let doneOpen = false;
  let dockOpen = false;
  let editId = "";
  let editDraft = "";
  let feedback = "";
  let feedbackType = "";
  let gesture = null;
  let suppressClickUntil = 0;
  let scrollFrame = 0;
  const scrollByType = { task: 0, quick: 0 };
  let surfaceKind = "";
  let focusBeforeSurface = null;
  let queuedSnapshot = null;
  let completingTaskId = "";
  let toastTimer = 0;
  let fitFrame = 0;
  let draftSaveTimer = 0;
  let lastPublishedDraft = "";
  let editingReleaseTimer = 0;
  let pointerHeld = false;
  let pendingBlurRender = false;
  let recentTitleClick = null;
  let editTimer = 0;
  let switchingToEdit = false;
  let submitting = false;
  let renaming = false;
  let composing = false;
  let pendingRenameDraft = null;
  let restoringCapture = null;
  const DRAFT_KEY = "loop-widget-input-drafts";
  function readDrafts() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}") || {}; } catch { return {}; }
  }
  function cacheDrafts(patch) {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...readDrafts(), ...patch })); } catch { /* Native preferences still carry the capture draft. */ }
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function showToast(message, persistent = false) {
    window.clearTimeout(toastTimer);
    toastTimer = 0;
    toastHost.innerHTML = `<div class="toast">${esc(message)}</div>`;
    if (!persistent) toastTimer = window.setTimeout(() => {
      toastTimer = 0;
      toastHost.innerHTML = "";
    }, 2500);
  }

  // ---------- data projections (the Demo's listItems/state) ----------
  function isQuickLane() { return lane === "quick"; }
  function laneTaskItems() { return snapshot.items; }
  function laneQuickItems() { return snapshot.quickCaptures.filter((item) => item.status !== "done"); }
  function listItems() { return isQuickLane() ? laneQuickItems() : laneTaskItems(); }
  function findItem(id) {
    return snapshot.items.find((item) => String(item.taskId) === String(id))
      || snapshot.quickCaptures.find((item) => String(item.taskId) === String(id))
      || null;
  }
  function row(item, { quick = false, done = false, through = false } = {}) {
    const id = esc(item.taskId);
    const title = esc(item.title);
    const overdue = item.deadlineSection === "overdue";
    const today = item.deadlineSection === "dueToday";
    const editing = !through && !done && editId === item.taskId;
    const active = !through && item.taskId === snapshot.activeTaskId;
    let dateLabel = "";
    if (overdue) dateLabel = item.deadlineDate.slice(5).split("-").map(Number).join("/");
    else if (today) dateLabel = item.deadline || "今天";
    else if (quick && item.createdAt) {
      const date = new Date(item.createdAt);
      if (Number.isFinite(date.getTime())) dateLabel = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
    }
    const label = done ? "标为未完成" : quick ? "完成速记" : "完成任务";
    const completionKind = done ? "" : item.completionKind || "";
    const completionTip = completionKind ? "点击检查完成条件 · 长按或 Shift+点击完成" : label;
    const open = `<button class="wg-icon" data-widget-open="${id}" aria-label="在主窗口打开：${title}" title="在主窗口打开">${icon("arrow")}</button>`;
    return `<li class="wg-row ${overdue ? "is-over" : ""} ${done ? "done" : ""} ${active ? "current" : ""} ${editing ? "is-editing" : ""}" ${done || through ? "" : `data-widget-row="${id}"`}>
      ${!done && !through ? `<button class="wg-grip" data-widget-drag="${id}" aria-label="调整顺序：${title}" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title="拖动排序 · Alt+↑ / ↓">${gripIcon}</button>` : ""}
      ${through ? '<span class="tcheck"></span>' : `<button class="${quick ? "wg-qicon" : "tcheck"}" data-complete-task="${id}" ${done ? 'data-reopen="true"' : ""} aria-label="${label}：${title}" title="${completionTip}" data-complete-source="widget" data-complete-kind="${esc(completionKind)}" draggable="false"${completionKind ? ` aria-description="${completionTip}"` : ""}>${quick ? `<span class="note-icon">${icon("note")}</span><span class="completion-icon">${icon("check")}</span>` : icon("check")}</button>`}
      ${editing
        ? `<input class="wg-edit-in" id="widget-title-input" data-widget-id="${id}" aria-label="修改记录标题" maxlength="240" value="${esc(editDraft)}">`
        : done || through
          ? `<span class="wg-row-title">${title}</span>`
          : `<button class="wg-row-title" data-widget12="edit" data-widget-id="${id}" title="单击改名 · 双击打开主窗口" aria-label="编辑${quick ? "速记" : "任务"}：${title}">${title}</button>`}
      <div class="wg-row-tail">
        ${dateLabel ? `<time class="wg-due ${overdue ? "over" : today ? "today" : ""}">${esc(dateLabel)}</time>` : ""}
        ${through ? "" : `<div class="wg-row-acts">
          ${overdue ? `<button class="wg-qpill" data-widget12="defer" data-widget-id="${id}" title="顺延到今天">顺延</button>` : ""}
          ${quick ? `<button class="wg-qpill" data-widget12="promote" data-widget-id="${id}">转任务</button>` : open}
          ${done ? "" : `<button class="wg-icon" data-widget12="row-menu" data-widget-id="${id}" aria-haspopup="menu" aria-label="记录操作：${title}" title="更多操作">${icon("more")}</button>`}
        </div>`}
      </div>
    </li>`;
  }

  function renderTodayWidget() {
    const through = prefs.clickThrough;
    const quick = isQuickLane() && !through;
    const tasks = laneTaskItems();
    const captures = laneQuickItems();
    const items = quick ? captures : tasks;
    const overdue = tasks.some((item) => item.deadlineSection === "overdue");
    const completed = snapshot.completedToday;
    const total = tasks.length + completed;
    const progress = total ? Math.round(completed / total * 100) : 0;
    const list = items.length ? `<ol class="wg-rows">${items.map((item) => row(item, { quick, through })).join("")}</ol>` : quick
      ? '<p class="wg-empty">暂无速记，在下方随手记录</p>'
      : completed ? `<p class="wg-clear">${icon("check")}今日已全部完成</p>` : '<p class="wg-empty">今日暂无安排</p>';
    const resize = (edge) => `<div class="wg-resize ${edge}" data-widget-resize="${edge}" role="separator" tabindex="0" aria-orientation="horizontal" aria-valuemin="150" aria-valuemax="720" aria-label="从${edge === "top" ? "顶部" : "底部"}调整浮窗高度" title="拖动调整高度 · ↑ / ↓ 微调"></div>`;
    return `<aside class="today-widget" data-widget-lane="${quick ? "quick" : "task"}" data-position="${esc(prefs.position)}" aria-label="今日任务浮窗">
      ${prefs.docked ? `<button type="button" class="wg-dock-tab" data-action="dock-widget" aria-label="今日剩余 ${tasks.length} 项，取消贴边" title="划过展开 · 点击固定">
        <span class="wg-dock-prog"><i style="height:${progress}%"></i></span>
        ${overdue ? '<span class="wg-dock-dot" title="有逾期任务"></span>' : ""}
        <span class="wg-dock-num">${tasks.length}</span><span class="wg-dock-lbl">今日</span>
      </button>` : ""}
      <header class="wg-bar" ${through ? "" : 'tabindex="0" aria-label="移动浮窗" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight" title="拖动移动 · 聚焦后方向键微调"'}>
        <div class="wg-bar-left" ${through ? "inert" : ""}>
          <button class="wg-lane-btn" data-widget-type="task" aria-label="今日待办" aria-pressed="${!quick}">今日
            ${overdue ? '<span class="over-dot" title="有逾期任务"></span>' : ""}
            <span class="cnt">${tasks.length}</span>
          </button>
          ${!through && (captures.length || quick) ? `<button class="wg-qswitch" data-widget-type="quick" aria-label="${quick ? "返回今日任务" : "查看速记"}" aria-pressed="${quick}">${icon("bolt")}<span>${captures.length}</span></button>` : ""}
        </div>
        ${through ? '<button class="wg-unlock" data-action="widget-through" title="点击或按 ⌘ / Ctrl + Shift + T 退出穿透">恢复</button>' : `<div class="wg-acts">
          <button class="wg-act-txt" data-action="widget-through" title="光标靠近自动避让 · ⌘ / Ctrl + Shift + T">穿透</button>
          <button class="wg-act-txt" data-action="dock-widget" aria-pressed="${prefs.docked}" title="${prefs.docked ? "退出贴边" : "吸附右边缘，划过自动展开"}">${prefs.docked ? "固定" : "贴边"}</button>
          <button type="button" class="wg-icon" data-action="widget-preferences" aria-label="浮窗设置" title="浮窗设置" aria-haspopup="dialog" aria-expanded="${surfaceKind === "settings"}">${settingsIcon}</button>
          <button class="wg-icon" data-action="toggle-widget" aria-label="隐藏今日浮窗" title="隐藏浮窗">${icon("close")}</button>
        </div>`}
      </header>
      ${total ? `<div class="wg-prog" role="progressbar" aria-label="今日闭环进度" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${completed}"><i style="width:${progress}%"></i></div>` : ""}
      <div class="wg-list" ${through ? "inert" : ""}>
        ${list}
        ${!quick && !through && completed ? `<button class="wg-done-bar" data-action="toggle-done" aria-expanded="${doneOpen}">今天完成 <span class="n">${completed}</span>${icon("down")}</button>
          ${doneOpen ? `<ol class="wg-rows">${snapshot.completedItems.map((item) => row(item, { done: true })).join("")}</ol>` : ""}` : ""}
      </div>
      <section class="wg-compose" aria-label="添加速记">
        <div class="wg-capture">
          <textarea id="widget-capture" rows="1" maxlength="4000" aria-label="快速记录内容" aria-describedby="widget-feedback" placeholder="+ 速记…">${esc(captureDraft())}</textarea>
          <button class="wg-send" data-widget12="submit" aria-label="保存速记" title="保存速记 (Enter)">${icon("arrow")}</button>
        </div>
        <div class="widget-compose-foot" hidden><span id="widget-feedback" role="status" aria-live="polite"></span></div>
      </section>
      ${resize("top")}${resize("bottom")}
    </aside>`;
  }

  // ---------- draft ----------
  function captureDraft() { return snapshot.captureDraft || ""; }
  function applyCaptureDraft(value) {
    const next = String(value || "");
    const input = host.querySelector("#widget-capture");
    if (!input) { snapshot.captureDraft = next; cacheDrafts({ capture: next }); return; }
    const current = input.value;
    if (next === current) { snapshot.captureDraft = next; return; }
    // The main process echoes the last published draft on every state broadcast.
    // Those echoes must never replace newer
    // text the user is still typing.
    if (next === lastPublishedDraft) { snapshot.captureDraft = current; return; }
    if (current !== lastPublishedDraft) { snapshot.captureDraft = current; return; }
    input.value = next;
    snapshot.captureDraft = next;
    cacheDrafts({ capture: next });
    resizeCapture();
  }
  function publishCaptureDraft(value) {
    lastPublishedDraft = String(value || "");
    cacheDrafts({ capture: lastPublishedDraft });
    void bridge.setPreferences({ quickCaptureDraft: lastPublishedDraft });
  }
  function persistCaptureDraft() {
    window.clearTimeout(draftSaveTimer);
    draftSaveTimer = window.setTimeout(flushCaptureDraft, 260);
  }
  function flushCaptureDraft() {
    window.clearTimeout(draftSaveTimer);
    draftSaveTimer = 0;
    const input = host.querySelector("#widget-capture");
    publishCaptureDraft((input ? input.value : snapshot.captureDraft).slice(0, 4000));
  }

  let lastRingRegion = "";
  let pointer = null;
  let screenPointer = null;
  function reportRing(inside, unlockHover = false) {
    const key = `${inside}:${unlockHover}`;
    if (key === lastRingRegion) return;
    lastRingRegion = key;
    void bridge.setRingRegion?.({ inside, unlockHover });
  }

  function containsPoint(rect, point, margin = 0) {
    return rect && point && point.x >= rect.left - margin && point.x < rect.right + margin
      && point.y >= rect.top - margin && point.y < rect.bottom + margin;
  }

  function trackRing(event) {
    if (event?.type === "mousemove" || event?.type === "pointerup") {
      screenPointer = { x: event.screenX, y: event.screenY };
      pointer = { x: event.clientX, y: event.clientY };
    } else if (event?.type === "mouseleave") {
      screenPointer = null;
      pointer = null;
    }
    if (gesture || pointerHeld) return;
    const panel = host.querySelector(".today-widget");
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    if (prefs.clickThrough) {
      const unlockHover = Boolean(containsPoint(panel.querySelector(".wg-unlock")?.getBoundingClientRect(), pointer));
      panel.classList.toggle("is-dodging", !unlockHover && Boolean(containsPoint(rect, pointer, 6)));
      reportRing(Boolean(containsPoint(rect, pointer)), unlockHover);
      return;
    }
    panel.classList.remove("is-dodging");
    if (prefs.docked) {
      // The untransformed bounds remain stable while the visible panel slides.
      const expanded = {
        left: panel.offsetLeft, right: panel.offsetLeft + panel.offsetWidth,
        top: rect.top, bottom: rect.bottom,
      };
      const hit = dockOpen ? expanded : panel.querySelector(".wg-dock-tab")?.getBoundingClientRect();
      dockOpen = Boolean(containsPoint(hit, pointer));
      panel.classList.toggle("is-dock-open", dockOpen);
      const tab = panel.querySelector(".wg-dock-tab");
      const collapsed = getComputedStyle(tab).visibility !== "hidden";
      reportRing(pointer ? Boolean(containsPoint(collapsed ? tab.getBoundingClientRect() : rect, pointer)) || dockOpen : false);
      return;
    }
    reportRing(pointer ? Boolean(containsPoint(rect, pointer)) : !event);
  }

  function hasActiveTextEditor() {
    return ["widget-capture", "widget-title-input"].includes(document.activeElement?.id);
  }

  function setTextEditing(enabled) {
    window.clearTimeout(editingReleaseTimer);
    editingReleaseTimer = 0;
    if (enabled) { void bridge.setEditing?.(true, composing); return; }
    editingReleaseTimer = window.setTimeout(() => {
      editingReleaseTimer = 0;
      if (!composing && !hasActiveTextEditor()) void bridge.setEditing?.(false);
    }, 320);
  }

  function resizeCapture() {
    const input = host.querySelector("#widget-capture");
    if (!input) return;
    const scrollTop = input.scrollTop;
    input.style.height = "18px";
    input.style.height = Math.max(18, Math.min(58, input.scrollHeight)) + "px";
    input.scrollTop = scrollTop;
  }

  // ---------- appearance + window framing ----------
  function applyAppearance() {
    const appearance = snapshot.appearance && typeof snapshot.appearance === "object" ? snapshot.appearance : {};
    root.dataset.theme = appearance.theme === "dark" ? "dark" : "light";
    root.dataset.zhFont = appearance.zhFont || "heiti";
    root.dataset.enFont = appearance.enFont || "inter";
    root.style.setProperty("--sans", appearance.sans || '"TaskTrack English Inter","TaskTrack Chinese Heiti",-apple-system,BlinkMacSystemFont,sans-serif');
    root.style.setProperty("--font-scale", String(appearance.fontScale || "1"));
    const panel = host.querySelector(".today-widget");
    if (panel) {
      panel.dataset.position = prefs.position;
      panel.classList.toggle("fade-soft", prefs.fadeMode === "soft");
      panel.classList.toggle("fade-ultra", prefs.fadeMode === "ultra");
      panel.classList.toggle("is-through", prefs.clickThrough);
      panel.classList.toggle("is-docked", prefs.docked);
      panel.classList.toggle("is-dock-open", prefs.docked && dockOpen);
      panel.classList.toggle("is-pinned-open", Boolean(surfaceKind));
      panel.classList.toggle("is-sized", !prefs.clickThrough && !prefs.autoHeight);
      panel.style.height = !prefs.clickThrough && !prefs.autoHeight ? prefs.height + "px" : "";
    }
  }

  // The window is sized to the panel plus the ring that carries the Demo's
  // shadow, so the renderer is the single source of truth for the content box.
  function fit() {
    if (fitFrame) return;
    fitFrame = window.requestAnimationFrame(() => {
      fitFrame = 0;
      const panel = host.querySelector(".today-widget");
      if (!panel) return;
      void bridge.fit?.({ height: Math.round(panel.offsetHeight) });
    });
  }

  function applyWindowState(value) {
    const next = value && typeof value === "object" ? value : {};
    const position = ["top-left", "top-right", "bottom-left", "bottom-right", "custom"].includes(next.position) ? next.position : "top-right";
    prefs = {
      position,
      fadeMode: ["soft", "ultra"].includes(next.fadeMode) ? next.fadeMode : "off",
      docked: next.docked === true,
      clickThrough: next.clickThrough === true,
      launchWithApp: next.launchWithApp !== false,
      autoHeight: next.autoHeight !== false,
      height: Number.isFinite(Number(next.height)) ? Number(next.height) : 0,
      customBounds: next.customBounds || null,
    };
  }

  function render() {
    if (gesture || pointerHeld) { pendingBlurRender = true; return; }
    const active = document.activeElement;
    const inputId = active?.id;
    const selection = inputId === "widget-title-input" ? [active.selectionStart, active.selectionEnd] : null;
    const currentWidget = host.querySelector(".today-widget");
    if (currentWidget) scrollByType[currentWidget.dataset.widgetLane] = currentWidget.querySelector(".wg-list").scrollTop;
    if (inputId === "widget-capture") snapshot.captureDraft = active.value;
    const titleInput = host.querySelector("#widget-title-input");
    if (editId && titleInput) editDraft = titleInput.value;
    if (editId && !findItem(editId)) editId = "";
    pendingBlurRender = false;

    if (currentWidget) {
      const template = document.createElement("template");
      template.innerHTML = renderTodayWidget();
      const nextWidget = template.content.firstElementChild;
      currentWidget.dataset.widgetLane = nextWidget.dataset.widgetLane;
      // Preserve the live composer across snapshots and preference echoes so
      // IME, undo, caret and the unsent draft keep their identity.
      for (const next of [...nextWidget.children]) {
        const current = [...currentWidget.children].find((child) => child.className === next.className || (
          next.classList.contains("wg-list") && child.classList.contains("wg-list")
        ));
        if (current?.matches(".wg-bar") && !current.isEqualNode(next)) {
          // Keep the header attached while the row count or controls change.
          for (const name of current.getAttributeNames()) {
            if (!next.hasAttribute(name)) current.removeAttribute(name);
          }
          for (const { name, value } of next.attributes) current.setAttribute(name, value);
          if (!current.firstElementChild.isEqualNode(next.firstElementChild)) {
            current.firstElementChild.replaceWith(next.firstElementChild);
          }
          if (!current.lastElementChild.isEqualNode(next.lastElementChild)) {
            current.lastElementChild.replaceWith(next.lastElementChild);
          }
        } else if (current && !current.matches(".wg-compose, .wg-resize") && !current.isEqualNode(next)) {
          current.replaceWith(next);
        } else if (!current) {
          const following = next.nextElementSibling;
          const before = following && [...currentWidget.children].find((child) => child.className === following.className);
          currentWidget.insertBefore(next, before || null);
        }
      }
      if (!prefs.docked) currentWidget.querySelector(".wg-dock-tab")?.remove();
      if (!snapshot.completedToday && !snapshot.items.length) currentWidget.querySelector(".wg-prog")?.remove();
    } else {
      host.innerHTML = renderTodayWidget();
    }

    applyAppearance();
    resizeCapture();
    syncSubmitState();
    syncCaptureFeedback();
    fit();
    if (!active?.isConnected && !surfaceKind && document.hasFocus()) {
      const focusAttrs = ["data-action", "data-widget-type", "data-widget12", "data-widget-id", "data-widget-drag", "data-widget-open"];
      const selector = focusAttrs.filter((attr) => active?.hasAttribute(attr))
        .map((attr) => `[${attr}="${CSS.escape(active.getAttribute(attr))}"]`).join("");
      const focus = selection ? host.querySelector("#widget-title-input") : selector ? host.querySelector(selector) : null;
      focus?.focus({ preventScroll: true });
      if (selection) focus?.setSelectionRange(...selection);
    }
    const body = host.querySelector(".wg-list");
    body.scrollTop = scrollByType[host.querySelector(".today-widget").dataset.widgetLane] || 0;
    trackRing();
  }

  // ---------- inline rename ----------
  async function finishRename(save = true, draw = true) {
    const input = host.querySelector("#widget-title-input");
    if (!editId || renaming || composing) return;
    const id = editId;
    const item = findItem(id);
    const title = String((input ? input.value : editDraft) || "").trim();
    if (save && !title) { showToast("标题不能为空，请修改后重试", true); input?.focus(); return; }
    if (save && item && title !== item.title) {
      renaming = true;
      if (input) input.readOnly = true;
      let result;
      try { result = await bridge.updateTaskTitle({ taskId: String(id), title }); }
      catch { result = { success: false }; }
      renaming = false;
      if (!result?.success) {
        if (input) input.readOnly = false;
        showToast("标题保存失败，修改仍在，可重试", true);
        input?.focus({ preventScroll: true });
        return;
      }
      showToast("已同步修改");
    }
    editId = "";
    cacheDrafts({ rename: null });
    if (queuedSnapshot) { const next = queuedSnapshot; queuedSnapshot = null; applySnapshot(next); }
    if (draw) {
      render();
      host.querySelector('[data-widget12="edit"][data-widget-id="' + CSS.escape(String(id)) + '"]')?.focus({ preventScroll: true });
    }
  }

  async function edit(item) {
    if (!item) return;
    switchingToEdit = true;
    try {
      await finishRename(true, false);
      if (editId || renaming) return;
      editId = item.taskId;
      editDraft = item.title;
      render();
      const input = host.querySelector("#widget-title-input");
      input?.focus({ preventScroll: true });
      input?.select();
    } finally {
      switchingToEdit = false;
    }
  }

  function openRecord(id) {
    finishRename(true, false);
    void bridge.openMain(String(id));
  }

  async function submit(forceToday = false) {
    if (prefs.clickThrough || submitting || composing) return;
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = 0;
      toastHost.innerHTML = "";
    }
    const input = host.querySelector("#widget-capture");
    const text = input ? input.value : captureDraft();
    const lines = String(text).replaceAll("\r", "").split("\n");
    const title = String(lines.shift() || "").trim();
    if (!title || title.length > 240) {
      feedback = !title ? "请输入第一行标题" : "标题最多 240 字，可将详情放在下一行";
      feedbackType = "error";
      render();
      host.querySelector("#widget-capture")?.focus({ preventScroll: true });
      return;
    }
    const description = lines.join("\n").trim();
    finishRename(true, false);
    flushCaptureDraft();
    submitting = true;
    feedback = "";
    feedbackType = "";
    render();
    let result;
    try { result = await bridge.createTask({ title, description, addToToday: forceToday === true }); }
    catch { result = { success: false }; }
    submitting = false;
    if (!result?.success) {
      feedback = result?.code === "INVALID_TITLE" ? "请输入第一行标题" : "速记保存失败，请稍后重试";
      feedbackType = "error";
      render();
      return;
    }
    snapshot.captureDraft = "";
    publishCaptureDraft("");
    const cleared = host.querySelector("#widget-capture");
    if (cleared) cleared.value = "";
    feedback = "";
    feedbackType = "";
    if(forceToday)showToast("已加入今日任务");
    render();
    host.querySelector("#widget-capture")?.focus({ preventScroll: true });
  }

  // ---------- ordering / transfer ----------
  async function moveItem(id, targetLane, anchor = null, position = "after") {
    const item = findItem(id);
    if (!item) return false;
    const sourceLane = isQuickLane() ? lane : (laneQuickItems().some((entry) => String(entry.taskId) === String(id)) ? "quick" : "task");
    const result = await bridge.moveItem({
      taskId: String(id),
      sourceLane,
      targetLane,
      targetTaskId: anchor ? String(anchor) : "",
      position,
    });
    if (!result?.success && result?.code !== "BOUNDARY") {
      showToast("顺序调整失败，请稍后重试");
      return false;
    }
    return true;
  }

  async function stepItem(id, delta) {
    const task = findItem(id);
    const items = isQuickLane() ? listItems() : listItems().filter((item) => item.deadlineSection === task?.deadlineSection);
    const index = items.findIndex((item) => String(item.taskId) === String(id));
    if (index < 0) return;
    if (!items[index + delta]) { showToast(delta < 0 ? "已经是第一项" : "已经是最后一项"); return; }
    const result = await bridge.reorderItem({ taskId: String(id), lane: isQuickLane() ? "quick" : "task", direction: delta });
    if (!result?.success) { showToast("顺序调整失败，请稍后重试"); return; }
    render();
    host.querySelector('[data-widget-drag="' + CSS.escape(String(id)) + '"]')?.focus({ preventScroll: true });
    showToast("顺序已同步");
  }

  // ---------- surfaces (settings / row menu / promote / delete) ----------
  function anchorOf(element) {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  }
  function panelRect() {
    const panel = host.querySelector(".today-widget");
    if (!panel) return null;
    const rect = panel.getBoundingClientRect();
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  }
  function openSurface(kind, taskId, trigger) {
    void bridge.openSurface({
      kind,
      taskId: taskId ? String(taskId) : "",
      anchor: anchorOf(trigger),
      panel: panelRect(),
    });
  }

  // ---------- gestures (ported from loop-widget-phase13.js) ----------
  function clearDrop() {
    host.querySelectorAll(".wg-drop-before,.wg-drop-after,.wg-tab-drop").forEach((el) => el.classList.remove("wg-drop-before", "wg-drop-after", "wg-tab-drop"));
  }

  function dropTarget(x, y) {
    const hit = document.elementFromPoint(x, y);
    const tab = hit?.closest("[data-widget-type]");
    if (tab) return { lane: tab.dataset.widgetType, id: null, position: "after", el: tab };
    const rowEl = hit?.closest("[data-widget-row]");
    if (rowEl) {
      if (String(rowEl.dataset.widgetRow) === String(gesture.id)) return null;
      if (gesture.lane === "task" && findItem(gesture.id)?.deadlineSection !== findItem(rowEl.dataset.widgetRow)?.deadlineSection) return null;
      const rect = rowEl.getBoundingClientRect();
      return { lane: gesture.lane, id: rowEl.dataset.widgetRow, position: y < rect.top + rect.height / 2 ? "before" : "after", el: rowEl };
    }
    const body = hit?.closest(".wg-list");
    if (!body) return null;
    const last = gesture.lane === "task"
      ? laneTaskItems().findLast((item) => item.taskId !== gesture.id && item.deadlineSection === findItem(gesture.id)?.deadlineSection)
      : laneQuickItems().findLast((item) => item.taskId !== gesture.id);
    return last ? { lane: gesture.lane, id: last.taskId, position: "after", el: null } : null;
  }

  function updateDrop() {
    clearDrop();
    gesture.drop = dropTarget(gesture.x, gesture.y);
    const drop = gesture.drop;
    if (drop?.el) drop.el.classList.add(drop.el.hasAttribute("data-widget-type") ? "wg-tab-drop" : drop.position === "before" ? "wg-drop-before" : "wg-drop-after");
  }

  function autoScroll() {
    if (!gesture || gesture.kind !== "row" || !gesture.moved) return;
    const body = host.querySelector(".wg-list");
    if (!body) return;
    const rect = body.getBoundingClientRect();
    const inside = gesture.x >= rect.left && gesture.x <= rect.right && gesture.y >= rect.top - 20 && gesture.y <= rect.bottom + 20;
    if (inside) {
      const direction = gesture.y < rect.top + 24 ? -1 : gesture.y > rect.bottom - 24 ? 1 : 0;
      if (direction) { body.scrollTop += direction * 7; updateDrop(); }
    }
    scrollFrame = window.requestAnimationFrame(autoScroll);
  }

  function endGesture(cancel = false) {
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    window.cancelAnimationFrame(scrollFrame);
    if (g.moveFrame) window.cancelAnimationFrame(g.moveFrame);
    if (!cancel && g.kind === "move" && g.movePoint) void bridge.move(g.movePoint);
    clearDrop();
    host.querySelector(".today-widget")?.classList.remove("wg-moving", "wg-resizing", "wg-sorting");
    host.querySelector('[data-widget-row="' + CSS.escape(String(g.id)) + '"]')?.classList.remove("wg-drag-source");
    document.body.classList.remove("wg-gesture");
    if (g.el?.hasPointerCapture?.(g.pointerId)) g.el.releasePointerCapture(g.pointerId);
    if (g.moved) suppressClickUntil = performance.now() + 400;
    if (!cancel && g.kind === "row" && g.moved && g.drop) {
      void moveItem(g.id, g.drop.lane, g.drop.id, g.drop.position).then((ok) => {
        if (!ok) return;
        render();
        showToast(g.drop.lane === g.lane ? "顺序已同步" : g.drop.lane === "task" ? "已加入今日任务，原内容保留" : "已移到速记，原内容保留");
      });
    }
  }

  function updateResize(edge, delta, start) {
    // IPC accepts native window height, including the shadow ring. Screen
    // coordinates stay stable when resizing from the top moves that window.
    // The main process owns work-area and minimum/maximum clamping.
    sendResize(start.height + (edge === "top" ? -delta : delta), edge);
  }

  let resizeFrame = 0;
  let pendingResizeHeight = 0;
  function sendResize(height, edge) {
    pendingResizeHeight = height;
    if (resizeFrame) return;
    resizeFrame = window.requestAnimationFrame(() => {
      resizeFrame = 0;
      void bridge.resize({ height: pendingResizeHeight, edge });
    });
  }

  function syncCaptureFeedback() {
    const status = host.querySelector("#widget-feedback");
    if (!status) return;
    status.textContent = feedback;
    status.className = feedbackType;
    status.parentElement.hidden = !feedback;
  }

  // ---------- capture submit button state ----------
  function syncSubmitState() {
    const input = host.querySelector("#widget-capture");
    const button = host.querySelector('[data-widget12="submit"]');
    if (button && input) {
      button.disabled = submitting || !input.value.trim();
      button.setAttribute("aria-label", submitting ? "正在保存速记" : "保存速记");
      button.title = submitting ? "正在保存速记" : "保存速记";
    }
    if (input) {
      input.readOnly = submitting;
      host.querySelector(".today-widget")?.classList.toggle("has-draft", Boolean(input.value.trim()));
    }
    host.querySelector(".wg-capture")?.setAttribute("aria-busy", String(submitting));
  }

  // ---------- events ----------
  window.addEventListener("pointerdown", (event) => {
    pointerHeld = true;
    if (event.button !== 0) return;
    // Menus are non-modal: the same pointer gesture dismisses the native panel
    // and operates the chosen widget control. Only deletion keeps a barrier.
    const settingsToggle = surfaceKind === "settings" && event.target.closest('[data-action="widget-preferences"]');
    if (surfaceKind && !settingsToggle) {
      if (surfaceKind === "delete") {
        event.preventDefault();
        event.stopImmediatePropagation();
        void bridge.closeSurface({ reason: "outside" });
        return;
      }
      void bridge.closeSurface({ reason: "outside" });
    }
    const handle = event.target.closest("[data-widget-drag]");
    const resize = event.target.closest("[data-widget-resize]");
    const header = !prefs.clickThrough && !event.target.closest("button") && event.target.closest(".wg-bar");
    if (!handle && !resize && !header) return;
    finishRename(true, false);
    const widget = host.querySelector(".today-widget");
    if (!widget) return;
    const el = handle || resize || header;
    gesture = {
      kind: handle ? "row" : resize ? "resize" : "move",
      id: handle ? handle.dataset.widgetDrag : null,
      lane: isQuickLane() ? "quick" : "task",
      edge: resize?.dataset.widgetResize,
      el,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startScreenY: event.screenY,
      x: event.clientX,
      y: event.clientY,
      start: { height: window.innerHeight },
      moveOffset: header ? { x: event.screenX - window.screenX, y: event.screenY - window.screenY } : null,
      moved: false,
      drop: null,
    };
    el.setPointerCapture(event.pointerId);
    event.preventDefault();
  }, true);

  window.addEventListener("mousemove", trackRing, true);
  document.documentElement.addEventListener("mouseleave", trackRing);
  window.addEventListener("focus", () => {
    if (!prefs.docked && !prefs.clickThrough && !pointer) reportRing(true);
  });

  window.addEventListener("pointermove", (event) => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const g = gesture;
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    if (!g.moved && Math.hypot(dx, dy) < 6) return;
    event.preventDefault();
    g.x = event.clientX;
    g.y = event.clientY;
    if (!g.moved) {
      g.moved = true;
      document.body.classList.add("wg-gesture");
      const widget = host.querySelector(".today-widget");
      widget?.classList.add(g.kind === "row" ? "wg-sorting" : g.kind === "resize" ? "wg-resizing" : "wg-moving");
      if (g.kind === "row") {
        host.querySelector('[data-widget-row="' + CSS.escape(String(g.id)) + '"]')?.classList.add("wg-drag-source");
        autoScroll();
      }
    }
    if (g.kind === "row") updateDrop();
    if (g.kind === "resize") updateResize(g.edge, event.screenY - g.startScreenY, g.start);
    if (g.kind === "move") {
      const screenX = Math.round(event.screenX);
      const screenY = Math.round(event.screenY);
      g.movePoint = { x: Math.round(screenX - g.moveOffset.x), y: Math.round(screenY - g.moveOffset.y), screenX, screenY };
      if (!g.moveFrame) g.moveFrame = window.requestAnimationFrame(() => {
        g.moveFrame = 0;
        void bridge.move(g.movePoint);
        g.movePoint = null;
      });
    }
  }, true);

  window.addEventListener("pointerup", (event) => {
    pointerHeld = false;
    if (pendingBlurRender) window.setTimeout(() => { if (pendingBlurRender) render(); }, 0);
    if (gesture?.pointerId === event.pointerId) endGesture();
    trackRing(event);
  }, true);

  window.addEventListener("pointercancel", () => {
    pointerHeld = false;
    endGesture(true);
    if (pendingBlurRender) render();
  });
  window.addEventListener("blur", () => {
    pointerHeld = false;
    endGesture(true);
    if (pendingBlurRender) render();
    flushCaptureDraft();
  });
  window.addEventListener("beforeunload", () => {
    flushCaptureDraft();
    if (editId) cacheDrafts({ rename: { id: editId, value: host.querySelector("#widget-title-input")?.value || editDraft, lane } });
  });
  document.addEventListener("compositionstart", () => {
    composing = true;
    if (hasActiveTextEditor()) setTextEditing(true);
  });
  document.addEventListener("compositionend", () => {
    composing = false;
    if (hasActiveTextEditor()) setTextEditing(true);
    else setTextEditing(false);
  });
  window.addEventListener("resize", () => {
    if (screenPointer) pointer = { x: screenPointer.x - window.screenX, y: screenPointer.y - window.screenY };
    applyAppearance();
    resizeCapture();
    fit();
    trackRing();
  });

  window.addEventListener("contextmenu", (event) => {
    const rowEl = event.target.closest(".today-widget [data-widget-row]");
    if (!rowEl || event.target.closest("input,textarea")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    endGesture(true);
    const trigger = rowEl.querySelector('[data-widget12="row-menu"]');
    openSurface("row-menu", rowEl.dataset.widgetRow, trigger || rowEl);
  }, true);

  function cancelPendingEdit() { window.clearTimeout(editTimer); recentTitleClick = null; }

  window.addEventListener("click", (event) => {
    if (performance.now() < suppressClickUntil && event.target.closest(".today-widget")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const titleTarget = event.target.closest('[data-widget12="edit"],#widget-title-input');
    if (event.detail > 0 && titleTarget && recentTitleClick?.id === String(titleTarget.dataset.widgetId) && performance.now() - recentTitleClick.time <= 500) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const id = recentTitleClick.id;
      cancelPendingEdit();
      openRecord(id);
      return;
    }
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    if (button.dataset.widgetOpen) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openRecord(button.dataset.widgetOpen);
      return;
    }
    // The quick-capture count toggles the lane. The Today title returns to tasks.
    if (button.dataset.widgetType) {
      cancelPendingEdit();
      finishRename(true, false);
      const next = button.dataset.widgetType === "quick" && !isQuickLane() ? "quick" : "task";
      if (next !== lane) { lane = next; render(); }
      return;
    }
    const action = button.dataset.action || button.dataset.widget12;
    if (!action) return;
    if (action === "toggle-widget") {
      cancelPendingEdit();
      finishRename(true, false);
      void bridge.hide();
      return;
    }
    if (action === "dock-widget") {
      void bridge.setPreferences({ docked: !prefs.docked });
      return;
    }
    if (action === "widget-through") {
      cancelPendingEdit();
      void bridge.setPreferences({ clickThrough: !prefs.clickThrough });
      return;
    }
    if (action === "toggle-done") {
      doneOpen = !doneOpen;
      render();
      return;
    }
    if (button.dataset.action === "widget-preferences") {
      event.preventDefault();
      event.stopImmediatePropagation();
      openSurface("settings", "", button);
      return;
    }
    if (action === "row-menu") {
      event.preventDefault();
      event.stopImmediatePropagation();
      openSurface("row-menu", button.dataset.widgetId, button);
      return;
    }
    if (action === "submit") { event.preventDefault(); event.stopImmediatePropagation(); void submit(false); return; }
    if (action === "edit") {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelPendingEdit();
      const id = button.dataset.widgetId;
      if (event.detail === 0) edit(findItem(id));
      else {
        recentTitleClick = { id: String(id), time: performance.now() };
        editTimer = window.setTimeout(() => {
          if (recentTitleClick?.id === String(id) && host.querySelector('[data-widget12="edit"][data-widget-id="' + CSS.escape(String(id)) + '"]')) edit(findItem(id));
        }, 220);
      }
      return;
    }
    if (action === "defer") {
      event.preventDefault();
      void bridge.deferTask(button.dataset.widgetId).then((result) => {
        showToast(result?.success ? "已顺延到今天" : "顺延失败，请稍后重试", !result?.success);
      });
      return;
    }
    if (action === "promote") openSurface("promote", button.dataset.widgetId, button);
  }, true);

  window.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229 || composing) return;
    if (event.key === "Escape" && gesture) { event.preventDefault(); event.stopImmediatePropagation(); endGesture(true); return; }
    if (event.key === "Escape" && surfaceKind) { void bridge.closeSurface({ reason: "escape" }); return; }
    const handle = event.target.closest("[data-widget-drag]");
    const resize = event.target.closest("[data-widget-resize]");
    if (handle && event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void stepItem(handle.dataset.widgetDrag, event.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && event.target.closest(".today-widget [data-widget-row]")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const rowEl = event.target.closest("[data-widget-row]");
      openSurface("row-menu", rowEl.dataset.widgetRow, rowEl.querySelector('[data-widget12="row-menu"]') || rowEl);
      return;
    }
    if (resize && ["ArrowUp", "ArrowDown", "Home"].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const edge = resize.dataset.widgetResize;
      if (event.key === "Home") void bridge.resize({ height: 0, edge, reset: true });
      else updateResize(edge, (event.key === "ArrowUp" ? -1 : 1) * (event.shiftKey ? 40 : 10), { height: window.innerHeight });
      host.querySelector('[data-widget-resize="' + edge + '"]')?.focus({ preventScroll: true });
      return;
    }
    if (event.target.matches(".today-widget .wg-bar") && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const step = event.shiftKey ? 40 : 10;
      void bridge.nudge({
        dx: event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0,
        dy: event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0,
      });
      return;
    }
    if (event.target.id === "widget-capture") {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) void submit(event.metaKey || event.ctrlKey);
      }
    } else if (event.target.id === "widget-title-input") {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.key === "Escape" || (!event.shiftKey && !event.altKey && !event.repeat)) finishRename(event.key === "Enter");
      }
    }
  }, true);

  document.addEventListener("input", (event) => {
    if (event.target.id === "widget-capture") {
      snapshot.captureDraft = event.target.value;
      cacheDrafts({ capture: event.target.value });
      feedback = "";
      feedbackType = "";
      persistCaptureDraft();
      syncSubmitState();
      syncCaptureFeedback();
      resizeCapture();
      fit();
    }
    if (event.target.id === "widget-title-input") {
      editDraft = event.target.value;
      cacheDrafts({ rename: { id: editId, value: editDraft, lane } });
    }
  });

  document.addEventListener("focusout", async (event) => {
    if (event.target.id === "widget-capture" || event.target.id === "widget-title-input") setTextEditing(false);
    if (event.target.id !== "widget-title-input" || !editId) return;
    if (!document.hasFocus() || composing || renaming) return;
    await finishRename(true, false);
    if (editId) return;
    if (pointerHeld) pendingBlurRender = true;
    else render();
  });

  window.addEventListener("focusin", (event) => {
    if (!switchingToEdit && !event.target.closest('[data-widget12="edit"],#widget-title-input')) cancelPendingEdit();
  });

  window.addEventListener("pointerdown", (event) => {
    if (!event.target.closest('[data-widget12="edit"],#widget-title-input')) cancelPendingEdit();
  }, true);

  host.addEventListener("focusin", () => setTextEditing(hasActiveTextEditor()));

  async function completeTask(taskId, reopen, force = false) {
    if (completingTaskId) return;
    const item = reopen ? snapshot.completedItems.find((entry) => entry.taskId === taskId) : findItem(taskId);
    if (!item) return;
    completingTaskId = String(taskId);
    const rowEl = host.querySelector('[data-widget-row="' + CSS.escape(String(taskId)) + '"]');
    rowEl?.classList.add("is-completing");
    let result;
    try { result = await bridge.completeTask({ taskId, reopen, force }); }
    catch { result = { success: false }; }
    completingTaskId = "";
    rowEl?.classList.remove("is-completing");
    if (queuedSnapshot && !editId) {
      const next = queuedSnapshot;
      queuedSnapshot = null;
      applySnapshot(next);
    }
    if (result?.success) {
      showToast(reopen ? `已重新打开「${item.title}」` : `${taskCompletionMessage(result)}「${item.title}」`);
      return;
    }
    if (result?.code === "CONCLUSION_REQUIRED") showToast("请先补充结论，已在主窗口打开该任务");
    else if (result?.code === "FLOW_INCOMPLETE") showToast("请先完成全部处理流节点，已在主窗口打开该任务");
    else showToast("任务状态未更新，请稍后重试");
    render();
  }

  bindTaskCompletionHold((button) => void completeTask(button.dataset.completeTask, false, true));
  document.addEventListener("click", (event) => {
    const check = event.target.closest("[data-complete-task]");
    if (!check) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void completeTask(check.dataset.completeTask, check.dataset.reopen === "true", event.shiftKey);
  }, true);

  // ---------- bridge wiring ----------
  function applySnapshot(value) {
    const next = value && typeof value === "object" ? value : {};
    const draft = Object.prototype.hasOwnProperty.call(next, "captureDraft") ? next.captureDraft : snapshot.captureDraft;
    snapshot = {
      date: String(next.date || ""),
      activeTaskId: String(next.activeTaskId || ""),
      completedToday: Number(next.completedToday) || 0,
      completedItems: Array.isArray(next.completedItems) ? next.completedItems : [],
      appearance: next.appearance && typeof next.appearance === "object" ? next.appearance : {},
      items: Array.isArray(next.items) ? next.items : [],
      quickCaptures: Array.isArray(next.quickCaptures) ? next.quickCaptures : [],
      groups: Array.isArray(next.groups) ? next.groups : [],
      captureDraft: String(draft == null ? "" : draft),
    };
    applyAppearance();
    applyCaptureDraft(snapshot.captureDraft);
    // The widget can boot before the main renderer publishes its first rows.
    // Restore the name once its real record arrives, rather than discarding it
    // against the transient empty startup snapshot.
    if (pendingRenameDraft && findItem(pendingRenameDraft.id)) {
      editId = String(pendingRenameDraft.id);
      editDraft = String(pendingRenameDraft.value || "").slice(0, 240);
      lane = pendingRenameDraft.lane === "quick" ? "quick" : "task";
      pendingRenameDraft = null;
    }
    render();
  }

  bridge.onSnapshot?.((value) => {
    if (completingTaskId || editId) {
      queuedSnapshot = value;
      if (value?.appearance) { snapshot.appearance = value.appearance; applyAppearance(); }
      return;
    }
    applySnapshot(value);
  });

  bridge.onState?.((value) => {
    const before = prefs;
    applyWindowState(value);
    const modeChanged = before.docked !== prefs.docked || before.clickThrough !== prefs.clickThrough;
    if (modeChanged || value?.visible === false) {
      dockOpen = false;
      lastRingRegion = "";
      pointer = null;
      screenPointer = null;
    }
    if (value && Object.prototype.hasOwnProperty.call(value, "quickCaptureDraft")) {
      const draft = String(value.quickCaptureDraft || "");
      if (restoringCapture === null || draft === restoringCapture) {
        restoringCapture = null;
        applyCaptureDraft(draft);
      }
    }
    // A state broadcast also carries echoes of what this window just published
    // (draft, size, position). Only a real appearance change may rebuild the
    // DOM: rebuilding while the user types would drop the caret and break IME.
    if (modeChanged || !host.querySelector(".today-widget")) render();
    else {
      applyAppearance();
      if (before.autoHeight !== prefs.autoHeight || before.height !== prefs.height) resizeCapture();
      fit();
    }
  });

  bridge.onSurface?.((value) => {
    const kind = value && value.open === true ? String(value.kind || "") : "";
    if (kind === surfaceKind) return;
    if (kind && !surfaceKind) focusBeforeSurface = document.activeElement;
    const previousFocus = focusBeforeSurface;
    if (!kind) focusBeforeSurface = null;
    surfaceKind = kind;
    applyAppearance();
    trackRing();
    // A delayed close notification may arrive after the next rename began.
    // Updating the surface state must not detach or blur that newer editor.
    host.querySelector('[data-action="widget-preferences"]')?.setAttribute("aria-expanded", String(kind === "settings"));
    host.querySelector("[data-surface-barrier]")?.remove();
    if (kind === "delete") host.insertAdjacentHTML("beforeend", '<div class="dialog-backdrop" data-surface-barrier></div>');
    if (!kind && value?.returnFocus && !editId && document.hasFocus()) {
      const active = document.activeElement;
      // Native close notification can arrive after the user has moved on.
      if (active && active !== document.body && active !== previousFocus) return;
      const selector = String(value.returnFocus || "");
      const target = selector ? host.querySelector(selector) : null;
      target?.focus({ preventScroll: true });
    }
  });

  bridge.onToast?.((value) => {
    const message = value && typeof value.message === "string" ? value.message : "";
    if (message) showToast(message);
  });

  bridge.onBeginRename?.((value) => {
    const taskId = value?.taskId;
    if (!taskId) return;
    const item = findItem(taskId);
    if (item) edit(item);
  });

  bridge.onFocusReturn?.((value) => {
    if (editId) return;
    const selector = String(value?.selector || "");
    const target = selector ? host.querySelector(selector) : null;
    (target || host.querySelector(".today-widget"))?.focus?.({ preventScroll: true });
  });

  // ---------- boot ----------
  void bridge.getState().then((state) => {
    applyWindowState(state);
    if (state && Object.prototype.hasOwnProperty.call(state, "quickCaptureDraft")) snapshot.captureDraft = String(state.quickCaptureDraft || "");
    const initial = state?.snapshot && typeof state.snapshot === "object" ? state.snapshot : {};
    lane = state?.snapshot?.lane === "quick" ? "quick" : "task";
    const drafts = readDrafts();
    if (typeof drafts.capture === "string") {
      snapshot.captureDraft = drafts.capture.slice(0, 4000);
      if (snapshot.captureDraft !== String(state?.quickCaptureDraft || "")) {
        restoringCapture = snapshot.captureDraft;
        publishCaptureDraft(snapshot.captureDraft);
      }
    }
    pendingRenameDraft = drafts.rename || null;
    applySnapshot(initial);
  });
})();
