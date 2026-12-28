/* Workbench presentation only. All editing, search, file and save operations
   delegate to the existing knowledge editor and its persistence pipeline. */
const Workbench = {details:new Set(),focus:false,context:null,parents:new Map()};

function renderWorkbenchContext(task) {
  const deadline=shellDeadlineProperty(task),tags=normalizeTaskTags(task.tags),open=Workbench.details.has(task.id);
  return `<div class="task-properties wb-task-context"><button class="badge ${isTaskScheduledForToday(task)?'green':''}" type="button" data-action="toggle-task-tag" data-tag="today" data-task-id="${escAttr(task.id)}" aria-pressed="${tags.today}">${esc(shellTodayReason(task))}</button><span>${shellTaskDone(task)?'已完成':'处理中'}</span>${task.deadlineAt?`<button class="property ${deadline.classes}" type="button" data-action="toggle-deadline-picker" data-task-id="${escAttr(task.id)}" title="${escAttr(deadline.title)}">${shellIcon('calendar')}${esc(deadline.text)}</button>`:''}<button class="property" type="button" data-wb-action="details" aria-expanded="${open}" aria-controls="wb-task-details">任务详情${shellIcon('down')}</button></div>`;
}
function renderWorkbenchDetails(task) {
  return Workbench.details.has(task.id)?`<section class="wb-task-details" id="wb-task-details" aria-label="任务详情">${renderShellTaskProperties(task)}${renderShellBrief(task)}</section>`:'';
}
function workbenchClearChildren(depth=1) {
  document.querySelectorAll('.wb-submenu').forEach(menu=>{const level=Number(menu.dataset.wbDepth);if(level>=depth){const parent=Workbench.parents.get(level);parent?.classList.remove('submenu-open');parent?.setAttribute('aria-expanded','false');Workbench.parents.delete(level);menu.remove();}});
}
function workbenchClose(focus=true) {
  workbenchClearChildren();shellCloseOverlay({restoreFocus:false});
  const context=Workbench.context;Workbench.context=null;
  document.querySelector('[data-wb-action="more"]')?.setAttribute('aria-expanded','false');
  if(focus&&context?.entry===knowledgeCurrentEntry()&&!context.entry.destroyed){if(context.entry.mode==='preview')context.entry.readHost.focus({preventScroll:true});else context.entry.focusEditingSurface();}
}
function workbenchSnapshot() {
  const entry=knowledgeCurrentEntry(),task=shellActiveTask();if(!entry?.view||!task)return null;
  const reading=entry.mode==='preview'?window.getSelection():null;
  return {taskId:task.id,entry,doc:entry.view.state.doc,selection:entry.getSelection(),cell:entry.activeTableCell,
    text:entry.selectedText(),reading:reading&&entry.readHost.contains(reading.anchorNode)&&entry.readHost.contains(reading.focusNode)?reading.toString():''};
}
function workbenchRestore(context=Workbench.context) {
  if(!context||context.taskId!==state.activeTaskId||context.entry!==knowledgeCurrentEntry()||context.entry.destroyed||context.doc!==context.entry.view.state.doc||context.cell!==context.entry.activeTableCell){workbenchClose(false);shellToast('笔记内容已变化，请重新打开菜单。');return null;}
  if(context.cell)context.entry.focusEditingSurface();
  else if(context.entry.mode!=='preview')context.entry.restoreSelection(context.selection);
  return context.entry;
}
function workbenchRow(label,attributes='') {
  return `<button type="button" role="menuitem" ${attributes}><span>${esc(label)}</span></button>`;
}
function workbenchBranch(label,group) {
  return `<button type="button" role="menuitem" data-wb-sub="${group}" aria-haspopup="menu" aria-expanded="false"><span>${esc(label)}</span>${shellIcon('chevron')}</button>`;
}
const WB_DIVIDER='<div class="menu-divider" role="separator"></div>';
function workbenchFormatRow(label,format,value) {
  return workbenchRow(label,`data-wb-format="${format}" ${value===undefined?'':`data-wb-value="${value}"`}`);
}
function workbenchGroup(group) {
  const row=workbenchRow,fmt=workbenchFormatRow;
  if(Workbench.context?.cell){
    if(group==='paragraph')return fmt('无序列表','bullet')+fmt('有序列表','ordered')+fmt('取消列表格式','heading',0)+WB_DIVIDER+fmt('增加列表缩进','indent')+fmt('减少列表缩进','outdent');
    if(group==='insert')return row('内部链接…','data-wb-action="wiki"')+row('外部链接…','data-wb-action="link"')+row('图片…','data-kn-action="upload"')+WB_DIVIDER+fmt('代码块','code');
  }
  if(group==='text')return fmt('加粗','bold')+fmt('倾斜','italic')+fmt('删除线','strike')+fmt('高亮','highlight')+WB_DIVIDER+fmt('行内代码','inline')+row('清除格式','data-wb-action="clear-format"');
  if(group==='paragraph')return fmt('正文','heading',0)+workbenchBranch('标题','headings')+WB_DIVIDER+fmt('无序列表','bullet')+fmt('有序列表','ordered')+fmt('任务列表','task')+WB_DIVIDER+fmt('引用','quote');
  if(group==='headings')return [1,2,3,4,5,6].map(n=>fmt(`标题 ${n}`,'heading',n)).join('');
  if(group==='insert')return row('内部链接…','data-wb-action="wiki"')+row('外部链接…','data-wb-action="link"')+row('图片…','data-kn-action="upload"')+row('表格','data-wb-format="table"')+row('编辑表格行列…','data-kn-action="table-tools"')+WB_DIVIDER+fmt('代码块','code')+row('数学公式','data-wb-action="math"')+row('Mermaid 图表','data-wb-action="diagram"')+fmt('分隔线','rule');
  return '';
}
function workbenchSubmenu(trigger,focus=false) {
  const depth=Number(trigger.closest('[data-wb-depth]').dataset.wbDepth)+1;
  if(trigger.classList.contains('submenu-open')){if(focus)document.querySelector(`.wb-submenu[data-wb-depth="${depth}"] button`)?.focus();return;}
  workbenchClearChildren(depth);
  const menu=document.createElement('div');menu.className='surface-popover wb-menu wb-submenu';menu.dataset.wbDepth=depth;menu.setAttribute('role','menu');menu.setAttribute('aria-label',trigger.textContent.trim());
  menu.innerHTML=`<div class="wb-menu-list">${workbenchGroup(trigger.dataset.wbSub)}</div>`;shellOverlay().append(menu);
  Workbench.parents.set(depth,trigger);trigger.classList.add('submenu-open');trigger.setAttribute('aria-expanded','true');
  const rect=trigger.getBoundingClientRect(),left=rect.right+menu.offsetWidth+8>innerWidth?rect.left-menu.offsetWidth+3:rect.right-3;
  menu.style.left=`${Math.max(8,left)}px`;menu.style.top=`${Math.max(8,Math.min(rect.top-5,innerHeight-menu.offsetHeight-8))}px`;
  if(focus)menu.querySelector('button')?.focus({preventScroll:true});
}
function workbenchFormatMenu(trigger,point) {
  const snapshot=workbenchSnapshot();if(!snapshot)return;
  const selected=snapshot.reading||snapshot.text;
  const edit=snapshot.entry.mode!=='preview';
  const short=selected.length>14?selected.slice(0,14)+'…':selected;
  const row=workbenchRow;
  const selectionActions=edit&&selected ? [
    ...[['加粗','bold'],['倾斜','italic'],['删除线','strike']].map(([label,action])=>workbenchFormatRow(label,action)),
    ...(snapshot.entry.canLinkSelection()?[workbenchFormatRow('行内代码','inline'),snapshot.entry.selectedLink()?workbenchFormatRow('移除链接','unlink'):row('添加链接…','data-wb-action="link"')]:[]),
    WB_DIVIDER,
  ].join('') : '';
  const content=selectionActions+(edit?workbenchFormatRow('撤销','undo')+workbenchFormatRow('重做','redo')+WB_DIVIDER:'')+(selected?row(`查找“${short}”`,'data-wb-action="find-selection"'):'')+
    (edit?workbenchBranch('文本格式','text')+workbenchBranch('段落设置','paragraph')+workbenchBranch('插入','insert'):row('进入编辑模式','data-wb-mode="edit"'))+WB_DIVIDER+
    (edit?row('剪切','data-wb-action="cut"'):'')+row('复制','data-wb-action="copy"')+
    (edit?row('粘贴','data-wb-action="paste"')+row('以纯文本形式粘贴','data-wb-action="paste-text"'):'')+row('全选','data-wb-action="select-all"');
  const menu=shellMountSurface(`<div class="surface-popover wb-menu wb-context-menu" role="menu" aria-label="正文右键菜单" data-wb-depth="0"><div class="wb-menu-list">${content}</div></div>`,trigger,224);
  Workbench.context=snapshot;
  if(snapshot.cell){menu.setAttribute('aria-label','单元格格式菜单');menu.dataset.returnFocus='.kn-cell-editing .kn-table-cell-editor';}
  if(point){menu.style.left=`${Math.max(8,Math.min(point.x,innerWidth-menu.offsetWidth-8))}px`;menu.style.top=`${Math.max(8,Math.min(point.y,innerHeight-menu.offsetHeight-8))}px`;}
  menu.tabIndex=-1;menu.focus({preventScroll:true});
}
function workbenchDocumentFormat() {
  const context=workbenchSnapshot();if(!context)return;
  const pane=context.entry.root.closest('.knowledge-pane');
  const trigger=pane?.querySelector('[data-wb-action="more"]');if(!trigger)return;
  const rules=[['spacing','补齐中英文间距'],['spaces','合并正文中的连续空格'],['headings','按层级整理标题序号']];
  const choices=rules.map(([name,label])=>`<label><input type="checkbox" name="${name}"> ${label}</label>`).join('');
  const panel=shellMountSurface(`<form class="surface-popover wb-document-rules" aria-label="格式化文档" data-light-dismiss>
    ${choices}<footer><button class="button" type="submit" id="wb-apply-format" disabled>应用</button></footer>
  </form>`,trigger,232);
  if(!panel)return;
  panel.dataset.returnFocus=`.knowledge-pane[data-task-id="${CSS.escape(pane.dataset.taskId)}"] [data-wb-action="more"]`;
  panel.style.left=`${trigger.getBoundingClientRect().right-panel.offsetWidth}px`;
  shellClampFloatingSurface(panel);
  panel.querySelector('input').focus({preventScroll:true});
  const apply=panel.querySelector('#wb-apply-format');
  const chosen=()=>Object.fromEntries([...panel.querySelectorAll('input')].map(input=>[input.name,input.checked]));
  panel.addEventListener('change',()=>{apply.disabled=!Object.values(chosen()).some(Boolean);});
  panel.addEventListener('focusout',event=>{
    if(event.relatedTarget&&!panel.contains(event.relatedTarget)&&event.relatedTarget!==trigger){
      shellCloseOverlay({restoreFocus:false});
    }
  });
  panel.addEventListener('submit',event=>{
    event.preventDefault();
    if(apply.disabled)return;
    const entry=workbenchRestore(context);if(!entry)return;
    const result=entry.formatDocument(chosen());
    if(!result){shellToast('笔记正在解析或输入，请稍后再试。');return;}
    shellCloseOverlay({restoreFocus:false});
    if(entry.mode==='preview')entry.readHost.focus({preventScroll:true});else entry.view.focus();
    const skipped=result.skippedHeadings?`，保留 ${result.skippedHeadings} 个有同名锚点的标题`:'';
    shellToast((result.changes.length?'已格式化，可撤销':'无需调整')+skipped+'。');
  });
}
function workbenchSetFocus(value=!Workbench.focus) {
  Workbench.focus=value;document.body.classList.toggle('wb-focus',value);
  if(typeof knowledgeSyncFocus==='function')knowledgeSyncFocus();
  else for(const button of document.querySelectorAll('[data-wb-action="focus"]')){button.setAttribute('aria-pressed',String(value));button.setAttribute('aria-label',`${value?'退出':'进入'}专注模式`);button.innerHTML=shellIcon(value?'restoreRecord':'expandRecord');}
}
function workbenchLinkDialog(internal=false) {
  const context=Workbench.context||workbenchSnapshot();workbenchClose(false);Workbench.context=context;
  shellKnowledgeDialog(internal?'插入内部链接':'插入链接',`<label class="wb-link-label">${internal?'笔记名称或稳定链接目标':'链接地址'}<input id="wb-link" autocomplete="off" placeholder="${internal?'笔记名称':'https://'}"></label><p class="error" id="wb-link-error" role="alert"></p>`,'<button class="button" data-action="close-dialog">取消</button><button class="button primary" id="wb-link-insert">插入</button>',360);
  const input=document.querySelector('#wb-link');
  if(context?.cell)input.closest('.dialog-backdrop').dataset.returnFocus='.kn-cell-editing .kn-table-cell-editor';
  input.focus();
  const insert=()=>{const value=input.value.trim();if(!value||(!internal&&!LoopKnowledgeEditor.safeURL(value))){document.querySelector('#wb-link-error').textContent='请输入有效的链接目标';return;}
    const entry=workbenchRestore(context);if(!entry)return;workbenchClose(false);if(internal)entry.insertText(`[[${value.replace(/[\[\]\r\n]/g,'')}]]`);else entry.format('link',value);
  };
  document.querySelector('#wb-link-insert').onclick=insert;input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();insert();}};
}
function workbenchClearFormat(entry) {
  // Mixed spans inside one selection: strip every inline marker pair, not only a
  // wrapper around the whole range.
  if(typeof entry.clearInlineFormat==='function'&&entry.clearInlineFormat())return;
  if(entry.activeTableCell)return;
  const range=entry.view.state.selection.main,doc=entry.view.state.doc;
  for(const [action,token] of [['bold','**'],['italic','*'],['strike','~~'],['highlight','=='],['inline','`']])if(range.from>=token.length&&doc.sliceString(range.from-token.length,range.from)===token&&doc.sliceString(range.to,range.to+token.length)===token){entry.format(action);return;}
}
document.addEventListener('pointerover',event=>{
  if(!document.querySelector('.wb-context-menu'))return;const button=event.target.closest('[role=menuitem]'),menu=button?.closest('[data-wb-depth]');if(!menu)return;
  if(button.dataset.wbSub)workbenchSubmenu(button);else workbenchClearChildren(Number(menu.dataset.wbDepth)+1);
});
document.addEventListener('contextmenu',event=>{
  const host=event.target.closest('.knowledge-pane .kn-editor-host');
  const cellInput=event.target.closest('.kn-table-cell-editor');
  if(!host||(!cellInput&&event.target.closest('.kn-vditor,input,textarea,select,img,[data-note-target]'))||event.isComposing)return;
  // The document capture listener runs before the editor's table menu handler.
  if(event.target.closest('.kn-tiptap-content :is(td,th)'))return;
  const pane=host.closest('[data-kn-side]');if(pane)knowledgeActivateSide(pane.dataset.knSide);
  const entry=knowledgeCurrentEntry();if(!entry||entry.root!==host||entry.view.composing)return;
  const widget=event.target.closest('.kn-table-widget');
  if(entry.mode==='edit'&&widget?.tableControls?.rangeContextMenu(event.target,{x:event.clientX,y:event.clientY})){
    event.preventDefault();event.stopPropagation();return;
  }
  if(cellInput){
    if(entry.activeTableCell?.composing||event.target.closest('img,[data-note-target]'))return;
    event.preventDefault();event.stopPropagation();workbenchFormatMenu(cellInput,{x:event.clientX,y:event.clientY});return;
  }
  const link=event.target.closest('a,.kn-external-link');
  if(link){
    const selected=entry.view.state.selection.main.empty?null:entry.selectedLink();
    if(entry.mode==='preview'||!selected||Number(link.dataset.knLinkFrom)!==selected.from)return;
  }
  const cell=event.target.closest('td,th');
  if(widget&&cell&&entry.mode!=='preview'){
    const position=entry.tableCellPosition(widget,cell);if(!position)return;
    event.preventDefault();event.stopPropagation();
    const {row,col:column}=position,range=entry.tableCellRange(widget,row,column);
    if(!range||!entry.settleTableCell())return;
    entry.tableColumn=column;entry.tableLocation={widget,row,column};
    entry.view.dispatch({selection:{anchor:range.from},scrollIntoView:false});
    knowledgeTableMenu({widget,row,column,scope:event.shiftKey?'row':'table',trigger:cell,point:{x:event.clientX,y:event.clientY}});return;
  }
  event.preventDefault();event.stopPropagation();
  if(entry.mode!=='preview'){
    const pos=entry.view.posAtCoords({x:event.clientX,y:event.clientY}),range=entry.view.state.selection.main;
    if(pos!==null&&range.empty)entry.view.dispatch({selection:{anchor:pos},scrollIntoView:false});
  }
  workbenchFormatMenu(host,{x:event.clientX,y:event.clientY});
},true);
document.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  const action=button.dataset.wbAction,sub=button.dataset.wbSub,format=button.dataset.wbFormat,mode=button.dataset.wbMode;
  if(!action&&!sub&&!format&&!mode){
    if(button.dataset.knAction==='membership')return;
    if(button.closest('.wb-more-menu,.wb-menu')&&(button.dataset.knAction||button.dataset.action||button.dataset.recovery26)){
      if(button.dataset.knAction==='upload'||button.dataset.knAction==='table-tools')if(!workbenchRestore())return;
      workbenchClose(false);
    }
    return;
  }
  event.preventDefault();event.stopImmediatePropagation();
  if(sub){workbenchSubmenu(button,true);return;}
  if(format){const entry=workbenchRestore();if(!entry)return;workbenchClose(false);entry.format(format,button.dataset.wbValue);return;}
  if(mode){workbenchClose(false);knowledgeSetMode(mode);return;}
  if(action==='details'){const task=shellActiveTask();if(Workbench.details.has(task.id))Workbench.details.delete(task.id);else Workbench.details.add(task.id);render();return;}
  if (action === 'focus' || action === 'focus-exit') {
    workbenchSetFocus(action === 'focus-exit' ? false : undefined);
    if (Workbench.focus && document.activeElement === button) document.querySelector('.kn-focus-exit')?.focus({ preventScroll: true });
    if (action === 'focus-exit') document.querySelector('.kn-split-pane[data-active="true"] .kn-focus-button, .kn-documents > .knowledge-pane .kn-focus-button')?.focus({ preventScroll: true });
    return;
  }
  if(action==='more'){
    const panel=shellOverlay()?.querySelector('.wb-document-rules');
    if(panel&&button.matches(panel.dataset.returnFocus))shellCloseOverlay();
    else shellKnowledgeFileMenu(button);
    return;
  }
  if(action==='format-document'){workbenchDocumentFormat();return;}
  if(action==='mode'){
    shellMountSurface(`<div class="surface-popover wb-mode-menu" role="menu" aria-label="笔记视图">${[['edit','实时预览（编辑）'],['source','Markdown 源码'],['preview','阅读']].map(([value,label])=>`<button class="button" type="button" role="menuitemradio" data-wb-mode="${value}" aria-checked="${shellKnowledgeMode()===value}">${label}</button>`).join('')}</div>`,button,192);return;
  }
  if(action==='format'){
    const entry=knowledgeCurrentEntry();if(!entry)return;
    shellCloseOverlay({restoreFocus:false});
    if(entry.rich&&entry.mode==='edit')knowledgeSetMode('source');
    workbenchFormatMenu(entry.root);return;
  }
  if(action==='properties'){shellCloseOverlay({restoreFocus:false});knowledgeSetMode('source');requestAnimationFrame(()=>knowledgeCurrentEntry()?.locate(0));return;}
  if(action==='link'||action==='wiki'){workbenchLinkDialog(action==='wiki');return;}
  const context=Workbench.context,entry=workbenchRestore();if(!entry)return;
  if(action==='find-selection'){workbenchClose(false);entry.openSearch(context.reading||context.text);return;}
  if(action==='select-all'){workbenchClose(false);if(entry.mode==='preview'){const range=document.createRange();range.selectNodeContents(entry.readHost);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);}else entry.selectEditingSurface();return;}
  if(action==='clear-format'){workbenchClose(false);workbenchClearFormat(entry);entry.focusEditingSurface();return;}
  if(action==='math'||action==='diagram'){workbenchClose(false);entry.insertText(action==='math'?'\n\n$$\nx^2 + y^2 = z^2\n$$\n\n':'\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n');return;}
  const text=context.reading||context.text;
  if(action==='copy'||action==='cut'){
    navigator.clipboard.writeText(text).then(()=>{if(action==='cut'){const current=workbenchRestore(context);if(current)current.insertText('');}workbenchClose();}).catch(()=>{workbenchClose();shellToast('未能访问剪贴板，请使用系统复制或剪切');});return;
  }
  if(action==='paste'||action==='paste-text'){
    // Reuse the production image staging/upload transaction. Plain text paste
    // deliberately skips images, without depending on deprecated execCommand.
    (async()=>{
      const image=action==='paste'?await window.personalTaskTrack?.clipboard?.readImageDataUrl?.():'';
      if(image){const [header,payload]=image.split(','),type=/^data:([^;]+)/.exec(header)?.[1]||'image/png',bytes=Uint8Array.from(atob(payload),char=>char.charCodeAt(0));const current=workbenchRestore(context);if(current){workbenchClose(false);void current.upload(new File([bytes],'粘贴图片.png',{type}));}return;}
      const value=await navigator.clipboard.readText(),current=workbenchRestore(context);if(current){workbenchClose(false);current.insertText(value);}
    })().catch(()=>{workbenchClose();shellToast('未能读取剪贴板，请使用系统粘贴');});
  }
},true);
window.addEventListener('keydown',event=>{
  if(event.isComposing||event.keyCode===229)return;
  const root=Workbench.context?document.querySelector('.wb-context-menu'):null;
  if(root){
    const active=document.activeElement,panel=active.closest('.wb-submenu')||root;
    if(event.key==='ArrowRight'&&active.dataset.wbSub){event.preventDefault();event.stopImmediatePropagation();workbenchSubmenu(active,true);return;}
    if(['Escape','ArrowLeft'].includes(event.key)){
      event.preventDefault();event.stopImmediatePropagation();
      if(panel!==root){const depth=Number(panel.dataset.wbDepth),parent=Workbench.parents.get(depth);workbenchClearChildren(depth);parent?.focus();}else workbenchClose();return;
    }
    if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
      event.preventDefault();event.stopImmediatePropagation();const items=[...panel.querySelectorAll('button:not(:disabled)')],i=items.indexOf(active);
      items[event.key==='Home'?0:event.key==='End'?items.length-1:i<0?(event.key==='ArrowDown'?0:items.length-1):(i+(event.key==='ArrowDown'?1:items.length-1))%items.length]?.focus();return;
    }
  }
  if((event.shiftKey&&event.key==='F10'||event.key==='ContextMenu')&&event.target.closest('.knowledge-pane .kn-editor-host')&&!event.target.closest('.kn-vditor')){
    event.preventDefault();event.stopImmediatePropagation();
    const entry=knowledgeCurrentEntry(),cell=entry?.activeTableCell;
    if(!entry||cell?.composing)return;
    if(entry.mode==='edit'&&entry.currentTable?.()&&entry.tiptap.state.selection.empty){
      const caret=entry.tiptap.view.coordsAtPos(entry.tiptap.state.selection.head);
      entry.openCellMenu({x:caret.left,y:caret.bottom});return;
    }
    if(entry.mode==='edit'&&event.target.closest('.kn-table-widget')?.tableControls?.rangeContextMenu(event.target))return;
    const field=cell&&entry.tableField(cell),coords=field?.getBoundingClientRect()||entry.view.coordsAtPos(entry.view.state.selection.main.head);
    workbenchFormatMenu(field||entry.root,coords?{x:coords.left,y:coords.bottom}:null);return;
  }
  if(event.key==='Escape'&&Workbench.focus&&!shellOverlayIsOpen()&&!event.target.closest('.kn-inline-rename')&&!knowledgeCurrentEntry()?.find?.active){event.preventDefault();workbenchSetFocus(false);}
},true);
window.addEventListener('resize',()=>{if(Workbench.context&&document.querySelector('.wb-context-menu'))workbenchClose(false);});
