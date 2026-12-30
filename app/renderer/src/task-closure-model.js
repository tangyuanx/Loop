(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.LoopTaskClosure = factory();
})(globalThis, function () {
  const fields = ["nextActionNodeIds", "nextActionNodeId", "blockedReason", "blockedFollowUpAt", "blockedFollowUpTime", "plannedDate"];
  const text = value => typeof value === "string" ? value : "";

  // A date-only value stays on the same calendar day across time zones.
  function followUpDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
  }

  // Keep the legacy scalar as the most recently marked, still-open node.
  function timeOfDay(value) {
    return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : "";
  }

  function followDue(task, day) {
    return Boolean(task.tags?.blocked && task.blockedFollowUpAt && task.blockedFollowUpAt <= day && task.status !== "done");
  }

  // Used by both the wrap-up preview and the saved transaction.
  function wrapFields(task, mode, date, day) {
    const fields = { tags: { ...task.tags, today: false }, plannedDate: "" };
    if (mode === "wait") {
      fields.tags.blocked = true;
      fields.blockedFollowUpAt = date;
      fields.blockedFollowUpTime = "";
    } else if (mode === "tomorrow" || mode === "date") {
      fields.plannedDate = date;
      // An independently scheduled future follow-up must not be brought forward.
      if (date > day && followDue(task, day)) fields.blockedFollowUpAt = date;
    }
    return fields;
  }

  function normalizeSlots(entries) {
    const ids = new Set();
    return (Array.isArray(entries) ? entries : []).flatMap(entry => {
      const id = text(entry?.id).trim();
      const title = text(entry?.title).trim();
      const start = timeOfDay(entry?.start);
      const end = timeOfDay(entry?.end);
      if (!id || ids.has(id) || !title || !start || !end || start >= (end === "00:00" ? "24:00" : end)) return [];
      ids.add(id);
      return [{ id, title, start, end }];
    });
  }

  // Each connected cluster uses its own column count. Touching intervals
  // reuse the same column and do not squeeze the next independent cluster.
  function agendaColumns(entries) {
    const minute = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const sorted = entries.map(entry => ({ ...entry, from: minute(entry.start), to: minute(entry.end) || 1440 }))
      .sort((a, b) => a.from - b.from || b.to - a.to);
    let ends = [], first = 0, until = 0;
    function finish(index) {
      while (first < index) sorted[first++].columns = ends.length;
      ends = [];
    }
    sorted.forEach((slot, index) => {
      if (slot.from >= until) finish(index);
      const free = ends.findIndex(end => end <= slot.from);
      slot.column = free < 0 ? ends.length : free;
      ends[slot.column] = slot.to;
      until = Math.max(until, slot.to);
    });
    finish(sorted.length);
    return sorted;
  }

  function normalizeDayPlans(plans) {
    const days = new Set();
    return (Array.isArray(plans) ? plans : []).flatMap(plan => {
      const id = followUpDate(plan?.id);
      if (!id || days.has(id)) return [];
      days.add(id);
      const ids = Array.isArray(plan.focus) ? plan.focus : [];
      return [{ id, focus: [...new Set(ids.filter(id => typeof id === "string" && id.trim()))],
        folded: plan.folded === true, ...(Array.isArray(plan.slots) ? { slots: normalizeSlots(plan.slots) } : {}) }];
    });
  }

  function nextActions(task) {
    const ids = Array.isArray(task.nextActionNodeIds) ? task.nextActionNodeIds : [task.nextActionNodeId];
    if (!ids.some(Boolean)) return [];
    const open = new Map();
    function visit(nodes) {
      for (const node of nodes || []) {
        if (node.status !== "done" && node.id) open.set(node.id, node);
        visit(node.children);
      }
    }
    visit(task.nodes);
    return [...new Set(ids)].map(id => open.get(id)).filter(Boolean);
  }

  function nextActionNode(task) {
    return nextActions(task).at(-1) || null;
  }

  function setNextActions(task, ids) {
    const valid = nextActions({ ...task, nextActionNodeIds: ids }).map(node => node.id);
    task.nextActionNodeId = valid.at(-1) || "";
    task.nextActionNodeIds = valid;
  }

  function marked(task, node) {
    return node.status !== "done" && (Array.isArray(task.nextActionNodeIds)
      ? task.nextActionNodeIds.includes(node.id) : task.nextActionNodeId === node.id);
  }

  function normalizeFields(task) {
    // Missing legacy fields and explicit clears have different sync semantics.
    const result = {};
    if (Array.isArray(task.nextActionNodeIds)) {
      result.nextActionNodeIds = nextActions(task).map(node => node.id);
      result.nextActionNodeId = result.nextActionNodeIds.at(-1) || "";
    }
    else if (Object.hasOwn(task, "nextActionNodeId")) result.nextActionNodeId = nextActionNode(task)?.id || "";
    if (Object.hasOwn(task, "blockedReason")) result.blockedReason = text(task.blockedReason).trim();
    if (Object.hasOwn(task, "blockedFollowUpAt")) result.blockedFollowUpAt = followUpDate(task.blockedFollowUpAt);
    if (Object.hasOwn(task, "blockedFollowUpTime")) result.blockedFollowUpTime = result.blockedFollowUpAt ? timeOfDay(task.blockedFollowUpTime) : "";
    if (Object.hasOwn(task, "plannedDate")) result.plannedDate = followUpDate(task.plannedDate);
    return result;
  }

  function toggleNextAction(task, node) {
    if (!node || node.status === "done") return false;
    const ids = nextActions(task).map(item => item.id);
    setNextActions(task, ids.includes(node.id) ? ids.filter(id => id !== node.id) : [...ids, node.id]);
    return true;
  }

  function preserveMissingFields(previous, incoming) {
    if (!previous) return incoming;
    const fallback = {};
    for (const key of fields) {
      if (!Object.hasOwn(incoming, key) && Object.hasOwn(previous, key)) fallback[key] = previous[key];
    }
    if (!Object.hasOwn(incoming, "nextActionNodeIds") && Object.hasOwn(incoming, "nextActionNodeId")
        && incoming.nextActionNodeId !== previous.nextActionNodeId) delete fallback.nextActionNodeIds;
    const task = { ...fallback, ...incoming };
    return { ...task, ...normalizeFields(task) };
  }

  // Only the stable business IDs cross devices. Never send view history,
  // file paths, selections or the device's scroll / keyboard state.
  function continuation(task) {
    const place = task?.continuation;
    if (!place || !["desktop", "phone", "tablet"].includes(place.target) ||
        typeof place.at !== "string" || !Number.isFinite(Date.parse(place.at))) return null;
    return { target: place.target, at: place.at, nodeId: text(place.nodeId), noteId: text(place.noteId) };
  }

  function nextActionSummary(task) {
    const nodes = nextActions(task);
    if (nodes.length > 1) return `${nodes.length} 项 · ${text(nodes[0].title).trim()}`;
    return text(nodes[0]?.title).replace(/\s+/g, " ").trim();
  }

  function blockedContext(task) {
    const reason = text(task.blockedReason).replace(/\s+/g, " ").trim();
    const date = followUpDate(task.blockedFollowUpAt);
    return [reason, date && `跟进 ${date}${timeOfDay(task.blockedFollowUpTime) ? " " + task.blockedFollowUpTime : ""}`].filter(Boolean).join(" · ");
  }

  function markdownInline(value) {
    return text(value).replace(/\s+/g, " ").trim().replace(/[\\*`_~\[\]<>!|&#]/g, "\\$&");
  }

  function ordered(nodes) {
    return [...(nodes || [])].sort((a, b) => a.order - b.order);
  }

  function appendConclusion(lines, value, indent) {
    const conclusion = text(value).trim().split(/\r?\n/);
    lines.push(`${indent}- 结论：${conclusion[0]}`, ...conclusion.slice(1).map(line => `${indent}  ${line}`));
  }

  function buildSubtreeMarkdown(root, statusLabel) {
    const lines = [`# ${markdownInline(root.title) || "未命名节点"}`, ""];
    function append(node, depth) {
      const indent = "  ".repeat(depth);
      const title = markdownInline(node.title) || "未命名节点";
      lines.push(`${indent}- [${node.status === "done" ? "x" : " "}] ${title}（${markdownInline(statusLabel(node.status))}）`);
      if (text(node.conclusion).trim()) appendConclusion(lines, node.conclusion, indent + "  ");
      for (const child of ordered(node.children)) append(child, depth + 1);
    }
    append(root, 0);
    return lines.join("\n") + "\n";
  }

  const STALE_DAYS = 14;

  function reviewOpenItem(task, { blocked, overdue, pending, latest, today }) {
    const staleSince = new Date(today);
    staleSince.setDate(staleSince.getDate() - STALE_DAYS);
    return { task, blocked, overdue, pending, missing: !text(task.conclusion).trim(),
      stale: latest > 0 && latest <= staleSince.getTime() };
  }

  function buildReviewMarkdown(data, { metrics, closed, open }, { groupTitle, shortDate, dayKey }) {
    const lines = [`# Loop ${data.period}复盘（${data.dates}）`, ""];
    if (metrics) lines.push("## 核心指标", `- 已闭环任务：${data.done.length} 个`, `- 已完成节点：${data.doneNodes} 个`,
      `- 已写下结论：${data.doneConclusions} 条（${data.coverage}% 有结论）`, `- 卡住或逾期：${data.stuckCount} 个`, "");
    if (closed) {
      lines.push("## 已闭环结论");
      for (const { task, date, nodeConclusions = [] } of data.done) {
        lines.push(`- **${markdownInline(task.title)}**（${markdownInline(groupTitle(task.groupId))} · ${shortDate(date)}）`);
        appendConclusion(lines, text(task.conclusion).trim() || "暂无结论", "  ");
        for (const node of nodeConclusions) {
          lines.push(`  - ${markdownInline(node.title) || "未命名节点"}`);
          appendConclusion(lines, node.conclusion, "    ");
        }
      }
      if (!data.done.length) lines.push("- 本周期暂无已闭环任务");
      lines.push("");
    }
    if (open) {
      const blockers = data.open.filter(item => item.blocked);
      lines.push("## 当前卡住");
      for (const { task } of blockers) {
        const reason = markdownInline(task.blockedReason) || "未填写原因";
        const followUp = followUpDate(task.blockedFollowUpAt);
        lines.push(`- **${markdownInline(task.title)}**：${reason}${followUp ? `（跟进 ${followUp}）` : ""}`);
      }
      if (!blockers.length) lines.push("- 没有卡住的任务");
      lines.push("", "## 尚未闭环项");
      for (const { task, blocked, overdue, pending, missing, stale } of data.open) {
        const why = [blocked && "卡住", overdue && "逾期", pending && `${pending} 待确认`,
          stale && `停滞 ${STALE_DAYS} 天以上`, missing && "缺结论"].filter(Boolean);
        lines.push(`- [ ] **${markdownInline(task.title)}**${why.length ? `（${why.join(" · ")}）` : ""}`);
      }
      if (!data.open.length) lines.push("- 没有尚未闭环项");
      lines.push("");
    }
    lines.push(`— 由 Loop 自动生成 · ${dayKey(data.today)}`);
    return lines.join("\n");
  }

  function splitLines(text) {
    return text.split(/\r?\n/).map(line => line.trim()
      .replace(/^(?:(?:[-*+]\s+)?\[[ xX]\]\s+|(?:[-*+•]|\d+[.、)])\s+)/, "").trim()).filter(Boolean);
  }

  return { continuation, timeOfDay, normalizeSlots, agendaColumns, followDue, wrapFields, normalizeDayPlans, splitLines, nextActions, setNextActions, marked, followUpDate, nextActionNode, normalizeFields, toggleNextAction, preserveMissingFields,
    nextActionSummary, blockedContext, buildSubtreeMarkdown, reviewOpenItem, buildReviewMarkdown };
});
