const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { launchRepository, task, resizeRepositoryWindow, captureHiddenPage } = require('./electron-ui-helpers.cjs');
const { assertNoWorkbenchCompletion } = require('./workbench-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

async function settle(page) {
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(a => a.effect.getComputedTiming().endTime < 1000)
      .map(a => a.finished.catch(() => {})));
  });
}

async function checkFocus(page, selector) {
  const field = page.locator(selector);
  for (const mode of ['default', 'hover', 'focus', 'keyboard']) {
    if (mode === 'default') await field.evaluate(el => el.blur());
    if (mode === 'hover') await field.hover();
    if (mode === 'focus') await field.click();
    if (mode === 'keyboard') {
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
    }
    await settle(page);
    const result = await field.evaluate(el => {
      const colors = [];
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        colors.push(style.boxShadow);
        if (style.outlineStyle !== 'none') colors.push(style.outlineColor);
        if (parseFloat(style.borderTopWidth)) colors.push(style.borderTopColor);
      }
      const style = getComputedStyle(el);
      if (el.matches('.lt-float-title')) colors.push(style.backgroundColor);
      const green = colors.join(' ').match(/rgba?\([^)]+\)/g)?.filter(rgb => {
        const [r, g, b, a = 1] = rgb.match(/[\d.]+/g).map(Number);
        return a > 0 && g > r + 10 && g > b + 10;
      });
      const expected = document.createElement('span');
      expected.style.color = document.activeElement === el ? 'var(--workspace-text)' : 'var(--workspace-secondary)';
      el.parentElement.append(expected);
      const expectedColor = getComputedStyle(expected).color;
      expected.remove();
      const title = el.closest('.lt-float-body').querySelector('.lt-float-title');
      return { green, focus: document.activeElement === el, shadow: style.boxShadow,
        outline: style.outlineStyle, keyboard: el.matches(':focus-visible'),
        textOffset: el.getBoundingClientRect().left + parseFloat(style.paddingLeft) - title.getBoundingClientRect().left,
        borderWidth: style.borderWidth, background: style.backgroundColor, fontSize: parseFloat(style.fontSize),
        weight: style.fontWeight, padding: style.padding, radius: style.borderRadius, color: style.color,
        expectedColor, scale: Number(getComputedStyle(el).getPropertyValue('--font-scale')) || 1 };
    });
    assert.deepEqual(result.green || [], [], selector + ' ' + mode);
    assert.doesNotMatch(result.shadow, /0px -1px .*inset/);
    const focused = mode === 'focus' || mode === 'keyboard';
    if (focused) assert.ok(result.focus, selector);
    assert.equal(result.shadow, 'none');
    assert.equal(result.outline, 'none');
    assert.equal(result.borderWidth, '0px');
    assert.equal(result.textOffset, 0);
    if (selector === '.lt-float-title') {
      assert.equal(result.weight, '600');
      if (mode === 'keyboard') {
        assert.ok(result.keyboard);
        assert.notEqual(result.background, 'rgba(0, 0, 0, 0)');
      } else {
        assert.equal(result.background, 'rgba(0, 0, 0, 0)');
      }
      assert.ok(Math.abs(result.fontSize - 16.5 * result.scale) < 0.01);
    } else {
      assert.equal(result.background, 'rgba(0, 0, 0, 0)');
      assert.equal(result.radius, '0px');
      assert.equal(result.padding, '2px 0px');
      assert.equal(result.color, result.expectedColor);
    }
  }
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-light-task-ui-'));
  const groups = [{ id: 'work', title: '工作', order: 1 }, { id: 'other', title: '其他', order: 2 }];
  const light = (id, order, extra = {}) => task(id, { kind: 'light', order, groupId: 'work', ...extra });
  const tasks = [
    task('legacy', { groupId: 'work', description: '原背景', nodes: [{ id: 'node', title: '原节点', children: [] }] }),
    light('a', 2, { description: '独立背景', memo: '独立备注' }), light('b', 3),
    task('linked', { groupId: 'work', order: 4, notes: '已有笔记' }),
    task('empty', { groupId: 'work', order: 5, description: '已有背景' }),
    light('isolated', 6, { groupId: 'other' }),
    ...Array.from({ length: 30 }, (_, i) => light('row' + i, 7 + i)),
  ];
  let run;
  try {
    run = await launchRepository({
      tasks, taskGroups: groups, activeGroupId: 'work',
      uiPreferences: { lastSeenAppVersion: require('../package.json').version },
    }, 'light-task', '', [], { profile });
    let { page } = run;
    const row = id => page.locator('.task-select[data-task-id="' + id + '"]');
    const button = action => page.locator('[data-action="' + action + '"]');
    const sheet = () => page.locator('.lt-float-sheet');
    const memo = () => page.locator('.lt-memo-textarea');
    const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8')).tasks;
    const dimensions = () => page.evaluate(() => ['.navigation', '.task-list-pane', '.workspace', '.ws-task-head']
      .map(selector => document.querySelector(selector)?.getBoundingClientRect().width));
    const geometry = () => page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const w = box('.workspace'), s = box('.lt-float-sheet'), arrow = box('.lt-float-arrow'), row = box('.task-item.selected');
      return { left: s.left - w.left, top: s.top - w.top, right: w.right - s.right, bottom: w.bottom - s.bottom, width: s.width, height: s.height, centerX: s.left + s.width / 2 - w.left - w.width / 2,
        centerY: s.top + s.height / 2 - w.top - w.height / 2, delta: arrow.top + arrow.height / 2 - row.top - row.height / 2,
        arrow: getComputedStyle(document.querySelector('.lt-float-arrow')).opacity,
        blur: getComputedStyle(document.querySelector('.lt-float-scrim')).backdropFilter };
    });
    await resizeRepositoryWindow(run.app, page, 1280, 820);
    await page.locator('.node-title[data-node-id="node"]').waitFor();
    const original = await dimensions();
    await row('a').click();
    await sheet().waitFor();
    await settle(page);
    assert.deepEqual(await dimensions(), original);
    assert.equal(await page.locator('.workspace').getAttribute('data-task-id'), 'legacy');
    assert.equal(await row('a').getAttribute('aria-pressed'), 'true');
    await assertNoWorkbenchCompletion(page, '.lt-float-sheet');
    const axes = await sheet().evaluate(el => ['.lt-float-title', '.lt-memo-textarea']
      .map(selector => {
        const field = el.querySelector(selector);
        const inset = parseFloat(getComputedStyle(field).paddingLeft);
        return field.getBoundingClientRect().left + inset - el.getBoundingClientRect().left;
      }));
    assert.deepEqual(axes, [20, 20]);
    const head = sheet().locator('.lt-float-head');
    assert.equal(await head.locator('.lt-head-props.brief-h .pd').count(), 4);
    const alignment = await head.evaluate(el => {
      const group = el.querySelector('.lt-grp-btn').getBoundingClientRect();
      const center = group.top + group.height / 2;
      return [...el.querySelectorAll('button, svg, .pv, .lt-grp-btn span')].map(node => {
        const rect = node.getBoundingClientRect();
        return { name: node.dataset.slot || node.tagName, height: rect.height, offset: rect.top + rect.height / 2 - center };
      });
    });
    for (const item of alignment) {
      assert.ok(Math.abs(item.offset) < 0.5, JSON.stringify(item));
      if (item.name !== 'svg' && item.name !== 'SPAN') assert.equal(item.height, 24);
    }
    const assertAnchor = async (action, selector) => {
      await settle(page);
      const trigger = await head.locator(`[data-action="${action}"]`).boundingBox();
      const popup = await page.locator(selector).boundingBox();
      const gap = popup.y - trigger.y - trigger.height;
      assert.ok(gap >= 5 && gap <= 9, JSON.stringify({ action, trigger, popup }));
      assert.ok(Math.abs(popup.x - trigger.x) < 1 || Math.abs(popup.x + popup.width - trigger.x - trigger.width) < 1,
        JSON.stringify({ action, trigger, popup }));
    };
    for (const mode of ['schedule', 'priority', 'marks']) {
      const action = 'open-dock-' + mode;
      assert.equal(await button(action).count(), 2);
      await head.locator(`[data-action="${action}"]`).click();
      await assertAnchor(action, '.prop-pop');
      if (mode === 'schedule') {
        await page.locator('.prop-pop [data-p="date"]').first().click();
        await assertAnchor(action, '.prop-pop');
        await page.locator('.prop-pop [data-p="clear-date"]').click();
      }
      await page.keyboard.press('Escape');
      await page.locator('.prop-pop').waitFor({ state: 'hidden' });
    }
    await head.locator('.task-menu-action').click();
    await assertAnchor('open-task-menu', '[data-task-menu]');
    await page.keyboard.press('Escape');
    const first = await geometry();
    assert.equal(first.left, 13);
    assert.equal(first.width, 440);
    assert.ok(first.height >= 380 && first.height <= 580);
    assert.match(first.blur, /blur\(12px\)/);
    assert.equal(first.arrow, '1');
    assert.ok(Math.abs(first.delta) < 2, JSON.stringify(first));
    await page.evaluate(() => { window.firstScrim = document.querySelector('.lt-float-scrim'); });
    await memo().fill('多行备注\n'.repeat(20));
    await settle(page);
    assert.ok((await geometry()).height > first.height);
    assert.ok((await geometry()).height <= 580);
    assert.ok(await memo().evaluate(el => el.scrollHeight > el.clientHeight));
    await row('b').click();
    await page.waitForFunction(() => state.lightFloatId === 'b');
    assert.ok(await page.evaluate(() => window.firstScrim === document.querySelector('.lt-float-scrim')));
    assert.equal(await page.locator('.lt-float-scrim').evaluate(el => el.getAnimations().length), 0);
    await sheet().locator('[data-action="open-dock-priority"]').click();
    await page.locator('.prop-pop [data-p="priority"][data-value="high"]').click();
    await page.waitForFunction(() => lightFloatTask()?.priority === 'high');
    assert.equal(await page.evaluate(() => shellActiveTask().priority), 'medium');
    await sheet().locator('[data-action="toggle-dock-today"]').click();
    await page.waitForFunction(() => lightFloatTask()?.tags.today);
    await sheet().locator('.lt-grp-btn').click();
    await assertAnchor('toggle-task-group-select', '#manage24-move-form');
    await page.locator('[data-manage24-target="other"]').click();
    await page.locator('#manage24-move-form button[type=submit]').click();
    await page.waitForFunction(() => state.activeGroupId === 'other' && lightFloatTask()?.groupId === 'other');
    assert.equal(await row('b').getAttribute('aria-pressed'), 'true');
    await sheet().waitFor();
    await page.keyboard.press('Escape');
    await sheet().waitFor({ state: 'hidden' });
    await page.evaluate(() => { state.activeGroupId = 'group_all'; state.activeTaskId = 'legacy'; render(); });
    await row('b').click();
    await sheet().waitFor();
    await row('b').click();
    await sheet().waitFor({ state: 'hidden' });
    await row('row8').click();
    await sheet().waitFor();
    await settle(page);
    assert.ok(Math.abs((await geometry()).centerY) < 2, JSON.stringify(await geometry()));
    await page.locator('.tasks-scroll').evaluate(el => { el.scrollTop = 110; });
    await settle(page);
    assert.ok(Math.abs((await geometry()).delta) < 2, JSON.stringify(await geometry()));
    await page.locator('.tasks-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await settle(page);
    assert.equal((await geometry()).arrow, '0');
    await page.evaluate(() => shellSetTaskListCollapsed(true));
    await settle(page);
    assert.ok(Math.abs((await geometry()).centerX) < 2);
    assert.ok(Math.abs((await geometry()).centerY) < 2, JSON.stringify(await geometry()));
    await page.evaluate(() => shellSetTaskListCollapsed(false));
    await run.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html'));
      window.setMinimumSize(760, 620);
    });
    await resizeRepositoryWindow(run.app, page, 860, 760);
    await settle(page);
    assert.equal((await geometry()).arrow, '0');
    assert.ok(Math.abs((await geometry()).centerX) < 2);
    await page.evaluate(() => {
      const task = lightFloatTask();
      task.tags = { blocked: true, today: true };
      task.blockedReason = '等待跨团队确认交付时间和最终验收安排';
      task.deadlineAt = '2030-12-31T18:00:00';
      render();
    });
    await settle(page);
    const dock = head.locator('.lt-head-props');
    assert.ok(await dock.evaluate(el => el.scrollWidth > el.clientWidth && el.clientHeight === 24));
    await dock.locator('[data-slot="marks"]').click();
    assert.ok(await dock.evaluate(el => el.scrollLeft > 0));
    await assertAnchor('open-dock-marks', '.prop-pop');
    await page.locator('.prop-pop [data-p="mark"][data-value="later"]').click();
    assert.ok(await dock.evaluate(el => el.scrollLeft > 0));
    await assertAnchor('open-dock-marks', '.prop-pop');
    await page.keyboard.press('Escape');
    await resizeRepositoryWindow(run.app, page, 1280, 820);
    await page.keyboard.press('Escape');
    await sheet().waitFor({ state: 'hidden' });
    await row('a').click();
    await sheet().waitFor();
    await page.locator('.lt-float-scrim').click({ position: { x: 6, y: 6 } });
    await sheet().waitFor({ state: 'hidden' });
    await row('a').click();
    await sheet().waitFor();
    await button('upgrade-light-task').click();
    await sheet().waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => shellActiveTask().nodes.length), 0);
    await page.locator('.flow-toolbar-add').first().click();
    await page.locator('[data-shell-node-draft]').waitFor();
    assert.equal(await page.evaluate(() => shellActiveTask().description), '独立背景');
    await page.locator('[data-shell-node-draft]').fill('保留节点');
    await button('undo-task-kind').click();
    await page.getByText(/事项已有新的编辑/).waitFor();
    assert.equal(await page.evaluate(() => shellActiveTask().kind), 'complex');
    assert.equal(await page.evaluate(() => shellActiveTask().nodes[0].title), '保留节点');
    await button('add-task').first().click();
    const toggle = page.locator('[data-entry16="complex"]');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await page.locator('#create-title').fill('新事项');
    await page.locator('#create-title').press('Enter');
    await memo().waitFor();
    const feedback = page.locator('.workspace-toast .workspace-feedback');
    await feedback.waitFor();
    const position = await feedback.evaluate(el => {
      const toast = el.getBoundingClientRect();
      const workspace = document.querySelector('.workspace').getBoundingClientRect();
      return { bottom: innerHeight - toast.bottom, offset: (toast.left + toast.right - workspace.left - workspace.right) / 2 };
    });
    assert.equal(position.bottom, 18);
    assert.ok(Math.abs(position.offset) < 1, JSON.stringify(position));
    await page.waitForFunction(() => document.activeElement.matches('.lt-memo-textarea'));
    // A later workspace redraw must keep the new editor ready for typing.
    await page.evaluate(() => render());
    assert.equal(await memo().evaluate(el => document.activeElement === el), true);
    const created = await page.evaluate(() => state.lightFloatId);
    const text = '  保留备注\n\n第二行  ';
    await memo().fill(text);
    await memo().evaluate(el => el.setSelectionRange(2, 6, 'backward'));
    await page.evaluate(() => render());
    assert.deepEqual(await memo().evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd, el.selectionDirection]),
      [true, 2, 6, 'backward']);
    await page.locator('.lt-float-title').fill('新标题');
    await page.evaluate(() => flushSave());
    assert.equal((await disk()).find(t => t.id === created).memo, text);
    assert.equal((await disk()).find(t => t.id === created).kind, 'light');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { state.theme = value; render(); }, theme);
      if (process.env.LOOP_LIGHT_TEST_CAPTURES) {
        await settle(page);
        await captureHiddenPage(run.app, path.join(process.env.LOOP_LIGHT_TEST_CAPTURES, theme + '.png'));
      }
      await checkFocus(page, '.lt-float-title');
      await checkFocus(page, '.lt-memo-textarea');
      await button('upgrade-light-task').focus();
      await settle(page);
      assert.equal(await page.locator('.lt-foot-meta span:last-child').evaluate(el => getComputedStyle(el).opacity), '1');
    }
    await button('upgrade-light-task').click();
    await sheet().waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => shellActiveTask().nodes.length), 0);
    assert.equal(await page.locator('[data-brief21-key="' + created + ':description"]').inputValue(), text);
    await button('undo-task-kind').click();
    await memo().waitFor();
    assert.equal(await memo().inputValue(), text);
    assert.equal(await page.evaluate(() => lightFloatTask().description), '');
    await memo().press('Control+Enter');
    await page.waitForFunction(() => document.querySelector('.lt-float-title.is-done'));
    await sheet().getByRole('button', { name: '关闭浮窗' }).click();
    await row('empty').click();
    await page.waitForFunction(() => state.activeTaskId === 'empty');
    await button('open-task-menu').click();
    await button('downgrade-complex-task').click();
    await memo().waitFor();
    assert.equal(await memo().inputValue(), '已有背景');
    await button('undo-task-kind').click();
    await sheet().waitFor({ state: 'hidden' });
    for (const id of ['linked', 'legacy']) {
      await row(id).click();
      await page.waitForFunction(id => state.activeTaskId === id, id);
      await button('open-task-menu').click();
      await button('downgrade-complex-task').click();
      await memo().waitFor();
      assert.equal(await page.evaluate(() => lightFloatTask().kind), 'light');
      await button('upgrade-light-task').click();
      await sheet().waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => shellActiveTask().kind), 'complex');
    }
    await page.evaluate(() => { state.activeGroupId = 'other'; state.activeTaskId = null; render(); });
    await row('isolated').click();
    await sheet().waitFor();
    assert.equal(await page.locator('.workspace').getAttribute('data-task-id'), '');
    await page.keyboard.press('Escape');
    await sheet().waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.workspace').getAttribute('data-task-id'), '');
    await button('add-task').first().click();
    await toggle.click();
    await page.locator('#create-title').fill('直接创建复杂事项');
    await page.locator('#create-description').fill('复杂背景');
    await page.locator('#create-title').press('Enter');
    await page.waitForFunction(() => shellActiveTask()?.title === '直接创建复杂事项');
    assert.equal(await page.evaluate(() => shellActiveTask().description), '复杂背景');
    assert.equal(await page.evaluate(() => shellActiveTask().kind), 'complex');
    assert.deepEqual(run.errors, []);
    await row('isolated').click();
    await sheet().waitFor();
    await settle(page);
    const drag = async (selector, dx, dy) => {
      const handle = sheet().locator(selector);
      const box = await handle.boundingBox();
      const x = selector === '.lt-float-head' ? box.x + box.width - 76 : box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
      assert.equal(await sheet().evaluate(el => getComputedStyle(el).transitionDuration), '0s');
      await page.mouse.up();
      await settle(page);
      return geometry();
    };
    const beforeMove = await geometry();
    const moved = await drag('.lt-float-head', 40, -30);
    assert.equal(moved.arrow, '0');
    assert.ok(moved.left > beforeMove.left);
    assert.ok(moved.top < beforeMove.top);
    await memo().fill('长备注\n'.repeat(60));
    await page.evaluate(() => render());
    await settle(page);
    assert.equal((await geometry()).left, moved.left);
    const lowerRight = await drag('.lt-float-head', 1000, 1000);
    assert.deepEqual([lowerRight.right, lowerRight.bottom], [16, 16]);
    const clamped = await drag('.lt-float-head', -1000, -1000);
    assert.deepEqual([clamped.left, clamped.top], [16, 16]);
    const east = await drag('[data-lt-resize="e"]', 50, 0);
    assert.equal(east.width, clamped.width + 50);
    assert.equal(east.height, clamped.height);
    const memoHeight = await memo().evaluate(el => el.clientHeight);
    const south = await drag('[data-lt-resize="s"]', 0, -90);
    assert.equal(await memo().evaluate(el => el.clientHeight), memoHeight - 90);
    assert.equal(south.height, east.height - 90);
    assert.equal(south.width, east.width);
    const maximum = await drag('[data-lt-resize="se"]', 1000, 1000);
    assert.deepEqual([maximum.right, maximum.bottom], [16, 16]);
    const minimum = await drag('[data-lt-resize="se"]', -1500, -1500);
    assert.deepEqual([minimum.width, minimum.height], [360, 320]);
    const resized = await drag('[data-lt-resize="se"]', 120, 160);
    assert.deepEqual([resized.width, resized.height], [480, 480]);
    assert.ok(await memo().evaluate(el => el.scrollHeight > el.clientHeight));
    await page.keyboard.press('Escape');
    await sheet().waitFor({ state: 'hidden' });
    await row('isolated').click();
    await sheet().waitFor();
    await settle(page);
    const reopened = await geometry();
    assert.deepEqual([reopened.width, reopened.height], [480, 480]);
    await page.evaluate(() => flushSave());
    await run.close();
    run = await launchRepository(null, 'light-task-restart', '', [], { profile });
    page = run.page;
    await page.evaluate(() => { state.activeGroupId = 'group_all'; state.taskFilter = 'all'; state.activeTaskId = null; render(); });
    await row(created).click();
    await memo().waitFor();
    assert.equal(await memo().inputValue(), text);
    assert.equal(await page.locator('.lt-float-title').inputValue(), '新标题');

    await settle(page);
    assert.deepEqual([(await geometry()).width, (await geometry()).height], [480, 480]);

    await resizeRepositoryWindow(run.app, page, 1024, 720);
    await settle(page);
    const narrow = await geometry();
    assert.ok(narrow.right >= 12 && narrow.bottom >= 12);
    await resizeRepositoryWindow(run.app, page, 1280, 820);
    await settle(page);

    // Task Info Inspector on light task: open via ⋯ menu, update estimate & recurrence inline
    await sheet().locator('[data-action="open-task-menu"]').click();
    await page.locator('[data-task-menu] [data-action="show-task-metadata"]').click();
    const inspector = page.locator('.ti-pop');
    await inspector.waitFor();
    await inspector.locator('[data-ti-field="estimate"][data-ti-val="30"]').click();
    await inspector.locator('[data-ti-field="recurrence"][data-ti-val="weekly"]').click();
    assert.equal(await page.evaluate(() => lightFloatTask()?.estimateMinutes), 30);
    assert.equal(await page.evaluate(() => lightFloatTask()?.recurrence?.frequency), 'weekly');
    await inspector.locator('[data-manage24="properties"]').click();
    await inspector.waitFor({ state: 'hidden' });
    const properties = page.locator('#manage24-property-form');
    await properties.locator('[data-manage24="time"]').click();
    const estimate = properties.locator('#manage24-estimate');
    const saveProperties = properties.locator('[type="submit"]');
    assert.equal(await estimate.inputValue(), '30');
    await estimate.fill('-1');
    await saveProperties.click();
    assert.match(await properties.locator('#manage24-property-error').innerText(), /正整数/);
    assert.equal(await page.evaluate(() => lightFloatTask().estimateMinutes), 30);
    await properties.locator('#manage24-cycle-interval').fill('125');
    await estimate.fill('1445');
    await saveProperties.click();
    await properties.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => [lightFloatTask().estimateMinutes, lightFloatTask().recurrence.interval]), [1445, 125]);
    await sheet().locator('[data-action="open-task-menu"]').click();
    await page.locator('[data-task-menu] [data-action="show-task-metadata"]').click();
    await inspector.locator('[data-manage24="properties"]').click();
    await properties.locator('[data-manage24="time"]').click();
    assert.equal(await estimate.inputValue(), '1445');
    await estimate.fill('');
    await saveProperties.click();
    await properties.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => lightFloatTask().estimateMinutes), 0);

    // Light task Focus Mode + Focus Timer Pill + layered Esc exit
    await sheet().locator('[data-action="open-task-menu"]').click();
    await page.locator('[data-task-menu] [data-action="toggle-task-focus"]').click();
    await page.locator('.app.task-focus').waitFor();
    await page.locator('.tb-focus-exit').waitFor();
    const focusedWidth = await sheet().evaluate(el => Math.round(el.getBoundingClientRect().width));
    assert(focusedWidth > 500, `Expected expanded light-task focus sheet, got ${focusedWidth}`);
    assert.equal(await sheet().locator('.lt-float-arrow').evaluate(el => getComputedStyle(el).opacity), '0');
    await page.locator('[data-action="focus-timer-open"]').click();
    const timerPill = page.locator('#focus-timer-pill');
    await timerPill.waitFor();
    assert.match(await timerPill.locator('.ft-clock').textContent(), /^2[45]:\d\d$/);
    await timerPill.locator('[data-action="focus-timer-mode"]').click();
    assert.equal(await timerPill.locator('.ft-clock').textContent(), '00:00');
    await timerPill.locator('[data-action="focus-timer-close"]').click();
    await timerPill.waitFor({ state: 'hidden' });
    // First Esc exits focus mode while keeping light float open; second Esc closes light float
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !state.taskFocus && Boolean(state.lightFloatId));
    await page.keyboard.press('Escape');
    await sheet().waitFor({ state: 'hidden' });

    // Complex task Focus Mode centers reading column & Inspector works via ⌘I
    await row('legacy').click();
    await page.waitForFunction(() => state.activeTaskId === 'legacy');
    await page.keyboard.press('Meta+Shift+F');
    await page.locator('.app.task-focus').waitFor();
    await page.locator('.tb-focus-exit').waitFor();
    await page.keyboard.press('Meta+I');
    await inspector.waitFor();
    assert.match(await inspector.textContent(), /复杂事项/);
    await page.keyboard.press('Escape');
    await inspector.waitFor({ state: 'hidden' });
    await page.locator('.tb-focus-exit').click();
    await page.waitForFunction(() => !state.taskFocus);

    assert.deepEqual(run.errors, []);
    console.log('Light task hidden Electron checks passed');
  } finally {
    await run?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
