const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DOMParser: XMLParser } = require('@xmldom/xmldom');
const core = require('../app/renderer/src/knowledge-core.js');
const { knowledgeExtensions, TiptapKnowledgeEditor, TiptapFind } = require('../app/renderer/src/knowledge-tiptap-editor.js');
const { markdownToTiptapHTML } = require('../app/renderer/src/knowledge-tiptap-markdown.js');
const { knowledgeFindMarks } = require('../app/renderer/src/knowledge-search.js');

// Use the ESM instances used by the production adapter, including selection
// types and CodeMirror annotations whose identity is significant.
let Editor, createDocument, history, undo, undoDepth, closeHistory, CellSelection, TableMap, tableEditing, fixTables, columnResizingPluginKey, EditorState, SearchQuery;
before(async () => {
  ({ Editor, createDocument } = await import('@tiptap/core'));
  ({ history, undo, undoDepth, closeHistory } = await import('@tiptap/pm/history'));
  ({ CellSelection, TableMap, tableEditing, fixTables, columnResizingPluginKey } = await import('@tiptap/pm/tables'));
  ({ EditorState } = await import('@codemirror/state'));
  ({ SearchQuery } = await import('@codemirror/search'));
});

const bundlePath = path.join(__dirname, '../app/renderer/src/vendor/knowledge-editor');
const safeURL = value => /^(https?:|data:image\/)/.test(value) ? value : '';

class FixtureDOMParser {
  parseFromString(html) {
    const { documentElement: body } = new XMLParser().parseFromString(html, 'application/xml');
    for (const element of Array.from(body.getElementsByTagName('*'))) {
      const getAttribute = element.getAttribute.bind(element);
      element.getAttribute = name => element.hasAttribute(name) ? getAttribute(name) : null;
      element.style = { textAlign: /^text-align:\s*(\w+)$/.exec(getAttribute('style'))?.[1] ?? '' };
      element.matches = selector => {
        const [, tag, name, value, excluded] =
          /^(\w+)(?:\[([\w-]+)(?:="([^"]*)")?\])?(?::not\(\[src\^="([^"]*)"\]\))?$/.exec(selector);
        return element.tagName === tag && (!name || element.hasAttribute(name)) &&
          (value === undefined || element.getAttribute(name) === value) &&
          (!excluded || !getAttribute('src').startsWith(excluded));
      };
      element.children = Array.from(element.childNodes).filter(node => node.nodeType === 1);
      element.firstElementChild = element.children[0];
      if (element.firstElementChild) element.firstElementChild.classList = (element.firstElementChild.getAttribute('class') ?? '').split(/\s+/);
      element.querySelector = tag => element.getElementsByTagName(tag)[0] ?? null;
      element.closest = () => null;
    }
    return { body };
  }
}

function editorFixture(t, source) {
  const previousWindow = global.window;
  global.window = { DOMParser: FixtureDOMParser, LoopKnowledgeCore: core };
  t.after(() => {
    if (previousWindow) global.window = previousWindow;
    else delete global.window;
  });
  const changes = [];
  const adapter = Object.assign(Object.create(TiptapKnowledgeEditor.prototype), {
    mode: 'edit', originalMarkdown: source, lastReported: source, safeURL, options: {
      onChange: value => changes.push(value),
      resolveImage: () => 'data:image/png;base64,YQ==',
    },
    uploads: new Set(), savedReferences: new Map(), sourceFormat: core.sourceFormat(source),
    focusEditingSurface() {},
    syncSource() {},
  });
  const editor = new Editor({
    element: null,
    content: markdownToTiptapHTML(source),
    extensions: knowledgeExtensions(adapter.options, safeURL, adapter.savedReferences),
    onUpdate: () => adapter.reportChange(),
  });
  const extensions = editor.extensionManager.plugins;
  const independentResize = extensions.find(plugin => plugin.key.startsWith('loopIndependentColumnResizing$'));
  const resizing = extensions.find(plugin => plugin.spec.key === columnResizingPluginKey);
  const migrations = extensions.find(plugin => plugin.key.startsWith('loopSavedImageReferences$'));
  const search = extensions.find(plugin => plugin.key.startsWith('loopTiptapFind$'));
  editor.view.updateState(editor.state.reconfigure({ plugins: [history(), independentResize, resizing, migrations, search,
    tableEditing({ allowTableNodeSelection: true })] }));
  const repairs = fixTables(editor.state);
  if (repairs) editor.view.dispatch(repairs.setMeta('addToHistory', false));
  adapter.tiptap = editor;
  adapter.baseline = editor.state.doc;
  t.after(() => editor.destroy());
  return { adapter, editor, changes, search };
}

