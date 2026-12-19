const { gzipSync, gunzipSync } = require("node:zlib");
const { canonical, digest, syncKey, validRecord, tombstone, portableRecord } = require("./model.cjs");
const { pageId, rich, title } = require("./api.cjs");
const { syncError } = require("./persistence.cjs");

const databaseTitle = "Loop 同步";
const schema = {
  Name: { title: {} }, "Loop Key": { rich_text: {} }, "Loop Revision": { rich_text: {} },
  Type: { select: { options: ["task", "group", "state", "note", "archive", "history", "conflict"].map(name => ({ name })) } },
  Status: { select: { options: ["active", "done"].map(name => ({ name })) } },
  Priority: { select: { options: ["low", "medium", "high"].map(name => ({ name })) } },
  Deadline: { date: {} }, Group: { rich_text: {} }, Order: { number: {} },
  Markdown: { rich_text: {} }, Deleted: { checkbox: {} },
  "Edit title": { rich_text: {} }, "Edit Markdown": { rich_text: {} },
  "Edit status": { select: { options: ["active", "done"].map(name => ({ name })) } },
  "Edit priority": { select: { options: ["low", "medium", "high"].map(name => ({ name })) } },
  "Edit deadline": { date: {} }, "Edit group": { rich_text: {} }, "Edit order": { number: {} },
  "Edit deletion": { select: { options: ["delete", "restore"].map(name => ({ name })) } },
};
const maxPayload = 100 * 1024 * 1024;
const hash = /^[a-f0-9]{64}$/;
const keyFor = (record) => digest(syncKey(record.kind, record.id));
const valueOf = (page, name, type) => page.properties?.[name]?.[type];
const revisionOf = page => title(valueOf(page, "Loop Revision", "rich_text"));
const keyOf = page => title(valueOf(page, "Loop Key", "rich_text"));
const isTrashed = page => page.in_trash === true || page.archived === true;

const select = name => ({ select: name ? { name } : null });
const text = value => ({ rich_text: rich(value) });
const readFields = (page) => ({
  title: title(valueOf(page, "Name", "title")),
  status: valueOf(page, "Status", "select")?.name || "",
  priority: valueOf(page, "Priority", "select")?.name || "",
  deadlineAt: valueOf(page, "Deadline", "date")?.start || "",
  groupId: title(valueOf(page, "Group", "rich_text")),
  order: valueOf(page, "Order", "number") ?? null,
  notes: title(valueOf(page, "Markdown", "rich_text")),
});
// These properties are owned by the Notion user. Loop never includes them in
// a write, even if an edit lands between preflight and the final PATCH.
const readEdits = (page) => ({
  title: title(valueOf(page, "Edit title", "rich_text")) || null,
  status: valueOf(page, "Edit status", "select")?.name || null,
  priority: valueOf(page, "Edit priority", "select")?.name || null,
  deadlineAt: valueOf(page, "Edit deadline", "date")?.start || null,
  groupId: title(valueOf(page, "Edit group", "rich_text")) || null,
  order: valueOf(page, "Edit order", "number") ?? null,
  notes: title(valueOf(page, "Edit Markdown", "rich_text")) || null,
  deletion: valueOf(page, "Edit deletion", "select")?.name || null,
});
const short = (value, length) => typeof value === "string" ? Array.from(value).slice(0, length).join("") : "";

const longText = value => typeof value === "string" && value.length > 16000;
const longMarker = "【Loop 长文 · ";
function markdownDisplay(notes) {
  if (typeof notes !== "string") return "";
  if (!longText(notes)) return notes;
  const summary = notes.slice(0, 180).replace(/[\uD800-\uDBFF]$/, "").replace(/\s+/g, " ");
  return longMarker + digest(notes).slice(0, 12) + "】完整正文见页面同编号分段，修改请用 Edit Markdown 或 Loop。\n" + summary + "…";
}

