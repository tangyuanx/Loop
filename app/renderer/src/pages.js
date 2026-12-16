// ============================================================
// Loop -- full-width pages (calendar, review)
//
// Presentation ported from the frozen Demo's renderCalendar / renderReview /
// pageHeading (loop-plane-phase1.html). The data, filtering and navigation all
// come from the project:
//   state.calendarMonth         "YYYY-MM-01"      (Demo: "YYYY-MM")
//   state.calendarSelectedDate  "YYYY-MM-DD"      (Demo: state.calendarDate)
//   state.reviewPreset / reviewDateField / reviewStartDate / reviewEndDate
// ============================================================

const SHELL_REVIEW_PRESETS = [["week", "本周"], ["month", "本月"], ["quarter", "近 90 天"], ["custom", "自定义…"]];

function shellPageHeading(title, description, actions = "") {
  return `<header class="page-heading"><div><h1>${esc(title)}</h1>${description ? `<p>${esc(description)}</p>` : ""}</div>${actions ? `<div class="heading-actions">${actions}</div>` : ""}</header>`;
}

// ------------------------------------------------------------
// Calendar
// ------------------------------------------------------------

function shellCalendarMonth() {
  const parsed = parseDateInput(`${String(state.calendarMonth || "").slice(0, 7)}-01`);
  return parsed || loopNow();
}

function shellCalendarOccurrences(date, now = loopNow()) {
  const key = localDateKey(date);
  if (key < localDateKey(now)) return [];
  const evening = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59);
  return state.tasks.filter(task => !shellTaskIsNote(task) && localDateKey(task.deadlineAt) !== key
    && isRecurringTaskDue(task, evening));
}

