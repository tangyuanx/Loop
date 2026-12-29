// ============================================================
// Loop -- knowledge note pane
//
// Presentation ported from the frozen Demo's ninth stage
// (loop-knowledge-phase9-refinement.js + loop-knowledge-phase8.css, loaded as
// src/knowledge.css). The editor instance, file binding, conflict handling and
// crash recovery all remain the project's own implementations: this module
// only rebuilds the markup around them.
//
// demo state names map 1:1 onto task.knowledgeNote.documentState:
//   DRAFT / SAVED / DIRTY / EXTERNAL_CHANGED / FILE_MISSING / READ_ONLY
// ============================================================

Object.assign(SHELL_ICON_PATHS, {
  knowledgeTable: "M3 3h18v18H3zM3 9h18M9 3v18",
  knowledgeCode: "m8 7-5 5 5 5m8-10 5 5-5 5m-2-14-4 18",
  knowledgeImage: "M3 3h18v18H3zM3 16l5-5 4 4 4-6 5 7M7 7h.01",
  knowledgeDiagram: "M3 9h5v6H3zM16 9h5v6h-5zM8 12h8m-3-3 3 3-3 3",
  noteBold: "M6 4h7a4 4 0 0 1 0 8H6zm0 8h8a4 4 0 0 1 0 8H6z",
  noteItalic: "M10 4h8M6 20h8M14 4l-4 16",
  noteStrike: "M17 6c-1-2-8-3-10 1-2 4 3 5 5 5m5 3c2 5-7 8-10 3M3 12h18",
  noteInline: "m8 7-5 5 5 5m8-10 5 5-5 5",
  noteBullet: "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1",
  noteOrdered: "M10 6h11M10 12h11M10 18h11M3 4h2v5M3 11h3l-3 5h3M3 18h3v3H3",
  noteTask: "M3 4h6v6H3zM13 7h8M3 14h6v6H3zM13 17h8m-9-1 2 2 4-4",
  noteQuote: "M4 5h6v7H4zm10 0h6v7h-6zM10 12c0 4-2 6-5 7m15-7c0 4-2 6-5 7",
  noteLink: "m10 14 4-4M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 0 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0",
  noteRule: "M3 12h18",
  noteUndo: "m8 4-5 5 5 5M3 9h10a7 7 0 0 1 7 7",
  noteRedo: "m16 4 5 5-5 5M21 9H11a7 7 0 0 0-7 7",
  knPrevious: "m15 5-7 7 7 7",
  knNext: "m9 5 7 7-7 7",
  noteWidth: "M3 4h18v16H3zM8 8v8M16 8v8M10 12h4",
});

const SHELL_NOTE_WIDTH_NAMES = { narrow: "窄", default: "标准", wide: "宽", full: "全宽" };
const SHELL_NOTE_MODE_NAMES = { edit: "编辑", source: "源码", preview: "阅读" };
const SHELL_NOTE_WIDTH_DESCRIPTIONS = {
  narrow: "更短的正文行宽",
  default: "适合阅读与日常记录",
  wide: "适合代码与多列表格",
  full: "使用工作台的可用空间",
};
const SHELL_KNOWLEDGE_STATE_LABELS = {
  DRAFT: "草稿",
  SAVED: "已保存",
  DIRTY: "已修改",
  EXTERNAL_CHANGED: "文件有外部修改",
  FILE_MISSING: "文件已丢失",
  READ_ONLY: "文件不可写",
};
const SHELL_KNOWLEDGE_ATTENTION = ["EXTERNAL_CHANGED", "FILE_MISSING", "READ_ONLY"];

function shellKnowledgeState(task) {
  const note = task?.knowledgeNote || {};
  const unavailable = state.knowledgeFileIssues?.[note.noteId];
  const key = unavailable && note.documentState !== "EXTERNAL_CHANGED" ? "UNAVAILABLE" : String(note.documentState || "DRAFT");
  return {
    note,
    key,
    unavailable,
    label: key === "UNAVAILABLE" ? "文件暂时不可用" : SHELL_KNOWLEDGE_STATE_LABELS[key] || "草稿",
    attention: unavailable ? true : SHELL_KNOWLEDGE_ATTENTION.includes(key),
  };
}

function shellKnowledgeMode(taskId) {
  if (typeof resourceWorkbenchVisible === "function" && resourceWorkbenchVisible()) return resourceModes.get(resourceNoteKey(taskId)) || "edit";
  const base = ["edit", "source", "preview"].includes(state.markdownMode) ? state.markdownMode : "edit";
  return typeof knowledgePaneMode === 'function' ? knowledgePaneMode(taskId, base) : base;
}

function shellNoteWidth() {
  return Object.hasOwn(SHELL_NOTE_WIDTH_NAMES, state.knowledgeWidth) ? state.knowledgeWidth : "default";
}

function shellKnowledgeFileName(note) {
  if (!note?.filePath) return { text: "尚未关联文件", title: "尚未关联本地文件" };
  return { text: String(note.filePath).split(/[\\/]/).pop(), title: note.filePath };
}

function shellKnowledgeRecoveryText(task) {
  const pending = knowledgeRecoveryTimers?.has?.(task?.knowledgeNote?.noteId);
  const connected = typeof desktopKnowledgeRecovery !== "undefined" && Boolean(desktopKnowledgeRecovery);
  return pending ? "本页草稿已保留" : connected ? "自动保存草稿到本机" : "文件状态仅在桌面应用中可用";
}

// ------------------------------------------------------------
// Pane
// ------------------------------------------------------------

function knowledgeTaskNotes(owner) {
  return knowledgeDocument.taskNoteIds(owner, state.knowledgeDocuments)
    .map(knowledgeFindDocument).filter(note => note && !note.knowledgeNote?.isDeleted);
}

function knowledgeCollection(owner) {
  const owned = knowledgeTaskNotes(owner);
  const memberIds = new Set(owned.map(note => note.id));
  const temporary = state.knowledgeWorkspace.openIds.filter(id => !memberIds.has(id))
    .map(knowledgeFindDocument).filter(note => note && !note.knowledgeNote?.isDeleted);
  return { owned, temporary, ordered: [...owned, ...temporary] };
}

