const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const { openFlowOptions } = require('./workbench-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';
const version = require('../package.json').version;
const node = (id, title, fields = {}) => ({ id, title, status: 'todo', children: [], ...fields });
const noteText = Array.from({ length: 120 }, (_, index) => `第 ${index + 1} 段工作记录，供重启定位使用。`).join('\n\n');
const longTitle = '用于检查窄窗口内折叠节点的进度与待确认摘要是否可以在主题切换后完整保留';
const common = { uiPreferences: { lastSeenAppVersion: version } };
const action = (page, name) => page.locator(`[data-action="${name}"]`);
const row = (page, id) => page.locator(`.flow-row[data-node-id="${id}"]`);
const status = (page, id) => row(page, id).locator('.node-status');
const selected = (page, taskId, pane, nodeId = '') => page.waitForFunction(
  ([taskId, pane, nodeId]) => state.activeTaskId === taskId && state.taskPane === pane && state.selectedNodeId === nodeId,
  [taskId, pane, nodeId]
);

async function neutralInput(input) {
  const inspect = () => input.evaluate(element => {
    const green = color => [...color.matchAll(/rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)(?:[, /]+([\d.]+))?/g)]
      .some(([, r, g, b, alpha]) => alpha !== '0' && Number(g) > Number(r) + 10 && Number(g) > Number(b) + 8);
    const fields = [element, element.parentElement, element.parentElement.parentElement];
    return fields.map(field => {
      const style = getComputedStyle(field);
      return ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style[`border${side}Width`]) &&
        style[`border${side}Style`] !== 'none' && green(style[`border${side}Color`]))
        || style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 && green(style.outlineColor)
        || green(style.boxShadow);
    });
  });
  assert.deepEqual(await inspect(), [false, false, false]);
  await input.hover();
  assert.deepEqual(await inspect(), [false, false, false]);
  await input.focus();
  assert.deepEqual(await inspect(), [false, false, false]);
}

async function inWindow(locator) {
  const bounds = await locator.boundingBox();
  const viewport = await locator.page().evaluate(() => [innerWidth, innerHeight]);
  assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0);
  assert.ok(bounds.x + bounds.width <= viewport[0] + 1 && bounds.y + bounds.height <= viewport[1] + 1,
    `bounds ${JSON.stringify(bounds)} fit viewport ${viewport}`);
}

