(function exposeKnowledgeDocument(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.KnowledgeDocument = api;
})(typeof globalThis === "object" ? globalThis : this, () => {
  const DOCUMENT_STATES = Object.freeze([
    "DRAFT",
    "SAVED",
    "DIRTY",
    "EXTERNAL_CHANGED",
    "FILE_MISSING",
    "READ_ONLY",
  ]);
  const DOCUMENT_STATE_SET = new Set(DOCUMENT_STATES);

  function normalizeText(value) {
    return typeof value === "string" ? value : value == null ? "" : String(value);
  }

  function normalizeNullableText(value) {
    const text = normalizeText(value).trim();
    return text || null;
  }

  function normalizeNonNegativeNumber(value, fallback = null) {
    if (value === null || value === undefined || value === "") return fallback;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
  }

  function normalizeTimestamp(value, fallback = "") {
    if (!value) return fallback;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : fallback;
  }

  function normalizeHash(value) {
    const hash = normalizeText(value).trim();
    return hash || null;
  }

  function normalizePosition(value, keys) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const result = {};
    keys.forEach((key) => {
      const number = normalizeNonNegativeNumber(value[key]);
      if (number !== null) result[key] = number;
    });
    return Object.keys(result).length ? result : null;
  }

  function normalizeTableColumnWidths(value) {
    if (!Array.isArray(value)) return [];
    const tables = value.slice(0, 64).map((table) => {
      if (!Array.isArray(table) || table.length < 1 || table.length > 128) return [];
      const widths = table.map((width) => Math.round(Number(width)));
      return widths.every((width) => Number.isFinite(width) && width >= 80 && width <= 1600) ? widths : [];
    });
    while (tables.length && tables[tables.length - 1].length === 0) tables.pop();
    return tables;
  }

  function normalizeTableRowHeights(value) {
    if (!Array.isArray(value)) return [];
    const tables = value.slice(0, 64).map((table) => {
      if (!Array.isArray(table) || table.length > 50000) return [];
      return table.map((height) => {
        const number = Math.round(Number(height));
        return Number.isFinite(number) && number >= 42 && number <= 4096 ? number : 0;
      });
    });
    while (tables.length && !tables[tables.length - 1].some(Boolean)) tables.pop();
    return tables;
  }

  function normalizeDocumentState(value, fallback = "DRAFT") {
    return DOCUMENT_STATE_SET.has(value) ? value : fallback;
  }

  function canonicalFilePath(value, platform = "") {
    let normalized = normalizeText(value).trim().replaceAll("\\", "/").replace(/\/+/g, "/");
    if (!normalized) return "";
    normalized = normalized.replace(/\/\.\//g, "/").replace(/\/+$/g, "");
    return platform === "win32" ? normalized.toLowerCase() : normalized;
  }

  function inferDocumentState(raw, filePath) {
    if (!filePath) return "DRAFT";
    if (DOCUMENT_STATE_SET.has(raw.documentState)) return raw.documentState;
    return raw.dirty ? "DIRTY" : "SAVED";
  }

  function createKnowledgeNoteMetadata({
    noteId,
    taskId,
    title,
    createdAt = "",
    updatedAt = createdAt,
  } = {}) {
    return {
      noteId: normalizeText(noteId).trim() || normalizeText(taskId).trim(),
      taskId: normalizeText(taskId).trim(),
      title: normalizeText(title),
      aliases: [],
      isDeleted: false,
      filePath: null,
      documentState: "DRAFT",
      dirty: false,
      lastSavedHash: null,
      lastSavedMtime: null,
      encoding: "UTF-8",
      lineEnding: "LF",
      cursorPosition: null,
      scrollPosition: null,
      tableColumnWidths: [],
      tableRowHeights: [],
      createdAt: normalizeTimestamp(createdAt),
      updatedAt: normalizeTimestamp(updatedAt, normalizeTimestamp(createdAt)),
      lastOpenedAt: null,
    };
  }

  function normalizeKnowledgeNote(value, { taskId = "", title = "", createdAt = "", updatedAt = "" } = {}) {
    const raw = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const normalizedTaskId = normalizeText(raw.taskId || taskId).trim();
    const filePath = normalizeNullableText(raw.filePath);
    const state = inferDocumentState(raw, filePath);
    const dirty = state === "SAVED" ? false
      : state === "DIRTY" ? true
      : typeof raw.dirty === "boolean" ? raw.dirty : state !== "DRAFT";
    const fallback = createKnowledgeNoteMetadata({
      noteId: raw.noteId || normalizedTaskId,
      taskId: normalizedTaskId,
      title: raw.title ?? title,
      createdAt: raw.createdAt || createdAt,
      updatedAt: raw.updatedAt || updatedAt || createdAt,
    });

    return {
      ...fallback,
      noteId: normalizeText(raw.noteId || fallback.noteId).trim() || normalizedTaskId,
      taskId: normalizedTaskId,
      title: normalizeText(raw.title ?? title),
      aliases: Array.isArray(raw.aliases) ? [...new Set(raw.aliases.filter((v) => typeof v === "string" && v.trim()))] : [],
      isDeleted: raw.isDeleted === true,
      filePath,
      documentState: normalizeDocumentState(state),
      dirty,
      lastSavedHash: normalizeHash(raw.lastSavedHash),
      lastSavedMtime: normalizeNonNegativeNumber(raw.lastSavedMtime),
      encoding: normalizeText(raw.encoding).trim() || "UTF-8",
      lineEnding: raw.lineEnding === "CRLF" ? "CRLF" : "LF",
      cursorPosition: normalizePosition(raw.cursorPosition, ["start", "end"]),
      scrollPosition: normalizePosition(raw.scrollPosition, ["top", "left"]),
      tableColumnWidths: normalizeTableColumnWidths(raw.tableColumnWidths),
      tableRowHeights: normalizeTableRowHeights(raw.tableRowHeights),
      createdAt: normalizeTimestamp(raw.createdAt, fallback.createdAt),
      updatedAt: normalizeTimestamp(raw.updatedAt, fallback.updatedAt),
      lastOpenedAt: normalizeTimestamp(raw.lastOpenedAt, "") || null,
    };
  }

  function createDocumentSession(options = {}) {
    return normalizeKnowledgeNote(
      createKnowledgeNoteMetadata(options),
      options,
    );
  }

  function updateDocumentTitle(session, title) {
    const next = normalizeKnowledgeNote(session);
    const previous = next.title;
    next.title = normalizeText(title);
    if (previous && previous !== next.title) next.aliases = [...new Set([...next.aliases, previous])];
    return next;
  }

  function updateTableColumnWidths(session, tableColumnWidths) {
    const next = normalizeKnowledgeNote(session);
    next.tableColumnWidths = normalizeTableColumnWidths(tableColumnWidths);
    return next;
  }

  function updateTableRowHeights(session, tableRowHeights) {
    const next = normalizeKnowledgeNote(session);
    next.tableRowHeights = normalizeTableRowHeights(tableRowHeights);
    return next;
  }

  function markDocumentEdited(session) {
    const next = normalizeKnowledgeNote(session);
    next.dirty = true;
    next.isDeleted = false;
    if (next.documentState === "SAVED") next.documentState = "DIRTY";
    return next;
  }

  function markDocumentSaved(session, {
    filePath,
    lastSavedHash,
    lastSavedMtime,
    encoding,
    lineEnding,
  } = {}) {
    const next = normalizeKnowledgeNote(session);
    const boundPath = normalizeNullableText(filePath) || next.filePath;
    if (!boundPath) return next;
    next.filePath = boundPath;
    next.documentState = "SAVED";
    next.dirty = false;
    if (lastSavedHash !== undefined) next.lastSavedHash = normalizeHash(lastSavedHash);
    if (lastSavedMtime !== undefined) next.lastSavedMtime = normalizeNonNegativeNumber(lastSavedMtime);
    if (encoding !== undefined) next.encoding = normalizeText(encoding).trim() || "UTF-8";
    if (lineEnding !== undefined) next.lineEnding = lineEnding === "CRLF" ? "CRLF" : "LF";
    return next;
  }

  function markDocumentExternalChanged(session) {
    const next = normalizeKnowledgeNote(session);
    next.documentState = "EXTERNAL_CHANGED";
    return next;
  }

  function markDocumentFileMissing(session) {
    const next = normalizeKnowledgeNote(session);
    next.documentState = "FILE_MISSING";
    return next;
  }

  function markDocumentReadOnly(session) {
    const next = normalizeKnowledgeNote(session);
    next.documentState = "READ_ONLY";
    return next;
  }

  // Additional notes live independently of tasks; old task.notes records keep
  // their identity and continue through the same editor/file/recovery pipeline.
  function normalizeDocuments(value, tasks = []) {
    const seen = new Set(tasks.map(task => task.id));
    return (Array.isArray(value) ? value : []).filter(record => {
      if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id.trim() || seen.has(record.id)) return false;
      seen.add(record.id); return true;
    }).map(record => {
      const createdAt = normalizeTimestamp(record.createdAt, new Date().toISOString());
      const title = normalizeText(record.title) || '未命名笔记';
      return { id: record.id, title, notes: normalizeText(record.notes), creatorTaskId: normalizeText(record.creatorTaskId),
        ...(record.sourceNodeId ? { sourceNodeId: normalizeText(record.sourceNodeId) } : {}),
        ...(Array.isArray(record.sharedAssets) ? { sharedAssets: record.sharedAssets } : {}),
        createdAt, updatedAt: normalizeTimestamp(record.updatedAt, createdAt),
        knowledgeNote: normalizeKnowledgeNote(record.knowledgeNote, {taskId:record.id,title,createdAt}) };
    });
  }

  function normalizeNoteLinks(value) {
    return [...new Set((Array.isArray(value) ? value : []).filter(id => typeof id === 'string' && id.trim()))];
  }

  function taskNoteIds(task, documents = []) {
    if (!task?.id) return [];
    if (Object.hasOwn(task, 'knowledgeNoteIds')) return normalizeNoteLinks(task.knowledgeNoteIds);
    // Migrate provenance once. An explicit empty list stays empty after restart.
    const legacyText = task.notes ?? (typeof task.knowledgeNote === 'string' ? task.knowledgeNote : '');
    const main = normalizeText(legacyText).trim() || task.knowledgeNote?.filePath ? [task.id] : [];
    return normalizeNoteLinks([...main, ...documents.filter(note => note?.creatorTaskId === task.id).map(note => note.id)]);
  }

  // A split partitions the existing task tab list; it never owns another copy
  // of a document. Legacy splits put every other tab beside the left document.
  function normalizeSplitLayout(value, tabs) {
    if (!value || typeof value !== 'object') return null;
    const grouped = Array.isArray(value.leftTabs) && Array.isArray(value.rightTabs);
    if (!grouped && (value.leftId === value.rightId || !tabs.includes(value.leftId) || !tabs.includes(value.rightId))) return null;
    const leftTabs = normalizeNoteLinks(grouped ? value.leftTabs : tabs.filter(id => id !== value.rightId)).filter(id => tabs.includes(id));
    const rightTabs = normalizeNoteLinks(grouped ? value.rightTabs : [value.rightId]).filter(id => tabs.includes(id) && !leftTabs.includes(id));
    for (const id of tabs) if (!leftTabs.includes(id) && !rightTabs.includes(id)) leftTabs.push(id);
    if (!leftTabs.length || !rightTabs.length) return null;
    const mode = value => ['edit', 'source', 'preview'].includes(value) ? value : 'edit';
    return {leftId:leftTabs.includes(value.leftId)?value.leftId:leftTabs.at(-1),rightId:rightTabs.includes(value.rightId)?value.rightId:rightTabs.at(-1),
      active:value.active==='right'?'right':'left',ratio:Math.max(.26,Math.min(.74,Number(value.ratio)||.5)),
      leftMode:mode(value.leftMode),rightMode:mode(value.rightMode),leftTabs,rightTabs};
  }

  function normalizeWorkspace(value, tasks = [], documents = []) {
    const source = value && typeof value === 'object' ? value : {};
    const live = new Set([...tasks.filter(note => note.notes?.trim() || note.knowledgeNote?.filePath), ...documents]
      .filter(note => !note.knowledgeNote?.isDeleted).map(note => note.id));
    const lastByTask = {};
    for (const task of tasks) {
      const remembered = source.lastByTask?.[task.id];
      if (remembered === '' || live.has(remembered)) lastByTask[task.id] = remembered;
      else if (live.has(task.activeKnowledgeId)) lastByTask[task.id] = task.activeKnowledgeId;
      else if (live.has(task.id)) lastByTask[task.id] = task.id;
    }
    const tabsByTask = {};
    for (const task of tasks) {
      // Old sessions had one global tab list. Keep each task's last document
      // and retain every old tab in Recents, without copying tabs across tasks.
      if (Array.isArray(source.tabsByTask?.[task.id])) tabsByTask[task.id] = normalizeNoteLinks(source.tabsByTask[task.id]).filter(id => live.has(id));
      else if (Object.hasOwn(lastByTask, task.id)) tabsByTask[task.id] = lastByTask[task.id] ? [lastByTask[task.id]] : [];
    }
    const taskId = tasks.some(task => task.id === source.taskId) ? source.taskId : '';
    const openIds = tabsByTask[taskId]?.slice() || [];
    let activeId = live.has(source.activeId) && openIds.includes(source.activeId) ? source.activeId : openIds.at(-1) || '';
    const saveDirectoriesByTask=Object.fromEntries(tasks.filter(task=>typeof source.saveDirectoriesByTask?.[task.id]==='string'&&source.saveDirectoriesByTask[task.id].trim()).map(task=>[task.id,source.saveDirectoriesByTask[task.id]]));
    const splitsByTask = {};
    for (const task of tasks) {
      const split = source.splitsByTask?.[task.id], tabs = tabsByTask[task.id] || [];
      const layout = normalizeSplitLayout(split, tabs);
      if (layout) { splitsByTask[task.id] = layout; lastByTask[task.id] = layout[layout.active+'Id']; }
    }
    if (splitsByTask[taskId]) { activeId = splitsByTask[taskId][splitsByTask[taskId].active+'Id']; lastByTask[taskId] = activeId; }
    return {openIds, activeId, saveDirectoriesByTask, recentIds: normalizeNoteLinks([...(Array.isArray(source.recentIds)?source.recentIds:[]),...(Array.isArray(source.openIds)?source.openIds:[]),...openIds]).filter(id => live.has(id)).slice(0, 40),
      taskId, lastByTask, tabsByTask, ...(Object.keys(splitsByTask).length ? {splitsByTask} : {}), resourceOpenMode:source.resourceOpenMode==='external'?'external':'internal', visible: source.visible === true};
  }

  return Object.freeze({
    normalizeDocuments,
    normalizeNoteLinks,
    taskNoteIds,
    normalizeSplitLayout,
    normalizeWorkspace,
    DOCUMENT_STATES,
    imageReferences: typeof module === "object" && module.exports ? require("./knowledge-core.js").imageReferences : globalThis.LoopKnowledgeCore.imageReferences,
    canonicalFilePath,
    createDocumentSession,
    createKnowledgeNoteMetadata,
    markDocumentEdited,
    markDocumentExternalChanged,
    markDocumentFileMissing,
    markDocumentReadOnly,
    markDocumentSaved,
    normalizeDocumentState,
    normalizeKnowledgeNote,
    updateDocumentTitle,
    updateTableColumnWidths,
    updateTableRowHeights,
  });
});
