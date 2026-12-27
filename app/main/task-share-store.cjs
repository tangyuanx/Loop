const { assertShare } = require('./task-share-archive.cjs');
const { readTaskActivitySummaries, findTaskActivity, recordTaskActivity, restoreTaskActivityValue } = require('./task-history.cjs');
const { rebaseRenderer } = require('./notion-sync/model.cjs');
const { preserveMissingFields } = require('../renderer/src/task-closure-model.js');

function preserveWorkspaceFields(previous, submitted) {
  if (!Array.isArray(previous?.tasks) || !Array.isArray(submitted?.tasks)) return submitted;
  const byId = new Map(previous.tasks.filter(task => task?.id).map(task => [task.id, task]));
  return {
    ...submitted,
    ...(!Object.hasOwn(submitted, "dayPlans") && Array.isArray(previous.dayPlans) ? { dayPlans: previous.dayPlans } : {}),
    ...(!Object.hasOwn(submitted, "taskTemplates") && Array.isArray(previous.taskTemplates) ? { taskTemplates: previous.taskTemplates } : {}),
    tasks: submitted.tasks.map(task => preserveMissingFields(byId.get(task?.id), task)),
  };
}

function taskShareStore({ read, write, assertWritable, now = () => new Date(), cloud }) {
  let queue = Promise.resolve();
  let revision = 0;
  let current;
  const cleanedArchiveIds = new Set();
  const cloudBases = new Map();
  const keepArchiveEntry = entry => !cleanedArchiveIds.has(String(entry.id || "").trim());
  function serialize(operation) {
    const pending = queue.then(operation);
    queue = pending.catch(() => {});
    return pending;
  }
  function verify(expected) {
    assertShare(expected === revision, 'DATA_STALE_REVISION', '任务数据已更新，请重新读取后重试。');
  }
  async function snapshot() {
    if (current === undefined) current = (await read()) ?? null;
    return current;
  }
  async function commit(previous, next, { now: stamp = now(), ...context } = {}) {
    const data = recordTaskActivity(previous, next, { now: stamp, ...context });
    const result = await write(data);
    current = result ?? data;
    cloud?.changed(previous, current);
    return result;
  }
  return {
    serialize,
    read: () => serialize(snapshot),
    readForRenderer: () => serialize(async () => {
      const data = await snapshot();
      if (!data) return data;
      const { taskActivity, ...workspace } = data;
      return { ...workspace, shareRevision: revision };
    }),
    save: (data, expected) => serialize(async () => {
      assertWritable();
      const previous = await snapshot();
      const base = cloudBases.get(expected ?? 0);
      if (!base) verify(expected ?? 0);
      if (cleanedArchiveIds.size && Array.isArray(data?.recentlyDeleted)) {
        data = { ...data, recentlyDeleted: data.recentlyDeleted.filter(keepArchiveEntry) };
      }
      if (!base) return commit(previous, preserveWorkspaceFields(previous, data), { source: "save" });
      const submitted = cloud.normalize(preserveWorkspaceFields(base, data));
      const merged = await rebaseRenderer(base, submitted, previous, cloud.preserveConflict);
      const result = await commit(previous, merged, { source: "save" });
      cloudBases.set(expected ?? 0, submitted);
      return result;
    }),
    applyCloud: (prepare, notify) => serialize(async () => {
      assertWritable();
      const previous = (await snapshot()) || cloud.normalize({});
      const next = await prepare(previous);
      if (!next) return false;
      current = await write(next) ?? next;
      cloudBases.set(revision, previous);
      if (cloudBases.size > 16) cloudBases.delete(cloudBases.keys().next().value);
      revision++;
      notify();
      return true;
    }),
    cleanRecentlyDeleted: operation => serialize(async () => {
      assertWritable();
      const result = await operation();
      if (result.removedIds.length) {
        for (const id of result.removedIds) cleanedArchiveIds.add(id);
        // Other fields in renderer autosaves are still current. Fence off
        // only these archive IDs, including payloads queued before cleanup.
        if (current) current = { ...current, recentlyDeleted: (current.recentlyDeleted || []).filter(keepArchiveEntry) };
      }
      return result;
    }),
    append: (expected, operation) => serialize(async () => {
      assertWritable();
      verify(expected ?? 0);
      const previous = (await snapshot()) || {};
      const result = await operation(previous, data => commit(previous, data, { source: "import" }));
      revision += 1;
      return { ...result, success: true, revision };
    }),
    historyFor: (taskId, beforeId) => serialize(async () => readTaskActivitySummaries(await snapshot(), taskId, beforeId)),
    historyEvent: (taskId, eventId) => serialize(async () => findTaskActivity(await snapshot(), taskId, eventId)),
    restoreHistory: payload => serialize(async () => {
      assertWritable();
      verify(payload?.revision ?? 0);
      const previous = await snapshot();
      const at = now();
      const restored = restoreTaskActivityValue(previous, payload || {}, at);
      assertShare(restored, "TASK_HISTORY_VERSION_UNAVAILABLE", "这段历史内容已无法恢复，或原节点已移入最近删除。");
      let restoredEventId;
      if (restored.next !== previous) {
        await commit(previous, restored.next, { now: at, restoredTarget: restored.receipt });
        revision += 1;
        const audit = current.taskActivity?.at(-1);
        if (audit?.kind === "restored-version" && audit.targetId === restored.receipt.targetId) restoredEventId = audit.id;
      }
      return { ...restored.receipt, restoredEventId, revision };
    }),
  };
}

module.exports = { taskShareStore };
