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
    run = await launchRepository({ tasks: [task("seed", { title: "同步夹具", notes: "# 合成 Markdown\n" })] },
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
    await openSettings(reopened);
    await reopened.locator('[data-notion-action="disconnect"]').click();
    await reopened.locator('[data-notion-action="confirm-disconnect"]').click();
    await reopened.waitForFunction(() => !notionStatus.connection);
    await assert.rejects(fs.stat(path.join(profile, "notion-sync", "connection.json")), { code: "ENOENT" });
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;
    console.log("Notion preview and binding passed in hidden Electron with both authorization methods and themes.");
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
