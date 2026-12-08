/* Independent document sessions reuse Loop's storage/recovery/file IPC.
   Legacy task.notes retain their identity until explicitly removed. */
const knowledgeFileWriteBusy = new Set();
const knowledgeMembershipBusy = new Set();
const knowledgeSaveQueue = new LoopKnowledgeCore.SerialQueue();
const knowledgeAutosaveTimers = new Map();
const knowledgeSaveResults = new Map();
const knowledgePanels = new Set();
const knowledgeOutlineClosed = new Set();
const knowledgeBacklinkPanels = new Set();
const knowledgeOutlineWidths = new Map();
const knowledgeOutlineBindings = new Map();
const knowledgeGenerations = new Map();
const knowledgeBacklinkCache = new Map();
const knowledgeDeferredFileEvents = new Map();
const knowledgePresentedConflicts = new WeakMap();
let knowledgeConflictFrame = 0;
let knowledgeIndexTimer = 0;
let knowledgeLastTabClick = null;
let knowledgeTabDragClickPending = false;
const knowledgeTabLandings = new WeakMap();
const knowledgeTabsBindings = new Map();
const knowledgeTabSessions = new WeakMap();
const knowledgeToolbarBindings = new Map();
const knowledgeResourceTabs=new Map(),knowledgeResourceActive=new Map(),knowledgeResourcePending=new Set();
let knowledgeResourceEpoch=0,knowledgeResourceBinding=null,knowledgeResourceFrame=0,knowledgeResourcePlacement='';
// Session-only navigation keeps the existing editor/Undo objects alive. A
// return destination is a specific document or resource, never a tab index.
const knowledgeNavigationHistory=new Map(),knowledgeReadingPositions=new Map();
// Layout stores document identities only. Editors, undo and persistence remain
// owned by the existing per-document session and file/recovery queues.
function knowledgeSplitLayout(owner = activeTask()) {
  const split = state.knowledgeWorkspace.splitsByTask?.[owner?.id];
  if (!split) return null;
  const tabs = (state.knowledgeWorkspace.tabsByTask[owner.id]||[]).filter(id => {
    const note = knowledgeFindDocument(id);return note && !note.knowledgeNote?.isDeleted;
  });
  const normalized = knowledgeDocument.normalizeSplitLayout(split,tabs);
  if (!normalized) return null;
  // Preserve the live object used by divider/drag sessions.
  Object.assign(split,normalized);return split;
}
function knowledgePane(taskId = knowledgeActiveDocument()?.id) {
  return taskId ? document.querySelector(`.knowledge-pane[data-task-id="${CSS.escape(taskId)}"]`) : document.querySelector('.knowledge-pane');
}
function knowledgePaneMode(taskId = knowledgeActiveDocument()?.id, base = 'edit') {
  const split = knowledgeSplitLayout();
  const side = split && split.leftId === taskId ? 'left' : split && split.rightId === taskId ? 'right' : '';
  return side ? split[side+'Mode'] || base : base;
}
function knowledgeActivateSide(side) {
  const split = knowledgeSplitLayout();
  if (!split || !['left','right'].includes(side)) return;
  const session = state.knowledgeWorkspace, target = split[side+'Id'];
  const changed = split.active !== side || session.activeId !== target;
  split.active = side; session.activeId = target; session.lastByTask[state.activeTaskId] = target;
  for (const pane of document.querySelectorAll('[data-kn-side]')) pane.dataset.active = String(pane.dataset.knSide === side);
  for (const tab of document.querySelectorAll('[data-kn-document]')) {
    const side = tab.closest('[data-kn-tab-side]')?.dataset.knTabSide;
    const selected = tab.dataset.knDocument === (side ? split[side+'Id'] : target);
    tab.setAttribute('aria-selected',String(selected)); tab.tabIndex = selected ? 0 : -1;
  }
  if (changed) { knowledgeResourceEpoch++; save(); }
  knowledgeSyncFocus();
  for (const binding of knowledgeToolbarBindings.values()) binding.schedule();
  if (changed) knowledgeQueueConflictPrompt();
}
function knowledgeSyncFocus() {
  const enabled = Workbench.focus && state.taskPane === 'notes' && !!document.querySelector('.knowledge-pane');
  const split = knowledgeSplitLayout(), layout = document.querySelector('.kn-split');
  const side = enabled ? split?.active || '' : '';
  document.body.classList.toggle('wb-focus',enabled);
  if (layout && layout.dataset.knFocus !== side) layout.dataset.knFocus = side;
  for (const button of document.querySelectorAll('[data-wb-action="focus"]')) {
    const active = enabled && (!split || button.closest('[data-kn-side]')?.dataset.knSide === split.active);
    const changed = button.getAttribute('aria-pressed') !== String(active);
    button.setAttribute('aria-pressed',String(active)); button.setAttribute('aria-label',`${active?'退出':'进入'}专注模式`);
    if (changed) button.innerHTML = shellIcon(active?'restoreRecord':'expandRecord');
  }
}
function renderKnowledgeSplitActions() {
  const split = knowledgeSplitLayout(), available = state.knowledgeWorkspace.openIds.length > 1;
  return `<div class="menu-divider"></div><button type="button" class="button" role="menuitem" data-kn-layout="split" ${!available?'disabled title="请先打开两篇笔记"':''}>${split?'更换另一栏笔记…':'左右分屏'}</button>${split?'<button type="button" class="button" role="menuitem" data-kn-layout="merge">合并为单栏</button>':''}`;
}
function knowledgeSplitOpen(noteId, side = 'right', { keepSplit = true } = {}) {
  const session = state.knowledgeWorkspace, owner = activeTask(), current = knowledgeActiveDocument();
  if (!owner || !current) return;
  let target = knowledgeFindDocument(noteId);
  if (!target || target.knowledgeNote?.isDeleted) return;
  captureMountedMilkdownDrafts(); flushNodeNoteDrafts({persist:true});
  const split = knowledgeSplitLayout(owner);
  if (split) {
    if (split[side+'Tabs'].includes(target.id)) knowledgeAttach(target);
    else knowledgeMoveTab(target.id,side,null,keepSplit);
    return;
  } else {
    const other = current.id !== target.id ? current : session.openIds.map(knowledgeFindDocument).find(note => note && note.id !== target.id && !note.knowledgeNote?.isDeleted);
    if (!other) { shellToast('请先打开另一篇笔记，再左右分屏'); return; }
    const mode = shellKnowledgeMode();
    session.openIds = knowledgeDocument.normalizeNoteLinks([...session.openIds,target.id]);
    const rest = session.openIds.filter(id=>id!==target.id);
    (session.splitsByTask ||= {})[owner.id] = {leftId:side==='left'?target.id:other.id,rightId:side==='right'?target.id:other.id,active:side,ratio:.5,leftMode:mode,rightMode:mode,
      leftTabs:side==='left'?[target.id]:rest,rightTabs:side==='right'?[target.id]:rest};
  }
  session.tabsByTask[owner.id] = session.openIds.slice();
  const layout = knowledgeSplitLayout(owner);
  session.activeId = layout[side+'Id']; session.lastByTask[owner.id] = session.activeId;
  knowledgeResourceActive.delete(owner.id); knowledgeResourceEpoch++;
  shellCloseOverlay({restoreFocus:false}); save(); render();
}

function knowledgeCommitTabGroups(split) {
  const session=state.knowledgeWorkspace,owner=activeTask();
  if (!owner) return;
  session.openIds=knowledgeDocument.normalizeNoteLinks([...split.leftTabs,...split.rightTabs]);
  session.tabsByTask[owner.id]=session.openIds.slice();
  if (!split.leftTabs.length || !split.rightTabs.length) {
    const remaining=split.leftTabs.length?'left':'right';
    session.activeId=split[remaining+'Id'];
    delete session.splitsByTask[owner.id];applySetting('knowledge-mode',split[remaining+'Mode']);
  } else session.activeId=split[split.active+'Id'];
  session.lastByTask[owner.id]=session.activeId;
}

