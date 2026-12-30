// Hidden production Electron. File picker and clipboard are intercepted to
// keep these interactions inside the fixture rather than the desktop.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const wb = require('./workbench-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';
const out = path.resolve(process.env.LOOP_REVIEW_OUTPUT || '.local-review/prototype-parity/screenshots');
const toolbarOnly = process.argv.includes('--toolbar-only') || process.argv.includes('--record-toolbar-overlap');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const title = '长标题验证任务 · 这是一条需要自然换行的任务标题，用于检查任务标题、简报与处理流在同一左沿';
const row = content => '| ' + Array.from({ length: 12 }, (_, i) => content(i)).join(' | ') + ' |';
const table = [row(i => '长表头字段 ' + (i + 1)), row(() => '---'), row(i => '内容 ' + (i + 1))].join('\n');
const fixtureImage = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="72"><rect width="120" height="72" fill="#98a6c1"/></svg>',
).toString('base64');
const left = '# 正文标题优先\n\n正文内容。\n\n## 目录测试章节\n\n保留布局与编辑器实例。';
const right = '# 参考笔记\n\n' + table + '\n\n![试验图](task-image:fixture)\n\n' + '## 继续滚动\n\n末尾段落。\n\n'.repeat(18);
const data = {
  theme: 'light', activeTaskId: 'owner', markdownMode: 'edit',
  tasks: [task('owner', { title, notes: left, conclusion: '现有简报结论', knowledgeNoteIds: ['owner', 'peer'],
    nodes: [{ id: 'parent', title: '父节点', status: 'todo', children: [{ id: 'child', title: '完整保留的子节点', status: 'todo' }] }] }),
    task('restore-member', { title: '归档测试', groupId: 'parity-group', notes: '# 恢复笔记原文', nodes: [{
      id: 'restore-root', title: '原父节点', children: [{ id: 'restore-child', title: '原子节点', note: '原节点笔记' }],
    }] })],
  taskGroups: [{ id: 'parity-group', title: '归档验证分组', order: 2 }],
  knowledgeDocuments: [{ id: 'peer', title: '参考文件名', notes: right }],
  attachments: { images: { fixture: fixtureImage } },
  uiPreferences: { lastSeenAppVersion: '0.2.116', workNavigationEnabled: true },
};

async function toolbarGeometry(pane) {
  return pane.evaluate(pane => {
    const table = pane.querySelector('.kn-tiptap-table-toolbar');
    const notes = pane.querySelector('.knowledge-note-actions');
    const rect = el => el.getBoundingClientRect().toJSON();
    const hit = (button, frame) => {
      const { x, y, width, height } = rect(button);
      const point = { x: x + width / 2, y: y + height / 2 };
      const hit = document.elementFromPoint(point.x, point.y)?.closest('button');
      return { label: button.getAttribute('aria-label') || button.textContent,
        point, match: hit === button, hit: hit?.getAttribute('aria-label') || hit?.textContent,
        inside: point.x >= frame.left && point.x <= frame.right };
    };
    const hits = (bar, selector) => [...bar.querySelectorAll(selector)]
      .filter(button => button.getClientRects().length && !button.disabled).map(button => hit(button, rect(bar)));
    return {
      viewport: innerWidth, pane: rect(pane), scroll: rect(pane.querySelector('.knowledge-body')),
      table: rect(table), notes: rect(notes), head: rect(pane.querySelector('.kn-docbar')),
      tableHits: hits(table, 'button'), noteHits: hits(notes, 'button'),
      tableScrollLeft: pane.querySelector('.tableWrapper').scrollLeft,
    };
  });
}

