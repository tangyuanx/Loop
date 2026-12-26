const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('../tools/guarded-electron.cjs');
const { assertElectronStartupAllowed } = require('../tools/electron-startup-guard.cjs');

async function closeRepositoryApp(app, { force = false } = {}) {
  if (!force || !app.windows().length) return app.close();
  // A failed test may have intentionally stalled a write or quit confirmation.
  // Exit only this isolated fixture, before Playwright disposes its inspector.
  const closed = app.waitForEvent('close', { timeout: 5000 });
  const requestingExit = app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); });
  await Promise.all([closed, requestingExit.catch(() => {})]);
  await app.assertHiddenWindowAudit?.();
}

async function launchRepository(data, name = 'repository', executablePath = '', launchArgs = [], options = {}) {
  const root = options.appRoot || path.resolve(__dirname, '..');
  await assertElectronStartupAllowed(path.resolve(__dirname, '..'));
  const profile = options.profile || await fs.mkdtemp(path.join(os.tmpdir(), `loop-${name}-`));
  const cleanProfile = () => options.profile ? Promise.resolve() : fs.rm(profile, { recursive: true, force: true });
  if (data) await fs.writeFile(path.join(profile, 'task-data.json'), JSON.stringify({ version: 2, knowledgeSchemaVersion: 1,
    taskFilter: 'all', activeGroupId: 'group_all', ...data }));
  const env = { ...process.env, LOOP_USER_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    const hidden = env.LOOP_UI_TEST_HIDDEN === "1";
    assert.ok(!hidden || !executablePath, "Hidden UI testing uses the development entry");
    const args = executablePath ? launchArgs : [...launchArgs, root, ...(hidden ? ["--loop-ui-test-hidden"] : [])];
    app = await electron.launch({ executablePath: executablePath || require('electron'), args, cwd: root, env });
    const deadline = Date.now() + 15000;
    let page;
    while (!page && Date.now() < deadline) {
      page = app.windows().find(p => p.url().endsWith('/app/renderer/index.html'));
      if (!page) await new Promise(r => setTimeout(r, 100));
    }
    if (!page && process.env.LOOP_FLOW_DRAFT_SCENARIO) {
      const process = app.process();
      console.error('FLOW_DRAFT_STARTUP', JSON.stringify({ pid: process.pid, exitCode: process.exitCode,
        signal: process.signalCode, pageUrls: app.windows().map(window => window.url()) }));
    }
    assert.ok(page, 'the real production main window opens');
    page.setDefaultTimeout(10000);
    await page.locator('.app').waitFor();
    await page.waitForFunction(() => typeof workspaceLoaded === 'undefined' || workspaceLoaded || Boolean(protectedWorkspaceAtStartup));
    const readRuntime = () => app.evaluate(({ app, BrowserWindow }, hidden) => ({
      profile: app.getPath('userData'), appPath: app.getAppPath(), version: app.getVersion(), pid: process.pid,
      ...(hidden && { hidden: BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused()) }),
    }), hidden);
    const runtime = await readRuntime().catch(error => {
      // The Node inspector can lose the reply even for this synchronous read.
      // Repeat only the read, on the same process, before checking its identity.
      if (!/(?:^|: )Resulting promise was garbage collected\.?$/.test(error.message)) throw error;
      console.warn('Retrying the Electron runtime read after a lost inspector reply');
      return readRuntime();
    });
    assert.equal(runtime.profile, profile);
    if (executablePath) assert.match(runtime.appPath, /app\.asar$/);
    else assert.equal(runtime.appPath, root);
    if (hidden) assert.equal(runtime.hidden, true, 'background mode keeps the Electron windows hidden and unfocused');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (hidden) console.log('Hidden Loop Electron', JSON.stringify(runtime));
    return { app, page, profile, errors, runtime, async close(options) {
      try { await closeRepositoryApp(app, options); }
      finally { await cleanProfile(); }
    } };
  } catch (error) { await app?.close(); await cleanProfile(); throw error; }
}

const task = (id, fields = {}) => ({ id, title: id, status: 'active', priority: 'medium', order: 1,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), nodes: [], ...fields });

let resizeSequence = 0;
async function resizeRepositoryWindow(app, page, width, height) {
  const sequence = ++resizeSequence;
  await app.evaluate(({ BrowserWindow }, { size, sequence }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/app/renderer/index.html'));
    if (!window) throw new Error('The repository window did not open');
    // Reply to the inspector before native resize events reenter Electron.
    setTimeout(() => {
      window.setSize(...size);
      const nativeSize = window.getSize();
      void window.webContents.executeJavaScript(`globalThis.loopTestWindowResize = ${JSON.stringify({ sequence, nativeSize })}`);
    }, 50);
    return true;
  }, { size: [width, height], sequence }).catch(error => {
    // Windows can discard the inspector reply during a native resize. The
    // renderer acknowledgement below, not that reply, proves this call ran.
    if (!error.message.includes('Resulting promise was garbage collected')) throw error;
  });
  await page.waitForFunction(sequence => globalThis.loopTestWindowResize?.sequence === sequence, sequence);
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    resolve({ nativeSize: globalThis.loopTestWindowResize.nativeSize, viewport: [innerWidth, innerHeight] });
  }))));
}

async function captureHiddenPage(app, file) {
  const name = path.basename(file);
  const png = await app.evaluate(async ({ BrowserWindow }, name) => {
    const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/app/renderer/index.html'));
    if (!main || main.isVisible() || main.isFocused()) throw new Error(`Expected a hidden main window for ${name}`);
    // Electron can capture its hidden surface without the DevTools screenshot path.
    const image = await main.webContents.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty() || main.isVisible() || main.isFocused()) throw new Error(`Hidden capture failed for ${name}`);
    return image.toPNG().toString('base64');
  }, name);
  await fs.writeFile(file, Buffer.from(png, 'base64'));
}

module.exports = { captureHiddenPage, closeRepositoryApp, launchRepository, resizeRepositoryWindow, task };
