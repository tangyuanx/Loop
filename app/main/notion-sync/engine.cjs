const { collect, applyRecords, syncKey, digest, tombstone, conflictRecord, portableRecord } = require("./model.cjs");
const { keyFor } = require("./remote.cjs");
const { syncError } = require("./error.cjs");

const { randomUUID } = require("node:crypto");
function containsDeviceLink(record) {
  const queue = [record];
  while (queue.length) {
    const value = queue.pop();
    if (value && typeof value === "object") queue.push(...Object.values(value));
    if (typeof value !== "string") continue;
    // Inspect the decoded spelling too, but never mutate Markdown or store
    // the detected path in an error, progress event or attempt history.
    let text = value;
    for (let pass = 0; pass < 4; pass++) {
      if (/(?:file:\/\/|(?:^|[\s("'=<>【「（，。；：、‘“])(?:\/(?:Users|home|private|Volumes|var|storage|sdcard|tmp|mnt|root|media)\/|[a-z]:[\\/]|\\\\[^\\\s]+\\))/i.test(text)) return true;
      if (/(?:\b(?:ntn_|secret_)[a-z0-9_-]{20,}|\bbearer\s+[a-z0-9._~-]{16,}|(?:access_token|refresh_token|client_secret)["']?\s*[:=]\s*["']?[a-z0-9._~-]{12,}|https?:\/\/[^\s/@]+:[^\s/@]+@)/i.test(text)) return true;
      const decoded = text.replace(/%([a-f0-9]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
      if (decoded === text) break;
      text = decoded;
    }
  }
  return false;
}
const localHash = record => record?.value ? digest(record) : null;
const legacyHash = record => record?.value ? digest({ ...record, value: portableRecord(record.kind, record.value, { legacy: true }) }) : null;
// An activity entry keeps the old value even after its author fixes a
// task. Keep that entry intact on disk. A skipped entry is not a deletion.
const localHistory = record => record?.kind === "history" && containsDeviceLink(record);

function pendingRecords(data, ledger) {
  const pending = new Map();
  let localHistoryCount = 0;
  for (const [key, op] of Object.entries(ledger?.operations || {})) {
    pending.set(key, { change: "verify", kind: op.record?.kind });
  }
  for (const { key } of Object.values(ledger?.resolutions || {})) {
    pending.set(key, { change: "verify", kind: "conflict" });
  }
  const records = collect(data, { extended: ledger?.extended === true });
  for (const record of records.values()) {
    const key = keyFor(record);
    const previous = ledger?.entries?.[key];
    if (localHistory(record)) {
      localHistoryCount++;
      continue;
    }
    if (pending.has(key)) pending.get(key).record = record;
    else if (previous?.localHash !== digest(record)) {
      pending.set(key, { change: previous?.localHash ? "edited" : "added", kind: record.kind, record });
    }
  }
  for (const [key, item] of Object.entries(ledger?.entries || {})) {
    if (item.localHash && !pending.has(key) && (!item.base || !records.has(syncKey(item.base.kind, item.base.id)))) {
      pending.set(key, { change: "removed", kind: item.base?.kind });
    }
  }
  return { pending, localHistoryCount };
}

function countPending(data, ledger) {
  return pendingRecords(data, ledger).pending.size;
}

// This is a local comparison, never a remote preview. One opaque locator per
// category is enough, even for a full import. Never return matching text.
function pendingSummary(data, ledger) {
  const { pending, localHistoryCount } = pendingRecords(data, ledger);
  const groups = new Map();
  let protectedCount = 0;
  for (const [key, { kind, change, record }] of pending) {
    const group = groups.get(kind) || { kind, count: 0, added: 0, edited: 0, removed: 0, verify: 0, protected: 0 };
    group.count++;
    group[change]++;
    const blocked = record && containsDeviceLink(record);
    if (record && ["task", "note"].includes(kind) && (!group.key || (blocked && !group.protected))) group.key = key;
    if (blocked) { group.protected++; protectedCount++; }
    groups.set(kind, group);
  }
  return { total: pending.size, localHistoryCount, protectedCount, groups: [...groups.values()] };
}

function bookkeeping(remote, base, local, remembered) {
  return {
    page: remote?.row?.id || remembered?.page,
    revision: remote?.revision,
    batch: remote?.batch,
    fingerprint: remote?.fingerprint,
    observed: remote?.record,
    base,
    localHash: local,
    lastLive: remote?.record?.value ? remote.record : remembered?.lastLive,
  };
}

async function synchronize({ read, apply, normalize, remote, parent, ledger, persist, preserveConflict, listConflicts,
  preview, signal, extended = false, mode = "sync", canWrite = () => true, progress = () => {} }) {
  const ensureRunning = () => {
    if (signal?.aborted) throw syncError("NOTION_INTERRUPTED");
    if (!canWrite()) throw syncError("NOTION_WORKSPACE_PROTECTED");
  };
  ensureRunning();
  const receipt = { pushed: 0, pulled: 0, pending: 0 };
  progress(receipt, null);
  const records = data => collect(data, { extended });
  const initial = records(await read());
  const currentByKey = new Map([...initial.values()].map(record => [keyFor(record), record]));
  ledger.entries ??= {};
  ledger.operations ??= {};
  if (mode === "receive" && (ledger.databaseCreateAt || Object.keys(ledger.operations).length)) mode = "verify";
  if (ledger.pendingApply && mode !== "verify") {
    for (const [key, entry] of Object.entries(ledger.pendingApply)) {
      if (entry.localHash === localHash(currentByKey.get(key))) ledger.entries[key] = entry;
    }
    delete ledger.pendingApply;
    await persist();
  }
  const recovering = ["verify", "resume", "replan"].includes(mode);
  const readOnly = Boolean(preview) || recovering || mode === "receive";
  const source = await remote.database(parent, ledger, persist, readOnly);
  if (!source && !preview) {
    if (mode === "verify" && !Object.keys(ledger.operations).length) return { ...receipt, verified: true };
    if (mode === "receive" && ledger.expectEmpty) return { ...receipt, pending: countPending(await read(), ledger) };
    throw syncError("NOTION_CREATE_RETRY");
  }
  const cloud = source ? await remote.scan(source, ledger.entries, ledger.operations,
    record => progress(receipt, record), ledger.batch?.id) : new Map();
  if (!extended && [...cloud.values()].some(item => item.batch || item.record?.value?.continuation || ["plan", "template"].includes(item.record?.kind))) {
    throw syncError("NOTION_SCOPE_REQUIRED");
  }
  if (recovering || ledger.batch && !preview) {
    const waiting = [];
    for (const [key, operation] of Object.entries(ledger.operations)) {
      const remote = cloud.get(key);
      if (operation.revision && [remote?.revision, remote?.proven].includes(operation.revision) && remote.record) {
        // Native edits may have followed the confirmed write. Keep our own
        // snapshot as the common ancestor so that the next scan imports them.
        ledger.entries[key] = bookkeeping(remote, operation.record, operation.localHash, ledger.entries[key]);
        delete ledger.operations[key];
        receipt.pushed++;
      } else waiting.push(key);
    }
    if (ledger.batch && !waiting.length) delete ledger.batch;
    await persist();
    if (mode === "verify") {
      if (waiting.some(key => !cloud.get(key)?.row && ledger.operations[key].createAt)) throw syncError("NOTION_CREATE_RETRY");
      if (waiting.length) throw syncError("NOTION_RESUME_REQUIRED");
      return { ...receipt, verified: true };
    }
    if (ledger.batch || mode === "resume" || mode === "replan") {
      if (mode !== "resume" && mode !== "replan") throw syncError("NOTION_RESUME_REQUIRED");
      const replacements = [];
      for (const key of waiting) {
        const op = ledger.operations[key];
        const peer = cloud.get(key);
        if (op.batch?.id !== ledger.batch?.id || (peer?.revision || "") !== op.before
          || (peer?.record ? digest(peer.record) : null) !== op.beforeHash) throw syncError("NOTION_REMOTE_CHANGED");
        const local = currentByKey.get(key);
        if (localHash(local) !== op.localHash) {
          if (mode !== "replan" || !local || !op.record.value || op.record.kind === "conflict") throw syncError("NOTION_BATCH_STALE");
          if (containsDeviceLink(local)) throw syncError("NOTION_LOCAL_LINK");
          replacements.push([key, { ...op, record: local, localHash: localHash(local), revision: undefined }]);
        } else if (containsDeviceLink(op.record)) throw syncError("NOTION_LOCAL_LINK");
      }
      if (mode === "replan") {
        // Replanning never writes to Notion. A separate, explicit resume
        // rereads these exact records and verifies the cloud baseline again.
        for (const [key, replacement] of replacements) ledger.operations[key] = replacement;
        await persist();
        if (waiting.length) throw syncError("NOTION_RESUME_REQUIRED");
        return { ...receipt, verified: true };
      }
      for (const key of waiting) {
        const op = ledger.operations[key];
        ensureRunning();
        const written = await remote.write(source, op.record, cloud.get(key), op, persist);
        ledger.entries[key] = bookkeeping(written, op.record, op.localHash, ledger.entries[key]);
        delete ledger.operations[key];
        await persist();
        receipt.pushed++;
      }
      delete ledger.batch;
      await persist();
      return { ...receipt, verified: true };
    }
  }
  if (preview) preview.scan(source, currentByKey, cloud);
  const blocked = new Set(Object.values(ledger.resolutions || {}).map(resolution => resolution.key));
  const pending = new Set(blocked);
  const pulls = [];
  const uploads = [];

  async function push(key, record, theirs, operation, { local = localHash(record), count = true } = {}) {
    ensureRunning();
    if (preview) return preview.change("upload", record, theirs?.record || ledger.entries[key]?.base);
    if (mode === "receive") { pending.add(key); return; }
    // Never rewrite a document to hide its local links. Stop before the first
    // upload and let its owner remove or replace the absolute target.
    if (containsDeviceLink(record)) {
      progress(receipt, { key, kind: record.kind });
      throw syncError("NOTION_LOCAL_LINK");
    }
    uploads.push({ key, record, theirs, operation, local, count });
  }

  async function publish({ key, record, theirs, operation, local, count }) {
    ensureRunning();
    progress(receipt, { key, kind: record.kind });
    operation.before ??= theirs?.revision || "";
    if (!Object.hasOwn(operation, "beforeHash")) operation.beforeHash = theirs?.record ? digest(theirs.record) : null;
    ledger.operations[key] = operation;
    await persist();
    const written = await remote.write(source, record, theirs, operation, persist);
    ledger.entries[key] = bookkeeping(written, written.record, local, ledger.entries[key]);
    delete ledger.operations[key];
    await persist();
    if (count) receipt.pushed++;
    progress(receipt, null);
  }

  for (const [key, remoteRecord] of cloud) {
    if (remoteRecord.record?.kind !== "conflict" || !remoteRecord.record.value) continue;
    await preserveConflict(remoteRecord.record);
    ledger.entries[key] = bookkeeping(remoteRecord, remoteRecord.record, null, ledger.entries[key]);
  }
  for (const conflict of await listConflicts()) {
    const key = keyFor(conflict);
    const theirs = cloud.get(key);
    if (theirs?.record?.value || ledger.entries[key]?.base?.value) continue;
    const saved = ledger.operations[key];
    await push(key, conflict, theirs, saved || { record: conflict, localHash: null }, { local: null, count: false });
  }

  for (const key of new Set([...currentByKey.keys(), ...cloud.keys(), ...Object.keys(ledger.entries)])) {
    ensureRunning();
    let remembered = ledger.entries[key];
    const ours = currentByKey.get(key);
    const theirs = cloud.get(key);
    const remoteValue = theirs?.record;
    if (blocked.has(key) || localHistory(ours)) continue;
    if ([remoteValue?.kind, remembered?.base?.kind].includes("conflict")) continue;
    if (!ours && !remembered && !remoteValue) continue;
    const desired = ours || tombstone(remembered?.base || remoteValue);
    const operation = ledger.operations[key];
    if (remoteValue && operation?.revision && digest(remoteValue) === digest(operation.record)) {
      // The server committed the write before the process got its receipt.
      remembered = ledger.entries[key] = bookkeeping(theirs, remoteValue, operation.localHash, remembered);
      delete ledger.operations[key];
      await persist();
    }
    if (remoteValue && digest(remoteValue) === digest(desired)) {
      if (theirs.needsReadingCopy) {
        await push(key, desired, theirs, operation?.record && digest(operation.record) === digest(desired)
          ? operation : { record: desired, localHash: localHash(ours) });
        continue;
      }
      ledger.entries[key] = bookkeeping(theirs, remoteValue, localHash(ours), remembered);
      delete ledger.operations[key];
      continue;
    }
    const missingMembership = remoteValue?.kind === "task" && remoteValue.value && !Array.isArray(remoteValue.value.knowledgeNoteIds);
    const canBackfill = missingMembership && Array.isArray(ours?.value.knowledgeNoteIds)
      && legacyHash(ours) === digest(remoteValue);
    if (canBackfill && !theirs.divergent) {
      await push(key, ours, theirs, { record: ours, localHash: localHash(ours) });
      continue;
    }
    // A ledger written before membership was synchronized used a hash with
    // those fields removed. Another edit to the legacy row can still pull.
    const storedLegacy = remembered?.base?.value && legacyHash(remembered.base) === localHash(remembered.base);
    const localMoved = remembered ? remembered.localHash !== localHash(ours)
      && (!storedLegacy || remembered.localHash !== legacyHash(ours)) : Boolean(ours);
    const remoteMoved = remoteValue && (remembered ? digest(remembered.base) !== digest(remoteValue) : true);
    const lostNextActions = ours?.kind === "task" && ours.value.nextActionNodeIds?.length > 1 &&
      remoteValue?.value && !Array.isArray(remoteValue.value.nextActionNodeIds) &&
      Object.hasOwn(remoteValue.value, "nextActionNodeId") && remoteValue.value.nextActionNodeId !== ours.value.nextActionNodeId;
    if ((localMoved || theirs?.divergent || lostNextActions) && remoteMoved) {
      const conflict = conflictRecord(remembered?.base || null, desired, remoteValue, theirs.revision);
      await preserveConflict(conflict);
      const resolutionKey = keyFor(conflict);
      if (!cloud.get(resolutionKey)?.record?.value && !ledger.entries[resolutionKey]?.base?.value) {
        await push(resolutionKey, conflict, cloud.get(resolutionKey), ledger.operations[resolutionKey] || {
          record: conflict, localHash: null,
        }, { local: null, count: false });
      }
      ledger.entries[key] = bookkeeping(theirs, remoteValue, localHash(ours), remembered);
      delete ledger.operations[key];
    } else if (remoteMoved) {
      pulls.push({ key, theirs, ours, remembered });
    } else if (localMoved && (ours || remoteValue)) {
      const resumable = operation && digest(operation.record) === digest(desired) ? operation : null;
      await push(key, desired, theirs, resumable || {
        record: desired, localHash: localHash(ours), createAt: operation?.createAt,
      });
    } else if (ours && remoteValue && (!theirs.revision || missingMembership)) {
      // Adopt a row created in Notion after it has safely reached local storage.
      await push(key, ours, theirs, operation || { record: ours, localHash: localHash(ours) });
    } else if (remoteValue) {
      ledger.entries[key] = bookkeeping(theirs, remoteValue, localHash(ours), remembered);
    }
  }

  if (preview) {
    for (const { key, theirs, ours, remembered } of pulls) {
      preview.change("download", theirs.record, ours || remembered?.base);
    }
    return;
  }

  if (extended && uploads.length > 1) {
    // Journal the entire intent before writing the first row. A peer validates
    // the ring before it can import any changes, even on first connection.
    const id = digest(randomUUID());
    ledger.batch = { id, count: uploads.length };
    for (const [index, item] of uploads.entries()) {
      const { key, operation, theirs } = item;
      operation.batch = { id, next: uploads[(index + 1) % uploads.length].key };
      operation.before = theirs?.revision || "";
      operation.beforeHash = theirs?.record ? digest(theirs.record) : null;
      ledger.operations[key] = operation;
    }
    await persist();
  }
  for (const upload of uploads) await publish(upload);
  if (ledger.batch) {
    delete ledger.batch;
    await persist();
  }

  if (pulls.length) await apply(async current => {
    ensureRunning();
    const live = records(current);
    const accepted = [];
    for (const plan of pulls) {
      const { key, ours, theirs } = plan;
      const remote = theirs.record;
      if (localHash(live.get(syncKey(remote.kind, remote.id))) !== localHash(ours)) {
        // A local save landed while the remote scan was running. Compare it
        // with the same base on the next pass, where both versions can be kept.
        pending.add(key);
        continue;
      }
      accepted.push(plan);
    }
    if (accepted.length !== pulls.length) {
      for (const item of pulls) pending.add(item.key);
      return null;
    }
    if (!accepted.length) return null;
    const archiveTimes = new Map(accepted.map(({ theirs: { record, row } }) => [
      syncKey(record.kind, record.id), row.last_edited_time,
    ]));
    const data = normalize(applyRecords(current, accepted.map(item => item.theirs.record), { archive: true, archiveTimes }));
    const merged = records(data);
    ledger.pendingApply = Object.fromEntries(accepted.map(({ key, theirs, remembered }) => {
      const remote = theirs.record;
      const reflected = merged.get(syncKey(remote.kind, remote.id));
      if (remote.value && !reflected) throw syncError("NOTION_RECORD_DAMAGED");
      return [key, bookkeeping(theirs, remote, localHash(reflected), remembered)];
    }));
    ensureRunning();
    await persist();
    receipt.pulled += accepted.length;
    progress(receipt, null);
    return data;
  });
  if (ledger.pendingApply) {
    Object.assign(ledger.entries, ledger.pendingApply);
    delete ledger.pendingApply;
  }
  const final = records(await read());
  for (const record of final.values()) {
    if (!localHistory(record) && ledger.entries[keyFor(record)]?.localHash !== digest(record)) pending.add(keyFor(record));
  }
  for (const [key, entry] of Object.entries(ledger.entries)) {
    if (entry.localHash && entry.base && !final.has(syncKey(entry.base.kind, entry.base.id))) pending.add(key);
  }
  receipt.pending = pending.size;
  ledger.receipt = { ...receipt, at: new Date().toISOString(), url: source.url };
  await persist();
  return ledger.receipt;
}

// Run the same merge decisions on a disposable ledger without persisting
// cursors, creating a database, applying changes or publishing conflicts.
async function previewSync({ data, ledger, remote, parent, conflicts, extended = false }) {
  const summary = { uploads: 0, downloads: 0, conflicts: 0, deletions: 0, restores: 0, localLinks: 0, protectedCount: 0,
    protectedGroups: [], breakdown: { tasks: 0, notes: 0, other: 0 } };
  const pending = new Map(conflicts.map(record => [record.id, record]));
  let fingerprint, binding;
  const preview = {
    scan(source, local, cloud) {
      summary.localHistoryCount = [...local.values()].filter(localHistory).length;
      binding = source ? { databaseId: source.databaseId, sourceId: source.id } : { expectEmpty: true };
      const hashes = map => [...map].map(([key, record]) => [key, digest(record)]).sort(([a], [b]) => a.localeCompare(b));
      const rows = [...cloud].map(([key, entry]) => [key, entry.row.id, entry.fingerprint, digest(entry.record)])
        .sort(([a], [b]) => a.localeCompare(b));
      fingerprint = digest({ source: source?.id, local: hashes(local), remote: rows, conflicts: hashes(pending) });
    },
    change(direction, record, previous) {
      if (direction === "upload") {
        if (containsDeviceLink(record)) {
          summary.protectedCount++;
          // Keep previews bounded even for a large import. Never return a
          // title or a matching snippet, either can contain the secret itself.
          const group = summary.protectedGroups.find(item => item.kind === record.kind);
          if (group) group.count++;
          else summary.protectedGroups.push({ kind: record.kind, count: 1,
            ...(["task", "note"].includes(record.kind) ? { key: keyFor(record) } : {}) });
        }
        summary.uploads++;
        const category = record.kind === "task" ? "tasks" : record.kind === "note" ? "notes" : "other";
        summary.breakdown[category]++;
      } else summary.downloads++;
      if (!record.value && previous?.value) summary.deletions++;
      if (record.value && previous?.value === null) summary.restores++;
      if (record.value && ["task", "note"].includes(record.kind)) {
        const local = /!?\[[^\]\n]*\]\(\s*<?(?!https?:|data:|mailto:|#)[^)\n]+/gi;
        const queue = [record.value];
        while (queue.length) {
          const item = queue.pop();
          for (const text of [item.notes, item.note, item.description]) {
            if (typeof text === "string") summary.localLinks += text.match(local)?.length || 0;
          }
          for (const child of item.nodes || item.children || []) if (child) queue.push(child);
        }
      }
    },
  };
  await synchronize({ read: async () => data, extended, ledger: structuredClone(ledger), remote, parent, preview,
    persist: async () => {}, listConflicts: async () => conflicts,
    preserveConflict: async record => pending.set(record.id, record) });
  summary.conflicts = [...pending.values()].filter(record => !record.value.resolution).length;
  return { summary, fingerprint, binding };
}

module.exports = { countPending, pendingSummary, containsDeviceLink, synchronize, previewSync, localHash, bookkeeping };
