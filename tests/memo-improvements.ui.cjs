const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {launchRepository,resizeRepositoryWindow,task}=require('./electron-ui-helpers.cjs');
const {more,showNoteDirectory,openLegacyTaskNotes}=require('./workbench-helpers.cjs');

(async()=>{
  const h=await launchRepository({activeTaskId:'memo',taskPane:'notes',tasks:[
    task('memo',{title:'工作记录',notes:'# 工作记录\n\n## 进展\n\n> [!NOTE]- 提示\n>\n> 始终可见的提示内容\n\n| 项目 | 内容 |\n| --- | --- |\n| 样例 | 内容 |'}),
    task('reference',{title:'关联笔记',notes:'[[note:memo]]'}),
  ]},'memo-improvements');
  const {app,page:p}=h;
  try{
    await openLegacyTaskNotes(p);await p.waitForFunction(()=>knowledgeCurrentEntry()?.view);
    await resizeRepositoryWindow(app,p,1440,850);
    assert.equal(await p.locator('.kn-fold-toggle,.cm-foldGutter').count(),0);
    assert.equal(await p.locator('.kn-callout.is-collapsed,.kn-callout-title[aria-expanded]').count(),0);assert.ok((await p.locator('.kn-callout').innerText()).includes('始终可见的提示内容'));
    assert.ok(await p.locator('.kn-outline-link').count());assert.equal(await p.locator('.kn-backlink').count(),0);
    await p.getByRole('button',{name:'关闭大纲',exact:true}).click();
    await more(p);
    await p.locator('[data-kn-action="backlinks"]').click();
    assert.equal(await p.locator('.kn-outline-link').count(),0);assert.equal(await p.locator('.kn-backlink').count(),1);
    await p.locator('[aria-label="关闭反向链接"]').click();
    const directory=path.join(h.profile,'notes'),secondDirectory=path.join(h.profile,'other-notes');await fs.mkdir(directory);await fs.mkdir(secondDirectory);
    await app.evaluate(({dialog},{directory,secondDirectory})=>{globalThis.__memoSaveDialogs=[];dialog.showSaveDialog=async(_parent,options)=>{const opts=options||_parent;globalThis.__memoSaveDialogs.push(opts);return {canceled:false,filePath:(globalThis.__memoSaveDialogs.length===1?directory:secondDirectory)+'/note-'+globalThis.__memoSaveDialogs.length+'.md'};};},{directory,secondDirectory});
    assert.equal((await p.evaluate(()=>saveKnowledgeTask(knowledgeActiveDocument().id))).success,true);
    const directoryPanel = await showNoteDirectory(p);
    const dirty = directoryPanel.locator('[data-kn-dirty]:visible');
    assert.equal(await dirty.count(),0);
    await directoryPanel.getByRole('button',{name:'新建笔记',exact:true}).click();
    await p.waitForFunction(()=>knowledgeCurrentEntry()?.view&&knowledgeActiveDocument().id!=='memo');
    assert.equal(await directoryPanel.locator('[data-kn-owned] [data-kn-document]').count(),2);
    assert.equal(await dirty.count(),0,'a blank note has no content to save');
    await p.evaluate(()=>knowledgeCurrentEntry().insertText('新笔记内容'));
    await dirty.waitFor();
    assert.equal((await p.evaluate(()=>saveKnowledgeTask(knowledgeActiveDocument().id))).success,true);
    const options=await app.evaluate(()=>globalThis.__memoSaveDialogs);
    assert.equal(path.dirname(options[1].defaultPath),directory);
    assert.equal(await dirty.count(),0);
    assert.equal(await p.locator('[data-kn-receipt]').isVisible(),false);
    assert.equal(await p.locator('.knowledge-footer,[data-kn-mode-status]').count(),0);
    assert.equal(await p.locator('[data-note-save]').isVisible(),false);
    assert.ok(await p.locator('.knowledge-note-surface').evaluate(surface=>
      Math.abs(surface.getBoundingClientRect().bottom-surface.querySelector('.knowledge-body').getBoundingClientRect().bottom)<1),
      'the note uses the full pane height without reserving a footer row');
    await p.evaluate(()=>{knowledgeDetach(knowledgeActiveDocument().id);delete state.knowledgeWorkspace.saveDirectoriesByTask.memo;});
    assert.equal(await p.evaluate(()=>knowledgeSaveDirectory(knowledgeActiveDocument())),secondDirectory,'closed notes created by this task still supply the latest saved directory for old profiles');
    await p.evaluate(()=>flushSave());await p.reload();await p.waitForFunction(()=>knowledgeCurrentEntry()?.view);
    assert.equal(await p.evaluate(()=>knowledgeSaveDirectory(knowledgeActiveDocument())),secondDirectory);
    assert.deepEqual(h.errors,[]);
    console.log('memo stage 1: real Electron tabs, independent panels, successful-save directory, reload and full-height note body passed');
  }finally{await h.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