function nodePositions(doc, name) {
  const positions = [];
  doc.descendants((node, pos) => { if (node.type.name === name) positions.push(pos); });
  return positions;
}

test('production bundle publishes the shell factory and reading renderer contract', () => {
  const sandbox = { console, TextEncoder, TextDecoder, URL };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(bundlePath + '.js', 'utf8'), sandbox);
  const api = sandbox.window.LoopKnowledgeEditor;
  assert.deepEqual(Object.keys(api).sort(), ['create', 'createRenderer', 'instances', 'safeURL']);
  assert.equal(api.create.constructor.name, 'AsyncFunction');
  assert.equal(typeof api.createRenderer, 'function');
  assert.equal(typeof api.instances.get, 'function');
  assert.equal(api.safeURL('javascript:alert(1)'), '');
  assert.equal(api.safeURL('../note.md'), '../note.md');
  assert.match(fs.readFileSync(bundlePath + '.css', 'utf8'), /\.kn-tiptap-content.*\.column-resize-handle/);
});

test('rich text updates once, suppresses composition reports and keeps raw YAML', t => {
  const yaml = '---\r\ntitle: 中文\r\n---\r\n';
  const source = yaml + '\r\n原文\r\n';
  const formatted = yaml + '**原文**\r\n';
  const { adapter, editor, changes } = editorFixture(t, source);
  assert.equal(adapter.getMarkdown(), source);
  assert.equal(editor.extensionManager.extensions.filter(extension => extension.name === 'link').length, 1);
  const pos = nodePositions(editor.state.doc, 'paragraph')[0];
  editor.commands.setTextSelection({ from: pos + 1, to: pos + 3 });
  assert.equal(adapter.format('bold'), true);
  assert.equal(changes.length, 1);
  assert.equal(adapter.getFormatState().bold, true);
  assert.equal(adapter.getMarkdown(), formatted);
  adapter.ime = true;
  editor.view.dispatch(closeHistory(editor.state.tr.insertText('中文', pos + 3)));
  assert.equal(changes.length, 1);
  assert.equal(adapter.getMarkdown(), formatted);
  adapter.ime = false;
  adapter.reportChange();
  assert.equal(changes.length, 2);
  assert.match(changes[1], /中文/);
  assert.equal(adapter.format('undo'), true);
  assert.equal(adapter.getMarkdown(), formatted);
  assert.equal(adapter.format('undo'), true);
  assert.equal(adapter.getMarkdown(), source);
});

test('native table commands merge and split, preserve cell alignment and serialize pixel widths', t => {
  const source = '| A | B |\n| --- | :---: |\n| 一 | 二 |\n| 三 | 四 |';
  const { adapter, editor, changes } = editorFixture(t, source);
  const cells = nodePositions(editor.state.doc, 'tableCell');
  assert.equal(editor.state.doc.nodeAt(cells[1]).attrs.textAlign, 'center');
  assert.equal(editor.can().mergeCells(), false);
  editor.commands.setCellSelection({ anchorCell: cells[0], headCell: cells[1] });
  assert.ok(editor.state.selection instanceof CellSelection);
  assert.equal(adapter.table('align', 'center'), true);
  assert.equal(editor.state.doc.nodeAt(cells[0]).attrs.textAlign, 'center');
  assert.equal(editor.can().mergeCells(), true);
  assert.equal(adapter.table('merge-cells'), true);
  assert.match(changes.at(-1), /<td colspan="2" style="text-align:center">/);
  assert.equal(editor.can().splitCell(), true);
  assert.equal(adapter.table('split-cell'), true);
  assert.doesNotMatch(changes.at(-1), /colspan="2"/);

  // The shell's explicit pixel-width field uses the same attributes as dragging.
  assert.equal(adapter.resizeTableColumn(1, 173), true);
  assert.match(changes.at(-1), /data-colwidth="173"/);
  const reloaded = createDocument(markdownToTiptapHTML(adapter.getMarkdown()), editor.schema);
  assert.deepEqual(reloaded.firstChild.firstChild.child(1).attrs.colwidth, [173]);
  assert.equal(TableMap.get(reloaded.firstChild).width, 2);
  assert.equal(adapter.table('row-add'), true);
  assert.equal(adapter.table('column-add'), true);
  assert.equal(TableMap.get(editor.state.doc.firstChild).height, 4);
  assert.equal(TableMap.get(editor.state.doc.firstChild).width, 3);

  const bodyCells = nodePositions(editor.state.doc, 'tableCell');
  editor.commands.setTextSelection(bodyCells[0] + 2);
  assert.equal(editor.commands.goToNextCell(), true);
  assert.equal(editor.state.selection.empty, true);
  assert.equal(editor.state.selection.$head.parentOffset, editor.state.selection.$head.parent.content.size);
  assert.equal(editor.commands.goToPreviousCell(), true);
  assert.equal(editor.state.selection.empty, true);
  assert.equal(editor.state.selection.$head.parentOffset, editor.state.selection.$head.parent.content.size);
});

