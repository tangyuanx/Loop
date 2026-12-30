function dayPlan(day = loopTodayKey()) {
  return state.dayPlans.find(plan => plan.id === day) || { id: day, focus: [], folded: false };
}

function dayOpenTasks() {
  return state.tasks.filter(task => task.status !== "done" && !shellTaskIsNote(task) && isTaskInTodayList(task));
}

function dayFocusSections(sections, day) {
  const { focus, folded } = dayPlan(day);
  const visible = new Map(Object.values(sections).flat().filter(task => task.status !== "done").map(task => [task.id, task]));
  const selected = focus.map(id => visible.get(id)).filter(Boolean);
  if (!folded) {
    const ids = new Set(focus);
    for (const key of Object.keys(sections)) sections[key] = sections[key].filter(task => !ids.has(task.id));
  }
  return { ...sections, focus: selected, folded };
}

function renderDayFocus(focus, folded, rows) {
  if (!focus.length) return "";
  return `<section class="today-list-section day-focus">
    <div class="list-section-head"><button type="button" data-action="day-fold" aria-expanded="${!folded}">${folded ? "›" : "⌄"} 今日重点 · ${focus.length}</button>
    <button class="list-section-act" type="button" data-action="day-focus">调整</button></div>
    ${folded ? "" : rows(focus, "今日重点", "focus")}</section>`;
}

function saveDayFocus(day, values) {
  if (day !== loopTodayKey()) return { ok: false, message: "日期已改变，请重新打开" };
  return workTransaction(() => {
    const plan = dayPlan(day);
    Object.assign(plan, values);
    if (!state.dayPlans.includes(plan)) state.dayPlans.push(plan);
    return { ok: true, message: `已保存 ${plan.focus.length} 项今日重点`, reveal: () => {
      render();
      document.querySelector('[data-action="day-focus"]')?.focus({ preventScroll: true });
    } };
  });
}

async function foldDayFocus() {
  const result = await saveDayFocus(loopTodayKey(), { folded: !dayPlan().folded });
  if (!result.ok) return showWorkspaceError(result.message, "task-save");
  result.reveal();
  document.querySelector('[data-action="day-fold"]')?.focus();
  workReceipt(result, dayPlan().folded ? "已折叠今日重点" : "已展开今日重点");
}

function dayVisibleTasks() {
  if (!shellShowsTodayList()) return [];
  const { focus, folded, overdue, follow, dueToday, planned } = shellTodaySections(filteredTasks(), loopTodayKey());
  return [...(folded ? [] : focus), ...overdue, ...follow, ...dueToday, ...planned];
}

function openDayFocus(trigger) {
  // Keep filtered-out candidates available, without displacing the rows being read.
  const tasks = [...new Set([...dayVisibleTasks(), ...dayOpenTasks().sort(compareTaskListRows)])];
  const byId = new Map(tasks.map(task => [task.id, task]));
  const plan = dayPlan();
  let selected = plan.focus.filter(id => byId.has(id));
  workDialog({ title: "调整今日重点", icon: "sun", confirm: "保存重点", trigger, focus: "[data-pick]",
    body: `<div class="day-actions"><strong aria-live="polite"></strong>
        <button type="button" class="text-button" data-all>全选</button><button type="button" class="text-button" data-none>清空</button></div>
      <div class="day-choices"></div><p>空格选取 · Alt / Option + ↑ ↓ 调序，配合 Home / End 置顶或置底</p>`,
    bind(form) {
      const list = form.querySelector(".day-choices");
      const draw = (focusId = "") => {
        const picked = new Set(selected);
        const ids = selected.concat(tasks.filter(task => !picked.has(task.id)).map(task => task.id));
        form.querySelector("strong").textContent = `已选 ${selected.length} 项`;
        list.innerHTML = ids.map((id, index) => {
          const on = picked.has(id);
          const controls = [["Home", "置顶", "⇡"], ["ArrowUp", "上移", "↑"], ["ArrowDown", "下移", "↓"], ["End", "置底", "⇣"]];
          return `<div class="day-choice" data-id="${escAttr(id)}">
            <button class="day-pick" type="button" data-pick aria-pressed="${on}" title="${escAttr(byId.get(id).title)}">
              <span>${on ? index + 1 : "○"}</span><b>${esc(byId.get(id).title)}</b></button>
            ${on ? controls.map(([key, label, icon]) => `<button type="button" data-order="${key}" aria-label="${label}" title="${label}">${icon}</button>`).join("") : ""}</div>`;
        }).join("") || "<p>今日没有待办事项</p>";
        if (focusId) list.querySelector(`[data-id="${CSS.escape(focusId)}"] [data-pick]`)?.focus();
      };
      const position = (key, index, length) => key === "Home" ? 0 : key === "End" ? length - 1 :
        Math.max(0, Math.min(length - 1, index + (key === "ArrowUp" ? -1 : 1)));
      const move = (id, key) => {
        const index = selected.indexOf(id);
        if (index < 0) return;
        const target = position(key, index, selected.length);
        selected.splice(index, 1);
        selected.splice(target, 0, id);
        draw(id);
      };
      form.addEventListener("click", event => {
        const button = event.target.closest("button");
        if (!button) return;
        const id = button.closest("[data-id]")?.dataset.id;
        if (button.hasAttribute("data-all")) selected = [...new Set([...selected, ...byId.keys()])];
        else if (button.hasAttribute("data-none")) selected = [];
        else if (button.dataset.order) return move(id, button.dataset.order);
        else if (id) selected = selected.includes(id) ? selected.filter(value => value !== id) : selected.concat(id);
        else return;
        draw(id);
      });
      list.addEventListener("keydown", event => {
        const row = event.target.closest("[data-id]");
        if (!row || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.altKey) return move(row.dataset.id, event.key);
        const index = Array.from(list.children).indexOf(row);
        list.children[position(event.key, index, list.children.length)].querySelector("[data-pick]").focus();
      });
      draw();
    },
    submit() {
      const live = new Set(dayOpenTasks().map(task => task.id));
      if (selected.some(id => !live.has(id))) return;
      return saveDayFocus(plan.id, { focus: selected });
    },
  });
}

