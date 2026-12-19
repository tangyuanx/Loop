// Shared protocol for the isolated live runner and hidden loopback acceptance.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { launchRepository, task } = require("../electron-ui-helpers.cjs");
const { readKnowledgeDocument } = require("../../app/main/knowledge-file.cjs");
const { keyFor } = require("../../app/main/notion-sync/remote.cjs");
const { rich } = require("../../app/main/notion-sync/api.cjs");

const timeout = 180_000;
const wait = (client, predicate, args) => client.page.waitForFunction(predicate, args, { timeout });
const connection = client => client.page.evaluate(() => window.personalTaskTrack.notionSync.status());

async function configureProfile(profile) {
  const directory = path.join(profile, "notion-sync");
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "preferences.json"), JSON.stringify({ hours: 0, startup: true, quit: true }));
}

async function bind(client, { mode, token, parent, onConsent }) {
  const { page } = client;
  await page.locator("#notion-side").click();
  await page.locator(`[data-notion-action="mode-${mode}"]`).click();
  if (mode === "oauth") {
    assert.equal((await connection(client)).oauth, true);
    await page.locator("[data-notion-submit]").click();
    onConsent?.();
    await page.locator("#notion-parent").waitFor({ timeout: 9 * 60_000 });
  } else {
    await page.evaluate(value => { document.querySelector("#notion-token").value = value; }, token);
  }
  await page.locator("#notion-parent").fill(parent);
  await page.locator("[data-notion-submit]").click();
  await page.locator("#notion-preview-title").waitFor();
  const preview = await connection(client);
  assert.equal(preview.connection, null);
  assert.equal(preview.due, null);
  assert.equal(preview.preview.parent.id, parent);
  assert.equal(preview.preview.method, mode);
  assert.equal(Object.hasOwn(preview.preview, "accessToken"), false);
  await page.locator("[data-notion-submit]").click();
  await wait(client, () => notionStatus.connection && ["synced", "pending", "error", "expired"].includes(notionStatus.status) && !notionStatus.busy);
  assert.ok(["pending", "synced"].includes((await connection(client)).status));
  assert.equal((await connection(client)).connection.method, mode);
  await page.locator("[data-notion-dialog]").waitFor({ state: "detached" });
}

async function sync(client, expected = ["synced", "pending"]) {
  const result = await client.page.evaluate(async () => {
    document.activeElement?.blur();
    const status = await notionCommand("sync");
    await applyNotionWorkspace();
    return status;
  });
  assert.ok(expected.includes(result.status), "Unexpected sync status " + result.status + " " + result.problem);
  await wait(client, () => !notionWorkspacePending && !notionWorkspaceApplying);
}

async function edit(client, id, changes) {
  await client.page.evaluate(async ({ id, changes }) => {
    const task = state.tasks.find(item => item.id === id);
    Object.assign(task, changes, { updatedAt: new Date().toISOString() });
    save();
    if (!await flushSave()) throw new Error("Local edit failed");
  }, { id, changes });
}
function readTask(client, id) {
  return client.page.evaluate(taskId => state.tasks.find(item => item.id === taskId), id);
}
async function rowFor(api, sourceId, kind, id) {
  const rows = await api.list("/data_sources/" + sourceId + "/query", {
    filter: { property: "Loop Key", rich_text: { equals: keyFor({ kind, id }) } },
  });
  assert.equal(rows.length, 1);
  return rows[0];
}