test('table context selection keeps both cell endpoints and moves to an unselected cell', t => {
  const { adapter, editor } = editorFixture(t, '| A | B |\n| --- | --- |\n| one | two |\n| three | four |');
  const cells = nodePositions(editor.state.doc, 'tableCell');
  const point = { x: 20, y: 32 };
  editor.commands.setCellSelection({ anchorCell: cells[1], headCell: cells[0] });
  const before = editor.state.selection;
  let reads = 0;
  const real = adapter.tiptap;
  adapter.tiptap = {
    get state() { return real.state; },
    getJSON: () => real.getJSON(),
    view: {
      posAtCoords() { reads++; return { pos: cells[2] + 3 }; },
      dispatch: tr => real.view.dispatch(tr),
    },
  };
  const select = offset => adapter.selectContextCell(editor.state.doc.resolve(offset), point);
  select(cells[0]);
  select(cells[1]);
  assert.equal(editor.state.selection, before);
  assert.equal(reads, 0);
  assert.equal(editor.can().mergeCells(), true);
  assert.equal(adapter.cellAlignment(), 'left');
  select(cells[2]);
  assert.equal(reads, 1);
  assert.ok(!(editor.state.selection instanceof CellSelection));
  assert.equal(editor.state.selection.head, cells[2] + 3);
  assert.equal(editor.can().mergeCells(), false);

  const cell = editor.state.doc.nodeAt(cells[2]);
  editor.view.dispatch(editor.state.tr.replaceWith(cells[2] + 1, cells[2] + cell.nodeSize - 1,
    editor.schema.nodes.horizontalRule.create()));
  select(cells[2]);
  assert.ok(editor.state.selection instanceof CellSelection, 'a cell without a textblock still supports table commands');
  assert.equal(editor.state.selection.$anchorCell.pos, cells[2]);
  assert.equal(editor.can().addRowAfter(), true);
});

test('the table toolbar fits above the row, then moves below the pane edge and hides offscreen', t => {
  const { adapter, editor } = editorFixture(t, '| A | B |\n| --- | --- |\n| one | two |');
  editor.commands.setTextSelection(nodePositions(editor.state.doc, 'tableCell')[0] + 2);
  let tableTop = 180;
  const wrapper = {
    isConnected: true,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 36, right: 336, width: 300, bottom: tableTop + 64 }),
    querySelector: () => ({ getBoundingClientRect: () => ({ top: tableTop }) }),
  };
  window.innerHeight = 580;
  let actions;
  adapter.root = {
    closest: () => ({
      clientWidth: 310, getBoundingClientRect: () => ({ left: 28, top: 90, bottom: 540 }),
      querySelector: () => actions && { getBoundingClientRect: () => actions },
    }),
    getBoundingClientRect: () => ({ top: 100, left: 24 }),
  };
  adapter.toolbar = { offsetHeight: 32, style: {}, getBoundingClientRect: () => ({ width: 300 }) };
  adapter.tableButtons = [];
  adapter.tiptap = {
    get state() { return editor.state; },
    can: () => editor.can(),
    view: { nodeDOM: () => wrapper },
  };
  adapter.updateToolbar();
  assert.equal(adapter.toolbar.hidden, false);
  assert.deepEqual(adapter.toolbar.style, { left: '12px', maxWidth: '300px', top: '43px' });

  tableTop = 120;
  adapter.updateToolbar();
  assert.equal(adapter.toolbar.hidden, false);
  assert.equal(adapter.toolbar.style.top, '25px');

  actions = { left: 244, right: 330, top: 100, bottom: 150, height: 50 };
  adapter.updateToolbar();
  assert.equal(adapter.toolbar.hidden, false);
  assert.equal(adapter.toolbar.style.top, '56px');

  actions = { ...actions, left: 340, right: 420 };
  adapter.updateToolbar();
  assert.equal(adapter.toolbar.style.top, '25px');

  actions = undefined;
  tableTop = 40;
  adapter.updateToolbar();
  assert.equal(adapter.toolbar.hidden, false);
  assert.equal(adapter.toolbar.style.top, '-2px');

  tableTop = 20;
  adapter.updateToolbar();
  assert.equal(adapter.toolbar.hidden, true);
});