// Move the tab identity, retaining the document's original editor/recovery.
// The split command can keep both panes by exchanging their current tabs.
// Dragging the last tab to the other pane closes the empty source pane.
function knowledgeMoveTab(noteId,side,index=null,keepSplit=false) {
  const split=knowledgeSplitLayout(),session=state.knowledgeWorkspace;
  if (!split || !['left','right'].includes(side) || !knowledgeFindDocument(noteId)) return;
  captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});
  const from=split.leftTabs.includes(noteId)?'left':split.rightTabs.includes(noteId)?'right':'';
  const mode=knowledgeCurrentEntry(noteId)?.mode||(from?split[from+'Mode']:shellKnowledgeMode());
  if (from) {
    const previousIndex=split[from+'Tabs'].indexOf(noteId);
    split[from+'Tabs']=split[from+'Tabs'].filter(id=>id!==noteId);
    if (split[from+'Id']===noteId) split[from+'Id']=split[from+'Tabs'][Math.max(0,previousIndex-1)]||'';
    if (from!==side&&keepSplit&&!split[from+'Tabs'].length) {
      const replacement=split[side+'Id'];
      split[side+'Tabs']=split[side+'Tabs'].filter(id=>id!==replacement);
      split[from+'Tabs']=[replacement];split[from+'Id']=replacement;split[from+'Mode']=split[side+'Mode'];
    }
  }
  const tabs=split[side+'Tabs'];
  tabs.splice(index===null?tabs.length:Math.max(0,Math.min(tabs.length,index)),0,noteId);
  split[side+'Id']=noteId;split[side+'Mode']=mode;split.active=side;
  knowledgeCommitTabGroups(split);
  knowledgeResourceActive.delete(state.activeTaskId);knowledgeResourceEpoch++;
  shellCloseOverlay({restoreFocus:false});save();render();requestAnimationFrame(knowledgeRevealActiveTab);
}
function knowledgeMergeSplit() {
  const split = knowledgeSplitLayout(); if (!split) return;
  const mode = split[split.active+'Mode'];
  delete state.knowledgeWorkspace.splitsByTask[state.activeTaskId];
  applySetting('knowledge-mode',mode); shellCloseOverlay({restoreFocus:false}); save(); render();
}
function knowledgeSwapSplit() {
  const split = knowledgeSplitLayout(); if (!split) return;
  for (const key of ['Id','Mode','Tabs']) [split['left'+key],split['right'+key]] = [split['right'+key],split['left'+key]];
  split.active = split.active === 'left' ? 'right' : 'left';
  knowledgeCommitTabGroups(split);
  save(); render();
}
let knowledgeSplitBinding = null;
function knowledgeBindSplit() {
  const divider = document.querySelector('.kn-split-divider');
  if (divider === knowledgeSplitBinding?.divider) return;
  knowledgeSplitBinding?.finish(true);
  knowledgeSplitBinding?.controller.abort();
  knowledgeSplitBinding = null;
  if (!divider) return;
  const controller = new AbortController(), signal = controller.signal, layout = divider.parentElement;
  let gesture = null;
  const boundSplit = knowledgeSplitLayout();
  const set = ratio => {
    const next=Math.max(.26,Math.min(.74,ratio));
    layout.style.setProperty('--kn-left',next*100+'%');
    divider.setAttribute('aria-valuenow',String(Math.round(next*100)));
    return next;
  };
  const commit = ratio => {
    boundSplit.ratio=set(ratio);
    save();
  };
  const finish = cancel => {
    if (!gesture) return;
    const last = gesture; gesture = null;
    if (divider.hasPointerCapture(last.id)) divider.releasePointerCapture(last.id);
    layout.classList.remove('kn-split-resizing');
    if (last.moved) {
      if(cancel)set(last.ratio);
      else commit(last.next);
    }
  };
  knowledgeSplitBinding = {divider,controller,finish};
  divider.addEventListener('pointerdown',event=>{
    if(event.button!==0||gesture)return;
    gesture={id:event.pointerId,x:event.clientX,ratio:boundSplit.ratio,moved:false};
    divider.setPointerCapture(event.pointerId);
  },{signal});
  divider.addEventListener('pointermove',event=>{
    if(!gesture||gesture.id!==event.pointerId)return;
    const delta=event.clientX-gesture.x;
    if(!gesture.moved && Math.abs(delta)<2)return;
    gesture.moved=true;
    layout.classList.add('kn-split-resizing');
    event.preventDefault();gesture.next=set(gesture.ratio+delta/layout.clientWidth);
  },{signal});
  divider.addEventListener('pointerup',()=>finish(false),{signal});
  divider.addEventListener('pointercancel',()=>finish(true),{signal});
  divider.addEventListener('lostpointercapture',()=>finish(true),{signal});
  window.addEventListener('blur',()=>finish(true),{signal});
  window.addEventListener('keydown',event=>{if(gesture&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();finish(true);}},{signal,capture:true});
  divider.addEventListener('keydown',event=>{
    if(gesture||!['ArrowLeft','ArrowRight','Home'].includes(event.key)||event.isComposing)return;
    event.preventDefault();commit(event.key==='Home'?.5:boundSplit.ratio+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?.1:.04));
  },{signal});
  divider.addEventListener('dblclick',()=>{commit(.5);shellToast('已恢复 50/50 分栏');},{signal});
}
function knowledgeSplitMenu(trigger) {
  const split = knowledgeSplitLayout();
  if (!split) { knowledgeSplitOpen(knowledgeActiveDocument()?.id); return; }
  const other = split.active === 'left' ? 'right' : 'left';
  const rows = state.knowledgeWorkspace.openIds.map(knowledgeFindDocument).filter(note=>note&&!note.knowledgeNote?.isDeleted&&note.id!==split[split.active+'Id']);
  shellMountSurface(`<div class="surface-popover kn-split-menu" role="menu" aria-label="选择另一栏笔记">${rows.map(note=>`<button class="button" type="button" role="menuitem" data-kn-split-note="${escAttr(note.id)}" data-side="${other}">${esc(LoopKnowledgeCore.noteTitle(note))}</button>`).join('')}</div>`,trigger,240);
}
document.addEventListener('pointerdown',event=>{
  if(event.target.closest('.kn-outline-divider'))return;
  const pane=event.target.closest('[data-kn-side]');
  if(pane)knowledgeActivateSide(pane.dataset.knSide);
},true);
document.addEventListener('focusin',event=>{const pane=event.target.closest('[data-kn-side]');if(pane)knowledgeActivateSide(pane.dataset.knSide);},true);
document.addEventListener('click',event=>{
  const action=event.target.closest('[data-kn-layout]');
  if(action){
    event.preventDefault();event.stopImmediatePropagation();
    if(action.dataset.knLayout==='merge')knowledgeMergeSplit();
    else if(action.dataset.knLayout==='swap')knowledgeSwapSplit();
    else knowledgeSplitMenu(action);
    return;
  }
  const note=event.target.closest('[data-kn-split-note]');
  if(note){event.preventDefault();event.stopImmediatePropagation();knowledgeSplitOpen(note.dataset.knSplitNote,note.dataset.side);}
  const move=event.target.closest('[data-kn-move-tab]');
  if(move){event.preventDefault();event.stopImmediatePropagation();knowledgeMoveTab(move.dataset.knMoveTab,move.dataset.side);}
},true);
document.addEventListener('contextmenu',event=>{
  const tab=event.target.closest('.kn-document-tab')?.querySelector('[data-kn-document]');if(!tab)return;
  event.preventDefault();event.stopImmediatePropagation();
  const note=knowledgeFindDocument(tab.dataset.knDocument);if(!note)return;
  const split=knowledgeSplitLayout(),other=split?.leftTabs.includes(note.id)?'right':'left';
  const multiple=state.knowledgeWorkspace.openIds.length>1, noteId=escAttr(note.id);
  const unbound=note.knowledgeNote?.filePath?'':'disabled title="请先将笔记保存为文件"';
  const menu=shellMountSurface(`<div class="surface-popover kn-split-menu" role="menu" aria-label="笔记页签操作">
    <button type="button" class="button" role="menuitem" data-kn-tab-action="rename">重命名 <small>双击</small></button>
    ${multiple?`<button type="button" class="button" role="menuitem" data-kn-split-note="${noteId}" data-side="left">在左侧分屏打开</button><button type="button" class="button" role="menuitem" data-kn-split-note="${noteId}" data-side="right">在右侧分屏打开</button>`:''}
    ${split?`<button type="button" class="button" role="menuitem" data-kn-move-tab="${noteId}" data-side="${other}">移动到${other==='left'?'左':'右'}栏</button><button type="button" class="button" role="menuitem" data-kn-layout="merge">合并为单栏</button>`:''}
    <button type="button" class="button" role="menuitem" data-kn-tab-action="reveal-file" ${unbound || (!desktopKnowledgeFile?.reveal ? 'disabled' : '')}>打开所在文件夹</button>
    <button type="button" class="button" role="menuitem" data-kn-tab-action="copy-path" ${unbound}>复制绝对路径</button>
    <div class="menu-divider"></div>
    ${multiple?'<button type="button" class="button" role="menuitem" data-kn-tab-action="close-others">关闭其他页签</button>':''}
    <button type="button" class="button" role="menuitem" data-kn-tab-action="close">关闭页签</button></div>`,tab,210);
  if(!menu)return;
  menu.dataset.returnFocus=`[data-kn-document="${CSS.escape(note.id)}"]`;
  if(event.clientX || event.clientY){
    menu.style.left=event.clientX+'px';menu.style.top=event.clientY+'px';shellClampFloatingSurface(menu);
  }
  menu.addEventListener('click',click=>{
    const action=click.target.closest('[data-kn-tab-action]')?.dataset.knTabAction;
    if(!action)return;
    shellCloseOverlay({restoreFocus:action==='copy-path'||action==='reveal-file'});
    if(action==='rename')knowledgeRename(note,tab);
    if(action==='copy-path')void knowledgeCopyPath(note,true);
    if(action==='reveal-file')void knowledgeRevealFile(note);
    if(action==='close')knowledgeRequestClose(note.id,tab);
    if(action==='close-others')knowledgeCloseOtherTabs(note);
  });
},true);
document.addEventListener('mousedown',event=>{
  if(event.button===1&&event.target.closest('.kn-document-tab:has([data-kn-document])'))event.preventDefault();
},true);
document.addEventListener('auxclick',event=>{
  const tab=event.target.closest('.kn-document-tab')?.querySelector('[data-kn-document]');
  if(event.button!==1||!tab)return;
  event.preventDefault();event.stopImmediatePropagation();
  knowledgeRequestClose(tab.dataset.knDocument,tab);
},true);
function knowledgeLocation() {
  const resource=knowledgeActiveResource();
  return resource?{kind:'resource',id:resource.id}:{kind:'note',id:knowledgeActiveDocument()?.id};
}
function knowledgeSameLocation(a,b){return a?.kind===b?.kind&&a?.id===b?.id;}
function knowledgeCapturePosition() {
  if(state.taskPane!=='notes'||!document.querySelector('.knowledge-pane'))return null;
  const location=knowledgeLocation();if(!location.id)return null;
  const pane=knowledgePane(location.id),body=pane?.querySelector('.knowledge-body'),code=document.querySelector('.kn-resource-code');
  if(location.kind==='note'&&(!body?.getClientRects().length))return null;
  if(location.kind==='resource'&&document.querySelector('.kn-resource')?.dataset.resourceId!==location.id)return null;
  const saved={...location,owner:state.activeTaskId,bodyTop:body?.scrollTop||0,bodyLeft:body?.scrollLeft||0,
    editor:location.kind==='note'?knowledgeCurrentEntry()?.captureNavigationState?.():null,codeTop:code?.scrollTop||0};
  const key=JSON.stringify([saved.owner,saved.kind,saved.id]);knowledgeReadingPositions.delete(key);knowledgeReadingPositions.set(key,saved);
  while(knowledgeReadingPositions.size>180)knowledgeReadingPositions.delete(knowledgeReadingPositions.keys().next().value);
  return saved;
}
function knowledgeRecordNavigation(source,target) {
  if(!source||source.owner!==state.activeTaskId||knowledgeSameLocation(source,target))return;
  const history=knowledgeNavigationHistory.get(source.owner)||[];
  history.push({source,target});if(history.length>100)history.shift();knowledgeNavigationHistory.set(source.owner,history);
}
function knowledgeRestorePosition(saved) {
  if(!saved)return;
  const revision=renderViewportEpoch;let attempts=0;
  const restore=()=>{
    if(revision!==renderViewportEpoch||saved.owner!==state.activeTaskId||state.taskPane!=='notes'||!knowledgeSameLocation(saved,knowledgeLocation()))return;
    const editor=saved.kind==='note'?knowledgeCurrentEntry():null;
    if(saved.kind==='note'&&!editor?.root?.isConnected){if(attempts++<30)requestAnimationFrame(restore);return;}
    editor?.restoreNavigationState?.(saved.editor);
    const body=knowledgePane(saved.id)?.querySelector('.knowledge-body');
    if(body&&saved.kind==='note'){body.scrollTop=saved.bodyTop;body.scrollLeft=saved.bodyLeft;}
    const code=document.querySelector('.kn-resource-code');if(code&&saved.kind==='resource')code.scrollTop=saved.codeTop;
  };
  // The incumbent render restores its viewports through two frames. Restore
  // this document's exact pre-link snapshot afterwards, yielding to new input.
  requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(restore)));
}
function knowledgeTakeReturn(location) {
  const history=knowledgeNavigationHistory.get(state.activeTaskId)||[];
  if(!knowledgeSameLocation(history.at(-1)?.target,location))return null;
  while(history.length){
    const {source}=history.pop();
    const valid=source.kind==='note'?state.knowledgeWorkspace.openIds.includes(source.id)&&!knowledgeFindDocument(source.id)?.knowledgeNote?.isDeleted&&knowledgeFindDocument(source.id)
      :(knowledgeResourceTabs.get(state.activeTaskId)||[]).some(item=>item.id===source.id);
    if(valid&&!knowledgeSameLocation(source,location))return source;
  }
  return null;
}
function knowledgeReturnTo(saved) {
  if(saved.owner!==state.activeTaskId)return;
  if(saved.kind==='resource')knowledgeSelectResource(saved.id);
  else knowledgeAttach(knowledgeFindDocument(saved.id));
  knowledgeRestorePosition(saved);
}
function knowledgeGoBack() {
  if(state.taskPane!=='notes')return false;
  const saved=knowledgeTakeReturn(knowledgeLocation());if(!saved)return false;
  knowledgeReturnTo(saved);return true;
}
function knowledgeActiveResource(owner=shellActiveTask()) {
  return (knowledgeResourceTabs.get(owner?.id)||[]).find(item=>item.id===knowledgeResourceActive.get(owner?.id));
}
function renderKnowledgeResourceTabs(owner) {
  return (knowledgeResourceTabs.get(owner?.id)||[]).map(item=>`<div class="kn-document-tab"><button type="button" role="tab" tabindex="${knowledgeActiveResource(owner)?.id===item.id?0:-1}" aria-selected="${knowledgeActiveResource(owner)?.id===item.id}" data-kn-resource="${item.id}" data-kn-resource-title="${escAttr(item.title)}" aria-label="${escAttr(item.title+' · '+item.url)}" title="${escAttr(item.url)}"><span>${esc(item.title)}</span></button><button type="button" class="kn-document-close" data-kn-resource-close="${item.id}" aria-label="关闭资源：${escAttr(item.title)}">${shellIcon('close')}</button></div>`).join('');
}
function knowledgeSelectResource(resourceId,source=null) {
  knowledgeCapturePosition();knowledgeRecordNavigation(source,{kind:'resource',id:resourceId});
  knowledgeResourceEpoch++;knowledgeResourceActive.set(state.activeTaskId,resourceId);shellCloseOverlay({restoreFocus:false});render();requestAnimationFrame(knowledgeRevealActiveTab);
  knowledgeRestorePosition(knowledgeReadingPositions.get(JSON.stringify([state.activeTaskId,'resource',resourceId])));
}
async function knowledgeCloseResource(resourceId) {
  const owner=state.activeTaskId,tabs=knowledgeResourceTabs.get(owner)||[];
  const returning=knowledgeActiveResource()?.id===resourceId?knowledgeTakeReturn({kind:'resource',id:resourceId}):null;
  knowledgeResourceTabs.set(owner,tabs.filter(item=>item.id!==resourceId));
  if(knowledgeResourceActive.get(owner)===resourceId)knowledgeResourceActive.delete(owner);
  if(![...knowledgeResourceTabs.values()].some(items=>items.some(item=>item.id===resourceId)))await personalTaskTrack.knowledgeResources?.close({id:resourceId});
  if(owner!==state.activeTaskId)return;
  knowledgeResourceEpoch++;
  if(returning)knowledgeReturnTo(returning);else render();
  document.querySelector('.kn-document-tabs [aria-selected="true"]')?.focus({preventScroll:true});
}
async function knowledgeOpenResource(href,origin=knowledgeActiveDocument(),{external=false,internal=false}={}) {
  if (String(href).startsWith('loop-asset:') && typeof openTaskShareAsset === 'function') return openTaskShareAsset(href, origin?.id);
  const bridge=window.personalTaskTrack?.knowledgeResources;if(!bridge){shellToast('请在 Loop 桌面应用中打开资源链接');return;}
  const ownerId=state.activeTaskId,epoch=knowledgeResourceEpoch,pending=ownerId+'\n'+href;if(knowledgeResourcePending.has(pending))return;
  const source=knowledgeCapturePosition();
  knowledgeResourcePending.add(pending);
  try{
    captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});save();if(!(await flushSave()))throw new Error('来源笔记未能保存，请重试');
    const result=await bridge.open({href,noteId:origin?.id,external:external||(!internal&&state.knowledgeWorkspace.resourceOpenMode==='external')});
    if(!result?.success)throw new Error(result?.message||'资源打开失败');if(result.external)return;
    if(result.kind==='markdown'){
      let note=knowledgeAllDocuments().find(n=>!n.knowledgeNote?.isDeleted&&n.knowledgeNote?.filePath&&knowledgeDocument.canonicalFilePath(n.knowledgeNote.filePath,desktopPlatform)===knowledgeDocument.canonicalFilePath(result.filePath,desktopPlatform));
      if(!note){const stamp=now(),noteId=id('document');note={id:noteId,title:result.title.replace(/\.md(?:own)?$/i,''),notes:result.content,creatorTaskId:'',createdAt:stamp,updatedAt:stamp,knowledgeNote:knowledgeDocument.markDocumentSaved(knowledgeDocument.createKnowledgeNoteMetadata({taskId:noteId,title:result.title,createdAt:stamp}),result)};if(result.readOnly||result.unsupportedEncoding)note.knowledgeNote=knowledgeDocument.markDocumentReadOnly(note.knowledgeNote);state.knowledgeDocuments.push(note);rememberKnowledgeAssetFiles(result.assetFiles,note.knowledgeNote.noteId);await syncKnowledgeFileWatcher(note);}
      if(ownerId===state.activeTaskId&&epoch===knowledgeResourceEpoch)knowledgeAttach(note,result.anchor,source);
      else{const session=state.knowledgeWorkspace;session.tabsByTask[ownerId]=knowledgeDocument.normalizeNoteLinks([...(session.tabsByTask[ownerId]||[]),note.id]);save();}
      return;
    }
    const tabs=knowledgeResourceTabs.get(ownerId)||[];if(!tabs.some(item=>item.id===result.id))tabs.push(result);knowledgeResourceTabs.set(ownerId,tabs);
    if(ownerId===state.activeTaskId&&epoch===knowledgeResourceEpoch)knowledgeSelectResource(result.id,source);
  }catch(error){
    shellKnowledgeDialog('无法打开链接',`<p class="knowledge-dialog-copy" role="alert">${esc(error.message)}</p>`,'<button class="button" data-action="close-dialog">关闭</button><button class="button" type="button" data-resource-retry>重试</button>');
    document.querySelector('[data-resource-retry]').onclick=()=>{shellCloseOverlay({restoreFocus:false});void knowledgeOpenResource(href,origin,{external,internal});};
  }
  finally{knowledgeResourcePending.delete(pending);}
}
function knowledgeScheduleResourceView() {
  if(knowledgeResourceFrame)return;
  knowledgeResourceFrame=requestAnimationFrame(()=>{
    knowledgeResourceFrame=0;const bridge=window.personalTaskTrack?.knowledgeResources;if(!bridge)return;
    const item=knowledgeActiveResource(),viewport=document.querySelector('.kn-resource-viewport');
    const obscured=Boolean(document.querySelector('#overlay > *,#context-menu-root > *'));
    const bounds=viewport?.getBoundingClientRect(),visible=item&&['web','pdf'].includes(item.kind)&&!obscured&&bounds?.width>0&&bounds?.height>0;
    const payload=visible?{id:item.id,bounds:{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height}}:{};
    const key=JSON.stringify(payload);if(key===knowledgeResourcePlacement)return;knowledgeResourcePlacement=key;
    void bridge.show(payload).catch(()=>{});
  });
}
function knowledgeBindResources() {
  const surface=document.querySelector('.knowledge-note-surface'),item=knowledgeActiveResource();
  for(const el of surface?.querySelectorAll(':scope > .knowledge-body,:scope > .knowledge-note-actions,:scope > .kn-save-feedback,:scope > .kn-empty-document')||[])el.toggleAttribute('hidden',Boolean(item));
  let panel=surface?.querySelector('.kn-resource');
  if(!item)panel?.remove();
  else if(surface&&panel?.dataset.resourceId!==item.id){
    panel?.remove();panel=document.createElement('section');panel.className='kn-resource';panel.dataset.resourceId=item.id;panel.setAttribute('aria-label',item.title);
    panel.innerHTML=`<header><span class="kn-resource-location" title="${escAttr(item.url)}">${esc(item.url)}</span>${item.canExternal?'<button class="text-button" type="button" data-resource-external>使用系统'+(item.kind==='web'?'浏览器':'应用')+'打开</button>':''}</header>`+
      (item.kind==='code'?`<pre class="kn-resource-code" tabindex="0" aria-label="只读文件预览"><code>${esc(item.content)}</code></pre>`:`<div class="kn-resource-viewport"><p class="kn-resource-message" role="status">${item.kind==='unsupported'?'此文件类型请使用系统应用打开。':'正在打开资源…'}</p></div>`);
    surface.append(panel);panel.querySelector('[data-resource-external]')?.addEventListener('click',async()=>{const result=await personalTaskTrack.knowledgeResources.external({id:item.id});if(!result?.success)shellToast(result.message||'打开失败');});
  }
  if(panel){const message=panel.querySelector('.kn-resource-message');if(message)message.textContent=item.status==='failed'?'无法在 Loop 中预览，请使用系统应用打开。':item.kind==='unsupported'?'此文件类型请使用系统应用打开。':item.status==='ready'?'':'正在打开资源…';}
  knowledgeResourceBinding?.disconnect();
  if(surface&&typeof ResizeObserver==='function'){knowledgeResourceBinding=new ResizeObserver(knowledgeScheduleResourceView);knowledgeResourceBinding.observe(surface);const viewport=surface.querySelector('.kn-resource-viewport');if(viewport)knowledgeResourceBinding.observe(viewport);}
  knowledgeScheduleResourceView();
}
function knowledgeResourceLinkMenu(href,origin,trigger,point) {
  const label=/^https?:/i.test(href)?'使用默认浏览器打开':'使用系统应用打开';
  const menu=shellMountSurface(`<div class="surface-popover wb-menu" role="menu" aria-label="链接操作"><div class="wb-menu-list"><button type="button" role="menuitem" data-resource-open-internal>在 Loop 页签打开</button><button type="button" role="menuitem" data-resource-open-external>${label}</button></div></div>`,trigger,220);
  menu.style.left=Math.max(8,Math.min(point.x,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(point.y,innerHeight-menu.offsetHeight-8))+'px';
  menu.querySelector('[data-resource-open-internal]').onclick=()=>{shellCloseOverlay({restoreFocus:false});void knowledgeOpenResource(href,origin,{internal:true});};
  menu.querySelector('[data-resource-open-external]').onclick=()=>{shellCloseOverlay({restoreFocus:false});void knowledgeOpenResource(href,origin,{external:true});};
  menu.querySelector('button').focus();
}
window.personalTaskTrack?.knowledgeResources?.onChange(change=>{
  for(const tabs of knowledgeResourceTabs.values())for(const item of tabs)if(item.id===change.id)Object.assign(item,change);
  document.querySelectorAll('[data-kn-resource]').forEach(button=>{const item=(knowledgeResourceTabs.get(state.activeTaskId)||[]).find(item=>item.id===button.dataset.knResource);if(item)button.querySelector('span').textContent=item.title;});
  knowledgeBindResources();
});
window.personalTaskTrack?.knowledgeResources?.onNewLink(event=>void knowledgeOpenResource(event.href));
window.personalTaskTrack?.knowledgeResources?.onNavigateBack?.(()=>knowledgeGoBack());
window.addEventListener('mouseup',event=>{if(event.button===3&&state.taskPane==='notes'){event.preventDefault();event.stopImmediatePropagation();knowledgeGoBack();}},true);
window.addEventListener('auxclick',event=>{if(event.button===3&&state.taskPane==='notes')event.preventDefault();},true);
window.addEventListener('keydown',event=>{if(event.key==='BrowserBack'&&state.taskPane==='notes'){event.preventDefault();event.stopImmediatePropagation();knowledgeGoBack();}},true);
window.addEventListener('resize',knowledgeScheduleResourceView);document.addEventListener('scroll',knowledgeScheduleResourceView,true);
if(typeof MutationObserver==='function')new MutationObserver(knowledgeScheduleResourceView).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','hidden']});

function knowledgeBindToolbar() {
  for (const [surface, old] of knowledgeToolbarBindings) if (!surface.isConnected) {
    old.resize.disconnect();old.mutations.disconnect();old.controller.abort();cancelAnimationFrame(old.frame);
    knowledgeToolbarBindings.delete(surface);
  }
  for (const surface of document.querySelectorAll('.knowledge-note-surface')) {
  if(knowledgeToolbarBindings.has(surface)){knowledgeToolbarBindings.get(surface).schedule();continue;}
  const actions=surface.querySelector('.knowledge-note-actions');if(!actions)continue;
  const controller=new AbortController();
  const body=surface.querySelector('.knowledge-body');
  const taskId=surface.closest('.knowledge-pane')?.dataset.taskId;
  const binding={surface,actions,controller,frame:0};
  const update=()=>{
    binding.frame=0;
    if(!surface.isConnected)return;
    const splitPane=surface.closest('.kn-split-pane');
    actions.classList.toggle('raised', (!splitPane || splitPane.dataset.active==='true') && (body?.scrollTop ?? 0) > 6);
    if(body && body.knowledgeHeadings?.length){
      const task=knowledgeFindDocument(taskId);
      if(task)knowledgeUpdateOutlineActive(task);
    }
  };
  const schedule=()=>{if(!binding.frame)binding.frame=requestAnimationFrame(update);};
  const resize=new ResizeObserver(schedule),mutations=new MutationObserver(schedule);
  Object.assign(binding,{schedule,resize,mutations});knowledgeToolbarBindings.set(surface,binding);
  resize.observe(surface);resize.observe(actions);
  mutations.observe(surface,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','data-mode']});
  surface.addEventListener('scroll',schedule,{capture:true,passive:true,signal:controller.signal});
  document.fonts?.addEventListener('loadingdone',schedule,{signal:controller.signal});
  schedule();
  }
}

function knowledgeUpdateTabScroll(binding) {
  for(const current of binding?[binding]:knowledgeTabsBindings.values()){
  const {bar,viewport,session}=current;
  session.scroll=viewport.scrollLeft;
  const atStart=viewport.scrollLeft<=1;
  const atEnd=viewport.scrollLeft+viewport.clientWidth>=viewport.scrollWidth-1;
  bar.querySelector('[data-kn-scroll="-1"]').disabled=atStart;
  bar.querySelector('[data-kn-scroll="1"]').disabled=atEnd;
  viewport.classList.toggle('fade-l',!atStart);
  viewport.classList.toggle('fade-r',!atEnd);
  }
}

function knowledgeTabScrollBehavior() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

function knowledgeRevealBindingTab(binding, behavior = knowledgeTabScrollBehavior()) {
  const { viewport } = binding;
  const tab = viewport.querySelector('[aria-selected="true"]')?.parentElement;
  if (!tab || viewport.clientWidth >= viewport.scrollWidth) return;
  const rect = tab.getBoundingClientRect(), visible = viewport.getBoundingClientRect();
  // Leave room for the fading edges except where scrolling has reached a boundary.
  const start = rect.left - visible.left - 16;
  const end = rect.right - visible.right + 16;
  const delta = start < 0 ? start : Math.max(0, end);
  if (delta) viewport.scrollTo({ left: viewport.scrollLeft + delta, behavior });
}

function knowledgeRevealActiveTab(side) {
  const target = ['left','right'].includes(side) ? side : document.querySelector('.kn-split') ? knowledgeSplitLayout()?.active || '' : '';
  for (const binding of knowledgeTabsBindings.values()) {
    if (binding.bar.dataset.knTabSide === target) knowledgeRevealBindingTab(binding);
  }
}

const knowledgeTabMeasure = document.createElement('canvas').getContext('2d');
const knowledgeTabGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function knowledgeMeasureTabText(node) {
  const style = getComputedStyle(node);
  const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return text => {
    knowledgeTabMeasure.font = font;
    knowledgeTabMeasure.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
    return knowledgeTabMeasure.measureText(text).width;
  };
}

function knowledgeMiddleEllipsis(text, budget, measure) {
  if (measure(text) <= budget) return text;
  const chars = Array.from(knowledgeTabGraphemes.segment(text), item => item.segment);
  let head = '', tail = '', first = 0, last = chars.length - 1;
  const extend = fromEnd => {
    const nextHead = fromEnd ? head : head + chars[first];
    const nextTail = fromEnd ? chars[last] + tail : tail;
    if (measure(nextHead + '…' + nextTail) > budget) return false;
    head = nextHead;
    tail = nextTail;
    if (fromEnd) last--; else first++;
    return true;
  };
  while (first < last) {
    const fromEnd = first > 0 && chars.length - last - 1 < first * 1.25;
    if (!extend(fromEnd) && !extend(!fromEnd)) break;
  }
  return head + '…' + tail;
}

function knowledgeSyncTabTrack({ bar, page }) {
  if (!Workbench.focus || !page?.getClientRects().length) {
    bar.style.removeProperty('--kn-track-start');
    bar.style.removeProperty('--kn-track-end');
    return;
  }
  const bounds = bar.getBoundingClientRect(), reading = page.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(page).paddingLeft);
  bar.style.setProperty('--kn-track-start', Math.max(0, reading.left - bounds.left + inset) + 'px');
  bar.style.setProperty('--kn-track-end', Math.max(0, bounds.right - reading.right + inset) + 'px');
}

function knowledgeLayoutTabs(binding) {
  if (!binding) return;
  const { bar, viewport } = binding;
  if (!bar.isConnected || !bar.clientWidth) return;
  knowledgeSyncTabTrack(binding);
  const css = getComputedStyle(bar);
  const minimum = parseFloat(css.getPropertyValue('--kn-tab-min-width'));
  const maximum = parseFloat(css.getPropertyValue('--kn-tab-max-width'));
  const gap = parseFloat(css.columnGap);
  const scrollControls = [...bar.querySelectorAll('[data-kn-scroll]')];
  const fixedControls = [...bar.querySelectorAll(':scope > button:not([data-kn-scroll])')];
  const usable = Math.floor(bar.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    - fixedControls.reduce((sum, button) => sum + button.offsetWidth + gap, 0));
  const overflows = viewport.children.length * minimum > usable;
  bar.toggleAttribute('data-compact', overflows);
  const tabs = [...viewport.children].map(tab => {
    const button = tab.querySelector('[role="tab"]');
    const slot = button.querySelector(':scope > span');
    const label = tab.querySelector('[data-kn-stem]') || slot;
    const extension = tab.querySelector('.kn-tab-extension');
    const text = label.dataset.knStem ?? button.dataset.knResourceTitle ?? label.textContent;
    const measure = knowledgeMeasureTabText(label);
    const extensionWidth = extension?.getBoundingClientRect().width || 0;
    const slotWidth = slot.getBoundingClientRect().width;
    // Inline rename hides the slot until commit or cancellation.
    const fixedWidth = slotWidth ? tab.getBoundingClientRect().width - slotWidth : Number(tab.dataset.knChrome) || 50;
    tab.dataset.knChrome = fixedWidth;
    const natural = Math.min(maximum, Math.max(minimum, Math.ceil(fixedWidth + extensionWidth + measure(text) + .5)));
    return { tab, slot, label, text, measure, natural, extensionWidth };
  });
  let low = minimum, high = maximum;
  // A common cap lowers the widest tabs first and preserves every shorter tab.
  while (low < high && !overflows) {
    const cap = Math.ceil((low + high) / 2);
    const width = tabs.reduce((sum, tab) => sum + Math.min(tab.natural, cap), 0);
    if (width <= usable) low = cap; else high = cap - 1;
  }
  for (const { tab, natural } of tabs) {
    tab.style.setProperty('--kn-tab-width', Math.min(natural, low) + 'px');
  }
  for (const { slot, label, text, measure, extensionWidth } of tabs) {
    const width = slot.getBoundingClientRect().width;
    if (!width) continue;
    const display = knowledgeMiddleEllipsis(text, width - extensionWidth - .5, measure);
    if (label.textContent !== display) label.textContent = display;
  }
  for (const button of scrollControls) {
    button.hidden = !overflows;
    if (button.hidden && button === document.activeElement) viewport.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  }
  const resized = binding.width !== undefined && binding.width !== viewport.clientWidth;
  binding.width = viewport.clientWidth;
  if (resized) knowledgeRevealBindingTab(binding, 'instant');
  knowledgeUpdateTabScroll(binding);
}

function knowledgeBindTabs() {
  const bars=[...document.querySelectorAll('.kn-document-bar')];
  for(const [bar,binding]of knowledgeTabsBindings)if(!bars.includes(bar)){
    binding.controller.abort();binding.observer.disconnect();knowledgeTabsBindings.delete(bar);
  }
  const owner=activeTask();if(!owner)return;
  const sessions=knowledgeTabSessions.get(owner)||new Map();knowledgeTabSessions.set(owner,sessions);
  for(const bar of bars){
  for(const button of bar.querySelectorAll('[data-kn-document]')){
    const note=knowledgeFindDocument(button.dataset.knDocument);
    if(note) knowledgeSyncTabLabel(button,note);
  }
  const retained=knowledgeTabsBindings.get(bar);
  if(retained){
    // Retained regions briefly leave the document during render, which resets
    // their native scrollLeft even though the same nodes are mounted again.
    const scroll=retained.session.scroll;
    knowledgeLayoutTabs(retained);
    retained.viewport.scrollLeft=scroll;
    knowledgeUpdateTabScroll(retained);continue;
  }
  const viewport=bar.querySelector('.kn-document-tabs');
  const side=bar.dataset.knTabSide||'',session=sessions.get(side)||{scroll:0,activeId:''};sessions.set(side,session);
  const selected=viewport.querySelector('[aria-selected="true"]');
  const activeId=selected?.dataset.knDocument || selected?.dataset.knResource || '';
  const changed=activeId!==session.activeId;
  session.activeId=activeId;
  const scroll=session.scroll;
  const controller=new AbortController();
  const page = bar.parentElement.querySelector('.knowledge-page');
  const binding={bar,viewport,session,controller,page};
  const sizes = new WeakMap();
  const observer = new ResizeObserver(entries => {
    let changed = false;
    for (const entry of entries) {
      const width = entry.borderBoxSize[0].inlineSize;
      if (sizes.get(entry.target) !== width) changed = true;
      sizes.set(entry.target, width);
    }
    if (changed) knowledgeLayoutTabs(binding);
  });
  binding.observer = observer;
  knowledgeTabsBindings.set(bar,binding);
  knowledgeLayoutTabs(binding);
  viewport.scrollLeft=scroll;
  if(changed)knowledgeRevealBindingTab(binding);
  knowledgeUpdateTabScroll(binding);
  observer.observe(bar, { box: 'border-box' });
  if (page) {
    observer.observe(page, { box: 'border-box' });
    observer.observe(page.closest('.kn-main'), { box: 'border-box' });
  }
  document.fonts?.addEventListener('loadingdone', () => knowledgeLayoutTabs(binding), { signal: controller.signal });
  viewport.addEventListener('scroll',()=>knowledgeUpdateTabScroll(binding),{passive:true,signal:controller.signal});
  viewport.addEventListener('wheel',event=>{
    if(event.ctrlKey||viewport.scrollWidth<=viewport.clientWidth)return;
    const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY;
    if(!delta)return;
    const unit=event.deltaMode===1?16:event.deltaMode===2?viewport.clientWidth:1;
    event.preventDefault();
    viewport.scrollLeft+=delta*unit;
    knowledgeUpdateTabScroll(binding);
  },{passive:false,signal:controller.signal});
  knowledgeBindTabReordering(viewport,owner,controller.signal);
  }
}

function knowledgeSaveTabOrder(viewport,owner) {
  if(owner!==activeTask())return;
  const session=state.knowledgeWorkspace;
  const ids=[...viewport.querySelectorAll('[data-kn-document]')].map(tab=>tab.dataset.knDocument);
  const side=viewport.closest('[data-kn-tab-side]')?.dataset.knTabSide,split=knowledgeSplitLayout(owner);
  if(side&&split){split[side+'Tabs']=ids;knowledgeCommitTabGroups(split);}
  else{session.openIds=ids;session.tabsByTask[owner.id]=ids.slice();}
  retainedRegionMarkup.delete('workspace');
  save();
}

function knowledgeLandDraggedTab(noteId, from) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const tab = document.querySelector(`[data-kn-document="${CSS.escape(noteId)}"]`)?.parentElement;
  if (!tab) return;
  const to = tab.getBoundingClientRect();
  const x = from.left - to.left, y = from.top - to.top;
  // Only settle short moves. A different pane layout can change tab widths
  // or put the selected tab beyond the portion of the bar that was visible.
  if (Math.abs(x) > 96 || Math.abs(y) > 30 || Math.abs(from.width - to.width) > 2 || Math.hypot(x, y) < 1) return;
  knowledgeTabLandings.get(tab)?.cancel();
  const animation = tab.animate([{transform:`translate(${x}px, ${y}px)`},{transform:'none'}], {
    duration: 140, easing: 'cubic-bezier(.2,.75,.25,1)',
  });
  knowledgeTabLandings.set(tab, animation);
}

