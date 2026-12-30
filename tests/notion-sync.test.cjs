const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { notionFixture } = require("./fixtures/notion-api.cjs");
const { createNotionApi, pageId } = require("../app/main/notion-sync/api.cjs");
const { createRemote, keyFor, properties } = require("../app/main/notion-sync/remote.cjs");
const { synchronize, previewSync } = require("../app/main/notion-sync/engine.cjs");
const { createVault, writeJson } = require("../app/main/notion-sync/persistence.cjs");
const { collect, digest, portableRecord } = require("../app/main/notion-sync/model.cjs");
const { createNotionController } = require("../app/main/notion-sync/controller.cjs");
const { createAttemptLog } = require("../app/main/notion-sync/attempts.cjs");
const { resolveConflict } = require("../app/main/notion-sync/resolution.cjs");
const { openNotionView } = require("../app/main/notion-sync/views.cjs");
const { normalizeTaskData } = require("../app/main/storage.cjs");
const { taskShareStore } = require("../app/main/task-share-store.cjs");
const { createServer } = require("../services/notion-oauth/server.cjs");

const { createDirectOAuth, createOAuthCallback, validateOAuthApp, DEFAULT_REDIRECT_URI } = require("../app/main/notion-sync/oauth.cjs");
const { authorizeInBrowser } = require("../app/main/notion-sync/oauth-loopback.cjs");
const net = require("node:net");

const asIso = "2026-01-01T00:00:00.000Z";
const auth = "fixture-token";
const task = (id, values = {}) => ({ id, title: id, groupId: "", createdAt: asIso, updatedAt: asIso, ...values });
const rich = content => ({ type: "rich_text", rich_text: [{ plain_text: content }] });
const title = content => ({ type: "title", title: [{ plain_text: content }] });
const checkbox = value => ({ type: "checkbox", checkbox: value });
const record = (data, key) => collect(data).get(key);
const makeDirectory = async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "loop-notion-suite-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
};
async function remoteFixture(t) {
  const fixture = notionFixture();
  const server = await fixture.start();
  t.after(server.close);
  const construct = token => createRemote(createNotionApi(token, { base: server.base, spacing: 0, wait: async () => {} }));
  return { fixture, server, remote: construct(auth) };
}
function session(initial, remote, parent) {
  let data = normalizeTaskData(initial);
  let ledger = { version: 1 };
  let durable = structuredClone(ledger);
  const conflicts = new Map();
  let beforeApply;
  let postApplyError;
  const persist = async () => { durable = structuredClone(ledger); };
  const preserveConflict = async conflict => { conflicts.set(conflict.id, conflict); };
  const apply = async fn => {
    await beforeApply?.();
    const next = await fn(data);
    if (next) data = next;
    if (postApplyError && next) throw postApplyError;
  };
  const sync = (mode, extended = true) => synchronize({ mode, extended,
    read: async () => data, normalize: normalizeTaskData, apply, remote, parent, ledger, persist, preserveConflict,
    listConflicts: async () => [...conflicts.values()],
  });
  return { get data() { return data; }, get ledger() { return ledger; }, conflicts, sync,
    async resolve(conflict, choice, fields) {
      const source = await remote.database(parent, ledger, persist);
      return resolveConflict({ conflict, choice, fields, version: digest(conflict.value), ledger, remote, source,
        store: { read: async () => data, applyCloud: apply }, normalize: normalizeTaskData,
        persist, preserveConflict, now: Date.now });
    },
    edit: fn => { data = normalizeTaskData(fn(data)); },
    beforeApply: fn => { beforeApply = fn; },
    postApplyError: error => { postApplyError = error; },
    restart: () => { ledger = structuredClone(durable); } };
}
function rowFor(fixture, data, key) {
  const expected = keyFor(record(data, key));
  return [...fixture.pages.values()].find(page => page.properties["Loop Key"]?.rich_text[0]?.text?.content === expected);
}

test("round trips native rows, legacy histories, nested nodes, states, archives and raw Markdown", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const notes = "# 中文 ⤷\r\n\r\n| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\n" +
    "\u0000 ![注释](attachments/图.png) <!-- literal -->\n" + randomBytes(102_000).toString("hex");
  const a = session({ tasks: [task("a", { title: "原始任务", groupId: "g", status: "active", priority: "high", deadlineAt: asIso,
    history: [[asIso, "旧处理记录"]], knowledgeLinks: ["n"], nodes: [{ id: "top", title: "首层", status: "custom_wait",
      createdAt: asIso, children: [{ id: "child", title: "深层", note: "节点 Markdown", status: "done", createdAt: asIso }] }],
  })], taskGroups: [{ id: "g", title: "开发", order: 1 }], nodeStates: [{ id: "custom_wait", name: "待处理", color: "#445566" }],
  knowledgeDocuments: [{ id: "n", creatorTaskId: "a", title: "未改写原文", notes, createdAt: asIso,
    knowledgeNote: { filePath: "/synthetic/fixture.md", documentState: "SAVED", lastSavedHash: "a".repeat(64) } }],
  recentlyDeleted: [{ id: "archive", kind: "node", ownerTaskId: "a", deletedAt: asIso, record: { id: "deleted", note: "归档原文" } }],
  taskActivity: [{ id: "past", taskId: "a", targetId: "a", targetKind: "task", kind: "created", at: asIso, title: "旧版" }],
  }, remote, fixture.parentId);
  assert.equal((await a.sync()).pushed, 6);
  const b = session({}, remote, fixture.parentId);
  assert.equal((await b.sync()).pulled, 6);
  assert.equal(record(b.data, "note:n").value.notes, notes);
  assert.equal(b.data.knowledgeDocuments[0].knowledgeNote.filePath, null);
  for (const key of ["task:a", "note:n", "group:g", "state:custom_wait", "archive:archive", "history:past"]) {
    assert.deepEqual(record(b.data, key), record(a.data, key));
  }
  const row = rowFor(fixture, a.data, "task:a");
  assert.equal(row.properties.Name.title[0].text.content, "原始任务");
  assert.equal(row.properties.Priority.select.name, "high");
  fixture.update(row.id, { Name: title("Notion 改名"), Status: { type: "select", select: { name: "done" } } });
  const note = rowFor(fixture, a.data, "note:n");
  fixture.update(note.id, { Markdown: rich("# Notion 原文\n") });
  assert.equal((await a.sync()).pulled, 2);
  assert.equal(a.data.tasks[0].title, "Notion 改名");
  assert.equal(a.data.tasks[0].status, "done");
  assert.equal(a.data.tasks[0].nodes[0].children[0].note, "节点 Markdown");
  assert.equal(a.data.knowledgeDocuments[0].knowledgeNote.filePath, "/synthetic/fixture.md");
  assert.equal(a.data.knowledgeDocuments[0].knowledgeNote.dirty, true);
  assert.equal(a.data.knowledgeDocuments[0].notes, "# Notion 原文\n");
  const native = fixture.addPage("Notion 新建", { Priority: { type: "select", select: { name: "low" } } });
  const changes = await a.sync();
  assert.equal(changes.pulled, 1);
  assert.equal(changes.pushed, 0);
  assert.equal(a.data.tasks.find(item => item.id === "notion-" + native.id).priority, "low");
  assert.ok(fixture.calls.some(call => call.cursor), "queries page through Notion data source");
});

test("handoff carries note IDs while both clients keep their own save directories and file bindings", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const settings = name => ({
    uiPreferences: { knowledgeDefaultSaveDir: "/synthetic/" + name + "/default" },
    knowledgeWorkspace: { saveDirectoriesByTask: { a: "/synthetic/" + name + "/project" } },
  });
  const place = { at: asIso, target: "tablet", noteId: "n", nodeId: "" };
  const a = session({ ...settings("alpha"), tasks: [task("a", { knowledgeNoteIds: ["n"], continuation: place })],
    knowledgeDocuments: [{ id: "n", title: "共享笔记", creatorTaskId: "a", notes: "original", createdAt: asIso,
      knowledgeNote: { filePath: "/synthetic/alpha/project/bound.md", documentState: "SAVED" } }],
  }, remote, fixture.parentId);
  const b = session({ uiPreferences: settings("beta").uiPreferences }, remote, fixture.parentId);
  const sent = [];
  fixture.setHook(({ body, handle }) => { sent.push(JSON.stringify(body)); return handle(); });
  await a.sync();
  await b.sync("receive");
  assert.deepEqual(b.data.tasks[0].continuation, place);
  assert.deepEqual(b.data.knowledgeWorkspace.saveDirectoriesByTask, {});
  assert.equal(b.data.knowledgeDocuments[0].knowledgeNote.filePath, null);
  assert.equal(b.data.uiPreferences.knowledgeDefaultSaveDir, "/synthetic/beta/default");
  b.edit(data => ({ ...data, ...settings("beta") }));
  assert.equal((await b.sync()).pushed, 0, "a local save directory change does not upload a task");
  b.edit(data => ({ ...data,
    tasks: [{ ...data.tasks[0], continuation: { ...place, target: "desktop" } }],
    knowledgeDocuments: [{ ...data.knowledgeDocuments[0], notes: "edited" }],
  }));
  await b.sync();
  await a.sync("receive");
  assert.deepEqual(a.data.tasks[0].continuation, { ...place, target: "desktop" });
  assert.equal(a.data.knowledgeDocuments[0].notes, "edited");
  assert.equal(a.data.knowledgeDocuments[0].knowledgeNote.filePath, "/synthetic/alpha/project/bound.md");
  assert.equal(a.data.knowledgeDocuments[0].knowledgeNote.dirty, true);
  for (const [client, name] of [[a, "alpha"], [b, "beta"]]) {
    assert.deepEqual(client.data.knowledgeWorkspace.saveDirectoriesByTask, settings(name).knowledgeWorkspace.saveDirectoriesByTask);
    assert.equal(client.data.uiPreferences.knowledgeDefaultSaveDir, settings(name).uiPreferences.knowledgeDefaultSaveDir);
    assert.doesNotMatch(JSON.stringify([...collect(client.data, { extended: true }).values()]), /synthetic|saveDirectoriesByTask|knowledgeDefaultSaveDir/);
  }
  assert.doesNotMatch(sent.join(""), /synthetic|saveDirectoriesByTask|knowledgeDefaultSaveDir/);
});

