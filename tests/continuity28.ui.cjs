// Actual Electron renderer checks. Synthetic DOM clicks deliberately do not arm
// native following; this suite never moves the user's system mouse.
const assert = require('node:assert/strict');
const { launchRepository } = require('./electron-ui-helpers.cjs');

(async () => {
  process.env.LOOP_UI_TEST_HIDDEN = '1';
  let run;
  try {
    const now = new Date().toISOString();
    const nodes = Array.from({ length: 80 }, (_, i) => ({ id: `node${i}`, title: `连续性节点 ${i}`, status: 'todo', order: i + 1,
      note: '# 节点记录\n\n' + '保留当前上下文。\n\n'.repeat(60), children: i === 4 ? Array.from({ length: 12 }, (_, j) => ({ id: `child${j}`, title: `子节点 ${j}`, status: 'todo', order: j + 1, children: [] })) : [] }));
    run = await launchRepository({
      taskGroups: [{ id: 'group1', title: '连续性检验', order: 1 }], activeGroupId: 'group1', activeTaskId: 'task1',
      theme: 'light', fontScale: 'normal', markdownMode: 'source', tasks: [{ id: 'task1', title: '操作连续性', groupId: 'group1', status: 'active', priority: 'medium', order: 1,
        description: '同一内容下比较最终几何', hypothesis: '检查真实渲染器', conclusion: '', notes: '# 笔记\n\n' + '保留编辑实例。\n\n'.repeat(100), nodes,
        history: Array.from({ length: 80 }, (_, i) => ['刚刚', `历史记录 ${i}`]), createdAt: now, updatedAt: now }] }, 'continuity28');
    const { app, page, errors } = run;
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await page.waitForFunction(() => window.LoopContinuity28 && document.querySelector('[data-processing-flow-scroll]'));
    const settle = () => page.evaluate(async () => {
      const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await frames();
      await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime !== Infinity).map(a => a.finished.catch(() => {})));
      await frames();
    });
    const choose = async pane => { await page.evaluate(p => p === "notes" ? action({action:"switch-task-pane",pane:p}) : document.querySelector(`.pane-tab[data-pane="${p}"]`).click(), pane); await settle(); };
    const checkHistory = async () => {
      const before = await geometry();
      // Avoid Playwright scrolling the offscreen task header into view.
      await page.locator('.ws-task-head [data-action="open-task-menu"]').evaluate(button => button.click());
      await page.locator('[data-task-menu] [data-action="show-task-history"]').evaluate(button => button.click());
      const dialog = page.getByRole('dialog', { name: '处理历史' });
      await dialog.locator('[data-activity-event="summary-59"]').waitFor();
      assert.equal(await dialog.locator('[data-activity-event^="summary-"]').count(), 60);
      await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await dialog.waitFor({ state: 'detached' });
      await settle();
      assert.deepEqual(await geometry(), before);
    };
    const nodeSelect = async id => {
      await page.locator(`.node-title[data-node-id="${id}"]`).evaluate(el => el.click());
      await settle();
      assert.equal(await page.evaluate(() => state.selectedNodeId), id);
    };
    const escapeNode = async () => {
      await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await settle();
      assert.equal(await page.evaluate(() => state.selectedNodeId), '');
    };
    const geometry = () => page.evaluate(() => Object.fromEntries(['.tabs-bar', '.tab-content', '.workspace'].map(selector => {
      const r = document.querySelector(selector).getBoundingClientRect(); return [selector, { x: r.x, y: r.y, width: r.width, height: r.height }];
    })));
    assert.equal((await page.evaluate(() => window.loopPointerContinuity.status())).available, false, 'native pointer following stays off in background');
    await page.evaluate(() => { document.querySelector('[data-processing-flow-scroll]').scrollTop = 780; });
    const savedFlow = await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop);
    const start = await geometry();
    await choose('notes'); await page.waitForSelector('.cm-content');
    await page.evaluate(() => { window.__continuityEditor = document.querySelector('.cm-content'); document.querySelector('.knowledge-body').scrollTop = 440; });
    const noteTop = await page.locator('.knowledge-body').evaluate(el => el.scrollTop);
    await checkHistory();
    await choose('flow'); assert.equal(await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop), savedFlow);
    assert.deepEqual(await geometry(), start, 'the same final layout must be retained');
    await choose('notes'); assert.equal(await page.evaluate(() => document.querySelector('.cm-content') === window.__continuityEditor), true, 'retains the actual editor instance/DOM');
    assert.equal(await page.locator('.knowledge-body').evaluate(el => el.scrollTop), noteTop);
    await checkHistory();
    await choose('flow'); await checkHistory();
    // Node selection must share the task's flow viewport, even on first open.
    // Opening the record can resize the flow; only actual boundaries may clamp it.
    await page.evaluate(() => { document.querySelector('[data-processing-flow-scroll]').scrollTop = 2200; });
    const beforeNodeOpen = await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop);
    assert.ok(beforeNodeOpen > 0, 'the fixture must actually scroll');
    await nodeSelect('node60');
    const afterNodeOpen = await page.locator('[data-processing-flow-scroll]').evaluate((el, saved) => Math.min(saved, el.scrollHeight - el.clientHeight), beforeNodeOpen);
    assert.equal(await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop), afterNodeOpen, 'first node open preserves the flow position');
    await nodeSelect('node61');
    assert.equal(await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop), afterNodeOpen, 'switching nodes keeps the same flow position');
    await nodeSelect('node60');
    assert.equal(await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop), afterNodeOpen, 'returning to the previous node keeps the flow position');
    await escapeNode();
    assert.equal(await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop), afterNodeOpen, 'closing a record keeps the current flow position');
    await nodeSelect('node4');
    await escapeNode();
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.nodeId), 'node4');
    const identity = await page.evaluate(() => {
      const result = [];
      for (const selector of ['.tabs-bar', '.flow-row', '.brand', '.task-heading-actions', '.nav-bottom']) {
        const el = document.querySelector(selector); if (!el) continue;
        const value = el.dataset.pointerGroup;
        result.push({ selector, unique: !!value && document.querySelectorAll(`[data-pointer-group="${CSS.escape(value)}"]`).length === 1 });
      }
      return result;
    });
    assert.ok(identity.every(item => item.unique), JSON.stringify(identity));
    assert.equal((await page.evaluate(() => window.loopPointerContinuity.status())).last, null, 'synthetic/keyboard operations never move the system pointer');
    assert.deepEqual(errors, []);
    // Stage3 deliberately changes workspace geometry from the historical
    // frozen Demo. Verify the current real layout returns exactly after each
    // pane round trip, retaining the existing editor and viewport assertions.
    const layoutRoundTrips = [];
    for (const pane of ['flow', 'notes']) {
      await choose(pane); const before = await geometry();
      await choose(pane === 'flow' ? 'notes' : 'flow');
      await choose(pane); const after = await geometry();
      assert.deepEqual(after, before, `current ${pane} geometry survives a round trip`);
      layoutRoundTrips.push({ pane, before, after });
    }
    assert.equal(await page.evaluate(() => document.hasFocus()), false);
    assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    console.log(JSON.stringify({ passed: true, scenes: ['flow and notes with history popover', 'long-flow and note scroll', 'legacy history rows', 'actual editor retained', 'detail Escape focus', 'group uniqueness', 'final geometry retained', 'no synthetic pointer arm'], identity, savedFlow, noteTop, layoutRoundTrips }, null, 2));
  } finally { await run?.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
