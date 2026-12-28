/* Independent document sessions reuse Loop's storage/recovery/file IPC.
   Legacy task.notes retain their identity until explicitly removed. */
const knowledgeFileWriteBusy = new Set();
const knowledgeMembershipBusy = new Set();
const knowledgeMembershipUndo = new WeakMap();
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
const knowledgeDirectoryViews = new WeakMap();
let knowledgeDirectoryBinding = null;
let knowledgeCollectionObserver;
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
  const directory = document.querySelector('.kn-directory');
  for (const tab of directory?.querySelectorAll('[data-kn-document]') || []) {
    tab.setAttribute('aria-current', String(tab.dataset.knDocument === target));
  }
  if (directory) knowledgeRefreshDirectoryFilter(directory, knowledgeDirectoryView(activeTask()).query);
  updateWorkspaceSaveStatus();
  if (changed) { knowledgeResourceEpoch++; save(); workspaceObserveLocation(); }
  knowledgeSyncFocus();
  for (const binding of knowledgeToolbarBindings.values()) binding.schedule();
  if (changed) knowledgeQueueConflictPrompt();
}
function knowledgeSyncFocus() {
  const enabled = Workbench.focus && state.taskPane === 'notes' && !!document.querySelector('.knowledge-pane');
  document.body.classList.toggle('wb-focus',enabled);
  const owner = activeTask(), collection = document.querySelector('.kn-collection');
  document.body.classList.toggle('kn-collection-focus', enabled && Boolean(collection));
  if (owner && collection) knowledgeSyncPanelLayout(collection, owner);
  const split = enabled && collection?.querySelector('.kn-split') && knowledgeSplitLayout(owner);
  const sideButton = document.querySelector('.kn-focus-side');
  if (sideButton) {
    sideButton.hidden = !split;
    if (split) sideButton.textContent = split.active === 'left' ? '左栏 · 切到右栏' : '右栏 · 切到左栏';
  }
  for (const button of document.querySelectorAll('.kn-focus-button')) {
    button.hidden = enabled;
    button.setAttribute('aria-pressed', String(enabled));
    const label = enabled ? '退出全屏' : '全屏';
    button.querySelector('span').textContent = label;
    button.title = label;
  }
}
function renderKnowledgeSplitActions() {
  const split = knowledgeSplitLayout(), available = knowledgeCollection(activeTask()).ordered.length > 1;
  return `<div class="menu-divider"></div><button type="button" class="button" role="menuitem" data-kn-layout="split" ${!available?'disabled title="请先打开两篇笔记"':''}>${split?'更换另一栏笔记…':'左右分屏'}</button>${split?'<button type="button" class="button" role="menuitem" data-kn-layout="merge">合并为单栏</button>':''}`;
}
function knowledgeSplitOpen(noteId, side = 'right', { keepSplit = true } = {}) {
  const session = state.knowledgeWorkspace, owner = activeTask(), current = knowledgeActiveDocument();
  if (!owner || !current) return;
  const target = knowledgeFindDocument(noteId);
  if (!target || target.knowledgeNote?.isDeleted) return;
  captureMountedMilkdownDrafts(); flushNodeNoteDrafts({persist:true});
  const split = knowledgeSplitLayout(owner);
  if (split) {
    if (split[side+'Tabs'].includes(target.id)) knowledgeAttach(target);
    else knowledgeMoveTab(target.id,side,null,keepSplit);
    return;
  } else {
    const other = current.id !== target.id ? current : knowledgeCollection(owner).ordered.find(note => note.id !== target.id);
    if (!other) { shellToast('请先打开另一篇笔记，再左右分屏'); return; }
    const mode = shellKnowledgeMode();
    session.openIds = knowledgeDocument.normalizeNoteLinks([...session.openIds,other.id,target.id]);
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
  shellCloseOverlay({restoreFocus:false});save();render();requestAnimationFrame(knowledgeRevealDirectoryNote);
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
  const rows = knowledgeCollection(activeTask()).ordered.filter(note => note.id !== split[split.active+'Id']);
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
function knowledgeShowRowMenu(tab, trigger, point) {
  const owner = activeTask(), note = knowledgeFindDocument(tab.dataset.knDocument);
  if (!owner || !note) return;
  const { owned, ordered } = knowledgeCollection(owner), member = owned.includes(note);
  const id = escAttr(note.id);
  const menu = shellMountSurface(`<div class="surface-popover kn-split-menu" data-light-dismiss role="menu" aria-label="笔记操作">
    <button type="button" class="button" role="menuitem" data-kn-row-action="rename">重命名 </button>
    ${ordered.length > 1 ? `<button type="button" class="button" role="menuitem" data-kn-split-note="${id}" data-side="left">在左侧分屏打开</button><button type="button" class="button" role="menuitem" data-kn-split-note="${id}" data-side="right">在右侧分屏对比</button>` : ''}
    <button type="button" class="button" role="menuitem" data-kn-row-action="copy-path">复制相对路径</button>
    ${note.knowledgeNote.filePath && desktopKnowledgeFile?.reveal ? '<button type="button" class="button" role="menuitem" data-kn-row-action="reveal-file">打开所在文件夹</button>' : ''}
    <div class="menu-divider"></div>
    ${member ? renderKnowledgeMembership(owner, note, false, '移出本任务', 'class="button" role="menuitem"') : `${renderKnowledgeMembership(owner, note, true, '加入本任务', 'class="button" role="menuitem"')}<button type="button" class="button" role="menuitem" data-kn-detach="${id}">关闭临时笔记</button>`}
    <p class="knowledge-membership-error" data-kn-membership-status role="alert" hidden></p>
  </div>`, trigger, 210);
  if (!menu) return;
  const returnAttr = trigger.hasAttribute('data-kn-row-menu') ? 'data-kn-row-menu' : 'data-kn-document';
  menu.dataset.returnFocus = `[${returnAttr}="${CSS.escape(note.id)}"]`;
  if (point) {
    menu.style.left = point.x + 'px'; menu.style.top = point.y + 'px';
    shellClampFloatingSurface(menu);
  }
  menu.addEventListener('click', event => {
    const action = event.target.closest('[data-kn-row-action]')?.dataset.knRowAction;
    if (!action) return;
    shellCloseOverlay({ restoreFocus: action !== 'rename' });
    if (action === 'rename') knowledgeRename(note, tab);
    if (action === 'copy-path') void knowledgeCopyPath(note);
    if (action === 'reveal-file') void knowledgeRevealFile(note);
  });
  menu.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement);
    event.preventDefault();
    buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  });
}

