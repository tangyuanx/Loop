/* Exercises the shipped UI and disk services, using the editor suite's isolated profile. */
const assert=require('node:assert/strict');
const path=require('node:path');
module.exports=async({page,profile,fs,readTaskData,choose,mode,markdown,append,pause,wb,setChosenPath})=>{
 const t=require('./knowledge-table-driver.cjs')(page);
 const {cell,table,command,click,history,reset}=t;
 console.log('Table audit: empty geometry, all row/column actions, alignment, width, paste, keyboard, undo and themes.');
 await choose('c');await mode('edit');
 const empty='前文\n\n| 项目 | 内容 |\n| --- | --- |\n|  |  |\n\n后文';
 await reset(empty);
 for(const theme of ['light','dark']){
  await page.evaluate(theme=>{state.theme=theme;render();},theme);
  const header=cell(0);await click(header);
  assert.equal(await header.innerText(),'项目');
  assert.equal(await header.locator('p').count(),1);
  assert.equal(await header.evaluate(el=>el.closest('[contenteditable=true]')===document.activeElement),true);
  await page.keyboard.insertText('项目与负责人，检查较长中文在输入期间能完整换行显示。');
  assert.equal(await header.evaluate(el=>el.scrollHeight<=el.clientHeight+1),true);
  await history();assert.equal(await markdown(),empty);
  const initialHeight=(await table().boundingBox()).height;
  await click(cell(1));
  assert.ok(Math.abs((await table().boundingBox()).height-initialHeight)<=1);
  const geometry=await cell(1).evaluate(el=>{
   const r=el.getBoundingClientRect(),i=el.querySelector('p').getBoundingClientRect(),s=getComputedStyle(el);
   return {h:r.height,inside:i.top>=r.top&&i.bottom<=r.bottom,border:s.borderTopColor,shadow:s.boxShadow};
  });
  assert.ok(geometry.h>=28&&geometry.inside,JSON.stringify(geometry));
  for(const color of [geometry.border,...geometry.shadow.match(/rgba?\([^)]*\)/g)||[]]){
   const [r,g,b]=color.match(/[\d.]+/g)?.map(Number)||[];assert.ok(!(g>r+6&&g>b+6));
  }
  await page.keyboard.press('Escape');assert.equal(await markdown(),empty);
 }
 await command(cell(1),'下方插入行');await click(cell(2));await page.keyboard.insertText('新增行');
 await command(cell(2,1),'右侧插入列');await click(cell(2,2));await page.keyboard.insertText('新增列');
 await command(cell(2),'上方插入行');assert.equal(await table().locator('tr').count(),4);
 await command(cell(2,1),'左侧插入列');assert.equal(await table().locator('th').count(),4);
 for(const [name,align] of [['左对齐','left'],['居中','center'],['右对齐','right']]){
  await command(cell(2,1),name);assert.equal(await cell(2,1).evaluate(el=>getComputedStyle(el).textAlign),align);
 }
 assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().resizeTableColumn(0,240)),true);
 assert.ok((await cell(0).boundingBox()).width>=239);
 await mode('preview');assert.ok((await page.locator('.kn-reading th').first().boundingBox()).width>=239);await mode('edit');
 await command(cell(2),'删除当前行');assert.equal(await table().locator('tr').count(),3);
 await command(cell(1,1),'删除当前列');assert.equal(await table().locator('th').count(),3);
 assert.match(await markdown(),/新增行[\s\S]*新增列/);
 await command(cell(1),'删除表格');assert.equal(await t.tables.count(),0);assert.match(await markdown(),/^前文\s*后文$/);
 await history();assert.equal(await t.tables.count(),1);
 await reset(empty);await click(cell(1,1));await page.keyboard.press('Tab');assert.equal(await table().locator('tr').count(),3);
 await t.paste('甲\t乙|丙\r\n丁\t戊\r\n');
 assert.equal(await cell(3,1).innerText(),'戊');assert.equal(await cell(2,1).innerText(),'乙|丙');
 await history();assert.equal(await table().locator('tr').count(),3);
 await reset(empty);await command(cell(1),'删除当前行');assert.equal(await table().locator('td').count(),0);assert.equal(await table().locator('th').count(),2);
 await reset(empty+'\n\n| 第二表 | 列二 |\n| --- | --- |\n| 值 | 值 |');
 await command(cell(1),'下方插入行');assert.equal(await table(1).locator('tr').count(),2);
 await reset('| 项目 | 内容 |\n| --- | --- |\n'+Array.from({length:20},(_,i)=>'| 条目'+i+' | 内容'+i+' |').join('\n'));
 const edgeCell=cell(11,1);await click(edgeCell);await edgeCell.evaluate(el=>el.scrollIntoView({block:'end'}));
 await page.keyboard.insertText('定位');await t.paint();
 assert.ok(await edgeCell.evaluate(el=>{const r=el.getBoundingClientRect(),body=el.closest('.knowledge-body').getBoundingClientRect();return r.top>=body.top-1&&r.bottom<=body.bottom+1;}));
 await reset(empty);await click(cell(1));
 const screenshots=process.env.LOOP_TEST_SCREENSHOT_DIR;
 if(screenshots){await page.screenshot({path:path.join(screenshots,'table-empty-edit.png')});}

 console.log('Note audit: independent creation, tabs, shared editing, close/reopen, files, persistence and task deletion.');
 await choose('b');await mode('source');const count=await page.evaluate(()=>state.tasks.length),originalB=await markdown();
 await wb.more(page);await page.locator('.wb-more-menu [data-kn-action="new-note"]').click();await page.waitForFunction(()=>knowledgeActiveDocument()?.title==='未命名'&&knowledgeCurrentEntry());await page.evaluate(()=>knowledgeRename(knowledgeActiveDocument()));await page.locator('#kn-rename-title').fill('任务方案与表格');await page.locator('#kn-rename-commit').click();await append('# 任务方案与表格\n');
 await page.waitForFunction(()=>knowledgeActiveDocument()?.title==='任务方案与表格'&&knowledgeCurrentEntry()?.getMarkdown().includes('任务方案与表格'));
 const noteId=await page.evaluate(()=>knowledgeActiveDocument().id);assert.equal(await page.evaluate(()=>state.activeTaskId),'b');assert.equal(await page.evaluate(()=>state.tasks.length),count);
 await wb.showNoteDirectory(page);
 assert.match(await page.locator('.kn-directory [data-kn-document][aria-current=true]').innerText(),/任务方案与表格/);
 assert.doesNotMatch(await page.locator('.knowledge-pane').innerText(),/本任务创建|其他笔记/);
 await append('\n独立笔记第一次修改');await page.locator('[data-kn-document="b"]').click();assert.equal(await markdown(),originalB);
 await page.locator(`[data-kn-document="${noteId}"]`).click();assert.match(await markdown(),/第一次修改/);
 await choose('a');await wb.more(page);await page.locator('.wb-more-menu [data-kn-action="recent"]').click();await page.locator(`[data-kn-note="${noteId}"]`).click();
 assert.equal(await page.evaluate(()=>state.activeTaskId),'a');assert.equal(await page.evaluate(()=>knowledgeActiveDocument().id),noteId);
 await append('\n跨任务共享修改');await wb.showNoteDirectory(page);
 const firstTab=await page.locator('.kn-directory [data-kn-document]').first().getAttribute('data-kn-document');
 await wb.selectNote(page,firstTab);assert.equal(await page.evaluate(()=>knowledgeActiveDocument().id),firstTab);
 await wb.selectNote(page,noteId);assert.equal(await page.evaluate(()=>knowledgeActiveDocument().id),noteId);
 await page.locator(`.kn-directory [data-kn-detach="${noteId}"]`).click();
 await page.locator('[data-knowledge-close] [data-kn-close-choice="keep"]').click();
 await page.locator(`[data-kn-document="${noteId}"]`).waitFor({state:'detached'});
 assert.equal(await page.evaluate(id=>state.knowledgeWorkspace.openIds.includes(id),noteId),false);assert.equal(await page.evaluate(id=>knowledgeFindDocument(id).notes.includes('跨任务共享修改'),noteId),true);
 await choose('b');await wb.more(page);await page.locator('.wb-more-menu [data-kn-action="recent"]').click();await page.locator(`[data-kn-note="${noteId}"]`).click();assert.match(await markdown(),/跨任务共享修改/);
 // Native-file picker result is the only substitution; actual read/write/gate
 // services handle this new document and survive a process-style reload.
 const file=path.join(profile,'独立外部文件.md');await fs.writeFile(file,'# 外部方案\n\n原始内容');await setChosenPath(file);
 const openBinding=async()=>page.evaluate(async()=>{
  const disk=await desktopKnowledgeFile.choose({});
  if(!disk.success)throw Error(JSON.stringify(disk));
  const existing=knowledgeNotes().find(n=>n.knowledgeNote.filePath===disk.filePath);
  const note=existing||knowledgeAddDocument('独立外部文件',disk.content,activeTask());
  if(!existing)Object.assign(note.knowledgeNote,disk,{documentState:'SAVED',dirty:false});
  knowledgeAttach(note);save();
 });
 await openBinding();
 await page.waitForFunction(()=>knowledgeActiveDocument()?.knowledgeNote.filePath?.endsWith('独立外部文件.md')&&knowledgeCurrentEntry()?.view);
 const fileId=await page.evaluate(()=>knowledgeActiveDocument().id);assert.equal(await page.evaluate(()=>state.activeTaskId),'b');assert.match(await markdown(),/原始内容/);
 await append('\n外部文件修改');assert.equal((await page.evaluate(id=>saveKnowledgeTask(id),fileId)).success,true);assert.match(await fs.readFile(file,'utf8'),/外部文件修改/);
 const documentsBefore=await page.evaluate(()=>state.knowledgeDocuments.length);await openBinding();assert.equal(await page.evaluate(()=>state.knowledgeDocuments.length),documentsBefore);
 await page.evaluate(async()=>{captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});await flushPendingKnowledgeRecoveries({strict:true});save();await flushSave();});
 assert.equal((await readTaskData(profile)).knowledgeDocuments.find(n=>n.id===noteId).notes.includes('跨任务共享修改'),true);
 await page.reload();await page.waitForFunction(()=>state.tasks?.length>0);await choose('b');await wb.showNoteDirectory(page);await page.locator(`[data-kn-document="${noteId}"]`).click();await page.waitForFunction(()=>knowledgeCurrentEntry()?.getMarkdown().includes('跨任务共享修改'));assert.equal(await page.evaluate(()=>state.tasks.length),count);
 await page.evaluate(async()=>{const result=await recovery26Transaction(()=>recovery26DeleteRecords(['b']));if(!result.ok)throw Error(result.message);});
 assert.equal(await page.evaluate(id=>knowledgeFindDocument(id)?.notes.includes('跨任务共享修改'),noteId),true);
 assert.equal(await page.evaluate(()=>Boolean(knowledgeFindDocument('b')?.notes)),true);
 await page.evaluate(async()=>{const entry=state.recentlyDeleted.find(e=>e.kind==='task'&&e.objectId==='b');await recovery26RestoreMany([entry.id],{restoreMoved:true});});
 assert.equal(await page.evaluate(()=>knowledgeAllDocuments().filter(note=>note.id==='b').length),1);
 await choose('b');await wb.showNoteDirectory(page);await page.locator(`[data-kn-document="${noteId}"]`).click();
 if(screenshots)for(const theme of ['light','dark']){await page.evaluate(theme=>{state.theme=theme;render();},theme);await page.screenshot({path:path.join(screenshots,`notes-links-${theme}.png`)});}
};
