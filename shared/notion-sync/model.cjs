const { createHash } = require("node:crypto");
const { syncError } = require("./error.cjs");
const { continuation } = require("./continuation.cjs");
const { preserveMissingFields, normalizeDayPlans } = require("../../app/renderer/src/task-closure-model.js");

const collections = Object.freeze({
  task: "tasks", group: "taskGroups", state: "nodeStates",
  note: "knowledgeDocuments", archive: "recentlyDeleted", history: "taskActivity",
  plan: "dayPlans", template: "taskTemplates",
});
const kinds = new Set([...Object.keys(collections), "conflict"]);
const syncKey = (kind, id) => kind + ":" + id;
const digest = value => createHash("sha256").update(JSON.stringify(canonical(value)) ?? "undefined").digest("hex");

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function portableNote(note) {
  if (!note) return note;
  const { filePath, documentState, dirty, lastSavedHash, lastSavedMtime, cursorPosition, scrollPosition, lastOpenedAt, ...portable } = note;
  return portable;
}

function portableRecord(kind, value, { legacy = false } = {}) {
  if (kind === "plan") {
    const [plan] = normalizeDayPlans([value]);
    if (!plan) throw syncError("NOTION_RECORD_DAMAGED");
    return { id: plan.id, focus: plan.focus, slots: plan.slots || [] };
  }
  if (kind === "template") {
    const [template] = require("../../app/renderer/src/task-template-model.js").normalize([value]);
    if (!template) throw syncError("NOTION_RECORD_DAMAGED");
    return template;
  }
  if (kind === "task" || kind === "note") {
    const { activeKnowledgeId, knowledgeNoteIds, ...portable } = value;
    if (Object.hasOwn(portable, "continuation")) portable.continuation = continuation(portable);
    if (kind === "task" && !legacy && Array.isArray(knowledgeNoteIds)) portable.knowledgeNoteIds = knowledgeNoteIds;
    return { ...portable, knowledgeNote: portableNote(portable.knowledgeNote) };
  }
  if (kind === "archive") {
    const { sourcePath, ...record } = value;
    if (record.knowledgeNote) record.knowledgeNote = portableNote(record.knowledgeNote);
    if (value.record && ["task", "quick", "note"].includes(value.kind)) {
      record.record = portableRecord(value.kind === "note" ? "note" : "task", value.record, { legacy });
    }
    if (Array.isArray(value.members)) {
      record.members = value.members.map(member => ({ ...member, record: portableRecord("task", member.record, { legacy }) }));
    }
    return record;
  }
  return value;
}

function withLocalTaskFields(local, incoming) {
  const task = preserveMissingFields(local, incoming);
  return !Array.isArray(task.knowledgeNoteIds) && Array.isArray(local?.knowledgeNoteIds)
    ? { ...task, knowledgeNoteIds: local.knowledgeNoteIds } : task;
}

function collect(data, { extended = false } = {}) {
  const records = new Map();
  for (const [kind, field] of Object.entries(collections)) {
    if (!extended && ["plan", "template"].includes(kind)) continue;
    for (const value of data?.[field] || []) {
      if (typeof value?.id !== "string" || !value.id) continue;
      const portable = portableRecord(kind, value);
      if (!extended && kind === "task") delete portable.continuation;
      records.set(syncKey(kind, value.id), { kind, id: value.id, value: portable });
    }
  }
  return records;
}