document.addEventListener('contextmenu', event => {
  const tab = event.target.closest('.kn-nav-row')?.querySelector('[data-kn-document]');
  if (!tab) return;
  event.preventDefault(); event.stopImmediatePropagation();
  knowledgeShowRowMenu(tab, tab, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
}, true);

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
  return (knowledgeResourceTabs.get(owner?.id)||[]).map(item=>`<div class="kn-document-tab"><button type="button" role="tab" tabindex="${knowledgeActiveResource(owner)?.id===item.id?0:-1}" aria-selected="${knowledgeActiveResource(owner)?.id===item.id}" data-kn-resource="${item.id}" title="${escAttr(item.url)}"><span>${esc(item.title)}</span></button><button type="button" class="kn-document-close" data-kn-resource-close="${item.id}" aria-label="关闭资源：${escAttr(item.title)}">${shellIcon('close')}</button></div>`).join('');
}
function knowledgeSelectResource(resourceId,source=null) {
  knowledgeCapturePosition();knowledgeRecordNavigation(source,{kind:'resource',id:resourceId});
  knowledgeResourceEpoch++;knowledgeResourceActive.set(state.activeTaskId,resourceId);shellCloseOverlay({restoreFocus:false});render();requestAnimationFrame(knowledgeRevealDirectoryNote);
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
  document.querySelector('.kn-resource-tabs [aria-selected="true"], .kn-docbar [data-kn-action="switcher"]')?.focus({preventScroll:true});
}
async function knowledgeOpenResource(href,origin=knowledgeActiveDocument(),{external=false,internal=false}={}) {
  if (String(href).startsWith('loop-asset:') && typeof openTaskShareAsset === 'function') return openTaskShareAsset(href, origin?.id);
  const bridge=window.personalTaskTrack?.knowledgeResources;if(!bridge){shellToast('请在 Loop 桌面应用中打开资源链接');return;}
  const inWorkbench = resourceWorkbenchVisible();
  if (inWorkbench && resourceWebAddress(href)) return openWorkbenchWeb(href, { external });
  const ownerId=state.activeTaskId,epoch=knowledgeResourceEpoch,pending=ownerId+'\n'+href;if(knowledgeResourcePending.has(pending))return;
  const source=knowledgeCapturePosition();
  knowledgeResourcePending.add(pending);
  try{
    captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});save();if(!(await flushSave()))throw new Error('来源笔记未能保存，请重试');
    const result=await bridge.open({href,noteId:origin?.id,workbench:inWorkbench,external:external||(!inWorkbench&&!internal&&state.knowledgeWorkspace.resourceOpenMode==='external')});
    if(!result?.success)throw new Error(result?.message||'资源打开失败');if(result.external)return;
    if(result.local){handleWorkbenchLocal(result);return;}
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
  if (document.querySelector('[data-resource-workbench]')) return;
  if(knowledgeResourceFrame)return;
  knowledgeResourceFrame=requestAnimationFrame(()=>{
    knowledgeResourceFrame=0;const bridge=window.personalTaskTrack?.knowledgeResources;if(!bridge)return;
    if(document.querySelector('[data-resource-workbench]'))return;
    const item=knowledgeActiveResource(),viewport=document.querySelector('.kn-resource-viewport');
    const obscured=Boolean(document.querySelector('#overlay > *,#context-menu-root > *,#notion-popover:popover-open'));
    const bounds=viewport?.getBoundingClientRect(),active=item&&['web','pdf'].includes(item.kind)&&bounds?.width>0&&bounds?.height>0;
    const payload=active?{id:item.id,...(!obscured?{bounds:{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height}}:{})}:{};
    const key=JSON.stringify(payload);if(key===knowledgeResourcePlacement)return;knowledgeResourcePlacement=key;
    void bridge.show(payload).catch(()=>{});
  });
}
function knowledgeBindResources() {
  if (document.querySelector('[data-resource-workbench]')) return;
  const surface=document.querySelector('.knowledge-note-surface'),item=knowledgeActiveResource();
  surface?.parentElement.querySelector('[data-kn-status-meta]')?.toggleAttribute('hidden', Boolean(item));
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
window.personalTaskTrack?.knowledgeResources?.onNewLink(event=>{
  if(resourceWorkbenchVisible())openWorkbenchWeb(event.href);else void knowledgeOpenResource(event.href);
});
window.personalTaskTrack?.knowledgeResources?.onNavigateBack?.(direction=>workspaceMove(direction || -1));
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
  const resize=new ResizeObserver(()=>{
    schedule();
    knowledgeCurrentEntry(taskId)?.queueToolbar?.();
  }),mutations=new MutationObserver(schedule);
  Object.assign(binding,{schedule,resize,mutations});knowledgeToolbarBindings.set(surface,binding);
  resize.observe(surface);resize.observe(actions);
  mutations.observe(surface,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','data-mode']});
  surface.addEventListener('scroll',schedule,{capture:true,passive:true,signal:controller.signal});
  document.fonts?.addEventListener('loadingdone',schedule,{signal:controller.signal});
  schedule();
  }
}

function knowledgeDirectoryView(owner) {
  let view = knowledgeDirectoryViews.get(owner);
  if (!view) {
    view = { preference: 'auto', compactPanel: 'directory', focusOpen: false, filterOpen: false, query: '', scroll: 0 };
    knowledgeDirectoryViews.set(owner, view);
  }
  return view;
}

function knowledgeMatches(note, query) {
  const words = query.normalize('NFC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [knowledgeDisplayName(note, false).name, LoopKnowledgeCore.noteTitle(note), knowledgeRelativePath(note)]
    .join(' ').normalize('NFC').toLocaleLowerCase();
  return words.every(word => {
    let offset = 0;
    for (const char of word) {
      const found = text.indexOf(char, offset);
      if (found === -1) return false;
      offset = found + char.length;
    }
    return true;
  });
}

function knowledgeRefreshDirectoryFilter(directory, query) {
  for (const row of directory.querySelectorAll('[data-kn-row]')) {
    const note = knowledgeFindDocument(row.dataset.knRow);
    row.hidden = !note || !knowledgeMatches(note, query);
  }
  directory.querySelector('[data-kn-temporary]').hidden = !directory.querySelector('[data-kn-temporary] [data-kn-row]:not([hidden])');
  directory.querySelector('[data-kn-directory-empty]').hidden = Boolean(directory.querySelector('[data-kn-row]:not([hidden])'));
  const buttons = [...directory.querySelectorAll('[data-kn-row]:not([hidden]) [data-kn-document]')];
  const current = buttons.find(button => button.getAttribute('aria-current') === 'true') || buttons[0];
  for (const button of buttons) button.tabIndex = button === current ? 0 : -1;
}

function knowledgeSyncPanelLayout(collection = document.querySelector('.kn-collection'), owner = activeTask()) {
  if (!collection || !owner) return;
  const view = knowledgeDirectoryView(owner);
  const width = collection.clientWidth;
  const hasPanels = Boolean(collection.querySelector('.kn-side-panel'));
  const compact = width < 960;
  const directory = Workbench.focus ? view.focusOpen :
    width >= 560 && (view.preference === 'open' ||
      (width >= 680 && view.preference === 'auto' && collection.dataset.knAuto === 'true')) &&
    !(compact && width >= 680 && view.compactPanel === 'outline' && hasPanels);
  collection.dataset.knDirectory = directory ? 'open' : 'closed';
  collection.toggleAttribute('data-kn-hide-panels', Workbench.focus || width < 680 || (compact && directory));
}

function knowledgeObserveCollection() {
  const collection = document.querySelector('.kn-collection');
  if (knowledgeCollectionObserver?.collection === collection) return;
  knowledgeCollectionObserver?.observer.disconnect();
  knowledgeCollectionObserver = null;
  if (!collection) return;
  const observer = new ResizeObserver(() => knowledgeSyncPanelLayout(collection));
  observer.observe(collection);
  knowledgeCollectionObserver = { collection, observer };
}

function knowledgeToggleDirectory(moveFocus = true) {
  const collection = document.querySelector('.kn-collection'), owner = activeTask();
  const directory = collection?.querySelector('.kn-directory');
  if (!directory || !owner) return;
  const open = !directory.getClientRects().length;
  const view = knowledgeDirectoryView(owner);
  if (Workbench.focus) view.focusOpen = open;
  else {
    view.preference = open ? 'open' : 'closed';
    if (open) view.compactPanel = 'directory';
  }
  knowledgeSyncPanelLayout(collection, owner);
  retainedRegionMarkup.delete('workspace');
  if (open) knowledgeRevealDirectoryNote();
  if (!moveFocus) return;
  const trigger = collection.querySelector(open ? '.kn-directory [data-kn-action="directory"]' : '.kn-docbar [data-kn-action="directory"]');
  trigger?.focus({ preventScroll: true });
}

function knowledgeRevealDirectoryNote() {
  const list = document.querySelector('.kn-directory-list');
  const row = list?.querySelector('[data-kn-row]:not([hidden]):has([aria-current="true"])');
  if (!row || !list.clientHeight) return;
  const bounds = list.getBoundingClientRect(), target = row.getBoundingClientRect();
  if (target.top < bounds.top) list.scrollTop += target.top - bounds.top;
  else if (target.bottom > bounds.bottom) list.scrollTop += target.bottom - bounds.bottom;
}

function knowledgeBindDirectory() {
  const directory = document.querySelector('.kn-directory'), owner = activeTask();
  if (knowledgeDirectoryBinding?.directory !== directory) {
    knowledgeDirectoryBinding?.controller.abort();
    knowledgeDirectoryBinding = null;
  }
  if (!directory || !owner) return;
  const view = knowledgeDirectoryView(owner), list = directory.querySelector('.kn-directory-list');
  list.scrollTop = view.scroll;
  if (knowledgeDirectoryBinding) return;
  const controller = new AbortController(), { signal } = controller;
  knowledgeDirectoryBinding = { directory, controller };
  const field = directory.querySelector('[data-kn-filter]');
  const filter = () => {
    view.query = field.value;
    knowledgeRefreshDirectoryFilter(directory, view.query);
    retainedRegionMarkup.delete('workspace');
  };
  field.addEventListener('input', event => { if (!event.isComposing) filter(); }, { signal });
  field.addEventListener('compositionend', filter, { signal });
  field.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && field.value) {
      event.preventDefault();
      field.value = '';
      filter();
    }
    if (event.key === 'ArrowDown') {
      directory.querySelector('[data-kn-row]:not([hidden]) [data-kn-document]')?.focus();
      event.preventDefault();
    }
  }, { signal });
  list.addEventListener('scroll', () => { view.scroll = list.scrollTop; }, { signal, passive: true });
  knowledgeBindDirectoryReordering(list, owner, signal);
}

function knowledgeSaveDirectoryOrder(group, owner) {
  if (owner !== activeTask()) return;
  const ordered = [...group.querySelectorAll('[data-kn-row]')].map(row => row.dataset.knRow);
  owner.knowledgeNoteIds = knowledgeDocument.normalizeNoteLinks([
    ...ordered, ...knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments).filter(id => !ordered.includes(id)),
  ]);
  retainedRegionMarkup.delete('workspace');
  save();
}

document.addEventListener('pointerdown', () => { knowledgeTabDragClickPending = false; }, true);

