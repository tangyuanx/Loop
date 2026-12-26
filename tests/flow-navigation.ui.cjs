const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository, resizeRepositoryWindow, task} = require('./electron-ui-helpers.cjs');
const {minimizeTaskInfo,openFlowOptions} = require('./workbench-helpers.cjs');
const {observeFlowDraftClosure} = require('./flow-draft-helpers.cjs');

const diagnosticScenario = process.env.LOOP_FLOW_DRAFT_SCENARIO;
const stamp = new Date().toISOString();
const node = (id, children = [], fields = {}) => ({id, title:id, status:'todo', updatedAt:stamp, children, ...fields});
const deepTitle=i=>`第 ${i+1} 层：分析问题的上下文、处理步骤与验证结果，这是用于检查长标题换行和路径省略的内容。`;
let deep = node('deep-15',[],{title:deepTitle(15)});
for (let i=14;i>=0;i--) deep = node('deep-'+i,[deep],{title:deepTitle(i)});
const long = Array.from({length:12},(_,i)=>`第${i+1}行：完整保留中英文 content、换行和分析结论。`).join('\n\n');

(async()=>{
  const h=await launchRepository({activeTaskId:'flow',uiPreferences:{lastSeenAppVersion:'0.2.116'},tasks:[task('flow',{history:[['昨天','已有任务记录']],nodes:[
    node('long',[],{conclusion:long}),deep,node('branch-b',diagnosticScenario?[]:[node('b-child')]),
    node('done-parent',[node('unfinished-child')],{status:'done',collapsed:true}),
    node('review-parent',[node('review-child',[],{status:'review'})],{status:'done'}),
    ...Array.from({length:1000},(_,i)=>node('bulk-'+i)),
  ]}),task('empty')]},'flow-navigation');
  const {app,page:p,errors,profile}=h;
  app.on('console', message => {
    if (message.text().startsWith('FLOW_DRAFT_IPC ')) console.log(message.text());
  });
  p.on('console', message => {
    if (message.text().startsWith('FLOW_DRAFT_TRACE ')) console.log(message.text());
  });
  const row=id=>p.locator(`.flow-row[data-node-id="${id}"]`);
  const title=id=>p.locator(`.node-title[data-node-id="${id}"]`);
  const nav=p.locator('[data-flow-breadcrumb]');
  const bar=p.locator('.flow-pathbar');
  const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const resize=async (width,height)=>{
    const geometry=await resizeRepositoryWindow(app,p,width,height);
    console.log('Native flow test window: '+JSON.stringify(geometry));
  };
  const go=async id=>{
    await title(id).click();
    await p.waitForFunction(id=>state.selectedNodeId===id,id);
  };
  const shot=async name=>{if(process.env.LOOP_REVIEW_OUTPUT){await fs.mkdir(process.env.LOOP_REVIEW_OUTPUT,{recursive:true});await p.screenshot({path:path.join(process.env.LOOP_REVIEW_OUTPUT,name+'.png')});}};
  const saveChildDraft = async redraw => {
    await go('branch-b');
    await p.keyboard.press('Shift+Enter');
    const draft = p.locator('[data-shell-node-draft]');
    const nodeCount = await p.evaluate(() => shellNodeList(shellActiveTask()).length);
    const created = await draft.getAttribute('data-node-id');
    await app.evaluate(({ ipcMain }, id) => {
      const channel = 'task-data:write';
      const original = ipcMain._invokeHandlers.get(channel);
      if (!original) throw new Error('Missing production task-data write handler');
      const seek = (nodes = []) => nodes.find(node => node.id === id)
        ?? nodes.map(node => seek(node.children)).find(Boolean);
      const summarize = payload => {
        const task = payload?.tasks?.find(task => task.id === 'flow');
        const node = seek(task?.nodes);
        return node && { id: node.id, parentId: node.parentId, title: node.title };
      };
      globalThis.flowDraftIpcReceipts = [];
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload, revision) => {
        const submitted = summarize(payload);
        if (!submitted) return original(event, payload, revision);
        console.log('FLOW_DRAFT_IPC ' + JSON.stringify({ phase: 'request', submitted }));
        try {
          const reply = await original(event, payload, revision);
          globalThis.flowDraftIpcReceipts.push(submitted);
          console.log('FLOW_DRAFT_IPC ' + JSON.stringify({ phase: 'response', submitted, saved: summarize(reply) }));
          return reply;
        } catch (error) {
          console.log('FLOW_DRAFT_IPC ' + JSON.stringify({ phase: 'error', submitted, error: error.message }));
          throw error;
        }
      });
    }, created);
    await p.evaluate(id => {
      const original = document.querySelector('[data-shell-node-draft]');
      const inputData = element => element && ({
        tag: element.tagName, nodeId: element.dataset.nodeId, connected: element.isConnected,
        draft: element.matches('[data-shell-node-draft]'), same: element === original,
        committing: element.dataset.committing, invalid: element.getAttribute('aria-invalid'),
        value: element.matches('[data-shell-node-draft]') ? element.value : undefined,
      });
      globalThis.traceFlowDraft = (phase, details) => console.log('FLOW_DRAFT_TRACE ' + JSON.stringify({
        time: Math.round(performance.now()), phase, details, taskId: shellActiveTask()?.id,
        activeNodeId: state.selectedNodeId, stateDraft: state.focusNodeTitleId, pane: state.taskPane,
        draftModelTitle: findNode(shellActiveTask()?.nodes || [], id)?.title,
        draft: inputData(document.querySelector('[data-shell-node-draft]')), original: inputData(original),
        active: inputData(document.activeElement), hasFocus: document.hasFocus(), visibility: document.visibilityState,
        saveInFlight, queued: Boolean(pendingPayload), saveTimer, localSaveOutcome, localSaveError, renderViewportEpoch,
      }));
      for (const name of ['keydown', 'input', 'focus', 'blur', 'compositionstart', 'compositionend']) {
        document.addEventListener(name, event => {
          if (event.target !== original && !event.target.matches?.('[data-shell-node-draft]')) return;
          traceFlowDraft(name, { target: inputData(event.target), key: event.key, keyCode: event.keyCode,
            isComposing: event.isComposing, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
            trusted: event.isTrusted, inputType: event.inputType });
        }, true);
      }
      const commit = shellCommitNodeDraft;
      shellCommitNodeDraft = (...args) => {
        traceFlowDraft('commit-enter', args);
        try { return commit(...args); }
        finally { traceFlowDraft('commit-exit'); }
      };
      const persist = shellPersistInput;
      shellPersistInput = async (...args) => {
        if (!args[0].matches('[data-shell-node-draft]')) return persist(...args);
        traceFlowDraft('persist-enter', { input: inputData(args[0]) });
        const result = await persist(...args);
        traceFlowDraft('persist-exit', { input: inputData(args[0]), result });
        return result;
      };
      traceFlowDraft('before-fill');
    }, created);
    await draft.fill('键盘新建的下级');
    await draft.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
    assert.equal(await draft.count(), 1);
    // A workspace redraw while the real write is pending must not discard the save's editor.
    if (redraw) await p.evaluate(() => {
      const write = flushSave;
      const gate = new Promise(resolve => {
        globalThis.finishFlowDraftWrite = () => { flushSave = write; resolve(); };
      });
      flushSave = async () => {
        traceFlowDraft('write-await-gate');
        await gate;
        traceFlowDraft('write-start');
        const result = await write();
        traceFlowDraft('write-end', { result });
        return result;
      };
    });
    assert.equal(await draft.evaluate(input => input === document.activeElement), true);
    const directClosure = redraw ? null : await observeFlowDraftClosure(p);
    await p.keyboard.press('ControlOrMeta+Enter');
    if (redraw) {
      await p.locator('[data-shell-node-draft][data-committing]').waitFor();
      await p.evaluate(() => {
        traceFlowDraft('before-redraw');
        retainedRegionMarkup.delete('workspace');
        render();
        traceFlowDraft('after-redraw');
      });
    }
    const closure = directClosure || await observeFlowDraftClosure(p);
    if (redraw) await p.evaluate(() => globalThis.finishFlowDraftWrite());
    try {
      assert.equal(await closure.evaluate(({ closed }) => closed), true, 'the saved draft must detach');
    } catch (error) {
      const fixture = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
      console.log('FLOW_DRAFT_TRACE disk', JSON.stringify(fixture.tasks.find(task=>task.id==='flow')?.nodes.find(node=>node.id==='branch-b')));
      let timer;
      try {
        await Promise.race([
          p.evaluate(() => traceFlowDraft('timeout')).catch(traceError => console.log('Trace snapshot failed', traceError.message)),
          new Promise(resolve => { timer = setTimeout(() => { console.log('Trace snapshot did not return'); resolve(); }, 2500); }),
        ]);
      } finally { clearTimeout(timer); }
      throw error;
    } finally { await closure.dispose(); }
    await p.evaluate(() => traceFlowDraft('draft-detached'));
    assert.equal(await p.evaluate(() => shellNodeList(shellActiveTask()).length), nodeCount);
    assert.equal(await p.evaluate(id => findNode(shellActiveTask().nodes, id).parentId, created), 'branch-b');
    assert.equal(await title(created).getAttribute('aria-pressed'), 'true');
    const savedFlow = JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8')).tasks.find(task=>task.id==='flow');
    const savedChild = savedFlow.nodes.find(node=>node.id==='branch-b').children.find(node=>node.id===created);
    assert.equal(savedChild?.title,'键盘新建的下级');
    const receipts = await app.evaluate(() => globalThis.flowDraftIpcReceipts);
    assert.ok(receipts.some(receipt => receipt.id === created && receipt.title === savedChild.title
      && receipt.parentId === 'branch-b'), 'the original main-process storage handler returned for the saved child');
    assert.equal(await title(created).evaluate(element => document.activeElement === element), true);
    return created;
  };
  try{
    const guide = p.locator('[data-feature-guide-card="quick-force-complete"]');
    await guide.getByRole('button', { name: '关闭新功能提示' }).click();
    await guide.waitFor({ state: 'detached' });
    await resize(1280,850);
    await minimizeTaskInfo(p); await nav.waitFor({state:'attached'}); await settle();
    if (diagnosticScenario) {
      assert.ok(['direct', 'redraw'].includes(diagnosticScenario));
      console.log('FLOW_DRAFT_SCENARIO ' + diagnosticScenario);
      await saveChildDraft(diagnosticScenario === 'redraw');
      assert.deepEqual(errors,[]);
      console.log('PASS targeted flow draft ' + diagnosticScenario);
      return;
    }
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
    await p.locator('#flow-locator-query').fill('待确认');
    await p.locator('#flow-locator-query').press('Enter');
    await p.waitForFunction(() => state.selectedNodeId === 'review-child' &&
      Boolean(document.querySelector('.flow-row[data-node-id="review-child"]')?.classList.contains('jump-flash')));
    await checkPinned();
    await bar.getByRole('button',{name:'全部',exact:true}).click();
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
    await bar.getByRole('button',{name:'复制路径'}).click();
    await p.getByText('已复制节点路径',{exact:true}).waitFor();
    const copied = hidden ? await p.evaluate(() => globalThis.flowNavigationClipboard)
      : await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.ok(copied.includes('2 '+deepTitle(0))&&copied.includes(' / 2.1.1 '+deepTitle(2)));
    await p.locator('[data-flow-nav-overflow]').click();
    assert.equal(await p.locator('.flow-navigation-menu [data-flow-nav-id]').count(),16);
    await p.locator('.flow-navigation-menu [data-flow-nav-id="deep-6"]').press('Enter');
    await p.waitForFunction(()=>!shellOverlayIsOpen() && document.activeElement?.dataset.nodeId==='deep-6');
    assert.equal(await nav.getAttribute('data-current-node'),'deep-6');

    await go('deep-15');
    await bar.getByRole('button',{name:'专注分支'}).click();
    assert.equal(await p.evaluate(()=>state.flowFocusBranchNodeId),'deep-14');
    assert.equal(await p.locator('.flow-row').count(),2);
    assert.match(await row('deep-14').locator('.node-gutter-zone').getAttribute('title'),/2(?:\.1){14}/);
    await bar.getByRole('button',{name:'退出分支'}).click();
    assert.equal(await row('branch-b').count(),1);
    await bar.getByRole('button',{name:'专注分支'}).click();
    await bar.getByRole('button',{name:'全部',exact:true}).click();
    assert.equal(await row('branch-b').count(),1);
    assert.equal(await nav.getAttribute('data-current-node'),'');
    assert.deepEqual(await p.evaluate(()=>shellActiveTask().nodes),original);

    // Scroll and ordinary selection retain the actual tree and editing controls.
    await go('long'); await row('long').locator('.node-conclusion-text').dblclick();
    const editor=p.locator('[data-shell-node-conclusion]');
    await editor.fill(long+'\n未提交的草稿');
    await p.evaluate(()=>{globalThis.__flowEditor=document.querySelector('[data-shell-node-conclusion]');globalThis.__flowTree=document.querySelector('.flow-tree');document.querySelector('[data-processing-flow-scroll]').scrollTop=2500;});
    await settle();
    assert.equal(await nav.isVisible(),false);
    assert.equal(await p.evaluate(()=>document.querySelector('.flow-tree')===__flowTree&&document.querySelector('[data-shell-node-conclusion]')===__flowEditor),true);
    assert.equal(await editor.inputValue(),long+'\n未提交的草稿');
    await editor.press('Escape'); await editor.waitFor({state:'detached'});
    await p.evaluate(()=>{document.querySelector('[data-processing-flow-scroll]').scrollTop=8000;});
    const before=await scroll.evaluate(el=>el.scrollTop);
    await p.evaluate(()=>{render();render();render();}); await settle();
    assert.ok(Math.abs(await scroll.evaluate(el=>el.scrollTop)-before)<2);
    await go('bulk-400');
    await p.evaluate(()=>{globalThis.__selectionTree=document.querySelector('.flow-tree');globalThis.__selectionTop=document.querySelector('[data-processing-flow-scroll]').scrollTop;});
    await title('bulk-401').evaluate(el=>el.click());
    assert.ok(await p.evaluate(()=>document.querySelector('.flow-tree')===__selectionTree&&document.querySelector('[data-processing-flow-scroll]').scrollTop===__selectionTop));
    assert.equal(await p.evaluate(() => state.selectedNodeId),'bulk-401');

    await title('b-child').dblclick();
    const rename=p.locator('[data-shell-node-rename]');await rename.fill('改名后的子节点');await rename.press('Enter');await rename.waitFor({state:'detached'});
    await go('b-child');assert.match(await nav.innerText(),/改名后的子节点/);
    await p.evaluate(()=>action({action:'move-node',nodeId:'b-child',direction:'out'}));await settle();
    await go('b-child');assert.doesNotMatch(await nav.innerText(),/branch-b/);
    await p.evaluate(()=>{const t=shellActiveTask();t.nodes=removeNode(t.nodes,'b-child');state.selectedNodeId='';render();});
    assert.doesNotMatch(await nav.innerText(),/改名后的子节点/);

    // Node shortcuts act on the selection only after the input has finished.
    const created = await saveChildDraft(true);
    await p.keyboard.press('e');
    const name = p.locator('[data-shell-node-rename]');
    await name.fill('未提交的标题'); await name.press('Escape');
    assert.equal(await title(created).textContent(), '键盘新建的下级');
    await p.keyboard.press('Enter'); await draft.waitFor();
    await draft.press('Backspace'); await draft.waitFor({ state: 'detached' });
    assert.equal(await p.evaluate(() => document.activeElement.dataset.nodeId), created);
    await p.keyboard.press('Space');
    await p.waitForFunction(id => findNode(shellActiveTask().nodes, id).status === 'done' && !shellStatusSaving, created);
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
    await p.locator('.workspace-feedback').filter({hasText:'已移动节点'}).locator('[data-recovery26="undo"]').click();
    await p.waitForFunction(({ id, index }) => shellActiveTask().nodes[index].id === id, { id: created, index: originalIndex });
    await title(created).click();
    const next = await p.evaluate(id => shellVisibleFlowTitles()[shellVisibleFlowTitles().findIndex(el => el.dataset.nodeId === id) + 1].dataset.nodeId, created);
    await p.keyboard.press('Delete');
    await row(created).waitFor({ state: 'detached' });
    assert.equal(await p.evaluate(() => document.activeElement.dataset.nodeId), next);
    await p.locator('[data-recovery26="undo"]').click();
    await row(created).waitFor();
    await p.evaluate(id => { shellActiveTask().nodes = removeNode(shellActiveTask().nodes, id); render(); }, created);

    // Hidden completed ancestors are navigable without deleting their history.
    await (await openFlowOptions(p)).getByRole('button',{name:'待处理'}).click();await go('unfinished-child');
    assert.equal(await p.getByRole('button',{name:/处理流视图.*待处理/}).isVisible(),true);
    assert.match(await nav.innerText(),/done-parent/);
    await nav.locator('[data-flow-nav-id="done-parent"]').click();await settle();
    await row('done-parent').waitFor();
    assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'done-parent').status),'done');

    await p.locator('[data-action="exit-flow-reveal"]').click();
    await (await openFlowOptions(p)).getByRole('button',{name:'仅待确认'}).click();
    // Keep review content above and below the target so the path is visible and can reach the reading line.
    await p.evaluate(()=>{
      const nodes=shellActiveTask().nodes;
      findNode(nodes,'long').status='review';
      for(const item of nodes.filter(item=>item.id.startsWith('bulk-')).slice(0,30)) item.status='review';
      render();
    });
    await settle();
    await go('review-child');
    await nav.locator('[data-flow-nav-id="review-parent"]').click();
    await p.waitForFunction(()=>document.activeElement?.dataset.nodeId==='review-parent');
    const reviewFilter=(await openFlowOptions(p)).getByRole('button',{name:'仅待确认'});
    assert.equal(await reviewFilter.getAttribute('aria-pressed'),'true','showing a completed ancestor preserves an unrelated review filter');
    await p.getByRole('dialog',{name:'处理流视图'}).getByRole('button',{name:'全部',exact:true}).click();
    assert.equal(await p.getByRole('button',{name:'处理流视图 · 全部',exact:true}).isVisible(),true);
    const statusAction=(await openFlowOptions(p)).getByRole('button',{name:'节点状态记录'});
    await statusAction.focus();
    await p.keyboard.press('Enter');
    await p.getByRole('dialog',{name:'节点状态记录'}).waitFor();
    assert.equal(await p.getByRole('dialog',{name:'处理流视图'}).count(),0);
    assert.ok(await p.locator('.flow-status-history .task-history-item').count()>1000);
    assert.match(await p.locator('.flow-status-history').innerText(),/已完成/);
    await p.keyboard.press('Escape');await p.waitForFunction(()=>!shellOverlayIsOpen());
    assert.equal(await optionsButton.evaluate(el=>el===document.activeElement),true);
    await p.locator('[data-action="switch-task-pane"][data-pane="history"]').click();
    assert.match(await p.locator('.task-activity-pane').innerText(),/已有任务记录/);
    assert.equal(await p.evaluate(()=>shellFlowNavigationRuntime),null);
    await p.locator('[data-action="switch-task-pane"][data-pane="flow"]').click();

    for(const theme of ['light','dark'])for(const width of [1280,1024]){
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
        await p.locator(`.pane-tab[data-pane="${pane}"]`).click({trial:true});
      }
      await p.locator('[data-resource-action="task-add"]').click({trial:true});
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
    await bar.getByRole('button',{name:'专注分支'}).click();
    await p.evaluate(()=>{state.activeTaskId='empty';state.selectedNodeId='';render();});await settle();
    assert.equal(await p.evaluate(()=>state.flowFocusBranchNodeId),'');
    assert.equal(await bar.count(),0,'an empty flow leaves the path bar hidden');
    await p.getByRole('button',{name:'添加节点',exact:true}).click();
    const firstDraft=p.locator('[data-shell-node-draft]');
    assert.equal(await bar.count(),0,'an unsaved first node leaves the path bar hidden');
    await firstDraft.fill('新的起点');
    await firstDraft.press('ControlOrMeta+Enter');
    await p.getByRole('button',{name:'新的起点',exact:true}).waitFor();
    assert.equal(await bar.isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('PASS flow navigation: full conclusions; scroll paths/keyboard/overflow; live edits/tree changes; filtered ancestors; state records; draft and viewport continuity; 16 levels/1000 nodes; light/dark/minimum width/large type.');
  }catch(error){await shot('failure');throw error;}finally{await h.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