const knowledgeHeadingTitles = new WeakMap();
function knowledgeDisplayName(note, showFilename = state.uiPreferences.knowledgeShowFilename) {
  if (!note) return { name: '切换笔记', extension: '', directory: '' };
  const title = LoopKnowledgeCore.noteTitle(note);
  if (showFilename) {
    const path = knowledgeRelativePath(note);
    const filename = knowledgeFileName(note.knowledgeNote.filePath) || path;
    const extension = filename.match(/\.[^.]+$/)?.[0] || '';
    return {
      name: filename.slice(0, filename.length - extension.length),
      extension, directory: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
    };
  }
  const markdown = knowledgeText(note);
  let cached = knowledgeHeadingTitles.get(note);
  if (cached?.markdown !== markdown) {
    cached = { markdown, heading: LoopKnowledgeCore.headings(markdown).find(heading => heading.level === 1)?.text.trim() };
    knowledgeHeadingTitles.set(note, cached);
  }
  const heading = cached.heading?.replace(/&#(\d{1,7});/g, (entity, code) => Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : entity);
  return { name: heading || title.replace(/\.md$/i, ''), extension: '', directory: '' };
}

function renderKnowledgeName(note) {
  const { name, extension, directory } = knowledgeDisplayName(note);
  return `<span class="kn-name"><span class="kn-name-line"><span>${esc(name)}</span>${extension ? `<small>${esc(extension)}</small>` : ''}</span>${directory ? `<small class="kn-name-directory">${esc(directory)}</small>` : ''}</span>`;
}

function renderKnowledgeMembership(owner, note, joined, label, attributes = '') {
  const busy = typeof knowledgeMembershipBusy !== 'undefined' && knowledgeMembershipBusy.has(owner.id);
  return `<button type="button" data-kn-action="membership" data-owner-task-id="${escAttr(owner.id)}" data-note-id="${escAttr(note.id)}" data-joined="${joined}" ${busy ? 'disabled' : ''} ${attributes}>${label}</button>`;
}

function knowledgeDirectoryState(owner) {
  return typeof knowledgeDirectoryView === 'function' ? knowledgeDirectoryView(owner) : { preference: 'auto', focusOpen: false, filter: '', filterOpen: false };
}

function renderKnowledgeDirty(note) {
  const dirty = typeof knowledgeHasUnsavedContent === 'function' ? knowledgeHasUnsavedContent(note) : Boolean(note?.knowledgeNote?.dirty);
  return `<span class="kn-dirty" data-kn-dirty title="有未保存修改" aria-label="有未保存修改" ${dirty ? '' : 'hidden'}></span>`;
}

function renderKnowledgeDirectory(owner, collection, active) {
  const { owned, temporary, ordered } = collection;
  if (!ordered.length) return '';
  const view = knowledgeDirectoryState(owner);
  const matches = (note, query) => typeof knowledgeMatches === 'function' ? knowledgeMatches(note, query) : true;
  const filterVisible = ordered.length >= 8 || view.filterOpen;
  const toggle = ordered.length < 8 ? `<button type="button" data-kn-action="filter" aria-label="筛选笔记" title="筛选笔记" aria-expanded="${filterVisible}">${shellIcon('search')}</button>` : '';
  const row = (note, isTemporary) => {
    const selected = active?.id === note.id && !(typeof knowledgeActiveResource === 'function' && knowledgeActiveResource(owner));
    const id = escAttr(note.id);
    return `<div class="kn-nav-row" data-kn-row="${id}" ${matches(note, view.query) ? '' : 'hidden'}><button type="button" data-kn-document="${id}" aria-current="${selected}" tabindex="${selected || !active && note === ordered[0] ? 0 : -1}" aria-keyshortcuts="F2" title="${escAttr(knowledgeTabTitle(note))}">${shellIcon(isTemporary ? 'folder' : 'note')}${renderKnowledgeName(note)}${renderKnowledgeDirty(note)}</button><div class="kn-row-actions">${isTemporary
      ? `${renderKnowledgeMembership(owner, note, true, '加入', 'class="kn-join"')}${renderKnowledgeClose(note, shellIcon('close'))}`
      : `<button type="button" data-kn-row-menu="${id}" aria-label="更多笔记操作" aria-haspopup="menu" aria-expanded="false" title="更多笔记操作">${shellIcon('moreHorizontal')}</button>`}</div></div>`;
  };
  return `<aside class="kn-directory" aria-label="本任务笔记目录">
    <div class="kn-directory-head"><span>本任务笔记 <small>${owned.length}</small></span>${toggle}${renderKnowledgeNew()}${renderKnowledgeDirectoryToggle(true)}</div>
    <div class="kn-directory-filter" ${filterVisible ? '' : 'hidden'}><label class="kn-switcher-search">${shellIcon('search')}<input data-kn-filter type="search" value="${escAttr(view.query)}" placeholder="筛选笔记…" aria-label="筛选笔记" autocomplete="off" spellcheck="false"></label></div>
    <div class="kn-directory-list" aria-label="笔记列表">
      <div data-kn-owned>${owned.map(note => row(note, false)).join('')}</div>
      <div data-kn-temporary ${temporary.some(note => matches(note, view.query)) ? '' : 'hidden'}><div class="kn-directory-section">临时打开 <small>${temporary.length}</small></div>${temporary.map(note => row(note, true)).join('')}</div>
      <p data-kn-directory-empty ${ordered.some(note => matches(note, view.query)) ? 'hidden' : ''}>没有匹配的笔记</p>
    </div>
  </aside>`;
}

function renderKnowledgeNew() {
  return `<button type="button" data-kn-action="new-note" aria-label="新建笔记" title="新建笔记">${shellIcon('plus')}</button>`;
}

function renderKnowledgeDirectoryToggle(open = false) {
  const label = open ? '收起笔记目录' : '展开笔记目录';
  return `<button type="button" data-kn-action="directory" aria-expanded="${open}" aria-label="${label}" title="${label}">${shellIcon('panel')}</button>`;
}

function renderKnowledgeDocbar(note, collection, side = '') {
  const { ordered, temporary } = collection;
  const isTemporary = temporary.includes(note);
  const index = ordered.indexOf(note);
  const count = ordered.length;
  const step = (direction, label) => {
    const target = ordered[(index + direction + count) % count];
    return `<button type="button" data-kn-action="step" data-direction="${direction}" aria-label="${label}笔记" title="${label} · ${escAttr(knowledgeDisplayName(target).name)}">${shellIcon(direction < 0 ? 'knPrevious' : 'knNext')}</button>`;
  };
  return `<div class="kn-docbar" data-kn-docbar="${side}">
    ${count && side !== 'right' ? renderKnowledgeDirectoryToggle() : ''}
    ${note ? `<button type="button" class="kn-doc-switcher" data-kn-action="switcher" data-kn-switcher-side="${side}" data-kn-title="${escAttr(note.id)}" aria-label="切换笔记：${escAttr(knowledgeDisplayName(note).name)}" aria-haspopup="dialog" aria-expanded="false">${shellIcon('note')}${renderKnowledgeName(note)}${renderKnowledgeDirty(note)}${isTemporary ? '<small class="kn-temporary-tag">临时</small>' : ''}${count > 1 && !side ? `<small class="kn-doc-position">${index + 1}/${count}</small>` : ''}${shellIcon('chevron')}</button>` : ''}
    ${side !== 'right' ? renderKnowledgeNew() : ''}
    ${count > 1 && !side ? `<div class="kn-docbar-step">${step(-1, '上一篇')}${step(1, '下一篇')}</div>` : ''}
    ${side === 'right' ? `<div class="kn-docbar-step"><button type="button" data-kn-layout="swap" aria-label="左右互换" title="左右互换">${shellIcon('repeat')}</button><button type="button" data-kn-layout="merge" aria-label="合并为单栏" title="合并为单栏">${shellIcon('close')}</button></div>` : ''}
  </div>`;
}

function renderKnowledgeClose(note, content = '关闭') {
  return `<button type="button" class="kn-transparent-button" data-kn-detach="${escAttr(note.id)}" aria-label="关闭临时笔记：${escAttr(LoopKnowledgeCore.noteTitle(note))}" title="关闭临时笔记">${content}</button>`;
}

function renderKnowledgeTemporaryBar(owner, note, collection) {
  if (!collection.temporary.includes(note)) return '';
  return `<div class="kn-temp-bar">${shellIcon('folder')}<span title="临时打开 · 未归属当前任务">临时打开 · 未归属当前任务</span>${renderKnowledgeMembership(owner, note, true, shellIcon('plus') + '加入本任务', 'class="kn-join"')}${renderKnowledgeClose(note)}</div>`;
}

function knowledgeRelativePath(note) {
  const title = LoopKnowledgeCore.noteTitle(note);
  const filePath = note.knowledgeNote?.filePath?.replaceAll('\\','/');
  if (!filePath) return `${title.replace(/\.md$/i, '')}.md`;
  const directory = typeof knowledgeSaveDirectory === 'function'
    ? knowledgeSaveDirectory(note, state.activeTaskId).replaceAll('\\','/')
    : '';
  const volume = path => path.match(/^(?:[a-z]:|\/\/[^/]+\/[^/]+)/i)?.[0].toLowerCase();
  if (!directory || volume(directory) !== volume(filePath)) return filePath.split('/').at(-1);
  return LoopKnowledgeCore.relativePathBetween(directory,filePath,desktopPlatform) || filePath.split('/').at(-1);
}

async function knowledgeRevealFile(note) {
  const path = note?.knowledgeNote?.filePath;
  if (!path) return;
  try {
    if (await desktopKnowledgeFile?.reveal?.(path)) return;
  } catch { /* The desktop file service may be unavailable. */ }
  showWorkspaceError('无法显示笔记文件');
}

async function knowledgeCopyPath(note, absolute = false) {
  const path = absolute ? note.knowledgeNote?.filePath : knowledgeRelativePath(note);
  if (!path) return;
  try {
    await navigator.clipboard.writeText(path);
    shellToast(absolute ? '已复制绝对路径' : '已复制相对路径');
  } catch {
    shellToast('无法复制笔记路径');
  }
}

function knowledgeMetadata(note) {
  const date = safeDate(nodeNoteDrafts.get(noteDraftKey(note.id, ''))?.updatedAt || note.updatedAt || note.knowledgeNote?.updatedAt);
  const modified = date ? ` · ${localDateKey(date) === loopTodayKey() ? "今天" : shellDisplayDate(date).replaceAll(" ", "")} ${shellTimeLabel(date)} 修改` : "";
  const text = knowledgeText(note);
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  const words = han + (text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu)?.length || 0);
  return `${words} 字 · 约 ${Math.max(1, Math.ceil(words / 420))} 分钟${modified}`;
}