// Append immutable, numbered reading copies. Only revision blocks are authoritative.
// Reuse complete paragraphs after a partial response or a metadata-only update.
function readingBlocks(record, existing) {
  const notes = record.value?.notes;
  if (!["task", "note"].includes(record.kind) || !longText(notes)) return [];
  const id = digest(notes).slice(0, 12);
  const seen = new Set(existing.filter(block => block.type === "paragraph").map(block => title(block.paragraph.rich_text)));
  const parts = [];
  for (let start = 0; start < notes.length;) {
    let end = Math.min(start + 16000, notes.length);
    if (end < notes.length && /[\uD800-\uDBFF]/.test(notes[end - 1])) end--;
    parts.push(notes.slice(start, end));
    start = end;
  }
  return parts.flatMap((part, i) => {
    const label = longMarker + id + "】" + (i + 1) + "/" + parts.length + " · 阅读副本\n";
    if (seen.has(label + part)) return [];
    return [{ type: "paragraph", paragraph: { rich_text: [...rich(label), ...rich(part)] } }];
  });
}

function visibleFields(record) {
  const value = record.value || {};
  const name = value.title ?? value.name ?? value.record?.title ?? (record.kind === "conflict" ? "同步冲突" : "");
  return {
    title: short(name, 8000) || (record.value ? "未命名" : "已删除"),
    status: record.kind === "task" ? value.status || "" : "",
    priority: record.kind === "task" ? value.priority || "" : "",
    deadlineAt: record.kind === "task" && value.deadlineAt ? value.deadlineAt : "",
    groupId: short(record.kind === "group" ? record.id : record.kind === "task" ? value.groupId : "", 128),
    order: ["task", "group"].includes(record.kind) && Number.isFinite(value.order) ? value.order : null,
    notes: markdownDisplay(value.notes),
  };
}

function properties(record, revision = "") {
  const { title, status, priority, deadlineAt, groupId, order, notes } = visibleFields(record);
  return {
    Name: { title: rich(title) }, "Loop Key": text(keyFor(record)), "Loop Revision": text(revision),
    Type: select(record.kind), Status: select(status), Priority: select(priority),
    Deadline: { date: deadlineAt ? { start: deadlineAt } : null }, Group: text(groupId),
    Order: { number: order }, Markdown: text(notes), Deleted: { checkbox: record.value === null },
  };
}

function readNative(page, record, baseline = record, edits = {}) {
  const explicit = Boolean(revisionOf(page));
  const currentEdits = readEdits(page);
  const pendingDelete = currentEdits.deletion === "delete" && edits.deletion !== "delete";
  const pendingRestore = currentEdits.deletion === "restore" && edits.deletion !== "restore";
  if (isTrashed(page) || pendingDelete || (valueOf(page, "Deleted", "checkbox") && !pendingRestore)) return tombstone(record);
  if (!record.value) throw syncError("NOTION_RESTORE_UNAVAILABLE");
  const fields = readFields(page);
  const published = visibleFields(baseline);
  const value = { ...record.value };
  let changed = false;
  for (const field of Object.keys(fields)) {
    const edited = currentEdits[field] !== edits[field] && currentEdits[field] !== null;
    if (explicit && !edited && fields[field] === published[field]) continue;
    // Old clients left Markdown blank for long notes. Never import an empty
    // legacy projection or a modified summary as a replacement for the full text.
    if (field === "notes" && !edited && longText(baseline.value?.notes)) {
      if (!fields.notes) continue;
      if (fields.notes.startsWith(longMarker)) throw syncError("NOTION_PREVIEW_EDITED");
    }
    if (edited) fields[field] = currentEdits[field];
    if (field === "notes" && !["task", "note"].includes(record.kind)) continue;
    if (["status", "priority", "deadlineAt", "groupId"].includes(field) && record.kind !== "task") continue;
    if (field === "status" && !["active", "done"].includes(fields[field])) continue;
    if (field === "priority" && !["low", "medium", "high"].includes(fields[field])) continue;
    if (field === "order" && (!["task", "group"].includes(record.kind) || !Number.isFinite(fields[field]) || fields[field] < 1)) continue;
    if (field === "title" && !["task", "group", "note"].includes(record.kind)) continue;
    const next = fields[field];
    if ((field === "deadlineAt" ? Date.parse(value[field]) === Date.parse(next) : false) || value[field] === next) continue;
    value[field] = next;
    if (field === "status") value.resolvedAt = next === "done" ? page.last_edited_time || "" : "";
    changed = true;
  }
  if (changed && ["task", "note"].includes(record.kind)) value.updatedAt = page.last_edited_time || value.updatedAt;
  return changed ? { ...record, value } : record;
}

