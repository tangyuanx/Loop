const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository, resizeRepositoryWindow, task} = require('./electron-ui-helpers.cjs');
const evidence = path.resolve(process.env.LOOP_HEADER_QA_DIR || '.local-review/header-layout-20261030/ui');
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

(async () => {
  await fs.mkdir(evidence, {recursive: true});
  const run = await launchRepository({activeTaskId:'main', taskGroups:[{id:'work', title:'项目工作', order:1}], tasks:[
    task('main', {title:'任务布局验证',groupId:'work',description:'保持背景和已有记录。',nodes:[{id:'node',title:'继续当前处理节点',note:'节点原始记录',children:[]}],notes:'# 项目笔记\n\n保留编辑历史。'}),
    task('other', {title:'另一项任务',order:2,status:'done',conclusion:'已复核'}),
    task('light', {title:'轻事项',order:3,kind:'light'}),
    task('quick', {title:'速记',order:4,captureSource:'today-widget',notes:'速记正文'}),
  ]}, 'header-layout');
  const {page, app, errors} = run;
  await page.emulateMedia({reducedMotion:'reduce'});
  const box = selector => page.locator(selector).boundingBox();
  const wb = require('./workbench-helpers.cjs');
  const toggleInfo = () => page.locator('[data-brief21-toggle]').click();
  const toggleList = page.locator('[data-action="toggle-task-list"]:visible');
  const toggleNav = page.locator('[data-action="toggle-nav"]:visible');
  try {
    await page.locator('.ws-task-head').waitFor();
    for (const theme of ['light','dark']) {
      await page.evaluate(theme => {state.theme=theme;state.taskPane='flow';state.settingsOpen=false;state.calendarOpen=false;state.reviewOpen=false;state.navCollapsed=false;state.taskListCollapsed=false;shellTaskInfoCollapsed.clear();render();}, theme);
      await settle(page);
      if(!await page.locator('[data-brief21-key="main:description"]').isVisible())await toggleInfo();
      const list=await box('.task-list-pane'), listHeader=await box('.shell-list-header'), listToggle=await toggleList.boundingBox();
      assert.equal(listHeader.x,list.x);assert.equal(listHeader.width,list.width);
      const titleLabel=await box('.list-heading-label');
      assert.ok(listToggle.x>=list.x && listToggle.x+listToggle.width<=titleLabel.x,'list toggle leads the list heading');
      const brand=await box('.brand'), navToggle=await toggleNav.boundingBox();
      assert.ok(navToggle.x>=brand.x && navToggle.x+navToggle.width<=brand.x+brand.width,'sidebar toggle belongs to the brand');
      assert.equal(await page.locator('.topbar [data-action="toggle-settings"],.topbar [data-action="toggle-task-done"]').count(),0);
      assert.equal(await page.locator('.topbar [data-action="toggle-task-group-select"]').count(),0);
      assert.equal(await page.locator('.ws-task-head .task-title').count(),1);
      assert.equal(await page.locator('.topbar .task-title').isVisible(),false);
      assert.equal(await page.locator('.ws-task-head .pdock').isVisible(),true);
      assert.ok(Math.abs(list.width-318)<1,'default task list width');
      assert.equal(await page.locator('.ws-task-head .brief').count(),1);
      const heading=await box('.ws-task-head'), tabs=await box('.task-work-main > .tabs-bar');
      assert.ok(heading.y+heading.height<=tabs.y+1);
      assert.equal(await page.locator('.task-info-card').isVisible(),false);
      const mainWidth=(await box('.task-work-main')).width;
      assert.equal(mainWidth,(await box('.workspace')).width,'details do not reserve a side column');
      await page.evaluate(()=>{appUpdateState={...appUpdateState,status:'available',availableVersion:'9.9.9'};refreshShellBrandUpdate();});
      assert.equal(await page.locator('.nav-bottom [data-action="open-update-panel"]').count(),1,'an available update appears next to settings');
      const surfaces=await page.evaluate(()=>['.navigation','.task-list-pane','.workspace'].map(selector=>getComputedStyle(document.querySelector(selector)).backgroundColor));
      assert.equal(new Set(surfaces).size,3,'navigation, list and task have distinct surfaces');
      assert.equal(await page.locator('.breadcrumb .shell-route-name').count(),0);
      // A task with a linked note uses the tab strip. The read-only group path
      // belongs to the task without linked resources.
      await page.locator('.task-unified-tabbar .task-flow-tab [role="tab"][aria-selected="true"]').click();
      assert.equal(await page.locator('#overlay .surface-popover').count(),0);
      await page.locator('.task-select[data-task-id="other"]').click();
      await page.locator('.shell-task-path').click();assert.equal(await page.locator('#overlay .surface-popover').count(),0);
      await page.locator('.task-select[data-task-id="main"]').click();
      await page.locator('.workspace[data-task-id="main"]').waitFor();
      const headingBefore=await box('.ws-task-head .task-title'), buttonBefore=await box('.ws-task-head .title-edit');
      await page.locator('.ws-task-head [data-action="edit-task-title"]').click();
      const title=page.locator('#manage24-title');await title.waitFor();
      const editingBox=await title.boundingBox();
      for(const property of ['x','y','width','height']) assert.ok(Math.abs(editingBox[property]-buttonBefore[property])<.1,`title edit preserves ${property}`);
      assert.deepEqual(await box('.ws-task-head .task-title'),headingBefore,'title editing leaves the heading in place');
      await title.fill(`已修改标题-${theme}`);await page.keyboard.press('Enter');
      await page.waitForFunction(value=>document.querySelector('.ws-task-head .title-edit')?.textContent.includes(value),`已修改标题-${theme}`);
      assert.equal(await page.locator('.task-item.selected .task-item-title').innerText(),`已修改标题-${theme}`);
      const brief=page.locator('[data-brief21-key="main:description"]');await brief.fill(`背景修改-${theme}`);
      await brief.press('Enter');await toggleInfo();
      assert.equal(await brief.isVisible(),false);
      assert.equal((await box('.task-work-main')).width,mainWidth,'folding does not resize content');
      assert.equal(await page.locator('[data-brief21-toggle]').getAttribute('aria-expanded'),'false');
      await page.screenshot({path:path.join(evidence,theme+'-info-collapsed.png')});
      assert.equal(await page.locator('.pdock').isVisible(),true);
      await toggleInfo();assert.equal(await brief.inputValue(),'背景修改-'+theme);
      assert.equal((await box('.task-work-main')).width,mainWidth);
      for(const slot of ['schedule','priority','marks']){
        const trigger=page.locator('.pdock [data-slot='+slot+']');
        await trigger.click();await page.locator('.prop-pop').waitFor();
        await page.keyboard.press('Escape');await page.locator('.prop-pop').waitFor({state:'detached'});
        assert.equal(await trigger.evaluate(el=>el===document.activeElement),true);
      }
      await page.evaluate(()=>{appUpdateState={...appUpdateState,status:'available',availableVersion:'9.9.9'};refreshShellBrandUpdate();});
      const update=page.locator('.nav-bottom [data-action="open-update-panel"]');await update.waitFor();
      assert.equal(await page.locator('.topbar [data-action="open-update-panel"]').count(),0);
      const settings=await box('.nav-bottom [data-action="toggle-settings"]'), updateBox=await update.boundingBox();
      assert.ok(updateBox.x>=settings.x+settings.width,'update sits to the right of settings');
      await update.click();assert.equal(await page.locator('#overlay [aria-label="软件更新"]').count(),1);
      const updatePanel=await box('#overlay [aria-label="软件更新"]');
      assert.ok(updatePanel.y+updatePanel.height<=updateBox.y,'update panel opens above the footer');
      await page.keyboard.press('Escape');
      await update.click();assert.equal(await page.locator('#overlay [aria-label="软件更新"]').count(),1,'live refreshed update works repeatedly');
      await page.keyboard.press('Escape');
      await page.screenshot({path:path.join(evidence,`${theme}-expanded.png`)});
      await toggleList.click();
      assert.equal(await page.locator('.task-list-pane').isVisible(),false);
      assert.equal(await page.locator('.breadcrumb [data-action="toggle-task-list"]').isVisible(),true);
      await toggleList.click();assert.equal(await page.locator('.task-list-pane').isVisible(),true);
      await toggleNav.click();await settle(page);
      assert.equal(await page.locator('.list-heading [data-action="toggle-nav"]').isVisible(),true);
      await page.screenshot({path:path.join(evidence,`${theme}-nav-collapsed.png`)});
      await toggleNav.click();
      await wb.openLegacyTaskNotes(page);await wb.mode(page,'source');await page.locator('.knowledge-pane .cm-content').waitFor();
      if(await page.locator('[data-brief21-toggle]').getAttribute('aria-expanded')==='true')await toggleInfo();
      const editor=page.locator('.knowledge-pane .cm-content');await editor.click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText('新增笔记');
      await page.evaluate(()=>{window.__headerView=knowledgeCurrentEntry().view;window.__headerEditor=document.querySelector('.cm-content');});
      await toggleInfo();await toggleList.click();await toggleList.click();await toggleInfo();
      assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().view===window.__headerView&&document.querySelector('.cm-content')===window.__headerEditor),true,'collapsing metadata/list preserves editor identity');
      await editor.click();await page.keyboard.press('ControlOrMeta+z');
      assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().view.state.doc.toString().includes('新增笔记')),false,'undo survives panel toggles');
      await page.screenshot({path:path.join(evidence,`${theme}-notes.png`)});
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(1024,720));
      await settle(page);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      assert.equal(await page.locator('.ws-task-head').isVisible(),true);
      await page.evaluate(()=>{shellActiveTask().title='用于确认长标题在顶部路径后正确截断的任务名称'.repeat(6);render();});
      await page.screenshot({path:path.join(evidence,`${theme}-compact.png`)});
      const editBox=await box('.ws-task-head .title-edit');assert.ok(editBox.width>20&&editBox.x+editBox.width<1024);
      const longHeading=await box('.ws-task-head .task-title');
      await page.locator('.ws-task-head .title-edit').click();await page.locator('#manage24-title').waitFor();
      assert.deepEqual(await box('.ws-task-head .task-title'),longHeading,'long title editing is stable at the minimum window');
      await page.keyboard.press('Escape');
      assert.deepEqual(await box('.ws-task-head .task-title'),longHeading,'cancel restores the title without moving it');
      await page.locator('.nav-bottom [data-action="toggle-settings"]').click();await page.locator('.set-nav').waitFor();
      assert.equal(await page.locator('.topbar [data-action="toggle-settings"]').count(),0);
      await page.screenshot({path:path.join(evidence,`${theme}-settings.png`)});
      await page.locator('.topbar-back-btn').click();
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(1280,820));
    }
    for (const theme of ['light', 'dark']) {
      for (const [width, inset] of [[1440, 32], [1024, 16]]) {
        await resizeRepositoryWindow(app, page, width, width === 1024 ? 680 : 780);
        for (const [id, scope] of [['main', '.ws-task-head'], ['other', '.ws-task-head'], ['light', '.lt-float-sheet'], ['quick', '.note-ws']]) {
          await page.evaluate(({ theme, id }) => {
            Object.assign(state, { theme, taskPane: 'flow', taskFilter: 'all', lightFloatId: '', activeTaskId: id });
            render();
          }, { theme, id });
          await wb.assertNoWorkbenchCompletion(page, scope);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
          if (scope === '.ws-task-head') {
            assert.equal(await page.locator('.workspace').getAttribute('data-task-id'), id);
            assert.equal(await page.evaluate(() => shellActiveTask().status), id === 'main' ? 'active' : 'done');
            const offsets = await page.evaluate(() => {
              const left = s => document.querySelector(s).getBoundingClientRect().left;
              const selectors = ['.ws-title-row .task-title', '.brief', '.pane-tabs'];
              if (state.activeTaskId === 'main') selectors.push('.flow-tree > .flow-item > .flow-row .st-dot', '.add-node');
              return selectors.map(s => left(s) - left('.workspace'));
            });
            assert.deepEqual(offsets, Array(id === 'main' ? 5 : 3).fill(inset));
          }
        }
      }
    }
    await page.evaluate(() => { state.activeTaskId='main'; render(); });
    assert.deepEqual(errors,[]);
    await page.evaluate(()=>{flushNodeNoteDrafts({persist:true});return flushSave();});
    await page.reload();await page.locator('.navigation').waitFor();await wb.openLegacyTaskNotes(page);
    if (!await page.locator('[data-brief21-key="main:description"]').isVisible())await toggleInfo();
    assert.equal(await page.locator('[data-brief21-key="main:description"]').inputValue(),'背景修改-dark');
    console.log('Header layout passed: active task tab, editable title, one settings entry, no header completion, update footer, column alignment, details editing/collapse, editor identity/undo, light/dark, long title, minimum window and saved restart.');
  } catch (error) {
    console.error({errors,ui:await page.evaluate(()=>({selected:state.activeTaskId,overlay:document.querySelector('#overlay')?.innerHTML.slice(0,1600),active:document.activeElement?.outerHTML.slice(0,1200)}))});
    await page.screenshot({path:path.join(evidence,'failure.png')});
    throw error;
  } finally {await run.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
