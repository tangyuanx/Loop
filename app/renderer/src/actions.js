// ============================================================
// Loop -- shell interaction layer
//
// Implements the Demo's interactions on top of the production business
// functions. Everything here is presentation + delegation: no data model,
// storage or IPC contract is changed.
//
// Ported from prototypes/baseline/loop-plane-phase15-frozen/:
//   loop-plane-phase1.html  (overlay surfaces, status menu, node operations,
//                            title editor, combined filter, update panel)
//   loop-flow-phase11.js    (progress locator, path menu, reading mode)
// ============================================================

const SHELL_STATUS_HINTS = {
  todo: "等待继续推进",
  review: "等待确认或外部反馈",
  done: "本步骤已完成",
};

// ------------------------------------------------------------
// Overlay plumbing (#overlay lives outside #root, like the Demo)
// ------------------------------------------------------------

function shellOverlay() {
  return document.querySelector("#overlay");
}

/**
 * Demo phase 16: every property panel shares one compact frame — a 340px
 * surface with a 取消 action next to 保存 and viewport clamping.
 */
function shellPanelFinish(form) {
  if (!form) return form;
  form.classList.add("entry16-panel");
  const footer = form.querySelector("footer");
  if (footer && !footer.querySelector('[data-action="close-dialog"]')) {
    footer.insertAdjacentHTML("afterbegin", '<button class="button" type="button" data-action="close-dialog">取消</button>');
  }
  const width = 340;
  form.style.width = `${width}px`;
  const left = Number.parseFloat(form.style.left);
  const top = Number.parseFloat(form.style.top);
  if (Number.isFinite(left)) form.style.left = `${Math.max(12, Math.min(left, innerWidth - width - 12))}px`;
  if (Number.isFinite(top)) form.style.top = `${Math.max(12, Math.min(top, innerHeight - 50 - form.offsetHeight))}px`;
  return form;
}

function shellSurfaceHeader(title, icon = "") {
  return `<header class="dialog-head">${icon ? shellIcon(icon, "i") : ""}<h2>${esc(title)}</h2><button type="button" class="icon-button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></header>`;
}

let shellOverlayOrigin = null;

function shellFocusReference(element) {
  if (!element || element === document.body) return null;
  const keys = ["data-action", "data-task-id", "data-node-id", "data-group-id", "data-note-id", "data-key", "data-wb-action",
    "data-kn-action", "data-kn-layout", "data-kn-document", "data-kn-row-menu", "data-manage24", "data-bulk-action", "data-complete-source",
    "data-resource-action", "data-resource-tab", "data-resource-title"];
  const identity = keys.filter(key => element.hasAttribute?.(key))
    .map(key => `[${key}="${CSS.escape(element.getAttribute(key))}"]`).join("");
  const pane = element.closest?.(".knowledge-pane[data-task-id]");
  const scope = element.closest?.(".lt-float-sheet") ? ".lt-float-sheet "
    : pane ? `.knowledge-pane[data-task-id="${CSS.escape(pane.dataset.taskId)}"] ` : "";
  const selector = element.id ? `#${CSS.escape(element.id)}` : identity ? scope + element.localName + identity : "";
  return { element, selector };
}

function shellFocusTarget(selector, reference) {
  const visible = element => element && element.isConnected !== false && !element.disabled && (element.getClientRects?.().length ?? true)
    && !element.closest?.("[inert], [hidden]");
  const original = reference?.element;
  if (visible(original) && (!selector || original.matches?.(selector))) return original;
  for (const key of [selector, reference?.selector]) {
    if (!key) continue;
    const first = document.querySelector(key);
    const target = visible(first) ? first : [...document.querySelectorAll(key)].find(visible);
    if (target) return target;
  }
  return visible(original) ? original : null;
}

function shellRestoreFocus(selector, reference) {
  const initial = shellFocusTarget(selector, reference);
  initial?.focus({ preventScroll: true });
  // Settings owns focus across its own updates. A second restore could steal
  // focus from the next switch while that switch is temporarily disabled.
  if (initial?.closest?.("[data-settings-document]") && document.activeElement === initial) return;
  window.requestAnimationFrame(() => {
    if (document.activeElement !== document.body && document.activeElement?.isConnected !== false) return;
    const replacement = shellFocusTarget(selector, reference);
    replacement?.focus({ preventScroll: true });
  });
}