test("archives preserve Markdown without exposing the bound machine path", () => {
  const data = normalizeTaskData({ recentlyDeleted: [{
    id: "fixture-note-archive", kind: "note", objectId: "note", deletedAt: asIso, body: "# 原文\n",
    sourcePath: "/synthetic/path.md", knowledgeNote: { filePath: "/synthetic/path.md" },
    record: { id: "note", notes: "# 原文\n", knowledgeNote: { filePath: "/synthetic/path.md" } },
  }] });
  const archived = record(data, "archive:fixture-note-archive").value;
  assert.equal(archived.body, "# 原文\n");
  assert.equal(archived.record.notes, archived.body);
  assert.doesNotMatch(JSON.stringify(archived), /synthetic\/path/);
});

test("legacy snapshots keep existing memberships, seed new clients and backfill explicit membership", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const own = { id: "own", title: "Owned", creatorTaskId: "a", notes: "# owned", createdAt: asIso };
  const reference = { id: "ref", title: "Reference", creatorTaskId: "b", notes: "# reference", createdAt: asIso };
  const data = normalizeTaskData({ tasks: [task("a", {
    title: "original", knowledgeNoteIds: ["ref"], activeKnowledgeId: "ref",
  })], knowledgeDocuments: [own, reference] });
  const seedLedger = {};
  const source = await remote.database(fixture.parentId, seedLedger, async () => {});
  const original = record(data, "task:a");
  const legacy = { ...original, value: portableRecord("task", original.value, { legacy: true }) };
  const written = await remote.write(source, legacy, null, {}, async () => {});
  await remote.write(source, record(data, "note:own"), null, {}, async () => {});
  await remote.write(source, record(data, "note:ref"), null, {}, async () => {});
  const a = session(data, remote, fixture.parentId);
  a.ledger.entries = { [keyFor(legacy)]: { page: written.row.id, revision: written.revision, base: legacy, localHash: digest(legacy) } };
  const b = session({}, remote, fixture.parentId);
  await b.sync();
  assert.deepEqual(b.data.tasks[0].knowledgeNoteIds, ["own"]);
  fixture.update(written.row.id, { "Edit title": rich("cloud renamed") });
  await a.sync();
  assert.equal(a.data.tasks[0].title, "cloud renamed");
  assert.deepEqual(a.data.tasks[0].knowledgeNoteIds, ["ref"]);
  assert.equal(a.data.tasks[0].activeKnowledgeId, "ref");
  assert.equal(a.conflicts.size, 0);
  await a.sync();
  await b.sync();
  assert.deepEqual(b.data.tasks[0].knowledgeNoteIds, ["ref"]);
  assert.equal(b.data.tasks[0].activeKnowledgeId, "");
});

test("membership order, shared references, explicit empty lists and task restores round trip", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [
    task("a", { knowledgeNoteIds: ["ref", "own"] }), task("b", { knowledgeNoteIds: ["ref"] }),
  ], knowledgeDocuments: [
    { id: "own", title: "Owned", creatorTaskId: "a", notes: "# owned", createdAt: asIso },
    { id: "ref", title: "Reference", creatorTaskId: "b", notes: "# reference", createdAt: asIso,
      knowledgeNote: { filePath: "/synthetic/fixture.md", documentState: "SAVED" } },
  ] }, remote, fixture.parentId);
  const b = session({}, remote, fixture.parentId);
  await a.sync();
  await b.sync();
  assert.deepEqual(b.data.tasks.map(task => task.knowledgeNoteIds), [["ref", "own"], ["ref"]]);
  assert.equal(b.data.knowledgeDocuments.find(note => note.id === "ref").knowledgeNote.filePath, null);
  b.edit(data => ({ ...data, tasks: data.tasks.map(task => task.id === "a" ? { ...task, knowledgeNoteIds: [] } : task) }));
  await b.sync();
  await a.sync();
  assert.deepEqual(a.data.tasks.map(task => task.knowledgeNoteIds), [[], ["ref"]]);
  assert.equal(a.data.knowledgeDocuments.find(note => note.id === "ref").knowledgeNote.filePath, "/synthetic/fixture.md");
  const row = rowFor(fixture, a.data, "task:b");
  fixture.trash(row.id, true);
  await a.sync();
  assert.deepEqual(a.data.recentlyDeleted.find(entry => entry.objectId === "b").record.knowledgeNoteIds, ["ref"]);
  fixture.trash(row.id, false);
  await a.sync();
  assert.deepEqual(a.data.tasks.find(task => task.id === "b").knowledgeNoteIds, ["ref"]);
});

test("keeps both task versions for concurrent changes and again for an edit during pull", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const local = session({ tasks: [task("a", { notes: "original" })] }, remote, fixture.parentId);
  await local.sync();
  const row = rowFor(fixture, local.data, "task:a");
  fixture.update(row.id, { Markdown: rich("remote original"), Name: title("remote title") });
  local.edit(data => ({ ...data, tasks: [task("a", { title: "local title", notes: "local original" })] }));
  await local.sync();
  assert.equal(local.conflicts.size, 1);
  const branches = [...local.conflicts.values()][0].value.variants.map(item => item.value.notes);
  assert.deepEqual(branches.sort(), ["local original", "remote original"]);
  assert.equal(local.data.tasks[0].title, "local title");
  await local.sync();
  assert.equal(local.conflicts.size, 1);
  assert.equal([...fixture.pages.values()].filter(page => page.properties.Type?.select?.name === "conflict").length, 1);
  fixture.update(row.id, { Name: title("remote during network") });
  local.beforeApply(() => {
    local.beforeApply(null);
    local.edit(data => ({ ...data, tasks: [task("a", { title: "edited during pull", notes: "local original" })] }));
  });
  assert.ok((await local.sync()).pending > 0);
  assert.equal(local.data.tasks[0].title, "edited during pull");
  await local.sync();
  assert.equal(local.conflicts.size, 2);
});

test("retains Notion edits made inside the final write window and detects divergent Loop revisions", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("a", { title: "initial" })] }, remote, fixture.parentId);
  const b = session({}, remote, fixture.parentId);
  await a.sync();
  await b.sync();
  const row = rowFor(fixture, a.data, "task:a");
  a.edit(data => ({ ...data, tasks: [task("a", { title: "Loop before patch" })] }));
  fixture.setHook(({ route, method, handle }) => {
    if (method === "PATCH" && route === "/pages/" + row.id) {
      fixture.setHook(null);
      fixture.update(row.id, { "Edit title": rich("Notion during patch") });
    }
    return handle();
  });
  await assert.rejects(a.sync, { code: "NOTION_REMOTE_CHANGED" });
  await a.sync();
  const variants = [...a.conflicts.values()][0].value.variants;
  assert.deepEqual(variants.map(item => item.value.title).sort(), ["Loop before patch", "Notion during patch"]);
  await b.sync();
  a.edit(data => ({ ...data, tasks: [task("a", { title: "A edits concurrently" })] }));
  b.edit(data => ({ ...data, tasks: [task("a", { title: "B edits concurrently" })] }));
  let writes = 0;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  fixture.setHook(async ({ route, method, handle }) => {
    if (method === "PATCH" && route === "/pages/" + row.id) {
      if (++writes === 2) release();
      await barrier;
      return [200, structuredClone(handle()[1])];
    }
    return handle();
  });
  await Promise.all([a.sync(), b.sync()]);
  fixture.setHook(null);
  await a.sync();
  await b.sync();
  assert.ok([...a.conflicts.values(), ...b.conflicts.values()].some(conflict =>
    conflict.value.variants.map(item => item.value.title).sort().join() === "A edits concurrently,B edits concurrently"));
});

test("conflict resolution survives an interrupted audit, keeps both versions and imports the audit on a second client", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("a", { notes: "base" })] }, remote, fixture.parentId);
  const b = session({}, remote, fixture.parentId);
  await a.sync();
  await b.sync();
  const row = rowFor(fixture, a.data, "task:a");
  a.edit(data => ({ ...data, tasks: [task("a", { notes: "A keeps this body" })] }));
  fixture.update(row.id, { Markdown: rich("Notion alternative") });
  await a.sync();
  const [conflict] = a.conflicts.values();
  const choice = conflict.value.variants.findIndex(item => item.value.notes === "A keeps this body");
  const audit = [...fixture.pages.values()].find(page => page.properties.Type?.select?.name === "conflict");
  fixture.setHook(({ route, method, handle }) => {
    if (method === "PATCH" && route === "/pages/" + audit.id) {
      fixture.setHook(null);
      handle();
      return "drop";
    }
    return handle();
  });
  await assert.rejects(() => a.resolve(conflict, choice), { code: "NOTION_NETWORK" });
  assert.equal(a.conflicts.get(conflict.id).value.resolution, undefined);
  a.restart();
  const receipt = await a.resolve(conflict, choice);
  assert.equal(receipt.selected, digest(conflict.value.variants[choice]));
  assert.deepEqual(a.ledger.resolutions, {});
  await b.sync();
  assert.equal(b.data.tasks[0].notes, "A keeps this body");
  assert.deepEqual(b.conflicts.get(conflict.id).value.variants, conflict.value.variants);
  assert.deepEqual(b.conflicts.get(conflict.id).value.resolution, receipt);
  assert.deepEqual(await a.resolve(a.conflicts.get(conflict.id), choice), receipt);
  assert.equal([...fixture.pages.values()].filter(page => page.properties.Type?.select?.name === "conflict").length, 1);
});

test("conflict resolution refuses a stale record and a subsequent sync preserves both newer edits", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const local = session({ tasks: [task("a", { notes: "base" })] }, remote, fixture.parentId);
  await local.sync();
  const row = rowFor(fixture, local.data, "task:a");
  local.edit(data => ({ ...data, tasks: [task("a", { notes: "local first" })] }));
  fixture.update(row.id, { Markdown: rich("remote first") });
  await local.sync();
  const [conflict] = local.conflicts.values();
  local.edit(data => ({ ...data, tasks: [task("a", { notes: "new local" })] }));
  fixture.update(row.id, { Markdown: rich("new remote") });
  const writes = () => fixture.calls.filter(call => call.method === "PATCH").length;
  const before = writes();
  await assert.rejects(() => local.resolve(conflict, 0), { code: "NOTION_CONFLICT_STALE" });
  assert.equal(writes(), before);
  assert.equal(local.conflicts.get(conflict.id).value.resolution, undefined);
  await local.sync();
  assert.ok([...local.conflicts.values()].some(item =>
    item.value.variants.map(variant => variant.value.notes).sort().join() === "new local,new remote"));
});