function knowledgeText(task) {
  return nodeNoteDrafts.get(noteDraftKey(task.id, ''))?.markdown ?? task.notes ?? '';
}

function renderKnowledgeEmpty() {
  return `<div class="kn-empty-document kn-empty">
    <h3>还没有笔记</h3>
    <div class="kn-empty-acts">
      <button type="button" class="button primary" data-kn-action="new-note">新建笔记</button>
      <button type="button" class="button" data-kn-action="open-file">打开本地文件…</button>
    </div>
  </div>`;
}

function knowledgeTabTitle(note) {
  const file=shellKnowledgeFileName(note.knowledgeNote);
  return [LoopKnowledgeCore.noteTitle(note),shellKnowledgeState(note).label,note.knowledgeNote.filePath||file.text].join('\n');
}

function renderKnowledgeToolbar(task) {
  return `<div class="knowledge-note-actions kn-float" role="group" aria-label="当前笔记操作">
    ${task ? `<div class="kn-find-mount"></div><button class="icon-button" type="button" data-kn-action="find" aria-label="查找当前笔记" title="查找当前笔记" aria-expanded="false">${shellIcon("search")}</button>
    <button class="kn-focus-button" type="button" data-wb-action="focus" aria-pressed="${Workbench.focus}">${shellIcon("expandRecord")}<span>${Workbench.focus ? "退出全屏" : "全屏"}</span></button>` : ""}
    <button class="icon-button" type="button" data-wb-action="more" data-action="knowledge-file-menu" data-knowledge-action="file-menu" aria-label="更多笔记操作" title="更多笔记操作" aria-haspopup="menu" aria-expanded="false">${shellIcon("moreHorizontal")}</button>
  </div>`;
}

function renderShellKnowledge(owner) {
  const note = knowledgeActiveDocument(owner);
  const collection = knowledgeCollection(owner);
  const resource = typeof knowledgeActiveResource === 'function' ? knowledgeActiveResource(owner) : null;
  const split = !resource && typeof knowledgeSplitLayout === 'function' ? knowledgeSplitLayout(owner) : null;
  let documents;
  if (split) {
    const pane = side => {
      const current = knowledgeFindDocument(split[side + 'Id']);
      return `<div class="kn-split-pane" data-kn-side="${side}" data-active="${split.active === side}" role="group" aria-label="${side === 'left' ? '左' : '右'}侧笔记：${escAttr(knowledgeDisplayName(current).name)}">${renderKnowledgeDocbar(current, collection, side)}${renderKnowledgeTemporaryBar(owner, current, collection)}${renderKnowledgeDocument(current, false)}</div>`;
    };
    documents = `<div class="kn-split-workspace"><div class="kn-split" style="--kn-left:${split.ratio * 100}%">${pane('left')}<div class="kn-split-divider" role="separator" tabindex="0" aria-label="调整左右笔记宽度" aria-orientation="vertical" aria-valuemin="26" aria-valuemax="74" aria-valuenow="${Math.round(split.ratio * 100)}" title="拖动调整分栏宽度 · 双击复位 50/50"></div>${pane('right')}</div></div>`;
  } else {
    documents = renderKnowledgeDocbar(note, collection) + (resource ? '' : renderKnowledgeTemporaryBar(owner, note, collection)) + renderKnowledgeDocument(note);
  }
  const resources = typeof renderKnowledgeResourceTabs === 'function' ? renderKnowledgeResourceTabs(owner) : '';
  return `<div class="kn-collection" data-kn-auto="${!split && collection.ordered.length >= 2}" data-kn-split="${Boolean(split)}">
    ${renderKnowledgeDirectory(owner, collection, note)}
    <div class="kn-documents">${resources ? `<div class="kn-resource-tabs" role="tablist" aria-label="已打开的资源">${resources}</div>` : ''}${documents}</div>
  </div>`;
}

function renderKnowledgeDocument(task, primary = true, { workbench = false, quick = false } = {}) {
  if (!task) return `<section class="knowledge-pane task-knowledge-pane" aria-label="知识笔记"><div class="knowledge-note-surface">${renderKnowledgeToolbar(null)}${renderKnowledgeEmpty()}</div></section>`;
  const noteState = shellKnowledgeState(task);
  const mode = shellKnowledgeMode(task.id);
  const width = shellNoteWidth();
  return `
    <section class="knowledge-pane task-knowledge-pane" data-task-id="${escAttr(task.id)}" data-knowledge-state="${escAttr(noteState.key)}" aria-label="知识笔记">
      ${renderShellKnowledgeNotice(task, noteState)}
      <div class="knowledge-note-surface">
        <div class="knowledge-body" data-knowledge-scroll data-knowledge-view="${escAttr(JSON.stringify([task.id,'notes',typeof knowledgeGenerations !== 'undefined' ? knowledgeGenerations.get(task.id)||0 : 0]))}">
          <div class="kn-main">
            <div class="kn-toolbar-anchor">${workbench ? '<div class="knowledge-note-actions kn-float resource-find"><div class="kn-find-mount"></div></div>' : renderKnowledgeToolbar(task)}</div>
            <div class="knowledge-page kn-article width-${width} ${mode === "source" ? "source-page" : ""}">
            ${workbench ? renderWorkbenchNoteHead(task, quick) : ""}
            <div ${primary ? 'id="knowledge-rich-host"' : ''} class="knowledge-rich-host milkdown-editor-host" data-editor-kind="knowledge" data-task-id="${escAttr(task.id)}" aria-label="笔记编辑器：${escAttr(LoopKnowledgeCore.noteTitle(task))}"><p class="knowledge-loading">正在打开笔记…</p></div>
            </div>
          </div>
        </div>
      <div class="kn-save-feedback">
        <span class="kn-save-receipt" role="status" data-kn-receipt hidden></span>
        ${!workbench || task.knowledgeNote.filePath ? `<button class="button" type="button" data-note-save data-action="save-knowledge" data-task-id="${escAttr(task.id)}" title="保存到文件">${shellIcon("check")}保存到文件</button>` : ""}
      </div>
      </div>
      ${workbench ? "" : '<div class="kn-status-meta" data-kn-status-meta><button type="button" data-kn-action="missing-resources" hidden></button><button type="button" data-kn-action="copy-path"></button><span aria-hidden="true">·</span><span data-note-metadata></span></div>'}
    </section>`;
}

