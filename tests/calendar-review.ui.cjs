// Real renderer, storage and IPC, with a fresh isolated workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

const at = (day, time = '10:00') => new Date(`2026-11-${day}T${time}`).toISOString();
const specimen = (id, fields = {}) => task(id, { createdAt: at(20), updatedAt: at(26), ...fields });
const due = at(24, '14:35:20');
const tasks = [
  specimen('pending', { title: '卡住的待确认任务', deadlineAt: due, tags: { blocked: true }, nodes: [
    { id: 'parent', title: '折叠的父节点', status: 'todo', collapsed: true, children: [
      { id: 'review-node', title: '待确认子节点', status: 'review', children: [] },
      { id: 'done-node', title: '已完成子节点', status: 'done', completedAt: at(25), children: [] },
    ] },
  ] }),
  specimen('ready', { title: '可完成任务', deadlineAt: at(26, '13:20'), conclusion: '已有结论' }),
  specimen('unscheduled', { title: '待排期任务' }),
  specimen('closed', { title: '已闭环任务', status: 'done', resolvedAt: at(25), conclusion: '复盘结论' }),
  specimen('old', { title: '周期外已闭环任务', status: 'done', resolvedAt: at(20), conclusion: '旧结论' }),
  specimen('cycle', { title: '每周五循环任务', recurrence: { frequency: 'weekly', time: '12:00', weekdays: [5], anchorDate: '2026-11-20' } }),
];