test("a confirmed deletion conflict archives the live task and retains its previous version", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const local = session({ tasks: [task("a", { notes: "base" })] }, remote, fixture.parentId);
  await local.sync();
  const row = rowFor(fixture, local.data, "task:a");
  local.edit(data => ({ ...data, tasks: [task("a", { notes: "locally edited before deletion" })] }));
  fixture.trash(row.id, true);
  await local.sync();
  const [conflict] = local.conflicts.values();
  assert.equal(local.data.tasks[0].notes, "locally edited before deletion");
  const choice = conflict.value.variants.findIndex(item => item.value === null);
  const resolution = await local.resolve(conflict, choice);
  assert.equal(resolution.choice, choice);
  assert.equal(local.data.tasks.length, 0);
  assert.equal(local.data.recentlyDeleted.find(item => item.objectId === "a").record.notes, "locally edited before deletion");
  assert.equal(local.conflicts.get(conflict.id).value.variants.find(item => item.value)?.value.notes,
    "locally edited before deletion");
  assert.equal(fixture.pages.get(row.id).in_trash, true);
});

test("views reuse a lost-create receipt, preserve existing views and keep native group IDs", async t => {
  const { fixture, remote, server } = await remoteFixture(t);
  const local = session({ tasks: [task("a", { groupId: "stable-group" })],
    taskGroups: [{ id: "stable-group", title: "Readable group" }] }, remote, fixture.parentId);
  await local.sync();
  const api = createNotionApi(auth, { base: server.base, spacing: 0 });
  const ledger = local.ledger;
  const opened = [];
  const open = async mode => openNotionView({ mode, remote, api, ledger, persist: async () => {},
    source: await remote.database(fixture.parentId, ledger, async () => {}), openExternal: async url => opened.push(url) });
  for (const name of ["Existing", "Already customized"]) {
    const id = randomUUID();
    fixture.views.set(id, { id, name, type: "table", data_source_id: fixture.sourceId });
  }
  const existing = structuredClone(fixture.views);
  fixture.setHook(({ route, method, handle }) => {
    if (route === "/views" && method === "POST") {
      fixture.setHook(null);
      handle();
      return "drop";
    }
    return handle();
  });
  assert.equal((await open("tasks")).warning, "NOTION_VIEW_UNAVAILABLE");
  assert.doesNotMatch(opened.at(-1), /\?v=/);
  assert.equal((await open("tasks")).warning, "");
  assert.match(opened.at(-1), /\?v=/);
  assert.equal((await open("notes")).warning, "");
  assert.equal((await open("notes")).warning, "");
  assert.ok(fixture.calls.some(call => call.route === "/views" && call.cursor));
  assert.equal(fixture.calls.filter(call => call.route === "/views" && call.method === "POST").length, 2);
  for (const [id, view] of existing) assert.deepEqual(fixture.views.get(id), view);
  const board = fixture.views.get(ledger.views.tasks.id);
  assert.equal(board.type, "board");
  assert.equal(board.filter.and[0].select.equals, "task");
  assert.equal(fixture.views.get(ledger.views.notes.id).filter.and[0].select.equals, "note");
  const row = rowFor(fixture, local.data, "task:a");
  assert.equal(row.properties.Group.rich_text[0].text.content, "stable-group");
  assert.equal(row.properties["Loop Group Name"].rich_text[0].text.content, "Readable group");
  const before = structuredClone(board);
  board.type = "table";
  assert.equal((await open("tasks")).warning, "NOTION_VIEW_NAME_TAKEN");
  assert.deepEqual(board, { ...before, type: "table" });
});

test("uses explicit tombstones for deletes, handles native trash and restore, and keeps prior archive data", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const local = session({ tasks: [task("a", { notes: "Keep raw data" })] }, remote, fixture.parentId);
  await local.sync();
  const row = rowFor(fixture, local.data, "task:a");
  fixture.trash(row.id, true);
  assert.equal((await local.sync()).pulled, 1);
  assert.equal(local.data.tasks.length, 0);
  assert.equal(local.data.recentlyDeleted[0].record.notes, "Keep raw data");
  fixture.trash(row.id, false);
  await local.sync();
  assert.equal(local.data.tasks[0].notes, "Keep raw data");
  assert.equal(local.data.recentlyDeleted.length, 0);
  local.edit(data => ({ ...data, tasks: [] }));
  await local.sync();
  assert.equal(row.properties.Deleted.checkbox, true);
  fixture.update(row.id, { Deleted: checkbox(false) });
  await local.sync();
  assert.equal(local.data.tasks[0].notes, "Keep raw data");
  fixture.pages.delete(row.id);
  await assert.rejects(local.sync, { code: "NOTION_NOT_FOUND" });
  assert.equal(local.data.tasks[0].notes, "Keep raw data");
});

test("recovers a lost create, interrupted append, lost commit receipt and local apply interruption", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const local = session({ tasks: [task("a", { notes: "resume" })] }, remote, fixture.parentId);
  let fail = "create";
  fixture.setHook(({ method, route, handle }) => {
    if (fail === "create" && method === "POST" && route === "/pages") { fail = "append"; handle(); return "drop"; }
    if (fail === "append" && method === "PATCH" && route.endsWith("/children")) { fail = "commit"; handle(); return "drop"; }
    if (fail === "commit" && method === "PATCH" && route.startsWith("/pages/")) { fail = ""; handle(); return "drop"; }
    return handle();
  });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(local.sync, { code: "NOTION_NETWORK" });
    local.restart();
  }
  await local.sync();
  assert.equal(fixture.calls.filter(call => call.method === "POST" && call.route === "/pages").length, 1);
  assert.equal(fixture.calls.filter(call => call.method === "PATCH" && call.route.endsWith("/children")).length, 1);
  const row = rowFor(fixture, local.data, "task:a");
  fixture.update(row.id, { Name: title("crash recovery") });
  local.postApplyError(new Error("Primary database committed before ledger write"));
  await assert.rejects(local.sync, /Primary database committed/);
  local.restart();
  local.postApplyError(null);
  await local.sync();
  assert.equal(local.data.tasks[0].title, "crash recovery");
  assert.equal(local.conflicts.size, 0);
});

test("waits for Notion Retry-After, follows cursor pagination and parses safe parent IDs", async t => {
  const { fixture, server } = await remoteFixture(t);
  let denied = true;
  fixture.setHook(({ handle }) => {
    if (denied) { denied = false; return [429, {}, { "Retry-After": "7" }]; }
    return handle();
  });
  const waits = [];
  const api = createNotionApi(auth, { base: server.base, spacing: 0, wait: async ms => waits.push(ms) });
  assert.equal((await api.request("/users/me")).name, "Fixture");
  assert.deepEqual(waits, [7000]);
  assert.equal(pageId("https://workspace.notion.site/" + fixture.parentId.replaceAll("-", "") + "?foo=bar"), fixture.parentId);
  assert.equal(pageId("https://app.notion.com/p/" + fixture.parentId.replaceAll("-", "")), fixture.parentId);
  assert.equal(pageId("https://notion.so.example.com/" + fixture.parentId), "");
});

test("an autosave from before a pull rebases unrelated changes and archives overlapping edits", async () => {
  let data = normalizeTaskData({ tasks: [task("a"), task("b")] });
  const conflicts = [];
  const store = taskShareStore({ read: async () => data, write: async next => { data = normalizeTaskData(next); return data; },
    assertWritable: () => {}, cloud: { normalize: normalizeTaskData, preserveConflict: async item => conflicts.push(item), changed() {} } });
  const old = await store.readForRenderer();
  await store.applyCloud(current => ({ ...current, tasks: [task("a", { title: "Cloud A" }), task("b")] }), () => {});
  await store.save({ ...old, tasks: [task("a"), task("b", { title: "Local B" })] }, old.shareRevision);
  assert.deepEqual(data.tasks.map(item => item.title), ["Cloud A", "Local B"]);
  await store.save({ ...old, tasks: [task("a", { title: "Local A" }), task("b", { title: "Local B" })] }, old.shareRevision);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].value.variants.map(item => item.value.title).sort(), ["Cloud A", "Local A"]);
  assert.equal(data.tasks[0].title, "Local A");
});

test("stores credentials only through safeStorage and refuses the basic text backend", async t => {
  const directory = await makeDirectory(t);
  let keyAvailable = true;
  const fake = { isEncryptionAvailable: () => keyAvailable, getSelectedStorageBackend: () => "keychain",
    encryptString: () => Buffer.from([177, 27]), decryptString: () => '{"accessToken":"fixture-only","method":"token"}' };
  const vault = createVault(directory, fake, { platform: "linux" });
  const secret = "fixture-only";
  await vault.write({ accessToken: secret, method: "token" });
  assert.doesNotMatch(await fs.readFile(path.join(directory, "connection.json"), "utf8"), /fixture-only/);
  assert.equal((await vault.read()).accessToken, secret);
  keyAvailable = false;
  await assert.rejects(vault.read, { code: "NOTION_ENCRYPTION_UNAVAILABLE" });
  await assert.rejects(async () => createVault(directory, { ...fake, isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "basic_text" }, { platform: "linux" }).write({ accessToken: secret }), { code: "NOTION_ENCRYPTION_UNAVAILABLE" });
  await vault.clear();
  assert.equal(await vault.read(), null);
});

test("manual scheduling preserves toggles and stops every automatic trigger, then resumes", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server } = await remoteFixture(t);
  await writeJson(path.join(directory, "preferences.json"), { hours: 0, startup: true, quit: true });
  const timers = new Map();
  let timerId = 0;
  const safeStorage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: value => Buffer.from(value), decryptString: value => value.toString() };
  const data = normalizeTaskData({});
  const create = () => createNotionController({ directory, safeStorage, notify() {}, apiOptions: { base: server.base, spacing: 0 },
    store: { read: async () => data },
    onTimer: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    offTimer: id => timers.delete(id),
  });
  const controller = create();
  await controller.init();
  const preview = await controller.dispatch("token", { token: auth, parent: fixture.parentId });
  assert.equal(preview.preview.parent.id, fixture.parentId);
  assert.equal(preview.connection, null);
  assert.equal(preview.due, null);
  assert.ok(fixture.calls.every(call => call.method === "GET" || call.method === "POST" && call.route === "/search"));
  await controller.dispatch("confirmBinding", { id: preview.preview.id });
  await controller.run();
  const completed = fixture.calls.length;
  controller.start();
  await controller.run("timer");
  await controller.beforeQuit();
  assert.equal(fixture.calls.length, completed);
  assert.equal(timers.size, 0);
  const restarted = create();
  const loaded = await restarted.init();
  assert.equal(loaded.connection.parent.id, fixture.parentId);
  assert.equal(Object.hasOwn(loaded.connection, "accessToken"), false);
  assert.deepEqual(loaded.preferences, { hours: 0, startup: true, quit: true });
  restarted.start();
  const resumed = await restarted.dispatch("preferences", { hours: 12 });
  assert.equal(resumed.preferences.startup, true);
  assert.equal(resumed.preferences.quit, true);
  assert.ok(resumed.due > Date.now());
  assert.equal(timers.size, 1);
});

