// Exercise the same hidden window, registered file and local web view as production.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createWorkbenchFiles } = require('../app/main/workbench-files.cjs');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

async function run() {
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'loop-resource-index-')));
  const server = http.createServer((_, response) => response.end('<title>Reference</title>'));
  let session;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/ref-route';
    const file = path.join(profile, 'approved-source.ts');
    await fs.writeFile(file, 'const externalNeedle = 42;');
    const local = await createWorkbenchFiles(profile).approve(file);
    assert.ok(local.success);
    session = await launchRepository({
      activeTaskId: 'one',
      tasks: [task('one', {
        description: '背景很长，验证折行。'.repeat(30), hypothesis: '最新进展', conclusion: '最终结论',
        knowledgeNoteIds: ['doc'], nodes: [{ id: 'parent', title: '完成', status: 'done',
          children: [{ id: 'child', status: 'done', title: '子节点', children: [] }] }],
      })],
      knowledgeDocuments: [{ id: 'doc', title: '资料标题', creatorTaskId: 'one',
        notes: '正文检索\n\n~~~js\nconst codeNeedle = 1\n~~~' }],
      uiPreferences: { lastSeenAppVersion: require('../package.json').version },
    }, 'resource-index', '', [], { profile });
    const { page, app } = session;
    await resizeRepositoryWindow(app, page, 1280, 820);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(async url => {
      state.fontScale = 'current';
      await refreshWorkbenchIndex();
      resourceRegisterWeb(url);
      render();
    }, url);
    const control = name => page.locator('[data-resource-action="' + name + '"]:visible');
    const header = page.locator('.topbar');
    const index = page.locator('.resource-index');
    const toggle = () => header.locator('[data-resource-action="index"]').click();
    const rows = index.locator('.resource-index-row');
    const row = key => index.locator('.resource-index-row[data-key="' + key + '"]');
    const star = key => index.locator('.resource-star[data-key="' + key + '"]');
    const menu = page.locator('.resource-menu');
    const typography = selector => page.locator(selector).first().evaluate(el => {
      const css = getComputedStyle(el);
      return [css.fontSize, css.fontWeight];
    });
    assert.deepEqual(await typography('.work-head .task-title .title-edit'), ['20px', '600']);
    assert.deepEqual(await typography('.list-heading h2'), ['13px', '600']);
    assert.equal((await typography('.flow-row.done.is-parent .node-title'))[1], '400');
    assert.equal((await page.locator('.flow-row.done.is-parent .node-title').first().boundingBox()).height, 28);
    assert.equal(await page.locator('.brief21-docked.is-folded .task-material-row [data-resource-action="quick-open"]').innerText(), '资料标题');
    const materials = page.locator('.brief-h .brief-materials');
    assert.equal(await materials.innerText(), '资料 1');
    assert.deepEqual(await page.locator('.pdock > button').evaluateAll(buttons =>
      buttons.map(button => button.dataset.slot || button.dataset.resourceAction)),
      ['schedule', 'priority', 'today', 'marks', 'quick-switch']);
    assert.equal((await page.locator('.brief-h').boundingBox()).height, 26);
    assert.ok(await materials.evaluate(button => {
      const marks = button.previousElementSibling.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return rect.left >= marks.right && rect.right === button.parentElement.getBoundingClientRect().right;
    }));
    assert.match(await page.locator('.brief-preview').innerText(), /最终结论/);
    await materials.click();
    await menu.getByRole('menuitemradio').click();
    await page.locator('.task-unified-workbench').waitFor();
    await page.locator('.task-unified-tabbar [data-resource-action="task-tab-select"][data-key="flow"]').click();
    await page.locator('[data-brief21-toggle]').click();
    assert.equal(await materials.boundingBox(), null);
    assert.equal((await page.locator('.task-material-chip').boundingBox()).height, 24);
    assert.ok(await page.locator('.brief-rows').evaluate(el => el.scrollHeight <= el.clientHeight + 1 &&
      el.querySelector('[data-k=concl]').getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom));
    await resizeRepositoryWindow(app, page, 1024, 720);
    await page.evaluate(() => { loopSetPreviewClock('2026-11-26T17:35'); render(); });
    const date = page.locator('.nav-footer-date.is-preview');
    assert.equal(await date.getAttribute('aria-label'), '预览 2026-11-26');
    assert.ok(await date.isVisible());
    assert.ok(await date.evaluate(el => el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right));
    await page.evaluate(() => { loopClearPreviewClock(); render(); });
    await resizeRepositoryWindow(app, page, 1280, 820);
    await control('enter').click();
    await toggle();
    await row('note:doc').click();
    assert.deepEqual(await typography('.resource-doc-title'), ['20px', '600']);
    assert.equal((await index.boundingBox()).width, 276);
    assert.equal((await index.locator('.resource-index-list').boundingBox()).y, 86);
    assert.equal(await rows.count(), 3);
    for (const [filter, count] of [['note', 1], ['local', 1], ['web', 1], ['all', 3]]) {
      const segment = index.locator('[data-resource-index-filter="' + filter + '"]');
      await segment.click();
      assert.equal(await segment.getAttribute('aria-pressed'), 'true');
      assert.equal(await rows.count(), count);
    }
    const choose = async (name, key) => {
      await control('index-task-filter').click();
      const option = menu.locator('[data-resource-action="' + name + '"][data-key="' + key + '"]');
      await option.click();
    };
    for (const sort of ['updated', 'title', 'opened']) {
      await choose('index-sort', sort);
      await control('index-task-filter').click();
      assert.equal(await menu.locator('[data-resource-action=index-sort][aria-checked=true]').getAttribute('data-key'), sort);
      await page.keyboard.press('Escape');
    }
    await choose('filter-task', 'one');
    assert.deepEqual(await rows.evaluateAll(els => els.map(el => el.dataset.key)), ['note:doc']);
    await choose('filter-task', '');
    await choose('only-open', '');
    assert.equal(await rows.count(), 1);
    await choose('only-open', '');
    await choose('only-starred', '');
    assert.equal(await rows.count(), 0);
    await choose('only-starred', '');
    await control('index-search').click();
    const search = page.locator('[data-resource-index-query]');
    for (const [term, key] of [['资料标题', 'note:doc'], ['正文检索', 'note:doc'], ['CODENEEDLE', 'note:doc'],
      ['ref-route', 'web:' + url], ['approved-source', local.id], [path.basename(profile), local.id], ['externalneedle', local.id]]) {
      await search.fill(term);
      await row(key).waitFor();
      assert.equal(await rows.count(), 1, term);
    }
    await control('index-search').click();
    for (const key of [local.id, 'note:doc', 'web:' + url]) {
      await row(key).hover();
      await star(key).click();
      assert.equal(await star(key).getAttribute('aria-pressed'), 'true');
      assert.equal(await rows.first().evaluate(el => el.nextElementSibling.getAttribute('aria-pressed')), 'true');
    }
    await row('web:' + url).click();
    const viewerStar = page.locator('.resource-browser-bar [data-resource-action=favorite]');
    assert.equal(await viewerStar.getAttribute('aria-pressed'), 'true');
    await viewerStar.click();
    assert.equal(await star('web:' + url).getAttribute('aria-pressed'), 'false');
    await star('web:' + url).click();
    assert.equal(await viewerStar.getAttribute('aria-pressed'), 'true');
    await row('note:doc').click();
    await row(local.id).click({ button: 'right' });
    assert.deepEqual(await menu.locator('[data-resource-action]').evaluateAll(items => items.map(i => i.dataset.resourceAction)),
      ['open', 'open-right', 'favorite', 'rename-resource', 'link-task', 'delete-resource']);
    await menu.locator('[data-resource-action=open-right]').click();
    const canvas = page.locator('.resource-dual');
    await canvas.locator('.resource-reader:last-child .resource-file').waitFor();
    for (const width of [1280, 1024]) {
      await resizeRepositoryWindow(app, page, width, width === 1280 ? 820 : 720);
      const before = await canvas.boundingBox();
      await toggle();
      assert.equal((await index.boundingBox()).width, 276);
      assert.deepEqual(await canvas.boundingBox(), before);
      await toggle();
    }
    await control('note-menu').click();
    await menu.locator('[data-resource-action=exit-dual]').click();
    assert.equal(await control('new-tab').getAttribute('title'), '打开起始页');
    await control('new-tab').click();
    await page.locator('[data-resource-omni]').waitFor();
    await toggle();
    assert.equal(await control('new-tab').getAttribute('title'), '新建笔记');
    await control('create-index-note').click();
    assert.equal(await menu.getByRole('menuitem').count(), 3);
    await page.keyboard.press('Escape');
    await control('new-tab').click();
    await page.waitForFunction(() => resourceWorkbenchNote() && resourceWorkbenchNote().id !== 'doc');
    await page.waitForFunction(() => document.activeElement.matches('.kn-tiptap-content'));
    await page.keyboard.insertText('第一行正文');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('第二行正文');
    await page.waitForFunction(() => resourceWorkbenchNote().notes.includes('第二行正文'));
    assert.equal(await page.locator('[data-resource-title]').inputValue(), '未命名');
    await toggle();
    const noteCount = () => page.evaluate(() => state.knowledgeDocuments.length);
    const count = await noteCount();
    await control('create-index-note').click({ button: 'right' });
    assert.equal(await noteCount(), count + 1);
    await page.keyboard.press('ControlOrMeta+n');
    assert.equal(await noteCount(), count + 2);
    assert.deepEqual(session.errors, []);
    console.log('PASS brief, titles, favorites, search, context menu, drawer and tab creation');
  } finally {
    await session?.close();
    await fs.rm(profile, { recursive: true, force: true });
    server.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