function shellMountSurface(markup, trigger, width = 320, { alignRight = false, flipAbove = false } = {}) {
  const overlay = shellOverlay();
  if (!overlay) return null;
  const rect = trigger?.getBoundingClientRect?.() || { left: 12, right: 340, top: 48, bottom: 48 };
  const reference = !overlay.contains?.(trigger) && shellFocusReference(trigger);
  if (reference) shellOverlayOrigin = reference;
  const key = ["data-action", "data-edit-node-title", "data-node-operations", "data-flow-action"].find((name) => trigger?.hasAttribute?.(name));
  const selector = key ? `[${key}="${CSS.escape(trigger.getAttribute(key))}"]` : null;
  overlay.innerHTML = markup;
  const surface = overlay.querySelector(".surface-popover");
  if (!surface) return null;
  surface.style.width = `${width}px`;
  if (alignRight) {
    if (surface.classList.contains("list-action-menu")) {
      surface.addEventListener("keydown", (event) => {
        if (event.isComposing || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const items = [...surface.querySelectorAll("button:not(:disabled)")];
        if (!items.length) return;
        const index = items.indexOf(document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        items[next].focus();
      });
    }
    const height = surface.offsetHeight;
    surface.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`;
    surface.style.top = `${Math.max(8, rect.bottom + 4 + height > innerHeight - 8 ? rect.top - height - 4 : rect.bottom + 4)}px`;
  } else {
    surface.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`;
    const height = surface.offsetHeight;
    const top = flipAbove
      ? (rect.bottom + 6 + height <= innerHeight - 16 ? rect.bottom + 6 : Math.max(52, rect.top - height - 6))
      : Math.max(12, Math.min(rect.bottom + 7, innerHeight - 50 - height));
    surface.style.top = `${Math.round(top)}px`;
  }
  if (reference?.selector || selector) surface.dataset.returnFocus = reference?.selector || selector;
  trigger?.setAttribute?.("aria-expanded", "true");
  shellClampFloatingSurface(surface);
  (surface.querySelector("[autofocus]") || surface.querySelector("button:not(:disabled), input:not(:disabled), select:not(:disabled)"))?.focus({ preventScroll: true });
  return surface;
}

/** Keep fixed menus reachable when the desktop window shrinks around them. */
function shellClampFloatingSurface(surface) {
  if (!surface) return;
  const left = Number.parseFloat(surface.style.left), top = Number.parseFloat(surface.style.top);
  const width = surface.offsetWidth, availableHeight = Math.max(0, window.innerHeight - 24);
  if (surface.offsetHeight > availableHeight) {
    surface.style.maxHeight = `${availableHeight}px`;
    surface.style.overflowY = "auto";
  }
  if (Number.isFinite(left) && width > 0) surface.style.left = `${Math.max(12, Math.min(left, window.innerWidth - width - 12))}px`;
  if (Number.isFinite(top)) surface.style.top = `${Math.max(12, Math.min(top, window.innerHeight - surface.offsetHeight - 12))}px`;
}

function shellCloseOverlay({ restoreFocus = true } = {}) {
  if (shellOverlayDismissBlocked()) return;
  // Demo phase 16: dismissing keeps the creation draft for this session.
  if (document.querySelector("#create-form") && state.createDraft) shellCaptureCreateDraft();
  const overlay = shellOverlay();
  if (!overlay) return;
  const origin = shellOverlayOrigin;
  shellOverlayOrigin = null;
  const host = overlay.querySelector("[data-return-focus]");
  const selector = host?.dataset.returnFocus || "";
  const commandOrigin = overlay.querySelector(".command-backdrop") ? shellCommandOrigin : null;
  if (commandOrigin) shellCommandOrigin = null;
  LoopFeatureGuides.overlayClosing();
  if (overlay.querySelector("[data-notion-dialog]") && typeof closeNotionAuthorization === "function") closeNotionAuthorization();
  overlay.innerHTML = "";
  document.querySelector(".sb-btn")?.setAttribute("aria-expanded", "false");
  if (typeof knowledgeQueueConflictPrompt === "function") knowledgeQueueConflictPrompt();
  if (commandOrigin) {
    const trigger = document.querySelector(".tb-cmdk");
    trigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus) (commandOrigin.isConnected && commandOrigin !== document.body ? commandOrigin : trigger)?.focus({ preventScroll: true });
  }
  const trigger = shellFocusTarget(selector, origin);
  if (trigger?.hasAttribute("aria-haspopup") || trigger?.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
  if (restoreFocus && !commandOrigin) shellRestoreFocus(selector, origin);
}

function shellOverlayDismissBlocked() {
  return Boolean(document.querySelector("#overlay :is([data-knowledge-conflict], [data-knowledge-close], [data-notion-dialog], [role='dialog']:has([data-notion-dialog-status]), .review-export, .quick-merge-modal, .quick-batch-modal, .work-dialog, .knowledge-dialog, #save-task-template, #create-form[data-template-saving])[aria-busy='true']")
    || (typeof shellBulkSaving !== "undefined" && shellBulkSaving && document.querySelector("#overlay .bulk-form, #overlay .bulk-review, #overlay .bulk-menu"))
    || (shellCreateSaving && document.querySelector("#create-form"))
    || (state.feedbackSubmitting && document.querySelector("#help14-form"))
    || (typeof taskShareCommitBusy !== "undefined" && taskShareCommitBusy && document.querySelector("#task-share-import-confirm"))
    || (typeof recovery26Busy !== "undefined" && recovery26Busy && document.querySelector("#overlay .recovery26-manager, #overlay .recovery26-confirm")));
}

function desktopReminderGuardOpen() {
  return Boolean(document.querySelector(".desk19-guard[open]"));
}

/**
 * Overlay surfaces are created after render(), so their controls cannot be
 * bound per render. Delegate from #overlay instead: both the shared action
 * vocabulary and the batch-action vocabulary resolve here.
 */

// ============================================================
// 新建任务 / 速记。先填写标题，任务属性按需展开。
// ============================================================

const SHELL_WEEKDAY_LABELS = { 0: "日", 1: "一", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六" };
let shellCreateSaving = false;
let shellCreateComposing = false;
let shellCreateInitialValues = null;
let shellCreateReturnFocus = "";
const shellSuppressImplicitSubmit = new WeakSet();
const SHELL_CREATE_WRITE_ERROR = "未能保存，请检查磁盘空间或权限后重试。";

function shellIgnoreImplicitSubmit(form) {
  // Native form controls may synthesize a click on the default submit button.
  // Keep their key behavior and reject only the submit from this key task.
  shellSuppressImplicitSubmit.add(form);
  window.setTimeout(() => shellSuppressImplicitSubmit.delete(form), 0);
}

function shellCreateDraftFresh() {
  const route = shellRoute();
  return {
    kind: state.captureSourceFilter === "quick" ? "quick" : "task",
    title: "",
    description: "",
    quickText: "",
    blocked: false,
    blockedReason: "", blockedFollowUpAt: "", blockedFollowUpTime: "",
    later: false,
    groupId: defaultComposerGroupId(),
    priority: state.newTaskPriority,
    today: route === "today",
    deadline: "",
    deadlineTime: "18:00",
    reminder: String(state.uiPreferences?.deadlineReminderLead ?? defaultDeadlineReminderMinutes),
    recurrence: { frequency: "none", time: "09:00", weekdays: [1, 2, 3, 4, 5], lastCompletedOccurrence: "" },
    sectionOpen: "",
    moreOpen: false,
    templateId: "",
    asComplex: false,
  };
}

function defaultComposerGroupId() {
  const preferred = state.uiPreferences.newTaskGroup || state.activeGroupId;
  return state.taskGroups.some(group => group.id === preferred) ? preferred : "";
}

function shellCreateDate(offsetDays) {
  // Phase18: the panel's 今天 / 明天 presets follow the perceived clock.
  const date = loopNow();
  date.setDate(date.getDate() + offsetDays);
  return localDateKey(date);
}

function shellCreateDraftValues(draft) {
  return {
    title: draft.title.trim(),
    templateId: draft.templateId,
    asComplex: draft.asComplex,
    description: draft.description.trim(),
    quickText: draft.quickText.trim(),
    blocked: draft.blocked,
    blockedReason: draft.blockedReason, blockedFollowUpAt: draft.blockedFollowUpAt, blockedFollowUpTime: draft.blockedFollowUpTime,
    later: draft.later,
    groupId: draft.groupId,
    priority: draft.priority,
    today: draft.today,
    deadline: draft.deadline,
    ...(draft.deadline ? { deadlineTime: draft.deadlineTime, reminder: draft.reminder } : {}),
    recurrence: draft.recurrence.frequency === "none" ? null : draft.recurrence,
  };
}

function shellHasUnsubmittedCreateDraft() {
  shellCaptureCreateDraft();
  const draft = state.createDraft;
  return draft ? shellHasCreateDraftValues(draft) : false;
}

function shellHasCreateDraftValues(draft) {
  const values = shellCreateDraftValues(draft);
  return JSON.stringify(values) !== JSON.stringify(shellCreateInitialValues);
}

function shellReturnToCreateDraft() {
  if (state.createDraft && !document.querySelector("#create-form") && !shellOverlayDismissBlocked()) {
    shellOpenCreateDialog({ returnFocus: shellCreateReturnFocus });
  }
}

function shellCreateChoice(value, label, attribute, active) {
  return `<button type="button" ${attribute}="${value}" class="${active ? "active" : ""}" aria-pressed="${active}">${label}</button>`;
}

function shellCreateAttribute(draft, { key, icon, label, value = "", detail = "", active }) {
  const toggle = ["today", "blocked", "later"].includes(key);
  const name = detail ? `${label}：${detail}` : label;
  return `<button type="button" class="entry16-attribute${active ? " is-set" : ""}" data-entry16="${key}" aria-label="${escAttr(name)}" title="${escAttr(name)}"
    ${toggle ? `aria-pressed="${draft[key]}"` : `aria-expanded="${draft.sectionOpen === key}" aria-controls="entry16-section"`}>${shellIcon(icon)}<span>${esc(value || label)}</span></button>`;
}

function shellCreateDeadlineLabel(draft) {
  return draft.deadline ? `${draft.deadline} · ${draft.deadlineTime}` : "未设置";
}

function shellCreateSection(draft, groups, error) {
  const { sectionOpen, recurrence } = draft;
  if (sectionOpen === "template") {
    return shellRenderTemplateChoices(draft);
  }
  if (sectionOpen === "group") {
    return `<div class="entry16-group-choices" role="group" aria-label="选择分组">${groups.map(group => `<button type="button" data-entry16-group="${escAttr(group.id)}" title="${escAttr(group.title)}" class="${draft.groupId === group.id ? "active" : ""}" aria-pressed="${draft.groupId === group.id}">${esc(group.title)}</button>`).join("")}</div>`;
  }
  if (sectionOpen === "priority") {
    return `<div class="entry16-priorities" role="group" aria-label="选择优先级">${Object.entries(priorityLabels).map(([value, label]) => shellCreateChoice(value, label, "data-entry16-priority", draft.priority === value)).join("")}</div>`;
  }
  if (sectionOpen === "date") {
    return `<div class="entry16-shortcuts cr-due-quick">${shellDockDates().map(([value, label]) => shellCreateChoice(value, label, "data-entry16-date", draft.deadline === value)).join("")}<input type="date" id="create-deadline" name="deadline" aria-label="截止日期" value="${escAttr(draft.deadline)}" /><button type="button" data-entry16-date="">清除</button></div>
            <div class="entry16-date-grid">
              <div><label for="create-time">时间</label><input type="time" id="create-time" name="deadlineTime" value="${escAttr(draft.deadlineTime)}" ${draft.deadline ? "" : "disabled"} /></div>
              <div><label for="create-reminder">系统提醒</label><select id="create-reminder" name="reminder" ${draft.deadline ? "" : "disabled"}>${Object.entries(deadlineReminderLabels).map(([value, label]) => `<option value="${value}" ${value === draft.reminder ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></div>
            </div>
            <p class="error" role="status">${error === "请补全有效的日期与时间" ? esc(error) : ""}</p>`;
  }
  if (sectionOpen === "cycle") {
    return `<div class="recurrence-modes" role="group" aria-label="循环周期">${[["none", "不循环"], ["daily", "每天"], ["weekly", "每周"]].map(([value, label]) => shellCreateChoice(value, label, "data-entry16-frequency", recurrence.frequency === value)).join("")}</div>
            ${recurrence.frequency === "none" ? "" : `<div class="entry16-cycle-fields">
              <div><label for="create-cycle-time">进入今日的时间</label><input type="time" id="create-cycle-time" name="cycleTime" value="${escAttr(recurrence.time)}" /></div>
              ${recurrence.frequency === "weekly" ? `<div><label id="entry16-week-label">重复日期</label><div class="recurrence-weekdays" role="group" aria-labelledby="entry16-week-label">${recurrenceWeekdayOrder.map((day) => shellCreateChoice(day, SHELL_WEEKDAY_LABELS[day], "data-entry16-weekday", recurrence.weekdays.includes(day))).join("")}</div></div>` : ""}
            </div>
            <p class="error" role="status">${error === "请为每周循环选择至少一天" ? esc(error) : ""}</p>`}`;
  }
  return "";
}

function shellRenderCreateDialog(focusSelector) {
  const overlay = shellOverlay();
  if (!overlay) return;
  const scrollTop = overlay.querySelector(".entry16-body")?.scrollTop || 0;
  const draft = state.createDraft;
  const quick = draft.kind === "quick";
  const error = state.createError || "";
  const edited = shellHasCreateDraftValues(draft);
  const groups = [{ id: "", title: "未分组" }, ...sort(state.taskGroups).map((group) => ({ id: group.id, title: group.title }))];
  const group = groups.find(({ id }) => id === draft.groupId);
  const priority = priorityLabels[draft.priority];
  const frequency = { daily: "每天", weekly: "每周" }[draft.recurrence.frequency];
  const template = state.taskTemplates?.find(item => item.id === draft.templateId);
  const complex = Boolean(draft.asComplex || template);
  const attributes = [
    { key: "group", icon: "folder", label: "分组", value: group?.title || "未分组", detail: group?.title || "未分组", active: Boolean(draft.groupId) },
    { key: "priority", icon: "flag", label: "优先级", value: `优先级 · ${priority}`, detail: priority, active: draft.priority !== "medium" },
    { key: "date", icon: "calendar", label: "截止日期", value: draft.deadline ? `${draft.deadline.slice(5).replace("-", "/")} 截止` : "", detail: shellCreateDeadlineLabel(draft), active: Boolean(draft.deadline) },
    { key: "today", icon: draft.today ? "check" : "sun", label: draft.today ? "已加入今日" : "加入今日", active: draft.today },
    { key: "template", icon: "note", label: "从模板创建", value: template?.title, detail: template?.title, active: Boolean(template), extra: true },
    { key: "blocked", icon: "pause", label: "卡住", active: draft.blocked, extra: true },
    { key: "later", icon: "clock", label: "稍后", active: draft.later, extra: true },
    { key: "cycle", icon: "repeat", label: "循环", value: frequency || "", detail: shellCreateRecurrenceLabel(draft.recurrence), active: Boolean(frequency), extra: true },
  ].filter(({ key, active, extra }) => quick ? key === "group" : !extra || draft.moreOpen || active || draft.sectionOpen === key);
  overlay.innerHTML = `<div class="dialog-backdrop" data-return-focus="${escAttr(shellCreateReturnFocus || "[data-action='add-task']")}">
    <form class="dialog entry16-dialog" data-create-kind="${draft.kind}" data-create-priority="${draft.priority}" id="create-form" role="dialog" aria-modal="true" aria-label="新建${quick ? "速记" : "任务"}" novalidate>
      <div class="entry16-mode-row">
        <div class="segmented" role="group" aria-label="新建类型">
          <button type="button" class="${quick ? "" : "active"}" aria-pressed="${!quick}" data-composer-type="task">新建任务</button>
          <button type="button" class="${quick ? "active" : ""}" aria-pressed="${quick}" data-composer-type="quick">速记</button>
        </div>
        ${state.createResumed && edited ? '<span class="cr-draft-tag" role="status">已恢复上次草稿</span>' : ""}
        <button type="button" class="icon-button" data-action="close-dialog" aria-label="关闭" title="关闭">${shellIcon("close")}</button>
      </div>
      <div class="entry16-body">
        ${quick ? "" : `<div class="entry16-title-row">
          <div class="entry16-title-field">
            <input id="create-title" name="title" autocomplete="off" value="${escAttr(draft.title)}" placeholder="任务标题" aria-label="任务标题" aria-required="true" aria-describedby="entry16-error" aria-invalid="${error === "请输入标题后再保存"}" />
            <p class="error" role="status" id="entry16-error">${error === "请输入标题后再保存" ? esc(error) : ""}</p>
          </div>
        </div>`}
        ${quick
          ? `<textarea id="create-title" name="quickText" rows="4" aria-label="速记内容" aria-required="true" aria-describedby="entry16-error" aria-invalid="${error === "请输入标题后再保存"}" placeholder="记下想法或待办…">${esc(draft.quickText)}</textarea><p class="error" role="status" id="entry16-error">${error === "请输入标题后再保存" ? "请先填写速记内容" : ""}</p>`
          : `<textarea id="create-description" name="description" rows="3" aria-label="${complex ? "任务背景" : "备注"}（可选）" placeholder="补充${complex ? "背景" : "备注"}（可选）">${esc(draft.description)}</textarea>`}
        <div class="entry16-attributes" role="group" aria-label="${quick ? "速记属性" : "任务属性"}">
          ${attributes.map((attribute) => shellCreateAttribute(draft, attribute)).join("")}
          ${quick ? "" : `<button type="button" class="entry16-attribute entry16-more" data-entry16="more" aria-expanded="${draft.moreOpen}">
            ${draft.moreOpen ? "" : shellIcon("plus")}<span>${draft.moreOpen ? "收起" : "更多"}</span>
          </button>`}
        </div>
        ${quick ? "" : `<div class="entry16-kind-row">
          <div class="segmented" role="group" aria-label="任务类型">
            <button type="button" data-entry16="light" aria-pressed="${!complex}" ${template ? "disabled" : ""}>轻事项</button>
            <button type="button" data-entry16="complex" aria-pressed="${complex}" ${template ? "disabled" : ""}>复杂事项 · 启用处理流</button>
          </div>
          ${template ? '<span class="entry16-kind-hint" role="status">模板已启用处理流</span>' : ""}
        </div>`}
        ${!quick && draft.blocked ? dayFollowFields(draft) : ""}
        <div class="entry16-section" id="entry16-section" ${draft.sectionOpen ? "" : "hidden"}>
          ${shellCreateSection(draft, groups, error)}
        </div>
      </div>
      <footer>
        <span class="entry16-status ${error === SHELL_CREATE_WRITE_ERROR ? "error" : ""}" role="status">${error === SHELL_CREATE_WRITE_ERROR ? esc(error) : ""}</span>
        <div class="entry16-tools">
          <button type="button" class="entry16-discard" data-entry16="cancel">放弃</button>
          ${quick ? "" : '<button type="button" class="button entry16-continue" data-entry16="continue">创建并继续</button>'}
        </div>
        <button type="submit" class="button entry16-submit"><span>${error === SHELL_CREATE_WRITE_ERROR ? "重试保存" : quick ? "保存速记" : complex ? "创建复杂事项" : "创建轻事项"}</span></button>
      </footer>
    </form>
  </div>`;
  document.querySelector("#create-form")?.addEventListener("submit", shellSubmitCreateDialog);
  bindDayShortcuts(overlay);
  shellCreateComposing = false;
  overlay.querySelector(".entry16-body").scrollTop = scrollTop;
  if (focusSelector) {
    // Clearing the last active extra can remove its button while More is collapsed.
    const target = overlay.querySelector(focusSelector) || overlay.querySelector('[data-entry16="more"]');
    target?.focus({ preventScroll: true });
    if (target?.closest(".entry16-section, .entry16-title-row") || target?.id === "create-title") target.scrollIntoView({ block: "nearest" });
  }
}

function renderSaveTaskTemplateAction(task, contextMenu = false) {
  const label = "存为模板…";
  return `<button type="button" role="menuitem" data-action="save-task-template" data-task-id="${escAttr(task.id)}">${shellIcon("note")}${contextMenu ? `<span>${label}</span>` : label}</button>`;
}

function shellRenderTemplateChoices(draft) {
  const templates = state.taskTemplates || [];
  if (!templates.length) return '<p class="template-empty">暂无模板。可从任务操作菜单存为模板。</p>';
  return `<ul class="template-list" aria-label="任务模板">
    <li><button type="button" class="button ghost" data-template-select="" aria-pressed="${!draft.templateId}">不使用模板</button></li>
    ${templates.map(template => `<li><button type="button" class="button ghost template-choice" data-template-select="${escAttr(template.id)}" aria-pressed="${draft.templateId === template.id}" title="${escAttr(template.title)}">
      <span>${esc(template.title)}</span><small>${LoopTaskTemplates.count(template.nodes)} 个节点</small></button>
      <button type="button" class="icon-button" data-template-delete="${escAttr(template.id)}" title="删除模板" aria-label="删除模板 ${escAttr(template.title)}">${shellIcon("trash")}</button></li>`).join("")}
  </ul>`;
}

function shellOpenSaveTaskTemplate(task) {
  const row = state.contextMenu?.kind === "task";
  const returnFocus = row
    ? `[data-task-row="${CSS.escape(task.id)}"] .task-select`
    : '[data-action="open-task-menu"]';
  if (row) closeContextMenu();
  else shellCloseTaskMenu();
  const form = shellListCompactDialog({
    title: "存为任务模板", icon: "note", formId: "save-task-template", returnFocus,
    body: `<label for="task-template-name">模板名称</label><div class="list-modal-field">
      <input id="task-template-name" required value="${escAttr(task.title)}"></div>
      <p class="template-empty">保留分组、简报标题与 ${LoopTaskTemplates.count(task.nodes)} 个处理节点。节点重置为待办。</p>
      <p class="error" role="alert"></p>`,
    footer: `${SHELL_LIST_MODAL_CANCEL}<button type="submit" class="button primary">保存模板</button>`,
  });
  const field = form.querySelector("input");
  field.focus();
  field.select();
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (form.getAttribute("aria-busy") === "true") return;
    const template = LoopTaskTemplates.capture(task, id("template"), field.value);
    if (!template) {
      form.querySelector("p.error").textContent = "请输入模板名称。";
      field.focus();
      return;
    }
    if (await shellCommitTemplates(form, [...(state.taskTemplates || []), template])) {
      shellCloseOverlay();
      showWorkspaceFeedback("已保存任务模板");
    }
  });
}

function shellApplyCreateTemplate(draft, template, previous = state.taskTemplates.find(item => item.id === draft.templateId)) {
  const templateGroup = item => state.taskGroups.some(group => group.id === item.groupId) ? item.groupId : "";
  if (previous && draft.groupId === templateGroup(previous)) draft.groupId = draft.groupBeforeTemplate;
  if (previous && draft.description === previous.brief.description) draft.description = "";
  draft.templateId = template?.id || "";
  draft.groupBeforeTemplate = draft.groupId;
  if (template) {
    draft.groupId = templateGroup(template);
    if (!draft.description.trim()) draft.description = template.brief.description;
  }
}

async function shellRequestTemplateDelete(template, button) {
  const form = button.form;
  const row = button.closest("li");
  if (button.dataset.confirm !== "true") {
    row.querySelector("[data-template-select]").textContent = "删除此模板？";
    button.dataset.confirm = "true";
    button.title = "确认删除模板";
    button.setAttribute("aria-label", `确认删除模板 ${template.title}`);
    button.textContent = "删除";
    return;
  }
  if (form.getAttribute("aria-busy") === "true") return;
  const clearSelected = state.createDraft.templateId === template.id;
  if (await shellCommitTemplates(form, state.taskTemplates.filter(item => item.id !== template.id))) {
    if (clearSelected) shellApplyCreateTemplate(state.createDraft, null, template);
    shellRenderCreateDialog('[data-entry16="template"]');
  }
}

async function shellCommitTemplates(form, templates) {
  const controls = [...form.querySelectorAll("input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)")];
  const focus = document.activeElement;
  form.setAttribute("aria-busy", "true");
  form.dataset.templateSaving = "";
  controls.forEach(control => { control.disabled = true; });
  let saved = false;
  try { saved = await flushSave({ nextTaskTemplates: templates }); }
  catch (error) { console.error("Failed to save task templates.", error); }
  finally {
    form.removeAttribute("aria-busy");
    delete form.dataset.templateSaving;
    controls.forEach(control => { control.disabled = false; });
  }
  if (!saved) {
    form.querySelector(".entry16-status, p.error").textContent = "未能保存模板，请重试。";
    focus?.focus({ preventScroll: true });
  }
  return saved;
}

function shellCreateRecurrenceLabel(recurrence) {
  if (recurrence.frequency === "daily") return `每天 · ${recurrence.time}`;
  if (recurrence.frequency === "weekly") {
    const days = recurrenceWeekdayOrder.filter((day) => recurrence.weekdays.includes(day)).map((day) => SHELL_WEEKDAY_LABELS[day]).join("");
    return `每周${days} · ${recurrence.time}`;
  }
  return "不循环";
}

/** Read the form back into the draft without closing it. */
function shellCaptureCreateDraft() {
  const form = document.querySelector("#create-form");
  if (!form || !state.createDraft) return;
  const data = new FormData(form);
  const draft = state.createDraft;
  if (data.has("title")) draft.title = String(data.get("title"));
  if (data.has("description")) draft.description = String(data.get("description"));
  if (data.has("quickText")) draft.quickText = String(data.get("quickText"));
  if (draft.kind === "task") {
    for (const field of ["blockedReason", "blockedFollowUpAt", "blockedFollowUpTime"]) {
      if (data.has(field)) draft[field] = String(data.get(field));
    }
    if (data.has("deadline")) draft.deadline = String(data.get("deadline") || "");
    if (data.has("deadlineTime")) draft.deadlineTime = String(data.get("deadlineTime") || "18:00");
    if (data.has("reminder")) draft.reminder = String(data.get("reminder") || "none");
    if (data.has("cycleTime")) draft.recurrence.time = String(data.get("cycleTime") || "09:00");
  }
}

function shellOpenCreateDialog({ deadlineDate = "", returnFocus = "", groupId } = {}) {
  if (shellCreateSaving) return;
  state.createResumed = Boolean(state.createDraft && shellHasCreateDraftValues(state.createDraft));
  if (!state.createResumed) {
    state.createDraft = shellCreateDraftFresh();
    shellCreateInitialValues = shellCreateDraftValues(state.createDraft);
    state.createError = "";
  }
  if (deadlineDate) {
    state.createDraft.kind = "task";
    state.createDraft.deadline = deadlineDate;
  }
  if (groupId !== undefined) {
    state.createDraft.kind = "task";
    state.createDraft.groupId = groupId;
  }
  shellCreateReturnFocus = returnFocus;
  state.createDraft.sectionOpen = "";
  state.createDraft.moreOpen = false;
  shellRenderCreateDialog("#create-title");
}

async function shellSubmitCreateDialog(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (shellCreateSaving || shellCreateComposing || !state.createDraft
      || (event.submitter && shellSuppressImplicitSubmit.has(form))) return;
  shellCaptureCreateDraft();
  const draft = state.createDraft;
  const quick = draft.kind === "quick";
  const keepOpen = !quick && form.dataset.continue === "true";
  delete form.dataset.continue;
  const title = quick ? draft.quickText.trim().split(/\r?\n/, 1)[0] : draft.title.trim();
  if (!title) {
    state.createError = "请输入标题后再保存";
    shellRenderCreateDialog("#create-title");
    return;
  }
  if (!quick && draft.recurrence.frequency === "weekly" && !draft.recurrence.weekdays.length) {
    state.createError = "请为每周循环选择至少一天";
    draft.sectionOpen = "cycle";
    shellRenderCreateDialog('[data-entry16-weekday="1"]');
    return;
  }
  if (!form.checkValidity()) {
    state.createError = "请补全有效的日期与时间";
    draft.sectionOpen = "date";
    shellRenderCreateDialog("#create-deadline");
    return;
  }
  const task = makeTask(title);
  const template = !quick && state.taskTemplates.find(item => item.id === draft.templateId);
  if (template) {
    Object.assign(task, template.brief);
    task.nodes = LoopTaskTemplates.instantiate(template.nodes, task.id, task.createdAt, id);
  }
  task.kind = quick || template || draft.asComplex ? "complex" : "light";
  task.memo = task.kind === "light" ? draft.description : "";
  task.description = !quick && task.kind === "complex" ? draft.description.trim() : "";
  task.groupId = state.taskGroups.some((group) => group.id === draft.groupId) ? draft.groupId : "";
  task.priority = quick ? "low" : draft.priority;
  if (!quick && draft.blocked) Object.assign(task, {
    blockedReason: draft.blockedReason.trim(), blockedFollowUpAt: draft.blockedFollowUpAt,
    blockedFollowUpTime: draft.blockedFollowUpAt ? draft.blockedFollowUpTime : "",
  });
  task.tags = normalizeTaskTags({ today: !quick && draft.today, blocked: !quick && draft.blocked, later: !quick && draft.later });
  task.recurrence = quick
    ? normalizeTaskRecurrence({})
    : normalizeTaskRecurrence({ ...draft.recurrence, lastCompletedOccurrence: "" });
  if (!quick && draft.deadline) {
    task.deadlineAt = `${draft.deadline}T${draft.deadlineTime || "18:00"}:00`;
    task.deadlineReminderMinutes = draft.reminder === "none" ? null : Number(draft.reminder);
  }
  if (quick) {
    task.captureSource = "today-widget";
    task.notes = draft.quickText.trim();
    task.groupId = state.taskGroups.some((group) => group.id === draft.groupId) ? draft.groupId : "";
  }
  task.updatedAt = now();
  const submit = form.querySelector('.entry16-submit');
  const status = form.querySelector(".entry16-status");
  const focus = form.contains(document.activeElement) ? document.activeElement : form.querySelector("#create-title");
  const locked = [...form.querySelectorAll("button:not(:disabled), select:not(:disabled), input[type=checkbox]:not(:disabled), input[type=date]:not(:disabled), input[type=time]:not(:disabled)")];
  const editors = form.querySelectorAll("#create-title, #create-description");
  shellCreateSaving = true;
  form.setAttribute("aria-busy", "true");
  status.classList.remove("error");
  status.textContent = "正在保存…";
  for (const control of locked) control.disabled = true;
  for (const editor of editors) editor.readOnly = true;
  let saved = false;
  try {
    saved = await flushSave({ newTask: task });
  } catch (error) {
    console.error("Failed to create task.", error);
  } finally {
    shellCreateSaving = false;
  }
  if (state.createDraft !== draft) {
    if (saved) render();
    return;
  }
  if (!saved) {
    state.createError = SHELL_CREATE_WRITE_ERROR;
    form.removeAttribute("aria-busy");
    status.classList.add("error");
    status.textContent = state.createError;
    for (const control of locked) control.disabled = false;
    for (const editor of editors) editor.readOnly = false;
    submit.firstElementChild.textContent = "重试保存";
    if (form.isConnected && (document.activeElement === document.body || form.contains(document.activeElement))) {
      focus?.focus({ preventScroll: true });
    }
    return;
  }
  if (keepOpen && form.isConnected) {
    const { groupId, today } = draft;
    state.createDraft = { ...shellCreateDraftFresh(), kind: "task", groupId, today };
    shellCreateInitialValues = shellCreateDraftValues(state.createDraft);
    state.createError = "";
    state.createResumed = false;
    if (!state.calendarOpen) {
      revealCreatedTask(task);
      state.taskPane = "flow";
    }
    save();
    shellShowJourneyReceipt({ id: task.id, kind: "created", context: null, occurrence: "", date: loopTodayKey() });
    shellRenderCreateDialog("#create-title");
    form.ownerDocument.querySelector("#create-form .entry16-status").textContent = `已创建「${task.title}」 · 可继续下一条`;
    return;
  }
  state.createDraft = null;
  state.createError = "";
  state.createResumed = false;
  if (!form.isConnected) { render(); return; }
  const fromCalendar = Boolean(shellCreateReturnFocus && state.calendarOpen);
  shellCloseOverlay({ restoreFocus: fromCalendar });
  if (!fromCalendar || task.kind === "light") {
    if (fromCalendar) state.calendarOpen = false;
    if (task.kind === "light" && !task.memo.trim()) state.focusLightMemoId = task.id;
    revealCreatedTask(task);
    state.taskPane = "flow";
  }
  save();
  // Demo phase 17: creation shows the same inline receipt as completion.
  shellShowJourneyReceipt({ id: task.id, kind: "created", context: null, occurrence: "", date: loopTodayKey() });
  return true;
}


// ============================================================
// 任务操作链路  (Demo phase 17)
//
// Two pieces, ported from the frozen Demo's loop-journey-phase17.js:
//   1. .journey17-ready — the completion readiness panel. Completing a task
//      that still misses a conclusion or has unfinished nodes now offers direct
//      links to the exact record instead of only a transient notice.
//   2. A timed workspace notification with contextual actions and undo.
//
// All data comes from the project's own model (taskCompletionBlocker,
// flatten, toggleTaskDone, state.taskPane / selectedNodeId / recordDraft).
// ============================================================

function shellJourneyReceipt() {
  return state.journeyReceipt || null;
}

function shellShowJourneyReceipt(receipt) {
  state.journeyReceipt = receipt;
  showWorkspaceFeedback("", shellJourneyFeedback()?.actions, { source: "journey", onDismiss: () => {
    if (state.journeyReceipt === receipt) state.journeyReceipt = null;
  } });
  render();
}

function shellClearJourneyReceipt() {
  state.journeyReceipt = null;
  clearWorkspaceFeedback("journey");
}

/** Capture enough context to come back after a detour through 日历 / 回顾. */
function shellCaptureJourneyContext() {
  return {
    taskFilter: state.taskFilter,
    activeGroupId: state.activeGroupId,
    activeTaskId: state.activeTaskId,
    lightFloatId: state.lightFloatId,
    selectedNodeId: state.selectedNodeId,
    taskPane: state.taskPane,
    query: state.query,
    priorityFilter: state.priorityFilter,
    captureSourceFilter: state.captureSourceFilter,
    taskDateFilter: state.taskDateFilter,
    taskDeadlineFilter: state.taskDeadlineFilter,
    calendarOpen: state.calendarOpen,
    calendarSelectedDate: state.calendarSelectedDate,
    calendarMonth: state.calendarMonth,
    reviewOpen: state.reviewOpen,
    reviewPreset: state.reviewPreset,
    reviewDateField: state.reviewDateField,
    reviewStartDate: state.reviewStartDate,
    reviewEndDate: state.reviewEndDate,
    scroll: [...document.querySelectorAll(".tasks-scroll, .workspace, .flow-scroll, .review-content, .agenda-scroll")]
      .map((element) => ({ className: element.className, top: element.scrollTop })),
  };
}

function shellRestoreJourneyContext(context) {
  if (!context) return;
  const { scroll, ...values } = context;
  Object.assign(state, values);
  render();
  for (const entry of scroll) {
    document.querySelector(`.${entry.className.split(/\s+/).filter(Boolean).join(".")}`)?.scrollTo({ top: entry.top });
  }
}

function shellJourneyRevealTask(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  state.calendarOpen = false;
  state.reviewOpen = false;
  state.settingsOpen = false;
  state.activeTaskId = task.id;
  state.selectedNodeId = "";
  state.taskPane = "flow";
  render();
}

/** Review progress before finishing without changing the underlying node states. */
function shellCompletionReadiness(taskId, trigger, readiness, { undoStatus = false } = {}) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  const { missingConclusion, remaining } = readiness ?? taskCompletionState(task);
  const count = remaining.length;
  const nodeLabel = `${count} 个未完成节点`;
  const record = `data-record="${escAttr(task.id)}"`;
  const conclusionAction = `data-journey17="conclusion" ${record}`;
  const nodeAction = node => `data-journey17="node" ${record} data-next-node="${escAttr(node.id)}"`;
  const ready = !missingConclusion && !count;
  const pendingAction = `data-journey17="node" ${record}`;
  const number = node => shellNumberedNodePath(task, node.id).at(-1)?.number || "";
  const name = node => node.title || "未命名节点";
  const dot = review => `<span class="journey17-dot${review ? " review" : ""}" aria-hidden="true"></span>`;
  const taskName = task.title || "未命名任务";
  let body = `<p class="journey17-task-name">${shellIcon("note")}<span title="${escAttr(taskName)}">${esc(taskName)}</span></p>`;
  if (missingConclusion) {
    body += `<div class="journey17-check">
      <div class="journey17-check-text"><strong>处理结论（选填）</strong></div>
      <button class="button ghost" type="button" ${conclusionAction}>去写结论</button>
    </div>`;
  }
  if (count) {
    body += `<p>还有 ${nodeLabel}，直接完成将保留这些节点的进度。</p>
      <ul class="journey17-checks">
      ${remaining.slice(0, 3).map(node => `<li><button class="journey17-check journey17-node" type="button" ${nodeAction(node)}>
        ${dot(node.status === "review")}<span class="journey17-number">${esc(number(node))}</span>
        <span class="journey17-node-name" title="${escAttr(name(node))}">${esc(name(node))}</span>
        ${node.status === "review" ? '<span class="journey17-node-tag">待确认</span>' : ""}
        ${shellIcon("chevron", "journey17-arrow")}
      </button></li>`).join("")}
      ${count > 3 ? `<li class="journey17-more">另有 ${count - 3} 个未完成节点</li>` : ""}
    </ul>
    <button class="text-button" type="button" ${pendingAction}>查看未完成节点</button>`;
  }
  if (ready) body += '<p class="journey17-check">待处理节点已清零，任务结论已填写。</p>';
  if (undoStatus) body += '<button type="button" class="text-button" data-action="undo-flow-status">撤销上一次节点状态</button>';
  const returnFocus = trigger?.dataset.completeSource
    ? `[data-complete-source="${CSS.escape(trigger.dataset.completeSource)}"][data-task-id="${CSS.escape(task.id)}"]`
    : trigger?.matches?.('[data-work15="complete"]') ? ".work15-pill"
    : trigger?.dataset.action && trigger.dataset.taskId
      ? `[data-action="${CSS.escape(trigger.dataset.action)}"][data-task-id="${CSS.escape(task.id)}"]`
      : "";
  const dialog = shellListCompactDialog({
    title: "完成检查", icon: "info", className: "journey17-ready", returnFocus, body,
    footer: `${SHELL_LIST_MODAL_CANCEL}
      <button class="button primary" type="button" data-journey17="${ready ? "complete" : "force"}" ${record}>直接完成</button>`,
  });
  dialog?.querySelector(".primary")?.focus({ preventScroll: true });
  return dialog;
}

/** The workspace notification after a create or a completion. */
function shellJourneyFeedback() {
  const receipt = shellJourneyReceipt();
  if (!receipt) return null;
  const task = state.tasks.find((item) => item.id === receipt.id);
  if (!task) return null;
  // Phase18 (frozen Demo loop-journey-phase17.js syncReceipt): a receipt belongs
  // to the day it was shown on, and a completion receipt stops applying once the
  // task is active again — a recurrence may have reopened it on a new day.
  if (receipt.date && receipt.date !== loopTodayKey()) {
    state.journeyReceipt = null;
    return null;
  }
  if (receipt.kind === "done" && task.status !== "done") {
    state.journeyReceipt = null;
    return null;
  }
  const quick = task.captureSource === "today-widget";
  const completed = receipt.kind === "done";
  const completion = receipt.detail || { missingConclusion: false, pendingCount: 0 };
  const actions = completed
    ? `${completion.missingConclusion && !task.conclusion.trim()
      ? `<button type="button" data-journey17="conclusion" data-record="${escAttr(task.id)}">补充结论</button>`
      : !completion.pendingCount && task.kind !== "light" ? '<button type="button" data-journey17="result">查看结果</button>' : ""}
      ${!completion.pendingCount ? '<button type="button" data-journey17="review">查看回顾</button>' : ""}
      <button type="button" data-journey17="undo">撤销</button>`
    : `${!quick && isTaskScheduledForToday(task) ? '<button type="button" data-journey17="today">查看今日</button>' : ""}${task.deadlineAt ? '<button type="button" data-journey17="calendar">查看日历</button>' : ""}`;
  const detail = completed
    ? completion.pendingCount ? "原有节点进度已保留" : task.recurrence?.frequency !== "none"
      ? "本次已完成 · 下个周期会重新进入今日"
      : "处理过程已保留"
    : quick
      ? "速记已保留"
      : `${shellGroupTitle(task.groupId)}${task.deadlineAt ? ` · ${shellDisplayDate(localDateKey(task.deadlineAt))} 截止` : ""}`;
  const message = `${completed ? taskCompletionMessage(completion) : "已创建"} · ${task.title || "未命名任务"}`;
  return { message, detail, icon: completed ? "done" : "plus", actions: actions.trim() };
}

/** Calendar agendas show a finished task's conclusion instead of its hypothesis. */
function shellApplyCalendarConclusions() {
  if (!state.calendarOpen) return;
  document.querySelectorAll(".agenda-item").forEach((row) => {
    const task = state.tasks.find((item) => item.id === row.querySelector("[data-action='open-calendar-task']")?.dataset.taskId);
    const summary = row.querySelector(".summary");
    if (task?.status === "done" && task.conclusion && summary) summary.textContent = task.conclusion;
  });
}

function shellJourneyAction(action, trigger) {
  const receipt = shellJourneyReceipt();
  if (action === "dismiss") {
    shellClearJourneyReceipt();
    render();
    return true;
  }
  if (action === "force" || action === "complete") {
    if (action === "complete") shellCloseOverlay({ restoreFocus: false });
    void runTaskCompletion(trigger.dataset.record, { force: action === "force", expectedDone: false });
    return true;
  }
  if (action === "conclusion" || action === "node") {
    // Readiness is shown before completion, so it has no journey receipt.
    // Its explicit task ID also takes precedence over any older receipt.
    const target = state.tasks.find((item) => item.id === trigger?.dataset.record);
    if (!target) return true;
    const nodeId = action === "node" ? trigger.dataset.nextNode || taskCompletionState(target).remaining[0]?.id : "";
    if (action === "node" && !findNode(target.nodes, nodeId)) return true;
    const changeWorkspace = state.activeTaskId !== target.id || state.calendarOpen || state.reviewOpen
      || state.settingsOpen || state.trashOpen || state.quickInboxOpen;
    if (changeWorkspace) {
      shellFinishNodeConclusionEdit(true);
      shellSelectFlowNode("");
      openTaskFromGlobalList(target.id);
    }
    state.taskPane = "flow";
    if (nodeId) {
      shellStartPendingFlow(target, nodeId);
    } else {
      shellCloseOverlay({ restoreFocus: false });
      shellFinishNodeConclusionEdit(true);
      shellSelectFlowNode("");
      render();
      if (!(document.body.hasAttribute("data-brief21-enabled") && brief21BeginEdit(`${state.activeTaskId}:conclusion`))) {
        document.querySelector("[data-action='shell-edit-brief'][data-field='conclusion']")?.click();
      }
    }
    return true;
  }
  const task = receipt ? state.tasks.find((item) => item.id === receipt.id) : null;
  if (!task) return true;
  if (action === "result") {
    shellJourneyRevealTask(task.id);
    if (document.body.hasAttribute("data-brief21-enabled")) { brief21BeginEdit(`${state.activeTaskId}:conclusion`); return; }
    document.querySelector("[data-action='shell-edit-brief'][data-field='conclusion']")?.scrollIntoView({ block: "nearest" });
    return true;
  }
  if (action === "today") {
    state.calendarOpen = false;
    state.reviewOpen = false;
    state.settingsOpen = false;
    state.taskFilter = "today";
    state.activeTaskId = task.id;
    shellClearJourneyReceipt();
    render();
    return true;
  }
  if (action === "calendar") {
    shellClearJourneyReceipt();
    state.calendarOpen = true;
    state.reviewOpen = false;
    state.settingsOpen = false;
    state.calendarSelectedDate = localDateKey(task.deadlineAt);
    state.calendarMonth = `${localDateKey(task.deadlineAt).slice(0, 7)}-01`;
    render();
    return true;
  }
  if (action === "review") {
    shellClearJourneyReceipt();
    state.reviewOpen = true;
    state.calendarOpen = false;
    state.settingsOpen = false;
    state.reviewPreset = "week";
    state.reviewDateField = "resolved";
    render();
    return true;
  }
  if (action === "undo") {
    shellClearJourneyReceipt();
    if (receipt.restore?.(true)) {
      shellRestoreJourneyContext(receipt.context);
      save();
      void flushSave().then(saved => {
        if (saved) shellToast("已撤销完成，处理内容保留");
      });
    } else render();
    return true;
  }
  return true;
}

function shellBindJourneyReceipt() {
  if (typeof document.addEventListener !== "function") return;
  if (document.__loopJourneyBound) return;
  document.__loopJourneyBound = true;
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-workspace-dismiss]")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      clearWorkspaceFeedback();
      return;
    }
    const button = event.target.closest?.("[data-journey17]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    shellJourneyAction(button.dataset.journey17, button);
  }, true);
}

function shellBindCreateDialog() {
  // the renderer test harness stubs `document` without event APIs
  if (typeof document.addEventListener !== "function") return;
  if (document.__loopCreateBound) return;
  document.__loopCreateBound = true;
  const isInside = (element) => Boolean(element?.closest?.("#create-form"));
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("button");
    if (!button || !isInside(button)) return;
    const draft = state.createDraft;
    if (!draft) return;
    shellCaptureCreateDraft();
    let focus;
    const action = button.dataset.entry16;
    if (button.dataset.composerType) {
      if (button.dataset.composerType === "quick" && !draft.quickText) draft.quickText = draft.title;
      if (button.dataset.composerType === "task" && !draft.title) draft.title = draft.quickText.trim().split(/\r?\n/, 1)[0];
      draft.kind = button.dataset.composerType;
      draft.sectionOpen = "";
      focus = "#create-title";
    } else if (action === "more") {
      draft.moreOpen = !draft.moreOpen;
      focus = '[data-entry16="more"]';
    } else if (action === "light" || action === "complex") {
      draft.asComplex = action === "complex";
      focus = `[data-entry16="${action}"]`;
    } else if (button.hasAttribute("data-template-select")) {
      const template = state.taskTemplates.find(item => item.id === button.dataset.templateSelect);
      shellApplyCreateTemplate(draft, template);
      draft.sectionOpen = "";
      focus = '[data-entry16="template"]';
    } else if (button.hasAttribute("data-template-delete")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const template = state.taskTemplates.find(item => item.id === button.dataset.templateDelete);
      if (template) void shellRequestTemplateDelete(template, button);
      return;
    } else if (button.dataset.entry16Priority) {
      draft.priority = button.dataset.entry16Priority;
      draft.sectionOpen = "";
      focus = '[data-entry16="priority"]';
    } else if (button.hasAttribute("data-entry16-group")) {
      draft.groupId = button.dataset.entry16Group;
      draft.sectionOpen = "";
      focus = '[data-entry16="group"]';
    } else if (["today", "blocked", "later"].includes(action)) {
      draft[action] = !draft[action];
      focus = `[data-entry16="${action}"]`;
    } else if (button.matches(".entry16-attribute[aria-expanded]")) {
      const opener = `[data-entry16="${action}"]`;
      draft.sectionOpen = draft.sectionOpen === action ? "" : action;
      focus = draft.sectionOpen
        ? action === "date" ? "#create-deadline" : '#entry16-section [aria-pressed="true"]'
        : opener;
    } else if (action === "continue") {
      event.stopPropagation();
      const form = button.form;
      form.dataset.continue = "true";
      form.requestSubmit(form.querySelector(".entry16-submit"));
      return;
    } else if (action === "cancel") {
      event.preventDefault();
      event.stopImmediatePropagation();
      state.createDraft = null;
      state.createError = "";
      state.createResumed = false;
      shellCloseOverlay();
      return;
    }
    else if (button.hasAttribute("data-entry16-date")) { draft.deadline = button.dataset.entry16Date; focus = `[data-entry16-date="${draft.deadline}"]`; }
    else if (button.dataset.entry16Frequency) { draft.recurrence.frequency = button.dataset.entry16Frequency; focus = `[data-entry16-frequency="${draft.recurrence.frequency}"]`; }
    else if (button.hasAttribute("data-entry16-weekday")) {
      const day = Number(button.dataset.entry16Weekday);
      const days = draft.recurrence.weekdays;
      draft.recurrence.weekdays = days.includes(day) ? days.filter((value) => value !== day) : [...days, day];
      focus = `[data-entry16-weekday="${day}"]`;
    }
    else return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (state.createError !== SHELL_CREATE_WRITE_ERROR) state.createError = "";
    shellRenderCreateDialog(focus);
  }, true);
  document.addEventListener("input", (event) => {
    const draft = state.createDraft;
    if (!draft || !isInside(event.target)) return;
    shellCaptureCreateDraft();
    const form = event.target.closest("#create-form");
    if (!state.createError || state.createError === SHELL_CREATE_WRITE_ERROR) return;
    state.createError = "";
    document.querySelectorAll("#create-form .error").forEach((element) => { element.textContent = ""; });
    document.querySelector("#create-title")?.setAttribute("aria-invalid", "false");
  });
  document.addEventListener("change", (event) => {
    const draft = state.createDraft;
    if (!draft || !isInside(event.target)) return;
    shellCaptureCreateDraft();
    if (event.target.id === "create-deadline") {
      shellRenderCreateDialog("#create-deadline");
      return;
    }
    const form = event.target.closest("#create-form");
    let trigger;
    let name;
    if (event.target.id === "create-time") {
      trigger = form.querySelector('[data-entry16="date"]');
      name = `截止：${shellCreateDeadlineLabel(draft)}`;
    } else if (event.target.id === "create-cycle-time") {
      trigger = form.querySelector('[data-entry16="cycle"]');
      name = `循环：${shellCreateRecurrenceLabel(draft.recurrence)}`;
    }
    if (trigger) {
      trigger.title = name;
      trigger.setAttribute("aria-label", name);
    }
  });
  document.addEventListener("compositionstart", (event) => {
    if (isInside(event.target)) shellCreateComposing = true;
  });
  document.addEventListener("compositionend", (event) => {
    if (isInside(event.target)) shellCreateComposing = false;
  });
  document.addEventListener("keydown", (event) => {
    const form = document.querySelector("#create-form");
    if (!form || !form.contains(event.target)) return;
    const composing = shellCreateComposing || event.isComposing || event.keyCode === 229;
    if (event.key === "Enter" && (composing || event.target.matches("input:not(#create-title)"))) {
      shellIgnoreImplicitSubmit(form);
    }
    if (composing) {
      event.stopImmediatePropagation();
      return;
    }
    const modified = event.metaKey || event.ctrlKey;
    if (event.key === "Enter" && (event.target.matches("input#create-title") || (modified && !event.shiftKey && !event.altKey))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.shiftKey && !event.altKey && !event.repeat && !shellCreateSaving) form.requestSubmit(form.querySelector(".entry16-submit"));
      return;
    }
    if (event.key !== "Tab") return;
    const items = [...form.querySelectorAll("button:not(:disabled),input:not(:disabled),textarea,select:not(:disabled),a[href]")].filter((element) => element.getClientRects().length);
    const first = items[0];
    const last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    event.stopImmediatePropagation();
  }, true);
}

function shellBindOverlayDelegation() {
  const overlay = shellOverlay();
  if (!overlay || overlay.dataset.shellDelegated === "1") return;
  overlay.dataset.shellDelegated = "1";
  const updateFeedback = (event) => {
    const field = event.target.closest?.("#help14-form [data-feedback-field]");
    if (!field || state.feedbackSubmitting) return;
    const key = field.dataset.feedbackField;
    state.feedbackDraft[key] = field.type === "checkbox" ? field.checked : field.value;
    syncIssueDraft();
    delete state.feedbackErrors[key];
    state.feedbackMessage = "";
    field.setAttribute("aria-invalid", "false");
    field.removeAttribute("aria-describedby");
    overlay.querySelector(`#help14-${CSS.escape(key)}-error`)?.remove();
    overlay.querySelector("[data-feedback-message]")?.remove();
    if (key === "includeEnvironment") {
      const caption = overlay.querySelector("[data-feedback-environment]");
      if (caption) caption.hidden = !field.checked;
    }
  };
  overlay.addEventListener("input", updateFeedback);
  overlay.addEventListener("change", updateFeedback);
  overlay.addEventListener("submit", (event) => {
    if (event.target.id !== "help14-form") return;
    event.preventDefault();
    void submitBugReport();
  });
  overlay.addEventListener("click", (event) => {
    const preset = event.target.closest?.("[data-entry16-time]");
    if (!preset) return;
    event.preventDefault();
    event.stopPropagation();
    shellAction({ action: "set-deadline-time", value: preset.dataset.entry16Time }, preset);
  });
  const run = (target, event) => {
    const bulk = target.closest("[data-bulk-action], [data-bulk-id]");
    if (bulk && !bulk.disabled) {
      event.preventDefault();
      event.stopPropagation();
      if (bulk.dataset.bulkId) {
        shellBulkSelect(bulk.dataset.bulkId, event.shiftKey);
      } else {
        shellBulkActionRun(bulk.dataset.bulkAction, bulk);
      }
      return true;
    }
    const action = target.closest("[data-action]");
    if (action && !action.disabled) {
      event.preventDefault();
      event.stopPropagation();
      action.dataset.actionBound = "1";   // the document-level fallback must not repeat this
      void (globalThis.action || action)(action.dataset, event);
      return true;
    }
    return false;
  };
  overlay.addEventListener("click", (event) => {
    // Resource commands are delegated to the document by resource-workbench.
    if (event.target.closest(".list-action-menu:not(.resource-menu)")) event.stopPropagation();
    void run(event.target, event);
  });
  overlay.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229 || (event.key !== "Enter" && event.key !== " ")) return;
    const control = event.target.closest("[role='button'], [role='menuitem'], [role='menuitemradio'], button");
    if (!control) return;
    void run(event.target, event);
  });
}

// ------------------------------------------------------------
// Title editor (task and node)
// ------------------------------------------------------------

function shellTitleEditor(trigger, nodeId) {
  const task = shellActiveTask();
  if (!task) return;
  const node = nodeId ? shellNodeList(task).find((item) => item.id === nodeId) : null;
  if (nodeId && !node) return;
  const title = node ? node.title : task.title;
  const label = node ? "节点标题" : shellTaskIsNote(task) ? "速记标题" : "任务标题";
  shellMountSurface(
    `<form class="surface-popover" id="title-form" role="dialog" aria-modal="true" aria-label="修改标题">${shellSurfaceHeader(label)}<label for="editable-title">标题</label><input name="title" id="editable-title" value="${escAttr(title)}" required autofocus /><footer><button type="submit" class="button primary">保存</button></footer></form>`,
    trigger,
    340,
  );
  const input = document.querySelector("#editable-title");
  let composing = false;
  input?.addEventListener('compositionstart', () => { composing = true; });
  input?.addEventListener('compositionend', () => { composing = false; });
  input?.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) event.stopImmediatePropagation();
    else if (event.key === "Enter" && (event.shiftKey || event.altKey || event.repeat)) event.preventDefault();
  });
  input?.select();
  const titleForm = shellPanelFinish(document.querySelector("#title-form"));
  titleForm?.querySelector("footer")?.insertAdjacentHTML("beforebegin", '<p class="error" id="entry16-title-error" role="status"></p>');
  input?.setAttribute("aria-describedby", "entry16-title-error");
  input?.addEventListener("input", () => {
    const box = document.querySelector("#entry16-title-error");
    if (box) box.textContent = "";
    input.setAttribute("aria-invalid", "false");
  });
  document.querySelector("#title-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (composing) return;
    const next = input.value.trim();
    if (!next) {
      const box = document.querySelector("#entry16-title-error");
      if (box) box.textContent = "请输入标题后再保存";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    const button = titleForm.querySelector('[type="submit"]');
    if (input.dataset.committing) return;
    const target = node || task;
    const ownsModel = () => state.tasks.includes(task) && (!node || findNode(task.nodes, node.id) === node);
    if (!ownsModel()) return;
    const before = target.title, beforeTaskStamp = task.updatedAt, beforeNodeStamp = node?.updatedAt;
    const stamp = now();
    button.disabled = true;
    void shellPersistInput(input, () => {
      if (node) { node.title = next; node.updatedAt = stamp; }
      else task.title = next;
      task.updatedAt = stamp;
    }, () => {
      // A dismissed form must never close a newer overlay.
      if (!titleForm.isConnected) return;
      shellCloseOverlay({restoreFocus:titleForm.contains(document.activeElement)});
      render();
    }).then(ok => {
      if (!ok && ownsModel() && target.title === next && (node?.updatedAt ?? task.updatedAt) === stamp) {
        target.title = before;
        if (node?.updatedAt === stamp) node.updatedAt = beforeNodeStamp;
        if (task.updatedAt === stamp) task.updatedAt = beforeTaskStamp;
        save();
      }
    }).finally(() => { button.disabled = false; });
  });
}

// ------------------------------------------------------------
// Node status menu
// ------------------------------------------------------------

function shellStatusMenu(trigger, nodeId) {
  const task = shellActiveTask();
  const node = shellNodeList(task).find((item) => item.id === nodeId);
  if (!node) return;
  const rect = trigger.getBoundingClientRect();
  const isInspector = trigger.classList.contains("status-trigger");
  const selector = isInspector ? ".status-trigger" : ".node-status";
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - 213);
  const overlay = shellOverlay();
  overlay.innerHTML = `<div class="status-menu" role="menu" aria-label="选择节点状态" data-return-focus="${selector}[data-node-id='${CSS.escape(nodeId)}']" style="left:${left}px;top:${rect.bottom + 5}px">
    <p class="status-menu-title">选择状态</p>
    ${[...nodeStatusSequence(), ...state.nodeStates.map(item => item.id)].map(status => `<button class="status-option ${status}" type="button" role="menuitemradio" aria-checked="${node.status === status}" data-action="set-node-status" data-node-id="${escAttr(nodeId)}" data-status="${escAttr(status)}"><span>${shellNodeStatusChip(status)}<small>${SHELL_STATUS_HINTS[status] || '仍属于未完成节点'}</small></span>${node.status === status ? shellIcon("check", "status-selected") : ""}</button>`).join("")}
  </div>`;
  const menu = overlay.querySelector(".status-menu");
  const height = menu.getBoundingClientRect().height;
  menu.style.top = `${rect.bottom + 5 + height < window.innerHeight ? rect.bottom + 5 : Math.max(8, rect.top - height - 5)}px`;
  trigger.setAttribute("aria-expanded", "true");
  menu.querySelector(".status-option[aria-checked='true']")?.focus({ preventScroll: true });
  menu.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const options = [...menu.querySelectorAll("button:not(:disabled)")];
    const index = options.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    event.preventDefault();
    event.stopPropagation();
    options[next]?.focus();
  });
}

