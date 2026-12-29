const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

// Query live nodes on every frame. Measuring detached originals would hide the
// exact regression this catches, especially in the required full-render case.
function observeSettings() {
  const selectors = ['.app', '.topbar', '.navigation', '.workspace', '.set', '.set-nav', '.set-body', '[data-settings-document]'];
  const read = () => selectors.map(selector => document.querySelector(selector));
  const original = read();
  const x = original.map(node => node.getBoundingClientRect().x);
  const replaced = new Set();
  const transitions = new Set();
  let maxWidth = 0, maxShift = 0, frames = 0, frame;
  const record = event => {
    if (event.propertyName === '--shell-nav-open' ||
        (event.propertyName === 'visibility' && event.target.matches('.navigation'))) transitions.add(event.propertyName);
  };
  document.addEventListener('transitionrun', record, true);
  function sample() {
    frames++;
    read().forEach((node, i) => {
      if (node !== original[i]) replaced.add(selectors[i]);
      const rect = node.getBoundingClientRect();
      if (i === 2) maxWidth = Math.max(maxWidth, rect.width);
      maxShift = Math.max(maxShift, Math.abs(rect.x - x[i]));
    });
    frame = requestAnimationFrame(sample);
  }
  sample();
  window.stopSettingsObservation = async () => {
    // Keep sampling beyond the old 220 ms transition after the last operation.
    await new Promise(resolve => setTimeout(resolve, 300));
    cancelAnimationFrame(frame);
    document.removeEventListener('transitionrun', record, true);
    return { frames, maxWidth, maxShift, transitions: [...transitions], replaced: [...replaced] };
  };
}

async function verifyObservation(page, fullRender = false) {
  const result = await page.evaluate(() => stopSettingsObservation());
  console.log('Settings geometry', JSON.stringify(result));
  assert.ok(result.frames > 2);
  assert.equal(result.maxWidth, 0);
  assert.equal(result.maxShift, 0);
  assert.deepEqual(result.transitions, []);
  if (fullRender) assert.ok(result.replaced.includes('.app'));
  else assert.deepEqual(result.replaced, []);
}

