/* #106 and #111: table selections and menus are UI-only in the real editor. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {readKnowledgeDocument}=require('../app/main/knowledge-file.cjs');

async function main(){
  const review=process.argv.includes('--review'),root=path.resolve(__dirname,'..');
  const evidence=await fs.mkdtemp(path.join(root,'.local-review/table-highlight-'));
  const text='# 表格行列反馈\n\n点击行或列按钮查看作用范围。移开鼠标仍保留，点击表格外恢复。\n\n'+
    '| 项目 | 状态 | 负责人 |\n| --- | --- | --- |\n| 方案 | [已确认](https://example.com) | 小林 |\n| 设计 | 进行中 | 小陈 |\n| 验证 | 待执行 | ![样图](./fixture.png) |\n\n'+
    '第二张表格\n\n| 阶段 | 内容 | 结果 |\n| --- | --- | --- |\n'+
    Array.from({length:18},(_,i)=>`| 阶段${i+1} | 工作${i+1} | 记录${i+1} |`).join('\n')+'\n\n表格外正文';
  const file=path.join(evidence,'表格行列反馈.md');await fs.writeFile(file,text);
  await fs.writeFile(path.join(evidence,'fixture.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC1sAAAAASUVORK5CYII=','base64'));
  const disk=await readKnowledgeDocument(file);
  const run=await launchRepository({activeTaskId:'highlight',taskPane:'notes',tasks:[task('highlight',{
    title:'表格行列反馈',notes:text,knowledgeNote:{...disk,title:'表格行列反馈',documentState:'SAVED',dirty:false}
  })]},'table-highlight');
  const {app,page,profile,errors}=run;
  const runtime=await app.evaluate(({app})=>({appPath:app.getAppPath(),userData:app.getPath('userData'),pid:process.pid,version:app.getVersion()}));
  assert.equal(runtime.appPath,root);assert.equal(runtime.userData,profile);
  const report={runtime,evidence,file,checks:[],errors};
  const check=label=>{report.checks.push(label);console.log('PASS '+label);};
  const t=require('./knowledge-table-driver.cjs')(page);
  const {cell,range,menu,table,history}=t;
  const wb=require('./workbench-helpers.cjs');
  const ranges=()=>t.selected.evaluateAll(cells=>cells.map(c=>[c.parentElement.rowIndex,c.cellIndex]));
  const outside=()=>t.body.locator(':scope > p').last().click();
  try{
    await wb.openLegacyTaskNotes(page);await table().waitFor();
    const before=await fs.stat(file);
    const snapshot=()=>page.evaluate(()=>({source:knowledgeCurrentEntry().getMarkdown(),metadata:knowledgeActiveDocument().knowledgeNote}));
    const clean=await snapshot();
    await range(cell(1),cell(1,2));
    assert.deepEqual(await ranges(),[[1,0],[1,1],[1,2]]);
    await t.openMenu(cell(1,2));assert.deepEqual(await ranges(),[[1,0],[1,1],[1,2]]);
    await page.keyboard.press('Escape');await t.openMenu(cell(2,1));await page.keyboard.press('Escape');
    await range(cell(0),cell(3));assert.deepEqual(await ranges(),[[0,0],[1,0],[2,0],[3,0]]);
    await t.openMenu(cell(2));await page.keyboard.press('Escape');
    await outside();assert.deepEqual(await ranges(),[]);
    assert.equal(await cell(1,1).locator('a').getAttribute('href'),'https://example.com');
    await cell(3,2).locator('img[data-loop-src]').click({button:'right'});
    await page.getByRole('menu',{name:'图片操作'}).waitFor();
    assert.ok(!await menu.isVisible());await page.keyboard.press('Escape');
    assert.deepEqual(await snapshot(),clean);assert.equal((await fs.stat(file)).mtimeMs,before.mtimeMs);
    check('row, column, right-click targets and image menu leave the file and editor unchanged');
    await t.click(cell(2,1));await page.keyboard.press('Shift+F10');await menu.waitFor();
    await page.keyboard.press('Escape');
    for(const key of ['Enter','Space']){
      const toolbar=page.locator('.kn-tiptap-table-toolbar');
      await toolbar.getByText('居中',{exact:true}).press(key);
      assert.equal(await cell(2,1).evaluate(c=>getComputedStyle(c).textAlign),'center');
      await history();assert.equal(await t.markdown(),text);
    }
    check('keyboard access through Shift+F10, Enter and Space');
    for(const theme of ['light','dark'])for(const width of [1280,1024])for(const scale of [1,1.25]){
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(width,820),width);
      await page.evaluate(({theme,scale})=>{state.theme=theme;render();document.documentElement.style.setProperty('--font-scale',scale);},{theme,scale});
      await range(cell(1),cell(2,1),true);
      assert.equal(await t.selected.count(),4);
      const css=await t.selected.first().evaluate(el=>{
        const ctx=document.createElement('canvas').getContext('2d');
        return [getComputedStyle(el).color,getComputedStyle(el,'::after').backgroundColor].map(color=>{
          ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);
          return Array.from(ctx.getImageData(0,0,1,1).data);
        });
      });
      assert.ok(css[1][3]>0&&css[1][3]<100);
      for(const [r,g,b] of css)assert.ok(!(g>r+6&&g>b+6));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.screenshot({path:path.join(evidence,theme+'-'+width+'-'+scale+'.png')});
    }
    check('light and dark selection with normal and large text at both widths');
    await t.click(cell(1,0,1));await page.evaluate(()=>knowledgeCurrentEntry().resizeTableColumn(2,980));
    await range(cell(10,0,1),cell(11,1,1));
    await table(1).evaluate(el=>el.parentElement.scrollLeft=80);
    await cell(13,1,1).scrollIntoViewIfNeeded();
    assert.deepEqual(await ranges(),[[10,0],[10,1],[11,0],[11,1]]);
    await history();assert.equal(await t.markdown(),text);
    check('multi-table selection remains attached during horizontal and vertical scrolling');
    for(const operation of ['下方插入行','删除当前行','右侧插入列','删除当前列']){
      await t.command(cell(2),operation);assert.notEqual(await t.markdown(),text);
      await history();assert.equal(await t.markdown(),text);await outside();assert.deepEqual(await ranges(),[]);
    }
    await t.click(cell(1));
    await page.evaluate(()=>knowledgeCurrentEntry().table('row-move',1,2));
    assert.match(await cell(2).innerText(),/方案/);await history();
    await t.resize(cell(0),22);await history();
    assert.equal(await t.markdown(),text);await t.save();assert.equal(await fs.readFile(file,'utf8'),text);
    await page.reload();await page.locator('.navigation').waitFor();await wb.openLegacyTaskNotes(page);
    await table().waitFor();assert.deepEqual(await ranges(),[]);assert.equal(await t.markdown(),text);
    check('insert, delete, reorder, drag, undo and reload clear obsolete ranges');
    assert.deepEqual(errors,[]);report.passed=true;
  }catch(error){report.error=error.stack;await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});throw error;}
  finally{await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(report,null,2));console.log('Table highlight evidence: '+evidence);await run.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
