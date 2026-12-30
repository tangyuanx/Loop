/* Navigate the production menu controls; editor/data assertions stay in suites. */
async function clickWorkspaceControl(page, locator, { clickCount = 1, timeout } = {}) {
  // Keep Playwright's actionability checks separate from delivery: a real click
  // can synchronously redraw the workspace before the input command returns.
  await locator.click({ trial: true, noWaitAfter: true, timeout });
  const { x, y } = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
    if (!element.contains(document.elementFromPoint(x, y))) {
      throw new Error('Workspace control is no longer hit-testable');
    }
    return { x, y };
  }, undefined, { timeout });
  await page.mouse.click(x, y, { clickCount });
}

async function minimizeTaskInfo(page){
  // The floating attributes card was replaced by the inline property row in Redesign v2;
  // only dismiss it when visible.
  const toggle=page.locator('[data-action="toggle-task-info"][aria-expanded="true"]');
  if(await toggle.count() && await toggle.isVisible()){
    try {
      await clickWorkspaceControl(page,toggle,{timeout:2000});
    } catch (error) {
      // A resize can auto-collapse the card after count() but before click().
      // Accept only the requested final state; a genuinely blocked click fails.
      if(error.name!=='TimeoutError'||await page.locator('[data-action="toggle-task-info"]').getAttribute('aria-expanded')!=='false')throw error;
    }
    await page.locator('[data-action="toggle-task-info"][aria-expanded="false"]').waitFor();
  }
}
async function mode(page,value){
  await minimizeTaskInfo(page);
  // The note view lives in the document menu, not in the header: one hidden
  // entry point for 编辑/源码/阅读.
  await page.locator('[data-wb-action="more"]').click();
  await page.locator(`.wb-more-menu [data-wb-mode="${value}"]`).click();
  await page.waitForFunction(value=>knowledgeCurrentEntry()?.mode===value,value);
}
async function more(page){await minimizeTaskInfo(page);await page.locator('[data-wb-action="more"]').click();}
async function context(page){await more(page);await page.locator('[data-wb-action="format"]').click();}
async function format(page,kind,value){
  await context(page);
  const group=['heading','bullet','ordered','task','quote'].includes(kind)?'paragraph':['code','table','rule'].includes(kind)?'insert':'text';
  await page.locator(`[data-wb-sub="${group}"]`).click();
  if(kind==='heading'&&Number(value)>0)await page.locator('[data-wb-sub="headings"]').click();
  const depth=kind==='heading'&&Number(value)>0?2:1;
  await page.locator(`.wb-submenu[data-wb-depth="${depth}"] [data-wb-format="${kind}"]${value===undefined?'':`[data-wb-value="${value}"]`}`).click();
}
async function panels(page){await more(page);await page.locator('.wb-more-menu [data-kn-action="panels"]').click();}
async function width(page,value){await more(page);await page.locator('[data-action="knowledge-width-menu"]').click();await page.locator(`[data-action="set-note-width"][data-width="${value}"]`).click();}
async function showNoteDirectory(page) {
  const directory = page.locator('.kn-directory');
  const toggle = page.locator('.kn-docbar [data-kn-action="directory"]:visible');
  await page.locator('.kn-directory:visible').or(toggle).first().waitFor();
  if (!await directory.isVisible()) {
    await toggle.click();
    await directory.waitFor();
  }
  return directory;
}
async function closeNoteDirectory(page) {
  const directory = page.locator('.kn-directory');
  await directory.getByRole('button', { name: '收起笔记目录' }).click();
  await directory.waitFor({ state: 'hidden' });
}
async function selectNote(page, id) {
  const directory = await showNoteDirectory(page);
  await directory.locator(`[data-kn-document="${id}"]`).click();
}
async function openWorkbenchNote(page, id, { preserveDocumentFocus = false } = {}) {
  const activate = target => preserveDocumentFocus ? target.evaluate(button => button.click()) : target.click();
  const workbench = page.getByRole('region', { name: '知识笔记工作台', exact: true });
  if (!await workbench.isVisible()) await activate(page.locator('.navigation [data-resource-action="enter"]'));
  await workbench.waitFor();
  const tab = page.locator(`[data-resource-tab="note:${id}"]`);
  if (await tab.count()) {
    await activate(tab);
  } else {
    const index = workbench.getByRole('complementary', { name: '资料索引' });
    if (!await index.isVisible()) {
      await activate(workbench.locator('[data-resource-action="note-menu"]').first());
      await activate(page.locator('.resource-menu [data-resource-action="index"]'));
    }
    await activate(index.locator(`[data-resource-index-results] .resource-index-row[data-key="note:${id}"]`));
  }
  await page.waitForFunction(id => resourceWorkbench.active === 'note:' + id && knowledgeCurrentEntry(id)?.root.isConnected, id);
}
async function setTheme(page, theme) {
  const wasInSettings = await page.locator('.set[data-current-settings]').count() > 0;
  if (!wasInSettings) await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
  await page.locator('[data-action="set-settings-page"][data-page="appearance"]').click();
  await page.locator(`[data-setting-button="theme"][data-value="${theme}"]`).click();
  if (!wasInSettings) await page.locator('[data-action="workspace-back"]').click();
}
// These compatibility suites still exercise the old file-binding or directory
// surfaces reached when restoring an existing task note session.
async function openLegacyTaskNotes(page) {
  const workbench = page.getByRole('region', { name: '知识笔记工作台', exact: true });
  if (await workbench.isVisible()) await page.locator('.navigation').getByRole('button', { name: '任务', exact: true }).click();
  await page.evaluate(() => action({ action: 'switch-task-pane', pane: 'notes' }));
  await page.locator('.task-work-main .knowledge-pane, .kn-collection .knowledge-pane').first().waitFor();
}
async function removeNoteFromTask(page, id) {
  const directory = await showNoteDirectory(page);
  await directory.locator(`[data-kn-document="${id}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移出本任务', exact: true }).click();
}
async function openFlowOptions(page){
  const dialog = page.getByRole('dialog',{name:'处理流视图'});
  await clickWorkspaceControl(page,page.getByRole('button',{name:/^处理流视图/}));
  await dialog.waitFor();
  return dialog;
}
module.exports={clickWorkspaceControl,setTheme,minimizeTaskInfo,mode,more,context,format,panels,width,showNoteDirectory,closeNoteDirectory,selectNote,openWorkbenchNote,openLegacyTaskNotes,removeNoteFromTask,openFlowOptions};

module.exports.openListSearch = async page => {
  await page.locator('.tb-cmdk').click();
  const field = page.locator('.command-search input');
  await field.fill('>搜索当前列表');
  await field.press('Enter');
  await page.locator('.task-list-pane #search').waitFor();
};
module.exports.openTrash = async page => {
  if (!await page.locator('.set-nav').isVisible()) await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
  await page.locator('.set-nav [data-page="data"]').click();
  await page.locator('.set [data-recovery26="open"]').press('Enter');
};

module.exports.openTaskHistory = async page => {
  await page.locator('.ws-task-head [data-action="open-task-menu"]').click();
  await page.getByRole('menuitem', { name: '处理历史…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '处理历史', exact: true });
  await dialog.waitFor();
  return dialog;
};

module.exports.assertNoWorkbenchCompletion = async (page, scope = '.ws-task-head') => {
  const assert = require('node:assert/strict');
  await page.locator(scope).waitFor();
  const forbidden = ':is(.ws-task-head, .lt-float-sheet, .note-ws, .task-unified-split-head) '
    + ':is([data-action="toggle-task-done"], [data-complete-source], .ws-title-complete, .ws-complete-check)';
  assert.equal(await page.locator(forbidden).count(), 0, 'Task completion controls must stay out of right-hand task workspaces');
};
