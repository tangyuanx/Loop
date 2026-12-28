const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const wb=require('./workbench-helpers.cjs');
async function main(){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'loop-add-menu-')),file=path.join(folder,'打开笔记.md'),text='# 打开文件\r\n\r\nfoo_bar file.name\r\n';await fs.writeFile(file,text);
 const run=await launchRepository({activeTaskId:'owner',taskPane:'notes',tasks:[task('owner',{notes:'# 原笔记\n\n原文'})]},'add-note-menu');
 try{
  const {app,page}=run;await require('./workbench-helpers.cjs').openLegacyTaskNotes(page);await wb.minimizeTaskInfo(page);await page.waitForFunction(()=>knowledgeCurrentEntry()?.view);
  const plus=()=>page.locator(':is(.kn-directory-head,.kn-docbar) [data-kn-action=new-note]:visible');
  assert.match(await page.locator('[data-wb-action="more"] use').getAttribute('href'),/#more-horizontal$/);
  const menu=page.getByRole('menu',{name:'更多笔记操作'});
  const open=async()=>{await wb.more(page);await menu.getByRole('menuitem',{name:'打开本地文件…'}).click();};
  const original=await page.evaluate(()=>({count:knowledgeAllDocuments().length,id:knowledgeActiveDocument().id}));
  await app.evaluate(({dialog})=>{dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});});
  await open();assert.equal(await page.evaluate(()=>knowledgeAllDocuments().length),original.count);
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);
  const openLocal=async()=>{
   await open();await page.locator('.resource-local-editor .kn-reading').waitFor();
   assert.equal(await page.evaluate(()=>resourceViews.get(resourceWorkbench.active).content),text.replace(/\r\n/g,'\n'));
   assert.equal(await page.locator('[data-resource-action=unlock]:visible').count(),1);
   assert.equal(await fs.readFile(file,'utf8'),text);
   const opened=await page.evaluate(()=>resourceWorkbench.active);
   assert.equal(await page.evaluate(id=>resourceWorkbench.tabs.filter(key=>key===id).length,opened),1);
   await wb.openLegacyTaskNotes(page);
   return opened;
  };
  const opened=await openLocal(),count=original.count;
  assert.equal(await openLocal(),opened);
  assert.equal(await page.evaluate(()=>knowledgeAllDocuments().length),count);
  await plus().focus();await page.keyboard.press('Enter');
  await page.waitForFunction(ids=>!ids.includes(knowledgeActiveDocument()?.id)&&knowledgeCurrentEntry()?.view,[original.id,opened]);
  assert.equal(await page.evaluate(()=>knowledgeAllDocuments().length),count+1);
  const created=await page.evaluate(()=>knowledgeActiveDocument().id);assert.equal(await page.evaluate(id=>state.tasks.find(t=>t.id==='owner').knowledgeNoteIds.includes(id),created),true);
  // The empty workspace also creates a note directly.
  await page.evaluate(()=>{const s=state.knowledgeWorkspace;s.openIds=[];s.activeId='';s.tabsByTask.owner=[];s.lastByTask.owner='';render();});
  await plus().click();await page.waitForFunction(id=>knowledgeActiveDocument()?.id!==id&&knowledgeCurrentEntry()?.view,created);

  // Capture the production save-dialog options and let IPC write the chosen file.
  const sample='```md\n# 示例代码\n```\n\n## **方案** [甲](https://example.test) / 乙\n\n# 后续标题';
  await wb.mode(page,'source');await page.locator('.cm-content').focus();await page.keyboard.insertText(sample);
  const markdown=await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
  assert.equal(markdown.trimEnd(),sample);
  await app.evaluate(({dialog})=>{
    global.noteSaveDialogs=[];global.noteSavePath='';
    dialog.showSaveDialog=async (...args)=>{
      global.noteSaveDialogs.push(args.at(-1).defaultPath);
      return global.noteSavePath?{canceled:false,filePath:global.noteSavePath}:{canceled:true};
    };
  });
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForFunction(()=>!knowledgeFileWriteBusy.size);
  const suggested=()=>app.evaluate(()=>global.noteSaveDialogs.at(-1));
  assert.equal(path.basename(await suggested()),'方案 甲 - 乙.md');
  assert.equal(await page.evaluate(()=>knowledgeActiveDocument().title),'未命名');
  assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),markdown);
  const saved=path.join(folder,'手动选择的名称.md');
  await app.evaluate((_electron,filePath)=>{global.noteSavePath=filePath;},saved);
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForFunction(file=>knowledgeActiveDocument().knowledgeNote.filePath===file&&!knowledgeFileWriteBusy.size,saved);
  assert.equal(path.basename(await suggested()),'方案 甲 - 乙.md');
  assert.equal(await page.evaluate(()=>LoopKnowledgeCore.noteTitle(knowledgeActiveDocument())),'手动选择的名称');
  assert.equal(await fs.readFile(saved,'utf8'),markdown);
  await page.reload();await page.locator('.navigation').waitFor();await wb.openLegacyTaskNotes(page);await page.waitForFunction(file=>knowledgeActiveDocument()?.knowledgeNote.filePath===file&&knowledgeCurrentEntry()?.view,saved);
  assert.equal(await page.evaluate(()=>LoopKnowledgeCore.noteTitle(knowledgeActiveDocument())),'手动选择的名称');
  assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),markdown);

  await app.evaluate(()=>{global.noteSavePath='';});
  const savedId=await page.evaluate(()=>knowledgeActiveDocument().id);
  await plus().click();
  await page.waitForFunction(id=>knowledgeActiveDocument()?.id!==id&&knowledgeCurrentEntry()?.view,savedId);
  const replaceDraft=async text=>{
    await page.locator('.cm-content').focus();await page.keyboard.press('ControlOrMeta+a');await page.keyboard.insertText(text);
    await page.keyboard.press('ControlOrMeta+s');await page.waitForFunction(()=>!knowledgeFileWriteBusy.size);
  };
  await replaceDraft('只有正文');assert.equal(path.basename(await suggested()),'未命名.md');
  await replaceDraft('---\n# 属性内的注释\n---\n\n首个标题\n========\n\n# 后续标题');
  assert.equal(path.basename(await suggested()),'首个标题.md');
  const draftId=await page.evaluate(()=>knowledgeActiveDocument().id);
  await wb.more(page);await page.locator('.wb-more-menu [data-kn-action=rename]').click();
  await page.locator('#kn-rename-title').fill('先手动指定名称');await page.locator('#kn-rename-commit').click();
  await page.locator('#kn-rename-title').waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>knowledgeActiveDocument().id),draftId);
  await replaceDraft('# 正文名称');assert.equal(path.basename(await suggested()),'先手动指定名称.md');
  assert.deepEqual(run.errors,[]);console.log('Direct note creation, file menu and first-save filenames passed.');
 }finally{await run.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