test("first binding rejects old confirmations and refreshes changed upload estimates without writing", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server } = await remoteFixture(t);
  let data = normalizeTaskData({ tasks: [task("a")] });
  const controller = createNotionController({ directory, notify() {}, apiOptions: { base: server.base, spacing: 0 },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
      encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    store: { read: async () => data },
  });
  await controller.init();
  const first = (await controller.dispatch("token", { token: auth, parent: fixture.otherParentId })).preview;
  assert.equal(first.uploads, 1);
  await controller.dispatch("changeTarget");
  const selected = (await controller.dispatch("token", { parent: fixture.parentId })).preview;
  assert.notEqual(first.id, selected.id);
  assert.equal((await controller.dispatch("confirmBinding", { id: first.id })).actionError, "NOTION_PREVIEW_EXPIRED");
  data = normalizeTaskData({ tasks: [task("a"), task("b")],
    knowledgeDocuments: [{ id: "note", title: "Synthetic note", notes: "# fixture", createdAt: asIso }],
    taskGroups: [{ id: "g", title: "Synthetic group" }] });
  const changed = await controller.dispatch("confirmBinding", { id: selected.id });
  assert.equal(changed.actionError, "NOTION_PREVIEW_CHANGED");
  assert.equal(changed.preview.uploads, 4);
  assert.deepEqual(changed.preview.breakdown, { tasks: 2, notes: 1, other: 1 });
  assert.equal(changed.connection, null);
  await controller.dispatch("cancelAuthorization");
  assert.equal((await controller.dispatch("confirmBinding", { id: changed.preview.id })).actionError, "NOTION_PREVIEW_EXPIRED");
  assert.equal(controller.snapshot().due, null);
  assert.ok(fixture.calls.every(call => call.method === "GET" || call.method === "POST" && call.route === "/search"));
  await assert.rejects(fs.access(path.join(directory, "connection.json")), { code: "ENOENT" });
});

test("pending review counts local changes without returning titles or reading Notion; read-only retry stays read-only", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server } = await remoteFixture(t);
  let data = normalizeTaskData({ tasks: [task("one"), task("removed")] });
  let time = Date.now();
  const create = async () => {
    const controller = createNotionController({ directory, notify() {}, now: () => time,
      apiOptions: { base: server.base, spacing: 0, wait: async () => {} },
      safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
        encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
      store: { read: async () => data },
    });
    await controller.init();
    return controller;
  };
  const a = await create();
  const { preview } = await a.dispatch("token", { token: auth, parent: fixture.parentId });
  await a.dispatch("confirmBinding", { id: preview.id });
  assert.equal((await a.run()).status, "synced");
  const before = fixture.calls.length;
  const marker = "private-only";
  data = normalizeTaskData({ tasks: [task("one", { description: marker }),
    task("two", { title: "file:///Users/" + marker + "/private.md" })] });
  a.markDirty();
  const { pending } = await a.dispatch("pending");
  assert.equal(pending.total, 3);
  const key = keyFor(record(data, "task:two"));
  assert.deepEqual(pending.groups, [{ kind: "task", count: 3, added: 1, edited: 1, removed: 1, verify: 0, protected: 1, key }]);
  assert.equal(pending.protectedCount, 1);
  assert.doesNotMatch(JSON.stringify(pending), /private-only|Users|fixture-token/);
  assert.deepEqual(await a.dispatch("locate", { key, pending: true }), { taskId: "two" });
  data = normalizeTaskData({ tasks: [task("one", { description: marker })] });
  assert.equal((await a.dispatch("locate", { key, pending: true })).actionError, "NOTION_PREVIEW_CHANGED");
  assert.equal(fixture.calls.length, before);
  fixture.setHook(({ route, handle }) => route.endsWith("/query") ? [429, {}, { "Retry-After": "120" }] : handle());
  assert.equal((await a.dispatch("receive")).problem, "NOTION_RATE_LIMITED");
  await a.beforeQuit();
  fixture.setHook(null);
  time += 121000;
  const b = await create();
  const retried = await b.run("retry");
  assert.equal(retried.latestAttempt.trigger, "receive");
  assert.equal(retried.status, "pending");
  assert.equal(retried.pendingCount, 2);
  assert.ok(fixture.calls.slice(before).every(call => call.method === "GET" || call.route.endsWith("/query")));
  assert.equal((await b.run()).status, "synced");
  assert.equal((await b.dispatch("pending")).pending.total, 0);
  assert.equal(fixture.calls.slice(before).some(call => call.method === "PATCH"), true);
});

test("persistent failure history retains the prior success and honors long Retry-After without losing the queue", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server } = await remoteFixture(t);
  await writeJson(path.join(directory, "preferences.json"), { hours: 12, startup: false, quit: false });
  let data = normalizeTaskData({ tasks: [task("a")] });
  let now = Date.now();
  const create = () => createNotionController({ directory, notify() {}, now: () => now,
    apiOptions: { base: server.base, spacing: 0, wait: async () => {} },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
      encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    store: { read: async () => data },
  });
  const controller = create();
  t.after(() => controller.beforeQuit());
  await controller.init();
  controller.start();
  const { preview } = await controller.dispatch("token", { token: auth, parent: fixture.parentId });
  await controller.dispatch("confirmBinding", { id: preview.id });
  const initial = await controller.run();
  assert.equal(initial.status, "synced");
  data = normalizeTaskData({ tasks: [task("a", { title: "Synthetic new title" })] });
  controller.markDirty();
  assert.equal(controller.snapshot().status, "pending");
  assert.equal(controller.snapshot().pendingCount, null);
  fixture.setHook(({ route, handle }) => route.endsWith("/query") ? [429, {}, { "Retry-After": "120" }] : handle());
  now += 1000;
  const failed = await controller.run();
  assert.equal(failed.problem, "NOTION_RATE_LIMITED");
  assert.equal(failed.pendingCount, 1);
  assert.equal(failed.retryAt, now + 120_000);
  assert.equal(failed.due, failed.retryAt);
  assert.equal(failed.receipt.at, initial.receipt.at);
  const restarted = create();
  t.after(() => restarted.beforeQuit());
  const persisted = await restarted.init();
  assert.equal(persisted.status, "error");
  assert.equal(persisted.retryAt, failed.retryAt);
  const requests = fixture.calls.length;
  await restarted.run();
  assert.equal(fixture.calls.length, requests);
  fixture.setHook(null);
  now = failed.retryAt + 1;
  const recovered = await restarted.run();
  assert.equal(recovered.status, "synced");
  assert.equal(recovered.pendingCount, 0);
  const entries = (await restarted.dispatch("history")).attempts;
  assert.deepEqual(entries.map(entry => entry.outcome), ["synced", "error", "synced"]);
  assert.doesNotMatch(JSON.stringify(entries), /Synthetic new title|fixture-token/);
});

test("local attempt history is capped and excludes unknown values, bodies, credentials and paths", async t => {
  const directory = await makeDirectory(t);
  const log = createAttemptLog(directory);
  const parent = randomUUID();
  for (let index = 0; index < 42; index++) {
    await log.append(parent, { trigger: "manual", outcome: "error", startedAt: asIso, finishedAt: asIso,
      code: "NOTION_FORBIDDEN", record: { kind: "task", key: "d".repeat(64), body: "body-secret" },
      pushed: index, credentials: "credential-secret", privatePath: "path-secret" });
  }
  const entries = await log.read(parent);
  assert.equal(entries.length, 40);
  assert.equal(entries[0].pushed, 41);
  assert.equal(entries.at(-1).pushed, 2);
  assert.deepEqual(entries[0].record, { kind: "task", key: "d".repeat(64) });
  assert.doesNotMatch(await fs.readFile(path.join(directory, parent, "attempts.json"), "utf8"), /secret/);
});