function knowledgeBindDirectoryReordering(list, owner, bindingSignal) {
  const group = list.querySelector('[data-kn-owned]');
  group.addEventListener('pointerdown', event => {
    const button = event.target.closest('[data-kn-document]');
    if (!button || event.button !== 0 || !event.isPrimary) return;
    const canSplit = knowledgeCollection(owner).ordered.length > 1;
    const row = button.parentElement, gesture = new AbortController(), { signal } = gesture;
    let dragging = false, marker = null, after = false, side = '', frame = 0, ghost = null, preview = null;
    let x = event.clientX, y = event.clientY;
    const bounds = row.getBoundingClientRect(), startX = x, startY = y, startScroll = list.scrollTop;
    const clearMarker = () => { marker?.removeAttribute('data-kn-insert'); marker = null; };
    const update = () => {
      clearMarker();
      const over = document.elementFromPoint(x, y);
      const peer = over?.closest('[data-kn-owned] > [data-kn-row]');
      if (peer && peer !== row) {
        marker = peer;
        const rect = marker.getBoundingClientRect();
        after = y >= rect.top + rect.height / 2;
        marker.dataset.knInsert = after ? 'after' : 'before';
      }
      const pane = over?.closest('.kn-split-pane');
      const content = over?.closest('.knowledge-note-surface');
      const target = pane || content;
      side = target && canSplit
        ? pane?.dataset.knSide || (x > (target.getBoundingClientRect().left + target.getBoundingClientRect().width / 2) ? 'right' : 'left')
        : '';
      if (side) {
        const rect = target.getBoundingClientRect();
        if (!preview) {
          preview = document.createElement('div');
          preview.className = 'kn-tab-drop-preview';
          preview.setAttribute('aria-hidden', 'true');
          document.body.append(preview);
        }
        preview.dataset.knDropSide = side;
        Object.assign(preview.style, {
          left: (rect.left + (!pane && side === 'right' ? rect.width / 2 : 0)) + 'px',
          width: (pane ? rect.width : rect.width / 2) + 'px', top: rect.top + 'px', height: rect.height + 'px',
        });
      } else { preview?.remove(); preview = null; }
    };
    const scroll = () => {
      const rect = list.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top - 20 && y <= rect.bottom + 20) {
        const delta = y < rect.top + 24 ? -7 : y > rect.bottom - 24 ? 7 : 0;
        const previous = list.scrollTop;
        list.scrollTop += delta;
        if (previous !== list.scrollTop) update();
      }
      frame = requestAnimationFrame(scroll);
    };
    const finish = canceled => {
      gesture.abort();
      bindingSignal.removeEventListener('abort', cancel);
      cancelAnimationFrame(frame);
      if (group.hasPointerCapture(event.pointerId)) group.releasePointerCapture(event.pointerId);
      row.classList.remove('kn-tab-dragging');
      ghost?.remove(); preview?.remove();
      if (dragging) {
        document.body.classList.remove('kn-tab-drag-active');
        if (canceled) list.scrollTop = startScroll;
      }
      if (dragging && !canceled && owner === activeTask()) {
        if (marker) {
          group.insertBefore(row, after ? marker.nextElementSibling : marker);
          knowledgeSaveDirectoryOrder(group, owner);
        } else if (side) knowledgeSplitOpen(button.dataset.knDocument, side, { keepSplit: false });
      }
      clearMarker();
    };
    const cancel = () => finish(true);
    bindingSignal.addEventListener('abort', cancel, { once: true });
    window.addEventListener('pointermove', move => {
      if (move.pointerId !== event.pointerId) return;
      x = move.clientX; y = move.clientY;
      if (!dragging) {
        if (Math.hypot(x - startX, y - startY) < 6) return;
        dragging = true; knowledgeTabDragClickPending = true; knowledgeLastTabClick = null;
        group.setPointerCapture(event.pointerId);
        row.classList.add('kn-tab-dragging');
        ghost = document.createElement('div');
        ghost.className = 'kn-tab-drag-ghost';
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.width = bounds.width + 'px';
        ghost.style.height = bounds.height + 'px';
        ghost.append(button.querySelector('.kn-name').cloneNode(true));
        document.body.append(ghost);
        document.body.classList.add('kn-tab-drag-active');
        frame = requestAnimationFrame(scroll);
      }
      const left = Math.max(0, Math.min(x - (startX - bounds.left), innerWidth - bounds.width));
      const top = Math.max(0, Math.min(y - (startY - bounds.top), innerHeight - bounds.height));
      ghost.style.transform = `translate(${left}px, ${top}px)`;
      update();
    }, { signal, capture: true });
    window.addEventListener('pointerup', up => { if (up.pointerId === event.pointerId) finish(false); }, { signal, capture: true });
    window.addEventListener('pointercancel', cancel, { signal, once: true });
    group.addEventListener('lostpointercapture', cancel, { signal, once: true });
    window.addEventListener('blur', cancel, { signal, once: true });
    window.addEventListener('keydown', key => {
      if (!dragging || key.key !== 'Escape') return;
      key.preventDefault(); key.stopImmediatePropagation(); cancel();
    }, { signal, capture: true });
  }, { signal: bindingSignal });
}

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
async function knowledgeSetMembership(taskId,noteId,joined,button,index = null) {
  const owner=state.tasks.find(task=>task.id===taskId),note=knowledgeFindDocument(noteId);
  if(!owner||!note||note.knowledgeNote?.isDeleted||knowledgeMembershipBusy.has(taskId))return;
  const status=button?.closest('.surface-popover, .knowledge-dialog')?.querySelector('[data-kn-membership-status]');
  const report=message=>{
    if(status?.isConnected){status.textContent=message;status.hidden=!message;}
    else if(message)showWorkspaceError(message);
  };
  if(dataProtectionMessage||dataTransferInProgress||taskShareCommitBusy){report('当前数据暂时无法写入，请稍后重试。');return;}
  knowledgeMembershipBusy.add(taskId);
  if(button)button.disabled=true;
  report('');
  const ids=knowledgeDocument.taskNoteIds(owner,state.knowledgeDocuments);
  const next=ids.filter(id=>id!==noteId);
  if (joined) next.splice(index ?? (ids.includes(noteId) ? ids.indexOf(noteId) : next.length), 0, noteId);
  owner.knowledgeNoteIds=next;
  try{
    save();
    if(!await flushSave())throw Error('笔记归属保存失败，请重试。');
    return {success:true};
  }catch(error){
    const current = knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments);
    const previouslyJoined = ids.includes(noteId);
    if (current.includes(noteId) !== previouslyJoined) {
      const restored = current.filter(id => id !== noteId);
      if (previouslyJoined) restored.splice(ids.indexOf(noteId), 0, noteId);
      owner.knowledgeNoteIds = restored;
      save();
    }
    report(error.message||'笔记归属保存失败，请重试。');

    return {success:false};
  }finally{
    knowledgeMembershipBusy.delete(taskId);
    for(const item of document.querySelectorAll('[data-kn-action="membership"]')){
      if(item.dataset.ownerTaskId===taskId)item.disabled=false;
    }
  }
}
function knowledgeShowTaskLinks(note, focusTaskId = "") {
  const owners = state.tasks.filter(task => knowledgeDocument.taskNoteIds(task, state.knowledgeDocuments).includes(note.id));
  const returnFocus = `.knowledge-pane[data-task-id="${CSS.escape(note.id)}"] [data-wb-action="more"]`;
  shellKnowledgeDialog("关联任务", `
    <p class="knowledge-dialog-copy">仅解除任务关联，保留本机笔记文件。</p>
    ${owners.length ? `<ul class="kn-reference-list">${owners.map(task => {
      const title = escAttr(task.title || "未命名任务");
      return `<li><button type="button" class="text-button kn-reference-title" data-kn-jump-task="${escAttr(task.id)}" title="${title}">${esc(task.title || "未命名任务")}</button>
        <button type="button" class="button ghost" data-kn-unlink-task="${escAttr(task.id)}" aria-label="解除与${title}的关联" title="解除与${title}的关联">解除关联</button></li>`;
    }).join("")}</ul>` : '<p class="knowledge-dialog-copy">这篇笔记暂未关联任务。</p>'}
    <p data-kn-membership-status role="alert" hidden></p>`,
    '<button type="button" class="button" data-action="close-dialog">关闭</button>', 480, returnFocus);
  const dialog = shellOverlay().querySelector(".knowledge-dialog");
  if (focusTaskId) {
    (dialog.querySelector(`[data-kn-jump-task="${CSS.escape(focusTaskId)}"]`) ||
      dialog.querySelector("footer button"))?.focus({ preventScroll: true });
  }
  dialog.addEventListener("click", async event => {
    const button = event.target.closest("[data-kn-jump-task], [data-kn-unlink-task]");
    if (!button || dialog.getAttribute("aria-busy") === "true") return;
    if (button.dataset.knJumpTask) {
      shellCloseOverlay({ restoreFocus: false });
      captureMountedMilkdownDrafts();
      flushNodeNoteDrafts({ persist: true });
      openTaskFromGlobalList(button.dataset.knJumpTask);
      state.taskPane = "flow";
      save();
      render();
      shellRestoreFocus(".ws-task-head .title-edit, .note-ws .title-edit, .breadcrumb .title-edit");
      return;
    }
    if (button.dataset.confirm !== "true") {
      dialog.querySelectorAll('[data-kn-unlink-task][data-confirm="true"]').forEach(other => {
        delete other.dataset.confirm;
        other.textContent = "解除关联";
        other.setAttribute("aria-label", other.title);
      });
      button.dataset.confirm = "true";
      button.textContent = "确认解除";
      button.setAttribute("aria-label", `确认${button.title}`);
      return;
    }
    const taskId = button.dataset.knUnlinkTask;
    dialog.setAttribute("aria-busy", "true");
    const result = await knowledgeSetMembership(taskId, note.id, false, button);
    dialog.removeAttribute("aria-busy");
    button.disabled = false;
    if (!result?.success) {
      button.focus({ preventScroll: true });
      return;
    }
    render();
    const nextTaskId = owners[owners.findIndex(task => task.id === taskId) + 1]?.id || owners.find(task => task.id !== taskId)?.id;
    knowledgeShowTaskLinks(note, nextTaskId);
    showWorkspaceFeedback("已解除任务关联");
  });
}

