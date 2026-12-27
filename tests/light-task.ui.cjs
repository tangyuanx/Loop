const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { launchRepository, task, resizeRepositoryWindow, captureHiddenPage } = require('./electron-ui-helpers.cjs');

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
    if (mode === 'focus') await field.focus();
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
      const green = colors.join(' ').match(/rgba?\([^)]+\)/g)?.filter(rgb => {
        const [r, g, b, a = 1] = rgb.match(/[\d.]+/g).map(Number);
        return a > 0 && g > r + 10 && g > b + 10;
      });
      const style = getComputedStyle(el);
      return { green, focus: document.activeElement === el, shadow: style.boxShadow,
        background: style.backgroundColor, fontSize: parseFloat(style.fontSize) };
    });
    assert.deepEqual(result.green || [], [], selector + ' ' + mode);
    assert.equal(result.background, 'rgba(0, 0, 0, 0)');
    if (selector === '.lt-float-title') assert.ok(result.fontSize >= 18);
    if (mode === 'keyboard') {
      assert.ok(result.focus, selector);
      assert.notEqual(result.shadow, 'none');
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
      return { left: s.left - w.left, width: s.width, height: s.height, centerX: s.left + s.width / 2 - w.left - w.width / 2,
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
    await page.locator('[data-manage24-target="other"]').click();
    await page.locator('#manage24-move-form button[type=submit]').click();
    await page.waitForFunction(() => state.tasks.find(t => t.id === 'b').groupId === 'other');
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
    await page.locator('[data-shell-node-draft]').waitFor();
    assert.equal(await page.evaluate(() => shellActiveTask().description), '独立背景');
    await page.locator('[data-shell-node-draft]').fill('保留节点');
    await button('undo-task-kind').click();
    await page.getByText(/已有处理流节点或关联资料/).waitFor();
    assert.equal(await page.evaluate(() => shellActiveTask().kind), 'complex');
    assert.equal(await page.evaluate(() => shellActiveTask().nodes[0].title), '保留节点');
    await button('add-task').first().click();
    const toggle = page.locator('.cr-upgrade-toggle');
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await page.locator('#create-title').fill('新事项');
    await page.locator('#create-title').press('Enter');
    await memo().waitFor();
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
    const draft = page.locator('[data-shell-node-draft]');
    await draft.waitFor();
    assert.equal(await draft.evaluate(el => el === document.activeElement), true);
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
      await page.getByText(/已有处理流节点或关联资料/).waitFor();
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
    await page.evaluate(() => flushSave());
    await run.close();
    run = await launchRepository(null, 'light-task-restart', '', [], { profile });
    page = run.page;
    await page.evaluate(() => { state.activeGroupId = 'group_all'; state.taskFilter = 'all'; state.activeTaskId = null; render(); });
    await row(created).click();
    await memo().waitFor();
    assert.equal(await memo().inputValue(), text);
    assert.equal(await page.locator('.lt-float-title').inputValue(), '新标题');

    // Task Info Inspector on light task: open via ⋯ menu, update estimate & recurrence inline
    await sheet().locator('[data-action="open-task-menu"]').click();
    await page.locator('[data-task-menu] [data-action="show-task-metadata"]').click();
    const inspector = page.locator('.ti-pop');
    await inspector.waitFor();
    await inspector.locator('[data-ti-field="estimate"][data-ti-val="30"]').click();
    await inspector.locator('[data-ti-field="recurrence"][data-ti-val="weekly"]').click();
    assert.equal(await page.evaluate(() => lightFloatTask()?.estimateMinutes), 30);
    assert.equal(await page.evaluate(() => lightFloatTask()?.recurrence?.frequency), 'weekly');
    await page.keyboard.press('Escape');
    await inspector.waitFor({ state: 'hidden' });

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
