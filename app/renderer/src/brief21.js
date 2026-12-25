// ------------------------------------------------------------
// Phase21 · 任务简报直接输入
//
// Ported from the frozen Demo's loop-brief-phase21.js. The Demo keeps edits in
// the page session only; the product writes them into the real task model and
// persists through the existing debounced save(), and turns one changed editing
// session into one history entry (task.history = [[time, text], ...]).
//
// The layer is gated by `body[data-brief21-enabled]`, which index.html sets, so
// the frozen brief21.css applies. Phase20's brief card/toggle steps aside for it.
// ------------------------------------------------------------

const BRIEF21_EXPANDED = new Map();   // taskId -> the user's flow preference
let brief21OtherPane = null;
const BRIEF21_SESSIONS = new Map();   // "taskId:field" -> the value the session started from
let brief21Rendering = false;
const brief21Cursors = new WeakMap();

/** The one history entry a changed editing session leaves behind. */
const BRIEF21_HISTORY_LIMIT = 60;

function brief21TaskFor(key) {
  return state.tasks.find((task) => task.id === key.split(":")[0]);
}

function brief21FieldMeta(field) {
  return shellBriefFields({ id: "" }).find((entry) => entry.field === field);
}

function brief21IsBriefKey(key) {
  const task = brief21TaskFor(key);
  if (!task) return false;
  const field = key.split(":")[1];
  return shellBriefFields(task).some((entry) => entry.field === field);
}

function brief21Resize(el) {
  const top = el.scrollTop;
  el.style.height = "0px";
  const needed = Math.ceil(el.scrollHeight);
  el.style.height = `${Math.max(22, Math.min(160, needed))}px`;
  el.style.overflowY = needed > 160 ? "auto" : "hidden";
  el.scrollTop = top;
}

function brief21ResizeAll() {
  document.querySelectorAll(".brief21-input").forEach(brief21Resize);
}

function brief21Open(taskId) {
  if (state.taskPane === "flow") {
    if (!BRIEF21_EXPANDED.has(taskId)) {
      const task = state.tasks.find(item => item.id === taskId);
      if (task) BRIEF21_EXPANDED.set(taskId, brief21HasContent(task));
    }
    return BRIEF21_EXPANDED.get(taskId) ?? true;
  }
  return brief21OtherPane?.taskId === taskId && brief21OtherPane?.pane === state.taskPane && brief21OtherPane.open;
}

function brief21SetOpen(taskId, open) {
  if (state.taskPane === "flow") BRIEF21_EXPANDED.set(taskId, open);
  else brief21OtherPane = { taskId, pane: state.taskPane, open };
}

function brief21HasContent(task, filled = shellBriefFields(task).some(({ value }) => value.trim())) {
  return Boolean(filled || task.status === "done"
    || task.nodes?.some(node => node.id !== state.focusNodeTitleId)
    || knowledgeDocument.taskNoteIds(task, state.knowledgeDocuments).length);
}

function brief21FoldedPreview(task) {
  const field = ["conclusion", "description", "hypothesis"].find(key => String(task[key] || "").trim());
  if (!field) {
    return task.status === "done"
      ? '<button class="brief-missing-conclusion" type="button" data-brief-preview-field="conclusion">未填结论 · 补写</button>'
      : "";
  }
  const line = String(task[field]).trim().split(/\r?\n/)[0];
  return `<button class="brief-preview" type="button" data-brief-preview-field="${field}" title="展开任务简报">${field === "conclusion" ? "<b>结论</b>" : ""}${esc(line)}</button>`;
}

renderShellBrief = function brief21Brief(task, { dock = false, emptyMaterials = false } = {}) {
  const fields = shellBriefFields(task);
  const rows = fields.map(({ field, label, placeholder, value }) => `
    <div class="brief-row" data-brief-field="${field}" data-brief-filled="${value.trim() ? "1" : "0"}">
      <label for="brief21-${escAttr(task.id)}-${field}">${label}</label>
      <div class="brief-content"><textarea id="brief21-${escAttr(task.id)}-${field}" class="brief21-input" rows="1" wrap="soft"
        data-edit="brief" data-k="${{ description: "bg", hypothesis: "judge", conclusion: "concl" }[field]}"
        data-brief21-key="${escAttr(`${task.id}:${field}`)}" data-edit-key="${escAttr(`${task.id}:${field}`)}"
        aria-label="${label}" placeholder="${placeholder}">
${esc(value)}</textarea></div>
    </div>`).join("");
  if (!dock) return `<section class="brief" aria-label="任务简报">${rows}</section>`;
  const open = brief21Open(task.id);
  const filled = fields.filter(({ value }) => value.trim()).length;
  const hasContent = brief21HasContent(task, filled);
  const rowsId = `brief21-task-${escAttr(task.id)}`;
  return `<section class="brief brief21-docked ${open ? "" : "is-folded"}" aria-label="任务简报">
    <div class="brief-h">
      <button id="brief21-flow-toggle" class="brief21-toggle" type="button" data-brief21-toggle aria-expanded="${Boolean(open)}" aria-controls="${rowsId}">${shellIcon("down")}<span>任务简报</span></button>
      ${open || hasContent ? `<span class="brief21-meter" title="背景、进展、结论的填写情况">${filled}/3</span>` : ""}
      ${open ? "" : brief21FoldedPreview(task)}
      ${renderTaskPropertyDock(task, emptyMaterials)}
    </div>
    <div class="brief-rows" id="${rowsId}" ${open ? "" : "hidden"}>${rows}</div>
  </section>`;
};

