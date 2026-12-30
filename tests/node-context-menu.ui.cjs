// Real Electron regression using an isolated synthetic profile.
const assert = require('node:assert/strict');
const path = require('node:path');
const { launchRepository } = require('./electron-ui-helpers.cjs');

(async () => {
  let run;
  try {
      const stamp = new Date().toISOString();
      const tasks = [{ id: 'task', title: '节点菜单验证', status: 'active',
        createdAt: stamp, updatedAt: stamp, nodes: Array.from({ length: 45 }, (_, i) => ({ id: `n${i}`, title: `处理步骤 ${i}`,
          status: 'todo', order: i + 1, children: i === 35 ? [{ id: 'child', title: '现有子节点', order: 1, children: [] }] : [] })) }];
    run = await launchRepository({tasks}, 'node-context-menu');
    const {app,page,errors}=run;
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(1280,820));
    await page.waitForSelector('[data-processing-flow-scroll]');
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => flushSave());
    await settle();
    const open = async id => {
      // The desktop closes context menus on native window blur. Bring this
      // test's main window forward before exercising a right-click.
      if (process.env.LOOP_UI_TEST_HIDDEN !== '1') await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).focus());
      if (process.env.LOOP_UI_TEST_HIDDEN !== '1') await page.waitForFunction(()=>document.hasFocus());
      await page.locator(`.node-title[data-node-id="${id}"]`).evaluate(el => el.scrollIntoView({ block: 'nearest' }));
      await settle();
      await page.locator(`.node-title[data-node-id="${id}"]`).click({ button: 'right', position: { x: 25, y: 20 } });
      await page.waitForSelector('.node-context-menu');
      assert.deepEqual(await page.locator('.node-context-menu button').evaluateAll(buttons => buttons.map(button => button.dataset.action)), [
        'add-sibling-node', 'add-child-node', 'rename-context-node', 'open-node-status', 'edit-node-conclusion',
        'share-node', 'copy-node-markdown', 'move-node', 'move-node', 'use-flow-template', 'save-flow-template', 'transfer-node', 'promote-node', 'toggle-next-action', 'collect-node-knowledge', 'delete-node',
      ]);
    };
    const nameDraft = async text => {
      assert.equal(await page.locator('[data-shell-node-draft]').count(), 1, 'one draft at the intended level');
      await page.waitForFunction(() => document.activeElement?.matches('[data-shell-node-draft]'));
      await page.keyboard.type(text);
      await page.keyboard.press('ControlOrMeta+Enter');
      await page.waitForFunction(() => !state.focusNodeTitleId);
      await settle();
    };
    const tree = () => page.evaluate(() => state.tasks.find(t => t.id === 'task').nodes);

    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await open('n1');
      await page.mouse.move(5, 5);
      await settle();
      const buttons = page.locator('.node-context-menu button');
      const styles = await buttons.evaluateAll(items => items.map(button => {
        const css = getComputedStyle(button);
        const icon = button.querySelector('svg').getBoundingClientRect();
        return {
          border: css.borderTopWidth, style: css.borderStyle, outline: css.outlineStyle,
          background: css.backgroundColor, shadow: css.boxShadow, padding: css.padding,
          minHeight: css.minHeight, height: button.getBoundingClientRect().height,
          icon: [icon.width, icon.height], gap: css.gap,
          label: button.querySelector('span').getBoundingClientRect().left - button.getBoundingClientRect().left,
        };
      }));
      for (const style of styles) assert.deepEqual(style, {
        border: '0px', style: 'none', outline: 'none', background: 'rgba(0, 0, 0, 0)', shadow: 'none',
        padding: '5px 10px', minHeight: '30px', height: 30, icon: [14, 14], gap: '9px', label: 33,
      }, theme);
      await buttons.first().focus();
      await page.keyboard.press('ArrowDown');
      const focus = await buttons.nth(1).evaluate(button => {
        const css = getComputedStyle(button);
        return { visible: button.matches(':focus-visible'), outline: css.outlineStyle, shadow: css.boxShadow };
      });
      assert.deepEqual(focus, { visible: true, outline: 'none', shadow:
        (theme === 'light' ? 'rgb(142, 143, 149)' : 'rgb(140, 141, 148)') + ' 0px 0px 0px 1px inset' });
      await page.keyboard.press('Escape');

      const operations = page.locator('.flow-row[data-node-id="n1"] [data-action="open-node-operations"]');
      await page.locator('.node-title[data-node-id="n1"]').hover();
      await operations.click();
      const menu = page.getByRole('menu', { name: '节点操作' });
      await menu.waitFor();
      const metrics = await menu.locator('button').evaluateAll(items => items.map(item => {
        const style = getComputedStyle(item);
        return [style.borderTopWidth, style.padding, style.justifyContent, style.minHeight, style.fontSize, style.fontWeight];
      }));
      assert.ok(metrics.length > 10);
      for (const metric of metrics) assert.deepEqual(metric, metrics[0]);
      await page.keyboard.press('Escape');
    }

    // Opening/dismissing on a scrolled flow keeps the exact DOM and inspector.
    await page.locator('.node-title[data-node-id="n35"]').evaluate(el => el.scrollIntoView({ block: 'nearest' }));
    await page.locator('.node-title[data-node-id="n35"]').click();
    await settle();
    await page.locator('.node-title[data-node-id="n35"]').scrollIntoViewIfNeeded();
    await settle();
    const before = await page.evaluate(() => {
      window.__flowMenuDOM = document.querySelector('[data-processing-flow-scroll]');
      window.__flowMenuInspector = document.querySelector('.inspector');
      return { top: window.__flowMenuDOM.scrollTop, node: state.selectedNodeId };
    });
    await open('n35');
    assert.deepEqual(await page.evaluate(() => ({ top: document.querySelector('[data-processing-flow-scroll]').scrollTop,
      node: state.selectedNodeId })), before);
    assert.equal(await page.evaluate(() => document.querySelector('[data-processing-flow-scroll]') === window.__flowMenuDOM &&
      document.querySelector('.inspector') === window.__flowMenuInspector), true);
    await page.locator('.node-context-menu button').first().focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.node-context-menu').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.nodeId), 'n35');

    await open('n35');
    await page.getByRole('menuitem', { name: '上移', exact: true }).click();
    assert.equal((await tree())[34].id, 'n35');
    await open('n35');
    await page.getByRole('menuitem', { name: '下移', exact: true }).click();
    assert.equal((await tree())[35].id, 'n35');
    await open('child');
    assert.equal(await page.getByRole('menuitem', { name: '上移', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('menuitem', { name: '下移', exact: true }).isDisabled(), true);
    await page.keyboard.press('Escape');

    // A sibling is inserted after the target, before its next sibling.
    await open('n35');
    await page.getByRole('menuitem', { name: '添加同级节点' }).click();
    await nameDraft('新增兄弟');
    let nodes = await tree();
    assert.deepEqual(nodes.slice(35, 38).map(n => n.title), ['处理步骤 35', '新增兄弟', '处理步骤 36']);
    assert.equal(nodes[36].parentId, null);
    assert.ok(await page.locator('[data-processing-flow-scroll]').evaluate(el => el.scrollTop) > 0);

    // Collapsed parents expand; child creation never leaks a draft at root.
    await page.locator('[data-action="toggle-node-collapse"][data-node-id="n35"]').click();
    await open('n35');
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    assert.equal(await page.locator('.flow-children [data-shell-node-draft]').count(), 1);
    await nameDraft('新增子节点');
    nodes = await tree();
    assert.equal(nodes[35].collapsed, false);
    assert.deepEqual(nodes[35].children.map(n => n.title), ['现有子节点', '新增子节点']);
    assert.equal(nodes[35].children[1].parentId, 'n35');

    // Nested sibling/child creation and Esc cancellation retain the hierarchy.
    await open('child');
    await page.getByRole('menuitem', { name: '添加同级节点' }).click();
    await nameDraft('子层兄弟');
    await open('child');
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    await nameDraft('孙节点');
    nodes = await tree();
    assert.deepEqual(nodes[35].children.map(n => n.title), ['现有子节点', '子层兄弟', '新增子节点']);
    assert.equal(nodes[35].children[1].parentId, 'n35');
    assert.equal(nodes[35].children[0].children[0].parentId, 'child');
    await open('child');
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    await page.keyboard.press('Escape');
    assert.deepEqual(await tree(), nodes);

    // Empty drafts cancel on outside clicks without consuming the target action.
    const expectCancelled = async () => {
      await page.waitForFunction(() => !state.focusNodeTitleId);
      assert.equal(await page.locator('[data-shell-node-draft]').count(), 0);
      assert.deepEqual(await tree(), nodes);
      assert.equal(await page.locator('.task-item.selected .task-row-hover-prog').textContent(),
        `${await page.evaluate(() => shellCountDoneNodes(shellActiveTask()))}/${await page.evaluate(() => shellNodeList(shellActiveTask()).length)}`);
    };
    await page.locator('.add-node').click();
    await page.locator('[data-shell-node-draft]').click();
    assert.equal(await page.locator('[data-shell-node-draft]').count(), 1, 'inside clicks keep the draft');
    await page.locator('.tabs-bar').click({ position: { x: 8, y: 12 } });
    await expectCancelled();

    await open('n35');
    await page.getByRole('menuitem', { name: '添加同级节点' }).click();
    await page.locator('[data-shell-node-draft]').fill('   ');
    await page.locator('.node-title[data-node-id="n36"]').click({ position: { x: 25, y: 20 } });
    await expectCancelled();
    assert.equal(await page.evaluate(() => state.selectedNodeId), 'n36', 'the clicked node still opens');

    await open('child');
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    await page.getByRole('button', { name: '全局搜索与命令', exact: true }).click();
    await expectCancelled();
    await page.waitForFunction(() => document.activeElement.matches('.command-palette input'));
    assert.ok(await page.locator('.command-palette input').evaluate(el => el === document.activeElement), 'outside input retains focus');
    await page.keyboard.press('Escape');

    await open('n44');
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    await page.locator('.tabs-bar').click({ position: { x: 8, y: 12 } });
    await expectCancelled();
    assert.equal(await page.locator('.flow-row[data-node-id="n44"] .collapse.empty').count(), 1);

    assert.equal(await page.locator('[data-action="focus-next-pending"]').count(), 0);
    assert.equal(await page.evaluate(() => typeof shellFocusNextPending), 'undefined');
    for (const value of ['', '   ']) {
      await page.locator('.add-node').click();
      const draft = page.locator('[data-shell-node-draft]');
      await draft.fill(value);
      assert.equal(await page.locator('.draft-hint').count(), 0, 'new nodes have no keyboard hint');
      const pendingId = await page.evaluate(() => state.focusNodeTitleId);
      await page.evaluate(() => flushSave());
      const savedWhileEditing = await page.evaluate(async id => {
        const data = await personalTaskTrack.storage.read();
        return Boolean(findNode(data.tasks[0].nodes, id));
      }, pendingId);
      assert.equal(savedWhileEditing, false, 'an empty draft is not written to disk');
      await page.keyboard.press('Enter');
      await expectCancelled();

      await page.locator('.add-node').click();
      await page.locator('[data-shell-node-draft]').fill(value);
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => findNode(shellActiveTask().nodes, state.focusNodeTitleId).parentId));
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, state.focusNodeTitleId).parentId), null);
      await page.keyboard.press('Escape');
      await expectCancelled();
    }
    await page.locator('.add-node').click();
    await page.evaluate(() => render());
    await page.waitForFunction(() => document.activeElement?.matches('[data-shell-node-draft]'));
    assert.equal(await page.locator('[data-shell-node-draft]').count(), 1, 'rerendering preserves the focused draft');
    await page.locator('[data-shell-node-draft]').evaluate(el => el.blur());
    await expectCancelled();

    await page.locator('.add-node').click();
    await page.evaluate(() => { state.activeTaskId = null; render(); state.activeTaskId = "task"; render(); });
    assert.equal(await page.evaluate(() => state.focusNodeTitleId), '');
    assert.deepEqual(await tree(), nodes, 'keyboard/programmatic navigation cannot leave an empty node');
    await page.evaluate(() => { state.taskPane = 'flow'; render(); });
    await page.locator('.add-node').click();
    await page.evaluate(() => flushSave());
    await page.reload(); await page.locator('[data-processing-flow-scroll]').waitFor();
    assert.deepEqual(await tree(), nodes, 'a blank draft cannot return after restart');

    await page.locator('.add-node').click();
    const oldDraft = await page.evaluate(() => state.focusNodeTitleId);
    await page.locator('.add-node').click();
    await page.waitForFunction(old => state.focusNodeTitleId && state.focusNodeTitleId !== old, oldDraft);
    assert.equal(await page.locator('[data-shell-node-draft]').count(), 1, 'add again leaves exactly one fresh draft');
    assert.equal(await page.evaluate(id => Boolean(findNode(shellActiveTask().nodes, id)), oldDraft), false);
    await page.locator('.tabs-bar').click({ position: { x: 8, y: 12 } });
    await expectCancelled();
    await page.waitForFunction(async () => !(await window.personalTaskTrack.storage.read()).tasks[0].nodes
      .some(node => !node.title.trim()));

    // Existing hover plus uses the same task identity and inline naming path.
    await page.locator('.node-title[data-node-id="child"]').hover();
    await page.locator('.flow-row[data-node-id="child"]').getByRole('button', { name: '新增下级节点', exact: true }).click();
    await nameDraft('快捷添加');
    await open('child');
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    await page.locator('[data-shell-node-draft]').fill('失焦保存标题');
    await page.locator('.tabs-bar').click({ position: { x: 8, y: 12 } });
    await page.waitForFunction(() => !state.focusNodeTitleId);
    assert.ok((await tree())[35].children[0].children.some(node => node.title === '失焦保存标题'));
    const saved = await tree();
    await page.waitForFunction(async () => (await window.personalTaskTrack.storage.read()).tasks[0].nodes
      .find(n => n.id === 'n35').children[0].children.some(n => n.title === '快捷添加'));
    await page.evaluate(()=>flushSave()); await page.reload(); await page.waitForSelector('[data-processing-flow-scroll]');
    assert.deepEqual(await tree(), saved, 'names and hierarchy survive a reload');

    // Keyboard menu navigation, viewport clamping, and theme tokens.
    await page.locator('.node-title[data-node-id="n35"]').scrollIntoViewIfNeeded();
    await page.locator('.node-title[data-node-id="n35"]').focus();
    await settle();
    await page.keyboard.press('Shift+F10');
    await page.waitForSelector('.node-context-menu');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'add-sibling-node');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'add-child-node');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'rename-context-node');
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'delete-node');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'add-sibling-node');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'delete-node');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'add-sibling-node');
    await page.keyboard.press('Escape');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await open('n44');
      const box = await page.locator('.node-context-menu').boundingBox();
      assert.ok(box.x >= 12 && box.y >= 12 && box.x + box.width <= 1268 && box.y + box.height <= 770);
      assert.equal(await page.locator('.node-context-menu').evaluate(el => getComputedStyle(el).backgroundColor),
        theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(33, 34, 39)');
      if (process.env.LOOP_TEST_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.LOOP_TEST_SCREENSHOT_DIR, `node-menu-${theme}.png`) });
      await page.keyboard.press('Escape');
    }
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(1000,680));
    await open('n44');
    const narrowMenu = await page.locator('.node-context-menu').boundingBox();
    assert.ok(narrowMenu.x + narrowMenu.width <= 988 && narrowMenu.y + narrowMenu.height <= 630);
    await page.getByRole('menuitem', { name: '添加子节点' }).click();
    await nameDraft('窄窗口子节点');
    assert.equal((await tree()).find(n => n.id === 'n44').children[0].title, '窄窗口子节点');
    assert.deepEqual(errors, []);
    console.log('Node context menu passed: sibling/child/nested creation, empty/whitespace outside cancellation, click/focus retention, fresh drafts, persistence, DOM/scroll retention, keyboard, light/dark, edge clamping.');
  } finally { await run?.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
