const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const { readTaskData } = require('../app/main/storage.cjs');
const { openLegacyTaskNotes, selectNote } = require('./workbench-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

const title = '任务模板验证并检查标题在窄窗完整提示'.repeat(8);
const group = '超长分组名称在窄窗保留完整提示'.repeat(9);
const date = '2026-12-20T09:20:00.000Z';
const missingLink = './已移动.md';
const missingAttachment = './失效附件名称保持在同一行并提供完整标题'.repeat(3).replaceAll('./', '') + '.pdf';
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64');
const content = `# 引用检查\n\n![失效图片](attachments/removed.png)\n\n[失效附件](<./${missingAttachment}>)\n\n[旧说明](${missingLink})\n\n[有效笔记](./现有.md)\n`;
const select = (page, attr, value) => page.locator(`[${attr}="${value}"]`);
const action = (page, value) => select(page, 'data-action', value);
const bulk = (page, value) => select(page, 'data-bulk-action', value);

async function assertFocused(locator) {
  await locator.page().waitForFunction(el => document.activeElement === el, await locator.elementHandle());
}

async function assertFits(locator) {
  const box = await locator.boundingBox();
  const viewport = await locator.page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(box && box.width > 0 && box.height > 0, String(locator));
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, JSON.stringify(box));
}

async function assertNeutralFocus(locator) {
  const appearance = field => field.evaluate(input => {
    const borders = element => {
      const css = getComputedStyle(element);
      const edges = [css.boxShadow];
      if (parseFloat(css.outlineWidth) && css.outlineStyle !== 'none') edges.push(css.outlineColor);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        if (parseFloat(css[`border${side}Width`])) edges.push(css[`border${side}Color`]);
      }
      return edges;
    };
    const edges = [input, input.parentElement, input.parentElement.parentElement].flatMap(borders);
    return { edges, background: getComputedStyle(input).backgroundColor, green: edges.some(edge => [...edge.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([.\d]+))?\)/g)]
      .some(([, r, g, b, opacity]) => Number(opacity ?? 1) > 0 && Number(g) - Math.max(Number(r), Number(b)) > 12)) };
  });
  await locator.blur();
  const idle = await appearance(locator);
  await locator.hover();
  assert.equal((await appearance(locator)).green, false);
  if (await locator.evaluate(el => el.matches('input#create-title'))) {
    await locator.page().locator('#create-description').focus();
    await locator.page().keyboard.press('Shift+Tab');
    await locator.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
    await assertFocused(locator);
  } else {
    await locator.focus();
  }
  const focused = await appearance(locator);
  assert.equal(idle.green, false);
  assert.equal(focused.green, false);
  assert.notDeepEqual(focused, idle);
}

