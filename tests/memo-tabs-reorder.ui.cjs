const assert = require('node:assert/strict');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const { openLegacyTaskNotes, showNoteDirectory } = require('./workbench-helpers.cjs');

(async () => {
  const note = id => ({ id, title: id, notes: '# '+id+'\n\n'+('保留草稿、选区与正文滚动位置。\n\n').repeat(id==='a'?120:1), knowledgeNote: { noteId: id, title: id, documentState: 'DRAFT' } });
  const run = await launchRepository({ tasks: [task('owner', { knowledgeNoteIds: ['a','b','c'] })], knowledgeDocuments: ['a','b','c'].map(note),
    knowledgeWorkspace: { taskId:'owner', visible:true, activeId:'a', openIds:['a','b','c'], tabsByTask:{ owner:['a','b','c'] }, lastByTask:{owner:'a'} } }, 'tab-reorder');
  const { page } = run;
  const directory = page.locator('.kn-directory');
  const notes = () => directory.locator('[data-kn-owned] [data-kn-document]').evaluateAll(items => items.map(el => el.dataset.knDocument));
  const noteButton = id => directory.locator(`[data-kn-document="${id}"]`);
  const dirty = noteButton('a').locator('[data-kn-dirty]:visible');
  const viewport = directory.locator('.kn-directory-list');
  const scrollTop = () => viewport.evaluate(el => el.scrollTop);
  const startDrag = async (id, x, y) => {
    const source = await noteButton(id).boundingBox();
    await page.mouse.move(source.x + 15, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
  };
  const dragToNote = async (id, target, after = false) => {
    const destination = await directory.locator(`[data-kn-row="${target}"]`).boundingBox();
    await startDrag(id, destination.x + 20, destination.y + (after ? destination.height - 3 : 3));
  };
  const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
  const position=()=>page.evaluate(()=>{const e=knowledgeCurrentEntry(),r=e.view.state.selection.main;return {anchor:r.anchor,head:r.head,body:e.captureNavigationState().top};});
  const same=async expected=>{await settle();const actual=await position();assert.deepEqual(actual,expected,'sorting retains the exact selection and document scroll');};
  try {
    await page.waitForFunction(() => knowledgeCurrentEntry()?.view);
    await showNoteDirectory(page);
    await page.evaluate(() => { globalThis.__tabEditor = knowledgeCurrentEntry(); __tabEditor.insertText('未保存的文字'); });
    const markdown = await page.evaluate(() => knowledgeCurrentEntry().getMarkdown());
    await settle();
    await page.evaluate(()=>{const e=knowledgeCurrentEntry();e.view.dispatch({selection:{anchor:40,head:50}});document.querySelector('.knowledge-body').scrollTop=900;});await settle();
    const before=await position();
    assert.equal(before.body,900,'the long note is scrolled before sorting');
    await dragToNote('c', 'a');
    await page.mouse.up();
    assert.deepEqual(await notes(),['c','a','b']);
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry()===__tabEditor),true);
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()),markdown);
    assert.equal(await noteButton('a').getAttribute('aria-current'),'true');
    assert.equal(await dirty.count(),1);
    await same(before);
    await noteButton('a').press('Alt+Shift+ArrowDown');
    assert.deepEqual(await notes(),['c','b','a']);
    await same(before);
    await dragToNote('c', 'a', true);
    await page.keyboard.press('Escape');await page.mouse.up();
    assert.deepEqual(await notes(),['c','b','a']);
    await same(before);
    // An actual drag across + must not create, close, activate or rename a note.
    const plus=await directory.getByRole('button',{name:'新建笔记',exact:true}).boundingBox();
    await startDrag('c', plus.x + plus.width / 2, plus.y + plus.height / 2);
    await page.mouse.up();
    assert.deepEqual(await notes(),['c','b','a']);
    assert.equal(await page.evaluate(()=>knowledgeActiveDocument().id),'a');
    assert.equal(await page.locator('#kn-rename-title').count(),0);
    await same(before);
    await page.evaluate(()=>knowledgeCurrentEntry().view.focus());await page.keyboard.press('ControlOrMeta+z');
    assert.notEqual(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),markdown,'dragging preserves the original Undo journal');
    await page.keyboard.press(process.platform==='darwin'?'Meta+Shift+z':'Control+y');
    assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),markdown);

    // Holding at an edge keeps scrolling without further mousemove events.
    await page.evaluate(()=>{
      const ids=Array.from({length:45},(_,i)=>'overflow-'+i);
      for(const id of ids)state.knowledgeDocuments.push({id,title:id,notes:'# '+id,knowledgeNote:knowledgeDocument.createKnowledgeNoteMetadata({taskId:id,title:id})});
      shellActiveTask().knowledgeNoteIds.push(...ids);
      render();
    });await settle();
    await showNoteDirectory(page);
    const original=await notes();
    const beginEdge=async bottom=>{
      const bounds=await viewport.boundingBox();
      await startDrag('a', bounds.x + 20, bottom ? bounds.y + bounds.height - 12 : bounds.y + 12);
    };
    const initialScroll=await scrollTop();
    await beginEdge(true);
    const firstScroll=await scrollTop();
    await page.waitForFunction(top=>document.querySelector('.kn-directory-list').scrollTop>top+90,firstScroll);
    assert.equal(await directory.locator('[data-kn-insert]').count(),1);
    await page.keyboard.press('Escape');await page.mouse.up();await settle();
    assert.deepEqual(await notes(),original);assert.equal(await scrollTop(),initialScroll);
    await beginEdge(true);
    await page.waitForFunction(top=>document.querySelector('.kn-directory-list').scrollTop>top+140,initialScroll);
    await page.mouse.up();await settle();
    assert.notDeepEqual(await notes(),original);
    assert.equal(await page.evaluate(()=>knowledgeActiveDocument().id),'a');
    assert.equal(await page.evaluate(()=>knowledgeCurrentEntry()===__tabEditor),true);
    assert.equal(await dirty.count(),1);
    // Start the second gesture from a fully visible directory row.
    await viewport.evaluate(async el=>{
      await Promise.all(el.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));
      el.querySelector('[aria-current="true"]').scrollIntoView({block:'center',inline:'nearest'});
    });
    await settle();
    const committed=await notes(),scrollBeforeBlur=await scrollTop();
    await beginEdge(false);
    await page.waitForFunction(top=>document.querySelector('.kn-directory-list').scrollTop<top-50,scrollBeforeBlur);
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await page.mouse.up();await settle();
    assert.deepEqual(await notes(),committed);assert.equal(await scrollTop(),scrollBeforeBlur);
    assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().getMarkdown()),markdown);
    await page.evaluate(() => flushSave()); await page.reload();
    const workbench = page.getByRole('region', { name: '知识笔记工作台', exact: true });
    await workbench.locator('[data-resource-tab="note:a"][aria-selected="true"]').waitFor();
    await page.waitForFunction(text => knowledgeCurrentEntry('a')?.getMarkdown() === text, markdown);
    await openLegacyTaskNotes(page);
    await showNoteDirectory(page);
    assert.deepEqual(await notes(),committed);
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()),markdown);
    assert.deepEqual(run.errors,[]);
    console.log('PASS #84 real drag/keyboard, selection/document-scroll/Undo/draft continuity, no +/close/rename misfires, stationary-edge autoscroll, Esc/blur restore and persisted order');
  } finally { await run.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