test("OAuth callback consumes state once, requires verifier and returns tokens only over the desktop channel", async t => {
  const directory = await makeDirectory(t);
  const origin = "https://notion-oauth.example.org";
  let exchanges = 0;
  const produced = { access_token: "synthetic-access", refresh_token: "synthetic-refresh", bot_id: randomUUID(),
    workspace_id: randomUUID(), workspace_name: "Auth Sandbox" };
  const server = createServer({ origin, directory, key: randomBytes(32), clientId: "fixture-client-id",
    clientSecret: "unpublished-fixture-secret",
    fetch: async (url, options) => {
      exchanges++;
      assert.equal(url, "https://api.notion.com/v1/oauth/token");
      assert.equal(options.redirect, "error");
      const body = JSON.parse(options.body);
      if (body.grant_type === "authorization_code") assert.equal(body.redirect_uri, origin + "/oauth/notion/callback");
      else assert.equal(body.refresh_token, produced.refresh_token);
      return Response.json(produced);
    },
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const post = (route, value) => fetch(base + "/oauth/notion/" + route, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const { state, authorize } = await (await post("start", { challenge })).json();
  assert.equal(new URL(authorize).searchParams.get("state"), state);
  assert.equal((await post("result", { state, verifier })).status, 202);
  const callback = base + "/oauth/notion/callback?code=synthetic-code&state=" + state;
  const response = await fetch(callback);
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /synthetic-(access|refresh|code)/);
  assert.equal((await fetch(callback)).status, 409);
  assert.equal((await post("result", { state, verifier: randomBytes(32).toString("base64url") })).status, 403);
  const claims = await Promise.all([post("result", { state, verifier }), post("result", { state, verifier })]);
  assert.deepEqual(claims.map(response => response.status).sort(), [200, 410]);
  const result = await claims.find(response => response.status === 200).json();
  assert.equal(result.accessToken, produced.access_token);
  assert.equal(result.refreshToken, produced.refresh_token);
  assert.doesNotMatch(await fs.readFile(path.join(directory, state, "result"), "utf8"), /synthetic-(access|refresh)/);
  assert.equal((await post("refresh", { refreshToken: result.refreshToken })).status, 200);
  assert.equal(exchanges, 2);
});

test("long Markdown stays readable, resumes partial paragraphs and cannot re-import its own summary", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const text = parts => parts.map(part => part.text.content).join("");
  const markdown = value => text(properties({ kind: "note", id: "n", value: { notes: value } }).Markdown.rich_text);
  assert.equal(markdown("文".repeat(16000)), "文".repeat(16000));
  assert.match(markdown("文".repeat(16001)), /Loop 长文/);
  const notes = "文".repeat(15999) + "🌳\n" + "续".repeat(42000);
  const a = session({ knowledgeDocuments: [{ id: "n", title: "长文", notes, createdAt: asIso }] }, remote, fixture.parentId);
  fixture.setHook(({ method, body, handle }) => {
    if (method === "PATCH" && body.children?.[0].type === "paragraph") {
      fixture.setHook(null);
      handle();
      return "drop";
    }
    return handle();
  });
  await assert.rejects(a.sync, { code: "NOTION_NETWORK" });
  a.restart();
  await a.sync();
  const row = rowFor(fixture, a.data, "note:n");
  const paragraphs = fixture.blocks.get(row.id).filter(block => block.type === "paragraph");
  assert.equal(paragraphs.length, 4);
  assert.equal(paragraphs.map(block => text(block.paragraph.rich_text).split("\n").slice(1).join("\n")).join(""), notes);
  const b = session({}, remote, fixture.parentId);
  await b.sync();
  assert.equal(b.data.knowledgeDocuments[0].notes, notes);
  fixture.update(row.id, { Markdown: rich("") });
  await b.sync();
  assert.equal(b.data.knowledgeDocuments[0].notes, notes, "legacy blanks cannot overwrite a long note");
  assert.match(text(row.properties.Markdown.rich_text), /Loop 长文/);
  assert.equal(fixture.blocks.get(row.id).filter(block => block.type === "paragraph").length, 4);
  fixture.update(row.id, { Markdown: rich(markdown(notes) + "changed") });
  await assert.rejects(b.sync, { code: "NOTION_PREVIEW_EDITED" });
  fixture.update(row.id, { "Edit Markdown": rich("full replacement") });
  await b.sync();
  assert.equal(b.data.knowledgeDocuments[0].notes, "full replacement");
});

test("bidirectional planning detects conflicts, links, deletes and restores without mutating either side", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("a"), task("b")] }, remote, fixture.parentId);
  await a.sync();
  const b = session({}, remote, fixture.parentId);
  await b.sync();
  const first = rowFor(fixture, a.data, "task:a");
  const second = rowFor(fixture, a.data, "task:b");
  fixture.update(first.id, { Name: title("remote") });
  fixture.trash(second.id, true);
  b.edit(data => ({ ...data, tasks: data.tasks.map(item => item.id === "a" ? { ...item, title: "local" } : item)
    .concat(task("c", { notes: "![图](./local.png) [online](https://example.org)" })) }));
  const plan = () => previewSync({ extended: true, data: b.data, remote, parent: fixture.parentId, ledger: b.ledger, conflicts: [] });
  const before = structuredClone(b.ledger);
  const start = fixture.calls.length;
  const { summary } = await plan();
  assert.equal(summary.downloads, 1);
  assert.equal(summary.conflicts, 1);
  assert.equal(summary.deletions, 1);
  assert.equal(summary.localLinks, 1);
  assert.equal(summary.breakdown.tasks, 1);
  assert.deepEqual(b.ledger, before);
  assert.ok(fixture.calls.slice(start).every(call => call.method === "GET" || call.route.endsWith("/query")));
  await b.sync();
  fixture.trash(second.id, false);
  assert.equal((await plan()).summary.restores, 1);
});

test("confirmation detects cloud edits even at the same count and stops on a failed snapshot", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("a")] }, remote, fixture.parentId);
  await a.sync();
  let snapshots = 0;
  const controller = createNotionController({ directory, notify() {}, apiOptions: { base: server.base, spacing: 0 },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
      encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    store: { read: async () => ({ tasks: [] }) },
    createSnapshot: async () => { snapshots++; throw new Error("full"); },
  });
  await controller.init();
  const { preview } = await controller.dispatch("token", { token: auth, parent: fixture.parentId });
  assert.equal(preview.downloads, 1);
  fixture.update(rowFor(fixture, a.data, "task:a").id, { Name: title("remote change") });
  const refresh = await controller.dispatch("confirmBinding", { id: preview.id, backup: true });
  assert.equal(refresh.actionError, "NOTION_PREVIEW_CHANGED");
  assert.equal(snapshots, 0);
  const result = await controller.dispatch("confirmBinding", { id: refresh.preview.id, backup: true });
  assert.equal(result.actionError, "NOTION_SNAPSHOT_FAILED");
  assert.equal(snapshots, 1);
  assert.equal(result.connection, null);
  await assert.rejects(fs.stat(path.join(directory, "connection.json")), { code: "ENOENT" });
});

test("conflict field choices keep both originals and reject structural overrides", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("a", { notes: "base" })] }, remote, fixture.parentId);
  await a.sync();
  fixture.update(rowFor(fixture, a.data, "task:a").id, { Name: title("cloud"), Markdown: rich("remote body") });
  a.edit(data => ({ ...data, tasks: [task("a", { title: "local", notes: "local body" })] }));
  await a.sync();
  const [conflict] = a.conflicts.values();
  const originals = structuredClone(conflict.value.variants);
  const choice = originals.findIndex(item => item.value.title === "local");
  await assert.rejects(() => a.resolve(conflict, choice, { nodes: 0 }), { code: "NOTION_REQUEST_INVALID" });
  await assert.rejects(() => a.resolve(conflict, choice, { notes: 7 }), { code: "NOTION_REQUEST_INVALID" });
  await a.resolve(conflict, choice, { notes: 1 - choice });
  assert.equal(a.data.tasks[0].title, "local");
  assert.equal(a.data.tasks[0].notes, "remote body");
  assert.deepEqual(a.conflicts.get(conflict.id).value.variants, originals);
});

test("plans and templates round-trip without sharing folded UI or silently changing the old scope", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const date = "2026-12-28";
  const a = session({ tasks: [task("x")], dayPlans: [{ id: date, focus: ["x"], folded: true,
    slots: [{ id: "call", title: "讨论", start: "23:00", end: "00:00" }] }],
    taskTemplates: [{ id: "template", title: "处理", includeNotes: true,
      nodes: [{ title: "检查", note: "核对", children: [{ title: "记录" }] }] }] }, remote, fixture.parentId);
  await a.sync("sync", false);
  assert.equal([...fixture.pages.values()].some(row => row.properties.Type.select.name === "plan"), false);
  await a.sync();
  const b = session({}, remote, fixture.parentId);
  await assert.rejects(b.sync("sync", false), { code: "NOTION_SCOPE_REQUIRED" });
  await b.sync();
  assert.equal(b.data.dayPlans[0].folded, false);
  assert.deepEqual(b.data.dayPlans[0].slots, a.data.dayPlans[0].slots);
  assert.deepEqual(b.data.taskTemplates, a.data.taskTemplates);
  b.edit(data => ({ ...data, dayPlans: [{ ...data.dayPlans[0], focus: [], slots: [] }], taskTemplates: [] }));
  await b.sync();
  await a.sync();
  assert.deepEqual(a.data.dayPlans, [{ id: date, focus: [], folded: true, slots: [] }]);
  assert.deepEqual(a.data.taskTemplates, []);
});

test("a split transfer is invisible until the sender verifies and resumes a durable batch", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("left"), task("right")] }, remote, fixture.parentId);
  const b = session({}, remote, fixture.parentId);
  let created = 0;
  fixture.setHook(({ method, route, handle }) => {
    if (method === "POST" && route === "/pages" && ++created === 2) { handle(); return "drop"; }
    return handle();
  });
  await assert.rejects(a.sync(), { code: "NOTION_NETWORK" });
  a.restart();
  fixture.setHook(null);
  const start = fixture.calls.length;
  await assert.rejects(b.sync(), { code: "NOTION_BATCH_INCOMPLETE" });
  assert.equal(b.data.tasks.length, 0);
  await assert.rejects(a.sync("verify"), { code: "NOTION_RESUME_REQUIRED" });
  assert.equal(fixture.calls.slice(start).filter(call => call.method === "PATCH" || call.route === "/pages").length, 0);
  a.edit(data => ({ ...data, tasks: data.tasks.map(item => ({ ...item, title: "edited" })) }));
  await assert.rejects(a.sync("resume"), { code: "NOTION_BATCH_STALE" });
  await assert.rejects(a.sync("replan"), { code: "NOTION_RESUME_REQUIRED" });
  assert.equal(fixture.calls.slice(start).filter(call => call.method === "PATCH" || call.route === "/pages").length, 0);
  await a.sync("resume");
  await b.sync();
  assert.deepEqual(b.data.tasks.map(item => item.id).sort(), ["left", "right"]);
  assert.equal(b.data.tasks.find(item => item.id === "right").title, "edited");
  assert.equal(fixture.calls.filter(call => call.method === "POST" && call.route === "/pages").length, 2);
  a.edit(data => ({ ...data, tasks: data.tasks.map(item => item.id === "left" ? { ...item, title: "new" } : item) }));
  await a.sync();
  const c = session({}, remote, fixture.parentId);
  await c.sync();
  assert.equal(c.data.tasks.find(item => item.id === "left").title, "new");
});

test("lost write confirmation never clears later edits, read-only recovery cannot publish local drafts", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("send")] }, remote, fixture.parentId);
  fixture.setHook(({ method, route, handle }) => {
    if (method === "PATCH" && route.startsWith("/pages/")) { handle(); return "drop"; }
    return handle();
  });
  await assert.rejects(a.sync(), { code: "NOTION_NETWORK" });
  a.restart();
  fixture.setHook(null);
  a.edit(data => ({ ...data, tasks: [task("send", { title: "newer" }), task("offline")] }));
  const start = fixture.calls.length;
  const receipt = await a.sync("verify");
  assert.equal(receipt.pushed, 1);
  const received = await a.sync("receive");
  assert.equal(received.pending, 2);
  assert.equal(fixture.calls.slice(start).some(call => call.method === "PATCH" || call.route === "/pages"), false);
  assert.equal(a.data.tasks[0].title, "newer");
  await a.sync();
  assert.equal(fixture.pages.size, 2);
});

