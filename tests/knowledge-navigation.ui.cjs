// Real workbench navigation, editor instances and locally authorized resources.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const { openWorkbenchNote } = require('./workbench-helpers.cjs');

const paragraphs = label => Array.from({ length: 100 }, (_, i) => `${label}第${i + 1}段：保留原文、草稿、选区与阅读位置。\n\n`).join('');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-navigation-'));
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>导航网页</title><h1>返回来源笔记</h1>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/page`;
  const sourceKey = 'note:source';
  const webKey = 'web:' + url;
  const source = '# 来源笔记\n\n' + paragraphs('来源') + '[打开B](./reference/B.md)\n\n[打开网页](' + url + ')\n\n[[note:third|内部笔记C]]\n\n[缺失文件](./missing.md)\n\n[回到标题](#来源笔记)\n\n' + paragraphs('末尾');
  const b = '# 笔记B\n\nLOCAL_CHAIN_B_ONLY\n\n' + paragraphs('B') + '[打开C](./C.md)\n\n' + paragraphs('B末尾');
  const c = '# 笔记C\n\nLOCAL_CHAIN_C_ONLY\n\n' + paragraphs('C');
  const reference = path.join(directory, 'reference');
  let h;
  try {
    await fs.mkdir(reference);
    await fs.writeFile(path.join(directory, 'source.md'), source);
    for (const [name, text] of [['B.md', b], ['C.md', c], ['unlisted.md', '未授权本机内容']])
      await fs.writeFile(path.join(reference, name), text);
    const metadata = await readKnowledgeDocument(path.join(directory, 'source.md'));
    assert.equal(metadata.success, true);
    h = await launchRepository({
      activeTaskId: 'source',
      tasks: [task('source', { notes: source, knowledgeNote: { noteId: 'source', title: '来源笔记', documentState: 'SAVED', ...metadata } })],
      knowledgeDocuments: [{ id: 'third', title: '内部笔记C', notes: '# 内部笔记C\n\n' + paragraphs('托管笔记'), knowledgeNote: { noteId: 'third', title: '内部笔记C', documentState: 'DRAFT' } }],
    }, 'knowledge-navigation');

    const { app, page } = h;
    const canvas = page.locator('.resource-canvas');
    const tab = key => page.locator(`[data-resource-tab="${key}"]`);
    const close = key => tab(key).locator('..').getByRole('button', { name: /^关闭 / }).click();
    const active = key => tab(key).and(page.getByRole('tab', { selected: true })).waitFor();
    const body = canvas.locator('.knowledge-body');
    const localScroll = canvas.locator('.resource-file-scroll');
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))));
    const markdown = () => page.evaluate(() => knowledgeCurrentEntry().getMarkdown());
    const position = () => page.evaluate(() => {
      const editor = knowledgeCurrentEntry(), { anchor, head } = editor.view.state.selection.main;
      return { body: editor.root.closest('.knowledge-body').scrollTop, read: editor.readHost.scrollTop, anchor, head };
    });
    const place = async (needle, top) => {
      await body.evaluate((element, { needle, top }) => {
        const editor = knowledgeCurrentEntry();
        const from = editor.getMarkdown().indexOf(needle);
        if (from < 0) throw new Error('Missing fixture marker ' + needle);
        editor.view.dispatch({ selection: { anchor: from + 2, head: from + 4 } });
        editor.view.focus();
        element.scrollTop = top;
      }, { needle, top });
      await settle();
      const coordinates = await position();
      assert.ok(coordinates.body > 0);
      assert.notEqual(coordinates.anchor, coordinates.head);
      return coordinates;
    };
    const same = async expected => {
      await settle();
      const actual = await position();
      for (const key of ['body', 'read']) assert.ok(Math.abs(actual[key] - expected[key]) < 3, `${key}: expected ${expected[key]}, got ${actual[key]}`);
      assert.equal(actual.anchor, expected.anchor);
      assert.equal(actual.head, expected.head);
    };
    const back = () => page.keyboard.press(mod + '+[');
    const forward = () => page.keyboard.press(mod + '+]');
    const record = async () => page.evaluate(() => {
      knowledgeSetMode('source');
      window.originEditor = knowledgeCurrentEntry();
      window.originView = originEditor.view;
    });
    const openSource = async () => { await openWorkbenchNote(page, 'source'); await record(); await settle(); };
    const follow = href => page.evaluate(href => knowledgeOpenRelative(href, knowledgeActiveDocument()), href);
    const openB = async (openLink = () => follow('./reference/B.md')) => {
      await openLink();
      await canvas.getByRole('heading', { name: 'B.md', exact: true }).waitFor();
      await canvas.locator('.resource-local-editor .kn-reading').getByText('笔记B', { exact: true }).waitFor();
      assert.equal(await canvas.getByRole('button', { name: '编辑原文件', exact: true }).count(), 1);
      assert.equal(await canvas.locator('.kn-tiptap-content:visible, .cm-content:visible').count(), 0);
      return canvas.locator('[data-resource-file]').getAttribute('data-resource-file');
    };

    const failures = [];
    async function check(label, action) {
      try {
        await page.keyboard.press('Escape');
        await action();
        console.log('PASS ' + label);
      } catch (error) {
        console.error('FAIL ' + label, error);
        failures.push(new Error(label, { cause: error }));
      }
    }

    await check('source → authorized local Markdown, history return and same editor', async () => {
      await openSource();
      const expected = await place('[打开B]', 1500);
      await openB();
      assert.ok(await localScroll.evaluate(element => element.scrollTop < 100), 'new file starts at its own position');
      await back();
      await active(sourceKey);
      await same(expected);
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry() === originEditor && knowledgeCurrentEntry().view === originView), true);
      assert.equal(await markdown(), source);
    });

    await check('local reading position survives forward/back and ordinary tab selection', async () => {
      await openSource();
      const bKey = await openB();
      const expected = await localScroll.evaluate(element => { element.scrollTop = 900; return element.scrollTop; });
      assert.ok(expected > 0);
      await back();
      await active(sourceKey);
      await forward();
      await active(bKey);
      await settle();
      assert.ok(Math.abs(await localScroll.evaluate(element => element.scrollTop) - expected) < 3);
      await tab(sourceKey).click();
      await tab(bKey).click();
      await settle();
      assert.ok(Math.abs(await localScroll.evaluate(element => element.scrollTop) - expected) < 3);
    });

    await check('local Markdown follows a chained relative link and returns to the actual opener', async () => {
      await openSource();
      await page.evaluate(() => knowledgeSetMode('preview'));
      const firstLink = canvas.getByRole('link', { name: '打开B', exact: true });
      await firstLink.scrollIntoViewIfNeeded();
      const sourceScroll = await body.evaluate(element => element.scrollTop);
      assert.ok(sourceScroll > 0);
      const bKey = await openB(() => firstLink.click());
      const link = canvas.getByRole('link', { name: '打开C', exact: true });
      await link.scrollIntoViewIfNeeded();
      const expected = await localScroll.evaluate(element => element.scrollTop);
      assert.ok(expected > 0);
      await link.click();
      await canvas.getByRole('heading', { name: 'C.md', exact: true }).waitFor();
      await canvas.locator('.resource-local-editor .kn-reading').getByText('笔记C', { exact: true }).waitFor();
      const cKey = await canvas.locator('[data-resource-file]').getAttribute('data-resource-file');
      assert.notEqual(cKey, bKey);
      assert.equal(await canvas.locator('.kn-tiptap-content:visible, .cm-content:visible').count(), 0);
      await back();
      await active(bKey);
      await settle();
      assert.ok(Math.abs(await localScroll.evaluate(element => element.scrollTop) - expected) < 3);
      await back();
      await active(sourceKey);
      await settle();
      assert.ok(Math.abs(await body.evaluate(element => element.scrollTop) - sourceScroll) < 3);
      const denied = await page.evaluate(async ({ bKey, cKey }) => {
        const resources = window.personalTaskTrack.knowledgeResources;
        return {
          unlisted: await resources.openLocalLink({ id: bKey, href: './unlisted.md' }),
          unknown: await resources.openLocalLink({ id: 'local_missing', href: './C.md' }),
          readOnly: await resources.saveLocal({ id: cKey, content: '不得写入', expected: resourceDescriptor(cKey).lastSavedHash }),
          authorized: (await resources.listLocal()).items.map(item => item.title),
        };
      }, { bKey, cKey });
      assert.equal(denied.unlisted.success, false);
      assert.equal(denied.unknown.success, false);
      assert.equal(denied.readOnly.code, 'EDIT_REQUIRED');
      assert.ok(!denied.authorized.includes('unlisted.md'));
    });

    await check('web close only removes the view; reused web tab returns through workspace history and native bridge', async () => {
      await openSource();
      const expected = await place('[打开网页]', 1800);
      const openWeb = async () => {
        await page.evaluate(url => knowledgeOpenResource(url), url);
        await active(webKey);
        await page.waitForFunction(key => resourceDescriptor(key)?.status === 'ready', webKey);
      };
      await openWeb();
      await back();
      await active(sourceKey);
      await same(expected);
      // Open another tab between source and the reused web tab so adjacency
      // cannot stand in for the actual opener in workspace history.
      await openWorkbenchNote(page, 'third');
      await tab(sourceKey).click();
      const reopened = await place('[打开网页]', 1800);
      await openWeb();
      assert.equal(await tab(webKey).count(), 1);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w =>
        w.webContents.getURL().endsWith('/app/renderer/index.html')).emit('app-command', { preventDefault() {} }, 'browser-backward'));
      await active(sourceKey);
      await same(reopened);
      await close(webKey);
      assert.equal(await tab(webKey).count(), 0);
      await active(sourceKey);
      await same(reopened);
    });

    await check('missing link keeps editor, source and workspace history', async () => {
      await openSource();
      const before = await place('[缺失文件]', 1600);
      const history = () => page.evaluate(() => ({
        current: LoopWorkspaceSession.positionKey(workspaceNavigation.current()),
        forward: workspaceNavigation.canMove(1, workspacePositionAvailable),
      }));
      const prior = await history();
      await follow('./missing.md');
      const error = page.getByRole('dialog', { name: '无法打开链接' });
      assert.match(await error.innerText(), /文件不存在/);
      assert.deepEqual(await history(), prior);
      await error.locator('footer [data-action="close-dialog"]').click();
      await same(before);
      assert.equal(await markdown(), source);
    });

    await check('wiki back keeps unsaved draft, editor instance, selection and Undo; document anchor still locates', async () => {
      await openSource();
      await page.evaluate(() => {
        const editor = knowledgeCurrentEntry();
        editor.view.dispatch({ changes: { from: editor.view.state.doc.length, insert: '\n未保存草稿连续性' }, userEvent: 'input' });
      });
      const expected = await place('[[note:third', 1300);
      await page.evaluate(() => knowledgeOpenLink({ target: 'note:third' }, knowledgeActiveDocument()));
      await active('note:third');
      await back();
      await active(sourceKey);
      await same(expected);
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry() === originEditor && knowledgeCurrentEntry().view === originView), true);
      assert.ok((await markdown()).endsWith('未保存草稿连续性'));
      await page.evaluate(() => knowledgeCurrentEntry().view.focus());
      await page.keyboard.press(mod + '+z');
      assert.equal(await markdown(), source);
      await page.evaluate(() => knowledgeCurrentEntry().locateAnchor('来源笔记'));
      await settle();
      assert.equal((await position()).head, 0);
    });

    await check('a relative Markdown chain advances and returns one entry at a time', async () => {
      await openSource();
      await page.evaluate(() => knowledgeSetMode('preview'));
      const bKey = await openB(() => canvas.getByRole('link', { name: '打开B', exact: true }).click());
      await canvas.getByRole('link', { name: '打开C', exact: true }).click();
      await canvas.getByRole('heading', { name: 'C.md', exact: true }).waitFor();
      const cKey = await canvas.locator('[data-resource-file]').getAttribute('data-resource-file');
      const previous = page.getByRole('button', { name: '后退', exact: true });
      assert.equal(await previous.getAttribute('title'), '后退');
      await previous.click();
      await active(bKey);
      await back();
      await active(sourceKey);
      await page.getByRole('button', { name: '前进', exact: true }).click();
      await active(bKey);
      await forward();
      await active(cKey);
      await canvas.locator('.resource-local-editor .kn-reading').getByText('笔记C', { exact: true }).waitFor();
    });

    assert.equal(await fs.readFile(path.join(reference, 'B.md'), 'utf8'), b);
    assert.equal(await fs.readFile(path.join(reference, 'C.md'), 'utf8'), c);
    const stored = await page.evaluate(async () => window.personalTaskTrack.storage.read());
    assert.deepEqual(stored.knowledgeDocuments.map(note => note.id), ['third'], 'relative files remain out of the task store');
    assert.doesNotMatch(JSON.stringify(stored), /LOCAL_CHAIN_[BC]_ONLY|local_[a-f0-9-]{36}/);
    assert.deepEqual(h.errors, []);
    if (failures.length) throw new AggregateError(failures, 'Knowledge workbench navigation failed');
  } finally {
    await h?.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
