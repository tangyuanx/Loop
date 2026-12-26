const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {readKnowledgeDocument}=require('../app/main/knowledge-file.cjs');
const wb=require('./workbench-helpers.cjs'),mod=process.platform==='darwin'?'Meta':'Control',redoKey=process.platform==='darwin'?'Meta+Shift+z':'Control+y';
async function main(){
 const review=path.resolve('.local-review');
 await fs.mkdir(review,{recursive:true});
 const evidence=await fs.mkdtemp(path.join(review,'clipboard-caret-'));
 const file=path.join(evidence,'Clipboard.md');await fs.writeFile(file,'start\n\nend');
 const disk=await readKnowledgeDocument(file);
 let run=await launchRepository({activeTaskId:'qa',taskPane:'notes',tasks:[task('qa',{notes:disk.content,knowledgeNote:{...disk,title:'Clipboard',documentState:'SAVED',dirty:false}})]},'clipboard-caret',process.env.LOOP_APP_EXECUTABLE);
 const hidden=process.env.LOOP_UI_TEST_HIDDEN==='1';
 const cases=[],originalClipboard=hidden?null:await run.app.evaluate(({clipboard})=>({text:clipboard.readText(),html:clipboard.readHTML()}));
 const restoreClipboard=()=>originalClipboard&&run.app.evaluate(({clipboard},original)=>clipboard.write(original),originalClipboard);
 try{
  let {page}=run;await wb.openWorkbenchNote(page,'qa');
  const editor=page.locator('.knowledge-pane .kn-tiptap-content');
  await editor.waitFor();
  const source=()=>page.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
  const paste=async ({html,text},target=editor)=>{
   if(!hidden){
    await run.app.evaluate(({clipboard},sample)=>clipboard.write(sample),{html,text});
    await page.keyboard.press(mod+'+v');
    return;
   }
   await target.evaluate((element,sample)=>{
    const data=new DataTransfer();
    data.setData('text/html',sample.html);
    data.setData('text/plain',sample.text);
    element.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
   },{html,text});
  };
  const reset=async text=>{
   await page.evaluate(text=>{
    const entry=knowledgeCurrentEntry();
    entry.setMode('source');
    entry.source.dispatch({changes:{from:0,to:entry.source.state.doc.length,insert:text},selection:{anchor:0}});
    entry.setMode('edit');
    entry.tiptap.commands.setTextSelection(1);
    entry.focusEditingSurface();
   },text);
   assert.equal(await source(),text);
  };
  const table='<table><tr><th>A</th><th>B</th></tr><tr><td>one</td><td>two</td></tr></table>';
  const selections=[
   {name:'mixed article',tables:1,html:'<h2>Before</h2>'+table+'<p>After</p>',text:'Before\nA\tB\none\ttwo\nAfter'},
   {name:'two tables',tables:2,html:table+'<p>Between</p>'+table,text:'A\tB\none\ttwo\nBetween\nA\tB\none\ttwo'},
   {name:'tabular surrounding text',tables:1,html:'<p>Before</p>'+table+'<p>After</p>',text:'Before\tintro\nA\tB\none\ttwo\nAfter\tending'},
   {name:'table caption',tables:1,html:table.replace('<table>','<table><caption>Caption</caption>'),text:'Caption\nA\tB\none\ttwo'},
   {name:'nested table',tables:1,html:'<table><tr><td>Outer'+table+'</td></tr></table>',text:'Outer\nA\tB\none\ttwo'},
  ];
  for(const sample of selections){
   await reset('start\n\nend');
   await page.evaluate(()=>{
    const {tiptap}=knowledgeCurrentEntry(),{doc}=tiptap.state;
    tiptap.commands.setTextSelection(doc.content.size-doc.lastChild.nodeSize+1);
   });
   await paste(sample);
   await editor.locator('table').first().waitFor();
   assert.equal(await editor.locator('table').count(),sample.tables,sample.name);
   const pasted=await source();
   for(const text of ['start','A','B','one','two','end'])assert.ok(pasted.includes(text),sample.name+' '+text);
   if(sample.name==='tabular surrounding text')assert.doesNotMatch(pasted,/intro|ending/);
   await page.keyboard.press(mod+'+z');assert.equal(await source(),'start\n\nend');
   await page.keyboard.press(redoKey);assert.equal(await source(),pasted);
   cases.push(sample.name);
  }
  await reset('');
  await paste({text:'A\tB\none\ttwo',html:'<html><head><style>td{color:red}</style></head><body><div>'+table+'</div></body></html>'});
  await editor.locator('table').waitFor();assert.match(await source(),/\| A \| B \|/);assert.match(await source(),/one/);cases.push('whole HTML table retains table conversion');
  await reset('');
  await editor.evaluate((element,html)=>{
   const data=new DataTransfer();data.setData('text/html',html);
   element.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  },'<p>Before</p>'+table+'<p>After</p><script>evil()</script>');
  const htmlOnly=await source();assert.ok(htmlOnly.startsWith('Before\n')&&htmlOnly.includes('| one | two |')&&htmlOnly.endsWith('After'),htmlOnly);assert.ok(!htmlOnly.includes('evil'));cases.push('HTML-only mixed content retains all visible text');
  await require('./knowledge-selection-stability.cjs')({page,reset,source,cases,mod,redoKey});
  const code='plain before\n\n```js\nconst value = 42;\nconst other = 9;\n```\n\nplain after [legal]';
  for(const theme of ['light','dark'])for(const scale of [1,1.3]){
   await reset(code);await page.evaluate(({theme,scale})=>{state.theme=theme;render();knowledgeCurrentEntry().root.style.setProperty('--font-scale',String(scale));},{theme,scale});
   await page.waitForTimeout(100);
   for(const lineIndex of [0,1]){
    const point=await editor.locator('pre > code').evaluate((code,lineIndex)=>{
     const walker=document.createTreeWalker(code,NodeFilter.SHOW_TEXT);let node,remaining=lineIndex?code.textContent.indexOf('\n')+7:7;
     const offset=remaining;
     while((node=walker.nextNode())){if(remaining<=node.length)break;remaining-=node.length;}
     const range=document.createRange();range.setStart(node,remaining);range.setEnd(node,remaining+1);const rect=range.getBoundingClientRect();return {x:rect.left+1,y:rect.top+rect.height/2,height:rect.height,top:rect.top,offset};
    },lineIndex);
    await page.mouse.click(point.x,point.y);
    const caret=await editor.locator('pre > code').evaluate(code=>{
     const domSelection=window.getSelection(),{selection}=knowledgeCurrentEntry().tiptap.state;
     if(!domSelection.isCollapsed||!code.contains(domSelection.anchorNode)||!selection.empty||selection.$head.parent.type.name!=='codeBlock')return null;
     const rect=domSelection.getRangeAt(0).getBoundingClientRect();
     return {height:rect.height,top:rect.top,offset:selection.$head.parentOffset};
    });
    assert.ok(caret&&caret.offset>=point.offset&&caret.offset<=point.offset+1,JSON.stringify({theme,scale,lineIndex,caret,point}));
    assert.ok(Math.abs(caret.height-point.height)<=1,JSON.stringify({theme,scale,lineIndex,caret,point}));
    assert.ok(Math.abs(caret.top-point.top)<=1);
    assert.equal(await source(),code);
    if(lineIndex===1)await page.screenshot({path:path.join(evidence,'caret-'+theme+'-'+scale+'.png')});
   }
   // Moving out of code must leave an ordinary, visible paragraph selection.
   await page.evaluate(()=>{
    const entry=knowledgeCurrentEntry(),{doc}=entry.tiptap.state;
    doc.forEach((node,pos)=>{
     if(node.type.name==='paragraph'&&node.textContent.startsWith('plain after'))entry.tiptap.commands.setTextSelection({from:pos+1,to:pos+6});
    });
    entry.focusEditingSurface();
   });
   assert.equal(await editor.evaluate(element=>{
    const selection=window.getSelection();
    return !selection.isCollapsed&&selection.toString()==='plain'&&element.contains(selection.anchorNode)&&
     !element.querySelector('pre').contains(selection.anchorNode)&&!element.classList.contains('ProseMirror-hideselection');
   }),true);
   assert.equal(await editor.locator('.ProseMirror-gapcursor:visible').count(),0);
   await page.waitForTimeout(250);
   const stable=await editor.evaluate(async element=>{
    const entry=knowledgeCurrentEntry(),before=entry.tiptap.state.selection.toJSON();
    let mutations=0;const observer=new MutationObserver(items=>mutations+=items.length);
    observer.observe(element,{subtree:true,childList:true,attributes:true,characterData:true});
    await new Promise(resolve=>setTimeout(resolve,1200));observer.disconnect();
    return {mutations,before,after:entry.tiptap.state.selection.toJSON(),source:entry.getMarkdown()};
   });
   assert.equal(stable.mutations,0);assert.deepEqual(stable.after,stable.before);assert.equal(stable.source,code);
   await page.keyboard.press('Backspace');assert.ok((await source()).endsWith(' after [legal]'));await page.keyboard.press(mod+'+z');assert.equal(await source(),code);
   await page.screenshot({path:path.join(evidence,theme+'-'+scale+'.png')});cases.push(theme+' '+scale+' code rows, stable selection, legitimate bracket and undo');
  }
  await page.locator('[data-resource-action="note-menu"]').first().click();
  await page.locator('.resource-menu [data-resource-action="source"]').click();
  await page.waitForFunction(() => knowledgeCurrentEntry()?.mode === 'source');
  await page.locator('.kn-tiptap-source .cm-content').click();await page.keyboard.press(mod+'+a');await page.keyboard.insertText('```text\nkeep code\n```');
  await page.keyboard.press('ArrowUp');await page.keyboard.press('Home');await paste({text:'A\tB\none\ttwo',html:table},page.locator('.kn-tiptap-source .cm-content'));assert.ok((await source()).includes('A\tB'));cases.push('source mode preserves plain text');
  const expected=await source();assert.equal((await page.evaluate(()=>saveKnowledgeTask('qa'))).success,true);assert.equal(await fs.readFile(file,'utf8'),expected);
  await page.evaluate(async()=>{save();await flushSave();});const saved=JSON.parse(await fs.readFile(path.join(run.profile,'task-data.json'),'utf8'));const errors=run.errors.slice();
  await restoreClipboard();await run.close();run=await launchRepository(saved,'clipboard-caret-reopen',process.env.LOOP_APP_EXECUTABLE);page=run.page;await wb.openWorkbenchNote(page,'qa');await page.waitForFunction(()=>knowledgeCurrentEntry()?.tiptap.view.dom.isConnected);assert.equal(await source(),expected);assert.deepEqual(errors.concat(run.errors),[]);
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({passed:true,cases,htmlOnly,expected,errors},null,2));console.log(JSON.stringify({passed:true,evidence,cases:cases.length}));
 }finally{await Promise.resolve(restoreClipboard()).catch(()=>{});await run.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