function nativeRecord(page) {
  const kind = valueOf(page, "Type", "select")?.name || "task";
  if (!["task", "group", "note"].includes(kind) || isTrashed(page) || valueOf(page, "Deleted", "checkbox")) return null;
  const id = "notion-" + (pageId(page.id) || digest(page.id));
  const record = { kind, id, value: { id, createdAt: page.created_time, updatedAt: page.last_edited_time,
    title: "", ...(kind === "task" ? { status: "active", priority: "medium", groupId: "", nodes: [] } : {}) } };
  return readNative(page, record);
}

function encode(record, revision, prev, edits) {
  const json = Buffer.from(JSON.stringify(canonical({ record, prev, edits })));
  if (json.length > maxPayload) throw syncError("NOTION_RECORD_TOO_LARGE");
  const compressed = gzipSync(json);
  compressed[9] = 255;
  const bytes = compressed.toString("base64");
  const chunks = bytes.match(/.{1,54000}/g);
  return chunks.map((chunk, index) => "Loop/1 " + revision + " " + index + "/" + chunks.length + "\n" + chunk);
}

function findChunks(blocks, revision) {
  const parts = new Map();
  let total = 0;
  for (const block of blocks) {
    if (block.type !== "code") continue;
    const content = title(block.code.rich_text);
    const match = /^Loop\/1 ([a-f0-9]{64}) (\d+)\/(\d+)\n([A-Za-z0-9+/=]+)$/.exec(content);
    if (!match || match[1] !== revision) continue;
    const index = Number(match[2]);
    const count = Number(match[3]);
    if (!count || count > maxPayload / 54000 * 2 || index >= count || (total && total !== count)
      || (parts.has(index) && parts.get(index) !== content)) throw syncError("NOTION_RECORD_DAMAGED");
    total = count;
    parts.set(index, content);
  }
  return { total, parts };
}

function decode(blocks, revision) {
  if (!hash.test(revision)) throw syncError("NOTION_RECORD_DAMAGED");
  const { total, parts } = findChunks(blocks, revision);
  if (!total || parts.size !== total) throw syncError("NOTION_RECORD_DAMAGED");
  const encoded = Array.from({ length: total }, (_, index) => parts.get(index).split("\n")[1]).join("");
  try {
    const { record, prev, edits } = JSON.parse(gunzipSync(Buffer.from(encoded, "base64"), { maxOutputLength: maxPayload }));
    if (!validRecord(record) || digest({ record, prev, edits }) !== revision) throw new Error();
    return { record: record.value ? { ...record, value: portableRecord(record.kind, record.value) } : record, prev, edits };
  } catch {
    throw syncError("NOTION_RECORD_DAMAGED");
  }
}

