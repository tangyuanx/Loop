(function (root) {
  "use strict";

  const routes = new Set(["tasks", "today", "calendar", "review", "settings", "trash", "knowledge"]);
  const filters = new Set(["active", "all", "done", "blocked", "later", "today"]);
  const jumpTypes = new Set(["task", "node", "note", "resource", "quick"]);
  const string = value => typeof value === "string" ? value : "";
  const offset = value => Number.isFinite(value) ? Math.max(0, value) : 0;
  const scrollKeys = ["flow", "note", "workspace", "repository", "agenda", "review"];

  function normalizePosition(value) {
    if (!value || !routes.has(value.route)) return null;
    return {
      route: value.route,
      groupId: string(value.groupId),
      taskFilter: filters.has(value.taskFilter) ? value.taskFilter : "all",
      taskId: string(value.taskId),
      pane: ["notes", "history"].includes(value.pane) ? value.pane : "flow",
      nodeId: string(value.nodeId),
      noteId: string(value.noteId),
      resourceKey: string(value.resourceKey),
      resourceSplit: value.resourceSplit === true,
      resourceListAuto: value.resourceListAuto === true,
      listCollapsed: value.listCollapsed === true,
      month: string(value.month),
      date: string(value.date),
      scroll: Object.fromEntries(scrollKeys.map(key => [key, offset(value.scroll?.[key])])),
    };
  }

  function positionKey({ route, groupId, taskFilter, taskId, pane, nodeId, noteId, resourceKey, resourceSplit, month, date }) {
    return JSON.stringify([route, groupId, taskFilter, taskId, pane, nodeId, noteId, resourceKey, resourceSplit, month, date]);
  }

  function normalizeRecentJumps(value, exists = () => true) {
    const seen = new Set();
    const result = [];
    for (const item of Array.isArray(value) ? value : []) {
      if (!jumpTypes.has(item?.type) || !string(item.key) || !exists(item)) continue;
      const id = JSON.stringify([item.type, item.key]);
      if (seen.has(id)) continue;
      seen.add(id);
      result.push({ id, type: item.type, key: item.key });
      if (result.length === 8) break;
    }
    return result;
  }

  function createHistory(limit = 40) {
    const entries = [];
    let index = -1;
    const destination = (direction, available) => {
      for (let i = index + direction; i >= 0 && i < entries.length; i += direction) {
        if (available(entries[i])) return i;
      }
      return -1;
    };
    return {
      record(position) {
        if (entries[index] && positionKey(entries[index]) === positionKey(position)) {
          entries[index] = position;
          return;
        }
        entries.splice(++index, entries.length, position);
        if (entries.length > limit) { entries.shift(); index--; }
      },
      current: () => entries[index],
      peek: (direction, available) => entries[destination(direction, available)],
      canMove: (direction, available) => destination(direction, available) !== -1,
      move(direction, available) {
        const next = destination(direction, available);
        if (next === -1) return null;
        index = next;
        return entries[index];
      },
    };
  }

  function searchFlowNodes(nodes, query, statusLabel = () => "") {
    const keyword = query.trim().toLocaleLowerCase();
    const matches = [];
    const visit = (items, parent, level) => {
      for (const node of items) {
        const inTitle = node.title.toLocaleLowerCase().includes(keyword);
        const inBody = !inTitle && `${node.note || ""} ${node.conclusion || ""}`.toLocaleLowerCase().includes(keyword);
        if (inTitle || inBody || statusLabel(node.status).toLocaleLowerCase().includes(keyword)) matches.push({ node, parent, level, bodyMatch: inBody });
        visit(node.children || [], node, level + 1);
      }
    };
    visit(nodes, null, 1);
    return matches;
  }

  const quickNodeStatus = status => status === "todo" ? "review" : status === "done" ? "todo" : "done";

  function nextPendingNode(orderedNodes, completedId) {
    const index = orderedNodes.findIndex(node => node.id === completedId);
    const candidates = [...orderedNodes.slice(index + 1), ...orderedNodes.slice(0, Math.max(index, 0))];
    return candidates.find(node => node.status !== "done") || null;
  }

  function nextQuickNote(ids, removedIds, currentId) {
    const index = ids.indexOf(currentId);
    return [...ids.slice(index + 1), ...ids.slice(0, Math.max(index, 0))]
      .find(id => !removedIds.has(id)) || "";
  }

  const model = { normalizePosition, positionKey, normalizeRecentJumps, createHistory, searchFlowNodes, quickNodeStatus, nextPendingNode, nextQuickNote };
  if (typeof module === "object" && module.exports) module.exports = model;
  else root.LoopWorkspaceSession = model;
})(globalThis);
