const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {readKnowledgeDocument}=require('../app/main/knowledge-file.cjs');
const wb=require('./workbench-helpers.cjs');
const mod=process.platform==='darwin'?'Meta':'Control';

async function main(){
 const evidence=path.resolve('.local-review/table-sizing-112');await fs.mkdir(evidence,{recursive:true});
 const files=await fs.mkdtemp(path.join(os.tmpdir(),'loop-sizing-files-')),file=path.join(files,'Sizing.md');
 await fs.copyFile(path.resolve('app/resources/icon.png'),path.join(files,'image.png'));
 const source=['# 表格尺寸验收','','| 项目 | 详细内容 | 图片 |','| --- | --- | --- |',
 '| 短 | 这是一段需要限制列宽后自动换行的长文本。'+'这是中文和English long text '.repeat(12)+' | ![图](image.png "[loop-image width=96 align=left]") |',
 '| 列表 | <ul><li>第一项</li><li>第二项</li></ul> | code |',
 '| 多行 | 第一行<br>第二行<br>第三行 | <pre><code>let a = 1;&#10;let b = 2;</code></pre> |',
 '', '| 第二张表 | 保持独立 |','| --- | --- |','| other | value |',''].join('\n');
 await fs.writeFile(file,source);
 const disk=await readKnowledgeDocument(file);
 let run=await launchRepository({activeTaskId:'sizing',taskPane:'notes',tasks:[task('sizing',{title:'表格尺寸',notes:source,knowledgeNote:{...disk,documentState:'SAVED',dirty:false}})]},'table-sizing');
 try{
  const {page,app}=run;
  await require('./workbench-helpers.cjs').openLegacyTaskNotes(page);await wb.minimizeTaskInfo(page);
  const t=require('./knowledge-table-driver.cjs')(page);
  const {cell,table,click,history,paint,markdown}=t;
  await table().waitFor();
  await page.waitForFunction(()=>document.querySelector('.kn-tiptap-content img[data-loop-src]')?.naturalWidth>0);
  const meta=()=>page.evaluate(()=>({rows:knowledgeCurrentEntry().options.tableRowHeights||[]}));
  const size=async row=>(await t.row(row).boundingBox()).height;
  const edge=page.locator('.kn-tiptap-row-resizer');
  const drag=async(dy,cancel)=>{
   await cell(2).evaluate(el=>el.scrollIntoView({block:'center'}));await paint();await click(cell(2));await paint();await edge.waitFor();
   const r=await edge.boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;
   await page.mouse.move(x,y);await page.mouse.down();
   try{
    await page.mouse.move(x,y+dy,{steps:8});
    if(cancel==='Escape')await page.keyboard.press('Escape');
    if(cancel==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    if(cancel==='pointercancel')await edge.dispatchEvent('pointercancel');
    if(cancel==='leave')await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointerleave')));
   }finally{await page.mouse.up();}
   await paint();
  };
  const natural=await size(2);
  await drag(88);
  assert.ok(await size(2)>=natural+80);const grown=await meta();assert.ok(grown.rows[0][2]>natural);
  assert.equal(await markdown(),source);assert.equal(await fs.readFile(file,'utf8'),source);
  await history();assert.deepEqual((await meta()).rows,[]);
  await history(true);assert.deepEqual((await meta()).rows,grown.rows);
  for(const cancel of ['Escape','blur','pointercancel','leave']){
   const before=await size(2);await drag(24,cancel);assert.equal(await size(2),before,cancel);assert.deepEqual(await meta(),grown);
  }
  await drag(-200);assert.ok(await size(2)>=natural-1,'row cannot clip the list');
  await t.command(cell(2),'自动行高');assert.ok(Math.abs(await size(2)-natural)<1);
  await click(cell(2));await paint();await edge.press('ArrowDown');assert.ok(await size(2)>natural);
  await edge.dblclick();await paint();assert.ok(Math.abs(await size(2)-natural)<1);
  const widths=()=>table().locator('th').evaluateAll(els=>els.map(el=>el.offsetWidth));
  await click(cell(1));
  for(const [col,width] of [[0,96],[1,240],[2,138]]){
   assert.ok(await page.evaluate(([c,w])=>knowledgeCurrentEntry().resizeTableColumn(c,w),[col,width]));
   assert.equal(await page.evaluate(([c,w])=>knowledgeCurrentEntry().resizeTableColumn(c,w),[col,width]),false);
  }
  await paint();assert.deepEqual(await widths(),[96,240,138]);
  assert.ok(await cell(1,1).evaluate(el=>el.scrollHeight<=el.offsetHeight));
  assert.ok(await cell(1,2).evaluate(el=>el.offsetWidth>=96));
  await drag(54);const rowsBefore=(await meta()).rows[0];
  await t.command(cell(2),'上方插入行');assert.deepEqual((await meta()).rows[0],[0,0,0,rowsBefore[2],0]);
  await history();assert.deepEqual((await meta()).rows[0],rowsBefore);
  await click(cell(2));await page.evaluate(()=>knowledgeCurrentEntry().table('row-move',2,3));
  assert.deepEqual((await meta()).rows[0],[0,0,0,rowsBefore[2]]);await history();
  await t.command(cell(1),'删除当前行');assert.deepEqual((await meta()).rows[0],[0,rowsBefore[2],0]);await history();
  await t.command(cell(1,1),'左侧插入列');assert.deepEqual((await meta()).rows[0],rowsBefore);await history();
  await t.range(cell(2,0),cell(3,1));await t.command(cell(2),'合并单元格');
  assert.equal(await table().locator('td[rowspan="2"]').count(),1);
  assert.ok((await markdown()).includes('第一项'));assert.deepEqual((await meta()).rows[0],rowsBefore);
  await t.command(cell(2),'拆分单元格');assert.deepEqual((await meta()).rows[0],rowsBefore);
  await history();await history();
  await click(cell(1,0,1));assert.ok(await page.evaluate(()=>{const e=knowledgeCurrentEntry();return e.setRowHeight(e.activeTableRow(),123);}));
  const retained=await meta();assert.deepEqual(retained.rows,[rowsBefore,[0,123]]);
  await t.command(cell(2),'删除表格');assert.deepEqual((await meta()).rows,[[0,123]]);
  await history();assert.deepEqual(await meta(),retained);
  await wb.mode(page,'preview');await paint();
  assert.equal((await page.locator('.kn-reading table').nth(1).locator('td').first().boundingBox()).height,123);
  await wb.mode(page,'edit');
  for(const theme of ['light','dark'])for(const width of [1024,1280]){
   await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(width,810),width);
   await page.evaluate(theme=>{state.theme=theme;render();},theme);await paint();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.screenshot({path:path.join(evidence,theme+'-'+width+'.png')});
  }
  await page.evaluate(async()=>{const e=knowledgeCurrentEntry();e.finishTableCell();await saveKnowledgeTask(knowledgeActiveDocument().id);captureMountedMilkdownDrafts();save();await flushSave();});
  const expected=await markdown(),saved=JSON.parse(await fs.readFile(path.join(run.profile,'task-data.json'),'utf8'));
  assert.deepEqual(saved.tasks[0].knowledgeNote.tableRowHeights,retained.rows);assert.equal(await fs.readFile(file,'utf8'),expected);
  // Recreate through desktop normalization with the saved session, then inspect.
  const errors=run.errors.slice();await run.close();run=await launchRepository(saved,'table-sizing-reopen');
  await require('./workbench-helpers.cjs').openLegacyTaskNotes(run.page);await run.page.locator('.kn-tiptap-content table').first().waitFor();
  assert.deepEqual(await run.page.evaluate(()=>knowledgeCurrentEntry().options.tableRowHeights),retained.rows);
  assert.equal(await run.page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),expected);
  assert.deepEqual(errors.concat(run.errors),[]);
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({status:'PASS',file,metadata:retained,checks:'real pointer row drag, cancellation, min content height, menus, double click, stable fitting, undo/redo, structural edits, spans, two tables, reading, themes, sizes, disk and reopen'},null,2));
  console.log(JSON.stringify({status:'PASS',evidence}));
 }finally{await run.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