test("parent, data source and page moves cannot redirect uploads or delete local data", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("keep")] }, remote, fixture.parentId);
  await a.sync();
  for (const field of ["parent", "data_sources"]) {
    fixture.setHook(({ route, handle }) => {
      const [code, value] = handle();
      if (route.startsWith("/databases/")) return [code, { ...value,
        [field]: field === "parent" ? { page_id: randomUUID() } : [{ id: randomUUID() }] }];
      return [code, value];
    });
    await assert.rejects(a.sync(), { code: "NOTION_BINDING_MISMATCH" });
  }
  for (const code of [403, 404]) {
    fixture.setHook(({ route, handle }) => route.endsWith("/query") ? [code, {}] : handle());
    await assert.rejects(a.sync(), { code: code === 403 ? "NOTION_FORBIDDEN" : "NOTION_NOT_FOUND" });
    assert.equal(a.data.tasks[0].id, "keep");
  }
});

test("blocked requests stop immediately and local absolute links never reach a page", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("private", { notes: "[a](file:///Users/demo/file.md)" })] }, remote, fixture.parentId);
  await assert.rejects(a.sync(), { code: "NOTION_LOCAL_LINK" });
  assert.equal(fixture.pages.size, 0);
  const start = fixture.calls.length;
  fixture.setHook(() => [429, { code: "rate_limited", additional_data: { rate_limit_reason: "public_api_request_blocked" } }]);
  await assert.rejects(a.sync(), { code: "NOTION_REQUEST_BLOCKED" });
  assert.equal(fixture.calls.length - start, 1);
});

test("a peer's successor revision proves a lost receipt without resurrecting the original", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("handoff")] }, remote, fixture.parentId);
  fixture.setHook(({ method, route, handle }) => {
    if (method === "PATCH" && route.startsWith("/pages/")) { handle(); return "drop"; }
    return handle();
  });
  await assert.rejects(a.sync(), { code: "NOTION_NETWORK" });
  fixture.setHook(null);
  const b = session({}, remote, fixture.parentId);
  await b.sync();
  b.edit(data => ({ ...data, tasks: [{ ...data.tasks[0], title: "peer edit" }] }));
  await b.sync();
  a.restart();
  const start = fixture.calls.length;
  assert.equal((await a.sync("verify")).pushed, 1);
  await a.sync("receive");
  assert.equal(a.data.tasks[0].title, "peer edit");
  assert.equal(fixture.calls.slice(start).some(call => call.method === "PATCH" || call.route === "/pages"), false);
});

test("an unacknowledged create is never repeated solely because a minute elapsed", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("once")] }, remote, fixture.parentId);
  fixture.setHook(({ method, route, handle }) => method === "POST" && route === "/pages" ? "drop" : handle());
  await assert.rejects(a.sync(), { code: "NOTION_NETWORK" });
  fixture.setHook(null);
  a.restart();
  Object.values(a.ledger.operations)[0].createAt = Date.now() - 360000;
  await assert.rejects(a.sync("verify"), { code: "NOTION_CREATE_RETRY" });
  await assert.rejects(a.sync("resume"), { code: "NOTION_CREATE_RETRY" });
  assert.equal(fixture.calls.filter(call => call.method === "POST" && call.route === "/pages").length, 1);
  assert.equal(a.data.tasks[0].id, "once");
});

test("failed receive keeps local drafts and commits only after the store accepts all records", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("peer")] }, remote, fixture.parentId);
  await a.sync();
  const ledger = {};
  let data = normalizeTaskData({}), full = true;
  const receive = () => synchronize({ mode: "receive", extended: true, ledger, remote, parent: fixture.parentId,
    read: async () => data, persist: async () => {}, normalize: normalizeTaskData, preserveConflict: async () => {},
    listConflicts: async () => [], apply: async fn => {
      const next = await fn(data);
      if (full) throw Object.assign(new Error("storage full"), { code: "ENOSPC" });
      if (next) data = next;
    } });
  await assert.rejects(receive(), { code: "ENOSPC" });
  assert.equal(data.tasks.length, 0);
  assert.ok(ledger.pendingApply);
  assert.equal(ledger.receipt, undefined);
  const pending = structuredClone(ledger.pendingApply);
  await synchronize({ mode: "verify", extended: true, ledger, remote, parent: fixture.parentId,
    read: async () => data, persist: async () => {} });
  assert.deepEqual(ledger.pendingApply, pending);
  assert.equal(data.tasks.length, 0);
  data = normalizeTaskData({ tasks: [task("draft")] });
  full = false;
  const start = fixture.calls.length;
  const receipt = await receive();
  assert.equal(receipt.pending, 1);
  assert.equal(ledger.pendingApply, undefined);
  assert.deepEqual(data.tasks.map(item => item.id).sort(), ["draft", "peer"]);
  assert.equal(fixture.calls.slice(start).some(call => call.method === "PATCH" || call.route === "/pages"), false);
});

test("no disclosure through OAuth URLs with credentials, duplicate state, or redirection ambiguity", async () => {
  const { createOAuth } = require("../app/main/notion-sync/oauth.cjs");
  const state = randomBytes(32).toString("base64url");
  const origin = "https://notion-fixture.invalid";
  for (const change of [url => { url.username = "user"; }, url => url.searchParams.append("state", state),
    url => url.searchParams.append("redirect_uri", "https://invalid.example/"), url => { url.hash = "token"; }]) {
    let opened = false;
    const url = new URL("https://api.notion.com/v1/oauth/authorize");
    url.search = new URLSearchParams({ state, redirect_uri: origin + "/oauth/notion/callback" });
    change(url);
    const oauth = createOAuth(origin, { fetch: async () => Response.json({ state, authorize: url.href }), openExternal: () => { opened = true; } });
    await assert.rejects(oauth.begin(), { code: "NOTION_INVALID_RESPONSE" });
    assert.equal(opened, false);
  }
});

test("inbox filing after receive-only uses the original row; peers never see a half-moved item", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const desktop = session({ tasks: [task("work")] }, remote, fixture.parentId);
  await desktop.sync();
  const inbox = fixture.addPage("需求", { Type: { select: { name: "inbox" } }, Markdown: rich("核对交付") });
  await desktop.sync("receive");
  const capture = desktop.data.tasks.find(item => item.notionInbox);
  assert.equal(capture.captureSource, "today-widget");
  assert.equal(capture.notes, "核对交付");
  const pad = session({}, remote, fixture.parentId);
  await pad.sync("receive");
  desktop.edit(data => ({ ...data, tasks: [{ ...data.tasks.find(item => item.id === "work"),
    nodes: [{ id: "added", title: capture.title, note: capture.notes, children: [] }] }] }));
  fixture.setHook(({ method, route, handle }) => {
    if (method === "PATCH" && route === "/pages/" + inbox.id) return "drop";
    return handle();
  });
  await assert.rejects(desktop.sync(), { code: "NOTION_NETWORK" });
  await assert.rejects(pad.sync("receive"), { code: "NOTION_BATCH_INCOMPLETE" });
  assert.equal(pad.data.tasks.length, 2);
  assert.equal(pad.data.tasks.find(item => item.id === "work").nodes.length, 0);
  fixture.setHook(null);
  desktop.restart();
  await desktop.sync("resume");
  await pad.sync("receive");
  assert.equal(pad.data.tasks.length, 1);
  assert.equal(pad.data.tasks[0].nodes[0].note, "核对交付");
  assert.equal(fixture.pages.get(inbox.id).properties.Deleted.checkbox, true);
  await pad.sync("receive");
  assert.equal(pad.data.tasks[0].nodes.length, 1);
});

test("fixing private text allows safe records to sync while sensitive activity stays local and intact", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const entry = { taskId: "a", targetId: "a", targetKind: "task", title: "edited", at: asIso, kind: "changed" };
  const privateValue = "file:///Users/private-marker/work.md";
  const activity = before => ({ ...entry, id: "old", changes: [{ field: "description", before, after: "clean" }] });
  const source = session({ tasks: [task("a", { description: "clean" })],
    taskActivity: [activity(privateValue), { ...entry, id: "public", kind: "created" }] }, remote, fixture.parentId);
  const plan = await previewSync({ data: source.data, ledger: source.ledger, remote, parent: fixture.parentId, conflicts: [] });
  assert.equal(plan.summary.localHistoryCount, 1);
  assert.equal(plan.summary.protectedCount, 0);
  assert.equal(plan.summary.uploads, 2);
  assert.equal((await source.sync()).pending, 0);
  const { pendingSummary } = require("../app/main/notion-sync/engine.cjs");
  const summary = pendingSummary(source.data, source.ledger);
  assert.equal(summary.localHistoryCount, 1);
  assert.equal(summary.total, 0);
  assert.doesNotMatch(JSON.stringify([summary, source.ledger]), /private-marker/);
  const other = session({}, remote, fixture.parentId);
  await other.sync("receive");
  assert.deepEqual(other.data.taskActivity.map(item => item.id), ["public"]);
  assert.equal(source.data.taskActivity.find(item => item.id === "old").changes[0].before, privateValue);
  source.edit(data => ({ ...data, taskActivity: [activity("safe"), data.taskActivity.find(item => item.id === "public")] }));
  await source.sync();
  source.edit(data => ({ ...data, taskActivity: [activity(privateValue), data.taskActivity.find(item => item.id === "public")] }));
  assert.equal((await source.sync()).pushed, 0, "a private edit never deletes or replaces a safe cloud copy");
  await other.sync("receive");
  assert.equal(other.data.taskActivity.find(item => item.id === "old").changes[0].before, "safe");
});

test("a nested local path or encoded device link stops the whole upload before any row is written", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("valid")] }, remote, fixture.parentId);
  for (const path of ["file%253A%252F%252F%252FUsers%252Fdemo%252Fnotes", "C:\\Users\\demo\\private.txt",
    "/Users/demo/private.pdf", "/tmp/private.pdf", "/mnt/private/doc.md", "file:///private/photo.png", "见附件：/Users/demo/private.pdf", "请核对（C:\\Users\\demo）",
    "Authorization: Bearer " + "x".repeat(32), "ntn_" + "x".repeat(30), "https://user:pass@example.org", "access_token=" + "x".repeat(30)]) {
    a.edit(data => ({ ...data, tasks: [task("valid"), task("second", { nodes: [{ id: "n", title: "path", note: path }] })] }));
    await assert.rejects(a.sync(), { code: "NOTION_LOCAL_LINK" });
    assert.equal(fixture.pages.size, 0);
    assert.ok(!JSON.stringify(a.ledger).includes("private"));
  }
});

