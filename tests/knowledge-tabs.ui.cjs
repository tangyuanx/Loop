/* Production Electron, real pointer/keyboard input and isolated files. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow } = require('./electron-ui-helpers.cjs');
const { writeTaskData, readTaskData } = require('../app/main/storage.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const wb = require('./workbench-helpers.cjs');

const source = path.resolve(__dirname, '..');
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await check();
    if (result) return result;
    await pause(80);
  }
  throw new Error('Condition timed out');
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-tabs-'));
  const out = process.env.LOOP_TEST_SCREENSHOT_DIR || path.join(profile, 'evidence');
  await fs.mkdir(out, { recursive: true });
  const filePath = path.join(profile, 'original.md');
  // #88 keeps the bound file in step with the note name, so the path the later
  // checks read from follows the rename instead of staying at the original name.
  let currentFilePath = filePath;
  const markdown = '# 知识笔记\n\n保留正文和文件绑定。\n' +
    Array.from({ length: 28 }, (_, i) => `\n## 小节 ${i + 1}\n\n保留编辑、切换和阅读位置。\n`).join('');
  await fs.writeFile(filePath, markdown);
  const disk = await readKnowledgeDocument(filePath);
  const stamp = new Date().toISOString();
  const make = (id, title) => ({
    id, title, nodes: [], notes: markdown, createdAt: stamp, updatedAt: stamp,
    knowledgeNote: { noteId: id, title, documentState: 'DRAFT' },
  });
  const main = make('main', '知识笔记体验复盘');
  main.knowledgeNote = { ...main.knowledgeNote, ...disk, filePath, documentState: 'SAVED' };
  const longTitle = '知识笔记兼容性及历史文件迁移验证清单';
  const englishTitle = 'Platform Compatibility and Migration Verification Spec';
  const sharedPaths = await Promise.all(['研发记录', 'QA-notes'].map(async directory => {
    const location = path.join(profile, directory, '验证清单.md');
    await fs.mkdir(path.dirname(location), { recursive: true });
    await fs.writeFile(location, markdown);
    return { filePath: location, ...await readKnowledgeDocument(location) };
  }));
  const extra = [make('long', longTitle), make('draft', '临时记录'),
    ...sharedPaths.map((file, index) => {
      const note = make('same-' + index, '验证清单');
      note.knowledgeNote = { ...note.knowledgeNote, ...file, documentState: 'SAVED' };
      return note;
    })];
  const groups = [8, 26].map(count => {
    const owner = make('group-' + count, count + ' 个页签');
    const notes = Array.from({ length: count }, (_, i) =>
      make(owner.id + '-' + i, i < 2 ? ['短', 'API'][i] : `${i} ${i % 2 ? longTitle : englishTitle}`));
    return { owner, notes };
  });
  await writeTaskData(profile, {
    version: 2, knowledgeSchemaVersion: 1, taskFilter: 'all', activeTaskId: main.id,
    uiPreferences: { lastSeenAppVersion: require('../package.json').version },
    tasks: [main, ...groups.map(group => group.owner)],
    knowledgeDocuments: [...extra, ...groups.flatMap(group => group.notes)],
    knowledgeWorkspace: {
      taskId: main.id, activeId: main.id, visible: true, openIds: [main.id, 'long', 'draft', 'same-0', 'same-1'],
      saveDirectoriesByTask: { main: profile },
      tabsByTask: { main: [main.id, 'long', 'draft', 'same-0', 'same-1'], ...Object.fromEntries(groups.map(group => [group.owner.id, group.notes.map(note => note.id)])) },
      lastByTask: { main: main.id, ...Object.fromEntries(groups.map(group => [group.owner.id, group.notes[0].id])) },
    },
  });
  process.env.LOOP_UI_TEST_HIDDEN = '1';
  const errors = [], results = [];
  let app, page;
  const start = async () => {
    ({ app, page } = await launchRepository(null, 'tabs', '', [], { profile }));
    // Verify clipboard intent without writing to the host's clipboard.
    await page.evaluate(() => { navigator.clipboard.writeText = async text => { globalThis.copiedTabPath = text; }; });
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('.navigation').waitFor();
    const runtime = await app.evaluate(({ app }) => ({
      appPath: app.getAppPath(), profile: app.getPath('userData'), version: app.getVersion(), pid: process.pid,
    }));
    assert.equal(runtime.appPath, source);
    assert.equal(runtime.profile, profile);
    await fs.writeFile(path.join(out, 'runtime.json'), JSON.stringify(runtime, null, 2));
  };
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const tab = id => page.locator('.kn-document-tabs [data-kn-document="' + id + '"]');
  const active = id => page.waitForFunction(id => knowledgeActiveDocument()?.id === id && knowledgeCurrentEntry()?.view, id);
  const choose = async id => {
    await page.keyboard.press('Escape');
    await page.locator('[data-task-row="' + id + '"] .task-select').click();
    await page.locator('[data-pane=notes]').click();
    await wb.minimizeTaskInfo(page);
    await frame();
  };
  const size = width => resizeRepositoryWindow(app, page, width, 820);
  const shot = name => page.screenshot({ path: path.join(out, name + '.png') });
  const measure = () => page.locator('.kn-document-bar').evaluate(bar => {
    const viewport = bar.querySelector('.kn-document-tabs');
    return {
      widths: [...viewport.children].map(node => node.getBoundingClientRect().width),
      scroll: viewport.scrollLeft, width: viewport.clientWidth, content: viewport.scrollWidth,
      compact: bar.hasAttribute('data-compact'),
      clipped: [...viewport.querySelectorAll('[data-kn-stem]')].some(span => span.textContent.includes('…')),
      gapToNew: bar.querySelector('.kn-document-new').getBoundingClientRect().left - viewport.getBoundingClientRect().right,
    };
  });
  const left = () => page.getByRole('button', { name: '向左滚动页签' });
  const right = () => page.getByRole('button', { name: '向右滚动页签' });
  const test = async (name, action) => {
    results.push({ name, detail: await action(), status: 'PASS' });
    console.log(name + ' PASS');
  };
  try {
    await start();
    await choose('main');
    await active('main');
    await test('task pane controls keep keyboard focus and alignment across pane switches', async () => {
      await size(1024);
      await page.waitForFunction(() => window.LoopContinuity28);
      const geometry = () => page.locator('.pane-tab').evaluateAll(buttons =>
        buttons.map(button => {
          const { x, width, height } = button.getBoundingClientRect();
          return { x, width, height };
        }));
      const briefToggle = page.locator('[data-brief21-toggle]');
      const initial = await briefToggle.getAttribute('aria-expanded');
      for (const expanded of [initial === 'true' ? 'false' : 'true', initial]) {
        if(await briefToggle.getAttribute('aria-expanded')!==expanded)await briefToggle.click();
        await frame();
        assert.equal(await briefToggle.getAttribute('aria-expanded'), expanded);
        const brief = await (expanded === 'true' ? briefToggle.locator('xpath=ancestor::section[1]') : briefToggle).boundingBox();
        const tabs = await page.locator('.task-work-main > .tabs-bar').boundingBox();
        assert.ok(brief.y + brief.height <= tabs.y, 'the brief stays above the shared task pane tabs');
        const before = await geometry();
        assert.equal(before.length, 3);
        for (const pane of ['flow', 'history', 'notes', 'history', 'flow', 'notes']) {
          const button = page.locator(`.pane-tab[data-pane="${pane}"]`);
          await button.press('Enter');
          await frame();
          assert.equal(await button.getAttribute('aria-pressed'), 'true');
          assert.equal(await button.evaluate(el => el === document.activeElement), true);
          assert.deepEqual(await geometry(), before);
        }
      }
      await size(1280);
    });
    await test('new has a tab-bar shortcut; open and recent remain in the more menu',async()=>{
      assert.equal(await page.locator('.kn-document-bar [data-kn-action="new-note"]').count(),1);
      for(const action of ['open-file','recent']){
        assert.equal(await page.locator('.knowledge-pane [data-kn-action="'+action+'"]').count(),0);
      }
      await wb.more(page);
      for(const action of ['new-note','open-file','recent']){
        assert.equal(await page.locator('.wb-more-menu [data-kn-action="'+action+'"]').count(),1);
      }
      await page.keyboard.press('Escape');
    });
    await test('double-click rename, keyboard cancel and persistence', async () => {
      await tab('long').dblclick();
      const input = page.locator('#kn-rename-title');
      assert.equal(await input.inputValue(), longTitle);
      await input.dispatchEvent('compositionstart');
      await input.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});
      assert.equal(await input.isVisible(),true);
      await input.dispatchEvent('compositionend');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement.dataset.knDocument === 'long');
      await tab('main').dblclick();
      await input.fill('笔记标题已修改');
      await page.locator('#kn-rename-commit').click();
      await page.waitForFunction(() => document.querySelector('[data-kn-document=main] [data-kn-stem]').dataset.knStem === '笔记标题已修改');
      await until(async () => (await readTaskData(profile)).tasks[0].knowledgeNote.title === '笔记标题已修改');
      // #88: renaming a bound note renames its Markdown file first, then moves
      // the tab, the path and the persisted binding onto the new name.
      const renamedPath = path.join(profile, '笔记标题已修改.md');
      await until(async () => {
        try { return (await fs.readFile(renamedPath, 'utf8')) === markdown; } catch { return false; }
      });
      assert.equal((await readTaskData(profile)).tasks[0].knowledgeNote.filePath, renamedPath);
      await assert.rejects(fs.stat(filePath));
      currentFilePath = renamedPath;
      await tab('main').press('F2');
      assert.equal(await input.inputValue(), '笔记标题已修改');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement.dataset.knDocument === 'main');
      await tab('draft').click();
      await active('draft');
      await tab('main').click({button:'right'});
      const menu=page.getByRole('menu',{name:'笔记页签操作'});
      await menu.getByRole('menuitem',{name:'复制绝对路径'}).click();
      await page.getByText('已复制绝对路径',{exact:true}).waitFor();
      assert.equal(await page.evaluate(() => globalThis.copiedTabPath),renamedPath);
      await app.evaluate(({shell})=>{shell.showItemInFolder=file=>{globalThis.__revealedTabFile=file;};});
      await tab('main').click({button:'right'});
      await menu.getByRole('menuitem',{name:'打开所在文件夹'}).click();
      await until(async()=>await app.evaluate(()=>globalThis.__revealedTabFile)===renamedPath);
      await active('draft');
      await tab('draft').click({button:'right'});
      for(const name of ['复制绝对路径','打开所在文件夹']) assert.ok(await menu.getByRole('menuitem',{name}).isDisabled());
      await page.keyboard.press('Escape');
      await tab('main').click();
      await active('main');
    });
    await test('natural widths and connected light/dark tabs', async () => {
      const samples = [];
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { state.theme = theme; render(); }, theme);
        for (const width of [1024, 1280, 1440]) {
          await size(width);
          const sample = await measure();
          if (width === 1440) assert.ok(new Set(sample.widths).size > 1, JSON.stringify(sample));
          assert.ok(sample.widths.every(width => width >= 80 && width <= 220));
          assert.ok(sample.clipped);
          assert.ok(sample.gapToNew < 8);
          assert.match(await tab('long').getAttribute('aria-label'), /未保存/);
          for (const [index, directory] of ['研发记录','QA-notes'].entries()) {
            const note = tab('same-' + index);
            assert.ok((await note.getAttribute('title')).includes(directory + '/验证清单.md'));
            assert.ok((await note.getAttribute('aria-label')).includes(directory + '/验证清单.md'));
          }
          const chrome = await tab('main').evaluate(button => {
            const tab = button.parentElement, parent = tab.closest('.kn-document-bar');
            const marker = getComputedStyle(tab, '::before');
            return { tabHeight: tab.offsetHeight, barHeight: parent.offsetHeight, size: marker.width, color: marker.backgroundColor,
              active: getComputedStyle(tab).backgroundColor, body: getComputedStyle(document.querySelector('.knowledge-body')).backgroundColor };
          });
          assert.deepEqual([chrome.tabHeight, chrome.barHeight, chrome.size], [28, 34, '24px']);
          assert.equal(chrome.active, chrome.body);
          assert.equal(chrome.color, theme === 'light' ? 'rgb(82, 82, 91)' : 'rgb(161, 161, 170)');
          const colors = await page.locator('.knowledge-pane').evaluate(pane =>
            [pane.closest('.workspace'), pane.querySelector('.kn-document-bar'), pane.querySelector('.knowledge-body')].map(node => getComputedStyle(node).backgroundColor));
          assert.equal(colors[0],colors[2]);
          assert.notEqual(colors[0],colors[1]);
          await tab('main').hover();
          const backgrounds = await tab('main').evaluate(node => [...node.parentElement.children].map(button => getComputedStyle(button).backgroundColor));
          assert.deepEqual(backgrounds, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
          samples.push({ theme, width, ...sample });
          await shot(theme + '-' + width);
        }
      }
      return samples;
    });
    await test('shrink before overflow, preserve scroll through task changes', async () => {
      await choose('group-8');
      await active('group-8-0');
      await size(1800);
      const wide = await measure();
      const wideTitle = await tab('group-8-2').locator('[data-kn-stem]').innerText();
      assert.match(wideTitle, /^2 Pla.*….*Spec$/);
      await size(1440);
      const narrow = await measure();
      assert.ok(narrow.widths.slice(0,2).every((width, index) => Math.abs(width - wide.widths[index]) <= 1));
      assert.ok(narrow.widths[2] < wide.widths[2] && narrow.widths[2] > 80);
      const title = await tab('group-8-2').locator('[data-kn-stem]').innerText();
      assert.match(title, /^2.*…/);
      assert.equal(narrow.content, narrow.width);
      assert.equal(await right().isVisible(), false);
      await shot('eight-tabs');
      await size(1280);
      await choose('group-26');
      await active('group-26-0');
      const compact = await measure();
      assert.deepEqual([...new Set(compact.widths)], [80]);
      const titleSpace=await tab('group-26-0').locator('.kn-tab-label').evaluate(span=>span.clientWidth);
      assert.ok(titleSpace >= 24);
      assert.equal(await tab('group-26-0').locator('[data-kn-stem]').innerText(), '短');
      assert.match(await tab('group-26-3').locator('[data-kn-stem]').innerText(), /^3.*…/);
      assert.ok(compact.compact && compact.content > compact.width);
      assert.equal(await left().isDisabled(), true);
      await right().click();
      await until(() => left().isEnabled());
      await left().click();
      await until(() => left().isDisabled());
      const viewport = page.locator('.kn-document-tabs');
      await viewport.hover();
      await page.mouse.wheel(0, 170);
      await until(async () => (await measure()).scroll >= 169);
      await page.mouse.wheel(-80, 0);
      await until(async () => Math.abs((await measure()).scroll - 90) <= 1);
      await choose('main');
      await choose('group-26');
      assert.ok(Math.abs((await measure()).scroll - 90) <= 1);
      // A retained render must not bind a second wheel listener.
      await page.evaluate(() => render());
      await viewport.hover();
      await page.mouse.wheel(0, 50);
      await until(async () => Math.abs((await measure()).scroll - 140) <= 1);
      await shot('overflow-tabs');
      await page.getByRole('button', { name: '全部页签', exact: true }).click();
      const menu = page.getByRole('dialog', { name: '全部页签' });
      await menu.getByRole('searchbox').fill('25 迁清');
      assert.equal(await menu.locator('.kn-all-tab-pick').count(), 1);
      await shot('overflow-search');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await active('group-26-25');
      await until(() => right().isDisabled());
      assert.equal(await tab('group-26-25').evaluate(el => el === document.activeElement), true);
      await tab('group-26-25').press('Home');
      await active('group-26-0');
      await tab('group-26-0').press('End');
      await active('group-26-25');
      await until(() => right().isDisabled());
      await size(1024);
      await until(() => right().isDisabled());
      const lastVisible=await tab('group-26-25').evaluate(button=>{
        const tab=button.parentElement.getBoundingClientRect();
        const viewport=button.closest('.kn-document-tabs').getBoundingClientRect();
        return tab.left>=viewport.left-1&&tab.right<=viewport.right+1;
      });
      assert.equal(lastVisible,true);
      await size(1280);
      await tab('group-26-25').press('Home');
      await active('group-26-0');
      await until(() => left().isDisabled());
      for (let i = 25; i >= 8; i--) {
        const close = page.locator('[data-kn-detach="group-26-' + i + '"]');
        await close.evaluate(button => button.scrollIntoView({ block: 'nearest', inline: 'center' }));
        await close.click();
        await page.locator('[data-knowledge-close] [data-kn-close-choice="keep"]').click();
        await tab('group-26-' + i).waitFor({state:'detached'});
      }
      await size(1440);
      assert.equal(await right().isVisible(), false);
      assert.ok((await measure()).widths.every(width => width >= 80));
      return { wide, narrow, compact };
    });
    await test('all-tabs path search, keyboard selection and protected close', async () => {
      const all = page.getByRole('button', { name: '全部页签', exact: true });
      const menu = page.getByRole('dialog', { name: '全部页签' });
      const search = menu.getByRole('searchbox');
      await choose('main');
      await active('main');
      await all.click();
      await search.fill('qant 验清');
      assert.equal(await menu.locator('.kn-all-tab-pick').count(), 1);
      assert.match(await menu.locator('.kn-all-tab-pick').innerText(), /QA-notes\/验证清单\.md/);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await active('same-1');
      assert.equal(await tab('same-1').evaluate(el => el === document.activeElement), true);
      await all.click();
      for (const theme of ['light','dark']) {
        await page.keyboard.press('Escape');
        await page.evaluate(theme => { state.theme = theme; render(); }, theme);
        await all.click();
        const surfaces = () => search.evaluate(input => {
          const own = getComputedStyle(input), parent = getComputedStyle(input.parentElement);
          const canvas = document.createElement('canvas').getContext('2d');
          canvas.fillStyle = parent.getPropertyValue('--focus-line').trim();
          canvas.fillRect(0,0,1,1);
          return { background: parent.backgroundColor, outline: own.outlineStyle, shadow: own.boxShadow,
            border: own.borderTopWidth, fill: own.backgroundColor, parentShadow: parent.boxShadow,
            rgb: [...canvas.getImageData(0,0,1,1).data].slice(0,3) };
        });
        const focused = await surfaces();
        assert.deepEqual([focused.outline,focused.shadow,focused.border,focused.fill],['none','none','0px','rgba(0, 0, 0, 0)']);
        assert.notEqual(focused.parentShadow,'none');
        assert.ok(focused.rgb[1] <= Math.max(focused.rgb[0],focused.rgb[2]) + 4);
        await menu.locator('.kn-all-tab-pick').first().focus();
        assert.equal((await surfaces()).background, focused.background);
        await search.focus();
        await search.fill('nothing-matches-xyz');
        await menu.getByRole('status').waitFor();
        await page.keyboard.press('Enter');
        await menu.getByRole('status').waitFor();
        await shot(theme + '-no-tab-results');
      }
      await page.keyboard.press('Escape');
      assert.equal(await all.evaluate(el => el === document.activeElement), true);
      assert.equal(await menu.count(), 0);
      await all.click();
      await menu.getByRole('button', { name: '关闭页签：QA-notes/验证清单.md', exact: true }).click();
      await frame();
      assert.equal(await tab('same-1').count(), 0, JSON.stringify(await page.evaluate(() => ({
        active: state.knowledgeWorkspace.activeId, open: state.knowledgeWorkspace.openIds, feedback: workspaceFeedback?.actions,
        dialog: document.querySelector('[data-knowledge-close]')?.dataset.knowledgeClose,
      }))));
      assert.notEqual(await page.evaluate(() => knowledgeActiveDocument()?.id), 'same-1');
      await all.click();
      await search.fill('临记');
      await menu.getByRole('button', { name: '关闭页签：临时记录.md' }).click();
      await page.locator('[data-knowledge-close]').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await all.evaluate(el => el === document.activeElement), true);
      await tab('draft').waitFor();
      await all.click();
      await search.fill('临记');
      await menu.getByRole('button', { name: '关闭页签：临时记录.md' }).click();
      await page.locator('[data-knowledge-close] [data-kn-close-choice=keep]').click();
      await tab('draft').waitFor({ state: 'detached' });
      await page.getByRole('button', { name: '重新打开', exact: true }).click();
      await active('draft');

      return { matches: 'QA-notes/验证清单.md' };
    });
    await test('Windows typography and application focus reading geometry', async () => {
      await choose('main');
      await tab('main').click();
      await active('main');
      await size(1640);
      await page.evaluate(() => { state.theme = 'light'; render(); });
      const os = await page.evaluate(() => document.documentElement.dataset.os);
      await page.evaluate(() => { document.documentElement.dataset.os = 'windows'; render(); });
      const fonts = () => page.locator('.kn-document-tabs [role=tab]').evaluateAll(tabs => tabs.map(tab => {
        const css = getComputedStyle(tab);
        return [css.fontSize, css.fontWeight, tab.getAttribute('aria-selected')];
      }));
      assert.ok((await fonts()).every(([size, weight, selected]) => size === '13px' && weight === (selected === 'true' ? '500' : '400')));
      await shot('windows-css-13px');
      await page.evaluate(os => { document.documentElement.dataset.os = os; render(); }, os);
      await page.waitForFunction(() => knowledgeCurrentEntry()?.root?.isConnected);
      await page.getByRole('button', { name: '关闭大纲', exact: true }).click();
      const geometry = () => page.locator('.knowledge-page').evaluate(page => {
        const bar = document.querySelector('.kn-document-bar'), body = page.closest('.knowledge-body');
        const r = page.getBoundingClientRect(), b = body.getBoundingClientRect();
        const tab = bar.querySelector('.kn-document-tab').getBoundingClientRect();
        const editor = page.querySelector('.knowledge-rich-host').getBoundingClientRect();
        return { page: r.width, body: body.clientWidth, left: r.left-b.left, right: b.left+body.clientWidth-r.right,
          tabToEditor: tab.left-editor.left, scrollX: body.scrollWidth-body.clientWidth };
      });
      const normal = await geometry();
      assert.ok(Math.abs(normal.page-normal.body) <= 2 && Math.abs(normal.tabToEditor) <= 2, JSON.stringify(normal));
      await shot('ordinary-reading');
      await page.evaluate(() => {
        const entry = knowledgeCurrentEntry(), body = document.querySelector('.knowledge-body');
        entry.view.dispatch({ selection: { anchor: 20, head: 28 } });
        body.scrollTop = 390;
        const { start, end } = entry.getSelection();
        window.tabReadingBefore = { entry, body, scroll: body.scrollTop, selection: [start,end] };
      });
      await page.getByRole('button', { name: '进入专注模式' }).click();
      await frame();
      const focused = await geometry();
      assert.ok(focused.left > 180 && Math.abs(focused.left-focused.right) <= 2 && focused.page === 780, JSON.stringify(focused));
      assert.ok(Math.abs(focused.tabToEditor) <= 2 && focused.scrollX <= 1);
      const continuity = await page.evaluate(() => {
        const { entry, body, scroll, selection } = window.tabReadingBefore;
        const { start, end } = entry.getSelection();
        return { same: entry === knowledgeCurrentEntry() && body === document.querySelector('.knowledge-body'),
          scrollDelta: body.scrollTop-scroll, selection, actual: [start,end] };
      });
      assert.equal(continuity.same, true);
      assert.deepEqual(continuity.selection, continuity.actual);
      assert.ok(Math.abs(continuity.scrollDelta) <= 2, JSON.stringify(continuity));
      await shot('focused-scroll-preserved');
      await page.locator('.knowledge-body').evaluate(body => { body.scrollTop = 0; });
      await frame();
      await shot('focused-reading');
      await size(1024);
      const smaller = await geometry();
      assert.ok(smaller.left > 20 && smaller.left < focused.left && smaller.scrollX <= 1 && Math.abs(smaller.tabToEditor) <= 2);
      await wb.panels(page);
      const outline = page.locator('.kn-outline-link').nth(7);
      await outline.click();
      await page.waitForFunction(() => document.querySelector('.kn-outline-link.is-active')?.dataset.knHeading === '7');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '进入专注模式' }).waitFor();
      assert.ok(Math.abs((await geometry()).tabToEditor) <= 2);
      assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().every(w => !w.isFullScreen() && !w.isVisible() && !w.isFocused())), true);
      return { os, normal, focused, smaller, continuity };
    });
    await test('draft, selection and undo survive switching and restart', async () => {
      await choose('main');
      await active('main');
      await wb.mode(page, 'source');
      await page.locator('.cm-content').focus();
      await page.keyboard.press(modifier + '+End');
      await page.keyboard.insertText('新增草稿正文');
      await tab('draft').click();
      await active('draft');
      await tab('main').click();
      await active('main');
      assert.match(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), /新增草稿正文/);
      await page.locator('.cm-content').focus();
      await page.keyboard.press(modifier + '+z');
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), markdown);
      await page.keyboard.insertText('撤销后继续');
      await page.keyboard.press(modifier + '+s');
      await until(async () => (await fs.readFile(currentFilePath, 'utf8')).includes('撤销后继续'));
      await app.close();
      app = null;
      await start();
      await active('main');
      assert.equal(await tab('main').locator('[data-kn-stem]').getAttribute('data-kn-stem'), '笔记标题已修改');
      assert.match(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), /撤销后继续/);
    });
    await test('single tab, empty workspace and new note', async () => {
      await wb.minimizeTaskInfo(page);
      for (const id of ['same-0', 'same-1']) {
        if (!await tab(id).count()) continue;
        await tab(id).click({button:'middle'});
        await tab(id).waitFor({state:'detached'});
      }
      await tab('main').click({button:'right'});
      await page.getByRole('menuitem',{name:'关闭其他页签',exact:true}).click();
      await page.locator('[data-knowledge-close] [data-kn-close-choice="keep"]').click();
      await page.waitForFunction(()=>state.knowledgeWorkspace.openIds.length===2);
      await page.locator('[data-knowledge-close] [data-kn-close-choice="keep"]').click();
      await tab('long').waitFor({state:'detached'});
      await tab('draft').waitFor({state:'detached'});
      assert.equal(await page.locator('.kn-document-tabs [role=tab]').count(), 1);
      await tab('main').dblclick();
      await page.locator('#kn-rename-title').waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>knowledgeFindDocument('main').knowledgeNote.documentState==='SAVED');
      await tab('main').click({button:'middle'});
      await page.locator('.kn-empty-document').waitFor();
      assert.equal(await page.locator('.kn-empty-document [data-kn-action="new-note"]').count(),1);
      assert.equal(await page.locator('.kn-empty-document [data-kn-action="open-file"]').count(),1);
      assert.ok(await page.locator('.kn-empty-recent [data-kn-recent-note]').count());
      assert.equal(await page.locator('.kn-document-new').isVisible(),true);
      await page.waitForFunction(()=>document.activeElement.matches('[data-wb-action=more]'));
      await page.getByRole('button',{name:'重新打开',exact:true}).click();
      await tab('main').waitFor();
      await tab('main').click({button:'middle'});
      const recent=page.locator('.kn-empty-recent [data-kn-recent-note="main"]');
      assert.equal(await recent.evaluate(row=>{
        const name=row.querySelector('span'),dir=row.querySelector('.path');
        return Math.round(row.getBoundingClientRect().height)===30&&getComputedStyle(row).whiteSpace==='nowrap'&&
          getComputedStyle(name).textOverflow==='ellipsis'&&getComputedStyle(dir).flexShrink==='0';
      }),true);
      await recent.click();
      await tab('main').waitFor();
      await tab('main').click({button:'middle'});
      await wb.more(page);
      for(const action of ['new-note','open-file','recent']){
        assert.equal(await page.locator('.wb-more-menu [data-kn-action="'+action+'"]').count(),1);
      }
      await page.locator('.wb-more-menu [data-kn-action=switcher]').click();
      await page.locator('#kn-switcher-query').waitFor();
      await page.keyboard.press('Escape');
      await wb.more(page);
      await page.keyboard.press('Escape');
      await page.locator('.kn-document-new').click();
      await page.waitForFunction(() => knowledgeCurrentEntry()?.view && knowledgeCurrentEntry().getMarkdown() === '');
      assert.equal(await page.locator('.kn-document-tabs [role=tab]').count(), 1);
    });
    assert.deepEqual(errors, []);
    await app.close();
    app = null;
    await fs.writeFile(path.join(out, 'results.json'), JSON.stringify({ source, profile, results, errors }, null, 2));
    console.log(JSON.stringify({ status: 'PASS', out, profile }));
  } catch (error) {
    if (page && !page.isClosed()) await shot('failure').catch(() => {});
    await fs.writeFile(path.join(out, 'results.json'), JSON.stringify({ source, profile, results, errors, error: error.stack }, null, 2));
    throw error;
  } finally {
    if (app) await app.close().catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
