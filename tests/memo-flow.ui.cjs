const assert = require('node:assert/strict');
const {launchRepository,task} = require('./electron-ui-helpers.cjs');
(async()=>{
 const legacy={id:'custom_legacy',name:'历史状态',color:'#81735e'};
 const red={id:'custom_red_review',name:' 待确认 ',color:'#b6402e'};
 const h=await launchRepository({activeTaskId:'flow',nodeStates:[legacy,red],tasks:[task('flow',{conclusion:'任务结论',nodes:[
  {id:'parent',title:'父节点',status:'todo',conclusion:'节点结论',children:[{id:'child',title:'子节点',status:'custom_legacy',note:'历史记录',children:[]},
    {id:'waiting',title:'旧版待确认',status:red.id,note:'复核记录',children:[]}]}
 ]})]},'memo-flow');
 const p=h.page;
 const status=p.locator('.node-status[data-node-id="parent"]');
 try{
  await status.waitFor();
  assert.equal(await p.locator('[data-flow-column-resizer],.flow-column-head,.flow-node-actions,.node-add').count(),0);
  assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'child').parentId),'parent');
  const collapse=p.locator('[data-action="toggle-node-collapse"][data-node-id="parent"]');
  await collapse.click();await p.waitForFunction(()=>findNode(shellActiveTask().nodes,'parent').collapsed);
  await collapse.click();await p.waitForFunction(()=>!findNode(shellActiveTask().nodes,'parent').collapsed);
  assert.deepEqual(await p.evaluate(()=>state.nodeStates),[legacy]);
  const waiting=p.locator('.node-status[data-node-id="waiting"]');
  await waiting.waitFor();
  assert.ok(await waiting.evaluate(el=>el.matches('.review:not(.custom-status)')));
  for (const theme of ['light','dark']) {
    await p.evaluate(theme=>{state.theme=theme;render();},theme);
    await p.locator('.node-title[data-node-id="waiting"]').click({button:'right'});
    await p.locator('.node-context-menu [data-action="open-node-status"]').click();
    const menu=p.getByRole('menu',{name:'选择节点状态'});
    assert.deepEqual(await menu.locator('[data-status]').evaluateAll(items=>items.map(item=>item.dataset.status)),['todo','review','done',legacy.id]);
    const review=menu.getByRole('menuitemradio',{name:/^待确认/});
    assert.equal(await review.count(),1);
    assert.equal(await review.getAttribute('aria-checked'),'true');
    assert.equal(await review.locator('small').innerText(),'等待确认或外部反馈');
    const colors=await review.locator('.node-status-chip').evaluate(el=>{
      const css=getComputedStyle(el);
      return [css.getPropertyValue('--node-status-color'),css.color,css.backgroundColor];
    });
    assert.deepEqual(colors, theme==='light'
      ? ['#c0a23a','rgb(141, 116, 35)','rgba(216, 187, 82, 0.15)']
      : ['#c0a23a','rgb(222, 198, 107)','rgba(222, 198, 107, 0.14)']);
    await p.keyboard.press('Escape');
  }
  const custom=p.locator('.node-status[data-node-id="child"]');
  await custom.click();
  await p.locator('.node-status.done[data-node-id="child"]').waitFor();
  await p.locator('[data-action="undo-flow-status"]').click();
  await p.locator('.node-status.custom_legacy[data-node-id="child"]').waitFor();
  // Keyboard activation follows the same three-state cycle as pointer input.
  const waitStatus = value => p.waitForFunction(value => !shellStatusSaving && findNode(shellActiveTask().nodes, 'parent').status === value, value);
  await status.focus();
  for (const next of ['review','done','todo']) { await status.press('Space'); await waitStatus(next); }
  await status.click({modifiers:['Shift']});
  assert.equal(await p.getByRole('menuitemradio',{name:/历史状态/}).count(),1);
  await p.getByRole('menuitemradio',{name:/待确认/}).click(); await waitStatus('review');
  assert.equal(await p.evaluate(()=>taskCompletionBlocker(shellActiveTask())),'FLOW_INCOMPLETE');
  // Opening task settings must preserve existing custom states and records.
  await p.locator('[data-action="toggle-settings"]').click();
  await p.locator('[data-action="set-settings-page"][data-page="tasks"]').click();
  await p.locator('[data-current-settings=tasks] [data-settings-document]').getByRole('button',{name:'管理状态'}).waitFor();
  await p.locator('[data-action="workspace-back"]').click();
  await p.evaluate(()=>flushSave());await p.reload();await status.waitFor();
  assert.deepEqual(await p.evaluate(()=>state.nodeStates),[legacy]);
  assert.equal(await p.evaluate(()=>findNode(shellActiveTask().nodes,'child').status),'custom_legacy');
  assert.equal(await p.locator('.flow-row[data-node-id="child"] .node-conclusion-text').innerText(),'历史记录');
  assert.deepEqual(await p.evaluate(()=>{
    const {status,note}=findNode(shellActiveTask().nodes,'waiting');
    return {status,note};
  }),{status:'review',note:'复核记录'});
  assert.deepEqual(h.errors,[]);
  console.log('PASS memo flow: compact outline, real hierarchy/collapse, three-state keyboard cycle, migrated review and custom status undo, completion guard and legacy state/record preservation after reload.');
 }finally{await h.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