test("explicit creation denials can be retried, ambiguous overload cannot duplicate a page", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("denied")] }, remote, fixture.parentId);
  fixture.setHook(({ route, handle }) => route === "/databases" ? [403, {}] : handle());
  await assert.rejects(a.sync(), { code: "NOTION_FORBIDDEN" });
  a.restart();
  assert.equal(a.ledger.databaseCreateAt, undefined);
  assert.equal((await a.sync("verify")).verified, true);
  fixture.setHook(({ route, handle }) => route === "/pages" ? [401, {}] : handle());
  await assert.rejects(a.sync(), { code: "NOTION_UNAUTHORIZED" });
  a.restart();
  assert.equal(Object.values(a.ledger.operations)[0].createAt, undefined);
  await assert.rejects(a.sync("verify"), { code: "NOTION_RESUME_REQUIRED" });
  fixture.setHook(({ route, handle }) => {
    if (route === "/pages") { handle(); return [529, {}]; }
    return handle();
  });
  await assert.rejects(a.sync("resume"), { code: "NOTION_NETWORK" });
  fixture.setHook(null);
  a.restart();
  await assert.rejects(a.sync("verify"), { code: "NOTION_RESUME_REQUIRED" });
  await a.sync("resume");
  assert.equal(fixture.pages.size, 1);
  assert.equal(fixture.calls.filter(call => call.route === "/pages").length, 2);
  assert.equal(Object.keys(a.ledger.operations).length, 0);
});

test("a lost database response requires the matching creation marker before any upload", async t => {
  const { fixture, remote } = await remoteFixture(t);
  const a = session({ tasks: [task("once")] }, remote, fixture.parentId);
  fixture.setHook(({ route, handle }) => {
    if (route === "/databases") { handle(); return "drop"; }
    return handle();
  });
  await assert.rejects(a.sync(), { code: "NOTION_NETWORK" });
  a.restart();
  fixture.setHook(({ route, handle }) => {
    const [code, result] = handle();
    return [code, route.startsWith("/databases/") ? { ...result, description: [] } : result];
  });
  await assert.rejects(a.sync("verify"), { code: "NOTION_BINDING_MISMATCH" });
  fixture.setHook(null);
  await a.sync("verify");
  a.restart();
  assert.equal(a.ledger.sourceId, fixture.sourceId);
  assert.equal(a.ledger.databaseCreateAt, undefined);
  assert.equal(fixture.pages.size, 0);
  await a.sync();
  assert.equal(fixture.pages.size, 1);
  assert.equal(fixture.calls.filter(call => call.route === "/databases").length, 1);
});

test("remote task structures and conflict variants cannot inject a device binding", async () => {
  const { applyRecords, conflictRecord, validRecord } = require("../app/main/notion-sync/model.cjs");
  const clean = { kind: "task", id: "x", value: task("x") };
  const dirty = { ...clean, value: { ...clean.value, knowledgeNote: { filePath: "untrusted.md", dirty: true } } };
  const conflict = conflictRecord(null, clean, dirty);
  assert.equal(validRecord(conflict), false);
  assert.equal(applyRecords({}, [dirty]).tasks[0].knowledgeNote.filePath, undefined);
  assert.equal(validRecord({ ...clean, value: { ...clean.value, nodes: [{ id: "a" }, { id: "a" }] } }), false);
  await assert.rejects(resolveConflict({ conflict, version: digest(conflict.value), choice: 0 }), { code: "NOTION_RECORD_DAMAGED" });
});

test("a new visible workspace root after preview or sensitive draft prevents activation", async t => {
  const { fixture, server } = await remoteFixture(t);
  const directory = await makeDirectory(t);
  let data = normalizeTaskData({ tasks: [task("one")] });
  const controller = createNotionController({ directory, notify() {}, apiOptions: { base: server.base, spacing: 0 },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
      encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
    store: { read: async () => data },
  });
  await controller.init();
  const preview = (await controller.dispatch("token", { token: auth, parent: fixture.parentId })).preview;
  fixture.setHook(({ route, handle }) => {
    const [code, result] = handle();
    if (route === "/search") result.results.push({ object: "page", id: randomUUID(), parent: { type: "workspace", workspace: true } });
    return [code, result];
  });
  assert.equal((await controller.dispatch("confirmBinding", { id: preview.id })).actionError, "NOTION_EXCESS_ACCESS");
  fixture.setHook(null);
  await controller.dispatch("changeTarget");
  const sensitive = "ntn_" + "A".repeat(35);
  data = normalizeTaskData({ tasks: [task("one", { title: sensitive })] });
  const protectedPreview = (await controller.dispatch("token", { parent: fixture.parentId })).preview;
  assert.equal(protectedPreview.protectedCount, 1);
  const key = keyFor(record(data, "task:one"));
  assert.deepEqual(protectedPreview.protectedGroups, [{ kind: "task", count: 1, key }]);
  const locate = () => controller.dispatch("locate", { key, previewId: protectedPreview.id });
  assert.deepEqual(await locate(), { taskId: "one" });
  assert.equal((await controller.dispatch("locate", { key, previewId: preview.id })).actionError, "NOTION_PREVIEW_CHANGED");
  assert.ok(!JSON.stringify(protectedPreview).includes(sensitive));
  assert.equal((await controller.dispatch("confirmBinding", { id: protectedPreview.id })).actionError, "NOTION_LOCAL_LINK");
  data = normalizeTaskData({ tasks: [task("one")] });
  assert.equal((await locate()).actionError, "NOTION_PREVIEW_CHANGED");
  assert.equal(controller.snapshot().connection, null);
  assert.equal(fixture.calls.some(call => call.method === "PATCH" || ["/pages", "/databases"].includes(call.route)), false);
  await assert.rejects(fs.access(path.join(directory, "connection.json")), { code: "ENOENT" });
});

async function authorizeFixture({ url, callback }) {
  const response = await fetch(url, { redirect: "manual" });
  assert.equal(response.status, 302);
  return callback.consume(response.headers.get("location"));
}

test("direct OAuth pins the token endpoint, uses Basic auth, rotates refresh tokens and handles invalid apps", async t => {
  const { server, fixture } = await remoteFixture(t);
  const { clientId, clientSecret } = fixture;
  const states = new Set();
  const config = { clientId, clientSecret, base: server.base, authorizeInWindow: async request => {
    const url = new URL(request.url);
    assert.equal(url.searchParams.get("redirect_uri"), DEFAULT_REDIRECT_URI);
    assert.equal(url.searchParams.get("client_id"), clientId);
    assert.ok(!request.url.includes(clientSecret));
    const state = url.searchParams.get("state");
    assert.match(state, /^[\w-]{43}$/);
    assert.equal(states.has(state), false);
    states.add(state);
    return authorizeFixture(request);
  } };
  const provider = createDirectOAuth(config);
  const result = await provider.begin();
  assert.equal(result.accessToken, auth);
  assert.equal(result.workspace, "Sandbox");
  assert.equal(result.oauthMode, "direct");
  const next = await provider.refresh(result.refreshToken);
  assert.equal(next.accessToken, "fixture-refresh");
  assert.notEqual(next.refreshToken, result.refreshToken);
  await assert.rejects(provider.refresh(result.refreshToken), { code: "NOTION_UNAUTHORIZED" });
  await assert.rejects(createDirectOAuth({ ...config, clientSecret: "wrong" }).begin(), { code: "NOTION_OAUTH_APP_INVALID" });
  await assert.rejects(createDirectOAuth({ ...config, authorizeInWindow: () => "unknown-code" }).begin(), { code: "NOTION_OAUTH_DENIED" });
  assert.equal(states.size, 2);
  let request;
  const production = createDirectOAuth({ clientId, clientSecret, fetch: async (url, options) => {
    request = { url, options };
    return Response.json({ error: "invalid_client" }, { status: 401 });
  } });
  await assert.rejects(production.refresh("secret-refresh"), { code: "NOTION_OAUTH_APP_INVALID" });
  assert.equal(request.url, "https://api.notion.com/v1/oauth/token");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.headers["Notion-Version"], "2025-09-03");
  assert.equal(request.options.headers.Authorization, "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64"));
  assert.deepEqual(JSON.parse(request.options.body), { grant_type: "refresh_token", refresh_token: "secret-refresh" });
  await assert.rejects(createDirectOAuth({ ...config, fetch: async () => { throw new Error(clientSecret); } }).begin(),
    { code: "NOTION_NETWORK", message: "NOTION_NETWORK" });
});

test("direct callback validates the exact loopback URI and consumes a single unambiguous state on success or denial", () => {
  const state = "fixture-state";
  const uri = DEFAULT_REDIRECT_URI;
  const good = uri + "?code=one&state=" + state;
  const callback = createOAuthCallback(uri, state);
  for (const url of [good + "#fragment", good + "&code=two", good + "&error=access_denied", good + "&state=" + state,
    good + "x", good.replace("callback", "callback/"), good.replace("127.0.0.1", "localhost"),
    good.replace("43821", "43822"), uri + "?code=one", uri + "?state=" + state]) {
    assert.throws(() => callback.consume(url), { code: "NOTION_INVALID_RESPONSE" });
  }
  assert.equal(callback.consume(good), "one");
  assert.throws(() => callback.consume(good), { code: "NOTION_OAUTH_REPLAY" });
  const denied = createOAuthCallback(uri, state);
  assert.throws(() => denied.consume(uri + "?state=" + state + "&error=access_denied"), { code: "NOTION_OAUTH_DENIED" });
  assert.throws(() => denied.consume(good), { code: "NOTION_OAUTH_REPLAY" });
  for (const redirectUri of ["https://example.com/callback", "http://localhost:43821/oauth", uri + "?a=b", uri + "#x",
    uri.replace("127.0.0.1", "0.0.0.0"), uri.replace("127.0.0.1", "user@127.0.0.1"), uri.replace("43821", "0")]) {
    assert.throws(() => validateOAuthApp({ clientId: "app", clientSecret: "secret", redirectUri }), { code: "NOTION_OAUTH_APP_INVALID" });
  }
});

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { uri: "http://127.0.0.1:" + server.address().port + "/oauth/notion/callback",
    release: () => new Promise(resolve => server.close(resolve)) };
}

