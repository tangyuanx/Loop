const assert = require('node:assert/strict');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
process.env.LOOP_UI_TEST_HIDDEN = '1';

const node = (id, children = []) => ({ id, title: id, children, note: '保留记录', conclusion: '保留结论' });
const data = {
  uiPreferences: { lastSeenAppVersion: require('../package.json').version },
  tasks: [
    task('source', { nodes: [node('branch', [node('child')]), node('remain')], nextActionNodeIds: ['child', 'remain'] }),
    task('target', { nodes: [node('parent')] }),
    task('quick', { captureSource: 'today-widget', notes: 'first\n- [ ] second\nthird' }),
  ],
};

(async () => {
  const run = await launchRepository(data, 'work-actions');
  const { page, app } = run;
  try {
    page.on('pageerror', error => console.error(error));
    page.on('console', message => { if (message.type() === 'error') run.errors.push(message.text()); });
    await resizeRepositoryWindow(app, page, 1024, 768);
    const action = name => page.locator(`[data-action="${name}"]`).first();
    const form = page.locator('#work-form');
    const pick = (name, value) => form.locator(`[name="${name}"]`).selectOption(value);
    const submit = async () => {
      await form.locator('[type=submit]').click();
      await form.waitFor({ state: 'detached' });
    };
    const undo = async () => {
      await action('undo-work-action').click();
      await action('undo-work-action').waitFor({ state: 'detached' });
    };
    const menu = async name => {
      const row = page.locator('.flow-row[data-node-id="branch"]');
      await row.locator('.flow-node-main').hover();
      await row.locator('[data-action=open-node-operations]').click();
      await action(name).click();
    };
    const read = id => page.evaluate(id => state.tasks.find(item => item.id === id), id);
    await page.locator('.task-select[data-task-id=source]').click();
    await menu('transfer-node');
    await pick('target', 'target');
    await pick('parent', 'parent');
    await submit();
    const target = await read('target');
    assert.deepEqual(target.nextActionNodeIds, ['child']);
    assert.equal(target.nodes[0].children[0].children[0].taskId, 'target');
    assert.deepEqual((await read('source')).nextActionNodeIds, ['remain']);
    await undo();
    assert.equal((await read('target')).nodes[0].children.length, 0);
    await menu('promote-node');
    await submit();
    const linked = (await read('source')).nodes[0].linkedTaskId;
    assert.equal((await read(linked)).nodes[0].parentId, null);
    assert.equal((await read(linked)).conclusion, '保留结论');
    await undo();
    assert.equal((await read('source')).nodes[0].children[0].title, 'child');
    await page.evaluate(() => { state.quickInboxOpen = true; state.activeTaskId = 'quick'; render(); });
    await action('organize-text').click();
    await pick('mode', 'flow');
    await pick('target', 'target');
    await submit();
    assert.deepEqual((await read('target')).nodes.map(item => item.title), ['parent', 'first', 'second', 'third']);
    await undo();
    await action('organize-text').click();
    await pick('mode', 'note');
    await submit();
    const doc = await page.evaluate(() => state.knowledgeDocuments.at(-1));
    assert.equal(doc.creatorTaskId, '');
    assert.equal(doc.notes, data.tasks[2].notes);
    await undo();
    await page.keyboard.press('Control+k');
    const search = page.locator('.command-search input');
    await search.fill('追加记录');
    await search.press('Enter');
    await pick('target', 'target');
    await form.locator('textarea').fill('进展记录');
    await submit();
    assert.equal((await read('target')).hypothesis, '进展记录');
    assert.equal((await read('target')).history[0][1], '追加任务进展');
    assert.equal(await page.evaluate(() => state.activeTaskId), 'quick');
    await undo();
    assert.equal((await read('target')).hypothesis, '');
    await page.keyboard.press('Control+k');
    await search.fill('最近工作');
    await search.press('Enter');
    await form.locator('[data-resume]').filter({ hasText: 'source' }).first().click();
    await page.waitForFunction(() => state.activeTaskId === 'source');
    assert.deepEqual(run.errors, []);
    console.log('Work actions hidden Electron checks passed');
  } catch (error) {
    console.error(await page.locator('body').innerText().then(text => text.slice(-480)));
    throw error;
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