document.addEventListener('pointerdown', () => { knowledgeTabDragClickPending = false; }, true);

function knowledgeBindTabReordering(viewport,owner,bindingSignal) {
  viewport.addEventListener('pointerdown',event=>{
    const button=event.target.closest('[data-kn-document]');
    if(event.button!==0||!event.isPrimary||!button||event.target.closest('input,textarea,[data-kn-detach]'))return;
    const tab=button.parentElement,original=[...viewport.children],startX=event.clientX,startY=event.clientY,startScroll=viewport.scrollLeft;
    const sourceSide=viewport.closest('.kn-document-bar').dataset.knTabSide;
    const onlyTabInPane=Boolean(sourceSide)&&viewport.querySelectorAll('[data-kn-document]').length===1;
    const mergesInto=side=>onlyTabInPane&&Boolean(side)&&side!==sourceSide;
    const startBounds=tab.getBoundingClientRect();
    const grabX=startX-startBounds.left,grabY=startY-startBounds.top;
    const gesture=new AbortController(),signal=gesture.signal;
    let dragging=false,finished=false,autoFrame=0,pointerX=startX,pointerY=startY,drop=null,preview=null,ghost=null;
    let mark=null,edge='';
    const markInsertion=(item,side)=>{
      if(mark===item&&edge===side)return;
      mark?.removeAttribute('data-tab-insert');
      mark?.classList.remove('drag-over-l','drag-over-r');
      mark=item;edge=side;
      mark?.setAttribute('data-tab-insert','');
      if(mark)mark.classList.add('drag-over-'+edge);
    };
    const clearPreview=()=>{preview?.remove();preview=null;};
    const showPreview=(side,bounds,label)=>{
      if(!preview){
        preview=document.createElement('div');preview.className='kn-tab-drop-preview';preview.setAttribute('aria-hidden','true');
        preview.append(document.createElement('span'));document.body.append(preview);
      }
      preview.dataset.knDropSide=side;
      Object.assign(preview.style,{left:bounds.left+'px',top:bounds.top+'px',width:bounds.width+'px',height:bounds.height+'px'});
      preview.firstElementChild.textContent=label;
    };
    const peerAnimations=new Map();
    const followPointer=()=>{
      if(!ghost){
        ghost=document.createElement('div');
        ghost.className='kn-tab-drag-ghost';ghost.setAttribute('aria-hidden','true');
        ghost.style.width=startBounds.width+'px';ghost.style.height=startBounds.height+'px';
        ghost.toggleAttribute('data-selected',button.getAttribute('aria-selected')==='true');
        const compact=viewport.closest('.kn-document-bar').hasAttribute('data-compact');
        ghost.toggleAttribute('data-compact',compact);
        const title=document.createElement('span');title.className='kn-tab-drag-title';
        title.textContent=LoopKnowledgeCore.noteTitle(knowledgeFindDocument(button.dataset.knDocument));ghost.append(title);
        const workspace=getComputedStyle(viewport);
        for(const name of ['--canvas','--text','--line'])ghost.style.setProperty(name,workspace.getPropertyValue(name));
        document.body.append(ghost);document.body.classList.add('kn-tab-drag-active');
      }
      // Track the grab point directly, keeping the full tab readable at the window edge.
      const x=Math.max(0,Math.min(pointerX-grabX,window.innerWidth-startBounds.width));
      const y=Math.max(0,Math.min(pointerY-grabY,window.innerHeight-startBounds.height));
      ghost.style.transform=`translate3d(${x}px,${y}px,0)`;
    };
    const scrolled=new Map([[viewport,startScroll]]);
    const restore=()=>{viewport.append(...original);for(const [target,scroll]of scrolled)target.scrollLeft=scroll;};
    const finish=cancel=>{
      if(finished)return;finished=true;
      gesture.abort();
      cancelAnimationFrame(autoFrame);
      bindingSignal.removeEventListener('abort',cancelGesture);
      const landing=ghost?.getBoundingClientRect();
      const committedDrop=!cancel&&owner===activeTask()?drop:null;
      const sameBar=committedDrop?.kind==='bar'&&committedDrop.viewport===viewport;
      if(!sameBar)for(const animation of peerAnimations.values())animation.cancel();
      if(viewport.hasPointerCapture(event.pointerId))viewport.releasePointerCapture(event.pointerId);
      tab.classList.remove('kn-tab-dragging');
      markInsertion(null,'');clearPreview();ghost?.remove();document.body.classList.remove('kn-tab-drag-active');
      if(dragging){
        knowledgeLastTabClick=null;
        if(!committedDrop)restore();
        else if(sameBar)knowledgeSaveTabOrder(viewport,owner);
        else{
          restore();
          if(committedDrop.kind==='bar')knowledgeMoveTab(button.dataset.knDocument,committedDrop.side,committedDrop.index);
          else knowledgeSplitOpen(button.dataset.knDocument,committedDrop.side,{keepSplit:committedDrop.keepSplit});
        }
        knowledgeUpdateTabScroll();
        if(committedDrop?.kind==='bar'&&landing)knowledgeLandDraggedTab(button.dataset.knDocument,landing);
      }
    };
    const cancelGesture=()=>finish(true);
    bindingSignal.addEventListener('abort',cancelGesture,{once:true});
    const place=target=>{
      const peers=[...target.querySelectorAll('[data-kn-document]')].map(item=>item.parentElement).filter(item=>item!==tab);
      // Compare against layout positions. Transforming neighbours must not
      // shift the hit thresholds while they slide into their new positions.
      const bounds=target.getBoundingClientRect();
      const contentLeft=bounds.left-target.scrollLeft;
      // Offscreen tabs can extend underneath the bar controls in layout
      // coordinates. A release over the controls belongs at the nearest end.
      const beforeTrack=pointerX<bounds.left,afterTrack=pointerX>=bounds.right;
      const next=beforeTrack?peers[0]:afterTrack?null:
        peers.find(item=>pointerX<contentLeft+item.offsetLeft+item.offsetWidth/2);
      const hovered=!beforeTrack&&!afterTrack&&peers.find(item=>pointerX>=contentLeft+item.offsetLeft&&pointerX<contentLeft+item.offsetLeft+item.offsetWidth);
      if(hovered)markInsertion(hovered,hovered===next?'l':'r');
      else if(beforeTrack||afterTrack||target!==viewport||pointerX<contentLeft+tab.offsetLeft||pointerX>=contentLeft+tab.offsetLeft+tab.offsetWidth)
        markInsertion(next||peers.at(-1)||null,next?'l':'r');
      const anchor=next||target.querySelector('[data-kn-resource]')?.parentElement||null;
      if(target===viewport&&tab.nextElementSibling!==anchor){
        const before=new Map(peers.map(item=>[item,item.getBoundingClientRect().left]));
        for(const animation of peerAnimations.values())animation.cancel();
        peerAnimations.clear();
        target.insertBefore(tab,anchor);
        if(!matchMedia('(prefers-reduced-motion: reduce)').matches)for(const item of peers){
          const shift=before.get(item)-item.getBoundingClientRect().left;
          if(shift)peerAnimations.set(item,item.animate([{transform:`translateX(${shift}px)`},{transform:'none'}],{duration:130,easing:'ease-out'}));
        }
      }
      return next?peers.indexOf(next):peers.length;
    };
    const contains=(rect,x,y)=>rect.width>0&&rect.height>0&&x>=rect.left&&x<=rect.right&&y>=rect.top&&y<=rect.bottom;
    const hit=()=>{
      drop=null;
      // Header hit testing wins: even at the extreme edge it is only sorting
      // or a cross-pane move, never a request to create a split.
      const bar=[...document.querySelectorAll('.kn-document-bar')].find(bar=>contains(bar.getBoundingClientRect(),pointerX,pointerY));
      if(bar){
        const target=bar.querySelector('.kn-document-tabs'),side=bar.dataset.knTabSide;
        if(!scrolled.has(target))scrolled.set(target,target.scrollLeft);
        drop={kind:'bar',viewport:target,side,index:place(target)};
        const destination=mergesInto(side)&&bar.closest('.kn-split-pane')?.querySelector('.knowledge-note-surface');
        if(destination)showPreview(side,destination.getBoundingClientRect(),'松手合并为单栏');
        else clearPreview();
        return;
      }
      markInsertion(null,'');
      const pointedElement=document.elementFromPoint(pointerX,pointerY);
      const pointedPane=pointedElement?.closest('.kn-split-pane');
      const surface=pointedElement?.closest('.knowledge-note-surface')
        || (mergesInto(pointedPane?.dataset.knSide)&&pointedPane.querySelector('.knowledge-note-surface'));
      if(!surface||!state.knowledgeWorkspace.openIds.some(id=>id!==button.dataset.knDocument)){
        clearPreview();return;
      }

      const bounds=surface.getBoundingClientRect();
      const split=surface.closest('.kn-split');
      const focused=Boolean(split?.dataset.knFocus);
      const half=bounds.width/2;
      const side=split&&!focused
        ? surface.closest('[data-kn-side]').dataset.knSide
        : pointerX<bounds.left+half?'left':'right';
      let previewLeft=bounds.left,previewWidth=bounds.width;
      if(!split){
        const dividerWidth=parseFloat(getComputedStyle(viewport).getPropertyValue('--kn-divider-width'));
        previewWidth=half;
        if(side==='right'){
          previewLeft+=half+dividerWidth;
          previewWidth-=dividerWidth;
        }
      }
      drop={kind:'split',side,keepSplit:focused};
      const sideName=side==='left'?'左':'右';
      const label=!focused&&mergesInto(side)?'松手合并为单栏':split?`在${sideName}栏打开`:`在${sideName}侧分屏`;
      showPreview(side,{left:previewLeft,top:bounds.top,width:previewWidth,height:bounds.height},label);
    };
    const autoScroll=()=>{
      autoFrame=0;if(!dragging||signal.aborted)return;
      if(drop?.kind!=='bar')return;
      const target=drop.viewport,bounds=target.getBoundingClientRect(),before=target.scrollLeft;
      const delta=pointerX<bounds.left+30?-18:pointerX>bounds.right-30?18:0;
      if(!delta)return;
      target.scrollLeft+=delta;
      if(target.scrollLeft!==before){drop.index=place(target);knowledgeUpdateTabScroll();autoFrame=requestAnimationFrame(autoScroll);}
    };
    window.addEventListener('pointermove',move=>{
      if(move.pointerId!==event.pointerId)return;
      if(!dragging&&Math.hypot(move.clientX-startX,move.clientY-startY)<5)return;
      move.preventDefault();pointerX=move.clientX;pointerY=move.clientY;
      if(!dragging){
        dragging=true;knowledgeTabDragClickPending=true;
        viewport.setPointerCapture(event.pointerId);
        knowledgeTabLandings.get(tab)?.cancel();
        tab.classList.add('kn-tab-dragging');
      }
      followPointer();hit();if(!autoFrame)autoFrame=requestAnimationFrame(autoScroll);
    },{passive:false,signal});
    window.addEventListener('pointerup',up=>{if(up.pointerId===event.pointerId)finish(false);},{signal});
    window.addEventListener('pointercancel',cancel=>{if(cancel.pointerId===event.pointerId)cancelGesture();},{signal});
    viewport.addEventListener('lostpointercapture',lost=>{
      if(dragging&&lost.pointerId===event.pointerId&&!viewport.hasPointerCapture(event.pointerId))cancelGesture();
    },{signal});
    window.addEventListener('blur',cancelGesture,{signal});
    document.addEventListener('keydown',key=>{if(dragging&&key.key==='Escape'){key.preventDefault();key.stopImmediatePropagation();cancelGesture();}},{capture:true,signal});
  },{signal:bindingSignal});
}