const SHELL_CALENDAR_WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function shellCalendarShortDate(date) {
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function shellCalendarNewButton(date, className = "cal-cell-add") {
  return `<button class="icon-button ${className}" type="button" data-action="calendar-new-task" data-date="${date}" aria-haspopup="dialog" aria-label="在 ${date} 新建任务" title="在 ${date} 新建任务">${shellIcon("plus")}</button>`;
}

function shellCalendarTaskAttrs(task) {
  return `data-action="open-calendar-task" data-task-id="${escAttr(task.id)}"`;
}

function shellCalendarDragAttrs(task, draggable = true) {
  return `draggable="${draggable}" data-cal-task="${escAttr(task.id)}"`;
}

function shellCalendarCompleteButton(task, source = "agenda") {
  const done = task.status === "done";
  return `<button class="tcheck ${done ? "is-done" : ""}" type="button" data-action="calendar-complete-task" data-task-id="${escAttr(task.id)}" aria-label="${done ? "恢复任务" : "完成任务"}：${escAttr(task.title)}" aria-pressed="${done}" ${taskCompletionAttributes(task, source)}>${shellIcon("check")}</button>`;
}

function shellCalendarEntry(task, occurrence, week, now) {
  const tone = occurrence ? "is-open" : task.status === "done" ? "is-done" : Date.parse(task.deadlineAt) < +now ? "is-overdue" : "is-open";
  const repeat = normalizeTaskRecurrence(task.recurrence).frequency !== "none";
  const attrs = `${shellCalendarTaskAttrs(task)} ${shellCalendarDragAttrs(task, !occurrence)}`;
  const icon = repeat ? shellIcon("repeat") : "";
  if (!week) return `<button class="cal-ev ${tone}" type="button" ${attrs} title="${escAttr(task.title)}"><span>${esc(task.title)}</span>${icon}</button>`;
  const pending = shellNodeList(task).filter(node => node.status === "review").length;
  return `<div class="cal-wcard ${tone}" role="button" tabindex="0" ${attrs}>
    <div class="cal-wcard-top">${occurrence ? icon : shellCalendarCompleteButton(task, "calendar-week")}<span>${esc(task.title)}</span></div>
    <div class="cal-wcard-meta"><span class="cal-wcard-group">${esc(shellGroupTitle(task.groupId))}</span>
      ${tone === "is-overdue" ? '<span class="cal-overdue">逾期</span>' : ""}${pending ? `<span class="cal-pending">${pending} 待确认</span>` : ""}${occurrence ? "" : icon}</div>
  </div>`;
}

function shellCalendarAgendaItem(task, occurrence, now) {
  const id = escAttr(task.id);
  const done = task.status === "done";
  const overdue = !occurrence && todayDeadlineSection(task, localDateKey(now)) === "overdue";
  const canReschedule = !done && !occurrence && normalizeTaskRecurrence(task.recurrence).frequency === "none";
  return `<div class="agenda-item ${done ? "is-done" : ""}" role="button" tabindex="0" ${shellCalendarTaskAttrs(task)}>
    ${occurrence ? "" : shellCalendarCompleteButton(task)}
    <time>${esc(occurrence ? normalizeTaskRecurrence(task.recurrence).time : shellTimeLabel(task.deadlineAt))}</time>
    <span class="agenda-task-label">${esc(task.title)}<small>${esc(done && task.conclusion ? task.conclusion : shellGroupTitle(task.groupId))}${overdue ? ' · <span class="cal-overdue">逾期</span>' : ""}</small></span>
    ${canReschedule ? `<div class="agenda-acts">
      ${overdue ? `<button class="agenda-pill" type="button" data-action="calendar-defer-task" data-task-id="${id}">顺延</button>` : ""}
      <button class="agenda-pill" type="button" data-action="calendar-reschedule-menu" data-task-id="${id}" aria-haspopup="dialog" aria-expanded="false">改期</button></div>` : ""}
  </div>`;
}

function renderShellCalendarUnscheduled(selectedKey) {
  const tasks = state.tasks.filter(task => !shellTaskIsNote(task) && task.status !== "done" && !task.deadlineAt);
  return `<details class="cal-unscheduled" ${state.calendarUnscheduledOpen ? "open" : ""}>
    <summary><span>待排期</span><small>${tasks.length}</small></summary>
    ${tasks.length ? tasks.map(task => `<div class="cal-unsched-row" role="button" tabindex="0" ${shellCalendarTaskAttrs(task)} ${shellCalendarDragAttrs(task)}>
      ${shellTaskRowSignals(task)}<span class="cal-unsched-title">${esc(task.title)}</span>
      <button class="sched-btn" type="button" data-action="calendar-schedule-task" data-task-id="${escAttr(task.id)}" data-date="${selectedKey}">排到这天</button>
    </div>`).join("") : '<p class="agenda-empty">没有待排期的任务</p>'}
  </details>`;
}

function renderShellCalendar() {
  ensureCalendarState();
  const month = shellCalendarMonth();
  const todayKey = loopTodayKey();
  const selectedKey = state.calendarSelectedDate;
  const selected = parseDateInput(selectedKey) || loopNow();
  const week = state.calendarView === "week";
  const anchor = week ? selected : new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - (anchor.getDay() + 6) % 7);
  const weeks = week ? 1 : 6;
  const agenda = calendarTasksForDate(selectedKey);
  const now = loopNow();
  const cycles = shellCalendarOccurrences(selected, now);
  const days = Array.from({ length: weeks * 7 }, (_, index) => {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    const key = localDateKey(date);
    const dueItems = calendarTasksForDate(key);
    const occurrences = shellCalendarOccurrences(date, now);
    const items = [...dueItems.map(task => ({ task, occurrence: false })), ...occurrences.map(task => ({ task, occurrence: true }))];
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const label = `${key} · ${dueItems.length} 项截止${occurrences.length ? ` · ${occurrences.length} 项循环` : ""}`;
    const classes = [week ? "cal-wcol" : "calendar-day", !week && date.getMonth() !== month.getMonth() && "outside",
      weekend && "weekend", key === todayKey && "today", key === selectedKey && "selected"].filter(Boolean).join(" ");
    return `<div class="${classes}" role="button" data-action="select-calendar-date" data-date="${key}" data-cal-drop="${key}"
      tabindex="${key === selectedKey ? "0" : "-1"}" aria-label="${label}" aria-pressed="${key === selectedKey}" ${key === todayKey ? 'aria-current="date"' : ""}>
      <div class="cal-cell-h">${week ? `<span>周${SHELL_CALENDAR_WEEKDAYS[index]}</span>` : ""}<span class="day-number">${date.getDate()}</span>${shellCalendarNewButton(key)}</div>
      <div class="${week ? "cal-wbody" : "cal-day-events"}">${(week ? items : items.slice(0, 3)).map(({ task, occurrence }) => shellCalendarEntry(task, occurrence, week, now)).join("")}
        ${!week && items.length > 3 ? `<span class="cal-ev-more">还有 ${items.length - 3} 项</span>` : ""}</div>
    </div>`;
  }).join("");

  const navigation = normalizeCurrentWorkNavigation();
  const phases = state.uiPreferences.workNavigationEnabled && navigation.config.workdays.includes(selected.getDay())
    ? workNavigationModel.phasesForDate(navigation, selected).filter(phase => phase.type !== "break") : [];
  const hourStart = 8, hourEnd = 21, rowHeight = 38;
  const from = hourStart * 60, to = hourEnd * 60;
  const minutes = now.getHours() * 60 + now.getMinutes();
  const timeTop = minute => (minute - from) / 60 * rowHeight;
  const shownPhases = phases.filter(phase => workNavigationModel.minutes(phase.end) > from && workNavigationModel.minutes(phase.start) < to);
  const weekEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return `<div class="month-controls calendar-header">
      <h2>${month.getFullYear()}年${month.getMonth() + 1}月${week ? ` <small>· ${shellCalendarShortDate(start)} – ${shellCalendarShortDate(weekEnd)}</small>` : ""}</h2>
      <button class="icon-button" type="button" data-action="shift-calendar-month" data-direction="-1" aria-label="上一${week ? "周" : "个月"}" style="transform:rotate(180deg)">${shellIcon("chevron")}</button>
      <button class="icon-button" type="button" data-action="shift-calendar-month" data-direction="1" aria-label="下一${week ? "周" : "个月"}">${shellIcon("chevron")}</button>
      <button class="button" type="button" data-action="calendar-today" title="回到今天">今天</button>
      <div class="segmented calendar-view-picker" aria-label="日历视图">${[["month", "月"], ["week", "周"]].map(([value, text]) => `<button class="${value === state.calendarView ? "active" : ""}" type="button" data-action="set-calendar-view" data-value="${value}" aria-pressed="${value === state.calendarView}">${text}</button>`).join("")}</div>
    </div>
    <div class="calendar-layout calendar-v2">
      <section class="calendar-main" aria-label="截止日期日历">
        ${week ? `<div class="cal-week">${days}</div>` : `<div class="calendar-weekdays" aria-hidden="true">${SHELL_CALENDAR_WEEKDAYS.map(day => `<span>周${day}</span>`).join("")}</div>
        <div class="calendar-grid" style="--calendar-weeks:${weeks}">${days}</div>`}
      </section>
      <aside class="agenda" aria-label="当天截止与日程">
        <div class="agenda-head"><div class="agenda-head-title"><h2>${shellDisplayDate(selected).replaceAll(" ", "")}${selectedKey === todayKey ? " · 今天" : ""}</h2>
          ${shellCalendarNewButton(selectedKey, "agenda-add")}</div>
          <p>${agenda.length} 项截止 · ${shownPhases.length} 段日程</p></div>
        <div class="agenda-scroll">
          <h3>截止</h3>
          ${agenda.length ? agenda.map(task => shellCalendarAgendaItem(task, false, now)).join("") : '<p class="agenda-empty">当天没有截止的任务</p>'}
          ${cycles.length ? `<h3>循环</h3>${cycles.map(task => shellCalendarAgendaItem(task, true, now)).join("")}` : ""}
          ${renderShellCalendarUnscheduled(selectedKey)}
          <h3>日程</h3>
          <div class="agenda-timeline" aria-label="08:00 至 21:00">
            ${Array.from({ length: hourEnd - hourStart + 1 }, (_, index) => `<div class="agenda-hour"><span>${String(index + hourStart).padStart(2, "0")}:00</span></div>`).join("")}
            ${shownPhases.map(phase => {
              const top = timeTop(Math.max(from, workNavigationModel.minutes(phase.start)));
              const end = timeTop(Math.min(to, workNavigationModel.minutes(phase.end)));
              return `<div class="agenda-block" style="top:${top}px;height:${Math.max(1, end - top - 3)}px">${esc(phase.label)}<small>${esc(phase.start)} – ${esc(phase.end)}</small></div>`;
            }).join("")}
            ${selectedKey === todayKey && minutes >= from && minutes <= to ? `<div class="agenda-now" style="top:${timeTop(minutes)}px" title="${escAttr(shellTimeLabel(now))}"></div>` : ""}
          </div>
        </div>
      </aside>
    </div>`;
}

