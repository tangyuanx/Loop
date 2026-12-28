import { icon, mountNavigation, dateKey, asDay, week } from "./navigation";
import { locate, moveBranch } from "./tree";
import { load, save, saveWorkspace, blank } from "./store";
import * as sync from "./sync";
import { continuation } from "../../shared/notion-sync/continuation.cjs";
import closure from "../../app/renderer/src/task-closure-model.js";
import templates from "../../app/renderer/src/task-template-model.js";

const view = document.querySelector("#workspace");
const panel = document.querySelector("#panel");
const notice = document.querySelector("#notice");
const workspace = { data: blank() };
const tabs = { today: "今日", tasks: "任务", inbox: "速记", notes: "知识笔记", calendar: "日历" };
let tab = "today", selected = "", account, job, busy = false, ready = false;
const esc = text => String(text ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const button = (action, label, id = "", style = "sub") =>
  '<button type="button" class="' + style + '" data-action="' + action + '" data-key="' + esc(id) + '">' + esc(label) + '</button>';
const stamp = () => new Date().toISOString();
const today = () => dateKey(new Date());
const byId = (items, id) => items.find(item => item.id === id);
const quick = task => task.captureSource === "today-widget";
const id = () => crypto.randomUUID();
const findTask = () => byId(workspace.data.tasks, selected);
function say(text) {
  const status = panel.open && panel.querySelector("[role=status]");
  (status || notice).textContent = text;
}
function sheet(title, html) {
  panel.innerHTML = '<div class="bar"><h2>' + esc(title) + '</h2>' + button("close", "关闭", "", "") +
    '</div>' + html + '<p role="status"></p>';
  if (!panel.open) panel.showModal();
}
function flatten(nodes, level = 0) {
  return (nodes || []).flatMap(node => [{ node, level }, ...flatten(node.children, level + 1)]);
}
function row(item, subtitle) {
  return '<button class="row" data-action="select" data-key="' + esc(item.id) + '" aria-current="' + (item.id === selected) +
    '"><span class="row-label">' + esc(item.title || "未命名") + '<small>' + esc(subtitle) + '</small></span></button>';
}
function detail(item) {
  const back = '<div class="bar"><div>' + button("back", "‹ 返回", "", "back") + '</div>' +
    '<button aria-label="跨端接续" data-action="account" id="detail-cloud">' + icon("cloud") + '</button></div>';
  if (!item) return '<section class="empty-detail"><p>选择左侧内容，继续处理。</p></section>';
  const note = tab === "notes";
  const heading = back + '<article><h2>' + esc(item.title) + '</h2>';
  const text = value => value ? '<p class="text">' + esc(value) + '</p>' : "";
  if (note) return '<section class="detail">' + heading + text(item.notes) + button("edit", "编辑正文") + '</article></section>';
  const plan = byId(workspace.data.dayPlans, today());
  const place = continuation(item);
  const nodes = flatten(item.nodes);
  const missing = place?.nodeId && !nodes.some(({node}) => node.id === place.nodeId);
  const steps = nodes.map(({ node, level }) => '<div class="branch" data-node="' + esc(node.id) + '">' +
    '<button class="check" aria-label="' + (node.status === "done" ? "重新打开节点" : "完成节点") + '" data-action="done" data-key="' + esc(node.id) + '">' +
    (node.status === "done" ? "✓" : "○") + '</button>' +
    '<span>' + esc("› ".repeat(Math.min(4, level)) + node.title) + (place?.nodeId === node.id ? "<small>上次接续位置</small>" : "") +
    text(node.note) + '</span>' + (node.status === "done" ? "" :
      button("next", closure.marked(item, node) ? "已标记" : "下一步", node.id, closure.marked(item, node) ? "sub" : "")) + button("node-menu", "⋯", node.id, "more") + '</div>').join("");
  const linked = (item.knowledgeNoteIds || []).map(key => byId(workspace.data.knowledgeDocuments, key)).filter(Boolean);
  return '<section class="detail">' + heading + text(quick(item) && item.notes || item.description) + text(item.memo) + text(item.blockedReason) +
    (item.blockedFollowUpAt ? text("跟进 " + item.blockedFollowUpAt + " " + (item.blockedFollowUpTime || "")) : "") +
    '<div class="bar">' + button("focus", plan?.focus.includes(item.id) ? "移出今日重点" : "设为今日重点") +
    button("edit-task", quick(item) ? "编辑速记" : "编辑事项") + button("handoff", "交给其他设备") + '</div></article>' +
    (quick(item) && !item.nodes?.length ? '<article>' + button("file", "归入已有处理流") + '</article>' : "") +
    '<article><h2>处理流</h2>' + (missing ? text("原节点已移动，请核对后继续。") : "") + steps +
    '<form data-form="append"><input aria-label="下一步内容" name="text" required placeholder="接下来做什么？"><button class="primary">添加下一步</button></form></article>' +
    (linked.length ? '<article><h2>关联笔记</h2>' + linked.map(note => button("note", note.title, note.id)).join("") + '</article>' : "") +
    '<article>' + text(item.conclusion) + button("conclusion", "写结论") + button("finish", item.status === "done" ? "重新打开" : "完成事项") + '</article></section>';
}
let selectedDay = today();
function render() {
  const data = workspace.data;
  const day = selectedDay, plan = byId(data.dayPlans, day);
  const target = matchMedia("(min-width:760px)").matches ? "tablet" : "phone";
  const active = data.tasks.filter(item => item.status !== "done");
  const handoffs = active.filter(task => ["phone", "tablet"].includes(continuation(task)?.target))
    .sort((a,b) => Date.parse(b.continuation.at) - Date.parse(a.continuation.at));
  const focus = (plan?.focus || []).map(key => byId(active, key)).filter(Boolean);
  const current = selected && byId(tab === "notes" ? data.knowledgeDocuments : data.tasks, selected);
  const dated = tab === "today" || tab === "calendar";
  const schedule = new Set(data.dayPlans.filter(item => item.focus?.length || item.slots?.length).map(item => item.id));
  function deadline(item) {
    const at = new Date(item.deadlineAt);
    return item.deadlineAt && Number.isFinite(+at) ? dateKey(at) : "";
  }
  for (const item of active) {
    for (const key of [item.plannedDate, deadline(item), item.blockedFollowUpAt]) if (key) schedule.add(key);
  }
  const shown = new Set();
  function group(label, items, type = "") {
    const rows = items.filter(item => !shown.has(item.id)).map(item => {
      shown.add(item.id);
      const groupName = byId(data.taskGroups, item.groupId)?.title;
      const next = closure.nextActionSummary(item);
      const summary = item.status === "done" ? "已完成" : next ||
        [groupName, item.blockedFollowUpTime, item.memo].filter(Boolean).join(" · ");
      return row(item, summary);
    }).join("");
    if (!rows) return "";
    return '<div class="group ' + type + '">' + (label ? '<h3>' + esc(label) + '</h3>' : '') + rows + '</div>';
  }
  let links = "";
  if (dated) {
    const due = active.filter(task => deadline(task));
    if (day === today()) {
      links += group("→ 在这里继续", handoffs.filter(item => item.continuation.target === target), "spotlight");
      links += group("其他设备的接续", handoffs);
      links += group("已逾期", due.filter(task => deadline(task) < day), "overdue");
    }
    links += group(day === today() ? "今日重点" : "当日重点", focus);
    links += group(day === today() ? "今日到期" : "当日到期", due.filter(task => deadline(task) === day));
    links += group("待跟进", active.filter(task => closure.followDue(task, day)));
    links += group("安排", active.filter(task => task.plannedDate === day));
    if (plan?.slots?.length) links += '<div class="group"><h3>日程</h3>' + plan.slots.map(s =>
      '<p>' + esc(s.start + " – " + s.end + "  " + s.title) + '</p>').join("") + '</div>';
  } else if (tab === "notes") links = group("", data.knowledgeDocuments);
  else {
    const items = data.tasks.filter(task => quick(task) === (tab === "inbox"));
    links = group("", items.filter(item => item.status !== "done")) + group("已完成", items);
  }
  const dayHeading = asDay(day).toLocaleDateString("zh-CN", {month:"long",day:"numeric",weekday:"short"});
  const calendar = tab === "calendar" ? '<input type="date" aria-label="选择日期" id="date" value="' + day + '">' : "";
  const clock = dated ? '<small>' + esc(dayHeading) + '</small>' : '';
  const empty = tab === "notes" ? "记录一段想法，或接收其他设备的笔记。" :
    dated ? "这一天还没有安排。" : "点按 ＋ 记录第一件事。";
  view.innerHTML = '<section class="list"><div class="bar"><h1>' + tabs[tab] + '</h1>' + clock +
    '<div class="tools"><button id="account" data-action="account" aria-label="' + (account ? "跨端接续" : "本机 · 连接") + '">' +
    icon("cloud") + '</button><button data-action="search" aria-label="查找事项和笔记">' + icon("search") + '</button></div></div>' +
    calendar + (dated ? week(day, schedule) : "") +
    '<div class="rows">' + (links || '<p class="empty">' + empty + '</p>') + '</div>' +
    '<button class="inbox" aria-label="速记" data-tab="inbox">' + icon("bolt") + ' 速记 ' + active.filter(quick).length + '</button></section>' + detail(current);
  document.querySelector(".add").setAttribute("aria-label", tab === "tasks" ? "新建事项" : tab === "notes" ? "写笔记" : "记一下");
  for (const node of document.querySelectorAll("[data-tab]")) node.setAttribute("aria-current", node.dataset.tab === tab);
  if (current && target === "phone") {
    view.querySelector("#account").removeAttribute("id");
    view.querySelector("#detail-cloud").id = "account";
  }
  const mark = current?.continuation?.nodeId;
  if (typeof mark === "string" && mark) view.querySelector('[data-node="' + CSS.escape(mark) + '"]')?.scrollIntoView({block:"nearest"});
}
async function edit(change) {
  const next = structuredClone(workspace.data);
  change(next, byId(next.tasks, selected));
  await save("workspace", next);
  workspace.data = next;
  panel.close();
  render();
  say(account ? "本机已保存 · 待同步" : "已保存在本机");
}
function addNode(task, text) {
  const at = stamp();
  task.nodes ||= [];
  const node = { id: id(), taskId: task.id, parentId: null, title: text, children: [], order: task.nodes.length + 1,
    createdAt: at, updatedAt: at, type: "step", status: "todo" };
  task.nodes.push(node);
  task.updatedAt = at;
  closure.setNextActions(task, [...closure.nextActions(task).map(item => item.id), node.id]);
}
function newEntry() {
  const note = tab === "notes", normal = tab === "tasks";
  const options = normal && workspace.data.taskTemplates.length ? '<select name="template" aria-label="处理流模板"><option value="">空白处理流</option>' +
    workspace.data.taskTemplates.map(t => '<option value="' + esc(t.id) + '">' + esc(t.title) + '</option>').join("") + '</select>' : "";
  sheet(note ? "新建知识笔记" : normal ? "新建事项" : "记一下", '<form data-form="create"><input autofocus name="title" required aria-label="标题" placeholder="标题">' +
    '<textarea name="text" aria-label="补充内容" placeholder="补充内容"></textarea>' + options + '<button class="primary">保存到本机</button></form>');
}
async function submit(form, eventTarget) {
  const values = new FormData(form), value = String(values.get("text") || "");
  const name = String(values.get("title") || "").trim();
  const at = stamp();
  if (["node-edit","child"].includes(form.dataset.form)) {
    if (!name) return;
    return edit((data,task) => {
      const node = locate(task.nodes, form.dataset.id).node;
      if (form.dataset.form === "child") {
        node.children ||= [];
        node.children.push({ id: id(), title: name, note: value, taskId: task.id, parentId: node.id, type: "subtask",
          order: node.children.length+1, status: "todo", children: [], createdAt: at, updatedAt: at });
      } else {
        node.title = name;
        node.note = value;
      }
      node.updatedAt = task.updatedAt = at;
    });
  }
  if (form.dataset.form === "append" && value.trim()) return edit((data, task) => addNode(task, value.trim()));
  if (form.dataset.form === "conclusion") return edit((data, task) => {
    task.updatedAt = stamp();
    task.conclusion = value;
    if (eventTarget === "desktop") task.continuation = { at: task.updatedAt, target: "desktop", nodeId: closure.nextActionNode(task)?.id || "" };
  });
  if (form.dataset.form === "edit-task" && name) return edit((data, task) => {
    task.title = name;
    if (quick(task) && task.notes) task.notes = value;
    else task.description = value;
    task.updatedAt = at;
  });
  if (form.dataset.form === "edit") return edit(data => {
    const note = byId(data.knowledgeDocuments, selected);
    note.notes = value;
    note.updatedAt = at;
  });
  if (!name) return;
  const key = id(), isQuick = !["tasks","notes"].includes(tab);
  await edit(data => {
    const item = { id: key, title: name, createdAt: at, updatedAt: at };
    if (tab === "notes") data.knowledgeDocuments.push({ ...item, notes: value, creatorTaskId: "" });
    else {
      const template = byId(data.taskTemplates, values.get("template"));
      data.tasks.unshift({ ...item, ...template?.brief, groupId: template?.groupId || "", description: value || template?.brief?.description || "",
        ...(isQuick ? { captureSource: "today-widget", continuation: { target: "desktop", at } } : {}),
        status: "active", priority: "medium", kind: "complex", knowledgeNoteIds: template?.references || [],
        nodes: template ? templates.instantiate(template.nodes, key, at, id, null, template.includeNotes) : [] });
    }
  });
  if (isQuick) tab = "inbox";
  selected = key;
  render();
}
let comparing, retryTimer;
async function settings() {
  clearTimeout(retryTimer);
  const status = await sync.status(workspace.data);
  const wait = status.cooldown - Date.now();
  const issue = status.error && messages[status.error];
  let actions = button("sync", "立即同步", "", "primary") + button("receive", "只接收");
  if (status.receiving) actions = button("receive", "重试接收", "", "primary");
  if (status.recovery) actions = button("verify", "只核对结果", "", "primary") +
    (status.error === "NOTION_BATCH_STALE" ? button("replan", "重新核对当前内容") :
      status.error === "NOTION_RESUME_REQUIRED" ? button("resume", "补齐并核对") : "");
  if (["NOTION_FORBIDDEN","NOTION_NOT_FOUND","NOTION_UNAUTHORIZED","NOTION_BINDING_MISMATCH","NOTION_REQUEST_BLOCKED","NOTION_ROW_MOVED"].includes(status.error))
    actions = button("verify", "检查原授权与专页");
  if (wait > 0) {
    actions = '<p>可在 ' + new Date(status.cooldown).toLocaleTimeString() + ' 后重试。</p>';
    retryTimer = setTimeout(() => {
      if (panel.open && panel.querySelector("[data-action=disconnect]") && !busy) void settings();
    }, Math.min(2147483647, wait + 100));
  }
  if (status.conflicts?.length && !status.recovery && !(wait > 0))
    actions += button("conflicts", "比较冲突版本（" + status.conflicts.length + "）");
  sheet("跨端接续", (account ? '<p>' + esc(account.workspace) + " · " + esc(account.parent.title) + " · " + esc(account.parent.id.slice(-8)) + '</p>' +
    '<p>本机待传 ' + status.pending + ' 项。同步会发送全部待传更改，专页成员可查看内容。写入专页后，请在另一台设备接收。</p>' +
    (issue ? '<p>' + esc(issue) + '</p>' : '') + actions + button("authorize", "重新授权原专页") + button("disconnect", "断开本机授权") :
    '<p>速记和修改先保存在本机。连接后，可在手机、电脑和 iPad 之间接续。</p>' +
    (sync.configured ? button("authorize", "使用 Notion 授权", "", "primary") :
      '<p>此环境未启用系统授权。可以继续离线使用。</p>')) + button("restore", "查看上次接收前的快照"));
}
async function handle(action, key) {
  if (action === "close") { sync.cancel(); panel.close(); return; }
  if (action === "account") return settings();
  if (action === "day") { selectedDay = key; selected = ""; return render(); }
  if (action === "search") {
    sheet("查找事项和笔记", '<input id="query" autofocus type="search" placeholder="输入标题或正文" aria-label="搜索内容"><div id="results"></div>');
    return;
  }
  if (action === "search-task" || action === "search-note") {
    panel.close();
    tab = action === "search-note" ? "notes" : quick(byId(workspace.data.tasks, key)) ? "inbox" : "tasks";
    selected = key;
    return render();
  }
  if (action === "node-menu") {
    const { items, index, node, parent } = locate(findTask().nodes, key);
    return sheet(node.title, button("node-edit", "编辑节点", key) + button("child", "添加下级节点", key) +
      (index ? button("up", "上移", key) + button("indent", "移为上一个节点的下级", key) : "") +
      (index < items.length - 1 ? button("down", "下移", key) : "") + (parent ? button("outdent", "移到上一级", key) : ""));
  }
  if (action === "node-edit" || action === "child") {
    const node = action === "node-edit" ? locate(findTask().nodes, key).node : null;
    return sheet(node ? "编辑节点" : "添加下级节点", '<form data-form="' + action + '" data-id="' + esc(key) + '"><input autofocus aria-label="节点标题" required name="title" value="' +
      esc(node?.title) + '"><textarea name="text" aria-label="节点说明">' + esc(node?.note) + '</textarea><button class="primary">保存节点</button></form>');
  }
  if (["up","down","indent","outdent"].includes(action)) {
    return edit((data,task) => { task.updatedAt = stamp(); moveBranch(task, key, action); });
  }
  if (action === "conflicts" || action === "compare") {
    const { conflicts } = await sync.status(workspace.data);
    if (action === "conflicts") return sheet("待处理冲突", conflicts.map(record => button("compare",
      record.variants.find(variant => variant.value?.title)?.value.title || "查看版本差异", record.id)).join(""));
    comparing = byId(conflicts, key);
    if (!comparing) return settings();
    return sheet("比较冲突版本", "<p>选择整份内容，两份原始版本都保留在冲突记录中。</p>" +
      comparing.variants.map((variant, index) => {
        const item = variant.value;
        const summary = item ? [item.title, item.description, item.conclusion, item.notes, item.memo, item.blockedReason,
          item.plannedDate, ...flatten(item.nodes).map(({ node }) => node.title)].filter(Boolean).join("\n") : "删除此项";
        return '<article><h2>版本 ' + (index + 1) + '</h2><p class="text">' + esc(summary) + '</p>' +
          '<details><summary>查看全部字段</summary><p class="text">' + esc(JSON.stringify(item, null, 2)) + '</p></details>' +
          button("choose", "选择版本 " + (index + 1), String(index)) + '</article>';
      }).join(""));
  }
  if (action === "choose" && comparing) return sheet("确认保留版本 " + (Number(key) + 1),
    "<p>将更新本机与专页，并保存当前工作区快照。期间发生的新修改会使本次选择失效。</p>" +
    button("resolve", "确认并同步", key, "primary") + button("compare", "返回比较", comparing.id));
  if (action === "resolve" && comparing && ["0", "1"].includes(key)) {
    const choice = { id: comparing.id, version: comparing.version, choice: Number(key) };
    comparing = null;
    await sync.runSync(workspace, "resolve", job.signal, choice);
    render();
    await settings();
    return say("已确认冲突结果，其他设备接收后生效。");
  }
  if (action === "create") return newEntry();
  if (action === "select" || action === "note" || action === "back") {
    if (action === "note") tab = "notes";
    selected = key;
    render();
    return;
  }
  if (action === "conclusion") return sheet("写结论", '<p>记录判断后仍可继续处理。发回电脑需要再同步。</p><form data-form="conclusion"><textarea name="text" aria-label="结论" rows="6">' +
    esc(findTask().conclusion) + '</textarea><button class="primary">保存结论</button><button class="sub" value="desktop">保存并交给电脑</button></form>');
  if (action === "finish" && findTask()?.status !== "done") {
    const task = findTask(), count = flatten(task.nodes).filter(entry => entry.node.status !== "done").length;
    return sheet("完成检查", "<p>" + (count ? "还有 " + count + " 个节点未完成，原进度会保留。" : "全部节点已处理。") +
      (task.conclusion ? "" : "尚未填写结论。") + "</p>" + button("conclusion","先写结论") + button("finish-confirm","直接完成"));
  }
  if (action === "edit-task") {
    const task = findTask();
    return sheet(quick(task) ? "编辑速记" : "编辑事项", '<form data-form="edit-task"><input name="title" required aria-label="标题" value="' +
      esc(task.title) + '"><textarea name="text" aria-label="补充内容" rows="6">' + esc(quick(task) && task.notes || task.description) +
      '</textarea><button class="primary">保存到本机</button></form>');
  }
  if (action === "edit") return sheet("编辑正文", '<form data-form="edit"><textarea name="text" aria-label="正文" rows="12">' +
    esc(byId(workspace.data.knowledgeDocuments, selected).notes) + '</textarea><button class="primary">保存</button></form>');
  if (action === "file") {
    const choices = workspace.data.tasks.filter(task => task.id !== selected && !quick(task) && task.status !== "done" && task.kind !== "light");
    return sheet("归入已有处理流", '<p>速记将转为所选事项的下一步，原文保留在最近删除中。</p>' +
      (choices.map(task => button("file-to", task.title, task.id)).join("") || "<p>请先新建一个事项。</p>"));
  }
  if (action === "handoff") return sheet("交给其他设备", "<p>将位置保存在这条事项中，待同步后在目标设备接收。</p>" +
    button("send", "电脑", "desktop") + button("send", "iPad", "tablet") + button("send", "手机", "phone"));
  if (action === "restore") {
    const point = await load("snapshot");
    if (!point) return say("暂无可用快照");
    return sheet("恢复本机快照", "<p>快照包含 " + point.tasks.length + " 项事项。恢复会替换当前工作区并暂停连接，当前内容会留作下一份快照。</p>" + button("restore-confirm","恢复并暂停连接"));
  }
  if (action === "restore-confirm") {
    const point = await load("snapshot");
    if (account) await sync.disconnect();
    account = null;
    await saveWorkspace(workspace.data, point);
    workspace.data = point;
    selected = "";
    panel.close();
    render();
    return say("已恢复到本机。重新连接前请核对差异。");
  }
  if (action === "disconnect") return sheet("断开此设备？", "<p>待传和未确认记录仍在本机，重新连接原专页后可核对。Notion 副本保留。在 Notion 中移除连接可能影响其他设备。</p>" + button("forget", "断开"));
  if (action === "forget") { await sync.disconnect(); account = null; panel.close(); return render(); }
  if (action === "authorize") {
    say("请在系统授权窗口完成登录");
    const pages = await sync.authorize(job.signal);
    return sheet("选择专页", pages.map(p => button("plan", p.title + " · " + p.id.slice(-8), p.id)).join("") || "<p>请先授权 Loop 访问专页。</p>");
  }
  if (action === "plan") {
    const plan = await sync.plan(key, workspace.data, job.signal), s = plan.summary;
    return sheet("首次同步预览", "<p>" + esc(plan.workspace + " · " + plan.parent.title + " · " + key.slice(-8)) +
      "</p><p>预计上传 " + s.uploads + " 项，下载 " + s.downloads + " 项。涉及删除 " + s.deletions + " 项，可能冲突 " + s.conflicts +
      " 项。</p><p>包括事项、速记、处理树、今日安排、模板、笔记、历史和回收站。专页成员可查看内容。请先更新其他设备。</p>" +
      "<p>Loop 无法列出全部授权，请核对专页及子页面的共享范围。</p>" +
      (s.protectedCount ? "<p>有 " + s.protectedCount + " 项含本机路径或疑似凭证。请修正后重新预览。</p>" : button("bind","保存快照并连接")));
  }
  if (action === "bind") {
    account = await sync.bind(workspace.data, job.signal);
    render();
    return settings();
  }
  if (["sync","verify","receive","resume","replan"].includes(action)) {
    say("正在核对原专页…");
    const result = await sync.runSync(workspace, action, job.signal);
    render();
    if (panel.open) await settings();
    say(result.verified ? "已核对。新改动仍保存在本机，请再同步。" : "已上传 " + result.pushed + " 项，接收 " +
      result.pulled + " 项，待传 " + result.pending + " 项。" + (result.conflicts ? "请比较冲突版本。" : ""));
    return;
  }
  await edit((data, task) => {
    const at = stamp();
    task.updatedAt = at;
    if (action === "file-to") {
      const dest = byId(data.tasks, key);
      addNode(dest, task.notes || [task.title, task.description, task.memo].filter(Boolean).join("\n"));
      data.tasks = data.tasks.filter(t => t !== task);
      data.recentlyDeleted.push({ id: id(), kind: "quick", objectId: task.id, deletedAt: at, transactionId: id(), record: task, groupId: task.groupId, position: task.order || 1 });
      for (const plan of data.dayPlans) plan.focus = [...new Set(plan.focus.map(item => item === task.id ? dest.id : item))];
    } else if (action === "send") {
      task.continuation = { at, target: key, nodeId: closure.nextActionNode(task)?.id || "", noteId: "" };
    } else if (action === "finish" || action === "finish-confirm") {
      task.status = task.status === "done" ? "active" : "done";
      task.resolvedAt = task.status === "done" ? at : "";
    } else if (action === "focus") {
      let plan = byId(data.dayPlans, today());
      if (!plan) { plan = { id: today(), focus: [], slots: [] }; data.dayPlans.push(plan); }
      plan.focus = plan.focus.includes(task.id) ? plan.focus.filter(t => t !== task.id) : [...plan.focus, task.id];
    } else {
      const node = flatten(task.nodes).find(entry => entry.node.id === key).node;
      if (action === "next") closure.toggleNextAction(task, node);
      if (action === "done") {
        node.status = node.status === "done" ? "todo" : "done";
        node.completedAt = node.status === "done" ? at : "";
        node.updatedAt = node.statusChangedAt = at;
        closure.setNextActions(task, closure.nextActions(task).map(n => n.id));
      }
    }
  });
  if (action === "file-to") { selected = key; tab = "tasks"; render(); }
}
const messages = {
  NOTION_CONFLICT_STALE: "内容已有变化。请先同步，再比较最新版本。",
  NOTION_STORAGE_INVALID: "本机工作区与原授权不匹配。已暂停同步，请重新授权并核对预览。",
  NOTION_CREDENTIAL_UNREADABLE: "系统凭证不可用。请解锁设备后重试。",
  NOTION_RECORD_DAMAGED: "专页中的记录不完整，已停止接收。本机内容保留。",
  NOTION_REQUEST_BLOCKED: "Notion 已限制此连接，已暂停发送。请恢复访问后再核对。",
  NOTION_CREATE_RETRY: "尚未找到上次写入的证据，请稍后只核对结果。",
  NOTION_BINDING_MISMATCH: "工作区或专页与原连接不符，已暂停。",
  NOTION_UNAUTHORIZED: "请重新授权原专页。",
  NOTION_FORBIDDEN: "请核对原专页权限，待传内容仍在本机。",
  NOTION_NOT_FOUND: "专页不可访问，未删除本机内容。",
  NOTION_BATCH_INCOMPLETE: "另一台设备还没传完，请在发送设备补齐。",
  NOTION_BATCH_STALE: "原文已修改，请先核对待传内容。",
  NOTION_RESUME_REQUIRED: "还有未完成的内容，请补齐并核对。",
  NOTION_LOCAL_LINK: "请在本机移除绝对路径或疑似凭证后重新核对。",
  NOTION_STORAGE_FULL: "本机存储空间不足，请释放空间后重试。尚未确认的记录仍需核对。",
  NOTION_ROW_MOVED: "记录已移出原同步表，请先恢复原位置。",
  NOTION_EXCESS_ACCESS: "检测到专页以外的访问权限。请缩小 Notion 授权范围后再连接。",
  NOTION_PREVIEW_CHANGED: "内容已变化，请重新授权并核对预览。",
  NOTION_RATE_LIMITED: "请求过于频繁，请稍后再试。"
};
async function perform(callback) {
  if (!ready || busy) return;
  busy = true;
  job = new AbortController();
  try { await callback(); }
  catch (error) {
    if (error.name === "QuotaExceededError") return say(messages.NOTION_STORAGE_FULL);
    if (account && panel.open && !panel.querySelector("form")) await settings().catch(() => {});
    say(job.signal.aborted ? "已暂停，待传内容仍在本机。" : messages[error.code] || "操作未完成，请核对网络及存储后重试。");
  }
  finally { busy = false; job = null; }
}
panel.addEventListener("close", () => {
  if (!panel.open) {
    panel.replaceChildren();
    comparing = null;
    clearTimeout(retryTimer);
  }
});
panel.addEventListener("cancel", () => { job?.abort(); sync.cancel(); });
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (busy && button.dataset.action === "close") { job.abort(); sync.cancel(); return; }
  if (button.dataset.tab && !busy) { tab = button.dataset.tab; if (tab === "today") selectedDay = today(); selected = ""; render(); }
  else if (button.dataset.action) void perform(() => handle(button.dataset.action, button.dataset.key || ""));
});
document.addEventListener("change", event => {
  if (event.target.id === "date" && closure.followUpDate(event.target.value)) {
    selectedDay = event.target.value;
    selected = "";
    render();
  }
});
document.addEventListener("input", event => {
  if (event.target.id !== "query") return;
  const query = event.target.value.trim().toLowerCase();
  const hits = [];
  if (query) for (const [type, items] of [["task", workspace.data.tasks], ["note", workspace.data.knowledgeDocuments]]) {
    for (const item of items) {
      if ([item.title,item.description,item.notes,item.conclusion,item.memo].some(field => typeof field === "string" && field.toLowerCase().includes(query)))
        hits.push(button("search-" + type, item.title || "未命名", item.id, "row"));
    }
  }
  panel.querySelector("#results").innerHTML = hits.join("") || (query ? "<p>无匹配内容</p>" : "");
});
document.addEventListener("submit", event => { event.preventDefault(); void perform(() => submit(event.target, event.submitter?.value)); });
async function start() {
  workspace.data = await load("workspace") || blank();
  try { account = await sync.initialize(workspace.data); }
  catch (error) { say(messages[error.code] || "无法读取系统凭证，请解锁后重试。"); }
  mountNavigation();
  matchMedia("(min-width:760px)").addEventListener("change", () => { if (!panel.open && !busy) render(); });
  ready = true;
  render();
}
start().catch(() => say("无法打开本机存储，已暂停写入。"));