// Global mode/page width preferences use the v0.1.246 task-data save path.

function knowledgeNotes() { return knowledgeAllDocuments().filter(task => task.knowledgeNote && !task.knowledgeNote.isDeleted && (knowledgeText(task).length || task.knowledgeNote.filePath || !state.tasks.includes(task))); }
// Paths and titles are compared with one normalisation so links, backlinks and
// note identity agree.
function knowledgeNormalizePath(value) {
  const parts=[];
  for(const part of String(value||'').replaceAll('\\','/').split('/')){
    if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);
  }
  return parts.join('/');
}
function knowledgeNormalizeTitle(value) { return String(value??'').normalize('NFC').trim().replace(/\.md$/i,'').toLocaleLowerCase(); }
function knowledgeAbsolutePath(from, relative) {
  const base=String(from||'').replaceAll('\\','/').split('/').slice(0,-1).join('/');
  return knowledgeNormalizePath(base?base+'/'+relative:relative);
}
function knowledgeCurrentEntry(taskId = knowledgeActiveDocument()?.id) { return milkdownEditors.get(noteDraftKey(taskId, ''))?.instance; }
function knowledgeSaveOwner(task) {
  const active=state.tasks.find(t=>t.id===state.activeTaskId);
  if(active&&knowledgeDocument.taskNoteIds(active,state.knowledgeDocuments).includes(task.id))return active;
  return state.tasks.find(t=>knowledgeDocument.taskNoteIds(t,state.knowledgeDocuments).includes(task.id));
}
function knowledgeSaveDirectory(task,ownerId) {
  const owner=ownerId===undefined?knowledgeSaveOwner(task):state.tasks.find(t=>t.id===ownerId);if(!owner)return '';
  const remembered=state.knowledgeWorkspace.saveDirectoriesByTask?.[owner.id];if(remembered)return remembered;
  const ids=new Set(knowledgeDocument.taskNoteIds(owner,state.knowledgeDocuments));
  const saved=knowledgeAllDocuments().filter(n=>ids.has(n.id)&&n.knowledgeNote?.filePath&&n.knowledgeNote.lastSavedHash)
    .sort((a,b)=>(b.knowledgeNote.lastSavedMtime||0)-(a.knowledgeNote.lastSavedMtime||0));
  return saved[0]?.knowledgeNote.filePath.replace(/[\\/][^\\/]+$/,'')||'';
}
function knowledgeRememberSaveDirectory(task,filePath,ownerId) {
  const owner=ownerId===undefined?knowledgeSaveOwner(task):state.tasks.find(t=>t.id===ownerId);if(!owner||!filePath)return;
  const directories=state.knowledgeWorkspace.saveDirectoriesByTask||={};
  directories[owner.id]=filePath.replace(/[\\/][^\\/]+$/,'');
}
async function knowledgeSetMembership(taskId,noteId,joined,button) {
  const owner=state.tasks.find(task=>task.id===taskId),note=knowledgeFindDocument(noteId);
  if(!owner||!note||note.knowledgeNote?.isDeleted||knowledgeMembershipBusy.has(taskId))return;
  const status=button?.closest('[role="menu"]')?.querySelector('[data-kn-membership-status]');
  const report=message=>{
    if(status?.isConnected){status.textContent=message;status.hidden=!message;}
    else if(message)showWorkspaceError(message);
  };
  if(dataProtectionMessage||dataTransferInProgress||taskShareCommitBusy){report('当前数据暂时无法写入，请稍后重试。');return;}
  knowledgeMembershipBusy.add(taskId);
  if(button){button.disabled=true;button.textContent='正在保存归属…';}
  report('');
  const ids=knowledgeDocument.taskNoteIds(owner,state.knowledgeDocuments);
  owner.knowledgeNoteIds=joined?knowledgeDocument.normalizeNoteLinks([...ids,noteId]):ids.filter(id=>id!==noteId);
  try{
    save();
    if(!await flushSave())throw Error('笔记归属保存失败，当前选择已保留，请重试。');
    if(button?.isConnected){
      workbenchClose(false);
      knowledgePane(noteId)?.querySelector('[data-wb-action="more"]')?.focus({preventScroll:true});
    }
    return {success:true};
  }catch(error){
    report(error.message||'笔记归属保存失败，请重试。');
    if(button?.isConnected)button.textContent='重试保存归属';
    return {success:false};
  }finally{
    knowledgeMembershipBusy.delete(taskId);
    for(const item of document.querySelectorAll('[data-kn-action="membership"]')){
      if(item.dataset.ownerTaskId===taskId)item.disabled=false;
    }
  }
}
function knowledgeAttach(note,anchor='',source=null,diskFile=null) {
  const task=state.tasks.find(t=>t.id===state.activeTaskId);if(!task||!note)return;
  if(note.knowledgeNote?.isDeleted)return;
  knowledgePresentedConflicts.delete(note);
  if (diskFile) void handleKnowledgeFileChange({...diskFile,type:'external-changed',noteId:note.knowledgeNote.noteId});
  else if (note.knowledgeNote.filePath) void knowledgeInspectFileChange(note);
  const split=knowledgeSplitLayout(task);
  if(split){
    const side=split.leftTabs.includes(note.id)?'left':split.rightTabs.includes(note.id)?'right':split.active;
    if(state.taskPane==='notes'&&split[side+'Id']===note.id&&!knowledgeActiveResource(task)){
      knowledgeCapturePosition();knowledgeRecordNavigation(source,{kind:'note',id:note.id});
      knowledgeActivateSide(side);
      knowledgeQueueConflictPrompt();
      if(anchor)knowledgeCurrentEntry(note.id)?.locateAnchor(anchor);
      return;
    }
    if(!split[side+'Tabs'].includes(note.id))split[side+'Tabs'].push(note.id);
    split[side+'Id']=note.id;split.active=side;
  }
  knowledgeCapturePosition();knowledgeRecordNavigation(source,{kind:'note',id:note.id});
  knowledgeResourceActive.delete(task.id);knowledgeResourceEpoch++;
  captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});
  knowledgeActiveDocument(task);
  const session=state.knowledgeWorkspace;
  session.openIds=knowledgeDocument.normalizeNoteLinks([...session.openIds,note.id]);
  session.activeId=note.id;session.taskId=task.id;session.lastByTask[task.id]=note.id;
  session.tabsByTask[task.id]=session.openIds.slice();
  if(split)knowledgeCommitTabGroups(split);
  session.recentIds=[note.id,...session.recentIds.filter(id=>id!==note.id)].slice(0,40);
  state.taskPane='notes';save();shellCloseOverlay({restoreFocus:false});render();
  requestAnimationFrame(knowledgeRevealActiveTab);
  if(anchor){let attempts=0;const locate=()=>{if(knowledgeActiveDocument()?.id!==note.id)return;const entry=knowledgeCurrentEntry();if(entry?.root?.isConnected)entry.locateAnchor(anchor);else if(attempts++<30)requestAnimationFrame(locate);};requestAnimationFrame(locate);}
  else knowledgeRestorePosition(knowledgeReadingPositions.get(JSON.stringify([task.id,'note',note.id])));
}
function knowledgeOpenFromPalette(note, query, bodyMatch) {
  const owner = shellActiveTask();
  if (!owner || note.knowledgeNote?.isDeleted) return;
  // Restore the owner's tab session while the flow is active so opening a
  // specific note does not create a blank draft in a first-time workspace.
  knowledgeActiveDocument(owner);
  knowledgeAttach(note);
  if (!query) return;
  let frames = 0;
  const locate = () => {
    if (state.activeTaskId !== owner.id || state.taskPane !== 'notes' || knowledgeActiveDocument()?.id !== note.id) return;
    const editor = knowledgeCurrentEntry(note.id);
    if (!editor?.root.isConnected || !editor.find) {
      if (frames++ < 60) requestAnimationFrame(locate);
      return;
    }
    editor.openSearch(query, { locate: true });
    if (bodyMatch && editor.mode === 'preview' && !editor.find.matches.length) {
      knowledgeSetMode('source', note.id);
      requestAnimationFrame(locate);
    }
  };
  requestAnimationFrame(locate);
}
function knowledgeCloseOtherTabs(keep) {
  const ownerId=state.activeTaskId;
  const pending=state.knowledgeWorkspace.openIds.filter(id=>id!==keep.id),closed=[];
  knowledgeAttach(keep);
  const next=()=>{
    if(state.activeTaskId!==ownerId || !pending.length)return;
    knowledgeRequestClose(pending.shift(),null,{onClosed:note=>{
      closed.push(note.id);
      knowledgeOfferReopen(ownerId,closed);
      next();
    }});
  };
  next();
}

function knowledgeOfferReopen(ownerId, ids) {
  showWorkspaceFeedback(ids.length===1?'已关闭笔记':'已关闭其他页签',
    `<button type="button" data-kn-reopen="${escAttr(JSON.stringify(ids))}" data-owner-id="${escAttr(ownerId)}">重新打开</button>`,
    {source:'knowledge-close'});
}

function knowledgeRequestClose(noteId, trigger, { onClosed, returnFocus } = {}) {
  const note = knowledgeFindDocument(noteId);
  if (!note || !state.knowledgeWorkspace.openIds.includes(noteId)) return { canceled: true };
  captureMountedMilkdownDrafts();
  flushNodeNoteDraft(noteDraftKey(noteId, ''), { persist: true });
  const ownerId = state.activeTaskId;
  const close = () => {
    shellCloseOverlay({ restoreFocus: false });
    knowledgeDetach(noteId);
    if(onClosed)onClosed(note);
    else knowledgeOfferReopen(ownerId,[noteId]);
  };
  if (!knowledgeHasUnsavedContent(note)) {
    close();
    return { success: true };
  }

  clearTimeout(knowledgeAutosaveTimers.get(noteId));
  knowledgeAutosaveTimers.delete(noteId);
  const needsNewFile = () => ['EXTERNAL_CHANGED', 'FILE_MISSING', 'READ_ONLY'].includes(note.knowledgeNote.documentState);
  returnFocus ||= trigger?.dataset.knDetach
    ? `[data-kn-detach="${CSS.escape(noteId)}"]`
    : `[data-kn-document="${CSS.escape(noteId)}"]`;
  shellKnowledgeDialog('关闭前保存笔记？',
    `<p class="knowledge-dialog-copy">「${esc(LoopKnowledgeCore.noteTitle(note))}」还有未保存到文件的内容。</p>
     <p class="knowledge-dialog-copy" role="status" data-kn-close-status></p>
     <p class="knowledge-dialog-copy" role="alert" data-kn-close-error hidden></p>`,
    `<button class="button" type="button" data-action="close-dialog" autofocus>取消</button>
     <button class="button" type="button" data-kn-close-choice="keep">保留草稿并关闭</button>
     <button class="button primary" type="button" data-kn-close-choice="save"></button>`, 460, returnFocus);
  const dialog = shellOverlay().querySelector('.knowledge-dialog');
  dialog.dataset.knowledgeClose = noteId;
  const dismissed = new MutationObserver(() => {
    if (dialog.isConnected) return;
    dismissed.disconnect();
    if (knowledgeHasDocument(note) && state.knowledgeWorkspace.openIds.includes(noteId) &&
        (note.knowledgeNote.documentState === 'DIRTY' || !note.knowledgeNote.filePath)) knowledgeDidEdit(noteId);
  });
  dismissed.observe(shellOverlay(), {childList:true});
  const keep = dialog.querySelector('[data-kn-close-choice="keep"]');
  const commit = dialog.querySelector('[data-kn-close-choice="save"]');
  const closeButtons = [...dialog.querySelectorAll('button')];
  const status = dialog.querySelector('[data-kn-close-status]');
  const error = dialog.querySelector('[data-kn-close-error]');
  const updateLabel = () => { commit.textContent = needsNewFile() ? '另存并关闭' : '保存并关闭'; };
  updateLabel();
  dialog.querySelector('[autofocus]')?.focus();

  async function finish(saveFile) {
    if (dialog.hasAttribute('aria-busy')) return;
    dialog.setAttribute('aria-busy', 'true');
    closeButtons.forEach(button => { button.disabled = true; });
    status.textContent = saveFile ? '正在保存笔记…' : '正在保留草稿…';
    error.hidden = true;
    try {
      if (saveFile) {
        const result = await saveKnowledgeTask(noteId, { saveAs: needsNewFile() });
        if (result?.canceled) return;
        if (!result?.success) throw new Error(result?.message || '保存失败，请重试。');
        if (note.knowledgeNote.dirty) throw new Error('保存期间笔记又有修改，请再次保存。');
      } else {
        await flushKnowledgeRecovery(note.knowledgeNote.noteId, { strict: true });
        save();
        if (!(await flushSave())) throw new Error('草稿未能保存到 Loop，请重试。');
      }
      if (!dialog.isConnected || state.activeTaskId !== ownerId || !knowledgeHasDocument(note)) return;
      dialog.removeAttribute('aria-busy');
      close();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      dialog.removeAttribute('aria-busy');
      closeButtons.forEach(button => { button.disabled = false; });
      status.textContent = '';
      updateLabel();
      if (dialog.isConnected) (saveFile ? commit : keep).focus({ preventScroll: true });
    }
  }
  keep.onclick = () => void finish(false);
  commit.onclick = () => void finish(true);
  return { canceled: true };
}

