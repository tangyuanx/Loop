const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

(async () => {
  const evidence = path.resolve('.local-review/task-details-20261030/ui');
  await fs.mkdir(evidence, { recursive: true });
  const run = await launchRepository({ activeTaskId: 'details', taskGroups: [
    { id: 'work', title: '产品设计', order: 1 },
    { id: 'long', title: '跨团队任务与知识工作空间的长期设计迭代', order: 2 },
  ], tasks: [task('details', { title: '任务详情整理验收', groupId: 'work', description: '保留任务背景与当前处理流。',
    nodes: [{ id: 'node', title: '核对任务属性与真实保存', note: '保留节点记录', children: [] }] })] }, 'task-details');
  const { app, page, errors } = run;
  const dock = page.locator('.brief-h .pdock');
  const field = slot => dock.locator(`[data-slot="${slot}"]`);
  const toggle = page.locator('[data-brief21-toggle]');
  const menu = page.locator('.ws-task-head [data-action="open-task-menu"]');
  const panel = page.locator('.prop-pop');
  const expand = async () => {
    await dock.waitFor();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await page.locator('.brief-rows').waitFor({ state: 'visible' });
  };
  try {
    await resizeRepositoryWindow(app, page, 1280, 820);
    await expand();
    assert.deepEqual(await dock.locator('[data-slot]').evaluateAll(items => items.map(item => item.dataset.slot)),
      ['schedule', 'priority', 'today', 'marks']);
    assert.doesNotMatch(await dock.innerText(), /处理中|已完成/);
    assert.equal(await field('schedule').innerText(), '');
    assert.equal(await field('today').innerText(), '');
    assert.equal(await field('marks').innerText(), '');
    const defaultWidth = (await dock.boundingBox()).width;
    await page.screenshot({ path: path.join(evidence, 'light-1280-default.png') });

    // Folding the brief keeps the real tree and the draft in place.
    await page.locator('[data-brief21-key="details:description"]').fill('任务背景草稿仍在原位');
    await page.locator('.node-title[data-node-id=node]').click();
    await page.evaluate(() => { window.__detailsFlow = document.querySelector('.flow-scroll'); window.__detailsInspector = document.querySelector('.inspector'); });
    const width = await page.locator('.task-work-main').evaluate(el => el.getBoundingClientRect().width);
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await expand();
    assert.equal(await page.locator('.task-work-main').evaluate(el => el.getBoundingClientRect().width), width);
    assert.equal(await page.evaluate(() => document.querySelector('.flow-scroll') === window.__detailsFlow && document.querySelector('.inspector') === window.__detailsInspector && state.selectedNodeId === 'node'), true);
    assert.equal(await page.locator('[data-brief21-key="details:description"]').inputValue(), '任务背景草稿仍在原位');
    await field('schedule').click();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.dataset.slot === 'schedule');

    // Edit the five properties through the task menu and the dock.
    await field('priority').click();
    await panel.locator('[data-p="priority"][data-value="high"]').click();
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => shellActiveTask().priority), 'high');
    for (const group of ['未分组', '跨团队任务与知识工作空间的长期设计迭代']) {
      await menu.click();
      await page.locator('[data-manage24="task-move-menu"]').click();
      await page.getByRole('menuitemradio', { name: group }).click();
      await page.waitForFunction(name => shellGroupTitle(shellActiveTask().groupId) === name, group);
    }
    assert.equal(await page.evaluate(() => shellActiveTask().groupId), 'long');
    await field('schedule').click();
    await panel.locator('[data-p="date"]').first().click();
    await panel.locator('[data-pi="time"]').fill('18:30');
    await panel.locator('[data-p="cycle"][data-value="daily"]').click();
    await panel.locator('[data-p="close"]').click();
    assert.match(await page.evaluate(() => shellActiveTask().deadlineAt), /T/);
    assert.equal(await page.evaluate(() => shellActiveTask().recurrence.frequency), 'daily');
    await field('today').click();
    assert.equal(await field('today').getAttribute('aria-pressed'), 'true');
    assert.equal(await field('today').innerText(), '今日');
    await field('today').click();
    assert.equal(await field('today').getAttribute('aria-pressed'), 'false');
    assert.equal(await field('today').innerText(), '');
    assert.equal(await page.evaluate(() => isTaskScheduledForToday(shellActiveTask())), true);
    assert.equal(await page.evaluate(() => shellActiveTask().status), 'active');

    for (const theme of ['light', 'dark']) for (const size of [[1024, 680], [1440, 900]]) {
      await resizeRepositoryWindow(app, page, ...size);
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await expand();
      const bounds = await dock.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= size[0] && bounds.y + bounds.height <= size[1]);
      assert.equal(await dock.evaluate(el => el.scrollWidth <= el.clientWidth), true);
      await field('schedule').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.slot), 'priority');
      assert.match(await field('priority').evaluate(el => getComputedStyle(el).boxShadow), /0px 0px 0px 1px/);
      await page.screenshot({ path: path.join(evidence, `${theme}-${size[0]}-configured.png`) });
    }
    await resizeRepositoryWindow(app, page, 1024, 680);
    await page.evaluate(() => { applySetting('font-scale', 'largest'); render(); });
    await expand();
    assert.equal(await dock.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.screenshot({ path: path.join(evidence, 'dark-1024-largest.png') });
    await page.evaluate(() => flushSave());
    const saved = await page.evaluate(() => window.personalTaskTrack.storage.read());
    assert.equal(saved.tasks[0].priority, 'high'); assert.equal(saved.tasks[0].groupId, 'long');
    assert.equal(saved.tasks[0].recurrence.frequency, 'daily'); assert.ok(saved.tasks[0].deadlineAt);
    assert.equal(saved.tasks[0].nodes[0].note, '保留节点记录');
    await page.reload(); await expand();
    assert.equal(await page.evaluate(() => shellActiveTask().priority), 'high');
    assert.equal(await page.evaluate(() => shellActiveTask().groupId), 'long');
    assert.doesNotMatch(await dock.innerText(), /处理中|已完成/);
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({ passed: true, profile: run.profile, errors, actualControlsAndDisk: true, defaultWidth, screenshots: 6 }, null, 2));
    console.log('PASS task details: task menu and dock, persistence/reload, manual/automatic today distinction, brief folding, focus, tree/draft retention, themes/sizes.');
  } catch (error) {
    console.error(await page.evaluate(() => ({ collapsed: [...shellTaskInfoCollapsed], choices: [...shellTaskInfoChoices], overlay: document.querySelector('#overlay')?.innerText, task: state.activeTaskId })));
    throw error;
  } finally { await run.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