function dayOffset(offset) {
  const date = loopNow();
  date.setDate(date.getDate() + offset);
  return localDateKey(date);
}

function dayShortcuts() {
  const dates = [["今天", 0], ["明天", 1], ["下周一", 8 - (loopNow().getDay() || 7)]];
  return `<div class="day-shortcuts">${dates.map(([label, offset]) =>
    `<button type="button" class="text-button" data-follow-date="${dayOffset(offset)}">${label}</button>`).join("")}
    <button type="button" class="text-button" data-follow-date="">清空日期</button></div>`;
}

function dayFollowFields(task) {
  return `<div class="day-follow-fields">
    ${workField("卡住原因（选填）", `<input name="blockedReason" value="${escAttr(task.blockedReason || "")}" placeholder="原因或等待对象">`)}
    ${dayShortcuts()}
    <div class="day-dates">${workField("下次跟进（选填）", `<input type="date" name="blockedFollowUpAt" value="${escAttr(task.blockedFollowUpAt || "")}">`)}
    ${workField("时间（选填）", `<input type="time" name="blockedFollowUpTime" value="${escAttr(task.blockedFollowUpTime || "")}">`)}</div></div>`;
}

function bindDayShortcuts(root) {
  root.querySelectorAll("[data-follow-date]").forEach(button => button.addEventListener("click", () => {
    const field = root.querySelector('[name="blockedFollowUpAt"], [data-blocked-field="blockedFollowUpAt"]');
    field.value = button.dataset.followDate;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  }));
}

function dayFollowButton(task) {
  if (!task.tags?.blocked || task.status === "done") return "";
  const due = LoopTaskClosure.followDue(task, loopTodayKey());
  return `<button type="button" class="day-follow${due ? " is-due" : ""}" data-action="day-follow" data-task-id="${escAttr(task.id)}"
    title="${escAttr(LoopTaskClosure.blockedContext(task) || "调整跟进")}">跟进${due && task.blockedReason ? " · " + esc(task.blockedReason) : ""}</button>`;
}