function knowledgeDetach(noteId) {
  const task=state.tasks.find(t=>t.id===state.activeTaskId);if(!task)return;
  captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});
  const session=state.knowledgeWorkspace,index=session.openIds.indexOf(noteId);
  session.recentIds=[noteId,...session.recentIds.filter(id=>id!==noteId)].slice(0,40);
  const split=knowledgeSplitLayout(task);
  const returning=!knowledgeActiveResource()&&session.activeId===noteId?knowledgeTakeReturn({kind:'note',id:noteId}):null;
  if(split){
    for(const side of ['left','right']){
      const position=split[side+'Tabs'].indexOf(noteId);
      split[side+'Tabs']=split[side+'Tabs'].filter(id=>id!==noteId);
      if(split[side+'Id']===noteId)split[side+'Id']=split[side+'Tabs'][Math.max(0,position-1)]||'';
    }
    knowledgeCommitTabGroups(split);
  }
  session.openIds=session.openIds.filter(id=>id!==noteId);
  if(session.activeId===noteId)session.activeId=session.openIds[Math.max(0,index-1)]||'';
  session.lastByTask[task.id]=session.activeId;
  session.tabsByTask[task.id]=session.openIds.slice();
  save();if(returning)knowledgeReturnTo(returning);else render();
  const focus=document.querySelector(`[data-kn-document="${CSS.escape(session.activeId)}"]`)||document.querySelector('.knowledge-pane [data-wb-action="more"]');
  focus?.focus({preventScroll:true});
}
function knowledgePreserveTaskNote(task) {
  const keepMain=!task.knowledgeNote?.isDeleted&&Boolean(task.notes?.trim()||task.knowledgeNote?.filePath);
  if(keepMain&&!state.knowledgeDocuments.some(note=>note.id===task.id))state.knowledgeDocuments.push({id:task.id,title:LoopKnowledgeCore.noteTitle(task),creatorTaskId:task.id,notes:task.notes,knowledgeNote:structuredClone(task.knowledgeNote),createdAt:task.createdAt,updatedAt:task.updatedAt});
  // An imported note can outlive the source task and its Recently Deleted entry.
  for(const note of state.knowledgeDocuments){
    const assets=(task.sharedAssets||[]).filter(asset=>asset.owners?.includes(note.id));
    if(!assets.length)continue;
    const byId=new Map((note.sharedAssets||[]).map(asset=>[asset.id,asset]));
    for(const asset of assets)byId.set(asset.id,{...asset,taskId:asset.taskId||task.id,owners:[note.id]});
    note.sharedAssets=[...byId.values()];
  }
  return keepMain;
}
function knowledgeRejoinTaskNote(task) {
  const note=state.knowledgeDocuments.find(note=>note.id===task.id);if(!note)return;
  task.notes=note.notes;task.knowledgeNote=note.knowledgeNote;
  state.knowledgeDocuments=state.knowledgeDocuments.filter(candidate=>candidate!==note);
}
async function knowledgeOpenFile() {
  const owner=state.tasks.find(t=>t.id===state.activeTaskId);if(!owner||!desktopKnowledgeFile?.choose)return;
  const result=await desktopKnowledgeFile.choose({boundPaths:[]});if(result?.canceled)return;
  if(!result?.success){shellToast(result?.message||'打开文件失败，请重试。');return;}
  const canonical=path=>knowledgeDocument.canonicalFilePath(path,desktopPlatform);
  let note=knowledgeAllDocuments().find(n=>!n.knowledgeNote.isDeleted&&n.knowledgeNote.filePath&&canonical(n.knowledgeNote.filePath)===canonical(result.filePath));
  if(!note){
    const stamp=now(),documentId=id('document'),title=result.filePath.split(/[\\/]/).at(-1).replace(/\.md$/i,'');
    note={id:documentId,title,creatorTaskId:'',notes:result.content,createdAt:stamp,updatedAt:stamp,knowledgeNote:knowledgeDocument.markDocumentSaved(knowledgeDocument.createKnowledgeNoteMetadata({taskId:documentId,title,createdAt:stamp}),result)};
    if(result.readOnly)note.knowledgeNote=knowledgeDocument.markDocumentReadOnly(note.knowledgeNote);
    state.knowledgeDocuments.push(note);rememberKnowledgeAssetFiles(result.assetFiles,note.knowledgeNote.noteId);rememberKnowledgeAssetDiagnostics(note.knowledgeNote.noteId,result);
    await syncKnowledgeFileWatcher(note);
  }
  if(owner.id===state.activeTaskId)knowledgeAttach(note,'',null,result);
  else {
    await handleKnowledgeFileChange({...result,type:'external-changed',noteId:note.knowledgeNote.noteId});
    const session=state.knowledgeWorkspace;session.tabsByTask[owner.id]=knowledgeDocument.normalizeNoteLinks([...(session.tabsByTask[owner.id]||[]),note.id]);session.recentIds=[note.id,...session.recentIds.filter(id=>id!==note.id)].slice(0,40);session.lastByTask[owner.id]=note.id;save();
  }
}
function knowledgeDetail(task) {
  const note=task.knowledgeNote,updated=note.updatedAt||task.updatedAt;
  const location=note.filePath?.replace(/\\/g,'/').split('/').at(-1)||'Loop 草稿';
  const time=updated?new Date(updated).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
  return [location,time].filter(Boolean).join(' · ');
}
function knowledgeRendererForTask(task) { return LoopKnowledgeEditor.createRenderer(knowledgeEditorOptions(task)); }
function knowledgeEditorOptions(task) {
  const noteId = LoopKnowledgeCore.noteId(task);
  return { noteId, getNotes: knowledgeNotes, getCurrentNote: () => knowledgeAllDocuments().find(t => t.id === task.id),
    getContent: knowledgeText, noteDetail: knowledgeDetail,
    autoSpacing: () => state.uiPreferences.knowledgeAutoSpacing,
    resolveImage: (_id, source) => {
      if (source.startsWith('loop-asset:') && typeof taskShareImage === 'function') {
        const owner = knowledgeAllDocuments().find(item => LoopKnowledgeCore.noteId(item) === _id);
        return taskShareImage(owner?.id || task.id, source);
      }
      if (source.startsWith('task-image:')) return state.attachments?.images?.[source.slice(11)] || '';
      const scope=state.knowledgeAssetScopes?.[_id]||{};
      if(scope[source])return scope[source];
      try{return scope[decodeURIComponent(source)]||'';}catch{return '';}
    },
    onSelectionChange: () => { shellRefreshNoteFormatState(); },
    onFeedback: message=>shellToast(message),
    onImageMenu: (image,point,copy,layout) => {
      const alignments=[['left','左对齐'],['center','居中'],['right','右对齐']];
      const align=layout?'<div class="menu-divider"></div>'+alignments.map(([value,label])=>{
        const checked=layout.align===value;
        return `<button type="button" role="menuitemradio" aria-checked="${checked}" data-image-align="${value}"><span>${label}</span>${checked?shellIcon('check'):''}</button>`;
      }).join(''):'';
      const remove=layout?.remove?'<div class="menu-divider"></div><button type="button" role="menuitem" data-remove-table-image>从单元格移除图片</button>':'';
      const menu=shellMountSurface('<div class="surface-popover wb-menu" role="menu" aria-label="图片操作"><div class="wb-menu-list"><button type="button" role="menuitem" data-copy-image>复制图片</button>'+align+remove+'</div></div>',image,180);
      menu.style.left=Math.max(8,Math.min(point.x,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(point.y,innerHeight-menu.offsetHeight-8))+'px';
      menu.querySelector('button').onclick=()=>{shellCloseOverlay({restoreFocus:false});void copy();};menu.querySelector('button').focus();
      menu.querySelectorAll('[data-image-align]').forEach(button=>{button.onclick=()=>{shellCloseOverlay({restoreFocus:false});layout.set({align:button.dataset.imageAlign});};});
      const removeButton=menu.querySelector('[data-remove-table-image]');
      if(removeButton)removeButton.onclick=()=>{shellCloseOverlay({restoreFocus:false});layout.remove();};
    },
    onSave: () => void saveKnowledgeTask(task.id),
    onFinishInput: async () => {
      captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});save();
      if(!(await flushSave()))return false;
      if(!task.knowledgeNote.filePath)return true;
      const pending=['DIRTY','EXTERNAL_CHANGED','FILE_MISSING'];
      if(!pending.includes(task.knowledgeNote.documentState))return true;
      const result=await saveKnowledgeTask(task.id,{automatic:task.knowledgeNote.documentState==='DIRTY'});
      return result?.canceled?!pending.includes(task.knowledgeNote.documentState):result;
    },
    onTableTools: () => knowledgeTableTools(),
    onTableMenu: context => knowledgeTableMenu(context),
    onTableRangeSelect: () => {
      if(shellOverlay()?.querySelector('.kn-table-menu'))shellCloseOverlay({restoreFocus:false});
    },
    onToggleMode: () => knowledgeSetMode(shellKnowledgeMode(task.id) === 'preview' ? 'edit' : 'preview',task.id),
    onEditForSearch: () => knowledgeSetMode('source',task.id),
    onOpenLink: link => knowledgeOpenLink(link, task),
    onRelativeLink: url => knowledgeOpenRelative(url, task),
    onExternalLink: url => void knowledgeOpenResource(url,task),
    onResourceMenu: (href,trigger,point)=>knowledgeResourceLinkMenu(href,task,trigger,point),
    uploadImage: async (dataUrl, fileName) => {
      if (!knowledgeHasDocument(task)) throw new Error('笔记已删除');
      const imageId = id('image'), reference = 'task-image:' + imageId;
      // Reuse the managed attachment staging API. In the production desktop
      // environment success means the image is already durable on disk.
      if (!desktopKnowledgeFile?.stageAssets) throw new Error('请在 Loop 桌面应用中上传图片');
      const receipt = await desktopKnowledgeFile.stageAssets({noteId, assets: [{source: reference, dataUrl}]});
      if (receipt?.success === false) throw new Error(receipt.message || '图片暂存失败');
      if (!knowledgeHasDocument(task)) throw new Error('笔记已删除');
      state.attachments = normalizeAttachments(state.attachments);
      state.attachments.images[imageId] = dataUrl;
      save(); if (!(await flushSave())) throw new Error('附件记录未能保存，请重试');
      return `![${String(fileName || '图片').replace(/[\[\]\r\n]/g, ' ')}](${reference})`;
    },
  };
}
function knowledgeSetMode(mode,taskId=knowledgeActiveDocument()?.id) {
  if(!['edit','source','preview'].includes(mode))return;
  captureMountedMilkdownDrafts(); flushNodeNoteDrafts({persist:true});
  const split=knowledgeSplitLayout(),side=split&&split.leftId===taskId?'left':split&&split.rightId===taskId?'right':'';
  if(side)split[side+'Mode']=mode;else applySetting('knowledge-mode', mode);
  save(); render();
}
function knowledgeReceipt(task) {
  return knowledgeSavePresentation(task);
}
function knowledgeSaveStatus(task) {
  const status=knowledgeSaveResults.get(task.id);
  return status && (status.filePath||null)===(task.knowledgeNote.filePath||null)?status:null;
}
function knowledgeSavePresentation(task) {
  const bound=Boolean(task.knowledgeNote?.filePath);
  return {
    ...knowledgeReceiptState(task),
    destination:bound?'file':'loop',
    shortcut:`⌘ / Ctrl + S ${bound?'保存到文件':'选择位置并保存'}`,
    menuLabel:bound?'保存到文件':'保存…',
  };
}
function knowledgeReceiptState(task) {
  const status = knowledgeSaveStatus(task), note = task.knowledgeNote;
  if (knowledgeFileWriteBusy.has(task.id)) return {text:'保存中…', state:'saving'};
  if (['EXTERNAL_CHANGED','FILE_MISSING','READ_ONLY'].includes(note.documentState)) return {text:SHELL_KNOWLEDGE_STATE_LABELS[note.documentState]+' · 当前内容仍保留',state:'conflict'};
  if (status?.error) return {text:'保存失败 · 点击保存重试', state:'failed'};
  if (note.filePath && state.knowledgeFileIssues?.[note.noteId]) return {text:'文件未同步 · 当前内容仍保留',state:'failed'};
  if (nodeNoteDrafts.has(noteDraftKey(task.id,'')) || knowledgeAutosaveTimers.has(task.id)) return {text:'等待保存…',state:'pending'};
  if (localSaveOutcome === 'failed') return {text:'本地保存失败 · 当前内容仍在本页',state:'failed'};
  if (note.filePath && note.dirty) return {text:pendingPayload||saveInFlight||knowledgeRecoveryTimers.has(note.noteId)?'文件未同步 · 正在保留草稿…':'草稿已保留 · 文件尚未同步',state:'pending'};
  if (!note.filePath && (pendingPayload || saveInFlight)) return {text:'正在保留草稿…',state:'pending'};
  return {text:note.filePath ? '已保存到文件' : '草稿已保留 · 尚未保存为文件',state:note.filePath?'saved':'draft'};
}
function knowledgeSyncTabLabel(button, note) {
  const { title, description, stem, extension, unsaved } = knowledgeTabDetails(note);
  const label = button.querySelector('[data-kn-stem]');
  const suffix = button.querySelector('.kn-tab-extension');
  const close = button.parentElement.querySelector('[data-kn-detach]');
  button.title = description + '\n双击或按 F2 重命名';
  button.setAttribute('aria-label', description);
  close.setAttribute('aria-label', '关闭笔记：' + title);
  close.title = '关闭笔记：' + title;
  close.toggleAttribute('data-unsaved', unsaved);
  if (label.dataset.knStem === stem && suffix.textContent === extension) return false;
  label.dataset.knStem = stem;
  suffix.textContent = extension;
  return true;
}

function knowledgeUpdateChrome(task) {
  updateSaveStatusbar();
  const pane = knowledgePane(task?.id);
  if (!pane || pane.dataset.taskId !== task?.id) return;
  const noteState=shellKnowledgeState(task);
  pane.dataset.knowledgeState=noteState.key;
  document.querySelectorAll('[data-kn-document]').forEach(button=>{
    if(button.dataset.knDocument!==task.id)return;
    if (knowledgeSyncTabLabel(button, task)) knowledgeLayoutTabs(knowledgeTabsBindings.get(button.closest('.kn-document-bar')));
  });
  const receipt = knowledgeReceipt(task), target = pane.querySelector('[data-kn-receipt]');
  if (target) {target.textContent = receipt.text;target.dataset.state=receipt.state;target.title=knowledgeSaveStatus(task)?.error||receipt.text;target.hidden=receipt.state!=='conflict' && (receipt.state!=='failed' || (localSaveOutcome==='failed' && !knowledgeSaveStatus(task)?.error && !state.knowledgeFileIssues?.[task.knowledgeNote.noteId]));}
  const saveButton = pane.querySelector('[data-note-save]');
  if (saveButton) {saveButton.hidden=receipt.state==='saved';saveButton.disabled=knowledgeFileWriteBusy.has(task.id); saveButton.title=receipt.shortcut;saveButton.innerHTML=shellIcon('check')+(knowledgeFileWriteBusy.has(task.id)?'保存中…':'保存');}
  const metadata=pane.querySelector('[data-note-metadata]');
  if(metadata)metadata.textContent=knowledgeMetadata(task);
  const pathButton=pane.querySelector('.kn-meta [data-kn-action="copy-path"]');
  if(pathButton){
    const path=knowledgeRelativePath(task);
    pathButton.textContent=path;pathButton.title='复制相对路径：'+path;
  }
  const menuSave=document.querySelector(`[data-knowledge-save-label][data-task-id="${CSS.escape(task.id)}"]`);
  if(menuSave){menuSave.textContent=receipt.menuLabel;menuSave.disabled=knowledgeFileWriteBusy.has(task.id);}
  pane.querySelector('[data-note-recovery]')?.remove();
}

// Names used by the old draft hooks now have one implementation and one state.
function note23EvaluateDraft(task) { knowledgeUpdateChrome(task); }
function note23UpdateChrome(task) { knowledgeUpdateChrome(task); }
function note23Headings(text) { return LoopKnowledgeCore.headings(text); }
function note23FileName(task) { return LoopKnowledgeCore.noteTitle(task); }
function note23RefreshOutline(task) { knowledgeRefreshPanels(task); }

