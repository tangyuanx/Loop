const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { captureHiddenPage, launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");
const { openTaskHistory } = require("./workbench-helpers.cjs");

const initial = task("history-test", {
  title: "复核活动报名信息", conclusion: "历史结论", hypothesis: "历史进展",
  nodes: [{ id: "n", title: "核对名单", status: "todo", note: "记录", children: [] }],
});
const today = new Date();
function at(daysAgo, minute) {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, 9, minute).toISOString();
}
const oldRows = Array.from({ length: 42 }, (_, index) => ({
  id: "old-" + index, taskId: initial.id, targetId: initial.id, targetKind: "task", kind: "changed",
  title: initial.title, at: at(index >= 40 ? 1 : 2, index),
  changes: [{ field: "description", before: "", after: "原始背景 " + index }],
}));

async function checkFocus(page) {
  const result = await page.evaluate(() => {
    const field = document.activeElement;
    const green = [];
    for (let el = field; el && el.id !== "overlay"; el = el.parentElement) {
      const css = getComputedStyle(el);
      const colors = [css.boxShadow, css.outlineStyle !== "none" && css.outlineWidth !== "0px" && css.outlineColor];
      for (const side of ["Top", "Bottom", "Left", "Right"]) {
        if (css["border"+side+"Width"] !== "0px") colors.push(css["border"+side+"Color"]);
      }
      for (const color of colors.filter(Boolean)) {
        for (const rgb of color.matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) {
          const [, r, g, b] = rgb.map(Number);
          if (Number(rgb[4] ?? 1) > 0 && g > r + 12 && g > b + 5) green.push(color);
        }
      }
    }
    return { inside: Boolean(field.closest(".task-history-popover")), green, focus: getComputedStyle(field).boxShadow };
  });
  assert.equal(result.inside, true);
  assert.deepEqual(result.green, []);
  assert.match(result.focus, /inset/);
}

(async () => {
  const h = await launchRepository({ activeTaskId: initial.id, tasks: [initial], taskActivity: oldRows,
    uiPreferences: { lastSeenAppVersion: "0.2.116" } }, "task-history");
  const { app, page, profile, errors } = h;
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, "task-data.json"), "utf8"));
  const trigger = page.locator('.ws-task-head [data-action="open-task-menu"]');
  try {
    await page.evaluate(() => { state.taskPane = "history"; render(); });
    assert.equal(await page.evaluate(() => state.taskPane), "flow");
    assert.equal(await page.locator('.pane-tabs [data-pane]').count(), 1);
    assert.equal(await page.locator('.pane-tabs .pane-tab').innerText(), "处理流");
    const conclusion = page.locator('[data-brief21-key="history-test:conclusion"]');
    if (!await conclusion.isVisible()) await page.locator("#brief21-flow-toggle").click();
    await conclusion.fill("当前结论");
    await conclusion.press("ControlOrMeta+Enter");
    await page.evaluate(async () => {
      const task = shellActiveTask();
      task.tags = normalizeTaskTags({ blocked: true });
      task.deadlineAt = new Date("2030-11-30T13:25:00").toISOString();
      save();
      await flushSave();
      task.hypothesis = "后续进展";
      markNodeStatus(task.id, "n", "done");
      save();
      await flushSave();
    });
    const guide = page.locator("[data-feature-guide-card]");
    await guide.waitFor();
    const saved = await disk();
    const group = saved.taskActivity.find(event => event.changes?.some(change => change.field === "tags"));
    assert.ok(group.changes.some(change => change.field === "deadlineAt"));
    for (const [theme, width] of [["light", 1440], ["dark", 1024]]) {
      await resizeRepositoryWindow(app, page, width, 720);
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      const dialog = await openTaskHistory(page);
      const more = dialog.getByRole("button", { name: "加载更早记录" });
      await more.waitFor();
      assert.equal(await guide.isVisible(), false);
      assert.equal(await page.locator('.task-list-pane').isVisible(), true);
      assert.equal(await page.locator('[data-processing-flow-scroll]').isVisible(), true);
      assert.equal(await page.locator('#overlay > .task-history-popover').count(), 1);
      assert.equal(await dialog.locator('.diff-stack, .segmented, .task-activity-detail').count(), 0);
      const close = dialog.getByRole("button", { name: "关闭", exact: true });
      assert.equal(await close.evaluate(el => el === document.activeElement), true);
      const metrics = await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect(), close = el.querySelector(".icon-button");
        return [rect.width, rect.height, getComputedStyle(el).borderRadius, close.offsetWidth, close.offsetHeight,
          rect.bottom <= innerHeight && rect.right <= innerWidth && rect.top >= 0 && rect.left >= 0];
      });
      assert.deepEqual(metrics, [440, 540, "14px", 24, 24, true]);
      const rows = dialog.locator("[data-activity-event]");
      assert.equal(await rows.count(), 40);
      assert.deepEqual(await dialog.locator("h3").allTextContents(), ["今天", "昨天", await page.evaluate(date => localDateKey(new Date(date)), at(2, 0))]);
      assert.equal(await dialog.locator('[data-activity-event="old-41"] time').textContent(), "09:41");
      assert.equal(await dialog.locator('time').evaluateAll(times => times.every(t => /^\d\d:\d\d$/.test(t.textContent))), true);
      const node = rows.filter({ hasText: "完成 · 节点「核对名单」" });
      assert.match(await node.locator(".history-summary").textContent(), /→ 已完成/);
      await page.keyboard.press("Tab");
      await checkFocus(page);
      await page.keyboard.press("Shift+Tab");
      await checkFocus(page);
      await node.locator("button").press("Enter");
      await node.locator("dd").last().waitFor();
      assert.equal(await node.locator(".history-entry").getAttribute("aria-expanded"), "true");
      await node.locator("button").press("Space");
      assert.equal(await node.locator(".history-values").isVisible(), false);
      const record = dialog.locator('[data-activity-event="' + group.id + '"]');
      await record.locator("button").click();
      await record.getByText("阻塞", { exact: true }).waitFor();
      assert.match(await record.locator(".history-values").innerText(), /2030/);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (process.env.LOOP_REVIEW_OUTPUT && process.env.LOOP_UI_TEST_HIDDEN === "1") {
        await fs.mkdir(process.env.LOOP_REVIEW_OUTPUT, { recursive: true });
        await captureHiddenPage(app, path.join(process.env.LOOP_REVIEW_OUTPUT, "history-" + theme + ".png"));
      }
      await more.press("Enter");
      await dialog.locator('[data-activity-event="old-0"]').waitFor();
      assert.equal(await more.count(), 0);
      assert.equal(await dialog.locator("h3").count(), 4, "the legacy brief summary follows the three dated groups");
      assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true);
      assert.equal(await record.locator(".history-entry").getAttribute("aria-expanded"), "true");
      assert.deepEqual(await rows.evaluateAll(items => items.map(item => item.dataset.activityEvent)
        .filter(id => !id.startsWith("summary-"))), saved.taskActivity.map(e => e.id).reverse());
      if (theme === "light") await page.keyboard.press("Escape");
      else await close.click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.dataset.action === "open-task-menu");
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    }
    assert.deepEqual((await disk()).taskActivity, saved.taskActivity, "reading history is non-mutating");
    await page.reload();
    await openTaskHistory(page);
    await page.getByText("完成 · 节点「核对名单」", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Task history passed: menu, dates, pagination, inline values, focus, light/dark and durable recording.");
  } finally {
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