function shellNodeStatesManager() {
  const palette = [
    ["紫色", "#6b5ce7"], ["砖红", "#b6402e"], ["蓝色", "#3651d4"], ["琥珀", "#c08a2b"],
    ["松绿", "#2e7d6b"], ["梅紫", "#9b4d8a"], ["灰蓝", "#4e6e8e"], ["石灰", "#6f727a"],
  ];
  shellKnowledgeDialog('节点状态管理', `<div class="node-states-body">
    <div class="node-states-list"></div><div data-node-state-delete></div>
    <form class="node-state-form">
      <input name="id" type="hidden"><input name="color" type="hidden" value="${palette[0][1]}">
      <div class="node-state-swatches" role="group" aria-label="状态颜色">${palette.map(([name, color]) => `<button type="button" data-state-color="${color}" style="--swatch:${color}" aria-label="${name}" aria-pressed="false"></button>`).join("")}</div>
      <div class="node-state-add"><input name="name" required autocomplete="off" placeholder="例如：等待外部回复" aria-label="状态名称" aria-describedby="node-state-error"><button class="button primary" type="submit">新增状态</button><button class="button" type="button" data-cancel-state hidden>取消编辑</button></div>
    </form><p class="node-state-error" id="node-state-error" role="alert"></p>
  </div>`, '<button class="button" data-action="close-dialog">完成</button>', 460, '[data-action="manage-node-states"]');
  const form = document.querySelector('.node-state-form');
  const list = document.querySelector('.node-states-list');
  const error = document.querySelector('.node-state-error');
  const prompt = document.querySelector('[data-node-state-delete]');
  const swatches = form.querySelector('.node-state-swatches');
  const setColor = color => {
    form.elements.color.value = color;
    swatches.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.stateColor === color)));
  };
  swatches.onclick = event => {
    const color = event.target.closest('[data-state-color]')?.dataset.stateColor;
    if (color) setColor(color);
  };
  const refresh = () => {
    const row = (status, actions) => `<div class="node-state-row">${shellNodeStatusChip(status)}${actions}</div>`;
    list.innerHTML = `<h3>内置状态</h3>${['todo', 'review', 'done'].map(status => row(status, '<small>内置</small>')).join('')}
      <h3>自定义状态（${state.nodeStates.length}）</h3>${state.nodeStates.map(({ id }) => row(id,
        `<button class="text-button" type="button" data-state-edit="${escAttr(id)}">编辑</button><button class="text-button" type="button" data-state-delete="${escAttr(id)}">删除</button>`)).join('')}`;
  };
  const reset = () => {
    form.reset();
    form.elements.id.value = '';
    setColor(palette[0][1]);
    error.textContent = '';
    form.querySelector('[type=submit]').textContent = '新增状态';
    form.querySelector('[data-cancel-state]').hidden = true;
  };
  let composing=false;
  form.elements.name.addEventListener('compositionstart',()=>{composing=true;});
  form.elements.name.addEventListener('compositionend',()=>{composing=false;});
  form.elements.name.addEventListener('keydown',event=>{if(composing||event.isComposing||event.keyCode===229)event.stopImmediatePropagation();});
  let busy=false;
  const persist=async(change,done,rollback)=>{
    if (busy) return;
    busy = true;
    error.textContent = "";
    form.elements.name.readOnly=true;
    for(const button of document.querySelectorAll('.node-state-form button,.node-states-list button'))button.disabled=true;
    try {
      change();
      save();
      if (!await flushSave()) throw new Error("保存失败，请重试");
      if (!state.settingsOpen) render();
      else if (activeSettingsPage === "tasks") shellSettingsSyncControls();
      if (form.isConnected) { done?.(); refresh(); }
    }
    catch(failure){rollback?.();if(rollback)save();if(error.isConnected){error.textContent=failure.message;refresh();}}
    finally{busy=false;if(form.isConnected){form.elements.name.readOnly=false;for(const button of document.querySelectorAll('.node-state-form button,.node-states-list button'))button.disabled=false;}}
  };
  form.onsubmit=event=>{
    event.preventDefault();if(busy||composing)return;
    const name=form.elements.name.value.trim(),color=form.elements.color.value;
    if(!name||Object.values(SHELL_NODE_STATUS_LABELS).includes(name)||state.nodeStates.some(item=>item.name.toLocaleLowerCase()===name.toLocaleLowerCase()&&item.id!==form.elements.id.value)){error.textContent='请输入不重复的状态名称';return;}
    const stateId=form.elements.id.value||'custom_'+id('state');form.elements.id.value=stateId;
    let changed;
    const previous=state.nodeStates.find(item=>item.id===stateId);
    const before=previous?{...previous}:null;
    void persist(()=>{changed=previous||{id:stateId};Object.assign(changed,{name,color});if(!previous)state.nodeStates.push(changed);},reset,()=>{
      if(!changed||state.nodeStates.find(item=>item.id===stateId)!==changed||changed.name!==name||changed.color!==color)return;
      if(before)Object.assign(changed,before);else state.nodeStates=state.nodeStates.filter(item=>item!==changed);
    });
  };
  form.querySelector('[data-cancel-state]').onclick=reset;
  list.onclick=event=>{
    event.stopPropagation();
    if(busy)return;
    const edit=event.target.closest('[data-state-edit]'),remove=event.target.closest('[data-state-delete]');
    if(edit){const item=state.nodeStates.find(item=>item.id===edit.dataset.stateEdit);if(!item)return;form.elements.id.value=item.id;form.elements.name.value=item.name;setColor(item.color);form.querySelector('[type=submit]').textContent='保存状态';form.querySelector('[data-cancel-state]').hidden=false;form.elements.name.focus();return;}
    if(!remove)return;
    const stateId=remove.dataset.stateDelete,item=state.nodeStates.find(item=>item.id===stateId);if(!item)return;
    const matching=[];const scan=value=>{if(!value||typeof value!=='object')return;if(value.status===stateId)matching.push(value);for(const child of Object.values(value))if(child&&typeof child==='object')scan(child);};
    scan(state.tasks);scan(state.recentlyDeleted);
    prompt.innerHTML=`<p>删除「${esc(item.name)}」后，${matching.length} 个节点（含最近删除）将改为未完成。</p><button type="button" class="button" data-confirm-state-delete>删除并改为未完成</button><button type="button" class="button" data-cancel-state-delete>取消</button>`;
    prompt.querySelector('[data-cancel-state-delete]').onclick=()=>prompt.replaceChildren();
    prompt.querySelector('[data-confirm-state-delete]').onclick=()=>{
      const previous = state.nodeStates;
      const values = matching.map(node => [node, { status: node.status, completedAt: node.completedAt, updatedAt: node.updatedAt, statusChangedAt: node.statusChangedAt }]);
      void persist(()=>{
        const stamp = now();
        for (const node of matching) Object.assign(node, { status: "todo", completedAt: "", statusChangedAt: stamp, updatedAt: stamp });
        state.nodeStates = state.nodeStates.filter(candidate => candidate.id !== stateId);
      }, () => { prompt.replaceChildren(); if (form.elements.id.value === stateId) reset(); }, () => {
        state.nodeStates = previous;
        for (const [node, snapshot] of values) if (node.status === "todo") Object.assign(node, snapshot);
      });
    };
    prompt.querySelector('[data-confirm-state-delete]').focus();
  };
  setColor(palette[0][1]);
  refresh();
  form.elements.name.focus();
}

// ------------------------------------------------------------
// Node operations and deletion
// ------------------------------------------------------------

function shellNodeSiblings(task, nodeId) {
  const path = shellNodePath(task, nodeId);
  const parent = path.at(-2);
  const siblings = parent ? parent.children : task.nodes;
  return { path, parent, siblings, index: siblings.findIndex((item) => item.id === nodeId) };
}

function shellNodeClosureActions(task, node) {
  const attrs = `data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}"`;
  const selected = LoopTaskClosure.marked(task, node);
  return `${workNodeMenu(task, node)}${node.status === "done" ? "" : `<button type="button" role="menuitemcheckbox" aria-checked="${selected}" data-action="toggle-next-action" ${attrs}>${shellIcon("arrow")}<span>${selected ? "取消下一步行动" : "设为下一步行动"}</span></button>`}
    <button type="button" role="menuitem" data-action="collect-node-knowledge" ${attrs}>${shellIcon("note")}<span>整理为知识笔记</span></button>
    ${typeof resourceSourceNotes === "function" ? resourceSourceNotes(task.id, node.id).map(item =>
      `<button type="button" role="menuitem" data-resource-action="quick-open" data-key="${escAttr(item.key)}">${shellIcon("note")}<span>${esc(item.title)}</span></button>`).join("") : ""}`;
}

function shellNodeMoveActions(task, nodeId, includeHierarchy = false) {
  const { parent, siblings, index } = shellNodeSiblings(task, nodeId);
  if (index < 0) return "";
  const moves = [["up", "上移", index === 0], ["down", "下移", index === siblings.length - 1]];
  if (includeHierarchy) moves.push(["in", "缩进为子节点", index === 0], ["out", "提升为同级节点", !parent]);
  return moves.map(([direction, label, disabled]) =>
    `<button type="button" role="menuitem" data-action="move-node" data-node-id="${escAttr(nodeId)}" data-direction="${direction}" ${disabled ? "disabled" : ""}>${shellIcon("arrow", "node-move-icon")}<span>${label}</span></button>`).join("");
}

function shellNodeOperations(trigger, nodeId) {
  const task = shellActiveTask();
  const node = findNode(task.nodes, nodeId);
  if (!node) return;
  shellMountSurface(
    `<div class="surface-popover flow-view-options" role="menu" aria-label="节点操作" data-light-dismiss>
      <button class="button" type="button" role="menuitem" data-action="edit-node-title" data-node-id="${escAttr(nodeId)}">${shellIcon("edit")}修改标题</button>
      <button class="button" type="button" role="menuitem" data-action="add-sibling-node" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(nodeId)}">${shellIcon("plus")}添加同级节点</button>
      <button class="button" type="button" role="menuitem" data-action="add-child-node" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(nodeId)}">${shellIcon("indent")}添加子节点</button>
      <button class="button" type="button" role="menuitem" data-action="open-node-status" data-node-id="${escAttr(nodeId)}" aria-haspopup="menu">${shellIcon("circle")}状态</button>
      <button class="button" type="button" role="menuitem" data-action="edit-node-conclusion" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(nodeId)}">${shellIcon("note")}编辑结论</button>
      <button class="button" type="button" role="menuitem" data-action="share-node" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(nodeId)}">${shellIcon("share")}分享此节点…</button>
      <button class="button" type="button" role="menuitem" data-action="copy-node-markdown" data-node-id="${escAttr(nodeId)}">${shellIcon("note")}复制为 Markdown</button>
      ${shellNodeClosureActions(task, node)}
      <div class="menu-divider"></div>
      ${shellNodeMoveActions(task, nodeId, true)}
      <div class="menu-divider"></div>
      <button class="button danger-action" type="button" role="menuitem" data-action="open-node-delete" data-node-id="${escAttr(nodeId)}">${shellIcon("close")}删除节点…</button>
    </div>`,
    trigger,
    225,
  );
}

function shellNodeDelete(trigger, nodeId) {
  const task = shellActiveTask();
  const node = shellNodeList(task).find((item) => item.id === nodeId);
  if (!node) return;
  if (typeof recovery26ReviewDeleteNode === "function") {
    shellCloseOverlay({ restoreFocus: false });
    recovery26ReviewDeleteNode(task.id, nodeId);
    return;
  }
  const children = flatten(node.children || []).length;
  shellMountSurface(
    `<form class="surface-popover" id="delete-node-form" role="dialog" aria-modal="true" aria-label="确认删除">${shellSurfaceHeader("删除节点")}
      <p>删除「${esc(node.title)}」？</p>
      <p class="schedule-hint">${children ? `该节点及其 ${children} 个子节点、处理记录将一并删除。` : "该节点及其处理记录将一并删除。"}</p>
      <footer><button type="button" class="button" data-action="close-dialog">取消</button><button type="submit" class="button danger-action">确认删除</button></footer>
    </form>`,
    trigger,
    320,
  );
  document.querySelector("#delete-node-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    // Phase26 routes the node's whole-subtree removal through the unified
    // archive: the Demo's own impact dialog replaces this stage's panel, and the
    // subtree keeps its parent and sibling position for a later restore.
    if (typeof recovery26ReviewDeleteNode === "function") {
      shellCloseOverlay({ restoreFocus: false });
      recovery26ReviewDeleteNode(task.id, nodeId);
      return;
    }
    shellCloseOverlay({ restoreFocus: false });
    await deleteNode(task.id, nodeId);
    render();
  });
}

function shellPathMenu(trigger, nodeId) {
  const task = shellActiveTask();
  const path = shellNodePath(task, nodeId);
  shellMountSurface(
    `<section class="surface-popover flow-path-menu" role="menu" aria-label="完整节点路径">${shellSurfaceHeader("节点路径")}
      ${path.map((node, index) => `<button class="flow-result ${node.id === nodeId ? "current" : ""}" type="button" role="menuitem" data-action="open-node-detail" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}"><small class="result-level">第 ${index + 1} 层</small><strong>${esc(node.title)}</strong></button>`).join("")}
    </section>`,
    trigger,
    340,
  );
}

// ------------------------------------------------------------
// Progress locator
// ------------------------------------------------------------

let shellLocatorQuery = "";

function shellLocatorResults() {
  const task = shellActiveTask();
  const query = shellLocatorQuery.trim().toLocaleLowerCase();
  if (!query || !task) return "";
  const list = LoopWorkspaceSession.searchFlowNodes(task.nodes, query, shellNodeStatusLabel);
  if (!list.length) {
    return `<div class="flow-locator-empty"><span>没有匹配节点</span><button class="text-button" type="button" data-action="clear-locator">清空</button></div>`;
  }
  const visible = new Set(shellVisibleFlowTitles().map(title => title.dataset.nodeId));
  return list.map(({ node, parent, level, bodyMatch }) => {
    return `<button class="flow-result ${node.id === state.selectedNodeId ? "current" : ""}" type="button" data-action="locate-flow-result" data-task-id="${escAttr(task.id)}" data-node-id="${escAttr(node.id)}" data-body-match="${bodyMatch}"><strong>${esc(node.title)}</strong><small><span class="result-level">第 ${level} 层</span>${shellNodeStatusLabel(node.status)}${parent ? ` · ${esc(parent.title)}` : " · 顶层"}${!visible.has(node.id) ? " · 显示并定位" : ""}${bodyMatch ? " · 命中结论或记录" : ""}</small></button>`;
  }).join("");
}

function shellFlowLocator(trigger) {
  if (!trigger || !shellActiveTask()) return;
  shellFlowSearchTaskId = shellActiveTask().id;
  const search = trigger.parentElement.querySelector(".flow-search");
  search.hidden = false;
  shellBindFlowLocator(search);
  search.querySelector("input").focus({ preventScroll: true });
}

function shellCloseFlowLocator(restoreFocus = true) {
  shellFlowSearchTaskId = shellLocatorQuery = "";
  const search = document.querySelector(".flow-search");
  if (!search) return;
  search.hidden = true;
  search.querySelector("input").value = "";
  search.querySelector(".flow-locator-results").replaceChildren();
  if (restoreFocus) search.parentElement.querySelector(".flow-options-trigger:enabled, .flow-toolbar-add")?.focus({ preventScroll: true });
}

function shellBindFlowLocator(search) {
  if (!search || search.hidden || !bindRenderElement(search, "inline-flow-search")) return;
  const input = search.querySelector("input");
  const host = search.querySelector(".flow-locator-results");
  let composing = false;
  const refresh = () => {
    shellLocatorQuery = input.value;
    host.innerHTML = shellLocatorResults();
  };
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; refresh(); });
  input.addEventListener("input", () => { if (!composing) refresh(); });
  search.addEventListener("keydown", event => {
    if (composing || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
    const results = [...host.querySelectorAll(".flow-result")];
    const index = results.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      shellCloseFlowLocator();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? results[index + 1] : results[index - 1];
      (next || input).focus({ preventScroll: true });
      next?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && event.target === input && results.length) {
      event.preventDefault();
      results[0].click();
    }
  });
  search.addEventListener("focusout", event => {
    if (event.relatedTarget && !search.contains(event.relatedTarget)) shellCloseFlowLocator(false);
  });
  refresh();
}

let shellFlowNavigationRuntime = null;

let shellRestoringFlowView = false;

function shellPrepareFlowReveal(task, nodeId, returnView = null) {
  const path = shellNodePath(task, nodeId);
  if (!path.length) return false;
  const outside = Boolean(state.flowFocusBranchNodeId && !path.some(node => node.id === state.flowFocusBranchNodeId));
  const hidden = !shellFlowNodeVisible(path.at(-1)) || path.slice(0, -1).some(shellFlowCollapsed);
  if (hidden || outside || shellFlowReveal?.returnView) {
    shellFlowReveal = {
      taskId: task.id, nodeId, outside,
      path: new Set(path.map(node => node.id)),
      folds: new Map(path.slice(0, -1).map(node => [node.id, false])),
      returnView: shellFlowReveal?.returnView || returnView,
    };
  }
  return true;
}

function shellExitFlowReveal() {
  const previous = shellFlowReveal?.returnView;
  shellFlowReveal = null;
  if (!previous) return;
  shellFinishNodeConclusionEdit(true);
  shellSelectFlowNode(previous.nodeId);
  shellRestoringFlowView = true;
  try { shellRenderFlowLocation(); } finally { shellRestoringFlowView = false; }
  const scroll = document.querySelector("[data-processing-flow-scroll]");
  if (scroll) scroll.scrollTop = previous.top;
  document.querySelector(".flow-options-trigger:enabled, .flow-toolbar-add")?.focus({ preventScroll: true });
}

function shellNavigateFlowNode(task, nodeId, { temporary = false, bodyMatch = false } = {}) {
  if (shellOverlayDismissBlocked()) return;
  const path = shellNodePath(task, nodeId);
  if (!path.length) return;
  const previous = temporary ? { nodeId: state.selectedNodeId, top: document.querySelector("[data-processing-flow-scroll]")?.scrollTop || 0 } : null;
  shellCloseOverlay({ restoreFocus: false });
  shellCloseFlowLocator(false);
  shellFinishNodeConclusionEdit(true);
  if (temporary || shellFlowReveal?.returnView) {
    shellPrepareFlowReveal(task, nodeId, previous);
  } else if (!shellPendingFlow) {
    shellFlowReveal = null;
    if (state.flowFocusBranchNodeId && !path.some(node => node.id === state.flowFocusBranchNodeId)) state.flowFocusBranchNodeId = "";
    const node = path.at(-1);
    if (node.status === "done" && !shellFlowNodeVisible(node)) shellHideCompletedNodes = false;
    if (shellReviewOnly && !shellFlowHasReview(node)) shellReviewOnly = false;
    path.slice(0, -1).forEach(node => { node.collapsed = false; });
  }
  if (bodyMatch) shellExpandedConclusions.add(shellConclusionKey(task.id, nodeId));
  shellSelectFlowNode(nodeId);
  shellRenderFlowLocation();
  shellFlowNavigationRuntime?.reveal(nodeId, bodyMatch);
}

function shellStartPendingFlow(task, nodeId) {
  shellFlowReveal = null;
  if (shellPendingFlow?.taskId !== task.id) shellPendingFlow = {
    taskId: task.id,
    nodeId: state.selectedNodeId,
    top: document.querySelector("[data-processing-flow-scroll]")?.scrollTop || 0,
  };
  shellNavigateFlowNode(task, nodeId);
}

function shellReturnFlowCompletion(task, undoStatus = false) {
  const previous = shellPendingFlow;
  if (previous?.taskId !== task.id) return;
  shellPendingFlow = shellFlowReveal = null;
  shellSelectFlowNode(previous.nodeId);
  shellRestoringFlowView = true;
  try { shellRenderFlowLocation(); } finally { shellRestoringFlowView = false; }
  const scroll = document.querySelector("[data-processing-flow-scroll]");
  if (scroll) scroll.scrollTop = previous.top;
  shellCompletionReadiness(task.id, shellCompletionFocusTarget(task.id), undefined, { undoStatus });
}

let shellUndoFlowStatus = null;
let shellStatusSaving = false;

async function shellChangeFlowStatus(task, node, status, trigger) {
  if (shellStatusSaving || shellFlowTransition?.taskId === task.id || node.status === status || dataProtectionMessage || dataTransferInProgress) return;
  clearWorkspaceFeedback("flow-status");
  if (shellConclusionDraft?.nodeId === node.id) shellFinishNodeConclusionEdit(true);
  const view = { pending: shellPendingFlow, reveal: shellFlowReveal, mode: shellFlowMode(), selected: state.selectedNodeId };
  const parent = node.parentId && findNode(task.nodes, node.parentId);
  const row = trigger?.closest(".flow-row") || document.querySelector(`.flow-row[data-node-id="${CSS.escape(node.id)}"]`);
  const shouldLeave = row && status === "done" && view.mode !== "all" && !view.reveal
    && (view.mode !== "review" || !node.children.some(shellFlowHasReview));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const before = { status: node.status, completedAt: node.completedAt, statusChangedAt: node.statusChangedAt, updatedAt: node.updatedAt };
  const taskStamp = task.updatedAt;
  const clearedNextAction = status === "done" && LoopTaskClosure.marked(task, node);
  markNodeStatus(task.id, node.id, status);
  if (node.status !== status) return;

  const changedAt = node.statusChangedAt;
  const current = () => state.tasks.includes(task) && findNode(task.nodes, node.id) === node
    && node.status === status && node.statusChangedAt === changedAt;
  shellStatusSaving = true;
  let saved = false;
  try {
    save();
    saved = await flushSave();
  } catch {
    // The persistence layer also reports desktop write failures.
  } finally {
    shellStatusSaving = false;
  }
  if (!saved) {
    if (current()) {
      Object.assign(node, before);
      if (clearedNextAction && !LoopTaskClosure.marked(task, node)) LoopTaskClosure.toggleNextAction(task, node);
      if (task.updatedAt === changedAt) task.updatedAt = taskStamp;
      save();
    }
    showWorkspaceError("节点状态保存失败，请重试。", "task-save");
    render();
    return;
  }

  const { pending } = view;
  if (status === "done" && parent && parent.status !== "done" && flatten(parent.children).every(child => child.status === "done")) {
    shellFlowParentReady = { taskId: task.id, nodeId: parent.id };
  } else if (shellFlowParentReady?.taskId === task.id && [node.id, parent?.id].includes(shellFlowParentReady.nodeId)) {
    shellFlowParentReady = null;
  }
  const undo = async () => {
    if (!current() || shellStatusSaving) return;
    shellStatusSaving = true;
    const after = { status: node.status, completedAt: node.completedAt, statusChangedAt: node.statusChangedAt, updatedAt: node.updatedAt };
    const updatedAt = task.updatedAt;
    const stamp = now();
    Object.assign(node, before, { statusChangedAt: stamp, updatedAt: stamp });
    const restoreNextAction = clearedNextAction && !LoopTaskClosure.marked(task, node);
    if (restoreNextAction) LoopTaskClosure.toggleNextAction(task, node);
    task.updatedAt = stamp;
    let restored = false;
    try {
      save();
      restored = await flushSave();
    } catch {
      // Keep the saved state if the undo write failed.
    } finally {
      shellStatusSaving = false;
    }
    if (!restored) {
      if (node.status === before.status && node.statusChangedAt === stamp) {
        Object.assign(node, after);
        if (restoreNextAction) Object.assign(task, LoopTaskClosure.normalizeFields(task));
      }
      if (task.updatedAt === stamp) task.updatedAt = updatedAt;
      save();
      showWorkspaceError("节点状态撤销未保存。", "task-save");
      render();
      return;
    }
    if (shellFlowTransition?.nodeId === node.id) shellFlowTransition = null;
    if (shellFlowParentReady?.taskId === task.id && shellFlowParentReady.nodeId === parent?.id) shellFlowParentReady = null;
    clearWorkspaceFeedback("flow-status");
    if (state.activeTaskId === task.id && state.taskPane === "flow" && !shellIsWide()) {
      if (pending) shellPendingFlow = pending;
      shellNavigateFlowNode(task, node.id, { temporary: true });
    } else render();
  };

  const advance = () => {
    const ownsView = state.activeTaskId === task.id && state.taskPane === "flow" && shellPendingFlow === view.pending
      && shellFlowReveal === view.reveal && shellFlowMode() === view.mode && state.selectedNodeId === view.selected;
    if (!current() || !ownsView) {
      if (state.activeTaskId === task.id && state.taskPane === "flow") render();
      return;
    }
    const focusAt = document.activeElement;
    const focusInRow = focusAt === trigger || focusAt === document.body || focusAt?.closest(".flow-row")?.dataset.nodeId === node.id;
    if (shouldLeave) {
      const nextId = pending
        ? LoopWorkspaceSession.nextPendingNode(flatten(task.nodes, sort), node.id)?.id
        : shellAdjacentFlowNode(node.id, new Set([node.id]));
      if (nextId && pending) { shellNavigateFlowNode(task, nextId); return; }
      if (focusInRow || state.selectedNodeId === node.id || pending) shellSelectFlowNode(nextId || "");
      render();
      if (focusInRow || pending) {
        if (nextId) shellFocusFlowNode(nextId, { reveal: true });
        else (document.querySelector('[data-action="finish-flow-task"], [data-action="return-flow-completion"]') || document.querySelector('.flow-options-trigger'))?.focus({ preventScroll: true });
      }
      return;
    }
    render();
    if (focusInRow && (trigger?.matches(".node-status, .status-option, .node-status-tag") || focusAt === document.body)) {
      document.querySelector(`.node-status[data-node-id="${CSS.escape(node.id)}"]`)?.focus({ preventScroll: true });
    }
  };

  if (shouldLeave && !reduceMotion && !shellFlowTransition && state.activeTaskId === task.id && state.taskPane === "flow") {
    const transition = shellFlowTransition = { taskId: task.id, nodeId: node.id };
    row.classList.add("is-completing");
    setTimeout(() => {
      if (shellFlowTransition !== transition) return;
      shellFlowTransition = null;
      advance();
    }, 550);
  } else advance();
  if (current()) {
    showWorkspaceFeedback(`已标为${shellNodeStatusLabel(status)}`,
      '<button type="button" class="text-button" data-action="undo-flow-status">撤销</button>',
      { source: "flow-status", onDismiss: () => { if (shellUndoFlowStatus === undo) shellUndoFlowStatus = null; } });
    if (workspaceFeedback?.source === "flow-status") shellUndoFlowStatus = undo;
  }
}

function shellBindFlowNavigation() {
  const pane = document.querySelector(".flow-pane");
  shellBindFlowLocator(document.querySelector(".flow-search"));
  if (pane && shellFlowNavigationRuntime?.pane === pane) {
    shellFlowNavigationRuntime.refresh();
    return;
  }
  shellFlowNavigationRuntime?.destroy();
  shellFlowNavigationRuntime = null;
  if (!pane) return;
  const scroll = pane.closest("[data-processing-flow-scroll]") || pane.querySelector(".flow-scroll");
  const bar = pane.querySelector("#flowPathbar");
  const nav = bar?.querySelector("[data-flow-breadcrumb]");
  const acts = bar?.querySelector(".fp-acts");
  if (!scroll || !nav || !acts) return;
  const taskId = pane.querySelector(".flow-scroll").dataset.taskId;
  const controller = new AbortController();
  const task = () => shellActiveTask()?.id === taskId ? shellActiveTask() : null;
  let previous;
  let flashFrame;
  let flashTimer;

  const refresh = () => {
    const record = task();
    if (!pane.isConnected || !record) return;
    const view = shellFlowPathbarContent(record);
    const oldScroll = scroll.scrollTop;
    const oldHeight = bar.offsetHeight;
    bar.hidden = !view.current;
    if (previous && Boolean(previous.current) !== Boolean(view.current)) {
      scroll.scrollTop = oldScroll + (bar.offsetHeight ? bar.offsetHeight + 6 : -oldHeight - 6);
    }
    if (previous?.crumbs === view.crumbs && previous?.actions === view.actions) return;
    const active = document.activeElement;
    const menu = shellOverlay()?.querySelector(".flow-navigation-menu");
    const restore = bar.contains(active) || menu?.contains(active);
    const focusAttr = ["data-flow-nav-id", "data-flow-nav-overflow", "data-flow-path-action"].find(attr => active?.hasAttribute(attr));
    const changedPath = menu && (menu.dataset.flowTaskId !== taskId || previous?.crumbs !== view.crumbs);
    if (changedPath) shellCloseOverlay({ restoreFocus: false });
    nav.dataset.currentNode = view.current;
    if (previous?.crumbs !== view.crumbs) nav.innerHTML = view.crumbs;
    if (previous?.actions !== view.actions) acts.innerHTML = view.actions;
    previous = view;
    if (restore && !active?.isConnected) {
      const match = focusAttr && bar.querySelector(`[${focusAttr}="${CSS.escape(active.getAttribute(focusAttr))}"]`);
      (match || bar.querySelector("button[aria-current], button") || pane.closest(".task-work-main")?.querySelector(".flow-options-trigger"))?.focus({ preventScroll: true });
    }
  };

  const reveal = (id, inConclusion = false) => {
    const title = pane.querySelector(`.flow-row:not([inert]) .node-title[data-node-id="${CSS.escape(id)}"]`);
    const row = title?.closest(".flow-row");
    if (!row || row.closest("[inert]")) return;
    const target = inConclusion && row.querySelector(".node-conclusion-preview") || row;
    const rowRect = target.getBoundingClientRect(), bounds = scroll.getBoundingClientRect();
    const pinned = bar.offsetHeight;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
    scroll.scrollTo({
      top: scroll.scrollTop + rowRect.top + rowRect.height / 2 - bounds.top - (bounds.height + pinned) / 2,
      behavior,
    });
    title.focus({ preventScroll: true });
    pane.querySelector(".jump-flash")?.classList.remove("jump-flash");
    target.classList.add("jump-flash");
    cancelAnimationFrame(flashFrame);
    clearTimeout(flashTimer);
    flashFrame = requestAnimationFrame(() => {
      flashTimer = setTimeout(() => target.classList.remove("jump-flash"), 1200);
    });
  };

  const navigate = id => {
    const record = task();
    if (!pane.isConnected || !record) return;
    const node = findNode(record.nodes, id);
    if (node) shellNavigateFlowNode(record, id, { temporary: !shellFlowNodeVisible(node) });
  };

  const openPath = trigger => {
    const record = task();
    if (!record) return;
    const path = shellNumberedNodePath(record, nav.dataset.currentNode);
    const surface = shellMountSurface(`<section class="surface-popover flow-path-menu flow-navigation-menu" role="dialog" aria-label="完整节点路径">
      ${shellSurfaceHeader("节点路径")}${path.map(({ node, number }) => `<button class="flow-result" type="button" data-flow-nav-id="${escAttr(node.id)}"><small>${esc(number)}</small><strong>${esc(node.title)}</strong></button>`).join("")}</section>`, trigger, 340);
    if (!surface) return;
    surface.dataset.flowTaskId = taskId;
    surface.dataset.returnFocus = "[data-flow-nav-overflow]";
    surface.addEventListener("click", event => {
      const button = event.target.closest("[data-flow-nav-id]");
      if (!button) return;
      event.stopPropagation();
      navigate(button.dataset.flowNavId);
    });
  };

  bar.addEventListener("click", async event => {
    const button = event.target.closest("button");
    const record = task();
    if (!button || !record || shellOverlayDismissBlocked()) return;
    event.stopPropagation();
    if (button.dataset.flowNavId) return navigate(button.dataset.flowNavId);
    if (button.hasAttribute("data-flow-nav-overflow")) return openPath(button);
    const action = button.dataset.flowPathAction;
    if (action === "review") {
      const next = shellNodeList(record).find(node => node.status === "review");
      if (next) navigate(next.id);
    } else if (action === "root" || action === "branch") {
      shellFinishNodeConclusionEdit(true);
      const branch = action === "branch" && !state.flowFocusBranchNodeId ? findNode(record.nodes, button.dataset.nodeId) : null;
      state.flowFocusBranchNodeId = branch?.id || "";
      if (action === "root") shellSelectFlowNode("");
      if (branch) branch.collapsed = false;
      render();
      const selected = state.selectedNodeId;
      const runtime = shellFlowNavigationRuntime;
      requestAnimationFrame(() => {
        if (state.activeTaskId !== taskId) return;
        if (selected) runtime?.reveal(selected);
        else {
          const bar = document.querySelector("#flowPathbar");
          const scroller = bar?.closest("[data-processing-flow-scroll]") || bar?.closest(".flow-scroll");
          if (scroller) scroller.scrollTop = 0;
          (bar?.querySelector("button") || document.querySelector(".flow-options-trigger"))?.focus({ preventScroll: true });
        }
      });
    } else if (action === "copy") {
      const path = shellNumberedNodePath(record, nav.dataset.currentNode).map(({ node, number }) => `${number} ${node.title || "未命名节点"}`).join(" / ");
      if (!path) return;
      try {
        await navigator.clipboard.writeText(path);
        shellToast("已复制节点路径");
      } catch {
        showWorkspaceError("无法写入剪贴板，请重试。");
      }
    }
  }, { signal: controller.signal });
  const dock = pane.querySelector(".flow-context");
  const measureDock = () => {
    if (dock) pane.style.setProperty("--flow-dock-clearance", `${Math.ceil(dock.getBoundingClientRect().height) + 24}px`);
  };
  const observer = dock && new ResizeObserver(measureDock);
  if (dock) { measureDock(); observer.observe(dock); }
  shellFlowNavigationRuntime = { pane, navigate, reveal, refresh, destroy() {
    observer?.disconnect();
    controller.abort();
    cancelAnimationFrame(flashFrame);
    clearTimeout(flashTimer);
  } };
  refresh();
}

// ------------------------------------------------------------
// Combined filter / update panel
// ------------------------------------------------------------

function shellOpenFlowOptions(trigger, task) {
  if (!trigger || !task) return;
  if (shellOverlay()?.querySelector('.flow-view-options')) {
    shellCloseOverlay();
    return;
  }
  const mode = shellFlowMode();
  const options = [["all", "全部"], ["pending", "待处理"], ["review", "仅待确认"]];
  const surface = shellMountSurface(`<section class="surface-popover flow-view-options" role="dialog" aria-label="处理流视图" data-light-dismiss>
    ${options.map(([value, label]) => `<button type="button" data-action="set-flow-mode" data-value="${value}" aria-pressed="${mode === value}">${label}${mode === value ? shellIcon("check", "flow-option-check") : ""}</button>`).join("")}
    <button type="button" data-action="save-flow-template" data-task-id="${escAttr(task.id)}">保存整树为模板</button>
    <button type="button" data-action="use-flow-template">使用模板…</button>
  </section>`, trigger, 148);
  if (!surface) return;
  const right = trigger.getBoundingClientRect().right;
  surface.style.left = `${right - surface.offsetWidth}px`;
  shellClampFloatingSurface(surface);
}

function shellOption(value, label, selected) {
  return `<option value="${escAttr(value)}" ${String(selected) === String(value) ? "selected" : ""}>${esc(label)}</option>`;
}

function shellAdvancedListFilter(trigger) {
  const today = shellRoute() === "today";
  const kinds = [["all", "全部"], ["task", "任务"], ["quick", "速记"]];
  const statuses = [["active", "未完成"], ["all", "全部"], ["done", "已完成"]];
  if (!today) statuses.push(["blocked", "卡住"], ["later", "稍后"]);
  shellMountSurface(
    `<form class="surface-popover" id="combined-filter-form" role="dialog" aria-modal="true" aria-label="筛选记录">${shellSurfaceHeader("筛选")}
      <div class="filter-fields">
        <div><label for="record-kind">记录类型</label><select id="record-kind" name="kind">${kinds.map(([value, label]) => shellOption(value, label, state.captureSourceFilter)).join("")}</select></div>
        <div><label for="record-status">任务状态</label><select id="record-status" name="status">${statuses.map(([value, label]) => shellOption(value, label, today ? state.todayFilter : state.taskFilter)).join("")}</select></div>
        <div><label for="record-priority">优先级</label><select id="record-priority" name="priority">${Object.entries(SHELL_PRIORITY_FILTER_LABELS).map(([value, label]) => shellOption(value, label, state.priorityFilter)).join("")}</select></div>
        <div><label for="record-deadline">截止范围</label><select id="record-deadline" name="deadline">${Object.entries(SHELL_DEADLINE_SCOPE_LABELS).map(([value, label]) => shellOption(value, label, state.taskDeadlineFilter)).join("")}</select></div>
      </div>
      <footer><button type="button" class="text-button" data-action="clear-list-filters">清除筛选</button><button type="submit" class="button primary">应用</button></footer>
    </form>`,
    trigger,
    276,
  );
  document.querySelector("#combined-filter-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    state.captureSourceFilter = normalizeCaptureSourceFilter(String(data.get("kind")));
    if (today) {
      state.todayFilter = normalizeTaskFilter(String(data.get("status")));
      if (state.todayFilter === "done") state.todayDoneOpen = true;
    }
    state.taskFilter = today ? "today" : normalizeTaskFilter(String(data.get("status")));
    state.priorityFilter = normalizePriorityFilter(String(data.get("priority")));
    state.taskDeadlineFilter = Object.hasOwn(SHELL_DEADLINE_SCOPE_LABELS, String(data.get("deadline"))) ? String(data.get("deadline")) : "all";
    state.taskDateFilter = "";
    shellCloseOverlay();
    if (!filteredTasks().some((task) => task.id === state.activeTaskId)) state.activeTaskId = "";
    save();
    render();
  });
}

function shellListMenuLabel(label, icon = "", checked = false) {
  return `${icon ? shellIcon(icon, "menu-icon") : ""}<span title="${escAttr(label)}">${esc(label)}</span>${checked ? shellIcon("check", "menu-check") : ""}`;
}

function shellCombinedFilter(trigger) {
  const item = (label, action, value, checked, icon, radio = false) => `<button type="button" data-action="${action}" data-value="${value}" role="menuitem${checked === undefined ? "" : radio ? "radio" : "checkbox"}"${checked === undefined ? "" : ` aria-checked="${checked}"`}>${shellListMenuLabel(label, icon, checked)}</button>`;
  const group = (title, items) => `<p class="list-menu-label">${title}</p>${items.join("")}`;
  const stateIcons = { overdue: "clock", review: "review", recur: "repeat", nodue: "calendar" };
  const groups = [
    group("排序方式", Object.entries(SHELL_TASK_LIST_SORTS).map(([value, label]) => item(label, "set-list-sort", value, state.taskListSort === value, "", true))),
    group("状态与属性筛选", Object.entries(SHELL_TASK_LIST_STATES).map(([value, label]) => item(value === "review" ? "有待确认节点" : label, "set-list-state", value, state.taskListState === value, stateIcons[value]))),
    group("优先级", [["high", "高"], ["medium", "中"], ["low", "低"]].map(([value, label]) => item(label, "set-list-priority", value, state.priorityFilter === value, "flag"))),
    group("标记", Object.entries(SHELL_TASK_TAG_LABELS).map(([value, label]) => item(label, "set-list-tag", value, state.taskListTag === value, value === "blocked" ? "pauseCircle" : "clock"))),
  ];
  shellMountSurface(`<section class="surface-popover list-action-menu filter-menu" role="menu" aria-label="筛选与更多" data-light-dismiss>${groups.join('<div class="menu-divider"></div>')}</section>`, trigger, 200, { alignRight: true });
}

function shellClearListChip(key) {
  switch (key) {
    case "query":
      state.query = "";
      state.searchOpen = false;
      break;
    case "priority": state.priorityFilter = "all"; break;
    case "tag": state.taskListTag = ""; break;
    case "state": state.taskListState = ""; break;
    case "sort": state.taskListSort = "deadline"; break;
    case "source": state.captureSourceFilter = "all"; break;
    case "scope":
      if (["blocked", "later"].includes(state.taskFilter)) state.taskFilter = "all";
      break;
    case "deadline": state.taskDeadlineFilter = "all"; break;
  }
}

function shellRevealQuickDestination(taskId, nodeId = "", noteId = "") {
  if (!state.tasks.some((task) => task.id === taskId)) return false;
  openTaskFromGlobalList(taskId, nodeId);
  state.activeGroupId = ALL_TASKS_GROUP_ID;
  state.taskPane = "flow";
  if (noteId) {
    const note = knowledgeFindDocument(noteId);
    if (note) knowledgeAttach(note);
  }
  if (nodeId) {
    shellReviewOnly = false;
    requestAnimationFrame(() => shellFocusFlowNode(nodeId, { reveal: true }));
  }
  return true;
}

function shellLinkQuickKnowledge(task, text) {
  const excerpt = text.trim().replace(/\s+/g, " ");
  const title = excerpt.slice(0, 18) + (excerpt.length > 18 ? "…" : "");
  const stamp = now();
  const noteId = id("document");
  const note = {
    id: noteId, title, creatorTaskId: task.id, notes: `# ${title}\n\n${text}\n`,
    createdAt: stamp, updatedAt: stamp,
    knowledgeNote: knowledgeDocument.markDocumentEdited(
      knowledgeDocument.createKnowledgeNoteMetadata({ taskId: noteId, title, createdAt: stamp })
    ),
  };
  const tabs = state.knowledgeWorkspace;
  const split = knowledgeSplitLayout(task);
  task.knowledgeNoteIds = knowledgeDocument.normalizeNoteLinks([...knowledgeDocument.taskNoteIds(task, state.knowledgeDocuments), noteId]);
  state.knowledgeDocuments.push(note);
  tabs.tabsByTask[task.id] = knowledgeDocument.normalizeNoteLinks([...(tabs.tabsByTask[task.id] || []), noteId]);
  if (tabs.taskId === task.id) tabs.openIds = tabs.tabsByTask[task.id].slice();
  if (split) split[split.active + "Tabs"].push(noteId);
  return noteId;
}