function validRecord(record) {
  if (!kinds.has(record?.kind) || typeof record.id !== "string" || !record.id) return false;
  const { id, kind, value } = record;
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value) || value.id !== id) return false;
  if (kind === "conflict") {
    const { variants, previous } = value;
    if (!Array.isArray(variants) || variants.length !== 2 || digest({ previous, variants }) !== id) return false;
    return [...variants, ...(previous ? [previous] : [])].every(item => item?.kind !== "conflict" && validRecord(item)
      && item.id === variants[0].id && item.kind === variants[0].kind
      && (!item.value || digest(portableRecord(item.kind, item.value)) === digest(item.value)));
  }
  if (kind === "task") {
    if (value.knowledgeNoteIds != null && (!Array.isArray(value.knowledgeNoteIds) ||
      value.knowledgeNoteIds.some(key => typeof key !== "string"))) return false;
    const seen = new Set();
    const lists = [value.nodes ?? []];
    while (lists.length) {
      const nodes = lists.pop();
      if (!Array.isArray(nodes)) return false;
      for (const node of nodes) {
        if (typeof node?.id !== "string" || !node.id || seen.has(node.id)) return false;
        seen.add(node.id);
        if (node.children != null) lists.push(node.children);
      }
    }
  }
  return true;
}

function tombstone(record) {
  return { kind: record.kind, id: record.id, value: null };
}

function conflictRecord(previous, local, remote, remoteRevision) {
  const variants = [local, remote].sort((a, b) => digest(a).localeCompare(digest(b)));
  const id = digest({ previous, variants });
  return { kind: "conflict", id, value: { id, previous, variants,
    ...(remoteRevision ? { observed: { remote: digest(remote), revision: remoteRevision } } : {}) } };
}

function preserveLocalNote(local, incoming) {
  if (!incoming.knowledgeNote || !local) return incoming;
  const { filePath, documentState, dirty, lastSavedHash, lastSavedMtime, cursorPosition, scrollPosition, lastOpenedAt } = local.knowledgeNote || {};
  return {
    ...incoming,
    ...(local.activeKnowledgeId ? { activeKnowledgeId: local.activeKnowledgeId } : {}),
    knowledgeNote: {
      ...incoming.knowledgeNote,
      ...(filePath ? { filePath, lastSavedHash, lastSavedMtime,
        ...(local.notes === incoming.notes ? { documentState, dirty } : { documentState: "DIRTY", dirty: true }) } : {}),
      cursorPosition, scrollPosition, lastOpenedAt,
    },
  };
}

function preserveArchive(local, incoming) {
  if (!local) return incoming;
  const result = { ...incoming };
  if (incoming.record && ["task", "quick", "note"].includes(incoming.kind)) {
    const record = incoming.kind === "note" ? incoming.record : withLocalTaskFields(local.record, incoming.record);
    result.record = preserveLocalNote(local.record, record);
  }
  if (Array.isArray(incoming.members)) {
    const members = new Map((local.members || []).map(member => [member.record?.id, member.record]));
    result.members = incoming.members.map(member => {
      const prior = members.get(member.record?.id);
      return { ...member, record: preserveLocalNote(prior, withLocalTaskFields(prior, member.record)) };
    });
  }
  if (local.sourcePath && incoming.kind === "note") result.sourcePath = local.sourcePath;
  return result;
}

function createArchive(removed, stamp) {
  const { kind, id, value } = removed;
  if (!value || !["task", "group", "note"].includes(kind)) return null;
  const archiveId = "notion-" + digest({ ...removed, value: portableRecord(kind, value) });
  const common = { id: archiveId, objectId: id, deletedAt: stamp, transactionId: archiveId };
  if (kind === "task") return { ...common, kind: value.captureSource === "today-widget" ? "quick" : "task",
    record: value, groupId: value.groupId, position: value.order };
  if (kind === "note") return { ...common, kind, title: value.title, body: value.notes,
    ownerTaskId: value.creatorTaskId, knowledgeNote: value.knowledgeNote, record: value };
  return { ...common, kind, title: value.title, groupId: id, groupOrder: value.order, policy: "keep" };
}

