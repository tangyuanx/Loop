// Production directory drags and pane switchers use the existing split sessions.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const wb = require('./workbench-helpers.cjs');

(async () => {
  const ids = ['a', 'b', 'c', 'd'];
  const run = await launchRepository({
    tasks: [task('owner', { knowledgeNoteIds: ids })],
    knowledgeDocuments: ids.map(id => ({
      id, title: '笔记 ' + id, notes: '# ' + id + '\n\n' + ('正文、选区、撤销和独立查找。\n\n').repeat(100),
    })),
    markdownMode: 'source',
    knowledgeWorkspace: { taskId: 'owner', visible: true, activeId: 'a', tabsByTask: { owner: ids }, lastByTask: { owner: 'a' } },
  }, 'split-directory');
  const { app, page, profile } = run;
  const note = id => page.locator(`[data-kn-document="${id}"]`);
  const pane = side => page.locator(`[data-kn-side="${side}"]`);
  const preview = page.locator('.kn-tab-drop-preview');
  const ghost = page.locator('.kn-tab-drag-ghost');
  const groups = () => page.evaluate(() => {
    const split = knowledgeSplitLayout();
    return split && [split.leftTabs, split.rightTabs];
  });
  const point = async (side, split = false) => {
    const target = (split ? pane(side) : page.locator('.kn-documents')).locator('.knowledge-note-surface');
    const box = await target.boundingBox();
    return { x: box.x + box.width * (split ? 0.6 : side === 'left' ? 0.35 : 0.75), y: box.y + box.height / 2 };
  };
  const begin = async (id, { x, y }) => {
    await note(id).scrollIntoViewIfNeeded();
    const box = await note(id).boundingBox();
    assert.ok(box, `directory row ${id} must be visible before dragging`);
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 10 });
  };
  const end = async () => {
    await page.mouse.up();
    assert.equal(await page.locator('.kn-tab-drag-ghost, .kn-tab-drop-preview, [data-kn-insert], .kn-tab-dragging').count(), 0);
  };
  const switchPane = async (side, id) => {
    await pane(side).locator('.kn-doc-switcher').click();
    await page.locator(`.kn-quick-switch [data-kn-switch="${id}"]`).click();
    await pane(side).locator(`.knowledge-pane[data-task-id="${id}"] .cm-content`).waitFor();
  };
  try {
    await page.waitForFunction(() => knowledgeCurrentEntry('a')?.view);
    await resizeRepositoryWindow(app, page, 1024, 820);
    await wb.showNoteDirectory(page);
    await page.evaluate(() => {
      const entry = window.originalEditor = knowledgeCurrentEntry('a');
      entry.insertText('待保存的编辑 ');
      entry.view.dispatch({ selection: { anchor: 30, head: 43 } });
    });
    const original = await page.evaluate(() => originalEditor.getMarkdown());
    await begin('d', await point('right'));
    assert.equal(await preview.getAttribute('data-kn-drop-side'), 'right');
    assert.equal(await ghost.locator('.kn-name').textContent(), 'd');
    assert.equal(await ghost.evaluate(element => getComputedStyle(element).pointerEvents), 'none');
    assert.equal(await groups(), null);
    await page.keyboard.press('Escape');
    await end();
    assert.equal(await groups(), null);
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry('a') === originalEditor), true);

    await begin('d', await point('right'));
    await end();
    await pane('right').locator('.knowledge-pane[data-task-id="d"] .cm-content').waitFor();
    assert.deepEqual(await groups(), [['a', 'b', 'c'], ['d']]);
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry('a') === originalEditor), true);
    assert.equal(await page.evaluate(() => originalEditor.getMarkdown()), original);

    await wb.closeNoteDirectory(page);
    await switchPane('left', 'b');
    await switchPane('right', 'c');
    assert.deepEqual(await groups(), [['a', 'b'], ['d', 'c']]);
    await switchPane('left', 'a');
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry('a') === originalEditor), true);
    assert.equal(await page.evaluate(() => originalEditor.getMarkdown()), original);

    await wb.showNoteDirectory(page);
    await begin('b', await point('right', true));
    await end();
    await pane('right').locator('.knowledge-pane[data-task-id="b"] .cm-content').waitFor();
    assert.deepEqual(await groups(), [['a'], ['d', 'c', 'b']]);
    await page.evaluate(async () => { save(); await flushSave(); });
    const disk = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.deepEqual(disk.tasks[0].knowledgeNoteIds, ids);
    assert.deepEqual(disk.knowledgeWorkspace.splitsByTask.owner.rightTabs, ['d', 'c', 'b']);
    await page.reload();
    const workbench = page.getByRole('region', { name: '知识笔记工作台', exact: true });
    await workbench.locator('[data-resource-tab="note:b"][aria-selected="true"]').waitFor();
    assert.deepEqual(await workbench.locator('[data-resource-tab]').evaluateAll(tabs => tabs.map(tab => tab.dataset.resourceTab)),
      disk.knowledgeWorkspace.tabsByTask.owner.map(id => 'note:' + id));
    // Reload migrates the active surface. Re-enter the legacy session to
    // exercise its persisted pane ordering and the original merge behavior.
    await wb.openLegacyTaskNotes(page);
    await pane('right').locator('.knowledge-pane[data-task-id="b"] .cm-content').waitFor();
    assert.deepEqual(await groups(), [['a'], ['d', 'c', 'b']]);

    await wb.showNoteDirectory(page);
    await begin('a', await point('right', true));
    await end();
    await page.locator('.kn-split').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => knowledgeActiveDocument().id), 'a');
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), original);
    assert.deepEqual(run.errors, []);
    console.log('PASS directory drag preview, cancellation, split creation and merge, pane switchers, editor reuse, draft and persisted split order');
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
