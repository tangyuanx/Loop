// Real renderer and window geometry, with an isolated synthetic profile.
const assert = require('node:assert/strict');
const test = require('node:test');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const { openFlowOptions } = require('./workbench-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

const version = require('../package.json').version;
const node = (id, title, fields = {}) => ({ id, title, status: 'todo', children: [], ...fields });
const steps = (count, prefix = 'step') => Array.from({ length: count }, (_, index) =>
  node(`${prefix}-${index + 1}`, `定位验收步骤第 ${index + 1} 项`));
const fixture = () => ({
  activeTaskId: 'flow',
  uiPreferences: { lastSeenAppVersion: version },
  tasks: [
    task('flow', { nodes: [
      ...steps(120),
      node('branch', '折叠父节点', { collapsed: true, children: [
        node('nested', '折叠子分支', { collapsed: true, children: [
          ...steps(40, 'nested-step'),
          node('branch-target', '首次展开定位目标', { status: 'review' }),
        ] }),
      ] }),
      node('done', '已完成的筛除项', { status: 'done' }),
    ] }),
    task('other', { order: 2, nodes: steps(60, 'other-step') }),
  ],
});

for (const width of [1280, 1024]) {
  test(`flow locator reveals its target at ${width}×820 and keeps ordinary viewport continuity`, async () => {
    const run = await launchRepository(fixture(), 'flow-locator');
    const { app, page } = run;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const open = page.locator('[data-action="open-flow-locator"]');
    const query = page.locator('#flow-locator-query');
    const scroll = page.locator('.flow-scroll');
    const settle = () => page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const setTop = async top => {
      await scroll.evaluate((el, top) => { el.scrollTop = top; }, top);
      await settle();
    };
    const measure = nodeId => page.evaluate(id => {
      const scroller = document.querySelector('.flow-scroll');
      const title = scroller.querySelector(`.node-title[data-node-id="${id}"]`);
      const target = title?.getBoundingClientRect();
      const bounds = scroller.getBoundingClientRect();
      const pathbar = scroller.querySelector('.flow-pathbar')?.getBoundingClientRect();
      const usableTop = Math.max(bounds.top, pathbar?.bottom ?? bounds.top);
      const usableBottom = Math.min(bounds.bottom, innerHeight);
      return {
        viewport: [innerWidth, innerHeight],
        scrollTop: scroller.scrollTop,
        visibleTop: usableTop,
        visibleBottom: usableBottom,
        targetTop: target?.top ?? null,
        targetBottom: target?.bottom ?? null,
        visible: Boolean(target && target.top >= usableTop - 1 && target.bottom <= usableBottom + 1),
        selected: state.selectedNodeId,
        focused: document.activeElement === title,
      };
    }, nodeId);
    const locate = async (id, value, keyboard = false) => {
      await open.click();
      await query.fill(value);
      const result = page.locator(`.flow-locator .flow-result[data-node-id="${id}"]`);
      assert.equal(await result.count(), 1);
      if (keyboard) {
        await query.press('ArrowDown');
        assert.equal(await result.evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Enter');
      } else {
        await result.click();
      }
      await page.locator('.flow-locator').waitFor({ state: 'detached' });
      await settle();
      return measure(id);
    };
    const assertLocated = (result, id) => {
      assert.equal(result.selected, id);
      assert.equal(result.focused, true);
      assert.equal(result.visible, true, 'the selected title must be inside the usable flow viewport');
    };
    const close = async () => {
      await page.keyboard.press('Escape');
      await settle();
      assert.equal(await page.evaluate(() => state.selectedNodeId), '');
    };
    try {
      const geometry = await resizeRepositoryWindow(app, page, width, 820);
      assert.deepEqual(geometry.viewport, [width, 820]);
      await setTop(1332);
      const before = await measure('step-100');
      assert.equal(before.scrollTop, 1332);
      assert.equal(before.visible, false);
      const after = await locate('step-100', '第 100 项');
      console.log(JSON.stringify({ scenario: 'far-click', before, after }));
      assertLocated(after, 'step-100');
      assert.ok(after.scrollTop > before.scrollTop);

      // A fresh render and a second search for the current result keep the new position.
      await page.evaluate(() => render());
      await settle();
      const beforeRepeat = await measure('step-100');
      assertLocated(beforeRepeat, 'step-100');
      assert.equal(beforeRepeat.scrollTop, after.scrollTop);
      const repeat = await locate('step-100', '第 100 项', true);
      console.log(JSON.stringify({ scenario: 'visible-keyboard', before: beforeRepeat, after: repeat }));
      assertLocated(repeat, 'step-100');
      assert.equal(repeat.scrollTop, after.scrollTop);

      await close();
      assert.equal((await measure('step-100')).scrollTop, after.scrollTop);
      await setTop(1332);
      const openOrdinary = async id => {
        // Dispatch selection without Playwright scrolling to the title first.
        await page.locator(`.node-title[data-node-id="${id}"]`).evaluate(el => el.click());
        await settle();
        const result = await measure(id);
        assert.equal(result.selected, id);
        assert.equal(result.scrollTop, 1332);
        assert.equal(result.visible, false);
        return result;
      };
      const ordinaryOpen = await openOrdinary('step-100');
      const ordinarySwitch = await openOrdinary('step-110');
      await close();
      const ordinaryClose = await measure('step-110');
      assert.equal(ordinaryClose.scrollTop, 1332);
      await page.locator('[data-task-row="other"] .task-select').click();
      await settle();
      await setTop(400);
      await page.locator('[data-task-row="flow"] .task-select').click();
      await settle();
      const taskReturn = await measure('step-100');
      assert.equal(taskReturn.scrollTop, 1332);
      console.log(JSON.stringify({ scenario: 'ordinary-continuity', ordinaryOpen, ordinarySwitch, ordinaryClose, taskReturn }));

      await openFlowOptions(page);
      await page.locator('[data-action="toggle-completed-nodes"]').click();
      await settle();
      await open.click();
      await query.fill('已完成的筛除项');
      assert.equal(await page.locator('.flow-locator .flow-result').count(), 1);
      await query.press('Enter');
      await page.locator('.flow-locator').waitFor({ state: 'detached' });
      assertLocated(await measure('done'), 'done');
      await page.locator('[data-action="exit-flow-reveal"]').click();
      assert.equal(await page.locator('.flow-row[data-node-id="done"]').count(), 0);

      const collapsed = await measure('branch-target');
      assert.equal(collapsed.targetTop, null);
      const expanded = await locate('branch-target', '首次展开定位目标', true);
      console.log(JSON.stringify({ scenario: 'collapsed-filtered-keyboard', before: collapsed, after: expanded }));
      assertLocated(expanded, 'branch-target');
      assert.equal(await page.locator('.flow-row[data-node-id="done"]').count(), 0, 'locating keeps the filter active');
      assert.equal(await page.locator('.flow-branch[data-expanded="true"][data-branch-node="nested"]').count(), 1);

      assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, 'nested').collapsed), true);
      await page.evaluate(() => action({ action: 'toggle-node-collapse', taskId: 'flow', nodeId: 'branch' }));
      await page.locator('.node-title[data-node-id="branch-target"]').waitFor({ state: 'detached' });
      const folded = await measure('branch-target');
      assert.equal(folded.selected, 'branch-target');
      assert.equal(folded.visible, false);
      assert.equal(await page.locator('.flow-branch[data-expanded="false"][data-branch-node="branch"]').count(), 1);
      const reopened = await locate('branch-target', '首次展开定位目标');
      console.log(JSON.stringify({ scenario: 'reopen-selected-branch', before: folded, after: reopened }));
      assertLocated(reopened, 'branch-target');
      assert.equal(await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
      assert.deepEqual(run.errors, []);
    } finally {
      await run.close();
    }
  });
}
