// Real creation dialog and Today BrowserWindow; no replacement UI or bridge mocks.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const { todayWidgetBackdropKind } = require('../app/main/today-widget.cjs');
const evidence = path.resolve(process.env.LOOP_STAGE3_QA_DIR || '.local-review/memo-20261111/stage3/ui');
const report = { checks: [], layouts: [], limitations: ['Physical native title-bar dragging and cross-monitor/DPI', 'human IME acceptance'] };

async function readWindowsBackdrop(hwnd) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LoopTestDwm {
  public const int DWMWA_SYSTEMBACKDROP_TYPE = 38;
  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
}
'@
$material = [int]0
$window = [IntPtr]::new([long]$env:LOOP_WIDGET_TEST_HWND)
$result = [LoopTestDwm]::DwmGetWindowAttribute($window, [LoopTestDwm]::DWMWA_SYSTEMBACKDROP_TYPE, [ref]$material, 4)
if ($result -ne 0) { throw "DwmGetWindowAttribute failed: $result" }
[Console]::WriteLine($material)
`;
  const { stdout } = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, LOOP_WIDGET_TEST_HWND: hwnd },
    windowsHide: true,
    timeout: 15000,
  });
  return Number(stdout.trim());
}

(async () => {
  await fs.mkdir(evidence, { recursive: true });
  const run = await launchRepository({ tasks: [task('today', { title: '保留真实任务与处理流', tags: { today: true } }), task('quick', { captureSource: 'today-widget' })], activeTaskId: 'today', taskGroups: [{ id: 'work', title: '工作', order: 1 }] }, 'stage3-create-widget');
  const { app, page, errors, profile } = run;
  const form = page.locator('#create-form');
  const attribute = name => form.locator(`[data-entry16="${name}"]`);
  const section = form.locator('#entry16-section');
  const check = text => { report.checks.push(text); console.log('PASS ' + text); };
  const settle = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const checkNeutralFields = async (selectors) => {
    for (const selector of selectors) {
      for (const state of ['default', 'hover', 'focus']) {
        const el = form.locator(selector);
        if (state === 'hover') await el.hover();
        if (state === 'focus') await el.focus();
        const paints = await el.evaluate(el => [el, el.parentElement, el.parentElement.parentElement].map(el => {
          const style = getComputedStyle(el);
          return [style.borderWidth === '0px' ? '' : style.borderColor, style.outlineStyle === 'none' ? '' : style.outlineColor, style.boxShadow];
        }));
        for (const value of paints.flat()) for (const match of value.matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) {
          if (match[4] === '0') continue;
          assert.ok(!(+match[2] > +match[1] + 12 && +match[2] > +match[3] + 8), `${selector} ${state}: ${value}`);
        }
      }
    }
  };
  const native = async (action, value) => app.evaluate(({ BrowserWindow }, { action, value }) => {
    const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/today-widget.html'));
    if (action === 'bounds') return w.getBounds();
    if (action === 'set') { w.setBounds(value, false); return w.getBounds(); }
    if (action === 'show') { w.show(); w.focus(); }
  }, { action, value });
  try {
    await page.locator('[data-action="add-task"]').click();
    assert.deepEqual(await form.locator('.entry16-attributes button').allTextContents(), ['今日', '分组', '截止', '优先级', '循环']);
    await section.waitFor({ state: 'hidden' });
    await page.locator('#create-title').fill('创建草稿');
    await page.locator('#create-description').fill('保留第一行\n背景第二行');
    await attribute('group').press('Enter');
    await form.locator('[data-entry16-group="work"]').click();
    await form.locator('[data-entry16="group"]:focus').waitFor();
    await attribute('priority').click();
    await page.locator('[data-entry16-priority="high"]').click();
    await attribute('today').click();
    await attribute('date').click();
    await form.getByRole('button', { name: '明天', exact: true }).click();
    const deadline = await form.locator('#create-deadline').inputValue();
    const deadlineTime = await form.locator('#create-time').inputValue();
    await attribute('cycle').click();
    assert.equal(await form.locator('#create-deadline').count(), 0);
    await page.locator('[data-entry16-frequency="weekly"]').click();
    await page.keyboard.press('Escape');
    await page.locator('[data-action="add-task"]').click();
    assert.equal(await page.locator('#create-title').inputValue(), '创建草稿');
    assert.equal(await page.locator('#create-description').inputValue(), '保留第一行\n背景第二行');
    await section.waitFor({ state: 'hidden' });
    assert.equal(await attribute('group').innerText(), '工作');
    assert.equal(await attribute('priority').innerText(), '优先级 · 高');
    assert.equal(await attribute('today').getAttribute('aria-pressed'), 'true');
    await attribute('date').click();
    assert.equal(await form.locator('#create-deadline').inputValue(), deadline);
    await attribute('cycle').click();
    assert.equal(await page.locator('[data-entry16-frequency="weekly"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#create-title').evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    assert.equal(await page.evaluate(() => state.tasks.length), 2);
    await page.locator('#create-form button[type="submit"]').focus(); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.composerType), 'task');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.type), 'submit');
    check('dismiss/reopen retains all task fields; IME Enter is ignored and Tab stays inside the dialog');

    for (const theme of ['light', 'dark']) for (const [width, height, scale] of [[1280, 850, 'normal'], [1024, 680, 'largest']]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html')).setSize(...size), [width, height]);
      await page.evaluate(({ theme, scale }) => { state.theme = theme; state.fontScale = scale; render(); }, { theme, scale });
      await settle(page);
      const layout = await page.evaluate(() => {
        const form = document.querySelector('#create-form'), body = form.querySelector('.entry16-body'), footer = form.querySelector('footer');
        return { viewport: [innerWidth, innerHeight], form: form.getBoundingClientRect().toJSON(), footer: footer.getBoundingClientRect().toJSON(), bodyWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth };
      });
      assert.ok(layout.form.x >= 0 && layout.form.y >= 0 && layout.form.bottom <= layout.viewport[1] + 1, JSON.stringify(layout));
      assert.ok(layout.footer.bottom <= layout.viewport[1] && layout.footer.height > 30);
      assert.ok(layout.bodyScrollWidth <= layout.bodyWidth + 1, JSON.stringify(layout));
      await page.locator('.entry16-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
      const top = await page.locator('.entry16-body').evaluate(el => el.scrollTop);
      await page.locator('[data-entry16-weekday="0"]').click();
      const after = await page.locator('.entry16-body').evaluate(el => el.scrollTop);
      assert.ok(Math.abs(top - after) < 2, `disclosure must preserve scroll: ${top} -> ${after}`);
      await checkNeutralFields(['#create-title', '#create-description', '#create-cycle-time', '[data-entry16=today]']);
      await attribute('group').click();
      await checkNeutralFields(['[data-entry16-group="work"]']);
      await attribute('date').click();
      await checkNeutralFields(['#create-deadline', '#create-time', '#create-reminder']);
      await attribute('cycle').click();
      await page.locator('#create-title').focus();
      if (!process.env.LOOP_STAGE3_FUNCTIONAL_ONLY) await page.screenshot({ path: path.join(evidence, `create-${theme}-${width}-${scale}.png`) });
      report.layouts.push({ theme, scale, ...layout });
    }
    check('light/dark, normal/largest and minimum/common windows retain neutral fields, visible footer and scroll continuity');
    await page.locator('#create-title').focus(); await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await page.waitForFunction(() => !document.querySelector('#create-form'));
    await page.evaluate(async () => { await flushSave(); });
    const disk = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    const created = disk.tasks.find(t => t.title === '创建草稿');
    assert.ok(created); assert.equal(created.description, '保留第一行\n背景第二行');
    assert.equal(created.groupId, 'work'); assert.equal(created.priority, 'high'); assert.equal(created.tags.today, true);
    assert.equal(created.deadlineAt, new Date(`${deadline}T${deadlineTime}:00`).toISOString()); assert.equal(created.recurrence.frequency, 'weekly');
    await page.locator('[data-action="add-task"]').click();
    await page.locator('[data-composer-type="quick"]').click();
    await page.locator('#create-title').fill('取消不创建');
    await page.locator('[data-entry16="cancel"]').click();
    await form.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.dataset.action === 'add-task');
    await page.locator('[data-action="add-task"]').click();
    assert.equal(await page.locator('#create-title').inputValue(), '');
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'detached' });
    check('creation persists one task with its properties; cancel clears the draft and returns keyboard focus');

    const widget = app.windows().find(p => p.url().endsWith('/today-widget.html')) || await app.waitForEvent('window');
    widget.setDefaultTimeout(10000); widget.on('pageerror', e => errors.push(e.message));
    await widget.locator('.today-widget').waitFor();
    await page.evaluate(() => { state.theme = 'light'; state.fontScale = 'normal'; render(); });
    await widget.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ position: 'top-left', docked: false }));
    await native('show'); await settle(widget);
    if (todayWidgetBackdropKind() === 'acrylic' && await app.evaluate(({ nativeTheme }) => !nativeTheme.prefersReducedTransparency)) {
      const backdrop = () => app.evaluate(({ BaseWindow }) => {
        const layer = BaseWindow.getAllWindows().find(window => window.getTitle() === '今日浮窗背景');
        if (!layer) return null;
        const handle = layer.getNativeWindowHandle();
        const hwnd = handle.length === 8 ? String(handle.readBigUInt64LE()) : String(handle.readUInt32LE());
        return { hwnd, visible: layer.isVisible(), focusable: layer.isFocusable(), topmost: layer.isAlwaysOnTop() };
      });
      for (const fadeMode of ['soft', 'ultra']) {
        await widget.evaluate(fadeMode => personalTaskTrack.todayWidget.setPreferences({ fadeMode }), fadeMode);
        await widget.waitForFunction(() => document.documentElement.dataset.widgetBackdrop !== '');
        const layer = await backdrop();
        assert.equal(layer.visible, true);
        assert.equal(layer.focusable, false);
        assert.equal(layer.topmost, true);
        // DWMSBT_TRANSIENTWINDOW is the Windows compositor's Desktop Acrylic.
        assert.equal(await readWindowsBackdrop(layer.hwnd), 3);
      }
      await widget.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ clickThrough: true }));
      assert.equal((await backdrop()).visible, false);
      await widget.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ clickThrough: false, fadeMode: 'soft' }));
      assert.equal((await backdrop()).visible, true);
      check('Windows DWM reports Desktop Acrylic in both fade modes and removes its window during passthrough');
    }
    await widget.evaluate(() => { window.__stage3Header = document.querySelector('.wg-bar'); window.__stage3Panel = document.querySelector('.today-widget'); window.__stage3Tabs = document.querySelector('.wg-bar-left'); });
    for (let i = 0; i < 3; i++) await page.evaluate(i => { state.tasks.find(t => t.id === 'today').title = '后台更新 ' + i; render(); }, i);
    await widget.getByText('后台更新 2', { exact: true }).waitFor();
    assert.equal(await widget.evaluate(() => __stage3Header === document.querySelector('.wg-bar') && __stage3Panel === document.querySelector('.today-widget') && __stage3Tabs === document.querySelector('.wg-bar-left')), true);
    check('background snapshots retain the title bar while updating the task list');

    // A genuine native move immediately after fit must not be lost to the old
    // 350 ms blanket suppression (setBounds here simulates the OS move event).
    await widget.evaluate(() => personalTaskTrack.todayWidget.resize({ height: 360, edge: 'bottom' }));
    const beforeMove = await native('bounds');
    const moved = await native('set', { ...beforeMove, x: beforeMove.x + 70, y: beforeMove.y + 45 });
    await widget.waitForFunction(({ x, y }) => personalTaskTrack.todayWidget.getState().then(s => s.position === 'custom' && s.customBounds.x === x && s.customBounds.y === y), moved);
    await widget.locator('.wg-acts [data-action="dock-widget"]').click();
    const panel = widget.locator('.today-widget.is-docked');
    await panel.waitFor();
    const docked = await native('bounds');
    const workArea = await app.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).workArea, docked);
    assert.equal(docked.x + 22 + 268, workArea.x + workArea.width);
    assert.equal(docked.y, moved.y);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/today-widget.html'));
      const ignoreMouse = window.setIgnoreMouseEvents.bind(window);
      window.setIgnoreMouseEvents = (ignore, options) => {
        globalThis.lastWidgetIgnore = ignore;
        return ignoreMouse(ignore, options);
      };
    });
    await page.evaluate(() => personalTaskTrack.todayWidget.hide());
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    const dockState = await widget.evaluate(() => personalTaskTrack.todayWidget.getState());
    assert.equal(dockState.docked, true, JSON.stringify(dockState));
    assert.equal(await app.evaluate(() => globalThis.lastWidgetIgnore), true, JSON.stringify({
      bounds: await native('bounds'),
      cursor: await app.evaluate(({ screen }) => screen.getCursorScreenPoint()),
      panel: await panel.getAttribute('class'),
    }));
    assert.deepEqual(await native('bounds'), docked);
    await widget.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.today-widget')).transform).m41 === 242);
    const ear = await widget.locator('.wg-dock-tab').boundingBox();
    assert.equal(ear.width, 26);
    await widget.mouse.move(ear.x - 20, ear.y + 20);
    assert.equal(await panel.evaluate(el => el.classList.contains('is-dock-open')), false);
    await widget.mouse.move(ear.x + 10, ear.y + 20);
    await widget.waitForFunction(() => document.querySelector('.today-widget').classList.contains('is-dock-open'));
    await widget.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.today-widget')).transform).m41 === 0);
    assert.equal(await widget.locator('.wg-dock-tab').evaluate(el => getComputedStyle(el).visibility), 'hidden');
    await widget.mouse.move(0, 0);
    await widget.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.today-widget')).transform).m41 === 242);
    await widget.mouse.move(ear.x + 10, ear.y + 20);
    await widget.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.today-widget')).transform).m41 === 0);
    await widget.locator('.wg-acts [data-action="dock-widget"]').click();
    await widget.locator('.today-widget:not(.is-docked)').waitFor();
    const restored = await native('bounds');
    assert.deepEqual(restored, moved);
    check('26px edge docking slides out on hover, clears its ear, and restores the native custom position');

    await widget.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ position: 'top-left' }));
    await widget.waitForFunction(() => document.querySelector('.today-widget').dataset.position === 'top-left');
    const beforeHeaderDrag = await native('bounds');
    const header = await widget.locator('.wg-bar').boundingBox();
    const middle = { x: header.x + header.width / 2, y: header.y + 3 };
    await widget.mouse.move(0, 0);
    await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-acts')).opacity === '0');
    await widget.mouse.move(middle.x, middle.y);
    await widget.waitForFunction(() => getComputedStyle(document.querySelector('.wg-acts')).opacity === '1');
    assert.equal(await app.evaluate(() => globalThis.lastWidgetIgnore), false);
    await widget.mouse.down();
    await widget.mouse.move(middle.x + 52, middle.y + 36);
    await widget.waitForFunction(() => document.querySelector('.today-widget').classList.contains('wg-moving'));
    await widget.mouse.up();
    await widget.waitForFunction(() => personalTaskTrack.todayWidget.getState().then(state => state.position === 'custom'));
    const afterHeaderDrag = await native('bounds');
    assert.equal(afterHeaderDrag.x, beforeHeaderDrag.x + 52);
    assert.equal(afterHeaderDrag.y, beforeHeaderDrag.y + 36);
    const heightBeforeLaneClick = afterHeaderDrag.height;
    await widget.waitForTimeout(420);
    await widget.locator('.wg-qswitch').click();
    await widget.waitForFunction(() => document.querySelector('.today-widget').dataset.widgetLane === 'quick');
    assert.deepEqual(await native('bounds'), { ...afterHeaderDrag, height: heightBeforeLaneClick });
    await widget.locator('.wg-lane-btn').click();
    check('moving from the shadow ring into the top middle restores hover and drags the actual window; buttons still click normally');

    await widget.evaluate(() => personalTaskTrack.todayWidget.setPreferences({ position: 'top-left', autoHeight: false, height: 300 }));
    await settle(widget);
    for (const edge of ['bottom', 'top']) {
      if (edge === 'top') { const b = await native('bounds'); await native('set', { ...b, y: b.y + 180 }); }
      const initial = await native('bounds');
      const handle = widget.locator(`[data-widget-resize="${edge}"]`), box = await handle.boundingBox();
      await widget.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await widget.mouse.down();
      const sign = edge === 'top' ? -1 : 1;
      await widget.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + sign * 24, { steps: 3 });
      await widget.waitForFunction(() => document.querySelector('.wg-resizing'));
      await settle(widget);
      const middle = await native('bounds'); assert.ok(middle.height >= initial.height + 15, JSON.stringify({ edge, initial, middle }));
      await page.evaluate(() => { state.tasks.find(t => t.id === 'today').title += ' · 调整中更新'; render(); });
      await settle(widget);
      const stillCaptured = await handle.evaluate(el => el.hasPointerCapture(1));
      assert.ok(stillCaptured, 'native resize must retain pointer capture after its first window resize');
      // Move again with the held pointer after that first native resize.
      const nextBox = await handle.boundingBox();
      await widget.mouse.move(nextBox.x + nextBox.width / 2, nextBox.y + nextBox.height / 2 + sign * 24, { steps: 3 });
      await settle(widget); await widget.mouse.up(); await settle(widget);
      const final = await native('bounds');
      assert.ok(final.height > middle.height + 12, JSON.stringify({ edge, initial, middle, final }));
      if (edge === 'bottom') assert.equal(final.y, initial.y);
      else assert.equal(final.y + final.height, initial.y + initial.height);
      assert.equal(await widget.locator('.wg-resizing').count(), 0);
    }
    check('continuous real top/bottom resize survives multiple native bounds changes and keeps the opposite edge fixed');
    await widget.waitForTimeout(450);
    const cancelHandle = widget.locator('[data-widget-resize="bottom"]'), cancelBox = await cancelHandle.boundingBox();
    await widget.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + 3); await widget.mouse.down();
    await page.evaluate(() => { state.tasks.find(t => t.id === 'today').title = '取消后立即显示后台更新'; render(); });
    await settle(widget);
    await cancelHandle.evaluate(el => el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })));
    await widget.mouse.up();
    await widget.getByText('取消后立即显示后台更新', { exact: true }).waitFor();
    assert.equal(await widget.locator('.wg-resizing').count(), 0);
    check('cancelled pointer gestures immediately flush queued background updates');
    // A completed drag suppresses its trailing click for 400 ms; this is a new
    // intentional tab action, rather than that synthetic trailing click.
    await widget.waitForTimeout(450);
    const min = await widget.evaluate(() => personalTaskTrack.todayWidget.resize({ height: 100, edge: 'bottom' }));
    assert.equal(min.height, 150);
    await widget.locator('[data-widget-type="quick"]').click();
    await widget.locator('#widget-capture').fill('速记草稿与选区');
    await widget.locator('#widget-capture').evaluate(el => { window.__stage3Capture = el; el.setSelectionRange(2, 5); });
    await page.evaluate(() => { state.tasks.find(t => t.id === 'today').title = '不打断速记'; render(); });
    await settle(widget);
    assert.equal(await widget.evaluate(() => __stage3Capture === document.querySelector('#widget-capture')), true);
    assert.equal(await widget.locator('#widget-capture').inputValue(), '速记草稿与选区');
    assert.deepEqual(await widget.locator('#widget-capture').evaluate(el => [el.selectionStart, el.selectionEnd]), [2, 5]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme); await settle(widget);
      if (!process.env.LOOP_STAGE3_FUNCTIONAL_ONLY) await widget.screenshot({ path: path.join(evidence, `widget-${theme}.png`) });
    }
    check('background refresh preserves the native quick-capture editor, draft and selection');
    assert.deepEqual(errors, []); report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.failure = error.stack; await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {}); throw error; }
  finally { await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify(report, null, 2)); await run.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