function applyRecords(data, changes, { archive = false, archiveTimes = new Map(), now = new Date().toISOString() } = {}) {
  const result = { ...data };
  const changesByKind = new Map();
  const createdArchives = [];
  const restored = new Set();
  const archivedTasks = new Map();
  for (const record of changes) {
    if (!Object.hasOwn(collections, record.kind)) continue;
    if (!changesByKind.has(record.kind)) changesByKind.set(record.kind, new Map());
    const incoming = record.value ? { ...record, value: portableRecord(record.kind, record.value) } : record;
    changesByKind.get(record.kind).set(record.id, incoming);
  }
  if (archive && changesByKind.has("task")) {
    for (const entry of data.recentlyDeleted || []) {
      const records = entry.kind === "group" ? (entry.members || []).map(member => member.record)
        : ["task", "quick"].includes(entry.kind) ? [entry.record] : [];
      for (const record of records) if (record?.id && !archivedTasks.has(record.id)) archivedTasks.set(record.id, record);
    }
  }
  for (const [kind, edits] of changesByKind) {
    const field = collections[kind];
    const values = new Map((result[field] || []).map(value => [value.id, value]));
    for (const { id, value } of edits.values()) {
      const local = values.get(id);
      if (value === null) {
        if (archive && local) {
          const entry = createArchive({ kind, id, value: local }, archiveTimes.get(syncKey(kind, id)) || now);
          if (entry) createdArchives.push(entry);
        }
        values.delete(id);
      } else {
        if (archive && !local) restored.add(syncKey(kind, id));
        if (kind === "task") {
          const prior = local || archivedTasks.get(id);
          values.set(id, preserveLocalNote(prior, withLocalTaskFields(prior, value)));
        } else if (kind === "plan") {
          values.set(id, { ...portableRecord(kind, value), folded: local?.folded === true });
        } else if (kind === "template") values.set(id, portableRecord(kind, value));
        else if (kind === "note") values.set(id, preserveLocalNote(local, value));
        else if (kind === "archive") values.set(id, preserveArchive(local, value));
        else values.set(id, value);
      }
    }
    result[field] = [...values.values()];
    if (kind === "history") result[field].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  }
  if (createdArchives.length || restored.size) {
    const existing = new Map((result.recentlyDeleted || []).map(value => [value.id, value]));
    for (const entry of createdArchives) {
      const hasEquivalent = [...existing.values()].some(other => other.objectId === entry.objectId && other.kind === entry.kind);
      if (!hasEquivalent) existing.set(entry.id, entry);
    }
    for (const entry of existing.values()) {
      const kind = entry.kind === "quick" ? "task" : entry.kind;
      if (entry.id.startsWith("notion-") && restored.has(syncKey(kind, entry.objectId))) existing.delete(entry.id);
    }
    result.recentlyDeleted = [...existing.values()];
  }
  // Deleting a group on Notion has the same effect as keeping its tasks in Loop.
  // Otherwise workspace normalization would synthesize an unnamed group with the same ID.
  const removedGroups = changesByKind.get("group");
  if (removedGroups) result.tasks = (result.tasks || []).map(task =>
    removedGroups.get(task.groupId)?.value === null ? { ...task, groupId: "" } : task);
  return result;
}

async function rebaseRenderer(base, submitted, current, preserve) {
  const original = collect(base, { extended: true });
  const edited = collect(submitted, { extended: true });
  const latest = collect(current, { extended: true });
  const takeFromDisk = [];
  for (const key of new Set([...original.keys(), ...latest.keys()])) {
    const previous = original.get(key);
    const disk = latest.get(key) || tombstone(previous);
    if (disk.kind === "history") continue;
    const local = edited.get(key) || tombstone(disk);
    if (digest(disk) === digest(previous) || digest(disk) === digest(local)) continue;
    if (digest(local.value === null ? undefined : local) !== digest(previous)) {
      await preserve(conflictRecord(previous || null, local, disk));
    } else {
      takeFromDisk.push(disk);
    }
  }
  return applyRecords(submitted, takeFromDisk);
}

module.exports = { canonical, collect, applyRecords, syncKey, digest, tombstone, validRecord, conflictRecord,
  rebaseRenderer, portableRecord };