let shellQuickTriageBusy = false;

function shellQuickNext(ids, removed, currentId) {
  return LoopWorkspaceSession.nextQuickNote(ids, new Set(removed), currentId);
}

function shellSelectQuickNext(nextId, previousIds) {
  if (!nextId) return false;
  if (!previousIds.includes(state.activeTaskId) && !state.quickInboxOpen) return false;
  activateRepositoryTask(nextId);
  state.quickInboxOpen = true;
  state.taskPane = "flow";
  requestAnimationFrame(() => {
    if (state.activeTaskId !== nextId) return;
    const row = document.querySelector(`[data-task-row="${CSS.escape(nextId)}"] .task-select`);
    row?.scrollIntoView({ block: "nearest" });
    if (!shellOverlayIsOpen()) row?.focus({ preventScroll: true });
  });
  return true;
}

async function shellConvertQuickNotes(ids, currentId, dialog) {
  const quickIds = shellOpenQuickTasks().map(task => task.id);
  const selected = ids.map(id => state.tasks.find(task => task.id === id && quickIds.includes(id)))
    .filter(task => task && shellQuickText(task).trim());
  if (!selected.length || shellQuickTriageBusy) return;
  shellQuickTriageBusy = true;
  recovery26Capture();
  const result = await workTransaction(() => {
    for (const task of selected) {
      promoteQuickToLight(task);
      task.updatedAt = now();
    }
    return { ok: true };
  }).finally(() => { shellQuickTriageBusy = false; });
  if (!result.ok) {
    showWorkspaceError(result.message, "task-save");
    return;
  }
  const nextId = shellQuickNext(quickIds, selected.map(task => task.id), currentId);
  dialog?.removeAttribute("aria-busy");
  shellCloseOverlay({ restoreFocus: false });
  if (selected.length === 1 || !shellSelectQuickNext(nextId, quickIds)) shellRevealQuickDestination(selected[0].id);
  workReceipt(result, selected.length === 1 ? "已转为轻事项" : `已将 ${selected.length} 条速记转为轻事项`, () => restoreCapture(currentId));
  return result;
}

function shellOpenQuickBatch() {
  const notes = shellOpenQuickTasks().filter(task => shellQuickText(task).trim());
  if (!notes.length) return;
  const form = shellListCompactDialog({
    title: "批量转为任务", icon: "bolt", formId: "quick-batch-form", className: "quick-batch-modal",
    returnFocus: '[data-action="quick-batch-convert"]',
    body: `<label class="qm-item"><input type="checkbox" data-quick-all>全选速记</label>
      <div class="qm-list">${notes.map(task => `<label class="qm-item"><input type="checkbox" name="note" value="${escAttr(task.id)}"><span class="qt">${esc(shellQuickText(task))}</span></label>`).join("")}</div>`,
    footer: `${SHELL_LIST_MODAL_CANCEL}<button type="submit" class="button primary" disabled>转为任务</button>`,
  });
  const all = form.querySelector("[data-quick-all]");
  const options = [...form.querySelectorAll('[name="note"]')];
  const submit = form.querySelector('[type="submit"]');
  form.addEventListener("change", event => {
    if (event.target === all) options.forEach(option => { option.checked = all.checked; });
    const count = options.filter(option => option.checked).length;
    all.checked = count === options.length;
    all.indeterminate = count > 0 && !all.checked;
    submit.disabled = !count;
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (shellQuickTriageBusy) return;
    const ids = options.filter(option => option.checked).map(option => option.value);
    if (!ids.length) return;
    form.setAttribute("aria-busy", "true");
    const controls = [...form.querySelectorAll("button:not(:disabled), input")];
    controls.forEach(control => { control.disabled = true; });
    if (await shellConvertQuickNotes(ids, state.activeTaskId, form)) render();
    else {
      form.removeAttribute("aria-busy");
      controls.forEach(control => { control.disabled = false; });
    }
  });
  all.focus();
}

function shellOpenQuickMerge(task, trigger) {
  const text = shellQuickText(task);
  if (!text.trim()) return;
  const targets = () => state.tasks.filter((item) => item.status === "active" && !shellTaskIsNote(item));
  let sourceId = task.id;
  let targetId = shellActiveTask()?.id || "";
  let mode = "node";
  let composing = false;
  const returnFocus = trigger?.dataset.taskId
    ? `${trigger.closest(".qrow") ? ".qrow" : ".note-ws"} [data-action="quick-merge"][data-task-id="${CSS.escape(task.id)}"]`
    : "";
  const form = shellListCompactDialog({
    title: "将速记归入已有任务",
    icon: "folderOutline",
    formId: "quick-merge-form",
    className: "quick-merge-modal",
    returnFocus,
    body: `<div class="bak-scope">${shellIcon("bolt")}<span data-qm-source title="${escAttr(text)}">${esc(text)}</span></div>
      <div class="qm-mode"><span>归入方式</span><div class="set-seg" role="group" aria-label="归入方式">
        <button type="button" class="on" data-qm-mode="node" aria-pressed="true">逐行作为处理流节点</button>
        <button type="button" data-qm-mode="note" aria-pressed="false">作为知识笔记</button>
      </div></div>
      <div class="list-modal-field qm-search">${shellIcon("search")}<input id="qmSearch" placeholder="搜索目标任务" aria-label="搜索目标任务" autocomplete="off"></div>
      <div class="qm-list" role="group" aria-label="进行中任务"></div>
      <label class="qm-parent">归入位置 <select name="parentId" aria-label="归入位置"></select></label>
      <p class="qm-error" role="alert" hidden></p>`,
    footer: `${SHELL_LIST_MODAL_CANCEL}<button class="button primary" type="submit">确认归入</button>`,
  });
  const input = form.querySelector("#qmSearch");
  const list = form.querySelector(".qm-list");
  const parent = form.elements.parentId;
  let parentTaskId = "";
  const refreshParents = () => {
    const previous = parentTaskId === targetId ? parent.value : "";
    const target = targets().find(item => item.id === targetId);
    parentTaskId = targetId;
    const nodes = target ? shellNodeList(target) : [];
    parent.innerHTML = '<option value="">处理流根层级</option>' + nodes.map(node =>
      `<option value="${escAttr(node.id)}">${esc(shellNumberedNodePath(target, node.id).at(-1)?.number || "")} ${esc(node.title)}</option>`).join("");
    parent.value = nodes.some(node => node.id === previous) ? previous : "";
    parent.closest("label").hidden = mode !== "node" || !target;
  };
  const submit = form.querySelector('[type="submit"]');
  const refresh = () => {
    const query = input.value.trim().toLocaleLowerCase();
    const matches = targets().filter((item) => item.title.toLocaleLowerCase().includes(query));
    if (!matches.some((item) => item.id === targetId)) targetId = matches[0]?.id || "";
    const top = list.scrollTop;
    list.innerHTML = matches.map((item) => {
      const selected = item.id === targetId;
      return `<button type="button" class="qm-item${selected ? " on" : ""}" data-qm-tid="${escAttr(item.id)}" aria-pressed="${selected}">
        <span class="qt">${esc(item.title)}</span><span class="qg">${esc(shellGroupTitle(item.groupId))}</span>${selected ? shellIcon("check") : ""}
      </button>`;
    }).join("") || '<div class="qm-empty">没有匹配的进行中任务</div>';
    list.scrollTop = top;
    submit.disabled = !targetId;
    refreshParents();
  };
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; refresh(); });
  input.addEventListener("input", (event) => {
    if (!composing && !event.isComposing) refresh();
  });
  input.addEventListener("keydown", (event) => {
    if (composing || event.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      if (event.key === "Enter") event.preventDefault();
    }
  });
  form.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-qm-mode], [data-qm-tid]");
    if (!choice) return;
    event.stopPropagation();
    if (choice.dataset.qmMode) {
      mode = choice.dataset.qmMode;
      form.querySelectorAll("[data-qm-mode]").forEach((button) => {
        const active = button === choice;
        button.classList.toggle("on", active);
        button.setAttribute("aria-pressed", String(active));
      });
      refreshParents();
    } else {
      targetId = choice.dataset.qmTid;
      refresh();
      list.querySelector(".qm-item.on")?.focus({ preventScroll: true });
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (composing || form.getAttribute("aria-busy") === "true") return;
    const target = targets().find((item) => item.id === targetId);
    const source = state.tasks.find((item) => item.id === sourceId && shellTaskIsNote(item));
    const parentNode = parent.value && target ? findNode(target.nodes, parent.value) : null;
    if (!target || !source || mode === "node" && parent.value && !parentNode) { refresh(); return; }
    const quickIds = shellOpenQuickTasks().map(task => task.id);
    const body = shellQuickText(source);
    if (!body.trim()) return;
    const controls = [...form.querySelectorAll("button:not(:disabled), input, select")];
    form.setAttribute("aria-busy", "true");
    controls.forEach((control) => { control.disabled = true; });
    recovery26Capture();
    let nodeId = "";
    let noteId = "";
    const outcome = await workTransaction(() => {
      if (mode === "node") {
        const nodes = body.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
          .map(title => ({ ...makeNode(target.id, null, 1), title }));
        if (!workAppend(target, parentNode?.id, nodes)) return { ok: false, message: "归入位置已改变，请重新选择" };
        nodeId = nodes[0].id;
      } else {
        noteId = shellLinkQuickKnowledge(target, body);
      }
      target.updatedAt = now();
      return recovery26DeleteRecords([source.id]);
    });
    form.removeAttribute("aria-busy");
    if (!outcome.ok) {
      const error = form.querySelector(".qm-error");
      error.textContent = outcome.message;
      error.hidden = false;
      controls.forEach((control) => { control.disabled = false; });
      return;
    }
    const nextId = shellQuickNext(quickIds, [source.id], source.id);
    const next = state.tasks.find(item => item.id === nextId && shellQuickText(item).trim());
    if (next && shellSelectQuickNext(next.id, quickIds) && form.isConnected) {
      sourceId = next.id;
      const preview = form.querySelector("[data-qm-source]");
      preview.textContent = preview.title = shellQuickText(next);
      const error = form.querySelector(".qm-error");
      error.hidden = true;
      controls.forEach(control => { control.disabled = false; });
      refresh();
      input.focus({ preventScroll: true });
    } else shellCloseOverlay({ restoreFocus: false });
    if (noteId) {
      scheduleKnowledgeRecovery(noteId, knowledgeFindDocument(noteId).notes);
      knowledgeDidEdit(noteId);
    }
    render();
    const type = nodeId ? "处理流节点" : "知识笔记";
    workReceipt(outcome, `已作为${type}加入「${target.title}」`, () => restoreCapture(source.id),
      `<button type="button" class="text-button" data-action="view-quick-merge" data-task-id="${escAttr(target.id)}" data-node-id="${escAttr(nodeId)}" data-note-id="${escAttr(noteId)}">前往查看</button>`);
  });
  refresh();
  input.focus();
}

function shellUpdatePanelBody() {
  return renderUpdateSurface(appUpdateState);
}

function renderUpdateSurface(update, { prompt = false } = {}) {
  const { status, macInstaller, retryAction } = update;
  const current = `v${update.currentVersion || APP_VERSION}`;
  const target = update.version ? `Loop v${update.version}` : "Loop";
  const dismiss = prompt ? 'data-update-prompt-action="snooze"' : 'data-action="close-dialog"';
  const button = (attributes, label, primary = false) =>
    `<button type="button" class="upd-surface-${primary ? "primary" : "link"}" ${attributes}>${esc(label)}</button>`;
  let title = "应用更新";
  let message = `Loop ${current}`;
  let help = "尚未检查更新。";
  let primary = button('data-update-action="check"', "检查更新", true);
  let secondary = "";
  switch (status) {
    case "latest":
      help = "已是最新版本。";
      break;
    case "unsupported":
      help = "开发版或当前运行环境暂不支持应用内更新。";
      primary = button('data-update-action="check" disabled', "检查更新", true);
      break;
    case "checking":
      message = "正在检查更新…";
      help = "检查期间可继续使用 Loop。";
      primary = button('data-update-action="check" disabled', "检查中…", true);
      break;
    case "available":
      title = "可用更新";
      message = `${target} 可下载`;
      help = `当前 ${current}。` + (macInstaller
        ? "下载后将备份并退出。打开安装包后，把 Loop 拖入「应用程序」。"
        : "下载后可选择何时退出并安装。");
      primary = button('data-update-action="download"', macInstaller ? "下载并更新" : "下载更新", true);
      secondary = prompt
        ? button(dismiss, "稍后") + button('data-update-prompt-action="skip"', "跳过此版本")
        : button('data-update-action="check"', "检查更新") + button(dismiss, "稍后");
      break;
    case "downloading":
      message = `正在下载 ${target}…`;
      help = "可收起卡片并继续使用 Loop，下载会在后台继续。";
      primary = button(dismiss, "在后台继续下载", true);
      secondary = button('data-update-prompt-action="cancel"', "取消下载");
      break;
    case "downloaded":
      title = "更新已就绪";
      message = `${target} 已就绪`;
      help = update.errorCode
        ? "升级前保存未完成，应用没有退出。请检查磁盘空间或权限后重试。"
        : "安装前会自动保存并备份当前工作区。";
      primary = button('data-update-action="install"', macInstaller ? "备份并退出" : "安装并重启", true);
      secondary = button(dismiss, "稍后安装");
      break;
    case "preparing":
      message = "正在保存并准备升级…";
      help = "正在安全写入任务与知识笔记草稿。";
      primary = button("disabled", "正在准备更新…", true);
      break;
    case "installing":
      message = "正在安装更新…";
      help = macInstaller ? "Loop 退出后会打开安装包。" : "应用即将自动重启，请稍候。";
      primary = button("disabled", message, true);
      break;
    case "error": {
      const operation = { check: "检查", download: "下载", install: "安装" }[retryAction];
      message = retryAction === "check" ? "检查更新失败" : `${operation}失败`;
      help = updateErrorPresentation(update.errorCode).detail;
      primary = button(`data-update-action="${escAttr(retryAction)}"`, `重试${operation}`, true);
      if (retryAction !== "check") secondary = button('data-update-action="check"', "重新检查");
      break;
    }
  }
  const sameVersion = status === "available" && update.sameVersionOnRecheck;
  const summary = prompt && status === "available" ? updatePromptSummaryText(update) : "";
  return `<header class="upd-surface-top">
      <h2>${title}</h2>
      <button type="button" class="upd-surface-close" ${dismiss} aria-label="${status === "downloading" ? "收起下载" : "关闭更新"}">${shellIcon("close")}</button>
    </header>
    <div class="upd-surface-body">
      <p class="upd-surface-status${status === "error" ? " is-error" : ""}" role="status">${esc(message)}</p>
      <p class="upd-surface-help">${esc(help)}</p>
      ${sameVersion ? `<p class="upd-surface-note" role="status">${UPDATE_SAME_VERSION_MESSAGE}</p>` : ""}
      ${summary ? `<p class="upd-surface-note">${esc(summary)}</p>` : ""}
      ${renderUpdateProgress(update)}
      ${prompt ? "" : renderUpdateReleaseNotes(update)}
    </div>
    ${primary}
    <footer class="upd-surface-foot">
      ${renderUpdateReleaseLink()}
      ${secondary ? `<div class="upd-surface-foot-right">${secondary}</div>` : ""}
    </footer>`;
}

function shellUpdatePanel(trigger) {
  const anchor = document.querySelector('.nav-bottom [data-action="open-update-panel"]') || trigger;
  const panel = shellMountSurface(`<section class="surface-popover utility-popover upd-surface" aria-label="软件更新"
    role="dialog">${shellUpdatePanelBody()}</section>`, anchor, 332);
  if (!panel) return;
  refreshUpdateProgress(panel, appUpdateState);
  panel.addEventListener("toggle", () => shellPositionUpdatePanel(panel), true);
  shellPositionUpdatePanel(panel, anchor);
  renderUpdatePromptCard();
}