function renderShellKnowledgeWidthButton() {
  return `<button class="note-width-button" type="button" data-action="knowledge-width-menu" aria-label="笔记页宽：${escAttr(SHELL_NOTE_WIDTH_NAMES[shellNoteWidth()])}" title="调整所有笔记的页宽" aria-haspopup="menu">${shellIcon("noteWidth")}<span>${esc(SHELL_NOTE_WIDTH_NAMES[shellNoteWidth()])}</span>${shellIcon("chevron")}</button>`;
}

function renderShellKnowledgeNotice(task, noteState) {
  const button = (action, label, extra = "") => `<button class="text-button" type="button" data-action="${action}" data-task-id="${escAttr(task.id)}" ${extra}>${label}</button>`;
  let text = "";
  let actions = "";
  let tone = "attention";
  if (noteState.key === "EXTERNAL_CHANGED") {
    text = "文件已在其他应用中修改，当前内容与草稿仍保留。";
    actions = button("knowledge-conflict", "查看并处理");
  } else if (noteState.key === "FILE_MISSING") {
    text = "找不到关联文件，当前笔记内容仍保留。";
    actions = button("relocate-knowledge", "重新选择路径") + button("remove-knowledge-binding", "移除失效引用") + button("save-knowledge-as", "另存为");
  } else if (noteState.key === "READ_ONLY") {
    text = "当前文件不可写，可重试或另存为。";
    actions = button("retry-knowledge", "重试") + button("save-knowledge-as", "另存为");
  } else if (noteState.unavailable) {
    text = noteState.unavailable.message || "文件暂时不可用。";
    actions = button("retry-knowledge", "重试") + button("save-knowledge-as", "另存为");
  }
  if (!text) return "";
  return `<div class="knowledge-notice ${tone}" role="status"><span>${shellIcon("blocked")}${esc(text)}</span><div>${actions}</div></div>`;
}

// ------------------------------------------------------------
// Overlay surfaces
// ------------------------------------------------------------

function shellNoteWidthMenu(trigger) {
  shellMountSurface(
    `<div class="surface-popover note-width-menu" role="menu" aria-label="选择笔记页宽">${shellSurfaceHeader("笔记页宽 · 全局")}
      ${Object.entries(SHELL_NOTE_WIDTH_NAMES).map(([value, label]) => `<button class="note-width-option" type="button" role="menuitemradio" aria-checked="${value === shellNoteWidth()}" data-action="set-note-width" data-width="${value}"><span class="note-width-sample sample-${value}" aria-hidden="true"><i></i><i></i><i></i></span><span class="note-width-copy"><strong>${label}</strong><small>${esc(SHELL_NOTE_WIDTH_DESCRIPTIONS[value])}</small></span><span class="note-width-check">${value === shellNoteWidth() ? shellIcon("check") : ""}</span></button>`).join("")}
    </div>`,
    trigger,
    244,
  );
  const menu = document.querySelector(".note-width-menu");
  if (menu) menu.dataset.returnFocus = '[data-action="knowledge-width-menu"]';
  menu?.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  menu?.addEventListener("keydown", (event) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const items = [...menu.querySelectorAll("[data-width]")];
    const index = items.indexOf(document.activeElement);
    items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  }, true);
}

function renderKnowledgeDocumentActions() {
  const collection = knowledgeCollection(activeTask());
  return `<button class="button" type="button" role="menuitem" data-kn-action="switcher" data-note23-menu-label>切换笔记…</button>
    <button class="button" type="button" role="menuitem" data-kn-action="new-note">新建笔记</button>
    <button class="button" type="button" role="menuitem" data-kn-action="open-file">打开本地文件…</button>
    <button class="button" type="button" role="menuitem" data-kn-action="recent">最近打开…</button>
    ${collection.ordered.length ? `<button class="button" type="button" role="menuitemcheckbox" aria-checked="${Boolean(document.querySelector('.kn-directory')?.getClientRects().length)}" data-kn-action="directory">显示笔记目录</button>` : ''}
    <button class="button" type="button" role="menuitemcheckbox" aria-checked="${state.uiPreferences.knowledgeShowFilename}" data-action="toggle-knowledge-show-filename">显示文件名与路径</button>`;
}

