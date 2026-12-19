const { collect, applyRecords, syncKey, digest, tombstone, conflictRecord, portableRecord } = require("./model.cjs");
const { keyFor } = require("./remote.cjs");
const { syncError } = require("./persistence.cjs");

const localHash = record => record?.value ? digest(record) : null;
const legacyHash = record => record?.value ? digest({ ...record, value: portableRecord(record.kind, record.value, { legacy: true }) }) : null;
function bookkeeping(remote, base, local, remembered) {
  return {
    page: remote?.row?.id || remembered?.page,
    revision: remote?.revision,
    fingerprint: remote?.fingerprint,
    observed: remote?.record,
    base,
    localHash: local,
    lastLive: remote?.record?.value ? remote.record : remembered?.lastLive,
  };
}

async function synchronize({ read, apply, normalize, remote, parent, ledger, persist, preserveConflict, listConflicts,
  signal, canWrite = () => true, progress = () => {} }) {
  const ensureRunning = () => {
    if (signal?.aborted) throw syncError("NOTION_INTERRUPTED");
    if (!canWrite()) throw syncError("NOTION_WORKSPACE_PROTECTED");
  };
  ensureRunning();
  const receipt = { pushed: 0, pulled: 0, pending: 0 };
  progress(receipt, null);
  const initial = collect(await read());
  const currentByKey = new Map([...initial.values()].map(record => [keyFor(record), record]));
  ledger.entries ??= {};
  ledger.operations ??= {};
  if (ledger.pendingApply) {
    for (const [key, entry] of Object.entries(ledger.pendingApply)) {
      if (entry.localHash === localHash(currentByKey.get(key))) ledger.entries[key] = entry;
    }
    delete ledger.pendingApply;
    await persist();
  }
  const source = await remote.database(parent, ledger, persist);
  const cloud = await remote.scan(source, ledger.entries, ledger.operations, record => progress(receipt, record));
  const blocked = new Set(Object.values(ledger.resolutions || {}).map(resolution => resolution.key));
  const pending = new Set(blocked);
  const pulls = [];

  async function push(key, record, theirs, operation, { local = localHash(record), count = true } = {}) {
    ensureRunning();
    progress(receipt, { key, kind: record.kind });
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
    if (blocked.has(key)) continue;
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
    if ((localMoved || theirs?.divergent) && remoteMoved) {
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

  if (pulls.length) await apply(async current => {
    ensureRunning();
    const live = collect(current);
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
    if (!accepted.length) return null;
    const archiveTimes = new Map(accepted.map(({ theirs: { record, row } }) => [
      syncKey(record.kind, record.id), row.last_edited_time,
    ]));
    const data = normalize(applyRecords(current, accepted.map(item => item.theirs.record), { archive: true, archiveTimes }));
    const merged = collect(data);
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
  const final = collect(await read());
  for (const record of final.values()) {
    if (ledger.entries[keyFor(record)]?.localHash !== digest(record)) pending.add(keyFor(record));
  }
  for (const [key, entry] of Object.entries(ledger.entries)) {
    if (entry.localHash && entry.base && !final.has(syncKey(entry.base.kind, entry.base.id))) pending.add(key);
  }
  receipt.pending = pending.size;
  ledger.receipt = { ...receipt, at: new Date().toISOString(), url: source.url };
  await persist();
  return ledger.receipt;
}

module.exports = { synchronize, localHash, bookkeeping };
