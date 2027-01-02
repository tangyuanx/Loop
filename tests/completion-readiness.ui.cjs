// Exercise all completion dialogs and their destinations in a real Electron window.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository, task} = require('./electron-ui-helpers.cjs');
const {openFlowOptions} = require('./workbench-helpers.cjs');

const node = (id, title, order, status = 'done', children = []) => ({
  id, title, order, status, children, collapsed: children.length > 0,
});
const nodes = [
  node('more', '稍后补齐', 55, 'todo'),
  node('third', '记录验证环境', 45, 'todo'),
  node('parent', '请求行为回归', 33, 'done', [
    node('inner', '请求先后顺序', 2, 'done', [
      node('second', '复核超时后的缓存结果', 2, 'review'),
      node('pending', '验证迟到的旧响应会覆盖当前结果列表', 1, 'todo'),
    ]),
    node('done-child', '复现并记录请求顺序', 1),
  ]),
  node('focused', '与请求顺序无关的分支', 1, 'done', [node('focused-child', '已有验证', 1)]),
  ...Array.from({length: 64}, (_, index) => index + 1)
    .filter(order => ![1, 33, 45, 55].includes(order))
    .map(order => node(`done-${order}`, `已完成的检查项 ${order}`, order)),
];

(async () => {
  const h = await launchRepository({activeTaskId:'blocked', tasks:[
    task('blocked', {title:'修复搜索结果偶发回退并验证请求顺序', nodes}),
    task('other', {title:'另一任务', conclusion:'另一任务的结论'}),
    task('empty', {title:'只缺结论'}),
  ]}, 'completion-readiness');
  const {app, page:p, errors, profile} = h;
  const output = process.env.LOOP_REVIEW_OUTPUT;
  const dialog = p.locator('.journey17-ready');
  const primary = dialog.locator('.modal-f .primary');
  const dock = p.locator('.flow-float-dock');
  const flowScroll = p.locator('[data-processing-flow-scroll]');
  const options = p.locator('.flow-options-trigger');
  const row = id => flowScroll.locator(`.flow-row[data-node-id="${id}"]`);
  const renderedIds = () => flowScroll.locator('.flow-row[data-node-id]').evaluateAll(rows => rows.map(row => row.dataset.nodeId));
  const pendingIds = ['pending', 'second', 'third', 'more'];
  const ring = id => p.locator(`[data-complete-source="list"][data-task-id="${id}"]`);
  const complete = async id => {
    await p.locator(`[data-task-row="${id}"]`).hover();
    await ring(id).click();
  };
  const settle = () => p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const shot = async name => {
    if (output) { await fs.mkdir(output,{recursive:true}); await p.screenshot({path:path.join(output,name+'.png')}); }
  };
  const assertFocus = async locator => {
    await p.waitForFunction(() => document.activeElement?.matches('.journey17-ready .modal-f .primary'));
    assert.equal(await locator.evaluate(el => el === document.activeElement), true);
  };
  const assertDialog = async () => {
    await dialog.getByRole('heading', {name:"完成检查", exact:true}).waitFor();
    assert.deepEqual(await dialog.locator('.modal-f button').allTextContents(), ['取消', '直接完成']);
    assert.doesNotMatch(await dialog.innerText(), /Shift|长按|看演示|保留原有进度|已记录/);
    await assertFocus(primary);
    assert.equal(await dialog.evaluate(el => {
      const {x,y,width,height} = el.getBoundingClientRect();
      const footer = [...el.querySelectorAll('.modal-f button')].map(button => button.getBoundingClientRect().top);
      return width === 420 && Math.abs(x + width / 2 - innerWidth / 2) <= 1 && Math.abs(y + height / 2 - innerHeight / 2) <= 1
        && getComputedStyle(el).borderTopLeftRadius === '12px' && footer.every(top => top === footer[0]);
    }), true, 'the centered compact dialog keeps the footer buttons in one row');
    assert.equal(await p.locator('.workspace-feedback').filter({hasText:/在完成检查中/}).count(),0);
    assert.equal(await dialog.locator('.journey17-task-name span').evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap');
  };
  const watchJump = () => p.evaluate(() => {
    window.readinessObserver?.disconnect();
    window.recordFlashed = false;
    const record = '.node-record-window, [data-shell-node-record]';
    window.readinessObserver = new MutationObserver(changes => {
      if (changes.some(change => [...change.addedNodes].some(node =>
        node.nodeType === Node.ELEMENT_NODE && (node.matches(record) || node.querySelector(record))))) window.recordFlashed = true;
    });
    window.readinessObserver.observe(document.querySelector('#root'), {childList:true, subtree:true});
  });
  const assertPendingScope = async expected => {
    assert.equal(await options.getAttribute('aria-label'), '处理流视图 · 待处理');
    assert.equal(await options.isDisabled(), true, 'completion checks lock the pending filter');
    assert.equal(await dock.getByRole('status').innerText(), `完成检查 · 剩 ${expected.length} 项`);
    assert.deepEqual(await renderedIds(), expected, 'the view renders only unfinished nodes, across the entire tree');
  };
  const assertJump = async (id, expected, screenshot) => {
    await dialog.waitFor({state:'detached'});
    await row(id).and(p.locator('.jump-flash')).waitFor();
    await p.waitForFunction(id => document.activeElement?.matches(`.node-title[data-node-id="${id}"]`),id);
    const readView = id => {
      const pane = document.querySelector('[data-processing-flow-scroll]');
      const row = pane.querySelector(`.flow-row[data-node-id="${id}"]`);
      const viewport = pane.getBoundingClientRect();
      const line = row.getBoundingClientRect();
      const pinned = pane.querySelector('#flowPathbar').offsetHeight;
      return {
        top:pane.scrollTop, visible:line.top >= viewport.top + pinned && line.bottom <= viewport.bottom,
        centerError:Math.abs((line.top + line.bottom) / 2 - (viewport.top + viewport.bottom + pinned) / 2),
      };
    };
    await p.waitForFunction(({id}) => {
      const pane = document.querySelector('[data-processing-flow-scroll]');
      const row = pane.querySelector(`.flow-row[data-node-id="${id}"]`).getBoundingClientRect();
      const viewport = pane.getBoundingClientRect();
      return row.top >= viewport.top + pane.querySelector('#flowPathbar').offsetHeight - 1 && row.bottom <= viewport.bottom + 1;
    }, {id});
    // A fully visible row can still be partway through a smooth scroll.
    // Poll synchronously. A pending Promise is truthy even on a frame where
    // the eventual result is false. Only start sampling at the clamped target.
    await p.waitForFunction(id => {
      const pane = document.querySelector('[data-processing-flow-scroll]');
      const row = pane.querySelector(`.flow-row[data-node-id="${id}"]`);
      if (!row || [...pane.querySelectorAll('.flow-branch')].some(branch =>
        branch.getAnimations().some(animation => animation.playState === 'running'))) return false;
      const line = row.getBoundingClientRect();
      const viewport = pane.getBoundingClientRect();
      const pinned = pane.querySelector('#flowPathbar').offsetHeight;
      const target = pane.scrollTop + (line.top + line.bottom - viewport.top - viewport.bottom - pinned) / 2;
      const clamped = Math.max(0, Math.min(target, pane.scrollHeight - pane.clientHeight));
      return Math.abs(pane.scrollTop - clamped) < 1;
    }, id, {timeout: 3000});
    await p.waitForTimeout(230);
    if (screenshot) await shot(screenshot);
    const first = await p.evaluate(readView,id);
    await p.waitForTimeout(230);
    assert.deepEqual(await p.evaluate(readView,id), first,'the row position stays stable after deferred restores and branch transitions');
    assert.ok(first.visible, JSON.stringify(first));
    await assertPendingScope(expected);
    assert.equal(await row(id).locator('.node-title').getAttribute('aria-pressed'), 'true');
    if (id === 'pending' || id === 'second') {
      const crumbs = p.locator('[data-flow-breadcrumb]');
      assert.deepEqual(await crumbs.locator('[data-flow-nav-id]').evaluateAll(items => items.map(item => item.dataset.flowNavId)),
        ['parent', 'inner', id]);
      assert.equal(await crumbs.locator('[aria-current="location"]').getAttribute('data-flow-nav-id'), id);
    }
    assert.deepEqual(await p.evaluate(() => ({
      task:state.activeTaskId, pane:state.taskPane, node:state.selectedNodeId,
      closed:!state.calendarOpen && !state.reviewOpen && !state.settingsOpen && !state.trashOpen,
      collapsed:findNode(shellActiveTask().nodes,'parent').collapsed && findNode(shellActiveTask().nodes,'inner').collapsed,
      record:window.recordFlashed || Boolean(document.querySelector('.node-record-window')),
    })), {task:'blocked',pane:'flow',node:id,closed:true,collapsed:true,record:false});
    console.log('Visible pending node:',id,first);
  };
  try {
    const identity = await app.evaluate(({app}) => ({
      appPath:app.getAppPath(), profile:app.getPath('userData'), version:app.getVersion(), pid:process.pid,
    }));
    assert.equal(identity.appPath, path.resolve(__dirname,'..'));
    assert.equal(identity.profile, profile);
    console.log('Real Electron', identity);
    for (const theme of ['light','dark']) {
      const usesThreePlaneLight = theme === 'light' && ['darwin', 'win32'].includes(process.platform);
      await p.evaluate(theme => {
        state.theme=theme; state.journeyReceipt=null; state.activeTaskId='blocked';
        state.selectedNodeId=''; state.taskPane='flow';
        const task = shellActiveTask();
        task.conclusion='';
        for (const id of ['pending','third','more']) findNode(task.nodes,id).status='todo';
        findNode(task.nodes,'second').status='review';
        for (const id of ['parent','inner']) findNode(task.nodes,id).collapsed=true;
        shellReviewOnly=false; shellHideCompletedNodes=false;
        BRIEF21_EXPANDED.set('blocked',false); render();
      },theme);
      await settle();
      await p.locator('[data-processing-flow-scroll]').evaluate(view => { view.scrollTop=0; });
      if (usesThreePlaneLight) {
        for (const [selector, expected] of [
          ['.app > header.topbar', 'rgb(255, 255, 255)'],
          ['.app > .navigation', 'rgb(247, 247, 248)'],
          ['.app > .task-list-pane', 'rgb(251, 251, 252)'],
          ['.app > .workspace', 'rgb(255, 255, 255)'],
        ]) assert.equal(await p.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor), expected);
      }
      assert.equal(await p.locator('.flow-row[data-node-id="parent"]').evaluate(el =>
        el.getBoundingClientRect().top > el.closest('[data-processing-flow-scroll]').getBoundingClientRect().bottom),true);
      assert.equal(await p.locator('.flow-row[data-node-id="pending"]').count(),0);
      await complete('blocked');
      await assertDialog();
      assert.match(await dialog.innerText(), /处理结论（选填）\s*去写结论/);
      assert.match(await dialog.innerText(), /4 个未完成节点，直接完成将保留这些节点的进度。\s*33\.2\.1\s+验证迟到/);
      await shot(theme+'-both');
      await p.keyboard.press('Tab');
      assert.equal(await dialog.getByRole('button',{name:'关闭',exact:true}).evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Escape'); await settle();
      assert.equal(await ring('blocked').evaluate(el=>el===document.activeElement),true);
      await complete('blocked');
      await p.locator('.list-modal-backdrop').click({position:{x:10,y:50}});
      await settle();
      assert.equal(await dialog.count(),0);
      assert.equal(await ring('blocked').evaluate(el=>el===document.activeElement),true);
      await complete('blocked');
      await dialog.getByRole('button',{name:'去写结论',exact:true}).click(); await settle();
      assert.equal(await dialog.count(),0);
      const conclusion=p.locator('[data-brief21-key="blocked:conclusion"]');
      assert.equal(await conclusion.evaluate(el=>el===document.activeElement),true,'opens the collapsed brief and focuses the conclusion');
      await conclusion.fill('本任务的处理结论'); await conclusion.press('ControlOrMeta+Enter');
      await complete('blocked');
      await assertDialog();
      assert.deepEqual(await dialog.locator('.journey17-node').evaluateAll(rows => rows.map(row => row.dataset.nextNode)), ['pending','second','third']);
      assert.deepEqual(await dialog.locator('.journey17-node .journey17-number').allTextContents(), ['33.2.1','33.2.2','45']);
      assert.equal(await dialog.getByText('待确认',{exact:true}).count(),1);
      assert.equal(await dialog.getByText('另有 1 个未完成节点',{exact:true}).count(),1);
      await shot(theme+'-nodes');
      await watchJump();
      await dialog.getByRole('button',{name:'查看未完成节点'}).press('Enter');
      await assertJump('pending', pendingIds, theme+'-node-destination');
      const locate = p.locator('.flow-toolbar-add');
      await p.keyboard.press('ControlOrMeta+f');
      await p.locator('#flow-locator-query').fill('复现并记录请求顺序');
      const pendingView = () => p.evaluate(() => ({
        selected: state.selectedNodeId, top: document.querySelector('[data-processing-flow-scroll]').scrollTop,
      }));
      const beforeReveal = await pendingView();
      await p.locator('.flow-search .flow-result[data-node-id="done-child"]').click();
      await p.waitForFunction(() => document.activeElement?.matches('.node-title[data-node-id="done-child"]'));
      assert.equal(await row('done-child').isVisible(), true);
      assert.equal(await dock.getByRole('status').filter({hasText:'临时查看 · 已完成'}).count(), 1);
      await dock.getByRole('button', {name:'返回原视图', exact:true}).click();
      await row('done-child').waitFor({state:'detached'});
      await settle();
      await assertPendingScope(pendingIds);
      assert.deepEqual(await pendingView(), beforeReveal);
      assert.equal(await locate.evaluate(el => el === document.activeElement), true);
      await dock.getByRole('button', {name:'返回完成检查', exact:true}).click();
      await assertDialog();
      await p.keyboard.press('Escape');

      await p.evaluate(() => {
        state.selectedNodeId='';
        state.flowFocusBranchNodeId='focused';
        findNode(shellActiveTask().nodes,'parent').collapsed=true;
        findNode(shellActiveTask().nodes,'inner').collapsed=true;
        render();
      });
      const branchIds = await renderedIds();
      assert.deepEqual(branchIds, ['focused']);
      await complete('blocked');
      await watchJump();
      await dialog.locator('[data-next-node="second"]').click();
      await assertJump('second', pendingIds);
      assert.equal(await p.evaluate(()=>state.flowFocusBranchNodeId),'focused','pending temporarily browses outside the focused branch');
      const next = dock.getByRole('button', {name:'下一项', exact:true});
      for (const id of ['third', 'more', 'pending']) {
        await next.click();
        await assertJump(id, pendingIds);
      }
      await dock.getByRole('button', {name:'返回完成检查', exact:true}).click();
      await assertDialog();
      await p.keyboard.press('Escape');
      assert.deepEqual(await renderedIds(), branchIds, 'returning from completion restores the focused branch');
      assert.equal(await options.isEnabled(), true);
      assert.equal(await options.getAttribute('aria-label'), '处理流视图 · 全部');

      // Review filtering excludes the first todo node even when its review sibling is shown.
      await p.evaluate(() => { state.flowFocusBranchNodeId=''; render(); });
      const views = await openFlowOptions(p);
      await views.getByRole('button', {name:'仅待确认', exact:true}).click();
      assert.equal(await row('pending').count(), 0);
      assert.equal(await row('second').count(), 1);
      await complete('blocked');
      await watchJump();
      await dialog.getByRole('button',{name:'查看未完成节点'}).click();
      await assertJump('pending', pendingIds);
      assert.equal(await p.evaluate(()=>shellReviewOnly),true);
      await dock.getByRole('button', {name:'返回完成检查', exact:true}).click();
      await assertDialog();
      assert.equal(await options.getAttribute('aria-label'), '处理流视图 · 仅待确认');
      assert.equal(await options.isEnabled(), true);
      assert.equal(await row('pending').count(), 0);
      assert.equal(await row('second').count(), 1);
      await dialog.getByRole('button',{name:'查看未完成节点'}).click();
      await assertJump('pending', pendingIds);
      for (const [index, id] of pendingIds.entries()) {
        if (index === pendingIds.length - 1) {
          await next.click();
          await assertPendingScope([id]);
          assert.equal(await row(id).locator('.node-title').getAttribute('aria-pressed'), 'true', 'the sole remaining node stays selected');
        }
        if (id !== 'second') {
          await row(id).locator('.node-status.todo').click();
          await row(id).locator('.node-status.review').waitFor();
          await assertPendingScope(pendingIds.slice(index));
        }
        await row(id).locator('.node-status.review').click();
        await p.waitForFunction(id => !shellStatusSaving && findNode(shellActiveTask().nodes, id).status === 'done', id);
        await row(id).waitFor({state:'detached'});
        if (index + 1 < pendingIds.length) await assertPendingScope(pendingIds.slice(index + 1));
      }
      assert.deepEqual(await renderedIds(), []);
      assert.equal(await dock.getByRole('status').innerText(), '待处理已清零');
      assert.equal(await p.evaluate(()=>shellActiveTask().status), 'active', 'clearing pending nodes does not complete the task');
      if (theme === 'light') {
        await dock.getByRole('button', {name:'完成任务', exact:true}).click();
      } else {
        await dock.getByRole('button', {name:'查看完成检查', exact:true}).click();
        await dialog.getByRole('heading', {name:'完成检查', exact:true}).waitFor();
        await assertFocus(primary);
        await dialog.getByRole('button', {name:'直接完成', exact:true}).click();
      }
      await p.waitForFunction(()=>state.tasks.find(t=>t.id==='blocked').status==='done' && !pendingTaskCompletions.size);
      if (usesThreePlaneLight) {
        const muted = 'rgb(93, 96, 106)';
        assert.deepEqual(await p.locator('[data-task-row="blocked"].done .task-check-ring').evaluate(el => {
          const style = getComputedStyle(el);
          return [style.backgroundColor, style.borderTopColor, style.color];
        }), ['rgba(0, 0, 0, 0)', muted, muted]);
      }
      await p.locator('[data-journey17="undo"]').click(); await settle();
      assert.equal(await p.evaluate(()=>state.tasks.find(t=>t.id==='blocked').status),'active');
      assert.equal(await p.evaluate(()=>state.tasks.find(t=>t.id==='blocked').conclusion),'本任务的处理结论');

      // A prior receipt must never redirect readiness navigation to its task.
      await p.evaluate(()=>{
        state.activeTaskId='other'; state.selectedNodeId='';
        const empty = state.tasks.find(task=>task.id==='empty');
        empty.status='active'; empty.conclusion='';
        state.journeyReceipt={id:'other',kind:'created',date:loopTodayKey()}; render();
      });
      await complete('empty');
      await assertDialog();
      assert.match(await dialog.locator('.modal-b').innerText(),/只缺结论[\s\S]*选填/);
      await shot(theme+'-conclusion');
      await dialog.getByRole('button',{name:'去写结论',exact:true}).press('Space'); await settle();
      assert.equal(await p.evaluate(()=>state.activeTaskId),'empty');
      assert.equal(await p.locator('[data-brief21-key="empty:conclusion"]').evaluate(el=>el===document.activeElement),true);
      assert.equal(await p.locator('[data-brief21-key="empty:conclusion"]').inputValue(),'');
      assert.equal(await p.evaluate(()=>state.tasks.find(t=>t.id==='other').conclusion),'另一任务的结论');

      // The undo notice lives outside the workspace and reserves 48px below
      // the flow. Let its exit finish before measuring the next scenario.
      await p.locator('.workspace-toast .workspace-feedback').waitFor({state:'detached', timeout:8000});
    }

    for (const route of ['trashOpen','calendarOpen','reviewOpen','settingsOpen']) {
      await p.evaluate(route => {
        state.activeTaskId='other';
        state.taskPane='history';
        state[route]=true;
        const blocked = state.tasks.find(task=>task.id==='blocked');
        findNode(blocked.nodes,'pending').status='todo';
        findNode(blocked.nodes,'parent').collapsed=true;
        findNode(blocked.nodes,'inner').collapsed=true;
        render();
        return runTaskCompletion('blocked',{calendar:route==='calendarOpen'});
      },route);
      await watchJump();
      await dialog.getByRole('button',{name:'查看未完成节点'}).click();
      await assertJump('pending', ['pending']);
    }
    await p.evaluate(()=>{ markNodeStatus('blocked','pending','done'); save(); render(); });
    await p.locator('.task-select[data-task-id="empty"]').click();
    await p.locator('[data-brief21-key="empty:conclusion"]').fill('补齐后可完成');
    await complete('empty');
    await p.locator('[data-journey17="result"]').click(); await settle();
    assert.equal(await p.evaluate(()=>state.activeTaskId),'empty');
    assert.equal(await p.locator('[data-brief21-key="empty:conclusion"]').inputValue(),'补齐后可完成');
    await p.locator('[data-journey17="review"]').click();
    assert.equal(await p.evaluate(()=>state.reviewOpen),true);
    await p.evaluate(async()=>{save(); await flushSave();});
    const disk=JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8'));
    assert.equal(disk.tasks.find(t=>t.id==='empty').status,'done');
    assert.equal(disk.tasks.find(t=>t.id==='blocked').nodes[2].children[0].children[1].status,'done');
    if (process.env.LOOP_UI_TEST_HIDDEN === '1') assert.equal(await app.evaluate(({BrowserWindow}) =>
      BrowserWindow.getAllWindows().every(window=>!window.isVisible() && !window.isFocused())),true);
    assert.deepEqual(errors,[]);
    console.log('PASS all three readiness dialogs in light/dark, pending scope, next and wrap, temporary reveal and return, cross-workspace focus, stable scroll, undo and persistence.');
  } catch(error) {
    console.error('Readiness diagnostic:',await p.evaluate(()=>({task:state.activeTaskId,selectedNode:state.selectedNodeId,
      active:document.activeElement?.outerHTML.slice(0,500),overlay:document.querySelector('#overlay')?.innerHTML.slice(0,1000)})));
    await shot('failure');throw error;
  } finally {await h.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