function shellKnowledgeFileMenu(trigger) {
  const task = knowledgeActiveDocument();
  if (!task) {
    const menu = shellMountSurface(`<div class="surface-popover wb-more-menu" role="menu" aria-label="更多笔记操作">${renderKnowledgeDocumentActions()}</div>`,trigger,232);
    if (menu) menu.dataset.returnFocus = '[data-wb-action="more"]';
    return;
  }
  const note = task.knowledgeNote;
  const bound = Boolean(note.filePath);
  const owner=state.tasks.find(item=>item.id===state.activeTaskId);
  const member=Boolean(owner&&knowledgeDocument.taskNoteIds(owner,state.knowledgeDocuments).includes(task.id));
  const otherOwners=state.tasks.filter(item=>item.id!==owner?.id&&knowledgeDocument.taskNoteIds(item,state.knowledgeDocuments).includes(task.id));
  const membership=owner?`<div class="menu-divider"></div>
    <div class="note23-menu-label">${member?'本任务笔记':'临时打开'}</div>
    ${otherOwners.length?`<p class="knowledge-membership-copy">所属任务 · ${esc(otherOwners.map(item=>item.title||'未命名任务').join('、'))}${!member?'。加入后共用这篇笔记。':''}</p>`:''}
    <button class="button" type="button" role="menuitem" data-kn-action="membership" data-owner-task-id="${escAttr(owner.id)}" data-note-id="${escAttr(task.id)}" data-joined="${!member}" ${knowledgeMembershipBusy.has(owner.id)?'disabled':''}>${member?'移出本任务':'加入本任务'}</button>
    <p class="knowledge-membership-error" data-kn-membership-status role="alert" hidden></p>`:'';
  const savePresentation=typeof knowledgeSavePresentation==='function'?knowledgeSavePresentation(task):{menuLabel:'保存笔记',state:'saved'};
  // Phase26: a body that is not stored anywhere outside Loop can be removed into
  // 最近删除 from this same menu, exactly like the Demo's own file menu.
  const removable = String(task.notes || "").trim()
    ? '<div class="menu-divider"></div><button class="button danger-action" type="button" role="menuitem" data-recovery26="remove-note" data-task-id="' + escAttr(task.id) + '">' + shellIcon("close") + '移除软件内笔记…</button>'
    : "";
  const menu = shellMountSurface(
    `<div class="surface-popover wb-more-menu" role="menu" aria-label="更多笔记操作">
      <div class="note23-menu-label">视图</div>
      ${["edit", "source", "preview"].map(value => `<button class="button" type="button" role="menuitemradio" aria-checked="${shellKnowledgeMode() === value}" data-wb-mode="${value}">${SHELL_NOTE_MODE_NAMES[value]}</button>`).join("")}
      <div class="menu-divider"></div>
      <div class="note23-menu-label">笔记</div>
      ${renderKnowledgeDocumentActions()}
      ${membership}
      <button class="button" type="button" role="menuitem" data-kn-action="task-links" data-note-id="${escAttr(task.id)}">关联任务…</button>
      ${typeof renderKnowledgeSplitActions === 'function' ? renderKnowledgeSplitActions() : ''}
      <div class="menu-divider"></div>
      <button class="button" type="button" role="menuitem" data-wb-action="format">格式与插入…</button>
      <button class="button" type="button" role="menuitem" data-wb-action="format-document">格式化文档…</button>
      <button class="button" type="button" role="menuitemcheckbox" data-kn-action="panels" aria-checked="${Boolean(knowledgePane(task.id)?.querySelector('.kn-outline')?.getClientRects().length)}">显示大纲</button>
      <button class="button" type="button" role="menuitemcheckbox" data-kn-action="backlinks" aria-checked="${Boolean(knowledgePane(task.id)?.querySelector('.kn-backlinks')?.getClientRects().length)}">显示反向链接</button>
      ${renderShellKnowledgeWidthButton()}
      <button class="button" type="button" role="menuitem" data-action="open-knowledge-settings">全局笔记设置…</button>
      ${!state.uiPreferences.knowledgeShowFilename ? '<button class="button" type="button" role="menuitem" data-kn-action="rename-title">重命名文档标题…</button>' : ''}
      <button class="button" type="button" role="menuitem" data-kn-action="rename">${bound ? '重命名文件…' : '指定保存文件名…'}</button>
      <button class="button" type="button" role="menuitem" data-wb-action="properties">笔记属性（源码）</button>
      <div class="menu-divider"></div><div class="note23-menu-label">文件</div>
      <button class="button" type="button" role="menuitem" data-knowledge-save-label data-action="save-knowledge" data-task-id="${escAttr(task.id)}" ${savePresentation.state==='saving'?'disabled':''}>${esc(savePresentation.menuLabel)}</button>
      <button class="button" type="button" role="menuitem" data-action="save-knowledge-as" data-task-id="${escAttr(task.id)}">另存为…</button>
      ${bound ? `<button class="button" type="button" role="menuitem" data-action="${note.documentState === 'EXTERNAL_CHANGED' ? 'knowledge-conflict' : 'reload-knowledge'}" data-task-id="${escAttr(task.id)}">重新加载文件…</button>` : ""}
      <div class="menu-divider"></div>
      <div class="note23-menu-label">当前笔记</div>
      <button class="button" type="button" role="menuitem" data-action="knowledge-file-info" data-task-id="${escAttr(task.id)}">文件信息</button>
      ${bound ? `<button class="button" type="button" role="menuitem" data-action="remove-knowledge-binding" data-task-id="${escAttr(task.id)}">解除文件关联…</button>` : ""}
      ${bound && desktopKnowledgeFile?.reveal ? `<button class="button" type="button" role="menuitem" data-action="reveal-knowledge-file">${desktopPlatform === "darwin" ? "在 Finder 中显示" : "在文件夹中显示"}</button>` : ""}
      <button class="button" type="button" role="menuitem" data-action="close-knowledge-editor" data-task-id="${escAttr(task.id)}">关闭笔记</button>
      <div class="menu-divider"></div>
      <div class="note23-menu-label">导出</div>
      <button class="button" type="button" role="menuitem" data-action="export-knowledge-note" data-task-id="${escAttr(task.id)}">导出笔记…</button>
      ${window.personalTaskTrack?.taskShare ? `<button class="button" type="button" role="menuitem" data-action="share-knowledge-note" data-task-id="${escAttr(task.id)}">分享当前笔记…</button>` : ""}
      <button class="button" type="button" role="menuitem" data-action="share-task" data-task-id="${escAttr(state.activeTaskId)}">分享／导出任务…</button>
      ${removable}</div>`,
    trigger,
    232,
  );
  if(menu)menu.dataset.returnFocus=`.knowledge-pane[data-task-id="${CSS.escape(task.id)}"] [data-wb-action="more"]`;
}

/** Export a snapshot of the current body; saving a copy never rebinds the note. */
function shellKnowledgeExportNote(task) {
  if (!task) return;
  captureMountedMilkdownDrafts();
  // Exporting a snapshot is not an edit: keep the drafts in memory so the
  // exported body and the editor document stay identical and nothing is
  // written to disk behind the user's back.
  flushNodeNoteDrafts({ persist: false });
  const markdown = String(knowledgeText(task));
  // Freeze every dependency before any async rendering or file dialog.
  const notes = knowledgeNotes().map(note => ({ ...structuredClone(note), notes: String(knowledgeText(note)) }));
  const scopes = structuredClone(state.knowledgeAssetScopes || {});
  const images = structuredClone(state.attachments?.images || {});
  const noteId = task.knowledgeNote.noteId;
  const renderer = window.LoopKnowledgeEditor?.createRenderer({
    offlineExport: true,
    getNotes: () => notes, getContent: note => note.notes,
    resolveImage: (id, source) => {
      if (source.startsWith("task-image:")) return images[source.slice(11)] || "";
      try { return scopes[id]?.[source] || scopes[id]?.[decodeURIComponent(source)] || ""; } catch { return ""; }
    },
  });
  const title = typeof note23FileName === "function"
    ? note23FileName(task, { path: task.knowledgeNote?.filePath }).replace(/\.md$/i, "")
    : task.title || "未命名笔记";
  shellKnowledgeDialog("导出笔记",
    `<p class="knowledge-dialog-copy">导出打开此窗口时的笔记快照；不改变文件关联。</p><div class="export-format-row"><label for="knowledge-export-format">格式</label><select id="knowledge-export-format"><option value="md">Markdown</option><option value="html">HTML</option><option value="pdf">PDF（桌面应用）</option></select></div><p id="knowledge-export-status" role="status">正在生成导出预览…</p><article id="knowledge-export-preview" class="kn-rendered knowledge-export-preview"></article><div id="knowledge-export-issues" class="knowledge-export-issues" hidden><ul></ul><label><input type="checkbox" id="knowledge-export-incomplete">保留图表源码与缺失资源说明，继续导出</label></div><p class="knowledge-demo-boundary">HTML 与 PDF 内嵌公式字体、本地图片及静态图表，可离线阅读。Markdown 保留原文与相对附件路径（Loop 内的图片会内嵌），如需独立分享请连同附件目录一起复制。${knowledgeLocalAttachmentCount(markdown)?`<br>本笔记引用了 ${knowledgeLocalAttachmentCount(markdown)} 个本地附件，Markdown 导出只保留它们的相对路径。`:''}</p><p class="error" id="knowledge-export-error" role="alert" hidden></p><button class="button" id="knowledge-export-retry" hidden>重新生成预览</button>`,
    '<button class="button" data-action="close-dialog">取消</button><button class="button primary" id="knowledge-export-download">导出</button>', 680);
  const button = document.querySelector("#knowledge-export-download");
  const dialog = button.closest('[role="dialog"]');
  const formatSelect = dialog.querySelector("#knowledge-export-format");
  const error = dialog.querySelector("#knowledge-export-error");
  const status = dialog.querySelector("#knowledge-export-status");
  const issues = dialog.querySelector("#knowledge-export-issues");
  const allowIncomplete = dialog.querySelector("#knowledge-export-incomplete");
  const retry = dialog.querySelector("#knowledge-export-retry");
  let prepared = null, preparing = false, exporting = false, controller;
  const update = () => { button.disabled = exporting || (formatSelect.value !== "md" && (!prepared || preparing || (prepared.issues.length > 0 && !allowIncomplete.checked))); };
  const observer = new MutationObserver(() => { if (!button.isConnected) { controller?.abort(); observer.disconnect(); } });
  observer.observe(shellOverlay(), { childList: true, subtree: true });
  async function prepare() {
    controller?.abort(); controller = new AbortController();
    prepared = null; preparing = true; allowIncomplete.checked = false;
    error.hidden = true; retry.hidden = true; issues.hidden = true;
    status.textContent = "正在生成导出预览…"; update();
    try {
      if (!renderer) throw new Error("笔记渲染器尚未就绪，请关闭窗口后重试。");
      const result = await renderer.exportStatic(markdown, { noteId }, { signal: controller.signal });
      if (!button.isConnected) return;
      prepared = result;
      dialog.querySelector("#knowledge-export-preview").innerHTML = result.html;
      issues.hidden = result.issues.length === 0;
      issues.querySelector("ul").innerHTML = result.issues.map(issue => `<li>${esc(issue)}</li>`).join("");
      retry.hidden = result.issues.length === 0;
      status.textContent = result.issues.length ? "部分内容未能完整渲染，请检查后选择重试或继续。" : "预览已就绪，HTML 与 PDF 使用相同内容。";
    } catch (failure) {
      if (failure.name === "AbortError" || !button.isConnected) return;
      error.textContent = failure.message || "预览生成失败，请重试。"; error.hidden = false; retry.hidden = false;
      status.textContent = "预览未完成；仍可导出 Markdown 原文。";
    } finally { preparing = false; update(); }
  }
  retry.addEventListener("click", () => void prepare());
  allowIncomplete.addEventListener("change", update); formatSelect.addEventListener("change", update);
  void prepare();
  button?.addEventListener("click", async () => {
    if (button.disabled || exporting) return;
    const format = formatSelect.value;
    exporting = true; update();
    if (error) error.hidden = true;
    try {
      if (!desktopExport?.taskDocument) throw new Error("请在桌面应用中导出笔记。");
      const incomplete = format !== "md" && prepared.issues.length > 0;
      const portable = format === "md" ? knowledgePortableMarkdown(markdown, images) : markdown;
      const result = await desktopExport.taskDocument({ taskTitle: title, documentKind: "note", format, markdown: portable, html: prepared?.html || "" });
      if (result?.canceled) return;
      if (!result?.filePath) throw new Error("文件未导出，请重试。");
      if (button.isConnected) shellCloseOverlay();
      shellToast(incomplete ? "已导出，包含保留的源码或缺失资源说明" : "笔记已导出");
    } catch (failure) {
      if (error) { error.textContent = (failure?.message || "导出失败，请重试。").replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""); error.hidden = false; }
    } finally {
      exporting = false; update();
    }
  });
}