async function batch(page, profile, groupId, before, selectOperation, result) {
  await select(page, 'data-action', 'select-nav-group').and(select(page, 'data-group-id', groupId)).click();
  await bulk(page, 'start').click();
  await bulk(page, 'all').click();
  assert.match(await page.locator('.batch-top b').innerText(), /已选 2 项/);
  await selectOperation();
  await bulk(page, 'undo').waitFor();
  const changed = (await readTaskData(profile)).tasks.filter(item => ['a', 'b'].includes(item.id));
  await result(changed);
  await bulk(page, 'undo').click();
  await bulk(page, 'undo').waitFor({ state: 'detached' });
  const restored = (await readTaskData(profile)).tasks.filter(item => ['a', 'b'].includes(item.id));
  assert.deepEqual(restored, before);
}

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-stage-e-files-'));
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-stage-e-ui-'));
  let run;
  try {
    const source = path.join(directory, '共享知识笔记.md');
    const unavailable = path.join(directory, '旧笔记.md');
    const replacement = path.join(directory, '替换说明.md');
    const replacementImage = path.join(directory, '新图片.png');
    await Promise.all([
      fs.writeFile(source, content), fs.writeFile(unavailable, '# 保留在 Loop 的副本'), fs.writeFile(replacement, '# 新说明'),
      fs.writeFile(replacementImage, image), fs.writeFile(path.join(directory, '现有.md'), '# 已存在'),
    ]);
    const metadata = await readKnowledgeDocument(source);
    const unavailableMetadata = await readKnowledgeDocument(unavailable);
    await fs.unlink(unavailable);
    run = await launchRepository({
      activeTaskId: 'a', activeGroupId: 'original',
      uiPreferences: { lastSeenAppVersion: require('../package.json').version },
      taskGroups: [{ id: 'original', title: group, order: 1 }, { id: 'other', title: '目标分组', order: 2 }],
      tasks: [
        task('a', { title, groupId: 'original', order: 1, description: '# 检查项\n\n个人正文', conclusion: '个人结论',
          history: [['昨天', '已有处理历史']], tags: { today: true, blocked: true }, deadlineAt: date, deadlineReminderMinutes: 15,
          knowledgeNoteIds: ['shared', 'unavailable'], nodes: [{ id: 'parent', title: '准备', status: 'done', collapsed: true, note: '个人节点记录', children: [
            { id: 'child', title: '对照验收', status: 'review', conclusion: '个人历史结论', children: [] },
          ] }] }),
        task('b', { title: '另一个关联任务', groupId: 'original', order: 2, priority: 'high', tags: { later: true }, knowledgeNoteIds: ['shared'] }),
      ],
      knowledgeDocuments: [
        { id: 'shared', title: '共享知识笔记', notes: content, knowledgeNote: { ...metadata, noteId: 'note-shared' } },
        { id: 'unavailable', title: '旧笔记', notes: '# 保留在 Loop 的副本', knowledgeNote: { ...unavailableMetadata, noteId: 'note-unavailable' } },
      ],
      knowledgeWorkspace: { taskId: 'a', activeId: 'shared', tabsByTask: { a: ['shared', 'unavailable'] }, lastByTask: { a: 'shared' } },
    }, 'stage-e', '', [], { profile });
    const { app, page } = run;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await resizeRepositoryWindow(app, page, 1024, 720)).viewport[0], 1024);
    const menu = action(page, 'open-task-menu');
    const add = page.locator('.task-list-pane [data-action="add-task"]').first();
    const saveTemplate = action(page, 'save-task-template');
    const groupNav = page.locator('.group-nav-row [data-group-id="original"][data-action="select-nav-group"]');

    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); save(); }, theme);
      const titleControl = page.locator('.title-edit:visible').first();
      assert.equal(await titleControl.getAttribute('title'), title);
      assert.equal(await groupNav.getAttribute('title'), group);
      await assertFits(titleControl);
      await assertFits(groupNav);
      await menu.click();
      await saveTemplate.click();
      const form = page.locator('#save-task-template');
      await assertFits(form);
      const field = form.locator('input');
      await assertNeutralFocus(field);
      await page.keyboard.press('Escape');
      await assertFocused(menu);

      await add.click();
      const create = page.locator('#create-form');
      await assertFits(create);
      await assertNeutralFocus(create.locator('#create-title'));
      await create.locator('[data-entry16="more"]').click();
      await create.locator('[data-entry16="template"]').click();
      await create.locator('.template-empty').waitFor();
      await page.keyboard.press('Escape');
      await assertFocused(add);

      const search = page.locator('.tb-cmdk');
      await require('./workbench-helpers.cjs').openListSearch(page);
      const searchField = page.locator('.task-list-pane #search');
      await searchField.fill('任务模板');
      await page.keyboard.press('Escape');
      await assertFocused(search);

      await bulk(page, 'start').click();
      await bulk(page, 'all').click();
      await bulk(page, 'more').click();
      await assertFits(page.getByRole('menu', { name: '批量操作 · 2 项' }));
      await page.keyboard.press('Escape');
      await assertFocused(bulk(page, 'more'));
      await page.keyboard.press('Escape');
      await assertFocused(bulk(page, 'start'));
    }

    await menu.click();
    await saveTemplate.click();
    await page.locator('#task-template-name').fill('交付检查模板');
    await page.locator('#save-task-template [type="submit"]').click();
    await page.getByRole('status').filter({ hasText: '已保存任务模板' }).waitFor();
    const saved = await readTaskData(profile);
    assert.equal(saved.taskTemplates[0].nodes.length, 1);
    const snapshot = saved.tasks;
    const operation = async (name, value) => {
      await bulk(page, 'more').click();
      await bulk(page, name).and(select(page, 'data-bulk-value', value)).click();
    };
    for (const priority of ['high', 'medium', 'low']) {
      await batch(page, profile, 'original', snapshot, () => operation('choose-priority', priority), tasks =>
        assert.deepEqual(tasks.map(item => item.priority), [priority, priority]));
    }
    for (const offset of [0, 1]) {
      await batch(page, profile, 'original', snapshot, () => operation('deadline-preset', String(offset)), async tasks => {
        const expected = await page.evaluate(days => shellCreateDate(days), offset);
        assert.ok(tasks.every(item => item.deadlineAt && new Date(item.deadlineAt).getHours() === 18));
        for (const item of tasks) assert.equal(await page.evaluate(iso => localDateKey(new Date(iso)), item.deadlineAt), expected);
      });
    }
    await batch(page, profile, 'original', snapshot, () => operation('clear-deadline', ''), tasks =>
      assert.ok(tasks.every(item => !item.deadlineAt && item.deadlineReminderMinutes === null)));
    for (const tag of ['blocked', 'later', 'clear-all']) {
      await batch(page, profile, 'original', snapshot, () => operation('tag', tag), tasks =>
        assert.ok(tasks.every(item => tag === 'clear-all' ? Object.values(item.tags).every(value => !value) : item.tags[tag])));
    }
    await batch(page, profile, 'original', snapshot, async () => {
      await bulk(page, 'group').click();
      await bulk(page, 'choose-group').and(select(page, 'data-bulk-value', 'other')).click();
    }, tasks => assert.ok(tasks.every(item => item.groupId === 'other')));

    await add.click();
    await page.locator('[data-entry16="more"]').click();
    await page.locator('[data-entry16="template"]').click();
    const choice = page.locator('[data-template-select]:not([data-template-select=""])');
    assert.match(await choice.innerText(), /2 个节点/);
    await choice.click();
    await page.locator('[data-entry16="more"]').click();
    assert.ok(await page.locator('[data-entry16="template"]').isVisible());
    assert.ok(await page.locator('[data-entry16="light"]').isDisabled());
    assert.equal(await page.locator('[data-entry16="complex"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.entry16-submit').innerText(), '创建复杂事项');
    await page.locator('#create-title').fill('从模板生成的任务');
    assert.equal(await page.locator('#create-description').inputValue(), '# 检查项');
    await page.locator('#create-form [type="submit"]').click();
    await page.locator('.flow-row .node-title').filter({ hasText: '对照验收' }).waitFor();
    const created = (await readTaskData(profile)).tasks.find(item => item.title === '从模板生成的任务');
    assert.equal(created.groupId, 'original');
    assert.deepEqual(created.history, []);
    assert.equal(created.conclusion, '');
    assert.deepEqual([created.nodes[0].note, created.nodes[0].children[0].conclusion], ['', '']);
    assert.deepEqual([created.nodes[0].status, created.nodes[0].children[0].status], ['todo', 'todo']);
    assert.equal(created.nodes[0].children[0].parentId, created.nodes[0].id);

    await page.locator('[data-task-row="a"] .task-select').click();
    await openLegacyTaskNotes(page);
    const shared = page.locator('.knowledge-pane[data-task-id="shared"]');
    const more = shared.locator('[data-wb-action="more"]');
    const openLinks = async () => {
      await more.click();
      await select(page, 'data-kn-action', 'task-links').click();
    };
    await openLinks();
    const linked = page.getByRole('dialog', { name: '关联任务' });
    await assertFits(linked);
    assert.equal(await linked.locator('[data-kn-jump-task]').count(), 2);
    await page.keyboard.press('Escape');
    await assertFocused(more);
    await openLinks();
    await select(page, 'data-kn-jump-task', 'b').click();
    await page.waitForFunction(() => state.activeTaskId === 'b' && state.taskPane === 'flow');
    await openLegacyTaskNotes(page);
    await openLinks();
    const unlink = select(page, 'data-kn-unlink-task', 'b');
    await unlink.click();
    assert.match(await linked.innerText(), /仅解除任务关联，保留本机笔记文件/);
    await unlink.click();
    await unlink.waitFor({ state: 'detached' });
    assert.equal(await fs.readFile(source, 'utf8'), content);
    assert.deepEqual((await readTaskData(profile)).tasks.find(item => item.id === 'b').knowledgeNoteIds, []);
    await page.keyboard.press('Escape');

    const missing = shared.locator('[data-kn-action="missing-resources"]');
    await missing.filter({ hasText: '3 个失效引用' }).waitFor();
    const showMissing = async () => {
      await missing.click();
      const dialog = page.getByRole('dialog', { name: '失效引用' });
      await assertFits(dialog);
      return dialog;
    };
    let dialog = await showMissing();
    const long = dialog.locator('.kn-reference-title').filter({ hasText: missingAttachment });
    assert.equal(await long.getAttribute('title'), './' + missingAttachment);
    assert.ok(await long.evaluate(el => el.scrollWidth > el.clientWidth));
    await page.keyboard.press('Escape');
    await assertFocused(missing);
    dialog = await showMissing();
    const attachment = dialog.locator('li').filter({ hasText: missingAttachment });
    await attachment.getByRole('button', { name: '移除失效引用' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.match((await readTaskData(profile)).knowledgeDocuments[0].notes, /失效附件/);
    assert.ok(!(await readTaskData(profile)).knowledgeDocuments[0].notes.includes(missingAttachment));

    const setChooser = file => app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, file);
    await setChooser(replacement);
    dialog = await showMissing();
    await dialog.locator('li').filter({ hasText: missingLink }).getByRole('button', { name: '重新选择路径' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.ok((await readTaskData(profile)).knowledgeDocuments[0].notes.includes(pathToFileURL(replacement).href));
    await setChooser(replacementImage);
    dialog = await showMissing();
    await dialog.locator('li').filter({ hasText: 'removed.png' }).getByRole('button', { name: '重新选择路径' }).click();
    await dialog.waitFor({ state: 'detached' });
    await missing.waitFor({ state: 'hidden' });
    assert.match((await readTaskData(profile)).knowledgeDocuments[0].notes, /!\[失效图片\]\(task-image:/);

    await page.locator('[data-task-row="a"] .task-select').click();
    if (!await shared.isVisible()) await openLegacyTaskNotes(page);
    await selectNote(page, 'unavailable');
    const gone = page.locator('.knowledge-pane[data-task-id="unavailable"]');
    await gone.getByText('找不到关联文件，当前笔记内容仍保留。').waitFor();
    await setChooser(replacement);
    await gone.getByRole('button', { name: '重新选择路径' }).click();
    await gone.getByText('新说明').first().waitFor();
    await page.evaluate(() => flushSave());
    assert.equal((await readTaskData(profile)).knowledgeDocuments.find(note => note.id === 'unavailable').knowledgeNote.filePath, replacement);
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;

    run = await launchRepository(null, 'stage-e-restart', '', [], { profile });
    const again = run.page;
    // Restart migrates the persisted legacy note session into the workbench;
    // verify the relocated note restored there, then return to the task list.
    const workbench = again.getByRole('region', { name: '知识笔记工作台', exact: true });
    await again.locator('[data-resource-tab="note:unavailable"][aria-selected="true"]').waitFor();
    await again.locator('.navigation').getByRole('button', { name: '任务', exact: true }).click();
    await workbench.waitFor({ state: 'detached' });
    await again.locator('.task-list-pane [data-action="add-task"]').first().click();
    await again.locator('[data-entry16="more"]').click();
    await again.locator('[data-entry16="template"]').click();
    await again.getByRole('button', { name: '交付检查模板 2 个节点' }).waitFor();
    await again.getByRole('button', { name: '删除模板 交付检查模板' }).click();
    await again.getByRole('button', { name: '确认删除模板 交付检查模板' }).click();
    await again.locator('.template-empty').waitFor();
    const restarted = await readTaskData(profile);
    assert.deepEqual(restarted.taskTemplates, []);
    assert.ok(restarted.tasks.some(item => item.id === created.id && item.nodes[0].children[0].status === 'todo'));
    assert.deepEqual(restarted.tasks.find(item => item.id === 'b').knowledgeNoteIds, []);
    assert.ok(restarted.knowledgeDocuments[0].notes.includes(pathToFileURL(replacement).href));
    assert.deepEqual(run.errors, []);
    assert.equal(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
    console.log('PASS Stage E templates and deletion, batch undo, shared notes, missing resources, 1024px light/dark focus and restart');
  } finally {
    await run?.close().catch(() => {});
    await Promise.all([directory, profile].map(file => fs.rm(file, { recursive: true, force: true })));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
