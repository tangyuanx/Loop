const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {launchRepository,resizeRepositoryWindow,task}=require('./electron-ui-helpers.cjs');
const {openWorkbenchNote}=require('./workbench-helpers.cjs');
const {readKnowledgeDocument}=require('../app/main/knowledge-file.cjs');

const mod=process.platform==='darwin'?'Meta':'Control';
const redo=process.platform==='darwin'?'Meta+Shift+z':'Control+y';
const notes=Array.from({length:24},(_,i)=>[
  `## 表格 ${i}`,'',`| 表头 ${i} | ${i===0?'说明<br>第二行<br>第三行':'说明'} |`,'| --- | --- |',
  ...Array.from({length:12+i%4*8},(_,r)=>`| 项目 ${i}-${r} | ${r%3?'普通文字':'**粗体**<br>第二行'} |`),
  '',`表格 ${i} 后的正文。`,'',
].join('\n')).join('\n');

async function main(){
  const base=path.resolve('.local-review');await fs.mkdir(base,{recursive:true});
  const evidence=await fs.mkdtemp(path.join(base,'table-headers-'));
  const file=path.join(evidence,'Tables.md');await fs.writeFile(file,notes);
  const disk=await readKnowledgeDocument(file);
  const run=await launchRepository({activeTaskId:'headers',taskPane:'notes',tasks:[task('headers',{
    notes,knowledgeNote:{...disk,title:'多表格稳定性',documentState:'SAVED',dirty:false,tableRowHeights:[[180,0]]},
  })]},'table-headers',process.env.LOOP_APP_EXECUTABLE);
  const {page,app,errors}=run,results=[];
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
  const table=(index,mode='edit')=>page.locator(`${mode==='edit'?'.kn-tiptap-content':'.kn-reading'} table`)
    .filter({has:page.locator('th').filter({hasText:new RegExp(`^表头 ${index}$`)})});
  const bodyCell=(index,row)=>table(index).locator('tr:has(> td)').nth(row).locator('td').first();
  const header=(index,mode)=>table(index,mode).locator(mode==='preview'?'thead':'tr').first();
  const resizer=page.getByRole('separator',{name:'调整行高',exact:true});
  const menu=page.getByRole('menu',{name:'表格操作',exact:true});
  const source=()=>page.evaluate(()=>knowledgeCurrentEntry().getEditorText());
  async function liveHeaderPosition(index,mode,scroll){
    // Switching modes or refreshing reading content can replace a table
    // between a locator match and its evaluation. Resolve it in the live pane.
    const result=await page.waitForFunction(({index,mode,scroll})=>{
      const entry=knowledgeCurrentEntry();
      const body=entry?.root.closest('.knowledge-body');
      if(entry?.mode!==mode||!body?.isConnected)return false;
      const surface=entry.root.querySelector(mode==='preview'?'.kn-reading':'.kn-tiptap-content');
      if(!surface)return false;
      const table=[...surface.querySelectorAll('table')].find(table=>table.rows[0]?.cells[0]?.textContent===`表头 ${index}`);
      if(!table)return false;
      const header=mode==='preview'?table.tHead:table.rows[0];
      if(!header)return false;
      const viewport=body.getBoundingClientRect().top;
      const bounds=table.getBoundingClientRect();
      if(scroll==='middle')body.scrollTop+=bounds.top-viewport+bounds.height/2;
      if(scroll==='start')body.scrollTop+=bounds.top-viewport-8;
      const top=header.getBoundingClientRect().top;
      return {header:top,viewport,top:top-table.getBoundingClientRect().top,
        offset:parseFloat(header.style.translate.split(' ')[1])||0,pinned:header.hasAttribute('data-table-pinned')};
    },{index,mode,scroll});
    try{return await result.jsonValue();}finally{await result.dispose();}
  }
  async function reveal(index){
    const cell=bodyCell(index,8);
    await cell.scrollIntoViewIfNeeded();
    await cell.evaluate(cell=>{
      const b=cell.closest('.knowledge-body'),r=cell.getBoundingClientRect(),v=b.getBoundingClientRect();
      b.scrollTop+=r.top-v.top-b.clientHeight/2;
    });await settle();
  }
  async function observe(index,label,action){
    await table(index).evaluate(t=>{
      const b=t.closest('.knowledge-body');
      if(!b?.isConnected||b!==knowledgeCurrentEntry().root.closest('.knowledge-body'))throw Error('Table headers must follow the live scroll container');
      window.headerFrames=[];
      const sample=()=>{
        const cell=t.rows[9]?.cells[0],h=t.rows[0];
        headerFrames.push({scroll:b.scrollTop,height:b.scrollHeight,cell:cell?.getBoundingClientRect().top,
          table:t.getBoundingClientRect().top,header:h?.getBoundingClientRect().top,
          live:t.isConnected&&h?.hasAttribute('data-table-pinned')});
        window.headerFrame=requestAnimationFrame(sample);
      };sample();
    });
    await action();await settle();
    const frames=await page.evaluate(()=>{cancelAnimationFrame(headerFrame);return headerFrames;});
    const before=frames[0],after=frames.at(-1);
    results.push({label,before,after,frames});
    await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({results,errors},null,2));
    assert.ok(frames.length>2,label+' sampled painted frames');
    assert.ok(frames.every(frame=>frame.live),label+' kept the live header pinned');
    for(const key of ['scroll','height','cell','table','header']){
      assert.ok(frames.every(frame=>Number.isFinite(frame[key])&&Math.abs(frame[key]-before[key])<=1),
        `${label}: ${key} moved ${before[key]} → ${after[key]}`);
    }
  }
  try{
    await openWorkbenchNote(page,'headers');await table(0).waitFor();
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    const fitHeader=async mode=>{
      const measure=await header(0,mode).evaluate(row=>{
        const cell=row.querySelectorAll('th')[1],r=cell.getBoundingClientRect();
        const range=document.createRange();range.selectNodeContents(cell);
        const text=range.getBoundingClientRect();
        return {inlineHeight:row.style.height,height:r.height,lines:cell.querySelectorAll('br').length,
          fits:text.top>=r.top&&text.bottom<=r.bottom&&cell.clientHeight>=cell.scrollHeight-1};
      });
      assert.equal(measure.inlineHeight,'');
      assert.equal(measure.lines,2);
      assert.ok(measure.height<180&&measure.fits,mode+' header fits three lines at its natural height');
    };
    await fitHeader('edit');
    await header(0,'edit').locator('th').first().click({button:'right'});
    await menu.waitFor();
    assert.equal(await menu.getByRole('menuitem',{name:'自动行高',exact:true}).count(),0);
    assert.equal(await resizer.count(),0);
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'detached'});
    await page.evaluate(()=>knowledgeCurrentEntry().setMode('preview'));
    await fitHeader('preview');
    await page.evaluate(()=>knowledgeCurrentEntry().setMode('edit'));
    for(const [theme,size,index] of [['light',[1280,850],17],['dark',[1024,768],20]]){
      await resizeRepositoryWindow(app,page,...size);
      await page.evaluate(theme=>{state.theme=theme;render();},theme);
      // Visit every table before editing so the checks cover their settled
      // heights as well as the live header and row around the caret.
      for(let warm=0;warm<24;warm++)await reveal(warm);
      await reveal(index);
      const cell=bodyCell(index,8);
      const caretIn=target=>target.evaluate(cell=>{
        const selection=getSelection();return selection.isCollapsed&&cell.contains(selection.anchorNode)&&
          document.activeElement===cell.closest('.kn-tiptap-content');
      });
      const initial=await source();
      await observe(index,theme+' cell click',async()=>{
        await cell.locator('p').click();
        assert.ok(await caretIn(cell));
        await resizer.waitFor();
        const grip=await resizer.boundingBox(),row=await cell.boundingBox();
        assert.ok(Math.abs(grip.y+grip.height/2-row.y-row.height)<=1,'the body-row resize handle follows the edited row');
      });
      await observe(index,theme+' input',async()=>{
        await page.keyboard.press(process.platform==='darwin'?'Meta+ArrowRight':'End');
        assert.ok(await caretIn(cell));
        await page.keyboard.insertText('X');
        await page.waitForFunction(initial=>knowledgeCurrentEntry()?.getEditorText()!==initial,initial);
      });
      const edited=await source();
      assert.notEqual(edited,initial);
      await observe(index,theme+' save refresh',()=>page.evaluate(()=>saveKnowledgeTask(knowledgeActiveDocument().id)));
      assert.equal(await fs.readFile(file,'utf8'),await source());
      await observe(index,theme+' undo',()=>page.keyboard.press(mod+'+z'));assert.equal(await source(),initial);
      await observe(index,theme+' redo',()=>page.keyboard.press(redo));
      assert.equal(await source(),edited);
      await observe(index,theme+' finish',async()=>{
        await page.keyboard.press('Tab');
        assert.ok(await caretIn(table(index).locator('tr:has(> td)').nth(8).locator('td').nth(1)));
        assert.equal(await source(),edited);
      });
      for(let i=0;i<3;i++)await observe(index,`${theme} repeated refresh ${i}`,()=>page.evaluate(()=>knowledgeCurrentEntry().refresh()));
      await page.screenshot({path:path.join(evidence,theme+'.png')});
      // A pinned header returns to its first row when scrolling back up, and
      // remains pinned in preview mode despite the hidden editor viewport.
      for(const mode of ['preview','edit']){
        await page.evaluate(mode=>knowledgeCurrentEntry().setMode(mode),mode);await settle();
        if(mode==='edit')await reveal(index);
        await liveHeaderPosition(index,mode,'middle');await settle();
        const position=await liveHeaderPosition(index,mode);
        assert.ok(position.pinned&&Math.abs(position.header-position.viewport)<=2,mode+' header pinned: '+JSON.stringify(position));
        await liveHeaderPosition(index,mode,'start');await settle();
        const reset=await liveHeaderPosition(index,mode);
        assert.ok(!reset.pinned&&Math.abs(reset.offset)<=1&&Math.abs(reset.top)<=1,mode+' header returned to first row');
      }
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',observations:results.length,evidence,checks:'24 tables, offscreen measured heights, editing, actual file save, undo/redo, repeated refresh, edit/preview headers, light/dark and two window sizes'}));
  }finally{await run.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