async function runNotionTwoClient({ mode, token, parent, api, executable = "", onPhase, onConsent, checkPackage }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "loop-notion-two-client-"));
  const profileA = path.join(directory, "client-a");
  const profileB = path.join(directory, "client-b");
  const prefix = randomUUID();
  const anchor = "task-" + prefix;
  const peer = "peer-" + prefix;
  const first = "note-1-" + prefix;
  const second = "note-2-" + prefix;
  const original = "Loop QA " + prefix;
  const raw = "# 合成 Markdown\r\n\r\n| A | B |\r\n| - | - |\r\n| 1 | 2 |\r\n";
  let a;
  let b;
  const binding = { mode, token, parent, onConsent };
  try {
    onPhase("two independent desktop profiles");
    await Promise.all([configureProfile(profileA), configureProfile(profileB)]);
    const localFile = path.join(directory, "fixture.md");
    await fs.writeFile(localFile, raw);
    const fileReceipt = await readKnowledgeDocument(localFile);
    a = await launchRepository({ onboardingSeeded: true,
      tasks: [task(anchor, { title: original, knowledgeNoteIds: [second, first] }),
        task(peer, { title: original + " peer", knowledgeNoteIds: [second] })],
      knowledgeDocuments: [
        { id: first, creatorTaskId: anchor, title: original + " Markdown", notes: raw,
          knowledgeNote: { ...fileReceipt, filePath: localFile, documentState: "SAVED" } },
        { id: second, creatorTaskId: peer, title: original + " reference", notes: "# 引用\n" },
      ],
    }, "notion-client-a", executable, [], { profile: profileA });
    b = await launchRepository({ onboardingSeeded: true, tasks: [] }, "notion-client-b", executable, [], { profile: profileB });
    assert.notEqual(a.runtime.profile, b.runtime.profile);
    await checkPackage?.(a);
    await checkPackage?.(b);

    onPhase("first preview and push from client A");
    await bind(a, binding);
    onPhase("independent authorization and pull into client B");
    await bind(b, binding);
    await wait(b, id => state.tasks.some(task => task.id === id), anchor);
    assert.deepEqual((await readTask(b, anchor)).knowledgeNoteIds, [second, first]);
    assert.deepEqual((await readTask(b, peer)).knowledgeNoteIds, [second]);
    const note = await b.page.evaluate(id => state.knowledgeDocuments.find(item => item.id === id), first);
    assert.equal(note.notes, raw);
    assert.equal(note.knowledgeNote.filePath, null);

    onPhase("bidirectional membership and native Notion title edit");
    await edit(b, anchor, { knowledgeNoteIds: [] });
    await sync(b);
    await sync(a);
    assert.deepEqual((await readTask(a, anchor)).knowledgeNoteIds, []);
    assert.equal(await a.page.evaluate(id => state.knowledgeDocuments.find(note => note.id === id).knowledgeNote.filePath, first), localFile);
    await edit(a, anchor, { knowledgeNoteIds: [first, second] });
    await sync(a);
    await sync(b);
    assert.deepEqual((await readTask(b, anchor)).knowledgeNoteIds, [first, second]);
    const children = await api.list("/blocks/" + parent + "/children");
    const databases = children.filter(block => block.type === "child_database" && block.child_database.title === "Loop 同步");
    assert.equal(databases.length, 1);
    const database = await api.request("/databases/" + databases[0].id);
    const source = database.data_sources[0].id;
    const cloudAnchor = await rowFor(api, source, "task", anchor);
    await api.request("/pages/" + cloudAnchor.id, { method: "PATCH", body: {
      properties: { "Edit title": { rich_text: rich(original + " Notion") } },
    } });
    await sync(a);
    await sync(b);
    assert.equal((await readTask(b, anchor)).title, original + " Notion");
    assert.deepEqual((await readTask(b, anchor)).knowledgeNoteIds, [first, second]);

    onPhase("concurrent edits keep both task versions");
    await edit(a, anchor, { title: original + " A", knowledgeNoteIds: [second] });
    await edit(b, anchor, { title: original + " B", knowledgeNoteIds: [first] });
    await sync(a);
    await sync(b);
    const { conflicts } = await b.page.evaluate(() => window.personalTaskTrack.notionSync.invoke("conflicts"));
    const variants = conflicts.find(entry => entry.value.variants.some(version => version.id === anchor))?.value.variants;
    assert.ok(variants);
    assert.deepEqual(variants.find(version => version.value.title === original + " A").value.knowledgeNoteIds, [second]);
    assert.deepEqual(variants.find(version => version.value.title === original + " B").value.knowledgeNoteIds, [first]);

    onPhase("offline edit, restart, credentials and pending upload");
    await a.app.evaluate(async ({ session }) => {
      const network = session.defaultSession;
      await network.setProxy({ mode: "fixed_servers", proxyRules: "127.0.0.1:9", proxyBypassRules: "<-loopback>" });
      await network.closeAllConnections();
    });
    const queued = original + " offline";
    await edit(a, peer, { title: queued });
    await sync(a, ["error"]);
    assert.notEqual((await readTask(b, peer)).title, queued);
    assert.deepEqual(a.errors, []);
    await a.close();
    a = null;
    a = await launchRepository(null, "notion-client-a-restart", executable, [], { profile: profileA });
    await a.app.evaluate(async ({ session }) => {
      await session.defaultSession.setProxy({ mode: "system" });
      await session.defaultSession.closeAllConnections();
    });
    await wait(a, () => notionStatus.connection && notionStatus.status === "pending");
    const restoredBinding = await connection(a);
    assert.equal(restoredBinding.connection.parent.id, parent);
    assert.equal(restoredBinding.connection.method, mode);
    assert.ok(restoredBinding.receipt.pending > 0);
    assert.equal((await readTask(a, peer)).title, queued);
    await sync(a);
    await sync(b);
    assert.equal((await readTask(b, peer)).title, queued);

    onPhase("Notion delete and restore preserve original membership");
    const cloudPeer = await rowFor(api, source, "task", peer);
    await api.request("/pages/" + cloudPeer.id, { method: "PATCH", body: { in_trash: true } });
    await sync(a);
    assert.equal(await readTask(a, peer), undefined);
    const archived = await a.page.evaluate(id => state.recentlyDeleted.find(entry => entry.objectId === id), peer);
    assert.deepEqual(archived.record.knowledgeNoteIds, [second]);
    await api.request("/pages/" + cloudPeer.id, { method: "PATCH", body: { in_trash: false } });
    await sync(a);
    await sync(b);
    assert.deepEqual((await readTask(a, peer)).knowledgeNoteIds, [second]);
    assert.deepEqual((await readTask(b, peer)).knowledgeNoteIds, [second]);
    assert.deepEqual(a.errors, []);
    assert.deepEqual(b.errors, []);
  } finally {
    await Promise.allSettled([a?.close(), b?.close()]);
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = { runNotionTwoClient };
