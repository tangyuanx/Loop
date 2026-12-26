// Real Electron with only hidden BrowserWindows, isolated storage and Chromium input.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';
const node = (id, status) => ({ id, title: id, status, children: [] });
const withNodes = id => [{ ...node(id + '-parent', 'done'), collapsed: true, children: [
  node(id + '-todo', 'todo'), node(id + '-review', 'review'),
] }];
const date = '2026-11-24';
const groups = [{ id: 'work', title: '工作', order: 1 }, { id: 'growth', title: '成长', order: 2 }];

(async () => {
  const h = await launchRepository({
    activeTaskId: 'missing',
    taskGroups: groups,
    uiPreferences: { workNavigationEnabled: true },
    tasks: [
      task('missing'),
      task('nodes', { conclusion: '有结论', nodes: withNodes('nodes') }),
      task('both', { nodes: withNodes('both') }),
      task('hold', { nodes: withNodes('hold') }),
      task('next'),
      task('ready', { conclusion: '就绪结论' }),
      task('week', { deadlineAt: new Date(date + 'T17:00').toISOString() }),
      task('agenda', { deadlineAt: new Date(date + 'T18:00').toISOString(), nodes: withNodes('agenda') }),
      task('work', { groupId: 'work', tags: { today: true } }),
      task('growth', { groupId: 'growth', nodes: withNodes('growth') }),
      task('widget-missing', { tags: { today: true } }),
      task('widget-both', { tags: { today: true }, nodes: withNodes('widget-both') }),
      task('widget-nodes', { tags: { today: true }, nodes: withNodes('widget-nodes'), conclusion: '有结论' }),
      task('widget-hold', { tags: { today: true } }),
      task('widget-quick', { captureSource: 'today-widget' }),
      task('widget-quick-nodes', { captureSource: 'today-widget', nodes: withNodes('widget-quick-nodes') }),
      task('failed', { tags: { today: true } }),
    ].map((item, index) => ({ ...item, order: index + 1 })),
  }, 'quick-force');
  const { app, page, profile, errors } = h;
  const output = process.env.LOOP_REVIEW_OUTPUT;
  const shot = async (target, name) => {
    if (!output) return;
    await fs.mkdir(output, { recursive: true });
    await target.screenshot({ path: path.join(output, name + '.png') });
  };
  const ready = page.locator('.journey17-ready');
  const receipt = page.locator('.workspace-feedback');
  const journey = value => page.locator(`[data-journey17="${value}"]`);
  const ring = (id, source = 'list') => page.locator(`[data-complete-source="${source}"][data-task-id="${id}"]`);
  const status = id => page.evaluate(id => state.tasks.find(t => t.id === id).status, id);
  const flow = id => page.evaluate(id => JSON.stringify(state.tasks.find(t => t.id === id).nodes), id);
  const diskTask = async id => JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8')).tasks.find(t => t.id === id);
  const waitStatus = (id, wanted) => page.waitForFunction(({ id, wanted }) => state.tasks.find(t => t.id === id)?.status === wanted, { id, wanted });
  const waitReceipt = async (message, id) => {
    await receipt.getByText(`${message} · ${id}`, { exact: true }).waitFor();
    assert.equal((await diskTask(id)).status, 'done');
  };
  const undo = async id => {
    await journey('undo').click();
    await waitStatus(id, 'active');
    await page.evaluate(() => flushSave());
    assert.equal((await diskTask(id)).status, 'active');
  };
  const pointer = (button, type, extra = {}) => button.evaluate((el, args) => {
    el.dispatchEvent(new PointerEvent(args.type, {
      bubbles: true, pointerType: 'mouse', pointerId: 1, detail: 1, button: 0,
      buttons: args.type === 'pointerup' || args.type === 'click' ? 0 : 1,
      clientX: 100, clientY: 100, ...args.extra,
    }));
  }, { type, extra });

  try {
    await page.evaluate(() => {
      loopSetPreviewClock('2026-11-24T10:00');
      BRIEF21_EXPANDED.set('missing', false);
      render();
    });
    console.log('Hidden Electron:', await app.evaluate(({ app }) => ({
      appPath: app.getAppPath(), profile: app.getPath('userData'), version: app.getVersion(), pid: process.pid,
    })));
    assert.match(await ring('missing').getAttribute('title'), /点击检查完成条件/);
    await ring('missing').click();
    await ready.getByRole('button', { name: '直接完成', exact: true }).waitFor();
    assert.doesNotMatch(await ready.innerText(), /长按|Shift|看演示/);
    await shot(page, 'readiness-light-normal');
    await journey('force').press('Enter');
    await waitReceipt('已完成（未填结论）', 'missing');
    assert.deepEqual(await receipt.locator('.workspace-feedback-actions button').allTextContents(), ['补充结论', '查看回顾', '撤销']);
    const badge = page.locator('.brief-h .brief-missing-conclusion');
    assert.equal(await badge.innerText(), '未填结论 · 补写');
    assert.equal(await badge.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator('.bwarn').count(), 0);
    await journey('conclusion').click();
    await page.waitForFunction(() => document.activeElement?.dataset.brief21Key === 'missing:conclusion');
    await undo('missing');
    console.log('PASS completion check, keyboard release, neutral brief and saved receipt actions');

    const diskNodes = JSON.stringify((await diskTask('nodes')).nodes);
    const before = await flow('nodes');
    await ring('nodes').click();
    assert.match(await ready.innerText(), /还有 2 个未完成节点/);
    await journey('force').click();
    await waitReceipt('已强制完成（含 2 个未完成节点）', 'nodes');
    assert.equal(await flow('nodes'), before);
    assert.equal(JSON.stringify((await diskTask('nodes')).nodes), diskNodes);
    await undo('nodes');
    assert.equal(await flow('nodes'), before);
    await ring('nodes').click({ modifiers: ['Shift'] });
    await waitReceipt('已强制完成（含 2 个未完成节点）', 'nodes');
    await ring('nodes').click();
    await waitStatus('nodes', 'active');
    await ring('nodes').and(page.locator('[aria-pressed="false"]')).waitFor();
    assert.equal(await flow('nodes'), before);

    const openTaskMenu = async id => {
      const row = page.locator(`[data-task-row="${id}"] .task-select`);
      await row.evaluate(el => el.scrollIntoView({ block: 'nearest' }));
      // Drain the list's scroll event before opening its transient context menu.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await row.click({ button: 'right' });
    };
    await openTaskMenu('missing');
    const menu = page.locator('.task-context-menu');
    assert.deepEqual((await menu.getByRole('menuitem').allTextContents()).slice(0, 2), ['完成任务', '直接完成（无结论）']);
    await menu.locator('[data-action="force-task-done"]').press('Enter');
    await waitReceipt('已完成（未填结论）', 'missing');
    await undo('missing');
    await openTaskMenu('both');
    assert.deepEqual((await menu.getByRole('menuitem').allTextContents()).slice(0, 2), ['完成任务', '强制完成']);
    await page.keyboard.press('Escape');

    await page.evaluate(() => { state.activeTaskId = 'both'; render(); });
    await ring('both', process.platform === 'win32' ? 'list' : 'detail').click({ modifiers: ['Shift'] });
    await waitReceipt('已强制完成（未填结论 · 含 2 个未完成节点）', 'both');
    assert.deepEqual(await receipt.locator('.workspace-feedback-actions button').allTextContents(), ['补充结论', '撤销']);
    await undo('both');
    await ring('ready').click();
    await waitReceipt('已完成', 'ready');
    await ring('ready').click();
    await waitStatus('ready', 'active');
    assert.equal(await ready.count(), 0);
    console.log('PASS strict click, right-click shortcuts, Shift completion, node preservation on disk and undo/reopen');

    const hold = ring('hold');
    const progress = hold.locator('.task-completion-progress');
    await pointer(hold, 'pointerdown', { shiftKey: true });
    await page.waitForTimeout(175);
    assert.equal(await progress.count(), 0);
    await pointer(hold, 'pointerup');
    assert.equal(await hold.evaluate(el => {
      el.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, pointerType: 'mouse', pointerId: 1, buttons: 1, clientX: 100, clientY: 100,
      }));
      return new Promise(resolve => setTimeout(() => resolve(Boolean(el.querySelector('.task-completion-progress'))), 75));
    }), false, 'checking inside the 120ms dead zone');
    await progress.waitFor();
    await pointer(hold, 'pointermove', { clientX: 107 });
    await progress.waitFor({ state: 'detached' });
    await page.waitForTimeout(450);
    assert.equal(await status('hold'), 'active');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await pointer(hold, 'pointerdown');
    await progress.waitFor();
    assert.equal(await progress.locator('circle').evaluate(el => getComputedStyle(el).animationName), 'none');
    await pointer(hold, 'pointercancel');
    await progress.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => { state.theme = 'dark'; state.fontScale = 'largest'; render(); });
    await hold.click();
    await ready.waitFor();
    await shot(page, 'readiness-dark-largest');
    await ready.getByRole('button', { name: '取消' }).click();
    await pointer(hold, 'pointerdown');
    assert.equal(await progress.count(), 0);
    await progress.waitFor();
    assert.equal(await progress.locator('circle').evaluate(el => getComputedStyle(el).animationName), 'task-completion-charge');
    await waitReceipt('已强制完成（未填结论 · 含 2 个未完成节点）', 'hold');
    await pointer(hold, 'pointerup');
    // Explicitly replay the native sequence's tail against the re-rendered ring.
    await pointer(hold, 'click');
    assert.equal(await status('hold'), 'done');
    assert.equal(await ready.count(), 0);
    await ring('next').click({ modifiers: ['Shift'] });
    await waitReceipt('已完成（未填结论）', 'next');

    // Exercise a full CDP pointer gesture after moving keyboard focus elsewhere.
    await undo('next');
    const next = ring('next');
    await ring('hold').focus();
    const box = await next.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await waitReceipt('已完成（未填结论）', 'next');
    await page.mouse.up();
    assert.equal(await status('next'), 'done');
    await ring('missing').click({ modifiers: ['Shift'] });
    await waitReceipt('已完成（未填结论）', 'missing');
    console.log('PASS hold delay, movement and cancel, reduced motion, exact trailing click and consecutive Shift click');

    await page.locator('.navigation [data-action="toggle-calendar"]').click();
    await page.evaluate(date => {
      state.calendarSelectedDate = date;
      state.calendarMonth = date.slice(0, 7) + '-01';
      render();
    }, date);
    await page.locator('[data-action="set-calendar-view"][data-value="week"]').click();
    await ring('week', 'calendar-week').click({ modifiers: ['Shift'] });
    await waitReceipt('已完成（未填结论）', 'week');
    await ring('week', 'calendar-week').click();
    await ring('week', 'calendar-week').and(page.locator('[aria-pressed="false"]')).waitFor();
    assert.equal((await diskTask('week')).status, 'active');
    if (!await page.locator('.agenda').isVisible()) await page.locator('[data-action=toggle-calendar-agenda]').click();
    await ring('agenda', 'agenda').click();
    await ready.waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.matches('[data-complete-source="agenda"][data-task-id="agenda"]'));
    if (!await page.locator('.agenda').isVisible()) await page.locator('[data-action=toggle-calendar-agenda]').click();
    await ring('agenda', 'agenda').click();
    await journey('force').click();
    await waitReceipt('已强制完成（未填结论 · 含 2 个未完成节点）', 'agenda');
    console.log('PASS week card and agenda completion with source-specific anchor');

    await page.locator('.navigation [data-action="toggle-calendar"]').click();
    await page.evaluate(() => {
      state.workNavigation = LoopWorkNavigationModel.defaultWorkNavigation(loopNow());
      state.workNavigation.config.growth.sourceGroupId = 'growth';
      state.workNavigation.config.work.autoAdvance = false;
      LoopWork.restorePreferences({ workNavigationEnabled: true });
      LoopWorkNavigationBridge.setRuntime({ activeWorkTaskId: 'work', workQueueIds: ['work'] });
      render();
    });
    await page.locator('.work15-pill').click();
    await page.locator('[data-work15="complete"]').click();
    await ready.getByRole('button', { name: '直接完成', exact: true }).waitFor();
    await journey('force').click();
    await waitReceipt('已完成（未填结论）', 'work');
    assert.equal(await page.evaluate(() => state.workNavigation.runtime.workAdvancePaused), true);
    await page.evaluate(() => {
      loopSetPreviewClock('2026-11-24T17:30');
      render();
    });
    await page.locator('.work15-pill').click();
    await page.locator('[data-work15="complete"]').click({ modifiers: ['Shift'] });
    await waitReceipt('已强制完成（未填结论 · 含 2 个未完成节点）', 'growth');
    console.log('PASS work panel release, auto-advance setting, growth panel Shift');

    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    const deadline = Date.now() + 5000;
    let widget;
    while (!widget && Date.now() < deadline) {
      widget = app.windows().find(candidate => candidate.url().endsWith('/today-widget.html'));
      if (!widget) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(widget, 'the production widget has its own Electron window');
    widget.on('pageerror', error => errors.push(error.message));
    const widgetRing = id => widget.locator(`[data-complete-task="${id}"]`);
    const toast = widget.locator('#toast');
    const hidden = async () => assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    await hidden();
    const mainSelection = await page.evaluate(() => state.activeTaskId);
    for (const [id, message] of [
      ['widget-missing', '已完成（未填结论）'],
      ['widget-both', '已强制完成（未填结论 · 含 2 个未完成节点）'],
      ['widget-nodes', '已强制完成（含 2 个未完成节点）'],
    ]) {
      const contents = await flow(id);
      await widgetRing(id).click({ modifiers: ['Shift'] });
      await toast.getByText(`${message}「${id}」`, { exact: true }).waitFor();
      await hidden();
      assert.equal(await page.evaluate(() => state.activeTaskId), mainSelection, 'no open-main IPC was sent');
      assert.equal(await ready.count(), 0);
      assert.equal((await diskTask(id)).status, 'done');
      assert.equal(await flow(id), contents);
    }
    await shot(widget, 'widget-toast-dark-largest');
    const widgetHold = await widgetRing('widget-hold').boundingBox();
    await widget.mouse.move(widgetHold.x + widgetHold.width / 2, widgetHold.y + widgetHold.height / 2);
    await widget.mouse.down();
    await toast.getByText('已完成（未填结论）「widget-hold」', { exact: true }).waitFor();
    await widget.mouse.up();
    assert.equal((await diskTask('widget-hold')).status, 'done');
    await widgetRing('widget-hold').waitFor({ state: 'detached' });
    await hidden();
    await widget.locator('[data-widget-type="quick"]').click();
    assert.equal(await widgetRing('widget-quick').getAttribute('data-complete-kind'), '');
    await widgetRing('widget-quick').click();
    await toast.getByText('已完成「widget-quick」', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => taskCompletionBlocker(state.tasks.find(t => t.id === 'widget-quick'))), '');
    await widgetRing('widget-quick-nodes').click();
    await ready.waitFor();
    assert.match(await ready.innerText(), /还有 2 个未完成节点/);
    assert.equal(await ready.locator('[data-journey17="conclusion"]').count(), 0);
    assert.equal(await status('widget-quick-nodes'), 'active');
    await ready.getByRole('button', { name: '取消' }).click();
    await widgetRing('widget-quick-nodes').click({ modifiers: ['Shift'] });
    await toast.getByText('已强制完成（含 2 个未完成节点）「widget-quick-nodes」', { exact: true }).waitFor();
    await hidden();
    console.log('PASS real widget IPC, all Shift blocker combinations, native visibility and quick-capture rule');

    await widget.locator('[data-widget-type="quick"]').click();
    await page.evaluate(() => {
      globalThis.originalFlushSave = flushSave;
      flushSave = async () => false;
    });
    await widgetRing('failed').click({ modifiers: ['Shift'] });
    await toast.getByText('任务状态未更新，请稍后重试').waitFor();
    assert.equal(await status('failed'), 'active');
    assert.equal((await diskTask('failed')).status, 'active');
    assert.equal(await journey('undo').count(), 0);
    await hidden();
    await page.evaluate(() => { flushSave = originalFlushSave; });
    await widgetRing('failed').click({ modifiers: ['Shift'] });
    await toast.getByText('已完成（未填结论）「failed」', { exact: true }).waitFor();
    assert.equal((await diskTask('failed')).status, 'done');
    assert.deepEqual(errors, []);
    console.log('PASS failed save rolls back without success feedback, and retry persists');
  } finally {
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