function openDayFollow(task, trigger) {
  if (!task) return;
  const day = loopTodayKey();
  workDialog({ title: "调整跟进", icon: "clock", trigger, confirm: "继续等待",
    body: `<p>${esc(task.title)} · ${task.deadlineAt ? "截止 " + esc(localDateKey(task.deadlineAt)) + " " + shellTimeLabel(task.deadlineAt) : "无截止日期"}</p>`
      + dayFollowFields(task) + `<div class="day-actions">
        <button type="submit" class="button" value="keep">保存并留在今日</button>
        <button type="submit" class="button" value="resume">解除并继续</button>
        <button type="submit" class="button" value="done">直接完成</button></div>`,
    bind(form) { bindDayShortcuts(form); },
    submit(form, button) {
      const mode = button?.value;
      const fields = form.elements;
      if (!state.tasks.includes(task) || task.status === "done" || day !== loopTodayKey()) return;
      return workTransaction(() => {
        if (mode === "done") toggleTaskDone(task.id, { force: true });
        else {
          task.tags.blocked = mode !== "resume";
          task.blockedReason = task.tags.blocked ? fields.blockedReason.value.trim() : "";
          task.blockedFollowUpAt = task.tags.blocked ? fields.blockedFollowUpAt.value : "";
          task.blockedFollowUpTime = task.blockedFollowUpAt ? fields.blockedFollowUpTime.value : "";
          task.tags.today = mode === "keep" || mode === "resume";
          task.plannedDate = "";
          task.updatedAt = now();
        }
        return { ok: true, message: mode === "done" ? "已完成任务" : mode === "resume" ? "已解除卡住" : "已调整跟进",
          reveal() {
            if (mode !== "resume") return render();
            if (LoopTaskClosure.nextActions(task).length) return openNextActions(task.id);
            workReveal(task, nextOpenNode(task.nodes)?.id);
          } };
      });
    },
  });
}

function openDayWrap(trigger) {
  const day = loopTodayKey();
  const tasks = dayOpenTasks();
  const stamp = task => JSON.stringify([task.status, task.tags, task.deadlineAt, task.plannedDate, task.blockedFollowUpAt, task.blockedFollowUpTime]);
  const before = tasks.map(stamp);
  const fieldsFor = (task, select, field) => LoopTaskClosure.wrapFields(task, select.value,
    select.value === "tomorrow" ? dayOffset(1) : field.value, day);
  const modes = [["keep", "保持今日"], ["tomorrow", "明天继续"], ["wait", "等待跟进"], ["remove", "移出今日"], ["date", "调整日期"]];
  workDialog({ title: "今日收尾", icon: "sun", trigger, confirm: "确认收尾",
    body: `<strong aria-live="polite"></strong><div class="day-choices">${tasks.map((task, index) =>
      `<div class="day-wrap-item"><label><span title="${escAttr(task.title)}">${esc(task.title)}</span>
        <select aria-label="${escAttr(task.title)}" data-wrap="${index}">${workOptions(modes.map(([id, title]) => ({ id, title })))}</select></label>
        <input type="date" aria-label="安排日期" hidden></div>`).join("")}</div>
      <p>到期、逾期或循环事项仍会显示，截止日期保持不变。</p>`,
    bind(form, button) {
      const choices = [...form.querySelectorAll("[data-wrap]")];
      function update() {
        let remaining = 0;
        button.disabled = !choices.length;
        choices.forEach((select, index) => {
          const field = select.closest(".day-wrap-item").querySelector("input");
          field.hidden = !["date", "wait"].includes(select.value);
          field.required = select.value === "date";
          if (field.required && !field.value) button.disabled = true;
          const task = tasks[index];
          if (select.value === "keep" || isTaskInTodayList({ ...task, ...fieldsFor(task, select, field) })) remaining++;
        });
        form.querySelector("strong").textContent = `共 ${tasks.length} 项 · 今日剩余 ${remaining} 项`;
      }
      form.addEventListener("input", update);
      update();
    },
    submit(form) {
      if (day !== loopTodayKey() || tasks.some((task, i) => !state.tasks.includes(task) || stamp(task) !== before[i])) return;
      return workTransaction(() => {
        const plan = dayPlan(day);
        const deferred = new Set();
        const active = shellActiveTask();
        const selected = state.selectedNodeId;
        form.querySelectorAll("[data-wrap]").forEach((select, index) => {
          if (select.value === "keep") return;
          const task = tasks[index];
          const field = select.closest(".day-wrap-item").querySelector("input");
          Object.assign(task, fieldsFor(task, select, field), { updatedAt: now() });
          if (task.plannedDate > day || select.value === "remove" ||
              (select.value === "wait" && !LoopTaskClosure.followDue(task, day))) deferred.add(task.id);
        });
        plan.focus = plan.focus.filter(id => !deferred.has(id));
        let fallback;
        return { ok: true, message: "已保存今日收尾",
          reveal() {
            if (shellShowsTodayList() && deferred.has(active?.id) && !isTaskInTodayList(active)) {
              fallback = dayVisibleTasks()[0]?.id || "";
              state.activeTaskId = fallback;
              state.selectedNodeId = "";
            }
            render();
          },
          restore() {
            if (fallback !== undefined && state.activeTaskId === fallback && shellShowsTodayList()) {
              state.activeTaskId = active.id;
              state.selectedNodeId = selected;
            }
            render();
          } };
      });
    },
  });
}