(async () => {
  await fs.mkdir(out, { recursive: true });
  const profile = await fs.mkdtemp(path.join(out, 'profile-'));
  const files = path.join(profile, 'fixtures');
  await fs.mkdir(files);
  const file = path.join(files, '外部文件名.md');
  await fs.writeFile(file, '# 从本地打开的标题\n\n验证实际文件读取与重新启动。\n');
  let run;
  const start = async seed => launchRepository(seed, 'prototype-parity', '', [], { profile });
  try {
    const bound = await require('../app/main/knowledge-file.cjs').readKnowledgeDocument(file);
    data.knowledgeDocuments.push({ id: 'legacy-bound', title: '外部文件名', notes: bound.content,
      knowledgeNote: { ...bound, noteId: 'legacy-bound', filePath: file, documentState: 'SAVED', dirty: false } });
    run = await start(data);
    let { page, app } = run;
    const shot = name => !toolbarOnly || name.startsWith('1024-split-table-toolbar')
      ? page.screenshot({ path: path.join(out, name + '.png') }) : undefined;
    const size = (width, height = 900) => resizeRepositoryWindow(app, page, width, height);
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const visible = selector => page.locator(selector).first().isVisible();
    const palette = page.locator('.command-palette');
    const outline = page.locator('.kn-outline');
    const directory = page.locator('.kn-directory');
    const modKey = key => page.keyboard.press(mod + '+' + key);
    const note = () => require('./workbench-helpers.cjs').openLegacyTaskNotes(page);
    const fitViewport = async () => {
      const result = await page.evaluate(() => ({
        viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        workspaceRight: document.querySelector('.workspace').getBoundingClientRect().right,
      }));
      assert.equal(result.scrollWidth, result.viewport);
      assert.ok(result.workspaceRight <= result.viewport + 1, JSON.stringify(result));
      return result;
    };
    await app.evaluate(({ app, BrowserWindow, dialog, shell }, file) => {
      globalThis.testPar = { picks: 0, reveals: [] };
      dialog.showOpenDialog = async () => { testPar.picks++; return { canceled: false, filePaths: [file] }; };
      shell.showItemInFolder = file => testPar.reveals.push(file);
      shell.openPath = async file => { testPar.reveals.push(file); return ''; };
      if (!BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())) throw Error(app.getAppPath());
    }, file);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async value => { window.parityClipboard = value; },
      } });
    });

    await size(1024);
    const minimal = await fitViewport();
    await page.locator('.node-title[data-node-id="child"]').click();
    await page.locator('.flow-pathbar .fp-crumbs > :first-child').waitFor();
    const axes = await page.evaluate(() => {
      const left = document.querySelector('.workspace').getBoundingClientRect().left;
      const offset = selector => Math.round(document.querySelector(selector).getBoundingClientRect().left - left);
      const title = document.querySelector('.ws-title-row .task-title');
      return { offsets: ['.ws-title-row .task-title', '.brief', '.pane-tabs', '.flow-pathbar .fp-crumbs > :first-child',
        '.flow-tree > .flow-item > .flow-row .st-dot', '.add-node'].map(offset),
        titleHeight: title.getBoundingClientRect().height, line: parseFloat(getComputedStyle(title).lineHeight),
        completionButtons: document.querySelectorAll('.ws-task-head [data-action="toggle-task-done"]').length };
    });
    console.log('minimum width and axes', { minimal, axes });
    assert.ok(axes.titleHeight > axes.line);
    assert.equal(axes.completionButtons, 0);
    await wb.assertNoWorkbenchCompletion(page);
    // Only the breadcrumb has internal padding, the ring and add button share the reading inset.
    assert.deepEqual(axes.offsets, [16, 16, 16, 20, 16, 16]);
    await shot('1024-flow-axis');
    const history = await wb.openTaskHistory(page);
    await fitViewport();
    await shot('1024-history');
    await page.keyboard.press('Escape');
    await history.waitFor({ state: 'detached' });

    await size(1440);
    await note();
    await page.locator('.kn-tiptap-content').waitFor();
    await directory.waitFor();
    await outline.waitFor({ state: 'hidden' });
    assert.ok(await page.locator('.kn-collection').evaluate(el => el.clientWidth) < 960);
    await shot('1440-light-directory');
    await page.evaluate(() => { window.firstEditor = knowledgeCurrentEntry(); });
    await wb.panels(page);
    await outline.waitFor();
    await directory.waitFor({ state: 'hidden' });
    await shot('1440-light-outline');
    await page.evaluate(() => shellSetNavCollapsed(true));
    await directory.waitFor();
    await outline.waitFor();
    assert.ok(await page.locator('.kn-collection').evaluate(el => el.clientWidth) >= 960);
    assert.equal(await page.evaluate(() => firstEditor === knowledgeCurrentEntry()), true);
    await page.evaluate(() => shellSetNavCollapsed(false));
    await directory.waitFor({ state: 'hidden' });
    await size(1024);
    await outline.waitFor({ state: 'hidden' });
    await fitViewport();
    await shot('1024-notes');

    await size(1440);
    const editor = page.locator('.kn-tiptap-content');
    await editor.locator('p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ABC');
    await page.keyboard.insertText('连输中文');
    assert.equal(await page.evaluate(() => firstEditor === knowledgeCurrentEntry()), true);
    const contentAfter = await page.evaluate(() => knowledgeCurrentEntry().getMarkdown());
    assert.match(contentAfter, /ABC连输中文/);
    await modKey('z');
    assert.equal(await page.evaluate(() => firstEditor === knowledgeCurrentEntry()), true);
    await page.keyboard.insertText('已留存');
    const currentSelection = await page.evaluate(() => ({ ...knowledgeCurrentEntry().tiptap.state.selection.toJSON() }));
    await page.evaluate(() => workbenchSetFocus(true));
    await settle();
    assert.deepEqual(await page.evaluate(() => knowledgeCurrentEntry().tiptap.state.selection.toJSON()), currentSelection);
    assert.equal(await editor.evaluate(el => el === document.activeElement), true);
    assert.equal(await page.locator('button:visible').filter({ hasText: '退出全屏' }).count(), 1);
    const focusAxis = await page.evaluate(() => {
      const content = document.querySelector('.kn-tiptap-content').getBoundingClientRect();
      const switcher = document.querySelector('.kn-doc-switcher > svg').getBoundingClientRect();
      return [content.left, switcher.left];
    });
    console.log('focus document and switcher edges', focusAxis);
    assert.ok(Math.abs(focusAxis[0] - focusAxis[1]) < 1);
    await shot('1440-focus-reading-axis');
    await page.locator('.kn-focus-exit').press('Space');
    await wb.showNoteDirectory(page);
    await page.locator('[data-kn-document="peer"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在右侧分屏对比', exact: true }).click();
    await page.locator('.kn-split').waitFor();
    const pane = page.locator('.kn-split-pane[data-kn-side="right"]');
    await resizeRepositoryWindow(app, page, 1024, 820);
    await pane.locator('.kn-tiptap-content td').first().click();
    const toolbar = pane.locator('.kn-tiptap-table-toolbar');
    await toolbar.waitFor();
    await pane.locator('.knowledge-body').evaluate(el => {
      const table = el.querySelector('table');
      el.scrollTop += table.getBoundingClientRect().top - el.getBoundingClientRect().top - 3;
    });
    await settle();
    await toolbar.waitFor();
    const box = await toolbar.boundingBox();
    const scroll = await pane.locator('.knowledge-body').boundingBox();
    const tableGeometry = await pane.locator('.tableWrapper').evaluate(el => ({
      scroll: el.scrollWidth, width: el.clientWidth, header: getComputedStyle(el.querySelector('th')).whiteSpace,
    }));
    assert.ok(box.y >= scroll.y && box.y + box.height <= scroll.y + scroll.height + 1);
    assert.ok(box.x + box.width <= scroll.x + scroll.width + 1);
    assert.ok(tableGeometry.scroll > tableGeometry.width);
    assert.equal(tableGeometry.header, 'nowrap');
    console.log('1024 split toolbar and table', { box, scroll, tableGeometry });
    if (process.argv.includes('--record-toolbar-overlap')) {
      const before = await toolbarGeometry(pane);
      const blocked = before.tableHits.find(hit => hit.inside && !hit.match && hit.hit);
      assert.ok(blocked, 'a visible table button is intercepted by a different control');
      await page.evaluate(() => window.addEventListener('pointerdown', event => {
        const button = event.target.closest('button');
        const bar = button?.closest('.knowledge-note-actions, .kn-tiptap-table-toolbar');
        window.toolbarOverlapClick = { bar: bar?.className, label: button?.getAttribute('aria-label') || button?.textContent, target: event.target.classList.value };
      }, { once: true, capture: true }));
      await shot('1024-split-table-toolbar-before');
      await page.mouse.click(blocked.point.x, blocked.point.y);
      const click = await page.evaluate(() => ({ ...window.toolbarOverlapClick, focused: Workbench.focus }));
      await fs.writeFile(path.join(out, 'toolbar-before.json'), JSON.stringify({ before, blocked, click }, null, 2));
      console.log('Reproduced intercepted table click', { blocked, click });
      assert.match(click.bar || '', /knowledge-note-actions/);
      assert.equal(click.focused, true);
      return;
    }
    const assertToolbarHits = snapshot => {
      const { table, notes, scroll, head, tableHits, noteHits } = snapshot;
      assert.equal(snapshot.viewport, 1024);
      assert.ok(table.top >= Math.max(scroll.top, head.bottom));
      assert.ok(table.bottom <= scroll.bottom && table.right <= scroll.right);
      assert.ok(table.top >= notes.bottom + 5, JSON.stringify({ table, notes }));
      const visible = tableHits.filter(hit => hit.inside);
      assert.ok(visible.length >= 2 && noteHits.length >= 2);
      assert.deepEqual([...visible, ...noteHits].filter(hit => !hit.match), []);
    };
    const pinned = await toolbarGeometry(pane);
    assertToolbarHits(pinned);
    const wrapper = pane.locator('.tableWrapper');
    await page.mouse.move(box.x + 35, pinned.scroll.top + 16);
    await page.mouse.wheel(350, 0);
    await wrapper.evaluate(el => new Promise(resolve => {
      if (el.scrollLeft) resolve();
      else el.addEventListener('scroll', () => resolve(), { once: true });
    }));
    await settle();
    const scrolled = await toolbarGeometry(pane);
    assert.ok(scrolled.tableScrollLeft > 0);
    assertToolbarHits(scrolled);
    await shot('1024-split-table-toolbar');

    const insert = toolbar.getByRole('button', { name: '下方插行', exact: true });
    const rows = () => wrapper.locator('tr').count();
    const initialRows = await rows();
    const insertHit = scrolled.tableHits.find(hit => hit.label === '下方插行');
    assert.ok(insertHit?.match);
    await page.mouse.click(insertHit.point.x, insertHit.point.y);
    assert.equal(await rows(), initialRows + 1);
    assert.equal(await page.evaluate(() => Workbench.focus), false);
    await page.keyboard.press(mod + '+z');
    assert.equal(await rows(), initialRows);

    await toolbar.getByRole('button', { name: '上方插行', exact: true }).focus();
    await page.keyboard.press('Tab');
    assert.equal(await insert.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Enter');
    assert.equal(await rows(), initialRows + 1);
    await page.keyboard.press(mod + '+z');
    assert.equal(await rows(), initialRows);

    const find = pane.locator('[data-kn-action="find"]');
    const focus = pane.locator('.kn-focus-button');
    const more = pane.locator('[data-wb-action="more"]');
    const pinTable = () => pane.locator('.knowledge-body').evaluate(el => {
      el.scrollTop += el.querySelector('table').getBoundingClientRect().top - el.getBoundingClientRect().top - 3;
    });
    await pinTable();
    await settle();
    await find.click();
    const search = pane.locator('.kn-find input[name="search"]');
    await search.waitFor();
    await pane.locator('.kn-find [name="toggleReplace"]').press('Enter');
    await pane.locator('.kn-find .kn-replace-row').waitFor();
    await pane.locator('.kn-find-mount').evaluate(el =>
      Promise.allSettled(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await settle();
    const expanded = await toolbarGeometry(pane);
    assertToolbarHits(expanded);
    assert.ok(expanded.notes.height > pinned.notes.height);
    await shot('1024-split-table-toolbar-expanded-find');
    await search.press('Escape');
    await find.focus();
    await page.keyboard.press('Tab');
    assert.equal(await focus.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Tab');
    assert.equal(await more.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Space');
    await page.locator('.wb-more-menu').waitFor();
    await page.keyboard.press('Escape');
    await fs.writeFile(path.join(out, 'toolbar-after.json'), JSON.stringify({
      pinned, scrolled, expanded, mouse: '下方插行后行数增加 1，未触发全屏',
      keyboard: 'Tab + Enter 插行；查找与替换展开；Tab + Space 打开更多',
    }, null, 2));
    assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
    assert.deepEqual(run.errors, []);
    console.log('PASS hidden 1024px toolbar hit testing, table horizontal scrolling, mouse and keyboard commands');
    if (toolbarOnly) return;
    await page.evaluate(() => workbenchSetFocus(true));
    await page.locator('.kn-focus-side').press('Enter');
    assert.equal(await page.locator('.kn-split-pane[data-active="true"]').getAttribute('data-kn-side'), 'left');
    await shot('1024-split-focus');
    await page.locator('.kn-focus-exit').click();
    await pane.locator('.kn-tiptap-content img[alt="试验图"]').click();
    const resize = pane.locator('.kn-image-resize');
    await resize.waitFor();
    const handle = await resize.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 120, handle.y + 25, { steps: 8 });
    await pane.getByText(/^\d+ px$/).waitFor();
    await shot('1024-split-image-resize');
    await page.mouse.up();
    await pane.locator('[data-wb-action="more"]').click();
    await page.locator('[data-wb-mode="source"]').click();
    await pane.locator('.cm-content').waitFor();
    await shot('1024-split-source');
    await pane.locator('[data-wb-action="more"]').click();
    await page.locator('[data-wb-mode="preview"]').click();
    await pane.locator('.kn-reading').waitFor();
    await shot('1024-split-reading');

    await page.locator('[data-kn-layout="merge"]').click();
    await page.locator('[data-pane="flow"]').click();
    await modKey('o');
    await page.locator('.resource-local-editor .kn-reading').waitFor();
    assert.equal(await page.evaluate(() => resourceViews.get(resourceWorkbench.active).content), bound.content);
    assert.equal(await page.locator('[data-resource-action="unlock"]:visible').count(), 1);
    await note();
    await page.evaluate(() => knowledgeAttach(knowledgeFindDocument('legacy-bound')));
    await page.waitForFunction(() => knowledgeActiveDocument()?.knowledgeNote?.filePath?.endsWith('外部文件名.md'));
    assert.equal(await app.evaluate(() => testPar.picks), 1);
    await page.locator('[data-kn-status-meta] [data-kn-action="copy-path"]').click();
    await page.waitForFunction(() => window.parityClipboard?.endsWith('外部文件名.md'));
    await wb.more(page);
    await page.locator('[data-action="reveal-knowledge-file"]').click();
    await page.waitForFunction(async () => Boolean(knowledgeActiveDocument()?.knowledgeNote?.filePath));
    assert.deepEqual(await app.evaluate(() => testPar.reveals), [file]);
    await modKey('k');
    await palette.getByRole('combobox').fill('外部文件名');
    await palette.getByText('从本地打开的标题', { exact: true }).first().waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => { state.uiPreferences.knowledgeShowFilename = true; render(); });
    await modKey('k');
    await palette.getByRole('combobox').fill('从本地打开的标题');
    await palette.getByText('外部文件名.md', { exact: true }).first().waitFor();
    await page.keyboard.press('Escape');
    const otherModifier = mod === 'Meta' ? 'Control' : 'Meta';
    await page.keyboard.press(otherModifier + '+k');
    await palette.getByRole('combobox').waitFor();
    await page.keyboard.press('Escape');
    await modKey('w');
    await page.waitForFunction(() => !knowledgeActiveDocument()?.knowledgeNote?.filePath);
    await page.keyboard.press(mod + '+Shift+c');
    assert.equal(await page.evaluate(() => parityClipboard), 'loop://task/owner');
    await page.evaluate(() => { window.parityClipboard = ''; });
    await page.locator('.kn-doc-switcher:visible').first().dispatchEvent('keydown', {
      key: 'C', shiftKey: true, metaKey: mod === 'Meta', ctrlKey: mod === 'Control', isComposing: true, keyCode: 229,
    });
    assert.equal(await page.evaluate(() => parityClipboard), '');
    await modKey('n');
    await page.locator('#create-form').waitFor();
    await page.keyboard.press('Escape');
    const taskMenu = page.locator('.ws-task-head [data-action="open-task-menu"]');
    await taskMenu.click();
    await page.locator('[data-action="copy-task-link"]').click();
    await page.waitForFunction(() => parityClipboard === 'loop://task/owner');
    await taskMenu.click();
    await page.locator('[data-action="copy-task-markdown"]').click();
    await page.waitForFunction(() => parityClipboard === taskMarkdown(shellActiveTask()));
    assert.match(await page.evaluate(() => parityClipboard), /完整保留的子节点/);
    await page.locator('[data-workspace-dismiss]').click();

    await size(1440);
    await page.evaluate(() => { state.theme = 'dark'; state.taskPane = 'flow'; render(); });
    await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
    await page.locator('[data-action="set-settings-page"][data-page="updates"]').click();
    assert.equal(await page.locator('.set-nav').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(22, 23, 27)');
    await page.locator('.set [data-work15="toggle"]').click();
    await page.locator('[data-work15="unlock-settings"]').click();
    await page.locator('#work15-password').fill('invalid-test-only');
    await page.locator('button[form="work15-unlock"][type="submit"]').click();
    await page.locator('[data-work-unlock-error]').getByText('密码不正确，请重试。').waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      LoopUiPreferences.update({ workNavigationEnabled: true });
      LoopWork.restorePreferences(state.uiPreferences);
      state.settingsOpen = false;
      clearWorkspaceFeedback();
      render();
    });
    const colors = await page.evaluate(() => ['.navigation', '.task-list-pane', '.workspace'].map(sel => getComputedStyle(document.querySelector(sel)).backgroundColor));
    assert.deepEqual(colors, ['rgb(20, 21, 24)', 'rgb(22, 23, 27)', 'rgb(24, 25, 28)']);
    const platformPalette = await page.evaluate(() => {
      const root = document.documentElement;
      const saved = [root.dataset.os, root.dataset.theme];
      root.dataset.os = 'windows';
      const expected = ['light', 'dark'].map(theme => {
        root.dataset.theme = theme;
        const computed = getComputedStyle(root);
        return ['--workspace-muted', '--workspace-faint'].map(key => computed.getPropertyValue(key).trim());
      });
      [root.dataset.os, root.dataset.theme] = saved;
      return expected;
    });
    assert.deepEqual(platformPalette, [['#5d606a', '#686b75'], ['#9ca0ab', '#858894']]);
    await shot('1440-dark-three-planes');
    await page.locator('.work15-pill').press('Enter');
    for (const tab of ['current', 'schedule', 'queue']) {
      await page.locator(`[data-work15="tab"][data-tab="${tab}"]`).click();
      await shot('1440-dark-work-' + tab);
    }
    await page.locator('.dialog-head [data-work15="close"]').click();
    assert.equal(await page.locator('.work15-pill').evaluate(el => el === document.activeElement), true);

    // Use actual BrowserWindow bounds and IPC. The real widget stays hidden.
    await page.evaluate(async () => {
      await personalTaskTrack.todayWidget.show();
      await personalTaskTrack.todayWidget.setPreferences({ position: 'custom',
        customBounds: { x: screenX + innerWidth - 360, y: screenY + innerHeight - 280 } });
    });
    await page.waitForFunction(() => todayWidgetWindowState.bounds?.x > screenX + innerWidth - 430 &&
      todayWidgetWindowState.bounds?.y > screenY + innerHeight - 430);
    await page.evaluate(() => {
      appUpdateState = normalizeAppUpdateState({ status: 'available', supported: true, version: '0.3.0' });
      refreshUpdateSurfaces();
    });
    const update = page.locator('#updatePromptHost');
    await update.locator('.upd-prompt').waitFor();
    assert.equal(await page.evaluate(() => {
      const r = document.querySelector('#updatePromptHost').getBoundingClientRect();
      return screenX + r.right <= todayWidgetWindowState.bounds.x;
    }), true);
    await shot('1440-dark-update-widget-avoidance');
    await update.locator('button[data-update-prompt-action="snooze"]').first().click();
    await page.waitForTimeout(1900);
    assert.equal(await visible('.feature-guide-card'), false);
    await page.evaluate(() => personalTaskTrack.todayWidget.hide());
    await page.locator('.feature-guide-card').waitFor();
    await shot('1440-dark-guide');
    await page.locator('[data-feature-guide-dismiss]').click();
    assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);

    await page.evaluate(() => showWorkspaceFeedback('查验操作回执的底部间距'));
    const toast = await page.locator('.workspace-toast .workspace-feedback').boundingBox();
    assert.ok(Math.abs(await page.evaluate(() => innerHeight) - toast.y - toast.height - 18) < 1);
    assert.equal(await page.locator('.workspace-foot').count(), 0);
    await shot('1440-dark-toast');
    await page.locator('[data-workspace-dismiss]').click();
    assert.equal(await visible('.workspace-toast .workspace-feedback'), false);

    await page.locator('[data-task-row="restore-member"] .task-select').click();
    await taskMenu.click();
    await page.locator('[data-action="delete-task"][data-task-id="restore-member"]').click();
    await page.locator('[data-recovery26="commit-delete"]').click();
    await page.waitForFunction(() => r26Archive().some(item => item.objectId === 'restore-member') && !recovery26Busy);
    const archived = await page.evaluate(() => r26Archive().find(item => item.objectId === 'restore-member').record);
    assert.equal(archived.notes, '# 恢复笔记原文');
    assert.equal(archived.nodes[0].children[0].note, '原节点笔记');
    await page.locator('[data-recovery26="undo"]').click();
    await page.waitForFunction(() => state.activeTaskId === 'restore-member' && !Recovery26Persisting);
    assert.ok(await page.evaluate(() => state.tasks.some(task => task.id === 'restore-member')));

    const deleteGroup = async () => {
      await page.getByRole('button',{name:'分组：归档验证分组',exact:true}).click({button:'right'});
      await page.getByRole('menuitem',{name:'删除分组…'}).click();
      const dialog = page.getByRole('dialog',{name:'删除分组'});
      await dialog.locator('[name=groupPolicy][value=delete]').check();
      await dialog.locator('button[type=submit]').click();
      await dialog.waitFor({ state: 'detached' });
      await page.locator('[data-recovery26="undo"]').waitFor();
      await page.waitForFunction(() => !state.tasks.some(task => task.id === 'restore-member') && !recovery26Busy);
    };
    await deleteGroup();
    await page.locator('[data-recovery26="undo"]').click();
    await page.waitForFunction(() => state.activeTaskId === 'restore-member' && !Recovery26Persisting);
    assert.ok(await page.evaluate(() => state.tasks.some(task => task.id === 'restore-member')));
    await deleteGroup();
    await require('./workbench-helpers.cjs').openTrash(page);
    await page.locator('.tr-wrap').waitFor();
    const entryId = await page.evaluate(() => r26Archive().find(item => item.objectId === 'parity-group').id);
    await page.locator(`[data-recovery26="select"][data-id="${entryId}"]`).click();
    await page.locator('[data-recovery26="restore"]').click();
    await page.waitForFunction(() => state.tasks.some(task => task.id === 'restore-member') && !recovery26Busy);
    assert.equal(await page.evaluate(() => flushSave()), true);
    const persisted = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    const restored = persisted.tasks.find(task => task.id === 'restore-member');
    assert.equal(restored.groupId, 'parity-group');
    assert.equal(restored.notes, '# 恢复笔记原文');
    assert.equal(restored.nodes[0].children[0].note, '原节点笔记');
    assert.deepEqual(run.errors, []);
    await run.close();

    run = await start();
    ({ page, app } = run);
    await page.waitForFunction(() => workspaceLoaded);
    assert.match(await page.evaluate(() => state.tasks.find(task => task.id === 'owner').notes), /已留存/);
    console.log('PASS hidden Electron layout, editing, shortcuts, real file picker IPC, toast and restart');
  } catch (error) {
    await run?.page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await run?.close().catch(() => {});
    await fs.rm(profile, { force: true, recursive: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