/** Write the field into the real task (the product's own field semantics). */
function brief21Retain(el) {
  const key = el.dataset.brief21Key;
  const task = brief21TaskFor(key);
  if (!task) return;
  const field = key.split(":")[1];
  if (!BRIEF21_SESSIONS.has(key)) BRIEF21_SESSIONS.set(key, String(task[field] || ""));
  if (String(task[field] || "") !== el.value) {
    task[field] = el.value;
    if (field === "hypothesis") task.hypothesisUpdatedAt = now();
    task.updatedAt = now();
    if (field === "conclusion" && el.value.trim()) clearConclusionNotice?.(task.id);
    save();                     // debounced real persistence
  }
  el.closest?.(".brief-row")?.setAttribute?.("data-brief-filled", el.value.trim() ? "1" : "0");
  delete state.shellDrafts[key]; // the explicit-save draft path no longer owns this field
  brief21Resize(el);
  const meter = el.closest(".brief21-docked")?.querySelector(".brief21-meter");
  if (meter) meter.textContent = `${shellBriefFields(task).filter(({ value }) => value.trim()).length}/3`;
}

/** Close the session: one history entry when the value actually changed. */
function brief21Flush(key) {
  if (!BRIEF21_SESSIONS.has(key)) return;
  const before = BRIEF21_SESSIONS.get(key);
  BRIEF21_SESSIONS.delete(key);
  const task = brief21TaskFor(key);
  if (!task) return;
  const field = key.split(":")[1];
  if (before === String(task[field] || "")) return;
  const label = brief21FieldMeta(field)?.label || field;
  task.history = Array.isArray(task.history) ? task.history : [];
  task.history.unshift(["刚刚", `更新任务${label}`]);
  if (task.history.length > BRIEF21_HISTORY_LIMIT) task.history.length = BRIEF21_HISTORY_LIMIT;
  save();
}

function brief21ReminderDraft() {
  const editor = document.activeElement;
  if (!editor?.matches(".brief21-input")) return null;
  const key = editor.dataset.brief21Key;
  const before = BRIEF21_SESSIONS.get(key);
  if (before === undefined || before === editor.value) return null;
  return {
    label: "任务简报",
    save: () => { brief21Retain(editor); brief21Flush(key); },
    discard: () => {
      editor.value = before;
      brief21Retain(editor);
      BRIEF21_SESSIONS.delete(key);
    },
  };
}

/**
 * The flow pane's 任务简报 switch: one control for all three fields, whose state
 * is remembered per task for this session. A narrow node drawer shows the
 * read-only line instead, and reading mode hides both (frozen sheet).
 */
