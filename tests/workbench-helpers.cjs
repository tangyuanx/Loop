/* Navigate the production menu controls; editor/data assertions stay in suites. */
async function minimizeTaskInfo(page){
  // The floating attributes card was replaced by the inline property row in Redesign v2;
  // only dismiss it when visible.
  const toggle=page.locator('[data-action="toggle-task-info"][aria-expanded="true"]');
  if(await toggle.count() && await toggle.isVisible()){
    try {
      await toggle.click({timeout:2000});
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
async function removeNoteFromTask(page, id) {
  const directory = await showNoteDirectory(page);
  await directory.locator(`[data-kn-document="${id}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移出本任务', exact: true }).click();
}
async function openFlowOptions(page){
  await page.getByRole('button',{name:/^处理流选项/}).click();
  return page.getByRole('dialog',{name:'处理流选项'});
}
module.exports={minimizeTaskInfo,mode,more,context,format,panels,width,showNoteDirectory,closeNoteDirectory,selectNote,removeNoteFromTask,openFlowOptions};