// ------------------------------------------------------------
// Review
// ------------------------------------------------------------

function shellReviewRangeLabel(range) {
  if (range.error) return "日期范围无效";
  if (!range.start || !range.end) return "全部时间";
  const end = new Date(range.end);
  end.setDate(end.getDate() - 1);
  const dateText = date => `${date.getMonth() + 1}/${date.getDate()}`;
  return `${dateText(range.start)} – ${dateText(end)}`;
}

const SHELL_REVIEW_FILTERS = [["all", "全部"], ["blocked", "卡住/逾期"], ["pending", "待确认"], ["conclusion", "缺结论"]];

function computeReviewData(range = reviewRange()) {
  const now = loopNow();
  const invalid = shellReviewRangeError(range);
  const done = [], open = [];
  let doneNodes = 0, stuckCount = 0;
  const countsByDay = new Map();
  for (const task of state.tasks) {
    if (shellTaskIsNote(task)) continue;
    const nodes = shellNodeList(task);
    for (const node of nodes) {
      if (node.status !== "done") continue;
      const date = safeDate(node.completedAt || node.statusChangedAt || node.updatedAt);
      if (!date) continue;
      const day = localDateKey(date);
      countsByDay.set(day, (countsByDay.get(day) || 0) + 1);
      if (!invalid && isWithinRange(date, range)) doneNodes++;
    }
    if (task.status === "done") {
      const date = taskReviewDate(task, "resolved");
      if (!invalid && date && isWithinRange(date, range)) done.push({ task, date });
      continue;
    }
    const blocked = normalizeTaskTags(task.tags).blocked;
    const overdue = todayDeadlineSection(task, localDateKey(now)) === "overdue";
    const pending = nodes.filter(node => node.status === "review").length;
    const missing = !task.conclusion?.trim();
    const why = [blocked && "卡住", overdue && "逾期", pending && `${pending} 待确认`, missing && "缺结论"].filter(Boolean);
    if (why.length) open.push({ task, blocked, overdue, pending, missing, why });
    // Current blockers can include carryover, but exclude tasks created after the period.
    const created = safeDate(task.createdAt);
    if (!invalid && (blocked || overdue) && (!range.end || !created || created < range.end)) stuckCount++;
  }
  done.sort((a, b) => b.date - a.date || a.task.order - b.task.order);
  const doneConclusions = done.filter(({ task }) => task.conclusion?.trim()).length;
  const coverage = done.length ? Math.round(doneConclusions / done.length * 100) : 0;
  const preset = SHELL_REVIEW_PRESETS.find(([value]) => value === state.reviewPreset)?.[1] || range.label;
  return { done, open, doneNodes, stuckCount, doneConclusions, coverage, countsByDay, today: now,
    period: preset.replace(/…$/, ""), dates: shellReviewRangeLabel(range) };
}

