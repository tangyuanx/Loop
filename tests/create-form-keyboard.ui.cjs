const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

(async () => {
  const run = await launchRepository({ taskGroups: [{ id: 'work', title: '工作组', order: 1 }], tasks: [task('original', {
    nodes: [{ id: 'parent', title: '折叠分支', status: 'todo', collapsed: true, children: [
      { id: 'node', title: '已有处理节点', status: 'todo', children: [] },
    ] }],
  })] }, 'create-form-keyboard');
  const { app, page, profile, errors } = run;
  const form = page.locator('#create-form');
  const title = form.locator('#create-title');
  const description = form.locator('#create-description');
  const open = () => page.locator('[data-action="add-task"]').click();
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8')).tasks;
  const count = () => page.evaluate(() => state.tasks.length);
  const background = process.env.LOOP_UI_TEST_HIDDEN === '1';
  const recoveryOutcome = async request => app.evaluate(async ({ BrowserWindow, ipcMain }, request) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/index.html'));
    return new Promise((resolve, reject) => {
      const channel = 'knowledge-recovery:flush-complete';
      const timer = setTimeout(() => {
        ipcMain.removeListener(channel, receive);
        reject(Error('No renderer quit response'));
      }, 5000);
      function receive(event, outcome, receivedRequest) {
        if (event.sender !== window.webContents || receivedRequest !== request) return;
        clearTimeout(timer);
        ipcMain.removeListener(channel, receive);
        resolve(outcome);
      }
      ipcMain.on(channel, receive);
      window.webContents.send('knowledge-recovery:flush-and-quit', false, request);
    });
  }, request);
  const quit = () => app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/index.html')).close();
  });
  try {
    await page.evaluate(() => flushSave());
    await app.evaluate(({ dialog }, temporaryTaskDataPrefix) => {
      const fs = process.mainModule.require('node:fs/promises');
      const open = fs.open;
      globalThis.createWriteMode = 'normal';
      fs.open = async (filename, ...options) => {
        if (String(filename).startsWith(temporaryTaskDataPrefix)) {
          if (globalThis.createWriteMode === 'fail') throw Object.assign(Error('simulated disk failure'), { code: 'ENOSPC' });
          if (globalThis.createWriteMode === 'wait') await new Promise(resolve => { globalThis.releaseCreateWrite = resolve; });
        }
        return open(filename, ...options);
      };
      globalThis.createQuitPrompts = [];
      dialog.showMessageBox = async (_parent, options) => {
        globalThis.createQuitPrompts.push(options);
        const response = await new Promise(resolve => { globalThis.answerCreateQuit = resolve; });
        return { response };
      };
    }, path.join(profile, 'task-data.json.tmp-'));

    const locate = page.locator('[data-action="open-flow-options"]');
    const hiddenNode = page.locator('.node-title[data-node-id="node"]');
    assert.equal(await hiddenNode.isVisible(), false);
    await page.keyboard.press('ControlOrMeta+f');
    const query = page.locator('#flow-locator-query');
    await query.fill('已有');
    await query.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.nodeId), 'node');
    await page.keyboard.press('Escape');
    await hiddenNode.waitFor({ state: 'hidden' });
    assert.equal(await locate.evaluate(el => document.activeElement === el), true);

    const originalGroup = await page.evaluate(() => shellActiveTask().groupId);
    await page.locator('[data-action="open-task-menu"]').click();
    await page.getByRole('menu', { name: '任务操作' }).getByRole('menuitem', { name: '移动到分组…' }).click();
    const moveMenu = page.getByRole('menu', { name: '移动到分组' });
    await moveMenu.getByRole('menuitemradio', { name: '工作组' }).press('Escape');
    await moveMenu.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => shellActiveTask().groupId), originalGroup, 'dismissing the group menu keeps the current group');

    assert.equal(await page.evaluate(() => document.activeElement?.dataset.action), 'open-task-menu');
    const taskButton = page.locator('[data-task-row="original"] .task-select');
    const openMove = async () => {
      await taskButton.press('Shift+F10');
      await page.keyboard.press('End');
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.manage24), 'task-move-menu');
      await page.keyboard.press('ArrowRight');
      await moveMenu.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-checked')), 'true');
    };
    await openMove();
    await page.keyboard.press('Escape');
    assert.equal(await taskButton.evaluate(button => document.activeElement === button), true);
    await openMove();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.groupId), 'work');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.groupId), 'group_ungrouped');
    await page.keyboard.press('ArrowDown');
    await app.evaluate(() => { globalThis.createWriteMode = 'fail'; });
    await page.keyboard.press('Enter');
    await moveMenu.getByText('移动未保存，请重试').waitFor();
    assert.equal(await page.evaluate(() => shellActiveTask().groupId), originalGroup);
    assert.equal(await page.locator('[data-manage24="undo-move"]').count(), 0);
    await app.evaluate(() => { globalThis.createWriteMode = 'normal'; });
    await page.keyboard.press('Enter');
    await moveMenu.waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => [state.activeGroupId, shellActiveTask().groupId]), ['group_all', 'work']);
    await page.waitForFunction(() => document.activeElement?.matches('[data-task-row="original"] .task-select'));
    await page.locator('[data-manage24="undo-move"]').press('Enter');
    await page.locator('[data-manage24="undo-move"]').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => shellActiveTask().groupId), originalGroup);

    await open();
    await title.fill('新建任务重试');
    await title.press('Shift+Enter');
    assert.equal(await count(), 1);
    await title.dispatchEvent('compositionstart');
    await title.press('Enter');
    assert.equal(await count(), 1);
    await title.dispatchEvent('compositionend');
    await form.locator('[data-entry16="date"]').click();
    await form.locator('#create-deadline').press('Enter');
    assert.equal(await count(), 1, 'the date control does not submit the form');
    assert.equal(await form.getAttribute('aria-busy'), null);
    await description.fill('第一行');
    await description.press('End');
    await description.press('Enter');
    await page.keyboard.insertText('第二行');
    await description.press('Shift+Enter');
    await page.keyboard.insertText('第三行');
    assert.equal(await description.inputValue(), '第一行\n第二行\n第三行');
    await description.press('Escape');
    await form.waitFor({ state: 'detached' });
    await open();
    assert.equal(await description.inputValue(), '第一行\n第二行\n第三行');
    await form.getByText('已恢复上次草稿').waitFor();

    await app.evaluate(() => { globalThis.createWriteMode = 'fail'; });
    await title.evaluate(el => { el.focus(); el.setSelectionRange(1, 3); });
    await title.press('Enter');
    await form.getByRole('button', { name: '重试保存' }).waitFor();
    assert.match(await form.locator('footer [role="status"]').innerText(), /未能保存/);
    assert.equal(await title.inputValue(), '新建任务重试');
    assert.deepEqual(await title.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 1, 3]);
    assert.equal(await count(), 1);
    assert.equal((await disk()).length, 1);
    await app.evaluate(() => { globalThis.createWriteMode = 'normal'; });
    await page.evaluate(() => flushSave());
    assert.equal((await disk()).length, 1, 'unrelated saves cannot publish the failed creation');

    await title.fill('修改后创建');
    await app.evaluate(() => { globalThis.createWriteMode = 'wait'; });
    await title.press('Enter');
    await page.waitForFunction(() => document.querySelector('#create-form')?.getAttribute('aria-busy') === 'true');
    await title.press('Enter');
    await title.press('Escape');
    assert.ok(await form.isVisible());
    assert.equal(await count(), 1);
    if (background) assert.equal(await recoveryOutcome(1001), 'create-saving');
    else {
      await quit();
      assert.ok(await page.evaluate(() => personalTaskTrack.windowControls.getState()));
    }
    assert.equal(await app.evaluate(() => globalThis.createQuitPrompts.length), 0);
    await app.evaluate(() => {
      if (typeof globalThis.releaseCreateWrite !== 'function') throw Error('the disk write is not waiting');
      globalThis.createWriteMode = 'normal';
      globalThis.releaseCreateWrite();
    });
    await form.waitFor({ state: 'detached' });
    assert.equal(await count(), 2);
    assert.equal((await disk()).filter(task => task.title === '修改后创建').length, 1);

    await open();
    await form.getByRole('button', { name: '速记', exact: true }).click();
    assert.equal(await form.locator('.entry16-submit').innerText(), '保存速记');
    await title.fill('主窗口速记');
    await title.press('ControlOrMeta+Enter');
    await form.waitFor({ state: 'detached' });
    assert.equal((await disk()).filter(task => task.title === '主窗口速记' && task.captureSource === 'today-widget').length, 1);

    await open();
    await form.locator('[data-entry16="group"]').click();
    await form.getByRole('button', { name: '工作组', exact: true }).click();
    await form.locator('[data-entry16="today"]').click();
    await form.locator('[data-entry16="more"]').click();
    await form.locator('[data-entry16="blocked"]').click();
    await form.locator('[data-entry16="later"]').click();
    await form.locator('[data-entry16="date"]').click();
    await form.locator('#entry16-section').getByRole('button', { name: '下周一', exact: true }).click();
    await title.fill('连续创建第一条');
    await form.getByRole('button', { name: '创建并继续' }).click();
    await form.getByText(/已创建「连续创建第一条」/).waitFor();
    assert.equal(await title.inputValue(), '');
    assert.equal(await form.locator('[data-entry16="today"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await form.locator('[data-entry16="blocked"]').isVisible(), false);
    await form.locator('[data-entry16="more"]').click();
    assert.equal(await form.locator('[data-entry16="blocked"]').getAttribute('aria-pressed'), 'false');
    await title.fill('连续创建第二条');
    await form.getByRole('button', { name: '创建并继续' }).click();
    await form.getByText(/已创建「连续创建第二条」/).waitFor();
    const batch = (await disk()).filter(task => task.title.startsWith('连续创建')).sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans'));
    assert.equal(batch.length, 2);
    assert.ok(batch.every(task => task.groupId === 'work' && task.tags.today));
    const first = batch.find(task => task.title.endsWith('第一条'));
    assert.ok(first.tags.blocked && first.tags.later && first.deadlineAt);
    const second = batch.find(task => task.title.endsWith('第二条'));
    assert.ok(!second.tags.blocked && !second.tags.later && !second.deadlineAt);

    await title.fill('退出时仍未提交');
    await title.press('Escape');
    await form.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => prepareForUpdateInstall()), false);
    assert.equal(await title.inputValue(), '退出时仍未提交');
    await title.press('Escape');
    await form.waitFor({ state: 'detached' });
    if (background) {
      assert.equal(await recoveryOutcome(1002), 'create-draft');
      assert.equal((await disk()).some(task => task.title === '退出时仍未提交'), false);
      assert.deepEqual(errors, []);
      console.log('Create form keyboard passed in hidden Electron: composition, write/retry, duplicate prevention, and renderer quit IPC outcomes. Native quit confirmation requires a desktop.');
      return;
    }
    await quit();
    // A user can take longer to answer than the normal recovery flush timeout.
    await new Promise(resolve => setTimeout(resolve, 2200));
    assert.deepEqual(await app.evaluate(() => globalThis.createQuitPrompts[0]?.buttons), ['返回编辑', '放弃并退出']);
    await app.evaluate(() => globalThis.answerCreateQuit(0));
    await title.waitFor();
    assert.equal(await title.inputValue(), '退出时仍未提交');
    assert.equal((await disk()).length, 5);
    assert.deepEqual(errors, []);

    await quit();
    const closed = app.waitForEvent('close', { timeout: 10000 });
    await app.evaluate(async () => {
      const deadline = Date.now() + 5000;
      while (globalThis.createQuitPrompts.length < 2 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (globalThis.createQuitPrompts.length < 2) throw Error('no confirmation on second quit');
      globalThis.answerCreateQuit(1);
    });
    await closed;
    assert.equal((await disk()).some(task => task.title === '退出时仍未提交'), false);
    console.log('Create form keyboard passed: explicit and modified Enter, composition guard, failed write/retry without a phantom task, duplicate prevention, real quit handshake and draft retention/discard.');
  } finally {
    // Only the isolated fixture can be force-closed. This prevents a failed
    // assertion from leaving a synthetic confirmation waiting for an answer.
    if (!page.isClosed()) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
