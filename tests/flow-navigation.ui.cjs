const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository, resizeRepositoryWindow, task} = require('./electron-ui-helpers.cjs');
const {clickWorkspaceControl,minimizeTaskInfo,openFlowOptions} = require('./workbench-helpers.cjs');
const {observeFlowElement} = require('./flow-draft-helpers.cjs');

const scale = process.argv.includes('--scale');
const bulkCount = scale ? 1000 : 40;
const stamp = new Date().toISOString();
const node = (id, children = [], fields = {}) => ({id, title:id, status:'todo', updatedAt:stamp, children, ...fields});
const deepTitle=i=>`第 ${i+1} 层：分析问题的上下文、处理步骤与验证结果，这是用于检查长标题换行和路径省略的内容。`;
let deep = node('deep-15',[],{title:deepTitle(15)});
for (let i=14;i>=0;i--) deep = node('deep-'+i,[deep],{title:deepTitle(i)});
const long = Array.from({length:12},(_,i)=>`第${i+1}行：完整保留中英文 content、换行和分析结论。`).join('\n\n');

(async()=>{
  const h=await launchRepository({activeTaskId:'flow',uiPreferences:{lastSeenAppVersion:'0.2.116'},tasks:[task('flow',{history:[['昨天','已有任务记录']],nodes:[
    node('long',[],{conclusion:long}),deep,node('branch-b',[node('b-child')]),
    node('done-parent',[node('unfinished-child')],{status:'done',collapsed:true}),
    node('review-parent',[node('review-child',[],{status:'review'})],{status:'done'}),
    ...Array.from({length:bulkCount},(_,i)=>node('bulk-'+i)),
  ]}),task('empty')]},'flow-navigation');
  const {app,page:p,errors,profile}=h;
  const row=id=>p.locator(`.flow-row[data-node-id="${id}"]`);
  const title=id=>p.locator(`.node-title[data-node-id="${id}"]`);
  const nav=p.locator('[data-flow-breadcrumb]');
  const bar=p.locator('.flow-pathbar');
  const click=(locator,options)=>clickWorkspaceControl(p,locator,options);
  const pressFocused=async (locator,key)=>{
    assert.equal(await locator.evaluate(element=>element===document.activeElement),true);
    await p.keyboard.press(key);
  };
  const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const resize=async (width,height)=>{
    const geometry=await resizeRepositoryWindow(app,p,width,height);
    console.log('Native flow test window: '+JSON.stringify(geometry));
  };
  const go=async id=>{
    await click(title(id));
    await p.waitForFunction(id=>state.selectedNodeId===id,id);
  };
  const selectFlowView=async (dialog,name)=>{
    await click(dialog.getByRole('button',{name,exact:true}));
    await dialog.waitFor({state:'hidden'});
    await p.getByRole('button',{name:`处理流视图 · ${name}`,exact:true}).waitFor();
  };
  const shot=async name=>{if(process.env.LOOP_REVIEW_OUTPUT){await fs.mkdir(process.env.LOOP_REVIEW_OUTPUT,{recursive:true});await p.screenshot({path:path.join(process.env.LOOP_REVIEW_OUTPUT,name+'.png')});}};
  try{
    if (process.env.LOOP_REVIEW_OUTPUT) {
      p.on('console',message=>{
        if(message.text().startsWith('Flow input ')) console.log(message.text());
      });
      await p.evaluate(()=>{
        for(const type of ['pointerup','keydown']) window.addEventListener(type,event=>{
          if(!event.isTrusted) return;
          const target=event.target.closest('button,input,textarea');
          if(target) console.log('Flow input '+JSON.stringify({type,key:event.key,action:target.dataset.action,
            pathAction:target.dataset.flowPathAction,nodeId:target.dataset.nodeId,id:target.id,selected:state.selectedNodeId}));
        },true);
      });
    }
    const guide = p.locator('[data-feature-guide-card="quick-force-complete"]');
    await click(guide.getByRole('button', { name: '关闭新功能提示' }));
    await guide.waitFor({ state: 'detached' });
    await resize(1280,850);
    await minimizeTaskInfo(p); await nav.waitFor({state:'attached'}); await settle();
    const scroll=p.locator('[data-processing-flow-scroll]');
    const optionsButton=p.locator('[data-action="open-flow-options"]');
    const progress=p.locator('.pane-tab[data-pane="flow"] .pane-count');
    const tools=p.locator('.flow-toolbar .flow-tools');
    assert.equal(await nav.isVisible(),false);
    assert.equal(await progress.count(),0);
    assert.deepEqual(await tools.locator(':scope > button').evaluateAll(buttons=>buttons.map(button=>button.dataset.action)),['open-flow-options','set-all-nodes-collapsed','add-root-node']);
    assert.equal(await p.locator('.flow-line-number').count(),0);
    const checkPinned=async()=>{
      const geometry=await p.evaluate(()=>{
        const pathbar=document.querySelector('.flow-pathbar'),tabs=document.querySelector('.tabs-bar'),scroll=document.querySelector('[data-processing-flow-scroll]');
        const rect=pathbar.getBoundingClientRect();
        return {top:rect.top,bottom:tabs.getBoundingClientRect().bottom,height:rect.height,scrollTop:scroll.getBoundingClientRect().top,position:getComputedStyle(pathbar).position};
      });
      assert.equal(geometry.height,34);
      assert.equal(geometry.position,'sticky');
      assert.ok(geometry.top>=geometry.scrollTop-0.5,JSON.stringify(geometry));
    };
    const original=await p.evaluate(()=>structuredClone(shellActiveTask().nodes));
    await p.keyboard.press('ControlOrMeta+f');
    const search=p.locator('#flow-locator-query');
    await search.fill('待确认');
    const flash=await observeFlowElement(p,'.flow-row[data-node-id="review-child"].jump-flash');
    try {
      await pressFocused(search,'Enter');
      assert.equal(await flash.evaluate(({matched})=>matched),true,'the search result must flash');
    } finally { await flash.dispose(); }
    assert.deepEqual(await title('review-child').evaluate(element=>({
      selected:state.selectedNodeId, focused:element===document.activeElement,
    })),{selected:'review-child',focused:true});
    console.log('Flow search selected and focused the flashed node.');
    await checkPinned();
    await click(bar.getByRole('button',{name:'全部',exact:true}));
    assert.equal(await nav.isVisible(),false);

    const conclusion=row('long').locator('.node-conclusion-preview');
    assert.equal(await conclusion.innerText(),long);
    assert.ok(await conclusion.evaluate(el=>el.clientHeight>=parseFloat(getComputedStyle(el).lineHeight)*11));
    assert.equal(await conclusion.evaluate(el=>el.scrollHeight<=el.clientHeight+1),true);
    await go('deep-15');
    const currentLabel=nav.locator('[aria-current="location"]');
    assert.equal(await currentLabel.getAttribute('title'),deepTitle(15));
    assert.equal(await nav.locator('[data-flow-nav-id]').count(),3);
    assert.match(await nav.locator('[data-flow-nav-id="deep-0"]').getAttribute('aria-label'),/^2 /);
    const hidden = process.env.LOOP_UI_TEST_HIDDEN === '1';
    if (hidden) await p.evaluate(() => {
      navigator.clipboard.writeText = async text => { globalThis.flowNavigationClipboard = text; };
    });
    await click(bar.getByRole('button',{name:'复制路径'}));
    await p.getByText('已复制节点路径',{exact:true}).waitFor();
    const copied = hidden ? await p.evaluate(() => globalThis.flowNavigationClipboard)
      : await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.ok(copied.includes('2 '+deepTitle(0))&&copied.includes(' / 2.1.1 '+deepTitle(2)));
    await click(p.locator('[data-flow-nav-overflow]'));
    const overflowMenu=p.locator('.flow-navigation-menu');
    await overflowMenu.waitFor();
    assert.equal(await overflowMenu.locator('[data-flow-nav-id]').count(),16);
    const overflowAncestor=overflowMenu.locator('[data-flow-nav-id="deep-6"]');
    await overflowAncestor.focus();
    await pressFocused(overflowAncestor,'Enter');
    await p.waitForFunction(()=>!shellOverlayIsOpen() && document.activeElement?.dataset.nodeId==='deep-6');
    assert.equal(await nav.getAttribute('data-current-node'),'deep-6');

    await go('deep-15');
    await click(bar.getByRole('button',{name:'专注分支'}));
    assert.equal(await p.evaluate(()=>state.flowFocusBranchNodeId),'deep-14');
    assert.equal(await p.locator('.flow-row').count(),2);
    assert.match(await row('deep-14').locator('.node-gutter-zone').getAttribute('title'),/2(?:\.1){14}/);
    await click(bar.getByRole('button',{name:'退出分支'}));
    assert.equal(await row('branch-b').count(),1);
    await click(bar.getByRole('button',{name:'专注分支'}));
    await click(bar.getByRole('button',{name:'全部',exact:true}));
    assert.equal(await row('branch-b').count(),1);
    assert.equal(await nav.getAttribute('data-current-node'),'');
    assert.deepEqual(await p.evaluate(()=>shellActiveTask().nodes),original);

    // Scroll and ordinary selection retain the actual tree and editing controls.
    await go('long'); await click(row('long').locator('.node-conclusion-text'),{clickCount:2});
    const editor=p.locator('[data-shell-node-conclusion]');
    await editor.fill(long+'\n未提交的草稿');
    await p.evaluate(()=>{globalThis.__flowEditor=document.querySelector('[data-shell-node-conclusion]');globalThis.__flowTree=document.querySelector('.flow-tree');document.querySelector('[data-processing-flow-scroll]').scrollTop=2500;});
    await settle();
    assert.equal(await nav.isVisible(),false);
    assert.equal(await p.evaluate(()=>document.querySelector('.flow-tree')===__flowTree&&document.querySelector('[data-shell-node-conclusion]')===__flowEditor),true);
    assert.equal(await editor.inputValue(),long+'\n未提交的草稿');
    await editor.focus(); await pressFocused(editor,'Escape'); await editor.waitFor({state:'detached'});
    await p.evaluate(()=>{document.querySelector('[data-processing-flow-scroll]').scrollTop=8000;});
    const before=await scroll.evaluate(el=>el.scrollTop);
    await p.evaluate(()=>{render();render();render();}); await settle();
    assert.ok(Math.abs(await scroll.evaluate(el=>el.scrollTop)-before)<2);
    const index = scale ? 400 : 20;
    await go('bulk-' + index);
    const adjacentTitle=title('bulk-' + (index + 1));
    await adjacentTitle.scrollIntoViewIfNeeded();
    await p.evaluate(()=>{globalThis.__selectionTree=document.querySelector('.flow-tree');globalThis.__selectionTop=document.querySelector('[data-processing-flow-scroll]').scrollTop;});
    await click(adjacentTitle);
    assert.ok(await p.evaluate(()=>document.querySelector('.flow-tree')===__selectionTree&&document.querySelector('[data-processing-flow-scroll]').scrollTop===__selectionTop));
    assert.equal(await p.evaluate(() => state.selectedNodeId),'bulk-' + (index + 1));

    if (!scale) {
      await click(title('b-child'),{clickCount:2});
      const rename=p.locator('[data-shell-node-rename]');await rename.fill('改名后的子节点');await pressFocused(rename,'Enter');await rename.waitFor({state:'detached'});
      await go('b-child');assert.match(await nav.innerText(),/改名后的子节点/);
      await p.evaluate(()=>action({action:'move-node',nodeId:'b-child',direction:'out'}));await settle();
      await go('b-child');assert.doesNotMatch(await nav.innerText(),/branch-b/);
      await p.evaluate(()=>{const t=shellActiveTask();t.nodes=removeNode(t.nodes,'b-child');state.selectedNodeId='';render();});
      assert.doesNotMatch(await nav.innerText(),/改名后的子节点/);

      // Node shortcuts act on the selection only after the input has finished.
      await go('branch-b');
      await p.keyboard.press('Shift+Enter');
      const draft = p.locator('[data-shell-node-draft]');
      const nodeCount = await p.evaluate(() => shellNodeList(shellActiveTask()).length);
      const created = await draft.getAttribute('data-node-id');
      await draft.fill('键盘新建的下级');
      await draft.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
      assert.equal(await draft.count(), 1);
      // A workspace redraw while the real write is pending must not discard the save's editor.
      await p.evaluate(() => {
        const write = flushSave;
        const gate = new Promise(resolve => {
          globalThis.finishFlowDraftWrite = () => { flushSave = write; resolve(); };
        });
        flushSave = async () => { await gate; return write(); };
      });
      await pressFocused(draft,'ControlOrMeta+Enter');
      await p.locator('[data-shell-node-draft][data-committing]').waitFor();
      await p.evaluate(() => {
        retainedRegionMarkup.delete('workspace');
        render();
      });
      const closure = await observeFlowElement(p,'[data-shell-node-draft]',{absent:true});
      try {
        await p.evaluate(() => globalThis.finishFlowDraftWrite());
        assert.equal(await closure.evaluate(({ matched }) => matched), true, 'the saved draft must detach');
      } finally { await closure.dispose(); }
      assert.equal(await draft.count(), 0);
      assert.equal(await p.evaluate(() => shellNodeList(shellActiveTask()).length), nodeCount);
      assert.equal(await p.evaluate(id => findNode(shellActiveTask().nodes, id).parentId, created), 'branch-b');
      assert.equal(await title(created).getAttribute('aria-pressed'), 'true');
      assert.equal(await title(created).evaluate(button => button === document.activeElement), true);
      const savedFlow = JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8')).tasks.find(task=>task.id==='flow');
      const savedChild = savedFlow.nodes.find(node=>node.id==='branch-b').children.find(node=>node.id===created);
      assert.equal(savedChild?.title,'键盘新建的下级');
      console.log('Flow draft saved, detached and focused at the new node.');
      await p.keyboard.press('e');
      const name = p.locator('[data-shell-node-rename]');
      await name.fill('未提交的标题'); await pressFocused(name,'Escape');
      assert.equal(await title(created).textContent(), '键盘新建的下级');
      await p.keyboard.press('Enter'); await draft.waitFor();
      await pressFocused(draft,'Backspace'); await draft.waitFor({ state: 'detached' });
      assert.equal(await p.evaluate(() => document.activeElement.dataset.nodeId), created);
      // Subscribe before delivering the key. The receipt appears only after the
      // write succeeds. A slow synchronous redraw must not race a second poll.
      const completion = await observeFlowElement(p, '[data-action="undo-flow-status"]', {
        host: '[data-workspace-status]',
      });
      try {
        const start = performance.now();
        await pressFocused(title(created), 'Space');
        assert.equal(await completion.evaluate(({ matched }) => matched), true, 'node completion must be acknowledged');
        console.log('Flow completion receipt in ' + Math.round(performance.now() - start) + ' ms');
      } finally { await completion.dispose(); }
      assert.equal(await p.evaluate(id => findNode(shellActiveTask().nodes, id).status === 'done' && !shellStatusSaving, created), true);
      const completed = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
      assert.equal(completed.tasks.find(task => task.id === 'flow').nodes.find(node => node.id === 'branch-b')
        .children.find(node => node.id === created).status, 'done');
      await p.keyboard.press('ArrowLeft');
      assert.equal(await p.evaluate(() => state.selectedNodeId), 'branch-b');
      await p.keyboard.press('ArrowRight');
      assert.equal(await p.evaluate(() => state.selectedNodeId), created);
      await p.keyboard.press('Shift+Tab');
      const originalIndex = await p.evaluate(id => shellActiveTask().nodes.findIndex(node => node.id === id), created);
      // Both moves offer Undo, but only after the disk acknowledges each move.
      assert.equal(await p.evaluate(()=>flushSave()),true);
      const previousUndo=await p.evaluateHandle(()=>recovery26Undo);
      await p.keyboard.press('Alt+ArrowUp');
      assert.equal(await p.evaluate(id => shellActiveTask().nodes.findIndex(node => node.id === id), created), originalIndex - 1);
      await p.waitForFunction(previous=>Boolean(recovery26Undo)&&recovery26Undo!==previous,previousUndo);
      await previousUndo.dispose();
      const undo = async (button, message) => {
        const receipt = await observeFlowElement(p,'.workspace-feedback-message > span',{
          host:'[data-workspace-status]',text:message,
        });
        try {
          // Undo stays on this page. The app reports success after the write.
          await click(button);
          assert.equal(await receipt.evaluate(({ matched }) => matched), true, message);
        } finally { await receipt.dispose(); }
      };
      const persistedNodeAtOriginalIndex = async () => {
        const data = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
        return data.tasks.find(task => task.id === 'flow').nodes[originalIndex]?.id;
      };
      const moveUndo = p.locator('.workspace-feedback').filter({hasText:'已移动节点'}).locator('[data-recovery26="undo"]');
      await undo(moveUndo, '已撤销节点移动');
      assert.equal(await p.evaluate(index => shellActiveTask().nodes[index]?.id, originalIndex), created);
      assert.equal(await persistedNodeAtOriginalIndex(), created);
      console.log('Flow move undo restored the original position in memory and on disk.');
      await click(title(created));
      const next = await p.evaluate(id => shellVisibleFlowTitles()[shellVisibleFlowTitles().findIndex(el => el.dataset.nodeId === id) + 1].dataset.nodeId, created);
      await p.keyboard.press('Delete');
      await row(created).waitFor({ state: 'detached' });
      assert.equal(await p.evaluate(() => document.activeElement.dataset.nodeId), next);
      await undo(p.locator('[data-recovery26="undo"]'), '节点已恢复');
      await row(created).waitFor();
      assert.equal(await persistedNodeAtOriginalIndex(), created);
      await p.evaluate(id => { shellActiveTask().nodes = removeNode(shellActiveTask().nodes, id); render(); }, created);

    }

    // Hidden completed ancestors are navigable without deleting their history.
    await selectFlowView(await openFlowOptions(p),'待处理');
    await go('unfinished-child');
    assert.equal(await p.getByRole('button',{name:/处理流视图.*待处理/}).isVisible(),true);
    assert.match(await nav.innerText(),/done-parent/);
    await click(nav.locator('[data-flow-nav-id="done-parent"]'));await settle();
    await row('done-parent').waitFor();
    assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'done-parent').status),'done');

    const exitReveal=p.locator('[data-action="exit-flow-reveal"]');
    await click(p.locator('.navigation [data-action="toggle-settings"]'));
    await p.locator('.topbar [data-action="close-settings"]').waitFor();
    await p.keyboard.press('Escape');
    assert.ok(await exitReveal.isVisible(), 'Escape closes settings before leaving the revealed ancestor');
    assert.equal(await p.evaluate(()=>state.selectedNodeId),'done-parent');
    await click(exitReveal);
    await exitReveal.waitFor({state:'detached'});
    await selectFlowView(await openFlowOptions(p),'仅待确认');
    // Keep review content above and below the target so the path is visible and can reach the reading line.
    await p.evaluate(()=>{
      const nodes=shellActiveTask().nodes;
      findNode(nodes,'long').status='review';
      for(const item of nodes.filter(item=>item.id.startsWith('bulk-')).slice(0,30)) item.status='review';
      render();
    });
    await settle();
    await go('review-child');
    await click(nav.locator('[data-flow-nav-id="review-parent"]'));
    await p.waitForFunction(()=>document.activeElement?.dataset.nodeId==='review-parent');
    const flowOptions=await openFlowOptions(p);
    const reviewFilter=flowOptions.getByRole('button',{name:'仅待确认'});
    assert.equal(await reviewFilter.getAttribute('aria-pressed'),'true','showing a completed ancestor preserves an unrelated review filter');
    await selectFlowView(flowOptions,'全部');
    assert.equal(await p.getByRole('button',{name:'处理流视图 · 全部',exact:true}).isVisible(),true);
    const statusAction=(await openFlowOptions(p)).getByRole('button',{name:'节点状态记录'});
    await statusAction.focus();
    await pressFocused(statusAction,'Enter');
    const statusDialog=p.getByRole('dialog',{name:'节点状态记录'});
    await statusDialog.waitFor();
    assert.equal(await p.getByRole('dialog',{name:'处理流视图'}).count(),0);
    assert.ok(await p.locator('.flow-status-history .task-history-item').count()>bulkCount);
    assert.match(await p.locator('.flow-status-history').innerText(),/已完成/);
    await p.keyboard.press('Escape');
    await statusDialog.waitFor({state:'detached'});
    assert.equal(await p.evaluate(()=>shellOverlayIsOpen()),false);
    assert.equal(await optionsButton.evaluate(el=>el===document.activeElement),true);
    console.log('Flow filters preserved the ancestor path and status history restored focus.');
    await click(p.locator('[data-action="switch-task-pane"][data-pane="history"]'));
    const history=p.locator('.task-activity-pane');
    await history.getByText('已有任务记录',{exact:true}).first().waitFor();
    assert.match(await history.innerText(),/已有任务记录/);
    assert.equal(await p.evaluate(()=>shellFlowNavigationRuntime),null);
    await click(p.locator('[data-action="switch-task-pane"][data-pane="flow"]'));
    await p.locator('.pane-tab[data-pane="flow"][aria-pressed="true"]').waitFor();
    await nav.waitFor({state:'attached'});

    if (scale) for(const theme of ['light','dark'])for(const width of [1280,1024]){
      await p.evaluate(theme=>{state.theme=theme;state.fontScale='largest';render();},theme);
      await resize(width,720);
      await minimizeTaskInfo(p);await go('deep-15');await settle();
      const geometry=await p.evaluate(()=>{
        const scroll=document.querySelector('[data-processing-flow-scroll]'),bar=document.querySelector('.flow-pathbar'),nav=document.querySelector('[data-flow-breadcrumb]');
        const title=document.querySelector('.node-title[data-node-id="deep-15"]');
        return {viewport:scroll.clientWidth,content:scroll.scrollWidth,title:title.clientWidth,bar:bar.getBoundingClientRect().height,barFits:bar.scrollWidth<=bar.clientWidth+1,navFits:nav.scrollWidth<=nav.clientWidth+1,bodyFits:document.documentElement.scrollWidth<=innerWidth,offset:getComputedStyle(title.closest('.flow-item')).getPropertyValue('--node-offset')};
      });
      assert.ok(geometry.title>=200&&geometry.bodyFits&&geometry.barFits&&geometry.navFits,JSON.stringify(geometry));
      assert.ok(geometry.content<=Math.max(geometry.viewport,460),JSON.stringify(geometry));
      assert.equal(await nav.locator('button[aria-current] .fp-txt').evaluate(el=>getComputedStyle(el).textOverflow),'ellipsis');
      await checkPinned();
      for(const pane of ['flow','history']){
        await p.locator(`.pane-tab[data-pane="${pane}"]`).click({trial:true,noWaitAfter:true});
      }
      await p.locator('[data-resource-action="task-add"]').click({trial:true,noWaitAfter:true});
      await p.locator('[data-flow-nav-overflow]').focus();
      await p.keyboard.press('Tab');await p.keyboard.press('Shift+Tab');
      const focus=await p.locator('[data-flow-nav-overflow]').evaluate(el=>({shadow:getComputedStyle(el).boxShadow,outline:getComputedStyle(el).outlineStyle}));
      assert.ok(focus.shadow!=='none'||focus.outline!=='none','neutral keyboard focus remains visible');
      await shot(`flow-${theme}-${width}`);
    }
    await p.evaluate(async()=>{save();await flushSave();});
    const disk=JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8'));
    assert.equal(disk.uiPreferences.seenFeatureGuides['quick-force-complete'].reason, 'dismissed');
    assert.ok(disk.tasks[0].history.some(entry=>entry[1]==='已有任务记录'));
    assert.equal(disk.tasks[0].nodes.find(n=>n.id==='long').conclusion,long);
    await go('deep-15');
    await click(bar.getByRole('button',{name:'专注分支'}));
    await p.evaluate(()=>{state.activeTaskId='empty';state.selectedNodeId='';render();});await settle();
    assert.equal(await p.evaluate(()=>state.flowFocusBranchNodeId),'');
    assert.equal(await bar.count(),0,'an empty flow leaves the path bar hidden');
    await click(p.getByRole('button',{name:'添加节点',exact:true}));
    const firstDraft=p.locator('[data-shell-node-draft]');
    assert.equal(await bar.count(),0,'an unsaved first node leaves the path bar hidden');
    await firstDraft.fill('新的起点');
    await pressFocused(firstDraft,'ControlOrMeta+Enter');
    await p.getByRole('button',{name:'新的起点',exact:true}).waitFor();
    assert.equal(await bar.isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('PASS flow navigation: ' + (scale ? '1000 nodes, filters, history and viewport geometry' : 'keyboard, editing, persistence and undo'));
  }catch(error){
    if (process.env.LOOP_REVIEW_OUTPUT) {
      await p.evaluate(()=>({selected:state.selectedNodeId,draft:state.focusNodeTitleId,pane:state.taskPane,
        pathHidden:document.querySelector('.flow-pathbar')?.hidden,focus:document.activeElement?.dataset,
      })).then(snapshot=>console.log('Flow failure state',JSON.stringify(snapshot))).catch(()=>{});
    }
    await shot('failure').catch(screenshotError=>console.error('Could not capture the failure screenshot:',screenshotError.message));
    throw error;
  }finally{await h.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