function brief21SetupFlowBrief() {
  const brief = document.querySelector(".workspace > .brief, .task-work-main > .brief");
  document.querySelector(".scale20-brief-toggle")?.remove();
  const live = document.querySelector(".brief21-docked");
  if (live) {
    const task = shellActiveTask();
    const open = brief21Open(task.id);
    live.classList.toggle("is-folded", !open);
    live.querySelector(".brief-rows").hidden = !open;
    live.querySelector(".brief21-toggle").setAttribute("aria-expanded", String(Boolean(open)));
    const preview = live.querySelector('[data-brief-preview-field]');
    const markup = open ? "" : brief21FoldedPreview(task);
    if (live.briefPreviewMarkup !== markup) {
      preview?.remove();
      if (markup) live.querySelector(".pdock").insertAdjacentHTML("beforebegin", markup);
      live.briefPreviewMarkup = markup;
    }
    live.closest(".task-work-main")?.querySelector(".tabs-bar")?.classList.toggle("compact-top", !open);
    return;
  }
  if (!brief) {
    document.querySelector(".brief21-toggle")?.remove();
    return;
  }
  const drawer = Boolean(document.querySelector(".inspector.flow-drawer"));
  const hasContent = shellBriefFields(shellActiveTask() || {}).some(({ value }) => value.trim());
  const expanded = !drawer && (BRIEF21_EXPANDED.get(state.activeTaskId) ?? hasContent);
  brief.id = `brief21-task-${state.activeTaskId}`;
  brief.hidden = !expanded;
  let toggle = document.querySelector(".brief21-toggle");
  if (toggle && ((drawer && toggle.tagName !== "SPAN") || (!drawer && toggle.tagName !== "BUTTON"))) {
    toggle.remove();
    toggle = null;
  }
  if (!toggle) {
    toggle = document.createElement(drawer ? "span" : "button");
    toggle.className = "brief21-toggle";
    brief.before(toggle);
  }
  if (drawer) {
    toggle.textContent = "任务简报已收起";
    return;
  }
  toggle.id = "brief21-flow-toggle";
  toggle.type = "button";
  toggle.dataset.brief21Toggle = "";
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.setAttribute("aria-controls", brief.id);
  toggle.title = expanded ? "收起背景、进展、结论" : "展开背景、进展、结论";
  const active = shellActiveTask() || {};
  const filledCount = shellBriefFields(active).filter(({ value }) => value.trim()).length;
  const meter = `<span class="brief21-meter" aria-hidden="true">${filledCount}/3</span>`;
  const digestSource = !expanded
    ? String(active.conclusion || active.hypothesis || active.description || "").trim().replace(/\s+/g, " ")
    : "";
  const digest = digestSource ? `<span class="brief21-digest" aria-hidden="true">${esc(digestSource)}</span>` : "";
  toggle.innerHTML = `${shellIcon(expanded ? "down" : "chevron")}<span class="brief21-toggle-label">任务简报</span>${meter}${digest}`;
}

/** 补充结论／查看结果: expand the brief, then put the caret in the field. */
function brief21BeginEdit(key) {
  if (!brief21IsBriefKey(key)) return false;
  let el = document.querySelector(`[data-brief21-key="${CSS.escape(key)}"]`);
  if (!el || el.closest(".brief[hidden], .brief-rows[hidden]")) {
    brief21SetOpen(key.split(":")[0], true);
    state.noteSummaryOpen = true;
    state.scale20SummaryOpen = true;
    render();
    el = document.querySelector(`[data-brief21-key="${CSS.escape(key)}"]`);
  }
  el?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: "nearest" });
  return true;
}

async function brief21Commit(input, finishFocus = false) {
  const key = input.dataset.brief21Key;
  const value = input.value;
  const blur = () => {
    if (finishFocus && document.activeElement === input) input.blur();
  };
  if (input.brief21Write) {
    if (!finishFocus) return;
    const submitted = input.brief21SubmittedValue;
    if (!(await input.brief21Write) || !input.isConnected || input.value !== value) return;
    if (submitted === value) blur();
    else await brief21Commit(input, true);
    return;
  }
  input.brief21SubmittedValue = value;
  input.brief21Write = shellPersistInput(input, () => brief21Retain(input), () => {
    brief21Flush(key);
    blur();
  }, { allowDetached: true });
  try {
    await input.brief21Write;
  } finally {
    input.brief21Write = null;
  }
}

function brief21RememberCursor(input) {
  const key = input.dataset.brief21Key;
  const task = brief21TaskFor(key);
  if (!task) return;
  let fields = brief21Cursors.get(task);
  if (!fields) brief21Cursors.set(task, fields = new Map());
  fields.set(key, { value: input.value, start: input.selectionStart, end: input.selectionEnd,
    direction: input.selectionDirection, top: input.scrollTop,
    briefTop: input.closest(".brief-rows, .brief")?.scrollTop ?? 0 });
}

function brief21RestoreCursors() {
  for (const input of document.querySelectorAll(".brief21-input")) {
    const key = input.dataset.brief21Key;
    const cursor = brief21Cursors.get(brief21TaskFor(key))?.get(key);
    if (!cursor || input.value !== cursor.value) continue;
    input.setSelectionRange(cursor.start, cursor.end, cursor.direction);
    input.scrollTop = cursor.top;
    const brief = input.closest(".brief-rows, .brief");
    if (brief && cursor.briefTop) brief.scrollTop = cursor.briefTop;
  }
}