function createRemote(api) {
  const page = id => api.request("/pages/" + id);
  const children = id => api.list("/blocks/" + id + "/children");
  const query = (sourceId, filter) => api.list("/data_sources/" + sourceId + "/query", filter ? { filter } : {});
  const getDatabase = id => api.request("/databases/" + id);
  const getSource = id => api.request("/data_sources/" + id);
  const sourceId = database => database.data_sources?.[0]?.id;

  async function identifyDatabase(id) {
    const database = await getDatabase(id);
    if (isTrashed(database) || database.data_sources?.length !== 1 || !pageId(sourceId(database))) throw syncError("NOTION_SCHEMA_CHANGED");
    const source = await getSource(sourceId(database));
    for (const [name, definition] of Object.entries(schema)) {
      if (source.properties?.[name]?.type !== Object.keys(definition)[0]) throw syncError("NOTION_SCHEMA_CHANGED");
    }
    return { id: source.id, url: database.url, properties: source.properties };
  }

  async function database(parent, ledger, persist, readOnly = false) {
    if (ledger.databaseId) return identifyDatabase(ledger.databaseId);
    const matching = (await children(parent)).filter(block => block.type === "child_database" && block.child_database.title === databaseTitle);
    if (matching.length > 1) throw syncError("NOTION_DUPLICATE_DATABASE");
    if (readOnly) return matching.length ? identifyDatabase(matching[0].id) : null;
    if (!matching.length && Date.now() - (ledger.databaseCreateAt || 0) < 60_000) throw syncError("NOTION_CREATE_RETRY");
    if (!matching.length) {
      ledger.databaseCreateAt = Date.now();
      await persist();
    }
    const id = matching[0]?.id || (await api.request("/databases", {
      method: "POST",
      body: { parent: { type: "page_id", page_id: parent }, title: rich(databaseTitle), is_inline: true, initial_data_source: { properties: schema } },
    })).id;
    const source = await identifyDatabase(id);
    ledger.databaseId = id;
    await persist();
    return source;
  }

  async function readRow(row, fallback, relationship) {
    const revision = revisionOf(row);
    if (!revision) return keyOf(row) ? null : nativeRecord(row);
    const blocks = await children(row.id);
    const { record, prev, edits } = decode(blocks, revision);
    if (keyOf(row) !== keyFor(record)) throw syncError("NOTION_RECORD_DAMAGED");
    if (relationship?.seen && relationship.seen !== revision) {
      const visited = new Set([revision]);
      let ancestor = prev;
      while (ancestor && ancestor !== relationship.seen && !visited.has(ancestor)) {
        visited.add(ancestor);
        ancestor = decode(blocks, ancestor).prev;
      }
      relationship.divergent = ancestor !== relationship.seen;
    }
    const editRestore = readEdits(row).deletion === "restore" && edits?.deletion !== "restore";
    if (!record.value && !isTrashed(row) && (!valueOf(row, "Deleted", "checkbox") || editRestore)) {
      if (prev) {
        const restored = decode(blocks, prev).record;
        if (restored.value) return readNative(row, restored, record, edits);
      }
      if (fallback?.value) return readNative(row, fallback, record, edits);
      throw syncError("NOTION_RESTORE_UNAVAILABLE");
    }
    return readNative(row, record, record, edits);
  }

  async function scan(source, bookmarks, journal, onRecord = () => {}) {
    let rows;
    try {
      rows = await query(source.id);
    } catch (error) {
      if (error.code !== "NOTION_QUERY_LIMIT") throw error;
      async function window(start, end) {
        const iso = date => new Date(date).toISOString();
        try {
          return await query(source.id, { and: [
            { timestamp: "created_time", created_time: { on_or_after: iso(start) } },
            { timestamp: "created_time", created_time: { before: iso(end) } },
          ] });
        } catch (error) {
          if (error.code !== "NOTION_QUERY_LIMIT" || end - start < 2) throw error;
          const midpoint = Math.floor((start + end) / 2);
          return [...await window(start, midpoint), ...await window(midpoint, end)];
        }
      }
      rows = await window(Date.UTC(2020, 0, 1), Date.now() + 86_400_000);
    }
    const index = new Map();
    const byId = new Map(rows.map(row => [row.id, row]));
    // Trash is absent from database queries. A permission/404 failure must
    // propagate without changing the local workspace.
    for (const [key, known] of Object.entries(bookmarks)) {
      if (known.page && !byId.has(known.page)) {
        if (known.base?.kind) onRecord({ key, kind: known.base.kind });
        const row = await page(known.page);
        if (row.parent?.data_source_id !== source.id) throw syncError("NOTION_ROW_MOVED");
        byId.set(row.id, row);
        onRecord(null);
      }
    }
    for (const row of byId.values()) {
      const key = keyOf(row);
      if (key && !hash.test(key)) throw syncError("NOTION_RECORD_DAMAGED");
      const cached = key ? bookmarks[key] : undefined;
      const knownKind = cached?.base?.kind || journal[key]?.record?.kind;
      if (key && knownKind) onRecord({ key, kind: knownKind });
      const relationship = { seen: cached?.revision };
      if (key && index.has(key)) throw syncError("NOTION_DUPLICATE_ROW");
      const before = cached?.observed;
      const fingerprint = digest({ edited: row.last_edited_time, properties: row.properties, trashed: isTrashed(row) });
      let record;
      if (isTrashed(row) && (before || cached?.base)) record = tombstone((before || cached.base));
      else if (cached?.page === row.id && cached.fingerprint === fingerprint) record = cached.observed;
      else record = await readRow(row, cached?.lastLive, relationship);
      if (record) {
        const stableKey = keyFor(record);
        if (index.has(stableKey)) throw syncError("NOTION_DUPLICATE_ROW");
        const needsReadingCopy = ["task", "note"].includes(record.kind) && longText(record.value?.notes)
          && !isTrashed(row) && !title(valueOf(row, "Markdown", "rich_text"));
        index.set(stableKey, { row, record, fingerprint, revision: revisionOf(row), divergent: relationship.divergent, needsReadingCopy });
      } else if (key) {
        if (cached?.base || !journal[key] && revisionOf(row)) throw syncError("NOTION_RECORD_DAMAGED");
        index.set(key, { row, record: null, fingerprint });
      }
      onRecord(null);
    }
    return index;
  }

  async function lookup(source, key, remembered) {
    const rows = await query(source.id, { property: "Loop Key", rich_text: { equals: key } });
    if (rows.length > 1) throw syncError("NOTION_DUPLICATE_ROW");
    const row = rows[0] || (remembered?.page ? await page(remembered.page) : null);
    if (!row) return null;
    if (row.parent?.data_source_id !== source.id || keyOf(row) !== key) throw syncError("NOTION_ROW_MOVED");
    const prior = remembered?.lastLive || remembered?.base;
    const record = isTrashed(row) && prior ? tombstone(prior) : await readRow(row, prior);
    return { row, record, revision: revisionOf(row) };
  }

  async function write(source, record, known, operation, persist) {
    const key = keyFor(record);
    let row = known?.row;
    if (!row) {
      const existing = await query(source.id, { property: "Loop Key", rich_text: { equals: key } });
      if (existing.length > 1) throw syncError("NOTION_DUPLICATE_ROW");
      row = existing[0];
      if (row && revisionOf(row)) throw syncError("NOTION_REMOTE_CHANGED");
      if (!row) {
        if (Date.now() - (operation.createAt || 0) < 60_000) throw syncError("NOTION_CREATE_RETRY");
        operation.createAt = Date.now();
        await persist();
        row = await api.request("/pages", { method: "POST", body: {
          parent: { type: "data_source_id", data_source_id: source.id }, properties: properties(record),
        } });
      }
    }
    if (isTrashed(row) && record.value) {
      await api.request("/pages/" + row.id, { method: "PATCH", body: { in_trash: false } });
      row = await page(row.id);
    }
    const before = revisionOf(row);
    if (operation.revision && operation.revision === before) {
      const committed = await readRow(row);
      if (digest(committed) === digest(record)) return { row, record: committed, revision: before };
      throw syncError("NOTION_REMOTE_CHANGED");
    }
    if (before && record.value === null && known?.record?.value === null) return { row, record: known.record, revision: before };
    if (!before && record.value === null) throw syncError("NOTION_REMOTE_CHANGED");
    const edits = readEdits(row);
    const revision = digest({ record, prev: before, edits });
    operation.revision = revision;
    await persist();
    const payload = encode(record, revision, before, edits);
    const existingBlocks = await children(row.id);
    const cachedBlocks = findChunks(existingBlocks, revision).parts;
    const missing = payload.filter((chunk, index) => {
      if (cachedBlocks.has(index) && cachedBlocks.get(index) !== chunk) throw syncError("NOTION_RECORD_DAMAGED");
      return !cachedBlocks.has(index);
    });
    const paragraphs = readingBlocks(record, existingBlocks);
    for (let index = 0; index < paragraphs.length; index += 3) {
      await api.request("/blocks/" + row.id + "/children", {
        method: "PATCH", body: { children: paragraphs.slice(index, index + 3) },
      });
    }
    for (let index = 0; index < missing.length; index += 5) {
      await api.request("/blocks/" + row.id + "/children", {
        method: "PATCH",
        body: { children: missing.slice(index, index + 5).map(content => ({
          type: "code", code: { language: "plain text", rich_text: rich(content) },
        })) },
      });
    }
    const fresh = await page(row.id);
    if (revisionOf(fresh) !== before || digest(fresh.properties) !== digest(row.properties) || isTrashed(fresh) !== isTrashed(row)) {
      throw syncError("NOTION_REMOTE_CHANGED");
    }
    const committed = await api.request("/pages/" + row.id, {
      method: "PATCH",
      body: { properties: properties(record, revision) },
    });
    if (revisionOf(committed) !== revision || digest(readEdits(committed)) !== digest(edits)) throw syncError("NOTION_REMOTE_CHANGED");
    return { row: committed, record, revision };
  }

  return { page, database, scan, lookup, write };
}

module.exports = { createRemote, keyFor, properties, encode, decode };
