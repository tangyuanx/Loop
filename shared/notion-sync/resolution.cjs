const { applyRecords, collect, digest, syncKey, tombstone, validRecord } = require("./model.cjs");
const { keyFor } = require("./remote.cjs");
const { bookkeeping, localHash, containsDeviceLink } = require("./engine.cjs");
const { syncError } = require("./error.cjs");

const targetKinds = new Set(["task", "note", "state", "group", "archive", "history", "plan", "template"]);

// The renderer sends column choices, never replacement data. Keep structural
// fields (trees, provenance, file bindings) on the selected whole version.
const mergeFields = {
  task: ["title", "status", "priority", "groupId", "deadlineAt", "description", "hypothesis", "conclusion", "notes", "knowledgeNoteIds",
    "plannedDate", "blockedReason", "blockedFollowUpAt", "nextActionNodeIds"],
  plan: ["focus", "slots"],
  note: ["title", "notes"],
};

function selectFields(variants, choice, fields) {
  const base = variants[choice];
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw syncError("NOTION_REQUEST_INVALID");
  if (!Object.keys(fields).length) return base;
  if (variants.length !== 2 || !variants.every(item => item.value)) throw syncError("NOTION_REQUEST_INVALID");
  const value = { ...base.value };
  for (const [key, index] of Object.entries(fields)) {
    if (!mergeFields[base.kind]?.includes(key) || ![0, 1].includes(index)) throw syncError("NOTION_REQUEST_INVALID");
    const source = variants[index].value;
    if (Object.hasOwn(source, key)) value[key] = source[key];
    else delete value[key];
    if (key === "blockedFollowUpAt") value.blockedFollowUpTime = source.blockedFollowUpTime || "";
    if (key === "nextActionNodeIds") {
      const { nextActions } = require("../../app/renderer/src/task-closure-model.js");
      const ids = source.nextActionNodeIds || [source.nextActionNodeId].filter(Boolean);
      if (nextActions({ ...value, nextActionNodeIds: ids }).length !== ids.length) throw syncError("NOTION_NODE_MISSING");
      value.nextActionNodeId = ids.at(-1) || "";
      value.nextActionNodeIds = ids;
    }
    if (key === "status") value.resolvedAt = source.resolvedAt || "";
  }
  return { ...base, value };
}

