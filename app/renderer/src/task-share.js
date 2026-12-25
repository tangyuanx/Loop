const taskShareBridge = window.personalTaskTrack?.taskShare;
let defaultExampleImportBusy = false;
const taskShareScopes = { node: '当前节点与子树', full: '完整任务', flow: '仅处理流', brief: '任务简报', notes: '知识笔记' };
const taskShareImages = new Map();
const taskShareImagePending = new Set();

function taskShareAssetOwner(href, requested) {
  if (requested) return requested;
  const id = href.split('#')[0].slice('loop-asset:'.length);
  return [...state.tasks, ...state.knowledgeDocuments, ...state.recentlyDeleted.map(entry=>entry.record).filter(Boolean)]
    .flatMap(task=>task.sharedAssets||[]).find(asset=>asset.id===id)?.owners?.[0] || '';
}

function taskShareImage(owner, href) {
  owner = taskShareAssetOwner(href, owner);
  if (!owner || !taskShareBridge?.asset) return '';
  const key = `${owner}\0${href}`;
  if (taskShareImages.has(key)) return taskShareImages.get(key);
  if (!taskShareImagePending.has(key)) {
    taskShareImagePending.add(key);
    void taskShareBridge.asset({ href, ownerId: owner }).then(result => {
      if (!result?.dataUrl) return;
      if (taskShareImages.size >= 12) taskShareImages.delete(taskShareImages.keys().next().value);
      taskShareImages.set(key, result.dataUrl);
      const entry = typeof knowledgeCurrentEntry === 'function' ? knowledgeCurrentEntry(owner) : null;
      entry?.refresh?.();
      for (const image of document.querySelectorAll('img[data-task-share-src]')) {
        if (image.dataset.taskShareSrc === href) image.src = result.dataUrl;
      }
    }).catch(() => {}).finally(() => taskShareImagePending.delete(key));
  }
  return '';
}

async function openTaskShareAsset(href, owner) {
  try {
    const result = await taskShareBridge.asset({ href, ownerId: taskShareAssetOwner(href, owner), open: true });
    if (!result?.success) throw new Error(result?.message || '附件不可用。');
  } catch (error) { showWorkspaceError(taskShareFailure(error)); }
}

document.addEventListener('click', event => {
  const asset = event.target.closest?.('[data-task-share-asset]');
  if (!asset) return;
  event.preventDefault();
  void openTaskShareAsset(asset.dataset.taskShareAsset, asset.closest('[data-node-id]')?.dataset.nodeId);
});

function taskShareSnapshot(taskId, noteId) {
  captureMountedMilkdownDrafts();
  const task = state.tasks.find(item => item.id === taskId);
  if (!task) return null;
  const cloneNodes = items => items.map(node => ({ ...node,
    note: nodeNoteDrafts.get(noteDraftKey(taskId, node.id))?.markdown ?? node.note,
    children: cloneNodes(node.children || []) }));
  const brief = Object.fromEntries(['description', 'hypothesis', 'conclusion'].map(field => [field,
    state.shellDrafts?.[`${taskId}:${field}`] ?? task[field]]));
  const tabIds = state.knowledgeWorkspace.tabsByTask?.[taskId] || [];
  const ownerTitles = new Map();
  for (const owner of state.tasks) {
    if (owner.id === taskId) continue;
    for (const id of knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments)) {
      if (!ownerTitles.has(id)) ownerTitles.set(id, []);
      ownerTitles.get(id).push(owner.title || '未命名任务');
    }
  }
  return {
    task: { ...task, ...brief, nodes: cloneNodes(task.nodes), notes: knowledgeText(task) },
    documents: knowledgeAllDocuments().filter(item => item.id !== taskId).map(item => ({
      id: item.id, creatorTaskId: item.creatorTaskId, title: item.title,
      knowledgeNote: { ...item.knowledgeNote }, notes: knowledgeText(item),
      ownerTitles: ownerTitles.get(item.id) || [] })),
    tabIds: [...new Set([...tabIds, ...(noteId ? [noteId] : [])])],
    nodeStates: state.nodeStates.map(item => ({ ...item })),
    noteId,
  };
}

