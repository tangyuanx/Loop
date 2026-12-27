const wb=require('./workbench-helpers.cjs');
/* Real Electron/production IPC. Only file picker results and explicit failure
   injections are substituted. Every run owns a new profile and external files. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('../tools/guarded-electron.cjs');
const { writeTaskData } = require('../app/main/storage.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const { readyNoteDocument } = require('../app/main/knowledge-export.cjs');
const source = path.resolve(__dirname, '..');
const simple = '```mermaid\nflowchart LR\n A[输入] --> B[结果]\n```\n';
const longCode = Array.from({length:115}, (_, i) => `console.log("多页代码 ${i+1}");`).join('\n');
const rich = '# 技术内容保真\n\n原公式：$x^2+y^2=z^2$\n\n' + simple +
  '\n## 扩展公式\n\n$$\\frac{1}{2}+\\sqrt{x_1^2+y_{n+1}^2}=\\sum_{i=1}^{n}i$$\n\n$$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$$\n\n' +
  '```mermaid\nflowchart TD\n A[中文长标签：检查输入内容] --> B[生成正确结果]\n```\n\n' +
  '![本地附件](attachments/sample.svg)\n\n> [!NOTE]- 折叠内容也应完整导出\n>\n> 不可遗漏的提示内容\n\n![[note:note-b]]\n\n- [x] 已核对\n- [ ] 待验收\n\n' +
  '| 项目 | 状态 |\n| --- | --- |\n| 图表与公式 | 等待验收 |\n\n## 多页代码\n\n```js\n' + longCode + '\n```\n\n文档结束标记。\n';
const lineBreaks = ['测试知识笔记：检查逐行文字与图片','测试第一行','测试第二行','测','测试第三行',
  '![终端截图](attachments/terminal.svg)','现在在哪里？','测试第四行','测试第五行','',
  '同行图片 ![行内图标](attachments/inline.svg) 后面文字','','硬换行  ','下一行','','反斜线换行\\','下一段',
  '','- 列表首行','  列表续行','','> 引用首行','> 引用续行','',
  '| 项目 | 内容 |','| --- | --- |','| 表格 | 原样保留 |','','```text','原样代码','下一行代码','```','',
  '![[note:note-g]]','表格与代码之后','结束行',
  ...Array.from({length:8},(_,i)=>`尾部第${i+1}行`),''].join('\r\n');
let app, page, run, out, files, profile;
const results = [], errors = [];
const traceExports = process.env.LOOP_KNOWLEDGE_EXPORT_TRACE === '1';
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 15000) { const t=Date.now(); while(Date.now()-t<timeout) { if(await fn())return; await pause(80); } throw Error('Condition timed out'); }
async function json(name, value) { await fs.writeFile(path.join(out,name+'.json'),JSON.stringify(value,null,2)); }
async function shot(name) { await page.screenshot({path:path.join(out,name+'.png')}); }
async function test(id, fn) {
  if(process.env.LOOP_KNOWLEDGE_QA_ONLY && !process.env.LOOP_KNOWLEDGE_QA_ONLY.split(',').includes(id))return;
  try { const detail = await fn(); results.push({id,status:'PASS',detail}); }
  catch(error) {results.push({id,status:'FAIL',error:error.stack});await shot(id+'-failure').catch(()=>{});}
  await json('results',{run,source,profile,files,results,errors});console.log(JSON.stringify(results.at(-1)));
}
async function choose(id) {
  await page.keyboard.press('Escape');
  if (await page.getByRole('region', { name: '知识笔记工作台', exact: true }).isVisible()) {
    await page.locator('.navigation').getByRole('button', { name: '任务', exact: true }).click();
  }
  await page.locator(`[data-task-row="${id}"] .task-select`).click();
  // The legacy binding/export suite exercises older persisted task notebooks.
  await page.evaluate(() => action({ action: "switch-task-pane", pane: "notes" }));
  await page.waitForFunction(id=>knowledgeCurrentEntry(id)?.view && document.querySelector('.knowledge-pane')?.dataset.taskId===id,id);
  await wb.minimizeTaskInfo(page);
}
async function mode(value) { await wb.mode(page,value);await page.waitForFunction(value=>knowledgeCurrentEntry()?.mode===value,value); }
async function nativeSave(file) {
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async options=>{
    globalThis.traceKnowledgeExport?.('save-dialog', { defaultPath:options.defaultPath, selectedPath:file });
    return file?{canceled:false,filePath:file}:{canceled:true};
  };},file);
}
async function traceExportHandlers() {
  app.on('console', message=>{
    if (message.text().startsWith('KNOWLEDGE_EXPORT_TRACE ')) console.log(message.text());
  });
  await app.evaluate(({app,ipcMain})=>{
    globalThis.traceKnowledgeExport = (phase, detail) => console.log('KNOWLEDGE_EXPORT_TRACE '+JSON.stringify({phase,time:Date.now(),...detail}));
    const channel = 'task:export-document';
    const original = ipcMain._invokeHandlers.get(channel);
    if (!original) throw new Error('Missing production export handler');
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel,async (event,payload)=>{
      const args = {format:payload.format,title:payload.taskTitle,htmlLength:payload.html?.length};
      traceKnowledgeExport('ipc-request', args);
      try {
        const receipt = await original(event,payload);
        traceKnowledgeExport('ipc-reply',{...args,receipt});
        return receipt;
      } catch (error) {
        traceKnowledgeExport('ipc-error',{...args,error:error.message});
        throw error;
      }
    });
    app.on('browser-window-created',(_event,window)=>{
      const {webContents:contents,id}=window;
      traceKnowledgeExport('window-created',{id,visible:window.isVisible()});
      contents.on('did-finish-load',()=>traceKnowledgeExport('document-loaded',{id}));
      for(const method of ['executeJavaScript','printToPDF']) {
        const original=contents[method].bind(contents);
        contents[method]=async (...args)=>{
          traceKnowledgeExport(method+'-begin',{id});
          try {
            const result=await original(...args);
            traceKnowledgeExport(method+'-end',{id,bytes:Buffer.isBuffer(result)?result.length:undefined});
            return result;
          } catch(error) {
            traceKnowledgeExport(method+'-error',{id,error:error.message});
            throw error;
          }
        };
      }
    });
  });
}
async function openExport(format='html') {
  await page.keyboard.press('Escape');await page.locator('[data-action="knowledge-file-menu"]').click();
  await page.locator('[role="menu"] [data-action="export-knowledge-note"]').click();
  await page.locator('#knowledge-export-format').selectOption(format);
  await page.waitForFunction(()=>!document.querySelector('#knowledge-export-status')?.textContent.includes('正在'));
}
async function download(name, format, {open=true}={}) {
  const file=path.join(files,name+'.'+format);await nativeSave(file);if(open)await openExport(format);
  const started=Date.now();
  if(traceExports) console.log('KNOWLEDGE_EXPORT_TRACE '+JSON.stringify({phase:'click',file,format,time:started}));
  await page.locator('#knowledge-export-download').click();
  const bytes=async()=>{try{return(await fs.stat(file)).size}catch{return 0}};
  const snapshot=async phase=>console.log('KNOWLEDGE_EXPORT_TRACE '+JSON.stringify({phase,file,format,
    elapsed:Date.now()-started,bytes:await bytes(),files:await fs.readdir(files),renderer:await page.evaluate(()=>({
      disabled:document.querySelector('#knowledge-export-download')?.disabled,
      error:document.querySelector('#knowledge-export-error:not([hidden])')?.textContent,
      status:document.querySelector('#knowledge-export-status')?.textContent,
    })).catch(error=>({error:error.message})),
  }));
  try { await until(bytes); } catch(error) {
    if(traceExports) {
      await snapshot('file-deadline');
      await until(bytes,45000).catch(()=>{});
      await snapshot('after-original-deadline');
    }
    throw error;
  }
  if(traceExports) await snapshot('file-written');
  await page.locator('#knowledge-export-download').waitFor({state:'detached'});return file;
}
async function exportedWindow(file, fn) {
  await app.evaluate(async({BrowserWindow},file)=>{
    // Windows does not reliably produce compositor frames for a hidden native
    // window. Show the isolated offline artifact there so screenshots verify
    // the actual output instead of waiting forever on an occluded surface.
    global.__exportInspect=new BrowserWindow({show:process.platform==='win32'&&process.env.LOOP_UI_TEST_HIDDEN!=='1',width:1000,height:1000,webPreferences:{sandbox:true,backgroundThrottling:false}});
    await global.__exportInspect.loadFile(file);
  },file);
  await until(()=>app.windows().some(p=>p.url().endsWith(path.basename(file))));
  const tab=app.windows().find(p=>p.url().endsWith(path.basename(file)));
  try{return await fn(tab)}finally{await app.evaluate(()=>global.__exportInspect.destroy())}
}
(async()=>{
  run = process.env.LOOP_KNOWLEDGE_QA_DIR ? path.resolve(process.env.LOOP_KNOWLEDGE_QA_DIR) : await fs.mkdtemp(path.join(os.tmpdir(),'loop-knowledge-desktop-'));
  out=path.join(run,'evidence');files=path.join(run,'files');profile=path.join(run,'user-data');
  await fs.mkdir(out,{recursive:true});await fs.mkdir(path.join(files,'attachments'),{recursive:true});
  await fs.access(path.join(profile,'task-data.json')).then(()=>{throw Error('Refusing to overwrite existing test data')},()=>{});
  await fs.writeFile(path.join(files,'attachments/sample.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="180" height="80" viewBox="0 0 180 80"><rect width="180" height="80" rx="8" fill="#d5e8dd"/><text x="20" y="48" font-size="20">本地图片</text></svg>');
  await fs.writeFile(path.join(files,'attachments/terminal.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="273" height="146"><rect width="273" height="146" rx="4" fill="black"/><text x="12" y="80" fill="white" font-family="monospace" font-size="20">vim session1.txt</text></svg>');
  await fs.writeFile(path.join(files,'attachments/inline.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><circle cx="9" cy="9" r="7" fill="#387356"/></svg>');
  const bound=path.join(files,'bound.md');await fs.writeFile(bound,rich);const disk=await readKnowledgeDocument(bound);
  const linesFile=path.join(files,'line-breaks.md');await fs.writeFile(linesFile,lineBreaks);const linesDisk=await readKnowledgeDocument(linesFile);
  const tableSource=['# 表格回归','','| 项目 | 内容 |','| --- | --- |','| 甲 | 一 |','| 乙 | 二 |','','表格后正文。',''].join('\n');
  const tableFile=path.join(files,'table.md');await fs.writeFile(tableFile,tableSource);const tableDisk=await readKnowledgeDocument(tableFile);
  const stamp=new Date().toISOString();
  const task=(id,title,notes,note={})=>({id,title,notes,nodes:[],createdAt:stamp,updatedAt:stamp,knowledgeNote:{noteId:'note-'+id,title,documentState:'DRAFT',...note}});
  await writeTaskData(profile,{version:2,knowledgeSchemaVersion:1,taskFilter:'all',activeTaskId:'a',tasks:[
    task('a','S1 公式、图表与多页导出',rich,{filePath:bound,documentState:'SAVED',dirty:false,...disk}),
    task('b','快照嵌入笔记','# 嵌入内容\n\n快照中的旧嵌入内容。\n'),
    task('c','异常图表与资源','# 异常内容\n\n```mermaid\nflowchart LR\n A[bad syntax\n```\n\n![缺失附件](attachments/missing.png)\n\n![网络图片](https://example.invalid/remote.png)\n'),
    task('d','超宽图表','# 超宽图表\n\n```mermaid\nflowchart LR\n'+Array.from({length:18},(_,i)=>` N${i}[中文节点${i}] --> N${i+1}[中文节点${i+1}]`).join('\n')+'\n```\n'),
    task('e','简单图表','# 简单图表\n\n'+simple),
    task('f','编辑与阅读换行一致性',lineBreaks,{filePath:linesFile,documentState:'SAVED',dirty:false,...linesDisk}),
    task('g','换行嵌入目标','嵌入第一行\n嵌入第二行\n'),
    task('h','表格回归',tableSource,{filePath:tableFile,documentState:'SAVED',dirty:false,...tableDisk}),
  ]});
  const env={...process.env,LOOP_USER_DATA_DIR:profile};delete env.ELECTRON_RUN_AS_NODE;
  const hidden=env.LOOP_UI_TEST_HIDDEN==='1',executable=env.LOOP_APP_EXECUTABLE;
  assert.ok(!hidden||!executable,'Hidden UI testing uses the development entry');
  const args=executable?[]:[...(env.LOOP_NO_SANDBOX?['--no-sandbox']:[]),source,...(hidden?['--loop-ui-test-hidden']:[])];
  app=await _electron.launch({executablePath:executable||require('electron'),args,cwd:source,env});
  try{
    await until(()=>{page=app.windows().find(p=>p.url().endsWith('/app/renderer/index.html'));return page});
    page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));await page.waitForSelector('.navigation');
    const runtime=await app.evaluate(({app,BrowserWindow})=>({version:app.getVersion(),userData:app.getPath('userData'),appPath:app.getAppPath(),versions:process.versions,
      hidden:BrowserWindow.getAllWindows().every(win=>!win.isVisible()&&!win.isFocused())}));
    assert.equal(runtime.userData,profile);
    if(hidden){assert.equal(runtime.appPath,source);assert.equal(runtime.hidden,true);}
    await json('runtime',runtime);
    if(traceExports) await traceExportHandlers();
    await test('E11-line-breaks-images-and-source-fidelity',async()=>{
      await choose('f');const observations=[];
      async function layout(scope) {
        return page.locator(scope).evaluate(root=>{
          function text(value) {
            const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node;
            while(node=walker.nextNode()) {const at=node.textContent.indexOf(value);if(at<0)continue;
              const range=document.createRange();range.setStart(node,at);range.setEnd(node,at+value.length);const r=range.getBoundingClientRect();
              return {left:r.left,top:r.top,bottom:r.bottom};}
            throw Error('Missing rendered text: '+value);
          }
          const image=root.querySelector('img[alt="终端截图"]'),r=image.getBoundingClientRect();
          const inlineImage=root.querySelector('img[alt="行内图标"]').getBoundingClientRect();
          return {lines:['测试第一行','测试第二行','测试第三行','现在在哪里？','测试第四行','测试第五行'].map(text),
            image:{left:r.left,top:r.top,bottom:r.bottom,width:r.width,height:r.height},
            inline:[text('同行图片'),text('后面文字')],
            inlineImage:{left:inlineImage.left,top:inlineImage.top,right:inlineImage.right,bottom:inlineImage.bottom,width:inlineImage.width},
            breaks:root.querySelectorAll('br').length};
        });
      }
      function separated(result) {
        for(let i=1;i<result.lines.length;i++)assert.ok(result.lines[i].top>result.lines[i-1].top+10,'separate source lines must remain separate visual lines');
        assert.ok(result.image.top>=result.lines[2].bottom-1,'image follows its preceding text');
        assert.ok(result.lines[3].top>=result.image.bottom-1,'text after an image begins on the next line');
        assert.ok(Math.abs(result.lines[0].left-result.image.left)<2,'standalone image aligns with text');
        assert.ok(Math.abs(result.inline[0].top-result.inline[1].top)<2,'same-source-line image and text remain inline');
        assert.ok(result.image.width>0&&result.image.height>0&&result.inlineImage.width>0,'both attachments have a visible size');
        assert.ok(result.inline[0].left<result.inlineImage.left&&result.inlineImage.right<=result.inline[1].left+1&&
          result.inlineImage.top<result.inline[0].bottom&&result.inlineImage.bottom>result.inline[0].top,'the inline attachment renders between both text fragments');
      }
      for(const theme of ['light','dark'])for(const size of [[1024,820],[1440,960]]){
        await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(...size),size);
        await page.evaluate(theme=>{state.theme=theme;render();},theme);
        for(const value of ['edit','preview']){
          await mode(value);const scope=value==='edit'?'.kn-tiptap-content':'.kn-reading';
          await page.locator(scope).waitFor();
          await page.waitForFunction(scope=>['终端截图','行内图标'].every(alt=>{
            const img=document.querySelector(`${scope} img[alt="${alt}"]`);
            return img?.complete&&img.naturalWidth>0;
          }),scope);
          const result=await layout(scope);await shot(`E11-${theme}-${size[0]}-${value}`);separated(result);
          assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),lineBreaks);
          observations.push({theme,width:size[0],mode:value,...result});
        }
      }
      const structures=await page.evaluate(()=>{
        const renderer=knowledgeRendererForTask(shellActiveTask()),root=document.querySelector('.kn-reading');
        const endings=['\n','\r\n','\r'].map(ending=>{const el=document.createElement('div');el.innerHTML=renderer.render(['首行','次行','末行'].join(ending));return el.querySelectorAll('br').length});
        return {endings,hardBreaks:[...root.querySelectorAll('p')].filter(p=>p.textContent.includes('硬换行')||p.textContent.includes('反斜线换行')).map(p=>p.querySelectorAll('br').length),
          list:root.querySelector('li')?.querySelectorAll('br').length,quote:root.querySelector('blockquote')?.querySelectorAll('br').length,
          cells:root.querySelectorAll('td').length,code:root.querySelector('pre code')?.textContent,
          embedded:root.querySelector('.kn-embed-body')?.querySelectorAll('br').length};
      });
      assert.deepEqual(structures.endings,[2,2,2]);assert.deepEqual(structures.hardBreaks,[1,1]);
      assert.equal(structures.list,1);assert.equal(structures.quote,1);assert.equal(structures.cells,2);
      assert.equal(structures.code,'原样代码\n下一行代码\n');assert.equal(structures.embedded,1);
      const outputs={};for(const format of ['md','html','pdf'])outputs[format]=await download('line-breaks',format);
      assert.equal(await fs.readFile(outputs.md,'utf8'),lineBreaks);
      await exportedWindow(outputs.html,async tab=>{
        await tab.waitForFunction(()=>[...document.images].every(img=>img.complete&&img.naturalWidth>0));
        const main=tab.locator('main');assert.ok(await main.locator('br').count()>10);
        const result=await main.evaluate(root=>{const image=root.querySelector('img[alt="终端截图"]'),texts=[];const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node;
          while(node=walker.nextNode())for(const label of ['测试第三行','现在在哪里？']){const at=node.textContent.indexOf(label);if(at<0)continue;const range=document.createRange();range.setStart(node,at);range.setEnd(node,at+label.length);texts.push({label,top:range.getBoundingClientRect().top,bottom:range.getBoundingClientRect().bottom});}
          const r=image.getBoundingClientRect();return {texts,top:r.top,bottom:r.bottom};});
        assert.ok(result.top>=result.texts.find(r=>r.label==='测试第三行').bottom-1);assert.ok(result.texts.find(r=>r.label==='现在在哪里？').top>=result.bottom-1);
        await tab.screenshot({path:path.join(out,'E11-export-html.png'),fullPage:true});
      });
      await mode('source');
      const sourceContent=page.locator('.kn-tiptap-source .cm-content');
      await sourceContent.press('ControlOrMeta+a');
      const selectedSource=await sourceContent.evaluate(content=>{
        const {doc,selection:{main}}=knowledgeCurrentEntry().source.state;
        return {focused:document.activeElement===content,from:main.from,to:main.to,text:doc.sliceString(main.from,main.to)};
      });
      const normalized=lineBreaks.replace(/\r\n/g,'\n');
      assert.deepEqual(selectedSource,{focused:true,from:0,to:normalized.length,text:normalized});
      assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),lineBreaks);
      assert.equal((await page.evaluate(()=>saveKnowledgeTask('f'))).success,true);assert.equal(await fs.readFile(linesFile,'utf8'),lineBreaks);
      return {observations,structures,outputs,sourceUnchanged:true};
    });
    await test('E03-layouts-and-modes',async()=>{
      await choose('e');const metrics=[];
      for(const theme of ['light','dark'])for(const [width,height] of [[1024,680],[1280,820],[1440,900]]){
        await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(...size),[width,height]);
        await page.evaluate(theme=>{state.theme=theme;render();},theme);
        for(const value of ['edit','source','preview'])await mode(value);
        await page.waitForSelector('.kn-reading .kn-mermaid svg',{state:'attached'});
        const geometry=await page.locator('.kn-reading .kn-mermaid svg').evaluate(svg=>{const r=svg.getBoundingClientRect();return {width:r.width,height:r.height,actualTheme:document.documentElement.dataset.theme,text:[...svg.querySelectorAll('text')].map(e=>e.textContent),fill:getComputedStyle(svg.querySelector('.node rect')).fill,stroke:getComputedStyle(svg.querySelector('.flowchart-link')).stroke,overflow:document.documentElement.scrollWidth>innerWidth}});
        assert.equal(geometry.actualTheme,theme);
        assert.ok(geometry.width>=240 && geometry.height>=40);assert.ok(geometry.text.some(t=>t.includes('输入')));assert.ok(geometry.text.some(t=>t.includes('结果')));assert.equal(geometry.overflow,false);assert.notEqual(geometry.stroke,'none');
        metrics.push({theme,width,height,...geometry});await shot(`E03-${theme}-${width}`);
      }
      await page.evaluate(()=>{state.theme='light';render();});return metrics;
    });
    await test('E01-E02-E04-E06-E07-E08-rich-exports',async()=>{
      await choose('a');await mode('preview');await page.waitForSelector('.kn-reading .kn-mermaid svg',{state:'attached'});await shot('rich-app');
      const before=await page.evaluate(()=>({note:structuredClone(shellActiveTask().knowledgeNote),markdown:knowledgeCurrentEntry().getMarkdown()}));
      const outputs={};for(const format of ['md','html','pdf'])outputs[format]=await download('rich-export',format);
      assert.equal(await fs.readFile(outputs.md,'utf8'),before.markdown);
      assert.deepEqual(await page.evaluate(()=>({note:structuredClone(shellActiveTask().knowledgeNote),markdown:knowledgeCurrentEntry().getMarkdown()})),before);
      const moved=path.join(run,'relocated');await fs.mkdir(moved);const html=path.join(moved,'offline.html');await fs.copyFile(outputs.html,html);
      const observation=await exportedWindow(html,async tab=>{
        const requests=[];tab.on('request',r=>requests.push(r.url()));await tab.context().setOffline(true);
        await tab.reload();await tab.evaluate(()=>document.fonts.ready);await tab.screenshot({path:path.join(out,'rich-offline-html.png'),fullPage:true});
        const data=await tab.evaluate(()=>({svg:document.querySelectorAll('.kn-mermaid svg').length,katex:document.querySelectorAll('.katex').length,
          diagramLabels:[...document.querySelectorAll('.kn-mermaid text')].map(e=>e.textContent),
          loadedFonts:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family),missingFonts:[...document.fonts].filter(f=>f.status==='error').map(f=>f.family),
          images:[...document.images].map(i=>({src:i.getAttribute('src').slice(0,40),complete:i.complete,naturalWidth:i.naturalWidth})),
          buttons:document.querySelectorAll('button,input').length,collapsed:document.querySelectorAll('.is-collapsed').length,
          embedded:document.querySelector('.kn-embed-body')?.textContent,ending:document.body.textContent.includes('文档结束标记'),
          mathHidden:(()=>{const e=document.querySelector('.katex-mathml');const s=getComputedStyle(e);return {position:s.position,clip:s.clip,width:s.width,height:s.height}})()}));
        await tab.context().setOffline(false);assert.equal(requests.filter(r=>/^https?:/.test(r)).length,0);
        assert.equal(data.svg,2);assert.equal(data.katex,3);assert.ok(data.loadedFonts.includes('KaTeX_Main'));assert.equal(data.missingFonts.length,0);
        assert.ok(data.diagramLabels.some(t=>t.includes('输入')));assert.ok(data.diagramLabels.some(t=>t.includes('结果')));assert.ok(data.diagramLabels.some(t=>t.includes('中文长标签')));
        assert.ok(data.images.every(i=>i.complete&&i.naturalWidth>0&&i.src.startsWith('data:')));assert.equal(data.images.length,1);
        assert.equal(data.buttons,0);assert.equal(data.collapsed,0);assert.match(data.embedded,/旧嵌入内容/);assert.equal(data.ending,true);return {...data,requests};
      });await json('rich-offline-observation',observation);return {outputs,observation};
    });
    const richContent = () => page.locator('.kn-tiptap-content');
    async function openCaretFixture() {
      await choose('f');
      await mode('edit');
      await richContent().waitFor();
      await page.waitForFunction(() => {
        const image = document.querySelector('.kn-tiptap-content img[alt="终端截图"]');
        return image?.complete && image.naturalWidth > 0;
      });
      // A mode change restores the previous viewport across two animation
      // frames. Let the final restore run before moving the test viewport.
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      });
    }
    // Markdown soft breaks can put multiple visual lines in one ProseMirror
    // paragraph. Use the rendered text range to hit the lower half of a line.
    const lineProbe = async (label, side, scroll) => richContent().evaluate(async (root, { label, side, scroll }) => {
      const view = knowledgeCurrentEntry().tiptap.view;
      const body = root.closest('.knowledge-body');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const offset = node.data.indexOf(label);
        if (offset < 0) continue;
        const paragraph = node.parentElement.closest('p');
        if (!paragraph) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + label.length);
        let rect = range.getBoundingClientRect();
        const viewport = body.getBoundingClientRect();
        const scrollTop = viewport.top + body.clientTop;
        const top = Math.max(0, scrollTop), bottom = Math.min(innerHeight, scrollTop + body.clientHeight);
        if (scroll && (rect.top < top + 24 || rect.bottom > bottom - 48)) {
          body.scrollTo({ top: body.scrollTop + (rect.top + rect.bottom - top - bottom) / 2, behavior: 'instant' });
        }
        // Let scroll-driven toolbar and editor layout updates finish before hit-testing.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        rect = range.getBoundingClientRect();
        const x = side === 'right' ? paragraph.getBoundingClientRect().right - 14 : rect.left + rect.width / 2;
        const y = rect.top + rect.height * 0.5;
        const hit = document.elementFromPoint(x, y);
        return {
          x, y, from: view.posAtDOM(node, offset), to: view.posAtDOM(node, offset + label.length),
          hitLine: rect.width > 0 && range.getClientRects().length === 1 &&
            rect.top >= top && rect.bottom <= bottom && paragraph.contains(hit) &&
            (side !== 'right' || x > rect.right),
          hit: hit?.tagName, line: [rect.top, rect.bottom], viewport: [top, bottom], scrollTop: body.scrollTop,
        };
      }
      throw Error('找不到渲染行「' + label + '」');
    }, { label, side, scroll });
    let lastClick = null;
    const clickLine = async (label, side = 'text', scroll = true) => {
      const box = await lineProbe(label, side, scroll);
      assert.ok(box.hitLine, `点击坐标必须落在「${label}」这一行的 DOM 上：${JSON.stringify(box)}`);
      if (lastClick && Date.now() - lastClick.time < 550 && Math.hypot(box.x - lastClick.x, box.y - lastClick.y) < 16) {
        await page.waitForTimeout(550);
      }
      lastClick = { x: box.x, y: box.y, time: Date.now() };
      await page.mouse.click(box.x, box.y);
      // ProseMirror may synchronize the browser selection after the mouse event.
      try {
        await page.waitForFunction(({ from, to }) => {
          const view = knowledgeCurrentEntry()?.tiptap.view;
          const selection = view?.state.selection;
          return document.activeElement === view?.dom && selection?.empty && selection.$head.parent.isTextblock &&
            selection.head >= from && selection.head <= to;
        }, box, { timeout: 4000 });
      } catch (err) {
        const diag = await page.evaluate(({ x, y }) => {
          const view = knowledgeCurrentEntry()?.tiptap.view;
          const sel = view?.state.selection;
          const hit = document.elementFromPoint(x, y);
          return {
            active: document.activeElement?.className || document.activeElement?.tagName,
            hit: hit ? `${hit.tagName}.${hit.className}` : null,
            head: sel?.head, anchor: sel?.anchor, empty: sel?.empty,
            parentText: sel?.$head?.parent?.textContent?.slice(0, 30),
          };
        }, box);
        throw new Error(`clickLine(${label}) timeout: box=${JSON.stringify(box)} diag=${JSON.stringify(diag)}`);
      }
      const actual = await richContent().evaluate(root => {
        const view = knowledgeCurrentEntry().tiptap.view;
        const { selection } = view.state;
        const caret = view.coordsAtPos(selection.head);
        return { pos: selection.head, collapsed: selection.empty && selection.$head.parent.isTextblock,
          focused: document.activeElement === root, top: caret.top, bottom: caret.bottom };
      });
      assert.ok(actual.focused && actual.collapsed, `点击「${label}」必须在正文建立编辑光标`);
      assert.ok(actual.pos >= box.from && actual.pos <= box.to,
        `「${label}」的光标位置 ${actual.pos} 必须在目标范围 ${box.from}–${box.to} 内`);
      assert.ok(actual.top <= box.y + 2 && actual.bottom >= box.y - 2,
        `「${label}」的光标绘制位置 ${actual.top}–${actual.bottom} 必须与点击位置 ${box.y} 同行`);
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), lineBreaks, '点击本身不得改写源文件');

      const marker = '〔定位〕';
      const offset = actual.pos - box.from;
      const expected = label.slice(0, offset) + marker + label.slice(offset);
      await page.keyboard.insertText(marker);
      try {
        await page.waitForFunction(({ from, to, expected }) => {
          const { doc } = knowledgeCurrentEntry().tiptap.state;
          return doc.textBetween(from, to) === expected;
        }, { from: box.from, to: box.to + marker.length, expected });
        assert.equal(await richContent().getByText(expected, { exact: false }).count(), 1, '输入必须在所点击的行渲染');
      } finally {
        await page.keyboard.press('ControlOrMeta+z');
      }
      await page.waitForFunction(markdown => knowledgeCurrentEntry().getMarkdown() === markdown, lineBreaks);
      return { label, side, expectedRange: [box.from, box.to], actual: actual.pos, caret: [actual.top, actual.bottom], y: box.y };
    };
    await test('E13-caret-lands-on-the-clicked-line-below-images-and-blocks', async () => {
      await openCaretFixture();
      const observations = [];
      for (const label of ['现在在哪里？', '测试第四行', '测试第五行', '下一行', '下一段', '列表续行', '引用续行', '表格与代码之后', '结束行']) {
        observations.push(await clickLine(label));
      }
      for (const label of ['测试第五行', '列表续行', '表格与代码之后']) observations.push(await clickLine(label, 'right'));
      assert.equal(observations.length, 12);
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), lineBreaks);
      return observations;
    });
    await test('E14-caret-follows-the-clicked-line-after-scrolling', async () => {
      await openCaretFixture();
      const body = page.locator('.knowledge-body');
      const scrollTop = await body.evaluate(el => {
        el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
        return el.scrollTop;
      });
      assert.ok(scrollTop > 0, '必须实际滚动正文');
      const candidates = ['表格与代码之后', '结束行', ...Array.from({ length: 8 }, (_, i) => `尾部第${i + 1}行`)];
      const visible = [];
      const code = await richContent().locator('pre').boundingBox();
      assert.ok(code, '代码块必须已渲染');
      for (const label of candidates) {
        const probe = await lineProbe(label, 'text', false);
        if (probe.hitLine && probe.y >= code.y + code.height) visible.push(label);
      }
      assert.ok(visible.length >= 6, `滚动后代码块下方应有至少 6 行可测，实际 ${visible.length} 行`);
      const observations = [];
      for (const label of visible.slice(0, 6)) observations.push(await clickLine(label, 'text', false));
      // Repeat after scrolling in the opposite direction.
      assert.equal(await body.evaluate(el => {
        el.scrollTo({ top: 0, behavior: 'instant' });
        return el.scrollTop;
      }), 0);
      for (const label of ['下一段', '引用续行', '表格与代码之后']) observations.push(await clickLine(label));
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), lineBreaks);
      return observations;
    });
    const tableMenu = () => page.locator('.kn-tiptap-cell-menu');
    const tableToolbar = () => page.locator('.kn-tiptap-table-toolbar');
    // Tiptap puts header and body rows in the same tbody. Count native rows
    // and logical columns, and record every cell's text, spans and alignment.
    const tableShape = table => [...table.rows].map(row => [...row.cells].map(cell => ({
      tag: cell.localName, text: [...cell.querySelectorAll('p')].map(p => p.textContent),
      rowspan: cell.rowSpan, colspan: cell.colSpan, align: cell.style.textAlign,
    })));
    await test('E15-table-row-and-column-edits-survive-save-and-reopen', async () => {
      await choose('h'); await mode('edit');
      const table = richContent().locator('table');
      await table.waitFor();
      const rows = table.locator('tr');
      const firstCell = rows.nth(1).locator('td').first();
      const shape = () => table.evaluate(tableShape);
      const markdown = () => page.evaluate(() => knowledgeCurrentEntry().getMarkdown());
      const pipeShape = () => page.evaluate(() => {
        const text = knowledgeCurrentEntry().getMarkdown();
        const parsed = LoopKnowledgeCore.tableAt(text, text.search(/^\|/m));
        return parsed?.rows.map(row => row.length);
      });
      const assertSize = async (rowCount, columns) => {
        const current = await shape();
        assert.equal(current.length, rowCount);
        assert.deepEqual(current.map(row => row.reduce((width, cell) => width + cell.colspan, 0)),
          Array(rowCount).fill(columns));
        assert.deepEqual(await pipeShape(), Array(rowCount + 1).fill(columns), 'Markdown 必须保留表头分隔行和每行列数');
      };
      const openMenu = async (target, position) => {
        await target.click({ button: 'right', position });
        assert.equal(await page.locator('.wb-context-menu').count(), 0, '原生表格的右键菜单必须优先于正文菜单');
        await tableMenu().waitFor();
      };
      const command = async (target, name, role = 'menuitem') => {
        await openMenu(target);
        await tableMenu().getByRole(role, { name, exact: true }).click();
        await tableMenu().waitFor({ state: 'detached' });
      };
      const caretIn = cell => cell.evaluate(el => {
        const selection = window.getSelection();
        return selection.isCollapsed && el.contains(selection.anchorNode);
      });

      const initial = await shape();
      await assertSize(3, 2);
      const secondCell = rows.nth(1).locator('td').last();
      await firstCell.scrollIntoViewIfNeeded();
      const dragStart = await firstCell.boundingBox(), dragEnd = await secondCell.boundingBox();
      assert.ok(dragStart && dragEnd, '拖选的两个单元格必须可见');
      await page.mouse.move(dragStart.x + 14, dragStart.y + dragStart.height / 2);
      await page.mouse.down();
      await page.mouse.move(dragEnd.x + 14, dragEnd.y + dragEnd.height / 2, { steps: 5 });
      await page.mouse.up();
      assert.equal(await table.locator('td.selectedCell').count(), 2, '拖动必须选中两个单元格');
      // Hit the cell padding, and check that the command still sees the range.
      await openMenu(secondCell, { x: 4, y: 4 });
      assert.equal(await table.locator('td.selectedCell').count(), 2, '右键点击单元格必须保留拖选范围');
      assert.ok(await tableMenu().getByRole('menuitem', { name: '合并单元格' }).isEnabled());
      await page.keyboard.press('Escape');
      await tableMenu().waitFor({ state: 'detached' });

      await firstCell.click();
      await page.keyboard.press('ControlOrMeta+Enter');
      await firstCell.locator('br:not(.ProseMirror-trailingBreak)').waitFor({ state: 'attached' });
      assert.ok(await caretIn(firstCell), '快捷换行后光标仍在当前单元格');
      assert.equal(await rows.count(), 3);
      await page.keyboard.press('ControlOrMeta+z');
      assert.equal(await markdown(), tableSource);
      assert.deepEqual(await shape(), initial);

      await command(firstCell.locator('p'), '下方插入行');
      const inserted = rows.nth(2).locator('td');
      await inserted.first().click();
      assert.ok(await caretIn(inserted.first()));
      await page.keyboard.insertText('丙');
      await page.keyboard.press('Tab');
      assert.ok(await caretIn(inserted.last()), 'Tab 必须进入新增行的下一列');
      await page.keyboard.insertText('三');
      await assertSize(4, 2);
      assert.match(await markdown(), /^\| 丙 \| 三 \|$/m, '新增行必须保持标准单元格间距');

      await table.locator('th').last().click();
      await tableToolbar().getByRole('button', { name: '右侧插列', exact: true }).click();
      await assertSize(4, 3);
      assert.match(await markdown(), /^\| 项目 \| 内容 \|  \|$/m, '新增列必须补齐表头');
      await command(rows.last().locator('td').first(), '删除当前行');
      await assertSize(3, 3);
      await command(table.locator('th').last(), '删除当前列');
      await assertSize(3, 2);
      assert.ok(!(await markdown()).includes('乙'), '删除的行不得残留');

      await inserted.first().click();
      await inserted.last().click({ modifiers: ['Shift'] });
      assert.equal(await table.locator('td.selectedCell').count(), 2, '必须通过桌面交互选中两个待合并的单元格');
      await command(inserted.first(), '合并单元格');
      await command(inserted.first(), '居中', 'menuitemradio');
      const expected = [
        initial[0], initial[1],
        [{ tag: 'td', text: ['丙', '三'], rowspan: 1, colspan: 2, align: 'center' }],
      ];
      assert.deepEqual(await shape(), expected);
      assert.equal(await inserted.first().evaluate(cell => getComputedStyle(cell).textAlign), 'center');

      const following = richContent().locator('p').filter({ hasText: /^表格后正文。$/ });
      assert.equal(await following.count(), 1, '表格后紧跟的正文必须仍然渲染为正文行');
      await following.click();
      assert.ok(await caretIn(following), '表格后的正文必须可点击定位');
      assert.equal(await page.evaluate(() => knowledgeCurrentEntry().tiptap.state.selection.$head.parent.textContent), '表格后正文。');

      const saved = await markdown();
      assert.equal((await page.evaluate(() => saveKnowledgeTask('h'))).success, true);
      const diskText = await fs.readFile(tableFile, 'utf8');
      assert.equal(diskText, saved, '保存必须逐字节写入本次编辑结果');
      const parsed = await page.evaluate(text => {
        const start = text.indexOf('<table data-loop-table="1"');
        const parsed = LoopKnowledgeCore.parseSpanTable(text.slice(start));
        return parsed && { height: parsed.height, width: parsed.width, merged: parsed.cells.find(cell => cell.cols === 2) };
      }, diskText);
      assert.equal(parsed?.height, 3);
      assert.equal(parsed?.width, 2);
      assert.equal(parsed.merged?.row, 2);
      assert.equal(parsed.merged?.col, 0);
      assert.equal(parsed.merged?.rows, 1);
      assert.equal(parsed.merged?.value, '<p>丙</p><p>三</p>');
      assert.match(diskText, /<td colspan="2" style="text-align:center"><p>丙<\/p><p>三<\/p><\/td>/);
      assert.match(diskText, /<\/table>\n\n表格后正文。/);

      await wb.removeNoteFromTask(page, 'h');
      await page.locator('[data-kn-document="h"]').waitFor({ state: 'detached' });
      await table.waitFor({ state: 'detached' });
      await page.locator('[data-kn-undo-membership="h"]').click();
      await wb.selectNote(page, 'h');
      await page.waitForFunction(() => knowledgeCurrentEntry('h')?.root.isConnected);
      await mode('edit');
      await table.waitFor();
      assert.equal(await markdown(), saved, '重新打开后的正文必须与保存时一致');
      const reopened = await shape();
      assert.deepEqual(reopened, expected);
      assert.equal(await following.count(), 1);
      // Reopening a tab can reuse the editor. Read the actual file through IPC
      // and verify the same table in a fresh editor instance as well.
      const reopenedTable = await table.elementHandle();
      assert.equal((await page.evaluate(async () => { const r = await reloadKnowledgeTask('h'); render(); return r; })).success, true);
      await table.waitFor();
      assert.equal(await reopenedTable.evaluate(el => el.isConnected), false);
      assert.equal(await markdown(), saved);
      assert.deepEqual(await shape(), expected);
      assert.equal(await following.count(), 1);
      return { initial, saved, reparsed: parsed, reopened };
    });
    /* 长期界面规则：输入控件（含搜索、标题改名、富文本、表格单元格）不得出现
       绿色 border/outline/外圈/光晕，外层容器的 :focus-within 也不能间接加回；
       明暗主题都要成立。判据取渲染后的计算样式。 */
    await test('E16-inputs-never-show-a-green-focus-ring', async () => {
      const violations = [];
      const audit = async label => {
        violations.push(...await page.evaluate(label => {
          const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
          const colors = new Map();
          const green = color => {
            if (colors.has(color)) return colors.get(color);
            // Chromium can serialize color-mix() as color(srgb ...).
            // Convert computed colors to RGBA before evaluating the tint.
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = 'transparent';
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
            const greenish = alpha > 0 && g > r + 12 && g > b + 8;
            colors.set(color, greenish);
            return greenish;
          };
          const check = (element, pseudo) => {
            const style = getComputedStyle(element, pseudo);
            if (pseudo && (style.content === 'none' || style.content === 'normal')) return [];
            const borders = ['Top', 'Right', 'Bottom', 'Left'].filter(side =>
              parseFloat(style[`border${side}Width`]) > 0 &&
              !['none', 'hidden'].includes(style[`border${side}Style`]) && green(style[`border${side}Color`]));
            const outline = parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== 'none' && green(style.outlineColor);
            const shadow = [style.boxShadow, style.filter]
              .flatMap(value => value.match(/(?:rgba?|hsla?|hwb|color|lab|lch|oklab|oklch)\([^)]*\)/g) || [])
              .some(green);
            return borders.length || outline || shadow ? [{
              label, element: element.tagName, cls: String(element.className).slice(0, 100), pseudo,
              borders, outline: style.outline, shadow: style.boxShadow, filter: style.filter,
            }] : [];
          };
          const selector = [
            'input:not([type="hidden"]), textarea, select, [contenteditable="true"]',
            '.list-search, .kn-find-field, .kn-switcher-search, .widget-capture, .recovery26-search, .control22-field',
            '.kn-tiptap-content, .kn-tiptap-source .cm-content, .kn-tiptap-content :is(td, th)',
            '.kn-tiptap-cell-menu, .kn-tiptap-cell-menu button, .kn-tiptap-table-toolbar, .kn-tiptap-table-toolbar button',
          ].join(', ');
          const elements = new Set();
          for (const control of document.querySelectorAll(selector)) {
            if (!control.getClientRects().length || getComputedStyle(control).visibility !== 'visible') continue;
            for (let el = control; el; el = el.parentElement) elements.add(el);
          }
          return [...elements].flatMap(el => [null, '::before', '::after'].flatMap(pseudo => check(el, pseudo)));
        }, label));
      };
      const focusField = async (field, label) => {
        await field.hover();
        await audit(label + '-hover');
        await field.focus();
        assert.ok(await field.evaluate(el => el === document.activeElement), label + ' 必须获得焦点');
        await audit(label + '-focus');
      };
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { state.theme = theme; render(); }, theme);
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
        await choose('f'); await mode('edit');
        await audit(`${theme}-default`);
        await require('./workbench-helpers.cjs').openListSearch(page);
        const listSearch = page.locator('.task-list-pane .list-search input');
        await focusField(listSearch, `${theme}-search`);
        await listSearch.press('Escape');
        await listSearch.waitFor({ state: 'hidden' });
        await focusField(richContent(), `${theme}-editor`);
        await mode('source');
        await focusField(page.locator('.kn-tiptap-source .cm-content'), `${theme}-source`);
        await mode('edit');

        await page.locator('[data-kn-action="find"]').click();
        const find = page.locator('.kn-find');
        const search = find.locator('input[name="search"]');
        const expand = find.getByRole('button', { name: '展开替换' });
        await focusField(search, `${theme}-find`);
        await expand.press('Tab');
        assert.ok(await search.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
        await audit(`${theme}-find-keyboard`);
        await expand.click();
        await focusField(find.locator('input[name="replace"]'), `${theme}-replace`);
        await page.keyboard.press('Escape');
        await find.waitFor({ state: 'hidden' });

        const table = richContent().locator('table');
        const header = table.locator('th').first(), cell = table.locator('td').first();
        await table.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        for (const [label, target] of [['table-header', header], ['table-cell', cell]]) {
          await target.hover();
          await audit(`${theme}-${label}-hover`);
          await target.click();
          // On refocus ProseMirror can restore its cell selection before Chromium
          // moves the DOM caret out of the first paragraph. Wait for both to agree.
          await page.waitForFunction(el => {
            const view = knowledgeCurrentEntry().tiptap.view;
            const sel = window.getSelection();
            return document.activeElement === view.dom && sel.isCollapsed && el.contains(sel.anchorNode) &&
              view.state.selection.empty && view.state.selection.head === view.posAtDOM(sel.anchorNode, sel.anchorOffset);
          }, await target.elementHandle(), { timeout: 4000 });
          assert.ok(await target.evaluate(el => {
            const selection = window.getSelection();
            return document.activeElement === el.closest('.kn-tiptap-content') &&
              selection.isCollapsed && el.contains(selection.anchorNode);
          }), label + ' 必须在原生单元格中建立编辑光标');
          await audit(`${theme}-${label}-focus`);
        }
        const toolbar = tableToolbar();
        await toolbar.waitFor();
        const insertBefore = toolbar.getByRole('button', { name: '上方插行', exact: true });
        await insertBefore.hover();
        await audit(`${theme}-table-toolbar-hover`);
        await insertBefore.press('Tab');
        assert.ok(await toolbar.getByRole('button', { name: '下方插行', exact: true })
          .evaluate(el => document.activeElement === el && el.matches(':focus-visible')));
        await audit(`${theme}-table-toolbar-keyboard`);

        await cell.click({ button: 'right' });
        const menu = tableMenu();
        await menu.waitFor();
        assert.ok(await menu.evaluate(el => el.contains(document.activeElement)));
        await audit(`${theme}-table-menu`);
        await menu.getByRole('menuitemradio', { name: '右对齐', exact: true }).hover();
        await audit(`${theme}-table-menu-hover`);
        await page.keyboard.press('ArrowDown');
        assert.ok(await menu.evaluate(el => el.contains(document.activeElement) && document.activeElement.matches(':focus-visible')));
        await audit(`${theme}-table-menu-keyboard`);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });

        await page.locator('[data-wb-action="more"]').click();
        await page.locator('.wb-more-menu [data-kn-action="switcher"]').click();
        await focusField(page.locator('#kn-switcher-query'), `${theme}-switcher`);
        await page.keyboard.press('Escape');
        await page.locator('#kn-switcher-query').waitFor({ state: 'detached' });
        await page.locator('[data-wb-action="more"]').click();
        await page.locator('.wb-more-menu [data-kn-action="rename"]').click();
        await focusField(page.locator('#kn-rename-title'), `${theme}-rename`);
        await page.keyboard.press('Escape');
        await page.locator('#kn-rename-title').waitFor({ state: 'detached' });

        const settings = page.locator('[data-current-settings]');
        await page.locator('[data-action="toggle-settings"]').click();
        await settings.waitFor();
        await audit(`${theme}-settings`);
        for (const field of await settings.locator(':is(input:not([type="hidden"]), textarea, select):enabled:visible').all()) {
          await focusField(field, `${theme}-settings-field`);
        }
        await page.locator('[data-action="workspace-back"]').click();
        await settings.waitFor({ state: 'hidden' });
      }
      await page.evaluate(() => { state.theme = 'light'; render(); });
      assert.deepEqual(violations, [], '输入控件不得出现绿色焦点：' + JSON.stringify(violations));
      return { auditedThemes: ['light', 'dark'],
        surfaces: ['search', 'editor', 'source', 'find', 'replace', 'table-header', 'table-cell', 'table-toolbar', 'table-menu', 'switcher', 'rename', 'settings'] };
    });
    await test('E08-snapshot-cancel-failure',async()=>{
      await choose('a');const original=await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
      await nativeSave(null);await openExport('html');await page.locator('#knowledge-export-download').click();assert.equal(await page.locator('#knowledge-export-download').count(),1);
      await app.evaluate(({dialog})=>{dialog.showSaveDialog=async()=>{throw Error('测试：文件选择失败')}});
      await page.locator('#knowledge-export-download').click();await until(async()=>!(await page.locator('#knowledge-export-error').isHidden()));assert.match(await page.locator('#knowledge-export-error').innerText(),/文件选择失败/);
      await page.evaluate(()=>{state.tasks.find(t=>t.id==='b').notes='# 已改变\n\n不应该出现在旧快照';});
      const file=await download('snapshot-stable','html',{open:false});const html=await fs.readFile(file,'utf8');
      assert.match(html,/快照中的旧嵌入内容/);assert.ok(!html.includes('不应该出现在旧快照'));
      assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),original);return {file,cancelKeptDialog:true,errorShown:true,embeddedSnapshotStable:true};
    });
    await test('E08-unbound-export-has-no-side-effects',async()=>{
      await choose('e');const before=await page.evaluate(()=>({note:structuredClone(shellActiveTask().knowledgeNote),markdown:knowledgeCurrentEntry().getMarkdown()}));
      assert.equal(before.note.filePath||'','');const outputs=[];
      for(const format of ['md','html','pdf'])outputs.push(await download('unbound-export',format));
      assert.deepEqual(await page.evaluate(()=>({note:structuredClone(shellActiveTask().knowledgeNote),markdown:knowledgeCurrentEntry().getMarkdown()})),before);
      return {outputs,metadataAndMarkdownUnchanged:true};
    });
    await test('E05-E09-explicit-incomplete-retry',async()=>{
      await choose('c');await openExport('html');assert.ok(await page.locator('#knowledge-export-download').isDisabled());
      const text=await page.locator('#knowledge-export-issues').innerText();assert.match(text,/图表/);assert.match(text,/图片不可用/);assert.match(text,/网络图片未内嵌/);
      await shot('incomplete-error');await page.locator('#knowledge-export-incomplete').check();assert.equal(await page.locator('#knowledge-export-download').isDisabled(),false);
      await page.locator('#knowledge-export-retry').click();await page.waitForFunction(()=>!document.querySelector('#knowledge-export-status').textContent.includes('正在'));
      assert.equal(await page.locator('#knowledge-export-incomplete').isChecked(),false);assert.ok(await page.locator('#knowledge-export-download').isDisabled());
      await page.locator('#knowledge-export-incomplete').check();const file=await download('incomplete-explicit','html',{open:false});
      assert.match(await fs.readFile(file,'utf8'),/bad syntax/);return {issues:text,file};
    });
    await test('E04-E07-wide-chart-and-page-limit',async()=>{
      await choose('d');await mode('preview');await page.waitForSelector('.kn-reading .kn-mermaid svg',{state:'attached'});
      const geometry=await page.locator('.kn-reading .kn-mermaid').evaluate(el=>({clientWidth:el.clientWidth,scrollWidth:el.scrollWidth,documentOverflow:document.documentElement.scrollWidth>innerWidth}));
      assert.ok(geometry.scrollWidth>geometry.clientWidth);assert.equal(geometry.documentOverflow,false);await shot('wide-chart-scroll');
      const html=await download('wide-chart','html');await openExport('pdf');await nativeSave(path.join(files,'should-not-exist.pdf'));await page.locator('#knowledge-export-download').click();
      await until(async()=>!(await page.locator('#knowledge-export-error').isHidden()));const message=await page.locator('#knowledge-export-error').innerText();assert.match(message,/单页可读尺寸/);
      await fs.access(path.join(files,'should-not-exist.pdf')).then(()=>assert.fail('Unreadable PDF was written'),()=>{});await shot('wide-chart-limit');await page.keyboard.press('Escape');return {geometry,html,message};
    });
    await test('E05-timeout-abort-cleanup',async()=>{
      const result=await page.evaluate(async()=>{
        const renderer=LoopKnowledgeEditor.createRenderer({getNotes:()=>[],getContent:()=>'',offlineExport:true});
        const directed=await renderer.exportStatic('```mermaid\n%%{init: {"htmlLabels": true}}%%\nflowchart LR\n A[输入] --> B[结果]\n```');
        const host=document.createElement('div');host.innerHTML=directed.html;
        const secureLabels=[...host.querySelectorAll('text')].map(e=>e.textContent).join(' ');
        const graph='```mermaid\nflowchart TD\n'+Array.from({length:70},(_,i)=>' A'+i+' --> A'+(i+1)).join('\n')+'\n```';
        const timed=await renderer.exportStatic(graph,{}, {timeoutMs:0});
        const controller=new AbortController();const pending=renderer.exportStatic(graph,{}, {signal:controller.signal});controller.abort();
        let aborted=false;try{await pending}catch(error){aborted=error.name==='AbortError'}
        return {issues:timed.issues,aborted,secureLabels,remaining:document.querySelectorAll('.kn-export-surface').length};
      });assert.match(result.issues.join(' '),/超时/);assert.match(result.secureLabels,/输入/);assert.match(result.secureLabels,/结果/);assert.equal(result.aborted,true);assert.equal(result.remaining,0);return result;
    });
    await test('E09-font-failure-and-resource-propagation',async()=>{
      const result=await exportedWindow(path.join(files,'rich-export.html'),async tab=>{
        await tab.evaluate(()=>{const style=document.createElement('style');style.textContent='@font-face{font-family:BrokenFont;src:url(data:font/woff2;base64,AAAA)}body{font-family:BrokenFont}';document.head.append(style);document.body.offsetHeight;});
        return tab.evaluate(`(${readyNoteDocument.toString()})({print:false})`).then(()=>({rejected:false}),e=>({rejected:true,message:e.message}));
      });assert.equal(result.rejected,true);assert.match(result.message,/字体加载失败/);return result;
    });
    await test('E10-task-and-node-pdf',async()=>{
      const outputs=[];
      for(const kind of ['task','node']){
        const file=path.join(files,kind+'-regression.pdf');await nativeSave(file);
        const receipt=await page.evaluate(async kind=>kind==='task'?personalTaskTrack.export.taskDocument({taskTitle:'任务回归',format:'pdf',html:'<h2>任务正文</h2><p>周边功能保持</p>',markdown:'任务正文'}):personalTaskTrack.export.nodeDetailPdf({nodeTitle:'节点回归',taskTitle:'任务',html:'<p>节点正文保持</p>'}),kind);
        assert.equal(receipt.filePath,file);assert.ok((await fs.readFile(file)).subarray(0,5).equals(Buffer.from('%PDF-')));outputs.push(file);
      }return outputs;
    });
    await test('E03-restart',async()=>{
      await app.close();app=await _electron.launch({executablePath:executable||require('electron'),args,cwd:source,env});
      await until(()=>{page=app.windows().find(p=>p.url().endsWith('/app/renderer/index.html'));return page});await page.waitForSelector('.navigation');
      page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));
      const restarted = await app.evaluate(({ app, BrowserWindow }) => ({
        profile: app.getPath('userData'), appPath: app.getAppPath(),
        hidden: BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused()),
      }));
      assert.equal(restarted.profile,profile);assert.equal(restarted.appPath,runtime.appPath);
      if(hidden)assert.equal(restarted.hidden,true);
      await page.waitForFunction(() => workspaceLoaded);
      await choose('e');await mode('preview');await page.waitForSelector('.kn-reading .kn-mermaid svg',{state:'attached'});
      const rect=await page.locator('.kn-reading .kn-mermaid svg').evaluate(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}));assert.ok(rect.width>=240&&rect.height>=40);return rect;
    });
  }finally{
    try { await app?.close(); }
    finally { await json('results',{run,source,profile,files,results,errors}); }
  }
  if(results.some(r=>r.status==='FAIL')||errors.length)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