function shellPositionUpdatePanel(panel, anchor = document.querySelector('.nav-bottom [data-action="open-update-panel"]')) {
  if (!panel || !anchor?.getBoundingClientRect) return;
  const rect = anchor.getBoundingClientRect();
  panel.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - panel.offsetWidth - 12))}px`;
  panel.style.top = `${Math.max(12, rect.top - panel.offsetHeight - 8)}px`;
  shellClampFloatingSurface(panel);
}

/** Keep an open 软件更新 popover in step with the state (progress, errors). */
function shellRefreshUpdatePanel() {
  const panel = document.querySelector('.utility-popover[aria-label="软件更新"]');
  if (!panel) return false;
  if (!refreshUpdateProgress(panel, appUpdateState)) {
    replaceUpdateSurfaceContent(panel, shellUpdatePanelBody());
  }
  shellPositionUpdatePanel(panel);
  return true;
}

// ------------------------------------------------------------
// Task property overlays
//
// Ported from the Demo's showChoiceMenu / showDeadline / showRecurrence /
// showMoveRecord (loop-plane-phase1.html). The project stores the deadline as
// one ISO timestamp while the Demo keeps a display string plus a date and a
// time; the panel keeps the Demo's date+time presentation and writes the
// combined timestamp back through the existing field.
// ------------------------------------------------------------

function shellChoiceMenu(trigger, title, options, selected) {
  const rect = trigger.getBoundingClientRect();
  const taskId = trigger.dataset.taskId || shellActiveTask()?.id || "";
  const overlay = shellOverlay();
  overlay.innerHTML = `<div class="priority-popover" role="menu" aria-label="${escAttr(title)}" data-return-focus="[data-action='${escAttr(trigger.dataset.action)}']" style="left:${Math.max(12, Math.min(rect.left, window.innerWidth - 200))}px;top:${rect.bottom + 7}px">
    ${Object.entries(options).map(([value, label]) => `<button type="button" role="menuitemradio" aria-checked="${selected === value}" data-action="set-task-priority" data-task-id="${escAttr(taskId)}" data-priority="${escAttr(value)}">${shellIcon("flag")}<span>${esc(label)}</span>${selected === value ? shellIcon("check") : "<span></span>"}</button>`).join("")}
  </div>`;
  shellClampFloatingSurface(overlay.querySelector(".priority-popover"));
  trigger.setAttribute("aria-expanded", "true");
  overlay.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}

function shellDeadlineDraft(task) {
  const deadline = safeDate(task.deadlineAt);
  const today = loopTodayKey();
  return {
    date: deadline ? localDateKey(deadline) : today,
    month: (deadline ? localDateKey(deadline) : today).slice(0, 7),
    time: deadline ? shellTimeLabel(deadline) : "18:00",
    reminder: String(normalizeDeadlineReminderMinutes(task.deadlineReminderMinutes) ?? "none"),
  };
}

function shellScheduleDays(draft) {
  const first = new Date(`${draft.month}-01T12:00:00`);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((((first.getDay() + 6) % 7) + daysInMonth) / 7);
  const today = loopTodayKey();
  return Array.from({ length: weeks * 7 }, (_, index) => {
    const date = new Date(start);
    date.setDate(start.getDate() + index);
    const key = localDateKey(date);
    const classes = [
      key.slice(0, 7) !== draft.month ? "outside" : "",
      key === draft.date ? "selected" : "",
      key === today ? "today" : "",
    ].filter(Boolean).join(" ");
    return `<button type="button" class="schedule-day ${classes}" data-action="shell-schedule-day" data-date="${key}" aria-label="选择 ${key}" aria-pressed="${key === draft.date}">${date.getDate()}</button>`;
  }).join("");
}

function shellTaskPropertyTrigger(action, floatAction = action) {
  const sheet = document.querySelector(".lt-float-sheet");
  return sheet ? sheet.querySelector(`[data-action="${floatAction}"]`)
    : document.querySelector(`[data-action="${action}"]`);
}

function shellDeadlinePanel(trigger) {
  const task = lightFloatTask() || shellActiveTask();
  if (!task) return;
  shellDeadlineTrigger = trigger || null;
  state.deadlineDraft = shellDeadlineDraft(task);
  shellRenderDeadlinePanel(trigger);
}

// ------------------------------------------------------------
// Phase18 · review-only preview clock
//
// The frozen Demo put a 预览时间 control in its review bar to move `demoNow`
// so every time-based state could be inspected. The product keeps the same
// control, and only this control changes the perceived clock.
// ------------------------------------------------------------

function shellClockPresets() {
  const now = loopNow();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const at = (date, hours, minutes = 0) => {
    const value = new Date(date);
    value.setHours(hours, minutes, 0, 0);
    return value;
  };
  const monday = new Date(day);
  monday.setDate(day.getDate() + ((8 - (day.getDay() || 7)) % 7 || 7));
  return [
    ["", "真实时间", at(day, now.getHours(), now.getMinutes())],
    ["today-1800", "今天 18:00", at(day, 18)],
    ["tomorrow-0900", "明天 09:00", at(new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1), 9)],
    ["next-monday", "下周一 09:00", at(monday, 9)],
    ["next-month", "下月 1 日 09:00", at(new Date(day.getFullYear(), day.getMonth() + 1, 1), 9)],
    ["next-year", "明年 1 月 1 日 09:00", at(new Date(day.getFullYear() + 1, 0, 1), 9)],
  ];
}

function shellClockValueFor(preset) {
  const entry = shellClockPresets().find(([key]) => key === preset);
  return entry ? `${localDateKey(entry[2])}T${String(entry[2].getHours()).padStart(2, "0")}:${String(entry[2].getMinutes()).padStart(2, "0")}` : "";
}

function shellRenderClockPanel(trigger) {
  const now = loopNow();
  const date = localDateKey(now);
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const presets = shellClockPresets();
  shellMountSurface(
    `<form class="surface-popover entry16-panel time18-clock" id="time18-clock-form" role="dialog" aria-modal="true" aria-label="预览时间">${shellSurfaceHeader("预览时间")}
      <p class="schedule-hint">仅改变应用内的时间基准，不修改系统时间；本页的操作与记录会保留。</p>
      <div class="schedule-fields">
        <div><label for="time18-day">日期</label><input id="time18-day" name="day" type="date" value="${escAttr(date)}" min="2020-01-01" max="2035-12-31" required /></div>
        <div><label for="time18-hour">时间</label><input id="time18-hour" name="hour" type="time" value="${escAttr(time)}" required /></div>
      </div>
      <div class="time18-presets" role="group" aria-label="时间场景">${presets.map(([key, label, value]) => `<button type="button" data-action="time18-preset" data-preset="${key}" class="${key === "" && !loopClockIsPreview() ? "active" : ""}" aria-pressed="${key === "" && !loopClockIsPreview()}"><span>${label}</span><time>${localDateKey(value).slice(5)} ${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}</time></button>`).join("")}</div>
      <footer>
        <button type="button" class="text-button" data-action="time18-clear" ${loopClockIsPreview() ? "" : "disabled"}>恢复真实时间</button>
        <button type="button" class="button" data-action="close-dialog">取消</button>
        <button class="button primary" type="submit">应用时间</button>
      </footer>
    </form>`,
    trigger,
    360,
  );
  shellPanelFinish(document.querySelector("#time18-clock-form"));
  document.querySelector("#time18-clock-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const day = document.querySelector("#time18-day")?.value || "";
    const hour = document.querySelector("#time18-hour")?.value || "";
    if (day && hour) shellApplyPreviewClock(`${day}T${hour}`);
  });
}

/** Move the perceived clock; every time-based surface follows. */
function shellApplyPreviewClock(value) {
  const oldDay = loopTodayKey();
  if (value === "" || value === null) loopClearPreviewClock();
  else if (!loopSetPreviewClock(value)) return;
  if (state.calendarSelectedDate === oldDay) state.calendarSelectedDate = loopTodayKey();
  if (state.calendarMonth && state.calendarMonth.slice(0, 4) === oldDay.slice(0, 4)) state.calendarMonth = `${loopTodayKey().slice(0, 7)}-01`;
  syncRecurringTasks?.(loopNow());
  shellCloseOverlay({ restoreFocus: state.settingsOpen });
  clearFilteredTasksCache();
  if (!filteredTasks().some((item) => item.id === state.activeTaskId)) state.activeTaskId = "";
  if (state.settingsOpen) {
    reconcileWorkNavigationRuntime();
    save();
    globalThis.LoopWork?.syncPill();
    publishTodayWidgetSnapshot();
    publishDeadlineReminderSnapshot();
    shellSettingsSyncControls();
    document.querySelector('.set [data-action="time18-clock"]')?.focus({ preventScroll: true });
  } else render();
  shellToast(loopClockIsPreview() ? `预览时间已切换 · ${loopStamp()}` : "已恢复真实时间");
}

function shellRenderDeadlinePanel(trigger) {
  const task = lightFloatTask() || shellActiveTask();
  const draft = state.deadlineDraft;
  const month = new Date(`${draft.month}-01T12:00:00`);
  const today = loopTodayKey();
  const tomorrowDate = loopNow();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = localDateKey(tomorrowDate);
  const selected = safeDate(`${draft.date}T${draft.time}`);
  const surface = shellMountSurface(
    `<form class="surface-popover" id="deadline-form" role="dialog" aria-modal="true" aria-label="设置截止时间">${shellSurfaceHeader("截止时间")}
      <div class="schedule-shortcuts">
        <button type="button" class="button" data-action="shell-schedule-day" data-date="${today}">今天</button>
        <button type="button" class="button" data-action="shell-schedule-day" data-date="${tomorrow}">明天</button>
      </div>
      <div class="schedule-month">
        <strong>${month.getFullYear()} 年 ${month.getMonth() + 1} 月</strong>
        <button type="button" class="icon-button" data-action="shell-schedule-month" data-direction="-1" aria-label="上个月"><svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(180deg)"><path d="${SHELL_ICON_PATHS.chevron}"></path></svg></button>
        <button type="button" class="icon-button" data-action="shell-schedule-month" data-direction="1" aria-label="下个月">${shellIcon("chevron")}</button>
      </div>
      <div class="schedule-weekdays" aria-hidden="true">${["一", "二", "三", "四", "五", "六", "日"].map((day) => `<span>${day}</span>`).join("")}</div>
      <div class="schedule-days">${shellScheduleDays(draft)}</div>
      <div class="schedule-fields">
        <div><label for="deadline-time">截止时间</label><input type="time" id="deadline-time" name="time" value="${escAttr(draft.time)}" required /></div>
        <div><label for="deadline-reminder">系统提醒</label><select id="deadline-reminder" name="reminder">${Object.entries(deadlineReminderLabels).map(([value, label]) => shellOption(value, label, draft.reminder)).join("")}</select></div>
      </div>
      <p class="schedule-hint">${esc(shellDisplayDate(draft.date))} ${SHELL_WEEKDAY_NAMES[new Date(`${draft.date}T12:00:00`).getDay()]} · ${draft.date === today ? "会显示在今日任务中" : "截止日期不改变任务的分组"}</p>
      ${typeof desktopReminderStatusRow === "function" ? desktopReminderStatusRow() : ""}
      <footer>
        ${task.deadlineAt ? '<button class="text-button" type="button" data-action="shell-remove-deadline">清除截止时间</button>' : ""}
        <button type="submit" class="button primary">应用</button>
      </footer>
    </form>`,
    trigger,
    320,
  );
  shellPanelFinish(document.querySelector("#deadline-form"));
  document.querySelector("#deadline-form .schedule-fields")?.insertAdjacentHTML(
    "afterend",
    `<div class="entry16-time-presets" role="group" aria-label="常用截止时间">${["09:00", "12:00", "17:30", "18:00"].map((value) => `<button type="button" data-entry16-time="${value}">${value}</button>`).join("")}</div>`,
  );
  const timeInput = surface?.querySelector("#deadline-time");
  const reminderSelect = surface?.querySelector("#deadline-reminder");
  timeInput?.addEventListener("input", () => { state.deadlineDraft.time = timeInput.value; shellRefreshDeadlineHint(); });
  reminderSelect?.addEventListener("change", () => { state.deadlineDraft.reminder = reminderSelect.value; });
  // #deadline-form IS the mounted .surface-popover, so query it from the document.
  document.querySelector("#deadline-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const task = lightFloatTask() || shellActiveTask();
    const wasScheduledToday = task ? isTaskScheduledForToday(task) : false;
    shellApplyDeadline(state.deadlineDraft.date, timeInput?.value || state.deadlineDraft.time, reminderSelect?.value ?? state.deadlineDraft.reminder);
    if (task) shellMembershipFeedback(task, wasScheduledToday);
  });
}

/**
 * Phase18 (frozen Demo loop-time-phase18.js membershipFeedback): a date or cycle
 * edit explains how the task's Today membership changed, and links to the record.
 */
function shellMembershipFeedback(task, wasScheduledToday) {
  if (!task) return;
  const scheduled = isTaskScheduledForToday(task);
  if (wasScheduledToday && !scheduled) shellToast("已移出今日，任务与处理记录保留", task);
  else if (shellRoute() === "today" && scheduled) shellToast(normalizeTaskTags(task.tags).today ? "已更新，手动加入的任务继续留在今日" : "已更新今日安排");
  else shellToast("已更新任务安排");
}

function shellRefreshDeadlineHint() {
  const hint = document.querySelector("#deadline-form .schedule-hint");
  const draft = state.deadlineDraft;
  if (!hint || !draft) return;
  const today = loopTodayKey();
  hint.textContent = `${shellDisplayDate(draft.date)} ${SHELL_WEEKDAY_NAMES[new Date(`${draft.date}T12:00:00`).getDay()]} · ${draft.date === today ? "会显示在今日任务中" : "截止日期不改变任务的分组"}`;
}

function shellApplyDeadline(date, time, reminder) {
  const task = lightFloatTask() || shellActiveTask();
  if (!task) return;
  const stamp = safeDate(`${date}T${time || "18:00"}`);
  task.deadlineAt = stamp ? stamp.toISOString() : "";
  task.deadlineReminderMinutes = normalizeDeadlineReminderMinutes(reminder);
  task.updatedAt = now();
  shellCloseOverlay({ restoreFocus: false });
  save();
  render();
}

const DOCK_RECURRENCE_PRESETS = [["none", "不循环"], ["daily", "每天"], ["weekly", "每周"], ["monthly", "每月"]];
const DOCK_RECURRENCE_UNITS = [["daily", "天"], ["weekly", "周"], ["monthly", "个月"], ["yearly", "年"]];
const DOCK_LABELS = { schedule: "截止与循环", priority: "优先级", marks: "标记" };
const DOCK_WIDTHS = { schedule: 316, priority: 244, marks: 280 };
const DOCK_REMINDERS = [["none", "关闭"], ["0", "准时"], ["15", "提前 15 分"], ["60", "提前 1 小时"]];

function shellDockDates() {
  const monday = loopNow();
  monday.setDate(monday.getDate() + 8 - (monday.getDay() || 7));
  return [[loopTodayKey(), "今天"], [shellCreateDate(1), "明天"], [localDateKey(monday), "下周一"]];
}

function shellDockSummary(task) {
  const deadline = safeDate(task.deadlineAt);
  const date = deadline ? `${localDateKey(deadline).slice(5).replace("-", "/")} ${shellTimeLabel(deadline)}` : "";
  const cycle = recurrenceCompactLabel(task.recurrence);
  return [date, cycle].filter(Boolean).join(" · ");
}

function shellDockReminderOptions(task) {
  const current = String(normalizeDeadlineReminderMinutes(task.deadlineReminderMinutes) ?? "none");
  const options = DOCK_REMINDERS.some(([value]) => value === current) ? DOCK_REMINDERS
    : [...DOCK_REMINDERS, [current, deadlineReminderLabels[current]]];
  return options.map(([value, label]) => `<button type="button" class="pp-chip" data-p="reminder" data-value="${value}" aria-pressed="${current === value}">${label}</button>`).join("");
}

function shellDockPanelMarkup(task, mode, custom) {
  const choice = (key, value, text, selected, cls = "pp-chip") => `<button type="button" class="${cls}${selected ? " on" : ""}" data-p="${key}" data-value="${value}" aria-pressed="${selected}">${text}</button>`;
  const head = (summary = "") => `<header class="pp-head"><h2>${DOCK_LABELS[mode]}</h2>${summary}</header>`;
  const option = (key, value, title, hint, selected) => choice(key, value,
    `<i class="pp-dot ${value}"></i><span><strong>${title}</strong><small>${hint}</small></span>${selected ? shellIcon("check") : ""}`, selected, "pp-opt");
  if (mode === "priority") {
    const current = normalizePriority(task.priority);
    return head() + `<div class="pp-options">${[
      ["high", "高", "优先推进、排在队列靠前"], ["medium", "中", "常规节奏处理"], ["low", "低", "有空再推进或可延后"],
    ].map(([value, title, hint]) => option("priority", value, title, hint, current === value)).join("")}</div>`;
  }
  if (mode === "marks") {
    const tags = normalizeTaskTags(task.tags);
    const hasContext = Boolean(LoopTaskClosure.blockedContext(task));
    return head(tags.blocked || tags.later ? '<button type="button" class="pp-clear" data-p="clear-marks">清除</button>' : "")
      + `<div class="pp-options">${option("mark", "blocked", "卡住", "遇到阻塞或等待外部依赖", tags.blocked)}
        ${option("mark", "later", "稍后", "暂缓推进，不占用当前精力", tags.later)}</div>
      ${tags.blocked || hasContext ? `<div class="pp-blocked-context">
        <label class="pp-lbl">原因或等待对象<input class="pp-in" type="text" data-blocked-field="blockedReason" value="${escAttr(task.blockedReason || "")}"></label>
        <label class="pp-lbl">下次跟进<input class="pp-in" type="date" data-blocked-field="blockedFollowUpAt" value="${LoopTaskClosure.followUpDate(task.blockedFollowUpAt)}"></label>
        <label class="pp-lbl">跟进时间<input class="pp-in" type="time" data-blocked-field="blockedFollowUpTime" value="${LoopTaskClosure.timeOfDay(task.blockedFollowUpTime)}"></label>
        ${dayShortcuts()}
        <button class="pp-clear" type="button" data-p="clear-blocked-context" ${hasContext ? "" : "disabled"}>清空备注</button>
      </div>` : ""}`;
  }
  const deadline = safeDate(task.deadlineAt);
  const date = deadline ? localDateKey(deadline) : "";
  const rule = normalizeTaskRecurrence(task.recurrence);
  return head(`<span data-dock-summary>${esc(shellDockSummary(task))}</span>`) + `<div class="pp-row col">
    <div class="pp-sub"><span class="pp-lbl">截止日期与时间</span><button type="button" class="pp-clear" data-p="clear-date" ${deadline ? "" : "hidden"}>清除</button></div>
    <div class="pp-quick-grid">${shellDockDates().map(([value, label]) => choice("date", value, `<b>${label}</b><small>${value.slice(5).replace("-", "/")}</small>`, date === value, "pp-quick")).join("")}</div>
    <div class="pp-inputs">
      <input class="pp-in" type="date" data-pi="date" value="${date}" aria-label="自定义截止日期">
      <input class="pp-in time" type="time" data-pi="time" value="${deadline ? shellTimeLabel(deadline) : ""}" aria-label="自定义截止时间">
    </div>
    <div class="pp-reminders" ${deadline ? "" : "hidden"}>
      <span class="pp-lbl">提前提醒</span>
      <div class="pp-chips" role="group" aria-label="提前提醒">${shellDockReminderOptions(task)}</div>
    </div>
    <div class="pp-sub pp-cycle"><span class="pp-lbl">循环规则</span></div>
    <div class="pp-chips">${DOCK_RECURRENCE_PRESETS.map(([value, label]) => choice("cycle", value, label, !custom && rule.frequency === value)).join("")}${choice("custom", "", "自定义", custom)}</div>
    ${custom ? `<div class="pp-custom">
      <div class="pp-inputs">
        <span class="pp-lbl">每</span>
        <input class="pp-in num" type="number" min="1" step="1" data-pi="interval" value="${rule.interval}" aria-label="循环间隔">
        <select class="pp-in sel" data-pi="unit" aria-label="循环单位">${DOCK_RECURRENCE_UNITS.map(([value, label]) => `<option value="${value}" ${rule.frequency === value ? "selected" : ""}>${label}</option>`).join("")}</select>
      </div>
      ${rule.frequency === "weekly" ? `<div class="pp-wdays" role="group" aria-label="选择循环星期">${recurrenceWeekdayOrder.map((day) => choice("weekday", day, SHELL_WEEKDAY_LABELS[day], rule.weekdays.includes(day), "")).join("")}</div>` : ""}
    </div>` : ""}
  </div><footer class="pp-foot"><small>更改实时生效</small><button type="button" class="button" data-p="close">完成</button></footer>`;
}

function shellLayoutDockPanel(surface) {
  const task = lightFloatTask() || shellActiveTask();
  const trigger = shellTaskPropertyTrigger(`open-dock-${surface.dataset.mode}`);
  if (!trigger || task?.id !== surface.dataset.taskId || !trigger.getClientRects().length) {
    shellCloseOverlay({ restoreFocus: false });
    return;
  }
  if (trigger.closest(".lt-head-props") && shellOverlayOrigin?.element !== trigger) {
    // Replacing a dock button during an edit can reset the horizontal scroll.
    trigger.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" });
    shellOverlayOrigin = shellFocusReference(trigger);
  }
  const rect = trigger.getBoundingClientRect();
  const width = surface.offsetWidth, height = surface.offsetHeight;
  const left = rect.left + width > innerWidth - 12 ? rect.right - width : rect.left;
  const top = rect.bottom + 6 + height > innerHeight - 12 ? rect.top - 6 - height : rect.bottom + 6;
  surface.style.left = `${Math.max(12, Math.min(left, innerWidth - width - 12))}px`;
  surface.style.top = `${Math.max(12, Math.min(top, innerHeight - height - 12))}px`;
}

function shellOpenDockPanel(task, mode, trigger) {
  if (!task || !trigger) return;
  const active = shellOverlay()?.querySelector(".prop-pop");
  if (active?.dataset.mode === mode) { shellCloseOverlay(); return; }
  const rule = normalizeTaskRecurrence(task.recurrence);
  let custom = rule.interval > 1 || rule.frequency === "yearly" || (rule.frequency === "weekly" && rule.weekdays.length > 0);
  const surface = shellMountSurface(`<section class="surface-popover prop-pop" role="dialog" aria-label="${DOCK_LABELS[mode]}" data-light-dismiss data-mode="${mode}" data-task-id="${escAttr(task.id)}">${shellDockPanelMarkup(task, mode, custom)}</section>`, trigger, DOCK_WIDTHS[mode]);
  if (!surface) return;
  shellLayoutDockPanel(surface);
  if (!surface.contains(document.activeElement)) surface.querySelector("button:not([hidden]), input, select")?.focus({ preventScroll: true });

  const commit = (source, update, repaint = true) => {
    const current = lightFloatTask() || shellActiveTask();
    if (current?.id !== task.id) { shellCloseOverlay({ restoreFocus: false }); return; }
    update(current);
    current.updatedAt = now();
    syncRecurringTasks(loopNow());
    save();
    const wasFocused = document.activeElement === source;
    const control = source.dataset.pi ? `[data-pi="${source.dataset.pi}"]`
      : `[data-p="${source.dataset.p}"][data-value="${source.dataset.value ?? ""}"]`;
    if (repaint) surface.innerHTML = shellDockPanelMarkup(current, mode, custom);
    else {
      // Keep the native field and the next click target connected when change
      // is dispatched as a field loses focus.
      const deadline = safeDate(current.deadlineAt);
      const date = deadline ? localDateKey(deadline) : "";
      surface.querySelector('[data-pi="date"]').value = date;
      surface.querySelector('[data-pi="time"]').value = deadline ? shellTimeLabel(deadline) : "";
      surface.querySelector('[data-p="clear-date"]').hidden = !deadline;
      surface.querySelectorAll('[data-p="date"]').forEach((button) => {
        const selected = button.dataset.value === date;
        button.setAttribute("aria-pressed", String(selected));
        button.classList.toggle("on", selected);
      });
      const updated = normalizeTaskRecurrence(current.recurrence);
      surface.querySelector("[data-dock-summary]").textContent = shellDockSummary(current);
      surface.querySelector(".pp-reminders").hidden = !deadline;
      const interval = surface.querySelector('[data-pi="interval"]');
      if (interval) interval.value = updated.interval;
    }
    render();
    if (!surface.isConnected) return;
    shellLayoutDockPanel(surface);
    if (wasFocused) (surface.querySelector(`${control}:not([hidden])`) || surface.querySelector('[data-pi="date"], .pp-opt'))?.focus({ preventScroll: true });
  };
  const setCycle = (current, changes) => {
    const previous = normalizeTaskRecurrence(current.recurrence);
    const anchorDate = previous.anchorDate || (safeDate(current.deadlineAt) ? localDateKey(current.deadlineAt) : loopTodayKey());
    current.recurrence = normalizeTaskRecurrence({ ...previous, anchorDate, ...changes });
  };
  const setDeadline = (current, date, time) => {
    const stamp = date && safeDate(`${date}T${time || "18:00"}`);
    current.deadlineAt = stamp ? stamp.toISOString() : "";
  };
  surface.addEventListener("click", (event) => {
    event.stopPropagation();
    const button = event.target.closest("[data-p]");
    if (!button) return;
    const value = button.dataset.value;
    if (button.dataset.p === "close") { shellCloseOverlay(); return; }
    commit(button, (current) => {
      const recurrence = normalizeTaskRecurrence(current.recurrence);
      switch (button.dataset.p) {
        case "priority": current.priority = value; break;
        case "mark": current.tags = normalizeTaskTags({ ...current.tags, [value]: !current.tags[value] }); break;
        case "clear-marks": current.tags = normalizeTaskTags({ ...current.tags, blocked: false, later: false }); break;
        case "clear-blocked-context":
          current.blockedReason = "";
          current.blockedFollowUpAt = "";
          current.blockedFollowUpTime = "";
          break;
        case "reminder": current.deadlineReminderMinutes = value === "none" ? null : Number(value); break;
        case "clear-date": setDeadline(current, "", ""); break;
        case "date": setDeadline(current, value, current.deadlineAt ? shellTimeLabel(current.deadlineAt) : "18:00"); break;
        case "cycle":
          custom = false;
          setCycle(current, { frequency: value, interval: 1, weekdays: [], ...(value === "none" ? { anchorDate: "", lastCompletedOccurrence: "" } : {}) });
          break;
        case "custom":
          custom = true;
          if (recurrence.frequency === "none") setCycle(current, { frequency: "weekly", weekdays: [5] });
          break;
        case "weekday": {
          const day = Number(value);
          const weekdays = recurrence.weekdays.includes(day) ? recurrence.weekdays.filter((entry) => entry !== day) : [...recurrence.weekdays, day];
          setCycle(current, { weekdays });
          break;
        }
      }
    });
    if (mode === "marks") bindDayShortcuts(surface);
    if (mode === "priority") shellCloseOverlay();
  });
  if (mode === "marks") {
    bindDayShortcuts(surface);
    surface.addEventListener("input", event => {
      const input = event.target.closest("[data-blocked-field]");
      const current = lightFloatTask() || shellActiveTask();
      if (!input || input.validity.badInput || current?.id !== task.id) return;
      if (dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) return;
      const field = input.dataset.blockedField;
      const value = field === "blockedReason" ? input.value.trim() : field === "blockedFollowUpTime"
        ? LoopTaskClosure.timeOfDay(input.value) : LoopTaskClosure.followUpDate(input.value);
      if (field === "blockedFollowUpAt" && !value) {
        current.blockedFollowUpTime = "";
        surface.querySelector('[data-blocked-field="blockedFollowUpTime"]').value = "";
      }
      if (value === (current[field] || "")) return;
      current[field] = value;
      current.updatedAt = now();
      surface.querySelector('[data-p="clear-blocked-context"]').disabled = !LoopTaskClosure.blockedContext(current);
      save();
      // Keep the field alive as the user types or edits the next date segment.
      render();
    });
  }
  surface.addEventListener("change", (event) => {
    const input = event.target.closest("[data-pi]");
    if (!input || (input.type === "number" && input.validity.badInput)) return;
    commit(input, (current) => {
      const deadline = safeDate(current.deadlineAt);
      if (input.dataset.pi === "date") setDeadline(current, input.value, deadline ? shellTimeLabel(deadline) : "");
      if (input.dataset.pi === "time") setDeadline(current, deadline ? localDateKey(deadline) : loopTodayKey(), input.value);
      if (input.dataset.pi === "interval") {
        const interval = Number(input.value);
        if (!Number.isSafeInteger(interval) || interval < 1) {
          input.value = normalizeTaskRecurrence(current.recurrence).interval;
          return;
        }
        setCycle(current, { interval });
      }
      if (input.dataset.pi === "unit") setCycle(current, { frequency: input.value });
    }, input.dataset.pi === "unit");
  });
}

// ------------------------------------------------------------
// Recurrence
// ------------------------------------------------------------

function shellRecurrencePreview(recurrence) {
  const value = normalizeTaskRecurrence(recurrence);
  if (value.frequency === "none") return "";
  const items = recurrenceUpcomingLabels
    ? recurrenceUpcomingLabels(value, loopNow(), 3)
    : [];
  if (!items.length) return "";
  return `<div class="recurrence-preview"><strong>接下来</strong>${items.map((item) => `<p>${esc(item)}</p>`).join("")}</div>`;
}

/**
 * Phase18: the cycle panel states which occurrence is current — the task's own
 * occurrence key decides, and a completion dated today counts as done.
 */
function shellCycleState() {
  const task = lightFloatTask() || shellActiveTask();
  if (!task) return "";
  const occurrence = recurringOccurrenceKey(task);
  const done = normalizeTaskRecurrence(task.recurrence).lastCompletedOccurrence === loopTodayKey();
  const label = done ? "本次已完成" : occurrence ? "本次待处理" : "尚未到本次时间";
  return `<p class="time18-cycle-state">${label}<span> · ${esc(shellDisplayDate(loopNow()))}</span></p>`;
}

function shellRenderRecurrencePanel(trigger) {
  const draft = state.recurrenceDraft;
  const surface = shellMountSurface(
    `<form class="surface-popover" id="recurrence-form" role="dialog" aria-modal="true" aria-label="设置循环任务">${shellSurfaceHeader("循环任务")}
      <div class="recurrence-modes" role="group" aria-label="循环周期">${Object.entries(recurrenceFrequencyLabels).map(([value, label]) => `<button type="button" class="${draft.frequency === value ? "active" : ""}" data-action="shell-recurrence-mode" data-mode="${value}" aria-pressed="${draft.frequency === value}">${label}</button>`).join("")}</div>
      ${draft.frequency !== "none" ? shellCycleState() : ""}
      ${draft.frequency !== "none" ? `
        <label for="recurrence-time">显示在今日的时间</label>
        <input id="recurrence-time" name="time" type="time" value="${escAttr(draft.time)}" required />
        ${draft.frequency === "weekly" ? `<div class="recurrence-weekdays" role="group" aria-label="选择循环日期，可多选">${recurrenceWeekdayOrder.map((day) => `<button type="button" class="${draft.weekdays.includes(day) ? "active" : ""}" data-action="shell-recurrence-day" data-day="${day}" aria-label="${escAttr(recurrenceWeekdayLabels[day])}" aria-pressed="${draft.weekdays.includes(day)}">${recurrenceWeekdayLabels[day].slice(1)}</button>`).join("")}</div>` : ""}
        <div class="recurrence-preview-host">${shellRecurrencePreview(draft)}</div>
        <p class="schedule-hint">到期后进入今日；完成本次后，下个周期重新出现。</p>`
      : '<p class="schedule-hint">保留为一次性任务。</p>'}
      <p class="error" id="recurrence-error" role="status"></p>
      <footer><button type="submit" class="button primary">保存</button></footer>
    </form>`,
    trigger,
    320,
  );
  surface?.querySelector("#recurrence-time")?.addEventListener("input", (event) => {
    state.recurrenceDraft.time = event.target.value;
    const host = document.querySelector(".recurrence-preview-host");
    if (host) host.innerHTML = shellRecurrencePreview(state.recurrenceDraft);
  });
    shellPanelFinish(document.querySelector("#recurrence-form"));
  document.querySelector("#recurrence-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const task = lightFloatTask() || shellActiveTask();
    const wasScheduledToday = task ? isTaskScheduledForToday(task) : false;
    const draft2 = state.recurrenceDraft;
    if (draft2.frequency === "weekly" && !draft2.weekdays.length) {
      const error = document.querySelector("#recurrence-error");
      if (error) error.textContent = "请选择至少一天";
      return;
    }
    if (!task) return;
    draft2.time = document.querySelector("#recurrence-time")?.value || draft2.time;
    task.recurrence = normalizeTaskRecurrence({ ...draft2, lastCompletedOccurrence: draft2.lastCompletedOccurrence || "" });
    task.updatedAt = now();
    syncRecurringTasks?.(loopNow());
    shellCloseOverlay({ restoreFocus: false });
    save();
    render();
    shellMembershipFeedback(task, wasScheduledToday);
  });
}

function shellRecurrencePanel(trigger) {
  const task = lightFloatTask() || shellActiveTask();
  if (!task) return;
  shellRecurrenceTrigger = trigger || null;
  const recurrence = normalizeTaskRecurrence(task.recurrence);
  state.recurrenceDraft = { ...recurrence, weekdays: [...recurrence.weekdays] };
  shellRenderRecurrencePanel(trigger);
}

// ------------------------------------------------------------
// Group picker
// ------------------------------------------------------------

let shellDeadlineTrigger = null;
let shellRecurrenceTrigger = null;

function shellGroupPanel(trigger) {
  const task = shellActiveTask();
  if (!task) return;
  const groups = sort(state.taskGroups);
  const overlay = shellOverlay();
  overlay.innerHTML = `<div class="dialog-backdrop" data-return-focus="[data-action='toggle-task-group-select']">
    <form class="dialog" id="move-group-form" aria-label="移动分组">
      <div class="dialog-head"><h2>移动分组</h2><button class="icon-button" type="button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></div>
      <label for="move-group">分组</label>
      <select id="move-group" name="group">
        <option value="" ${task.groupId ? "" : "selected"}>未分组</option>
        ${groups.map((group) => `<option value="${escAttr(group.id)}" ${task.groupId === group.id ? "selected" : ""}>${esc(group.title)}</option>`).join("")}
      </select>
      <footer><button class="button" type="button" data-action="close-dialog">取消</button><button class="button primary" type="submit">移动</button></footer>
    </form>
  </div>`;
  document.querySelector("#move-group")?.focus();
  document.querySelector("#move-group-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    task.groupId = document.querySelector("#move-group")?.value ?? "";
    task.updatedAt = now();
    shellCloseOverlay({ restoreFocus: false });
    save();
    render();
  });
}

// ------------------------------------------------------------
// Drafts (brief fields)
// ------------------------------------------------------------

function shellStartBriefDraft(taskId, field) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return;
  const key = `${taskId}:${field}`;
  state.shellDrafts[key] = String(task[field] || "");
  render();
  document.querySelector(`[data-shell-draft="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function shellFinishBriefDraft(key, commit) {
  const task = state.tasks.find((item) => item.id === key.split(":")[0]);
  const field = key.split(":")[1];
  if (!task) {
    delete state.shellDrafts[key];
    return;
  }
  if (commit) {
    const value = String(state.shellDrafts[key] ?? "");
    if (task[field] !== value) {
      task[field] = value;
      if (field === "hypothesis") task.hypothesisUpdatedAt = now();
      task.updatedAt = now();
      if (field === "conclusion" && value.trim()) clearConclusionNotice?.(task.id);
    }
  }
  delete state.shellDrafts[key];
  save();
  render();
}

let shellTaskMenuNeedsFocus = false;

function shellStartTaskMenu() {
  if (state.taskMenuOpen) { shellCloseTaskMenu({ restoreFocus: true }); return; }
  state.taskMenuOpen = true;
  shellTaskMenuNeedsFocus = true;
}

function shellTaskMenuTrigger() {
  return shellTaskPropertyTrigger("open-task-menu");
}

function shellLayoutTaskMenu() {
  const menu = document.querySelector("[data-task-menu]");
  const trigger = shellTaskMenuTrigger();
  if (!state.taskMenuOpen || !menu || !trigger) return;
  trigger.setAttribute("aria-expanded", "true");
  const rect = trigger.getBoundingClientRect();
  menu.style.left = `${Math.max(12, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - menu.offsetHeight - 12))}px`;
  if (shellTaskMenuNeedsFocus) {
    shellTaskMenuNeedsFocus = false;
    menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }
}