(async () => {
  const h = await launchRepository({ tasks, uiPreferences: { workNavigationEnabled: true } }, 'calendar-review');
  const { app, page, profile } = h;
  const action = (name, id = '') => page.locator(`[data-action="${name}"]${id ? `[data-task-id="${id}"]` : ''}`);
  const route = async name => {
    if (name === 'review') {
      await page.locator('.navigation [data-value="today"]').click();
      await page.locator('.heading-list-actions [data-action="toggle-review"]').click();
    } else await page.locator(`.navigation [data-action="toggle-${name}"]`).click();
  };
  const day = date => page.locator(`[data-cal-drop="2026-11-${date}"]`);
  const selected = () => page.evaluate(() => state.calendarSelectedDate);
  const deadline = id => page.evaluate(id => state.tasks.find(task => task.id === id).deadlineAt, id);
  const undo = () => action('undo-temporal-change').click();
  const filter = key => page.locator(`[data-action="set-review-open-filter"][data-value="${key}"]`);
  const kpis = () => page.locator('.review-kpi b').allTextContents();
  const popup = page.locator('.rv-range-pop');
  const setRange = async (start, end) => {
    await popup.locator('[name=start]').fill(start);
    await popup.locator('[name=end]').fill(end);
    await popup.getByRole('button', { name: '应用' }).click();
  };
  try {
    await page.evaluate(() => {
      loopSetPreviewClock('2026-11-26T11:00');
      state.calendarSelectedDate = '2026-11-26';
      state.calendarMonth = '2026-11-01';
      state.uiPreferences.workNavigationEnabled = true;
      render();
    });
    await route('calendar');
    const checkHeader = async () => {
      const layout = await page.locator('.calendar-header').evaluate(header => {
        const box = selector => header.querySelector(selector).getBoundingClientRect();
        const next = box('[data-direction="1"]');
        const today = box('[data-action="calendar-today"]');
        const review = box('[data-action="toggle-review"]');
        const agenda = box('[data-action="toggle-calendar-agenda"]');
        return [today.left - next.right, review.left > today.right, agenda.left - review.right];
      });
      assert.deepEqual(layout, [4, true, 4]);
    };
    await checkHeader();
    await day(24).click({ position: { x: 4, y: 7 } });
    assert.equal(await selected(), '2026-11-24');
    assert.ok(await page.locator('.agenda-block').count(), 'work navigation timeline');
    assert.equal(await day(27).locator('[data-cal-task="cycle"]').getAttribute('draggable'), 'false');
    await day(24).locator('[data-cal-task="pending"]').dragTo(day(25), { targetPosition: { x: 5, y: 8 } });
    assert.equal(await selected(), '2026-11-25');
    assert.equal(await deadline('pending'), at(25, '14:35:20'));
    await undo();
    assert.equal(await deadline('pending'), due);

    await page.locator('[data-action="set-calendar-view"][data-value="week"]').click();
    assert.equal(await page.locator('.cal-wcol').count(), 7);
    await checkHeader();
    assert.match(await page.locator('.calendar-header h2').innerText(), /11\/23 – 11\/29/);
    await page.locator('[data-action="shift-calendar-month"][data-direction="1"]').click();
    assert.equal(await selected(), '2026-12-02');
    await page.locator('[data-action="shift-calendar-month"][data-direction="-1"]').click();
    assert.equal(await selected(), '2026-11-25');
    await day(24).locator('.cal-wcard[data-cal-task="pending"]').dragTo(day(27), { targetPosition: { x: 5, y: 8 } });
    assert.equal(await deadline('pending'), at(27, '14:35:20'));
    await undo();
    assert.equal(await deadline('pending'), due);
    const unscheduled = page.locator('.cal-unsched-row[data-cal-task="unscheduled"]');
    await unscheduled.dragTo(day(25), { targetPosition: { x: 5, y: 8 } });
    assert.equal(await deadline('unscheduled'), at(25, '18:00'));
    await undo();
    await unscheduled.getByRole('button', { name: '排到这天' }).press('Enter');
    assert.equal(await selected(), '2026-11-25', 'nested keyboard action stays in calendar');
    assert.equal(await deadline('unscheduled'), at(25, '18:00'));
    await undo();
    await day(24).click({ position: { x: 4, y: 7 } });
    await page.locator('.agenda-item[data-task-id="pending"]').hover();
    await action('calendar-defer-task', 'pending').click();
    assert.equal(await deadline('pending'), at(26, '14:35:20'));
    await undo();
    await page.locator('.agenda-item[data-task-id="pending"]').hover();
    await action('calendar-reschedule-menu', 'pending').click();
    await page.locator('.cal-reschedule').getByRole('button', { name: '清除截止日期' }).click();
    assert.equal(await deadline('pending'), '');
    await undo();
    assert.equal(await deadline('pending'), due);
    await day(24).locator('.cal-wcard').getByRole('button', { name: /^完成任务/ }).click();
    await page.locator('.journey17-ready').getByRole('heading', { name: '完成检查' }).waitFor();
    await page.keyboard.press('Escape');
    await day(26).locator('.cal-wcard').getByRole('button', { name: /^完成任务/ }).click();
    assert.equal(await page.evaluate(() => state.tasks.find(task => task.id === 'ready').status), 'done');
    await page.locator('[data-journey17="undo"]').click();
    await page.waitForFunction(() => state.tasks.find(task => task.id === 'ready').status === 'active');

    const create = day(27).locator('.cal-cell-add');
    await day(27).hover();
    await create.click();
    assert.equal(await page.evaluate(() => state.createDraft.deadline), '2026-11-27');
    await page.locator('[data-entry16="complex"]').click();
    await page.locator('#create-title').fill('从日历新建');
    await page.locator('#create-form [type=submit]').click();
    await page.waitForFunction(() => state.tasks.some(task => task.title === '从日历新建'));
    assert.equal(await page.evaluate(() => localDateKey(state.tasks.find(task => task.title === '从日历新建').deadlineAt)), '2026-11-27');
    assert.equal(await page.evaluate(() => shellRoute()), 'calendar');

    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await resizeRepositoryWindow(app, page, 900, 720);
      const meta = day(24).locator('.cal-wcard-meta');
      assert.equal(await meta.evaluate(el => getComputedStyle(el).flexWrap), 'wrap');
      assert.ok((await meta.locator('span').evaluateAll(elements => elements.map(el => getComputedStyle(el).whiteSpace))).every(value => value === 'nowrap'));
      assert.equal(await page.locator('button button').count(), 0);
      if (process.env.LOOP_REVIEW_OUTPUT) await page.screenshot({ path: path.join(process.env.LOOP_REVIEW_OUTPUT, `calendar-week-${theme}.png`) });
      await route('review');
      await action('open-review-range').click();
      const focus = await popup.locator('[name=start]').evaluate(el => {
        const field = getComputedStyle(el);
        const wrapper = getComputedStyle(el.parentElement);
        return { focused: el === document.activeElement, border: field.borderTopWidth, outline: field.outlineStyle,
          shadow: field.boxShadow, line: wrapper.boxShadow, color: wrapper.getPropertyValue('--focus-line-strong').trim() };
      });
      assert.equal(focus.focused, true);
      assert.equal(focus.border, '0px');
      assert.equal(focus.outline, 'none');
      assert.equal(focus.shadow, 'none');
      assert.notEqual(focus.line, 'none', `${theme}: focus line remains visible (${focus.color})`);
      await setRange('2026-11-26', '2026-11-25');
      await popup.getByRole('alert').waitFor();
      await setRange('2026-11-25', '2026-11-25');
      await popup.waitFor({ state: 'detached' });
      assert.deepEqual(await kpis(), ['1', '1', '1', '1']);
      if (process.env.LOOP_REVIEW_OUTPUT) await page.screenshot({ path: path.join(process.env.LOOP_REVIEW_OUTPUT, `review-${theme}.png`) });
      if (theme === 'light') await route('calendar');
    }

    const rows = () => page.locator('.openloop').evaluateAll(elements => elements.map(el => el.dataset.taskId));
    await filter('blocked').click();
    assert.deepEqual(await rows(), ['pending']);
    await filter('pending').click();
    assert.deepEqual(await rows(), ['pending']);
    await filter('conclusion').click();
    assert.ok((await rows()).includes('unscheduled'));
    await filter('all').click();
    await page.locator('.openloop[data-task-id="pending"]').hover();
    await action('review-toggle-today', 'pending').click();
    assert.equal(await action('review-toggle-today', 'pending').getAttribute('aria-pressed'), 'true');
    await undo();
    await page.locator('.openloop[data-task-id="pending"]').hover();
    await action('review-defer-task', 'pending').click();
    assert.equal(await deadline('pending'), at(26, '14:35:20'));
    await undo();
    await page.locator('.openloop[data-task-id="pending"]').hover();
    await action('review-process-pending', 'pending').click();
    assert.equal(await page.evaluate(() => shellReviewOnly), true);
    await page.locator('.flow-row[data-node-id="review-node"]').waitFor();
    await action('return-global-page').click();
    assert.equal(await page.evaluate(() => shellReviewOnly), false);
    await page.locator('.openloop[data-task-id="unscheduled"]').hover();
    await action('review-edit-conclusion', 'unscheduled').click();
    await page.waitForFunction(() => document.activeElement.dataset.brief21Key === 'unscheduled:conclusion');
    await action('return-global-page').click();
    assert.equal(await page.evaluate(() => shellRoute()), 'review');

    await action('open-review-export').click();
    const summary = page.locator('.review-export');
    const preview = summary.locator('.share-pv');
    for (const [key, title] of [['metrics', '核心指标'], ['closed', '已闭环结论'], ['open', '尚未闭环项']]) {
      const option = summary.locator(`[data-review-export-option="${key}"]`);
      await option.uncheck();
      assert.ok(!(await preview.innerText()).includes(`## ${title}`));
      await option.check();
      assert.ok((await preview.innerText()).includes(`## ${title}`));
    }
    const markdown = await preview.textContent();
    if (process.env.LOOP_UI_TEST_HIDDEN === '1') await page.evaluate(() => {
      navigator.clipboard.writeText = async text => { globalThis.reviewClipboard = text; };
    });
    await summary.getByRole('button', { name: '复制 Markdown' }).click();
    await summary.waitFor({ state: 'detached' });
    const copied = process.env.LOOP_UI_TEST_HIDDEN === '1' ? await page.evaluate(() => globalThis.reviewClipboard)
      : await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.equal(copied, markdown);

    // Replace the destination picker only; the production bridge and file write stay live.
    const filePath = path.join(profile, 'review.md');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async options => {
        globalThis.reviewExportOptions = options;
        return { canceled: false, filePath };
      };
    }, filePath);
    await action('open-review-export').click();
    await summary.getByRole('button', { name: '导出 .md' }).click();
    await summary.waitFor({ state: 'detached' });
    assert.equal(await fs.readFile(filePath, 'utf8'), markdown);
    assert.equal(await app.evaluate(() => globalThis.reviewExportOptions.defaultPath), 'Loop-自定义复盘-2026-11-26.md');
    const heatDate = page.locator('[data-action="review-heat-date"][data-date="2026-11-25"]');
    assert.match(await heatDate.getAttribute('title'), /1 个节点完成/);
    await heatDate.click();
    assert.equal(await selected(), '2026-11-25');
    await day(24).locator('.cal-wcard[data-cal-task="pending"]').click();
    await action('return-global-page').click();
    assert.equal(await selected(), '2026-11-25');
    assert.equal(await page.evaluate(() => flushSave()), true);
    const saved = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.equal(saved.tasks.find(task => task.id === 'pending').deadlineAt, due);
    assert.deepEqual(h.errors, []);
    console.log('PASS: Electron calendar, review, keyboard, undo, light/dark, clipboard and Markdown export.');
  } finally { await h.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