function renderShellReviewSummary(data) {
  const cells = [];
  let activeDays = 0;
  let totalWindowNodes = 0;
  const dailyCounts = [];
  for (let offset = 90; offset >= 0; offset--) {
    const d = new Date(data.today);
    d.setDate(d.getDate() - offset);
    const key = localDateKey(d);
    const count = data.countsByDay.get(key) || 0;
    dailyCounts.push(count);
    if (count > 0) {
      activeDays++;
      totalWindowNodes += count;
    }
    const level = count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : count <= 4 ? 3 : 4;
    const label = `${key} · ${count} 个节点完成`;
    cells.push(`<button class="heat-cell l${level}" type="button" data-action="review-heat-date" data-date="${key}" tabindex="${offset === 0 ? "0" : "-1"}" title="${label}" aria-label="${label}，在日历查看"></button>`);
  }
  let streak = 0;
  for (let i = dailyCounts.length - 1; i >= 0; i--) {
    if (dailyCounts[i] > 0) streak++;
    else if (i === dailyCounts.length - 1) continue;
    else break;
  }
  const avgNodes = activeDays ? (totalWindowNodes / activeDays).toFixed(1) : "0.0";

  return `<div class="review-v2-overview">
    <div class="review-kpis ledger">
      <div class="review-kpi"><b>${data.done.length}</b><span>个任务闭环</span></div>
      <div class="review-kpi"><b>${data.doneNodes}</b><span>个节点完成</span></div>
      <div class="review-kpi"><b>${data.doneConclusions}</b><span>条结论写下<em>${data.coverage}% 有结论</em></span></div>
      <div class="review-kpi"><b>${data.stuckCount}</b><span>个卡住或逾期</span></div>
    </div>
    <div class="review-heat-block">
      <div class="review-heat-head"><b>节点活动</b><span>近 13 周 · 点击日期查看日历</span></div>
      <div class="heat-card">
        <div class="heat-grid-wrap">
          <div class="heat-days" aria-hidden="true"><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span></div>
          <div class="review-heat-grid" role="group" aria-label="近 13 周的节点活动，使用方向键切换日期">${cells.join("")}</div>
        </div>
        <div class="heat-aside">
          <div class="heat-stat"><b>${activeDays}</b>天有节点推进</div>
          <div class="heat-substats"><span><b>${streak}</b>天连续</span><span>日均 <b>${avgNodes}</b> 节点</span></div>
          <div class="heat-legend"><span>少</span><span class="heat-scale" aria-hidden="true"><i style="background:var(--heat0)"></i><i style="background:rgba(var(--heat-ink),.24)"></i><i style="background:rgba(var(--heat-ink),.44)"></i><i style="background:rgba(var(--heat-ink),.66)"></i><i style="background:rgba(var(--heat-ink),.88)"></i></span><span>多</span></div>
        </div>
      </div>
    </div>
  </div>`;
}