const brief21PriorRender = render;
render = function brief21Render() {
  if (brief21OtherPane && (brief21OtherPane.pane !== state.taskPane || brief21OtherPane.taskId !== state.activeTaskId)) brief21OtherPane = null;
  // A re-render must not disturb the caret while someone is typing.
  const active = document.activeElement;
  const editing = Boolean(active?.matches?.(".brief21-input"));
  const activeKey = editing ? active.dataset.brief21Key : "";
  if (editing) {
    brief21RememberCursor(active);
    brief21Retain(active);
  }
  const continuing = activeKey.split(":")[0] === state.activeTaskId && brief21Open(state.activeTaskId)
    && !state.settingsOpen && !state.calendarOpen && !state.reviewOpen;
  if (editing && !continuing && !desktopReminderGuardOpen() && !active.composingFlowText) {
    void brief21Commit(active);
  }
  brief21Rendering = true;
  try { brief21PriorRender(); } finally { brief21Rendering = false; }
  brief21SetupFlowBrief();
  brief21ResizeAll();
  if (typeof shellFitTaskInfoToFlow === "function") shellFitTaskInfoToFlow();
  if (activeKey && state.activeTaskId === activeKey.split(":")[0]) {
    const input = document.querySelector(`[data-brief21-key="${CSS.escape(activeKey)}"]`);
    if (input?.getClientRects().length) input.focus({ preventScroll: true });
  }
  brief21RestoreCursors();
};

window.addEventListener("focusin", (event) => {
  const el = event.target;
  if (!el.matches?.(".brief21-input")) return;
  const key = el.dataset.brief21Key;
  if (bindRenderElement(el, "brief-composition")) shellBindFlowComposition(el);
  if (!BRIEF21_SESSIONS.has(key)) BRIEF21_SESSIONS.set(key, String(brief21TaskFor(key)?.[key.split(":")[1]] || ""));
});

// The explicit-save draft listeners belong to the old editors, so this input
// keeps them out of its way.
window.addEventListener("input", (event) => {
  const el = event.target;
  if (!el.matches?.(".brief21-input")) return;
  brief21Retain(el);
  event.stopImmediatePropagation();
}, true);

window.addEventListener("focusout", (event) => {
  const el = event.target;
  if (!el.matches?.(".brief21-input")) return;
  if (brief21Rendering || el.composingFlowText || desktopReminderGuardOpen()) return;
  brief21RememberCursor(el);
  const key = el.dataset.brief21Key;
  brief21Retain(el);
  if (BRIEF21_SESSIONS.has(key) && BRIEF21_SESSIONS.get(key) !== el.value) {
    void brief21Commit(el);
  } else brief21Flush(key);
});

window.addEventListener("keydown", (event) => {
  const el = event.target;
  if (!el.matches?.(".brief21-input")) return;
  if (el.composingFlowText || event.isComposing || event.keyCode === 229) {
    event.stopImmediatePropagation();   // never let a commit shortcut cut composition
    return;
  }
  if (event.key === "Tab") {
    const inputs = [...el.closest(".brief").querySelectorAll(".brief21-input")];
    const next = inputs[inputs.indexOf(el) + (event.shiftKey ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    next.focus();
    return;
  }
  if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Enter") {
      // The explicit finish shortcut must wait for the same real save result
      // as node title/conclusion/record editing. Autosave stays active while
      // waiting; newer input must keep its editing session open.
      void brief21Commit(el, true);
      return;
    }
    if (el.dataset.committing) return;
    const key = el.dataset.brief21Key;
    if (BRIEF21_SESSIONS.has(key)) el.value = BRIEF21_SESSIONS.get(key);
    void shellPersistInput(el, () => brief21Retain(el), () => {
      BRIEF21_SESSIONS.delete(key);
      el.blur();
    });
  }
}, true);

window.addEventListener("click", (event) => {
  const toggle = event.target.closest?.('button[data-brief21-toggle], button[data-brief-preview-field]');
  if (!toggle) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const previewField = toggle.dataset.briefPreviewField;
  brief21SetOpen(state.activeTaskId, Boolean(previewField) || toggle.getAttribute("aria-expanded") !== "true");
  // Folding only changes geometry. Keep the live brief and processing tree,
  // including native textarea undo and any open node record, in place.
  brief21SetupFlowBrief();
  brief21ResizeAll();
  if (typeof shellFitTaskInfoToFlow === "function") shellFitTaskInfoToFlow();
  if (previewField) brief21BeginEdit(`${state.activeTaskId}:${previewField}`);
  else document.querySelector("#brief21-flow-toggle")?.focus({ preventScroll: true });
}, true);

window.addEventListener("resize", () => {
  brief21SetupFlowBrief();
  brief21ResizeAll();
  if (typeof shellFitTaskInfoToFlow === "function") shellFitTaskInfoToFlow();
});

document.fonts?.ready.then(brief21ResizeAll);
