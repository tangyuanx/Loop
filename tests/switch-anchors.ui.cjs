const assert = require('node:assert/strict');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

const group = 'work';
const longGroup = '验证长分组名称保持顶栏定位'.repeat(8);
const tasks = [
  task('main', {
    title: '切换位置 · 主任务',
    groupId: group,
    description: '此简报用于核对展开和收起时的笔记操作。',
    notes: '# 验收笔记\n\n' + '这里是用于查找的示例文字。\n\n'.repeat(70),
    nodes: [{ id: 'parent', title: '父节点', children: [{ id: 'child', title: '子节点', children: [] }] }],
  }),
  task('other', { title: '第二项任务', order: 2 }),
];

(async () => {
  const run = await launchRepository({ activeTaskId: 'main', tasks, taskGroups: [{ id: group, title: longGroup, order: 1 }] }, 'switch-anchors');
  const { page, app, errors } = run;
  const action = id => page.locator(`[data-action="${id}"]`);
  const pane = name => page.locator(`.pane-tab[data-pane="${name}"]`);
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const fit = () => page.waitForFunction(() => {
    const card = document.querySelector('.ws-task-head');
    const toolbar = document.querySelector('.knowledge-note-actions');
    return card?.getBoundingClientRect().bottom <= toolbar?.getBoundingClientRect().top - 7;
  });
  const nav = page.locator('[data-action="toggle-nav"]:visible');
  const list = page.locator('[data-action="toggle-task-list"]:visible');
  const listPane = page.locator('.task-list-pane');
  const workspace = page.locator('.workspace');
  const details = action('open-dock-schedule');
  const wb = require('./workbench-helpers.cjs');
  const brief = page.locator('[data-brief21-toggle]');
  const find = page.locator('[data-kn-action="find"]');
  const focus = page.locator('[data-wb-action="focus"]');
  const more = page.locator('[data-wb-action="more"]');

  const compare = async (expected, ...controls) => {
    assert.deepEqual(await Promise.all(controls.map(control => control.boundingBox())), expected);
  };
  const clickBox = box => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const expanded = async (control, value) => assert.equal(await control.getAttribute('aria-expanded'), String(value));
  const listPosition = async isExpanded => {
    await expanded(list, isExpanded);
    assert.equal(await listPane.isVisible(), isExpanded);
    assert.ok(await list.evaluate((button, expanded) => button.parentElement.matches(expanded ? '.list-heading' : '.breadcrumb'), isExpanded));
    const [sidebar, toggle, panel] = await Promise.all([nav.boundingBox(), list.boundingBox(), (isExpanded ? listPane : workspace).boundingBox()]);
    assert.ok(toggle.x >= panel.x && toggle.x >= sidebar.x + sidebar.width, 'the list button clears the sidebar button');
    if (isExpanded) {
      const title = await page.locator('.list-heading h2').boundingBox();
      assert.ok(toggle.x + toggle.width <= title.x, 'the button leads the list title');
    }
  };
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => window.LoopContinuity28 && document.querySelector('.pane-tab[data-pane="flow"]'));
    await page.evaluate(() => LoopContinuity28.restorePreferences({ continuous: true, follow: false }));
    for (const { width, theme, fontScale } of [{ width: 1280, theme: 'light', fontScale: 'normal' }, { width: 1024, theme: 'dark', fontScale: 'largest' }]) {
      await app.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(width, 720);
      }, width);
      await page.evaluate(({ theme, fontScale }) => { state.theme = theme; state.fontScale = fontScale; render(); }, { theme, fontScale });
      await frame();
      const header = await Promise.all([nav.boundingBox(), list.boundingBox()]);
      assert.ok(header.every(Boolean));
      const widthBefore = (await workspace.boundingBox()).width;
      await listPosition(true);
      await clickBox(header[1]);
      await listPosition(false);
      assert.ok((await workspace.boundingBox()).width > widthBefore);
      assert.ok(await list.evaluate(el => el === document.activeElement));
      await clickBox(header[0]);
      await expanded(nav, false);
      assert.equal(await page.locator('.navigation').isVisible(), false);
      await listPosition(false);
      await list.press('Enter');
      await listPosition(true);
      assert.ok(await list.evaluate(el => el === document.activeElement));
      await nav.press('Enter');
      await expanded(nav, true);
      assert.ok(await nav.evaluate(el => el === document.activeElement));
      await compare(header, nav, list);

      // The property dock now lives in the heading. Its popover and the
      // floating note tools must stay inside the available window.
      if (await brief.getAttribute('aria-expanded') === 'true') await brief.click();
      await wb.openLegacyTaskNotes(page);
      await wb.mode(page,'source');await page.locator('.knowledge-pane .cm-content').waitFor();
      await fit();
      const detailBox = await details.boundingBox();
      const noteBox = await page.locator('.knowledge-body').boundingBox();
      const toolBoxes = await Promise.all([find.boundingBox(), focus.boundingBox(), more.boundingBox()]);
      await details.click();await expanded(details,true);
      const detailRows = page.locator('.prop-pop');
      const panel=await detailRows.boundingBox();
      assert.ok(panel.height>0 && panel.x>=0 && panel.y>=0 && panel.x+panel.width<=width && panel.y+panel.height<=720);
      const last = detailRows.locator('button:enabled:visible').last();
      await last.focus();
      assert.ok(await last.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight));
      await page.keyboard.press('Escape');await expanded(details,false);
      await find.click();
      await page.locator('.kn-find input[name="search"]').waitFor();
      await compare(toolBoxes.slice(1), focus, more);
      await page.keyboard.press('Escape');
      await more.click();
      await page.locator('.wb-more-menu').waitFor();
      await page.keyboard.press('Escape');
      await details.press('Enter');await expanded(details,true);
      await page.keyboard.press('Escape');
      await expanded(details, false);
      await details.press('Enter');
      await expanded(details, true);
      await page.keyboard.press('Escape');
      await compare([detailBox], details);
      await compare([noteBox], page.locator('.knowledge-body'));
      await compare(toolBoxes, find, focus, more);

      await clickBox(header[1]);
      await clickBox(header[0]);
      await page.evaluate(() => { window.switchAnchorEditor = knowledgeCurrentEntry().view; });
      await focus.click();
      await frame();
      assert.equal(await page.locator('.navigation').isVisible(), false);
      assert.equal(await list.count(), 0);
      const full = await workspace.boundingBox();
      assert.equal(full.x, 0);
      assert.equal(full.width, await page.evaluate(() => innerWidth));
      assert.equal(await pane('flow').isVisible(),false,'focus hides the workspace tabs');
      await page.keyboard.press('Escape');await frame();
      await pane('flow').click();
      assert.equal(await page.locator('.navigation').isVisible(), false);
      await expanded(nav, false);
      await listPosition(false);
      await wb.openLegacyTaskNotes(page);
      await frame();
      assert.equal(await page.locator('.navigation').isVisible(), false);
      assert.ok(await page.evaluate(() => knowledgeCurrentEntry().view === window.switchAnchorEditor));
      await focus.click();await frame();
      await page.locator('.kn-focus-exit').click();await frame();
      assert.equal(await focus.getAttribute('aria-pressed'),'false');
      await fit();
      await listPosition(false);
      await clickBox(header[0]);
      await list.click();
      await listPosition(true);
      await pane('flow').click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      console.log(`PASS ${width}px ${theme} ${fontScale}: pane toggle placement and keyboard focus, notes and details hit targets, focus round trip`);
    }
    assert.deepEqual(errors, []);
  } finally {
    await run.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