function shellReviewPendingRow({ task, blocked, overdue, pending, missing }) {
  const id = escAttr(task.id);
  const today = normalizeTaskTags(task.tags).today;
  const detail = (action, label) => `<button class="ol-act" type="button" data-action="${action}" data-task-id="${id}">${label}</button>`;
  return `<div class="review-pending openloop" role="button" tabindex="0" data-action="open-review-task" data-task-id="${id}">
    ${shellTaskRowSignals(task)}<span class="ol-title">${esc(task.title)}</span>
    <span class="ol-why">${blocked ? '<span class="cal-overdue">卡住</span>' : ""}${overdue ? '<span class="cal-overdue">逾期</span>' : ""}
      ${pending ? `<span class="cal-pending">${pending} 待确认</span>` : ""}${missing ? "<span>缺结论</span>" : ""}</span>
    <div class="ol-acts">
      ${pending ? detail("review-process-pending", "处理待确认") : missing ? detail("review-edit-conclusion", "去补结论") : ""}
      ${overdue ? detail("review-defer-task", "顺延今天") : ""}
      <button class="ol-act ${today ? "on" : ""}" type="button" data-action="review-toggle-today" data-task-id="${id}" aria-pressed="${today}" ${today ? 'title="取消手动加入今日"' : ""}>${today ? "今日中" : "加入今日"}</button>
    </div>
  </div>`;
}

