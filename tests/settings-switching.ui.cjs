const assert = require('node:assert/strict');
const { test } = require('node:test');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

const categories = [
  ['tasks', '通用与任务'], ['appearance', '外观'], ['data', '数据与备份'],
  ['updates', '软件更新'], ['help', '帮助与反馈'],
];

test('settings switch in place through the real navigation', { timeout: 45_000 }, async t => {
  assert.equal(process.env.LOOP_UI_TEST_HIDDEN, '1', 'use the guarded hidden-window launch');
  const run = await launchRepository({ tasks: [task('settings-switch', { title: '设置切换回归' })] }, 'settings-switching');
  const { app, page } = run;
  t.after(() => run.close());
  const category = id => page.locator(`.set-nav [data-page="${id}"]`);
  const scrollTop = value => page.locator('.set-body').evaluate((node, value) => {
    if (value !== undefined) node.scrollTop = value;
    return node.scrollTop;
  }, value);
  const checkPage = async id => {
    assert.equal(await page.locator('.set[data-current-settings]').getAttribute('data-current-settings'), id);
    assert.equal(await page.locator('.set-head h2').innerText(), categories.find(([key]) => key === id)[1]);
    assert.deepEqual(await page.locator('.set-nav [aria-current="page"], .set-nav .on')
      .evaluateAll(nodes => nodes.map(node => node.dataset.page)), [id]);
  };
  const checkFocus = async id => assert.equal(await category(id).evaluate(node => (
    document.activeElement === node && node.matches(':focus-visible')
  )), true);
  const confirmCategory = async (id, key = 'Enter') => {
    await category(id).focus();
    await page.keyboard.press(key);
    await checkPage(id);
    await checkFocus(id);
  };

  await page.locator('.navigation [data-action="toggle-settings"]').click();
  await page.waitForFunction(() => document.querySelector('.set[data-current-settings]') &&
    document.querySelector('.navigation').getBoundingClientRect().width === 0 &&
    !document.getAnimations().some(animation => ['--shell-nav-open', 'visibility'].includes(animation.transitionProperty)));
  await checkPage('tasks');
  assert.deepEqual(await page.locator('.set-nav button').allTextContents(), categories.map(([, title]) => title));

  await t.test('all five categories, stable shell, and no entry motion', async () => {
    await page.evaluate(() => {
      const selectors = ['.app', '.topbar', '.navigation', '.workspace', '.set', '.set-nav',
        '.set-body', '[data-settings-document]', ...[...document.querySelectorAll('.set-nav button')]
          .map(button => `.set-nav [data-page="${button.dataset.page}"]`)];
      const nodes = selectors.map(selector => document.querySelector(selector));
      const rail = document.querySelector('.navigation');
      const geometry = () => nodes.slice(3, 8).map(node => node.getBoundingClientRect().x).concat(rail.getBoundingClientRect().width);
      const initial = geometry();
      const motion = [];
      const shifted = [];
      const recordMotion = event => {
        if ((event.target instanceof Element && nodes.includes(event.target)) ||
            event.propertyName === '--shell-nav-open') motion.push(event.propertyName || event.animationName);
      };
      for (const type of ['transitionrun', 'animationstart']) document.addEventListener(type, recordMotion, true);
      let sampling = true;
      function sample() {
        const rects = geometry();
        if (rects.some((value, index) => value !== initial[index])) shifted.push(rects);
        if (sampling) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      const url = location.href;
      const documentRoot = document.documentElement;
      const entry = navigation.currentEntry.key;
      window.readSettingsSwitchEvidence = () => {
        sampling = false;
        for (const type of ['transitionrun', 'animationstart']) document.removeEventListener(type, recordMotion, true);
        return {
          replaced: selectors.filter((selector, index) => document.querySelector(selector) !== nodes[index]),
          motion, shifted,
          route: shellRoute(),
          sameDocument: document.documentElement === documentRoot && location.href === url && navigation.currentEntry.key === entry,
        };
      };
    });
    assert.equal(await scrollTop(120), 120);
    for (const [id] of [...categories.slice(1), categories[0]]) {
      await category(id).click();
      await checkPage(id);
      assert.equal(await scrollTop(), id === 'tasks' ? 120 : 0);
    }
    // Observe beyond the old 220 ms transition, including the first animation frame.
    const evidence = await page.evaluate(() => new Promise(resolve => {
      setTimeout(() => resolve(readSettingsSwitchEvidence()), 270);
    }));
    assert.deepEqual(evidence, { replaced: [], motion: [], shifted: [], route: 'settings', sameDocument: true });
  });

  await t.test('active button no-op, Enter and Space focus, rapid activations', async () => {
    const content = page.locator('[data-settings-document] > *').first();
    const before = await content.elementHandle();
    await category('tasks').click();
    assert.equal(await content.evaluate((node, initial) => node === initial, before), true);
    assert.equal(await scrollTop(), 120);
    await before.dispose();

    await confirmCategory('appearance');
    await confirmCategory('updates', 'Space');
    const sequence = ['data', 'tasks', 'appearance', 'help'];
    const displayed = await page.evaluate(sequence => sequence.map(id => {
      const button = document.querySelector(`.set-nav [data-page="${id}"]`);
      button.focus();
      button.click();
      return document.querySelector('.set[data-current-settings]').dataset.currentSettings;
    }), sequence);
    assert.deepEqual(displayed, sequence);
    await checkPage('help');
    await checkFocus('help');
  });

  await t.test('independent scroll, advanced disclosure and feedback draft', async () => {
    await page.locator('#fbTitle').fill('跨栏目保留的反馈草稿');
    await page.locator('#fbDesc').fill('只在测试数据中输入');
    await category('appearance').click();
    const options = page.locator('.set-adv[data-adv="look"]');
    await options.locator('summary').click();
    assert.equal(await options.getAttribute('open'), '');
    assert.equal(await scrollTop(185), 185);

    await category('tasks').click();
    assert.equal(await scrollTop(), 120);
    await category('help').click();
    assert.equal(await page.locator('#fbTitle').inputValue(), '跨栏目保留的反馈草稿');
    assert.equal(await page.locator('#fbDesc').inputValue(), '只在测试数据中输入');
    await category('appearance').click();
    assert.equal(await options.getAttribute('open'), '');
    assert.equal(await scrollTop(), 185);
  });

  await t.test('refreshed setting buttons and delegated actions remain usable', async () => {
    await page.evaluate(() => {
      const apply = applySetting;
      window.appearanceChanges = 0;
      applySetting = function (...args) {
        if (args[0] === 'font-scale') window.appearanceChanges++;
        return apply(...args);
      };
    });
    await page.locator('[data-setting-button="font-scale"][data-value="large"]').click();
    assert.equal(await page.evaluate(() => state.fontScale), 'large');
    assert.equal(await page.evaluate(() => appearanceChanges), 1);
    const mode = page.locator('[data-action="open-settings-choice"][data-key="knowledge-mode"]');
    await mode.click();
    await page.locator('.prefs-menu').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await mode.evaluate(node => document.activeElement === node), true);

    await category('data').click();
    await page.waitForFunction(() => document.querySelector('[data-backup-overview]')?.textContent.includes('份可用'));
    await page.locator('[data-action="open-encrypted-backup"]').click();
    await page.locator('#encrypted-backup-fields').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#encrypted-backup-fields').waitFor({ state: 'detached' });
  });

  await t.test('pending update preference resolves while another category is active', async () => {
    await app.evaluate(({ ipcMain }) => {
      const channel = 'app-update:set-automatic-checks';
      ipcMain.removeHandler(channel);
      globalThis.settingsUpdateRequests = 0;
      ipcMain.handle(channel, (_event, enabled) => new Promise(resolve => {
        globalThis.settingsUpdateRequests++;
        globalThis.finishSettingsUpdate = state => resolve({ ...state, automaticChecks: enabled });
      }));
    });
    await category('updates').click();
    const original = await page.evaluate(() => ({ ...appUpdateState }));
    const available = { ...original, supported: true, automaticChecks: true, status: 'available', version: '9.8.7', activePrompt: false };
    await page.evaluate(state => { appUpdateState = state; refreshUpdateSurfaces(); }, {
      ...available, status: 'idle', version: '',
    });
    const automatic = page.locator('[data-update-automatic]');
    await automatic.click();
    assert.equal(await automatic.isDisabled(), true);
    assert.equal(await app.evaluate(() => settingsUpdateRequests), 1);

    await category('help').click();
    const help = page.locator('#fbTitle');
    await help.fill('状态刷新期间保留的草稿');
    const input = await help.elementHandle();
    await app.evaluate((_, state) => finishSettingsUpdate(state), available);
    await page.waitForFunction(() => !updatePreferenceInFlight && appUpdateState.version === '9.8.7');
    assert.equal(await help.evaluate((node, original) => node === original && document.activeElement === node, input), true);
    await input.dispose();
    await page.locator('.set-nav-dot').waitFor();
    const updateCard = page.locator('[data-shell-update-detail]');
    assert.equal(await updateCard.count(), 0);

    await category('updates').click();
    assert.equal(await updateCard.getByLabel('更新版本 v9.8.7').count(), 1);
    assert.equal(await automatic.getAttribute('aria-checked'), 'false');
    assert.equal(await automatic.isEnabled(), true);
    assert.equal(await app.evaluate(() => settingsUpdateRequests), 1);
    await page.evaluate(value => { appUpdateState = value; refreshUpdateSurfaces(); }, original);
    assert.equal(await page.locator('.set-nav-dot').isHidden(), true);
  });

  await t.test('normal workspace return and settings re-entry', async () => {
    await page.locator('.topbar-back-btn').click();
    await page.locator('.set[data-current-settings]').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => shellRoute()), 'tasks');
    await page.waitForFunction(() => document.querySelector('.navigation').getBoundingClientRect().width > 0);
    assert.equal(await page.locator('.task-list-pane').count(), 1);
    await page.locator('.navigation [data-action="toggle-settings"]').click();
    await checkPage('updates');
    assert.deepEqual(run.errors, []);
  });
});