function shellKnowledgeDialog(title, body, footer = "", width = 520, returnFocus = "[data-action='knowledge-file-menu']") {
  const overlay = shellOverlay();
  overlay.innerHTML = `<div class="dialog-backdrop" data-return-focus="${escAttr(returnFocus)}">
    <section class="dialog knowledge-dialog" role="dialog" aria-modal="true" aria-labelledby="knowledge-dialog-title" style="width:min(${width}px, calc(100vw - 48px))">
      <div class="dialog-head"><h2 id="knowledge-dialog-title">${esc(title)}</h2><button class="icon-button" type="button" data-action="close-dialog" aria-label="关闭">${shellIcon("close")}</button></div>
      ${body}
      ${footer ? `<footer>${footer}</footer>` : ""}
    </section>
  </div>`;
  const heading = document.querySelector("#knowledge-dialog-title");
  heading?.setAttribute("tabindex", "-1");
  heading?.focus();
}

function shellKnowledgeFileInfo(task) {
  const note = task.knowledgeNote || {};
  const rows = [
    ["文件路径", note.filePath || "尚未关联"],
    ["文档状态", SHELL_KNOWLEDGE_STATE_LABELS[note.documentState] || "草稿"],
    ["笔记标识", note.noteId || "—"],
    ["最近保存", note.updatedAt ? new Date(note.updatedAt).toLocaleString("zh-CN") : "—"],
    ["内容版本", note.lastSavedHash ? String(note.lastSavedHash).slice(0, 16) : "—"],
    ["表格列宽", Array.isArray(note.tableColumnWidths) && note.tableColumnWidths.length ? note.tableColumnWidths.join(" · ") : "默认"],
  ];
  shellKnowledgeDialog(
    "文件信息",
    `<div class="knowledge-file-info">${rows.map(([label, value]) => `<div class="knowledge-file-list"><span>${esc(label)}</span><span title="${escAttr(String(value))}">${esc(String(value))}</span></div>`).join("")}</div><p class="knowledge-dialog-copy">外部绑定的 Markdown 文件由 Loop 原子写入；附件图片保存在同一目录的 attachments 中，需要另行备份。</p>`,
    '<button class="button" type="button" data-action="close-dialog" autofocus>关闭</button>',
    520,
  );
  document.querySelector("#overlay [autofocus]")?.focus();
}

const shellKnowledgeConflictOperations = new Set();

async function shellRunKnowledgeConflictAction(data, operation) {
  const surface = shellOverlay()?.querySelector("[data-knowledge-conflict]");
  const task = knowledgeAllDocuments().find(item => item.id === data.taskId);
  const noteId = task?.knowledgeNote?.noteId;
  if (!surface || surface.dataset.taskId !== data.taskId || surface.dataset.noteId !== noteId) {
    if (data.action === "reload-knowledge") shellCloseOverlay({ restoreFocus: false });
    const result = await operation();
    if (data.action === "reload-knowledge") {
      if (result?.success) shellToast("已重新加载文件");
      else if (!result?.canceled) showWorkspaceError(result?.message || "重新加载失败，请重试。");
    }
    if (!result?.canceled) render();
    return result;
  }
  const status = surface.querySelector("[data-conflict-status]");
  const error = surface.querySelector("[data-conflict-error]");
  if (shellKnowledgeConflictOperations.has(noteId)) {
    error.textContent = "正在处理这篇笔记，请等待操作完成。";
    return { success: false, code: "CONFLICT_OPERATION_BUSY" };
  }
  shellKnowledgeConflictOperations.add(noteId);
  const buttons = [...surface.querySelectorAll("footer button[data-task-id]")];
  const selected = buttons.find(button => button === document.activeElement);
  buttons.forEach(button => { button.disabled = true; });
  surface.setAttribute("aria-busy", "true");
  status.textContent = data.action === "reload-knowledge" ? "正在重新加载…" : "正在保存…";
  error.textContent = "";
  let result;
  try { result = await operation(); }
  catch (failure) { result = { success: false, message: failure?.message || "操作失败，请重试或另存为。" }; }
  finally {
    shellKnowledgeConflictOperations.delete(noteId);
    buttons.forEach(button => { button.disabled = false; });
    surface.removeAttribute("aria-busy");
    status.textContent = "";
  }
  // #overlay is independent of render(). A late receipt must never dismiss a
  // newer dialog, act on another note, or move focus away from that note.
  const ownsSurface = surface.isConnected && shellOverlay()?.querySelector("[data-knowledge-conflict]") === surface &&
    (knowledgeActiveDocument()?.id === task.id || (typeof knowledgePane === "function" && knowledgePane(task.id))) &&
    (state.taskPane === "notes" || typeof resourceWorkbenchVisible === "function" && resourceWorkbenchVisible()) &&
    knowledgeHasDocument(task) && task.knowledgeNote.noteId === noteId;
  let closed = false;
  if (ownsSurface && result?.success === true && task.knowledgeNote.documentState !== "EXTERNAL_CHANGED") {
    shellCloseOverlay({ restoreFocus: false });
    closed = true;
  } else if (ownsSurface && !result?.canceled) {
    error.textContent = result?.success === true
      ? "文件再次发生变化，请核对最新内容并重新选择。"
      : result?.message || "操作未完成，当前草稿仍保留，请重试或另存为。";
    const previews = surface.querySelectorAll(".knowledge-version-grid pre");
    previews[0].textContent = String(task.notes || "").slice(0, 600);
    previews[1].textContent = String(knowledgeExternalSnapshots.get(noteId)?.content ?? "文件暂时不可用，请重试读取。").slice(0, 600);
  }
  if (!result?.canceled) render();
  if (closed && !shellOverlay()?.firstElementChild && task.knowledgeNote.noteId === noteId) {
    const active = knowledgeActiveDocument();
    const entry = typeof knowledgeCurrentEntry === "function" ? knowledgeCurrentEntry(active?.id) : null;
    if (entry?.view?.dom?.isConnected && entry.mode !== "preview") entry.view.focus();
    else {
      const pane = typeof knowledgePane === "function" ? knowledgePane(active?.id) : document;
      pane?.querySelector('[data-action="knowledge-file-menu"]')?.focus({ preventScroll: true });
    }
  } else if (ownsSurface && !closed) {
    selected?.focus({ preventScroll: true });
  }
  return result;
}

