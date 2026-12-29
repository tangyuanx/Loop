const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");
const { notionFixture } = require("./fixtures/notion-api.cjs");
const { runNotionTwoClient } = require("./fixtures/notion-two-client.cjs");
const { createNotionApi } = require("../app/main/notion-sync/api.cjs");

(async () => {
  process.env.LOOP_UI_TEST_HIDDEN = "1";
  const fixture = notionFixture();
  const api = await fixture.start();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "loop-notion-isolated-"));
  const evidence = process.env.LOOP_NOTION_EVIDENCE_DIR;
  if (evidence) await fs.mkdir(evidence, { recursive: true });
  process.env.LOOP_NOTION_TEST_API = api.base;
  process.env.LOOP_NOTION_TEST_OAUTH = "1";
  process.env.LOOP_NOTION_FIXTURE_KEY = randomBytes(32).toString("base64");
  let run;
  try {
    run = await launchRepository({ tasks: [task("seed", { title: "同步夹具", notes: "# 合成 Markdown\n",
      continuation: { at: new Date().toISOString(), target: "desktop", nodeId: "missing", noteId: "missing-note" } })] },
      "notion-sync", "", [], { profile });
    const { page } = run;
    const capture = name => evidence ? page.screenshot({ path: path.join(evidence, name + ".png"), animations: "disabled" }) : Promise.resolve();
    const locator = action => page.locator(`[data-notion-action="${action}"]:visible`);
    const receipt = () => page.evaluate(() => window.personalTaskTrack.notionSync.status());
    const writes = () => fixture.calls.filter(({ method, route }) =>
      (method === "POST" || method === "PATCH") && /^\/(pages|blocks|databases)/.test(route));
    const applyTitle = () => page.locator("#notion-preview-title");
    const assertSidebar = async (status, theme) => {
      const sidebar = page.locator("#notion-side");
      const label = page.locator("[data-notion-side-label]");
      assert.equal(await label.innerText(), status);
      assert.match(await sidebar.getAttribute("aria-label"), new RegExp(status));
      assert.ok(await label.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        const button = element.closest("button").getBoundingClientRect();
        return text.width > 0 && text.left >= button.left && text.right <= button.right - 1;
      }), "the entire short status fits at 1024 pixels");
      await sidebar.focus();
      assert.equal(await sidebar.evaluate(element => document.activeElement === element), true);
      await capture("sidebar-" + theme);
    };
    const proveNoBinding = async () => {
      const status = await receipt();
      assert.equal(status.connection, null);
      assert.equal(status.due, null);
      assert.equal(writes().length, 0);
      await assert.rejects(fs.stat(path.join(profile, "notion-sync", "connection.json")), { code: "ENOENT" });
    };
    const chooseManual = () => page.locator("#notion-sync-hours").selectOption("0");
    const assertNeutral = async selector => {
      const input = page.locator(selector);
      const read = () => input.evaluate(element => {
        const style = getComputedStyle(element);
        const parent = getComputedStyle(element.parentElement);
        return { outline: style.outlineColor, outlineStyle: style.outlineStyle, border: style.borderColor,
          shadow: style.boxShadow, parentBorder: parent.borderColor, parentShadow: parent.boxShadow };
      });
      const channels = color => color.match(/\d+/g)?.slice(0, 3).map(Number);
      const noGreen = styles => {
        for (const value of Object.values(styles)) {
          for (const color of value.match(/rgba?\([^)]*\)/g) || []) {
            const [r, g, b] = channels(color);
            assert.ok(g < r + 14 || g < b + 14, "neutral focus style " + color);
          }
        }
      };
      const normal = await read();
      noGreen(normal);
      await input.focus();
      assert.equal(await input.evaluate(element => document.activeElement === element), true);
      await input.evaluate(element => Promise.allSettled(element.getAnimations().map(animation => animation.finished)));
      const focused = await read();
      noGreen(focused);
      assert.notDeepEqual(focused, normal);
      assert.ok(focused.outlineStyle === "solid" || focused.shadow.includes("inset"));
      await input.blur();
    };
    const openSettings = async target => {
      if (!await target.locator('.set-nav').isVisible()) await target.locator('.nav-bottom [data-action="toggle-settings"]').click();
      await target.locator('.set-nav [data-page="data"]').click();
    };
    assert.equal(await page.locator('#notion-side').count(), 0);
    await openSettings(page);
    await locator("connect").click();
    await locator("mode-token").click();
    await page.locator('#notion-token').waitFor();
    await assertNeutral("#notion-token");
    await assertNeutral("#notion-parent");
    await locator("mode-oauth").click();
    await page.locator("[data-notion-submit]").click();
    await page.locator("#notion-parent-picker").selectOption(fixture.otherParentId);
    await page.locator("[data-notion-submit]").click();
    await applyTitle().waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "notion-preview-title");
    assert.match(await page.locator(".notion-preview").innerText(), /Sandbox alternate/);
    await proveNoBinding();
    await capture("preview-oauth-light");
    await page.keyboard.press("Escape");
    await page.locator("[data-notion-dialog]").waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.dataset.notionAction === "connect" && !notionStatus.preview);
    await proveNoBinding();
    assert.equal(await locator("connect").count(), 1);
    await page.locator("#prefs-notion-sync").waitFor();
    assert.equal(await page.locator("#notion-sync-hours").inputValue(), "12");
    await assertNeutral("#notion-sync-hours");
    await chooseManual();
    await page.waitForFunction(() => document.querySelector('[data-notion-preference="startup"]').disabled);
    assert.equal(await page.locator('[data-notion-preference="startup"]').getAttribute("aria-checked"), "true");
    await locator("connect").click();
    await locator("mode-token").click();
    await page.locator("#notion-parent").fill(fixture.otherParentId);
    await page.locator("#notion-token").fill("fixture-token");
    await page.locator("[data-notion-dialog]").evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    await applyTitle().waitFor();
    assert.equal(fixture.calls.filter(call => call.route === "/users/me").length, 1, "duplicate preview requests are suppressed");
    await proveNoBinding();
    await locator("change-target").click();
    await page.locator("#notion-parent").waitFor();
    assert.equal(await page.locator("#notion-token").count(), 0);
    await page.waitForFunction(() => document.activeElement?.id === "notion-parent");
    await page.locator("#notion-parent").fill(fixture.parentId);
    await page.locator("[data-notion-submit]").click();
    await applyTitle().waitFor();
    assert.match(await page.locator(".notion-preview").innerText(), /Sandbox parent/);
    const estimate = (await receipt()).preview;
    const { tasks, notes, other } = estimate.breakdown;
    assert.equal(estimate.uploads, tasks + notes + other);
    assert.equal(tasks, 1);
    assert.match(await page.locator(".notion-preview").innerText(),
      new RegExp(`${estimate.uploads} 项.*任务 ${tasks} · 笔记 ${notes} · 其他 ${other}`));
    assert.doesNotMatch(await page.locator(".notion-preview").innerText(), /Sandbox alternate/);
    await proveNoBinding();
    await page.evaluate(() => { state.theme = "dark"; render(); });
    await resizeRepositoryWindow(run.app, page, 1024, 680);
    const box = await page.getByRole("dialog", { name: "连接 Notion" }).boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1024 && box.y + box.height <= 680);
    assert.match(await page.locator(".notion-preview").innerText(), /预计下载.*可能冲突.*恢复.*本机链接/s);
    assert.ok(await page.locator(".notion-preview").evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.locator(".notion-backup input").check();
    await capture("preview-token-dark-narrow");
    await page.locator("[data-notion-submit]").click();
    await page.waitForFunction(() => notionStatus.status === "synced" && !notionStatus.busy, undefined, { timeout: 15000 });
    const snapshots = await fs.readdir(path.join(profile, "workspace-snapshots"));
    assert.equal(snapshots.filter(name => /^loop-manual-.+\.loopbackup$/.test(name)).length, 1);
    assert.equal((await receipt()).connection.workspace, "Sandbox");
    assert.equal(Object.hasOwn((await receipt()).connection, "accessToken"), false);
    for (const theme of ["dark", "light"]) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      assert.equal(await page.locator("#notion-side").count(), 0);
      assert.equal(await page.locator("[data-notion-state]").innerText(), "已同步");
    }
    await capture("settings-light");
    assert.equal((await receipt()).connection.extended, true);
    await locator("continue").click();
    await page.getByRole("dialog", { name: "跨端接续" }).waitFor();
    await capture("continuity");
    assert.match(await locator("go-to").innerText(), /原笔记不可用，打开事项/);
    await locator("go-to").click();
    await page.waitForFunction(() => !state.settingsOpen && state.activeTaskId === "seed");
    assert.deepEqual(await page.evaluate(() => [state.selectedNodeId, resourceVisibleKey()]), ["", ""]);
    await openSettings(page);
    await locator("continue").click();
    const beforeStaleHandoff = writes().length;
    await page.evaluate(() => { notionWorkspacePending = true; refreshNotionSurfaces(); });
    await locator("to-phone").click();
    assert.match(await page.locator("[data-notion-dialog-status]").innerText(), /载入更新/);
    assert.equal(writes().length, beforeStaleHandoff);
    assert.equal(await page.evaluate(() => shellActiveTask().continuation.target), "desktop");
    const beforeLocalLoad = fixture.calls.length;
    await page.evaluate(() => { dataTransferInProgress = true; });
    await locator("handoff-receive").click();
    assert.match(await page.locator("[data-notion-dialog-status]").innerText(), /完成当前操作/);
    await page.evaluate(() => {
      dataTransferInProgress = false;
      const load = applyNotionWorkspace;
      applyNotionWorkspace = async () => {
        applyNotionWorkspace = load;
        throw new Error("fixture-private-read-error");
      };
    });
    await locator("handoff-receive").click();
    assert.equal(await locator("handoff-receive").innerText(), "重新载入");
    assert.equal(await page.locator("[data-notion-dialog-status]").innerText(), "本机载入失败，请重试。");
    assert.equal(await page.evaluate(() => notionWorkspacePending), true);
    await locator("handoff-receive").click();
    await page.waitForFunction(() => !notionWorkspacePending && !notionWorkspaceApplying);
    assert.equal(fixture.calls.length, beforeLocalLoad, "loading already received data needs no remote call");
    assert.match(await page.locator("[data-notion-dialog-status]").innerText(), /已载入/);
    await locator("handoff-receive").click();
    await page.waitForFunction(() => document.querySelector("[data-notion-dialog-status]")?.textContent.includes("没有可载入"));
    assert.equal(writes().length, beforeStaleHandoff);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.notionAction), "handoff-receive");
    await locator("to-tablet").evaluate(button => {
      button.click();
      document.querySelector('[data-notion-action="to-phone"]').click();
    });
    assert.equal(await page.evaluate(() => shellActiveTask().continuation.target), "tablet");
    await page.waitForFunction(() => document.querySelector("[data-notion-dialog-status]")?.textContent.includes("已写入专页"),
      undefined, { timeout: 12000 });
    assert.equal(await locator("go-to").count(), 0, "an outgoing handoff leaves the incoming list");
    await page.keyboard.press("Escape");
    const beforeReceive = writes().length;
    const lastAttempt = (await receipt()).latestAttempt.finishedAt;
    await locator("receive").click();
    await page.waitForFunction(last => notionStatus.latestAttempt?.trigger === "receive"
      && notionStatus.latestAttempt.finishedAt !== last && !notionStatus.busy, lastAttempt);
    assert.equal(writes().length, beforeReceive);
    const credentials = await fs.readFile(path.join(run.profile, "notion-sync", "connection.json"), "utf8");
    assert.doesNotMatch(credentials, /fixture-token/);
    const cloud = [...fixture.pages.values()].find(item => item.properties.Name.title[0].text.content === "同步夹具");
    assert.ok(cloud);
    const initialSuccess = (await receipt()).receipt.at;
    fixture.setHook(({ route, handle }) => route.endsWith("/query") ? [503, {}] : handle());
    await locator("sync").click();
    await page.waitForFunction(() => notionStatus.status === "error" && !notionStatus.busy, undefined, { timeout: 15000 });
    const failure = await receipt();
    assert.equal(failure.due, null);
    assert.equal(failure.receipt.at, initialSuccess);
    assert.ok(failure.retryAt > Date.now());
    await page.waitForFunction(() => document.querySelector("#notion-announcement").textContent.includes("失败"));
    await page.locator('.topbar-back-btn').click();
    for (const theme of ["dark", "light"]) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await assertSidebar("同步失败", theme + "-narrow");
    }
    const notionPosition = await page.locator("#notion-side").boundingBox();
    const settingsPosition = await page.locator('.nav-bottom [data-action="toggle-settings"]').boundingBox();
    assert.ok(notionPosition.y + notionPosition.height <= settingsPosition.y, "sidebar alert sits above settings");
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Notion 同步状态" }).waitFor();
    assert.ok(await page.locator("#notion-popover").evaluate(node => {
      const css = getComputedStyle(node);
      return css.backgroundColor !== "rgba(0, 0, 0, 0)" && css.boxShadow !== "none" && node.scrollWidth <= node.clientWidth + 1;
    }));
    await capture("popover-light");
    assert.match(await page.locator("#notion-popover").innerText(), /本地保存.*上次成功/s);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#notion-popover").matches(":popover-open"));
    const beforeSettings = fixture.calls.length;
    await page.locator('.navigation [data-resource-action="enter"]').click();
    const startTab = page.getByRole("tab", { name: "起始页", selected: true });
    await startTab.waitFor();
    await locator("settings").first().click();
    await page.locator("#prefs-notion-sync").waitFor();
    assert.equal(await page.evaluate(() => resourceWorkbenchVisible()), false, "hidden tabs cannot receive workbench shortcuts in Notion settings");
    await page.locator('.topbar-back-btn').click();
    await startTab.waitFor();
    await page.locator('.topbar [data-action="workspace-back"]').click();
    assert.equal(await page.evaluate(() => shellRoute()), "tasks");
    assert.equal(fixture.calls.length, beforeSettings, "returning from Notion settings sends no additional requests");
    await locator("settings").first().click();
    await locator("history").click();
    const history = page.getByRole("dialog", { name: "Notion 同步记录" });
    assert.match(await history.innerText(), /手动同步.*失败.*首次同步.*成功/s);
    await capture("history-light-narrow");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.dataset.notionAction === "history");
    fixture.setHook(null);
    fixture.update(cloud.id, { Name: { type: "title", title: [{ plain_text: "Notion 侧改名" }] } });
    await locator("sync").click();
    await page.waitForFunction(() => state.tasks.some(item => item.title === "Notion 侧改名"));
    assert.equal(await page.evaluate(() => state.tasks.find(task => task.id === "seed").title), "Notion 侧改名");
    await page.evaluate(() => { state.theme = "dark"; render(); });
    await assertNeutral("#notion-sync-hours");
    fixture.setHook(({ route, handle }) => route.endsWith("/query") ? [401, {}] : handle());
    await locator("sync").click();
    await page.waitForFunction(() => notionStatus.status === "expired");
    fixture.setHook(null);
    await locator("reconnect").click();
    assert.equal(await page.locator("#notion-parent").count(), 0, "reconnect keeps the original parent");
    await assertNeutral("#notion-token");
    await capture("reconnect-dark");
    await page.locator("#notion-token").fill("fixture-refresh");
    await page.locator("[data-notion-submit]").click();
    await page.waitForFunction(() => notionStatus.status === "synced");
    await page.waitForFunction(() => !notionStatus.busy);
    await locator("views").click();
    const viewDialog = page.getByRole("dialog", { name: "在 Notion 中查看" });
    await viewDialog.getByRole("button", { name: "知识笔记" }).click();
    await page.waitForFunction(() => !document.querySelector('[data-notion-action="view-notes"]').disabled);
    assert.equal([...fixture.views.values()].filter(view => view.name === "知识笔记").length, 1);
    await page.keyboard.press("Escape");
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;
    const networkBeforeRestart = fixture.calls.length;
    run = await launchRepository(null, "notion-sync-restart", "", [], { profile });
    const reopened = run.page;
    await reopened.waitForFunction(() => notionStatus.connection?.workspace === "Sandbox");
    assert.equal(await reopened.evaluate(() => notionStatus.preferences.hours), 0);
    assert.equal(fixture.calls.length, networkBeforeRestart);
    await reopened.evaluate(async () => {
      const task = state.tasks.find(item => item.id === "seed");
      task.description = "file:///Users/private-local-marker/example";
      task.updatedAt = now();
      save();
      if (!await flushSave()) throw new Error("Fixture save failed");
    });
    await reopened.waitForFunction(() => notionStatus.pendingCount > 0 && document.querySelector("#notion-side"));
    if (await reopened.locator(".set-nav").isVisible()) {
      await openSettings(reopened);
      await reopened.locator('[data-notion-followup] [data-notion-action="pending"]').click();
      await reopened.getByRole("dialog", { name: "核对待同步内容" }).getByRole("button", { name: "定位任务" }).waitFor();
      await reopened.keyboard.press("Escape");
      await reopened.locator(".topbar-back-btn").click();
    }
    await reopened.locator("#notion-side").click();
    await reopened.locator('#notion-popover [data-notion-action="pending"]').click();
    const pending = reopened.getByRole("dialog", { name: "核对待同步内容" });
    await pending.getByRole("button", { name: "定位任务" }).waitFor();
    assert.match(await pending.innerText(), /修改 1.*需检查 1/s);
    assert.doesNotMatch(await pending.innerHTML(), /private-local-marker|Users/);
    assert.match(await pending.innerText(), /处理历史.*仅保留在这台设备/);
    await pending.getByRole("button", { name: "重新核对" }).click();
    await pending.getByRole("button", { name: "定位任务" }).waitFor();
    if (evidence) await reopened.screenshot({ path: path.join(evidence, "pending-review.png"), animations: "disabled" });
    await pending.getByRole("button", { name: "定位任务" }).click();
    await pending.waitFor({ state: "detached" });
    assert.equal(await reopened.evaluate(() => state.activeTaskId), "seed");
    assert.equal(fixture.calls.length, networkBeforeRestart, "pending review, refresh and locate all stay offline");
    await reopened.evaluate(async () => {
      const task = state.tasks.find(item => item.id === "seed");
      task.description = "已经修正";
      task.updatedAt = now();
      save();
      if (!await flushSave()) throw new Error("Fixture correction failed");
    });
    await openSettings(reopened);
    await reopened.locator('[data-notion-account] [data-notion-action="sync"]').click();
    await reopened.waitForFunction(() => notionStatus.status === "synced" && !notionStatus.busy);
    assert.equal(await reopened.locator('[data-notion-state]').innerText(), "已同步");
    await reopened.locator('[data-notion-action="disconnect"]').click();
    await reopened.locator('[data-notion-action="confirm-disconnect"]').click();
    await reopened.waitForFunction(() => !notionStatus.connection);
    await assert.rejects(fs.stat(path.join(profile, "notion-sync", "connection.json")), { code: "ENOENT" });
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;
    console.log("Notion preview and binding passed in hidden Electron with both authorization methods and themes.");

    const privateProfile = path.join(profile, "blocked");
    await fs.mkdir(privateProfile);
    const blockedWrites = writes().length;
    const marker = "private-fixture-only";
    run = await launchRepository({ tasks: [task("first"), task("blocked", { title: marker,
      description: "file:///Users/" + marker + "/fixture.txt" })],
      knowledgeDocuments: [{ id: "sensitive-note", title: marker, creatorTaskId: "blocked", notes: "file:///Users/" + marker }] },
      "notion-private-locate", "", [], { profile: privateProfile });
    const local = run.page;
    await resizeRepositoryWindow(run.app, local, 1024, 680);
    for (const type of ["任务", "笔记"]) {
      await openSettings(local);
      await local.locator('[data-notion-action="connect"]').click();
      await local.locator('[data-notion-action="mode-token"]').click();
      await local.locator("#notion-token").fill("fixture-token");
      await local.locator("#notion-parent").fill(fixture.otherParentId);
      await local.locator("[data-notion-submit]").click();
      const preview = local.locator(".notion-preview");
      await preview.waitFor();
      assert.equal(await local.locator("[data-notion-submit]").isDisabled(), true);
      assert.ok(!(await preview.innerHTML()).includes(marker));
      assert.ok(!(await local.evaluate(() => JSON.stringify(notionStatus.preview))).includes(marker));
      assert.ok(await preview.evaluate(node => {
        const frame = node.getBoundingClientRect();
        return node.scrollWidth <= node.clientWidth + 1 && [...node.querySelectorAll("[data-notion-action=locate]")].every(button => {
          const bounds = button.getBoundingClientRect();
          return bounds.top >= frame.top && bounds.bottom <= frame.bottom;
        });
      }), "blocked items can be opened directly on a compact window");
      if (evidence && type === "任务") await local.screenshot({ path: path.join(evidence, "protected-preview.png"), animations: "disabled" });
      await preview.getByRole("button", { name: "定位" + type }).click();
      await local.waitForFunction(() => !notionStatus.preview && !notionStatus.authorization && !state.settingsOpen);
      if (type === "任务") assert.equal(await local.evaluate(() => state.activeTaskId), "blocked");
      else await local.waitForFunction(() => state.knowledgeOpen && resourceWorkbench.active === resourceNoteKey("sensitive-note"));
      assert.equal(writes().length, blockedWrites);
      assert.equal(await local.evaluate(() => notionStatus.connection), null);
    }
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;
    console.log("Protected previews locate local tasks and notes without binding, disclosing content or writing to Notion.");
  } finally {
    await run?.close();
    await fs.rm(profile, { recursive: true, force: true });
    await api.close();
  }
  for (const mode of ["oauth", "token"]) {
    const isolated = notionFixture();
    const isolatedApi = await isolated.start();
    process.env.LOOP_NOTION_TEST_API = isolatedApi.base;
    try {
      await runNotionTwoClient({
        mode, token: "fixture-token", parent: isolated.parentId,
        api: createNotionApi("fixture-token", { base: isolatedApi.base, spacing: 0 }),
        onPhase: phase => console.log("Hidden Electron (" + mode + "): " + phase),
      });
    } finally {
      await isolatedApi.close();
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