function knowledgeDidEdit(taskId) {
  const task = knowledgeAllDocuments().find(t => t.id === taskId); if(!task)return;
  knowledgeSaveResults.delete(taskId);
  clearTimeout(knowledgeAutosaveTimers.get(taskId));
  knowledgeAutosaveTimers.set(taskId,setTimeout(()=>{
    knowledgeAutosaveTimers.delete(taskId);
    const entry=knowledgeCurrentEntry(taskId);
    if(entry?.view?.composing||entry?.activeTableCell?.composing){knowledgeDidEdit(taskId);return;}
    void knowledgeAutoSave(taskId);
  },1200));
  knowledgeUpdateChrome(task);
  clearTimeout(knowledgeIndexTimer);knowledgeIndexTimer=setTimeout(()=>{
    for(const pane of document.querySelectorAll('.knowledge-pane[data-task-id]')){
      const visible=knowledgeFindDocument(pane.dataset.taskId);
      if(visible)knowledgeRefreshPanels(visible);
    }
  },500);
}
async function knowledgeAutoSave(taskId) {
  const task=knowledgeAllDocuments().find(t=>t.id===taskId); if(!task)return;
  if(task.knowledgeNote.filePath) {
    if(task.knowledgeNote.documentState==='DIRTY') await saveKnowledgeTask(taskId,{automatic:true});
    return;
  }
  return knowledgeSaveQueue.run(taskId,async()=>{
    if(!knowledgeHasDocument(task))return {canceled:true};
    knowledgeFileWriteBusy.add(taskId);knowledgeUpdateChrome(task);
    try {
      captureMountedMilkdownDrafts();flushNodeNoteDraft(noteDraftKey(taskId,''),{persist:true});
      const content=task.notes;
      await flushKnowledgeRecovery(task.knowledgeNote.noteId,{strict:true});
      await knowledgeRecoveryWriteQueue;
      save();if(!(await flushSave()))throw new Error('本地笔记未能持久化');
      knowledgeSaveResults.set(taskId,{content,filePath:null});
      return {success:true,content,internal:true};
    }catch(error){knowledgeSaveResults.set(taskId,{error:error.message,filePath:null});return {success:false,message:error.message};}
    finally{knowledgeFileWriteBusy.delete(taskId);knowledgeUpdateChrome(task);const pane=knowledgePane(taskId);if(pane)knowledgeSyncNotice(task,pane);}
  });
}
const knowledgePriorSave = saveKnowledgeTask;
saveKnowledgeTask = function knowledgeSerializedSave(taskId, options={}) {
  clearTimeout(knowledgeAutosaveTimers.get(taskId));knowledgeAutosaveTimers.delete(taskId);
  const unbound=knowledgeAllDocuments().find(t=>t.id===taskId);
  if(unbound && !unbound.knowledgeNote.filePath && options.automatic) return knowledgeAutoSave(taskId);
  return knowledgeSaveQueue.run(taskId,async()=>{
    const task=knowledgeAllDocuments().find(t=>t.id===taskId);if(!task)return {canceled:true};
    if(options.automatic && (task.knowledgeNote.documentState!=='DIRTY' ||
        shellOverlay()?.querySelector('[data-knowledge-close]')?.dataset.knowledgeClose===taskId)) return {canceled:true};
    const generation=knowledgeGenerations.get(taskId)||0;
    knowledgeFileWriteBusy.add(taskId);knowledgeSaveResults.delete(taskId);knowledgeUpdateChrome(task);
    let result;
    try {
      // Recovery must land before a disk write or a user-selected Save As path.
      captureMountedMilkdownDrafts();flushNodeNoteDraft(noteDraftKey(taskId,''),{persist:true});
      await flushKnowledgeRecovery(task.knowledgeNote.noteId,{strict:true});
      result=await knowledgePriorSave(taskId,options);
      if((knowledgeGenerations.get(taskId)||0)!==generation)return result;
      if(result?.success)knowledgeSaveResults.set(taskId,{content:result.content??task.notes,filePath:task.knowledgeNote.filePath||null});
      else if(!result?.canceled && result?.code!=='EXTERNAL_CHANGE_REQUIRES_CONFIRMATION')knowledgeSaveResults.set(taskId,{error:result?.message||'保存未完成，请重试',filePath:task.knowledgeNote.filePath||null});
    }catch(error){result={success:false,code:'SAVE_FAILED',message:error.message};knowledgeSaveResults.set(taskId,{error:error.message,filePath:task.knowledgeNote.filePath||null});}
    finally{
      knowledgeFileWriteBusy.delete(taskId);knowledgeUpdateChrome(task);
      if(knowledgeDeferredFileEvents.has(taskId)){knowledgeDeferredFileEvents.delete(taskId);void knowledgeInspectFileChange(task);}
      knowledgeQueueConflictPrompt();
      const pane=knowledgePane(taskId);
      if(pane?.dataset.taskId===taskId)knowledgeSyncNotice(task,pane);
    }
    return result;
  });
};
const knowledgePriorReload = reloadKnowledgeTask;
reloadKnowledgeTask = async function knowledgeReloadWithReceipt(taskId) {
  const result = await knowledgeSaveQueue.run(taskId, () => knowledgePriorReload(taskId));
  if (result?.success) {
    knowledgeSaveResults.delete(taskId);
    const task=knowledgeAllDocuments().find(t=>t.id===taskId),pane=knowledgePane(taskId);
    if(task){knowledgeUpdateChrome(task);if(pane?.dataset.taskId===taskId)knowledgeSyncNotice(task,pane);}
  }
  return result;
};
function knowledgeSyncNotice(task,pane) {
  pane.querySelector('[data-kn-save-error]')?.remove();
  const error=knowledgeSaveStatus(task)?.error;
  if(!error || renderShellKnowledgeNotice(task,shellKnowledgeState(task)))return;
  const notice=document.createElement('div');notice.className='knowledge-notice attention';notice.dataset.knSaveError='true';notice.setAttribute('role','status');
  const text=document.createElement('span');text.textContent=error;notice.append(text);
  const retry=document.createElement('button');retry.type='button';retry.className='text-button';retry.textContent='重试';retry.onclick=()=>void saveKnowledgeTask(task.id);notice.append(retry);
  pane.querySelector('.knowledge-note-surface')?.before(notice);
}
function knowledgeBindOutlineDivider(body, aside, noteId) {
  if (knowledgeOutlineBindings.has(body)) return;
  const divider = document.createElement('div');
  divider.className = 'kn-outline-divider';
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', '调整大纲宽度');
  divider.setAttribute('aria-controls', aside.id);
  divider.setAttribute('aria-orientation', 'vertical');
  body.insertBefore(divider, aside);

  const controller = new AbortController(), { signal } = controller;
  let gesture = null;
  let minimum = 144, maximum = 420, width = 0;
  const applyWidth = requested => {
    const next = Math.min(maximum, Math.max(minimum, Math.round(requested)));
    if (next !== width) {
      width = next;
      body.style.setProperty('--kn-outline-width', `${width}px`);
      divider.setAttribute('aria-valuenow', String(width));
    }
  };
  const finish = cancel => {
    if (!gesture) return;
    const completed = gesture;
    gesture = null;
    document.body.classList.remove('kn-outline-resizing');
    if (divider.hasPointerCapture(completed.id)) divider.releasePointerCapture(completed.id);
    if (!cancel && width !== completed.width) knowledgeOutlineWidths.set(noteId, width);
    sync();
  };
  const sync = () => {
    // A narrow note pane already stacks the outline above the document.
    // Keep its preferred side width for when it has room again.
    if (!divider.getClientRects().length) {
      finish(true);
      return;
    }
    const dividerWidth = divider.offsetWidth;
    maximum = Math.min(420, Math.max(0, body.clientWidth - dividerWidth - 260));
    minimum = Math.min(144, maximum);
    body.style.setProperty('--kn-outline-viewport-height', `${body.clientHeight}px`);
    divider.setAttribute('aria-valuemin', String(minimum));
    divider.setAttribute('aria-valuemax', String(maximum));
    const defaultWidth = parseFloat(getComputedStyle(body).getPropertyValue('--kn-outline-default'));
    applyWidth(gesture?.requested ?? knowledgeOutlineWidths.get(noteId) ?? defaultWidth);
  };
  const resize = new ResizeObserver(sync);
  resize.observe(body);
  knowledgeOutlineBindings.set(body, () => {
    finish(true);
    resize.disconnect();
    controller.abort();
    divider.remove();
    body.style.removeProperty('--kn-outline-width');
    body.style.removeProperty('--kn-outline-viewport-height');
    knowledgeOutlineBindings.delete(body);
  });
  sync();

  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || gesture) return;
    event.preventDefault();
    gesture = { id: event.pointerId, x: event.clientX, width };
    divider.setPointerCapture(event.pointerId);
    document.body.classList.add('kn-outline-resizing');
  }, { signal });
  divider.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    event.preventDefault();
    gesture.requested = gesture.width + gesture.x - event.clientX;
    applyWidth(gesture.requested);
  }, { signal });
  divider.addEventListener('pointerup', event => {
    if (gesture?.id === event.pointerId) finish(false);
  }, { signal });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    divider.addEventListener(type, event => {
      if (gesture?.id === event.pointerId) finish(true);
    }, { signal });
  }
  window.addEventListener('blur', () => finish(true), { signal });
  window.addEventListener('keydown', event => {
    if (!gesture || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finish(true);
  }, { signal, capture: true });
  divider.addEventListener('keydown', event => {
    if (event.isComposing || gesture || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? minimum : event.key === 'End' ? maximum
      : width + (event.key === 'ArrowLeft' ? 1 : -1) * (event.shiftKey ? 40 : 10);
    applyWidth(next);
    knowledgeOutlineWidths.set(noteId, width);
  }, { signal });
}

function knowledgeOutlineOpen(task, pane = knowledgePane(task.id), headings = LoopKnowledgeCore.headings(knowledgeText(task))) {
  return knowledgePanels.has(task.id) || (headings.length>0 && !pane?.closest('.kn-split') && !knowledgeOutlineClosed.has(task.id));
}
function knowledgeRefreshPanels(task) {
  const pane=knowledgePane(task?.id),body=pane?.querySelector('.knowledge-body');
  if(!body)return;
  let aside=body.querySelector('.kn-side-panel');
  const headings=LoopKnowledgeCore.headings(LoopKnowledgeCore.sourceFormat(knowledgeText(task)).text);
  const outline=knowledgeOutlineOpen(task,pane,headings),backlinks=knowledgeBacklinkPanels.has(task.id);
  if(!outline)knowledgeOutlineBindings.get(body)?.();
  if(!outline&&!backlinks){aside?.remove();body.knowledgeHeadings=null;return;}
  if(!aside){
    aside=document.createElement('aside');
    aside.className='kn-side-panel';
    aside.id=`kn-side-panel-${encodeURIComponent(task.id)}`;
    body.append(aside);
  }
  aside.setAttribute('aria-label',outline&&backlinks?'笔记信息':outline?'笔记大纲':'反向链接');
  if(outline)knowledgeBindOutlineDivider(body,aside,task.id);
  const base=Math.min(...headings.map(h=>h.level),6);
  const outlineHtml=outline?`<section class="kn-outline"><header><strong>大纲</strong><button type="button" class="icon-button" data-kn-action="panels" aria-label="关闭大纲">${shellIcon('close')}</button></header><nav aria-label="笔记大纲">${headings.length?headings.map((h,i)=>`<button type="button" class="kn-outline-link" style="padding-left:${8+(h.level-base)*12}px" data-kn-heading="${i}" title="${escAttr(h.text)}">${esc(h.text)}</button>`).join(''):'<p>添加标题后会显示在这里</p>'}</nav></section>`:'';
  const html=outlineHtml+(backlinks?knowledgeRenderBacklinks(task):'');
  if(aside.knowledgeHTML!==html){aside.innerHTML=html;aside.knowledgeHTML=html;}
  body.knowledgeHeadings=outline?headings:null;
  knowledgeUpdateOutlineActive(task);
}

function knowledgeRenderBacklinks(task) {
  const notes=knowledgeNotes();
  // Index titles and paths once: resolving every link against every note made a
  // 1,100-reference panel block for about half a second (KN-39).
  const byTitle=new Map(), byId=new Map(), byPath=new Map();
  for(const note of notes){
    byId.set(note.id,note);
    // Stable links address the note's own identifier, which may differ from the
    // task id when a note is shared between tasks.
    byId.set(LoopKnowledgeCore.noteId(note),note);
    const filePath=note.knowledgeNote?.filePath;
    if(filePath)byPath.set(knowledgeNormalizePath(filePath),note);
    for(const title of [LoopKnowledgeCore.noteTitle(note),note.title,...(note.knowledgeNote?.aliases||[])]){
      const key=knowledgeNormalizeTitle(title||'');
      if(!key)continue;
      if(!byTitle.has(key))byTitle.set(key,[]);
      // A note's display title, stored title and aliases may be identical.
      // Only different documents make a title ambiguous.
      if(!byTitle.get(key).some(candidate=>candidate.id===note.id))byTitle.get(key).push(note);
    }
  }
  const targetPath=task.knowledgeNote?.filePath?knowledgeNormalizePath(task.knowledgeNote.filePath):null;
  const backlinks=[];const seen=new Set();
  for(const note of notes){
    if(note.id===task.id||seen.has(note.id))continue;
    const text=knowledgeText(note);let cached=knowledgeBacklinkCache.get(note.id);
    if(cached?.text!==text){cached={text,links:LoopKnowledgeCore.links(text),relatives:LoopKnowledgeCore.relativeLinks(text)};knowledgeBacklinkCache.set(note.id,cached);}
    const matches=link=>{
      const target=link.target||'';
      if(target.startsWith('note:'))return byId.get(target.slice(5))?.id===task.id;
      const candidates=byTitle.get(knowledgeNormalizeTitle(target))||[];
      return candidates.length===1&&candidates[0].id===task.id;
    };
    const hit=cached.links.find(matches)||(targetPath&&note.knowledgeNote?.filePath
      ? cached.relatives.find(link=>knowledgeAbsolutePath(note.knowledgeNote.filePath,link.dest)===targetPath)
      : null);
    if(hit){
      seen.add(note.id);
      const lineStart=text.lastIndexOf('\n',Math.max(0,hit.from-1))+1;
      const excerpt=text.slice(Math.max(lineStart,hit.from-60),Math.max(hit.to,hit.from+100)).trim().replace(/\s+/g,' ');
      backlinks.push({note,excerpt});
    }
  }
  return `<section class="kn-backlinks"><header><strong>反向链接 <small>${backlinks.length}</small></strong><button type="button" class="icon-button" data-kn-action="backlinks" aria-label="关闭反向链接">${shellIcon('close')}</button></header>${backlinks.map(({note,excerpt})=>`<button type="button" class="kn-backlink" data-kn-note="${escAttr(note.id)}"><span>${esc(LoopKnowledgeCore.noteTitle(note))}</span><small>${esc(excerpt)}</small></button>`).join('')||'<p>暂无笔记引用</p>'}</section>`;
}

function knowledgeSetOutlineActive(body, index) {
  const previous=body.querySelector('.kn-outline-link[aria-current]');
  const next=body.querySelector(`[data-kn-heading="${index}"]`);
  if(previous===next)return;
  previous?.removeAttribute('aria-current');previous?.classList.remove('is-active');
  next?.setAttribute('aria-current','location');next?.classList.add('is-active');
}
function knowledgeUpdateOutlineActive(task) {
  const body=knowledgePane(task.id)?.querySelector('.knowledge-body');
  const headings=body?.knowledgeHeadings,editor=knowledgeCurrentEntry(task.id);
  if(!body?.clientHeight||!headings?.length||!editor?.root.isConnected||!body.querySelector('.kn-outline'))return;
  if(body.knowledgeOutlineJump)return;
  const top=body.getBoundingClientRect().top+52;
  const index=editor.headingAtHeight(headings,top);
  knowledgeSetOutlineActive(body,Math.max(0,index));
}
function knowledgeOpen(task,anchor='') {
  if(!state.tasks.includes(task)){knowledgeAttach(task,anchor);return;}
  captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});void flushPendingKnowledgeRecoveries();
  openTaskFromGlobalList(task.id);
  state.activeTaskId=task.id;state.selectedNodeId='';state.taskPane='notes';state.settingsOpen=false;state.reviewOpen=false;state.calendarOpen=false;
  const note=knowledgeActiveDocument(task);if(note){const session=state.knowledgeWorkspace;session.recentIds=[note.id,...session.recentIds.filter(id=>id!==note.id)].slice(0,40);}save();
  shellCloseOverlay({restoreFocus:false});render();
  if(anchor){let attempts=0;const locate=()=>{const editor=knowledgeCurrentEntry(note?.id);if(editor)editor.locateAnchor(anchor);else if(attempts++<30)requestAnimationFrame(locate);};requestAnimationFrame(locate);}
}
function knowledgeOpenLink(link,origin) {
  const resolved=LoopKnowledgeCore.resolve(link.target,knowledgeNotes(),origin);
  if(resolved.status==='resolved'){knowledgeAttach(resolved.note,link.anchor,knowledgeCapturePosition());return;}
  if(resolved.status==='ambiguous'){knowledgeShowSwitcher('',resolved.candidates,link.anchor);return;}
  const deleted=knowledgeAllDocuments().find(task=>task.knowledgeNote?.isDeleted && (link.target==='note:'+LoopKnowledgeCore.noteId(task)||LoopKnowledgeCore.noteTitle(task)===link.target));
  const archived=deleted && state.recentlyDeleted.find(entry=>entry.kind==='note' && entry.ownerTaskId===deleted.id);
  if(archived){
    shellKnowledgeDialog('目标笔记已移除',`<p class="knowledge-dialog-copy">${esc(LoopKnowledgeCore.noteTitle(deleted))} 可从最近删除中恢复。</p>`,'<button class="button" data-action="close-dialog">取消</button><button class="button primary" id="kn-restore-target">恢复笔记</button>');
    document.querySelector('#kn-restore-target').onclick=async()=>{await recovery26RestoreMany([archived.id],{restoreMoved:true});const restored=knowledgeAllDocuments().find(task=>task.id===deleted.id);if(restored)knowledgeOpen(restored,link.anchor);};return;
  }

  shellKnowledgeDialog('目标笔记不存在',`<p class="knowledge-dialog-copy">${esc(link.target)} 尚未创建。</p>`,'<button class="button" data-action="close-dialog">取消</button><button class="button primary" data-kn-action="create-missing">创建笔记</button>');
  document.querySelector('[data-kn-action="create-missing"]').onclick=()=>knowledgeCreate(link.target,origin,link.anchor);
}
function knowledgeOpenRelative(url,origin) {
  return knowledgeOpenResource(url,origin);
}
async function knowledgeCreate(title='',origin=knowledgeAllDocuments().find(t=>t.id===state.activeTaskId),anchor='') {
  title=String(title).trim();if(title.startsWith('note:')){knowledgeShowSwitcher();return;}
  const stamp=now(),noteId=id('document'),creatorTaskId=state.activeTaskId;
  const content=title?'# '+title.replace(/[\r\n]/g,' ')+'\n\n':'';title=title||'未命名';
  const task={id:noteId,title,creatorTaskId,notes:content,createdAt:stamp,updatedAt:stamp,knowledgeNote:knowledgeDocument.createKnowledgeNoteMetadata({taskId:noteId,title,createdAt:stamp})};
  const owner=state.tasks.find(task=>task.id===creatorTaskId);
  if(owner)owner.knowledgeNoteIds=knowledgeDocument.normalizeNoteLinks([...knowledgeDocument.taskNoteIds(owner,state.knowledgeDocuments),noteId]);
  state.knowledgeDocuments.push(task);task.knowledgeNote=knowledgeDocument.markDocumentEdited(task.knowledgeNote);
  if(shellKnowledgeMode()==='preview'){
    const split=knowledgeSplitLayout();
    if(split)split[split.active+'Mode']='edit';else applySetting('knowledge-mode','edit');
  }
  scheduleKnowledgeRecovery(task.id,task.notes);save();knowledgeDidEdit(task.id);knowledgeAttach(task,anchor);
  let attempts=0;const focus=()=>{if(knowledgeActiveDocument()?.id!==task.id)return;const editor=knowledgeCurrentEntry(task.id);if(editor)editor.view.focus();else if(attempts++<60)requestAnimationFrame(focus);};requestAnimationFrame(focus);return task;
}
function knowledgeTabMatches(text, query) {
  const normalized = text.normalize('NFC').toLocaleLowerCase();
  return query.every(word => {
    let position = 0;
    for (const char of word) {
      const index = normalized.indexOf(char, position);
      if (index < 0) return false;
      position = index + char.length;
    }
    return true;
  });
}

function knowledgeShowAllTabs(trigger) {
  if (trigger.getAttribute('aria-expanded') === 'true') {
    shellCloseOverlay();
    return;
  }
  const bar = trigger.closest('.kn-document-bar');
  const triggerSelector = `.kn-document-bar[data-kn-tab-side="${bar.dataset.knTabSide}"] [data-kn-all-tabs]`;
  const tabs = [...bar.querySelectorAll('[role="tab"]')].map(button => {
    const note = knowledgeFindDocument(button.dataset.knDocument);
    const id = note ? note.id : button.dataset.knResource;
    const details = note ? knowledgeTabDetails(note) : { title: button.dataset.knResourceTitle, path: button.title };
    return { id, note, ...details, selected: button.getAttribute('aria-selected') === 'true' };
  });
  const surface = shellMountSurface(`<div class="surface-popover kn-all-tabs" data-light-dismiss role="dialog" aria-label="全部页签">
    <div class="kn-tab-search">${shellIcon('search')}<input type="search" autocomplete="off" spellcheck="false" autofocus
      placeholder="搜索页签名称或路径…" aria-label="搜索页签名称或路径"></div>
    <ul class="kn-all-tab-results" aria-label="打开的页签"></ul>
    <p class="kn-all-tab-empty" role="status" hidden>未找到匹配的页签</p>
  </div>`, trigger, Math.min(332, innerWidth - 24), { alignRight: true });
  surface.dataset.returnFocus = triggerSelector;
  const input = surface.querySelector('input'), list = surface.querySelector('ul');
  const empty = surface.querySelector('.kn-all-tab-empty');
  let rows = [], composing = false;

  const refresh = () => {
    const query = input.value.normalize('NFC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    rows = tabs.filter(item => knowledgeTabMatches(item.title, query) || knowledgeTabMatches(item.path, query));
    empty.hidden = rows.length > 0;
    list.innerHTML = rows.map((item,index) => `<li>
      <button type="button" class="kn-all-tab-pick" data-kn-pick="${index}" ${item.selected?'aria-current="true"':''} title="${escAttr(item.description || item.path)}">
        ${shellIcon('note')}<span><strong>${esc(item.title)}</strong><small>${esc(item.path)}</small></span>
        ${item.unsaved?'<em>未保存</em>':''}
      </button>
      <button type="button" class="kn-all-tab-close" data-kn-close-result="${index}" aria-label="关闭页签：${escAttr(item.path)}" title="关闭页签">${shellIcon('close')}</button>
    </li>`).join('');
    shellClampFloatingSurface(surface);
  };

  const select = item => {
    if (!item) return;
    shellCloseOverlay({ restoreFocus: false });
    if (item.note) {
      if (knowledgeActiveResource() || knowledgeActiveDocument()?.id !== item.id) knowledgeAttach(item.note);
    } else if (knowledgeActiveResource()?.id !== item.id) knowledgeSelectResource(item.id);
    const selector = item.note ? 'data-kn-document' : 'data-kn-resource';
    document.querySelector(`[${selector}="${CSS.escape(item.id)}"]`)?.focus({ preventScroll: true });
    knowledgeRevealActiveTab();
  };

  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  input.addEventListener('input', () => { if (!composing) refresh(); });
  surface.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.target === input && event.key === 'Enter') {
      event.preventDefault();
      select(rows.find(item => item.selected) || rows[0]);
      return;
    }
    if (!rows.length || !['ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const current = event.target.closest('li')?.querySelector('[data-kn-pick]');
    const index = current ? Number(current.dataset.knPick) : event.key === 'ArrowDown' ? -1 : 0;
    list.querySelector(`[data-kn-pick="${(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length}"]`)?.focus();
  });
  surface.addEventListener('click', event => {
    const close = event.target.closest('[data-kn-close-result]');
    const pick = event.target.closest('[data-kn-pick]');
    if (pick) select(rows[Number(pick.dataset.knPick)]);
    if (!close) return;
    const item = rows[Number(close.dataset.knCloseResult)];
    shellCloseOverlay({ restoreFocus: false });
    if (item.note) knowledgeRequestClose(item.id, trigger, { returnFocus: triggerSelector });
    else void knowledgeCloseResource(item.id);
  });
  surface.addEventListener('focusout', event => {
    if (event.relatedTarget && !surface.contains(event.relatedTarget) && event.relatedTarget !== trigger) {
      shellCloseOverlay({ restoreFocus: false });
    }
  });
  refresh();
}

