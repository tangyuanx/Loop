// Shared protocol for the isolated live runner and hidden loopback acceptance.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { launchRepository, resizeRepositoryWindow, task } = require("../electron-ui-helpers.cjs");
const { readKnowledgeDocument } = require("../../app/main/knowledge-file.cjs");
const { createWorkbenchFiles } = require("../../app/main/workbench-files.cjs");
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
  await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
  await page.locator('.set-nav [data-page="data"]').click();
  await page.locator('[data-notion-action="connect"]').click();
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
  await page.locator("#notion-preview-title").waitFor({ timeout });
  const preview = await connection(client);
  assert.equal(preview.connection, null);
  assert.equal(preview.due, null);
  assert.equal(preview.preview.parent.id, parent);
  assert.equal(preview.preview.method, mode);
  assert.equal(Object.hasOwn(preview.preview, "accessToken"), false);
  assert.ok(Number.isInteger(preview.preview.downloads));
  await page.locator("[data-notion-submit]").click();
  const result = await page.evaluate(async waitLimit => {
    const end = Date.now() + waitLimit;
    do {
      const status = await window.personalTaskTrack.notionSync.status();
      if (status.connection && ["synced", "pending", "error", "expired"].includes(status.status) && !status.busy) return status;
      await new Promise(resolve => setTimeout(resolve, 80));
    } while (Date.now() < end);
    throw new Error("Notion binding did not settle");
  }, timeout);
  assert.ok(["pending", "synced"].includes(result.status), `Unexpected bind status ${result.status} ${result.problem || ""}`);
  assert.equal(result.connection.method, mode);
  await page.locator("[data-notion-dialog]").waitFor({ state: "detached" });
  await page.locator('.topbar-back-btn').click();
  return preview.preview;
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
  const step = "step-" + prefix;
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
    const privateFile = path.join(directory, "workbench-local-only.txt");
    const privateText = "Local file only " + prefix;
    await fs.writeFile(privateFile, privateText);
    const privateSource = path.join(directory, "workbench-local-source.md");
    const privateSourceText = "# Local references " + prefix + "\n\n[本机资料](./workbench-local-only.txt)";
    await fs.writeFile(privateSource, privateSourceText);
    const privateSourceEntry = await createWorkbenchFiles(profileA).approve(privateSource);
    assert.equal(privateSourceEntry.success, true);
    a = await launchRepository({ onboardingSeeded: true,
      tasks: [task(anchor, { title: original, knowledgeNoteIds: [second, first],
        nodes: [{ id: step, title: "核对进度", status: "todo", children: [] }] }),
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
    const inbound = await bind(b, binding);
    assert.ok(inbound.downloads >= 2, "the second device previews the first device's records");
    await wait(b, id => state.tasks.some(task => task.id === id), anchor);
    assert.deepEqual((await readTask(b, anchor)).knowledgeNoteIds, [second, first]);
    assert.deepEqual((await readTask(b, peer)).knowledgeNoteIds, [second]);
    const note = await b.page.evaluate(id => state.knowledgeDocuments.find(item => item.id === id), first);
    assert.equal(note.notes, raw);
    assert.equal(note.knowledgeNote.filePath, null);

    onPhase("handoff from the active task tab through settings and back to the unified note editor");
    if (!executable) await resizeRepositoryWindow(a.app, a.page, 1024, 680);
    const handoffDialog = async () => {
      await a.page.locator('.nav-bottom [data-action="toggle-settings"]').click();
      await a.page.locator('.set-nav [data-page="data"]').click();
      await a.page.locator('[data-notion-action="continue"]:visible').click();
      const dialog = a.page.getByRole("dialog", { name: "跨端接续" });
      await dialog.waitFor();
      return dialog;
    };
    await a.page.locator(`[data-task-row="${anchor}"] .task-select`).click();
    await a.page.evaluate(({ anchor, second }) => openInTaskUnifiedTab(anchor, resourceNoteKey(second)), { anchor, second });
    const selected = a.page.locator('.task-unified-tabbar [role="tab"][aria-selected="true"]');
    assert.equal(await selected.getAttribute("data-key"), "note:" + second);
    const outgoing = await handoffDialog();
    assert.ok((await outgoing.innerText()).includes(original + " reference"));
    await outgoing.locator('[data-notion-action="to-tablet"]').click();
    await wait(a, () => document.querySelector("[data-notion-dialog-status]")?.textContent.includes("已写入专页"));
    await a.page.keyboard.press("Escape");
    await a.page.locator(".topbar-back-btn").click();
    await a.page.locator('[data-resource-action="task-tab-select"][data-key="flow"]').click();
    await sync(b);
    const received = (await readTask(b, anchor)).continuation;
    assert.equal(received.target, "tablet");
    assert.equal(received.noteId, second);
    await edit(b, anchor, { continuation: { ...received, at: new Date().toISOString(), target: "desktop", nodeId: step } });
    await sync(b);
    await edit(a, peer, { description: "本机尚未上传的记录" });
    const desktop = await handoffDialog();
    const incoming = desktop.locator(`[data-notion-action="go-to"][data-task="${anchor}"]`);
    assert.equal(await incoming.count(), 0);
    await desktop.locator('[data-notion-action="handoff-receive"]').click();
    await incoming.waitFor({ timeout });
    assert.match(await desktop.locator("[data-notion-dialog-status]").innerText(), /本机改动未上传/);
    assert.equal((await readTask(a, peer)).description, "本机尚未上传的记录");
    assert.ok((await connection(a)).pendingCount > 0);
    await sync(b);
    assert.notEqual((await readTask(b, peer)).description, "本机尚未上传的记录");
    assert.ok((await incoming.innerText()).includes(original + " reference"));
    assert.ok(await incoming.evaluate(button => {
      const parent = button.closest("[data-notion-handoff]");
      return parent.scrollWidth <= parent.clientWidth + 1 && button.scrollWidth <= button.clientWidth + 1
        && button.scrollHeight <= button.clientHeight + 1;
    }), "long task and note titles wrap inside the handoff dialog");
    if (!executable && process.env.LOOP_NOTION_EVIDENCE_DIR) {
      await a.page.screenshot({ path: path.join(process.env.LOOP_NOTION_EVIDENCE_DIR, "handoff-dialog-" + mode + ".png"), animations: "disabled" });
    }
    await incoming.click();
    await wait(a, id => knowledgeCurrentEntry(id)?.root.isConnected, second);
    assert.equal(await selected.getAttribute("data-key"), "note:" + second);
    assert.equal(await selected.count(), 1);
    if (!executable && process.env.LOOP_NOTION_EVIDENCE_DIR) {
      await a.page.screenshot({ path: path.join(process.env.LOOP_NOTION_EVIDENCE_DIR, "handoff-" + mode + ".png"), animations: "disabled" });
    }
    await a.page.locator('[data-resource-action="task-tab-select"][data-key="flow"]').click();
    if (!executable) await resizeRepositoryWindow(a.app, a.page, 1280, 820);

    onPhase("cached knowledge editor accepts cloud revision and local-only references stay on client A");
    await a.page.evaluate(async id => {
      openResourceWorkbench(id, { independent: true });
      await loadWorkbenchResource(id);
    }, privateSourceEntry.id);
    await a.page.getByRole("link", { name: "本机资料", exact: true }).click();
    await a.page.locator(".resource-code").getByText(privateText, { exact: true }).waitFor();
    const privateId = await a.page.evaluate(async taskId => {
      const id = resourceWorkbench.active;
      await toggleResourceMembership(id, taskId);
      return id;
    }, anchor);
    assert.match(privateId, /^local_/);
    assert.notEqual(privateId, privateSourceEntry.id);
    await b.page.evaluate(id => openResourceWorkbench(resourceNoteKey(id), { independent: true }), second);
    await wait(b, id => knowledgeCurrentEntry(id)?.root.isConnected, second);
    await b.page.evaluate(id => {
      globalThis.cachedBeforeCloud = knowledgeCurrentEntry(id);
      openResourceWorkbench("start");
    }, second);
    assert.ok(await b.page.evaluate(id => cachedKnowledgePanes.get(id)?.host && !cachedKnowledgePanes.get(id).host.isConnected, second));
    const cloudBody = "# 云端更新\n\n同步后的正文。\n";
    await a.page.evaluate(async ({ id, markdown }) => {
      const note = knowledgeFindDocument(id);
      note.notes = markdown;
      note.updatedAt = now();
      save();
      if (!await flushSave()) throw new Error("Local note change failed");
    }, { id: second, markdown: cloudBody });
    await sync(a);
    await sync(b);
    await b.page.evaluate(id => openResourceWorkbench(resourceNoteKey(id), { independent: true }), second);
    await wait(b, id => knowledgeCurrentEntry(id)?.root.isConnected, second);
    const refreshed = await b.page.evaluate(async id => {
      const editor = knowledgeCurrentEntry(id);
      captureMountedMilkdownDrafts();
      flushNodeNoteDrafts({ persist: true });
      await flushSave();
      return { same: editor === globalThis.cachedBeforeCloud, body: editor.getMarkdown(),
        disk: await window.personalTaskTrack.storage.read() };
    }, second);
    assert.equal(refreshed.same, false);
    assert.equal(refreshed.body, cloudBody);
    assert.equal(refreshed.disk.knowledgeDocuments.find(note => note.id === second).notes, cloudBody);
    const synced = JSON.stringify(refreshed.disk);
    for (const marker of [privateText, privateFile, privateId, privateSourceText.split("\n")[0], privateSource, privateSourceEntry.id])
      assert.ok(!synced.includes(marker));
    await a.page.evaluate(() => { state.knowledgeOpen = false; render(); });
    await b.page.evaluate(() => { state.knowledgeOpen = false; render(); });

    onPhase("bidirectional membership and native Notion title edit");
    await edit(b, anchor, { knowledgeNoteIds: [] });
    await sync(b);
    await sync(a);
    assert.deepEqual((await readTask(a, anchor)).knowledgeNoteIds, []);
    const fallback = (await handoffDialog()).locator(`[data-notion-action="go-to"][data-task="${anchor}"]`);
    assert.match(await fallback.innerText(), /原笔记不可用，打开节点「核对进度」/);
    await fallback.click();
    assert.deepEqual(await a.page.evaluate(() => [state.activeTaskId, state.selectedNodeId, resourceVisibleKey()]), [anchor, step, ""]);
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
    const common = "处理说明 ".repeat(35);
    await edit(a, anchor, { title: original + " A", description: common + "来自 A", knowledgeNoteIds: [second] });
    await edit(b, anchor, { title: original + " B", description: common + "来自 B", knowledgeNoteIds: [first] });
    await sync(a);
    await sync(b);
    const { conflicts } = await b.page.evaluate(() => window.personalTaskTrack.notionSync.invoke("conflicts"));
    const conflict = conflicts.find(entry => entry.value.variants.some(version => version.id === anchor));
    const variants = conflict?.value.variants;
    assert.ok(variants);
    assert.deepEqual(variants.find(version => version.value.title === original + " A").value.knowledgeNoteIds, [second]);
    assert.deepEqual(variants.find(version => version.value.title === original + " B").value.knowledgeNoteIds, [first]);

    onPhase("merge independent fields and propagate the audit without losing either version");
    await b.page.locator('.nav-bottom [data-action="toggle-settings"]').click();
    await b.page.locator('.set-nav [data-page="data"]').click();
    await b.page.locator('[data-notion-action="conflicts"]:visible').first().click();
    const comparison = b.page.locator(`[data-notion-conflict="${conflict.id}"]`);
    await comparison.locator("summary").first().click();
    assert.match(await comparison.locator("table").innerText(), /知识笔记关联/);
    assert.match(await comparison.locator("table").innerText(), /当时云端/);
    assert.ok(await comparison.locator("mark").count() >= 2);
    if (!executable && process.env.LOOP_NOTION_EVIDENCE_DIR) {
      await b.page.screenshot({ path: path.join(process.env.LOOP_NOTION_EVIDENCE_DIR, "comparison-" + mode + ".png"), animations: "disabled" });
    }
    const chooseA = variants.findIndex(version => version.value.title === original + " A");
    const full = comparison.locator(`[data-notion-full="${chooseA}"][data-field="description"]`);
    await full.locator("summary").click();
    await wait(b, text => [...document.querySelectorAll("[data-notion-full][open] pre")].some(node => node.textContent === text), common + "来自 A");
    await full.locator("summary").click();
    const resolve = comparison.locator('[data-notion-action="resolve"]');
    assert.equal(await resolve.isDisabled(), true);
    await comparison.locator(`input[value="${chooseA}"]`).check();
    await comparison.locator('[data-notion-field="title"]').selectOption(String(1 - chooseA));
    await resolve.click();
    await wait(b, id => document.querySelector(`[data-notion-conflict="${id}"] > summary`)?.textContent.includes("已处理"), conflict.id);
    assert.match(await comparison.innerText(), new RegExp(`合并至版本${chooseA === 0 ? "一" : "二"}`));
    await b.page.keyboard.press("Escape");
    await sync(a);
    assert.equal((await readTask(b, anchor)).title, original + " B");
    assert.equal((await readTask(a, anchor)).title, original + " B");
    assert.deepEqual((await readTask(b, anchor)).knowledgeNoteIds, [second]);
    assert.equal((await readTask(b, anchor)).description, common + "来自 A");
    const aAudit = await a.page.evaluate(async id =>
      (await window.personalTaskTrack.notionSync.invoke("conflicts")).conflicts.find(record => record.id === id), conflict.id);
    assert.ok(aAudit.value.resolution);
    assert.deepEqual(aAudit.value.variants, variants);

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
    await wait(a, () => notionStatus.connection && notionStatus.status === "error");
    const restoredBinding = await connection(a);
    assert.equal(restoredBinding.connection.parent.id, parent);
    assert.equal(restoredBinding.connection.method, mode);
    assert.ok(restoredBinding.pendingCount > 0);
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
    const closed = await Promise.allSettled([a?.close(), b?.close()]);
    await fs.rm(directory, { recursive: true, force: true });
    const closeErrors = closed.filter(result => result.status === "rejected").map(result => result.reason);
    if (closeErrors.length) throw new AggregateError(closeErrors, "Could not close isolated Notion clients");
  }
}

module.exports = { runNotionTwoClient };
