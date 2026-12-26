// Real Electron coverage for #89. Uses synthetic data and never opens user files.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository,task} = require('./electron-ui-helpers.cjs');

(async()=>{
  const h=await launchRepository({activeTaskId:'editing',tasks:[task('editing',{
    title:'编辑交互验收',description:'背景原文',conclusion:'任务结论原文',
    nodes:[{id:'n',title:'节点原文',note:'记录原文',children:[]}],
  })]},'editing-contract');
  const {app,page:p,profile,errors}=h;
  const output=process.env.LOOP_REVIEW_OUTPUT;
  if(output)await fs.mkdir(output,{recursive:true});
  const saved=()=>p.evaluate(()=>flushSave());
  const fail=()=>p.evaluate(async()=>{await flushSave();globalThis.__editingFlush=flushSave;flushSave=async()=>false;});
  const restore=()=>p.evaluate(async()=>{flushSave=__editingFlush;await flushSave();});
  try{
    if(await p.locator('#brief21-flow-toggle').getAttribute('aria-expanded')==='false')await p.locator('#brief21-flow-toggle').click();
    const brief=p.locator('[data-brief21-key="editing:description"]');
    await brief.fill('第一行');await brief.press('Shift+Enter');await brief.pressSequentially('second');
    assert.equal(await brief.inputValue(),'第一行\nsecond');
    await brief.dispatchEvent('keydown',{key:'Enter',isComposing:true,keyCode:229});
    assert.equal(await brief.evaluate(el=>el===document.activeElement),true);
    await fail();await brief.press('Enter');await p.waitForFunction(()=>!document.querySelector('.brief21-input').dataset.committing);
    assert.equal(await brief.getAttribute('aria-invalid'),'true');
    assert.equal(await brief.evaluate(el=>el===document.activeElement),true);
    await restore();await brief.press('Escape');
    await p.waitForFunction(()=>!document.activeElement.matches('.brief21-input'));
    assert.equal(await brief.inputValue(),'背景原文');
    await brief.fill('Enter 保存的背景');await brief.press('Enter');
    await p.waitForFunction(()=>!document.activeElement.matches('.brief21-input'));
    const briefUpdates=()=>p.evaluate(()=>shellActiveTask().history.filter(item=>item[1]==='更新任务背景').length);
    assert.equal(await briefUpdates(),1,'Enter records a single update');
    await brief.fill('已经自动保存的本次修改');
    await p.evaluate(()=>render());
    assert.equal(await saved(),true);
    const storedBrief=async()=>JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8')).tasks[0].description;
    assert.equal(await storedBrief(),'已经自动保存的本次修改');
    await brief.press('Escape');
    await p.waitForFunction(()=>!document.activeElement.matches('.brief21-input'));
    assert.equal(await brief.inputValue(),'Enter 保存的背景');
    assert.equal(await storedBrief(),'Enter 保存的背景');
    assert.equal(await briefUpdates(),1,'Escape restores the edit without adding history');

    await p.locator('.node-title[data-node-id="n"]').dblclick();
    const rename=p.locator('[data-shell-node-rename]');
    await rename.fill('失败的标题');await fail();await rename.press('Enter');
    await p.waitForFunction(()=>!document.querySelector('[data-shell-node-rename]').dataset.committing);
    await restore();await rename.press('Escape');
    assert.equal(await p.locator('.node-title[data-node-id="n"]').innerText(),'节点原文');

    // The inline conclusion reads legacy records and keeps edits as drafts until saved.
    await p.locator('.flow-row[data-node-id="n"] .node-conclusion-text').dblclick();
    const record=p.locator('[data-shell-node-conclusion]');
    assert.equal(await record.inputValue(),'记录原文');
    await record.fill('尚未确认的记录');
    assert.equal(await p.evaluate(()=>shellNodeConclusionValue(findNode(shellActiveTask().nodes,'n'))),'记录原文');
    await p.evaluate(()=>render());
    assert.equal(await record.inputValue(),'尚未确认的记录');
    await record.fill('重绘后的待保存记录');await record.press('Escape');
    await record.waitFor({state:'detached'});
    assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'n').note),'记录原文');
    assert.equal(await p.locator('.flow-row[data-node-id="n"] .node-conclusion-text').innerText(),'记录原文');

    // #91 evidence: root/child drafts must have exactly one title editor and
    // no simultaneous displayed title. No speculative CSS hiding is used.
    for(const parent of [null,'n']){
      if(parent){
        await p.locator('.node-title[data-node-id="n"]').click({button:'right'});
        await p.getByRole('menuitem',{name:'添加子节点',exact:true}).click();
      }
      else await p.locator('.add-node').click();
      const draft=p.locator('[data-shell-node-draft]');await draft.waitFor();
      assert.equal(await draft.count(),1);
      assert.equal(await p.locator('.node-draft .node-title').count(),0);
      assert.doesNotMatch(await p.locator('.node-draft').innerText(),/未输入节点标题/);
      await draft.fill('待取消的节点标题');
      await draft.dispatchEvent('keydown',{key:'Enter',shiftKey:true,isComposing:true,keyCode:229});
      assert.equal(await draft.inputValue(),'待取消的节点标题');
      await draft.press('Escape');await draft.waitFor({state:'detached'});
      assert.equal(await p.evaluate(()=>shellNodeList(shellActiveTask()).length),1);
    }

    for(const [theme,width] of [['light',1280],['dark',1024]]){
      await p.evaluate(theme=>{state.theme=theme;render();},theme);
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(width,820),width);
      await brief.fill('主题与编辑焦点检查');
      if(output){await fs.mkdir(output,{recursive:true});await p.screenshot({path:path.join(output,theme+'-editing.png')});}
      await brief.press('Escape');await p.waitForFunction(()=>!document.activeElement.matches('.brief21-input'));
    }
    await saved();
    const disk=JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8'));
    assert.equal(disk.tasks[0].description,'Enter 保存的背景');
    assert.equal(disk.tasks[0].nodes[0].title,'节点原文');assert.equal(disk.tasks[0].nodes[0].note,'记录原文');
    await p.reload();await p.locator('.node-title').waitFor();
    assert.equal(await p.locator('[data-brief21-key="editing:description"]').inputValue(),'Enter 保存的背景');
    assert.deepEqual(errors,[]);
    console.log('editing-contract: brief Enter/Shift+Enter/IME/failure/Esc; rename failure/cancel; inline legacy record redraw/cancel; root/child draft exclusivity; disk/reload passed');
  }catch(error){
    if(output){
      await p.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
      const detail=await p.evaluate(()=>{
        const target=document.querySelector('.node-title[data-node-id="n"]');
        if(!target)return {targetMissing:true};
        const box=target.getBoundingClientRect(),style=getComputedStyle(target),row=target.closest('.flow-row');
        return {box:{x:box.x,y:box.y,width:box.width,height:box.height},pointerEvents:style.pointerEvents,
          opacity:style.opacity,display:style.display,rowHovered:row.matches(':hover'),rowFocused:row.matches(':focus-within'),
          hitStack:document.elementsFromPoint(box.x+box.width/2,box.y+box.height/2).slice(0,8).map(el=>({tag:el.tagName,class:el.className,nodeId:el.dataset.nodeId}))};
      }).catch(failure=>({diagnosticError:failure.message}));
      await fs.writeFile(path.join(output,'failure.json'),JSON.stringify(detail,null,2));
    }
    throw error;
  }finally{await h.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
