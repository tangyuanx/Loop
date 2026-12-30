const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';

const stamp = day => new Date(`2026-11-${String(day).padStart(2, "0")}T10:00:00`).toISOString();
const node = (id, title, fields = {}) => ({ id, title, status: 'todo', children: [], ...fields });
const longTitle = '核对外部回执与变更窗口'.repeat(12);
const reason = '等待合作方确认维护窗口';
const followUp = '2026-11-30';
const profileData = {
  activeTaskId: 'work', theme: 'light',
  uiPreferences: { lastSeenAppVersion: require('../package.json').version },
  tasks: [
    task('work', { title: '上线准备', createdAt: stamp(10), updatedAt: stamp(25), tags: { today: true },
      nodes: [
        node('parent', '发布核对', { order: 1, collapsed: true, conclusion: '已核对候选范围', children: [
          node('child', longTitle, { order: 1, status: 'review', conclusion: '需现场复核' }),
          node('checked', '完成基础验证', { order: 2, status: 'done', conclusion: '已通过基础检查' }),
        ] }),
        node('later', '回执归档', { order: 2 }),
      ] }),
    task('stale', { title: '长期停滞任务', createdAt: stamp(1), updatedAt: stamp(1), tags: { today: true } }),
    task('closed', { title: '本期完成任务', status: 'done', createdAt: stamp(20), updatedAt: stamp(25),
      resolvedAt: stamp(25), conclusion: '上线回归通过',
      nodes: [node('verified', '运行验证', { status: 'done', completedAt: stamp(25), conclusion: '结论留档' })] }),
    task('old', { title: '范围外已完成', status: 'done', createdAt: stamp(4), updatedAt: stamp(6), resolvedAt: stamp(6) }),
    task('future', { title: '范围外卡住', createdAt: stamp(29), updatedAt: stamp(29), tags: { blocked: true } }),
  ],
};

const row = (page, id) => page.locator(`.flow-row[data-node-id="${id}"]`);
const action = (page, name) => page.locator(`[data-action="${name}"]`);
const tab = (page, pane) => page.locator(`[data-action="switch-task-pane"][data-pane="${pane}"]`);
const taskSummary = page => page.locator('[data-task-row="work"] .task-meta-next-action');
const markdownLines = markdown => markdown?.split('\n').filter(line => line.trim());
const waitForSummary = (locator, title) => locator.and(locator.page().locator(`[title="${title}"]`)).waitFor();

async function menu(page, id) {
  await row(page, id).hover();
  await row(page, id).locator('[data-action="open-node-operations"]').click();
  const popup = page.getByRole('menu', { name: '节点操作' });
  await popup.waitFor();
  return popup;
}

async function setNext(page, id, cancel = false) {
  const popup = await menu(page, id);
  const choice = popup.getByRole('menuitemcheckbox', { name: cancel ? '取消下一步行动' : '设为下一步行动' });
  assert.equal(await choice.getAttribute('aria-checked'), String(cancel));
  await choice.click();
  await popup.waitFor({ state: 'detached' });
}

async function readProfile(profile) {
  return JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
}

async function assertFlush(page) {
  assert.equal(await page.evaluate(() => flushSave()), true);
}

async function assertHidden(app) {
  assert.equal(await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
}

async function assertNeutralFocus(field) {
  const styles = () => field.evaluate(el => {
    const css = getComputedStyle(el);
    const edges = [css.backgroundColor, css.boxShadow, css.borderBottomColor, css.outlineColor];
    const green = element => {
      const style = getComputedStyle(element);
      const edges = [style.boxShadow];
      if (parseFloat(style.outlineWidth)) edges.push(style.outlineColor);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        if (parseFloat(style[`border${side}Width`])) edges.push(style[`border${side}Color`]);
      }
      return edges.some(edge => [...edge.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([.\d]+))?\)/g)]
        .some(([, r, g, b, alpha]) => Number(alpha ?? 1) > 0 && Number(g) - Math.max(Number(r), Number(b)) > 12));
    };
    return { edges, green: green(el) || green(el.parentElement) || green(el.parentElement.parentElement) };
  });
  await field.blur();
  const idle = await styles();
  await field.hover();
  assert.equal((await styles()).green, false);
  await field.focus();
  await field.page().waitForFunction(() => document.activeElement.matches('input, select'));
  const focused = await styles();
  assert.equal(idle.green, false);
  assert.equal(focused.green, false);
  assert.notDeepEqual(focused.edges, idle.edges, 'keyboard focus remains visible');
}

