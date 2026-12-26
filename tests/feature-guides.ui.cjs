// Real Electron, with isolated manifests for each upgrade boundary.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';
const root = path.resolve(__dirname, '..');
const version = '0.2.117';
const id = 'quick-force-complete';
const cardSelector = '[data-feature-guide-card]';
const linkSelector = `[data-feature-guide-open="${id}"]`;
const seed = {
  tasks: [
    task('quick', { tags: { today: true } }),
    task('flow', { conclusion: '已有结论', nodes: [{ id: 'open-node', title: '待办节点', status: 'todo', children: [] }] }),
    task('ready', { conclusion: '已完成处理' }),
  ],
};

(async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-guide-test-'));
  const output = process.env.LOOP_REVIEW_OUTPUT;
  if (output) await fs.mkdir(output, { recursive: true });

  async function manifest(version) {
    const directory = path.join(fixture, version);
    await fs.mkdir(directory);
    await fs.symlink(path.join(root, 'app'), path.join(directory, 'app'), 'junction');
    const original = require('../package.json');
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ ...original, version }));
    return directory;
  }

  async function run(name, data, appRoot, verify) {
    const profile = path.join(fixture, name);
    await fs.mkdir(profile, { recursive: true });
    const h = await launchRepository(data, name, '', [], { appRoot, profile });
    const { page, app } = h;
    await page.waitForFunction(() => workspaceLoaded);
    const card = page.locator(cardSelector);
    const prefs = () => page.evaluate(() => structuredClone(state.uiPreferences));
    const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    const quietAbsence = async label => {
      await page.waitForTimeout(1900);
      assert.equal(await card.isVisible(), false, label);
    };
    const ring = name => page.locator(`[data-complete-source="list"][data-task-id="${name}"]`);
    const shot = async (target, name) => {
      if (output) await target.screenshot({ path: path.join(output, name + '.png') });
    };
    const finish = async () => {
      assert.equal(await page.evaluate(() => flushSave()), true);
      return disk();
    };
    try {
      const identity = await app.evaluate(({ app }) => ({
        appRoot: app.getAppPath(), profile: app.getPath('userData'), version: app.getVersion(),
      }));
      assert.equal(identity.appRoot, appRoot || root);
      assert.equal(identity.profile, profile);
      assert.equal(await page.evaluate(() => APP_VERSION), identity.version);
      console.log('Hidden Electron', name, JSON.stringify(identity));
      await verify({ ...h, card, prefs, disk, ring, quietAbsence, shot, finish });
      assert.deepEqual(h.errors, []);
      assert.equal(await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    } finally {
      await h.close();
    }
  }

  const beforeGuide = await manifest('0.2.116');
  const firstGuide = await manifest(version);
  const later = await manifest('0.3.4');
  try {
    await run('fresh', undefined, firstGuide, async ({ prefs, finish, quietAbsence }) => {
      assert.equal((await prefs()).lastSeenAppVersion, version);
      assert.equal((await prefs()).pendingFeatureGuides, undefined);
      await quietAbsence('a fresh empty workspace does not turn first launch into an upgrade');
      const data = await finish();
      assert.deepEqual(data.tasks, []);
      assert.equal(data.uiPreferences.lastSeenAppVersion, version);
      assert.equal(data.uiPreferences.seenFeatureGuides, undefined);
    });

    await run('released', seed, beforeGuide, async ({ prefs, finish, quietAbsence }) => {
      assert.equal((await prefs()).lastSeenAppVersion, '0.2.116');
      assert.equal((await prefs()).pendingFeatureGuides, undefined);
      await quietAbsence('0.2.116 does not ship the guide');
      assert.equal((await finish()).uiPreferences.lastSeenAppVersion, '0.2.116');
    });

    await run('released', undefined, firstGuide, async ({ page, ring, card, prefs, quietAbsence, finish }) => {
      const readiness = page.locator('.journey17-ready');
      if (await page.locator('.topbar-back-btn').isVisible()) await page.locator('.topbar-back-btn').click();
      await page.locator('.navigation [data-value="active"]').click();
      await ring('quick').click();
      await readiness.waitFor();
      assert.equal(await readiness.locator(linkSelector).count(), 0);
      await quietAbsence('the completion check wins the race with the quiet-time card');
      await page.keyboard.press('Escape');
      await card.waitFor();
      assert.deepEqual((await finish()).uiPreferences.pendingFeatureGuides, [id]);
      assert.equal((await prefs()).seenFeatureGuides, undefined);
    });

    await run('released', undefined, firstGuide, async ({ page, prefs, finish, shot, quietAbsence }) => {
      const demo = page.getByRole('dialog', { name: '任务快捷与强制完成' });
      await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
      await page.locator('[data-action="set-settings-page"][data-page="help"]').click();
      const entry = page.locator('[data-feature-guide-help]');
      await entry.press('Enter');
      await demo.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'feature-guide-title');
      await page.keyboard.press('Tab');
      assert.equal(await demo.getByRole('button', { name: '关闭演示' }).evaluate(el => el === document.activeElement), true);
      const fill = demo.locator('.feature-scene-progress');
      assert.equal(await fill.evaluate(el => getComputedStyle(el).animationDuration), '0.45s');
      if (output) {
        await demo.locator('.feature-scene-animated').evaluate(scene => {
          for (const animation of scene.getAnimations({ subtree: true })) {
            animation.pause();
            animation.currentTime = 650;
          }
        });
        await shot(demo, 'hold-light');
      }
      await demo.getByRole('button', { name: /Shift/ }).click();
      await shot(demo, 'shift-light');
      const keepNodes = await page.evaluate(() => JSON.stringify(state.tasks.find(task => task.id === 'flow').nodes));
      await demo.getByRole('button', { name: '知道了' }).press('Enter');
      assert.equal(await entry.evaluate(el => el === document.activeElement), true);
      const data = await finish();
      assert.equal(data.uiPreferences.seenFeatureGuides[id].reason, 'acknowledged');
      assert.equal(data.uiPreferences.seenFeatureGuides[id].version, version);
      assert.equal(data.uiPreferences.pendingFeatureGuides, undefined);
      assert.equal(data.tasks.find(task => task.id === 'flow').status, 'active');
      assert.equal(await page.evaluate(() => JSON.stringify(state.tasks.find(task => task.id === 'flow').nodes)), keepNodes);
      const learned = (await prefs()).seenFeatureGuides[id];

      await page.evaluate(() => { state.theme = 'dark'; state.fontScale = 'largest'; render(); });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await entry.click();
      await demo.waitFor();
      await demo.getByRole('button', { name: /Shift/ }).press('Enter');
      assert.equal(await demo.locator('.feature-scene-animated').isVisible(), false);
      assert.match(await demo.locator('.feature-scene:not(.feature-scene-animated)').innerText(), /任务已完成.*未完成/s);
      assert.equal(await demo.locator('[data-feature-guide-replay]').isVisible(), false);
      await shot(demo, 'shift-dark-reduced-motion');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-feature-guide-help]').evaluate(el => el === document.activeElement), true);
      assert.deepEqual((await finish()).uiPreferences.seenFeatureGuides[id], learned);
      await quietAbsence('manual replay preserves the learned record');
    });

    await run('released', undefined, later, async ({ page, ring, prefs, quietAbsence }) => {
      assert.equal((await prefs()).lastSeenAppVersion, '0.3.4');
      assert.equal((await prefs()).pendingFeatureGuides, undefined);
      if (await page.locator('.topbar-back-btn').isVisible()) await page.locator('.topbar-back-btn').click();
      await page.locator('.navigation [data-value="active"]').click();
      await ring('quick').click();
      assert.equal(await page.locator(`.journey17-ready ${linkSelector}`).count(), 0);
      await page.keyboard.press('Escape');
      await quietAbsence('a later version does not reintroduce a learned guide');
    });

    await run('legacy', seed, firstGuide, async ({ page, card, prefs, quietAbsence, shot, finish }) => {
      assert.deepEqual((await prefs()).pendingFeatureGuides, [id], 'a database without either preference is an upgrade');
      await page.evaluate(() => { brief21BeginEdit('quick:conclusion'); });
      const field = page.locator('[data-brief21-key="quick:conclusion"]');
      await page.waitForFunction(() => document.activeElement?.dataset.brief21Key === 'quick:conclusion');
      await quietAbsence('focused text editing defers the guide');
      assert.equal(await field.evaluate(el => el === document.activeElement), true);
      await field.dispatchEvent('compositionstart', { data: 'ren' });
      await field.blur();
      await quietAbsence('ongoing IME composition defers the guide even after focus changes');
      await field.dispatchEvent('compositionend', { data: '任务' });

      await page.locator('.tb-cmdk').click();
      await page.locator('.command-palette').waitFor();
      await quietAbsence('the existing overlay takes priority');
      await page.keyboard.press('Escape');

      const row = page.locator('.task-select[data-task-id="quick"]');
      await row.click({ button: 'right' });
      await page.locator('.task-context-menu').waitFor();
      await quietAbsence('the right-click menu takes priority');
      await page.keyboard.press('Escape');

      await page.evaluate(() => { state.taskFocus = true; render(); });
      await quietAbsence('task focus mode defers the guide');
      await page.evaluate(() => { state.taskFocus = false; state.taskPane = 'notes'; render(); workbenchSetFocus(true); });
      assert.equal(await page.locator('body.wb-focus').count(), 1);
      await quietAbsence('note focus mode defers the guide');
      await page.evaluate(() => {
        workbenchSetFocus(false);
        state.taskPane = 'flow';
        state.knowledgeDraftPrompt = { taskId: 'quick', mode: 'delete-task' };
        render();
      });
      await quietAbsence('an existing draft confirmation defers the guide');
      await page.evaluate(() => {
        state.knowledgeDraftPrompt = null;
        state.taskFilter = 'today';
        appUpdateState = normalizeAppUpdateState({ status: 'available', supported: true, version: '0.3.0' });
        render();
      });
      const updater = page.locator('#updatePromptHost .upd-prompt');
      await updater.waitFor();
      await quietAbsence('the update card owns the bottom-right slot');
      await updater.locator('[data-update-prompt-action="snooze"]').first().click();
      const started = Date.now();
      await page.evaluate(() => { globalThis.guideTestFocus = document.activeElement; });
      await card.waitFor();
      assert.ok(Date.now() - started >= 1500, 'the quiet period restarts after the blocker clears');
      assert.equal(await page.evaluate(() => document.activeElement === guideTestFocus), true);
      assert.equal(await page.locator('#overlay > *').count(), 0);
      await card.locator('[data-feature-guide-step="1"][aria-pressed="true"]').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement === guideTestFocus), true);
      await shot(card, 'fallback-today');
      await card.getByRole('button', { name: '关闭新功能提示' }).click();
      assert.equal((await finish()).uiPreferences.seenFeatureGuides[id].reason, 'dismissed');
    });

    await run('race', seed, firstGuide, async ({ page, card, ring, prefs, quietAbsence }) => {
      await page.evaluate(() => { state.taskFilter = 'done'; render(); });
      await quietAbsence('the fallback requires an in-progress task in the workbench');
      await page.evaluate(() => { state.taskFilter = 'all'; render(); });
      await card.waitFor();
      if (await page.locator('.topbar-back-btn').isVisible()) await page.locator('.topbar-back-btn').click();
      await page.locator('.navigation [data-value="active"]').click();
      await ring('quick').click();
      await page.locator('.journey17-ready').waitFor();
      await quietAbsence('readiness supersedes the visible fallback');
      await page.keyboard.press('Escape');
      await card.waitFor();
      assert.equal(await card.count(), 1, 'the same card resumes after readiness closes');
      assert.deepEqual((await prefs()).pendingFeatureGuides, [id]);
    });

    await run('used', {
      ...seed, uiPreferences: { lastSeenAppVersion: '0.2.116' },
    }, later, async ({ page, ring, prefs, finish, quietAbsence }) => {
      assert.deepEqual((await prefs()).pendingFeatureGuides, [id], 'skip-version upgrade includes the first guide');
      await ring('ready').click();
      await page.waitForFunction(() => state.tasks.find(task => task.id === 'ready').status === 'done');
      await page.waitForFunction(() => pendingTaskCompletions.size === 0);
      assert.equal((await prefs()).seenFeatureGuides, undefined, 'ordinary completion does not teach the shortcut');

      await page.evaluate(() => { globalThis.originalFlushSave = flushSave; flushSave = async () => false; });
      await ring('flow').click({ modifiers: ['Shift'] });
      await page.waitForFunction(() => document.body.textContent.includes('任务状态保存失败'));
      assert.equal(await page.evaluate(() => state.tasks.find(task => task.id === 'flow').status), 'active');
      assert.equal((await prefs()).seenFeatureGuides, undefined, 'failed save leaves the guide pending');
      await page.evaluate(() => { flushSave = originalFlushSave; });

      await ring('flow').click({ modifiers: ['Shift'] });
      await page.waitForFunction(id => state.uiPreferences.seenFeatureGuides?.[id]?.reason === 'used', id);
      const data = await finish();
      assert.equal(data.tasks.find(task => task.id === 'flow').status, 'done');
      assert.equal(data.tasks.find(task => task.id === 'flow').nodes[0].status, 'todo');
      assert.equal(data.uiPreferences.pendingFeatureGuides, undefined);
      assert.equal(data.uiPreferences.seenFeatureGuides[id].version, '0.3.4');
      await quietAbsence('successful use prevents the automatic card');
    });

    console.log('PASS real version fixtures, rollout and restart, modal priority, DND recovery, saved-use gating, help replay, reduced motion');
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