function shellKnowledgeConflict(task) {
  if (task?.knowledgeNote?.documentState !== "EXTERNAL_CHANGED") return;
  const note = task.knowledgeNote;
  const snapshot = knowledgeExternalSnapshots.get(note.noteId);
  if (snapshot && typeof knowledgePresentedConflicts !== "undefined") knowledgePresentedConflicts.set(task, snapshot.lastSavedHash);
  shellKnowledgeDialog(
    "笔记文件已在外部修改",
    `<p class="knowledge-dialog-copy">「${esc(LoopKnowledgeCore.noteTitle(task))}」可以重新加载磁盘上的版本，或把当前内容另存为新文件。</p>
     <div class="knowledge-version-grid">
       <section><h3>当前笔记</h3><p>${note.dirty ? "含未保存的修改" : "原先打开的版本"}</p><pre>${esc(String(task.notes || "").slice(0, 600))}</pre></section>
       <section><h3>磁盘上的文件</h3><p>${esc(note.filePath)}</p><pre>${esc(String(snapshot?.content ?? "重新加载后可查看。").slice(0, 600))}</pre></section>
     </div>
     <p class="knowledge-dialog-copy" role="status" data-conflict-status></p>
     <p class="knowledge-dialog-copy" role="alert" data-conflict-error></p>`,
    `<button class="button" type="button" data-action="close-dialog" autofocus>取消</button>
     <button class="button" type="button" data-action="save-knowledge-as" data-task-id="${escAttr(task.id)}">另存当前内容</button>
     <button class="button primary" type="button" data-action="reload-knowledge" data-task-id="${escAttr(task.id)}">重新加载文件</button>`,
    560, `.knowledge-pane[data-task-id="${CSS.escape(task.id)}"] [data-action="knowledge-conflict"]`,
  );
  const surface = shellOverlay().querySelector(".knowledge-dialog");
  surface.dataset.knowledgeConflict = id("knowledge-conflict");
  surface.dataset.taskId = task.id;
  surface.dataset.noteId = note.noteId;
  document.querySelector("#overlay [autofocus]")?.focus();
}

// ------------------------------------------------------------
// Binding
// ------------------------------------------------------------

function shellKnowledgeSyncStats(task) {
  const pane = document.querySelector(".knowledge-pane[data-task-id]");
  if (!pane || pane.dataset.taskId !== String(task.id)) return;
  const stats = markdownStats(task.notes);
  const target = pane.querySelector("[data-note-stats]");
  if (target) target.textContent = `${stats.characters} 字 · ${stats.lines} 行`;
  const recovery = pane.querySelector("[data-note-recovery]");
  if (recovery) recovery.textContent = shellKnowledgeRecoveryText(task);
}

// ------------------------------------------------------------
// Formatting
//
// Ported from the Demo's formatKnowledge / formatKnowledgeSource /
// showKnowledgeLink (loop-knowledge-phase9-refinement.js:183-206). Two things
// matter here and were missing before:
//   1. the toolbar must not steal focus on mousedown, otherwise the editor
//      selection is gone before the command runs;
//   2. a command that cannot apply must say so instead of failing silently.
// ------------------------------------------------------------

function shellToast(message, record) {
  const link = record?.id
    ? `<button type="button" data-action="open-toast-record" data-task-id="${escAttr(record.id)}">查看任务${shellIcon("arrow")}</button>`
    : "";
  showWorkspaceFeedback(message, link);
}

function shellKnowledgeEditorEntry() {
  const entry = typeof milkdownEditors !== "undefined" ? milkdownEditors.get(noteDraftKey(knowledgeActiveDocument()?.id, "")) : null;
  return entry?.instance || null;
}

function shellApplyNoteFormat(action, value) {
  if (window.LoopKnowledgeEditor && shellKnowledgeEditorEntry()?.view) return shellKnowledgeEditorEntry().format(action, value);
  if (shellKnowledgeMode() === "source") return shellFormatKnowledgeSource(action, value);
  const instance = shellKnowledgeEditorEntry();
  if (!instance?.format) return false;
  const applied = instance.format(action, value);
  if (!applied) shellToast("当前光标位置不能应用该格式，请选择正文段落。");
  shellRefreshNoteFormatState();
  return applied;
}