const knowledgeResourceChecks = new WeakMap();

function knowledgeCheckResources(note, pane, force = false) {
  const bridge = window.personalTaskTrack?.knowledgeResources;
  if (!bridge?.check || !pane) return;
  const source = knowledgeText(note);
  const path = note.knowledgeNote.filePath;
  const previous = knowledgeResourceChecks.get(note);
  if (!force && previous?.source === source && previous.path === path && previous.pane === pane) return;
  clearTimeout(previous?.timer);
  const check = { source, path, pane, missing: previous?.missing || [] };
  knowledgeResourceChecks.set(note, check);
  knowledgePaintResourceCheck(note);
  check.timer = setTimeout(async () => {
    if (!pane.isConnected || knowledgeResourceChecks.get(note) !== check) return;
    try {
      if (knowledgeText(note) !== note.notes || !await flushSave()) {
        if (knowledgeResourceChecks.get(note) === check) knowledgeResourceChecks.delete(note);
        return;
      }
      if (!pane.isConnected || knowledgeResourceChecks.get(note) !== check) return;
      const result = await bridge.check({ noteId: note.id });
      if (!result?.success || knowledgeResourceChecks.get(note) !== check || knowledgeText(note) !== source) return;
      check.missing = result.missing;
      knowledgePaintResourceCheck(note);
    } catch (error) {
      console.error("Failed to check knowledge resources.", error);
    }
  }, 650);
}

function knowledgePaintResourceCheck(note) {
  const button = knowledgePane(note.id)?.querySelector('[data-kn-action="missing-resources"]');
  if (!button) return;
  const missing = knowledgeResourceChecks.get(note)?.missing || [];
  button.hidden = missing.length === 0;
  if (!button.hidden) {
    button.textContent = `${missing.length} 个失效引用`;
    button.title = missing.map(ref => ref.href).join("\n");
  }
}

function knowledgeShowMissingResources(note) {
  const missing = knowledgeResourceChecks.get(note)?.missing || [];
  const selector = `.knowledge-pane[data-task-id="${CSS.escape(note.id)}"]`;
  const returnFocus = `${selector} [data-kn-action="missing-resources"]:not([hidden])`;
  shellKnowledgeDialog("失效引用", `<ul class="kn-reference-list">
    ${missing.map(({ href }, index) => `<li><span class="kn-reference-title" title="${escAttr(href)}">${esc(href)}</span>
      <button type="button" class="button ghost" data-kn-repair-resource="${index}" data-replace>重新选择路径</button>
      <button type="button" class="button ghost" data-kn-repair-resource="${index}">移除失效引用</button></li>`).join("")}
    </ul><p data-kn-resource-status role="alert"></p>`,
    '<button type="button" class="button" data-action="close-dialog">关闭</button>', 660, returnFocus);
  const dialog = shellOverlay().querySelector(".knowledge-dialog");
  dialog.addEventListener("click", async event => {
    const button = event.target.closest("[data-kn-repair-resource]");
    if (!button || dialog.getAttribute("aria-busy") === "true") return;
    const reference = missing[Number(button.dataset.knRepairResource)];
    const status = dialog.querySelector("[data-kn-resource-status]");
    dialog.setAttribute("aria-busy", "true");
    try {
      const editor = knowledgeCurrentEntry(note.id);
      if (!editor || !await flushSave()) throw new Error("当前笔记暂时无法写入，请重试。");
      let replacement;
      if (button.hasAttribute("data-replace")) {
        const result = await personalTaskTrack.knowledgeResources.chooseReplacement({ noteId: note.id, href: reference.href, image: reference.image });
        if (result?.canceled) return;
        if (!result?.success) throw new Error(result?.message || "无法读取所选路径。");
        replacement = result.href;
        if (reference.image) {
          const linked = await knowledgeEditorOptions(note).uploadImage(result.dataUrl, result.name);
          replacement = LoopShareMarkdown.scan(linked)[0]?.destination;
        }
        if (!replacement) throw new Error("无法创建文件引用。");
      }
      const source = editor.getMarkdown();
      const updated = LoopShareMarkdown.repairLocalReference(source, reference, replacement);
      if (source === updated || editor !== knowledgeCurrentEntry(note.id) || !editor.replaceMarkdown(updated)) {
        throw new Error("当前引用已变更，请重新检查。");
      }
      flushNodeNoteDraft(noteDraftKey(note.id, ""), { persist: true });
      if (!await flushSave()) throw new Error("笔记改动未能保存，请重试。");
      const check = knowledgeResourceChecks.get(note);
      if (check) check.missing = check.missing.filter(ref => ref.href !== reference.href || ref.image !== reference.image);
      knowledgePaintResourceCheck(note);
      dialog.removeAttribute("aria-busy");
      shellCloseOverlay();
      if (document.activeElement === document.body) {
        knowledgePane(note.id)?.querySelector('[data-wb-action="more"]')?.focus({ preventScroll: true });
      }
    } catch (error) {
      status.textContent = error.message || "未能更新引用，请重试。";
    } finally {
      dialog.removeAttribute("aria-busy");
    }
  });
}

async function knowledgeChangeMembership(button) {
  const { ownerTaskId, noteId, joined } = button.dataset;
  const owner = activeTask();
  if (!owner || owner.id !== ownerTaskId || knowledgeMembershipBusy.has(ownerTaskId)) return;
  const note = knowledgeFindDocument(noteId);
  if (!note) return;
  if (joined === 'true') {
    const popup = button.closest('.kn-quick-switch');
    const result = await knowledgeSetMembership(ownerTaskId, noteId, true, button);
    if (!result?.success || owner !== activeTask()) return;
    if (!popup) shellCloseOverlay({ restoreFocus: false });
    render();
    if (popup?.isConnected) {
      document.querySelector(popup.dataset.returnFocus)?.setAttribute('aria-expanded', 'true');
      popup.knowledgeRefresh(true);
      popup.querySelector('input').focus({ preventScroll: true });
    } else {
      const row = document.querySelector(`[data-kn-document="${CSS.escape(noteId)}"]`);
      const fallback = document.querySelector('.kn-doc-switcher, .knowledge-pane [data-wb-action="more"]');
      (row?.getClientRects().length ? row : fallback)?.focus({ preventScroll: true });
    }
    return;
  }

  const oldOrder = knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments);
  const remove = async () => {
    const result = await knowledgeSetMembership(ownerTaskId, noteId, false, button);
    if (!result?.success) throw new Error('无法保存笔记归属，请重试。');
  };
  const offerUndo = () => showWorkspaceFeedback('已移出本任务',
    `<button type="button" data-kn-undo-membership="${escAttr(noteId)}" data-owner-id="${escAttr(ownerTaskId)}">撤销</button>`, { source: 'knowledge-membership' });
  knowledgeMembershipUndo.set(note, { owner, index: oldOrder.indexOf(noteId) });
  if (state.knowledgeWorkspace.openIds.includes(noteId)) {
    knowledgeRequestClose(noteId, button, offerUndo, remove);
  } else {
    try { await remove(); }
    catch { return; }
    if (owner !== activeTask()) return;
    shellCloseOverlay({ restoreFocus: false });
    render(); offerUndo();
    knowledgeFocusCurrentControl();
  }
}

