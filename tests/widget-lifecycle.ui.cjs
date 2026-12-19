const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { _electron: electron } = require('../tools/guarded-electron.cjs');
const { closeRepositoryApp, launchRepository, task } = require('./electron-ui-helpers.cjs');
const evidence = path.resolve(process.env.LOOP_WIDGET_LIFECYCLE_QA_DIR || '.local-review/frontend-remediation/stage-07/lifecycle');

(async () => {
  await fs.mkdir(evidence, { recursive: true });
  const run = await launchRepository({ tasks: [task('draft-record', { title: '尚未改名', captureSource: 'today-widget' })] }, 'widget-lifecycle');
  const background = process.env.LOOP_UI_TEST_HIDDEN === '1';
  const report = { profile: run.profile };
  let second;
  try {
    const widget = run.app.windows().find(p => p.url().endsWith('/today-widget.html')) || await run.app.waitForEvent('window', { timeout: 10000 });
    await widget.locator('.today-widget').waitFor();
    const nativeState = instance => instance.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/today-widget.html'));
      return { visible: window.isVisible(), topmost: window.isAlwaysOnTop() };
    });
    await run.page.evaluate(async () => {
      await personalTaskTrack.todayWidget.hide();
    });
    assert.equal((await nativeState(run.app)).visible, false);
    await run.page.evaluate(async () => {
      await personalTaskTrack.todayWidget.show();
      await personalTaskTrack.todayWidget.setPreferences({ fadeMode: 'ultra' });
    });
    assert.deepEqual(await nativeState(run.app), { visible: !background, topmost: !background });
    await widget.locator('[data-widget-type="quick"]').click();
    await widget.locator('#widget-capture').fill('主窗关闭后仍保留的速记\n完整详情');
    await widget.locator('[data-widget12="edit"]').focus();
    await widget.keyboard.press('Enter');
    await widget.locator('#widget-title-input').fill('退出后待确认的改名草稿');
    if (background) {
      await closeRepositoryApp(run.app);
    } else {
      const closed = run.app.waitForEvent('close', { timeout: 15000 });
      await run.app.evaluate(({ BrowserWindow }) => {
        // Reply before native close can end the evaluation transport.
        setTimeout(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html')).close(), 0);
        return true;
      }).catch(() => {});
      await closed;
    }
    report.appExited = true;
    report.actualMainCloseExited = !background;

    const root = path.resolve(__dirname, '..');
    const env = { ...process.env, LOOP_USER_DATA_DIR: run.profile };
    delete env.ELECTRON_RUN_AS_NODE;
    second = await electron.launch({ executablePath: require('electron'), args: [root, ...(background ? ['--loop-ui-test-hidden'] : [])], cwd: root, env });
    await second.firstWindow({ timeout: 10000 });
    let restored;
    for (let attempt = 0; attempt < 100 && !restored; attempt++) {
      restored = second.windows().find(p => p.url().endsWith('/today-widget.html'));
      if (!restored) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(restored, 'the real widget reopens after restarting this profile');
    await restored.locator('#widget-title-input').waitFor();
    await restored.locator('.today-widget.fade-ultra').waitFor();
    assert.deepEqual(await nativeState(second), { visible: !background, topmost: !background });
    assert.equal(await restored.locator('#widget-title-input').inputValue(), '退出后待确认的改名草稿');
    assert.equal(await restored.locator('#widget-capture').inputValue(), '主窗关闭后仍保留的速记\n完整详情');
    await restored.locator('#widget-title-input').focus();
    await restored.keyboard.press('Escape');
    report.captureAndRenameRestored = true;
    report.complete = true;
    console.log(background ? 'PASS background app exit and restart restore capture and uncommitted rename' : 'PASS actual main close exits app; restart restores capture and uncommitted rename');
  } catch (error) { report.failure = error.stack; throw error; }
  finally {
    await fs.writeFile(path.join(evidence, 'results.json'), JSON.stringify(report, null, 2));
    try { if (second) await closeRepositoryApp(second, { force: Boolean(report.failure) }); }
    finally { await run.close({ force: Boolean(report.failure) }); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