function knowledgeShowSwitcher(query='',candidates=null,anchor='') {
  shellKnowledgeDialog('知识笔记',`<div class="kn-switcher-search"><input id="kn-switcher-query" type="search" placeholder="搜索标题、正文或标签…" autocomplete="off" value="${escAttr(query)}" aria-label="搜索笔记"><button class="button" type="button" id="kn-create-note">新建</button></div><div id="kn-switcher-list" class="kn-switcher-list" role="listbox" aria-label="笔记列表"></div>`, '<button class="button" type="button" data-action="close-dialog">关闭</button>');
  const input=document.querySelector('#kn-switcher-query'),list=document.querySelector('#kn-switcher-list');let selected=0,current=[];
  const refresh=()=>{
    const q=input.value.toLocaleLowerCase().trim();current=(candidates||knowledgeNotes()).filter(n=>(LoopKnowledgeCore.noteTitle(n)+'\n'+knowledgeDetail(n)+'\n'+knowledgeText(n)).toLocaleLowerCase().includes(q)).slice(0,80);selected=Math.min(selected,Math.max(0,current.length-1));
    list.innerHTML=current.map((n,i)=>`<button class="kn-switcher-row" type="button" role="option" aria-selected="${i===selected}" data-kn-switch="${escAttr(n.id)}"><strong>${esc(LoopKnowledgeCore.noteTitle(n))}</strong><small>${esc(knowledgeDetail(n))}</small></button>`).join('')||'<p>没有匹配的笔记。可用当前名称新建。</p>';
  };
  let composing=false;
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;selected=0;refresh();});
  input.addEventListener('input',()=>{if(!composing){selected=0;refresh();}});input.addEventListener('keydown',event=>{
    if(composing||event.isComposing||event.keyCode===229)return;
    if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();selected=(selected+(event.key==='ArrowDown'?1:Math.max(0,current.length-1)))%Math.max(1,current.length);refresh();list.children[selected]?.scrollIntoView({block:'nearest'});}
    if(event.key==='Enter'){event.preventDefault();if(current[selected])knowledgeAttach(current[selected],anchor);else if(input.value.trim())void knowledgeCreate(input.value);}
  });
  list.onclick=event=>{const row=event.target.closest('[data-kn-switch]');const note=knowledgeAllDocuments().find(t=>t.id===row?.dataset.knSwitch);if(note)knowledgeAttach(note,anchor);};
  document.querySelector('#kn-create-note').onclick=()=>{
    if(input.value.trim())void knowledgeCreate(input.value);
    else {input.placeholder='输入新笔记名称';input.focus();}
  };
  refresh();input.focus();
}
function knowledgeShowRecent() {
  captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});
  const session=state.knowledgeWorkspace;
  const ids=knowledgeDocument.normalizeNoteLinks([...session.recentIds,...session.openIds,
    ...knowledgeNotes().slice().sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(note=>note.id)]);
  const notes=ids.map(knowledgeFindDocument).filter(note=>note&&!note.knowledgeNote?.isDeleted).slice(0,40);
  shellKnowledgeDialog('最近打开',`<div class="kn-switcher-list" aria-label="最近打开的笔记">${notes.map(note=>`<button class="kn-switcher-row" type="button" data-kn-note="${escAttr(note.id)}"><strong>${esc(LoopKnowledgeCore.noteTitle(note))}</strong><small>${esc(note.knowledgeNote.filePath||'尚未保存为文件 · 草稿已保留')}</small></button>`).join('')||'<p class="knowledge-dialog-copy">还没有打开记录</p>'}</div>`,'<button class="button" data-kn-action="open-file">打开本地笔记…</button><button class="button" data-action="close-dialog">关闭</button>');
}
function knowledgeFileName(filePath) { return String(filePath||'').replace(/\\/g,'/').split('/').at(-1)||''; }
function knowledgeRenameFailureText(failure) {
  switch(failure?.code){
    case 'INVALID_NAME':return failure.message||'名称包含文件系统不允许的内容，请换一个名称';
    case 'NAME_CONFLICT':return '同名文件已存在，请换一个名称';
    case 'DUPLICATE_BINDING':return '这个文件名已绑定到另一篇笔记，请换一个名称';
    case 'FILE_MISSING':return '原文件已不存在，无法同步改名；请先重新定位文件';
    case 'PERMISSION_DENIED':return '没有权限重命名文件，请检查文件或所在目录的权限';
    case 'LOCAL_SAVE_FAILED':return failure.message||'重命名未能保存，请重试';
    case 'NOTE_CHANGED':return failure.message||'笔记已在重命名过程中被移除';
    default:return failure?.message||'重命名未能完成，请重试';
  }
}
// Undoing a rename has to name the exact previous file, not the previous
// title: the file name and the note name are only guaranteed equal after #88.
async function knowledgeRenameFileTo(filePath,targetName) {
  if(!desktopKnowledgeFile?.rename||!filePath||!targetName)return false;
  try{const result=await desktopKnowledgeFile.rename({filePath,targetName});return result?.success===true;}
  catch(failure){console.error('Failed to restore the previous knowledge file name.',failure);return false;}
}
// Notes whose relative Markdown links still address the old file name. Stable
// `[[note:…]]` links carry the identifier and title links keep the previous
// name as an alias, so only these relative references can break (KN-88).
function knowledgeReferencingNotes(previousPath) {
  const entries=[];
  for(const note of knowledgeNotes()){
    const filePath=note.knowledgeNote?.filePath;if(!filePath)continue;
    const content=knowledgeText(note);if(!content||!content.includes(']('))continue;
    const links=LoopKnowledgeCore.linksToFile(content,{noteFilePath:filePath,filePath:previousPath,platform:desktopPlatform});
    if(links.length)entries.push({note,links});
  }
  return entries;
}
async function knowledgeUpdateFileLinks(previousPath,nextPath) {
  const entries=knowledgeReferencingNotes(previousPath);
  let updated=0,failed=0;
  for(const {note} of entries){
    if(!knowledgeHasDocument(note))continue;
    const notePath=note.knowledgeNote?.filePath;if(!notePath)continue;
    const rewritten=LoopKnowledgeCore.rewriteLinksToFile(knowledgeText(note),{noteFilePath:notePath,filePath:previousPath,nextPath,platform:desktopPlatform});
    if(!rewritten.changed)continue;
    updated+=rewritten.changed;
    note.notes=rewritten.content;
    note.knowledgeNote=knowledgeDocument.markDocumentEdited(note.knowledgeNote);
    note.updatedAt=now();
    discardMountedKnowledgeEditor(note.id);
    save();
    const result=await saveKnowledgeTask(note.id,{automatic:true});
    if(!result?.success)failed++;
  }
  if(entries.length)render();
  return {updated,failed};
}
function knowledgeOfferLinkUpdate(previousPath,nextPath) {
  const entries=knowledgeReferencingNotes(previousPath);
  if(!entries.length)return;
  const count=entries.reduce((total,entry)=>total+entry.links.length,0);
  const names=entries.slice(0,4).map(entry=>LoopKnowledgeCore.noteTitle(entry.note));
  shellKnowledgeDialog('更新文件链接',`<p class="knowledge-dialog-copy">有 ${count} 处相对链接仍指向「${esc(knowledgeFileName(previousPath))}」，更新后会改为指向新的文件名。稳定链接（[[note:…]] 或笔记名称）不受影响。</p><p class="knowledge-dialog-copy">涉及：${esc(names.join('、'))}${entries.length>names.length?` 等 ${entries.length} 篇`:''}</p>`,'<button class="button" data-action="close-dialog">保留旧链接</button><button class="button primary" id="kn-update-links">更新链接</button>',520,'[data-wb-action="more"]');
  const commit=document.querySelector('#kn-update-links');
  if(commit)commit.onclick=async()=>{
    shellCloseOverlay({restoreFocus:false});
    const result=await knowledgeUpdateFileLinks(previousPath,nextPath);
    shellToast(result.failed?`已更新 ${result.updated} 处链接，${result.failed} 篇笔记未能写入文件，请手动保存。`:`已更新 ${result.updated} 处链接`);
  };
}
function knowledgeRename(task,trigger) {
  if(document.querySelector('#kn-rename-title'))return;
  const tabSelector=`[data-kn-document="${CSS.escape(task.id)}"]`;
  const tab=trigger?.dataset.knDocument?document.querySelector(tabSelector):null;
  const input=`<input id="kn-rename-title" value="${escAttr(LoopKnowledgeCore.noteTitle(task))}" maxlength="200" aria-label="笔记名称" aria-describedby="kn-rename-error">`;
  const message='<p id="kn-rename-error" class="kn-rename-error" role="alert"></p>';
  let surface,error;
  if(tab){
    surface=document.createElement('div');surface.className='kn-inline-rename';
    surface.innerHTML=input+`<button type="button" id="kn-rename-commit" aria-label="保存名称" title="保存名称（Enter）">${shellIcon('check')}</button>`;
    tab.after(surface);tab.parentElement.toggleAttribute('data-renaming',true);
    const host=tab.closest('.kn-split-pane, .knowledge-pane').querySelector('.knowledge-note-surface');
    host.insertAdjacentHTML('beforeend',message);
  }else{
    const returnFocus=`.knowledge-pane[data-task-id="${CSS.escape(task.id)}"] [data-wb-action="more"]`;
    shellKnowledgeDialog('重命名笔记',`<label class="knowledge-dialog-copy" for="kn-rename-title">笔记名称</label>${input}${message}${task.knowledgeNote.filePath?'<p class="knowledge-dialog-copy">保存后会同步重命名本地文件，扩展名保持不变。</p>':''}`,'<button class="button" data-action="close-dialog">取消</button><button class="button primary" id="kn-rename-commit">保存名称</button>',520,returnFocus);
    surface=document.querySelector('#kn-rename-title').closest('[role="dialog"]');
  }
  const field=surface.querySelector('#kn-rename-title'),button=surface.querySelector('#kn-rename-commit');
  error=document.querySelector('#kn-rename-error');
  const noteId=task.knowledgeNote.noteId;let busy=false,composing=false;
  const dismiss=()=>{
    if(!tab){shellCloseOverlay();return;}
    surface.remove();error.remove();tab.parentElement?.removeAttribute('data-renaming');
    tab.focus({preventScroll:true});
  };
  if(tab)surface.addEventListener('focusout',event=>{
    if(!busy && event.relatedTarget && !surface.contains(event.relatedTarget)){
      surface.remove();error.remove();tab.parentElement?.removeAttribute('data-renaming');
    }
  });
  field.focus();field.select();
  const owns=()=>surface.isConnected && document.querySelector('#kn-rename-title')===field;
  const clearError=()=>{error.textContent='';field.removeAttribute('aria-invalid');};
  field.oninput=()=>{if(field.value.trim())clearError();};
  field.oncompositionstart=()=>{composing=true;};field.oncompositionend=()=>{composing=false;};
  const commit=async()=>{
    if(busy||composing)return;
    const title=field.value.trim();
    if(!title){error.textContent='请输入笔记名称';field.setAttribute('aria-invalid','true');field.focus();return;}
    if(!knowledgeHasDocument(task)||task.knowledgeNote.noteId!==noteId)return;
    if(title===LoopKnowledgeCore.noteTitle(task)){dismiss();return;}
    clearError();busy=true;button.disabled=true;field.readOnly=true;surface.setAttribute('aria-busy','true');if(!tab)button.textContent='正在保存…';
    const previous={...task.knowledgeNote},previousUpdatedAt=task.updatedAt,previousTitle=task.title;
    let outcome;
    try{
      // The per-note queue is the same one saves use: a pending save of the old
      // path can never run after the file has moved.
      outcome=await knowledgeSaveQueue.run(task.id,async()=>{
        captureMountedMilkdownDrafts();flushNodeNoteDraft(noteDraftKey(task.id,''),{persist:true});
        let filePath=previous.filePath||null,renamedFile=false,missingFile=false,watched=false;
        // #88: the file is the source of truth. Only a committed filesystem
        // rename may change the name this note shows.
        if(previous.filePath&&desktopKnowledgeFile?.rename){
          let renamed;
          try{renamed=await desktopKnowledgeFile.rename({noteId:previous.noteId||task.id,filePath:previous.filePath,title,boundPaths:boundKnowledgeFilePaths(task.id),lastSavedHash:previous.lastSavedHash});}
          catch(failure){renamed={success:false,code:'RENAME_FAILED',message:failure?.message};}
          if(renamed?.canceled)return {canceled:true};
          if(renamed?.code==='FILE_MISSING')missingFile=true;
          else if(!renamed?.success)return {failure:renamed};
          else if(renamed.filePath){renamedFile=renamed.filePath!==previous.filePath;filePath=renamed.filePath;watched=renamed.watched===true;}
        }
        if(!knowledgeHasDocument(task)||task.knowledgeNote.noteId!==noteId){
          if(renamedFile)await knowledgeRenameFileTo(filePath,knowledgeFileName(previous.filePath));
          return {failure:{code:'NOTE_CHANGED',message:'笔记已被移除，文件名已恢复'}};
        }
        task.knowledgeNote=knowledgeDocument.updateDocumentTitle(previous,title);
        if(renamedFile)task.knowledgeNote={...task.knowledgeNote,filePath};
        task.updatedAt=now();
        if(!state.tasks.includes(task))task.title=title;
        save();
        if(!(await flushSave())){
          // A name the app cannot remember after a restart must not survive on
          // disk either, so the rename is undone before the error is shown.
          const restored=renamedFile?await knowledgeRenameFileTo(filePath,knowledgeFileName(previous.filePath)):true;
          if(restored){
            task.knowledgeNote=previous;task.updatedAt=previousUpdatedAt;
            if(!state.tasks.includes(task))task.title=previousTitle;
            save();
            return {failure:{code:'LOCAL_SAVE_FAILED',message:renamedFile?'重命名未能保存，文件名已恢复':'重命名未能保存，请重试'}};
          }
          return {failure:{code:'LOCAL_SAVE_FAILED',message:`文件已改名为「${knowledgeFileName(filePath)}」，但笔记记录未能保存，请重试保存`}};
        }
        return {success:true,filePath,previousFilePath:renamedFile?previous.filePath:null,missingFile,watched};
      });
    }catch(failure){console.error('Failed to rename knowledge note.',failure);outcome={failure:{code:'RENAME_FAILED',message:failure?.message}};}
    finally{busy=false;button.disabled=false;field.readOnly=false;surface.removeAttribute('aria-busy');if(!tab)button.textContent='保存名称';}
    if(outcome?.canceled)return;
    if(outcome?.failure){
      if(owns()){error.textContent=knowledgeRenameFailureText(outcome.failure);field.setAttribute('aria-invalid','true');field.focus();}
      return;
    }
    if(owns())dismiss();
    knowledgeCurrentEntry(task.id)?.refresh();render();
    // Main already re-pointed the watcher silently; only re-sync when it had no
    // entry to update, otherwise a baseline read could mark a draft as saved.
    if(!outcome?.watched){
      try{await syncKnowledgeFileWatcher(task);}catch(failure){console.error('Failed to refresh the knowledge file watcher after a rename.',failure);}
    }
    if(outcome?.missingFile)shellToast('原文件不存在，已只更新笔记名称；恢复文件后请重新定位。');
    else if(outcome?.previousFilePath){
      shellToast(`文件已重命名为「${knowledgeFileName(outcome.filePath)}」`);
      knowledgeOfferLinkUpdate(outcome.previousFilePath,outcome.filePath);
    }
  };
  button.onclick=()=>void commit();
  surface.addEventListener('keydown',event=>{
    if(event.isComposing||event.keyCode===229||composing)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!busy)dismiss();}
    if(event.key==='Enter'&&event.target===field){
      event.preventDefault();event.stopPropagation();
      if(!event.shiftKey&&!event.altKey&&!event.repeat)void commit();
    }
  });
}
function knowledgeFocusTableCell(editor,widget,row,column,selection=null) {
  if(editor!==knowledgeCurrentEntry()||editor.destroyed)return;
  const cell=widget?.isConnected&&editor.tableCellAt(widget,row,column);
  if(cell){
    editor.editTableCell(widget,cell,false,selection?.start??null);
    if(selection)editor.setTableSelection(selection.start,selection.end,selection.direction);
  }else if(widget?.isConnected)widget.focus({preventScroll:true});
  else editor.view.focus();
}
function knowledgeTableMenu({widget,row=0,column=0,cellSelection=null,scope='table',trigger,point}) {
  const editor=knowledgeCurrentEntry();if(!editor||editor.mode==='preview')return;
  const from=Number(widget.dataset.sourcePos),source=editor.view.state.doc;
  const table=editor.tableAt(from);if(!table)return;
  const rowCount=table.rows.length-2,columnCount=table.rows[0].length;
  const caption=scope==='row'?(row===0?'表头行':`第 ${row} 行`):scope==='column'?`第 ${column+1} 列`:`${rowCount} 行 · ${columnCount} 列`;
  const cell=editor.tableCellAt(widget,row,column);
  const item=(operation,label,{disabled=false,value,checked,shortcut=''}={})=>`<button type="button" role="${checked===undefined?'menuitem':'menuitemradio'}" ${checked===undefined?'':`aria-checked="${checked}"`} data-table-command="${operation}" ${value===undefined?'':`data-value="${escAttr(String(value))}"`} ${disabled?'disabled':''}><span>${label}</span>${shortcut?`<kbd>${shortcut}</kbd>`:''}</button>`;
  const divider='<div class="menu-divider" role="separator"></div>';
  const align=table.rows[1][column]||'---',alignment=/^:.*:$/.test(align)?'center':/:$/.test(align)?'right':'left';
  const rowItems=()=>(row>0?item('row-fit','最合适的行高')+divider:'')+item('row-before','上方插入行')+item('row-add','下方插入行')+item('row-duplicate','复制一行',{disabled:row===0})+divider+
    item('row-move','上移一行',{value:row,disabled:row<=1})+item('row-move','下移一行',{value:row+2,disabled:row===0||row>=rowCount})+divider+item('row-clear','清空这一行')+item('row-delete','删除这一行',{disabled:row===0});
  const columnItems=()=>item('column-fit','最合适的列宽')+divider+item('column-before','左侧插入列')+item('column-add','右侧插入列')+item('column-duplicate','复制一列')+divider+
    item('column-move','向左移动',{value:column-1,disabled:column===0})+item('column-move','向右移动',{value:column+1,disabled:column>=columnCount-1})+divider+
    [['left','左对齐'],['center','居中'],['right','右对齐']].map(([value,label])=>item('align',label,{value,checked:alignment===value})).join('')+divider+item('column-clear','清空这一列')+item('column-delete','删除这一列',{disabled:columnCount<=1});
  const content=scope==='row'?rowItems():scope==='column'?columnItems():
    item('merge-cells','合并单元格',{disabled:!widget.cellRange||Boolean(table.prefix)||table.lineFrom!==table.from})+
    item('split-cell','取消合并',{disabled:!cell||cell.rowSpan===1&&cell.colSpan===1})+divider+
    item('fit','适应页宽')+item('auto-width','自动列宽')+divider+item('row-menu','当前行操作…')+item('column-menu','当前列操作…')+item('cell-clear','清空当前单元格')+divider+item('copy','复制 Markdown')+item('details','精确设置…')+divider+item('delete','删除表格');
  const menu=shellMountSurface(`<div class="surface-popover wb-menu kn-table-menu" role="menu" data-light-dismiss aria-label="${escAttr(caption)}操作"><div class="kn-table-menu-caption">${caption}</div><div class="wb-menu-list">${content}</div></div>`,trigger||widget,218);
  const taskId=widget.closest('.knowledge-pane[data-task-id]')?.dataset.taskId;
  const selector=`${taskId?`.knowledge-pane[data-task-id="${CSS.escape(taskId)}"] `:''}.kn-table-widget[data-source-pos="${from}"]`;
  if(trigger?.dataset.tableAction)menu.dataset.returnFocus=`${selector} [data-table-action="${trigger.dataset.tableAction}"]`;
  else if(trigger?.dataset.tableHandle)menu.dataset.returnFocus=`${selector} [data-table-handle="${trigger.dataset.tableHandle}"][data-index="${trigger.dataset.index}"]`;
  if(point){menu.style.left=Math.max(8,Math.min(point.x,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(point.y,innerHeight-menu.offsetHeight-8))+'px';}
  const restore=()=>{
    if(editor!==knowledgeCurrentEntry()||editor.destroyed||editor.view.state.doc!==source||!widget.isConnected){shellCloseOverlay({restoreFocus:false});shellToast('表格已变化，请重新打开菜单。');return false;}
    const range=editor.tableCellRange(widget,row,column);if(!range)return false;
    editor.finishTableCell();editor.tableColumn=column;editor.tableLocation={widget,row,column};
    editor.view.dispatch({selection:{anchor:range.from},scrollIntoView:false});return true;
  };
  menu.addEventListener('click',async event=>{
    const button=event.target.closest('[data-table-command]');if(!button||button.disabled)return;
    event.preventDefault();event.stopPropagation();if(!restore())return;
    const command=button.dataset.tableCommand;const next={widget,row,column,cellSelection,trigger};
    shellCloseOverlay({restoreFocus:false});
    if(command==='row-menu'){knowledgeTableMenu({...next,scope:'row'});return;}
    if(command==='column-menu'){knowledgeTableMenu({...next,scope:'column'});return;}
    if(command==='details'){knowledgeTableTools(next);return;}
    if(command==='row-fit'||command==='column-fit'){
      if(command==='row-fit')editor.resizeTableRow(row,0,widget);
      else editor.fitTableColumn(column,widget);
      knowledgeFocusTableCell(editor,widget,row,column,cellSelection);return;
    }
    if(command==='copy'){
      const markdown=table.sourceLines?.map(line=>line.text).join('\n')??source.sliceString(table.from,table.to);
      try{await navigator.clipboard.writeText(markdown);shellToast('已复制表格 Markdown');}catch{shellToast('无法复制，请在源码模式选择表格后复制。');}
      knowledgeFocusTableCell(editor,widget,row,column,cellSelection);return;
    }
    if(command==='fit'||command==='auto-width'){
      if(command==='fit')editor.fitTableWidth(0,widget);
      else editor.fitTableWidth(0);
      // The main editor represents a table as one block widget. Focusing it
      // here paints a block-height caret at the table edge instead of the cell.
      knowledgeFocusTableCell(editor,widget,row,column,cellSelection);
      return;
    }
    if(!editor.table(command,column,button.dataset.value))shellToast('当前行列无法执行这项操作。');
  });
  menu.addEventListener('keydown',event=>{
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();const items=[...menu.querySelectorAll('button:not(:disabled)')],index=items.indexOf(document.activeElement);
    items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:items.length-1))%items.length]?.focus();
  });
  menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
}
function knowledgeTableTools(context=null) {
  const editor=knowledgeCurrentEntry();if(!editor)return;
  const table=editor.tableAt(editor.view.state.selection.main.head);
  if(!table){shellToast('请先点击需要编辑的表格单元格。');return;}
  const widget=context?.widget||editor.root.querySelector(`.kn-table-widget[data-source-pos="${table.from}"]`);
  shellKnowledgeDialog('编辑表格',`<div class="kn-table-controls"><label>列 <select id="kn-table-column">${table.rows[0].map((_,i)=>`<option value="${i}" ${i===(editor.tableColumn||0)?'selected':''}>${i+1}</option>`).join('')}</select></label><label>单元格 <input id="kn-table-value" value="${escAttr(table.rows[table.row]?.[editor.tableColumn||0]||'')}"></label><button class="button" data-kn-table="cell">更新单元格</button><button class="button" data-kn-table="row-add">在下方插入行</button><button class="button" data-kn-table="row-delete">删除当前行</button><button class="button" data-kn-table="column-add">在右侧插入列</button><button class="button" data-kn-table="column-delete">删除当前列</button><label>对齐 <select id="kn-table-align"><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></label><button class="button" data-kn-table="align">应用对齐</button></div>`,'<button class="button" data-action="close-dialog">关闭</button>');
  const column=document.querySelector('#kn-table-column'),value=document.querySelector('#kn-table-value');
  const controls=document.querySelector('.kn-table-controls'),rowLabel=document.createElement('label');rowLabel.textContent='行 ';
  const row=document.createElement('select');row.id='kn-table-row';
  table.rows.forEach((_,index)=>{if(index===1)return;const option=document.createElement('option');option.value=index;option.textContent=index===0?'表头':`第${index-1}行`;option.selected=index===table.row;row.append(option);});rowLabel.append(row);controls.prepend(rowLabel);
  for(const [operation,label] of [['row-before','在上方插入行'],['column-before','在左侧插入列'],['delete','删除整张表格']]){const button=document.createElement('button');button.type='button';button.className='button';button.dataset.knTable=operation;button.textContent=label;controls.append(button);}
  const align=document.querySelector('#kn-table-align');
  const pickedRow=()=>Number(row.value)===0?0:Number(row.value)-1;
  const refresh=()=>{
    const index=Number(column.value),raw=table.span?table.grid[pickedRow()][index].value:table.rows[Number(row.value)]?.[index]||'';
    value.value=table.span?editor.decodeCell(raw,true).text:raw;
    align.value=/^:.*:$/.test(table.rows[1][index])?'center':/:$/.test(table.rows[1][index])?'right':'left';
    document.querySelector('[data-kn-table="row-delete"]').disabled=Number(row.value)===0;
    document.querySelector('[data-kn-table="column-delete"]').disabled=table.rows[0].length===1;
  };
  row.onchange=refresh;column.onchange=refresh;refresh();
  const widthLabel=document.createElement('label');widthLabel.textContent='列宽（px） ';
  const width=document.createElement('input');width.type='number';width.min='80';width.max='1600';width.value=editor.options.tableColumnWidths?.[editor.tableIndex(table.from)]?.[Number(column.value)]||120;widthLabel.append(width);controls.append(widthLabel);
  const resize=document.createElement('button');resize.type='button';resize.className='button';resize.textContent='设置列宽';resize.onclick=()=>{
    if(!width.reportValidity())return;
    const targetRow=Number(row.value)===0?0:Number(row.value)-1,targetColumn=Number(column.value);
    const selection=context?.row===targetRow&&context?.column===targetColumn?context.cellSelection:null;
    shellCloseOverlay({restoreFocus:false});editor.resizeTableColumn(targetColumn,width.value,widget);
    knowledgeFocusTableCell(editor,widget,targetRow,targetColumn,selection);
  };controls.append(resize);
  column.addEventListener('change',()=>{width.value=editor.options.tableColumnWidths?.[editor.tableIndex(table.from)]?.[Number(column.value)]||120;});
  document.querySelectorAll('[data-kn-table]').forEach(button=>button.onclick=()=>{const operation=button.dataset.knTable,idx=Number(column.value),v=operation==='align'?document.querySelector('#kn-table-align').value:value.value;
    const pos=table.span?table.grid[pickedRow()][idx].from:table.from+editor.getEditorText().slice(table.from,table.to).split('\n').slice(0,Number(row.value)).reduce((sum,line)=>sum+line.length+1,0);
    editor.tableLocation=widget?{widget,row:pickedRow(),column:idx}:null;
    shellCloseOverlay({restoreFocus:false});editor.finishTableCell();editor.view.dispatch({selection:{anchor:pos}});if(!editor.table(operation,idx,v))shellToast('当前行或列不能执行此操作。');
  });
}
const knowledgePriorBind = shellBindKnowledge;
shellBindKnowledge = function() {
  knowledgePriorBind();
  for (const [body, unbind] of knowledgeOutlineBindings) if (!body.isConnected) unbind();
  knowledgeBindTabs();
  knowledgeBindToolbar();
  knowledgeBindResources();
  knowledgeBindSplit();
  knowledgeSyncFocus();
  const task=knowledgeActiveDocument();if(!task||!document.querySelector('.knowledge-pane'))return;
  for(const pane of document.querySelectorAll('.knowledge-pane[data-task-id]')){
    const note=knowledgeFindDocument(pane.dataset.taskId);if(!note)continue;
    knowledgeCurrentEntry(note.id)?.setMode(shellKnowledgeMode(note.id));knowledgeUpdateChrome(note);knowledgeRefreshPanels(note);
  }
  knowledgeQueueConflictPrompt();
};
function knowledgeInsertMenu(trigger) {
  const item=(action,icon,label,extra='')=>`<button class="button" type="button" role="menuitem" data-kn-action="${action}" ${extra}>${shellIcon(icon)}${label}</button>`;
  shellMountSurface(`<div class="surface-popover kn-insert-menu" role="menu" aria-label="插入与更多格式">
    ${item('insert-format','knowledgeTable','表格','data-kn-format="table"')}
    ${item('table-tools','knowledgeTable','编辑表格行列…')}
    ${item('insert-format','knowledgeCode','代码块','data-kn-format="code"')}
    ${item('insert-format','knowledgeDiagram','Mermaid 图表','data-kn-format="diagram"')}
    ${item('upload','knowledgeImage','图片…')}
    <div class="menu-divider"></div>
    ${item('insert-format','noteQuote','引用','data-kn-format="quote"')}
    ${item('insert-format','noteOrdered','有序列表','data-kn-format="ordered"')}
    ${item('insert-format','noteStrike','删除线','data-kn-format="strike"')}
    ${item('insert-format','noteRule','分隔线','data-kn-format="rule"')}
  </div>`,trigger,210);
  const menu=document.querySelector('.kn-insert-menu');
  if(menu)menu.dataset.returnFocus='[data-kn-action="insert-menu"]';
  menu?.querySelector('button')?.focus({preventScroll:true});
  menu?.addEventListener('keydown',event=>{
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const items=[...menu.querySelectorAll('[role="menuitem"]')],index=items.indexOf(document.activeElement);
    items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:items.length-1))%items.length]?.focus();
  });
}
document.addEventListener('click',event=>{
  if(event.detail>0&&knowledgeTabDragClickPending&&event.target.closest('.kn-document-bar')){
    knowledgeTabDragClickPending=false;event.preventDefault();event.stopImmediatePropagation();return;
  }
  const resource=event.target.closest('[data-kn-resource]');if(resource){knowledgeSelectResource(resource.dataset.knResource);return;}
  const resourceClose=event.target.closest('[data-kn-resource-close]');if(resourceClose){void knowledgeCloseResource(resourceClose.dataset.knResourceClose);return;}
  const tab=event.target.closest('[data-kn-document]');
  if(tab){
    const note=knowledgeFindDocument(tab.dataset.knDocument);if(!note)return;
    // Activating an inactive tab replaces its DOM. Track the note identity so
    // the second click can still open rename after that render.
    const click={id:note.id,time:event.timeStamp,x:event.clientX,y:event.clientY};
    const pair=event.detail>0&&knowledgeLastTabClick?.id===note.id&&
      (event.detail===2||(click.time-knowledgeLastTabClick.time<=500&&Math.hypot(click.x-knowledgeLastTabClick.x,click.y-knowledgeLastTabClick.y)<=6));
    knowledgeLastTabClick=event.detail>0&&!pair?click:null;
    if(knowledgeActiveResource()||knowledgeActiveDocument()?.id!==note.id)knowledgeAttach(note);
    if(pair)knowledgeRename(note,tab);
    return;
  }
  knowledgeLastTabClick=null;
  const close=event.target.closest('[data-kn-detach]');if(close){knowledgeRequestClose(close.dataset.knDetach,close);return;}
  const allTabs=event.target.closest('[data-kn-all-tabs]');
  if(allTabs){knowledgeShowAllTabs(allTabs);return;}
  const scroll=event.target.closest('[data-kn-scroll]');
  if(scroll){
    const viewport=scroll.closest('.kn-document-bar').querySelector('.kn-document-tabs');
    viewport.scrollBy({ left: Number(scroll.dataset.knScroll)*Math.max(120,viewport.clientWidth*.65),
      behavior: knowledgeTabScrollBehavior() });
    return;
  }
  const heading=event.target.closest('[data-kn-heading]');
  if(heading){
    const body=heading.closest('.knowledge-body'),taskId=body.closest('.knowledge-pane').dataset.taskId;
    const entry=knowledgeCurrentEntry(taskId),index=Number(heading.dataset.knHeading);
    const target=entry&&LoopKnowledgeCore.headings(entry.getEditorText())[index];
    if(target&&entry?.scrollToHeading(target.offset,body)){
      knowledgeSetOutlineActive(body,index);
      const jump={};body.knowledgeOutlineJump=jump;
      const resume=()=>{
        if(body.knowledgeOutlineJump!==jump)return;
        body.knowledgeOutlineJump=null;
        const task=knowledgeFindDocument(taskId);if(task)knowledgeUpdateOutlineActive(task);
      };
      body.addEventListener('scrollend',resume,{once:true});
      setTimeout(()=>{body.removeEventListener('scrollend',resume);resume();},650);
    }
    return;
  }
  const reopen=event.target.closest('[data-kn-reopen]');
  if(reopen){
    if(reopen.dataset.ownerId!==state.activeTaskId){shellToast('请返回原任务，从最近打开找回笔记');return;}
    clearWorkspaceFeedback('knowledge-close');
    for(const id of JSON.parse(reopen.dataset.knReopen)){
      const note=knowledgeFindDocument(id);
      if(note&&!note.knowledgeNote?.isDeleted)knowledgeAttach(note);
    }
    return;
  }
  const link=event.target.closest('[data-kn-note], [data-kn-recent-note]');
  if(link){
    const note=knowledgeFindDocument(link.dataset.knNote||link.dataset.knRecentNote);
    if(note)knowledgeAttach(note);
    return;
  }
  const button=event.target.closest('[data-kn-action]');if(!button)return;
  const action=button.dataset.knAction;
  if(action==='membership'){
    void knowledgeSetMembership(button.dataset.ownerTaskId,button.dataset.noteId,button.dataset.joined==='true',button);
    return;
  }
  if(action==='new-note'){shellCloseOverlay({restoreFocus:false});void knowledgeCreate();return;}
  if(action==='open-file'){shellCloseOverlay();void knowledgeOpenFile();return;}
  if(action==='recent'){knowledgeShowRecent();return;}
  if(action==='switcher'){knowledgeShowSwitcher();return;}
  const task=knowledgeActiveDocument();if(!task)return;
  if(button.closest('.kn-insert-menu'))shellCloseOverlay({restoreFocus:false});
  if(action==='insert-menu')knowledgeInsertMenu(button);
  if(action==='insert-format')shellApplyNoteFormat(button.dataset.knFormat);
  if(action==='panels'||action==='backlinks'){
    const closing=button.closest('.kn-side-panel');
    if(action==='panels'){
      if(knowledgeOutlineOpen(task)){knowledgePanels.delete(task.id);knowledgeOutlineClosed.add(task.id);}
      else{knowledgePanels.add(task.id);knowledgeOutlineClosed.delete(task.id);}
    }else if(knowledgeBacklinkPanels.has(task.id))knowledgeBacklinkPanels.delete(task.id);
    else knowledgeBacklinkPanels.add(task.id);
    shellCloseOverlay();knowledgeRefreshPanels(task);if(closing)knowledgePane(task.id)?.querySelector('[data-wb-action="more"]')?.focus({preventScroll:true});
  }
  if(action==='copy-path')void knowledgeCopyPath(task);
  if(action==='rename')knowledgeRename(task,button);
  if(action==='find')knowledgeCurrentEntry()?.openSearch();
  if(action==='table-tools')knowledgeTableTools();
  if(action==='upload'){const input=document.createElement('input');input.type='file';input.accept='image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp';input.multiple=true;const editor=knowledgeCurrentEntry(),cell=editor?.activeTableCell;input.onchange=()=>void editor?.uploadFiles(input.files,cell);input.click();}
},true);
document.addEventListener('keydown',event=>{
  const tab=event.target.closest('.kn-document-tabs [role=tab]');
  if(tab&&(event.isComposing||event.keyCode===229))return;
  if(tab?.dataset.knDocument&&(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')){
    event.preventDefault();
    tab.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    return;
  }
  if(tab?.dataset.knDocument&&event.altKey&&event.shiftKey&&['ArrowLeft','ArrowRight'].includes(event.key)){
    event.preventDefault();event.stopImmediatePropagation();
    const viewport=tab.closest('.kn-document-tabs'),item=tab.parentElement;
    const peer=event.key==='ArrowLeft'?item.previousElementSibling:item.nextElementSibling;
    if(!peer?.querySelector('[data-kn-document]'))return;
    viewport.insertBefore(item,event.key==='ArrowLeft'?peer:peer.nextElementSibling);
    knowledgeSaveTabOrder(viewport,activeTask());tab.focus({preventScroll:true});knowledgeUpdateTabScroll();return;
  }
  if(tab&&event.key==='F2'&&!event.isComposing){
    event.preventDefault();knowledgeLastTabClick=null;
    const note=knowledgeFindDocument(tab.dataset.knDocument);if(!note)return;
    if(knowledgeActiveDocument()?.id!==note.id)knowledgeAttach(note);
    knowledgeRename(note,tab);return;
  }
  if(tab&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
    event.preventDefault();const tabs=[...tab.closest('[role=tablist]').querySelectorAll('[role=tab]')],index=tabs.indexOf(tab);
    const next=tabs[event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length];
    if(next.dataset.knResource)knowledgeSelectResource(next.dataset.knResource);else knowledgeAttach(knowledgeFindDocument(next.dataset.knDocument));document.querySelector(next.dataset.knDocument?`[data-kn-document="${CSS.escape(next.dataset.knDocument)}"]`:'.kn-document-tabs [aria-selected=true]')?.focus({preventScroll:true});return;
  }
  if(event.isComposing||event.keyCode===229||event.altKey||!(event.ctrlKey||event.metaKey)||state.taskPane!=='notes'||shellOverlayIsOpen())return;
  const key=event.key.toLowerCase();
  if(key==='o'){event.preventDefault();event.stopImmediatePropagation();void knowledgeOpenFile();}
  if(key==='f'){
    event.preventDefault();event.stopImmediatePropagation();
    if(event.shiftKey){if(knowledgeCurrentEntry())workbenchSetFocus();}
    else knowledgeCurrentEntry()?.openSearch();
  }
  if(key==='/'&&!event.shiftKey&&knowledgeCurrentEntry()){
    event.preventDefault();event.stopImmediatePropagation();
    knowledgeSetMode(shellKnowledgeMode()==='source'?'edit':'source');
  }
},true);
// Dismissing this formatting menu must not rerender the workspace and discard
// the trigger's keyboard focus. Other Loop dialogs keep their own dismissal.
window.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing||!document.querySelector('.kn-insert-menu'))return;
  event.preventDefault();event.stopImmediatePropagation();shellCloseOverlay();
},true);
window.addEventListener('beforeunload',()=>{captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});save();void flushPendingKnowledgeRecoveries();});
// The single-instance desktop app scopes all notes to the current Loop data
// directory. Its existing path gate remains the only disk-access authority.