function taskShareSize(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

function taskShareFailure(error) {
  return String(error?.message || '操作未完成，请重试。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function taskShareCloseObserver(dialog, cleanup) {
  const observer = new MutationObserver(() => {
    if (dialog.isConnected) return;
    observer.disconnect();
    cleanup();
  });
  observer.observe(shellOverlay(), { childList: true });
}

function taskShareOptions(values, selected) {
  return Object.entries(values).map(([id, label]) => `<option value="${escAttr(id)}" ${id === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');
}

function taskShareNodeList(nodes) {
  return nodes.length ? `<ul>${nodes.map(node => `<li>${esc(node.title || '未命名节点')}${taskShareNodeList(node.children)}</li>`).join('')}</ul>` : '';
}

function openTaskShare(taskId, { nodeId = '', noteId = '', trigger, resume, returnTrigger } = {}) {
  let snapshot = taskShareSnapshot(taskId, noteId);
  if (!snapshot || !taskShareBridge) return;
  const returnFocus = shellFocusReference(returnTrigger)?.selector || (nodeId ? `.node-title[data-node-id="${CSS.escape(nodeId)}"]` : noteId
    ? `.knowledge-pane[data-task-id="${CSS.escape(noteId)}"] [data-wb-action="more"]` : `.task-menu-action[data-task-id="${CSS.escape(taskId)}"]`);
  let selection;
  let preview = null;
  let busy = '';
  let revision = 0;
  let redactPaths = resume?.redactPaths ?? false;
  let prepareTimer;
  let displayed = null;
  let referenceQuery = '';
  let statusMarkers = resume?.statusMarkers !== false;
  let format = resume?.format ?? 'md';
  let visiblePreset = resume?.visiblePreset;
  let previewMode = 'rendered';
  const available = () => LoopTaskShare.candidates(snapshot.task, snapshot.documents, snapshot.tabIds);
  const startPreset = preset => {
    visiblePreset = preset;
    selection = { preset, nodeId: preset === 'node' ? nodeId : '', childDepth: 'all', downstreamDepth: '0', records: preset === 'full',
      brief: preset === 'full' || preset === 'brief', flow: ['full', 'flow', 'node'].includes(preset),
      noteIds: preset === 'full' ? available().filter(note => note.defaultSelected).map(note => note.id)
        : preset === 'notes' ? (noteId ? [noteId] : available().filter(note => note.defaultSelected).map(note => note.id)) : [], deadline: preset === 'full', priority: preset === 'full' };
  };
  if (resume) selection = resume.selection;
  else startPreset(nodeId ? 'node' : noteId ? 'notes' : 'full');
  const scopes = { ...taskShareScopes };
  if (!nodeId) delete scopes.node;
  const formats = {
    md: { label: 'Markdown (.md)', hint: '通用纯文本，适合粘贴到文档或协作工具', action: '导出 .md' },
    pack: { label: 'Loop 任务包 (.looptask)', hint: '保留层级、结论、笔记与附件，可在 Loop 中导入', action: '导出 .looptask' },
    pdf: { label: 'PDF / 静态图片', hint: '适合直接阅读、打印或归档', action: '导出 PDF' },
    png: { action: '导出图片' },
  };
  const depthOptions = { all: '全部', 0: '不包含', 1: '1 层', 2: '2 层', 3: '3 层' };
  const sourceTitle = nodeId ? LoopNodeShare.indexNodes(snapshot.task.nodes).get(nodeId)?.title
    : noteId ? available().find(note => note.id === noteId)?.title : snapshot.task.title;
  const disclosure = (label, meta = '') => `<summary class="task-share-disclosure" tabindex="0"><span>${label}</span>${meta}${shellIcon('down')}</summary>`;
  shellKnowledgeDialog(`分享「${sourceTitle || "未命名"}」`, `
    <div class="task-share-dialog-body task-share-send sh-body" data-task-share-dialog>
      <aside class="sh-side" id="task-share-config" aria-label="分享配置">
        <section class="sh-section">
          <h3>分享范围</h3>
          <div class="sh-presets" id="task-share-scope" role="group" aria-label="分享范围">
            ${Object.entries(scopes).map(([key, label]) => `<button type="button" data-share-scope="${key}" aria-pressed="false">${esc(label)}</button>`).join('')}
          </div>
        </section>
        <div class="task-share-quick sh-section" id="task-share-flow-options">
          <h3>处理流选项</h3>
          <label><input type="checkbox" id="task-share-conclusions" checked> 包含节点结论</label>
          <label><input type="checkbox" id="task-share-status-markers" ${statusMarkers ? "checked" : ""}> 包含状态标记（[x] / [~]）</label>
          ${nodeId ? `<div id="task-share-depth" class="task-share-fields"><label>子节点深度<select data-share-field="childDepth">${taskShareOptions(depthOptions, selection.childDepth)}</select></label><label>下游关联层数<select data-share-field="downstreamDepth">${taskShareOptions(depthOptions, selection.downstreamDepth)}</select></label></div>` : ''}
        </div>
        <section class="sh-section" id="task-share-note-section" hidden>
          <h3 id="task-share-note-count"></h3>
          <div class="task-share-notes" id="task-share-note-list"></div>
        </section>
        <section class="sh-section">
          <h3>导出格式</h3>
          <div class="sh-formats" id="task-share-format" role="group" aria-label="导出格式">
            ${['md', 'pack', 'pdf'].map(key => `<button type="button" data-share-format="${key}" aria-pressed="false"><strong>${formats[key].label}</strong><small>${formats[key].hint}</small></button>`).join('')}
          </div>
          <div class="segmented sh-image-types" id="task-share-image-types" role="group" aria-label="静态文件类型" hidden>
            <button type="button" data-share-format="pdf" aria-pressed="false">PDF</button>
            <button type="button" data-share-format="png" aria-pressed="false">PNG</button>
          </div>
        </section>
        <details id="task-share-adjust" ${resume ? 'open' : ''}>
          ${disclosure('更多分享选项')}
          <div class="task-share-settings">
            <label class="node-share-check"><input type="checkbox" id="task-share-include-notes" ${selection.noteIds.length ? "checked" : ""}> 包含知识笔记</label>
            <div id="task-share-options"></div>
            <div class="task-share-tools">
              <button class="text-button" id="task-share-refresh" type="button">刷新内容</button>
              ${nodeId ? '<button class="text-button" id="task-share-relations" type="button">维护后续关联</button>' : ''}
            </div>
          </div>
        </details>
      </aside>
      <section class="sh-preview" aria-label="实时预览">
        <header class="sh-preview-bar">
          <div class="segmented" id="task-share-preview-mode" role="group" aria-label="预览方式">
            <button type="button" data-share-preview="rendered" aria-pressed="true">渲染预览</button>
            <button type="button" data-share-preview="source" aria-pressed="false">Markdown 源码</button>
          </div>
          <span id="task-share-size" class="task-share-meta" aria-live="polite"></span>
        </header>
        <div class="sh-preview-scroll task-share-preview">
          <p id="task-share-summary" role="status" aria-live="polite"></p>
          <div id="task-share-rendered" class="sh-rendered markdown-preview"></div>
          <pre id="task-share-preview" hidden></pre>
          <div id="task-share-preview-lists"></div>
          <div id="task-share-issues" hidden></div>
          <div class="task-share-feedback">
            <p id="task-share-error" class="error" role="alert" hidden></p>
            <button class="text-button" id="task-share-retry" type="button" hidden>重试</button>
            <p id="task-share-receipt" role="status" hidden></p>
            <button class="text-button" id="task-share-reveal" type="button" hidden>在文件夹中显示</button>
          </div>
        </div>
      </section>
    </div>`, '<span id="task-share-footer-hint"></span><button class="button" id="task-share-copy" type="button" disabled>复制 Markdown</button><button class="button primary" id="task-share-export" type="button" disabled></button>', 780, returnFocus);
  const dialog = document.querySelector('[data-task-share-dialog]').closest('[role="dialog"]');
  dialog.classList.add('task-share-send-dialog');
  dialog.addEventListener('click', event => {
    if (!event.target.closest('[data-action], a[href]')) event.stopPropagation();
  });
  const get = suffix => dialog.querySelector(`#task-share-${suffix}`);
  const setError = (value, retry = false) => {
    get('error').textContent = value;
    get('error').hidden = !value;
    get('retry').hidden = !retry;
  };
  const checkbox = (name, title, checked) => `<label class="node-share-check"><input type="checkbox" data-share-field="${name}" ${checked ? 'checked' : ''}><span>${title}</span></label>`;

  function relevantNotes() {
    return available().filter(note => note.relation !== 'reference' || selection.noteIds.includes(note.id) || note.id === noteId);
  }

  function syncOptions() {
    const visual = ['pdf', 'png'].includes(format);
    get('scope').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.shareScope === visiblePreset)));
    get('format').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.shareFormat === (visual ? 'pdf' : format))));
    get('image-types').hidden = !visual;
    get('image-types').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.shareFormat === format)));
    get('footer-hint').textContent = format === 'pack' ? '在任务列表菜单选择「导入分享任务包…」即可恢复副本。' : '';
    get('options').querySelector('[data-share-field="records"]').disabled = !selection.flow;
    get('include-notes').checked = Boolean(selection.noteIds.length);
    get('flow-options').hidden = !selection.flow;
    get('conclusions').checked = selection.nodeConclusions !== false;
    if (nodeId) get('depth').hidden = !selection.nodeId || !selection.flow;
    get('title-field').hidden = format !== 'pack' || selection.preset === 'full';
    const notes = relevantNotes();
    get('note-section').hidden = !notes.length || !(['full', 'notes'].includes(visiblePreset) || selection.noteIds.length);
    get('note-count').textContent = `包含笔记（${notes.filter(note => selection.noteIds.includes(note.id)).length}/${notes.length}）`;
    if (get('reference-count')) {
      const count = available().filter(note => note.relation !== 'owned' && selection.noteIds.includes(note.id)).length;
      get('reference-count').textContent = count ? `已选 ${count} 篇` : '';
    }
  }

  function noteChoices(notes) {
    return notes.map(note=>`<label class="node-share-check"><input type="checkbox" data-share-note="${escAttr(note.id)}" ${selection.noteIds.includes(note.id)?'checked':''}><span>${esc(note.title)}${note.ownerTitles.length?`<small>所属任务 · ${esc(note.ownerTitles.join('、'))}</small>`:''}</span></label>`).join('');
  }

  function showReferenceNotes() {
    const query=referenceQuery.trim().toLocaleLowerCase();
    const notes=available().filter(note=>note.relation!=='owned'&&
      (query?[note.title,...note.ownerTitles].join(' ').toLocaleLowerCase().includes(query):
        ['open','linked'].includes(note.relation)||note.main||note.id===noteId||selection.noteIds.includes(note.id)));
    get('reference-list').innerHTML=noteChoices(notes)||(query?'<p class="task-share-meta">没有匹配的参考笔记</p>':'');
  }

  function showOptions() {
    const referencesOpen = get('references')?.open;
    get('options').innerHTML = `
      <div class="task-share-fields task-share-toggles">
        ${checkbox('brief', '任务简报', selection.brief)}${checkbox('flow', '处理流', selection.flow)}
        ${checkbox('records', '节点记录', selection.records)}
        ${checkbox('priority', '优先级', selection.priority)}${checkbox('deadline', '截止日期', selection.deadline)}
      </div>
      <details id="task-share-references" ${referencesOpen?'open':''}>
        ${disclosure('额外包含参考笔记','<span id="task-share-reference-count" class="task-share-meta"></span>')}
        <div class="kn-switcher-search task-share-note-search">${shellIcon('search')}<input id="task-share-reference-query" type="search" value="${escAttr(referenceQuery)}" placeholder="搜索其他知识笔记…" aria-label="搜索参考笔记"></div>
        <div class="task-share-notes" id="task-share-reference-list"></div>
      </details>
      <label class="task-share-title" id="task-share-title-field">导入后的任务名（可选）<input maxlength="200" data-share-field="title" value="${escAttr(selection.title || '')}" placeholder="自动取自分享内容"></label>`;
    get('note-list').innerHTML = noteChoices(relevantNotes());
    syncOptions();
    showReferenceNotes();
  }

  function clearReceipt() {
    get('receipt').hidden = true;
    get('reveal').hidden = true;
  }

  function updateExportButton() {
    const approved = get('allow-incomplete')?.checked === true;
    const missing = Boolean(preview?.issues.length) && !approved;
    const attachments = Boolean(preview?.files.length) && !approved;
    const incomplete = missing || ['pdf', 'png'].includes(format) && attachments;
    get('export').disabled = Boolean(busy || !preview || incomplete);
    get('copy').disabled = Boolean(busy || !preview || missing);
    get('export').textContent = busy === 'export' ? '正在导出…' : formats[format].action;
    get('config').inert=Boolean(busy);
    get('issues').inert=Boolean(busy);
    dialog.setAttribute('aria-busy',String(Boolean(busy)));
  }

  function showPrepared(result, project) {
    preview = result;
    displayed = project;
    const count = LoopNodeShare.indexNodes(project.task.nodes).size;
    const ownedNotes=new Set(available().filter(note=>note.relation==='owned').map(note=>note.id));
    const summary = [
      Object.hasOwn(project.task, 'description') && '任务简报',
      count && `${count} 个节点${project.records ? '（含记录）' : ''}`,
      project.notes.length && `${project.notes.length} 篇${project.notes.every(note=>ownedNotes.has(note.id))?'任务':''}笔记`,
      result.files.length && `${result.files.length} 个附件`,
    ];
    get('summary').textContent = summary.filter(Boolean).join(' · ');
    get('size').textContent = `${count} 节点 · ${project.notes.length} 笔记 · 约 ${(result.bytes / 1024).toFixed(1)} KB`;
    get('preview').textContent = result.preview;
    get('rendered').innerHTML = renderMarkdown(result.preview);
    const conflicts = available().filter(note => project.notes.some(item => item.id === note.id) && ['EXTERNAL_CHANGED', 'FILE_MISSING'].includes(note.documentState));
    const tree = taskShareNodeList(project.task.nodes);
    get('preview-lists').innerHTML = `
      ${tree ? `<details class="task-share-tree">${disclosure('所选节点')}${tree}</details>` : ''}
      ${result.files.length ? `<details>${disclosure('附件清单')}<ul>${result.files.map(file => `<li>${esc(file.name)} · ${taskShareSize(file.size)}</li>`).join('')}</ul></details>` : ''}
      ${result.references?.length?`<details>${disclosure('外部笔记引用',`<span class="task-share-meta">${result.references.length} 项</span>`)}<ul>${result.references.map(ref=>`<li>${esc(ref.context)} · ${esc(ref.label)}</li>`).join('')}</ul></details>`:''}`;
    const issueGroups=new Map();
    for(const issue of result.issues){
      const key=issue.owner||issue.context||'正文';
      if(!issueGroups.has(key))issueGroups.set(key,[]);
      issueGroups.get(key).push(issue);
    }
    const missingOpen=get('missing')?.open;
    const openSources=new Set([...get('issues').querySelectorAll('[data-share-issue-source][open]')].map(item=>item.dataset.shareIssueSource));
    get('issues').innerHTML = `
      ${result.localPaths?.length ? `<div><p>这些正文中可能有本机路径：${result.localPaths.map(esc).join('、')}</p><label class="node-share-check"><input type="checkbox" id="task-share-redact" ${redactPaths ? 'checked' : ''}>遮盖疑似本机路径</label></div>` : ''}
      ${conflicts.length ? '<p>所选笔记有外部文件变更或缺失。本次使用当前 Loop 草稿，可取消后处理冲突。</p>' : ''}
      ${result.issues.length ? `<details id="task-share-missing" class="task-share-missing" ${missingOpen?'open':''}>
        ${disclosure(`${result.issues.length} 项附件不可用`,`<span class="task-share-meta">${issueGroups.size} 处正文</span>`)}
        <div class="task-share-issue-groups">${[...issueGroups].map(([source,issues])=>`<details data-share-issue-source="${escAttr(source)}" ${openSources.has(source)?'open':''}>
          ${disclosure(esc(issues[0].context||'正文'),`<span class="task-share-meta">${issues.length} 项</span>`)}
          <ul>${issues.map(item=>`<li><span>${esc(item.name)}<small>${esc(item.reason||'附件文件已移动或无法读取。')}</small></span><button type="button" class="button" data-share-locate="${escAttr(item.id)}">重新选择</button></li>`).join('')}</ul>
        </details>`).join('')}</div>
        <label class="node-share-check"><input type="checkbox" id="task-share-allow-incomplete">排除这些附件并保留说明</label>
      </details>` : result.files.length ? '<label class="node-share-check"><input type="checkbox" id="task-share-allow-incomplete">图片和 PDF 中保留附件说明</label>' : ''}`;
    get('issues').hidden = !get('issues').childElementCount;
    updateExportButton();
  }

  function queuePreview() {
    const sequence = ++revision;
    clearTimeout(prepareTimer);
    if (preview?.token) void taskShareBridge.cancel(preview.token);
    preview = null;
    clearReceipt();
    updateExportButton();
    setError('');
    get('issues').replaceChildren();
    get('issues').hidden = true;
    get('preview').textContent = '';
    get('rendered').replaceChildren();
    get('preview-lists').replaceChildren();
    get('size').textContent = '';
    const project = LoopTaskShare.project(snapshot, {
      ...selection,
      title: format === 'pack' && selection.preset !== 'full' ? selection.title : '',
    });
    if (!project.task.nodes.length && !project.notes.length && !Object.hasOwn(project.task, 'description')) {
      get('summary').textContent = '请选择要分享的内容。';
      return;
    }
    get('summary').textContent = '正在准备分享内容…';
    prepareTimer = setTimeout(async () => {
      try {
        const result = await taskShareBridge.prepare({ source: { taskId, ...project, redactPaths, statusMarkers } });
        if (!dialog.isConnected || sequence !== revision) { if (result?.token) void taskShareBridge.cancel(result.token); return; }
        if (!result.success) throw new Error(result.message);
        showPrepared(result, project);
      } catch (error) {
        if (!dialog.isConnected || sequence !== revision) return;
        get('summary').textContent = '预览未完成。';
        setError(taskShareFailure(error), true);
      }
    }, 150);
  }

  get('scope').onclick = event => {
    const preset = event.target.closest('[data-share-scope]')?.dataset.shareScope;
    if (!preset) return;
    event.stopPropagation();
    startPreset(preset);
    showOptions();
    queuePreview();
  };
  get('preview-mode').onclick = event => {
    const mode = event.target.closest('[data-share-preview]')?.dataset.sharePreview;
    if (!mode) return;
    previewMode = mode;
    get('preview-mode').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.sharePreview === previewMode)));
    get('rendered').hidden = previewMode !== 'rendered';
    get('preview').hidden = previewMode !== 'source';
  };
  get('status-markers').onchange = () => { statusMarkers = get('status-markers').checked; queuePreview(); };
  get('conclusions').onchange = () => { selection.nodeConclusions = get('conclusions').checked; queuePreview(); };
  get('include-notes').onchange = () => {
    selection.noteIds = get('include-notes').checked ? available().filter(note => note.defaultSelected || note.id === noteId).map(note => note.id) : [];
    selection.preset = 'custom';
    showOptions();
    queuePreview();
  };
  get('format').onclick = get('image-types').onclick = event => {
    const next = event.target.closest('[data-share-format]')?.dataset.shareFormat;
    if (!next || next === format) return;
    format = next;
    syncOptions();
    clearReceipt();
    if (selection.title) { queuePreview(); return; }
    if (preview) {
      setError('');
      const approval = get('allow-incomplete');
      if (approval) approval.checked = false;
      updateExportButton();
    }
  };
  const changeOptions = event => {
    const { shareField, shareNote } = event.target.dataset;
    if (shareField === 'title' || (!shareField && !shareNote)) return;
    if (shareField) selection[shareField] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    if (shareNote) {
      selection.noteIds = event.target.checked ? [...new Set([...selection.noteIds, shareNote])] : selection.noteIds.filter(id => id !== shareNote);
      for (const input of dialog.querySelectorAll('input[data-share-note]')) {
        if (input.dataset.shareNote === shareNote) input.checked = event.target.checked;
      }
      if (event.target.closest('#task-share-references')) get('note-list').innerHTML = noteChoices(relevantNotes());
    }
    if (!selection.flow) {
      selection.records = false;
      get('options').querySelector('[data-share-field="records"]').checked = false;
    }
    if (!['childDepth', 'downstreamDepth'].includes(shareField)) selection.preset = 'custom';
    syncOptions();
    queuePreview();
  };
  get('options').onchange = get('note-list').onchange = changeOptions;
  if (nodeId) get('depth').onchange = changeOptions;
  get('options').oninput = event => {
    if(event.target.id==='task-share-reference-query'){
      referenceQuery=event.target.value;
      showReferenceNotes();
      return;
    }
    if (event.target.dataset.shareField !== 'title') return;
    selection.title = event.target.value;
    queuePreview();
  };
  get('issues').onchange = event => {
    if (event.target.id === 'task-share-redact') { redactPaths = event.target.checked; queuePreview(); }
    else updateExportButton();
  };
  get('issues').onclick = async event => {
    const issueId = event.target.closest('[data-share-locate]')?.dataset.shareLocate;
    if (!issueId || !preview || busy) return;
    const token = preview.token;
    event.target.disabled = true;
    busy = 'locate';
    updateExportButton();
    try {
      const result = await taskShareBridge.locate({ token, issueId });
      if (!dialog.isConnected || preview?.token !== token || result.canceled) return;
      if (!result.success) throw new Error(result.message);
      showPrepared(result, displayed);
    } catch (error) { if (dialog.isConnected) setError(taskShareFailure(error)); }
    finally {
      busy = '';
      if (event.target.isConnected) event.target.disabled = false;
      if (dialog.isConnected) updateExportButton();
    }
  };
  get('retry').onclick = get('refresh').onclick = () => {
    snapshot = taskShareSnapshot(taskId, noteId) || snapshot;
    selection.noteIds = available().filter(note => selection.noteIds.includes(note.id)).map(note => note.id);
    showOptions();
    queuePreview();
  };
  if (nodeId) get('relations').onclick = () => {
    const settings = { selection, format, redactPaths, statusMarkers, visiblePreset };
    openNodeShare(taskId, nodeId, trigger, { onReturn: () => openTaskShare(taskId, { nodeId, trigger, resume: settings }) });
  };
  const exportShare = async (format) => {
    if (!preview || busy) return;
    const token = preview.token;
    busy = 'export';
    clearReceipt();
    updateExportButton();
    setError('');
    try {
      const html = ['pdf', 'png'].includes(format) ? renderMarkdown(preview.document) : '';
      const result = await taskShareBridge.export({ token, format, allowIncomplete: Boolean(get('allow-incomplete')?.checked), html });
      if (!dialog.isConnected || result.canceled) return;
      if (!result.success && !result.filePath) throw new Error(result.message);
      get('receipt').hidden = false;
      get('receipt').textContent = result.fileName ? `已导出 ${result.fileName}` : '已导出文件';
      get('reveal').hidden = !result.fileName;
      get('reveal').onclick = () => void taskShareBridge.reveal({ token });
    } catch (error) { if (dialog.isConnected) setError(taskShareFailure(error)); }
    finally { busy = ''; if (dialog.isConnected) updateExportButton(); }
  };
  get('export').onclick = () => void exportShare(format);
  get('copy').onclick = async () => {
    if (!preview || get('copy').disabled) return;
    try {
      await navigator.clipboard.writeText(preview.document);
      get('receipt').hidden = false;
      get('receipt').textContent = '已复制 Markdown';
    } catch (error) { setError(taskShareFailure(error)); }
  };
  taskShareCloseObserver(dialog, () => { clearTimeout(prepareTimer); if (preview?.token) void taskShareBridge.cancel(preview.token); });
  showOptions();
  queuePreview();
  if (resume) get('relations')?.focus();
}

