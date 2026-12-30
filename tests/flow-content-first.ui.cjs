const { assertNoWorkbenchCompletion } = require('./workbench-helpers.cjs');
// The production Electron window stays hidden from creation through exit.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

const tableText = '| 环节 | 过程 |\n| --- | :--- |\n| 收集 | 完成检查 |\n| 校对 | 保存原文 |';
const node = (id, title, fields = {}) => ({ id, title, status: 'todo', children: [], ...fields });
const deep = depth => node(`deep-${depth}`, depth === 8 ? '隐藏的深层节点' : `路径 ${depth}`, {
  collapsed: depth < 8,
  ...(depth === 8 ? { status: 'done', conclusion: '全树搜索验收关键字' } : { children: [deep(depth + 1)] }),
});
const data = {
  theme: 'light',
  onboardingSeeded: true,
  uiPreferences: { lastSeenAppVersion: require('../package.json').version },
  activeTaskId: 'flow',
  knowledgeDocuments: [{ id: 'checklist', title: '验收清单', notes: '核对交付材料',
    knowledgeNote: { noteId: 'checklist', title: '验收清单', filePath: '', isDeleted: false } }],
  nodeStates: [{ id: 'custom_waiting', name: '外部等待', color: '#6857b7' }],
  tasks: [
    task('flow', {
      title: '接口迁移交付', knowledgeNoteIds: ['checklist'],
      description: '迁移步骤和回滚窗口',
      hypothesis: '校验已完成',
      conclusion: '准备好提交验收',
      nodes: [
        node('table', '核对各环节', { status: 'review', conclusion: tableText }),
        node('short', '记录范围', { conclusion: '原始文字' }),
        node('blank', '空结论'),
        node('parent', '检查交付材料', { children: [node('child', '核对交接清单')] }),
        deep(0),
        ...Array.from({ length: 26 }, (_, index) => node(`step-${index}`, `交付步骤 ${index + 1}`)),
        node('last', '最后一项，长窗口底部应保留完整的操作空间'),
      ],
    }),
    task('second', { order: 2, title: '其他任务', conclusion: '第二个任务的结论', nodes: [node('other', '其他节点')] }),
  ],
};

