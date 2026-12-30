const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

const date = offset => new Date(Date.now() + offset * 86400000).toISOString();
const records = [
  task('ready', { title: 'Apple 可完成', groupId: 'work', priority: 'low', deadlineAt: date(-2), createdAt: date(-4), conclusion: '已验证' }),
  task('review', { title: 'Banana 待确认', groupId: 'work', priority: 'high', deadlineAt: date(2), order: 2,
    createdAt: date(-2), conclusion: '仍需确认', nodes: [{ id: 'pending', title: '确认复核', status: 'review', children: [] }] }),
  task('missing', { title: 'Cherry 无结论', groupId: 'other', priority: 'medium', order: 3, tags: { later: true }, createdAt: date(-1),
    recurrence: { frequency: 'daily' } }),
  task('done', { title: 'Done 已完成', status: 'done', resolvedAt: date(0), order: 4 }),
  task('quick-node', { title: '归入节点', notes: '归入节点\n保留第二行', captureSource: 'today-widget', order: 5 }),
  task('quick-note', { title: '归入笔记', notes: '归入笔记\n保留正文', captureSource: 'today-widget', order: 6 }),
];

(async () => {
  const run = await launchRepository({ taskGroups: [{ id: 'work', title: '原分组', order: 1 }, { id: 'other', title: '另一分组', order: 2 }], tasks: records }, 'tasks-list-bulk-quick');
  const { app, page } = run;
  await resizeRepositoryWindow(app, page, 1280, 820);
  const button = action => page.locator(`[data-action="${action}"]`);
  const bulk = action => page.locator(`[data-bulk-action="${action}"]`);
  const row = id => page.locator(`[data-task-row="${id}"]`);
  const picked = () => page.evaluate(() => [...shellBulk.ids]);
  const read = (id, field) => page.evaluate(([id, field]) => state.tasks.find(item => item.id === id)?.[field], [id, field]);
  const expectedOrder = async expected => {
    assert.deepEqual(await page.locator('#task-results .task-item').evaluateAll(rows =>
      rows.map(row => row.dataset.taskId).filter(id => !id.startsWith('quick-'))), expected);
  };
  const menu = async () => { await button('open-combined-filter').click(); await page.locator('.filter-menu').waitFor(); };
  const choose = async (kind, value) => { await menu(); await page.locator(`.filter-menu [data-action="set-list-${kind}"][data-value="${value}"]`).click(); };
  const startAndPick = async id => {
    // A previous Undo updates the model before its guarded disk write settles.
    await page.waitForFunction(() => !shellBulkSaving);
    await bulk('start').click();
    await row(id).locator('.bulk-check').click();
  };
  const more = async action => { await bulk('more').click(); await bulk(action).click(); };
  const evidence = process.env.LOOP_TASK_PORT_EVIDENCE;
  const shot = async (name, selector) => {
    if (!evidence) return;
    await fs.mkdir(evidence, { recursive: true });
    await page.locator(selector).screenshot({ path: path.join(evidence, `${name}.png`), animations: 'disabled' });
  };
  const field = async (id, theme) => {
    const input = page.locator(id);
    await input.hover();
    await input.focus();
    await input.evaluate(element => Promise.allSettled(element.parentElement.getAnimations().map(animation => animation.finished)));
    const style = await input.evaluate(element => {
      const parent = getComputedStyle(element.parentElement);
      const input = getComputedStyle(element);
      return [parent.backgroundColor, parent.boxShadow, parent.borderTopWidth, input.backgroundColor, input.outlineStyle, input.boxShadow, input.borderTopWidth];
    });
    assert.equal(style[2], '0px');
    assert.equal(style[3], 'rgba(0, 0, 0, 0)');
    assert.equal(style[4], 'none');
    assert.equal(style[5], 'none');
    assert.equal(style[6], '0px');
    assert.match(style[1], /0px 0px 0px 1px inset/);
    assert.match(style[1], /0px 0px 0px 3px/);
    assert.doesNotMatch(style[1], /0px -1px 0px 0px inset/);
    assert.equal(style[0], theme === 'light' ? 'rgb(255, 255, 255)' : 'rgba(255, 255, 255, 0.07)');
  };
  try {
    await expectedOrder(['ready', 'review', 'missing', 'done']);
    await choose('sort', 'priority');
    await expectedOrder(['review', 'missing', 'ready', 'done']);
    await choose('sort', 'title');
    await expectedOrder(['ready', 'review', 'missing', 'done']);
    await choose('sort', 'recent');
    await expectedOrder(['missing', 'review', 'ready', 'done']);
    await choose('sort', 'deadline');
    for (const [value, id] of [['overdue', 'ready'], ['review', 'review'], ['recur', 'missing']]) {
      await choose('state', value);
      await expectedOrder([id]);
      await choose('state', value);
      assert.equal(await page.locator('.scope-filter.fdot.on').count(), 0);
    }
    await choose('state', 'nodue');
    await expectedOrder(['missing', 'done']);
    await choose('priority', 'medium');
    await choose('tag', 'later');
    await choose('sort', 'title');
    await expectedOrder(['missing']);
    assert.deepEqual(await page.locator('.chips .chip > span').allTextContents(), ['优先级 中', '稍后', '无截止日期', '排序：按标题']);
    await page.locator('.chip.sort-chip button').click();
    assert.equal(await page.locator('.chip.sort-chip').count(), 0);
    await page.locator('.chip-clear').click();
    assert.equal(await page.locator('.scope-filter.fdot.on').count(), 0);

    await bulk('start').click();
    assert.equal(await page.locator('.batch-acts button:disabled').count(), 3);
    await row('ready').locator('.task-select').click();
    await row('missing').locator('.bulk-check').click({ modifiers: ['Shift'] });
    assert.deepEqual(await picked(), ['ready', 'review', 'missing']);
    await row('ready').locator('.task-select').click({ modifiers: ['Shift'] });
    assert.deepEqual(await picked(), []);
    await bulk('all').click();
    assert.equal(await bulk('all').innerText(), '取消全选');
    await bulk('all').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.list-foot.batch').count(), 0);

    await startAndPick('review');
    await page.locator('.filter-tab[data-value="active"]').click();
    assert.deepEqual(await page.evaluate(() => [shellBulk.active, shellBulk.anchor, shellBulk.ids.size]), [false, null, 0]);
    await startAndPick('review');
    await page.locator('.navigation [data-action="select-nav-group"][data-group-id="work"]').click();
    assert.equal(await page.locator('.list-foot.batch').count(), 0);
    await startAndPick('review');
    await page.locator('.navigation [data-value="today"]').click();
    assert.equal(await page.locator('.list-foot.batch').count(), 0);
    await page.locator('.navigation [data-value="active"]').click();

    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await choose('sort', 'priority');
      await choose('state', 'review');
      await choose('state', 'review');
      await menu();
      await shot(`filter-menu-${theme}`, '.filter-menu');
      await page.keyboard.press('Escape');
      await shot(`sorting-chip-${theme}`, '.chips');
      await page.locator('.chip.sort-chip button').click();
      await startAndPick('ready');
      await row('missing').locator('.bulk-check').click({ modifiers: ['Shift'] });
      await shot(`batch-dock-${theme}`, '.list-foot.batch');
      assert.equal(Math.round((await bulk('more').boundingBox()).width), 28);
      await bulk('complete').click();
      assert.equal(await page.locator('.bulk-rev-list .ok').innerText(), '处理流与结论检查通过');
      assert.deepEqual(await page.locator('.bulk-rev-list .warn').allTextContents(), [`保留 ${theme === 'light' ? 1 : 3} 个未完成节点的进度`, '未写结论（选填）']);
      assert.equal(Math.round((await page.locator('.bulk-review').boundingBox()).width), 460);
      await shot(`batch-review-${theme}`, '.bulk-review');
      await bulk('confirm-complete').click();
      assert.equal(await read('ready', 'status'), 'done');
      assert.equal(await read('review', 'status'), 'done');
      assert.equal(await read('missing', 'status'), 'done');
      await bulk('undo').click();
      assert.equal(await read('review', 'status'), 'active');
      assert.equal(await read('missing', 'status'), 'active');
      assert.equal(await read('ready', 'status'), 'active');
      await startAndPick('review');
      await bulk('complete').click();
      assert.equal(await bulk('confirm-complete').isDisabled(), false);
      await bulk('inspect').click();
      assert.deepEqual(await page.evaluate(() => [state.activeTaskId, state.taskPane, brief21Open('review'), shellBulk.active]), ['review', 'flow', true, false]);
      const initialDeadline = await read('review', 'deadlineAt');
      await startAndPick('review');
      await more('deadline');
      await field('#bdDate', theme);
      await field('#bdTime', theme);
      const colors = await page.locator('#bulk-date-form footer button').evaluateAll(buttons =>
        buttons.map(button => getComputedStyle(button).backgroundColor));
      assert.deepEqual(colors, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)',
        theme === 'light' ? 'rgb(27, 28, 32)' : 'rgb(231, 231, 234)']);
      await shot(`batch-deadline-${theme}`, '.bulk-form');
      await page.locator('#bdDate').fill('2031-03-09');
      await page.locator('#bdTime').fill('');
      await page.locator('#bulk-date-form [type="submit"]').click();
      assert.equal(await page.evaluate(() => localDateKey(safeDate(shellActiveTask().deadlineAt))), '2031-03-09');
      await bulk('undo').click();
      assert.equal(await read('review', 'deadlineAt'), initialDeadline);
      await startAndPick('review');
      await more('deadline');
      await bulk('clear-deadline').click();
      assert.equal(await read('review', 'deadlineAt'), '');
      await bulk('undo').click();
      assert.equal(await read('review', 'deadlineAt'), initialDeadline);
      await page.locator('.navigation [data-value="today"]').click();
      if (await page.locator('.quick-inbox-button').getAttribute('aria-pressed') === 'false') await button('toggle-quick-inbox').click();
      const quickId = theme === 'light' ? 'quick-node' : 'quick-note';
      await row(quickId).hover();
      await shot(`quick-inbox-${theme}`, '.inbox');
      await row(quickId).locator('.task-select').click();
      await shot(`quick-editor-${theme}`, '.note-ws');
      if (theme === 'light') {
        await field('#quickBody', theme);
        await row(quickId).hover();
        await row(quickId).locator('[data-action="quick-merge"]').click();
      } else {
        await page.locator('#quickBody').fill('归入笔记\n保留正文和实时字数');
        assert.equal(await page.locator('[data-quick-word-count]').innerText(), '14 字');
        await field('#quickBody', theme);
        await page.locator('.note-ws [data-action="quick-merge"]').click();
        await page.locator('[data-qm-mode="note"]').click();
      }
      const search = page.locator('#qmSearch');
      await field('#qmSearch', theme);
      await shot(`quick-merge-${theme}`, '.quick-merge-modal');
      await search.fill('不存在');
      assert.equal(await page.locator('#quick-merge-form [type="submit"]').isDisabled(), true);
      await search.evaluate(input => {
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        input.value = 'Banana';
        input.setSelectionRange(3, 3);
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true }));
      });
      assert.equal(await page.locator('#quick-merge-form [type="submit"]').isDisabled(), true);
      await search.evaluate(input => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
      assert.deepEqual(await search.evaluate(input => [input === document.activeElement, input.selectionStart]), [true, 3]);
      assert.equal(await page.locator('.qm-item.on .qg').innerText(), '原分组');
      await page.locator('#quick-merge-form [type="submit"]').click();
      await button('view-quick-merge').waitFor();
      assert.equal(await read(quickId, 'id'), undefined);
      if (await page.locator('.quick-merge-modal').count()) await search.press('Escape');
      await button('view-quick-merge').click();
      if (theme === 'light') {
        assert.deepEqual(await page.evaluate(() => [state.taskPane, shellActiveTask().nodes.slice(-2).map(node => [node.title, node.parentId]), state.selectedNodeId]),
          ['flow', [['归入节点', null], ['保留第二行', null]], await page.evaluate(() => shellActiveTask().nodes.at(-2).id)]);
      } else {
        assert.equal(await page.evaluate(() => state.taskPane), 'notes');
        assert.ok(await page.evaluate(() => {
          const note = knowledgeActiveDocument();
          return note.creatorTaskId === 'review' && note.notes.includes('保留正文和实时字数') && shellActiveTask().knowledgeNoteIds.includes(note.id);
        }));
      }
    }

    await page.locator('.filter-tab[data-value="all"]').click();
    await startAndPick('done');
    await more('restore');
    assert.equal(await read('done', 'status'), 'active');
    await bulk('undo').click();
    assert.equal(await read('done', 'status'), 'done');
    await startAndPick('ready');
    await bulk('more').click();
    assert.equal(await bulk('restore').count(), 0);
    await bulk('tag').filter({ hasText: '标记为卡住' }).click();
    assert.equal((await read('ready', 'tags')).blocked, true);
    await startAndPick('ready');
    await bulk('more').click();
    await bulk('tag').filter({ hasText: '清除标记' }).click();
    assert.equal((await read('ready', 'tags')).blocked, false);
    await bulk('undo').click();
    assert.equal((await read('ready', 'tags')).blocked, true);
    await startAndPick('ready');
    await more('today-add');
    assert.equal((await read('ready', 'tags')).today, true);
    await startAndPick('ready');
    await more('today-remove');
    assert.equal((await read('ready', 'tags')).today, false);
    await bulk('undo').click();
    assert.equal((await read('ready', 'tags')).today, true);
    await startAndPick('ready');
    await bulk('group').click();
    await page.locator('[data-bulk-action="choose-group"][data-bulk-value="other"]').click();
    assert.equal(await read('ready', 'groupId'), 'other');
    await bulk('undo').click();
    assert.equal(await read('ready', 'groupId'), 'work');
    await startAndPick('ready');
    await more('delete');
    await page.locator('[data-recovery26="commit-delete"]').click();
    await page.waitForFunction(() => !state.tasks.some(task => task.id === 'ready'));
    await page.waitForFunction(() => !shellBulk.active && state.recentlyDeleted.some(entry => entry.objectId === 'ready'));
    const promotedId = await page.evaluate(() => createQuickCapture('升级验收', '保留附加正文').id);
    await page.locator('.navigation [data-value="today"]').click();
    if (!await page.locator('.today-quick-inbox').isVisible()) await button('toggle-quick-inbox').click();
    await row(promotedId).locator('.task-select').click();
    await page.locator('.note-ws [data-action="quick-convert"]').click();
    await page.waitForFunction(id => state.lightFloatId === id && !shellQuickTriageBusy, promotedId);
    assert.deepEqual(await page.evaluate(() => [lightFloatTask().captureSource, lightFloatTask().kind]), ['', 'light']);
    assert.equal(await page.locator('.lt-memo-textarea').inputValue(), '升级验收\n保留附加正文');
    const removedId = await page.evaluate(() => createQuickCapture('删除验收').id);
    await page.locator('.navigation [data-value="today"]').click();
    if (!await page.locator('.today-quick-inbox').isVisible()) await button('toggle-quick-inbox').click();
    await row(removedId).hover();
    await row(removedId).locator('[data-action="quick-delete"]').click();
    await page.locator('[data-recovery26="commit-delete"]').click();
    await page.waitForFunction(id => state.recentlyDeleted.some(entry => entry.objectId === id), removedId);
    assert.equal(await page.evaluate(() => flushSave()), true);
    await page.reload();
    await page.waitForFunction(() => state.tasks.some(task => task.id === 'review' && task.nodes.length === 3));
    assert.equal(await page.evaluate(() => state.knowledgeDocuments.some(note => note.creatorTaskId === 'review' && note.notes.includes('保留正文和实时字数'))), true);
    assert.deepEqual(run.errors, []);
    console.log('PASS: list sorting/filters, batch selection/preflight/deadline/archive, both quick merge modes, IME, neutral focus and restart in real Electron.');
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