/** Markdown-mode formatter, ported from the Demo's formatKnowledgeSource. */
function shellFormatKnowledgeSource(action, value) {
  const input = document.querySelector("#knowledge-source");
  if (!input) return false;
  let start = input.selectionStart;
  let end = input.selectionEnd;
  const text = input.value.slice(start, end);
  let replacement = "";
  let selectFrom = 0;
  let selectTo = 0;
  const wraps = { bold: "**", italic: "*", strike: "~~", inline: "`" };
  if (wraps[action]) {
    const token = wraps[action];
    const body = text || "文字";
    const around = input.value.slice(start - token.length, start) === token
      && input.value.slice(end, end + token.length) === token
      && (action !== "italic" || (input.value[start - 2] !== "*" && input.value[end + 1] !== "*"));
    if (around) {
      start -= token.length;
      end += token.length;
      replacement = body;
      selectTo = body.length;
    } else {
      replacement = token + body + token;
      selectFrom = token.length;
      selectTo = selectFrom + body.length;
    }
  } else if (action === "link") {
    const body = text || value;
    replacement = `[${body}](${value})`;
    selectFrom = 1;
    selectTo = 1 + body.length;
  } else if (["heading", "bullet", "ordered", "task", "quote"].includes(action)) {
    start = input.value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const next = input.value.indexOf("\n", end);
    end = next < 0 ? input.value.length : next;
    replacement = input.value.slice(start, end).split("\n").map((line, index) => {
      const clean = line.replace(/^\s*(?:#{1,6}\s+|[-*]\s+(?:\[[ x]\]\s+)?|\d+\.\s+|>\s*)/, "");
      const prefix = action === "heading"
        ? "#".repeat(Number(value)) + (Number(value) ? " " : "")
        : action === "ordered" ? `${index + 1}. `
          : action === "task" ? "- [ ] "
            : action === "quote" ? "> " : "- ";
      return prefix + clean;
    }).join("\n");
    selectTo = replacement.length;
  } else {
    const blocks = {
      code: `\`\`\`text\n${text || "代码或命令"}\n\`\`\``,
      diagram: "```mermaid\nflowchart LR\n  A[开始] --> B[处理]\n  B --> C[完成]\n```",
      table: "| 项目 | 验证依据 |\n| --- | --- |\n| 待补充 | 待补充 |",
      rule: "---",
      image: value,
    };
    replacement = `\n\n${blocks[action] || ""}\n\n`;
    selectTo = replacement.length;
  }
  input.setRangeText(replacement, start, end, "end");
  input.focus();
  input.setSelectionRange(start + selectFrom, start + selectTo);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

/** Link insertion asks for the URL first, like the Demo, and restores the selection. */
function shellKnowledgeLink(trigger) {
  const instance = shellKnowledgeEditorEntry();
  const source = document.querySelector("#knowledge-source");
  const selection = instance?.getSelection ? instance.getSelection() : null;
  const range = source ? { start: source.selectionStart, end: source.selectionEnd } : null;
  const surface = shellMountSurface(
    `<div class="surface-popover note-link-popover">${shellSurfaceHeader("添加链接")}
      <label for="note-link-url">链接地址</label>
      <input id="note-link-url" type="url" placeholder="https://" />
      <p class="knowledge-inline-error" id="note-link-error" role="alert"></p>
      <button class="button primary" type="button" id="note-link-apply">插入链接</button>
    </div>`,
    trigger,
    280,
  );
  const input = surface?.querySelector("#note-link-url");
  const error = surface?.querySelector("#note-link-error");
  if (input) input.value = instance?.selectedLink?.()?.href || "";
  input?.focus();
  const apply = () => {
    const url = input.value.trim();
    if (!/^(https?:\/\/|mailto:)/i.test(url) || /[\s<>[\]]/.test(url)) {
      error.textContent = "请输入有效的 https、http 或邮箱链接。";
      return;
    }
    shellCloseOverlay({ restoreFocus: false });
    if (selection && instance?.restoreSelection) instance.restoreSelection(selection);
    if (range && source) source.setSelectionRange(range.start, range.end);
    shellApplyNoteFormat("link", url);
  };
  surface?.querySelector("#note-link-apply")?.addEventListener("click", apply);
  input?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    apply();
  });
}

function shellRefreshNoteFormatState() {
  const instance = shellKnowledgeEditorEntry();
  if (!instance?.getFormatState) return;
  const active = instance.getFormatState();
  document.querySelectorAll("[data-format]").forEach((button) => {
    const name = button.dataset.format;
    if (button.hasAttribute("aria-pressed")) button.setAttribute("aria-pressed", String(Boolean(active[name])));
    if (name === "undo" || name === "redo") button.disabled = !active[name];
  });
  const select = document.querySelector(".note-heading-select");
  if (select) select.value = active.heading || "0";
}

function shellBindKnowledge() {
  if (typeof document.addEventListener === "function" && !window.__loopKnowledgeKeysBound) {
    window.__loopKnowledgeKeysBound = true;
    // Without this the toolbar button steals focus and the editor selection is
    // already gone when the command runs (port of the Demo's line 226).
    document.addEventListener("mousedown", (event) => {
      if (event.target.closest?.(".knowledge-tool")) event.preventDefault();
    });
    document.addEventListener("keydown", (event) => {
      if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      const resource = typeof resourceWorkbenchVisible === "function" && resourceWorkbenchVisible()
        && (state.knowledgeOpen || event.target?.closest?.("[data-resource-workbench]"));
      if (state.taskPane !== "notes" && !resource) return;
      if (shellOverlayIsOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (resource) {
        const item = resourceDescriptor(resourceVisibleKey());
        const note = resourceWorkbenchNote();
        if (event.shiftKey && note) {
          if (note.knowledgeNote.filePath && typeof moveKnowledgeTask === "function") void moveKnowledgeTask(note.id);
          else void saveKnowledgeTask(note.id, { saveAs: true });
        } else if (item?.local) void saveWorkbenchFile(item.key);
        else if (note?.knowledgeNote.filePath) void saveKnowledgeTask(note.id);
        else if (note) void knowledgeAutoSave(note.id);
      } else void saveKnowledgeTask(knowledgeActiveDocument()?.id, { saveAs: event.shiftKey });
    }, true);
  }
  const source = document.querySelector("#knowledge-source");
  if (source && bindRenderElement(source, "knowledge-source")) {
    const task = knowledgeAllDocuments().find((item) => item.id === source.dataset.taskId);
    if (task) {
      source.addEventListener("input", () => {
        updateNodeNoteDraft(task.id, "", source.value);
        shellKnowledgeSyncStats({ ...task, notes: source.value });
      });
      source.addEventListener("keydown", (event) => {
        if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
        event.preventDefault();
        void saveKnowledgeTask(task.id, { saveAs: false });
      });
    }
  }
  const select = document.querySelector(".note-heading-select");
  if (bindRenderElement(select, "note-heading")) select.addEventListener("change", () => {
    shellApplyNoteFormat("heading", Number(select.value) || 0);
  });
  shellRefreshNoteFormatState();
}

function knowledgeShowDraftPrompt(taskId, mode) {
  const active = document.activeElement;
  knowledgeDraftReturnAction = mode === 'close-editor' ? 'knowledge-file-menu' : active?.dataset?.action || '';
  shellCloseOverlay({restoreFocus:false});
  state.knowledgeDraftPrompt = {taskId, mode};
  render();
}
let knowledgeDraftReturnAction = '';
function knowledgeCancelDraftPrompt() {
  state.knowledgeDraftPrompt = null;
  render();
  const trigger = knowledgeDraftReturnAction && document.querySelector(`[data-action="${CSS.escape(knowledgeDraftReturnAction)}"]`);
  if(trigger)trigger.focus({preventScroll:true});
  else shellKnowledgeEditorEntry()?.view?.focus();
}
function knowledgeBindDraftPrompt() {
  const dialog = document.querySelector('.knowledge-draft-dialog');
  if (!dialog) return;
  document.querySelector('.app')?.setAttribute('inert', '');
  dialog.focus({preventScroll:true});
}
window.addEventListener('keydown', event => {
  const dialog = document.querySelector('.knowledge-draft-dialog');
  if (!dialog || event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();event.stopImmediatePropagation();knowledgeCancelDraftPrompt();
  } else if (event.key === 'Tab') {
    const buttons = [...dialog.querySelectorAll('button:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement);
    if(index < 0 || (!event.shiftKey && index === buttons.length-1) || (event.shiftKey && index === 0)) {
      event.preventDefault();buttons[event.shiftKey ? buttons.length-1 : 0]?.focus();
    }
  }
}, true);

// Markdown export stays the note's own text: only images Loop itself manages
// (task-image:) are inlined. Local relative attachments keep their path, so the
// export is byte-identical to the source and the dialog says what that means.
function knowledgePortableMarkdown(markdown, images) {
  let result=markdown;
  for(const ref of LoopKnowledgeCore.imageReferences(markdown).reverse()){
    if(!ref.url.startsWith('task-image:'))continue;
    const data=images[ref.url.slice(11)];
    if(!/^data:image\//.test(data||''))throw new Error('图片资源缺失，请恢复图片后重新导出。');
    result=result.slice(0,ref.from)+data+result.slice(ref.to);
  }
  return result;
}
// Relative images that live next to the note: Markdown export keeps their path.
function knowledgeLocalAttachmentCount(markdown) {
  return new Set(LoopKnowledgeCore.imageReferences(markdown)
    .map(ref=>ref.url)
    .filter(url=>!/^[a-z][a-z0-9+.-]*:/i.test(url)&&!url.startsWith('/'))).size;
}
