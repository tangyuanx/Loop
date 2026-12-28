// Real production BrowserWindows, isolated synthetic tasks. No browser mock UI.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const evidence = path.resolve(process.env.LOOP_WIDGET_QA_DIR || '.local-review/frontend-remediation/stage-07/ui');
const report = { checks: [], layouts: [], inputs: [], errors: [], limitations: ['physical cross-monitor/DPI', 'human IME and pointer feel'] };
const dueAt = days => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(18, 0, 0, 0);
  return date.toISOString();
};
const background = process.env.LOOP_UI_TEST_HIDDEN === '1';
const settle = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

(async () => {
  await fs.mkdir(evidence, { recursive: true });
  const run = await launchRepository({ tasks: [
    task('overdue', { title: '浮窗逾期任务', deadlineAt: dueAt(-1) }),
    task('due', { title: '今天有截止时间', deadlineAt: dueAt(0) }),
    task('today-a', { title: '核对独立窗口与真实操作', tags: { today: true }, conclusion: '已完成真实验证', todayTaskOrder: 1 }),
    task('today-b', { title: '需要保留的长任务标题与处理内容'.repeat(12), order: 2, tags: { today: true } }),
    task('unpinnable', { title: '移出后保留记录', tags: { today: true } }),
    task('quick-a', { title: '速记中的想法', captureSource: 'today-widget', description: '这里保留补充内容。', todayQuickCaptureOrder: 1 }),
    task('quick-b', { title: '等待整理的另一条速记', captureSource: 'today-widget', todayQuickCaptureOrder: 2 }),
    task('quick-c', { title: '删除与恢复保护', captureSource: 'today-widget', todayQuickCaptureOrder: 3 }),
  ], taskGroups: [{ id: 'group-work', title: '项目与知识整理'.repeat(12), order: 1 }] }, 'widget-stage7');
  const { app, page, profile } = run;
  let widget, surface;
  const check = text => { report.checks.push(text); console.log('PASS ' + text); };
  const shot = async (p, name) => { if (!process.env.LOOP_WIDGET_FUNCTIONAL_ONLY) { await settle(p); await p.screenshot({ path: path.join(evidence, name + '.png') }); } };
  const waitForMain = (predicate, arg) => page.waitForFunction(predicate, arg, { polling: 50 });
  const native = async (which, action, value) => {
    if (background && action === 'show') return;
    return app.evaluate(async ({ app, BrowserWindow }, { which, action, value }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(`/app/renderer/${which}.html`));
      if (action === 'bounds') return win.getBounds();
      if (action === 'hide') win.hide();
      if (action === 'show') { app.focus({steal:true}); win.show(); win.focus(); }
      if (action === 'size') win.setSize(...value);
      if (action === 'wait-topmost') {
        for (let attempt = 0; win.isAlwaysOnTop() !== value && attempt < 50; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 30));
        }
        return win.isAlwaysOnTop();
      }
      if (action === 'front') return { topmost: win.isAlwaysOnTop(), visible: win.isVisible(), focused: win.isFocused() };
      return true;
    }, { which, action, value });
  };
  const assertSinglePanel = async () => {
    const windows = await app.evaluate(({ BaseWindow, BrowserWindow }) => {
      const ids = new Set(BrowserWindow.getAllWindows().map(window => window.id));
      return BaseWindow.getAllWindows().filter(window => !ids.has(window.id) && window.isVisible()).map(window => window.getTitle());
    });
    assert.deepEqual(windows, [], 'the panel is the only native surface behind its content');
  };
  const open = async (kind, id = '') => {
    const result = await widget.evaluate(async ({ kind, id }) => {
      const panel = document.querySelector('.today-widget').getBoundingClientRect();
      const button = document.querySelector(id ? `[data-widget12="row-menu"][data-widget-id="${id}"]` : '[data-action="widget-preferences"]');
      const rect = (button || document.querySelector('.wg-bar')).getBoundingClientRect();
      const value = { kind, taskId: id, anchor: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, panel: { x: panel.x, y: panel.y, w: panel.width, h: panel.height } };
      let result;
      for (let i = 0; i < 20; i++) {
        result = await personalTaskTrack.todayWidget.openSurface(value);
        if (result.code !== 'BUSY') break;
        await new Promise(r => setTimeout(r, 50));
      }
      return result;
    }, { kind, id });
    assert.equal(result.success, true, `the native controller accepts opening ${kind}: ${result.code || 'no error code'}`);
    surface = app.windows().find(p => p.url().endsWith('/widget-surface.html')) || await app.waitForEvent('window', { timeout: 10000 });
    surface.setDefaultTimeout(10000);
    if (!surface.__s7Observed) { surface.__s7Observed = true; surface.on('pageerror', e => report.errors.push(e.message)); }
    await surface.locator('#surface-host > :first-child').waitFor();
    if (id) await surface.locator(`[data-widget-id="${id}"]`).first().waitFor();
    await settle(surface);
    return surface;
  };
  const close = async () => { await surface.evaluate(() => personalTaskTrack.widgetSurface.close({ reason: 'escape' })); await settle(widget); };
  const lane = async value => {
    if (await widget.locator('.today-widget').getAttribute('data-widget-lane') !== value) {
      await widget.locator(`[data-widget-type="${value}"]`).click();
      await settle(widget);
    }
  };
  const audit = async (p, selector, label) => {
    const field = p.locator(selector); if (!await field.count()) return;
    for (const state of ['default', 'hover', 'focus']) {
      if (state === 'hover') await field.hover();
      if (state === 'focus') {
        await field.focus();
        if (selector === '#widget-capture') {
          await p.waitForFunction(() => {
            const s = getComputedStyle(document.querySelector('.wg-capture')).boxShadow;
            return /0px 0px 0px 1px inset/.test(s) && /0px 0px 0px 3px/.test(s);
          });
        }
      }
      const styles = await field.evaluate(el => [el, el.parentElement, el.parentElement.parentElement].map(n => { const s = getComputedStyle(n); return { tag: n.tagName, id: n.id, background: s.backgroundColor, border: s.borderColor, borderWidth: s.borderWidth, outline: s.outline, shadow: s.boxShadow }; }));
      for (const s of styles) {
        assert.ok(s.shadow === 'none' || s.shadow.includes('inset') || /rgba?\(\d+, \d+, \d+/.test(s.shadow), JSON.stringify(s));
        for (const v of [s.borderWidth === '0px' ? '' : s.border, s.outline.includes('none') ? '' : s.outline, s.shadow === 'none' ? '' : s.shadow]) {
          for (const c of v.matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) assert.ok(c[4] === '0' || !(+c[2] > +c[1] + 12 && +c[2] > +c[3] + 8), JSON.stringify(s));
        }
      }
      report.inputs.push({ label, state, styles });
    }
  };
  try {
    await app.evaluate(({ BrowserWindow }) => {
      global.__s7WindowCalls = [];
      for (const method of ['show', 'hide', 'focus']) {
        const original = BrowserWindow.prototype[method];
        BrowserWindow.prototype[method] = function (...args) { global.__s7WindowCalls.push({ method, url: this.webContents.getURL(), at: Date.now(), stack: new Error().stack }); return original.apply(this, args); };
      }
    });
    await waitForMain(() => typeof initializeTodayWidgetBridge === 'function');
    // The renderer can be ready before the main window's startup show, which
    // would take focus from the first auxiliary menu and dismiss it.
    if (!background) {
      const mainShown = await app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html'));
        if (!main) return false;
        if (main.isVisible()) return true;
        return new Promise(resolve => {
          const timeout = setTimeout(() => {
            main.removeListener('show', onShow);
            resolve(false);
          }, 10000);
          function onShow() {
            clearTimeout(timeout);
            resolve(true);
          }
          main.once('show', onShow);
        });
      });
      assert.equal(mainShown, true, 'the main window finishes its startup show before widget interactions');
    }
    widget = app.windows().find(p => p.url().endsWith('/today-widget.html')) || await app.waitForEvent('window', { timeout: 10000 });
    widget.setDefaultTimeout(10000); widget.on('pageerror', e => report.errors.push(e.message));
    await widget.locator('.today-widget').waitFor();
    await widget.locator('[data-widget-row="overdue"]').waitFor();
    assert.equal(await widget.evaluate(async () => (await personalTaskTrack.todayWidget.getState()).fadeMode), 'off');
    assert.equal(await widget.locator('.today-widget:is(.fade-soft, .fade-ultra)').count(), 0);
    await assertSinglePanel();
    assert.equal((await widget.locator('.today-widget').boundingBox()).width, 268);
    assert.deepEqual(await widget.locator('[data-widget-row]').evaluateAll(rows => rows.slice(0, 2).map(row => row.dataset.widgetRow)), ['overdue', 'due']);
    assert.equal((await widget.locator('[data-widget-row="overdue"]').boundingBox()).height, 28);
    assert.equal(await widget.locator('[data-widget-row="overdue"] .wg-due').evaluate(el => getComputedStyle(el).color),
      await widget.locator('.today-widget').evaluate(el => getComputedStyle(el).getPropertyValue('--status-danger').trim()).then(hex => {
        const number = Number.parseInt(hex.slice(1), 16);
        return `rgb(${number >> 16}, ${number >> 8 & 255}, ${number & 255})`;
      }));
    assert.equal(await widget.locator('[data-widget-row="due"] .wg-due').innerText(), '18:00');
    assert.equal(await widget.locator('[data-widget-row="today-a"] .wg-due').count(), 0);
    assert.equal(await widget.getByText('已逾期', { exact: true }).count(), 0);
    assert.equal((await widget.locator('.wg-prog').boundingBox()).height, 2);
    await widget.locator('[data-widget-row="overdue"]').hover();
    await widget.locator('[data-widget12="defer"][data-widget-id="overdue"]').click();
    await waitForMain(() => localDateKey(state.tasks.find(t => t.id === 'overdue').deadlineAt) === loopTodayKey());
    await open('row-menu', 'unpinnable');
    await surface.locator('[data-widget12="unpin-today"]').click();
    await widget.locator('[data-widget-row="unpinnable"]').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'unpinnable').tags.today), false);
    const title = widget.locator('[data-widget12="edit"][data-widget-id="today-a"]');
    await title.click();
    await widget.locator('#widget-title-input').waitFor();
    await widget.locator('#widget-title-input').press('Escape');
    await title.dblclick();
    await waitForMain(() => state.activeTaskId === 'today-a');
    assert.equal(await widget.locator('#widget-title-input').count(), 0);
    check('268px panel, 28px rows, overdue ordering and real deferral and removal from Today');
    await app.evaluate(({ BrowserWindow }) => {
      global.__s7Levels = [];
      const original = BrowserWindow.prototype.setAlwaysOnTop;
      BrowserWindow.prototype.setAlwaysOnTop = function (...args) { global.__s7Levels.push({ url: this.webContents.getURL(), args }); return original.apply(this, args); };
    });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await widget.locator('[data-widget-row="today-b"]').hover();
      await widget.locator('[data-widget12="row-menu"][data-widget-id="today-b"]').click();
      surface = app.windows().find(p => p.url().endsWith('/widget-surface.html')) || await app.waitForEvent('window', { timeout: 10000 });
      await surface.locator('.widget13-menu').waitFor();
      const parented = await app.evaluate(({ BrowserWindow }) => {
        const child = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/widget-surface.html'));
        return child.getParentWindow()?.webContents.getURL().endsWith('/today-widget.html');
      });
      assert.equal(parented, true, 'the native menu is owned by the widget');
      // A delayed editing-release and app activation refresh used to put the
      // widget over this visible native menu.
      await widget.evaluate(() => personalTaskTrack.todayWidget.setEditing(false));
      if (!background) {
        const levels = await app.evaluate(() => global.__s7Levels.slice(-2));
        assert.ok(levels[0].url.endsWith('/today-widget.html'));
        assert.ok(levels[1].url.endsWith('/widget-surface.html'));
        if (process.platform === 'darwin') assert.ok(levels[1].args[2] > levels[0].args[2]);
      }
      assert.match(await widget.locator('[data-widget12="row-menu"][data-widget-id="today-b"] path').getAttribute('d'), /^M5 12h/);
      await shot(surface, `native-row-menu-${theme}`);
      await widget.locator('[data-widget-type="quick"]').click();
      assert.equal(await widget.locator('[data-widget-type="quick"]').getAttribute('aria-pressed'), 'true', 'one click both closes the menu and changes lane');
      await widget.waitForFunction(() => document.querySelector('#widget-capture'));
      await open('row-menu', 'quick-a');
      await widget.locator('#widget-capture').click();
      assert.equal(await widget.evaluate(() => document.activeElement.id), 'widget-capture', 'one outside click focuses the chosen field');
      await widget.locator('#widget-capture').fill('单次点击后直接输入');
      assert.equal(await widget.locator('#widget-capture').inputValue(), '单次点击后直接输入');
      await open('row-menu', 'quick-a');
      if (background) await widget.evaluate(() => personalTaskTrack.todayWidget.closeSurface({ reason: "outside" }));
      else {
        await native('index', 'show');
        await waitForMain(async()=>(await personalTaskTrack.windowControls.getState())?.focused===true);
        assert.equal((await native('index', 'front')).focused, true, 'outside dismissal must not pull focus back to the widget');
        assert.equal((await native('widget-surface', 'front')).visible, false);
        // The two close sources can report the same outside gesture. Neither
        // should steal destination focus or suppress the next keyboard command.
        await widget.evaluate(() => personalTaskTrack.todayWidget.closeSurface({ reason: 'outside' }));
        assert.equal((await native('index', 'front')).focused, true);
        await native('today-widget', 'show');
      }
      await lane('task');
    }
    check(background ? 'owned widget menu and outside-click routing survive refresh' : 'owned native menu stays above widget refresh; one outside click operates its destination and duplicate close preserves focus');
    await lane('quick');
    await widget.locator('#widget-capture').fill('尚未提交的草稿\n保留完整补充内容');
    await widget.evaluate(() => { globalThis.__s7Composer = document.querySelector('#widget-capture'); __s7Composer.setSelectionRange(2, 6); });
    await native('index', 'hide');
    await page.evaluate(() => { state.tasks.find(t => t.id === 'quick-b').description = '从主窗刷新'; save(); render(); });
    await settle(widget);
    assert.equal(await widget.evaluate(() => document.querySelector('#widget-capture') === __s7Composer), true);
    assert.equal(await widget.locator('#widget-capture').inputValue(), '尚未提交的草稿\n保留完整补充内容');
    await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ fadeMode: "ultra" }));
    assert.equal(await widget.evaluate(() => document.querySelector('#widget-capture') === __s7Composer), true);
    await page.evaluate(() => personalTaskTrack.todayWidget.hide());
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    assert.equal(await widget.locator('#widget-capture').inputValue(), '尚未提交的草稿\n保留完整补充内容');
    check('draft, composer identity and selection survive hidden main window, snapshots, fade settings and widget reopen');

    // Actual request delivery twice must mutate main data once, including an
    // asynchronous deletion/response and reinitialized subscriptions.
    await page.evaluate(() => initializeTodayWidgetBridge());
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html'));
      for (let i = 0; i < 2; i++) main.webContents.send('today-widget:create-task', { requestId: 's7-duplicate-create', title: '同一请求只添加一次', description: '保留', addToToday: false });
    });
    await waitForMain(() => state.tasks.some(t => t.title === '同一请求只添加一次'));
    assert.equal(await page.evaluate(() => state.tasks.filter(t => t.title === '同一请求只添加一次').length), 1);
    check('duplicate request delivery and bridge reinitialization create one record');

    // Delay the production handler; real repeated Enter events cannot submit
    // a second request while the first is waiting.
    const capture = widget.locator('#widget-capture');
    const send = widget.locator('[data-widget12="submit"]');
    const feedback = widget.locator('.widget-compose-foot');
    const draft = '快速保存只产生一条\n失败时保留补充内容';
    const priorOrder = await page.evaluate(() => state.tasks.filter(t => t.captureSource === 'today-widget').map(t => [t.id, t.todayQuickCaptureOrder]));
    await page.evaluate(async expectedTitle => {
      await flushSave();
      globalThis.__s7Create = createQuickCapture;
      globalThis.__s7Flush = flushSave;
      globalThis.__s7CreateCalls = 0;
      createQuickCapture = (...args) => {
        if (args[0] === expectedTitle) {
          __s7CreateCalls++;
          if (__s7CreateCalls === 1) {
            flushSave = () => {
              // A failed assertion must leave ordinary saves and quit unblocked.
              flushSave = __s7Flush;
              return new Promise(resolve => {
                const timer = setTimeout(() => resolve(false), 4000);
                globalThis.__s7Release = result => { clearTimeout(timer); resolve(result); };
              });
            };
          }
        }
        return __s7Create(...args);
      };
    }, draft.split('\n', 1)[0]);
    await capture.fill(draft);
    const beforeBusy = await widget.locator('.wg-compose').boundingBox();
    await widget.evaluate(() => {
      const el = document.querySelector('#widget-capture');
      for (let i = 0; i < 3; i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await widget.locator('.wg-capture[aria-busy="true"]').waitFor();
    assert.equal(await send.isVisible(), true);
    assert.equal(await send.isDisabled(), true);
    assert.equal(await feedback.isVisible(), false);
    assert.equal((await widget.locator('.wg-compose').boundingBox()).height, beforeBusy.height);
    assert.equal((await native('index', 'front')).visible, false);
    await waitForMain(() => __s7CreateCalls === 1);
    await page.evaluate(() => __s7Release(false));
    await widget.getByText('速记保存失败，请稍后重试').waitFor();
    assert.equal(await capture.inputValue(), draft);
    assert.equal(await send.isEnabled(), true);
    assert.equal(await page.evaluate(() => state.tasks.some(t => t.title === '快速保存只产生一条')), false);
    assert.deepEqual(await page.evaluate(() => state.tasks.filter(t => t.captureSource === 'today-widget').map(t => [t.id, t.todayQuickCaptureOrder])), priorOrder);
    await shot(widget, 'capture-write-failure');
    await send.click();
    await widget.locator('.wg-row').getByText('快速保存只产生一条').waitFor();
    await widget.waitForFunction(() => !document.querySelector('#widget-capture').value);
    assert.equal(await feedback.isVisible(), false);
    const disk = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.equal(disk.tasks.filter(t => t.title === '快速保存只产生一条').length, 1);
    assert.equal(disk.tasks.find(t => t.title === '快速保存只产生一条').description, '失败时保留补充内容');
    await page.evaluate(() => { createQuickCapture = __s7Create; });
    check('hidden main receives one pending capture through IPC; failed write keeps the draft and retry stores one record');

    // The widget reopens without activating the app. Bring its native window
    // forward before using the keyboard, as a user would before renaming.
    await native('today-widget', 'show');
    if (!background) await widget.waitForFunction(() => document.hasFocus());
    await widget.locator('[data-widget12="edit"][data-widget-id="quick-a"]').focus();
    await widget.keyboard.press('Enter');
    await widget.locator('#widget-title-input').fill('改名草稿需要保留');
    if (!background) assert.equal(await native('today-widget', 'wait-topmost', false), false);
    await native('index', 'show');
    if (!background) assert.equal(await native('today-widget', 'wait-topmost', true), true);
    await page.evaluate(() => { state.tasks.find(t => t.id === 'quick-b').title = '背景刷新后的速记'; save(); render(); });
    await settle(widget);
    assert.equal(await widget.locator('#widget-title-input').inputValue(), '改名草稿需要保留');
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'quick-a').title), '速记中的想法');
    await native('today-widget', 'show');
    if (!background) assert.equal(await native('today-widget', 'wait-topmost', false), false);
    await widget.locator('#widget-title-input').focus(); await widget.keyboard.press('Enter');
    await waitForMain(() => state.tasks.find(t => t.id === 'quick-a').title === '改名草稿需要保留');
    await widget.waitForFunction(() => !document.querySelector('#widget-title-input'));
    await widget.locator('[data-widget-id="quick-b"].wg-row-title').waitFor();
    check(background ? 'rename draft survives a queued snapshot; Enter commits and applies latest rows' : 'rename draft survives native window blur and queued snapshot; Enter commits and applies latest rows');

    // Real auxiliary keyboard navigation, order, lane move, promote, delete.
    await open('row-menu', 'quick-b');
    await surface.keyboard.press('End'); assert.equal(await surface.evaluate(() => document.activeElement.dataset.widget12), 'delete-quick');
    await surface.keyboard.press('Home'); assert.equal(await surface.evaluate(() => document.activeElement.dataset.widget12), 'open-record');
    const beforeOrder = await widget.locator('[data-widget-row]').evaluateAll(rows => rows.map(row => row.dataset.widgetRow));
    await surface.locator('[data-widget12="move-up"]').click();
    await widget.waitForFunction(index => [...document.querySelectorAll('[data-widget-row]')].findIndex(row => row.dataset.widgetRow === 'quick-b') === index, beforeOrder.indexOf('quick-b') - 1);
    await open('row-menu', 'quick-b'); await surface.locator('[data-widget12="to-today"]').click();
    await waitForMain(() => state.tasks.find(t => t.id === 'quick-b').captureSource !== 'today-widget');
    assert.equal(await page.evaluate(() => state.tasks.find(t => t.id === 'quick-b').tags.today), true);
    await lane('task'); await open('row-menu', 'quick-b'); await surface.locator('[data-widget12="to-quick"]').click();
    await waitForMain(() => state.tasks.find(t => t.id === 'quick-b').captureSource === 'today-widget');
    await lane('quick'); await open('promote', 'quick-a');
    await surface.locator('[data-group-value="group-work"]').click();
    await waitForMain(() => state.tasks.find(t => t.id === 'quick-a').groupId === 'group-work');
    const promoted = await page.evaluate(() => {
      const { kind, memo, captureSource } = state.tasks.find(t => t.id === 'quick-a');
      return { kind, memo, captureSource };
    });
    assert.deepEqual(promoted, { kind: 'light', memo: '改名草稿需要保留\n这里保留补充内容。', captureSource: '' });
    assert.equal(await page.evaluate(() => flushSave()), true);
    const saved = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.equal(saved.tasks.find(t => t.id === 'quick-a').memo, promoted.memo);
    await open('delete', 'quick-c');
    await surface.locator('.dialog-head button').focus(); await surface.keyboard.press('Shift+Tab');
    assert.equal(await surface.evaluate(() => document.activeElement.dataset.widget12), 'confirm-delete');
    await surface.keyboard.press('Escape'); assert.equal(await page.evaluate(() => state.tasks.some(t => t.id === 'quick-c')), true);
    await open('delete', 'quick-c'); await surface.locator('[data-widget12="confirm-delete"]').click();
    await waitForMain(() => !state.tasks.some(t => t.id === 'quick-c'));
    assert.equal(await page.evaluate(() => r26Archive().some(e => e.objectId === 'quick-c')), true);
    // The model changes before persistence acknowledges the native mutation.
    await surface.locator('.dialog').waitFor({ state: 'detached' });
    check('real auxiliary menu keyboard, reorder, both lane transfers, promotion and recoverable deletion');

    // Failure response is local fault injection, not a claim of disk failure.
    await page.evaluate(() => { globalThis.__s7Delete = deleteQuickCaptureFromWidget; deleteQuickCaptureFromWidget = () => new Promise(resolve => { globalThis.__s7DeleteRelease = () => resolve({ success: false, code: 'DELETE_FAILED' }); }); });
    await open('delete', 'quick-b'); await surface.locator('[data-widget12="confirm-delete"]').click();
    await waitForMain(() => typeof __s7DeleteRelease === 'function');
    await surface.keyboard.press('Escape');
    assert.equal(await surface.locator('.dialog').count(), 1);
    if (!background) assert.equal(await native('widget-surface', 'front').then(s => s.visible), true);
    await page.evaluate(() => __s7DeleteRelease());
    await surface.waitForFunction(() => document.querySelector('.widget-surface-feedback').textContent.includes('重试'));
    if (!background) assert.equal(await native('widget-surface', 'front').then(s => s.visible), true);
    assert.equal(await page.evaluate(() => state.tasks.some(t => t.id === 'quick-b')), true);
    await page.evaluate(() => { deleteQuickCaptureFromWidget = __s7Delete; });
    await close(); check('failed deletion keeps confirmation and retry feedback; busy Escape does not dismiss');

    await lane('task'); await widget.locator('[data-complete-task="today-a"]').click();
    await waitForMain(() => state.tasks.find(t => t.id === 'today-a').status === 'done');
    const done = widget.locator('.wg-done-bar');
    await done.waitFor();
    assert.equal(await done.getAttribute('aria-expanded'), 'false');
    assert.equal(await widget.locator('.wg-prog').getAttribute('aria-valuenow'), '1');
    await done.click();
    await widget.locator('[data-reopen="true"][data-complete-task="today-a"]').click();
    await waitForMain(() => state.tasks.find(t => t.id === 'today-a').status === 'active');
    await page.evaluate(() => flushSave());
    assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8')).tasks.find(t => t.id === 'today-a').status, 'active');
    check('completion progress, folded done list and reopening use the main data model');

    // Geometry on the attached physical display; no multi-monitor claim.
    for (const position of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
      await page.evaluate(position => personalTaskTrack.todayWidget.setPreferences({ position }), position);
      await open('settings');
      const bounds = await native('widget-surface', 'bounds');
      const area = await app.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).workArea, bounds);
      const panel = await surface.locator('#surface-host > :first-child').boundingBox();
      assert.ok(bounds.x + panel.x >= area.x && bounds.y + panel.y >= area.y);
      assert.ok(bounds.x + panel.x + panel.width <= area.x + area.width + 1);
      assert.ok(bounds.y + panel.y + Math.min(panel.height, bounds.height - panel.y) <= area.y + area.height + 1);
      report.layouts.push({ position, bounds, area, panel }); await close();
    }
    await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ position: 'top-left' }));
    const settingsButton = widget.locator('[data-action="widget-preferences"]');
    await settingsButton.click();
    await widget.waitForFunction(() => document.querySelector('[data-action="widget-preferences"]').ariaExpanded === 'true');
    assert.equal((await surface.locator('.wg-pop').boundingBox()).width, 264);
    await surface.getByRole('button', { name: '极淡', exact: true }).click();
    await surface.waitForFunction(() => document.querySelector('[data-widget12="fade"][data-value="ultra"]')?.ariaPressed === 'true');
    await settingsButton.click();
    await widget.waitForFunction(() => document.querySelector('[data-action="widget-preferences"]').ariaExpanded === 'false');
    assert.equal((await native('widget-surface', 'front')).visible, false);
    await settingsButton.click();
    await surface.locator('.wg-pop:focus').waitFor();
    const physical = surface.getByRole('button', { name: '实体', exact: true });
    assert.equal(await physical.getAttribute('aria-pressed'), 'false');
    assert.equal(await physical.evaluate(button => getComputedStyle(button).outlineStyle), 'none');
    await surface.keyboard.press('Tab');
    assert.equal(await physical.evaluate(button => document.activeElement === button && getComputedStyle(button).boxShadow.includes('inset')), true);
    await surface.keyboard.press('Escape');
    await widget.waitForFunction(() => document.querySelector('[data-action="widget-preferences"]').ariaExpanded === 'false');
    const bottomResize = await widget.evaluate(() => personalTaskTrack.todayWidget.resize({ height: 410, edge: 'bottom' }));
    await widget.waitForFunction(height => Math.abs(document.querySelector('.today-widget').offsetHeight - height) <= 1, bottomResize.height);
    assert.equal(await widget.locator('.today-widget').evaluate(el => el.classList.contains('is-sized')), true);
    const topResize = await widget.evaluate(() => personalTaskTrack.todayWidget.resize({ height: 300, edge: 'top' }));
    await widget.waitForFunction(height => Math.abs(document.querySelector('.today-widget').offsetHeight - height) <= 1, topResize.height);
    await lane('quick');
    await page.evaluate(() => { state.fontScale = 'largest'; render(); });
    await widget.waitForFunction(() => Number(getComputedStyle(document.documentElement).getPropertyValue('--font-scale')) > 1);
    const shortResize = await widget.evaluate(() => personalTaskTrack.todayWidget.resize({ height: 180, edge: 'bottom' }));
    await widget.waitForFunction(height => Math.abs(document.querySelector('.today-widget').offsetHeight - height) <= 1, shortResize.height);
    const longTitle = '长'.repeat(241);
    const longBody = '补充内容。'.repeat(810);
    await capture.fill(longTitle + '\n' + longBody);
    await capture.press('Enter');
    await page.waitForFunction(([title, body]) => state.tasks.some(t => t.title === title && t.description === body), [longTitle, longBody]);
    await widget.waitForFunction(() => !document.querySelector('#widget-capture').value);
    await capture.fill('   \n' + '补充内容。\n'.repeat(8));
    await capture.press('Enter');
    await widget.getByText('请输入第一行标题').waitFor();
    assert.equal(await widget.locator('#toast .toast').count(), 0);
    const panelBounds = await widget.locator('.today-widget').boundingBox();
    const feedbackBounds = await feedback.boundingBox();
    assert.ok(feedbackBounds.y + feedbackBounds.height <= panelBounds.y + panelBounds.height + 1,
      'multiline validation feedback must fit in the shortest window at the largest font size');
    await shot(widget, 'minimum-height-validation');
    await capture.fill('');
    await page.evaluate(() => { state.fontScale = 'normal'; render(); });
    await widget.evaluate(() => personalTaskTrack.todayWidget.resize({ reset: true }));
    await widget.waitForFunction(() => !document.querySelector('.today-widget').style.height);
    const before = await native('today-widget', 'bounds');
    await widget.locator('.wg-bar').focus(); await widget.keyboard.press('ArrowRight');
    const after = await native('today-widget', 'bounds'); assert.ok(after.x >= before.x);
    check('actual display corner positioning, auxiliary clamping, top/bottom resize/reset and keyboard nudge');

    for (const theme of ['light', 'dark']) for (const scale of ['normal', 'largest']) {
      await page.evaluate(({ theme, scale }) => { state.theme = theme; state.fontScale = scale; state.zhFont = 'songti'; state.enFont = 'inter'; save(); render(); }, { theme, scale });
      await lane('quick'); await widget.locator('#widget-capture').fill('保留草稿并验证中性焦点');
      await audit(widget, '#widget-capture', `${theme}-${scale}-capture`);
      const focused = report.inputs.at(-1).styles;
      assert.equal(focused[0].borderWidth, '0px');
      assert.match(focused[0].outline, /none/);
      assert.match(focused[1].shadow, /0px 0px 0px 1px inset/);
      assert.match(focused[1].shadow, /0px 0px 0px 3px/);
      assert.doesNotMatch(focused[1].shadow, /0px -1px 0px 0px inset/);
      await shot(widget, `widget-${theme}-${scale}`);
      await open('settings');
      for (const [mode, label] of [['off', '实体'], ['ultra', '极淡'], ['soft', '轻雾']]) {
        const choice = surface.getByRole('button', { name: label, exact: true });
        await choice.press('Enter');
        await surface.waitForFunction(mode => document.querySelector(`[data-widget12="fade"][data-value="${mode}"]`)?.ariaPressed === 'true', mode);
        assert.equal(await surface.evaluate(() => document.activeElement.dataset.value), mode);
        const selected = await choice.evaluate(button => {
          const style = getComputedStyle(button);
          const other = getComputedStyle(button.parentElement.querySelector('[aria-pressed="false"]'));
          return {
            fill: style.backgroundColor,
            text: style.color,
            weight: style.fontWeight,
            radius: style.borderRadius,
            shadow: style.boxShadow,
            idleFill: other.backgroundColor,
            idleWeight: other.fontWeight,
            activeCount: button.parentElement.querySelectorAll('[aria-pressed="true"]').length,
          };
        });
        assert.equal(selected.fill, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(35, 36, 40)');
        assert.equal(selected.text, theme === 'light' ? 'rgb(27, 28, 32)' : 'rgb(231, 231, 234)');
        assert.equal(selected.weight, '560');
        assert.equal(selected.radius, '4px');
        assert.match(selected.shadow, /rgba\(0, 0, 0, 0\.08\) 0px 1px 2px 0px/);
        assert.equal(selected.idleFill, 'rgba(0, 0, 0, 0)');
        assert.equal(selected.idleWeight, '400');
        assert.equal(selected.activeCount, 1);
      }
      // Change appearance while the auxiliary window is already open.
      const nextTheme = theme === 'light' ? 'dark' : 'light';
      await page.evaluate(t => { state.theme = t; save(); render(); }, nextTheme);
      await surface.waitForFunction(t => document.documentElement.dataset.theme === t, nextTheme);
      await page.evaluate(t => { state.theme = t; save(); render(); }, theme);
      await surface.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
      const appearance = await Promise.all([page, widget, surface].map(p => p.evaluate(() => ({ theme: document.documentElement.dataset.theme, scale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim(), sans: getComputedStyle(document.documentElement).getPropertyValue('--sans').trim(), dpr: devicePixelRatio }))));
      assert.equal(new Set(appearance.map(v => JSON.stringify({ theme: v.theme, scale: v.scale, sans: v.sans }))).size, 1);
      await surface.locator('.wg-pop').focus();
      await surface.mouse.move(0, 0);
      await shot(surface, `settings-${theme}-${scale}`); await close();
      await native('today-widget', 'show');
      if (!background) await widget.waitForFunction(() => document.hasFocus());
      await widget.locator('[data-widget-id="quick-b"].wg-row-title').focus(); await widget.keyboard.press('Enter');
      await audit(widget, '#widget-title-input', `${theme}-${scale}-rename`);
      assert.match(await widget.locator('#widget-title-input').evaluate(n => getComputedStyle(n).boxShadow), /0px 0px 0px 1px inset/);
      await widget.keyboard.press('Escape');
      await open('row-menu', 'quick-b'); await shot(surface, `menu-${theme}-${scale}`); await close();
      await open('promote', 'quick-b'); await shot(surface, `promote-${theme}-${scale}`); await close();
      await open('delete', 'quick-b'); await shot(surface, `delete-${theme}-${scale}`); await close();
      report.layouts.push({ theme, scale, appearance });
    }
    check('light/dark, font scale/families, persistent input plane and all four auxiliary surfaces propagate live');
    await app.evaluate(({ BrowserWindow }) => {
      const native = BrowserWindow.prototype.setIgnoreMouseEvents;
      globalThis.widgetIgnore = null;
      BrowserWindow.prototype.setIgnoreMouseEvents = function (ignore, options) {
        if (this.webContents.getURL().endsWith('/today-widget.html')) globalThis.widgetIgnore = { ignore, forward: options?.forward };
        return native.call(this, ignore, options);
      };
    });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; save(); render(); }, theme);
      await widget.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      await widget.evaluate(() => document.activeElement?.blur());
      await widget.mouse.move(0, 0);
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-acts')).opacity === '0');
      const ultraAlpha = theme === 'dark' ? .16 : .14;
      const trackColor = { light: 'rgb(236, 236, 239)', dark: 'rgb(42, 43, 48)' }[theme];
      for (const [mode, alpha] of [['off', 1], ['soft', .58], ['ultra', ultraAlpha]]) {
        await widget.evaluate(fadeMode => personalTaskTrack.todayWidget.setPreferences({ fadeMode }), mode);
        await widget.waitForFunction(alpha => {
          const { backgroundColor, boxShadow } = getComputedStyle(document.querySelector('.today-widget'));
          return (alpha === 1 ? backgroundColor.startsWith('rgb(') : backgroundColor.endsWith(`, ${alpha})`))
            && (alpha < .2 ? boxShadow === 'none' : boxShadow !== 'none');
        }, alpha);
        await assertSinglePanel();
        const panelStyle = await widget.locator('.today-widget').evaluate(panel => {
          const style = getComputedStyle(panel);
          return {
            backdrop: style.backdropFilter,
            border: style.borderWidth,
            corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius],
            outline: style.outlineStyle,
            shadow: style.boxShadow,
            surroundingBackgrounds: [panel.parentElement, document.body, document.documentElement].map(element => getComputedStyle(element).backgroundColor),
          };
        });
        assert.equal(panelStyle.backdrop, 'none');
        assert.equal(panelStyle.border, '0px');
        assert.deepEqual(panelStyle.corners, Array(4).fill('11px'));
        assert.equal(panelStyle.outline, 'none');
        if (mode === 'ultra') assert.equal(panelStyle.shadow, 'none');
        assert.deepEqual(panelStyle.surroundingBackgrounds, Array(3).fill('rgba(0, 0, 0, 0)'));
        const title = widget.locator('.wg-row-title').first();
        const expectedTitleShadow = mode === 'ultra'
          ? (theme === 'dark' ? 'rgba(0, 0, 0, 0.92)' : 'rgba(255, 255, 255, 0.9)')
          : 'none';
        assert.match(await title.evaluate(el => getComputedStyle(el).textShadow), new RegExp('^' + expectedTitleShadow.replace(/[()]/g, '\\$&')));
        assert.equal(await widget.locator('.wg-acts').evaluate(el => getComputedStyle(el).opacity), '0');
        await widget.waitForFunction(color => getComputedStyle(document.querySelector('.wg-prog')).backgroundColor === color,
          mode === 'off' ? trackColor : 'rgba(0, 0, 0, 0)');
        if (mode !== 'off') await shot(widget, `widget-fade-${theme}-${mode}`);
      }
      await widget.locator('.wg-list').hover();
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.today-widget')).backgroundColor.startsWith('rgb('));
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-row-title')).textShadow === 'none');
      await widget.waitForFunction(color => getComputedStyle(document.querySelector('.wg-prog')).backgroundColor === color, trackColor);
      const settings = widget.getByRole('button', { name: '浮窗设置', exact: true });
      const toolbar = widget.locator('.wg-acts');
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-acts')).opacity === '1');
      const controls = await toolbar.evaluate(element => {
        const appearance = selector => {
          const style = getComputedStyle(element.querySelector(selector));
          return [style.color, style.backgroundColor, style.width, style.height];
        };
        return [appearance('[data-action="widget-preferences"]'), appearance('[data-action="toggle-widget"]')];
      });
      assert.deepEqual(controls[0], controls[1]);
      assert.equal(controls[0][1], 'rgba(0, 0, 0, 0)');
      assert.equal(await settings.evaluate(button => {
        const color = getComputedStyle(button).color;
        const dots = [...button.querySelectorAll('svg circle')];
        return dots.filter(dot => dot.getBoundingClientRect().width > 1 && getComputedStyle(dot).fill === color).length;
      }), 3);
      await shot(widget, `widget-toolbar-${theme}`);
      await open('settings');
      await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ clickThrough: true }));
      await widget.locator('.wg-unlock').waitFor();
      assert.equal((await native('widget-surface', 'front')).visible, false);
      await assertSinglePanel();
      await widget.waitForFunction(() => {
        const style = getComputedStyle(document.querySelector('.today-widget'));
        return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.boxShadow === 'none';
      });
      const panelStyle = await widget.locator('.today-widget').evaluate(el => {
        const style = getComputedStyle(el);
        return [style.backgroundColor, style.boxShadow, style.backdropFilter];
      });
      assert.deepEqual(panelStyle, ['rgba(0, 0, 0, 0)', 'none', 'none']);
      assert.equal(await widget.locator('.wg-row .tcheck').first().evaluate(el => el.offsetWidth), 5);
      const body = await widget.locator('.wg-list').boundingBox();
      await widget.mouse.move(body.x + 16, body.y + 20);
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-list')).opacity === '0.13');
      assert.deepEqual(await app.evaluate(() => globalThis.widgetIgnore), { ignore: true, forward: true });
      await widget.mouse.move(0, 0);
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-list')).opacity === '0.76');
      await shot(widget, `hud-${theme}`);
      await widget.locator('.wg-unlock').hover();
      await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-unlock')).opacity === '1');
      assert.equal((await app.evaluate(() => globalThis.widgetIgnore)).ignore, false);
      await widget.locator('.wg-unlock').click();
      await widget.locator('.today-widget:not(.is-through)').waitFor();
    }
    await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ alwaysOnTop: false }));
    assert.equal((await native('today-widget', 'front')).topmost, false);
    await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ alwaysOnTop: true }));
    if (!background) assert.equal((await native('today-widget', 'front')).topmost, true);
    await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ docked: true }));
    await page.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ docked: false }));
    await page.evaluate(() => personalTaskTrack.todayWidget.hide());
    assert.equal((await native('today-widget', 'front')).visible, false);
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    if (!background) assert.equal((await native('today-widget', 'front')).visible, true);
    await widget.evaluate(() => personalTaskTrack.todayWidget.openMain('quick-b'));
    await waitForMain(() => state.activeTaskId === 'quick-b');
    if (!background) assert.equal((await native('index', 'front')).visible, true);
    check(background ? 'light and dark fades, transparent HUD, cursor avoidance and click-to-restore in hidden widgets' : 'light and dark fades, transparent HUD, cursor avoidance, click-to-restore and native topmost');
    if (background) assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
    assert.deepEqual(report.errors, []); assert.deepEqual(run.errors, []);
    report.complete = true;
  } catch (error) {
    report.failure = error.stack;
    console.error(error);
    report.native = await app.evaluate(({ BrowserWindow }) => ({
      windows: BrowserWindow.getAllWindows().map(window => ({
        url: window.webContents.getURL(),
        visible: window.isVisible(),
        focused: window.isFocused(),
        topmost: window.isAlwaysOnTop(),
        bounds: window.getBounds(),
      })),
      calls: global.__s7WindowCalls?.slice(-24) || [],
    })).catch(() => null);
    console.error('Native widget state on failure:', JSON.stringify(report.native));
    throw error;
  }
  finally {
    try {
      await page.evaluate(() => {
        globalThis.__s7Release?.(false);
        if (globalThis.__s7Flush) flushSave = globalThis.__s7Flush;
        if (globalThis.__s7Create) createQuickCapture = globalThis.__s7Create;
        globalThis.__s7DeleteRelease?.();
        if (globalThis.__s7Delete) deleteQuickCaptureFromWidget = globalThis.__s7Delete;
      }).catch(() => {});
      await fs.writeFile(path.join(evidence, 'results.json'), JSON.stringify(report, null, 2));
    } finally {
      await run.close({ force: Boolean(report.failure) });
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
