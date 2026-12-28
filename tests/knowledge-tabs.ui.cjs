/* Production Electron, isolated Markdown files and background renderer input. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const { readTaskData } = require('../app/main/storage.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const wb = require('./workbench-helpers.cjs');

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function main() {
  const files = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-collection-files-'));
  const out = process.env.LOOP_TEST_SCREENSHOT_DIR || path.join(files, 'evidence');
  await fs.mkdir(out, { recursive: true });
  const directory = path.join(files, 'references');
  await fs.mkdir(directory);
  const originalFile = path.join(files, 'Technical filename.md');
  const temporaryFile = path.join(directory, 'Reference file.md');
  const heading = '一个很长的文档标题用于验证正文的首行会避开悬浮全屏和查找按钮';
  const markdown = `# ${heading}\n\n## 验收小节\n\n这里记录阅读内容。\n`;
  await fs.writeFile(originalFile, markdown);
  await fs.writeFile(temporaryFile, '# 临时文档标题\n\n临时正文。\n');
  const original = await readKnowledgeDocument(originalFile);
  const reference = await readKnowledgeDocument(temporaryFile);
  const children = Array.from({ length: 13 }, (_, i) => ({ id: 'doc-' + (i + 2), title: '交付计划 ' + (i + 2), notes: '# 交付计划 ' + (i + 2) + '\n\n计划详情。\n' }));
  const ids = ['owner', ...children.map(note => note.id)];
  const run = await launchRepository({
    tasks: [
      task('owner', { title: '实际任务', knowledgeNoteIds: ids, notes: markdown, knowledgeNote: { ...original, title: 'Technical filename', documentState: 'SAVED' } }),
      task('one', { title: '单篇任务', notes: '# 单篇文档' }),
    ],
    knowledgeDocuments: [...children, { id: 'ref', title: 'Reference file', notes: reference.content,
      knowledgeNote: { ...reference, title: 'Reference file', documentState: 'SAVED' } }],
    knowledgeWorkspace: { visible: true, taskId: 'owner', activeId: 'owner', tabsByTask: { owner: ['owner'] }, recentIds: ['ref', 'one'], lastByTask: { owner: 'owner' } },
  }, 'knowledge-collection');
  const { app, page, profile } = run;
  const row = id => page.locator(`[data-kn-row="${id}"]`);
  const select = id => row(id).locator('[data-kn-document]');
  const nav = page.locator('.kn-directory');
  const filter = page.locator('[data-kn-filter]');
  const docbar = page.locator('.kn-docbar[data-kn-docbar=""]');
  const popup = page.locator('.kn-quick-switch');
  const query = popup.getByRole('combobox');
  const metadata = page.locator('[data-kn-status-meta]');
  const pane = side => page.locator(`[data-kn-side="${side}"]`);
  const active = id => page.waitForFunction(id => knowledgeActiveDocument()?.id === id && knowledgeCurrentEntry()?.root?.isConnected, id);
  const action = (wrapper, name) => wrapper.locator(`[data-kn-action="${name}"]`);
  const shot = name => page.screenshot({ path: path.join(out, name + '.png') });
  const owned = () => page.locator('[data-kn-owned] > [data-kn-row]').evaluateAll(rows => rows.map(row => row.dataset.knRow));
  const storage = async () => {
    await page.evaluate(() => flushSave());
    return readTaskData(profile);
  };
  const visible = async (locator, expected) => locator.waitFor({ state: expected ? 'visible' : 'hidden' });
  const check = label => console.log('PASS ' + label);
  const neutral = async locator => {
    const styles = await locator.evaluate(input => {
      const read = el => {
        const css = getComputedStyle(el);
        return { background: css.backgroundColor, border: css.borderBottomWidth, outline: css.outlineStyle, shadow: css.boxShadow };
      };
      return { field: read(input), parent: read(input.parentElement) };
    });
    assert.equal(styles.field.background, 'rgba(0, 0, 0, 0)');
    assert.equal(styles.field.outline, 'none');
    assert.equal(styles.field.shadow, 'none');
    assert.ok(parseFloat(styles.field.border) <= 1);
    for (const [, r, g, b] of styles.parent.shadow.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
      assert.ok(+g <= Math.max(+r, +b) + 5, styles.parent.shadow);
    }
    return styles;
  };

  try {
    await resizeRepositoryWindow(app, page, 1520, 850);
    await active('owner');
    await visible(nav, true);
    await visible(docbar, false);
    assert.equal(String((await owned()).length), '14');
    assert.equal(Math.round((await nav.boundingBox()).width), 210);
    assert.deepEqual(await owned(), ids);
    assert.equal(await select('owner').locator('.kn-name').textContent(), heading);
    assert.equal(await page.locator('.knowledge-document-meta').count(), 0);
    assert.match(await metadata.innerText(), /Technical filename\.md.* 字.*分钟.*修改/s);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copiedNotePath = text; } } });
    });
    await action(metadata, 'copy-path').click();
    assert.equal(await page.evaluate(() => window.copiedNotePath), 'Technical filename.md');
    await shot('wide');
    check('wide owned collection includes notes that were never opened and uses the document heading');

    await filter.fill('交计14');
    await visible(row('doc-14'), true);
    assert.equal(await nav.locator('[data-kn-row]:not([hidden])').count(), 1);
    await filter.fill('没有匹配文档');
    await visible(nav.locator('[data-kn-directory-empty]'), true);
    await filter.press('Escape');
    assert.equal(await nav.locator('[data-kn-row]:not([hidden])').count(), 14);

    const from = await select('doc-4').boundingBox(), to = await select('doc-2').boundingBox();
    await page.mouse.move(from.x + 25, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 25, to.y + 2, { steps: 10 });
    await page.mouse.up();
    assert.deepEqual((await owned()).slice(0, 4), ['owner', 'doc-4', 'doc-2', 'doc-3']);
    assert.deepEqual((await storage()).tasks.find(task => task.id === 'owner').knowledgeNoteIds.slice(0, 4), ['owner', 'doc-4', 'doc-2', 'doc-3']);
    assert.equal(await select('owner').getAttribute('aria-current'), 'true');
    check('fuzzy directory filter and vertical reorder persist the owned order without selecting a dragged note');

    await select('doc-2').dblclick();
    const renameTitle = page.locator('#kn-rename-title');
    assert.equal(await renameTitle.inputValue(), '交付计划 2');
    await renameTitle.fill('文档标题 #2');
    await renameTitle.press('Enter');
    await renameTitle.waitFor({ state: 'detached' });
    assert.equal(await select('doc-2').locator('.kn-name').textContent(), '文档标题 #2');
    assert.equal(await page.locator('.kn-tiptap-content h1').first().textContent(), '文档标题 #2');
    assert.equal(await page.evaluate(() => knowledgeFindDocument('doc-2').knowledgeNote.filePath), null);
    await select('owner').click();
    await active('owner');
    check('renaming in document-title mode updates the Markdown H1 independently of file naming');

    const entry = await page.evaluateHandle(() => knowledgeCurrentEntry());
    await wb.more(page);
    await page.getByRole('menuitemcheckbox', { name: '显示文件名与路径' }).click();
    assert.equal(await select('owner').locator('.kn-name').textContent(), 'Technical filename.md');
    assert.equal(await page.evaluate(editor => knowledgeCurrentEntry() === editor, entry), true);
    await select('owner').dblclick();
    await page.locator('#kn-rename-title').fill('Updated file.md');
    await page.locator('#kn-rename-title').press('Enter');
    await page.locator('#kn-rename-title').waitFor({ state: 'detached' });
    assert.equal(await fs.readFile(path.join(files, 'Updated file.md'), 'utf8'), markdown);
    assert.match(await metadata.innerText(), /Updated file\.md/);
    assert.equal(await page.evaluate(editor => knowledgeCurrentEntry() === editor, entry), true);
    await entry.dispose();
    assert.equal((await storage()).uiPreferences.knowledgeShowFilename, true);
    check('filename preference and inline rename use real persistence and reuse the editor');

    await wb.more(page);
    await action(page.locator('.wb-more-menu'), 'recent').click();
    await page.locator('.kn-switcher-list [data-kn-note="ref"]').click();
    await active('ref');
    await visible(row('ref'), true);
    assert.equal(String((await owned()).length), '14');
    assert.match(await page.locator('.kn-temp-bar').innerText(), /临时打开 · 未归属当前任务/);
    assert.match(await row('ref').locator('.kn-name').textContent(), /Reference file\.mdreferences/);
    assert.match(await metadata.innerText(), /references\/Reference file\.md/);
    await action(page.locator('.kn-temp-bar'), 'membership').click();
    await page.waitForFunction(() => !document.querySelector('.kn-temp-bar') && !knowledgeMembershipBusy.size);
    assert.equal(String((await owned()).length), '15');
    assert.ok((await storage()).tasks.find(task => task.id === 'owner').knowledgeNoteIds.includes('ref'));
    assert.equal(await row('ref').locator('[data-kn-detach]').count(), 0);
    await row('ref').hover();
    await row('ref').locator('[data-kn-row-menu]').click();
    await page.getByRole('menuitem', { name: '移出本任务' }).click();
    await row('ref').waitFor({ state: 'detached' });
    assert.ok(!(await storage()).tasks.find(task => task.id === 'owner').knowledgeNoteIds.includes('ref'));
    assert.equal(await fs.readFile(temporaryFile, 'utf8'), reference.content);
    await page.locator('[data-kn-undo-membership="ref"]').click();
    await page.waitForFunction(() => state.tasks.find(task => task.id === 'owner').knowledgeNoteIds.includes('ref') && !knowledgeMembershipBusy.size);
    await row('ref').waitFor();
    assert.ok((await storage()).tasks.find(task => task.id === 'owner').knowledgeNoteIds.includes('ref'));
    check('temporary note joining, menu removal and undo update real membership without touching the file');

    await resizeRepositoryWindow(app, page, 1024, 700);
    await visible(nav, false);
    await visible(docbar, true);
    assert.equal(Math.round((await docbar.boundingBox()).height), 36);
    await action(docbar, 'switcher').click();
    await query.fill('交计14');
    assert.equal(await popup.getByRole('option').count(), 1);
    await query.press('ArrowDown');
    await query.press('Enter');
    await active('doc-14');
    await visible(popup, false);
    await action(docbar, 'switcher').click();
    await query.press('Escape');
    assert.equal(await page.locator(':focus').getAttribute('data-kn-switcher-side'), '');
    await page.getByRole('button', { name: '上一篇笔记', exact: true }).click();
    await active('doc-13');
    await page.getByRole('button', { name: '下一篇笔记', exact: true }).press('Enter');
    await active('doc-14');
    await shot('narrow');
    await wb.more(page);
    await action(page.locator('.wb-more-menu'), 'recent').click();
    await page.locator('.kn-switcher-list [data-kn-note="one"]').click();
    await active('one');
    await action(docbar, 'switcher').click();
    await popup.getByRole('group', { name: '临时打开', exact: true }).waitFor();
    await popup.locator('[data-kn-detach="one"]').click();
    const confirmation = page.locator('[data-knowledge-close="one"]');
    await confirmation.getByRole('button', { name: '保留草稿并关闭' }).click();
    await confirmation.waitFor({ state: 'detached' });
    await active('doc-14');
    await page.locator('[data-kn-reopen]').click();
    await active('one');
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), '# 单篇文档');
    await page.locator('.kn-temp-bar [data-kn-detach="one"]').click();
    await confirmation.getByRole('button', { name: '保留草稿并关闭' }).click();
    await active('doc-14');
    check('temporary switcher close confirms unbound content and reopens the same draft');
    check('narrow docbar supports fuzzy search, keyboard selection, Escape and stepping');

    await action(docbar, 'directory').click();
    await visible(nav, true);
    await action(nav, 'directory').click();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await action(docbar, 'directory').click();
      const before = await neutral(filter);
      await filter.hover();
      await filter.focus();
      const after = await neutral(filter);
      assert.equal(before.parent.background, after.parent.background);
      assert.notEqual(before.parent.shadow, after.parent.shadow);
      await action(nav, 'directory').click();
      await action(docbar, 'switcher').click();
      assert.notEqual((await neutral(query)).parent.shadow, 'none');
      await query.press('Escape');
    }
    check('light and dark directory and switcher searches use neutral inset focus');

    await page.locator('.kn-focus-button').click();
    await visible(nav, false);
    await page.locator('.kn-focus-exit').waitFor();
    assert.ok((await page.locator('.kn-focus-exit').boundingBox()).x < 160);
    await page.keyboard.press(modifier + '+Shift+Backslash');
    await visible(nav, true);
    await select('doc-13').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在右侧分屏对比' }).click();
    await pane('right').locator('.knowledge-pane[data-task-id="doc-13"]').waitFor();
    await visible(nav, true);
    assert.equal(await pane('left').isVisible(), false, 'focus shows only the active split');
    await page.locator('.kn-focus-exit').click();
    await visible(nav, false);
    await pane('left').locator('.kn-doc-switcher').click();
    await query.fill('交付计划 12');
    await query.press('Enter');
    await pane('left').locator('.knowledge-pane[data-task-id="doc-12"]').waitFor();
    await pane('left').locator('.kn-focus-button').click();
    await shot('focus-split-dark');
    await page.locator('.kn-focus-exit').click();
    await visible(nav, false);
    await pane('right').locator('[data-kn-layout="merge"]').click();
    await page.locator('.kn-split').waitFor({ state: 'detached' });
    check('fullscreen remembers its directory separately and retains both split document switchers');

    await page.locator('[data-task-row="one"] .task-select').click();
    if (!await page.locator(".knowledge-pane").isVisible()) await require('./workbench-helpers.cjs').openLegacyTaskNotes(page);
    await active('one');
    await visible(nav, false);
    await visible(docbar, true);
    assert.equal(await docbar.locator('.kn-docbar-step').count(), 0);
    assert.match(await docbar.locator('.kn-name').textContent(), /单篇任务\.md/);
    await page.evaluate(() => flushSave());
    await page.reload();
    await require('./workbench-helpers.cjs').openLegacyTaskNotes(page);
    await active('one');
    assert.match(await docbar.locator('.kn-name').textContent(), /单篇任务\.md/);
    await page.locator('[data-action="toggle-settings"]:visible').first().click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    const preference = page.getByRole('switch', { name: '知识笔记显示文件名' });
    assert.equal(await preference.getAttribute('aria-checked'), 'true');
    await preference.click();
    assert.equal(await preference.getAttribute('aria-checked'), 'false');
    assert.equal((await storage()).uiPreferences.knowledgeShowFilename, false);
    assert.deepEqual(run.errors, []);
    check('single-note view stays compact and filename display survives reload');
    console.log('Knowledge collection evidence: ' + out);
  } catch (error) {
    await shot('failure').catch(() => {});
    console.error('Knowledge collection evidence: ' + out);
    throw error;
  } finally {
    await run.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
