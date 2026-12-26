// Real Electron regression using an isolated synthetic profile.
const assert = require('node:assert/strict');
const { launchRepository } = require('./electron-ui-helpers.cjs');
const { openFlowOptions } = require('./workbench-helpers.cjs');

(async () => {
  let run;
  try {
      const stamp = new Date().toISOString();
      const node = (id, status, children = [], collapsed = false) => ({ id, title: id, status, note: 'record ' + id, children, collapsed });
      const tasks = [
        { id: 'task', title: '处理流筛选验证', status: 'active', createdAt: stamp, updatedAt: stamp, nodes: [
          node('done-parent', 'done', [node('done-child', 'done'), node('todo-child', 'todo', [node('blocked', 'blocked')])], true),
          node('todo-root', 'todo', [node('done-leaf', 'done')]), node('later', 'later'),
          node('review-root', 'review', [node('review-child', 'review')]),
          ...Array.from({ length: 28 }, (_, i) => node('step-' + i, i % 2 ? 'todo' : 'done')),
        ] },
        { id: 'complete', title: '全部完成', status: 'active', createdAt: stamp, updatedAt: stamp, nodes: [node('only-done', 'done')] },
      ];
    run = await launchRepository({tasks}, 'flow-completed-filter');
    const {app,page,errors}=run;
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(1280,820));
    const row = id => page.locator(`.flow-row[data-node-id="${id}"]`);
    const toggle = page.locator('[data-action="set-flow-mode"][data-value="pending"]');
    const progress = page.locator('.pane-tab[data-pane="flow"] .pane-count');
    await openFlowOptions(page);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await page.keyboard.press('Escape');
    const original = await page.evaluate(() => structuredClone(shellActiveTask().nodes));
    assert.equal(await progress.count(), 0);
    await page.locator('.node-title[data-node-id="todo-root"]').click();
    await openFlowOptions(page);
    await toggle.click();
    await openFlowOptions(page);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await row('done-parent').count(), 0);
    assert.equal(await row('done-leaf').count(), 0);
    assert.equal(await row('todo-root').locator('button.collapse').count(), 0);
    assert.match(await page.locator('.flow-options-trigger').innerText(), /待处理/);
    assert.equal(await row('todo-child').count(), 1, 'unfinished children of collapsed completed parents stay visible');
    assert.equal(await row('blocked').count(), 1);
    assert.equal(await row('later').count(), 1);
    assert.equal(await page.locator('[data-flow-id="todo-child"]').getAttribute('data-flow-depth'), '1');
    assert.equal(await progress.count(), 0);
    assert.deepEqual(await page.evaluate(() => shellActiveTask().nodes), original, 'filtering never changes hierarchy, records or collapse state');
    await page.locator('[data-action="open-flow-locator"]').click();
    await page.locator('#flow-locator-query').fill('done-parent');
    assert.equal(await page.locator('.flow-search [data-node-id="done-parent"]').count(), 1);
    await page.keyboard.press('Escape');

    // Completing a selected node saves its pending record and removes its inspector.
    await page.locator('.flow-row[data-node-id="todo-root"] .node-conclusion-text').dblclick();
    await page.locator('[data-shell-node-conclusion]').fill('完成前自动保存的记录');
    await page.evaluate(() => action({ action: 'set-node-status', nodeId: 'todo-root', status: 'done' }));
    await row('todo-root').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.inspector').count(), 0);
    assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, 'todo-root').conclusion), '完成前自动保存的记录');

    // Refresh, show-all and switch-back retain both data and the global preference.
    await page.evaluate(()=>flushSave()); await page.reload(); await openFlowOptions(page);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await row('done-parent').count(), 0);
    await page.getByRole('dialog', { name: '处理流视图' }).getByRole('button', { name: '全部', exact: true }).click();
    assert.equal(await row('done-parent').count(), 1);
    assert.equal(await row('todo-child').count(), 0, 'show-all restores the original parent collapse');
    assert.equal(await row('todo-root').count(), 1);
    assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, 'todo-root').conclusion), '完成前自动保存的记录');
    await page.locator('[data-processing-flow-scroll]').evaluate(element => { element.scrollTop = 350; });
    await openFlowOptions(page);
    await toggle.click();
    await page.waitForTimeout(100);
    const beforeClick = await page.locator('[data-processing-flow-scroll]').evaluate(element => element.scrollTop);
    await page.evaluate(() => action({ action: 'open-node-detail', taskId: 'task', nodeId: 'step-27' }));
    await page.waitForTimeout(100);
    const viewport = await page.locator('[data-processing-flow-scroll]').evaluate(element => ({ top: element.scrollTop, max: element.scrollHeight - element.clientHeight }));
    assert.equal(viewport.top, Math.min(beforeClick, viewport.max), 'node selection keeps scroll position within the resized viewport');
    await page.evaluate(() => { state.activeTaskId = 'complete'; state.selectedNodeId = ''; render(); });
    assert.equal(await row('only-done').count(), 0);
    assert.equal(await page.locator('.flow-filter-empty').innerText(), '没有待处理节点');
    await page.getByRole('button', { name: '新增节点', exact: true }).click();
    await page.locator('[data-shell-node-draft]').fill('新的未完成节点');
    await page.keyboard.press('ControlOrMeta+Enter');
    assert.equal(await page.locator('.flow-row .node-title').innerText(), '新的未完成节点');
    assert.equal(await page.locator('.flow-filter-empty').count(), 0);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(1024,720));
      await openFlowOptions(page);
      const box = await toggle.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 1024, 'filter is reachable at the supported minimum width: ' + JSON.stringify(box));
      await page.keyboard.press('Escape');
      await page.evaluate(() => { state.activeTaskId = 'task'; state.selectedNodeId = ''; render(); });
      await page.locator('.flow-scroll').evaluate(el => { el.scrollTop = 0; });
      const expandAll = page.getByRole('button', { name: '展开全部', exact: true });
      if (await expandAll.count()) await expandAll.click();
      await page.getByRole('button', { name: '折叠全部', exact: true }).click();
      assert.equal(await row('review-root').locator('.node-collapsed-review').textContent(), '含 1 待确认');
      const geometry = await page.evaluate(() => {
        const bar = document.querySelector('.flow-scroll').getBoundingClientRect();
        const rows = [...document.querySelectorAll('.flow-tree > .flow-item > .flow-row[data-node-id]')];
        return {
          lefts: rows.map(row => row.querySelector('.node-status').getBoundingClientRect().left),
          folded: rows.filter(row => row.querySelector('.is-folded') && row.getBoundingClientRect().top >= bar.top).map(row => {
            const button = row.querySelector('.is-folded'), box = button.getBoundingClientRect(), bounds = row.getBoundingClientRect();
            return box.top >= Math.max(bar.top, bounds.top) && box.bottom <= bounds.bottom &&
              box.left >= bounds.left && box.right <= bounds.right &&
              getComputedStyle(button.querySelector('svg')).transform !== 'none';
          }),
        };
      });
      assert.equal(new Set(geometry.lefts).size, 1);
      assert.ok(geometry.folded.length && geometry.folded.every(Boolean));
      const review = row('review-root');
      const unselected = await review.locator('.flow-node-main').evaluate(el => getComputedStyle(el).boxShadow);
      await review.locator('.node-title').click();
      assert.equal(await review.locator('.flow-node-main').evaluate(el => getComputedStyle(el).boxShadow), unselected);
      await review.locator('.node-title').hover();
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.flow-row.review.selected .node-gutter')).opacity === '0.55');
      const gutter = review.locator('.node-gutter-zone');
      const position = await gutter.evaluate(zone => {
        const bounds = zone.getBoundingClientRect();
        const grip = zone.querySelector('.flow-grip').getBoundingClientRect();
        // At minimum width the list resizer crosses the gutter's center.
        return { x: grip.right - grip.width / 4 - bounds.left, y: grip.top + grip.height / 2 - bounds.top };
      });
      await gutter.hover({ position });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.flow-row.review.selected .node-gutter')).opacity === '0');
      assert.equal(await review.locator('.flow-grip').evaluate(el => getComputedStyle(el).opacity), '1');
      await (await openFlowOptions(page)).getByRole('button', { name: '仅待确认' }).click();
      assert.match(await page.locator('.flow-options-trigger').innerText(), /仅待确认/);
      await (await openFlowOptions(page)).getByRole('button', { name: '全部', exact: true }).click();
      assert.equal(await page.evaluate(() => localStorage.getItem(SHELL_HIDE_COMPLETED_KEY)), '0');
      if (theme === 'light') {
        await (await openFlowOptions(page)).getByRole('button', { name: '待处理' }).click();
        await page.getByRole('button', { name: '展开全部', exact: true }).click();
      }
    }
    assert.deepEqual(errors, []);
    console.log('Completed filter passed: mixed hierarchy, collapsed completed ancestors, status changes, record autosave, counts, locator, scroll continuity, restart, all-done, add node, minimum desktop width light/dark.');
  } finally { await run?.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