function renderShellReview() {
  const range = reviewRange();
  const invalid = shellReviewRangeError(range);
  const data = computeReviewData(range);
  const filter = state.reviewOpenFilter;
  const pending = data.open.filter(item => {
    if (filter === "blocked") return item.blocked || item.overdue;
    if (filter === "pending") return item.pending;
    if (filter === "conclusion") return item.missing;
    return true;
  });
  return `<div class="review-v2-head">
      <h1>回顾</h1>
      <span class="review-v2-range">${esc(data.dates)}</span>
      <div class="review-controls-row">
        <div class="segmented" aria-label="回顾时间范围">
          ${SHELL_REVIEW_PRESETS.map(([value, label]) => `<button class="${state.reviewPreset === value ? "active" : ""}" type="button"
            data-action="${value === "custom" ? "open-review-range" : "set-review-preset"}" data-preset="${value}" aria-pressed="${state.reviewPreset === value}"
            ${value === "custom" ? 'aria-haspopup="dialog" aria-expanded="false"' : ""}>${label}</button>`).join("")}
        </div>
        <button class="button primary" type="button" data-action="open-review-export" aria-haspopup="dialog" ${invalid ? "disabled" : ""}>${shellIcon("share")}导出复盘</button>
      </div>
    </div>
    <section class="review-content review-loop">
      ${invalid ? '<p class="range-error" role="alert">请选择完整日期，结束日期不能早于开始日期。</p>' : ""}
      ${renderShellReviewSummary(data)}
      <h2>已闭环 <small>${data.done.length} 个 · 按完成时间</small></h2>
      ${data.done.length ? data.done.map(({ task, date }) => `<button class="review-closed" type="button" data-action="open-review-task" data-task-id="${escAttr(task.id)}">
          <time>${shellCalendarShortDate(date)}</time><span>${esc(task.title)}</span><small>${shellCountDoneNodes(task)} 节点 · ${esc(shellGroupTitle(task.groupId))}</small>
          ${task.conclusion?.trim() ? `<p><small>结论</small> ${esc(task.conclusion)}</p>` : ""}
        </button>`).join("") : '<p class="review-heat-legend">这个范围内还没有闭环任务</p>'}
      <div class="review-open-head"><h2>尚未闭环 <small>${pending.length} 个</small></h2>
        <div class="rv-chips" role="group" aria-label="尚未闭环筛选">${SHELL_REVIEW_FILTERS.map(([value, label]) =>
          `<button type="button" data-action="set-review-open-filter" data-value="${value}" aria-pressed="${value === filter}">${label}</button>`).join("")}</div>
      </div>
      ${pending.length ? pending.map(shellReviewPendingRow).join("") : '<p class="review-heat-legend">当前筛选下没有尚未闭环项</p>'}
    </section>`;
}