function shellCloseTaskMenu({ restoreFocus = false } = {}) {
  if (!state.taskMenuOpen) return;
  state.taskMenuOpen = false;
  shellTaskMenuNeedsFocus = false;
  document.querySelector("[data-task-menu]")?.remove();
  const trigger = shellTaskMenuTrigger();
  trigger?.setAttribute("aria-expanded", "false");
  if (restoreFocus) trigger?.focus({ preventScroll: true });
}

function shellOpenTaskHistoryPopover(task, trigger) {
  if (!task) return;
  const pane = shellMountSurface(`<section class="surface-popover task-history-popover" role="dialog" aria-modal="true"
      aria-label="处理历史" data-task-activity="${escAttr(task.id)}">
    ${shellSurfaceHeader("处理历史")}
    <div class="history-scroll">
      <div data-task-activity-events></div>
      <p data-task-activity-status role="status"></p>
      <button type="button" data-task-activity-more hidden>加载更早记录</button>
    </div>
  </section>`, trigger, Math.min(440, innerWidth - 32), { alignRight: true });
  if (!pane) return;
  pane.style.removeProperty("width");
  const bridge = window.personalTaskTrack?.taskHistory;
  const events = pane.querySelector("[data-task-activity-events]");
  const status = pane.querySelector("[data-task-activity-status]");
  const more = pane.querySelector("[data-task-activity-more]");
  const today = loopTodayKey();
  const previousDay = loopNow();
  previousDay.setDate(previousDay.getDate() - 1);
  const yesterday = localDateKey(previousDay);
  let cursor = null;
  let saved = true;

  function append(event) {
    const date = event.legacy ? null : safeDate(event.at);
    const day = date ? localDateKey(date) : "简报编辑摘要";
    let list = events.lastElementChild;
    if (list?.dataset.day !== day) {
      const title = day === today ? "今天" : day === yesterday ? "昨天" : day;
      events.insertAdjacentHTML("beforeend", `<h3>${esc(title)}</h3><ol data-day="${escAttr(day)}"></ol>`);
      list = events.lastElementChild;
    }
    list.insertAdjacentHTML("beforeend", renderTaskActivityRow(event, date ? shellTimeLabel(date) : event.at));
  }

  async function load() {
    if (more.hasAttribute("aria-busy")) return;
    more.setAttribute("aria-busy", "true");
    status.textContent = "正在读取历史…";
    try {
      if (!cursor) saved = await flushSave();
      if (!pane.isConnected) return;
      const result = await bridge.read(task.id, cursor);
      if (!pane.isConnected) return;
      const previous = events.lastElementChild?.lastElementChild;
      const focusNext = document.activeElement === more;
      result.events.forEach(append);
      cursor = result.beforeId;
      // Legacy summaries have relative timestamps and no event IDs or detail.
      if (!cursor) (task.history || []).forEach(([at, title], index) =>
        append({ id: `summary-${index}`, legacy: true, at, title }));
      status.textContent = !saved ? "显示已保存的记录，当前修改尚未写入" : events.childElementCount ? "" : "暂无记录";
      more.hidden = !cursor;
      more.textContent = "加载更早记录";
      if (focusNext) {
        const next = previous ? previous.nextElementSibling || previous.parentElement.nextElementSibling : events.firstElementChild;
        const target = next?.querySelector("button") || next || pane.querySelector('[data-action="close-dialog"]');
        if (!target.matches("button")) target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "nearest" });
      }
    } catch {
      if (!pane.isConnected) return;
      status.textContent = "未能读取历史记录";
      more.textContent = "重试";
      more.hidden = false;
    } finally {
      more.removeAttribute("aria-busy");
    }
  }

  // Page summaries contain field names and status IDs only. Fetch full text
  // on demand, retaining expanded rows and their scroll position across pages.
  events.addEventListener("click", async event => {
    const button = event.target.closest("button.history-entry, [data-activity-retry]");
    if (!button) return;
    const row = button.closest("[data-activity-event]");
    const toggle = row.querySelector(".history-entry");
    const detail = row.querySelector(".history-values");
    const expand = button !== toggle || detail.hidden;
    toggle.setAttribute("aria-expanded", String(expand));
    detail.hidden = !expand;
    if (!expand || detail.dataset.loaded || detail.hasAttribute("aria-busy")) return;
    if (button !== toggle) toggle.focus({ preventScroll: true });
    detail.setAttribute("aria-busy", "true");
    detail.textContent = "正在读取变更…";
    try {
      const record = await bridge.event(task.id, row.dataset.activityEvent);
      if (!row.isConnected) return;
      if (!record?.changes?.length || record.id !== row.dataset.activityEvent) throw new Error("历史记录已无法读取");
      detail.innerHTML = renderTaskActivityValues(record);
      detail.dataset.loaded = "true";
    } catch {
      if (row.isConnected) detail.innerHTML = '<span role="status">未能读取变更</span><button type="button" data-activity-retry>重试</button>';
    } finally {
      detail.removeAttribute("aria-busy");
    }
  });
  more.addEventListener("click", load);
  void load();
}

// ------------------------------------------------------------
// Dispatcher
// ------------------------------------------------------------

let shellTodayDeadlineUndo = [];

function shellDeferTodayTasks(taskId, bulk) {
  const at = loopNow();
  const todayKey = localDateKey(at);
  const changes = [];
  for (const task of filteredTasks({ at })) {
    if ((!bulk && task.id !== taskId) || todayDeadlineSection(task, todayKey) !== "overdue") continue;
    changes.push(deferTaskDeadlineToToday(task, at));
  }
  if (!changes.length) return;
  save();
  shellTodayDeadlineUndo = changes;
  showWorkspaceFeedback(bulk ? `已将 ${changes.length} 项逾期任务顺延到今天` : "已顺延到今天",
    '<button type="button" data-action="undo-defer-today">撤销</button>',
    { source: "today-deadline", onDismiss: () => { if (shellTodayDeadlineUndo === changes) shellTodayDeadlineUndo = []; } });
}

let shellTemporalUndo = null;

function shellTemporalFeedback(message, undo) {
  save();
  shellTemporalUndo = undo;
  showWorkspaceFeedback(message, '<button type="button" data-action="undo-temporal-change">撤销</button>',
    { source: "temporal-change", onDismiss: () => { if (shellTemporalUndo === undo) shellTemporalUndo = null; } });
}

function shellTemporalTask(id) {
  return state.tasks.find(task => task.id === id && !shellTaskIsNote(task));
}

function shellRescheduleTask(task, date, { select = false, message = "" } = {}) {
  const target = parseDateInput(date);
  if (!task || typeof date !== "string" || (date && !target)) return;
  const before = task.deadlineAt;
  if (before && date === localDateKey(before)) {
    if (select) shellSelectCalendarDate(date);
    return;
  }
  const deadline = safeDate(before);
  if (target && deadline) target.setHours(deadline.getHours(), deadline.getMinutes(), deadline.getSeconds(), deadline.getMilliseconds());
  else if (target) target.setHours(18, 0, 0, 0);
  const after = target ? target.toISOString() : "";
  if (before === after) return;
  task.deadlineAt = after;
  task.updatedAt = now();
  if (select && target) shellSelectCalendarDate(date);
  shellTemporalFeedback(message || (target ? `已改期至 ${shellCalendarShortDate(target)}` : "已清除截止日期"), () => {
    if (shellTemporalTask(task.id) !== task || task.deadlineAt !== after) return false;
    task.deadlineAt = before;
    task.updatedAt = now();
    return true;
  });
}

function shellSelectCalendarDate(date) {
  state.calendarSelectedDate = date;
  state.calendarMonth = `${date.slice(0, 7)}-01`;
}

function shellOpenCalendarReschedule(task, trigger) {
  const id = escAttr(task.id);
  const surface = shellMountSurface(`<section class="surface-popover flow-view-options cal-reschedule" role="dialog" aria-label="改期" data-light-dismiss>
    ${[...shellDockDates(), ["", "清除截止日期"]].map(([date, label]) => `<button type="button" data-action="calendar-schedule-task" data-task-id="${id}" data-date="${date}">${label}</button>`).join("")}
  </section>`, trigger, 178);
  if (surface) surface.dataset.returnFocus = `[data-action="calendar-reschedule-menu"][data-task-id="${escSelectorValue(task.id)}"]`;
}

function openReviewRangePopover(trigger) {
  const defaults = reviewWeekRange();
  const end = defaults.end;
  end.setDate(end.getDate() - 1);
  const surface = shellMountSurface(`<form class="surface-popover rv-range-pop" role="dialog" aria-labelledby="review-range-title" data-light-dismiss>
    <h2 id="review-range-title">自定义回顾周期</h2>
    <div class="rv-range-row"><label for="review-start">开始日期</label><div class="field">
      <input type="date" id="review-start" name="start" value="${escAttr(state.reviewStartDate || dateInputValue(defaults.start))}" required autofocus />
    </div></div>
    <div class="rv-range-row"><label for="review-end">结束日期</label><div class="field">
      <input type="date" id="review-end" name="end" value="${escAttr(state.reviewEndDate || dateInputValue(end))}" required />
    </div></div>
    <p class="range-error" id="review-range-error" role="alert" hidden></p>
    <footer><button class="button" type="button" data-action="close-dialog">取消</button><button class="button primary" type="submit">应用</button></footer>
  </form>`, trigger, 276);
  if (!surface) return;
  const startField = surface.elements.start, endField = surface.elements.end;
  const error = surface.querySelector(".range-error");
  const clearError = () => {
    error.hidden = true;
    for (const field of [startField, endField]) {
      field.removeAttribute("aria-invalid");
      field.removeAttribute("aria-describedby");
    }
  };
  surface.noValidate = true;
  surface.addEventListener("input", clearError);
  surface.addEventListener("submit", event => {
    event.preventDefault();
    const start = parseDateInput(startField.value), end = parseDateInput(endField.value);
    if (!start || !end || start > end) {
      const field = start ? endField : startField;
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", error.id);
      error.textContent = !start || !end ? "请选择完整日期。" : "结束日期不能早于开始日期。";
      error.hidden = false;
      field.focus();
      return;
    }
    state.reviewStartDate = startField.value;
    state.reviewEndDate = endField.value;
    state.reviewPreset = "custom";
    shellCloseOverlay();
    render();
  });
}

function openReviewExportModal() {
  const range = reviewRange();
  if (shellReviewRangeError(range)) return;
  const data = computeReviewData(range);
  const destinations = state.tasks.filter(task => !shellTaskIsNote(task));
  const title = `Loop ${data.period}复盘（${data.dates}）`;
  const options = { metrics: true, closed: true, open: true };
  const overlay = shellOverlay();
  if (!overlay) return;
  overlay.innerHTML = `<div class="dialog-backdrop" data-return-focus="[data-action='open-review-export']">
    <section class="dialog review-export" role="dialog" aria-modal="true" aria-labelledby="review-export-title">
      <header class="dialog-head"><h2 id="review-export-title">生成复盘 Markdown</h2>
        <button class="icon-button" type="button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></header>
      <div class="review-export-options" role="group" aria-label="摘要内容">
        ${[["metrics", "包含核心指标"], ["closed", "包含已闭环结论"], ["open", "包含尚未闭环项"]].map(([key, label]) =>
          `<label><input type="checkbox" data-review-export-option="${key}" checked />${label}</label>`).join("")}
      </div>
      <pre class="share-pv" aria-label="Markdown 预览" tabindex="0">${esc(buildReviewMarkdown(data, options))}</pre>
      <p class="range-error" role="alert" hidden></p>
      <label class="review-note-destination">保存位置
        <select class="field" data-review-note-owner>
          <option value="">工作区知识库</option>
          ${destinations.map(task => `<option value="${escAttr(task.id)}">${esc(task.title || "未命名任务")}</option>`).join("")}
        </select>
      </label>
      <footer><button class="button" type="button" data-review-export="file">导出 .md</button>
        <button class="button" type="button" data-review-export="copy">复制 Markdown</button>
        <button class="button primary" type="button" data-review-export="note">保存为知识笔记</button></footer>
    </section>
  </div>`;
  const dialog = overlay.querySelector(".review-export");
  const preview = dialog.querySelector(".share-pv");
  const error = dialog.querySelector(".range-error");
  dialog.addEventListener("change", event => {
    const key = event.target.dataset.reviewExportOption;
    if (!Object.hasOwn(options, key)) return;
    options[key] = event.target.checked;
    preview.textContent = buildReviewMarkdown(data, options);
  });
  dialog.addEventListener("click", async event => {
    const button = event.target.closest("[data-review-export]");
    if (!button || dialog.getAttribute("aria-busy") === "true") return;
    const action = button.dataset.reviewExport;
    const ownerId = dialog.querySelector("[data-review-note-owner]").value;
    const controls = [...dialog.querySelectorAll("button, input, select")];
    const markdown = preview.textContent;
    error.hidden = true;
    dialog.setAttribute("aria-busy", "true");
    controls.forEach(control => { control.disabled = true; });
    let message = "";
    try {
      if (action === "copy") {
        await navigator.clipboard.writeText(markdown);
        message = "已复制复盘 Markdown 摘要";
      } else if (action === "note") {
        const owner = ownerId && state.tasks.find(task => task.id === ownerId);
        if ((ownerId && !owner) || dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) throw new Error("Note destination unavailable");
        const note = knowledgeAddDocument(title, markdown, owner);
        let saved = false;
        try {
          save();
          saved = await flushSave();
        } finally {
          if (!saved) {
            state.knowledgeDocuments = state.knowledgeDocuments.filter(item => item.id !== note.id);
            if (owner) owner.knowledgeNoteIds = owner.knowledgeNoteIds.filter(id => id !== note.id);
            save();
          }
        }
        if (!saved) throw new Error("Note save failed");
        message = "复盘已保存为知识笔记";
      } else {
        const title = `Loop-${data.period}复盘-${localDateKey(data.today)}`;
        const result = await exportTaskMarkdown(title, markdown, { format: "md", documentKind: "review" });
        if (!result.canceled) message = "已导出复盘 Markdown 摘要";
      }
    } catch {
      error.textContent = { copy: "无法写入剪贴板，请重试。", note: "知识笔记保存失败，请重试。", file: "导出失败，请重试。" }[action];
      error.hidden = false;
    } finally {
      dialog.removeAttribute("aria-busy");
      controls.forEach(control => { control.disabled = false; });
    }
    if (message) {
      shellCloseOverlay();
      showWorkspaceFeedback(message);
    } else button.focus();
  });
  dialog.querySelector("input")?.focus();
}

function shellTemporalAction(data, trigger) {
  const task = data.taskId && shellTemporalTask(data.taskId);
  switch (data.action) {
    case "calendar-new-task":
      if (parseDateInput(data.date)) {
        const area = trigger?.classList.contains("agenda-add") ? ".agenda-add" : ".cal-cell-add";
        shellOpenCreateDialog({ deadlineDate: data.date, returnFocus: `${area}[data-date="${data.date}"]` });
      }
      return true;
    case "calendar-reschedule-menu":
      if (task && task.status !== "done" && normalizeTaskRecurrence(task.recurrence).frequency === "none") shellOpenCalendarReschedule(task, trigger);
      return true;
    case "calendar-schedule-task":
      if (trigger?.closest(".cal-reschedule")) shellCloseOverlay();
      if (task?.status !== "done") shellRescheduleTask(task, data.date);
      return true;
    case "calendar-defer-task":
    case "review-defer-task":
      if (task && todayDeadlineSection(task, loopTodayKey()) === "overdue") {
        shellRescheduleTask(task, loopTodayKey(), { message: "已顺延到今天" });
      }
      return true;
    case "undo-temporal-change":
      if (shellTemporalUndo?.()) save();
      clearWorkspaceFeedback("temporal-change");
      return true;
    case "open-review-range":
      openReviewRangePopover(trigger);
      return true;
    case "open-review-export":
      openReviewExportModal();
      return true;
    case "set-review-open-filter":
      if (SHELL_REVIEW_FILTERS.some(([value]) => value === data.value)) state.reviewOpenFilter = data.value;
      window.requestAnimationFrame(() => document.querySelector('.rv-chips [aria-pressed="true"]')?.focus({ preventScroll: true }));
      return true;
    case "review-heat-date":
      if (!parseDateInput(data.date)) return true;
      state.reviewOpen = false;
      state.calendarOpen = true;
      state.settingsOpen = false;
      shellSelectCalendarDate(data.date);
      window.requestAnimationFrame(() => document.querySelector("[data-cal-drop].selected")?.focus({ preventScroll: true }));
      return true;
    case "review-process-pending":
    case "review-edit-conclusion":
      if (!task) return true;
      openTaskFromGlobalList(task.id, "", { returnFocus: `[data-action="${data.action}"][data-task-id="${escSelectorValue(task.id)}"]` });
      if (data.action === "review-process-pending") {
        shellReviewOnly = true;
        shellHideCompletedNodes = false;
      } else {
        window.requestAnimationFrame(() => {
          if (state.activeTaskId === task.id && shellRoute() === "tasks") brief21BeginEdit(`${task.id}:conclusion`);
        });
      }
      return true;
    case "review-toggle-today": {
      if (!task || task.status === "done") return true;
      toggleTaskTag(task.id, "today");
      const added = task.tags.today;
      shellTemporalFeedback(added ? "已加入今日" : "已取消手动加入今日", () => {
        if (shellTemporalTask(task.id) !== task || normalizeTaskTags(task.tags).today !== added) return false;
        toggleTaskTag(task.id, "today");
        return true;
      });
      return true;
    }
    default:
      return false;
  }
}