function knowledgeQueueConflictPrompt() {
  if (knowledgeConflictFrame) return;
  knowledgeConflictFrame = requestAnimationFrame(() => {
    knowledgeConflictFrame = 0;
    if (state.taskPane !== 'notes' || state.knowledgeDraftPrompt || shellOverlayIsOpen() || knowledgeActiveResource()) return;
    const active = knowledgeActiveDocument();
    const visible = [...document.querySelectorAll('.knowledge-pane[data-task-id]')];
    const notes = [active, ...visible.map(pane => knowledgeFindDocument(pane.dataset.taskId))];
    const note = notes.find(note => {
      if (note?.knowledgeNote.documentState !== 'EXTERNAL_CHANGED' || knowledgeFileWriteBusy.has(note.id) ||
          !knowledgePane(note.id)?.getClientRects().length || knowledgeCurrentEntry(note.id)?.view?.composing) return false;
      const snapshot = knowledgeExternalSnapshots.get(note.knowledgeNote.noteId);
      return snapshot && snapshot.lastSavedHash !== knowledgePresentedConflicts.get(note);
    });
    if (note) shellKnowledgeConflict(note);
  });
}

document.addEventListener('compositionend', event => {
  if (event.target.closest('.knowledge-pane')) knowledgeQueueConflictPrompt();
});

async function knowledgeInspectFileChange(task, options) {
  if(!knowledgeHasDocument(task)||!task.knowledgeNote.filePath)return;
  const {filePath,lastSavedHash,noteId}=task.knowledgeNote;
  try {
    const current=await desktopKnowledgeFile.read({filePath});
    const note=task.knowledgeNote;
    if(!knowledgeHasDocument(task)||note.filePath!==filePath||note.lastSavedHash!==lastSavedHash||note.noteId!==noteId)return;
    if(current?.success && current.lastSavedHash!==lastSavedHash) {
      await handleKnowledgeFileChange({...current,type:'external-changed',noteId},options);
    }
  } catch { /* The watcher reports unavailable files. */ }
}