test('right-click inside a cell prioritizes the image menu and provides the clipboard callback', async t => {
  const { adapter, editor } = editorFixture(t, '| A | B |\n| --- | --- |\n| ![图](task-image:x) | 内容 |');
  const image = { currentSrc: 'data:image/png;base64,YQ==' };
  const cell = {};
  const copyCalls = [];
  window.personalTaskTrack = { clipboard: { copyImage: async value => {
    copyCalls.push(value);
    return { success: true };
  } } };
  let menu;
  adapter.options.onImageMenu = (...args) => { menu = args; };
  adapter.editHost = adapter.readHost = { contains: () => true };
  adapter.openCellMenu = () => assert.fail('image event opened table menu');
  const before = editor.state.selection;
  for (const mode of ['edit', 'preview']) {
    adapter.mode = mode;
    let prevented = 0, stopped = 0;
    adapter.handleContextMenu({
      target: { closest: selector => selector.startsWith('img') ? image : cell }, clientX: 40, clientY: 50,
      preventDefault() { prevented++; }, stopPropagation() { stopped++; },
    });
    assert.equal(prevented, 1);
    assert.equal(stopped, 1);
    assert.equal(menu[0], image);
    assert.deepEqual(menu[1], { x: 40, y: 50 });
    assert.equal(await menu[2](), true);
  }
  assert.deepEqual(copyCalls, [image.currentSrc, image.currentSrc]);
  assert.equal(editor.state.selection, before);
});

test('rich search covers marked text and table cells, steps matches and undoes replacement as a single change', t => {
  const source = 'ab**CD** ABcd\n\n| key | value |\n| --- | --- |\n| abcd | abc |';
  const { adapter, editor, changes, search } = editorFixture(t, source);
  const query = new SearchQuery({ search: 'abcd', literal: true });
  const owner = Object.create(adapter);
  owner.view = { get state() { return { selection: { main: editor.state.selection } }; } };
  const find = Object.assign(Object.create(TiptapFind.prototype), {
    owner, active: true, replacement: { value: 'X' }, query: replace => new SearchQuery({ search: 'abcd', replace, literal: true }),
    getSearchState: () => search.getState(editor.state), reveal() {},
  });
  Object.defineProperties(find, {
    matches: { get: () => find.getSearchState().matches },
    index: { get: () => find.getSearchState().index },
  });
  const original = editor.state.doc;
  find.syncQuery(query);
  assert.equal(find.matches.length, 3);
  assert.equal(search.props.decorations(editor.state).find().length, 3);
  assert.equal(find.move(1, true), true);
  assert.equal(find.index, 0);
  assert.equal(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to), 'abCD');
  assert.equal(search.props.decorations(editor.state).find().filter(item => item.type.attrs.class === 'kn-tiptap-find-current').length, 1);
  find.move(-1);
  assert.equal(find.index, 2);
  assert.equal(editor.state.doc, original);
  assert.equal(undoDepth(editor.state), 0);
  assert.equal(changes.length, 0);
  find.move(1);
  find.replace(false);
  assert.equal(find.index, 0);
  assert.match(adapter.getMarkdown(), /^X ABcd/);
  find.replace(true);
  assert.match(adapter.getMarkdown(), /^X X[\s\S]*\| X \| abc \|/);
  assert.equal(changes.length, 2);
  assert.equal(find.matches.length, 0);
  assert.equal(adapter.format('undo'), true);
  assert.match(adapter.getMarkdown(), /^X ABcd[\s\S]*\| abcd \| abc \|/);
  assert.equal(adapter.format('undo'), true);
  assert.equal(adapter.getMarkdown(), source);
  find.active = false;
  find.syncQuery();
  assert.equal(search.props.decorations(editor.state).find().length, 0);
});