async function shellAction(data, event) {
  const trigger = event?.target?.closest?.("[data-action]") || event?.currentTarget || event?.target;
  if (shellTemporalAction(data, trigger)) return true;
  const task = lightFloatTask() || shellActiveTask();
  switch (data.action) {
    case "agenda-slot":
      openAgendaSlot(data.date, data.slot, trigger);
      return true;
    case "day-focus":
      openDayFocus(trigger);
      return true;
    case "day-fold":
      await foldDayFocus();
      return true;
    case "day-wrap":
      openDayWrap(trigger);
      return true;
    case "day-follow":
      openDayFollow(state.tasks.find(item => item.id === data.taskId), trigger);
      return true;
    case "save-flow-template":
      saveFlowTemplate(workTarget(data.taskId), data.nodeId);
      return true;
    case "use-flow-template":
      if (data.nodeId && (task?.id !== data.taskId || !findNode(task.nodes, data.nodeId))) return true;
      closeContextMenu();
      useFlowTemplate(task, data.nodeId);
      return true;
    case "undo-work-action":
      await undoWorkAction();
      return true;
    case "organize-text":
      openOrganizer(state.tasks.find(item => item.id === data.taskId), trigger);
      return true;
    case "transfer-node":
    case "promote-node":
      transferWorkNode(workTarget(data.taskId), data.nodeId, data.action === "promote-node");
      return true;
    case "linked-task":
      workReveal(state.tasks.find(item => item.id === data.taskId), data.nodeId);
      return true;
    case "show-next-actions":
      openNextActions(data.taskId, trigger);
      return "local";
    case "close-light-float":
      closeLightFloat();
      return true;
    case "upgrade-light-task":
    case "downgrade-complex-task":
      shellCloseTaskMenu();
      await changeTaskKind(task);
      return true;
    case "undo-task-kind":
      await undoTaskKindChange();
      return true;
    case "open-dock-schedule":
    case "open-dock-priority":
    case "open-dock-marks":
      shellOpenDockPanel(task, data.action.slice("open-dock-".length), trigger);
      return true;
    case "toggle-dock-today": {
      if (!task) return true;
      toggleTaskTag(task.id, "today");
      const added = task.tags.today;
      showWorkspaceFeedback(added ? "已加入今日" : isTaskScheduledForToday(task) ? "已取消手动加入今日" : "已移出今日",
        `<button type="button" data-action="undo-dock-today" data-task-id="${escAttr(task.id)}" data-added="${added}">撤销</button>`,
        { source: "dock-today" });
      save();
      return true;
    }
    case "undo-dock-today": {
      const changed = state.tasks.find((item) => item.id === data.taskId);
      if (changed && normalizeTaskTags(changed.tags).today === (data.added === "true")) {
        toggleTaskTag(changed.id, "today");
        save();
      }
      clearWorkspaceFeedback("dock-today");
      return true;
    }
    case "open-list-search":
      shellSetTaskListCollapsed(false);
      state.searchOpen = true;
      state.focusSearch = true;
      state.searchCursor = state.query.length;
      return true;
    case "copy-task-link":
    case "copy-task-markdown": {
      if (!task) return true;
      shellCloseTaskMenu();
      try {
        captureMountedMilkdownDrafts();
        flushNodeNoteDrafts({ persist: true });
        await navigator.clipboard.writeText(data.action === "copy-task-link" ? `loop://task/${encodeURIComponent(task.id)}` : taskMarkdown(task));
        shellToast(data.action === "copy-task-link" ? "已复制任务链接 · 可在命令面板中打开" : "已复制 Markdown");
      } catch { shellToast("无法写入剪贴板"); }
      return true;
    }
    case "show-task-history":
    case "open-flow-status-history":
      shellCloseTaskMenu();
      shellOpenTaskHistoryPopover(task, shellTaskMenuTrigger());
      return "local";
    case "toggle-task-focus":
      toggleTaskFocusMode();
      return true;
    case "focus-timer-open":
    case "focus-timer-toggle":
    case "focus-timer-mode":
    case "focus-timer-reset":
    case "focus-timer-close":
      handleFocusTimerAction(data.action);
      return true;
    case "show-task-metadata": {
      const targetTask = (typeof lightFloatTask === "function" && lightFloatTask()) || task;
      if (!targetTask) return true;
      openTaskInspector(targetTask, trigger);
      return true;
    }
    case "open-task-tags": {
      if (!task) return true;
      const tags = normalizeTaskTags(task.tags);
      shellMountSurface(`<section class="surface-popover flow-view-options" role="dialog" aria-label="标记" data-light-dismiss>
        ${Object.entries(SHELL_TASK_TAG_LABELS).map(([tag, label]) => `<button type="button" data-action="set-task-mark" data-tag="${tag}" aria-pressed="${Boolean(tags[tag])}"><span>${label}</span>${tags[tag] ? shellIcon("check") : ""}</button>`).join("")}
      </section>`, trigger, 165);
      return true;
    }
    case "set-task-mark":
      if (task && Object.hasOwn(SHELL_TASK_TAG_LABELS, data.tag)) toggleTaskTag(task.id, data.tag);
      shellCloseOverlay();
      save();
      return true;
    case "open-command-palette":
      shellOpenCommandPalette(trigger);
      return true;
    case "defer-task-today":
    case "defer-all-overdue":
      event?.stopPropagation();
      if (shellShowsTodayList() && !shellBulk.active) shellDeferTodayTasks(data.taskId, data.action === "defer-all-overdue");
      return true;
    case "undo-defer-today": {
      const tasks = new Map(state.tasks.map((item) => [item.id, item]));
      for (const { id, before, after } of shellTodayDeadlineUndo) {
        const item = tasks.get(id);
        if (item?.deadlineAt !== after) continue;
        item.deadlineAt = before;
        item.updatedAt = now();
      }
      clearWorkspaceFeedback("today-deadline");
      save();
      return true;
    }
    case "unpin-task-today": {
      event?.stopPropagation();
      if (!shellShowsTodayList() || shellBulk.active) return true;
      const selected = state.tasks.find((item) => item.id === data.taskId);
      if (!selected || !canUnpinTaskToday(selected)) return true;
      toggleTaskTag(selected.id, "today");
      save();
      showWorkspaceFeedback("已移出今日安排",
        `<button type="button" data-action="undo-dock-today" data-task-id="${escAttr(selected.id)}" data-added="false">撤销</button>`,
        { source: "dock-today" });
      return true;
    }
    case "toggle-today-done":
      state.todayDoneOpen = !state.todayDoneOpen;
      if (trigger?.matches(":focus-visible")) {
        window.requestAnimationFrame(() => document.querySelector('[data-action="toggle-today-done"]')?.focus({ preventScroll: true }));
      }
      return true;
    case "quick-batch-convert":
      shellOpenQuickBatch();
      return true;
    case "quick-merge":
    case "quick-convert":
    case "quick-delete": {
      const quick = state.tasks.find((item) => item.id === data.taskId && shellTaskIsNote(item));
      if (!quick) return true;
      if (data.action === "quick-merge") {
        shellOpenQuickMerge(quick, trigger);
      } else if (data.action === "quick-delete") {
        recovery26ReviewDeleteTask(quick.id);
      } else {
        await shellConvertQuickNotes([quick.id], quick.id);
      }
      return true;
    }
    case "view-quick-merge":
      clearWorkspaceFeedback("quick-merge");
      shellRevealQuickDestination(data.taskId, data.nodeId, data.noteId);
      return true;
    case "toggle-quick-inbox":
      state.quickInboxOpen = !state.quickInboxOpen;
      return true;
    case "set-list-priority":
      state.priorityFilter = state.priorityFilter === data.value ? "all" : normalizePriorityFilter(data.value);
      shellCloseOverlay();
      save();
      return true;
    case "set-list-tag":
      state.taskListTag = state.taskListTag === data.value ? "" : data.value;
      shellCloseOverlay();
      return true;
    case "set-list-state":
      if (Object.hasOwn(SHELL_TASK_LIST_STATES, data.value)) {
        state.taskListState = state.taskListState === data.value ? "" : data.value;
      }
      shellCloseOverlay();
      return true;
    case "set-list-sort":
      if (Object.hasOwn(SHELL_TASK_LIST_SORTS, data.value)) state.taskListSort = data.value;
      shellCloseOverlay();
      return true;
    case "open-advanced-list-filter":
      closeContextMenu();
      shellAdvancedListFilter(document.querySelector('[data-action="open-combined-filter"]'));
      return true;
    case "set-flow-mode":
      shellFinishNodeConclusionEdit(true);
      shellReviewOnly = data.value === "review";
      shellHideCompletedNodes = data.value === "pending";
      try { localStorage.setItem(SHELL_HIDE_COMPLETED_KEY, shellHideCompletedNodes ? "1" : "0"); } catch {}
      shellSelectFlowNode("");
      shellCloseOverlay();
      return true;
    case "set-all-nodes-collapsed":
      if (!task) return true;
      const branch = state.flowFocusBranchNodeId && findNode(task.nodes, state.flowFocusBranchNodeId);
      setAllNodesCollapsed(task.id, data.value === "true", branch ? [branch] : task.nodes);
      save();
      return true;
    case "select-flow-node":
      shellFinishNodeConclusionEdit(true);
      shellSelectFlowNode(data.nodeId);
      shellToggleCompletedTitle(data.taskId, data.nodeId);
      workspaceObserveLocation();
      return true;
    case "locate-flow-result":
      if (task) shellNavigateFlowNode(task, data.nodeId, { temporary: true, bodyMatch: data.bodyMatch === "true" });
      return true;
    case "exit-flow-reveal":
      shellExitFlowReveal();
      return true;
    case "next-flow-pending": {
      if (!task || !shellPendingFlow) return true;
      const next = LoopWorkspaceSession.nextPendingNode(flatten(task.nodes, sort), state.selectedNodeId);
      if (next) {
        shellFlowReveal = null;
        shellNavigateFlowNode(task, next.id);
      }
      return true;
    }
    case "dismiss-flow-parent":
      shellFlowParentReady = null;
      return true;
    case "finish-flow-task":
      if (task && shellPendingFlow?.taskId === task.id) await runTaskCompletion(task.id, { trigger, expectedDone: false });
      return true;
    case "return-flow-completion":
      if (task) shellReturnFlowCompletion(task);
      return true;
    case "cycle-node-status": {
      if (event?.shiftKey && trigger?.matches(".flow-node-main .node-status")) {
        shellStatusMenu(trigger, data.nodeId);
        return true;
      }
      const owner = state.tasks.find(item => item.id === data.taskId);
      const node = owner && findNode(owner.nodes, data.nodeId);
      if (node) await shellChangeFlowStatus(owner, node, LoopWorkspaceSession.quickNodeStatus(node.status), trigger);
      return true;
    }
    case "edit-node-conclusion":
      if (trigger?.closest?.("#overlay")) shellCloseOverlay({ restoreFocus: false });
      if (state.contextMenu?.kind === "node") closeContextMenu();
      shellStartNodeConclusionEdit(data.taskId, data.nodeId);
      return true;
    case "toggle-next-action":
    case "collect-node-knowledge": {
      const owner = state.tasks.find(item => item.id === data.taskId);
      const node = owner && findNode(owner.nodes, data.nodeId);
      if (!node || dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy) return true;
      if (data.action === "toggle-next-action") {
        if (LoopTaskClosure.toggleNextAction(owner, node)) {
          owner.updatedAt = now();
          save();
        }
        closeContextMenu();
        shellCloseOverlay({ restoreFocus: false });
        shellSelectFlowNode(node.id);
        render();
        shellFocusFlowNode(node.id);
        return "local";
      } else {
        shellFinishNodeConclusionEdit(true);
        closeContextMenu();
        shellCloseOverlay({ restoreFocus: false });
        if (state.activeTaskId !== owner.id) openTaskFromGlobalList(owner.id);
        state.selectedNodeId = node.id;
        render();
        createWorkbenchNote(node.title || "未命名节点", {
          markdown: LoopTaskClosure.buildSubtreeMarkdown(node, shellNodeStatusLabel),
          owner,
          sourceNode: node,
        });
      }
      return true;
    }
    case "copy-node-markdown": {
      const node = task && findNode(task.nodes, data.nodeId);
      if (!node) return true;
      closeContextMenu();
      shellCloseOverlay({ restoreFocus: false });
      try {
        await navigator.clipboard.writeText(nodeMarkdownLines(node, 0).join("\n"));
        shellToast("已复制 Markdown");
      } catch { shellToast("无法写入剪贴板"); }
      return true;
    }
    case "toggle-done-conclusion": {
      const key = shellConclusionKey(data.taskId, data.nodeId);
      if (shellExpandedConclusions.has(key)) shellExpandedConclusions.delete(key);
      else shellExpandedConclusions.add(key);
      shellReplaceNodeConclusion(data.taskId, data.nodeId);
      document.querySelector(`.flow-conclusion[data-conclusion-node="${CSS.escape(data.nodeId)}"] .nnote-bar [data-action="toggle-done-conclusion"], button.nnote-fold[data-conclusion-node="${CSS.escape(data.nodeId)}"]`)?.focus({ preventScroll: true });
      return true;
    }
    case "toggle-all-nodes":
      if (event?.target?.closest?.('.flow-view-options')) shellCloseOverlay();
      return false;
    case "toggle-nav": {
      releaseTaskComparisonPanes();
      const sideHidden = document.querySelector(".navigation")?.inert ?? state.navCollapsed;
      shellSetNavCollapsed(!sideHidden);
      return true;
    }
    case "toggle-task-list": {
      releaseTaskComparisonPanes();
      const listHidden = document.querySelector(".task-list-pane")?.inert ?? state.taskListCollapsed;
      if (typeof resourceListCollapsedAutomatically !== "undefined") resourceListCollapsedAutomatically = false;
      shellSetTaskListCollapsed(!listHidden);
      return true;
    }
    case "toggle-task-info":
      shellTaskInfoChoices.add(data.taskId);
      shellSetTaskInfoCollapsed(data.taskId, !shellTaskInfoCollapsed.has(data.taskId));
      return true;
    case "workspace-back":
    case "workspace-forward":
      workspaceMove(data.action === "workspace-back" ? -1 : 1);
      return true;
    case "undo-flow-status":
      if (shellUndoFlowStatus) await shellUndoFlowStatus();
      return true;
    case "clear-search":
      closeGlobalSearch({ restoreFocus: true });
      return true;
    case "open-toast-record":
      shellJourneyRevealTask(data.taskId);
      return true;
    case "desk19-status":
      desktopReminderStatusPanel(trigger);
      return state.settingsOpen ? "local" : true;
    case "desk19-help":
      desktopReminderHelpPanel(trigger);
      return state.settingsOpen ? "local" : true;
    case "desk19-check":
      void desktopReminderCheck(trigger);
      return state.settingsOpen ? "local" : true;
    case "desk19-calendar":
      shellCloseOverlay({ restoreFocus: false });
      ensureCalendarState();
      state.calendarOpen = true;
      state.settingsOpen = false;
      state.reviewOpen = false;
      render();
      return true;
    case "desk19-history":
      desktopReminderPreviewPanel(trigger, desktopReminderState.delivered);
      return true;
    case "time18-clock":
      shellRenderClockPanel(trigger || shellDeadlineTrigger || document.body);
      return state.settingsOpen ? "local" : true;
    case "time18-preset": {
      const preset = data.preset || "";
      shellApplyPreviewClock(preset ? shellClockValueFor(preset) : "");
      return "local";
    }
    case "time18-clear":
      shellApplyPreviewClock("");
      return "local";
    case "show-today-completed":
      // Phase18: today's completions stay reachable after they leave the list.
      state.todayFilter = "done";
      state.todayDoneOpen = true;
      state.activeTaskId = "";
      shellCloseOverlay({ restoreFocus: false });
      return true;
    case "show-today-active":
      state.todayFilter = "active";
      state.activeTaskId = "";
      shellCloseOverlay({ restoreFocus: false });
      return true;
    case "clear-list-chip":
      shellClearListChip(data.value);
      save();
      requestAnimationFrame(() => document.querySelector('[data-action="open-combined-filter"]')?.focus({ preventScroll: true }));
      return true;
    case "clear-list-filters":
      state.taskListState = "";
      state.taskListSort = "deadline";
      state.query = "";
      state.taskListTag = "";
      state.searchOpen = false;
      state.priorityFilter = "all";
      state.captureSourceFilter = "all";
      state.taskDeadlineFilter = "all";
      state.taskDateFilter = "";
      // Completion tabs and Today are the current scope. Only the optional
      // blocked/later predicates belong to the clearable filter summary.
      if (["blocked", "later"].includes(state.taskFilter)) state.taskFilter = "all";
      shellCloseOverlay({ restoreFocus: false });
      if (!filteredTasks().some((item) => item.id === state.activeTaskId)) state.activeTaskId = "";
      save();
      return true;
    case "clear-list-date-filter":
      state.taskDateFilter = "";
      if (!filteredTasks().some((item) => item.id === state.activeTaskId)) state.activeTaskId = "";
      return true;
    case "commit-group-edit": {
      const value = document.querySelector("#group-title")?.value ?? "";
      const groupId = state.editingGroupId;
      state.editingGroupId = "";
      state.focusGroupTitleId = "";
      if (groupId) renameGroup(groupId, value, true);
      return true;
    }
    case "cancel-group-edit":
      state.editingGroupId = "";
      state.focusGroupTitleId = "";
      return true;
    case "edit-task-title":
      shellTitleEditor(trigger, null);
      return true;
    case "edit-node-title": {
      shellCloseOverlay({ restoreFocus: false });
      const title = document.querySelector(`.node-title[data-node-id="${CSS.escape(data.nodeId)}"]`);
      if (title) shellStartNodeTitleEdit(title);
      return true;
    }
    case "open-node-status": {
      const anchor=document.querySelector(`.node-status[data-node-id="${CSS.escape(data.nodeId)}"]`)||trigger;
      state.contextMenu=null;syncContextMenuRoot();
      shellStatusMenu(anchor, data.nodeId);
      return true;
    }
    case "manage-node-states":
      shellNodeStatesManager();
      return state.settingsOpen ? "local" : true;
    case "set-node-status": {
      if (!task) return true;
      const node = shellNodeList(task).find((item) => item.id === data.nodeId);
      if (!node) return true;
      shellCloseOverlay({ restoreFocus: false });
      await shellChangeFlowStatus(task, node, data.status, trigger);
      return true;
    }
    case "open-node-operations":
      shellNodeOperations(trigger, data.nodeId);
      return true;
    case "open-node-delete":
      shellNodeDelete(trigger, data.nodeId);
      return true;
    case "open-node-path":
      shellPathMenu(trigger, data.nodeId);
      return true;
    case "move-node": {
      if (!task) return true;
      const { parent, siblings, index } = shellNodeSiblings(task, data.nodeId);
      if (index < 0) return true;
      const direction = data.direction;
      if (state.contextMenu?.kind === "node") closeContextMenu();
      const target = direction === "down" ? siblings[index + 1] : direction === "out" ? parent : siblings[index - 1];
      if (!target) return true;
      const placement = { up: "before", down: "after", in: "inside", out: "after" }[direction];
      shellCloseOverlay({ restoreFocus: false });
      if (moveFlowNode(task.id, data.nodeId, target.id, placement, { offerUndo: true })) shellSelectFlowNode(data.nodeId);
      return true;
    }
    case "open-flow-options":
      shellOpenFlowOptions(trigger, task);
      return true;
    case "open-flow-locator":
      shellFlowLocator(trigger);
      return true;
    case "close-flow-locator":
      shellCloseFlowLocator();
      return true;
    case "clear-locator": {
      const input = document.querySelector("#flow-locator-query");
      if (input) {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus({ preventScroll: true });
      }
      return true;
    }
    case "open-node-record": {
      if (!task || task.id !== data.taskId || !findNode(task.nodes, data.nodeId)?.note?.trim()) return true;
      flushNodeNoteDrafts({ persist: true });
      selectNodeForInspector(task.id, data.nodeId);
      shellRecordKey = shellConclusionKey(task.id, data.nodeId);
      requestAnimationFrame(() => document.querySelector('.node-record-window-close')?.focus({ preventScroll: true }));
      return true;
    }
    case "toggle-node-reading":
      flushNodeNoteDrafts({ persist: true });
      state.nodeDetailFullscreen = !state.nodeDetailFullscreen;
      return true;
    case "toggle-note-preview":
      state.nodeRecordPreview = !state.nodeRecordPreview;
      return true;
    case "save-task-template": {
      const source = state.tasks.find(item => item.id === data.taskId);
      if (source && !shellTaskIsNote(source)) shellOpenSaveTaskTemplate(source);
      return true;
    }
    case "open-task-menu":
      shellStartTaskMenu();
      return true;
    case "toggle-task-priority-menu": {
      if (!task) return true;
      shellChoiceMenu(trigger, "任务优先级", { high: "高", medium: "中", low: "低" }, normalizePriority(task.priority));
      return true;
    }
    case "toggle-deadline-picker": {
      if (!task) return true;
      const monday = loopNow();
      monday.setDate(monday.getDate() + (8 - (monday.getDay() || 7)));
      const dates = [[loopTodayKey(), "今天 18:00"], [shellCreateDate(1), "明天 18:00"], [localDateKey(monday), "下周一"]];
      shellMountSurface(`<section class="surface-popover flow-view-options" role="dialog" aria-label="截止" data-light-dismiss>
        <p class="compact-menu-label">截止</p>
        ${dates.map(([date, label]) => `<button type="button" data-action="set-deadline-shortcut" data-date="${date}">${label}</button>`).join("")}
        <button type="button" data-action="open-deadline-details">选择日期与提醒…</button>
        ${task.deadlineAt ? '<button type="button" data-action="set-deadline-shortcut" data-date="">清除截止</button>' : ""}
      </section>`, trigger, 200);
      return true;
    }
    case "open-deadline-details":
      shellDeadlinePanel(shellTaskPropertyTrigger("toggle-deadline-picker", "open-dock-schedule"));
      return true;
    case "set-deadline-shortcut":
      if (task) shellApplyDeadline(data.date, "18:00", task.deadlineReminderMinutes);
      return true;
    case "open-task-recurrence": {
      if (!task) return true;
      const current = normalizeTaskRecurrence(task.recurrence);
      const weeklyFriday = current.frequency === "weekly" && current.interval === 1 && current.weekdays.length === 1 && current.weekdays[0] === 5;
      const options = [["none", "不循环", current.frequency === "none"], ["daily", "每天", current.frequency === "daily" && current.interval === 1], ["weekly", "每周五", weeklyFriday]];
      shellMountSurface(`<section class="surface-popover flow-view-options" role="dialog" aria-label="循环" data-light-dismiss>
        ${options.map(([value, label, checked]) => `<button type="button" data-action="set-recurrence-shortcut" data-value="${value}" aria-pressed="${checked}"><span>${label}</span>${checked ? shellIcon("check") : ""}</button>`).join("")}
        <button type="button" data-action="open-recurrence-details">自定义…</button>
      </section>`, trigger, 180);
      return true;
    }
    case "open-recurrence-details":
      shellRecurrencePanel(shellTaskPropertyTrigger("open-task-recurrence", "open-dock-schedule"));
      return true;
    case "set-recurrence-shortcut":
      if (task) {
        const previous = normalizeTaskRecurrence(task.recurrence);
        task.recurrence = normalizeTaskRecurrence({ ...previous, frequency: data.value, interval: 1, weekdays: data.value === "weekly" ? [5] : previous.weekdays });
        task.updatedAt = now();
        syncRecurringTasks(loopNow());
        shellCloseOverlay();
        save();
      }
      return true;
    case "toggle-task-group-select":
      shellGroupPanel(trigger);
      return true;
    case "shell-schedule-day":
      state.deadlineDraft.date = data.date;
      state.deadlineDraft.month = data.date.slice(0, 7);
      shellRenderDeadlinePanel(shellDeadlineTrigger);
      return true;
    case "shell-schedule-month": {
      const base = new Date(`${state.deadlineDraft.month}-01T12:00:00`);
      base.setMonth(base.getMonth() + Number(data.direction || 1));
      state.deadlineDraft.month = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, "0")}`;
      shellRenderDeadlinePanel(shellDeadlineTrigger);
      return true;
    }
    case "shell-remove-deadline": {
      if (!task) return true;
      const wasScheduledToday = isTaskScheduledForToday(task);
      task.deadlineAt = "";
      task.deadlineReminderMinutes = null;
      task.updatedAt = now();
      shellCloseOverlay({ restoreFocus: false });
      save();
      render();
      shellMembershipFeedback(task, wasScheduledToday);
      return true;
    }
    case "shell-recurrence-mode":
      state.recurrenceDraft.frequency = ["none", "daily", "weekly"].includes(data.mode) ? data.mode : "none";
      if (state.recurrenceDraft.frequency === "weekly" && !state.recurrenceDraft.weekdays.length) state.recurrenceDraft.weekdays = [loopNow().getDay()];
      shellRenderRecurrencePanel(shellRecurrenceTrigger);
      return true;
    case "shell-recurrence-day": {
      const day = Number(data.day);
      const weekdays = new Set(state.recurrenceDraft.weekdays);
      if (weekdays.has(day)) weekdays.delete(day);
      else weekdays.add(day);
      state.recurrenceDraft.weekdays = recurrenceWeekdayOrder.filter((value) => weekdays.has(value));
      shellRenderRecurrencePanel(shellRecurrenceTrigger);
      return true;
    }
    case "toggle-note-summary":
      state.noteSummaryOpen = !state.noteSummaryOpen;
      return true;
    case "knowledge-mode":
      applySetting("knowledge-mode", data.mode);
      return true;
    case "knowledge-width-menu":
      shellNoteWidthMenu(trigger);
      return true;
    case "set-note-width":
      applySetting("knowledge-width", data.width);
      shellCloseOverlay({ restoreFocus: false });
      return true;
    case "knowledge-file-menu":
      shellKnowledgeFileMenu(trigger);
      return true;
    case "knowledge-file-info":
      shellKnowledgeFileInfo(knowledgeActiveDocument());
      return true;
    case "reveal-knowledge-file": {
      await knowledgeRevealFile(knowledgeActiveDocument());
      shellCloseOverlay();
      return true;
    }
    case "export-knowledge-note":
      shellKnowledgeExportNote(knowledgeFindDocument(data.taskId) || knowledgeActiveDocument());
      return true;
    case "share-knowledge-note":
      openTaskShare(state.activeTaskId, { noteId: data.taskId, trigger });
      return true;
    case "knowledge-conflict":
      shellKnowledgeConflict(knowledgeFindDocument(data.taskId) || knowledgeActiveDocument());
      return true;
    case "note-format":
      if (data.format === "link") shellKnowledgeLink(trigger);
      else shellApplyNoteFormat(data.format);
      return true;
    case "note-heading":
      shellApplyNoteFormat("heading", Number(data.level) || 0);
      return true;
    case "set-deadline-time": {
      // Demo phase 16: half-hour/常用时间 presets above the field.
      const input = document.querySelector("#deadline-time");
      if (!input) return true;
      input.value = data.value;
      const draft = state.deadlineDraft;
      if (draft) draft.time = data.value;
      shellRefreshDeadlineHint();
      input.focus({ preventScroll: true });
      return true;
    }
    case "journey-action":
      return shellJourneyAction(data.value, trigger);
    case "select-nav-group": {
      // The Demo's group buttons navigate to 任务仓库 with that group. The
      // "today" filter scopes the list to every group's today tasks and would
      // otherwise ignore the selection, so leaving it is part of navigating.
      state.calendarOpen = false;
      state.reviewOpen = false;
      state.settingsOpen = false;
      state.trashOpen = false;
      state.quickInboxOpen = false;
      if (state.taskFilter === "today" || data.taskScope === "all") state.taskFilter = "all";
      selectGroup(data.groupId);
      if (data.taskScope === "all") state.activeTaskId = null;
      save();
      return true;
    }
    case "open-knowledge-settings":
      state.settingsOpen = true;
      state.calendarOpen = false;
      state.reviewOpen = false;
      state.feedbackOpen = false;
      state.globalListReturn = null;
      activeSettingsPage = "appearance";
      settingsMotion = "page";
      shellCloseOverlay({ restoreFocus: false });
      return true;
    case "toggle-knowledge-show-filename":
      LoopUiPreferences.update({ knowledgeShowFilename: !state.uiPreferences.knowledgeShowFilename });
      if (!state.settingsOpen) return true;
      shellSettingsSyncControls();
      return "local";
    case "toggle-knowledge-auto-spacing":
      LoopUiPreferences.update({ knowledgeAutoSpacing: !state.uiPreferences.knowledgeAutoSpacing });
      shellSettingsSyncControls();
      return "local";
    case "toggle-brief-serif":
      LoopUiPreferences.update({ briefSerif: !state.uiPreferences.briefSerif });
      applyDocumentAppearance();
      shellSettingsSyncControls();
      return "local";
    case "toggle-login-startup":
      if (loginStartupStatus?.supported) await refreshLoginStartup(!loginStartupStatus.enabled);
      return "local";
    case "toggle-auto-snapshots": {
      if (automaticSnapshotBusy || !desktopDataBackup?.setAutomatic || !dataBackupOverview?.automatic || trigger?.disabled) return "local";
      const restore = settingsPendingFocus(trigger);
      automaticSnapshotBusy = true;
      syncDataBackupControls();
      try {
        // Finish an older overview read before writing the new preference.
        await dataBackupOverviewPending;
        const enabled = !dataBackupOverview.automatic.enabled;
        const result = await desktopDataBackup.setAutomatic(enabled);
        if (result.enabled !== enabled) throw new Error("Snapshot preference not applied");
        dataBackupOverview.automatic.enabled = enabled;
      } catch { showWorkspaceError("自动快照设置未保存"); }
      finally {
        automaticSnapshotBusy = false;
        syncDataBackupControls();
        restore();
      }
      return "local";
    }
    case "reveal-workspace":
    case "open-log-folder": {
      if (trigger?.disabled) return "local";
      const restore = settingsPendingFocus(trigger);
      if (trigger) trigger.disabled = true;
      try {
        const opened = data.action === "reveal-workspace" ? await desktopDataBackup?.reveal?.() : await window.personalTaskTrack?.openLogs?.();
        if (!opened) throw new Error("Open folder failed");
      } catch { showWorkspaceError(data.action === "reveal-workspace" ? "无法打开数据目录" : "无法打开日志文件夹"); }
      finally {
        if (trigger) trigger.disabled = false;
        restore();
      }
      return "local";
    }
    case "choose-global-note-dir": {
      if (!desktopKnowledgeFile?.chooseDirectory || noteDirectoryBusy) return "local";
      noteDirectoryBusy = true;
      const restore = settingsPendingFocus(trigger);
      syncNoteDirectory();
      try {
        const result = await desktopKnowledgeFile.chooseDirectory({
          title: "选择知识笔记默认保存文件夹",
          defaultDirectory: state.uiPreferences?.knowledgeDefaultSaveDir || "",
        });
        if (result?.success && result.directory) {
          LoopUiPreferences.update({ knowledgeDefaultSaveDir: result.directory });
          shellToast("已设置全局默认笔记保存位置");
        } else if (!result?.canceled) showWorkspaceError("无法选择笔记保存位置，请重试");
      } catch { showWorkspaceError("无法选择笔记保存位置，请重试"); }
      finally {
        noteDirectoryBusy = false;
        syncNoteDirectory();
        restore();
      }
      return "local";
    }
    case "reset-global-note-dir":
      if (noteDirectoryBusy) return "local";
      LoopUiPreferences.update({ knowledgeDefaultSaveDir: "" });
      syncNoteDirectory();
      document.querySelector('[data-action="choose-global-note-dir"]')?.focus({ preventScroll: true });
      shellToast("已恢复默认保存为 Loop 托管");
      return "local";
    case "open-encrypted-backup":
      shellOpenEncryptedBackup();
      return "local";
    case "open-backup-restore":
      shellOpenBackupRestore();
      return "local";
    case "open-settings-choice":
      shellSettingsChoiceMenu(trigger, data.key);
      return "local";
    case "set-settings-choice": {
      const key = data.key;
      if (key === "recently-deleted-retention") {
        shellCloseOverlay();
        await runRecentlyDeletedRetention("set", Number(data.value));
        return "local";
      }
      if (!Object.hasOwn(shellSettingsChoiceOptions(key), data.value)) return "local";
      shellCloseOverlay();
      if (key === "recovery-target") {
        recovery26Targets.set(recovery26Active, data.value);
        return true;
      } else if (key === "new-task-group") {
        LoopUiPreferences.update({ newTaskGroup: data.value });
      } else if (key === "reminder-lead") {
        LoopUiPreferences.update({ deadlineReminderLead: Number(data.value) });
      } else {
        const settingsWasOpen = state.settingsOpen;
        applySetting(key, data.value);
        if (settingsWasOpen) state.settingsOpen = true;
        save();
        if (key === "zh-font" || key === "en-font") shellSettingsSyncAppearance();
      }
      shellSettingsSyncControls();
      return "local";
    }
    case "toggle-deadline-reminders":
      LoopUiPreferences.update({ deadlineReminders: !state.uiPreferences.deadlineReminders });
      publishDeadlineReminderSnapshot();
      shellSettingsSyncControls();
      return "local";
    case "restore-auto-snapshot":
    case "restore-latest-snapshot": {
      const snapshotId = data.id || dataBackupOverview?.snapshots?.[0]?.id;
      const selector = `[data-action="${data.action}"]${data.id ? `[data-id="${CSS.escape(data.id)}"]` : ""}`;
      shellOpenSnapshotRestore(snapshotId, selector);
      return "local";
    }
    case "open-onboarding":
      window.LoopOnboarding?.open?.({ replay: true });
      return "local";
    case "load-classic-example":
      if (window.personalTaskTrack?.taskShare?.importDefaultExample) {
        await importDefaultExampleTaskFromApp();
        return "local";
      }
      await shellLoadClassicExample();
      return true;
    case "reset-appearance":
      state.theme = "light";
      state.fontScale = "larger";
      state.zhFont = "system";
      state.enFont = "system";
      state.knowledgeWidth = "default";
      state.markdownMode = "edit";
      state.knowledgeWorkspace.resourceOpenMode = "internal";
      LoopUiPreferences.update({ briefSerif: false, knowledgeAutoSpacing: false, knowledgeShowFilename: false, continuous: true, follow: true });
      window.LoopContinuity28?.restorePreferences(state.uiPreferences);
      shellSettingsSyncAppearance();
      shellSettingsSyncControls();
      showWorkspaceFeedback("已恢复默认外观", "", { source: "appearance" });
      return "local";
    case "toggle-today-widget-visibility":
    case "toggle-today-widget-click-through":
    case "toggle-today-widget-always-on-top":
      await toggleTodayWidgetPreference(data, trigger);
      return "local";
    case "open-help-feedback":
      state.feedbackErrors = {};
      state.feedbackMessage = "";
      state.feedbackResult = null;
      shellHelpFeedbackDialog();
      return "local";
    case "close-help-feedback":
      if (state.feedbackSubmitting) return "local";
      shellCloseOverlay();
      state.feedbackErrors = {};
      state.feedbackMessage = "";
      state.feedbackResult = null;
      return "local";
    case "toggle-help-topic": {
      const index = Number(data.topic);
      state.helpTopicOpen = Number(state.helpTopicOpen) === index ? -1 : index;
      for (const button of document.querySelectorAll(".faq-q")) {
        const open = Number(button.dataset.topic) === state.helpTopicOpen;
        button.setAttribute("aria-expanded", String(open));
        button.closest(".faq-item").classList.toggle("open", open);
        button.nextElementSibling.hidden = !open;
      }
      return "local";
    }
    case "submit-feedback":
      await submitBugReport();
      return "local";
    case "reset-feedback":
      state.feedbackResult = null;
      state.feedbackErrors = {};
      state.feedbackMessage = "";
      state.feedbackDraft = createEmptyFeedbackDraft();
      syncIssueDraft();
      shellHelpFeedbackDialog();
      return "local";
    case "open-combined-filter":
      shellCombinedFilter(trigger);
      return true;
    case "open-update-panel":
      shellUpdatePanel(trigger);
      return true;
    case "run-update-download":
      shellCloseOverlay();
      await runUpdateAction("download");
      return true;
    case "run-update-install":
      shellCloseOverlay();
      await runUpdateAction("install");
      return true;
    case "shell-edit-brief":
      shellStartBriefDraft(data.taskId, data.field);
      return true;
    case "shell-save-draft":
      shellFinishBriefDraft(data.key, true);
      return true;
    case "shell-cancel-draft":
      shellFinishBriefDraft(data.key, false);
      return true;
    case "close-dialog":
      shellCloseOverlay();
      state.taskMenuOpen = false;
      state.contextMenu = null;
      return state.settingsOpen ? "local" : true;
    case "close-node":
    case "close-node-detail":
      flushNodeNoteDrafts({ persist: true });
      if (shellRecordKey) exitNodeDetail({ restoreFocus: true });
      state.selectedNodeId = "";
      state.recordDraft = "";
      state.nodeDetailFullscreen = false;
      state.nodeRecordPreview = false;
      // Closing the record must not discard the user's window placement.
      shellCloseOverlay({ restoreFocus: false });
      return true;
    default:
      return false;
  }
}

// ------------------------------------------------------------
// Bindings that are not plain [data-action] clicks
// ------------------------------------------------------------

function shellStartNodeTitleEdit(title) {
  if (shellNodeRenameDraft?.nodeId === title.dataset.nodeId) return;
  shellSuspendNodeTitleEdit();
  const task = state.tasks.find((item) => item.id === title.dataset.taskId);
  const node = task && findNode(task.nodes, title.dataset.nodeId);
  if (!node || !title.isConnected) return;
  shellSelectFlowNode(node.id);
  const key = shellConclusionKey(task.id, node.id);
  shellNodeRenameDraft = shellTitleDrafts.get(key) || { taskId: task.id, nodeId: node.id, original: node.title, value: node.title };
  shellTitleDrafts.set(key, shellNodeRenameDraft);
  title.outerHTML = renderShellNodeTitle(task, node);
  retainedRegionMarkup.delete("workspace");
  shellBindInlineNodeTitles();
  const input = document.querySelector("[data-shell-node-rename]");
  input?.focus({ preventScroll: true });
  input?.select();
}

function shellFinishNodeTitleEdit(commit, { restoreFocus = false } = {}) {
  const draft = shellNodeRenameDraft;
  if (!draft) return;
  const input = document.querySelector("[data-shell-node-rename]");
  const task = state.tasks.find((item) => item.id === draft.taskId);
  const node = task && findNode(task.nodes, draft.nodeId);
  const next = (input?.value ?? draft.value).trim();
  shellNodeRenameDraft = null;
  shellTitleDrafts.delete(shellConclusionKey(draft.taskId, draft.nodeId));
  // A failed/delayed explicit save may already have updated the in-memory
  // model. Cancel restores this session's own write, never an external edit.
  if (!commit && node && draft.submittedValue !== undefined && node.title === draft.submittedValue) {
    node.title = draft.original;
    node.updatedAt = task.updatedAt = now();
    save();
  }
  if (node && commit && next && next !== node.title) {
    node.title = next;
    node.updatedAt = task.updatedAt = now();
    save();
  }
  if (input && node) {
    const row = input.closest(".flow-row");
    input.outerHTML = renderShellNodeTitle(task, node);
    const collapse = row.querySelector(".collapse");
    collapse?.setAttribute("aria-label", `${node.collapsed ? "展开" : "收起"} ${node.title}`);
    row.querySelector(".node-status")?.setAttribute("aria-label", shellNodeStatusButtonLabel(node));
    row.querySelector(".node-add")?.setAttribute("aria-label", `给 ${node.title} 添加子节点`);
    bindTaskRepositoryRows(row);
    if (restoreFocus) row.querySelector(".node-title")?.focus({ preventScroll: true });
  }
  retainedRegionMarkup.delete("workspace");
}

async function shellPersistInput(input, prepare, finish, { allowDetached = false } = {}) {
  if (input.dataset.committing) return false;
  if (bindRenderElement(input, "persist-input-feedback")) input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    input.removeAttribute("title");
    const feedback = document.getElementById(input.getAttribute("aria-describedby"));
    if (feedback?.classList.contains("error")) feedback.textContent = "";
  });
  const value = input.value;
  input.dataset.committing = "true";
  try {
    prepare?.();
    save();
    if (!(await flushSave())) throw new Error("保存失败，请重试");
    if ((allowDetached || input.isConnected) && input.value === value) finish();
    return true;
  } catch (error) {
    input.title = error.message;
    input.setAttribute("aria-invalid", "true");
    const feedback = document.getElementById(input.getAttribute("aria-describedby"));
    if (feedback?.classList.contains("error")) feedback.textContent = error.message;
    return false;
  } finally {
    delete input.dataset.committing;
  }
}

function shellBindFlowComposition(input) {
  input.addEventListener("compositionstart", () => { input.composingFlowText = true; });
  input.addEventListener("compositionend", () => { input.composingFlowText = false; });
}

function shellCommitNodeTitleEdit(draft, restoreFocus) {
  const input = draft.editor;
  const value = draft.value.trim();
  const task = state.tasks.find(item => item.id === draft.taskId);
  const node = task && findNode(task.nodes, draft.nodeId);
  if (!node || !input || !value || input.composingFlowText) return;
  const key = shellConclusionKey(task.id, node.id);
  return shellPersistInput(input, () => {
    if (node.title !== value) {
      node.title = value;
      draft.submittedValue = value;
      node.updatedAt = task.updatedAt = now();
    }
  }, () => {
    if (shellNodeRenameDraft === draft) shellFinishNodeTitleEdit(true, { restoreFocus: restoreFocus && document.activeElement === input });
    else shellTitleDrafts.delete(key);
  }, { allowDetached: true });
}

function shellSuspendNodeTitleEdit() {
  const draft = shellNodeRenameDraft;
  if (!draft) return;
  shellCommitNodeTitleEdit(draft, false);
  if (!draft.value.trim()) shellTitleDrafts.delete(shellConclusionKey(draft.taskId, draft.nodeId));
  shellNodeRenameDraft = null;
  const row = draft.editor?.closest(".flow-row");
  const task = state.tasks.find(item => item.id === draft.taskId);
  const node = task && findNode(task.nodes, draft.nodeId);
  if (row?.isConnected && node) {
    draft.editor.outerHTML = renderShellNodeTitle(task, node);
    retainedRegionMarkup.delete("workspace");
    bindTaskRepositoryRows(row);
  }
}

function shellBindInlineNodeTitles() {
  let input = document.querySelector("[data-shell-node-rename]");
  const draft = shellNodeRenameDraft;
  if (!input || !draft) return;
  if (draft.editor && draft.editor !== input) {
    input.replaceWith(draft.editor);
    input = draft.editor;
  }
  draft.editor = input;
  if (!bindRenderElement(input, "inline-node-title")) return;
  shellBindFlowComposition(input);
  shellBindTextareaHistory(input, () => { draft.value = input.value; }, () => {
    if (!desktopReminderGuardOpen() && input.isConnected && shellNodeRenameDraft === draft && !draft.rendering) {
      if (!input.value.trim() && !input.dataset.committing) shellFinishNodeTitleEdit(false);
      else shellCommitNodeTitleEdit(draft, false);
    }
  });
  input.addEventListener("keydown", event => {
    if (input.composingFlowText || event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Escape" && !(event.key === "Enter" && !event.shiftKey)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (input.dataset.committing) return;
    if (event.key === "Escape") shellFinishNodeTitleEdit(false, { restoreFocus: true });
    else if (input.value.trim()) shellCommitNodeTitleEdit(draft, true);
    else {
      input.setAttribute("aria-invalid", "true");
      input.title = "节点标题不能为空";
    }
  });
}

let shellFlowTableEdit = null;

function shellBindFlowConclusionTables() {
  const mounted = document.querySelector(".flow-scroll");
  if (!mounted) return;
  if (bindRenderElement(mounted, "flow-conclusion-tables")) {
    mounted.addEventListener("dblclick", event => {
      const cell = event.target.closest("[data-flow-table-line]");
      if (cell && !event.target.closest("a, textarea")) shellEditFlowTableCell(cell);
    });
    mounted.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!event.target.matches("[data-flow-table-line]") || !["Enter", "F2"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) shellEditFlowTableCell(event.target);
    });
  }
  const edit = shellFlowTableEdit;
  if (!edit || edit.input.isConnected) return;
  const cell = mounted.querySelector(edit.selector);
  if (cell && edit.task === shellActiveTask() && findNode(edit.task.nodes, edit.node.id) === edit.node) {
    cell.replaceChildren(edit.input);
    if (edit.hadFocus) edit.input.focus({ preventScroll: true });
  } else shellFlowTableEdit = null;
}

function shellEditFlowTableCell(cell) {
  if (shellFlowTableEdit || shellConclusionDraft) return;
  const task = shellActiveTask();
  const node = task && findNode(task.nodes, cell.closest("[data-conclusion-node]").dataset.conclusionNode);
  if (!node) return;
  const original = node.conclusion;
  const originalNote = node.note;
  const source = shellNodeConclusionValue(node);
  const lines = source.split(/\r?\n/);
  const { flowTableLine: line, flowTableColumn: column } = cell.dataset;
  const index = Number(column);
  const raw = lines[line];
  const row = LoopKnowledgeCore.tableRow(raw);
  const value = (row.values[index] || "").replace(/<br\s*\/?\s*>/gi, "\n");
  const selector = `[data-conclusion-node="${CSS.escape(node.id)}"] [data-flow-table-line="${line}"][data-flow-table-column="${column}"]`;
  const input = document.createElement("textarea");
  input.className = "flow-table-editor";
  input.rows = 1;
  input.value = value;
  input.setAttribute("aria-label", "编辑结论表格单元格");
  const edit = shellFlowTableEdit = { task, node, input, selector };
  let written;
  const finish = (commit, restoreFocus) => {
    if (shellFlowTableEdit !== edit || input.dataset.committing) return;
    const close = () => {
      shellFlowTableEdit = null;
      shellReplaceNodeConclusion(task.id, node.id);
      if (restoreFocus) document.querySelector(selector)?.focus({ preventScroll: true });
    };
    if (!commit) {
      if (written !== undefined && node.conclusion === written && !node.note) {
        node.conclusion = original;
        node.note = originalNote;
        node.updatedAt = task.updatedAt = now();
        save();
      }
      close();
      return;
    }
    if (written === undefined && input.value === value) { close(); return; }
    const expected = written === undefined ? original : written;
    if (findNode(task.nodes, node.id) !== node || node.conclusion !== expected || node.note !== (written === undefined ? originalNote : "")) {
      close();
      return;
    }
    const next = LoopKnowledgeCore.escapeTablePipes(input.value.replace(/\n/g, "<br>"));
    const range = row.cells[index];
    if (range) {
      const part = raw.slice(range.from, range.to);
      lines[line] = raw.slice(0, range.from) + (part.match(/^\s*/)?.[0] || "")
        + next + (part.trim() ? part.match(/\s*$/)?.[0] || "" : " ") + raw.slice(range.to);
    } else {
      const values = [...row.values];
      while (values.length < index) values.push("");
      values[index] = next;
      lines[line] = LoopKnowledgeCore.serializePipeRows([values], raw.match(/^\s*/)[0]);
    }
    const updated = lines.join(source.includes("\r\n") ? "\r\n" : "\n");
    void shellPersistInput(input, () => {
      node.conclusion = written = updated;
      node.note = "";
      node.updatedAt = task.updatedAt = now();
    }, () => {
      close();
      shellReportConclusionSave(task, node, updated, original, originalNote);
    });
  };
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Escape" && !(event.key === "Enter" && !event.shiftKey)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finish(event.key === "Enter", true);
  });
  input.addEventListener("blur", () => {
    queueMicrotask(() => {
      if (input.isConnected && document.activeElement !== input) finish(true, false);
    });
  });
  cell.replaceChildren(input);
  input.focus({ preventScroll: true });
  input.select();
}

function shellReplaceNodeConclusion(taskId, nodeId) {
  const task = state.tasks.find(item => item.id === taskId);
  const node = task && findNode(task.nodes, nodeId);
  const cell = taskId === state.activeTaskId && document.querySelector(`.flow-conclusion[data-conclusion-node="${CSS.escape(nodeId)}"]`);
  if (!cell || !node) return;
  const row = cell.closest(".flow-row");
  cell.outerHTML = renderShellNodeConclusion(task, node);
  retainedRegionMarkup.delete("workspace");
  bindTaskRepositoryRows(row);
  shellBindNodeConclusions();
  shellBindFlowConclusionTables();
  shellSyncConclusionLayout();
}

function shellStartNodeConclusionEdit(taskId, nodeId) {
  if (shellConclusionDraft?.taskId === taskId && shellConclusionDraft.nodeId === nodeId) return;
  closeContextMenu(false);
  shellSuspendNodeConclusionEdit();
  const task = state.tasks.find(item => item.id === taskId);
  const node = task && findNode(task.nodes, nodeId);
  if (!node || taskId !== state.activeTaskId) return;
  shellSelectFlowNode(nodeId);
  if (node.status === "done") shellExpandedConclusions.add(shellConclusionKey(taskId, nodeId));
  const key = shellConclusionKey(taskId, nodeId);
  shellConclusionDraft = shellConclusionDrafts.get(key) || {
    taskId, nodeId, original: node.conclusion || "", originalNote: node.note || "",
    baseline: shellNodeConclusionValue(node), value: shellNodeConclusionValue(node),
  };
  shellConclusionDrafts.set(key, shellConclusionDraft);
  shellReplaceNodeConclusion(taskId, nodeId);
  const editor = shellConclusionDraft.editor;
  editor?.focus({ preventScroll: true });
  if (editor && !shellConclusionDraft.reopened) editor.setSelectionRange(editor.value.length, editor.value.length);
  shellConclusionDraft.reopened = true;
}

function shellFinishNodeConclusionEdit(commit, { restoreFocus = false } = {}) {
  const draft = shellConclusionDraft;
  if (!draft) return;
  if (commit) return shellCommitNodeConclusion(draft, restoreFocus);
  if (draft.editor?.dataset.committing) return;
  const task = state.tasks.find(item => item.id === draft.taskId);
  const node = task && findNode(task.nodes, draft.nodeId);
  if (draft.written !== undefined && node?.conclusion === draft.written && !node.note) {
    node.conclusion = draft.original;
    node.note = draft.originalNote;
    node.updatedAt = task.updatedAt = now();
    save();
  }
  shellCloseNodeConclusionDraft(draft, restoreFocus);
}

function shellCloseNodeConclusionDraft(draft, restoreFocus) {
  shellConclusionDrafts.delete(shellConclusionKey(draft.taskId, draft.nodeId));
  if (shellConclusionDraft === draft) {
    shellConclusionDraft = null;
    shellReplaceNodeConclusion(draft.taskId, draft.nodeId);
    if (restoreFocus && draft.taskId === state.activeTaskId) shellFocusFlowNode(draft.nodeId);
  }
}

function shellSuspendNodeConclusionEdit() {
  const draft = shellConclusionDraft;
  if (!draft) return;
  shellCommitNodeConclusion(draft, false);
  if (shellConclusionDraft !== draft) return;
  shellConclusionDraft = null;
  shellReplaceNodeConclusion(draft.taskId, draft.nodeId);
}

function shellCommitNodeConclusion(draft, restoreFocus) {
  const task = state.tasks.find(item => item.id === draft.taskId);
  const node = task && findNode(task.nodes, draft.nodeId);
  const editor = draft.editor;
  if (!node || !editor || editor.composingFlowText) return;
  if (draft.value === draft.baseline && draft.written === undefined) {
    shellCloseNodeConclusionDraft(draft, restoreFocus);
    return;
  }
  const keepsCRLF = draft.baseline.includes("\r\n") && !/(?<!\r)\n/.test(draft.baseline);
  const value = keepsCRLF ? draft.value.replace(/\r?\n/g, "\r\n") : draft.value;
  return shellPersistInput(editor, () => {
    node.conclusion = draft.written = value;
    node.note = "";
    node.updatedAt = task.updatedAt = now();
  }, () => {
    shellCloseNodeConclusionDraft(draft, restoreFocus && document.activeElement === editor);
    shellReportConclusionSave(task, node, value, draft.original, draft.originalNote);
  }, { allowDetached: true });
}

function shellReportConclusionSave(task, node, value, original, originalNote) {
  if (value === original && !originalNote) return;
  const current = () => state.tasks.includes(task) && findNode(task.nodes, node.id) === node
    && node.conclusion === value && !node.note && shellConclusionDraft?.nodeId !== node.id;
  void flushSave().then(saved => {
    if (!saved || !current()) return;
    recovery26Receipt("已保存节点结论", [], async () => {
      if (!current()) return;
      node.conclusion = original;
      node.note = originalNote;
      node.updatedAt = task.updatedAt = now();
      save();
      render();
      if (await flushSave()) shellToast("已撤销结论修改");
    });
  });
}

function shellBindNodeConclusions() {
  let editor = document.querySelector("[data-shell-node-conclusion]");
  const draft = shellConclusionDraft;
  if (!editor || !draft) return;
  if (draft.editor && editor !== draft.editor) {
    editor.replaceWith(draft.editor);
    editor = draft.editor;
  }
  draft.editor = editor;
  if (!bindRenderElement(editor, "node-conclusion-editor")) return;
  shellBindFlowComposition(editor);
  for (const event of ["compositionstart", "compositionend"]) editor.addEventListener(event, shellSyncConclusionLayout);
  shellBindTextareaHistory(editor, () => {
    draft.value = editor.value;
    shellSyncConclusionLayout();
  }, () => {
    if (!desktopReminderGuardOpen() && shellConclusionDraft === draft && editor.isConnected && !draft.rendering) shellFinishNodeConclusionEdit(true);
  });
  editor.addEventListener("keydown", event => {
    if (editor.composingFlowText || event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Escape" && !(event.key === "Enter" && !event.shiftKey)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (editor.dataset.committing) return;
    shellFinishNodeConclusionEdit(event.key === "Enter", { restoreFocus: true });
  });
}

function shellBindNodeDraft() {
  if (typeof document.addEventListener === "function" && !document.__loopNodeDraftDismissBound) {
    document.__loopNodeDraftDismissBound = true;
    const dismissEmptyDraft = (event) => {
      const input = document.querySelector("[data-shell-node-draft]");
      if (!state.focusNodeTitleId || !input || input.composingFlowText || input.value.trim() || desktopReminderControl(event.target)
        || event.target.closest?.("[data-shell-node-draft]")) return;
      const flowScrollOf = (node) => node?.closest?.("[data-processing-flow-scroll]") || node?.closest?.(".flow-scroll") || null;
      const scroll = event.type === "contextmenu"
        ? flowScrollOf(event.target.closest?.('[data-context="node"]')) : null;
      const previousTop = scroll && flowScrollOf(input) === scroll ? scroll.scrollTop : null;
      // Keep the clicked control mounted so its action and focus still work.
      shellCancelNodeDraft({ renderView: false });
      if (previousTop !== null && scroll.scrollTop < previousTop) nodeContextMenuDraftScroll.set(event, scroll);
    };
    document.addEventListener("click", dismissEmptyDraft, true);
    document.addEventListener("contextmenu", dismissEmptyDraft, true);
    window.addEventListener("blur", () => {
      const input = document.querySelector("[data-shell-node-draft]");
      if (input && !input.composingFlowText && !input.value.trim()) shellCancelNodeDraft({ renderView: false });
    });
  }
  document.querySelectorAll("[data-shell-node-draft]").forEach((input) => {
    if (!bindRenderElement(input, "shell-node-draft")) return;
    const taskId = shellActiveTask()?.id;
    const nodeId = state.focusNodeTitleId;
    shellBindFlowComposition(input);
    input.addEventListener("input", () => {
      const task = state.tasks.find(item => item.id === taskId);
      const node = task && findNode(task.nodes, nodeId);
      if (node && state.focusNodeTitleId === nodeId) node.title = input.value;
    });
    input.addEventListener("keydown", event => {
      if (input.composingFlowText || event.isComposing || event.keyCode === 229) return;
      if (input.dataset.committing) {
        if (event.key === "Enter" && !event.shiftKey) event.preventDefault();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!input.value.trim()) { shellCancelNodeDraft({ restoreFocus: true }); return; }
        const keepAdding = !event.ctrlKey && !event.metaKey;
        void shellPersistInput(input, null, () => shellCommitNodeDraft(taskId, nodeId, { keepAdding }));
      } else if (event.key === "Tab") {
        const task = state.tasks.find(item => item.id === taskId);
        const { parent, siblings, index } = shellNodeSiblings(task, nodeId);
        const target = event.shiftKey ? parent : siblings[index - 1];
        if (!target) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!moveFlowNode(taskId, nodeId, target.id, event.shiftKey ? "after" : "inside")) return;
        const { selectionStart, selectionEnd, selectionDirection } = input;
        render();
        const editor = document.querySelector("[data-shell-node-draft]");
        editor?.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      } else if (event.key === "Escape" || (event.key === "Backspace" && !input.value)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        shellCancelNodeDraft({ restoreFocus: true, previousOnly: event.key === "Backspace" });
      }
    });
    input.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (desktopReminderGuardOpen() || input.composingFlowText || !input.isConnected || input.dataset.committing || document.activeElement === input) return;
        if (state.focusNodeTitleId !== nodeId || shellActiveTask()?.id !== taskId) return;
        if (!input.value.trim()) { shellCancelNodeDraft({ renderView: false }); return; }
        void shellPersistInput(input,null,()=>shellCommitNodeDraft(taskId,nodeId));
      }, 0);
    });
  });
}

function shellCommitNodeDraft(taskId = shellActiveTask()?.id, nodeId = state.focusNodeTitleId, { keepAdding = false } = {}) {
  const task = shellActiveTask();
  if (task?.id !== taskId || state.focusNodeTitleId !== nodeId) return;
  const node = shellNodeList(task).find((item) => item.id === nodeId);
  if (!task || !node) return;
  if (!node.title.trim()) { shellCancelNodeDraft(); return; }
  node.title = node.title.trim();
  node.updatedAt = now();
  task.updatedAt = now();
  state.focusNodeTitleId = "";
  shellReviewOnly = false;
  const restoreFocus = document.activeElement?.matches("[data-shell-node-draft]");
  if (keepAdding && restoreFocus) addSiblingNode(taskId, nodeId);
  else if (restoreFocus) shellSelectFlowNode(nodeId);
  save();
  render();
  if (!keepAdding && restoreFocus) shellFocusFlowNode(nodeId);
}

function shellCancelNodeDraft({ renderView = true, restoreFocus = false, previousOnly = false } = {}) {
  const task = shellActiveTask();
  const nodeId = state.focusNodeTitleId;
  const nextId = restoreFocus ? shellAdjacentFlowNode(nodeId, new Set([nodeId]), { previousOnly }) : "";
  state.focusNodeTitleId = "";
  if (task && nodeId) {
    const { parent, siblings, index } = shellNodeSiblings(task, nodeId);
    if (index >= 0) { siblings.splice(index, 1); reorder(siblings); }
    if (!renderView) {
      const draft = document.querySelector("[data-shell-node-draft]")?.closest(".node-draft");
      const container = draft?.parentElement;
      draft?.remove();
      if (container?.matches(".flow-children") && !container.childElementCount) container.remove();
      if (parent && !parent.children.length) {
        const collapse = document.querySelector(`.collapse[data-node-id="${CSS.escape(parent.id)}"]`);
        if (collapse) collapse.outerHTML = '<span class="collapse empty" aria-hidden="true"></span>';
      }
      const nodes = shellNodeList(task);
      const count = document.querySelector(".pane-tabs .pane-count");
      if (count) count.textContent = `${shellCountDoneNodes(task)}/${nodes.length}`;
      const progress = document.querySelector(".flow-progress");
      if (progress) progress.textContent = `${shellCountDoneNodes(task)} / ${nodes.length} 已完成`;
      document.querySelector(".flow-outline")?.style.setProperty("--flow-depth", shellFlowDepth(task.nodes || []));
      // The cached markup still contains the removed draft. A new empty draft
      // can otherwise match it and reuse a workspace with no input remaining.
      retainedRegionMarkup.delete("workspace");
      save();
      return;
    }
  }
  if (restoreFocus) shellSelectFlowNode(nextId);
  render();
  if (restoreFocus) shellFocusFlowNode(nextId, { reveal: true });
}

function shellBindBriefDrafts() {
  document.querySelectorAll("[data-shell-draft]").forEach((field) => {
    field.addEventListener("input", () => {
      state.shellDrafts[field.dataset.shellDraft] = field.value;
    });
    field.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        shellFinishBriefDraft(field.dataset.shellDraft, false);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        shellFinishBriefDraft(field.dataset.shellDraft, true);
      }
    });
  });
}

function shellBindNodeRecordWindow() {
  const panel = document.querySelector(".node-record-window");
  if (!panel || !bindRenderElement(panel, "record-window-geometry")) return;
  let drag = null;
  panel.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const edge = event.target.closest("[data-record-window-resize]")?.dataset.recordWindowResize;
    if (!edge && (!event.target.closest("[data-record-window-handle]") || event.target.closest("button"))) return;
    drag = { id: event.pointerId, edge, rect: panel.getBoundingClientRect(), x: event.clientX, y: event.clientY };
    event.preventDefault();
    panel.setPointerCapture(event.pointerId);
  });
  panel.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (drag.edge) shellResizeRecordWindow(drag.rect, drag.edge, dx, dy);
    else shellLayoutRecordWindow({ x: drag.rect.left + dx, y: drag.rect.top + dy });
  });
  const finish = event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    if (panel.hasPointerCapture(event.pointerId)) panel.releasePointerCapture(event.pointerId);
  };
  panel.addEventListener("pointerup", finish);
  panel.addEventListener("pointercancel", finish);
  panel.addEventListener("lostpointercapture", () => { drag = null; });
  panel.querySelector('[data-record-window-resize="se"]').addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 40 : 10;
    shellResizeRecordWindow(panel.getBoundingClientRect(), "se",
      event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0,
      event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0);
  });
}

function shellBindTextareaHistory(editor, onInput, onBlur = () => {}) {
  // Chromium drops its document-wide native undo stack when a retained region
  // is detached. Keep a bounded edit journal on this reused record control.
  const history = { undo: [], redo: [], type: "", at: 0, after: null };
  const snapshot = () => ({ value: editor.value, start: editor.selectionStart,
    end: editor.selectionEnd, direction: editor.selectionDirection });
  const push = (list, value) => {
    list.push(value);
    let size = list.reduce((sum, item) => sum + item.value.length, 0);
    while (list.length > 1 && (list.length > 40 || size > 1000000)) size -= list.shift().value.length;
  };
  const restore = (redo) => {
    const source = redo ? history.redo : history.undo, target = redo ? history.undo : history.redo;
    const next = source.pop();
    if (!next) return;
    push(target, snapshot());
    editor.value = next.value;
    editor.setSelectionRange(next.start, next.end, next.direction);
    history.at = 0;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  };
  editor.addEventListener("beforeinput", (event) => {
    if (["historyUndo", "historyRedo"].includes(event.inputType)) {
      event.preventDefault(); restore(event.inputType === "historyRedo"); return;
    }
    const before = snapshot(), stamp = Date.now();
    const continuous = ["insertText", "insertCompositionText", "deleteContentBackward"].includes(event.inputType)
      && history.type === event.inputType && stamp - history.at < 750
      && history.after?.start === before.start && history.after?.end === before.end;
    if (!continuous) push(history.undo, before);
    history.redo.length = 0; history.type = event.inputType; history.at = stamp;
  });
  editor.addEventListener("input", () => {
    onInput();
    history.after = snapshot();
  });
  editor.addEventListener("blur", () => {
    history.at = 0;
    history.after = null;
    onBlur();
  });
  editor.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && !(event.ctrlKey && key === "y")) return;
    event.preventDefault();
    restore(key === "y" || event.shiftKey);
  });
}

function shellBindNodeRecord() {
  shellBindNodeRecordWindow();
  const editor = document.querySelector("[data-shell-node-record]");
  if (!editor || !bindRenderElement(editor, "shell-node-record")) return;
  const task = shellActiveTask(), node = task && findNode(task.nodes, editor.dataset.shellNodeRecord);
  let original = editor.value;
  // Retained controls keep Undo across redraws. A new focus session starts
  // from its current text; redraw focusout must not replace this baseline.
  editor.addEventListener('focus',()=>{if(!editor.recordEditing){original=editor.value;editor.recordEditing=true;}});
  editor.recordEditing = document.activeElement === editor;
  shellBindTextareaHistory(editor, () => {
    const task = shellActiveTask();
    const node = shellNodeList(task).find(item => item.id === editor.dataset.shellNodeRecord);
    if (!node) return;
    updateNodeNoteDraft(task.id, node.id, editor.value);
    shellSyncNodeRecordMeta(editor, now());
  }, () => {
    flushNodeNoteDrafts?.({ persist: true });
    // render() restores the same retained control synchronously. Only a real
    // focus departure ends the edit session, not its temporary detachment.
    Promise.resolve().then(()=>{if(document.activeElement!==editor)editor.recordEditing=false;});
  });
  editor.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229)return;
    if(event.key!=='Escape'&&(event.key!=='Enter'||event.shiftKey||event.altKey))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(event.key==='Escape') {
      if(editor.dataset.committing)return;
      // Replace the debounced draft as well as already autosaved text.
      if(!task||findNode(task.nodes,editor.dataset.shellNodeRecord)!==node)return;
      editor.value=original;
      updateNodeNoteDraft(task.id,node.id,original);
    }
    void shellPersistInput(editor,()=>flushNodeNoteDrafts({persist:true}),()=>{
      editor.recordEditing=false;exitNodeDetail({restoreFocus:true});render();
    });
  });
}

const SHELL_OVERLAY_TRIGGERS = [
  "[data-flow-nav-id]", "[data-flow-nav-overflow]", "[data-action='open-flow-options']",
  "[data-action='open-combined-filter']", "[data-action='open-update-panel']",
  "[data-action='open-flow-locator']", "[data-action='open-node-status']",
  "[data-action='open-node-operations']", "[data-action='open-node-path']",
  "[data-action='open-node-delete']", "[data-action='edit-task-title']",
  "[data-action='edit-node-title']", "[data-action='open-task-menu']",
  "[data-action='toggle-task-group-select']",
  "[data-action='open-review-range']", "[data-action='calendar-reschedule-menu']",
  ".status-trigger", ".node-status",
].join(",");

function shellOverlayIsOpen() {
  return Boolean(shellOverlay()?.firstElementChild);
}

/** Escape and outside-click dismiss, mirroring loop-popup-dismiss.js. */
function shellBindOverlayDismissal() {
  if (typeof document.addEventListener !== "function") return;
  if (window.__loopShellDismissBound) return;
  window.__loopShellDismissBound = true;
  window.addEventListener("resize", () => {
    shellLayoutTaskMenu();
    document.querySelectorAll("#overlay .surface-popover, #overlay .priority-popover, #overlay .status-menu")
      .forEach((surface) => {
        if (surface.matches?.(".prop-pop")) shellLayoutDockPanel(surface);
        else if (surface.matches?.(".upd-surface")) shellPositionUpdatePanel(surface);
        else shellClampFloatingSurface(surface);
      });
  });
  document.addEventListener("click", event => {
    if (shellOverlayIsOpen()) return;
    shellOverlayOrigin = shellFocusReference(event.target?.closest?.("button, a[href], summary, [role='button']"));
  }, true);
  // Chromium also matches :focus-visible on text fields focused by a click or autofocus.
  let tabNavigation = false;
  window.addEventListener("keydown", event => { tabNavigation = event.key === "Tab"; }, true);
  window.addEventListener("keyup", event => {
    if (event.key === "Tab") tabNavigation = false;
  }, true);
  document.addEventListener("pointerdown", () => {
    tabNavigation = false;
    document.activeElement?.removeAttribute("data-title-keyboard-focus");
  }, true);
  document.addEventListener("focusin", event => {
    if (event.target.matches(".lt-float-title, input#create-title")) {
      event.target.toggleAttribute("data-title-keyboard-focus", tabNavigation);
    }
    if (!shellOverlay()?.contains(event.target) || shellOverlayOrigin || shellOverlay()?.contains(event.relatedTarget)) return;
    shellOverlayOrigin = shellFocusReference(event.relatedTarget);
  }, true);
  let consumeOutsideClick = false;
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229 || desktopReminderGuardOpen()) return;
    if (state.taskMenuOpen && !shellOverlayIsOpen()) {
      const menu = document.querySelector("[data-task-menu]");
      if (event.key === "Tab") {
        shellCloseTaskMenu({ restoreFocus: true });
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && menu?.contains(event.target)) {
        const items = [...menu.querySelectorAll('button:not(:disabled)')];
        const index = items.indexOf(document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        items[next]?.focus({ preventScroll: true });
        return;
      }
    }
    if (event.key === "Tab" && shellOverlayIsOpen()) {
      const dialog = shellOverlay().querySelector('[role="dialog"][aria-modal="true"]');
      if (dialog) {
        if (dialog.matches?.(".command-palette") && dialog.contains(event.target)) return;
        const items = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
          .filter(element => element.getClientRects().length && !element.closest('[inert], [hidden]'));
        const target = event.shiftKey ? items.at(-1) : items[0];
        if (!items.length || !dialog.contains(document.activeElement) || document.activeElement === (event.shiftKey ? items[0] : items.at(-1))) {
          event.preventDefault();
          (target || dialog.querySelector('[tabindex="-1"]') || dialog).focus({ preventScroll: true });
        }
        event.stopImmediatePropagation();
      }
      return;
    }
    if (event.key !== "Escape") return;
    const notionPopover = document.querySelector("#notion-popover:popover-open");
    if (notionPopover) {
      event.preventDefault();
      event.stopImmediatePropagation();
      notionPopover.hidePopover();
      document.querySelector("#notion-side")?.focus({ preventScroll: true });
      return;
    }
    if (!shellOverlayIsOpen()) {
      if (!state.taskMenuOpen) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      shellCloseTaskMenu({ restoreFocus: true });
      return;
    }
    event.preventDefault();
    // The overlay owns this Escape: stopImmediatePropagation keeps the
    // multi-select shortcuts from also reacting to the same key press.
    event.stopImmediatePropagation();
    if (shellOverlayDismissBlocked()) return;
    shellCloseOverlay();
    if (state.taskMenuOpen) shellCloseTaskMenu();
    if (state.contextMenu) closeContextMenu();
  }, true);
  document.addEventListener("pointerdown", (event) => {
    consumeOutsideClick = false;
    if (desktopReminderGuardOpen()) return;
    // This menu lives in the shell, outside #overlay. Remove only its
    // DOM so the clicked input/control can keep focus and handle this pointer.
    if (state.taskMenuOpen && !event.target.closest?.('[data-task-menu], [data-action="open-task-menu"]')) {
      shellCloseTaskMenu();
    }
    if (!shellOverlayIsOpen()) return;
    const overlay = shellOverlay();
    const surface = overlay.querySelector(".dialog") || overlay.firstElementChild;
    if (surface?.contains(event.target)) return;
    // Contextual branches share this overlay but are positioned as siblings
    // to avoid clipping. Clicking a branch is still an inside interaction.
    if (event.target.closest?.("#overlay .wb-submenu")) return;
    if (surface?.hasAttribute("data-light-dismiss")) {
      if (!event.target.closest?.(surface.dataset.returnFocus)) shellCloseOverlay({ restoreFocus: false });
      return;
    }
    if (event.target.closest(SHELL_OVERLAY_TRIGGERS)) return;
    consumeOutsideClick = event.button === 0;
    if (shellOverlayDismissBlocked()) { event.preventDefault(); return; }
    if (surface?.matches?.(".command-palette, .journey17-ready")) {
      event.preventDefault();
      shellCloseOverlay();
      return;
    }
    shellCloseOverlay();
    if (state.taskMenuOpen) shellCloseTaskMenu();
    if (state.contextMenu) closeContextMenu();
  }, true);
  document.addEventListener("click", (event) => {
    // The closing pointer click must not activate a control exposed underneath.
    if (!consumeOutsideClick || event.detail === 0) return;
    consumeOutsideClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

/**
 * Drag the task-list column edge (approved new structure).
 * The preferred width is stored unscaled. Convert pointer movement from the
 * current responsive width before saving the existing sidebarWidth preference.
 */
function shellBindListResizer() {
  const handle = document.querySelector("[data-action='resize-list-column']");
  if (!handle || handle.dataset.bound === "1") return;
  handle.dataset.bound = "1";
  const pane = handle.closest(".task-list-pane");
  const setWidth = (next) => {
    state.sidebarWidth = next;
    handle.closest(".app")?.style.setProperty("--list-preferred-width", `${next}px`);
    handle.setAttribute("aria-valuenow", String(next));
  };
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = normalizeSidebarWidth(state.sidebarWidth);
    const scale = pane.getBoundingClientRect().width / startWidth || 1;
    handle.setPointerCapture?.(event.pointerId);
    const onMove = (move) => setWidth(normalizeSidebarWidth(startWidth + (move.clientX - startX) / scale));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      save();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    setWidth(normalizeSidebarWidth(state.sidebarWidth + (event.key === "ArrowRight" ? 16 : -16)));
    save();
  });
}

function shellBindFlowColumns() {
  const handle=document.querySelector('[data-flow-column-resizer]');if(!handle||!bindRenderElement(handle,'flow-column-resizer'))return;
  const outline=handle.closest('.flow-outline');
  const setWidth=width=>{
    const columns=getComputedStyle(outline.querySelector('.flow-column-head')).gridTemplateColumns.split(' ').map(parseFloat),total=columns[0]+columns[1];
    const minimum = 260 + Math.min(8, Number.parseFloat(getComputedStyle(outline).getPropertyValue('--flow-depth')) || 0) * 16;
    const ratio=Math.max(190/690,Math.min(510/690,Math.max(minimum,Math.min(total-240,width))/total));
    state.flowWidths={title:Math.round(ratio*690),note:690-Math.round(ratio*690)};
    outline.style.setProperty('--flow-title-track',state.flowWidths.title+'fr');outline.style.setProperty('--flow-note-track',state.flowWidths.note+'fr');
    handle.setAttribute('aria-valuenow',String(Math.round(ratio*100)));shellSyncConclusionLayout();
  };
  const current=()=>outline.querySelector('.flow-column-head > span').getBoundingClientRect().width;
  handle.setAttribute('aria-valuenow',String(Math.round(state.flowWidths.title/(state.flowWidths.title+state.flowWidths.note)*100)));
  handle.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;event.preventDefault();event.stopPropagation();
    const start={x:event.clientX,width:current(),widths:{...state.flowWidths}},controller=new AbortController(),signal=controller.signal;
    handle.setPointerCapture(event.pointerId);outline.classList.add('resizing-columns');
    const finish=cancel=>{
      controller.abort();outline.classList.remove('resizing-columns');
      if(cancel){state.flowWidths=start.widths;outline.style.setProperty('--flow-title-track',state.flowWidths.title+'fr');outline.style.setProperty('--flow-note-track',state.flowWidths.note+'fr');handle.setAttribute('aria-valuenow',String(Math.round(state.flowWidths.title/(state.flowWidths.title+state.flowWidths.note)*100)));shellSyncConclusionLayout();}
      else save();
      if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId);
    };
    // A retained workspace briefly leaves the DOM during a background render.
    // Listen on window so that reparenting cannot discard an in-flight drag.
    window.addEventListener('pointermove',e=>setWidth(start.width+e.clientX-start.x),{signal});
    window.addEventListener('pointerup',()=>finish(false),{signal});window.addEventListener('pointercancel',()=>finish(true),{signal});
    window.addEventListener('blur',()=>finish(true),{signal});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(true);}},{signal,capture:true});
  });
  handle.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||event.isComposing)return;
    event.preventDefault();event.stopPropagation();setWidth(event.key==='Home'?0:event.key==='End'?outline.clientWidth:current()+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?40:10));save();
  });
}
function shellBindOverlay() {
  const dock = shellOverlay()?.querySelector(".prop-pop");
  if (dock) shellLayoutDockPanel(dock);
  const card = document.querySelector("[data-task-info]");
  if (card && bindRenderElement(card, "task-info-keys")) card.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || shellOverlayIsOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    shellSetTaskInfoCollapsed(card.dataset.taskInfo, true);
    card.querySelector('[data-action="toggle-task-info"]')?.focus({ preventScroll: true });
  });
  shellBindOverlayDelegation();
  shellBindOverlayDismissal();
  shellBindNodeDraft();
  shellBindNodeConclusions();
  shellBindBriefDrafts();
  shellBindNodeRecord();
  shellBindFlowColumns();
  shellBindFlowNavigation();
}
