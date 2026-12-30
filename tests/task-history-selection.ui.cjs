const assert = require("node:assert/strict");
const { launchRepository, task } = require("./electron-ui-helpers.cjs");

const alpha = task("alpha", { nodes: [{ id: "node", title: "节点", note: "实时记录" }] });
const beta = task("beta", { order: 2 });
const stamp = Date.UTC(2026, 9, 11, 2);
const records = Array.from({ length: 45 }, (_, i) => ({
  id: `event-${i}`, taskId: alpha.id, targetId: i % 2 ? "node" : alpha.id,
  targetKind: i % 2 ? "node" : "task", kind: "changed", title: `记录 ${i}`,
  at: new Date(stamp + i * 7_200_000).toISOString(),
  changes: [{ field: i % 2 ? "note" : "description", before: `上一版 ${i}`, after: `记录正文 ${i}` }],
}));
records.push({ id: "beta-created", taskId: beta.id, targetId: beta.id, targetKind: "task",
  kind: "created", title: "另一任务", at: new Date(stamp).toISOString() });

(async () => {
  process.env.LOOP_UI_TEST_HIDDEN = "1";
  const run = await launchRepository({ activeTaskId: alpha.id, tasks: [alpha, beta], taskActivity: records }, "history-selection");
  const { app, page } = run;
  try {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    await app.evaluate(({ ipcMain }) => {
      const channel = "task-history:event";
      const original = ipcMain._invokeHandlers.get(channel);
      if (!original) throw new Error("Missing production detail handler");
      globalThis.historyRequests = [];
      globalThis.historyPending = new Map();
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (sender, taskId, id) => {
        globalThis.historyRequests.push([taskId, id]);
        if (["event-40", "event-39", "event-37", "event-35"].includes(id)) {
          await new Promise((resolve, reject) => globalThis.historyPending.set(id, { resolve, reject }));
        }
        return original(sender, taskId, id);
      });
    });
    const click = selector => page.locator(selector).evaluate(el => el.click());
    const row = id => `[data-activity-event="${id}"]`;
    const open = async () => {
      await click('.ws-task-head [data-action="open-task-menu"]');
      await click('[data-task-menu] [data-action="show-task-history"]');
      await page.locator("#overlay .task-history-popover [data-activity-event]").first().waitFor();
    };
    const close = async () => {
      await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      await page.locator(".task-history-popover").waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.activeElement.dataset.action), "open-task-menu");
    };
    const toggle = id => click(row(id) + " button.history-entry");
    const value = (id, text) => page.locator(row(id) + " .history-values").getByText(text, { exact: true }).waitFor();
    const pending = id => app.evaluate((_electron, id) => globalThis.historyPending.has(id), id);
    const release = async (id, fail = false) => {
      await page.waitForFunction(async id => (await window.personalTaskTrack.taskHistory.read("alpha")).events.some(item => item.id === id), id);
      for (let retry = 0; !await pending(id) && retry < 30; retry++) await new Promise(resolve => setTimeout(resolve, 25));
      await app.evaluate((_electron, { id, fail }) => {
        const gate = globalThis.historyPending.get(id);
        if (!gate) throw new Error(`Missing pending detail ${id}`);
        globalThis.historyPending.delete(id);
        if (fail) gate.reject(new Error("injected detail failure"));
        else gate.resolve();
      }, { id, fail });
    };
    await open();
    assert.deepEqual(await app.evaluate(() => globalThis.historyRequests), [], "opening only fetches summaries");
    const pageOne = await page.evaluate(() => window.personalTaskTrack.taskHistory.read("alpha"));
    assert.equal(pageOne.events.length, 40);
    assert.ok(!JSON.stringify(pageOne).includes("记录正文"));
    assert.ok(!JSON.stringify(pageOne).includes("上一版"));
    await toggle("event-44");
    await value("event-44", "记录正文 44");
    await value("event-44", "上一版 44");
    await page.evaluate(() => {
      globalThis.firstRows = [...document.querySelectorAll("[data-activity-event], .task-history-popover h3")];
    });
    await click("[data-task-activity-more]");
    await page.locator(row("event-0")).waitFor();
    assert.equal(await page.locator("[data-activity-event]").count(), 45);
    assert.equal(await page.evaluate(() => firstRows.every(item => item.isConnected)), true);
    await value("event-44", "记录正文 44");
    await toggle("event-44");
    await toggle("event-44");
    assert.deepEqual(await app.evaluate(() => globalThis.historyRequests), [[alpha.id, "event-44"]]);

    const scroll = page.locator(".history-scroll");
    const top = await scroll.evaluate(el => el.scrollTop = 60);
    await toggle("event-40");
    await page.getByText("正在读取变更…", { exact: true }).waitFor();
    await toggle("event-40");
    await toggle("event-39");
    await release("event-39");
    await value("event-39", "记录正文 39");
    await release("event-40");
    await page.locator(row("event-40") + " [data-loaded]").waitFor({ state: "attached" });
    assert.equal(await page.locator(row("event-40") + " .history-values").isVisible(), false);
    assert.equal(await scroll.evaluate(el => el.scrollTop), top, "stale details do not move the reader");
    await value("event-39", "记录正文 39");
    await toggle("event-40");
    await value("event-40", "上一版 40");

    await toggle("event-37");
    await release("event-37", true);
    await page.getByText("未能读取变更", { exact: true }).waitFor();
    await click("[data-activity-retry]");
    await release("event-37");
    await value("event-37", "记录正文 37");
    assert.equal(await page.locator("[data-activity-retry]").count(), 0);

    await toggle("event-35");
    await close();
    await click('.task-select[data-task-id="beta"]');
    await open();
    await page.locator(row("beta-created")).getByText("任务已创建", { exact: true }).waitFor();
    await release("event-35");
    assert.deepEqual(await page.locator("[data-activity-event]").evaluateAll(rows => rows.map(row => row.dataset.activityEvent)), ["beta-created"]);
    await close();
    await click('.task-select[data-task-id="alpha"]');
    await open();
    assert.equal(await page.locator('.history-entry[aria-expanded="true"]').count(), 0);
    await toggle("event-35");
    await close();
    await release("event-35");
    assert.equal(await page.locator("[data-task-activity]").count(), 0);
    await open();
    await toggle("event-44");
    await value("event-44", "记录正文 44");
    await close();

    assert.equal(await page.evaluate(() => document.hasFocus()), false);
    assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    assert.deepEqual(run.errors, []);
    console.log("Task history selection passed: summaries, row reuse, inline details, focus, retry and stale responses.");
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
