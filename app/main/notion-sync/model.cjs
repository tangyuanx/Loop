const { createHash } = require("node:crypto");

const collections = Object.freeze({
  task: "tasks", group: "taskGroups", state: "nodeStates",
  note: "knowledgeDocuments", archive: "recentlyDeleted", history: "taskActivity",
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

function portableRecord(kind, value) {
  if (kind === "task" || kind === "note") {
    const { activeKnowledgeId, knowledgeNoteIds, ...portable } = value;
    return { ...portable, knowledgeNote: portableNote(portable.knowledgeNote) };
  }
  if (kind === "archive") {
    const { sourcePath, ...record } = value;
    if (record.knowledgeNote) record.knowledgeNote = portableNote(record.knowledgeNote);
    if (value.record && ["task", "quick", "note"].includes(value.kind)) {
      record.record = portableRecord(value.kind === "note" ? "note" : "task", value.record);
    }
    if (Array.isArray(value.members)) {
      record.members = value.members.map(member => ({ ...member, record: portableRecord("task", member.record) }));
    }
    return record;
  }
  return value;
}

function collect(data) {
  const records = new Map();
  for (const [kind, field] of Object.entries(collections)) {
    for (const value of data?.[field] || []) {
      if (typeof value?.id !== "string" || !value.id) continue;
      records.set(syncKey(kind, value.id), { kind, id: value.id, value: portableRecord(kind, value) });
    }
  }
  return records;
}

function validRecord(record) {
  return kinds.has(record?.kind) && typeof record.id === "string" && record.id.length > 0
    && (record.value === null || (record.value && typeof record.value === "object"
      && !Array.isArray(record.value) && record.value.id === record.id));
}

function tombstone(record) {
  return { kind: record.kind, id: record.id, value: null };
}

function conflictRecord(previous, local, remote) {
  const variants = [local, remote].sort((a, b) => digest(a).localeCompare(digest(b)));
  const id = digest({ previous, variants });
  return { kind: "conflict", id, value: { id, previous, variants } };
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
  for (const record of changes) {
    if (!collections[record.kind]) continue;
    if (!changesByKind.has(record.kind)) changesByKind.set(record.kind, new Map());
    changesByKind.get(record.kind).set(record.id, record);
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
        values.set(id, (kind === "task" || kind === "note") ? preserveLocalNote(local, value) : value);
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
  const original = collect(base);
  const edited = collect(submitted);
  const latest = collect(current);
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