for (const theme of ['light', 'dark']) {
  test(`flow completion, undo and temporary search at 1024px in ${theme} mode`, async () => {
    const run = await launchRepository({ ...common, theme, tasks: [task('flow', {
      conclusion: '任务结论已经填写',
      nodes: [
        node('first', '处理第一个节点'),
        node('branch', longTitle, { collapsed: true, status: 'done', children: [
          node('hidden', '只在结论内可匹配', { status: 'done', conclusion: '跨折叠查找标记 alpha' }),
          node('second', '处理第二个节点', { status: 'review' }),
        ] }),
      ],
    })] }, `daily-flow-${theme}`);
    const { app, page } = run;
    try {
      assert.deepEqual((await resizeRepositoryWindow(app, page, 1024, 820)).viewport, [1024, 820]);
      await inWindow(row(page, 'branch').locator('.node-collapsed-review'));
      const title = row(page, 'first').locator('.node-title');
      await title.click();
      await title.press('Space');
      await page.waitForFunction(() => !shellStatusSaving && findNode(shellActiveTask().nodes, 'first').status === 'review');
      await action(page, 'undo-flow-status').click();
      await page.waitForFunction(() => !shellStatusSaving && findNode(shellActiveTask().nodes, 'first').status === 'todo');
      await status(page, 'first').click();
      await page.waitForFunction(() => !shellStatusSaving && findNode(shellActiveTask().nodes, 'first').status === 'review');
      await status(page, 'first').click();
      await page.waitForFunction(() => !shellStatusSaving && findNode(shellActiveTask().nodes, 'first').status === 'done');
      await status(page, 'first').click({ modifiers: ['Shift'] });
      await page.getByRole('menuitemradio', { name: /待确认/ }).click();
      await page.waitForFunction(() => !shellStatusSaving && findNode(shellActiveTask().nodes, 'first').status === 'review');

      await (await openFlowOptions(page)).getByRole('button', { name: '待处理', exact: true }).click();
      const flow = page.locator('[data-processing-flow-scroll]');
      const initialTop = await flow.evaluate(el => el.scrollTop);
      await page.keyboard.press('ControlOrMeta+f');
      const query = page.locator('#flow-locator-query');
      await neutralInput(query);
      await inWindow(query);
      await query.fill('标记 alpha');
      await query.press('Enter');
      await row(page, 'hidden').locator('.node-conclusion-preview').waitFor();
      await page.waitForFunction(() => document.activeElement?.dataset.nodeId === 'hidden');
      assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, 'branch').collapsed && shellHideCompletedNodes), true);
      await action(page, 'exit-flow-reveal').click();
      await row(page, 'hidden').waitFor({ state: 'detached' });
      assert.equal(await flow.evaluate(el => el.scrollTop), initialTop);

      await title.click();
      await title.press('n');
      const editor = page.locator('[data-shell-node-conclusion]');
      await neutralInput(editor);
      await inWindow(editor);
      if (process.env.LOOP_DAILY_REVIEW_DIR) {
        await fs.mkdir(process.env.LOOP_DAILY_REVIEW_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.LOOP_DAILY_REVIEW_DIR, `flow-editor-${theme}.png`) });
      }
      await editor.fill('窄窗可编辑结论');
      await editor.press('Enter');
      await editor.waitFor({ state: 'detached' });
      await page.locator('[data-complete-source="list"][data-task-id="flow"]').click();
      const dialog = page.locator('.journey17-ready');
      await dialog.getByRole('button', { name: '查看未完成节点' }).click();
      await selected(page, 'flow', 'flow', 'first');
      assert.equal(await page.locator('.flow-context [role="status"]').textContent(), '完成检查 · 剩 2 项');
      await status(page, 'first').click();
      await selected(page, 'flow', 'flow', 'second');
      assert.equal(await page.locator('.flow-context [role="status"]').textContent(), '完成检查 · 剩 1 项');
      await page.waitForFunction(() => document.activeElement?.dataset.nodeId === 'second');
      await row(page, 'second').locator('.node-title').press('Space');
      await action(page, 'finish-flow-task').waitFor();
      assert.equal(await page.evaluate(() => shellActiveTask().status), 'active');
      if (theme === 'light') {
        await action(page, 'undo-flow-status').click();
        await selected(page, 'flow', 'flow', 'second');
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, 'second').status), 'review');
        await status(page, 'second').click();
      }
      await action(page, 'finish-flow-task').click();
      await page.waitForFunction(() => state.tasks.find(task => task.id === 'flow').status === 'done');
      assert.deepEqual(run.errors, []);
    } finally {
      await run.close();
    }
  });
}