function buildReviewMarkdown(data, { metrics, closed, open }) {
  const inline = text => String(text).replace(/\s+/g, " ").trim().replace(/[\\*`_\[\]<>!]/g, "\\$&");
  const lines = [`# Loop ${data.period}复盘（${data.dates}）`, ""];
  if (metrics) lines.push("## 核心指标", `- 已闭环任务：${data.done.length} 个`, `- 已完成节点：${data.doneNodes} 个`,
    `- 已写下结论：${data.doneConclusions} 条（${data.coverage}% 有结论）`, `- 卡住或逾期：${data.stuckCount} 个`, "");
  if (closed) {
    lines.push("## 已闭环结论");
    for (const { task, date } of data.done) {
      const conclusion = task.conclusion?.trim() || "暂无结论";
      lines.push(`- **${inline(task.title)}**（${inline(shellGroupTitle(task.groupId))} · ${shellCalendarShortDate(date)}）`,
        `  - 结论：${conclusion.replace(/\r?\n/g, "\n    ")}`);
    }
    if (!data.done.length) lines.push("- 本周期暂无已闭环任务");
    lines.push("");
  }
  if (open) {
    lines.push("## 尚未闭环项");
    for (const { task, why } of data.open) lines.push(`- [ ] **${inline(task.title)}**（${why.join(" · ")}）`);
    if (!data.open.length) lines.push("- 没有尚未闭环项");
    lines.push("");
  }
  lines.push(`— 由 Loop 自动生成 · ${localDateKey(data.today)}`);
  return lines.join("\n");
}

function shellReviewRangeError(range = reviewRange()) {
  return Boolean(range.error);
}

// The date grid and heatmap each keep one keyboard stop for their date navigation.
document.addEventListener("keydown", (event) => {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  const heatCell = event.target.closest?.(".review-heat-grid .heat-cell");
  if (heatCell) {
    const positions = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    const cells = [...heatCell.parentElement.children];
    const next = cells[cells.indexOf(heatCell) + positions[event.key]];
    if (next) {
      heatCell.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
    return;
  }
  const day = event.target.closest?.("[data-cal-drop]");
  if (!day || day !== event.target) return;
  const date = parseDateInput(day.dataset.date);
  if (!date) return;
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  if (Object.hasOwn(offsets, event.key)) date.setDate(date.getDate() + offsets[event.key]);
  else if (event.key === "Home") date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  else if (event.key === "End") date.setDate(date.getDate() + 6 - (date.getDay() + 6) % 7);
  else if (event.key === "PageUp" || event.key === "PageDown") {
    if (state.calendarView === "week") date.setDate(date.getDate() + (event.key === "PageUp" ? -7 : 7));
    else {
      const originalDay = date.getDate();
      date.setDate(1);
      date.setMonth(date.getMonth() + (event.key === "PageUp" ? -1 : 1));
      date.setDate(Math.min(originalDay, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
    }
  } else return;
  event.preventDefault();
  const key = localDateKey(date);
  void action({ action: "select-calendar-date", date: key }).then(() => {
    document.querySelector(`[data-cal-drop="${key}"]`)?.focus({ preventScroll: true });
  });
});

document.addEventListener("toggle", event => {
  if (event.target.matches?.(".cal-unscheduled")) state.calendarUnscheduledOpen = event.target.open;
}, true);

let shellCalendarDragId = "";
let shellCalendarDropCell = null;

function shellHighlightCalendarDrop(cell) {
  if (cell === shellCalendarDropCell) return;
  shellCalendarDropCell?.classList.remove("drop-over");
  cell?.classList.add("drop-over");
  shellCalendarDropCell = cell;
}

document.addEventListener("dragstart", event => {
  const item = event.target.closest?.("[data-cal-task]");
  if (!item) return;
  if (!item.draggable || event.target.closest?.(".tcheck, .sched-btn")) {
    event.preventDefault();
    return;
  }
  if (!event.dataTransfer) return;
  shellCalendarDragId = item.dataset.calTask;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("application/x-loop-calendar-task", shellCalendarDragId);
});

document.addEventListener("dragover", event => {
  if (!shellCalendarDragId) return;
  const cell = event.target.closest?.("[data-cal-drop]");
  shellHighlightCalendarDrop(cell || null);
  if (!cell) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
});

document.addEventListener("dragleave", event => {
  if (shellCalendarDropCell && !shellCalendarDropCell.contains(event.relatedTarget)) shellHighlightCalendarDrop(null);
});

document.addEventListener("drop", event => {
  const id = shellCalendarDragId;
  if (!id) return;
  shellCalendarDragId = "";
  shellHighlightCalendarDrop(null);
  const cell = event.target.closest?.("[data-cal-drop]");
  if (!cell || event.dataTransfer?.getData("application/x-loop-calendar-task") !== id) return;
  event.preventDefault();
  shellRescheduleTask(shellTemporalTask(id), cell.dataset.calDrop, { select: true });
  render();
});

document.addEventListener("dragend", () => {
  shellCalendarDragId = "";
  shellHighlightCalendarDrop(null);
});