(async () => {
  const fixture = await launchRepository(data, 'content-first');
  const { app, page, profile, errors } = fixture;
  const row = id => page.locator(`.flow-row[data-node-id="${id}"]`);
  const title = id => row(id).locator('.node-title');
  const field = page.locator('[data-shell-node-conclusion]');
  const rename = page.locator('[data-shell-node-rename]');
  const draft = page.locator('[data-shell-node-draft]');
  const brief = page.locator('[data-brief21-key="flow:description"]');
  const scroll = page.locator('[data-processing-flow-scroll]');
  const action = name => page.locator(`[data-action="${name}"]`);
  const result = id => page.locator(`.flow-search .flow-result[data-node-id="${id}"]`);
  // The status undo stays visible until dismissed and can cover the flow dock.
  const dismissStatusUndo = async () => {
    const dismiss = page.locator('.workspace-feedback:has([data-action="undo-flow-status"]) [data-workspace-dismiss]');
    if (await dismiss.isVisible()) await dismiss.click();
  };
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const model = id => page.evaluate(id => structuredClone(findNode(shellActiveTask().nodes, id)), id);
  const screenshot = async name => {
    const dir = process.env.LOOP_REVIEW_OUTPUT;
    if (!dir) return;
    await fs.mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };

  // Compare the physical origin of rendered text with the textarea text origin.
  // A read button/paragraph and its textarea share the same line box and font metrics.
  const typography = locator => locator.evaluate(el => {
    const css = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const enclosing = el.closest('.flow-title-column, .flow-conclusion, .brief-content');
    const chrome = item => {
      const style = getComputedStyle(item);
      return {
        border: ['Top', 'Right', 'Bottom', 'Left'].map(edge => style[`border${edge}Width`]),
        outline: style.outlineStyle, shadow: style.boxShadow, background: style.backgroundColor,
      };
    };
    return {
      x: r.left + parseFloat(css.paddingLeft),
      y: r.top + parseFloat(css.paddingTop),
      width: r.width, right: r.right,
      font: [css.fontFamily, css.fontSize, css.lineHeight, css.fontWeight],
      field: chrome(el), parent: enclosing && chrome(enclosing),
    };
  });
  const zeroMovement = (reading, editing) => {
    assert.equal(editing.x - reading.x, 0);
    assert.equal(editing.y - reading.y, 0);
    assert.deepEqual(editing.font, reading.font);
  };
  const borderless = editing => {
    for (const item of [editing.field, editing.parent]) {
      assert.deepEqual(item.border, ['0px', '0px', '0px', '0px']);
      assert.equal(item.outline, 'none');
      assert.equal(item.shadow, 'none');
    }
    assert.equal(editing.field.background, 'rgba(0, 0, 0, 0)');
    assert.notEqual(editing.parent.background, editing.field.background);
    assert.ok(editing.width <= 760 && editing.right <= 1280);
  };
  const waitStatus = (id, status) => page.waitForFunction(
    ({ id, status }) => !shellStatusSaving && findNode(shellActiveTask().nodes, id)?.status === status, { id, status },
  );
  const setMode = async name => {
    await action('open-flow-options').click();
    await page.getByRole('dialog', { name: '处理流视图' }).getByRole('button', { name, exact: true }).click();
    await settle();
  };

  try {
    await resizeRepositoryWindow(app, page, 1440, 900);
    await page.evaluate(() => {
      openInTaskUnifiedTab('flow', resourceNoteKey('checklist'));
      toggleTaskComparison(shellActiveTask());
    });
    await page.locator('.task-unified-split-divider').press('Home');
    await settle();
    const split = await page.locator('.task-unified-split-flow .flow-scroll').evaluate(el => {
      const start = el.getBoundingClientRect().left;
      const left = selector => el.querySelector(selector).getBoundingClientRect().left - start;
      return {
        width: el.clientWidth, overflow: el.scrollWidth - el.clientWidth,
        minLeft: Math.min(...Array.from(el.querySelectorAll('.node-gutter-zone, button.collapse'),
          item => item.getBoundingClientRect().left - start)),
        indent: left('[data-node-id="child"] .node-status') - left('[data-node-id="parent"] .node-status'),
      };
    });
    console.log('Split flow geometry', split);
    assert.ok(split.width > 0 && split.width <= 440);
    assert.ok(split.minLeft >= 0);
    assert.equal(split.overflow, 0);
    assert.equal(split.indent, 12);
    await page.evaluate(() => returnToTaskFlow(shellActiveTask()));

    for (const [width, height] of [[1280, 820], [1024, 680]]) {
      const size = await resizeRepositoryWindow(app, page, width, height);
      assert.deepEqual(size.nativeSize, [width, height]);
      assert.deepEqual(size.viewport, [width, height]);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(({ theme, width }) => {
          state.theme = theme;
          state.selectedNodeId = '';
          state.fontScale = width === 1024 ? 'largest' : 'current';
          render();
        }, { theme, width });
        await page.locator('.brief21-docked').waitFor();
        if (await page.locator('#brief21-flow-toggle').getAttribute('aria-expanded') === 'true') await page.locator('#brief21-flow-toggle').click();
        await scroll.evaluate(el => { el.scrollTop = 0; });
        await page.mouse.move(5, 5);
        await settle();
        const suffix = `${width}x${height}-${theme}`;
        const alignment = await page.locator('.flow-scroll').evaluate(el => ({
          overflow: el.scrollWidth - el.clientWidth,
          maxDelta: Math.max(...Array.from(el.querySelectorAll('.flow-row'), row => {
            const dot = row.querySelector('.st-dot').getBoundingClientRect();
            const title = row.querySelector('.node-title');
            const style = getComputedStyle(title);
            const line = title.getBoundingClientRect().top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
            return Math.abs(dot.top + dot.height / 2 - line);
          })),
        }));
        assert.equal(alignment.overflow, 0, suffix);
        assert.ok(alignment.maxDelta <= .6, `${suffix} status alignment: ${alignment.maxDelta}`);
        assert.equal(await row('table').locator('table').count(), 1);
        const table = await row('table').locator('table').evaluate(el => ({
          sides: getComputedStyle(el).borderLeftWidth,
          cellSides: getComputedStyle(el.querySelector('td')).borderRightWidth,
          cellBottom: getComputedStyle(el.querySelector('td')).borderBottomWidth,
          rowPaint: getComputedStyle(el.closest('.flow-row').querySelector('.flow-node-main')).backgroundColor,
        }));
        assert.deepEqual(table, { sides: '0px', cellSides: '0px', cellBottom: '1px', rowPaint: 'rgba(0, 0, 0, 0)' });
        await screenshot(`table-reading-${suffix}`);
        assert.equal(await row('blank').locator('.is-placeholder').count(), 0);
        await title('blank').click();
        const placeholder = row('blank').getByRole('button', { name: '写结论…', exact: true });
        const empty = await typography(placeholder);
        await placeholder.click();
        await field.waitFor();
        zeroMovement(empty, await typography(field));
        await field.press('Escape');

        await title('short').click();
        assert.equal(await placeholder.count(), 0);
        const text = row('short').locator('.node-conclusion-preview p');
        const original = await typography(text);
        await text.dblclick();
        await field.fill('短字');
        const editing = await typography(field);
        console.log(JSON.stringify({ scenario: 'plain-conclusion', size, theme, original, editing }));
        zeroMovement(original, editing);
        borderless(editing);
        await screenshot(`short-input-${suffix}`);
        await field.press('Escape');

        const plainTitle = await typography(title('short'));
        await title('short').dblclick();
        const editedTitle = await typography(rename);
        console.log(JSON.stringify({ scenario: 'title', size, theme, plainTitle, editedTitle }));
        zeroMovement(plainTitle, editedTitle);
        borderless(editedTitle);
        assert.ok(editedTitle.right <= width);
        await screenshot(`title-edit-${suffix}`);
        await rename.press('Escape');

        await title('table').click();
        await page.keyboard.press('n');
        assert.equal(await field.inputValue(), tableText);
        const source = await typography(field);
        assert.match(source.font[0], /mono|SFMono|Menlo/i);
        assert.equal(source.font[1], editing.font[1]);
        assert.ok(await row('table').locator('.flow-source-preview span').count() > 2);
        borderless(source);
        await screenshot(`table-source-${suffix}`);
        await field.press('Escape');
        await page.locator('#brief21-flow-toggle').click();
        const briefRead = await typography(brief);
        await brief.focus();
        const briefEdit = await typography(brief);
        zeroMovement(briefRead, briefEdit);
        borderless(briefEdit);
        await page.locator('#brief21-flow-toggle').click();
        assert.equal(await brief.isVisible(), false);
        await screenshot(`brief-folded-${suffix}`);
      }
    }

    await resizeRepositoryWindow(app, page, 1280, 820);
    await page.evaluate(() => { state.fontScale = 'current'; render(); });
    await title('blank').click();
    await page.keyboard.press('Enter');
    await draft.waitFor();
    await draft.fill('大纲同级');
    await draft.press('Tab');
    assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, state.focusNodeTitleId).parentId), 'blank');
    await draft.press('Shift+Tab');
    assert.equal(await page.evaluate(() => findNode(shellActiveTask().nodes, state.focusNodeTitleId).parentId), null);
    await draft.dispatchEvent('compositionstart');
    await draft.dispatchEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true });
    assert.equal(await draft.inputValue(), '大纲同级');
    await draft.dispatchEvent('compositionend');
    await draft.press('Shift+Enter');
    await draft.pressSequentially('line');
    const previousDraft = await draft.getAttribute('data-node-id');
    await draft.press('Enter');
    await page.waitForFunction(id => document.querySelector('[data-shell-node-draft]')?.dataset.nodeId !== id, previousDraft);
    await draft.waitFor();
    assert.equal(await draft.inputValue(), '');
    await draft.press('Backspace');
    await draft.waitFor({ state: 'detached' });
    assert.match(await page.evaluate(() => document.activeElement.textContent), /大纲同级/);
    await page.keyboard.press('Backspace');
    assert.match(await page.evaluate(() => document.activeElement.textContent), /大纲同级/);
    await page.keyboard.press('Enter');
    await draft.waitFor();
    await draft.press('Escape');
    await draft.waitFor({ state: 'detached' });

    await title('table').click();
    await page.keyboard.press('n');
    const nextTable = tableText + '\n| 复核 | \\| 原样 |\n';
    await field.fill(nextTable);
    assert.equal((await model('table')).conclusion, tableText, 'typing avoids committing an unfinished conclusion');
    await page.evaluate(() => flushSave());
    const taskFile = path.join(profile, 'task-data.json');
    await app.evaluate((_, taskFile) => {
      const fs = process.mainModule.require('node:fs/promises');
      const rename = fs.rename;
      fs.rename = async (from, to, ...rest) => {
        if (to === taskFile && global.contentFirstWriteFailure) throw Object.assign(new Error('Synthetic disk failure'), { code: 'ENOSPC' });
        return rename(from, to, ...rest);
      };
      global.contentFirstWriteFailure = true;
    }, taskFile);
    await field.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-shell-node-conclusion]')?.getAttribute('aria-invalid') === 'true');
    assert.equal(await field.inputValue(), nextTable);
    assert.equal(JSON.parse(await fs.readFile(taskFile, 'utf8')).tasks[0].nodes[0].conclusion, tableText);
    await page.locator('[data-task-row="second"] .task-select').click();
    await title('other').waitFor();
    await page.locator('[data-task-row="flow"] .task-select').click();
    await title('table').click();
    await page.keyboard.press('n');
    assert.equal(await field.inputValue(), nextTable, 'a failed conclusion draft survives a task switch');
    await app.evaluate(() => { global.contentFirstWriteFailure = false; });
    await field.press('Enter');
    await field.waitFor({ state: 'detached' });
    const disk = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.equal(disk.tasks.find(item => item.id === 'flow').nodes[0].conclusion, nextTable);

    await row('table').getByRole('button', { name: '待确认', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /外部等待/ }).click();
    await waitStatus('table', 'custom_waiting');
    await row('table').locator('.node-status').waitFor();
    await row('table').locator('.node-status').click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: /^待确认/ }).click();
    await waitStatus('table', 'review');
    await title('table').click();
    await page.keyboard.press('Space');
    await waitStatus('table', 'done');
    await action('undo-flow-status').click();
    await waitStatus('table', 'review');

    await row('child').locator('.node-status').click();
    await waitStatus('child', 'review');
    await row('child').locator('.node-status').click();
    await waitStatus('child', 'done');
    await page.getByRole('button', { name: '完成父节点' }).waitFor();
    assert.equal((await model('parent')).status, 'todo');
    await action('dismiss-flow-parent').click();
    assert.equal((await model('parent')).status, 'todo');
    await action('undo-flow-status').click();
    await waitStatus('child', 'review');
    await row('child').locator('.node-status').click();
    await waitStatus('child', 'done');
    await page.getByRole('button', { name: '完成父节点' }).click();
    await waitStatus('parent', 'done');
    await action('undo-flow-status').click();
    await waitStatus('parent', 'todo');

    await setMode('待处理');
    await scroll.evaluate(el => { el.scrollTop = 160; });
    await settle();
    const initialTop = await scroll.evaluate(el => el.scrollTop);
    await page.keyboard.press('ControlOrMeta+f');
    const query = page.locator('#flow-locator-query');
    await query.fill('已完成');
    const [inner, outer] = await query.evaluate(el => [el, el.closest('.flow-search')].map(node => getComputedStyle(node).boxShadow));
    assert.equal(inner, 'none');
    assert.match(outer, /0px 0px 0px 1px inset/);
    assert.ok(await result('deep-8').isVisible(), 'status search traverses folded branches');
    await page.locator('#flow-locator-query').fill('全树搜索验收关键字');
    await result('deep-8').click();
    assert.equal(await title('deep-8').isVisible(), true);
    await dismissStatusUndo();
    await page.getByRole('button', { name: '返回原视图' }).click();
    assert.equal(await scroll.evaluate(el => el.scrollTop), initialTop);
    assert.equal(await title('deep-8').count(), 0);
    assert.match(await action('open-flow-options').innerText(), /待处理/);
    await setMode('仅待确认');
    assert.equal(await row('table').isVisible(), true);
    assert.equal(await row('short').count(), 0);

    await setMode('全部');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await assertNoWorkbenchCompletion(page);
    const complete = page.locator('.task-item.selected [data-complete-source="list"]');
    await complete.click();
    await page.locator('.journey17-ready [data-journey17="node"]').first().click();
    assert.match(await page.locator('.flow-context').innerText(), /完成检查/);
    for (const [width, height] of [[1024, 720], [1280, 820]]) {
      const geometry = await resizeRepositoryWindow(app, page, width, height);
      assert.deepEqual(geometry.viewport, [width, height]);
      await scroll.evaluate(el => { el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); });
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-processing-flow-scroll]');
        return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1;
      });
      await settle();
      const [lastBottom, dockTop] = await page.evaluate(() => [document.querySelector('.node-title[data-node-id="last"]').getBoundingClientRect().bottom,
        document.querySelector('.flow-float-dock').getBoundingClientRect().top]);
      assert.ok(lastBottom <= dockTop, `last row ${lastBottom} overlaps bottom dock ${dockTop}`);
      console.log(JSON.stringify({ scenario: 'pending-bottom', geometry, lastBottom, dockTop }));
      await screenshot(`pending-bottom-${width}x${height}-dark`);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await row('last').locator('.node-status').click();
    await waitStatus('last', 'review');
    await row('last').locator('.node-status').click();
    await page.locator('.flow-row.is-completing[data-node-id="last"]').waitFor();
    await row('last').waitFor({ state: 'detached' });
    await dismissStatusUndo();
    await action('return-flow-completion').click();
    await page.locator('.journey17-ready').waitFor();
    assert.equal(await page.evaluate(() => shellActiveTask().status), 'active');

    await page.keyboard.press('Escape');
    await page.locator('[data-task-row="second"] .task-select').click();
    await title('other').waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await complete.click();
    await page.getByRole('button', { name: '查看未完成节点' }).click();
    await row('other').locator('.node-status').click();
    await waitStatus('other', 'review');
    await row('other').locator('.node-status').click();
    await row('other').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.flow-row.is-completing').count(), 0);
    assert.equal(await page.evaluate(() => shellActiveTask().status), 'active');
    await dismissStatusUndo();
    await page.locator('.flow-context').getByRole('button', { name: '完成任务' }).click();
    await page.waitForFunction(() => state.tasks.find(item => item.id === 'second')?.status === 'done');

    assert.doesNotMatch(await page.locator('body').innerText(), /Shift\s*\+\s*Enter|按\s*(?:Esc|Enter|Tab|Space)|⌘\s*(?:Enter|Return)/i);
    assert.deepEqual(errors, []);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
    console.log('Content-first flow geometry, editing, outline, IME, save retry, status, undo, full-tree search, return, and pending dock passed');
  } catch (error) {
    await screenshot('failure');
    throw error;
  } finally {
    await fixture.close({ force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