test('workspace location and valid recent jumps survive a real restart, with history both ways', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-daily-session-'));
  const fixture = { ...common, taskFilter: 'all', taskGroups: [{ id: 'work', title: '项目组' }],
    tasks: [task('alpha', { title: '甲任务', groupId: 'work', knowledgeNoteIds: ['memo'],
      nodes: Array.from({ length: 100 }, (_, index) => node(`step-${index}`, `定位节点 ${index}`)),
    }), task('beta', { title: '乙任务', groupId: 'work', order: 2 })],
    knowledgeDocuments: [{ id: 'memo', creatorTaskId: 'alpha', title: '现场笔记', notes: `# 现场笔记\n\n${noteText}` }],
  };
  let run;
  const go = async (page, query) => {
    await action(page, 'open-command-palette').click();
    const input = page.locator('.command-palette input');
    await input.fill(query);
    await input.press('Enter');
  };
  try {
    run = await launchRepository(fixture, 'daily-session', '', [], { profile });
    let { page } = run;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.navigation [data-action="select-nav-group"][data-group-id="work"]').click();
    await page.locator('[data-task-row="alpha"] .task-select').click();
    await row(page, 'step-4').locator('.node-title').click();
    await page.locator('[data-processing-flow-scroll]').evaluate(el => { el.scrollTop = 600; });
    await page.waitForFunction(() => workspaceSessionPosition?.scroll.flow === 600);
    await page.locator('[data-task-row="beta"] .task-select').click();
    await selected(page, 'beta', 'flow');
    await action(page, 'workspace-back').click();
    await selected(page, 'alpha', 'flow', 'step-4');
    await page.waitForFunction(() => document.querySelector('[data-processing-flow-scroll]')?.scrollTop === 600);
    await page.keyboard.press('Alt+ArrowRight');
    await selected(page, 'beta', 'flow');
    await page.keyboard.press('Meta+[');
    await selected(page, 'alpha', 'flow', 'step-4');
    await go(page, '#定位节点 34');
    await selected(page, 'alpha', 'flow', 'step-34');
    await go(page, '@现场笔记');
    await page.waitForFunction(() => state.knowledgeOpen && knowledgeCurrentEntry('memo')?.root?.isConnected);
    await page.keyboard.press('ControlOrMeta+f');
    const find = page.locator('.kn-find [name=search]:visible');
    await find.waitFor();
    await find.press('Escape');
    await find.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const scroller = document.querySelector('[data-knowledge-scroll]');
      return scroller && scroller.scrollHeight - scroller.clientHeight >= 720;
    });
    // Let the note and its search finish laying out before setting a reading position.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator('[data-knowledge-scroll]').evaluate(el => el.scrollTo({ top: 720, behavior: 'instant' }));
    await page.waitForFunction(() => workspaceSessionPosition?.scroll.note === 720);
    assert.equal(await page.evaluate(() => shellRecentJumps.length), 2);
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;

    run = await launchRepository(null, 'daily-session-restart', '', [], { profile });
    page = run.page;
    // Motion emulation belongs to each window. Keep the same instant reveal
    // after restart so we never record an intermediate smooth-scroll frame.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => state.knowledgeOpen && resourceWorkbenchNote()?.id === 'memo');
    await page.waitForFunction(() => document.querySelector('[data-knowledge-scroll]')?.scrollTop === 720);
    assert.equal(await action(page, 'workspace-back').isDisabled(), true);
    await action(page, 'open-command-palette').click();
    const recents = page.locator('[aria-label="最近访问"] .pal-item');
    assert.equal(await recents.count(), 2);
    await page.locator('.command-palette input').press('Escape');
    await page.evaluate(async () => {
      const owner = state.tasks.find(task => task.id === 'alpha');
      owner.nodes = owner.nodes.filter(node => node.id !== 'step-34');
      save();
      await flushSave();
    });
    await action(page, 'open-command-palette').click();
    assert.equal(await recents.count(), 1);
    await page.locator('.command-palette input').press('Escape');
    await go(page, '#定位节点 42');
    await selected(page, 'alpha', 'flow', 'step-42');
    await page.waitForFunction(() => {
      const flow = document.querySelector('[data-processing-flow-scroll]');
      return flow?.scrollTop > 1000 && workspaceSessionPosition?.scroll.flow === flow.scrollTop;
    });
    const top = await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop);
    await page.waitForFunction(top => workspaceSessionPosition?.scroll.flow === top, top);
    assert.equal(await page.evaluate(() => state.activeGroupId), 'work');
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;

    run = await launchRepository(null, 'daily-flow-restart', '', [], { profile });
    await selected(run.page, 'alpha', 'flow', 'step-42');
    assert.equal(await run.page.evaluate(() => state.activeGroupId), 'work');
    await run.page.waitForFunction(top => document.querySelector('[data-processing-flow-scroll]')?.scrollTop === top, top);
    await run.page.evaluate(async () => {
      const owner = state.tasks.find(task => task.id === 'alpha');
      owner.nodes = owner.nodes.filter(node => node.id !== 'step-42');
      save();
      await flushSave();
    });
    await run.close();
    run = null;

    run = await launchRepository(null, 'daily-missing-entity-restart', '', [], { profile });
    await selected(run.page, 'alpha', 'flow');
    assert.deepEqual(run.errors, []);
  } finally {
    await run?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
});