test('highlight and Mermaid toolbar actions survive Markdown serialization and reload', t => {
  const { adapter, editor } = editorFixture(t, '==已有== 和 原文');
  const first = editor.state.doc.firstChild;
  assert.equal(first.firstChild.marks[0].type.name, 'highlight');
  adapter.setSelection({ start: 6, end: 8 });
  assert.equal(adapter.format('highlight'), true);
  assert.equal(adapter.getFormatState().highlight, true);
  assert.match(adapter.getMarkdown(), /==原文==/);
  adapter.setSelection({ start: editor.state.doc.content.size - 1 });
  assert.equal(adapter.format('diagram'), true);
  assert.match(adapter.getMarkdown(), /```mermaid\nflowchart LR/);
  assert.ok(createDocument(markdownToTiptapHTML(adapter.getMarkdown()), editor.schema).eq(editor.state.doc));
  editor.view.dispatch(editor.state.tr.insert(1, editor.schema.text('==字面量== ')));
  assert.match(adapter.getMarkdown(), /\\=\\=字面量\\=\\=/);
  assert.ok(createDocument(markdownToTiptapHTML(adapter.getMarkdown()), editor.schema).eq(editor.state.doc));
});

test('the shared find controller uses CodeMirror source selections and search transactions', () => {
  const source = {
    state: EditorState.create({ doc: 'Foo foobar foo', extensions: knowledgeFindMarks }),
    dispatch(spec) { this.state = this.state.update(spec).state; find.update(); },
  };
  const buttons = new Map();
  const getButton = selector => {
    if (!buttons.has(selector)) buttons.set(selector, { hidden: true });
    return buttons.get(selector);
  };
  const find = Object.assign(Object.create(TiptapFind.prototype), {
    owner: { mode: 'source', view: source }, active: true,
    input: { value: 'foo', setAttribute() {} }, replacement: { value: 'BAR' }, count: {},
    dom: { dataset: {}, querySelector: getButton },
    query: replace => new SearchQuery({ search: 'foo', wholeWord: true, replace }),
    clearHighlights() {}, reveal() {},
  });
  find.apply();
  assert.deepEqual(find.matches.map(({ from, to }) => [from, to]), [[0, 3], [11, 14]]);
  assert.equal(source.state.selection.main.from, 0);
  assert.equal(source.state.selection.main.to, 3);
  assert.equal(find.count.textContent, '1/2');
  find.step(-1);
  assert.equal(source.state.selection.main.from, 11);
  assert.equal(find.count.textContent, '2/2');
  find.replace(true);
  assert.equal(source.state.doc.toString(), 'BAR foobar BAR');
  assert.equal(find.count.textContent, '无结果');
});

test('dragging fixes the automatic columns in preview and commits the final widths in one undo step', t => {
  const { editor, adapter, changes } = editorFixture(t, '| A | B |\n| --- | --- |\n| 一 | 二 |');
  const plugin = columnResizingPluginKey.get(editor.state);
  const resize = editor.state.plugins.find(plugin => plugin.key.startsWith('loopIndependentColumnResizing$'));
  const headers = nodePositions(editor.state.doc, 'tableHeader');
  const header = headers[1];
  const cell = { nodeName: 'TH', getBoundingClientRect: () => ({ left: 140, right: 260 }) };
  const last = { style: {}, nextSibling: null, getBoundingClientRect: () => ({ width: 119.6 }) };
  const first = { style: {}, nextSibling: last, getBoundingClientRect: () => ({ width: 139.7 }) };
  const colgroup = { firstChild: first, children: [first, last] };
  const table = { style: { width: '', minWidth: '112px' }, querySelector: () => colgroup };
  const events = new Map();
  const win = {
    addEventListener(type, handler) { events.set(type, handler); },
    removeEventListener(type) { events.delete(type); },
  };
  const view = {
    get state() { return editor.state; },
    editable: true,
    dom: { ownerDocument: { defaultView: win } },
    posAtCoords: () => ({ pos: header + 2 }),
    nodeDOM: () => ({ querySelector: () => table }),
    dispatch: tr => editor.view.dispatch(tr),
  };
  plugin.props.handleDOMEvents.mousemove(view, { target: cell, clientX: 258, clientY: 20 });
  assert.equal(columnResizingPluginKey.getState(editor.state).activeHandle, header);
  const mouseDown = () => resize.props.handleDOMEvents.mousedown(view, { button: 0, clientX: 258, preventDefault() {} });
  assert.equal(mouseDown(), true);
  events.get('mousemove')({ clientX: 178, buttons: 1 });
  assert.deepEqual([first.style.width, last.style.width, table.style.width], ['140px', '56px', '196px']);
  assert.equal(changes.length, 0);
  events.get('blur')();
  assert.deepEqual([first.style.width, last.style.width, table.style.width], ['', '', '']);
  assert.equal(undoDepth(editor.state), 0);
  assert.equal(mouseDown(), true);
  events.get('mousemove')({ clientX: 178, buttons: 1 });
  events.get('mouseup')({ clientX: 178 });
  assert.equal(changes.length, 1);
  assert.equal(changes[0], adapter.getMarkdown());
  assert.deepEqual(headers.map(pos => editor.state.doc.nodeAt(pos).attrs.colwidth), [[140], [56]]);
  assert.equal(undoDepth(editor.state), 1);
  assert.equal(undo(editor.state, tr => editor.view.dispatch(tr)), true);
  assert.deepEqual(headers.map(pos => editor.state.doc.nodeAt(pos).attrs.colwidth), [null, null]);
  assert.equal(adapter.getMarkdown(), '| A | B |\n| --- | --- |\n| 一 | 二 |');
});

test('image node serialization and silent asset receipts retain original references and undo', t => {
  const source = '![托管](task-image:old)\n\n原文';
  const { adapter, editor, changes } = editorFixture(t, source);
  const image = () => editor.state.doc.nodeAt(nodePositions(editor.state.doc, 'image')[0]);
  assert.equal(image().attrs.src, 'task-image:old');
  const imported = createDocument('<p><img data-loop-src="media/a.png" src="data:image/png;base64,YQ==" /></p>', editor.schema);
  assert.equal(imported.firstChild.firstChild.attrs.src, 'media/a.png');
  const end = editor.state.doc.content.size - 1;
  editor.view.dispatch(editor.state.tr.insertText('补充', end));
  const historyBefore = undoDepth(editor.state);
  adapter.acceptSavedAssetReferences([{ source: 'task-image:old', relativePath: 'assets/new.png', managed: true }]);
  assert.equal(image().attrs.src, 'assets/new.png');
  assert.match(adapter.getMarkdown(), /!\[托管\]\(assets\/new\.png\)/);
  assert.doesNotMatch(adapter.getMarkdown(), /task-image:|data:image/);
  assert.equal(changes.length, 1);
  assert.equal(undoDepth(editor.state), historyBefore);
  assert.equal(adapter.format('undo'), true);
  assert.equal(adapter.getMarkdown(), '![托管](assets/new.png)\n\n原文');
});

test('switching between rich text, source and reading preserves untouched source and reloads source edits', t => {
  const source = '# 原标题\r\n\r\n旧正文\r\n';
  const { adapter, editor } = editorFixture(t, source);
  const oldDocument = global.document;
  global.document = { activeElement: null };
  t.after(() => { if (oldDocument) global.document = oldDocument; else delete global.document; });
  Object.assign(adapter, {
    root: { contains: () => false, dataset: {} }, editHost: {}, sourceHost: {}, readHost: {},
    renderReading() {}, queueToolbar() {},
    syncSource: TiptapKnowledgeEditor.prototype.syncSource,
    source: {
      state: EditorState.create({ doc: core.sourceFormat(source).text }),
      requestMeasure() {},
      dispatch(spec) { this.state = this.state.update(spec).state; },
    },
  });
  const richDoc = editor.state.doc;
  adapter.setMode('preview');
  adapter.setMode('source');
  assert.equal(adapter.getMarkdown(), source);
  adapter.setMode('edit');
  assert.equal(editor.state.doc, richDoc);
  adapter.setMode('source');
  adapter.source.dispatch({ changes: { from: 2, to: 5, insert: '新标题' } });
  adapter.setMode('edit');
  assert.equal(editor.state.doc.firstChild.textContent, '新标题');
  assert.equal(adapter.getMarkdown(), '# 新标题\r\n\r\n旧正文\r\n');

  const link = 'before [word](https://example.com) after [legal]';
  adapter.setMode('source');
  adapter.source.dispatch({ changes: { from: 0, to: adapter.source.state.doc.length, insert: link } });
  adapter.setMode('edit');
  const range = { from: 10, to: 12 };
  assert.equal(editor.state.doc.textBetween(range.from, range.to), 'rd');
  editor.commands.setTextSelection(range);
  editor.commands.deleteSelection();
  assert.equal(adapter.getMarkdown(), 'before [wo](https://example.com) after [legal]');
  assert.equal(adapter.format('undo'), true);
  assert.equal(adapter.getMarkdown(), link);
  assert.equal(adapter.format('redo'), true);
  assert.equal(adapter.getMarkdown(), 'before [wo](https://example.com) after [legal]');
});
