// Actual Electron regression for the approved compact processing outline.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository, resizeRepositoryWindow, task} = require('./electron-ui-helpers.cjs');
const {minimizeTaskInfo,openFlowOptions} = require('./workbench-helpers.cjs');
// A visible macOS window is constrained by the hosted desktop's work area.
// Keep the real BrowserWindow off screen so both exact layouts fit.
if (process.platform === 'darwin') process.env.LOOP_UI_TEST_HIDDEN = '1';
const longTitle = '已完成的长标题：保留父子关系、配置字段、解析过程和验证结果。'.repeat(7);
const oldNote = '旧浮窗中的完整记录。\n\n第二段证据与验证过程必须保留。';
const longText = ('完整结论、分析证据和验证结果。'.repeat(8) + '\n').repeat(5);
const conclusionHint = '可在节点右侧添加结论，双击结论可修改。';
(async () => {
  const run = await launchRepository({tasks:[task('outline',{title:'处理流极简验收',nodes:[
    {id:'parent',title:'父节点',status:'todo',conclusion:'阶段结论',note:oldNote,children:[
      {id:'complete',title:longTitle,status:'done',conclusion:longText,children:[]},
      {id:'review',title:'待确认节点',status:'todo',note:'待确认的已有记录',children:[]},
    ]},
    {id:'blank',title:'没有结论的节点',status:'todo',children:[]},
  ]})]},'flow-outline');
  const {app,page,errors,profile}=run;
  const title=id=>page.locator(`.node-title[data-node-id="${id}"]`);
  const row=id=>page.locator(`.flow-row[data-node-id="${id}"]`);
  const scroll=page.locator('[data-processing-flow-scroll]');
  const text=id=>row(id).locator('.node-conclusion-text');
  const field=page.locator('[data-shell-node-conclusion]');
  const model=id=>page.evaluate(id=>structuredClone(findNode(shellActiveTask().nodes,id)),id);
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const openNodeMenu=async (id)=>{
    const target=title(id);
    await target.evaluate(el=>el.scrollIntoView({block:'nearest',behavior:'instant'}));
    // Let hover-driven layout and the resulting scroll settle before a
    // menu that dismisses itself on scrolling is opened.
    await target.hover();
    await settle();
    await target.click({button:'right'});
    return page.locator('.node-context-menu');
  };
  const selectNodeMenuItem=async (menu,id,name)=>{
    const item=menu.getByRole('menuitem',{name,exact:true});
    assert.equal(await item.getAttribute('data-node-id'),id);
    await item.click();
  };
  const saveEnter=async locator=>{await locator.press('Enter');await locator.waitFor({state:'detached'});};
  const shot=async name=>{if(process.env.LOOP_REVIEW_OUTPUT){await fs.mkdir(process.env.LOOP_REVIEW_OUTPUT,{recursive:true});await page.screenshot({path:path.join(process.env.LOOP_REVIEW_OUTPUT,name+'.png')});}};
  try {
    await page.locator('.flow-scroll').waitFor();
    for (const [width, height, inset] of [[1440, 900, 32], [1024, 680, 16]]) {
      const size = await resizeRepositoryWindow(app, page, width, height);
      assert.deepEqual(size.nativeSize, [width, height]);
      assert.deepEqual(size.viewport, [width, height]);
      await page.mouse.move(5, 5);
      await settle();
      const layout = await page.locator('.flow-pane').evaluate(pane => {
        const scroll = pane.querySelector('.flow-scroll');
        const start = scroll.getBoundingClientRect().left;
        const rect = (id, part) => pane.querySelector(`.flow-row[data-node-id="${id}"] ${part}`).getBoundingClientRect();
        const x = (id, part) => rect(id, part).left - start;
        const guide = getComputedStyle(pane.querySelector('.flow-children'), '::before');
        const empty = rect('blank', '.collapse.empty');
        const ring = rect('parent', '.st-dot');
        const grip = rect('parent', '.node-gutter-zone');
        const actions = rect('parent', '.flow-row-actions');
        return {
          width: pane.clientWidth, overflow: scroll.scrollWidth - scroll.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          parent: x('parent', '.node-status'), leaf: x('blank', '.node-status'),
          ringLefts: ['parent', 'blank'].map(id => x(id, '.st-dot')),
          indent: x('complete', '.node-status') - x('parent', '.node-status'),
          title: x('parent', '.node-title'), conclusion: x('parent', '.flow-conclusion'),
          add: pane.querySelector('.add-node').getBoundingClientRect().left - start,
          collapse: x('parent', '.collapse'), empty: [empty.width, empty.height],
          grips: ['parent', 'blank'].map(id => x(id, '.node-gutter-zone')),
          trailingGrip: grip.left >= actions.right && grip.right <= start + scroll.clientWidth,
          ring: [ring.width, ring.height], guide: [guide.left, guide.borderLeftWidth, guide.borderLeftColor],
        };
      });
      console.log('Flow geometry', width, layout);
      assert.equal(layout.overflow, 0);
      assert.equal(layout.pageOverflow, 0);
      assert.equal(layout.indent, layout.width <= 440 ? 12 : layout.width <= 600 ? 16 : 20);
      assert.deepEqual([layout.parent, layout.leaf, layout.add, layout.title, layout.conclusion], [inset, inset, inset, inset + 24, inset + 24]);
      assert.deepEqual(layout.ringLefts, [inset, inset]);
      assert.deepEqual(layout.ring, [14, 14]);
      assert.equal(layout.collapse, inset === 32 ? 13 : 0);
      assert.deepEqual(layout.empty, [0, 0]);
      if (inset === 32) assert.deepEqual(layout.grips, [1, 13]);
      else {
        assert.equal(layout.grips[1], 0);
        assert.ok(layout.trailingGrip);
        await row('parent').locator('.node-gutter-zone').hover();
        await row('parent').locator('button.collapse').click();
        await row('complete').waitFor({ state: 'hidden' });
        await row('parent').locator('button.collapse').click();
        await row('complete').waitFor();
      }
      assert.deepEqual(layout.guide.slice(0, 2), [layout.ring[0] / 2 + 'px', '1px']);
      assert.notEqual(layout.guide[2], 'rgba(0, 0, 0, 0)');
    }
    await resizeRepositoryWindow(app, page, 1280, 900);
    await minimizeTaskInfo(page);
    // Neither canceling nor saving a new node displays the removed teaching toast.
    await page.locator('.add-node').click();await page.locator('[data-shell-node-draft]').press('Escape');
    assert.equal(await page.getByText(conclusionHint,{exact:true}).count(),0);
    await page.locator('.add-node').click();await page.locator('[data-shell-node-draft]').fill('首次新建');await page.locator('[data-shell-node-draft]').press('Enter');
    await page.getByRole('button',{name:'首次新建',exact:true}).waitFor();
    assert.equal(await page.getByText(conclusionHint,{exact:true}).count(),0);
    await page.evaluate(()=>flushSave());await page.reload();await page.locator('.flow-scroll').waitFor();await minimizeTaskInfo(page);
    await page.locator('.add-node').click();
    const singleDraft=page.locator('[data-shell-node-draft]');
    await singleDraft.fill('第二次新建');
    await singleDraft.press('ControlOrMeta+Enter');
    await singleDraft.waitFor({state:'detached'});
    await page.getByRole('button',{name:'第二次新建',exact:true}).waitFor();
    assert.equal(await page.getByText(conclusionHint,{exact:true}).count(),0);
    assert.equal(await page.locator('.flow-row .node-add,.flow-node-actions,.flow-column-head,.conclusion-expand').count(),0);
    assert.equal(await row('blank').locator('.node-conclusion-text').count(),0);
    // Both input methods preserve descendants throughout the three-state cycle.
    const children = (await model('parent')).children;
    const status = row('parent').locator('.node-status');
    const expectStatus = async (id, expected) => {
      await row(id).locator(`.node-status.${expected}`).waitFor();
      assert.equal((await model(id)).status, expected);
    };
    await status.click();
    await expectStatus('parent', 'review');
    await status.click();
    await expectStatus('parent', 'done');
    await status.click();
    await expectStatus('parent', 'todo');
    assert.equal(await page.locator('.status-menu').count(), 0);
    await status.press('Space');
    await expectStatus('parent', 'review');
    await status.press('Space');
    await expectStatus('parent', 'done');
    await status.press('Space');
    await expectStatus('parent', 'todo');
    assert.deepEqual((await model('parent')).children, children);
    await row('review').locator('.node-status').click({ modifiers: ['Shift'] });
    const statusMenu = page.getByRole('menu', { name: '选择节点状态' });
    await statusMenu.getByRole('menuitemradio', { name: /^待确认/ }).click();
    await expectStatus('review', 'review');
    await title('parent').click();assert.equal(await page.locator('.node-record-window').count(),0);
    // Right-click creation delegates to the production hierarchy code.
    const compactSize=await resizeRepositoryWindow(app,page,1280,680);
    assert.deepEqual(compactSize.viewport,[1280,680]);
    if (await page.locator('#brief21-flow-toggle[aria-expanded="false"]').count()) {
      await page.locator('#brief21-flow-toggle').click();
    }
    await selectNodeMenuItem(await openNodeMenu('blank'),'blank','添加子节点');
    const childDraft=page.locator('[data-shell-node-draft]');
    await childDraft.fill('真实子节点');
    const childId=await childDraft.getAttribute('data-node-id');
    await childDraft.press('Enter');
    await title(childId).waitFor();
    await page.waitForFunction(id=>{
      const next=document.querySelector('[data-shell-node-draft]');
      return next && next.dataset.nodeId!==id && next.value==='';
    },childId);
    const child=(await model('blank')).children[0];
    assert.equal(child.title,'真实子节点');
    assert.equal(await title(child.id).innerText(),'真实子节点');
    const draftScrollTop=await scroll.evaluate(el=>{
      el.scrollTop=el.scrollHeight;
      return el.scrollTop;
    });
    const conclusionMenu=await openNodeMenu('blank');
    await conclusionMenu.waitFor();
    await childDraft.waitFor({state:'detached'});
    const settledScrollTop=await scroll.evaluate(el=>el.scrollTop);
    assert.ok(draftScrollTop > 0 && settledScrollTop < draftScrollTop,'dismissing the blank draft clamps the viewport scroll position');
    assert.equal(await conclusionMenu.getAttribute('aria-label'),'没有结论的节点的操作');
    await selectNodeMenuItem(conclusionMenu,'blank','添加结论');
    await field.fill('右键添加的结论');await saveEnter(field);
    assert.equal((await model('blank')).conclusion,'右键添加的结论');
    const scrollMenu=await openNodeMenu('blank');
    await scrollMenu.waitFor();
    const scrollTop=await scroll.evaluate(el=>el.scrollTop);
    const bounds=await scroll.boundingBox();
    await page.mouse.move(bounds.x+5,bounds.y+bounds.height/2);
    await page.mouse.wheel(0,scrollTop>0 ? -180 : 180);
    await page.waitForFunction(top=>document.querySelector('[data-processing-flow-scroll]').scrollTop!==top,scrollTop);
    await scrollMenu.waitFor({state:'detached'});
    console.log('Compact viewport:',compactSize,'draft scroll clamp:',draftScrollTop,'→',settledScrollTop,'then ordinary wheel dismissed the next menu');
    await resizeRepositoryWindow(app,page,1280,900);
    // Legacy records are visible, editable and cancel restores both fields.
    await text('parent').dblclick({delay:70});assert.ok((await field.inputValue()).includes(oldNote));
    const original=await model('parent');await field.fill('不保存的结论');await field.press('Escape');assert.deepEqual(await model('parent'),{...original,updatedAt:(await model('parent')).updatedAt});
    await text('parent').dblclick({delay:70});const merged=await field.inputValue();await field.fill(merged+'\n保存后的新内容');await saveEnter(field);
    assert.equal((await model('parent')).note,'');assert.ok((await model('parent')).conclusion.includes(oldNote));
    // Visible title editor and automatic height at multiple widths/themes.
    await title('parent').dblclick({delay:70});const rename=page.locator('[data-shell-node-rename]');await rename.waitFor();
    assert.equal(await rename.inputValue(),'父节点');assert.ok(await rename.evaluate(el=>el.getBoundingClientRect().width)>100);
    await rename.fill('父节点已改名');await saveEnter(rename);assert.equal((await model('parent')).title,'父节点已改名');
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{state.theme=theme;render();},theme);await settle();
      await title('complete').click();await page.keyboard.press('n');await field.waitFor();
      await field.fill(longText+'\n新增换行\n最后一行完整显示');await settle();
      const geometry=await field.evaluate(el=>{const s=getComputedStyle(el);return{fits:el.scrollHeight<=el.clientHeight+1,width:el.getBoundingClientRect().width,outline:s.outlineStyle,shadow:s.boxShadow};});
      assert.ok(geometry.fits);assert.ok(geometry.width>100);assert.equal(geometry.outline,'none');
      await shot('outline-edit-'+theme);await field.press('Escape');
    }
    // Completed titles and conclusions retain separate reading controls.
    await page.reload();await page.locator('.flow-scroll').waitFor();await minimizeTaskInfo(page);
    await page.mouse.move(20,20);await settle();
    const compact = await title('complete').evaluate(el => el.clientHeight);
    const fold = row('complete').locator('.nnote-fold');
    assert.ok(compact < 30);
    assert.equal(await fold.evaluate(el => getComputedStyle(el.querySelector('.nf-txt')).whiteSpace), 'nowrap');
    await title('complete').hover();assert.ok(await title('complete').evaluate(el=>el.clientHeight)>compact);
    await fold.click();await text('complete').waitFor();
    await row('complete').getByRole('button', { name: '收起', exact: true }).click();
    await fold.waitFor();await shot('outline-reading');
    // Filtering preserves ancestors and the actual data tree.
    const before=await page.evaluate(()=>structuredClone(shellActiveTask().nodes));
    await (await openFlowOptions(page)).getByRole('button',{name:"仅待确认"}).click();assert.equal(await row('review').count(),1);assert.equal(await row('parent').count(),1);assert.equal(await row('blank').count(),0);
    assert.deepEqual(await page.evaluate(()=>shellActiveTask().nodes),before);await (await openFlowOptions(page)).getByRole('button',{name:"全部"}).click();
    await page.evaluate(()=>flushSave());const disk=JSON.parse(await fs.readFile(path.join(profile,'task-data.json'),'utf8'));
    assert.equal(await page.locator('.workspace-toast').filter({hasText:'可在节点右侧添加结论'}).count(),0);assert.equal(disk.tasks[0].nodes[0].children[1].status,'review');
    await page.reload();await page.locator('.flow-scroll').waitFor();assert.ok((await model('parent')).conclusion.includes('保存后的新内容'));assert.equal((await model('review')).status, 'review');
    const reloadedParent=await model('blank');
    assert.equal(reloadedParent.children[0].id,child.id);
    assert.equal(reloadedParent.children[0].title,'真实子节点');
    assert.equal(reloadedParent.conclusion,'右键添加的结论');
    assert.deepEqual(errors,[]);
    console.log('PASS: compact outline, completion toggle, persistent review from the status menu, legacy records, no first-node hint, real children, double-click editors, save/cancel, automatic height, light/dark focus and completed single-line/hover/pinned reading.');
  } catch(error){await shot('outline-failure');throw error;} finally {await run.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
