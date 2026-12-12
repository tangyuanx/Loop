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
    const selected = () => page.locator('[data-activity-event][aria-pressed="true"]').getAttribute("data-activity-event");
    const version = text => page.locator(".task-activity-detail pre").getByText(text, { exact: true }).waitFor();
    const switchPane = pane => click(`.pane-tabs [data-action="switch-task-pane"][data-pane="${pane}"]`);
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
    await switchPane("history");
    await version("记录正文 44");
    assert.deepEqual(await app.evaluate(() => globalThis.historyRequests), [[alpha.id, "event-44"]]);
    const pageOne = await page.evaluate(() => window.personalTaskTrack.taskHistory.read("alpha"));
    assert.equal(pageOne.events.length, 40);
    assert.ok(!JSON.stringify(pageOne).includes("记录正文"));
    assert.ok(!JSON.stringify(pageOne).includes("上一版"));

    await page.evaluate(() => {
      globalThis.firstRows = [...document.querySelectorAll("[data-activity-event]")];
      globalThis.firstDays = [...document.querySelectorAll(".task-activity-day")];
    });
    await click("[data-task-activity-more]");
    await page.locator(row("event-0")).waitFor();
    assert.equal(await page.locator("[data-activity-event]").count(), 45);
    assert.equal(await page.evaluate(() =>
      [...firstRows, ...firstDays].every(item => item.isConnected)), true);
    assert.deepEqual(await app.evaluate(() => globalThis.historyRequests), [[alpha.id, "event-44"]]);

    await page.evaluate(() => {
      globalThis.activityMutations = [];
      globalThis.activityListObserver = new MutationObserver(records => {
        activityMutations.push(...records.map(record => [record.type, record.target.dataset.activityEvent]));
      });
      activityListObserver.observe(document.querySelector("[data-task-activity-events]"),
        { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed"] });
      const sidebar = document.querySelector(".task-activity-sidebar");
      sidebar.scrollTop = 60;
      globalThis.listTop = sidebar.scrollTop;
    });
    await click(row("event-40"));
    await page.getByText("正在读取变更…", { exact: true }).waitFor();
    await click(row("event-39"));
    await release("event-39");
    await version("记录正文 39");
    await release("event-40");
    const mutations = await page.evaluate(() => {
      activityListObserver.disconnect();
      return activityMutations;
    });
    assert.deepEqual(mutations, [
      ["attributes", "event-44"], ["attributes", "event-40"], ["attributes", "event-40"], ["attributes", "event-39"],
    ]);
    assert.equal(await selected(), "event-39");
    assert.equal(await page.evaluate(() => document.querySelector(".task-activity-sidebar").scrollTop === listTop), true);
    assert.equal(await page.locator(row("event-39")).evaluate(el => el === document.activeElement), true);
    await version("记录正文 39");

    await click('[data-activity-filter="node"]');
    assert.equal(await selected(), "event-39");
    assert.equal(await page.locator(row("event-39")).evaluate(el => firstRows.includes(el)), true);
    assert.equal(await page.locator("[data-activity-event]").count(), 22);
    await page.locator(row("event-39")).evaluate(el =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })));
    assert.equal(await selected(), "event-37");
    assert.equal(await page.locator(row("event-37")).evaluate(el => el === document.activeElement), true);
    await release("event-37", true);
    await page.getByText("未能读取变更", { exact: true }).waitFor();
    await click("[data-activity-retry]");
    await release("event-37");
    await version("记录正文 37");

    await click(row("event-35"));
    await click('.task-select[data-task-id="beta"]');
    await page.getByText("此事件没有字段变更", { exact: true }).waitFor();
    await release("event-35");
    assert.equal(await selected(), "beta-created");
    assert.equal(await page.locator(".hist-head h3").textContent(), "创建 · 任务「另一任务」");
    await click('.task-select[data-task-id="alpha"]');
    await version("记录正文 44");
    await click(row("event-35"));
    await switchPane("flow");
    await release("event-35");
    assert.equal(await page.locator("[data-task-activity]").count(), 0);
    await switchPane("history");
    await version("记录正文 44");

    assert.equal(await page.evaluate(() => document.hasFocus()), false);
    assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    assert.deepEqual(run.errors, []);
    console.log("Task history selection passed: summaries, row reuse, focus, filtering, keyboard, retry, and stale responses.");
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
