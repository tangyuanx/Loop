const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {readKnowledgeDocument}=require('../app/main/knowledge-file.cjs');
const {openWorkbenchNote}=require('./workbench-helpers.cjs');

const mod=process.platform==='darwin'?'Meta':'Control';
const sections=Array.from({length:35},(_,i)=>[
  `## Section ${i}`,'','```js',
  ...Array.from({length:8},(_,j)=>`const value${j} = ${i};`),'```','',
  `> [!note] Callout ${i}`,'> first','> second','',
  '$$\\frac{1}{1+x^2}$$','',
  '![local](image.png "[loop-image width=48 align=left]")','',
].join('\n')).join('\n');
const table='| Name | Value |\n| --- | --- |\n'+Array.from({length:65},(_,i)=>
  `| Row ${i} | ${i%2?'**bold**<br>second':'plain text'} |`).join('\n');
const paragraphs=Array.from({length:150},(_,i)=>`Following paragraph ${i}\n\n`).join('');

async function main(){
  const review=path.resolve('.local-review');await fs.mkdir(review,{recursive:true});
  const evidence=await fs.mkdtemp(path.join(review,'scroll-stability-120-'));
  const file=path.join(evidence,'Scroll.md');
  await fs.copyFile(path.resolve('app/resources/icon.png'),path.join(evidence,'image.png'));
  const initialSource=sections+'\n'+table+'\n\n'+paragraphs;
  await fs.writeFile(file,initialSource);
  const disk=await readKnowledgeDocument(file);
  const run=await launchRepository({activeTaskId:'scroll',taskPane:'notes',tasks:[task('scroll',{
    notes:initialSource,knowledgeNote:{...disk,title:'Scroll',documentState:'SAVED',dirty:false},
  })]},'scroll-stability',process.env.LOOP_APP_EXECUTABLE);
  const {page,errors}=run,results=[];
  const editor=page.locator('.knowledge-pane .kn-tiptap-content');
  const bodyRows=editor.locator('table tbody tr:has(> td)');
  const settle=()=>page.waitForTimeout(350);
  const source=()=>page.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
  const snapshot=cell=>cell.evaluate(cell=>{
    const editor=cell.closest('.kn-tiptap-content'),b=editor.closest('.knowledge-body'),r=cell.getBoundingClientRect();
    const table=editor.querySelector('table');
    return {top:r.top,left:r.left,width:r.width,height:r.height,scroll:b.scrollTop,documentHeight:b.scrollHeight,
      tableTop:table?.getBoundingClientRect().top,rows:table&&[...table.rows].map(row=>row.getBoundingClientRect().height),
      layout:[...editor.children].map(el=>({
        text:el.textContent.slice(0,60),kind:el.className,height:el.getBoundingClientRect().height,
      }))};
  });
  async function observe(cell,label,action,{sameHeight=true}={}){
    const before=await snapshot(cell);
    await cell.evaluate(cell=>{
      const b=cell.closest('.knowledge-body');
      window.scrollFrames=[];
      const sample=()=>{
        const r=cell.getBoundingClientRect();
        scrollFrames.push({top:r.top,scroll:b.scrollTop,height:b.scrollHeight});
        window.scrollFrame=requestAnimationFrame(sample);
      };sample();
    });
    await action();await settle();
    const frames=await page.evaluate(()=>{cancelAnimationFrame(window.scrollFrame);return scrollFrames;});
    const after=await snapshot(cell);
    results.push({label,before,after,frames});
    await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({results,errors},null,2));
    assert.ok(Math.abs(after.top-before.top)<=1,`${label}: target moved ${before.top} → ${after.top}`);
    assert.ok(Math.abs(after.scroll-before.scroll)<=1,`${label}: scroll moved ${before.scroll} → ${after.scroll}`);
    assert.ok(frames.length>=2&&frames.every(f=>Math.abs(f.top-before.top)<=1),`${label}: target jumped during an animation frame`);
    if(sameHeight)assert.ok(Math.abs(after.documentHeight-before.documentHeight)<=1,`${label}: document height changed`);
  }
  async function reveal(target){
    await target.evaluate(element=>element.scrollIntoView({block:'center',inline:'nearest'}));
    await settle();
  }
  const caretIn=cell=>cell.evaluate(cell=>{
    const {view,state:{selection}}=knowledgeCurrentEntry().tiptap;
    const caret=view.domAtPos(selection.head).node;
    return selection.empty&&view.hasFocus()&&cell.contains(caret);
  });
  const clickCell=cell=>{
    const line=cell.locator('p').first();
    return line.click({position:{x:6,y:6}});
  };
  const finishCell=(row,col,label,cell)=>observe(cell,label,async()=>{
    // Tab and Shift+Tab leave the current rich cell without inserting a break.
    await page.keyboard.press(col===0?'Tab':'Shift+Tab');
    assert.equal(await caretIn(cell),false);
    assert.equal(await caretIn(bodyRows.nth(row).locator('td').nth(1-col)),true);
  });
  try{
    await openWorkbenchNote(page,'scroll');
    await editor.waitFor();
    await page.evaluate(()=>document.fonts.ready);
    const initial=await source();
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{state.theme=theme;render();},theme);
      await reveal(editor.getByRole('columnheader',{name:'Name',exact:true}));
      for(const [row,col] of [[5,0],[5,1],[30,0],[45,1]]){
        const cell=bodyRows.nth(row).locator('td').nth(col);
        await reveal(cell);
        const value=await source(),label=`${theme} row ${row} col ${col}`;
        const cellText=col===0?await cell.textContent():null;
        await observe(cell,label+' click',()=>clickCell(cell));
        assert.equal(await caretIn(cell),true);
        assert.equal(await source(),value,'click never rewrites Markdown');
        await observe(cell,label+' line end',()=>page.keyboard.press('End'));
        assert.equal(await caretIn(cell),true);
        assert.equal(await source(),value);
        await observe(cell,label+' input',()=>page.keyboard.type('X'));
        const edited=await source();
        assert.notEqual(edited,value);
        if(col===0)assert.equal(await cell.textContent(),cellText+'X');
        await observe(cell,label+' undo',()=>page.keyboard.press(mod+'+z'));
        assert.equal(await source(),value);
        await observe(cell,label+' redo',()=>page.keyboard.press(mod+'+Shift+z'));
        assert.equal(await source(),edited);
        await observe(cell,label+' save refresh',async()=>{
          assert.equal((await page.evaluate(()=>saveKnowledgeTask(knowledgeActiveDocument().id))).success,true);
        });
        await finishCell(row,col,label+' finish',cell);
        assert.equal(await source(),edited);
      }
    }
    const imeCell=bodyRows.nth(5).locator('td').first();
    await reveal(imeCell);await clickCell(imeCell);await page.keyboard.press('End');
    const cdp=await page.context().newCDPSession(page);
    await observe(imeCell,'Chinese IME composition',()=>cdp.send('Input.imeSetComposition',{text:'中文',selectionStart:2,selectionEnd:2}));
    await observe(imeCell,'Chinese IME commit',()=>cdp.send('Input.insertText',{text:'中文'}));
    assert.ok((await source()).includes('中文'));
    await finishCell(5,0,'Chinese IME finish',imeCell);
    assert.notEqual(await source(),initial);
    await page.evaluate(()=>saveKnowledgeTask(knowledgeActiveDocument().id));
    assert.equal(await fs.readFile(file,'utf8'),await source());
    await page.screenshot({path:path.join(evidence,'table.png')});

    // The same issue occurs outside tables, when the edited paragraph follows
    // offscreen code/callout/math/image widgets. Exercise both scroll directions.
    const noTable=sections+'\n'+paragraphs;
    await page.evaluate(markdown=>{
      const entry=knowledgeCurrentEntry();entry.setMode('source');
      entry.source.dispatch({changes:{from:0,to:entry.source.state.doc.length,insert:markdown},selection:{anchor:0}});
      entry.setMode('edit');
    },noTable);
    assert.equal(await source(),noTable);
    for(const number of [5,95,20]){
      const line=editor.locator(':scope > p').filter({hasText:new RegExp(`^Following paragraph ${number}X?$`)});
      await reveal(line);
      await observe(line,'paragraph '+number+' click',async()=>{
        const r=await line.boundingBox();await page.mouse.click(r.x+60,r.y+r.height/2);
      });
      await observe(line,'paragraph '+number+' input',async()=>{await page.keyboard.press('End');await page.keyboard.type('X');});
    }
    // Rich code stays rendered during click and double-click. Exercise the
    // native word selection and then insert at the collapsed code caret.
    const code=editor.locator('pre').filter({hasText:'const value0 = 20;'});
    await reveal(code);
    const beforeCodeClick=await source();
    await observe(code,'code click',async()=>{
      const r=await code.boundingBox();await page.mouse.click(r.x+40,r.y+25);
    });
    assert.equal(await source(),beforeCodeClick,'click keeps the rendered block and Markdown intact');
    await observe(code,'code double-click',()=>code.dblclick({position:{x:60,y:25}}));
    const selection=await code.evaluate(element=>{
      const {selection}=knowledgeCurrentEntry().tiptap.state;
      return {text:window.getSelection().toString(),inCode:selection.$head.parent.type.name==='codeBlock'&&element.contains(window.getSelection().anchorNode)};
    });
    assert.ok(selection.inCode&&selection.text.trim(),'double-click selects a word inside the rendered code');
    const codeElement=await code.elementHandle();
    await observe(code,'code caret after ArrowRight',async()=>{
      await page.keyboard.press('ArrowRight');
      // Chromium updates the native selection before ProseMirror processes it.
      // Synchronize both before reading the caret or sending the next key.
      await page.waitForFunction(element=>{
        const {view,state:{selection}}=knowledgeCurrentEntry().tiptap;
        const native=window.getSelection();
        return native.isCollapsed&&element.contains(native.anchorNode)&&view.hasFocus()&&
          selection.empty&&selection.$head.parent.type.name==='codeBlock'&&
          selection.head===view.posAtDOM(native.anchorNode,native.anchorOffset);
      },codeElement);
    });
    await codeElement.dispose();
    const point=await code.evaluate(()=>{
      const {selection}=knowledgeCurrentEntry().tiptap.state;
      return {empty:selection.empty,offset:selection.$head.parentOffset,text:selection.$head.parent.textContent,type:selection.$head.parent.type.name};
    });
    const codeStart=beforeCodeClick.indexOf('const value0 = 20;');
    const codeEnd=beforeCodeClick.indexOf('```',codeStart);
    const codeOffset=codeStart+point.offset;
    assert.ok(point.empty&&point.text.startsWith('const value0 = 20;')&&codeOffset>=codeStart&&codeOffset<codeEnd,`double-click places the caret inside the code: ${JSON.stringify(point)}`);
    await page.keyboard.type('X');
    assert.equal(await source(),beforeCodeClick.slice(0,codeOffset)+'X'+beforeCodeClick.slice(codeOffset));
    for(const mode of ['source','preview','edit']){
      await page.evaluate(mode=>knowledgeCurrentEntry().setMode(mode),mode);await settle();
      assert.equal(await page.locator('.kn-editor-host').getAttribute('data-mode'),mode);
    }
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'PASS',observations:results.length,evidence,checks:'long mixed notes, plain/rich cells, frame-by-frame position, undo/redo, save, paragraphs without tables, code click/explicit edit, mode switches, light/dark'}));
  }finally{await run.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
