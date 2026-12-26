const wb = require('./workbench-helpers.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('../tools/guarded-electron.cjs');
const { resizeRepositoryWindow } = require('./electron-ui-helpers.cjs');
const { readTaskData } = require('../app/main/storage.cjs');

const root = path.resolve(__dirname, '..');
const exampleTitle = '示例：排查搜索结果为什么跳回旧查询';
const output = process.env.LOOP_REVIEW_OUTPUT;

async function launch(profile) {
  const executable = process.env.LOOP_APP_EXECUTABLE;
  const env = { ...process.env, LOOP_USER_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: executable || require('electron'), args: executable ? [] : [root, "--loop-ui-test-hidden"], cwd: root, env });
  try {
    const isMain = window => window.url().endsWith('/app/renderer/index.html');
    const page = app.windows().find(isMain) || await app.waitForEvent('window', { predicate: isMain, timeout: 20000 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('.app').waitFor();
    await page.waitForFunction(() => workspaceLoaded);
    if (!executable) assert.ok(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())));
    page.setDefaultTimeout(12000);
    const runtime = await app.evaluate(({ app }) => ({ profile: app.getPath('userData'), source: app.getAppPath(), version: app.getVersion() }));
    assert.equal(runtime.profile, profile);
    if (executable) assert.match(runtime.source, /app\.asar$/);
    else assert.equal(runtime.source, root);
    return { app, page, errors, runtime };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function capture(page, name) {
  if (!output) return;
  await fs.mkdir(output, { recursive: true });
  await page.screenshot({ path: path.join(output, `${name}.png`) });
}

async function assertGuide(page) {
  await page.locator('[data-action="open-example-guide"]').click();
  await page.waitForFunction(() => state.taskPane === 'notes' && document.querySelector('.knowledge-pane'));
  const knowledge = await page.evaluate(() => {
    const task = shellActiveTask();
    return {
      title: knowledgeActiveDocument(task).knowledgeNote.title,
      tabs: state.knowledgeWorkspace.tabsByTask[task.id].map(id => knowledgeFindDocument(id).knowledgeNote.title),
      briefOpen: !!brief21Open(task.id),
    };
  });
  assert.deepEqual(knowledge, { title: '排查路线', tabs: ['排查路线', '排查证据', '排查复盘', '功能练习'], briefOpen: false });
}

async function assertImported(page, count) {
  await page.waitForFunction(({ count, exampleTitle }) => state.tasks.length === count
    && shellActiveTask()?.title === exampleTitle && state.taskPane === 'flow', { count, exampleTitle });
  assert.equal(await page.evaluate(() => shellNodeList(shellActiveTask()).length), 20);
  await page.getByRole('button', { name: '隐藏提示' }).waitFor();
}

async function assertEmptyTaskWorkspace(page) {
  await page.getByRole('heading', { name: '从第一项任务开始' }).waitFor();
  assert.equal(await page.locator('.workspace-empty [data-action="add-task"]').count(), 1);
  assert.equal(await page.locator('.workspace-empty [data-action="import-default-example"]').count(), 1);
  assert.equal(await page.locator('#task-results [data-action="import-default-example"]').count(), 0);
  assert.equal((await page.locator('.workspace-empty-prompt').innerText()).replace(/\s+/g, ' ').trim(),
    '从第一项任务开始 新建任务 载入示例任务');
}

async function assertExampleFocus(page) {
  const create = page.locator('.workspace-empty [data-action="add-task"]');
  const preview = page.locator('.workspace-empty [data-action="import-default-example"]');
  await create.focus();
  await page.keyboard.press('Tab');
  assert.equal(await preview.evaluate(element => document.activeElement === element), true);
  const style = await preview.evaluate(element => {
    const s = getComputedStyle(element);
    return { outline: s.outlineColor, outlineWidth: s.outlineWidth, outlineStyle: s.outlineStyle, border: s.borderColor, shadow: s.boxShadow };
  });
  assert.notEqual(style.outlineStyle, 'none');
  assert.ok(parseFloat(style.outlineWidth) > 0);
  for (const color of JSON.stringify(style).match(/rgba?\([^)]*\)/g) || []) {
    const [r, g, b] = color.match(/[\d.]+/g).map(Number);
    assert.ok(!(g > r + 10 && g > b + 10), `focus border is green: ${color}`);
  }
}

async function main() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-cold-start-ui-'));
  let run;
  try {
    run = await launch(profile);
    let { page } = run;
    await assertEmptyTaskWorkspace(page);
    assert.deepEqual(await page.evaluate(() => state.tasks), []);
    assert.equal(await page.evaluate(() => state.onboardingSeeded), false);
    assert.equal(await page.evaluate(() => flushSave()), true);
    assert.deepEqual((await readTaskData(profile)).tasks, []);
    await resizeRepositoryWindow(run.app, page, 1280, 820);
    await assertExampleFocus(page);
    await capture(page, 'cold-start');
    await page.keyboard.press('Enter');
    await assertImported(page, 1);
    assert.equal(await page.evaluate(() => state.taskFilter), 'all');
    assert.equal(await page.evaluate(() => state.activeGroupId), 'group_inbox');
    const [original] = (await readTaskData(profile)).tasks;
    assert.equal(original.sharedAssets.length, 3);
    await resizeRepositoryWindow(run.app, page, 1280, 820);
    await capture(page, 'imported-example');
    await assertGuide(page);
    await capture(page, 'example-guide');
    await page.getByRole('button', { name: '隐藏提示' }).click();
    await page.locator('.navigation [data-value="today"]').click();
    await page.getByRole('heading', { name: '今天暂无待办' }).waitFor();
    assert.deepEqual(await page.evaluate(() => filteredTasks().map(task => task.id)), []);
    assert.equal(await page.locator('.workspace-empty [data-action="import-default-example"]').count(), 0);

    await require('./workbench-helpers.cjs').openTrash(page);
    await page.getByRole('heading', { name: '最近没有删除的内容' }).waitFor();
    assert.equal(await page.locator('[data-recovery26="purge-page-all"]').count(), 0);
    await page.locator('.navigation [data-value="active"]').click();
    await page.locator('.task-select').click();
    assert.equal(await page.locator('.ex-banner').count(), 0);
    await page.locator('[data-action="open-task-menu"]').click();
    await page.getByRole('menuitem', { name: '删除任务…', exact: true }).click();
    await page.getByRole('button', { name: '移到最近删除', exact: true }).click();
    await assertEmptyTaskWorkspace(page);
    await assertExampleFocus(page);
    await capture(page, 'empty-light');
    await wb.setTheme(page, 'dark');
    await assertExampleFocus(page);
    await capture(page, 'empty-dark');
    await page.locator('.navigation [data-value="today"]').click();
    await page.getByRole('heading', { name: '今天暂无待办' }).waitFor();
    await page.locator('.workspace-empty [data-action="import-default-example"]').waitFor();
    await page.locator('.navigation [data-value="active"]').click();
    assert.equal(await page.evaluate(() => flushSave()), true);
    assert.deepEqual(run.errors, []);
    await run.app.close();
    run = null;

    run = await launch(profile);
    page = run.page;
    await assertEmptyTaskWorkspace(page);
    const restarted = await readTaskData(profile);
    assert.equal(restarted.onboardingSeeded, true);
    assert.deepEqual(restarted.tasks, []);
    assert.ok(restarted.uiPreferences.dismissedExampleBanners.includes(original.id));
    await page.locator('.workspace-empty [data-action="import-default-example"]').click();
    await assertImported(page, 1);
    await assertGuide(page);

    await page.locator('.navigation [data-action="toggle-settings"]').click();
    await page.locator('[data-action="set-settings-page"][data-page="help"]').click();
    await page.getByRole('button', { name: '载入示例任务', exact: true }).click();
    await assertImported(page, 2);

    await page.locator('[data-action="open-combined-filter"]').click();
    assert.equal(await page.locator('.filter-menu [data-action="import-default-example"]').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('.navigation [data-action="toggle-settings"]').click();
    await page.locator('.set-nav [data-page="data"]').click();
    await page.locator('.set [data-action="import-default-example"]').click();
    await assertImported(page, 3);

    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    const palette = page.locator('.command-palette');
    await palette.getByRole('combobox').fill('>经典示例');
    await palette.getByRole('option', { name: /载入经典示例任务（#127）/ }).click();
    await assertImported(page, 4);
    await page.locator('.navigation').getByRole('button', { name: '未分组', exact: true }).click();
    await page.getByRole('heading', { name: '「未分组」还没有任务' }).waitFor();
    await page.locator('.navigation [data-action="select-nav-group"][data-group-id="group_inbox"]').click();
    await page.waitForFunction(() => state.activeGroupId === 'group_inbox' && filteredTasks().length === 4);
    assert.equal(await page.evaluate(() => flushSave()), true);
    const final = await readTaskData(profile);
    const ids = final.tasks.map(task => task.id);
    assert.equal(new Set([original.id, ...ids]).size, 5);
    for (const id of ids) {
      assert.equal(final.knowledgeWorkspace.tabsByTask[id].length, 4);
      assert.equal(final.knowledgeDocuments.filter(note => note.creatorTaskId === id).length, 3);
    }
    assert.ok(final.knowledgeDocuments.some(note => note.id === original.id), 'recently deleted keeps the original guide draft');
    assert.deepEqual(run.errors, []);
    console.log('Verified empty first launch, example import, deletion, restart and four manual entry points.', run.runtime);
  } finally {
    await run?.app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