function knowledgeFocusCurrentControl() {
  const selectors = [
    '.kn-directory [aria-current="true"]', '.kn-split-pane[data-active="true"] .kn-doc-switcher',
    '.kn-doc-switcher', '.kn-directory-head [data-kn-action="new-note"]', '.knowledge-pane [data-wb-action="more"]',
  ];
  for (const selector of selectors) {
    const target = document.querySelector(selector);
    if (target?.getClientRects().length) { target.focus({ preventScroll: true }); break; }
  }
}

function knowledgeStep(direction, trigger) {
  const owner = activeTask();
  if (!owner) return;
  const { ordered } = knowledgeCollection(owner);
  if (ordered.length < 2) return;
  const index = ordered.indexOf(knowledgeActiveDocument(owner));
  knowledgeAttach(ordered[(index + direction + ordered.length) % ordered.length]);
  if (trigger) document.querySelector(`[data-kn-action="step"][data-direction="${direction}"]`)?.focus({ preventScroll: true });
}

function knowledgeAttach(note,anchor='',source=null,diskFile=null) {
  if (resourceWorkbenchVisible() && note) {
    openResourceWorkbench(resourceNoteKey(note.id));
    if (anchor) {
      let frames = 0;
      const locate = () => {
        if (resourceWorkbenchNote() !== note) return;
        const editor = knowledgeCurrentEntry(note.id);
        if (editor?.root.isConnected) editor.locateAnchor(anchor);
        else if (frames++ < 60) requestAnimationFrame(locate);
      };
      requestAnimationFrame(locate);
    }
    return;
  }
  const task=state.tasks.find(t=>t.id===state.activeTaskId);if(!task||!note)return;
  if(note.knowledgeNote?.isDeleted)return;
  knowledgePresentedConflicts.delete(note);
  if (diskFile) void handleKnowledgeFileChange({...diskFile,type:'external-changed',noteId:note.knowledgeNote.noteId});
  else if (note.knowledgeNote.filePath) void knowledgeInspectFileChange(note);
  knowledgeCheckResources(note, knowledgePane(note.id), true);
  const split=knowledgeSplitLayout(task);
  if(split){
    const side=split.leftTabs.includes(note.id)?'left':split.rightTabs.includes(note.id)?'right':split.active;
    if(state.taskPane==='notes'&&split[side+'Id']===note.id&&!knowledgeActiveResource(task)){
      knowledgeCapturePosition();knowledgeRecordNavigation(source,{kind:'note',id:note.id});
      shellCloseOverlay({restoreFocus:false});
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
  requestAnimationFrame(knowledgeRevealDirectoryNote);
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
function knowledgeHasUnsavedContent(note) {
  return note.knowledgeNote.filePath ? note.knowledgeNote.dirty
    : Boolean(nodeNoteDrafts.get(noteDraftKey(note.id, ''))?.markdown ?? note.notes);
}

function knowledgeOfferReopen(ownerId, ids) {
  showWorkspaceFeedback(ids.length===1?'已关闭笔记':'已关闭其他页签',
    `<button type="button" data-kn-reopen="${escAttr(JSON.stringify(ids))}" data-owner-id="${escAttr(ownerId)}">重新打开</button>`,
    {source:'knowledge-close'});
}

function knowledgeRequestClose(noteId, trigger, onClosed = null, beforeClose = null) {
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
    if (beforeClose) return beforeClose().then(() => {
      if (ownerId === state.activeTaskId) close();
      else {
        const session = state.knowledgeWorkspace;
        session.tabsByTask[ownerId] = (session.tabsByTask[ownerId] || []).filter(id => id !== noteId);
        if (session.lastByTask[ownerId] === noteId) session.lastByTask[ownerId] = '';
        save();
      }
      return { success: true };
    }, () => ({ canceled: true }));
    close();
    return { success: true };
  }

  clearTimeout(knowledgeAutosaveTimers.get(noteId));
  knowledgeAutosaveTimers.delete(noteId);
  const needsNewFile = () => ['EXTERNAL_CHANGED', 'FILE_MISSING', 'READ_ONLY'].includes(note.knowledgeNote.documentState);
  const popupReturn = trigger?.closest(".kn-quick-switch")?.dataset.returnFocus;
  const returnFocus = popupReturn || (trigger?.dataset.knDetach
    ? `[data-kn-detach="${CSS.escape(noteId)}"]`
    : document.querySelector('.kn-directory [aria-current=true]')?.getClientRects().length
      ? `[data-kn-document="${CSS.escape(noteId)}"]`
      : '.knowledge-pane [data-wb-action="more"]');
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
      if (beforeClose) await beforeClose();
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
  if (session.activeId === noteId) {
    session.activeId = session.openIds[Math.max(0, index - 1)] || knowledgeTaskNotes(task).find(note => note.id !== noteId)?.id || '';
    if (session.activeId && !session.openIds.includes(session.activeId)) session.openIds.push(session.activeId);
  }
  session.lastByTask[task.id]=session.activeId;
  session.tabsByTask[task.id]=session.openIds.slice();
  save();if(returning)knowledgeReturnTo(returning);else render();
  knowledgeFocusCurrentControl();
}
function knowledgePreserveTaskNote(task) {
  // Quick captures use notes as their text buffer, not as a second document.
  const keepMain = !task.knowledgeNote?.isDeleted && Boolean(task.knowledgeNote?.filePath ||
    (task.captureSource !== "today-widget" && task.notes?.trim()));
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
function knowledgeOpenFile() { return chooseWorkbenchFile(); }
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
    inlineTools: true,
    onEditLink: trigger => shellKnowledgeLink(trigger),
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
  if (resourceWorkbenchVisible()) {
    resourceModes.set(resourceNoteKey(taskId), mode);
    knowledgeCurrentEntry(taskId)?.setMode(mode);
    render();
    return;
  }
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
function knowledgeUpdateChrome(task, { pane = knowledgePane(task?.id), refreshWorkspace = true } = {}) {
  if (refreshWorkspace) updateWorkspaceSaveStatus();
  if (!pane || pane.dataset.taskId !== task?.id) return;
  const metadata = pane.querySelector("[data-kn-status-meta]");
  if (metadata) {
    const path = knowledgeRelativePath(task);
    const copy = metadata.querySelector('[data-kn-action="copy-path"]');
    if (copy.textContent !== path) copy.textContent = path;
    copy.title = "复制相对路径：" + path;
    const info = metadata.querySelector("[data-note-metadata]");
    const text = knowledgeMetadata(task);
    if (info.textContent !== text) info.textContent = text;
    info.title = text;
  }
  knowledgeCheckResources(task, pane);
  const noteState=shellKnowledgeState(task);
  pane.dataset.knowledgeState=noteState.key;
  const noteSelector = CSS.escape(task.id);
  for (const button of document.querySelectorAll(`[data-kn-document="${noteSelector}"], [data-kn-title="${noteSelector}"]`)) {
    const markup = renderKnowledgeName(task);
    const name = button.querySelector('.kn-name');
    if (name && name.outerHTML !== markup) name.outerHTML = markup;
    const dot = button.querySelector('[data-kn-dirty]');
    if (dot) dot.hidden = !knowledgeHasUnsavedContent(task);
    if (button.dataset.knDocument) button.title = knowledgeTabTitle(task);
    if (button.classList.contains('kn-doc-switcher')) button.setAttribute('aria-label', '切换笔记：' + knowledgeDisplayName(task).name);
  }
  const receipt = knowledgeReceipt(task), target = pane.querySelector('[data-kn-receipt]');
  const localStatus = pane.querySelector('[data-resource-note-status]') ||
    pane.closest('.resource-task-panel')?.querySelector('[data-resource-note-status]');
  if (localStatus) {
    const status = resourceNoteSavePresentation(task);
    if (localStatus.classList.contains("resource-quick-status")) {
      if (localStatus.title !== status.text || localStatus.dataset.state !== status.state) {
        localStatus.title = status.text;
        localStatus.setAttribute("aria-label", status.text);
        localStatus.dataset.state = status.state;
        localStatus.innerHTML = resourceQuickStatusContents(status);
      }
    } else {
      localStatus.dataset.state = status.state;
      localStatus.title = localStatus.textContent = status.text;
    }
  }
  if (target) {target.textContent = receipt.text;target.dataset.state=receipt.state;target.title=knowledgeSaveStatus(task)?.error||receipt.text;target.hidden=receipt.state!=='conflict' && (receipt.state!=='failed' || (localSaveOutcome==='failed' && !knowledgeSaveStatus(task)?.error && !state.knowledgeFileIssues?.[task.knowledgeNote.noteId]));}
  const saveButton = pane.querySelector('[data-note-save]');
  if (saveButton) {saveButton.hidden=receipt.state==='saved';saveButton.disabled=knowledgeFileWriteBusy.has(task.id); saveButton.innerHTML=shellIcon('check')+(knowledgeFileWriteBusy.has(task.id)?'保存中…':'保存到文件');}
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
  const preferredMinimum = 156, preferredMaximum = 280, defaultWidth = 196;
  let minimum = preferredMinimum, maximum = preferredMaximum, width = 0;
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
    maximum = Math.min(preferredMaximum, Math.max(0, body.clientWidth - dividerWidth - 260));
    minimum = Math.min(preferredMinimum, maximum);
    body.style.setProperty('--kn-outline-viewport-height', `${body.clientHeight}px`);
    divider.setAttribute('aria-valuemin', String(minimum));
    divider.setAttribute('aria-valuemax', String(maximum));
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
  divider.addEventListener('dblclick', () => {
    knowledgeOutlineWidths.delete(noteId);
    sync();
  }, { signal });
  divider.addEventListener('keydown', event => {
    if (event.isComposing || gesture || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? defaultWidth : event.key === 'End' ? maximum
      : width + (event.key === 'ArrowLeft' ? 1 : -1) * (event.shiftKey ? 40 : 10);
    applyWidth(next);
    knowledgeOutlineWidths.set(noteId, width);
  }, { signal });
}

function knowledgeOutlineOpen(task, pane = knowledgePane(task.id), headings = LoopKnowledgeCore.headings(knowledgeText(task))) {
  return knowledgePanels.has(task.id) || (headings.length>0 && !pane?.closest('.kn-split, [data-resource-workbench]') && !knowledgeOutlineClosed.has(task.id));
}
function knowledgeRefreshPanels(task) {
  const pane=knowledgePane(task?.id),body=pane?.querySelector('.knowledge-body');
  if(!body)return;
  let aside=body.querySelector('.kn-side-panel');
  const headings=LoopKnowledgeCore.headings(LoopKnowledgeCore.sourceFormat(knowledgeText(task)).text);
  const outline=knowledgeOutlineOpen(task,pane,headings),backlinks=knowledgeBacklinkPanels.has(task.id);
  if(!outline)knowledgeOutlineBindings.get(body)?.();
  if(!outline&&!backlinks){
    aside?.remove();body.knowledgeHeadings=null;
    knowledgeSyncPanelLayout();
    return;
  }
  if(!aside){
    aside=document.createElement('aside');
    aside.className='kn-side-panel';
    aside.id=`kn-side-panel-${encodeURIComponent(task.id)}`;
    body.append(aside);
  }
  aside.setAttribute('aria-label',outline&&backlinks?'笔记信息':outline?'笔记大纲':'反向链接');
  knowledgeSyncPanelLayout();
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
  if(resolved.status==='ambiguous'){knowledgeShowSwitcher(null,resolved.candidates,link.anchor);return;}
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
function knowledgeAddDocument(title, content, owner) {
  const stamp = now();
  const noteId = id("document");
  const metadata = knowledgeDocument.createKnowledgeNoteMetadata({ taskId: noteId, title, createdAt: stamp });
  const note = { id: noteId, title, creatorTaskId: owner?.id || "", notes: content, createdAt: stamp, updatedAt: stamp,
    knowledgeNote: knowledgeDocument.markDocumentEdited(metadata) };
  if (owner) {
    owner.knowledgeNoteIds = knowledgeDocument.normalizeNoteLinks([...knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments), noteId]);
  }
  state.knowledgeDocuments.push(note);
  return note;
}

async function knowledgeCreate(title='',origin=knowledgeAllDocuments().find(t=>t.id===state.activeTaskId),anchor='', { markdown } = {}) {
  title=String(title).trim();if(markdown === undefined && title.startsWith('note:')){knowledgeShowSwitcher();return;}
  const owner=state.tasks.find(task=>task.id===state.activeTaskId);
  const content=markdown ?? (title?'# '+title.replace(/[\r\n]/g,' ')+'\n\n':'');
  const task=knowledgeAddDocument(title||'未命名',content,owner);
  if(shellKnowledgeMode()==='preview'){
    const split=knowledgeSplitLayout();
    if(split)split[split.active+'Mode']='edit';else applySetting('knowledge-mode','edit');
  }
  scheduleKnowledgeRecovery(task.id,task.notes);save();knowledgeDidEdit(task.id);knowledgeAttach(task,anchor);
  let attempts=0;const focus=()=>{if(knowledgeActiveDocument()?.id!==task.id)return;const editor=knowledgeCurrentEntry(task.id);if(editor)editor.view.focus();else if(attempts++<60)requestAnimationFrame(focus);};requestAnimationFrame(focus);return task;
}
function knowledgeShowSwitcher(trigger, candidates = null, anchor = '') {
  const workbench = resourceWorkbenchVisible();
  const owner = workbench ? null : activeTask();
  if (!owner && !workbench && !candidates) return;
  const side = trigger?.dataset.knSwitcherSide || '';
  const returnFocus = trigger?.hasAttribute('data-kn-switcher-side')
    ? `[data-kn-switcher-side="${side}"]`
    : workbench ? '[data-resource-action="note-menu"]' : '.knowledge-pane [data-wb-action="more"]';
  const origin = trigger?.isConnected ? trigger : document.querySelector(returnFocus);
  if (shellOverlay()?.querySelector('.kn-quick-switch')?.dataset.returnFocus === returnFocus) {
    shellCloseOverlay();
    return;
  }
  const surface = shellMountSurface(`<section class="surface-popover kn-quick-switch" data-light-dismiss role="dialog" aria-label="切换笔记">
    <div class="kn-quick-head"><label class="kn-switcher-search">${shellIcon('search')}<input id="kn-switcher-query" type="search" placeholder="搜索笔记…" aria-label="搜索笔记" aria-controls="kn-switcher-list" aria-expanded="true" role="combobox" autocomplete="off" spellcheck="false" autofocus><span data-kn-results></span></label></div>
    <div id="kn-switcher-list" class="kn-quick-list" role="listbox" aria-label="笔记列表"></div>
    <p class="knowledge-membership-error" data-kn-membership-status role="alert" hidden></p>
    <div class="kn-quick-foot">${renderKnowledgeNew()}</div>
  </section>`, origin, 348);
  if (!surface) return;
  surface.dataset.returnFocus = returnFocus;
  const input = surface.querySelector('input'), list = surface.querySelector('[role="listbox"]');
  let notes = [], selected = 0, composing = false;
  const paintSelection = (scroll = true) => {
    const options = [...list.querySelectorAll('[role="option"]')];
    options.forEach((option, index) => option.setAttribute('aria-selected', String(index === selected)));
    const option = options[selected];
    if (option) {
      input.setAttribute('aria-activedescendant', option.id);
      if (scroll) option.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const choose = note => {
    if (!note || owner && state.activeTaskId !== owner.id) return;
    const split = owner && side && knowledgeSplitLayout(owner);
    if (split && !split[side + 'Tabs'].includes(note.id)) knowledgeSplitOpen(note.id, side);
    else knowledgeAttach(note, anchor);
    if (!workbench) document.querySelector(returnFocus)?.focus({ preventScroll: true });
  };
  const refresh = (preferCurrent = false) => {
    const collection = owner ? knowledgeCollection(owner) : { owned: [], temporary: [], ordered: knowledgeNotes() };
    const owned = collection.owned, all = candidates || collection.ordered;
    const matches = all.filter(note => knowledgeMatches(note, input.value));
    const groups = [matches.filter(note => owned.includes(note)), matches.filter(note => !owned.includes(note))];
    notes = groups.flat();
    const active = side ? knowledgeSplitLayout(owner)?.[side + 'Id'] : (workbench ? resourceWorkbenchNote() : knowledgeActiveDocument(owner))?.id;
    selected = preferCurrent ? Math.max(0, notes.findIndex(note => note.id === active)) : 0;
    const detail = note => candidates ? knowledgeText(note).split(/\r?\n/).find(line => line.trim() && !/^\s*#/.test(line))?.trim().slice(0, 85)
      || knowledgeDetail(note) : "";
    list.innerHTML = groups.map((group, index) => group.length ? `<div role="group" aria-label="${!owner ? '匹配的笔记' : index ? '临时打开' : '本任务笔记'}">
      <div class="kn-directory-section" aria-hidden="true">${!owner ? '匹配的笔记' : index ? (candidates ? '其他笔记' : '临时打开') : '本任务笔记'} <small>${group.length}</small></div>
      ${group.map(note => `<div class="kn-quick-row" data-current="${note.id === active}"><button type="button" id="kn-option-${notes.indexOf(note)}" role="option" aria-selected="false" tabindex="-1" data-kn-switch="${escAttr(note.id)}" data-kn-title="${escAttr(note.id)}">
        ${shellIcon(index ? 'folder' : 'note')}${renderKnowledgeName(note)}${candidates ? `<small class="kn-switcher-detail">${esc(detail(note))}</small>` : ''}${renderKnowledgeDirty(note)}</button><div class="kn-row-actions">
        ${!owner ? '' : index ? `${renderKnowledgeMembership(owner, note, true, '加入', 'class="kn-join"')}${collection.temporary.includes(note) ? renderKnowledgeClose(note, shellIcon('close')) : ''}`
          : renderKnowledgeMembership(owner, note, false, shellIcon('close'), 'class="kn-transparent-button" aria-label="移出本任务" title="移出本任务"')}
        </div></div>`).join('')}</div>` : '').join('') || '<p class="kn-quick-empty">没有匹配的笔记</p>';
    surface.querySelector('[data-kn-results]').textContent = notes.length;
    paintSelection(preferCurrent);
    shellClampFloatingSurface(surface);
  };
  surface.knowledgeRefresh = refresh;
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  input.addEventListener('input', () => { if (!composing) refresh(); });
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229 || !notes.length) return;
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      selected = (selected + (event.key === 'ArrowDown' ? 1 : notes.length - 1)) % notes.length;
      paintSelection();
    }
    if (event.key === 'Enter') { event.preventDefault(); choose(notes[selected]); }
  });
  list.addEventListener('click', event => {
    const id = event.target.closest('[data-kn-switch]')?.dataset.knSwitch;
    if (id) choose(knowledgeFindDocument(id));
  });
  refresh(true);
}
function knowledgeShowRecent() {
  captureMountedMilkdownDrafts();flushNodeNoteDrafts({persist:true});
  const session=state.knowledgeWorkspace;
  const ids=knowledgeDocument.normalizeNoteLinks([...session.recentIds,...session.openIds,
    ...knowledgeNotes().slice().sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(note=>note.id)]);
  const notes=ids.map(knowledgeFindDocument).filter(note=>note&&!note.knowledgeNote?.isDeleted).slice(0,40);
  shellKnowledgeDialog('最近打开',`<div class="kn-switcher-list" aria-label="最近打开的笔记">${notes.map(note=>`<button class="kn-switcher-row" type="button" data-kn-note="${escAttr(note.id)}">${renderKnowledgeName(note)}</button>`).join('')||'<p class="knowledge-dialog-copy">还没有打开记录</p>'}</div>`,'<button class="button" data-kn-action="open-file">打开本地文件…</button><button class="button" data-action="close-dialog">关闭</button>');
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
async function knowledgeRenameHeading(task, title) {
  const entry = knowledgeCurrentEntry(task.id);
  if (entry?.composing) return { failure: { message: '请先完成正文输入，再重命名。' } };
  const markdown = entry?.getMarkdown() ?? knowledgeText(task);
  const heading = LoopKnowledgeCore.headings(markdown).find(item => item.level === 1);
  // Encode Markdown punctuation so that a title remains literal text.
  const literal = title.replace(/[&\`*_\[\]<>#~]/g, char => `&#${char.codePointAt(0)};`);
  let from, to, insert;
  if (heading) {
    from = heading.offset;
    const line = markdown.slice(from).split(/\r?\n/, 1)[0];
    const prefix = line.match(/^ {0,3}#[ \t]+/)?.[0] || '';
    to = from + line.length;
    insert = prefix + literal;
  } else {
    // A Markdown document without an H1 gets a title after any YAML properties.
    from = markdown.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/)?.[0].length
      || (markdown.startsWith('\uFEFF') ? 1 : 0);
    to = from;
    const newline = LoopKnowledgeCore.sourceFormat(markdown).preferred;
    const separator = from > 1 ? (markdown[from - 1] === '\n' ? newline : newline + newline) : '';
    insert = separator + '# ' + literal + newline + newline;
  }
  const next = markdown.slice(0, from) + insert + markdown.slice(to);
  if (next !== markdown) {
    if (!entry) updateNodeNoteDraft(task.id, '', next);
    else if (entry.mode === 'edit') {
      entry.loading = true;
      try { entry.loadEdit(next); }
      finally { entry.loading = false; }
      entry.reportChange();
    } else {
      const sourceOffset = offset => LoopKnowledgeCore.sourceFormat(markdown.slice(0, offset)).text.length;
      entry.source.dispatch({ changes: { from: sourceOffset(from), to: sourceOffset(to), insert }, userEvent: 'input.rename' });
      if (entry.mode === 'preview') entry.renderReading();
    }
  }
  flushNodeNoteDraft(noteDraftKey(task.id, ''), { persist: true });
  if (!await flushSave()) return { failure: { message: '标题未能保存到 Loop，请重试。' } };
  return { success: true };
}

function knowledgeRename(task,trigger,documentTitle = Boolean(trigger?.dataset.knDocument && !state.uiPreferences.knowledgeShowFilename)) {
  if(document.querySelector('#kn-rename-title'))return;
  const tabSelector=`[data-kn-document="${CSS.escape(task.id)}"]`;
  const tab=trigger?.dataset.knDocument?document.querySelector(tabSelector):null;
  const name = documentTitle ? knowledgeDisplayName(task, false).name : LoopKnowledgeCore.noteTitle(task);
  const input=`<input id="kn-rename-title" value="${escAttr(name)}" aria-label="笔记名称" aria-describedby="kn-rename-error">`;
  const message='<p id="kn-rename-error" class="kn-rename-error" role="alert"></p>';
  let surface,error;
  if(tab){
    surface=document.createElement('div');surface.className='kn-inline-rename';
    surface.innerHTML=input+`<button type="button" id="kn-rename-commit" aria-label="保存名称" title="保存名称">${shellIcon('check')}</button>`;
    tab.after(surface);tab.parentElement.toggleAttribute('data-renaming',true);
    const host=document.querySelector('.kn-documents') || knowledgePane(task.id)?.querySelector('.knowledge-note-surface');
    host?.insertAdjacentHTML('beforeend',message);
  }else{
    const returnFocus=`.knowledge-pane[data-task-id="${CSS.escape(task.id)}"] [data-wb-action="more"]`;
    shellKnowledgeDialog(documentTitle ? '重命名文档标题' : '重命名笔记',`<label class="knowledge-dialog-copy" for="kn-rename-title">${documentTitle ? '文档标题' : '笔记名称'}</label>${input}${message}${!documentTitle && task.knowledgeNote.filePath?'<p class="knowledge-dialog-copy">保存后会同步重命名本地文件，扩展名保持不变。</p>':''}`,'<button class="button" data-action="close-dialog">取消</button><button class="button primary" id="kn-rename-commit">保存名称</button>',520,returnFocus);
    surface=document.querySelector('#kn-rename-title').closest('[role="dialog"]');
  }
  const field=surface.querySelector('#kn-rename-title'),button=surface.querySelector('#kn-rename-commit');
  error=document.querySelector('#kn-rename-error');
  const noteId=task.knowledgeNote.noteId;let busy=false,composing=false,retry=false;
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
    if(title===name&&!retry){dismiss();return;}
    clearError();busy=true;button.disabled=true;field.readOnly=true;surface.setAttribute('aria-busy','true');if(!tab)button.textContent='正在保存…';
    const previous={...task.knowledgeNote},previousUpdatedAt=task.updatedAt,previousTitle=task.title;
    let outcome;
    try{
      // The per-note queue is the same one saves use: a pending save of the old
      // path can never run after the file has moved.
      if (documentTitle) outcome = await knowledgeRenameHeading(task, title);
      else outcome=await knowledgeSaveQueue.run(task.id,async()=>{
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
      retry = true;
      if(owns()){error.textContent=knowledgeRenameFailureText(outcome.failure);field.setAttribute('aria-invalid','true');field.focus();}
      return;
    }
    if(owns())dismiss();
    knowledgeCurrentEntry(task.id)?.refresh();render();
    if (documentTitle) return;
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
  const item=(operation,label,{disabled=false,value,checked}={})=>`<button type="button" role="${checked===undefined?'menuitem':'menuitemradio'}" ${checked===undefined?'':`aria-checked="${checked}"`} data-table-command="${operation}" ${value===undefined?'':`data-value="${escAttr(String(value))}"`} ${disabled?'disabled':''}><span>${label}</span></button>`;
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
  knowledgeObserveCollection();
  knowledgeBindDirectory();
  knowledgeBindToolbar();
  knowledgeBindResources();
  knowledgeBindSplit();
  knowledgeSyncFocus();
  if (!document.querySelector('.knowledge-pane')) return;
  const task=knowledgeActiveDocument();if(!task)return;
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
  if(event.detail>0&&knowledgeTabDragClickPending&&event.target.closest('.kn-directory')){
    knowledgeTabDragClickPending=false;event.preventDefault();event.stopImmediatePropagation();return;
  }
  const rowMenu = event.target.closest('[data-kn-row-menu]');
  if (rowMenu) {
    if (rowMenu.getAttribute('aria-expanded') === 'true') shellCloseOverlay();
    else knowledgeShowRowMenu(rowMenu.closest('[data-kn-row]').querySelector('[data-kn-document]'), rowMenu);
    return;
  }
  const undoMembership = event.target.closest('[data-kn-undo-membership]');
  if (undoMembership) {
    const note = knowledgeFindDocument(undoMembership.dataset.knUndoMembership);
    const entry = note && knowledgeMembershipUndo.get(note);
    if (entry?.owner !== activeTask()) { shellToast('请切回原任务后撤销'); return; }
    void knowledgeSetMembership(entry.owner.id, note.id, true, undoMembership, entry.index).then(result => {
      if (!result?.success) return;
      clearWorkspaceFeedback('knowledge-membership');
      if (entry.owner === activeTask()) render();
    });
    return;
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
    const changed = knowledgeActiveResource() || knowledgeActiveDocument()?.id !== note.id;
    if (changed) knowledgeAttach(note);
    if (pair) knowledgeRename(note, tab);
    else if (changed) document.querySelector(`[data-kn-document="${CSS.escape(note.id)}"]`)?.focus({ preventScroll: true });
    return;
  }
  knowledgeLastTabClick=null;
  const close=event.target.closest('[data-kn-detach]');if(close){knowledgeRequestClose(close.dataset.knDetach,close);return;}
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
      if(note&&!note.knowledgeNote?.isDeleted)knowledgeAttach(note, '', knowledgeCapturePosition());
    }
    return;
  }
  const link=event.target.closest('[data-kn-note], [data-kn-recent-note]');
  if(link){
    const note=knowledgeFindDocument(link.dataset.knNote||link.dataset.knRecentNote);
    if(note)knowledgeAttach(note, '', knowledgeCapturePosition());
    return;
  }
  const button=event.target.closest('[data-kn-action]');if(!button)return;
  const action=button.dataset.knAction;
  if(action==='membership'){
    void knowledgeChangeMembership(button);
    return;
  }
  if(action==='task-links'||action==='missing-resources'){
    const note=knowledgeFindDocument(button.dataset.noteId||button.closest('.knowledge-pane')?.dataset.taskId);
    if(note) {
      if(action==='task-links') {
        shellCloseOverlay({restoreFocus:false});
        knowledgeShowTaskLinks(note);
      } else knowledgeShowMissingResources(note);
    }
    return;
  }
  if(action==='new-note'){shellCloseOverlay({restoreFocus:false});void knowledgeCreate();return;}
  if(action==='open-file'){shellCloseOverlay();void knowledgeOpenFile();return;}
  if(action==='recent'){knowledgeShowRecent();return;}
  if (action === 'switcher') { knowledgeShowSwitcher(button); return; }
  if (action === 'focus-side') {
    const split = knowledgeSplitLayout();
    if (split && Workbench.focus) {
      knowledgeActivateSide(split.active === 'left' ? 'right' : 'left');
      knowledgePane()?.closest('.kn-split-pane')?.querySelector('.kn-doc-switcher')?.focus({ preventScroll: true });
    }
    return;
  }
  if (action === 'directory') { shellCloseOverlay({ restoreFocus: false }); knowledgeToggleDirectory(); return; }
  if (action === 'step') { knowledgeStep(Number(button.dataset.direction), button); return; }
  if (action === 'filter') {
    const directory = button.closest('.kn-directory'), owner = activeTask();
    if (!directory || !owner) return;
    const view = knowledgeDirectoryView(owner), filter = directory.querySelector('.kn-directory-filter');
    const field = filter.querySelector('input');
    view.filterOpen = filter.hidden;
    filter.hidden = !view.filterOpen;
    button.setAttribute('aria-expanded', String(view.filterOpen));
    if (view.filterOpen) field.focus();
    else if (field.value) { field.value = ''; field.dispatchEvent(new Event('input')); }
    retainedRegionMarkup.delete('workspace');
    return;
  }
  const closingPanel = (action === 'panels' || action === 'backlinks') && button.closest('.kn-side-panel');
  const task = closingPanel ? knowledgeFindDocument(closingPanel.closest('.knowledge-pane')?.dataset.taskId) : knowledgeActiveDocument();
  if (!task) return;
  if(button.closest('.kn-insert-menu'))shellCloseOverlay({restoreFocus:false});
  if(action==='insert-menu')knowledgeInsertMenu(button);
  if(action==='insert-format')shellApplyNoteFormat(button.dataset.knFormat);
  if(action==='panels'||action==='backlinks'){
    const owner = activeTask();
    const view = owner ? knowledgeDirectoryView(owner) : null;
    if(action==='panels'){
      const visible = knowledgePane(task.id)?.querySelector('.kn-outline')?.getClientRects().length;
      if(visible){knowledgePanels.delete(task.id);knowledgeOutlineClosed.add(task.id);}
      else{knowledgePanels.add(task.id);knowledgeOutlineClosed.delete(task.id);if(view)view.compactPanel='outline';}
    }else if(knowledgePane(task.id)?.querySelector('.kn-backlinks')?.getClientRects().length)knowledgeBacklinkPanels.delete(task.id);
    else{knowledgeBacklinkPanels.add(task.id);if(view)view.compactPanel='outline';}
    shellCloseOverlay();knowledgeRefreshPanels(task);if(closingPanel)knowledgePane(task.id)?.querySelector('[data-wb-action="more"]')?.focus({preventScroll:true});
  }
  if(action==='copy-path') {
    const paneId = button.closest('[data-kn-status-meta]')?.closest('.knowledge-pane')?.dataset.taskId;
    void knowledgeCopyPath(knowledgeFindDocument(paneId) || task);
  }
  if(action==='rename'||action==='rename-title')knowledgeRename(task,button,action==='rename-title');
  if(action==='find')knowledgeCurrentEntry()?.openSearch();
  if(action==='table-tools')knowledgeTableTools();
  if(action==='upload'){const input=document.createElement('input');input.type='file';input.accept='image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp';input.multiple=true;const editor=knowledgeCurrentEntry(),cell=editor?.activeTableCell;input.onchange=()=>void editor?.uploadFiles(input.files,cell);input.click();}
},true);
document.addEventListener('keydown',event=>{
  if (event.isComposing || event.keyCode === 229) return;
  const tab = event.target.closest('.kn-directory [data-kn-document]');
  if (tab) {
    const row = tab.closest('[data-kn-row]'), group = row.closest('[data-kn-owned]');
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
      event.preventDefault();
      knowledgeShowRowMenu(tab, tab);
      return;
    }
    if (event.key === 'F2') {
      event.preventDefault(); knowledgeLastTabClick = null;
      knowledgeRename(knowledgeFindDocument(tab.dataset.knDocument), tab);
      return;
    }
    if (group && event.altKey && event.shiftKey && ['ArrowUp','ArrowDown'].includes(event.key)) {
      event.preventDefault(); event.stopImmediatePropagation();
      const rows = [...group.querySelectorAll('[data-kn-row]:not([hidden])')];
      const up = event.key === 'ArrowUp', peer = rows[rows.indexOf(row) + (up ? -1 : 1)];
      if (peer) { group.insertBefore(row, up ? peer : peer.nextElementSibling); knowledgeSaveDirectoryOrder(group, activeTask()); tab.focus(); }
      return;
    }
    if (['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
      event.preventDefault();
      const buttons = [...tab.closest('.kn-directory').querySelectorAll('[data-kn-row]:not([hidden]) [data-kn-document]')];
      const index = buttons.indexOf(tab), direction = event.key === 'ArrowDown' ? 1 : -1;
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + direction + buttons.length) % buttons.length]?.focus();
      return;
    }
  }
  const resource = event.target.closest('.kn-resource-tabs [role="tab"]');
  if (resource && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {
    event.preventDefault();
    const tabs = [...resource.closest('[role=tablist]').querySelectorAll('[role=tab]')];
    const index = tabs.indexOf(resource);
    const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    knowledgeSelectResource(next.dataset.knResource);
    document.querySelector('.kn-resource-tabs [aria-selected="true"]')?.focus();
    return;
  }
  if(event.isComposing||event.keyCode===229||event.altKey||!(event.ctrlKey||event.metaKey)||state.taskPane!=='notes'||shellOverlayIsOpen())return;
  if (!document.querySelector('.kn-collection')) return;
  if (event.shiftKey && event.code === 'Backslash') {
    event.preventDefault(); event.stopImmediatePropagation(); knowledgeToggleDirectory(false); return;
  }
  if (!event.shiftKey && (event.key === '[' || event.key === ']')) {
    event.preventDefault(); event.stopImmediatePropagation(); knowledgeStep(event.key === '[' ? -1 : 1); return;
  }
  const key=event.key.toLowerCase();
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
    const workbench = resourceWorkbenchVisible();
    if ((!workbench && state.taskPane !== 'notes') || state.knowledgeDraftPrompt || shellOverlayIsOpen() || (!workbench && knowledgeActiveResource())) return;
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
    if (["ENOENT", "ENOTDIR"].includes(current?.errorCode)) {
      await handleKnowledgeFileChange({ type: "file-missing", filePath, noteId }, options);
    } else if(current?.success && current.lastSavedHash!==lastSavedHash) {
      await handleKnowledgeFileChange({...current,type:'external-changed',noteId},options);
    }
  } catch { /* The watcher reports unavailable files. */ }
}
