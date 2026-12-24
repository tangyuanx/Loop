const assert=require('node:assert/strict');
module.exports=async({page,reset,source,cases,mod,redoKey=process.platform==='darwin'?'Meta+Shift+z':'Control+y'})=>{
 for(const theme of ['light','dark'])for(const format of ['[word]','[word](https://example.com)','**word**','`word`','==word==','[[word]]'])for(const reverse of [false,true]){
  const original='start\n\nplain '+format+' keep [legal]\n\nend',expected='start\n\n keep [legal]\n\nend';
  await reset(original);await page.evaluate(theme=>{state.theme=theme;render();},theme);await page.waitForTimeout(100);
  const target=await page.locator('.kn-tiptap-content > p').filter({hasText:'word'}).evaluate(line=>{
   const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);let node;
   while((node=walker.nextNode()))if(node.data.includes('word'))break;
   const range=document.createRange(),at=node.data.indexOf('word');range.setStart(node,at);range.setEnd(node,at+4);const rect=range.getBoundingClientRect();
   // Literal brackets remain visible, while rich marks only show their label.
   const end=range.cloneRange(),closing=/^\]+/.exec(node.data.slice(at+4))?.[0].length??0;
   end.setEnd(node,at+4+closing);
   window.selectionFrames=[];window.sampleSelection=()=>{if(!line.isConnected)return;const r=range.getBoundingClientRect();selectionFrames.push({left:r.left,top:r.top});window.selectionFrame=requestAnimationFrame(sampleSelection);};sampleSelection();
   return {left:line.getBoundingClientRect().left,right:end.getBoundingClientRect().right,top:rect.top,y:rect.top+rect.height/2,wordLeft:rect.left};
  });
  // Stay inside the final selected glyph. Crossing its right edge can put
  // the drag endpoint on the following space in Chromium.
  const end = target.right - 0.25;
  await page.mouse.move(reverse?end:target.left+1,target.y);await page.mouse.down();await page.mouse.move(reverse?target.left+1:end,target.y,{steps:18});await page.mouse.up();
  await page.waitForTimeout(150);
  const frames=await page.evaluate(()=>{cancelAnimationFrame(selectionFrame);return selectionFrames;});
  assert.ok(frames.every(f=>Math.abs(f.left-target.wordLeft)<=1&&Math.abs(f.top-target.top)<=1),JSON.stringify({theme,format,reverse,target,frames}));
  assert.equal(await source(),original,'selection alone never edits source');
  // Background syntax parsing can replace equivalent spans after selection.
  // Observe the visible outcome rather than requiring zero internal mutations.
  const quiet=await page.evaluate(async()=>{
   const e=knowledgeCurrentEntry(),{view}=e.tiptap,frames=[],mutations=[],initial=view.state.selection.toJSON(),markdown=e.getMarkdown();
   const observer=new MutationObserver(items=>mutations.push(...items.map(r=>({type:r.type,tag:r.target.nodeName,attribute:r.attributeName}))));observer.observe(view.dom,{subtree:true,childList:true,attributes:true,characterData:true});
   // Saving calls refresh asynchronously. Exercise it explicitly while the
   // selection is stationary, so this does not depend on the save timer.
   setTimeout(()=>e.refresh(),100);
   const end=performance.now()+750;
   await new Promise(resolve=>{const sample=()=>{
    const walker=document.createTreeWalker(view.dom,NodeFilter.SHOW_TEXT);let node;while((node=walker.nextNode()))if(node.data.includes('word'))break;
    let rect=null;if(node){const range=document.createRange(),at=node.data.indexOf('word');range.setStart(node,at);range.setEnd(node,at+4);const r=range.getBoundingClientRect();rect={left:r.left,top:r.top};}
    const domSelection=window.getSelection();
    const hasNativeSelection=domSelection.rangeCount&&!domSelection.isCollapsed&&view.hasFocus()&&
     view.dom.contains(domSelection.anchorNode)&&view.dom.contains(domSelection.focusNode)&&
     !view.dom.classList.contains('ProseMirror-hideselection');
    const color=node&&getComputedStyle(node.parentElement,'::selection').backgroundColor;
    const backgrounds=hasNativeSelection?[...domSelection.getRangeAt(0).getClientRects()].map(({width,height})=>({width,height,color})):[];
    frames.push({rect,selection:view.state.selection.toJSON(),unchanged:e.getMarkdown()===markdown,backgrounds});
    if(performance.now()<end)requestAnimationFrame(sample);else resolve();};requestAnimationFrame(sample);});observer.disconnect();return {initial,frames,mutations};
  });
  assert.equal(quiet.initial.anchor>quiet.initial.head,reverse,`${theme} ${format} selection direction`);
  assert.ok(quiet.frames.length>=2&&quiet.frames.every(f=>f.rect&&Math.abs(f.rect.left-target.wordLeft)<=1&&Math.abs(f.rect.top-target.top)<=1&&f.unchanged&&JSON.stringify(f.selection)===JSON.stringify(quiet.initial)&&f.backgrounds.some(b=>b.width>0&&b.height>0&&b.color&&b.color!=='rgba(0, 0, 0, 0)'&&b.color!=='transparent')),JSON.stringify({theme,format,reverse,quiet}));
  const beforeDelete = format === '[[word]]' ? await page.evaluate(() => {
   const editor = knowledgeCurrentEntry(), { view } = editor.tiptap;
   const { from, to } = view.state.selection;
   return { from, to, text: view.state.doc.child(1).textContent, selected: view.state.doc.textBetween(from, to),
    modelDeletion: view.state.tr.deleteSelection().doc.child(1).textContent };
  }) : null;
  if (beforeDelete) assert.equal(beforeDelete.selected,'plain [[word]]');
  await page.keyboard.press(reverse?'Delete':'Backspace');
  const after = await source();
  if (after !== expected) {
   const editor = await page.evaluate(() => {
    const { view } = knowledgeCurrentEntry().tiptap;
    return { modelText: view.state.doc.child(1).textContent, domText: view.dom.children[1].textContent,
     caret: view.state.selection.toJSON() };
   });
   assert.equal(after,expected,JSON.stringify({theme,format,reverse,beforeDelete,editor}));
  }
  await page.keyboard.press(mod+'+z');assert.equal(await source(),original);await page.keyboard.press(redoKey);assert.equal(await source(),expected);
  cases.push({label:theme+' '+format+' '+(reverse?'reverse/Delete':'forward/Backspace')+' stable geometry and no residual syntax',quiet});
 }
 // Text input across a decorated wiki link must replace exactly the selection
 // as well. Include whitespace after the selection and verify the Undo mark.
 await reset('start\n\nleft plain [[word]] keep [legal]\n\nend');
 await page.locator('.kn-tiptap-content [data-edit-wiki]').evaluate(link => {
  const entry = knowledgeCurrentEntry(), { view } = entry.tiptap;
  const text = link.previousSibling;
  const from = view.posAtDOM(text, 'left '.length);
  const to = view.posAtDOM(link, link.childNodes.length);
  entry.restoreSelection({ start: from, end: to, mode: 'edit' });
 });
 const editAt = await page.evaluate(() => knowledgeCurrentEntry().tiptap.state.selection.from);
 await page.keyboard.insertText('new');
 assert.equal(await source(),'start\n\nleft new keep [legal]\n\nend');
 assert.equal(await page.evaluate(() => knowledgeCurrentEntry().tiptap.state.selection.head), editAt + 3);
 await page.keyboard.press(mod+'+z');
 assert.equal(await source(),'start\n\nleft plain [[word]] keep [legal]\n\nend');
 cases.push('wiki replacement preserves range, whitespace, caret and Undo');
 // A partial selection must leave the enclosing link and its unselected
 // characters intact. Source mode keeps literal Markdown deletion semantics.
 await reset('before [word](https://example.com) after [legal]');
 const selectLinkLabel=offset=>page.locator('.kn-tiptap-content a').evaluate((link,offset)=>{
  const entry=knowledgeCurrentEntry(),at=entry.tiptap.view.posAtDOM(link.firstChild,0);
  entry.restoreSelection({start:at+offset,end:at+link.textContent.length,mode:'edit'});
 },offset);
 await selectLinkLabel(2);
 await page.keyboard.press('Backspace');assert.equal(await source(),'before [wo](https://example.com) after [legal]');await page.keyboard.press(mod+'+z');
 assert.equal(await source(),'before [word](https://example.com) after [legal]');
 await selectLinkLabel(0);
 await page.keyboard.insertText('new');assert.equal(await source(),'before [new](https://example.com) after [legal]');
 await page.evaluate(()=>{
  const entry=knowledgeCurrentEntry();entry.setMode('source');
  const at=entry.source.state.doc.toString().indexOf('new');
  entry.restoreSelection({start:at,end:at+3,mode:'source'});
 });
 await page.keyboard.press('Backspace');assert.equal(await source(),'before [](https://example.com) after [legal]');
 cases.push('partial selection, replacement formatting and literal source deletion');
};
