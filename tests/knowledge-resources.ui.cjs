const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {closeNoteDirectory,selectNote,openLegacyTaskNotes}=require('./workbench-helpers.cjs');
const {readKnowledgeDocument}=require('../app/main/knowledge-file.cjs');
function smallPDF(){
 const stream='BT /F1 16 Tf 30 120 Td (Loop PDF Preview) Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 let body='%PDF-1.4\n',offsets=[0];objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(body));body+=(index+1)+' 0 obj\n'+object+'\nendobj\n';});const xref=Buffer.byteLength(body);body+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';return body;
}
(async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'loop-resources-'));
 const server=http.createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/html','X-Frame-Options':'DENY'});response.end('<!doctype html><title>网页资源验收</title><h1>独立网页</h1><script>window.testIsolation={bridge:typeof window.personalTaskTrack,node:typeof require,process:typeof process}</script>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+server.address().port+'/page';
 const source='# 来源笔记\n\n[网页]('+url+')\n\n[代码](<./代码 文件.c>)\n\n[笔记](./另一篇.md)\n\n[Office](./文档.docx)\n\n[PDF](./report.pdf)\n\n[缺失](./missing.c)\n';
 const filePath=path.join(directory,'source.md');await fs.writeFile(filePath,source);await fs.writeFile(path.join(directory,'代码 文件.c'),'int main(void) { return 0; }\n<script>neverExecute()</script>');await fs.writeFile(path.join(directory,'另一篇.md'),'# 另一篇\n\n独立 Markdown 正文');await fs.writeFile(path.join(directory,'文档.docx'),'synthetic test document');
 const metadata=await readKnowledgeDocument(filePath);const h=await launchRepository({activeTaskId:'source',tasks:[task('source',{title:'来源笔记',notes:source,knowledgeNote:{noteId:'note-source',title:'来源笔记',documentState:'SAVED',...metadata}})]},'resource-tabs');
 await fs.writeFile(path.join(directory,'report.pdf'),smallPDF());
 const {app,page:p}=h;
 const hidden=process.env.LOOP_UI_TEST_HIDDEN==='1';
 const selectSource = async () => {
  await selectNote(p, 'source');
  await closeNoteDirectory(p);
 };
 const assertExternal = async (value, dialog = false) => {
  const calls = await app.evaluate(()=>__external);
  if (!hidden) {
   assert.ok(calls.includes(value));
   return;
  }
  assert.deepEqual(calls, [], 'hidden Electron never calls the system shell');
  if (dialog) {
   const blocked = p.getByRole('dialog',{name:'无法打开链接'});
   await blocked.getByRole('alert').getByText('后台测试模式不打开系统应用。', { exact:true }).waitFor();
   await blocked.locator('footer [data-action="close-dialog"]').click();
  } else {
   await p.getByText('后台测试模式不打开系统应用。', { exact:true }).waitFor();
  }
 };
 try{
  await openLegacyTaskNotes(p);await p.waitForFunction(()=>knowledgeCurrentEntry()?.view);
  await p.evaluate(()=>{globalThis.__sourceEntry=knowledgeCurrentEntry();globalThis.__sourceView=knowledgeCurrentEntry().view;});
  await app.evaluate(({shell})=>{globalThis.__external=[];shell.openExternal=async url=>{__external.push(url);};shell.openPath=async file=>{__external.push(file);return '';};});
  await p.evaluate(url=>knowledgeOpenResource(url),url);await p.locator('[data-kn-resource][aria-selected="true"]').waitFor();
  await p.waitForFunction(()=>knowledgeActiveResource()?.status==='ready');
  const native=await app.evaluate(async({BrowserWindow})=>{const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')),view=win.contentView.children.find(v=>v.webContents&&/^http:/.test(v.webContents.getURL()));return {isolation:await view.webContents.executeJavaScript('window.testIsolation'),bounds:view.getBounds(),visible:view.getVisible(),preload:view.webContents.getLastWebPreferences().preload};});
  assert.deepEqual(native.isolation,{bridge:'undefined',node:'undefined',process:'undefined'});assert.ok(native.bounds.width>200&&native.bounds.height>200);assert.equal(native.visible,true);assert.ok(!native.preload);
  await selectSource();await p.locator('.knowledge-body .kn-tiptap-content').waitFor();assert.equal(await p.evaluate(()=>knowledgeCurrentEntry()===__sourceEntry&&knowledgeCurrentEntry().view===__sourceView),true);assert.equal(await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),source);
  // A note switch restores the saved selection after the viewport's own frames.
  // Wait before moving the caret programmatically, which emits no pointer event.
  await p.evaluate(async()=>{for(let frame=0;frame<4;frame++)await new Promise(resolve=>requestAnimationFrame(resolve));});
  const codeLink=await p.locator('.kn-tiptap-content a').filter({hasText:'代码'}).evaluate(link=>{
   const entry=knowledgeCurrentEntry(),position=entry.tiptap.view.posAtDOM(link.firstChild,1);
   entry.setSelection({start:position});entry.view.focus();
   return decodeURIComponent(link.getAttribute('href'));
  });
  assert.equal(codeLink,'./代码 文件.c');
  await p.keyboard.press('Control+Enter');await p.locator('.kn-resource-code').waitFor();assert.ok((await p.locator('.kn-resource-code').innerText()).includes('<script>neverExecute()</script>'));assert.equal(await p.locator('.kn-resource-code [contenteditable]').count(),0);
  console.log('rich-text Ctrl+Enter opens the literal code resource in a read-only tab');
  await selectSource();await p.evaluate(url=>knowledgeOpenResource(url),url);assert.equal(await p.locator('[data-kn-resource]').count(),2,'reopening website reuses the resource tab');
  await p.evaluate(()=>shellMountSurface('<div class="surface-popover" role="menu">测试菜单</div>',document.querySelector('.kn-resource > header'),180));
  await p.waitForFunction(()=>Boolean(document.querySelector('#overlay > *')));await p.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).contentView.children.find(v=>v.webContents&&/^http:/.test(v.webContents.getURL())).getVisible()),false);
  await p.evaluate(()=>shellCloseOverlay({restoreFocus:false}));await selectSource();
  await p.locator('.kn-tiptap-content').getByRole('link',{name:'网页',exact:true}).click({button:'right'});await p.locator('[data-resource-open-external]').click();await assertExternal(url,true);
  await p.evaluate(()=>knowledgeOpenResource('./report.pdf'));await p.waitForFunction(()=>knowledgeActiveResource()?.kind==='pdf'&&knowledgeActiveResource()?.status==='ready');
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).contentView.children.some(v=>v.webContents&&v.webContents.getURL().endsWith('/report.pdf'))),true);
  await selectSource();
  const unavailable='http://127.0.0.1:1/unavailable';
  await p.evaluate(url=>knowledgeOpenResource(url),unavailable);
  const failedPreview=p.locator('.kn-resource').filter({hasText:unavailable});
  await failedPreview.getByRole('status').filter({hasText:'无法在 Loop 中预览'}).waitFor();
  await failedPreview.getByRole('button',{name:'使用系统浏览器打开'}).click();
  await assertExternal(unavailable);
  await selectSource();
  await p.locator('.kn-tiptap-content').getByRole('link',{name:'笔记',exact:true}).click({button:'right'});
  await p.locator('[data-resource-open-internal]').click();
  await p.waitForFunction(()=>knowledgeActiveDocument()?.knowledgeNote?.filePath?.endsWith('另一篇.md')&&knowledgeCurrentEntry()?.view);assert.ok(await p.evaluate(()=>knowledgeCurrentEntry().getMarkdown().includes('独立 Markdown 正文')));
  await selectSource();await p.evaluate(()=>knowledgeOpenResource('./文档.docx'));await p.locator('.kn-resource [data-resource-external]').click();await assertExternal(path.join(directory,'文档.docx'));
  const unlisted = path.join(directory, '未授权.md');
  await fs.writeFile(unlisted, '不可读取的测试夹具');
  await selectSource();const rejected=await p.evaluate(href=>personalTaskTrack.knowledgeResources.open({href,noteId:'source'}),unlisted);assert.equal(rejected.success,false);assert.match(rejected.message,/有效链接/);
  const missing=await p.evaluate(()=>personalTaskTrack.knowledgeResources.open({href:'./missing.c',noteId:'source'}));assert.equal(missing.success,false);assert.match(missing.message,/不存在/);
  await p.evaluate(()=>{applySetting('resource-open-mode','external');save();});await p.evaluate(url=>knowledgeOpenResource(url),url);await assertExternal(url,true);
  await p.evaluate(()=>flushSave());await p.reload();await p.waitForFunction(()=>state.knowledgeWorkspace.resourceOpenMode==='external');assert.equal(await p.evaluate(()=>state.knowledgeWorkspace.resourceOpenMode),'external');
  assert.deepEqual(h.errors,[]);console.log('memo stage 5: isolated native website, tab reuse/editor continuity, Ctrl+Enter code, Markdown, Office fallback, file authorization/errors and shared setting reload passed');
 }finally{await h.close();await new Promise(resolve=>server.close(resolve));await fs.rm(directory,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
