// Real Electron: scopes, search/IME, keyboard, batch undo and list geometry.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

(async () => {
  const run = await launchRepository({ taskGroups: [{ id: 'work', title: '开发工作', order: 1 }, { id: 'other', title: '另一分组', order: 2 }], tasks: [
    task('today', { title: '定位缓存一致性问题', priority: 'high', groupId: 'work', tags: { today: true }, deadlineAt: new Date(Date.now() - 86400000).toISOString(),
      nodes: [{ id: 'first', title: '收集现场日志', status: 'todo', children: [] }, { id: 'second', title: '验证修复', status: 'blocked', children: [] }] }),
    task('later', { title: '整理学习资料', conclusion: '资料已归档', groupId: 'work', order: 2 }),
    task('done', { title: '完成记录', groupId: 'work', status: 'done', resolvedAt: new Date().toISOString(), order: 3 }),
    task('foreign', { title: '其他分组逾期任务', groupId: 'other', deadlineAt: new Date(Date.now() - 86400000).toISOString(), order: 4 }),
    task('long', { title: '这是一个很长的任务标题，用于确认长标题不会撑宽任务列表，也不会改变其他任务的行高'.repeat(4), order: 5 }),
    task('note', { title: '速记内容', captureSource: 'today-widget', order: 6 }), task('blank', { title: '', order: 7 }),
  ] }, 'product');
  const { page, app } = run;
  const ids = () => page.evaluate(() => filteredTasks().map(t => t.id));
  const clear = () => page.locator(".chips .chip button").click();
  const filter = async (field, value) => {
    await page.locator("#task-results").click({ button: "right", position: { x: 4, y: 1 } });
    await page.locator('[data-action="open-advanced-list-filter"]').click();
    await page.locator(`#record-${field}`).selectOption(value, { force: true });
    await page.locator('#combined-filter-form button[type="submit"]').click();
  };
  try {
    assert.equal(await page.locator('.task-list-meta').count(), 0);
    assert.equal(await page.locator('[data-task-row="blank"] .task-item-title').innerText(), '未命名任务');
    await page.locator('[data-task-row="today"] .task-select').click();
    assert.equal(await page.locator('[data-action="focus-next-pending"]').count(), 0);
    await page.locator('.node-title[data-node-id="first"]').click();
    assert.equal(await page.evaluate(() => state.selectedNodeId), 'first');
    await page.locator('.node-title[data-node-id="second"]').click();
    assert.equal(await page.evaluate(() => state.selectedNodeId), 'second');
    await page.locator('.navigation [data-value="today"]').click();
    const filterButton = page.locator('[data-action="open-combined-filter"]');
    const filterBox = await filterButton.boundingBox();
    await filter('priority', 'low');
    assert.equal(await page.locator('.workspace-empty h2').innerText(), '没有匹配的任务');
    assert.deepEqual(await filterButton.boundingBox(), filterBox, 'active filtering leaves the button in place');
    await clear(); assert.equal(await page.evaluate(() => shellRoute()), 'today');
    assert.deepEqual(new Set(await ids()), new Set(['today', 'foreign', 'done']));
    const todayRow = page.locator('[data-task-row="today"]');
    const undoMove = async (group, expectedGroup = 'work') => {
      await page.locator('[data-manage24="undo-move"]').click();
      await page.locator('[data-manage24="undo-move"]').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => state.activeGroupId), group);
      assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'today').groupId), expectedGroup);
      assert.equal(await page.evaluate(async () => (await personalTaskTrack.storage.read()).tasks.find(t => t.id === 'today').groupId), expectedGroup);
    };
    const moveToday = async (target, title) => {
      await todayRow.locator('.task-select').click({ button: 'right' });
      const item = page.locator('.task-context-menu [data-manage24="task-move-menu"]');
      assert.equal(await item.innerText(), '移动到分组…');
      await item.click();
      await page.locator('.task-context-menu').waitFor({ state: 'detached' });
      await page.locator(`[data-manage24="move-to-group"][data-group-id="${target}"]`).click();
      await page.locator('[data-manage24="undo-move"]').waitFor();
      assert.ok((await page.locator('.workspace-feedback-message').innerText()).includes(`已移至「${title}」`));
      assert.equal(await page.locator('.manage24-context-receipt').count(), 0);
      assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'today').groupId), target === 'group_ungrouped' ? '' : target);
      assert.equal(await todayRow.isVisible(), true);
    };
    const todayGroup = await page.evaluate(() => state.activeGroupId);
    await moveToday('other', '另一分组');
    assert.equal(await page.evaluate(() => shellRoute()), 'today');
    assert.equal(await page.evaluate(() => state.activeGroupId), todayGroup);
    assert.match(await page.locator('.workspace-feedback-message').innerText(), /今日安排保留/);
    await undoMove(todayGroup);
    await filter('status', 'active');
    assert.deepEqual(new Set(await ids()), new Set(['today', 'foreign']));
    await filter('status', 'done');
    assert.deepEqual(await ids(), ['done']);
    await filter('priority', 'low'); await clear();
    assert.equal(await page.evaluate(() => state.todayFilter), 'done');
    await page.locator('.navigation [data-action="select-nav-group"][data-group-id="work"]').click();
    await page.locator('.filter-tab[data-value="done"]').click();
    await filter('priority', 'low'); await clear(); assert.deepEqual(await ids(), ['done']);
    await page.locator('.filter-tab[data-value="active"]').click();
    for (const [group, title] of [['other', '另一分组'], ['group_ungrouped', '未分组']]) {
      await page.locator('[data-task-row="later"] .task-select').click();
      await moveToday(group, title);
      assert.deepEqual(await page.evaluate(() => [state.activeGroupId, state.activeTaskId]), [group, 'today']);
      assert.equal(await todayRow.locator('.task-select').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.workspace').getAttribute('data-task-id'), 'today');
      assert.equal(await todayRow.evaluate(row => {
        const box = row.getBoundingClientRect(), list = row.closest('#task-results').getBoundingClientRect();
        return row.classList.contains('selected') && box.top >= list.top && box.bottom <= list.bottom;
      }), true);
      await undoMove('work');
      assert.equal(await todayRow.locator('.task-select').getAttribute('aria-pressed'), 'true');
    }
    await filter('deadline', 'overdue');
    assert.equal(await page.evaluate(() => state.activeGroupId), 'work');
    assert.deepEqual(await ids(), ['today'], 'deadline filter stays inside the selected group');
    await clear(); assert.deepEqual(await ids(), ['today', 'later']);
    await filter('kind', 'quick'); assert.deepEqual(await ids(), []); await clear();
    await page.locator('.navigation [data-value="active"]').click();
    assert.equal(await page.evaluate(() => state.activeGroupId), 'group_all');
    await filter('kind', 'quick'); assert.deepEqual(await ids(), ['note']); await clear();
    const openSearch = () => require('./workbench-helpers.cjs').openListSearch(page);
    const settledSearchBounds = async () => {
      const input = page.locator('#search');
      await input.waitFor();
      await input.evaluate(element => Promise.allSettled(
        element.closest('.list-search').getAnimations().map(animation => animation.finished),
      ));
      return input.boundingBox();
    };
    await openSearch();
    const searchBox = await settledSearchBounds();
    await page.locator('#search').fill('现场日志');
    assert.deepEqual(await settledSearchBounds(), searchBox, 'clear and shortcut share the same slot');
    assert.deepEqual(await ids(), ['today']);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.taskId), 'today');
    await page.locator('#search').fill('找不到的内容');
    assert.match(await page.locator('#task-results').getByRole('status').innerText(), /没有匹配的任务/);
    await page.locator('#search').press('Escape'); assert.equal(await page.evaluate(() => state.query), '');
    await openSearch();
    await page.locator('#search').evaluate(input => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.value = '速记'; input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    });
    assert.equal(await page.evaluate(() => state.query), '');
    await page.locator('#search').evaluate(input => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    assert.deepEqual(await ids(), ['note']); await page.locator('[data-action="clear-search"]').click();
    await page.locator('[data-bulk-action="start"]').click();
    await page.evaluate(() => { render(); render(); shellBindBulk(); shellBindBulk(); });
    await page.locator('.bulk-check[data-bulk-id="later"]').click();
    assert.deepEqual(await page.evaluate(() => [...shellBulk.ids]), ['later'], 'one click selects once after retained renders');
    await page.locator('[data-bulk-action="more"]').click();
    await page.locator('[data-bulk-action="choose-priority"][data-bulk-value="high"]').click();
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'later').priority), 'high');
    await page.locator('[data-bulk-action="undo"]').click();
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'later').priority), 'medium');
    await page.keyboard.press('Escape'); assert.equal(await page.locator('.bulk-row').count(), 0);
    await page.locator('[data-task-row="later"] .task-select').click();
    await page.locator('[data-task-row="later"] .task-select').press('F2');
    await page.locator('#manage24-row-title').fill(''); await page.keyboard.press('Enter');
    assert.equal(await page.locator('#manage24-row-title').getAttribute('aria-invalid'), 'true');
    await page.locator('#manage24-row-title').fill('重命名学习资料'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => state.tasks.find(t => t.id === 'later').title === '重命名学习资料');
    await page.locator('.task-select').first().focus(); await page.keyboard.press('Control+n');
    await page.locator('#create-form').waitFor(); await page.keyboard.press('Escape');
    assert.equal(await page.locator('#create-form').count(), 0);
    await page.keyboard.press('Control+k');
    const commandSearch = page.locator('.command-palette').getByRole('combobox');
    await commandSearch.waitFor();
    assert.equal(await commandSearch.evaluate(input => input === document.activeElement), true);
    await commandSearch.press('Escape');
    // The real properties and move panels preserve the task's existing data.
    await page.locator('[data-task-row="later"] .task-select').click();
    await page.locator('[data-action="open-task-menu"]').click();
    await page.locator('[data-action="show-task-metadata"]').click();
    await page.locator('[data-manage24="properties"]').click();
    await page.locator('[data-manage24-priority="low"]').click();
    await page.locator('[data-manage24="time"]').click();
    await page.locator('#manage24-date').fill('2030-01-15');
    await page.locator('#manage24-time-input').fill('16:30');
    await page.locator('#manage24-cycle').selectOption('daily', { force: true });
    await page.locator('#manage24-property-form button[type="submit"]').click();
    await page.waitForFunction(() => state.tasks.find(t => t.id === 'later').recurrence.frequency === 'daily');
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'later').priority), 'low');
    assert.equal(await page.evaluate(() => localDateKey(new Date(state.tasks.find(t => t.id === 'later').deadlineAt))), '2030-01-15');
    await page.locator('[data-action="open-task-menu"]').click();
    await page.locator('[data-task-menu] [data-manage24="task-move-menu"]').click();
    await page.locator('[data-manage24="move-to-group"][data-group-id="other"]').click();
    await page.waitForFunction(() => state.tasks.find(t => t.id === 'later').groupId === 'other');
    await page.getByRole('menu', { name: '移动到分组', exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => state.activeGroupId), 'group_all');
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'later').recurrence.frequency), 'daily');
    await resizeRepositoryWindow(app, page, 1280, 820);
    const list = page.locator('#task-results');
    await list.locator('[data-task-row="long"]').waitFor();
    await list.locator('[data-task-row="today"]').waitFor();
    await list.evaluate(element => { element.scrollTop = 0; });
    const [source, target] = await list.evaluate(element =>
      ['long', 'today'].map(id => {
        const row = element.querySelector(`[data-task-row="${id}"]`);
        return row?.getBoundingClientRect().toJSON();
      }));
    assert.ok(source?.height && target?.height, 'both drag rows are visible in the rendered task list');
    // The completion button replaces the sequence on hover; the row's inset
    // is the production long-press drag area rather than that action button.
    await page.mouse.move(source.x + 2, source.y + source.height / 2);
    await page.mouse.down(); await page.waitForFunction(() => taskDragState?.active);
    await page.mouse.move(target.x + 12, target.y + 3, { steps: 8 }); await page.mouse.up();
    await page.waitForFunction(() => filteredTasks()[0].id === 'long');
    await page.waitForFunction(() => Date.now() >= suppressTaskClickUntil);
    await page.locator('[data-bulk-action="start"]').click();
    assert.equal(await page.locator('.bulk-check[data-bulk-id="note"]').count(), 0);
    await page.locator('.bulk-check[data-bulk-id="today"]').click();
    await page.locator('.bulk-check[data-bulk-id="later"]').click();
    await page.locator('[data-bulk-action="complete"]').click();
    assert.match(await page.locator('.bulk-review-count').innerText(), /2 项可直接完成.*保留节点进度，结论选填/);
    await page.locator('[data-bulk-action="confirm-complete"]').click();
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'today').status), 'done');
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'later').status), 'done');
    await page.locator('[data-bulk-action="undo"]').click();
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'later').status), 'active');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { state.taskDateFilter = '2030-01-15'; render(); });
    await page.locator('[data-action="clear-list-date-filter"]').click();
    assert.equal(await page.evaluate(() => state.taskDateFilter), '');
    // Calendar/review task detours retain their original page and focus route.
    await page.locator('.navigation [data-action="toggle-calendar"]').click();
    await page.evaluate(() => openTaskFromGlobalList('today'));
    await page.evaluate(() => render());
    await page.locator('[data-action="return-global-page"]').click();
    assert.equal(await page.evaluate(() => shellRoute()), 'calendar');
    await page.locator('[data-action="toggle-review"]').first().click();
    await page.evaluate(() => { openTaskFromGlobalList('today'); render(); });
    await page.locator('[data-action="return-global-page"]').click();
    assert.equal(await page.evaluate(() => shellRoute()), 'review');
    await page.locator('.navigation [data-value="active"]').click();
    for (const theme of ['light', 'dark']) for (const width of [1024, 1280]) {
      await resizeRepositoryWindow(app, page, width, 820);
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const rows = await page.locator('.task-rows > .task-item').evaluateAll(es => es.map(e => ({ height: e.getBoundingClientRect().height, width: e.getBoundingClientRect().width, parent: e.parentElement.getBoundingClientRect().width })));
      assert.ok(rows.length > 0);
      for (const row of rows) {
        assert.ok(row.height >= 34 && row.height <= 42, `row height: ${row.height}`);
        assert.equal(row.width, row.parent);
      }
      const taskButton = page.locator('.task-rows > .task-item:not(.selected) > .task-select').first();
      const hoverColors = () => taskButton.evaluate(async button => {
        const row = button.parentElement;
        await Promise.allSettled(row.getAnimations().map(animation => animation.finished));
        return { row: getComputedStyle(row).backgroundColor, button: getComputedStyle(button).backgroundColor };
      });
      await page.mouse.move(0, 0);
      const idle = await hoverColors();
      await taskButton.hover();
      const hovered = await hoverColors();
      assert.notEqual(hovered.row, idle.row, 'hover highlights the whole task row');
      assert.equal(hovered.button, 'rgba(0, 0, 0, 0)', 'the inner task button has no additional hover fill');
      const rootScroll = await page.evaluate(() => {
        // App content scrolls in its own panes. A status announcer must not
        // move the whole document when Chromium scrolls a control into view.
        scrollTo(0, 1);
        return { x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight,
          top: window.scrollY };
      });
      assert.deepEqual(rootScroll, { x: 0, y: 0, top: 0 });
      const chrome = await page.locator('.topbar').evaluate(bar => {
        const rect = bar.getBoundingClientRect();
        const border = parseFloat(getComputedStyle(bar).borderBottomWidth);
        const overlay = navigator.windowControlsOverlay;
        const caption = document.documentElement.dataset.platform === 'win32' && overlay?.visible
          ? overlay.getTitlebarAreaRect() : null;
        return { height: rect.height, top: rect.top, edge: innerWidth - rect.right, border, lineTop: rect.bottom - border,
          captionBottom: caption ? caption.y + caption.height : 0 };
      });
      assert.ok(Math.abs(chrome.edge) < 0.5, JSON.stringify(chrome));
      assert.equal(chrome.top, 0, JSON.stringify(chrome));
      assert.ok(chrome.border > 0, JSON.stringify(chrome));
      if (chrome.captionBottom) assert.ok(chrome.lineTop >= chrome.captionBottom - 0.5, JSON.stringify(chrome));
      else assert.equal(chrome.height, 48);
      if (process.env.LOOP_TEST_SCREENSHOT_DIR) { await fs.mkdir(process.env.LOOP_TEST_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.LOOP_TEST_SCREENSHOT_DIR, `product-${theme}-${width}.png`) }); }
    }
    // Put the moved task below the fold in the destination group.
    await page.evaluate(() => {
      state.taskListSort = 'manual';
      Object.assign(state.tasks.find(t => t.id === 'today'), { groupId: '', order: 1000 });
      state.tasks.push(...normalizeTasks(Array.from({ length: 40 }, (_, i) => ({
        id: 'scroll-' + i, title: '检查第 ' + i + ' 项', groupId: 'work', order: 100 + i,
      }))));
      render();
    });
    await page.locator('.navigation [data-action="select-nav-group"][data-group-id="group_ungrouped"]').click();
    await moveToday('work', '开发工作');
    assert.equal(await page.evaluate(() => state.activeGroupId), 'work');
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-task-row="today"].selected');
      const list = row?.closest('#task-results');
      return list?.scrollTop > 0 && row.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
    });
    await undoMove('group_ungrouped', '');
    assert.deepEqual(run.errors, []);
    console.log('PASS: real Electron scope/status, quick notes, search/IME/keyboard, batch single binding/mixed completion/undo, rename errors, dates/recurrence, move, long-press reorder, calendar/review return and light/dark geometry.');
  } finally { await run.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
