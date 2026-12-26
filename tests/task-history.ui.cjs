const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

const deadline = new Date(2026, 10, 25, 13, 25).toISOString();
const newDeadline = new Date(2026, 10, 30, 13, 25).toISOString();
const initial = task("history-test", {
  title: "追溯测试", conclusion: "历史结论", hypothesis: "历史进展", deadlineAt: deadline,
  nodes: [{ id: "n", title: "复核测试", status: "todo", note: "记录", children: [] }],
});
const oldRows = Array.from({ length: 42 }, (_, index) => ({
  id: `old-${index}`, taskId: initial.id, targetId: initial.id, targetKind: "task", kind: "changed",
  title: initial.title, at: new Date(2026, 10, index - 35).toISOString(),
  changes: [{ field: "description", before: "", after: String(index) }],
}));

(async () => {
  const h = await launchRepository({
    tasks: [initial], taskActivity: oldRows, uiPreferences: { lastSeenAppVersion: "0.2.116" },
  }, "task-history");
  const { app, page, profile, errors } = h;
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, "task-data.json"), "utf8"));
  const switchPane = pane => page.locator(`button[data-action="switch-task-pane"][data-pane="${pane}"]`).click();
  const event = name => page.locator(".task-activity-event").filter({ hasText: name }).first();
  const diff = field => page.locator(".diff-stack .diff").filter({ has: page.locator(".chunk-title", { hasText: field }) });
  const current = () => page.locator(".task-activity-event.is-current");
  const undo = () => page.getByRole("button", { name: "撤销", exact: true }).click();
  try {
    await resizeRepositoryWindow(app, page, 1024, 740);
    if (await page.locator("#brief21-flow-toggle").getAttribute("aria-expanded") === "false") await page.locator("#brief21-flow-toggle").click();
    const conclusion = page.locator('[data-brief21-key="history-test:conclusion"]');
    await conclusion.fill("当前结论");
    await conclusion.press("ControlOrMeta+Enter");
    await page.evaluate(async next => {
      const task = shellActiveTask();
      task.tags = normalizeTaskTags({ blocked: true });
      task.deadlineAt = next;
      save();
      await flushSave();
      task.hypothesis = "后续进展";
      markNodeStatus(task.id, "n", "review");
      save();
      await flushSave();
    }, newDeadline);

    const learningCard = page.locator("[data-feature-guide-card]");
    await learningCard.waitFor();
    await switchPane("history");
    await page.locator("[data-task-activity-more]").click();
    await page.locator('[data-activity-event="old-0"]').waitFor();
    const recordId = await page.evaluate(async () => (await window.personalTaskTrack.taskHistory.read("history-test")).events.find(event =>
      event.changes?.some(change => change.field === "deadlineAt") && event.changes.some(change => change.field === "tags")).id);
    const record = page.locator(`[data-activity-event="${recordId}"]`);
    await record.click();
    assert.match(await diff("任务标记").locator(".version-after pre").textContent(), /阻塞/);
    await page.getByRole("button", { name: "对比当前版" }).click();
    assert.match(await page.locator(".hist-impact").textContent(), /2 项可以恢复/);
    assert.equal(await diff("任务标记").locator(".version-before pre").textContent(), "阻塞");
    assert.equal(await diff("任务标记").locator(".version-after pre").textContent(), "空");
    await page.evaluate(() => {
      shellActiveTask().tags = normalizeTaskTags({});
      render();
    });
    await diff("任务标记").getByText("与当前一致").waitFor();
    await page.evaluate(() => {
      shellActiveTask().tags = normalizeTaskTags({ blocked: true });
      render();
    });
    await diff("任务标记").getByRole("button", { name: "仅恢复此项" }).waitFor();

    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      assert.equal(await current().locator(".cur-badge").evaluate(el => getComputedStyle(el).whiteSpace), "nowrap");
      assert.equal(await diff("任务标记").locator(".diff-h").evaluate(el => getComputedStyle(el).whiteSpace), "nowrap");
      const restore = diff("任务标记").getByRole("button", { name: "仅恢复此项" });
      await restore.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      assert.match(await restore.evaluate(el => getComputedStyle(el).boxShadow), /inset/);
      const output = process.env.LOOP_REVIEW_OUTPUT;
      if (output) await page.screenshot({ path: path.join(output, `history-${theme}.png`) });
    }

    await page.waitForTimeout(1900);
    const fieldRestore = diff("任务标记").getByRole("button", { name: "仅恢复此项" });
    await fieldRestore.click({ trial: true, timeout: 2500 }).catch(async error => {
      const output = process.env.LOOP_REVIEW_OUTPUT;
      if (output) await page.screenshot({ path: path.join(output, "history-restore-blocked.png") });
      throw error;
    });
    assert.equal(await learningCard.isVisible(), false, "the upgrade guide must defer while history recovery is available");
    await fieldRestore.click();
    await current().filter({ hasText: "恢复版本" }).waitFor();
    let saved = await disk();
    assert.equal(saved.tasks[0].tags.blocked, false);
    assert.equal(saved.tasks[0].deadlineAt, newDeadline);
    assert.equal(saved.tasks[0].hypothesis, "后续进展");
    assert.deepEqual(saved.taskActivity.at(-1).changes, [{ field: "tags", before: ["blocked"], after: [] }]);
    await undo();
    await page.waitForFunction(() => shellActiveTask().tags.blocked);
    saved = await disk();
    assert.equal(saved.tasks[0].tags.blocked, true);
    assert.deepEqual(saved.taskActivity.at(-1).changes, [{ field: "tags", before: [], after: ["blocked"] }]);

    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (...args) => {
        const options = args.at(-1);
        if (options.title === "恢复历史版本" && options.buttons[1] === "恢复版本") return Promise.resolve({ response: 1 });
        throw new Error(`Unexpected native confirmation: ${options.title}`);
      };
    });
    await record.click();
    await page.getByText("恢复前自动保留当前快照，可随时撤销").waitFor();
    await page.getByRole("button", { name: "恢复此记录全部变更" }).click();
    await page.waitForFunction(value => shellActiveTask().deadlineAt === value && !shellActiveTask().tags.blocked, deadline);
    saved = await disk();
    const last = saved.taskActivity.at(-1);
    assert.equal(last.kind, "restored-version");
    assert.deepEqual(last.changes.map(change => change.field).sort(), ["deadlineAt", "tags"]);
    assert.equal(saved.tasks[0].hypothesis, "后续进展");
    await undo();
    await page.waitForFunction(value => shellActiveTask().deadlineAt === value && shellActiveTask().tags.blocked, newDeadline);

    await switchPane("flow");
    await learningCard.waitFor();
    await page.evaluate(async () => {
      markNodeStatus("history-test", "n", "done");
      save();
      await flushSave();
    });
    await switchPane("history");
    await page.getByRole("button", { name: "节点", exact: true }).click();
    await event("变更状态 · 节点").click();
    await diff("节点 1 · 状态").getByRole("button", { name: "仅恢复此项" }).click();
    await page.waitForFunction(() => findNode(shellActiveTask().nodes, "n").status === "todo");
    saved = await disk();
    assert.equal(saved.tasks[0].nodes[0].completedAt, "");
    assert.equal(saved.tasks[0].nodes[0].note, "记录");

    await page.reload();
    await switchPane("history");
    await current().filter({ hasText: "恢复版本 · 节点" }).waitFor();
    if (process.env.LOOP_UI_TEST_HIDDEN === "1") assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    assert.deepEqual(errors, []);
    console.log("Task activity UI passed: paging, live comparison, field and whole-record restore, undo, durable audit, light/dark.");
  } finally {
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