for (const collapsed of [false, true]) {
  test('settings controls with navCollapsed=' + collapsed, { timeout: 100_000 }, async t => {
    assert.equal(process.env.LOOP_UI_TEST_HIDDEN, '1', 'only the guarded hidden test entry is allowed');
    const run = await launchRepository({
      tasks: [task('settings-controls')], theme: 'light',
      uiPreferences: { workNavigationEnabled: true, deadlineReminders: true },
    }, 'settings-controls');
    const { app, page, profile } = run;
    t.after(() => run.close());
    if (collapsed) await resizeRepositoryWindow(app, page, 1024, 680);
    const category = id => page.locator('.set-nav [data-page="' + id + '"]').click();
    const action = id => page.locator('.set [data-action="' + id + '"]');
    const setting = (key, value) => page.locator('.set [data-setting-button="' + key + '"][data-value="' + value + '"]');
    const focused = async target => assert.ok(await target.evaluate(el => el === document.activeElement), target.toString());
    const scroll = value => page.locator('.set-body').evaluate((el, value) => {
      if (value !== undefined) el.scrollTop = value;
      return el.scrollTop;
    }, value);
    const choice = async (key, value) => {
      const trigger = page.locator('.set-choice[data-key="' + key + '"]');
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      if (value === undefined) await page.keyboard.press('Escape');
      else await page.locator('.prefs-menu [data-value="' + value + '"]').press('Enter');
      await page.locator('.prefs-menu').waitFor({ state: 'detached' });
      if (key === 'recently-deleted-retention') await page.waitForFunction(() => !recentlyDeletedRetentionBusy);
      await focused(trigger);
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      if (value !== undefined) assert.equal(await page.evaluate(key => String(shellSettingsChoiceValue(key)), key), String(value));
    };
    const checked = target => target.getAttribute('aria-checked');
    const toggle = async target => {
      const before = await checked(target);
      await target.press('Space');
      await target.and(page.locator(':enabled[aria-checked="' + (before === 'false') + '"]')).waitFor();
      assert.notEqual(await checked(target), before);
      await focused(target);
    };
    // Exercise the real renderer and preload. Replace only OS prompts, startup
    // registration, feedback delivery and unsupported updater endpoints.
    await app.evaluate(({ app, ipcMain }) => {
      const handle = (channel, handler) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, handler);
      };
      handle('app:login-startup', (_, enabled) => ({ supported: true, enabled: Boolean(enabled) }));
      handle('knowledge-document:choose-directory', () => ({ success: true, directory: app.getPath('userData') }));
      handle('recently-deleted:retention', (_, { days }) => ({ days: days || 0, removedIds: [] }));
      handle('data-backup:export', () => ({ canceled: true }));
      handle('data-backup:import', () => ({ canceled: true }));
      handle('bug-report:submit', () => ({ success: false, message: '离线测试' }));
      const update = { supported: true, status: 'idle', automaticChecks: true, activePrompt: true };
      globalThis.preferenceCalls = 0;
      for (const [channel, key] of [['set-automatic-checks', 'automaticChecks'], ['set-active-prompt', 'activePrompt']]) {
        handle('app-update:' + channel, (_, enabled) => new Promise((resolve, reject) => {
          globalThis.preferenceCalls++;
          globalThis.finishPreference = fail => {
            if (fail) return reject(new Error('Offline test'));
            update[key] = enabled;
            resolve(update);
          };
        }));
      }
    });
    await page.locator('.navigation [data-action="toggle-settings"]').click();
    await page.evaluate(value => shellSetNavCollapsed(value), collapsed);
    await page.waitForFunction(() => document.querySelector('.navigation').getBoundingClientRect().width === 0 &&
      !document.getAnimations().some(a => a.transitionProperty === '--shell-nav-open'));
    console.log('Settings viewport', await page.evaluate(() => [document.title, innerWidth, innerHeight]));
    await page.evaluate(observeSettings);

    await t.test('theme cards, rapid switching, shortcut, system changes and persisted widget appearance', async () => {
      await category('appearance');
      const widget = app.windows().find(window => window.url().endsWith('/today-widget.html'));
      assert.ok(widget);
      const theme = async (preference, actual = preference) => {
        await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, actual);
        await widget.waitForFunction(expected => document.documentElement.dataset.theme === expected, actual);
        assert.equal(await page.locator('.tcard.on[aria-pressed=true] .tcard-lbl svg').count(), 1);
        assert.equal(await page.locator('.tcard.on').getAttribute('data-value'), preference);
      };
      const dark = setting('theme', 'dark');
      await dark.click();
      await theme('dark');
      assert.equal(await page.evaluate(() => flushSave()), true);
      assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8')).theme, 'dark');
      await setting('theme', 'light').press('Enter');
      await theme('light');
      assert.equal(await setting('theme', 'light').evaluate(el => el.matches(':focus-visible')), true);
      const changes = await page.evaluate(() => ['dark', 'light', 'dark', 'light'].map(value => {
        document.querySelector('.tcard[data-value="' + value + '"]').click();
        return document.documentElement.dataset.theme;
      }));
      assert.deepEqual(changes, ['dark', 'light', 'dark', 'light']);
      await page.keyboard.press('Control+Shift+l');
      await theme('dark');
      await page.emulateMedia({ colorScheme: 'light' });
      await setting('theme', 'system').click();
      await theme('system', 'light');
      await page.emulateMedia({ colorScheme: 'dark' });
      await theme('system', 'dark');
      await page.emulateMedia({ colorScheme: 'light' });
      await theme('system', 'light');
      assert.equal(await page.evaluate(() => flushSave()), true);
      assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8')).theme, 'system');
      await page.locator('.set-adv summary').click();
      assert.equal(await scroll(180), 180);
      await setting('font-scale', 'large').press('Space');
      assert.equal(await scroll(), 180);
      await focused(setting('font-scale', 'large'));
      await setting('knowledge-width', 'wide').click();
      assert.equal(await setting('knowledge-width', 'wide').getAttribute('aria-pressed'), 'true');
      await choice('zh-font');
      await choice('zh-font', 'noto');
      await choice('en-font', 'georgia');
      await widget.waitForFunction(() => {
        const root = document.documentElement;
        return root.dataset.zhFont === 'noto' && root.dataset.enFont === 'georgia' && root.style.getPropertyValue('--font-scale') === '1.16';
      });
      await choice('knowledge-mode', 'preview');
      await choice('resource-open-mode', 'external');
      for (const id of ['toggle-brief-serif', 'toggle-knowledge-show-filename', 'toggle-knowledge-auto-spacing']) await toggle(action(id));
      const motion = page.locator('[data-continuity28="motion"]');
      if (await motion.isEnabled()) await toggle(motion);
      await action('reset-appearance').click();
      await theme('light');
      assert.deepEqual(await page.evaluate(() => [state.fontScale, state.knowledgeWidth, state.uiPreferences.briefSerif,
        state.knowledgeWorkspace.resourceOpenMode, state.markdownMode]), ['larger', 'default', false, 'internal', 'edit']);
    });

    await t.test('login, reminders, task defaults, custom states and the real widget bridge', async () => {
      await category('tasks');
      await toggle(action('toggle-login-startup'));
      await toggle(action('toggle-deadline-reminders'));
      assert.equal(await page.locator('[data-key="reminder-lead"]').isDisabled(), true);
      await toggle(action('toggle-deadline-reminders'));
      await choice('reminder-lead', 15);
      await choice('task-filter', 'all');
      await choice('priority-filter', 'high');
      await choice('new-task-group', 'group_ungrouped');
      await choice('new-task-priority', 'low');
      await action('manage-node-states').click();
      await page.locator('.node-state-form input[name="name"]').fill('待跟进');
      await page.locator('.node-state-form button[type="submit"]').click();
      await page.locator('.node-states-list').getByText('待跟进').waitFor();
      await page.keyboard.press('Escape');
      await focused(action('manage-node-states'));
      for (const name of ['always-on-top', 'click-through', 'visibility', 'visibility']) {
        await toggle(action('toggle-today-widget-' + name));
      }
      assert.equal(await page.evaluate(() => todayWidgetWindowState.visible), true);
    });

    await t.test('snapshot preference, path and backup dialogs, delayed failure and retry', async () => {
      await category('data');
      await page.waitForFunction(() => dataBackupOverview?.automatic && !dataBackupOverviewPending);
      const automatic = action('toggle-auto-snapshots');
      await toggle(automatic);
      const prefs = JSON.parse(await fs.readFile(path.join(profile, 'automatic-backup-preferences.json'), 'utf8'));
      assert.equal(await checked(automatic), String(prefs.enabled));
      await choice('recently-deleted-retention', 7);
      await action('choose-global-note-dir').click();
      await action('reset-global-note-dir').waitFor();
      assert.equal(await page.locator('[data-global-note-dir]').textContent(), profile);
      await action('reset-global-note-dir').click();
      await focused(action('choose-global-note-dir'));
      for (const [id, form] of [['open-encrypted-backup', 'encrypted-backup-fields'], ['open-backup-restore', 'backup-restore-fields']]) {
        await action(id).click();
        await page.locator('#' + form).waitFor();
        if (id === 'open-encrypted-backup') {
          await page.locator('#backup-export-password').fill('test-only');
          await page.locator('#backup-export-confirmation').fill('test-only');
        }
        await page.locator('button[type="submit"][form="' + form + '"]').click();
        await page.waitForFunction(() => !dataBackupOperation.busy && dataBackupOperation.message.includes('取消'));
        await page.locator('#overlay .dialog-head [data-action="close-dialog"]').click();
        await focused(action(id));
      }
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('data-backup:automatic');
        globalThis.snapshotCalls = 0;
        ipcMain.handle('data-backup:automatic', (_, enabled) => new Promise((resolve, reject) => {
          globalThis.snapshotCalls++;
          globalThis.finishSnapshot = fail => fail ? reject(new Error('Offline test')) : resolve({ enabled });
        }));
      });
      await automatic.click();
      await category('help');
      await category('data');
      assert.equal(await automatic.isDisabled(), true);
      await automatic.evaluate(el => el.click());
      assert.equal(await app.evaluate(() => snapshotCalls), 1);
      await app.evaluate(() => finishSnapshot(true));
      await page.waitForFunction(() => !automaticSnapshotBusy);
      assert.equal(await checked(automatic), String(prefs.enabled));
      await automatic.click();
      await category('help');
      const input = page.locator('#fbTitle');
      await input.fill('跨栏目保留');
      const handle = await input.elementHandle();
      await app.evaluate(() => finishSnapshot(false));
      await page.waitForFunction(() => !automaticSnapshotBusy);
      assert.ok(await input.evaluate((el, first) => el === first && el === document.activeElement, handle));
      await handle.dispose();
      await category('data');
      assert.equal(await checked(automatic), String(!prefs.enabled));
      assert.equal(await app.evaluate(() => snapshotCalls), 2);
    });

    await t.test('update toggles, validation, schedule, preview clock and work dialog', async () => {
      await category('updates');
      await page.evaluate(() => {
        appUpdateState = { ...appUpdateState, supported: true, status: 'idle', automaticChecks: true, activePrompt: true };
        refreshUpdateSurfaces();
      });
      const auto = page.locator('[data-update-automatic]');
      const prompt = page.locator('[data-update-active-prompt]');
      await auto.press('Space');
      assert.equal(await auto.isDisabled(), true);
      assert.equal(await prompt.isDisabled(), true);
      await app.evaluate(() => finishPreference(true));
      await page.waitForFunction(() => !updatePreferenceInFlight && appUpdateState.preferenceError);
      await focused(auto);
      assert.equal(await checked(auto), 'true');
      await auto.click();
      await app.evaluate(() => finishPreference(false));
      await page.waitForFunction(() => !updatePreferenceInFlight && !appUpdateState.preferenceError);
      assert.equal(await checked(auto), 'false');
      await prompt.click();
      await category('help');
      const input = page.locator('#fbDesc');
      await input.fill('尚未提交的反馈说明');
      const handle = await input.elementHandle();
      await app.evaluate(() => finishPreference(false));
      await page.waitForFunction(() => !updatePreferenceInFlight);
      assert.ok(await input.evaluate((el, first) => el === first && el === document.activeElement, handle));
      await handle.dispose();
      await category('updates');
      assert.equal(await checked(prompt), 'false');
      assert.equal(await app.evaluate(() => preferenceCalls), 3);
      const start = page.locator('#work15-config [name="workStart"]');
      await start.fill('23:59');
      await page.locator('#work15-save-config').click();
      await page.locator('#work15-config [role="alert"]').waitFor();
      assert.equal(await start.inputValue(), '23:59');
      await page.locator('[data-work15="reset"]').click();
      await page.locator('#work15-save-config').click();
      await focused(page.locator('#work15-save-config'));
      await start.fill('08:57');
      await action('time18-clock').click();
      await page.locator('#time18-clock-form [type="submit"]').click();
      await action('time18-clear').waitFor();
      await action('time18-clear').click();
      await focused(action('time18-clock'));
      assert.equal(await page.evaluate(() => loopClockIsPreview()), false);
      assert.equal(await start.inputValue(), '08:57', 'previewing the clock keeps unsaved schedule edits');
      await page.locator('.set [data-work15="toggle"]').click();
      await page.locator('.set [data-work15="unlock-settings"]').click();
      await page.locator('#work15-password').waitFor();
      await page.keyboard.press('Escape');
      await focused(page.locator('.set [data-work15="unlock-settings"]'));
    });

    await t.test('help and feedback retain field identity and draft, no online submission', async () => {
      await category('help');
      if (collapsed) await page.keyboard.press('Control+Shift+l');
      assert.equal(await page.evaluate(() => effectiveTheme()), collapsed ? 'dark' : 'light');
      const input = page.locator('#fbTitle');
      assert.equal(await input.inputValue(), '跨栏目保留');
      const original = await input.elementHandle();
      await input.evaluate(el => el.blur());
      const layers = () => input.evaluate(async el => {
        await Promise.allSettled(el.getAnimations().map(a => a.finished));
        return [el, el.parentElement, el.parentElement.parentElement].map(node => {
          const style = getComputedStyle(node);
          return [style.boxShadow, style.outlineStyle !== 'none' ? style.outline : '',
            ...['Top', 'Right', 'Bottom', 'Left'].map(edge => parseFloat(style['border' + edge + 'Width'])
              ? style['border' + edge + 'Color'] : '')].join(' ');
        });
      });
      const normal = await layers();
      await input.hover();
      const hover = await layers();
      await page.locator('#fbCat').focus();
      await page.keyboard.press('Shift+Tab');
      await focused(input);
      const active = await layers();
      assert.notDeepEqual(active, normal, 'keyboard focus remains visible');
      for (const layer of [...normal, ...hover, ...active]) {
        for (const match of layer.matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?/g)) {
          const [, r, g, b] = match.map(Number);
          assert.ok(Number(match[4] ?? 1) === 0 || g <= r + 10 || g <= b + 10, 'no green input border, outline or shadow ' + layer);
        }
      }
      const question = page.locator('.faq-q[aria-expanded="false"]').first();
      const topic = await question.getAttribute('data-topic');
      await question.press('Enter');
      assert.equal(await page.locator('.faq-q[data-topic="' + topic + '"]').getAttribute('aria-expanded'), 'true');
      await action('open-help-feedback').click();
      await page.locator('#help14-title').fill('反馈窗口草稿');
      await page.locator('[data-action="submit-feedback"]').click();
      await page.locator('#help14-form [aria-invalid="true"]').first().waitFor();
      await page.locator('#help14-category').selectOption({ index: 1 });
      await page.locator('#help14-description').fill('这里是一段只发给离线夹具的测试反馈');
      await page.locator('#help14-confirmed').check();
      await page.locator('[data-action="submit-feedback"]').click();
      await page.getByText('离线测试', { exact: true }).waitFor();
      assert.equal(await page.locator('[data-action="submit-feedback"]').isEnabled(), true);
      await page.locator('#help14-form .dialog-head button').click();
      await focused(action('open-help-feedback'));
      assert.ok(await input.evaluate((node, first) => node === first, original));
      await original.dispose();
      assert.equal(await input.inputValue(), '反馈窗口草稿');
    });

    await verifyObservation(page);
    await t.test('background workspace refresh and fallback render preserve geometry, focus and selection', async () => {
      await category('help');
      await page.locator('#fbTitle').fill('后台刷新前的反馈内容');
      await page.locator('#fbTitle').evaluate(el => el.setSelectionRange(2, 5));
      assert.equal(await scroll(130), 130);
      await page.evaluate(observeSettings);
      await page.evaluate(() => render());
      await verifyObservation(page, true);
      assert.equal(await scroll(), 130);
      await focused(page.locator('#fbTitle'));
      assert.deepEqual(await page.locator('#fbTitle').evaluate(el => [el.value, el.selectionStart, el.selectionEnd]), ['后台刷新前的反馈内容', 2, 5]);
      await category('appearance');
      await setting('theme', 'dark').press('Enter');
      assert.equal(await scroll(100), 100);
      await page.evaluate(observeSettings);
      await page.evaluate(async () => {
        notionWorkspacePending = true;
        await applyNotionWorkspace();
      });
      await verifyObservation(page, true);
      assert.equal(await scroll(), 100);
      await focused(setting('theme', 'dark'));
    });
    await page.locator('.topbar-back-btn').click();
    await page.locator('.task-list-pane').waitFor();
    assert.equal(await page.evaluate(() => state.navCollapsed), collapsed);
    assert.deepEqual(await page.evaluate(() => [state.taskFilter, state.priorityFilter, state.newTaskPriority]), ['all', 'high', 'low']);
    assert.equal(await page.locator('.navigation').evaluate(el => el.getBoundingClientRect().width > 0), !collapsed);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.deepEqual(run.errors, []);
  });
}