function saveFlowTemplate(task, nodeId) {
  const node = task && nodeId && findNode(task.nodes, nodeId);
  if (!task || nodeId && !node) return;
  const nodes = node ? [node] : task.nodes;
  const snapshot = JSON.stringify(nodes);
  closeContextMenu();
  shellCloseOverlay({ restoreFocus: false });
  workDialog({ title: node ? "保存分支为模板" : "保存整树为模板", confirm: "保存模板", icon: "note",
    body: workField("模板名称", `<input name="title" required value="${escAttr(node?.title || task.title)}">`)
      + `<p>${flatten(nodes).length} 个节点 · 保留层级，重置完成状态与历史</p>
        <label><input type="checkbox" name="notes"> 保留节点说明</label>
        <label><input type="checkbox" name="refs"> 保留任务参考资料的关联</label>`,
    submit(form) {
      const title = form.elements.title.value.trim();
      if (!title || !state.tasks.includes(task) || snapshot !== JSON.stringify(nodeId ? [findNode(task.nodes, nodeId)] : task.nodes)
          || !nodes.length || flatten(nodes).some(item => !item.title.trim())) {
        return { ok: false, message: "请确认模板与节点标题有效，处理流未发生变化。" };
      }
      const template = LoopTaskTemplates.capture({ ...task, nodes }, id("template"), title, {
        includeNotes: form.elements.notes.checked,
        references: form.elements.refs.checked ? resourceTaskItems(task).map(item => item.key) : undefined,
      });
      return workTransaction(() => {
        state.taskTemplates.push(template);
        return { ok: true, message: "已保存处理流模板" };
      });
    },
  });
}

function templatePreview(template) {
  const rows = (nodes, depth) => nodes.map(node =>
    `<li style="padding-inline-start:${Math.min(depth, 8) * 14}px">${depth ? "↳ " : ""}${esc(node.title)}</li>${rows(node.children, depth + 1)}`).join("");
  return `<ol class="flow-template-tree">${rows(template.nodes, 0)}</ol>`;
}