async function resolveConflict({ conflict, choice, fields = {}, version, ledger, remote, source, store, normalize, persist, preserveConflict, onPull, now }) {
  if (!conflict?.value || digest(conflict.value) !== version) throw syncError("NOTION_CONFLICT_STALE");
  if (conflict.kind !== "conflict" || !validRecord(conflict)) throw syncError("NOTION_RECORD_DAMAGED");
  const variantsToCompare = conflict.value.variants;
  if (!Array.isArray(variantsToCompare) || variantsToCompare.length !== 2 || ![0, 1].includes(choice)
    || !variantsToCompare.every(validRecord)) throw syncError("NOTION_REQUEST_INVALID");
  const selected = selectFields(variantsToCompare, choice, fields);
  if (containsDeviceLink(conflict)) throw syncError("NOTION_LOCAL_LINK");
  if (!validRecord(selected) || !targetKinds.has(selected.kind)) throw syncError("NOTION_REQUEST_INVALID");
  if (conflict.value.resolution) return conflict.value.resolution;

  ledger.entries ??= {};
  ledger.resolutions ??= {};
  const key = keyFor(selected);
  const localKey = syncKey(selected.kind, selected.id);
  const conflictKey = keyFor(conflict);
  const selectedDigest = digest(selected);
  for (const variant of conflict.value.variants) {
    if (!validRecord(variant) || keyFor(variant) !== key) throw syncError("NOTION_RECORD_DAMAGED");
  }

  async function conflictOnCloud() {
    return remote.lookup(source, conflictKey, ledger.entries[conflictKey]);
  }
  const cloudConflict = await conflictOnCloud();
  if (cloudConflict?.record?.value?.resolution) {
    await preserveConflict(cloudConflict.record);
    if (ledger.resolutions[conflict.id]) {
      delete ledger.resolutions[conflict.id];
      await persist();
    }
    return cloudConflict.record.value.resolution;
  }

  async function stale() {
    if (ledger.resolutions[conflict.id]) {
      delete ledger.resolutions[conflict.id];
      await persist();
    }
    throw syncError("NOTION_CONFLICT_STALE");
  }

  const current = data => collect(data, { extended: true }).get(localKey);
  const localVersion = data => current(data) || tombstone(selected);
  const bookmark = ledger.entries[key];
  let cloud = await remote.lookup(source, key, bookmark);
  if (!cloud?.record) throw syncError("NOTION_CONFLICT_STALE");
  const ours = digest(localVersion(await store.read()));
  const theirs = digest(cloud.record);
  const observed = conflict.value.observed;
  const variants = conflict.value.variants.map(digest);
  let journal = ledger.resolutions[conflict.id];
  if (!journal) {
    const expectedRevision = observed?.revision || bookmark?.revision;
    if (!variants.includes(ours) || !variants.includes(theirs)
        || !expectedRevision || cloud.revision !== expectedRevision || (observed && observed.remote !== theirs)) return stale();
    journal = ledger.resolutions[conflict.id] = { key, selectedDigest, ours, theirs, revision: cloud.revision,
      localAppliedHash: null, targetOperation: {}, auditOperation: {}, at: new Date(now()).toISOString() };
    await persist();
  } else if (journal.selectedDigest !== selectedDigest) {
    throw syncError("NOTION_RESOLUTION_PENDING");
  }

  const originalRemote = theirs === journal.theirs && cloud.revision === journal.revision;
  const committedRemote = theirs === selectedDigest && cloud.revision === journal.targetOperation.revision;
  if (!originalRemote && !committedRemote) return stale();
  if (ours !== journal.ours && ours !== journal.localAppliedHash && ours !== selectedDigest) return stale();
  if (theirs !== selectedDigest) {
    cloud = await remote.write(source, selected, cloud, journal.targetOperation, persist);
  }
  const confirmed = await remote.lookup(source, key, bookkeeping(cloud, selected, null, bookmark));
  if (confirmed?.revision !== cloud.revision || digest(confirmed?.record) !== selectedDigest) return stale();

  await store.applyCloud(async data => {
    const hash = digest(localVersion(data));
    if (hash === selectedDigest || hash === journal.localAppliedHash) return null;
    if (hash !== journal.ours) return stale();
    const next = normalize(applyRecords(data, [selected], { archive: true }));
    journal.localAppliedHash = digest(localVersion(next));
    await persist();
    return next;
  }, onPull);

  const again = await remote.lookup(source, key, bookkeeping(confirmed, selected, null, bookmark));
  if (!again || again.revision !== confirmed.revision || digest(again.record) !== selectedDigest) return stale();
  const applied = current(await store.read());
  if (digest(applied || tombstone(selected)) !== (journal.localAppliedHash || selectedDigest)) return stale();
  ledger.entries[key] = bookkeeping(again, again.record, localHash(applied), bookmark);
  await persist();

  const resolution = { selected: selectedDigest, choice, ...(Object.keys(fields).length ? { fields } : {}), at: journal.at, revision: again.revision };
  const receipt = { ...conflict, value: { ...conflict.value, resolution } };
  const recentConflict = await conflictOnCloud();
  if (recentConflict?.record?.value?.resolution) {
    await preserveConflict(recentConflict.record);
    delete ledger.resolutions[conflict.id];
    await persist();
    return recentConflict.record.value.resolution;
  }
  if (recentConflict?.record && digest(recentConflict.record.value.variants) !== digest(conflict.value.variants)) return stale();
  const written = await remote.write(source, receipt, recentConflict || cloudConflict, journal.auditOperation, persist);
  ledger.entries[conflictKey] = bookkeeping(written, written.record, null, ledger.entries[conflictKey]);
  await preserveConflict(receipt);
  delete ledger.resolutions[conflict.id];
  await persist();
  return resolution;
}

module.exports = { resolveConflict };
