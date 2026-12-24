const assert=require('node:assert/strict');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {openLegacyTaskNotes}=require('./workbench-helpers.cjs');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
 const h=await launchRepository({activeTaskId:'memo',tasks:[task('memo',{title:'编辑行为',notes:'# 编辑行为\n\n[正文链接](https://example.com/body)\n\n| 项目 | 内容 |\n| --- | --- |\n| 编辑 | [表格链接](https://example.com/table) 后面的普通文字 |',nodes:[{id:'node',title:'节点标题',status:'todo',children:[],note:'原始记录'}]})]},'memo-editor');
 const {app,page:p}=h;
 const hidden=process.env.LOOP_UI_TEST_HIDDEN==='1';
 let clipboard;
 try{
  if(hidden) {
   // Keep the production renderer and IPC conversion path. Only the OS
   // clipboard is replaced for local hidden runs.
   await app.evaluate(({clipboard,nativeImage})=>{
    let image=nativeImage.createEmpty();
    clipboard.readImage=()=>image;
    clipboard.writeImage=value=>{image=value;};
   });
  } else clipboard=await app.evaluate(({clipboard})=>({text:clipboard.readText(),html:clipboard.readHTML(),image:clipboard.readImage().toDataURL()}));
  await openLegacyTaskNotes(p);await p.waitForFunction(()=>knowledgeCurrentEntry()?.view);
  await p.evaluate(()=>{globalThis.__opened=[];knowledgeCurrentEntry().options.onExternalLink=url=>__opened.push(url);});
  const editor=p.locator('.kn-tiptap-content'), table=editor.locator('table'), cell=table.locator('tbody td').nth(1);
  const disk=async()=>JSON.parse(await fs.readFile(path.join(h.profile,'task-data.json'),'utf8')).tasks.find(task=>task.id==='memo').notes;
  let input;
  await cell.click({position:{x:170,y:13}});
  assert.equal(await p.evaluate(()=>__opened.length),0);
  const placeLink=link=>link.evaluate(el=>{
   const entry=knowledgeCurrentEntry();
   entry.setSelection({start:entry.tiptap.view.posAtDOM(el.firstChild,1)});
   entry.view.focus();
  });
  await placeLink(cell.getByRole('link',{name:'表格链接'}));
  await p.keyboard.press('Control+Enter');
  assert.deepEqual(await p.evaluate(()=>__opened),['https://example.com/table']);
  assert.equal(await table.locator('tr').count(),2);await p.evaluate(()=>__opened=[]);

  await p.evaluate(()=>flushSave());
  const savedBefore=await disk();
  await app.evaluate((_electron,prefix)=>{
   const fs=process.mainModule.require('node:fs/promises'),open=fs.open;
   globalThis.failMemoWrite=true;
   fs.open=async(file,...args)=>{
    if(globalThis.failMemoWrite&&String(file).startsWith(prefix))throw Object.assign(new Error('simulated disk full'),{code:'ENOSPC'});
    return open(file,...args);
   };
  },path.join(h.profile,'task-data.json.tmp-'));
  await p.keyboard.press('ControlOrMeta+a');await p.keyboard.insertText('首行');
  await p.keyboard.press('Shift+Enter');
  await p.keyboard.insertText('second');
  assert.deepEqual(await cell.locator('p').evaluate(el=>[...el.childNodes].map(node=>node.nodeName==='BR'?'<br>':node.textContent)),['首行','<br>','second']);
  assert.equal(await p.evaluate(()=>__opened.length),0);
  assert.equal(await table.locator('tr').count(),2);
  const currentCell=()=>p.evaluate(()=>{
   const sel=window.getSelection();
   return sel.anchorNode?.parentElement?.closest('td,th')?.cellIndex;
  });
  await p.keyboard.press('Shift+Tab');assert.equal(await currentCell(),0);
  await p.keyboard.press('Tab');assert.equal(await currentCell(),1);
  await editor.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});
  assert.equal(await currentCell(),1);
  await p.keyboard.press('Enter');
  await p.locator('.kn-tiptap-host').getByRole('status').filter({hasText:'保存失败'}).waitFor();
  assert.equal(await disk(),savedBefore,'a failed save must leave the original disk bytes intact');
  assert.equal(await editor.evaluate(el=>el===document.activeElement),true);
  assert.equal(await currentCell(),1);
  assert.equal(await cell.locator('p').innerText(),'首行\nsecond');
  await app.evaluate(()=>{globalThis.failMemoWrite=false;});
  await p.keyboard.press('Enter');
  await p.waitForFunction(()=>document.activeElement.matches('.kn-tiptap-content .tableWrapper'));
  assert.equal(await table.locator('tr').count(),2);
  assert.match(await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),/首行(?:<br(?: \/)?>| {2}\n)second/);
  assert.match(await disk(),/首行(?:<br(?: \/)?>| {2}\n)second/);

  const bodyLink=editor.getByRole('link',{name:'正文链接'});
  await bodyLink.click({modifiers:['ControlOrMeta']});
  assert.deepEqual(await p.evaluate(()=>__opened),['https://example.com/body']);
  await placeLink(bodyLink);await p.keyboard.press('Control+Enter');
  assert.equal(await p.evaluate(()=>__opened.length),2);
  await editor.getByRole('heading',{name:'编辑行为'}).click();await p.keyboard.press('Control+Enter');
  assert.equal(await p.evaluate(()=>__opened.length),2);
  const before=await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
  await p.keyboard.press('ControlOrMeta+b');assert.equal(await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),before);
  await p.evaluate(()=>{
   const c=document.createElement('canvas');c.width=8;c.height=6;c.getContext('2d').fillRect(0,0,8,6);
   state.attachments.images.fixture=c.toDataURL();
   knowledgeCurrentEntry().tiptap.commands.insertContentAt(knowledgeCurrentEntry().tiptap.state.doc.content.size,
    {type:'paragraph',content:[{type:'image',attrs:{src:'task-image:fixture',alt:'复制测试'}}]});
  });
  const image=editor.locator('img[alt="复制测试"]');await image.waitFor();await image.evaluate(el=>el.decode());await image.click();
  const imageSource=await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
  await p.keyboard.press('ControlOrMeta+c');
  await p.waitForFunction(async()=>{const data=await personalTaskTrack.clipboard.readImageDataUrl();if(!data)return false;const img=new Image();img.src=data;await img.decode();return img.naturalWidth===8&&img.naturalHeight===6;});
  assert.deepEqual(await app.evaluate(({clipboard})=>clipboard.readImage().getSize()),{width:8,height:6});
  await image.click({button:'right'});await p.locator('[data-copy-image]').click();
  assert.equal(await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),imageSource);
  const svgCopy=await p.evaluate(async()=>{
    const image=new Image();image.src='data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="7"><rect width="10" height="7" fill="#888"/></svg>');await image.decode();return knowledgeCurrentEntry().copyImage(image);
  });assert.equal(svgCopy,true,await p.evaluate(()=>knowledgeCurrentEntry().status.textContent));assert.deepEqual(await app.evaluate(({clipboard})=>clipboard.readImage().getSize()),{width:10,height:7});
  const imageServer=http.createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'image/svg+xml'});response.end('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="9"><rect width="12" height="9" fill="#777"/></svg>');});
  await new Promise(resolve=>imageServer.listen(0,'127.0.0.1',resolve));
  try{
   const copied=await p.evaluate(async url=>{const image=new Image();image.src=url;await image.decode();return knowledgeCurrentEntry().copyImage(image);},'http://127.0.0.1:'+imageServer.address().port+'/image.svg');
   assert.equal(copied,true,await p.evaluate(()=>workspaceFeedback?.message));
   assert.deepEqual(await app.evaluate(({clipboard})=>clipboard.readImage().getSize()),{width:12,height:9});
  }
  finally{imageServer.closeAllConnections();await new Promise(resolve=>imageServer.close(resolve));}
  await p.locator('[data-pane="flow"]').click();await p.locator('.node-title[data-node-id="node"]').dblclick();
  input=p.locator('[data-shell-node-rename]');await input.fill('新节点标题');
  const nodeCount=await p.evaluate(()=>shellNodeList(shellActiveTask()).length);
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});assert.equal(await input.count(),1);
  await input.press('Shift+Enter');assert.equal(await input.inputValue(),'新节点标题\n');
  await input.press('Enter');await p.waitForFunction(()=>!shellNodeRenameDraft);
  const title=p.locator('.node-title[data-node-id="node"]');
  assert.equal(await title.innerText(),'新节点标题');
  assert.equal(await title.evaluate(el=>el===document.activeElement),true);
  assert.equal(await p.evaluate(()=>shellNodeList(shellActiveTask()).length),nodeCount);
  await p.locator('.flow-row[data-node-id="node"] .node-conclusion-text').dblclick();input=p.locator('[data-shell-node-conclusion]');await input.fill('结论');await input.press('Shift+Enter');await input.pressSequentially('second');await input.press('Enter');await p.waitForFunction(()=>!shellConclusionDraft);
  await p.evaluate(()=>flushSave());await p.reload();await p.locator('.node-title[data-node-id="node"]').waitFor();
  assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'node').title),'新节点标题');
  assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'node').conclusion),'结论\nsecond');
  assert.deepEqual(h.errors,[]);console.log('memo stage 2: table/flow Enter, Shift+Enter, composition guards, failed-save edit retention, image system clipboard, link hit/open and removed format shortcut passed');
 }finally{
  if(clipboard) await app.evaluate(({clipboard,nativeImage},old)=>{clipboard.write({text:old.text,html:old.html,...(old.image?{image:nativeImage.createFromDataURL(old.image)}:{})});},clipboard);await h.close();
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