test('quick notes continuously triage into child and root nodes, single and batch tasks, and recent deletion', async () => {
  const notes = ['归入子节点', '归入根层级', '单条转换', '批量转换甲', '批量转换乙', '删除速记', '保留速记'];
  const run = await launchRepository({ ...common, tasks: [
    task('owner', { title: '指定任务', nodes: [node('parent', '指定子节点'), node('root', '另一个节点')] }),
    ...notes.map((title, index) => task(`quick-${index}`, { title, notes: title,
      captureSource: 'today-widget', createdAt: `2026-11-${20 - index}T00:00:00.000Z` })),
  ] }, 'daily-quick');
  const { page } = run;
  const quickRow = id => page.locator(`.qrow[data-task-row="${id}"]`);
  try {
    await page.locator('.navigation [data-value="today"]').click();
    await action(page, 'toggle-quick-inbox').click();
    await quickRow('quick-0').locator('.task-select').click();
    await page.locator('.note-ws [data-action="quick-merge"]').click();
    const form = page.locator('#quick-merge-form');
    await form.locator('#qmSearch').fill('指定任务');
    const parent = form.locator('[name="parentId"]');
    await parent.selectOption('parent');
    await form.locator('[type="submit"]').click();
    await selected(page, 'quick-1', 'flow');
    assert.equal(await form.locator('[data-qm-source]').textContent(), notes[1]);
    await parent.selectOption('');
    await form.locator('[type="submit"]').click();
    await selected(page, 'quick-2', 'flow');
    assert.equal(await form.locator('[data-qm-source]').textContent(), notes[2]);
    await form.locator('#qmSearch').press('Escape');
    await page.locator('.note-ws [data-action="quick-convert"]').click();
    await page.waitForFunction(() => state.lightFloatId === 'quick-2');
    await page.keyboard.press('Escape');
    await page.locator('.navigation [data-value="today"]').click();
    if (!await page.locator('.today-quick-inbox').isVisible()) await action(page, 'toggle-quick-inbox').click();
    await quickRow('quick-3').locator('.task-select').click();
    await selected(page, 'quick-3', 'flow');
    await action(page, 'quick-batch-convert').click();
    const batch = page.locator('#quick-batch-form');
    await batch.locator('input[value="quick-3"]').check();
    await batch.locator('input[value="quick-4"]').check();
    await batch.locator('[type="submit"]').click();
    await selected(page, 'quick-5', 'flow');
    await quickRow('quick-5').hover();
    await quickRow('quick-5').locator('[data-action="quick-delete"]').click();
    await page.locator('[data-recovery26="commit-delete"]').click();
    await selected(page, 'quick-6', 'flow');
    const saved = JSON.parse(await fs.readFile(path.join(run.profile, 'task-data.json'), 'utf8'));
    const owner = saved.tasks.find(task => task.id === 'owner');
    assert.equal(owner.nodes.find(node => node.id === 'parent').children[0].title, notes[0]);
    assert.equal(owner.nodes.find(node => node.id === 'parent').children[0].parentId, 'parent');
    assert.equal(owner.nodes.at(-1).title, notes[1]);
    assert.equal(owner.nodes.at(-1).parentId, null);
    for (const index of [2, 3, 4]) {
      const converted = saved.tasks.find(task => task.id === `quick-${index}`);
      assert.equal(converted.captureSource, '');
      assert.equal(converted.kind, 'light');
      assert.equal(converted.title, notes[index]);
      assert.equal(converted.notes, '');
    }
    assert.deepEqual(run.errors, []);
  } finally {
    await run.close();
  }
});
