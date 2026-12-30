const wb = require('./workbench-helpers.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const { createWorkbenchFiles } = require('../app/main/workbench-files.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';
const output = process.env.LOOP_REVIEW_OUTPUT;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function capture(run, name, surface = 'index') {
  if (!output) return;
  const png = await run.app.evaluate(async ({ BrowserWindow }, surface) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/' + surface + '.html'));
    if (!window || window.isVisible() || window.isFocused()) throw new Error('Offscreen capture requires a hidden, unfocused window');
    const image = await window.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty() || window.isVisible() || window.isFocused()) throw new Error('Offscreen capture failed');
    return image.toPNG().toString('base64');
  }, surface);
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, name + '.png'), Buffer.from(png, 'base64'));
}

async function cleanCopy(scope) {
  const result = await scope.evaluate(element => ({
    text: element.innerText,
    titles: [...element.querySelectorAll('[title]')].map(node => node.title),
    keys: element.querySelectorAll('kbd').length,
  }));
  const hint = /⌘|⇧|↵|\b(?:Ctrl|Shift|Alt|Esc|Enter|F2|Space)\b|方向键|回车|长按或/;
  assert.equal(result.keys, 0);
  const withoutSearchShortcut = text => text.replace('⌘O 打开文件', '').replace(/(全局搜索与命令|页面内查找) \((?:⌘|Ctrl\+)[FK]\)/g, '$1');
  assert.doesNotMatch(withoutSearchShortcut(result.text), hint);
  for (const title of result.titles) assert.doesNotMatch(withoutSearchShortcut(title), hint);
}

async function neutralFocus(field, { transparent = false, stableParent = false } = {}) {
  function styles() {
    return field.evaluate(node => [node, node.parentElement, node.parentElement.parentElement].map(element => {
      const css = getComputedStyle(element);
      let edges = ['Top', 'Right', 'Bottom', 'Left'].map(side =>
        css['border' + side + 'Style'] !== 'none' && parseFloat(css['border' + side + 'Width']) ? css['border' + side + 'Color'] : '');
      if (css.outlineStyle !== 'none' && parseFloat(css.outlineWidth)) edges.push(css.outlineColor);
      if (css.boxShadow !== 'none') edges.push(css.boxShadow);
      return { edges, background: css.backgroundColor };
    }));
  }
  const ordinary = await styles();
  await field.hover();
  const hover = await styles();
  if (await field.evaluate(el => el.matches('input#create-title'))) {
    await field.page().locator('#create-description').focus();
    await field.page().keyboard.press('Shift+Tab');
    await field.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
  } else {
    await field.focus();
  }
  const focused = await styles();
  assert.equal(await field.evaluate(element => document.activeElement === element), true);
  for (const sample of [ordinary, hover, focused]) {
    for (const { edges } of sample) {
      for (const [color, r, g, b, alpha] of edges.join(' ').matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) {
        assert.ok(alpha === '0' || !(+g > +r + 10 && +g > +b + 8), color);
      }
    }
    if (transparent) assert.equal(sample[0].background, 'rgba(0, 0, 0, 0)');
    if (stableParent) assert.equal(sample[1].background, ordinary[1].background);
  }
  assert.notDeepEqual(focused, ordinary, 'a visible neutral focus treatment remains');
}