function useFlowTemplate(preferred, parentId = "") {
  const templates = state.taskTemplates.slice();
  const first = templates[0];
  shellCloseOverlay({ restoreFocus: false });
  if (!first) return workDialog({ title: "使用模板", body: "<p>可从处理流菜单保存整树，或在节点菜单保存分支。</p>" });
  let preview;
  workDialog({ title: "使用模板", icon: "note", confirm: "新建任务",
    body: workField("选择模板", `<select name="template">${workOptions(templates)}</select>`)
      + `<div data-preview></div>
        <label><input type="checkbox" name="notes" checked> 保留节点说明</label>
        <label><input type="checkbox" name="refs" checked> 保留参考资料</label>`
      + workField("使用方式", '<select name="mode"><option value="new">新建任务</option><option value="insert">插入已有处理流</option></select>')
      + workField("任务标题", '<input name="title">')
      + `<div data-destination>${workDestination()}</div>`,
    bind(form, button) {
      const { template, notes, refs, mode, title, target } = form.elements;
      if (preferred && workTarget(preferred.id)) target.value = preferred.id;
      workBindDestination(form);
      if (parentId) {
        mode.value = "insert";
        form.elements.parent.value = parentId;
      }
      const update = () => {
        const selected = templates.find(item => item.id === template.value);
        if (selected !== preview) {
          preview = selected;
          title.value = selected.title;
          notes.parentElement.hidden = !selected.includeNotes;
          refs.parentElement.hidden = !selected.references?.length;
          form.querySelector("[data-preview]").innerHTML = templatePreview(selected);
        }
        const add = mode.value === "new";
        title.parentElement.hidden = !add;
        form.querySelector("[data-destination]").hidden = add;
        button.textContent = add ? "新建任务" : "插入处理流";
        button.disabled = add ? !title.value.trim() : !target.value || !selected.nodes.length;
      };
      form.addEventListener("input", update);
      update();
    },
    submit(form) {
      const { mode, title, target, parent, notes, refs } = form.elements;
      const add = mode.value === "new";
      const dest = add ? makeTask(title.value.trim()) : workTarget(target.value);
      if (!dest || !dest.title.trim() || !state.taskTemplates.includes(preview)) return;
      const references = refs.checked ? (preview.references || []).map(resourceDescriptor) : [];
      if (references.some(item => !item)) return { ok: false, message: "部分参考资料已失效，可取消保留参考资料后重试。" };
      return workTransaction(() => {
        const nodes = LoopTaskTemplates.instantiate(preview.nodes, dest.id, now(), id, null, notes.checked);
        if (!workAppend(dest, add ? "" : parent.value, nodes)) return { ok: false, message: "目标位置或模板已失效" };
        if (add) {
          Object.assign(dest, preview.brief);
          dest.groupId = state.taskGroups.some(group => group.id === preview.groupId) ? preview.groupId : "";
          state.tasks.push(dest);
        }
        const noteIds = references.filter(item => item.note).map(item => item.note.id);
        if (noteIds.length) dest.knowledgeNoteIds = knowledgeDocument.normalizeNoteLinks([
          ...knowledgeDocument.taskNoteIds(dest, state.knowledgeDocuments), ...noteIds]);
        const links = references.filter(item => !item.note && !resourceWorkbench.links[item.key]?.includes(dest.id));
        return { ok: true, message: add ? "已从模板创建任务" : "已插入处理流",
          reveal() {
            for (const { key } of links) (resourceWorkbench.links[key] ||= []).push(dest.id);
            if (links.length) saveResourceWorkbench();
            workReveal(dest, nodes[0]?.id);
          },
          restore() {
            for (const { key } of links) resourceWorkbench.links[key] = (resourceWorkbench.links[key] || []).filter(value => value !== dest.id);
            if (links.length) saveResourceWorkbench();
            if (preferred && state.tasks.includes(preferred)) workReveal(preferred);
            else render();
          } };
      });
    },
  });
}

function openAgendaSlot(day, slotId, trigger) {
  if (!LoopTaskClosure.followUpDate(day)) return;
  const slot = dayPlan(day).slots?.find(item => item.id === slotId);
  if (slotId && !slot) return;
  const snapshot = JSON.stringify(slot);
  workDialog({ title: slot ? "编辑时段" : "添加时段", icon: "clock", trigger, confirm: "保存时段",
    body: workField("日程名称", `<input name="title" value="${escAttr(slot?.title || "")}" required>`)
      + `<div class="day-dates">${workField("开始", `<input type="time" name="start" required value="${slot?.start || "09:00"}">`)}
        ${workField("结束", `<input type="time" name="end" required value="${slot?.end || "10:00"}">`)}</div>
        <p>${day} · 可与其他时段重叠，结束时间 00:00 表示次日零点。</p>`
      + (slot ? '<button type="button" class="text-button" data-remove-slot>移除此时段</button>' : ""),
    bind(form) {
      form.querySelector("[data-remove-slot]")?.addEventListener("click", event => {
        const button = event.currentTarget;
        button.textContent = "确认移除";
        button.value = "remove";
        button.formNoValidate = true;
        event.preventDefault();
        button.type = "submit";
      }, { once: true });
    },
    submit(form, button) {
      const remove = button?.value === "remove";
      const current = dayPlan(day);
      const slots = current.slots || [];
      if (JSON.stringify(slots.find(item => item.id === slotId)) !== snapshot) return;
      const { title, start, end } = form.elements;
      const [entry] = LoopTaskClosure.normalizeSlots([{ id: slotId || id("slot"), title: title.value, start: start.value, end: end.value }]);
      if (!remove && !entry) return { ok: false, message: "请填写日程名称，结束时间须晚于开始时间。" };
      return workTransaction(() => {
        current.slots = slots.filter(item => item.id !== slotId);
        if (!remove) current.slots.push(entry);
        if (!state.dayPlans.includes(current)) state.dayPlans.push(current);
        return { ok: true, message: remove ? "已移除时段" : "已保存时段",
          reveal() {
            render();
            const selector = remove ? ":not([data-slot])" : `[data-slot="${CSS.escape(entry.id)}"]`;
            document.querySelector(`[data-action="agenda-slot"]${selector}`)?.focus();
          } };
      });
    },
  });
}