function applyTaskShareImport(result) {
  taskShareRevision = result.revision;
  if (state.tasks.some(task => task.id === result.task.id)) return;
  state.tasks.push(result.task);
  state.knowledgeDocuments.push(...result.documents);
  state.knowledgeWorkspace.tabsByTask[result.task.id] = result.tabs;
  state.knowledgeWorkspace.lastByTask[result.task.id] = result.tabs[0] || '';
  state.nodeStates = result.nodeStates;
}

async function importDefaultExampleTaskFromApp() {
  if (!taskShareBridge?.importDefaultExample || dataProtectionMessage || dataTransferInProgress
      || taskShareCommitBusy || defaultExampleImportBusy || document.querySelector('#task-share-import-confirm')) return;
  defaultExampleImportBusy = true;
  const groupId = state.activeGroupId;
  try {
    await flushAllDataForTransfer();
    if (dataTransferInProgress || taskShareCommitBusy || dataProtectionMessage) return;
    taskShareCommitBusy = true;
    let result;
    try {
      result = await taskShareBridge.importDefaultExample({ groupId, revision: taskShareRevision });
      if (!result?.success) throw new Error(result?.message || '无法载入示例任务，请重试。');
      applyTaskShareImport(result);
      state.onboardingSeeded = true;
      pendingPayload = null;
    } finally {
      taskShareCommitBusy = false;
      if (!result?.success) save();
    }
    shellCloseOverlay({ restoreFocus: false });
    state.taskListTag = '';
    state.taskPane = 'flow';
    openTaskFromGlobalList(result.task.id);
    save();
    publishDeadlineReminderSnapshot();
    render();
    document.querySelector('.task-select[aria-pressed="true"]')?.focus({ preventScroll: true });
  } catch (error) {
    shellCloseOverlay();
    showWorkspaceError(`载入示例任务失败。${taskShareFailure(error)}`);
  } finally {
    defaultExampleImportBusy = false;
  }
}

