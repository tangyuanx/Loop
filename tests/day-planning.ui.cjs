const assert = require('node:assert/strict');
const { launchRepository, resizeRepositoryWindow, task, captureHiddenPage } = require('./electron-ui-helpers.cjs');
process.env.LOOP_UI_TEST_HIDDEN = '1';
const today = '2026-11-26';
const data = {
  uiPreferences: { lastSeenAppVersion: require('../package.json').version },
  taskFilter: 'today',
  tasks: [
    task('follow', { tags: { blocked: true }, blockedReason: '等日志', blockedFollowUpAt: today, blockedFollowUpTime: '16:00',
      deadlineAt: today + 'T16:30:00', plannedDate: today,
      nodes: [{ id: 'root', title: '复核', note: '记录', children: [{ id: 'child', title: '步骤', status: 'done' }] }],
      nextActionNodeId: 'root' }),
    ...Array.from({ length: 167 }, (_, i) => task('item-' + i, { order: i + 2, tags: { today: true } })),
  ],
};

(async () => {
  const run = await launchRepository(data, 'day-planning');
  const { page, app } = run;
  try {
    page.on('pageerror', error => console.error(error));
    page.on('console', message => { if (message.type() === 'error') run.errors.push(message.text()); });
    await resizeRepositoryWindow(app, page, 1024, 768);
    const action = name => page.locator(`[data-action="${name}"]`).first();
    const form = page.locator('#work-form');
    const submit = async () => {
      await form.locator('.modal-f [type=submit]').click();
      await form.waitFor({ state: 'detached' });
    };
    const undo = async () => {
      await action('undo-work-action').click();
      await action('undo-work-action').waitFor({ state: 'detached' });
    };
    const clock = day => page.evaluate(day => loopSetPreviewClock(day + 'T11:00'), day);
    const follow = () => page.evaluate(() => state.tasks.find(item => item.id === 'follow'));
    await clock(today);
    await page.locator('[data-setting-button=task-filter][data-value=today]').first().click();
    // Deliberately put a due item behind the other tasks in model order.
    await page.evaluate(day => {
      Object.assign(state.tasks.find(task => task.id === 'item-4'), {
        tags: { blocked: true }, blockedFollowUpAt: day, blockedFollowUpTime: '12:30',
        blockedReason: '等待回执', deadlineAt: '2026-11-27T16:30:00',
      });
      clearFilteredTasksCache();
      render();
    }, today);
    const visible = await page.locator('.today-list-section [data-task-row]').evaluateAll(rows => rows.map(row => row.dataset.taskRow));
    await action('day-focus').click();
    await form.locator('[data-id="item-2"] [data-pick]').click();
    await form.locator('[data-all]').click();
    assert.deepEqual(await form.locator('.day-choice').evaluateAll(rows => rows.map(row => row.dataset.id)),
      ['item-2', ...visible.filter(id => id !== 'item-2')]);
    assert.equal(await form.locator('[data-pick][aria-pressed=true]').count(), 168);
    const first = form.locator('[data-pick]').first();
    await first.press('End');
    await page.keyboard.press('Alt+Home');
    assert.match(await first.innerText(), /item-166/);
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Control+Enter');
    await form.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => dayPlan().focus[1]), 'item-166');
    assert.equal(await page.locator('[data-task-row=follow]').count(), 1);
    await page.locator('[data-task-row="item-4"] .task-select').click();
    await action('day-wrap').click();
    await form.locator('[data-wrap][aria-label="item-4"]').selectOption('tomorrow');
    assert.match(await form.locator('strong').innerText(), /今日剩余 167 项/);
    await submit();
    assert.equal(await page.locator('[data-task-row="item-4"]').count(), 0);
    assert.deepEqual(await page.evaluate(() => {
      const task = state.tasks.find(t => t.id === 'item-4');
      return [dayPlan().focus.length, dayPlan().focus.includes(task.id), state.activeTaskId !== task.id,
        task.plannedDate, task.blockedFollowUpAt, task.blockedFollowUpTime];
    }), [167, false, true, '2026-11-27', '2026-11-27', '12:30']);
    await undo();
    assert.deepEqual(await page.evaluate(() => [dayPlan().focus.length, state.activeTaskId, shellActiveTask().blockedFollowUpAt]),
      [168, 'item-4', today]);
    await page.locator('[data-task-row="follow"] .task-select').click();
    await action('day-fold').click();
    await page.locator('[data-action=day-fold][aria-expanded=false]').waitFor();
    assert.equal(await page.locator('[data-task-row=follow]').count(), 1);
    await clock('2026-11-27');
    assert.equal(await page.evaluate(() => dayPlan().focus.length), 0);
    await clock(today);
    assert.equal(await page.evaluate(() => dayPlan().folded), true);
    await action('day-focus').click();
    await form.locator('[data-none]').click();
    await submit();
    assert.equal(await page.evaluate(() => dayPlan().focus.length), 0);
    await undo();
    assert.equal(await page.evaluate(() => dayPlan().focus.length), 168);
    await page.locator('[data-task-row="follow"] [data-action="day-follow"]').click();
    assert.deepEqual(await form.locator('[data-follow-date]').allTextContents(), ['今天', '明天', '下周一', '清空日期']);
    await form.locator('[data-follow-date=""]').click();
    await form.locator('[data-follow-date="2026-11-26"]').click();
    assert.equal(await form.locator('[name=blockedFollowUpAt]').inputValue(), today);
    await form.locator('[data-follow-date="2026-11-27"]').click();
    await submit();
    assert.equal((await follow()).blockedFollowUpAt, '2026-11-27');
    const deadline = (await follow()).deadlineAt;
    await undo();
    assert.equal((await follow()).blockedFollowUpAt, today);
    await action('day-wrap').click();
    await form.locator('[data-wrap="0"]').selectOption('tomorrow');
    await form.locator('[data-wrap="1"]').selectOption('wait');
    await form.locator('[data-wrap="2"]').selectOption('remove');
    await submit();
    assert.equal((await follow()).deadlineAt, deadline);
    assert.equal(await page.locator('[data-task-row=follow]').count(), 1);
    assert.equal(await page.locator('[data-task-row="item-0"]').count(), 0);
    await undo();
    assert.equal(await page.locator('[data-task-row="item-0"]').count(), 1);
    await page.locator('[data-task-row="follow"] [data-action="day-follow"]').click();
    await form.locator('[value=resume]').click();
    await page.waitForFunction(() => state.selectedNodeId === 'root');
    await page.locator('.flow-row[data-node-id=root] .flow-node-main').hover();
    await page.locator('.flow-row[data-node-id=root] [data-action=open-node-operations]').click();
    await action('save-flow-template').click();
    await form.locator('[name=notes]').check();
    await submit();
    await page.locator('.node-title[data-node-id=root]').click({ button: 'right' });
    await page.locator('.node-context-menu [data-action=use-flow-template]').click();
    assert.equal(await form.locator('[name=mode]').inputValue(), 'insert');
    assert.equal(await form.locator('[name=parent]').inputValue(), 'root');
    await submit();
    assert.equal((await follow()).nodes[0].children.at(-1).parentId, 'root');
    assert.equal((await follow()).nodes[0].children.length, 2);
    await undo();
    assert.equal((await follow()).nodes[0].children.length, 1);
    await action('open-flow-options').click();
    await action('use-flow-template').click();
    await form.locator('[name=mode]').selectOption('insert');
    await form.locator('[name=target]').selectOption('item-0');
    await submit();
    const copy = await page.evaluate(() => state.tasks.find(task => task.id === 'item-0').nodes[0]);
    assert.notEqual(copy.id, 'root');
    assert.equal(copy.note, '记录');
    assert.equal(copy.children[0].status, 'todo');
    await undo();
    assert.equal(await page.evaluate(() => state.tasks.find(task => task.id === 'item-0').nodes.length), 0);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      for (const width of [1024, 1280, 1440]) {
        await resizeRepositoryWindow(app, page, width, width === 1024 ? 768 : 840);
        await action('day-focus').click();
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('.list-heading, .work-dialog, .day-choices, #task-results')].every(el => el.scrollWidth <= el.clientWidth + 1)), true);
        if (process.env.LOOP_REVIEW_OUTPUT) await captureHiddenPage(app, process.env.LOOP_REVIEW_OUTPUT + '/' + theme + width + '.png');
        await page.keyboard.press('Escape');
        await form.waitFor({ state: 'detached' });
      }
    }
    assert.deepEqual(run.errors, []);
    console.log('Day planning hidden Electron checks passed');
  } catch (error) {
    console.error(await page.locator('body').innerText().then(text => text.slice(-375)));
    throw error;
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
