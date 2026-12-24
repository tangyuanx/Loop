// Production renderer + storage IPC + disk. Only task-data fs.open failures
// and delayed disk acknowledgements are injected inside this isolated app.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {launchRepository,task}=require('./electron-ui-helpers.cjs');
const {openLegacyTaskNotes}=require('./workbench-helpers.cjs');

(async()=>{
 const legacyState={id:'custom_legacy',name:'历史状态',color:'#81735e'};
 const run=await launchRepository({activeTaskId:'a',nodeStates:[legacyState],taskGroups:[{id:'work',title:'工作原名',order:1},{id:'other',title:'另一分组',order:2}],
  tasks:[task('a',{title:'任务原名',groupId:'work',nodes:[{id:'node',title:'节点原名',children:[]}]}),task('b',{title:'另一任务',groupId:'work',order:2})]},'management-names');
 const {app,page:p,profile,errors}=run;
 const out=process.env.LOOP_REVIEW_OUTPUT||path.join(profile,'evidence');await fs.mkdir(out,{recursive:true});
 const results=[];
 const shot=name=>p.screenshot({path:path.join(out,name+'.png')});
 const heading=p.locator('.ws-task-head [data-action="edit-task-title"]');
 const titleAppearance=locator=>locator.evaluate(el=>{
  const style=getComputedStyle(el),rect=el.getBoundingClientRect();
  return {
   typography:[style.fontFamily,style.fontSize,style.fontWeight,style.lineHeight,style.letterSpacing,style.color],
   textLeft:rect.left+parseFloat(style.borderLeftWidth)+parseFloat(style.paddingLeft),
   centerY:rect.top+rect.height/2,
  };
 });
 const assertTitleAppearance=async (editor,before)=>{
  const after=await titleAppearance(editor);
  assert.deepEqual(after.typography,before.typography,'the editor keeps the title typography');
  assert.ok(Math.abs(after.textLeft-before.textLeft)<1,'the title does not shift horizontally');
  assert.ok(Math.abs(after.centerY-before.centerY)<1,'the title does not shift vertically');
 };
 const disk=async()=>JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8'));
 const select=async id=>{await p.locator(`.task-select[data-task-id="${id}"]`).click();await p.waitForFunction(id=>state.activeTaskId===id,id);};
 const fault=mode=>app.evaluate((_electron,mode)=>{global.__nameFault.mode=mode;global.__nameFault.blocked=false;},mode);
 const release=()=>app.evaluate(()=>{global.__nameFault.mode='';global.__nameFault.release?.();global.__nameFault.release=null;global.__nameFault.blocked=false;});
 const flush=()=>p.evaluate(async()=>{save();return flushSave();});
 const done=async name=>{results.push({name,status:'PASS'});console.log(name+' PASS');};
 try{
  await app.evaluate((_electron,prefix)=>{
   const fs=process.mainModule.require('node:fs/promises'),open=fs.open;
   global.__nameFault={mode:'',blocked:false,writes:0};
   fs.open=async(...args)=>{
    const f=global.__nameFault;
    if(String(args[0]).startsWith(prefix)){
     f.writes++;
     if(f.mode==='delay'){f.blocked=true;await new Promise(resolve=>{f.release=resolve;});}
     if(f.mode==='fail')throw Object.assign(Error('测试：名称写盘失败'),{code:'ENOSPC'});
    }
    return open(...args);
   };
  },path.join(profile,'task-data.json.tmp-'));
  const runtime=await app.evaluate(({app})=>({appPath:app.getAppPath(),userData:app.getPath('userData'),pid:process.pid,version:app.getVersion()}));
  assert.equal(runtime.appPath,path.resolve(__dirname,'..'));assert.equal(runtime.userData,profile);
  await fs.writeFile(path.join(out,'runtime.json'),JSON.stringify(runtime,null,2));
  for(const kind of ['row','heading','group']){
   const selector=kind==='row'?'#manage24-row-title':kind==='heading'?'#manage24-title':'#group-title';
   const errorSelector=kind==='row'?'#manage24-row-error':kind==='heading'?'#manage24-title-error':'#manage24-group-error';
   const input=p.locator(selector);
   const model=()=>p.evaluate(kind=>kind==='group'?state.taskGroups.find(g=>g.id==='work').title:state.tasks.find(t=>t.id==='a').title,kind);
   const persisted=async()=>kind==='group'?(await disk()).taskGroups.find(g=>g.id==='work').title:(await disk()).tasks.find(t=>t.id==='a').title;
   const open=async()=>{
    await p.evaluate(()=>{state.activeGroupId='group_all';state.activeTaskId='a';render();});
    if(kind==='row')await p.locator('.task-select[data-task-id="a"]').dblclick();
    if(kind==='heading')await heading.click();
    if(kind==='group')await p.locator('.navigation [data-action="select-nav-group"][data-group-id="work"]').press('F2');
    await input.waitFor();assert.equal(await input.evaluate(el=>el===document.activeElement),true);
   };
   await flush();const original=await model();await open();await input.fill(kind+'失败输入');
   await input.press('Shift+Enter');
   assert.equal(await input.inputValue(),kind+'失败输入');
   assert.equal(await model(),original);
   await fault('fail');await input.press('Enter');
   await p.waitForFunction(selector=>document.querySelector(selector)?.getAttribute('aria-invalid')==='true'&&!document.querySelector(selector)?.hasAttribute('data-committing'),selector);
   assert.equal(await input.inputValue(),kind+'失败输入');assert.equal(await model(),original);assert.equal(await persisted(),original);
   assert.match(await p.locator(errorSelector).innerText(),/保存失败/);
   await input.evaluate(el=>el.setSelectionRange(1,3));await p.evaluate(()=>render());
   assert.equal(await input.inputValue(),kind+'失败输入');assert.equal(await input.evaluate(el=>el.selectionStart),1);
   assert.equal(await input.evaluate(el=>el===document.activeElement),true);
   await shot(kind+'-failure');await release();await input.press('Escape');await input.waitFor({state:'detached'});
   assert.equal(await model(),original);assert.equal(await flush(),true);assert.equal(await persisted(),original);
   await done(kind+': disk failure retains draft/error/focus/selection through render; Escape keeps original model/disk');

   await open();await input.fill(kind+'重试保存');await fault('fail');await input.press('Enter');
   await p.waitForFunction(selector=>document.querySelector(selector)?.getAttribute('aria-invalid')==='true'&&!document.querySelector(selector)?.hasAttribute('data-committing'),selector);
   await release();await input.press('Enter');await input.waitFor({state:'detached'});
   assert.equal(await model(),kind+'重试保存');assert.equal(await persisted(),kind+'重试保存');
   await done(kind+': retry closes only after persisted success');

   await open();await input.fill(kind+'输入法草稿');
   await input.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});
   await input.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229});
   assert.equal(await input.inputValue(),kind+'输入法草稿');assert.equal(await model(),kind+'重试保存');
   await input.press('Escape');await input.waitFor({state:'detached'});
   await open();await input.fill(kind+'已提交');await flush();await fault('delay');await input.press('Enter');
   await app.evaluate(async()=>{const end=Date.now()+10000;while(!global.__nameFault.blocked&&Date.now()<end)await new Promise(r=>setTimeout(r,20));if(!global.__nameFault.blocked)throw Error('Disk write did not block');});
   await input.fill(kind+'已提交 ');
   const writes=await app.evaluate(()=>global.__nameFault.writes);await input.press('Enter');
   assert.equal(await app.evaluate(()=>global.__nameFault.writes),writes,'pending submit is not duplicated');
   await p.evaluate(()=>render());assert.equal(await input.inputValue(),kind+'已提交 ');
   await release();await p.waitForFunction(selector=>!document.querySelector(selector)?.hasAttribute('data-committing'),selector);
   assert.equal(await input.inputValue(),kind+'已提交 ');assert.equal(await model(),kind+'已提交');
   await input.press('Escape');await input.waitFor({state:'detached'});assert.equal(await model(),kind+'已提交');
   assert.equal(await flush(),true);assert.equal(await persisted(),kind+'已提交');
   await done(kind+': IME, pending deduplication, render and newer input survive the old disk acknowledgement');
  }
  // A late task-A result must not replace task B's heading or close its editor.
  await select('a');await heading.click();await p.locator('#manage24-title').fill('A迟到的已提交名称');
  await flush();await fault('delay');await p.locator('#manage24-title').press('Enter');
  await app.evaluate(async()=>{const end=Date.now()+10000;while(!global.__nameFault.blocked&&Date.now()<end)await new Promise(r=>setTimeout(r,20));if(!global.__nameFault.blocked)throw Error('Disk write did not block');});
  await select('b');await heading.click();await p.locator('#manage24-title').fill('B尚未提交');
  await p.evaluate(()=>{globalThis.__newNameField=document.querySelector('#manage24-title');});
  await release();await p.waitForFunction(()=>state.tasks.find(t=>t.id==='a').title==='A迟到的已提交名称');await flush();
  assert.equal(await p.locator('#manage24-title').inputValue(),'B尚未提交');
  assert.equal(await p.evaluate(()=>document.querySelector('#manage24-title')===__newNameField),true);
  await p.locator('#manage24-title').press('Escape');assert.equal(await heading.innerText(),'另一任务');
  await done('late A write preserves B editor, heading and unsubmitted draft');
  await select('a');
  const openTitle=async()=>{
   await p.locator('.node-title[data-node-id="node"]').click();
   await p.locator('[data-action="open-node-operations"][data-node-id="node"]').click();
   await p.getByRole('menuitem',{name:'修改标题',exact:true}).click();
  };
  const nodeTitle=p.locator('[data-shell-node-rename]');
  await openTitle();await nodeTitle.fill('原位编辑失败名称');
  await flush();await fault('fail');await nodeTitle.press('Enter');
  await p.waitForFunction(()=>document.querySelector('[data-shell-node-rename]')?.getAttribute('aria-invalid')==='true'&&!document.querySelector('[data-shell-node-rename]')?.dataset.committing);
  assert.equal((await disk()).tasks.find(t=>t.id==='a').nodes[0].title,'节点原名');
  assert.equal(await nodeTitle.inputValue(),'原位编辑失败名称');
  await release();await nodeTitle.press('Escape');await nodeTitle.waitFor({state:'detached'});await flush();
  assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'node').title),'节点原名');
  assert.equal((await disk()).tasks.find(t=>t.id==='a').nodes[0].title,'节点原名');
  await openTitle();await nodeTitle.fill('原位编辑输入法名称');await nodeTitle.dispatchEvent('compositionstart');
  await nodeTitle.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});
  assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'node').title),'节点原名');
  assert.equal(await nodeTitle.inputValue(),'原位编辑输入法名称');
  await nodeTitle.dispatchEvent('compositionend');await nodeTitle.press('Enter');await nodeTitle.waitFor({state:'detached'});
  assert.equal((await disk()).tasks.find(t=>t.id==='a').nodes[0].title,'原位编辑输入法名称');
  await done('inline node title preserves disk on failure, restores the original on cancel, and waits for composition to end');

  await p.locator('[data-action="toggle-settings"]').click();
  await p.locator('[data-action="set-settings-page"][data-page="tasks"]').click();
  await p.locator('[data-current-settings=tasks] [data-settings-document]').getByRole('button',{name:'管理状态'}).waitFor();
  assert.deepEqual(await p.evaluate(()=>state.nodeStates),[legacyState]);
  await p.locator('[data-action="toggle-settings"]').click();await flush();
  assert.deepEqual((await disk()).nodeStates,[legacyState]);
  await done('task settings expose the status manager and preserve existing definitions');
  await select('b');
  for(const theme of ['light','dark']){
   await p.evaluate(theme=>{state.theme=theme;render();},theme);
   const before=await titleAppearance(heading);
   await heading.click();await p.locator('#manage24-title').focus();
   await assertTitleAppearance(p.locator('#manage24-title'),before);
   const sample=await p.locator('#manage24-title').evaluate(async el=>{
    await Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{})));
    const visibleGreen=style=>{
     const green=color=>{const m=color.match(/rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)(?:[, /]+([\d.]+))?/);return m&&Number(m[4]??1)>.05&&+m[2]>+m[1]*1.12&&+m[2]>+m[3]*1.08;};
     return ['Top','Right','Bottom','Left'].some(side=>parseFloat(style['border'+side+'Width'])>0&&style['border'+side+'Style']!=='none'&&green(style['border'+side+'Color']))
      ||(parseFloat(style.outlineWidth)>0&&style.outlineStyle!=='none'&&green(style.outlineColor))
      ||(style.boxShadow!=='none'&&[...style.boxShadow.matchAll(/rgba?\([^)]+\)/g)].some(m=>green(m[0])));
    };
    const nodes=[el,el.parentElement,el.parentElement.parentElement];
    return {green:nodes.some(node=>visibleGreen(getComputedStyle(node))),focus:getComputedStyle(el).boxShadow,bg:getComputedStyle(el).backgroundColor};
   });
   assert.equal(sample.green,false);
   assert.match(sample.focus,/0px 0px 0px 1px inset/);
   assert.match(sample.focus,/0px 0px 0px 3px/);
   assert.doesNotMatch(sample.focus,/0px -1px 0px 0px inset/);
   await shot(theme+'-name-focus');await p.locator('#manage24-title').press('Escape');
  }
  await done('light/dark title editing keeps typography and position with a neutral focus underline');
  await openLegacyTaskNotes(p);
  // Focus mode needs an open document. Start one from the empty notebook.
  await p.locator('.kn-empty-document [data-kn-action="new-note"]').click();
  await p.locator('[data-wb-action="focus"]').click();
  const focusHeading=p.locator('.topbar [data-action="edit-task-title"]');
  const focusAppearance=await titleAppearance(focusHeading);
  await focusHeading.click();await p.locator('#manage24-title').fill('专注模式标题');
  await assertTitleAppearance(p.locator('.topbar #manage24-title'),focusAppearance);
  await p.evaluate(()=>render());
  assert.equal(await p.locator('#manage24-title').count(),1);
  assert.equal(await p.locator('.topbar #manage24-title').inputValue(),'专注模式标题');
  await p.locator('#manage24-title').press('Enter');await focusHeading.waitFor();
  assert.equal(await focusHeading.innerText(),'专注模式标题');
  assert.equal(await heading.textContent(),'专注模式标题');
  assert.equal((await disk()).tasks.find(t=>t.id==='b').title,'专注模式标题');
  await done('focus-mode topbar keeps one editor through render and saves both headings');
  await flush();const saved=await disk();await p.reload();await p.locator('.app').waitFor();
  assert.equal(await p.evaluate(()=>state.tasks.find(t=>t.id==='a').title),saved.tasks.find(t=>t.id==='a').title);
  assert.equal(await p.evaluate(()=>state.taskGroups.find(g=>g.id==='work').title),saved.taskGroups.find(g=>g.id==='work').title);
  assert.deepEqual(errors,[]);await done('disk/reload and zero renderer errors');
  await fs.writeFile(path.join(out,'results.json'),JSON.stringify({status:'PASS',runtime,results,errors},null,2));
 }catch(error){
  await shot('failure').catch(()=>{});
  await fs.writeFile(path.join(out,'failure-state.json'),JSON.stringify(await p.evaluate(()=>({active:document.activeElement?.outerHTML.slice(0,1000),editingGroupId:state.editingGroupId,titles:state.tasks.map(t=>[t.id,t.title]),groups:state.taskGroups.map(g=>[g.id,g.title])})).catch(()=>null),null,2));
  await fs.writeFile(path.join(out,'results.json'),JSON.stringify({status:'FAIL',results,errors,error:error.stack},null,2));throw error;
 }finally{await release().catch(()=>{});await run.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