async function openTaskPackageImport() {
  if (!taskShareBridge || dataProtectionMessage || dataTransferInProgress || taskShareCommitBusy || defaultExampleImportBusy) return;
  const returnFocus = '[data-action="open-task-list-menu"]';
  shellKnowledgeDialog('导入任务包', '<div class="task-share-dialog-body"><p id="task-share-import-status" role="status">正在检查任务包…</p><div id="task-share-import-details"></div><p id="task-share-import-error" class="error" role="alert" hidden></p></div>',
    '<button class="button" data-action="close-dialog" type="button">取消</button><button class="button primary" id="task-share-import-confirm" type="button" disabled>导入为新任务</button>', 640, returnFocus);
  const confirm = document.querySelector('#task-share-import-confirm');
  const dialog = confirm.closest('[role="dialog"]');
  const details = dialog.querySelector('#task-share-import-details');
  const status = dialog.querySelector('#task-share-import-status');
  const error = dialog.querySelector('#task-share-import-error');
  const showError = message => { error.hidden = !message; error.textContent = message; };
  let preview;
  taskShareCloseObserver(dialog, () => { if (preview?.token) void taskShareBridge.cancel(preview.token); });
  try { preview = await taskShareBridge.inspect(); }
  catch (failure) { preview = { success: false, message: taskShareFailure(failure) }; }
  if (!dialog.isConnected) { if (preview.token) void taskShareBridge.cancel(preview.token); return; }
  if (preview.canceled) { shellCloseOverlay(); return; }
  if (!preview.success) { status.textContent = '无法读取任务包。'; showError(preview.message); return; }
  status.textContent = `${preview.scope} · ${preview.nodeCount} 个节点 · ${preview.records ? '包含记录' : '未选记录'} · ${preview.notes.length} 篇笔记 · ${preview.files.length} 个附件 · 约 ${taskShareSize(preview.bytes)}`;
  details.innerHTML = `
    <div class="task-share-fields"><label>任务名称<input id="task-share-import-title" maxlength="200" value="${escAttr(preview.title)}"></label>
    <label>分组<select id="task-share-import-group"><option value="">未分组</option>${state.taskGroups.map(group => `<option value="${escAttr(group.id)}">${esc(group.title)}</option>`).join('')}</select></label></div>
    <p>${preview.taskStatus === 'done' ? '已完成' : '处理中'}${preview.deadlineAt ? ` · 截止 ${esc(new Date(preview.deadlineAt).toLocaleString())}` : ''} · 提醒关闭 · 无重复计划</p>
    ${preview.notes.length ? `<details><summary>笔记将作为 Loop 草稿导入</summary><ul>${preview.notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul></details>` : ''}
    ${preview.files.length ? `<details><summary>附件清单</summary><ul>${preview.files.map(file => `<li>${esc(file.name)} · ${taskShareSize(file.size)}</li>`).join('')}</ul></details>` : ''}
    ${preview.status?.added?.length ? `<p>新增节点状态：${preview.status.added.map(item => esc(item.name)).join('、')}</p>` : ''}
    <div id="task-share-status-map"></div>`;
  const stateMap = dialog.querySelector('#task-share-status-map');
  function showConflicts(conflicts, choices) {
    if (!conflicts?.length) return;
    stateMap.innerHTML = `<p>自定义状态已达上限，请选择对应状态。</p>${conflicts.map(item => `<label>${esc(item.name)}<select data-share-status="${escAttr(item.id)}"><option value="">请选择</option>${choices.map(choice => `<option value="${escAttr(choice.id)}">${esc(choice.name)}</option>`).join('')}</select></label>`).join('')}`;
  }
  showConflicts(preview.status?.conflicts, preview.status?.choices);
  confirm.disabled = false;
  confirm.onclick = async () => {
    if (confirm.disabled || taskShareCommitBusy) return;
    const title = details.querySelector('#task-share-import-title').value.trim();
    const groupId = details.querySelector('#task-share-import-group').value;
    const statusMap = Object.fromEntries([...stateMap.querySelectorAll('select')].map(item => [item.dataset.shareStatus, item.value]));
    if (!title) { showError('请输入任务名称。'); return; }
    if (Object.values(statusMap).some(value => !value)) { showError('请选择对应的节点状态。'); return; }
    confirm.disabled = true;
    confirm.textContent = '正在写入…';
    showError('');
    try {
      await flushAllDataForTransfer();
      if (!dialog.isConnected) return;
      taskShareCommitBusy = true;
      const result = await taskShareBridge.commit({ token: preview.token, title, groupId, statusMap, revision: taskShareRevision });
      if (!result.success) {
        showConflicts(result.statusConflicts, result.availableStatuses);
        throw new Error(result.message);
      }
      applyTaskShareImport(result);
      pendingPayload = null;
      taskShareCommitBusy = false;
      save();
      publishDeadlineReminderSnapshot();
      status.textContent = `已导入「${result.task.title}」。`;
      details.hidden = true;
      confirm.textContent = '打开任务';
      confirm.onclick = () => {
        shellCloseOverlay({ restoreFocus: false });
        state.taskPane = result.tabs.length && !result.task.nodes.length ? 'notes' : 'flow';
        openTaskFromGlobalList(result.task.id);
        render();
      };
    } catch (failure) {
      showError(taskShareFailure(failure));
      confirm.textContent = '导入为新任务';
    } finally {
      const wasBusy = taskShareCommitBusy;
      taskShareCommitBusy = false;
      if (wasBusy) save();
      confirm.disabled = false;
    }
  };
}