async function narrow(run) {
  const { app, page } = run;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const resized = await resizeRepositoryWindow(app, page, 1024, 720);
  assert.equal(resized.nativeSize[0], 1024);
  assert.equal(resized.viewport[0], 1024);
}

async function assertFits(locator) {
  assert.equal(await locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight + 1;
  }), true);
}

async function shot(page, name) {
  if (!process.env.LOOP_REVIEW_OUTPUT) return;
  await fs.mkdir(process.env.LOOP_REVIEW_OUTPUT, { recursive: true });
  await page.screenshot({ path: path.join(process.env.LOOP_REVIEW_OUTPUT, `${name}.png`) });
}

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-task-closure-'));
  let run;
  try {
    run = await launchRepository(profileData, 'task-closure', '', [], { profile });
    const { app, page } = run;
    await narrow(run);
    await page.evaluate(() => loopSetPreviewClock('2026-11-26T11:00'));
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    await app.waitForEvent('window', {
      predicate: window => window.url().endsWith('/today-widget.html'),
      timeout: 2000,
    }).catch(error => {
      if (!app.windows().some(window => window.url().endsWith('/today-widget.html'))) throw error;
    });
    const widget = app.windows().find(window => window.url().endsWith('/today-widget.html'));
    assert.ok(widget, 'the real Today widget window loads');
    widget.setDefaultTimeout(10000);
    await assertHidden(app);
    const widgetSummary = widget.locator('[data-widget-row="work"] .wg-next-action');
    assert.equal(await taskSummary(page).count(), 0);
    await widget.locator('[data-widget-row="work"]').waitFor();
    assert.equal(await widgetSummary.count(), 0);
    await setNext(page, 'later');
    await row(page, 'later').locator('.node-next-action').waitFor();
    await waitForSummary(widgetSummary, '回执归档');
    await setNext(page, 'later', true);
    await widgetSummary.waitFor({ state: 'detached' });

    await setNext(page, 'later');
    await row(page, 'parent').locator('.collapse').click();
    await setNext(page, 'child');
    assert.equal(await page.locator('.node-next-action').count(), 2);
    assert.equal(await page.evaluate(() => state.selectedNodeId), 'child');
    await taskSummary(page).click();
    assert.deepEqual(await page.evaluate(() => [state.selectedNodeId, document.activeElement.dataset.nextId,
      document.querySelector('.work-choice[aria-current=true]')?.dataset.nextId]), ['child', 'child', 'child']);
    await page.getByRole('dialog', { name: '选择下一步' }).getByText(/回执归档/).click();
    await page.waitForFunction(() => state.selectedNodeId === 'later');
    await setNext(page, 'later', true);
    await row(page, 'child').locator('.node-next-action').waitFor();
    await waitForSummary(widgetSummary, longTitle);
    assert.equal(await widgetSummary.evaluate(el => {
      const style = getComputedStyle(el);
      return style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap' && el.scrollWidth > el.clientWidth;
    }), true);

    await row(page, 'child').locator('.node-status').click();
    await widgetSummary.waitFor({ state: 'detached' });
    await action(page, 'undo-flow-status').click();
    await waitForSummary(widgetSummary, longTitle);

    const marks = page.locator('[data-action="open-dock-marks"]');
    await marks.press('Enter');
    const panel = page.getByRole('dialog', { name: '标记' });
    await panel.getByRole('button', { name: /卡住/ }).click();
    const reasonInput = panel.getByRole('textbox', { name: '原因或等待对象' });
    const dateInput = panel.getByLabel('下次跟进');
    await reasonInput.fill(reason);
    await dateInput.fill(followUp);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { state.theme = value; render(); }, theme);
      await assertFits(panel);
      await assertNeutralFocus(reasonInput);
      await assertNeutralFocus(dateInput);
      await shot(page, `blocked-${theme}`);
    }
    await panel.getByRole('button', { name: '清空备注' }).click();
    assert.equal(await reasonInput.inputValue(), '');
    assert.equal(await dateInput.inputValue(), '');
    await reasonInput.fill(reason);
    await dateInput.fill(followUp);
    await page.keyboard.press('Escape');
    assert.match(await marks.getAttribute('title'), /等待合作方确认维护窗口.*2026-11-30/);

    await row(page, 'parent').locator('.collapse').click();
    const tree = () => page.evaluate(() => state.tasks.find(item => item.id === 'work').nodes);
    const before = await tree();
    const popup = await menu(page, 'parent');
    await popup.getByRole('menuitem', { name: '整理为知识笔记' }).click();
    const tabs = page.getByRole('tablist', { name: '任务与资料页签', exact: true });
    const workbench = page.getByRole('region', { name: '知识笔记工作台', exact: true })
      .and(page.locator('.task-unified-workbench'));
    await tabs.getByRole('tab', { name: '发布核对', exact: true, selected: true }).waitFor();
    assert.equal(await workbench.getByRole('textbox', { name: '笔记标题', exact: true }).inputValue(), '发布核对');
    const { id: subtreeId, notes: subtree, creatorTaskId, sourceNodeId } = await page.evaluate(() => resourceWorkbenchNote());
    assert.equal(creatorTaskId, 'work');
    assert.equal(sourceNodeId, 'parent');
    assert.equal(await workbench.getByRole('button', { name: '上线准备', exact: true }).count(), 0,
      'the task canvas omits a redundant link to its own task');
    assert.match(subtree, /- \[ \] 发布核对（未完成）/);
    assert.match(subtree, /  - \[ \] 核对外部回执与变更窗口.*待确认/);
    assert.match(markdownLines(subtree).join('\n'), /  - \[x\] 完成基础验证（已完成）\n    - 结论：已通过基础检查/);
    assert.deepEqual(await tree(), before);
    await workbench.getByRole('button', { name: '来源 · 发布核对', exact: true }).click();
    await workbench.waitFor({ state: 'detached' });
    await tabs.getByRole('tab', { name: '上线准备', exact: true, selected: true }).waitFor();
    await page.locator('.pane-tab[data-pane="flow"][aria-pressed="true"]').waitFor();
    await row(page, 'parent').waitFor();
    await page.waitForFunction(() => state.activeTaskId === 'work' && state.taskPane === 'flow' &&
      state.selectedNodeId === 'parent' && taskUnifiedTabState(shellActiveTask()).activeKey === 'flow');
    assert.deepEqual(await tree(), before);
    await assertFlush(page);

    await page.reload();
    await page.waitForFunction(() => workspaceLoaded);
    await page.evaluate(() => loopSetPreviewClock('2026-11-26T11:00'));
    await page.locator('.navigation [data-setting-button="task-filter"][data-value="today"]').click();
    await action(page, 'toggle-review').click();
    assert.match(await page.locator('.openloop[data-task-id="work"] .ol-blocked-context').textContent(), /等待合作方.*2026-11-30/);
    await action(page, 'open-review-range').click();
    await page.locator('.rv-range-pop [name=start]').fill('2026-11-24');
    await page.locator('.rv-range-pop [name=end]').fill('2026-11-26');
    await page.locator('.rv-range-pop').getByRole('button', { name: '应用' }).click();

    const preview = page.locator('.review-export');
    await action(page, 'open-review-export').press('Enter');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { state.theme = value; render(); }, theme);
      await assertFits(preview);
      await assertNeutralFocus(preview.getByLabel('保存位置'));
      await shot(page, `review-${theme}`);
    }
    const report = await preview.locator('.share-pv').textContent();
    assert.match(report, /本期完成任务[\s\S]*上线回归通过[\s\S]*结论留档/);
    assert.match(report, /当前卡住[\s\S]*等待合作方确认维护窗口/);
    assert.match(report, /长期停滞任务.*停滞 14 天以上.*缺结论/);
    assert.doesNotMatch(report, /范围外已完成|范围外卡住/);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async text => { globalThis.closureClipboard = text; };
    });
    await preview.getByRole('button', { name: '复制 Markdown' }).click();
    await preview.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => globalThis.closureClipboard), report);

    for (const owner of ['work', '']) {
      await action(page, 'open-review-export').click();
      await preview.getByLabel('保存位置').selectOption(owner);
      await preview.getByRole('button', { name: '保存为知识笔记' }).click();
      await preview.waitFor({ state: 'detached' });
    }
    await assertFlush(page);
    const disk = await readProfile(profile);
    assert.equal(disk.knowledgeDocuments.filter(note => note.notes === report).length, 2);
    const owner = disk.tasks.find(item => item.id === 'work');
    assert.equal(owner.nextActionNodeId, 'child');
    assert.equal(owner.blockedReason, reason);
    assert.equal(owner.blockedFollowUpAt, followUp);
    assert.ok(owner.knowledgeNoteIds.includes(subtreeId));
    // The rich editor can add blank lines while preserving list depth and text.
    assert.deepEqual(markdownLines(disk.knowledgeDocuments.find(note => note.id === subtreeId)?.notes), markdownLines(subtree));
    assert.ok(owner.knowledgeNoteIds.includes(disk.knowledgeDocuments.find(note => note.notes === report && note.creatorTaskId === 'work').id));
    assert.ok(disk.knowledgeDocuments.some(note => note.notes === report && !note.creatorTaskId));
    assert.deepEqual(run.errors, []);
    await assertHidden(app);
    await run.close();
    run = null;

    run = await launchRepository(null, 'task-closure-restart', '', [], { profile });
    await narrow(run);
    await run.page.locator('.navigation [data-setting-button="task-filter"][data-value="active"]').click();
    await run.page.locator('.task-select[data-task-id="work"]').click();
    if (await tab(run.page, 'flow').getAttribute('aria-pressed') !== 'true') await tab(run.page, 'flow').click();
    await run.page.waitForFunction(() => state.tasks.find(item => item.id === 'work')?.nextActionNodeId === 'child');
    assert.match(await run.page.locator('[data-action="open-dock-marks"]').getAttribute('title'), new RegExp(followUp));
    const parentTitle = row(run.page, 'parent').locator('.node-title');
    await parentTitle.click({ button: 'right' });
    const deleteMenu = run.page.getByRole('menu', { name: '发布核对的操作' });
    assert.equal(await deleteMenu.getByRole('menuitemcheckbox', { name: '设为下一步行动' }).count(), 1);
    assert.equal(await deleteMenu.getByRole('menuitem', { name: '整理为知识笔记' }).count(), 1);
    await deleteMenu.getByRole('menuitem', { name: '删除节点…' }).click();
    await run.page.getByRole('button', { name: '移到最近删除' }).click();
    await run.page.waitForFunction(() => state.tasks.find(item => item.id === 'work')?.nextActionNodeId === '');
    await assertFlush(run.page);
    const restarted = await readProfile(profile);
    assert.equal(restarted.tasks.find(item => item.id === 'work').nextActionNodeId, '');
    assert.deepEqual(markdownLines(restarted.knowledgeDocuments.find(note => note.id === subtreeId)?.notes), markdownLines(subtree));
    assert.equal(restarted.knowledgeDocuments.filter(note => note.notes === report).length, 2);
    assert.deepEqual(run.errors, []);
    await assertHidden(run.app);
    console.log('PASS hidden Electron at 1024px in both themes: task markers, Today widget, blocker notes, subtree and review Markdown, reload and restart.');
  } finally {
    await run?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