async function withinViewport(locator) {
  assert.ok(await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
      && element.scrollWidth <= element.clientWidth + 1;
  }), 'the surface fits in the viewport');
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-minimal-cleanup-'));
  const notePath = path.join(profile, '离屏打开.md');
  const noteMarkdown = '# 含本地内容的笔记\n\n正式文件读取验收。';
  await fs.writeFile(notePath, noteMarkdown);
  const local = await createWorkbenchFiles(profile).approve(notePath);
  assert.equal(local.success, true);
  const run = await launchRepository({
    theme: 'light',
    uiPreferences: { lastSeenAppVersion: '0.2.130', autoBackupEnabled: false },
    taskGroups: [{ id: 'group_inbox', title: '默认', order: 1 }, { id: 'work', title: '离屏验收分组', order: 2 }],
    tasks: [
      task('reference', { title: '已有内容的验收任务', groupId: 'group_inbox', tags: { today: true },
        nodes: [{ id: 'reference-node', title: '已有节点', status: 'todo', children: [] }] }),
      task('next', { title: '第二项今日任务', order: 2, tags: { today: true } }),
    ],
  }, 'minimal-cleanup', '', [], { profile }).catch(async error => {
    await fs.rm(profile, { recursive: true, force: true });
    throw error;
  });
  const { app, page } = run;
  const form = page.locator('#create-form');
  const title = form.locator('#create-title');
  const palette = page.locator('.command-palette');
  const search = palette.getByRole('combobox');
  const group = page.getByRole('button', { name: '分组：离屏验收分组', exact: true });
  let widget, surface;
  const secondaryErrors = [];

  try {
    await page.locator('.task-select[data-task-id="reference"]').click();
    await page.locator('[data-brief21-toggle]').click();
    assert.equal(await page.locator('.brief-preview, .brief-missing-conclusion').count(), 0);
    assert.equal(await page.locator('.brief21-meter').count(), 0);
    await wb.openTaskHistory(page);
    await page.getByText('暂无记录', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await wb.setTheme(page, 'dark');
      await resizeRepositoryWindow(app, page, theme === 'light' ? 1280 : 1024, theme === 'light' ? 820 : 680);
      await group.click();
      let empty = page.locator('.workspace-empty');
      if (theme === 'light') {
        assert.equal((await page.locator('#task-results').innerText()).trim(), '暂无任务');
        assert.equal(await empty.locator('h2').textContent(), '「离屏验收分组」还没有任务');
        assert.deepEqual(await empty.locator('button').allTextContents(), ['新建任务']);
        await capture(run, 'minimal-empty-group-light');
      }
      await group.click({ button: 'right' });
      const menu = page.getByRole('menu', { name: '分组操作' });
      await withinViewport(menu);
      await cleanCopy(menu);
      await capture(run, 'minimal-group-menu-' + theme);
      await page.keyboard.press('Escape');
      assert.equal(await group.evaluate(button => button === document.activeElement), true);

      await page.locator('.nav-groups [data-action="add-group"]').click();
      const groupTitle = page.locator('#group-title');
      await groupTitle.blur();
      await neutralFocus(groupTitle, { transparent: true });
      await capture(run, 'minimal-group-input-' + theme);
      await page.keyboard.press('Escape');

      await page.keyboard.press((theme === 'light' ? 'Meta' : 'Control') + '+k');
      await palette.waitFor();
      await search.blur();
      await neutralFocus(search, { transparent: true, stableParent: true });
      await search.fill('>切换明暗主题');
      await palette.getByRole('option', { name: /切换明暗主题/ }).waitFor();
      await cleanCopy(palette);
      await withinViewport(palette);
      await capture(run, 'minimal-command-' + theme);
      await page.keyboard.press('Escape');
      assert.equal(await palette.count(), 0);

      await page.keyboard.press(mod + '+n');
      await form.waitFor();
      await title.blur();
      await neutralFocus(title);
      assert.equal(await form.locator('.entry16-status').innerText(), '');
      assert.equal(await form.locator('.entry16-submit').innerText(), '创建轻事项');
      await form.locator('[data-entry16="more"]').click();
      await form.locator('[data-entry16="cycle"]').click();
      await form.locator('[data-entry16-frequency="weekly"]').click();
      assert.doesNotMatch(await form.innerText(), /下个周期重新出现/);
      await cleanCopy(form);
      await withinViewport(form);
      await capture(run, 'minimal-create-' + theme);
      await form.getByRole('button', { name: '放弃', exact: true }).click();
      await form.waitFor({ state: 'detached' });
    }

    await page.keyboard.press(mod + '+k');
    await search.fill('>');
    await palette.getByRole('option', { name: /打开本地文件/, selected: true }).waitFor();
    const firstCommand = await search.getAttribute('aria-activedescendant');
    await page.keyboard.press('ArrowDown');
    assert.notEqual(await search.getAttribute('aria-activedescendant'), firstCommand);
    await palette.getByRole('option', { name: /新建知识笔记/, selected: true }).waitFor();
    await page.keyboard.press('ArrowUp');
    assert.equal(await search.getAttribute('aria-activedescendant'), firstCommand);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    for (const name of [/最近工作/, /追加记录/, /使用模板/]) {
      await palette.getByRole('option', { name, selected: true }).waitFor();
      await page.keyboard.press('ArrowDown');
    }
    await palette.getByRole('option', { name: /新建任务或速记/, selected: true }).waitFor();
    await page.keyboard.press('Enter');
    await form.waitFor();
    await form.locator('[data-entry16="complex"]').click();
    await title.fill('新建的空白任务');
    await form.locator('#create-description').focus();
    await page.keyboard.press(mod + '+Enter');
    await form.waitFor({ state: 'detached' });
    await page.waitForFunction(() => {
      const current = shellActiveTask();
      return current?.title === '新建的空白任务' && document.querySelector('.workspace')?.dataset.taskId === current.id;
    });
    await page.evaluate(() => { shellReviewOnly = true; render(); });
    assert.deepEqual(await page.locator('.flow-pane button').allTextContents(), ['添加节点']);
    assert.equal(await page.locator('.flow-toolbar-add').count(), 1);
    assert.equal(await page.locator('.flow-filter-empty').count(), 0);
    assert.equal(await page.locator('.brief21-meter, .brief-missing-conclusion').count(), 0);
    await capture(run, 'minimal-empty-task-dark');

    const emptyTaskId = await page.evaluate(() => state.activeTaskId);
    await page.getByRole('button', { name: '知识笔记', exact: true }).click();
    const workbench = page.getByRole('region', { name: '知识笔记工作台' });
    const noteEmpty = workbench.locator('.resource-start');
    assert.equal(await noteEmpty.getByRole('heading', { name: '打开一份资料，或直接开始记录', exact: true }).textContent(), '打开一份资料，或直接开始记录');
    const entryCards = noteEmpty.locator('.resource-entry-cards');
    assert.deepEqual(await entryCards.locator('button b').allTextContents(), ['新建笔记', '打开本地文件', '打开网页']);
    await capture(run, 'minimal-empty-note-dark');
    await entryCards.getByRole('button', { name: '新建笔记', exact: true }).click();
    await page.locator('.topbar').getByRole('tab', { name: '未命名', exact: true, selected: true }).waitFor();
    assert.equal(await workbench.locator('[data-note-save]').count(), 0);
    await workbench.getByText('已保存在 Loop', { exact: true }).waitFor({ state: 'attached' });
    const noteId = await page.evaluate(() => resourceWorkbenchNote().id);
    const saved = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.equal(saved.knowledgeDocuments.find(note => note.id === noteId)?.title, '未命名');
    await workbench.getByRole('button', { name: '更多笔记操作', exact: true }).click();
    const noteMenu = page.getByRole('menu', { name: '更多笔记操作', exact: true });
    assert.equal(await noteMenu.getByRole('menuitem').count(), 10);
    assert.equal(await noteMenu.getByRole('menuitem', { name: '保存到本机文件夹…' }).count(), 1);
    await cleanCopy(noteMenu);
    await noteMenu.getByRole('menuitem', { name: '最近打开…' }).click();
    await workbench.locator('.resource-index').waitFor();
    await page.locator('.topbar [data-resource-action=index]').click();
    await page.locator('.topbar [data-resource-action=new-tab]').click();
    await cleanCopy(noteEmpty);
    const documentsBefore = await page.evaluate(() => state.knowledgeDocuments.length);
    await noteEmpty.locator('[data-resource-omni]').fill('离屏打开.md');
    await noteEmpty.getByRole('button', { name: /离屏打开\.md/ }).click();
    await page.locator('.topbar').getByRole('tab', { name: '离屏打开.md', exact: true, selected: true }).waitFor();
    await workbench.locator('.kn-reading').getByText('正式文件读取验收。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => resourceDescriptor(resourceWorkbench.active).content), noteMarkdown);
    assert.equal(await page.evaluate(() => state.knowledgeDocuments.length), documentsBefore);
    assert.equal(await fs.readFile(notePath, 'utf8'), noteMarkdown);

    const back = page.getByRole('button', { name: '后退', exact: true });
    assert.equal(await back.getAttribute('title'), '后退');
    await back.click();
    await noteEmpty.waitFor();
    await back.click();
    await page.locator('.topbar').getByRole('tab', { name: '未命名', exact: true, selected: true }).waitFor();
    await back.click();
    await noteEmpty.waitFor();
    await back.click();
    await workbench.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => state.activeTaskId), emptyTaskId);

    await wb.openTaskHistory(page);
    await page.locator('[data-task-activity-events]').getByText('任务已创建', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.flow-start [data-action="add-root-node"]').click();
    const draft = page.locator('[data-shell-node-draft]');
    await draft.fill('第一个节点');
    await draft.press('Enter');
    await page.getByRole('button', { name: '第一个节点', exact: true }).waitFor();
    assert.equal(await page.locator('.workspace-toast').filter({ hasText: '可在节点右侧添加结论' }).count(), 0);
    assert.equal(await page.locator('.brief21-meter').count(), 0);

    await page.keyboard.press(mod + '+n');
    await form.getByRole('button', { name: '速记', exact: true }).click();
    assert.equal(await title.getAttribute('placeholder'), '记下想法或待办…');
    await title.fill('保留后再保存的速记');
    await page.keyboard.press('Escape');
    await page.keyboard.press(mod + '+n');
    assert.equal(await title.inputValue(), '保留后再保存的速记');
    await cleanCopy(form);
    await title.press(mod + '+Enter');
    await form.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => state.tasks.filter(item => item.title === '保留后再保存的速记').length), 1);

    await page.locator('.navigation [data-value="active"]').click();
    await page.locator('[data-bulk-action="start"]').click();
    await cleanCopy(page.locator('.app'));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-bulk-action="exit"]').count(), 0);
    await page.locator('.navigation [data-action="toggle-settings"]').click();
    await cleanCopy(page.locator('.app'));
    await page.locator('[data-action="set-settings-page"][data-page="help"]').click();
    await page.getByText('使用手册与快捷键', { exact: true }).waitFor();
    await page.getByRole('button', { name: '快捷键速查', exact: true }).click();
    const quickReference = page.locator('.app [data-manual27-shortcut="search"]');
    assert.equal(await quickReference.textContent(), process.platform === 'darwin' ? '⌘ + K' : 'Ctrl + K');
    assert.equal(await page.locator('.app kbd').count(), 6);
    await capture(run, 'minimal-manual-dark');
    await page.getByRole('button', { name: '返回帮助与反馈' }).click();

    const findWindow = async suffix => app.windows().find(view => view.url().endsWith(suffix))
      || app.waitForEvent('window', { predicate: view => view.url().endsWith(suffix) });
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    widget = await findWindow('/today-widget.html');
    widget.on('pageerror', error => secondaryErrors.push(error.message));
    await widget.locator('.today-widget').waitFor();
    await widget.locator('[data-widget-row="reference"]').waitFor();
    await cleanCopy(widget.locator('body'));
    await neutralFocus(widget.locator('#widget-capture'), { transparent: true });
    await capture(run, 'minimal-today-dark', 'today-widget');

    await widget.locator('[data-widget-row="reference"]').click({ button: 'right' });
    surface = await findWindow('/widget-surface.html');
    surface.on('pageerror', error => secondaryErrors.push(error.message));
    const rowMenu = surface.getByRole('menu', { name: '今日任务操作' });
    await rowMenu.waitFor();
    await cleanCopy(rowMenu);
    assert.equal(await rowMenu.getByRole('menuitem', { name: '上移', exact: true }).isDisabled(), true);
    await capture(run, 'minimal-today-menu-dark', 'widget-surface');
    await surface.keyboard.press('Escape');
    await widget.locator('[data-widget-drag="next"]').press('Alt+ArrowUp');
    await widget.waitForFunction(() => document.querySelector('[data-widget-row]')?.dataset.widgetRow === 'next');
    await widget.locator('[data-action="widget-preferences"]').click();
    const settings = surface.getByRole('dialog', { name: '浮窗设置' });
    await settings.waitFor();
    await cleanCopy(settings);
    await surface.keyboard.press('Escape');
    await wb.setTheme(page, 'light');
    await widget.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await widget.locator('#toast .toast').waitFor({ state: 'hidden' });
    await widget.locator('#widget-capture').blur();
    await neutralFocus(widget.locator('#widget-capture'), { transparent: true });
    await capture(run, 'minimal-today-light', 'today-widget');
    assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())));
    assert.deepEqual([...run.errors, ...secondaryErrors], []);
    console.log('PASS main, today and auxiliary BrowserWindows, empty task surfaces, menu focus, retained manual and keyboard behavior, normal copy, both themes');
  } finally {
    try { await run.close(); }
    finally { await fs.rm(profile, { recursive: true, force: true }); }
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