test("loopback rejects invalid state and host, consumes once, replies 409 to a pipelined replay and closes immediately", async t => {
  const { uri, release } = await reservePort();
  await release();
  const target = new URL(uri);
  let focused = 0;
  const abort = new AbortController();
  t.after(() => abort.abort());
  let opened;
  const ready = new Promise(resolve => { opened = resolve; });
  const result = authorizeInBrowser({ url: "fixture-url", callback: createOAuthCallback(uri, "one-time"), signal: abort.signal,
    openExternal: opened, focus: () => { focused++; }, timeout: 5000 });
  assert.equal(await ready, "fixture-url");
  for (const url of [uri + "?state=wrong&code=private", uri + "/wrong?state=one-time&code=private"]) {
    const response = await fetch(url);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.doesNotMatch(await response.text(), /private|one-time/);
  }
  const request = "GET " + target.pathname + "?state=one-time&code=private HTTP/1.1\r\nHost: ";
  const exchange = host => new Promise((resolve, reject) => {
    const socket = net.connect(Number(target.port), "127.0.0.1", () => {
      socket.write(request + host + "\r\n\r\n" + request + host + "\r\nConnection: close\r\n\r\n");
    });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => { data += chunk; });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
  assert.match(await exchange("example.com"), /HTTP\/1.1 400/);
  const response = await exchange(target.host);
  assert.match(response, /HTTP\/1.1 200.*已授权.*HTTP\/1.1 409/s);
  assert.doesNotMatch(response, /private|one-time/);
  assert.equal(await result, "private");
  assert.equal(focused, 1);
  await assert.rejects(fetch(uri), /fetch failed/);
});

test("browser fallback releases its port on cancellation, timeout, denial and failure to open the browser", async t => {
  const { uri, release } = await reservePort();
  const start = options => authorizeInBrowser({ callback: createOAuthCallback(uri, "state"),
    url: "fixture", openExternal() {}, timeout: 1000, ...options });
  try { await assert.rejects(start(), { code: "NOTION_OAUTH_PORT_BUSY" }); }
  finally { await release(); }
  const abort = new AbortController();
  await assert.rejects(start({ signal: abort.signal, openExternal: () => abort.abort() }), { code: "NOTION_OAUTH_CANCELLED" });
  await assert.rejects(start({ timeout: 20 }), { code: "NOTION_OAUTH_EXPIRED" });
  await assert.rejects(start({ openExternal: () => { throw new Error("fixture"); } }), { code: "NOTION_NETWORK" });
  let denial;
  await assert.rejects(start({ openExternal: () => { denial = fetch(uri + "?state=state&error=access_denied"); } }),
    { code: "NOTION_OAUTH_DENIED" });
  assert.equal((await denial).status, 403);
  const { fixture, server } = await remoteFixture(t);
  const provider = createDirectOAuth({ clientId: fixture.clientId, clientSecret: fixture.clientSecret, redirectUri: uri,
    base: server.base, authorizeInBrowser: options => authorizeInBrowser({ ...options, timeout: 3000, openExternal: url => fetch(url) }) });
  const result = await provider.begin(undefined, "browser");
  assert.equal(result.accessToken, auth);
  await assert.rejects(fetch(uri), /fetch failed/);
});

function isolatedStorage() {
  const encrypted = new Map();
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString(text) {
      const ciphertext = randomBytes(32);
      encrypted.set(ciphertext.toString("base64"), text);
      return ciphertext;
    },
    decryptString: ciphertext => encrypted.get(ciphertext.toString("base64")),
  };
}

test("OAuth app vault keeps secrets out of files and IPC, prioritizes injected settings and rejects plaintext backends", async t => {
  const directory = await makeDirectory(t);
  const safeStorage = isolatedStorage();
  const vault = createVault(directory, safeStorage);
  const app = { clientId: "personal", clientSecret: "personal-private", redirectUri: DEFAULT_REDIRECT_URI };
  const configured = [];
  const create = oauthApp => createNotionController({ directory, safeStorage, oauthOrigin: "https://relay.example.org",
    oauthApp, notify: status => configured.push(status) });
  const first = create();
  assert.equal((await first.init()).oauthMode, "relay");
  assert.equal((await first.dispatch("saveOAuthApp", { ...app, clientSecret: "" })).actionError, "NOTION_OAUTH_APP_INVALID");
  assert.equal(await vault.oauthApp.read(), null);
  assert.equal((await first.dispatch("saveOAuthApp", app)).oauthMode, "direct");
  assert.deepEqual(await vault.oauthApp.read(), app);
  const restarted = await create().init();
  assert.equal(restarted.oauthConfigured, true);
  assert.equal(restarted.oauthApp.clientId, app.clientId);
  assert.equal(restarted.oauthMode, "direct");
  const managed = create({ clientId: "admin", clientSecret: "admin-private" });
  const loaded = await managed.init();
  assert.equal(loaded.oauthApp.clientId, "admin");
  assert.equal(loaded.oauthApp.managed, true);
  assert.equal((await managed.dispatch("saveOAuthApp", app)).actionError, "NOTION_REQUEST_INVALID");
  assert.deepEqual(await vault.oauthApp.read(), app);
  assert.doesNotMatch(JSON.stringify([loaded, restarted, configured]), /clientSecret|personal-private|admin-private/);
  assert.deepEqual(await fs.readdir(directory), ["oauth-app.json"]);
  const file = path.join(directory, "oauth-app.json");
  const ciphertext = await fs.readFile(file, "utf8");
  assert.doesNotMatch(ciphertext, /personal|clientSecret|127\.0\.0\.1/);
  const insecure = createVault(directory, { ...safeStorage, getSelectedStorageBackend: () => "basic_text" }, { platform: "linux" });
  await assert.rejects(insecure.oauthApp.write(app), { code: "NOTION_ENCRYPTION_UNAVAILABLE" });
  assert.equal(await fs.readFile(file, "utf8"), ciphertext);
  await writeJson(file, { version: 1, ciphertext: "broken" });
  const broken = await create().init();
  assert.equal(broken.oauthApp.error, "NOTION_CREDENTIAL_UNREADABLE");
  assert.equal(broken.status, "disconnected");
  assert.equal(broken.oauthConfigured, false);
});

test("cancelling or switching transport ignores late results and never lets a cancelled grant reach the token endpoint", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server } = await remoteFixture(t);
  let release, opened;
  const ready = new Promise(resolve => { opened = resolve; });
  const controller = createNotionController({
    directory, safeStorage: isolatedStorage(), notify() {}, apiOptions: { base: server.base, spacing: 0 },
    oauthApp: { clientId: fixture.clientId, clientSecret: fixture.clientSecret },
    authorizeInWindow: ({ signal }) => new Promise(resolve => { release = resolve; opened(signal); }),
    authorizeInBrowser: ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error()))),
  });
  await controller.init();
  assert.equal((await controller.dispatch("beginOAuth")).authorizationTransport, "window");
  const signal = await ready;
  await controller.dispatch("beginOAuth");
  assert.equal(signal.aborted, false, "double submit reuses the current request");
  const switched = await controller.dispatch("beginOAuth", { transport: "browser" });
  assert.equal(switched.authorizationTransport, "browser");
  assert.equal(signal.aborted, true);
  release("stale-code");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.snapshot().authorizing, true);
  const cancelled = await controller.dispatch("cancelAuthorization");
  assert.equal(cancelled.authorizing, false);
  assert.equal(cancelled.authorization, null);
  assert.equal(cancelled.authorizationError, "");
  assert.equal(fixture.calls.length, 0);
  assert.deepEqual(await fs.readdir(directory), []);
});

test("bound direct sync refreshes once after 401, encrypts rotated credentials, and verifies bot and workspace before replacing them", async t => {
  const directory = await makeDirectory(t);
  const { fixture, server } = await remoteFixture(t);
  const safeStorage = isolatedStorage();
  const vault = createVault(directory, safeStorage);
  const app = { clientId: fixture.clientId, clientSecret: fixture.clientSecret, redirectUri: DEFAULT_REDIRECT_URI };
  await vault.oauthApp.write(app);
  const token = await createDirectOAuth({ ...app, base: server.base, authorizeInWindow: authorizeFixture }).begin();
  await vault.write({ ...token, method: "oauth", parent: { id: fixture.parentId, title: "Sandbox" } });
  const data = normalizeTaskData({ tasks: [] });
  const create = () => createNotionController({ directory, safeStorage, notify() {}, store: { read: async () => data },
    apiOptions: { base: server.base, spacing: 0 }, oauthOrigin: "https://relay.example.org" });
  const controller = create();
  await controller.init();
  fixture.setHook(({ route, authorization, handle }) =>
    route.startsWith("/pages/") && authorization === "Bearer fixture-token" ? [401, {}] : handle());
  const status = await controller.run();
  assert.equal(status.status, "synced");
  assert.equal(fixture.calls.filter(call => call.route === "/oauth/token").length, 2);
  const rotated = await vault.read();
  assert.notEqual(rotated.refreshToken, token.refreshToken);
  assert.equal(rotated.accessToken, "fixture-refresh");
  assert.doesNotMatch(JSON.stringify(status), /fixture-refresh|fixture-token|fixture-secret|refreshToken/);
  const file = await fs.readFile(path.join(directory, "connection.json"), "utf8");
  assert.ok(!file.includes(rotated.refreshToken) && !file.includes(rotated.accessToken));
  for (const field of ["workspace_id", "bot_id"]) {
    const restarted = create();
    await restarted.init();
    fixture.setHook(({ route, handle }) => {
      if (route === "/oauth/token") return [200, { access_token: "wrong-token", refresh_token: "wrong-refresh",
        workspace_id: rotated.workspaceId, bot_id: rotated.botId, [field]: "different" }];
      if (route.startsWith("/pages/")) return [401, {}];
      return handle();
    });
    const result = await restarted.run();
    assert.equal(result.problem, "NOTION_UNAUTHORIZED");
    assert.equal(result.status, "expired");
    assert.deepEqual(await vault.read(), rotated);
    const history = await restarted.dispatch("history");
    assert.doesNotMatch(JSON.stringify(history), /fixture-refresh|fixture-secret|wrong-token|wrong-refresh/);
    assert.ok(!JSON.stringify(history).includes(rotated.refreshToken));
    await fs.rm(path.join(directory, fixture.parentId, "attempts.json"));
  }
});
