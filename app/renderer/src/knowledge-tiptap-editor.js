import { Editor, Extension, Mark, createDocument } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { Blockquote } from '@tiptap/extension-blockquote';
import { Image } from '@tiptap/extension-image';
import { Link } from '@tiptap/extension-link';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { AllSelection, NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import {
  CellSelection, TableMap, TableView, cellAround, columnResizingPluginKey, findTable,
  goToNextCell, selectionCell, selectedRect, isInTable, handlePaste, updateColumnsOnResize, moveTableRow, moveTableColumn,
} from '@tiptap/pm/tables';
import { DOMParser, Fragment, Slice } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { closeHistory, undoDepth, redoDepth } from '@tiptap/pm/history';
import { Transform, Step, StepResult } from '@tiptap/pm/transform';
import { EditorState, Transaction, MapMode, Text, Prec } from '@codemirror/state';
import { EditorView, keymap, drawSelection, placeholder as sourcePlaceholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, undo, redo, undoDepth as sourceUndoDepth, redoDepth as sourceRedoDepth } from '@codemirror/commands';
import { autocompletion } from '@codemirror/autocomplete';
import { indentWithTab, isolateHistory } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { ensureSyntaxTree } from '@codemirror/language';
import { GFM } from '@lezer/markdown';
import { SearchQuery } from '@codemirror/search';
import { documentFormat, typedSpacing, spacingAt } from './knowledge-format.js';
import { KnowledgeFind, knowledgeFindMarks } from './knowledge-search.js';
import { markdownToTiptapHTML, tiptapJSONToMarkdown, normalizeTableColwidths, tableHeaderScope } from './knowledge-tiptap-markdown.js';
import { clipboardTable, normalizeClipboardTables, serializeTableGrid } from './knowledge-table-clipboard.js';

const modes = ['edit', 'source', 'preview'];
const savedImageReferencesKey = new PluginKey('loopSavedImageReferences');
const richFindKey = new PluginKey('loopTiptapFind');
const emptySearch = new SearchQuery({ search: '' });
const mermaidExample = 'flowchart LR\n  A[开始] --> B[处理]\n  B --> C[完成]';
const alignments = ['left', 'center', 'right'];
const cellMinWidth = 56;
const imageType = /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i;
const imageReference = /^(?:https?:|task-image:|loop-asset:)|^(?![a-z][a-z\d+.-]*:|\/\/)/i;
const modeAliases = {
  inline: 'inlineCode', bullet: 'bulletList', ordered: 'orderedList', task: 'taskList',
  quote: 'blockquote', code: 'codeBlock', rule: 'hr',
};
const formatCommands = {
  bold: 'toggleBold', italic: 'toggleItalic', strike: 'toggleStrike', inlineCode: 'toggleCode', highlight: 'toggleHighlight',
  bulletList: 'toggleBulletList', orderedList: 'toggleOrderedList', taskList: 'toggleTaskList',
  blockquote: 'toggleBlockquote', codeBlock: 'toggleCodeBlock', hr: 'setHorizontalRule',
  undo: 'undo', redo: 'redo', unlink: 'unsetLink',
};
// Row heights are local note metadata. Carry them in the editor history
// alongside structural edits without inserting formatting into Markdown.
class TableHeightsStep extends Step {
  constructor(before, after) { super(); this.before = before; this.after = after; }
  apply(doc) { return StepResult.ok(doc); }
  invert() { return new TableHeightsStep(this.after, this.before); }
  map() { return this; }
}

const tableCommands = {
  'merge-cells': 'mergeCells', 'split-cell': 'splitCell',
  'row-before': 'addRowBefore', 'row-add': 'addRowAfter', 'row-delete': 'deleteRow',
  'column-before': 'addColumnBefore', 'column-add': 'addColumnAfter', 'column-delete': 'deleteColumn',
  delete: 'deleteTable',
};
const tableButtons = [
  ['merge-cells', '合并', '合并单元格'], ['split-cell', '拆分', '拆分单元格'],
  ['row-before', '上方插行'], ['row-add', '下方插行'], ['row-delete', '删行'],
  ['column-before', '左侧插列'], ['column-add', '右侧插列'], ['column-delete', '删列'],
  ['align', '左对齐', null, 'left'], ['align', '居中', null, 'center'], ['align', '右对齐', null, 'right'],
  ['delete', '删除表格'],
];
const cellMenuGroups = [
  [['merge-cells', '合并单元格'], ['split-cell', '拆分单元格']],
  [['align', '左对齐', 'left'], ['align', '居中', 'center'], ['align', '右对齐', 'right']],
  [['row-before', '上方插入行'], ['row-add', '下方插入行'], ['row-delete', '删除当前行'],
    ['column-before', '左侧插入列'], ['column-add', '右侧插入列'], ['column-delete', '删除当前列']],
  [['delete', '删除表格']],
];
const normalizedAlignment = value => alignments.includes(value) ? value : null;
const clamp = (value, max) => Math.max(0, Math.min(max, Number(value) || 0));
const scrollBehavior = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';

const highlight = Mark.create({
  name: 'highlight',
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: () => ['mark', 0],
  addCommands() {
    return { toggleHighlight: () => ({ commands }) => commands.toggleMark(this.name) };
  },
});

function richMatches(doc, query) {
  if (!query?.valid) return [];
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '', start = pos + 1;
    function collect() {
      if (!text) return;
      for (const match of query.getCursor(Text.of(text.split('\n')))) {
        matches.push({ ...match, from: start + match.from, to: start + match.to });
      }
      text = '';
    }
    node.forEach((child, offset) => {
      if (child.isText) text += child.text;
      else if (child.type.name === 'hardBreak') text += '\n';
      else {
        collect();
        start = pos + 1 + offset + child.nodeSize;
      }
    });
    collect();
    return false;
  });
  return matches;
}

function richFindPlugin() {
  return new Plugin({
    key: richFindKey,
    state: {
      init: () => ({ query: null, matches: [], index: -1, decorations: DecorationSet.empty }),
      apply(tr, previous) {
        const query = tr.getMeta(richFindKey) ?? previous.query;
        if (!query?.valid && !previous.query?.valid && query === previous.query) return previous;
        if (!tr.docChanged && !tr.selectionSet && query === previous.query) return previous;
        const matches = tr.docChanged || query !== previous.query ? richMatches(tr.doc, query) : previous.matches;
        const index = tr.selection instanceof TextSelection
          ? matches.findIndex(match => match.from === tr.selection.from && match.to === tr.selection.to) : -1;
        if (matches === previous.matches && index === previous.index) return previous;
        const marks = matches.map(({ from, to }, i) => {
          const className = i === index ? 'kn-tiptap-find-current' : 'kn-tiptap-find-match';
          if (from !== to) return Decoration.inline(from, to, { class: className });
          return Decoration.widget(from, () => {
            const mark = document.createElement('span');
            mark.className = className + ' kn-find-empty';
            return mark;
          }, { key: className });
        });
        return { query, matches, index, decorations: DecorationSet.create(tr.doc, marks) };
      },
    },
    props: { decorations: state => richFindKey.getState(state).decorations },
  });
}

export class TiptapFind extends KnowledgeFind {
  open(query, options) {
    const locate = options?.locate ?? query != null;
    if (this.owner.mode === 'edit' && query == null) query = this.owner.selectedText();
    super.open(locate ? String(query ?? '') : query, { locate });
    if (!locate && this.index < 0) this.move(1, true);
  }

  syncQuery(query = this.active ? this.query() : emptySearch) {
    if (this.owner.mode !== 'edit') {
      super.syncQuery(this.owner.mode === 'preview' ? emptySearch : query);
      return;
    }
    const { state, view } = this.owner.tiptap;
    if (!query.eq(richFindKey.getState(state).query ?? {})) view.dispatch(state.tr.setMeta(richFindKey, query));
  }

  update(force) {
    if (this.owner.mode !== 'edit') return super.update(force);
    const { matches, index, query } = richFindKey.getState(this.owner.tiptap.state);
    this.clearHighlights();
    this.cachedReading = null;
    this.matches = matches;
    this.index = index;
    const invalid = Boolean(query?.search && !query.valid);
    this.input.setAttribute('aria-invalid', String(invalid));
    this.count.textContent = invalid ? '无效正则' : !query?.search ? '' : !matches.length ? '无结果' : `${index + 1}/${matches.length}`;
    this.count.title = matches.length ? `共 ${matches.length} 处匹配` : this.count.textContent;
    this.dom.dataset.empty = String(Boolean(query?.search && !matches.length));
    for (const name of ['previous', 'next', 'replaceNext', 'replaceAll']) {
      this.dom.querySelector(`[name=${name}]`).disabled = !matches.length;
    }
    this.dom.querySelector('[name=toggleReplace]').title = this.dom.querySelector('.kn-replace-row').hidden ? '展开替换' : '收起替换';
  }

  selectSource(match) {
    if (this.owner.mode !== 'edit') return super.selectSource(match);
    this.owner.setSelection({ start: match.from, end: match.to });
    this.reveal();
  }

  matchRange(match) {
    if (this.owner.mode !== 'edit') return super.matchRange(match);
    const { view } = this.owner.tiptap;
    const start = view.domAtPos(match.from, 1);
    const end = match.from === match.to ? start : view.domAtPos(match.to, -1);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return range;
  }

  replace(all) {
    if (this.owner.mode !== 'edit') return super.replace(all);
    if (this.composing || this.owner.composing || !this.matches.length) return;
    const current = this.matches[this.index];
    if (!all && !current) { this.move(1, true); return; }
    const { state, view } = this.owner.tiptap;
    const engine = this.query(this.replacement.value).create();
    const tr = closeHistory(state.tr);
    const matches = all ? this.matches.slice().reverse() : [current];
    for (const match of matches) {
      if (!match.precise) continue;
      tr.insertText(engine.getReplacement(match), match.from, match.to);
    }
    if (!tr.docChanged) return;
    if (!all && this.matches.length > 1) {
      const next = this.matches[this.wrap(this.index + 1)];
      const from = tr.mapping.map(next.from, 1), to = tr.mapping.map(next.to, -1);
      tr.setSelection(TextSelection.create(tr.doc, from, Math.max(from, to)));
    }
    view.dispatch(tr);
    if (!all) this.reveal();
  }
}

function alignedCell(extension, header = false) {
  return extension.extend({
    addAttributes() {
      const { align, colwidth, ...parent } = this.parent();
      return {
        ...parent,
        colwidth: {
          ...colwidth,
          parseHTML: element => {
            const widths = element.getAttribute('colwidth') || element.getAttribute('data-colwidth');
            const span = Math.max(1, Math.min(1000, Number(element.getAttribute('colspan')) || 1));
            const parsed = normalizeTableColwidths(widths?.split(',').slice(0, span));
            return parsed && Array.from({ length: span }, (_, index) => parsed[index] ?? 0);
          },
          renderHTML: ({ colwidth: widths }) => widths?.length ? { colwidth: widths.join(',') } : {},
        },
        textAlign: {
          default: null,
          parseHTML: element => [element.style.textAlign, element.getAttribute('data-align'), element.getAttribute('align')]
            .map(value => normalizedAlignment(value?.trim().toLowerCase())).find(Boolean) ?? null,
          renderHTML: ({ textAlign }) => normalizedAlignment(textAlign) ? { style: 'text-align:' + textAlign } : {},
        },
        ...(header ? { scope: {
          default: null,
          parseHTML: element => tableHeaderScope(element.getAttribute('scope')),
          renderHTML: ({ scope }) => ({ scope: tableHeaderScope(scope) ?? 'col' }),
        } } : {}),
      };
    },
  });
}

function writeColumnWidths(tr, table, widths, initialize = false) {
  if (!widths) return;
  const map = TableMap.get(table.node);
  for (const offset of new Set(map.map)) {
    const node = table.node.nodeAt(offset);
    if (!node) continue;
    const { colwidth, colspan } = node.attrs;
    const first = map.colCount(offset);
    const next = Array.from({ length: colspan }, (_, index) => {
      const prior = colwidth?.[index] || 0;
      return (initialize && prior) || widths[first + index] || prior;
    });
    if (next.some((width, index) => width !== (colwidth?.[index] || 0))) {
      tr.setNodeAttribute(table.start + offset, 'colwidth', next);
    }
  }
}

function independentColumnResizing() {
  let cancel;
  return new Plugin({
    key: new PluginKey('loopIndependentColumnResizing'),
    view: () => ({ destroy: () => cancel?.(false) }),
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          const { state } = view;
          const resize = columnResizingPluginKey.getState(state);
          if (event.button !== 0 || !view.editable || view.composing || !resize ||
              resize.activeHandle < 0 || resize.dragging) return false;

          const $cell = state.doc.resolve(resize.activeHandle);
          const table = findTable($cell);
          if (!table) return false;
          const element = view.nodeDOM(table.pos)?.querySelector(':scope > table');
          const colgroup = element?.querySelector(':scope > colgroup');
          const map = TableMap.get(table.node);
          if (colgroup?.children.length !== map.width) return false;
          const column = map.colCount($cell.pos - table.start) + $cell.nodeAfter.attrs.colspan - 1;
          const needsWidths = !element.style.width;
          const widths = Array.from(colgroup.children, col => needsWidths
            ? Math.round(col.getBoundingClientRect().width)
            : Number.parseInt(col.style.width, 10));
          if (widths.some(width => !Number.isFinite(width) || width <= 0)) return false;

          // Freeze the rendered widths in the drag preview. Write them to the
          // document with the final width so undo also restores automatic sizing.
          const preview = state.tr;
          if (needsWidths) writeColumnWidths(preview, table, widths);
          const fixedTable = preview.doc.nodeAt(table.pos);
          const startX = event.clientX;
          const startWidth = widths[column];
          const win = view.dom.ownerDocument.defaultView;
          const widthAt = x => Math.max(cellMinWidth, Math.round(startWidth + x - startX));
          const display = width => {
            updateColumnsOnResize(fixedTable, colgroup, element, cellMinWidth, column, width);
            syncTableColSized(element, colgroup);
          };

          function finish(width, resetHandle = true) {
            win.removeEventListener('mousemove', move);
            win.removeEventListener('mouseup', release);
            win.removeEventListener('keydown', escape, true);
            win.removeEventListener('blur', blur);
            cancel = null;
            const current = view.state;
            const unchanged = current.doc === state.doc;
            const tr = current.tr;
            if (resetHandle && unchanged && width !== startWidth) {
              writeColumnWidths(tr, table, needsWidths
                ? widths.map((size, index) => index === column ? width : size)
                : { [column]: width });
            }
            if (unchanged && !tr.docChanged) {
              updateColumnsOnResize(table.node, colgroup, element, cellMinWidth);
              syncTableColSized(element, colgroup);
            }
            if (resetHandle) {
              tr.setMeta(columnResizingPluginKey, { setDragging: null });
              view.dispatch(tr.docChanged ? closeHistory(tr) : tr.setMeta('skipTrailingNode', true));
            }
          }

          function move(event) {
            if (view.state.doc !== state.doc) return finish(startWidth);
            if (!(event.buttons & 1)) return release(event);
            display(widthAt(event.clientX));
          }

          function release(event) {
            finish(event.clientX === startX ? startWidth : widthAt(event.clientX));
          }

          function escape(event) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            finish(startWidth);
          }
          function blur() { finish(startWidth); }

          event.preventDefault();
          cancel = resetHandle => finish(startWidth, resetHandle);
          view.dispatch(state.tr.setMeta('skipTrailingNode', true)
            .setMeta(columnResizingPluginKey, { setDragging: { startX, startWidth } }));
          display(startWidth);
          win.addEventListener('mousemove', move);
          win.addEventListener('mouseup', release);
          win.addEventListener('keydown', escape, true);
          win.addEventListener('blur', blur);
          return true;
        },
      },
    },
  });
}

function moveTableCaret(direction) {
  return () => ({ state, dispatch }) => goToNextCell(direction)(state, dispatch && (tr => {
    dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.selection.to)));
  }));
}

function syncTableColSized(table, colgroup) {
  if (!table?.setAttribute) return;
  const sized = Array.from(colgroup?.children || []).some(col => Boolean(col.style?.width));
  if (sized) table.setAttribute('data-col-sized', 'true');
  else table.removeAttribute?.('data-col-sized');
}

class LoopTableView extends TableView {
  constructor(node, defaultCellMinWidth) {
    super(node, defaultCellMinWidth);
    syncTableColSized(this.table, this.colgroup);
  }
  update(node) {
    if (!super.update(node)) return false;
    syncTableColSized(this.table, this.colgroup);
    return true;
  }
}

const KnowledgeTable = Table.extend({
  addCommands() {
    return {
      ...this.parent(),
      goToNextCell: moveTableCaret(1),
      goToPreviousCell: moveTableCaret(-1),
    };
  },
  addProseMirrorPlugins() {
    return [independentColumnResizing(), ...this.parent()];
  },
}).configure({ resizable: true, lastColumnResizable: true, allowTableNodeSelection: true, cellMinWidth, View: LoopTableView });

const KnowledgeRow = TableRow.extend({
  addNodeView() {
    return () => {
      const dom = document.createElement('tr');
      return { dom, contentDOM: dom, ignoreMutation: mutation => mutation.type === 'attributes' && mutation.target === dom &&
        ['style', 'data-table-pinned'].includes(mutation.attributeName) };
    };
  },
});

const KnowledgeQuote = Blockquote.extend({
  addAttributes() {
    return Object.fromEntries(Object.entries({ callout: 'data-loop-callout', calloutTitle: 'data-loop-callout-title',
      calloutFold: 'data-loop-callout-fold' }).map(([name, attribute]) => [name, {
      default: null, parseHTML: element => element.getAttribute(attribute),
      renderHTML: attrs => attrs[name] ? { [attribute]: attrs[name] } : {},
    }]));
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('blockquote');
      if (!node.attrs.callout) return { dom, contentDOM: dom };
      dom.className = 'kn-callout';
      const title = document.createElement('span');
      title.className = 'kn-callout-title';
      title.contentEditable = 'false';
      title.textContent = node.attrs.calloutTitle || node.attrs.callout.toUpperCase();
      const contentDOM = document.createElement('div');
      dom.append(title, contentDOM);
      return { dom, contentDOM, ignoreMutation: mutation => title.contains(mutation.target) };
    };
  },
});

function pasteTableContent(view, event) {
  const { state } = view;
  if (state.selection.$from.parent.type.spec.code) return false;
  const grid = clipboardTable(event.clipboardData);
  if (!grid) return false;
  const { table, tableRow, tableHeader, tableCell, paragraph, hardBreak } = state.schema.nodes;
  const inTable = isInTable(state);
  const width = Math.max(...grid.map(row => row.length));
  const rows = grid.map((row, index) => tableRow.create(null, Array.from({ length: width }, (_, column) => {
    const inline = (row[column] ?? '').split('\n').flatMap((line, index) => [
      ...(index ? [hardBreak.create()] : []), ...(line ? [state.schema.text(line)] : []),
    ]);
    const cell = index === 0 && !inTable ? tableHeader : tableCell;
    return cell.create(null, paragraph.create(null, inline));
  })));
  event.preventDefault();
  if (inTable) {
    view.dispatch(closeHistory(state.tr));
    const pasted = handlePaste(view, event, new Slice(Fragment.fromArray(rows), 0, 0));
    view.dispatch(closeHistory(view.state.tr));
    return pasted;
  }
  view.dispatch(closeHistory(state.tr.replaceSelectionWith(table.create(null, rows))).scrollIntoView());
  return true;
}

function pasteMixedTableBlocks(view, event, slice) {
  if (slice.content.childCount < 2 || !slice.openStart && !slice.openEnd || isInTable(view.state)) return false;
  const html = event.clipboardData?.getData('text/html');
  if (!html || /\bdata-pm-slice\s*=/i.test(html)) return false;
  let containsTable = false;
  slice.content.forEach(node => { if (node.type === view.state.schema.nodes.table) containsTable = true; });
  if (!containsTable) return false;
  // Keep the boundary blocks intact when an external fragment splits a paragraph.
  view.dispatch(view.state.tr.replaceSelection(new Slice(slice.content, 0, 0))
    .scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
  return true;
}

function copyCellSelection(view, event) {
  const { state } = view;
  if (!(state.selection instanceof CellSelection) || !event.clipboardData) return false;
  // The native cell slice clips both spans and their per-column widths.
  const { content } = state.selection.content();
  const table = content.firstChild?.type === state.schema.nodes.table ? content : Fragment.from(state.schema.nodes.table.create(null, content));
  const node = table.firstChild;
  const map = TableMap.get(node);
  const copied = new Set();
  const rows = Array.from({ length: map.height }, (_, row) => Array.from({ length: map.width }, (_, column) => {
    const offset = map.map[row * map.width + column];
    if (copied.has(offset)) return '';
    copied.add(offset);
    const cell = node.nodeAt(offset);
    return cell.textBetween(0, cell.content.size, '\n', node => node.type.name === 'hardBreak' ? '\n' : node.attrs.alt ?? '');
  }));
  const { dom } = view.serializeForClipboard(new Slice(table, 0, 0));
  event.preventDefault();
  event.clipboardData.clearData();
  event.clipboardData.setData('text/html', dom.innerHTML);
  event.clipboardData.setData('text/plain', serializeTableGrid(rows));
  return true;
}

function moveToRichLineBoundary(view, event) {
  if (event.metaKey || event.ctrlKey || event.altKey || !/Mac/.test(navigator.platform)) return false;
  const { state } = view;
  if (!(state.selection instanceof TextSelection)) return false;
  const caret = view.dom.ownerDocument.getSelection();
  if (!caret?.focusNode || !view.dom.contains(caret.focusNode)) return false;

  // On macOS these keys scroll the pane by default. Use the visual line
  // boundary so wrapped lines and breaks inside table cells stay navigable.
  caret.modify(event.shiftKey ? 'extend' : 'move', event.key === 'End' ? 'forward' : 'backward', 'lineboundary');
  const head = state.doc.resolve(view.posAtDOM(caret.focusNode, caret.focusOffset));
  const anchor = event.shiftKey ? state.selection.$anchor : head;
  const selection = TextSelection.between(anchor, head);
  if (!selection.eq(state.selection)) view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  return true;
}

function richSelectionKeys(view, event) {
  if (event.isComposing || event.keyCode === 229 || view.composing) return false;
  if (event.key === 'Home' || event.key === 'End') return moveToRichLineBoundary(view, event);
  const { state } = view;
  const { selection } = state;
  if (event.key === 'Escape' && selection instanceof CellSelection) {
    const caret = Selection.findFrom(state.doc.resolve(selection.$headCell.pos + 1), 1, true);
    if (caret) view.dispatch(state.tr.setSelection(caret));
    return !!caret;
  }
  if (event.key.toLowerCase() !== 'a' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return false;
  const cell = cellAround(selection.$from);
  if (!cell || cell.pos !== cellAround(selection.$to)?.pos) return false;
  const within = TextSelection.between(state.doc.resolve(cell.pos + 1),
    state.doc.resolve(cell.pos + cell.nodeAfter.nodeSize - 1));
  if (within.eq(selection)) return false;
  view.dispatch(state.tr.setSelection(within));
  return true;
}

function replaceLinkLabel(view, from, to, text, defaultTransaction) {
  if (from === to || !text) return false;
  const { doc, schema } = view.state;
  const $from = doc.resolve(from), $to = doc.resolve(to);
  const link = schema.marks.link.isInSet($from.nodeAfter?.marks ?? []);
  if (!link || !$from.sameParent($to) || link.isInSet($from.marksAcross($to) ?? [])) return false;
  let withinLink = true;
  doc.nodesBetween(from, to, node => {
    if (node.isInline && !link.isInSet(node.marks)) withinLink = false;
  });
  if (!withinLink) return false;
  view.dispatch(defaultTransaction().addMark(from, from + text.length, link));
  return true;
}

function paintImage(image, attrs, options, safeURL) {
  const raw = attrs.src ?? '';
  const display = options.resolveImage?.(options.noteId, raw) || (/^https?:/i.test(raw) ? raw : '');
  const resolved = safeURL(display, true);
  image.setAttribute('data-loop-src', raw);
  image.setAttribute('alt', attrs.alt ?? '');
  const layout = options.imageLayout?.(attrs.title) ?? { title: attrs.title, width: 0, align: 'left' };
  if (layout.title) image.setAttribute('title', layout.title);
  else image.removeAttribute('title');
  if (layout.width) image.setAttribute('width', layout.width);
  else image.removeAttribute('width');
  image.setAttribute('data-loop-align', layout.align);
  if (resolved) image.setAttribute('src', resolved);
  else image.removeAttribute('src');
}

function knowledgeImage(options, safeURL) {
  return Image.extend({
    addAttributes() {
      const parent = this.parent();
      return {
        ...parent,
        src: {
          ...parent.src,
          parseHTML: element => {
            const raw = element.getAttribute('data-loop-src') ?? element.getAttribute('src') ?? '';
            return imageReference.test(raw) ? raw : null;
          },
          renderHTML: ({ src }) => src ? { src, 'data-loop-src': src } : {},
        },
      };
    },
    parseHTML() {
      return [{ tag: 'img[data-loop-src]' }, ...this.parent()];
    },
    addNodeView() {
      return ({ node }) => {
        const image = document.createElement('img');
        image.draggable = true;
        paintImage(image, node.attrs, options, safeURL);
        return {
          dom: image,
          update(next) {
            if (next.type !== node.type) return false;
            paintImage(image, next.attrs, options, safeURL);
            return true;
          },
        };
      };
    },
  }).configure({ inline: true });
}

export function knowledgeExtensions(options, safeURL, savedReferences = new Map()) {
  return [
    StarterKit.configure({ blockquote: false, link: false, underline: false }),
    KnowledgeQuote,
    Extension.create({
      name: 'loopSoftBreak',
      addGlobalAttributes() {
        return [{ types: ['hardBreak'], attributes: {
          soft: {
            default: false,
            parseHTML: element => element.getAttribute('data-loop-soft-break') === '1',
            renderHTML: ({ soft }) => soft ? { 'data-loop-soft-break': '1' } : {},
          },
        } }];
      },
    }),
    KnowledgeTable,
    KnowledgeRow, alignedCell(TableHeader, true), alignedCell(TableCell),
    TaskList, TaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
    highlight,
    knowledgeImage(options, safeURL),
    Link.extend({
      addAttributes() {
        return {
          ...this.parent(),
          title: { default: null, parseHTML: element => element.getAttribute('title') },
        };
      },
    }).configure({ openOnClick: false, autolink: false, linkOnPaste: false }),
    Placeholder.configure({ placeholder: options.placeholder || '' }),
    Extension.create({ name: 'loopTiptapFind', addProseMirrorPlugins: () => [richFindPlugin()] }),
    Extension.create({
      name: 'savedImageReferences',
      addProseMirrorPlugins() {
        return [new Plugin({
          key: savedImageReferencesKey,
          appendTransaction(transactions, _before, state) {
            if (!savedReferences.size || !transactions.some(tr => tr.docChanged)) return null;
            const tr = updateImageNodes(state.tr, savedReferences);
            return tr.docChanged ? tr.setMeta('addToHistory', false) : null;
          },
        })];
      },
    }),
  ];
}

function imageFromMarkdown(markdown, schema) {
  const doc = createDocument(markdownToTiptapHTML(markdown), schema);
  const block = doc.firstChild;
  const image = block?.firstChild;
  return doc.childCount === 1 && block.childCount === 1 && image?.type.name === 'image' && image.attrs.src ? image : null;
}

function viewportScroll(root) {
  return root.closest('.knowledge-body, .resource-file-scroll') || document.scrollingElement;
}

const renderedColumnWidths = table => Array.from(table?.querySelectorAll(':scope > colgroup > col') ?? [],
  col => Math.round(col.getBoundingClientRect().width));
const isHeaderRow = row => row?.rowIndex === 0 && row.cells.length > 0 && [...row.cells].every(cell => cell.tagName === 'TH');
const tableHeader = table => table.tHead ?? (isHeaderRow(table.rows[0]) ? table.rows[0] : null);

export class TiptapKnowledgeEditor {
  constructor(options, { createRenderer, safeURL, instances }) {
    this.options = options;
    this.safeURL = safeURL;
    this.instances = instances;
    this.root = options.root;
    this.originalMarkdown = String(options.sourceMarkdown ?? options.markdown ?? '');
    this.lastReported = this.originalMarkdown;
    this.events = new AbortController();
    this.uploads = new Set();
    this.pendingAssets = [];
    this.savedReferences = new Map();
    this.renderer = createRenderer(options);
    this.root.classList.add('kn-editor-host', 'kn-tiptap-host');
    this.editHost = this.surface('div', 'kn-edit-surface kn-tiptap-surface');
    this.sourceHost = this.surface('div', 'kn-tiptap-source');
    this.readHost = this.surface('article', 'kn-reading kn-rendered');
    this.readHost.tabIndex = 0;
    this.readHost.setAttribute('aria-label', '阅读笔记');
    this.toolbar = this.createTableToolbar();
    this.inlineTools = options.inlineTools ? this.surface('div', 'kn-inline-tools') : null;
    this.rowResizer = this.createRowResizer();
    this.imageResizer = this.surface('button', 'kn-image-resize');
    this.imageResizer.type = 'button';
    this.imageResizer.hidden = true;
    this.imageResizer.setAttribute('aria-label', '调整图片大小');
    this.imageResizer.title = '拖动调整大小';
    this.status = this.surface('div', 'kn-tiptap-upload-status');
    this.status.setAttribute('role', 'status');
    this.tableSaveStatus = this.surface('div', 'kn-tiptap-upload-status');
    this.tableSaveStatus.setAttribute('role', 'status');
    this.root.replaceChildren(this.editHost, this.sourceHost, this.readHost, this.toolbar, this.rowResizer,
      this.imageResizer, this.status, this.tableSaveStatus);
    if (this.inlineTools) {
      this.inlineTools.setAttribute('role', 'toolbar');
      this.inlineTools.setAttribute('aria-label', '正文编辑工具');
      this.inlineTools.hidden = true;
      this.inlineTools.addEventListener('mousedown', event => event.preventDefault());
      this.root.append(this.inlineTools);
    }

    this.tiptap = new Editor({
      element: this.editHost,
      injectCSS: false,
      extensions: knowledgeExtensions(options, safeURL, this.savedReferences),
      content: markdownToTiptapHTML(this.originalMarkdown),
      editorProps: {
        decorations: state => {
          if (!this.options.onOpenLink) return null;
          if (this.wikiDecorations?.doc === state.doc) return this.wikiDecorations.set;
          const ranges = [];
          state.doc.descendants((node, pos) => {
            if (!node.isTextblock || node.type.spec.code) return;
            const text = node.textBetween(0, node.content.size, '\n', '\n');
            for (const link of this.core.links(text)) {
              const from = pos + 1 + link.from;
              if (state.doc.nodeAt(from)?.marks.some(mark => mark.type.name === 'code')) continue;
              ranges.push(Decoration.inline(from, pos + 1 + link.to, {
                class: 'kn-edit-wiki', 'data-edit-wiki': link.target, 'data-wiki-anchor': link.anchor || '',
              }));
            }
            return false;
          });
          const set = DecorationSet.create(state.doc, ranges);
          this.wikiDecorations = { doc: state.doc, set };
          return set;
        },
        attributes: { class: 'kn-tiptap-content', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '编辑笔记', 'data-enhanced': 'true' },
        handleKeyDown: (view, event) => this.finishTableOnEnter(view, event) ||
          this.copySelectedImage(event) || richSelectionKeys(view, event),
        handleTextInput: (view, from, to, text, insert) => {
          if (replaceLinkLabel(view, from, to, text, insert)) return true;
          if (this.composing || !options.autoSpacing?.() || from !== to) return false;
          const pos = view.state.doc.resolve(from);
          if (pos.parent.type.spec.code || pos.marks().some(mark => ['link', 'code'].includes(mark.type.name))) return false;
          const left = pos.nodeBefore?.text || '', right = pos.nodeAfter?.text || '';
          if (/[\\/@]/.test(left.split(/\s/).pop() + text + right.split(/\s/)[0])) return false;
          const boundary = /(?:\p{Script=Han}\p{Script=Latin}|\p{Script=Latin}\p{Script=Han})/u;
          const prefix = boundary.test(left.slice(-1) + text[0]) ? ' ' : '';
          const suffix = boundary.test(text.at(-1) + right[0]) && right ? ' ' : '';
          if (!prefix && !suffix) return false;
          view.dispatch(view.state.tr.insertText(prefix + text + suffix, from, to).scrollIntoView());
          return true;
        },
        handlePaste: pasteMixedTableBlocks,
        transformPastedHTML: normalizeClipboardTables,
        handleDOMEvents: {
          keydown: (_view, event) => event.key === 'Enter' &&
            (event.isComposing || event.keyCode === 229 || this.composing),
          mousedown: (_view, event) => {
            if (event.button === 0 && !event.shiftKey && !this.composing && event.target.closest?.('[data-edit-wiki]')) {
              event.preventDefault();
              return true;
            }
            return this.preserveContextSelection(event);
          },
          compositionstart: () => { this.ime = true; return false; },
          compositionend: () => { this.finishComposition(); return false; },
          paste: (view, event) => this.transferImages(event, event.clipboardData) || pasteTableContent(view, event),
          copy: copyCellSelection,
          drop: (view, event) => this.transferImages(event, event.dataTransfer, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos),
        },
      },
      onTransaction: ({ transaction, appendedTransactions }) => {
        const transactions = [transaction, ...(appendedTransactions ?? [])];
        for (const tr of transactions) {
          for (const step of tr.steps) {
            if (!(step instanceof TableHeightsStep)) continue;
            this.options.tableRowHeights = step.after;
            this.options.onTableRowHeightsChange?.(step.after);
          }
          for (const job of this.uploads) if (job.surface === 'edit') job.pos = tr.mapping.map(job.pos, 1);
        }
        if (transactions.some(tr => tr.docChanged || tr.selectionSet || tr.storedMarksSet)) {
          this.queueToolbar();
          if (!this.loading && !this.composing) this.options.onSelectionChange?.();
        }
        if (this.mode === 'edit' && !this.loading && this.find?.active &&
            transactions.some(tr => tr.docChanged || tr.selectionSet)) this.find.update();
      },
      onUpdate: () => this.reportChange(),
    });
    // Include ProseMirror's trailing caret paragraph in the clean snapshot.
    // A first click on a terminal table or fence must never dirty the file.
    this.tiptap.view.dispatch(this.tiptap.state.tr.setMeta('addToHistory', false));
    this.applyLegacyWidths();
    this.baseline = this.tiptap.state.doc;
    this.sourceFormat = this.core.sourceFormat(this.originalMarkdown);
    this.source = new EditorView({
      parent: this.sourceHost,
      state: EditorState.create({
        doc: this.sourceFormat.text,
        extensions: [
          history(), drawSelection(), EditorView.lineWrapping,
          EditorState.transactionFilter.of(transaction => {
            if (!transaction.docChanged || !options.autoSpacing?.() || this.loading ||
                !transaction.isUserEvent('input.type')) return transaction;
            if (this.composing) {
              this.spacingRanges = [];
              transaction.changes.iterChangedRanges((_a, _b, from, to) => this.spacingRanges.push({ from, to }));
              return transaction;
            }
            const changes = typedSpacing(transaction);
            return changes.length ? [transaction, { changes, sequential: true }] : transaction;
          }),
          yamlFrontmatter({ content: markdown({ extensions: [GFM] }) }), ...knowledgeFindMarks,
          sourcePlaceholder(options.placeholder || ''),
          EditorView.contentAttributes.of({ 'aria-label': 'Markdown 源码' }),
          indentUnit.of('    '),
          autocompletion({ override: [context => {
            const match = context.matchBefore(/\[\[[^\[\]\n]*$/);
            if (!match || this.core.excludedRanges(context.state.doc.toString()).some(range =>
              match.from >= range[0] && match.from < range[1])) return null;
            return {
              from: match.from + 2,
              options: (options.getNotes?.() ?? []).map(note => ({
                label: this.core.noteTitle(note),
                detail: note.knowledgeNote?.filePath,
                apply: (view, _completion, from, to) => {
                  const link = this.core.stableLink(note);
                  if (view.state.sliceDoc(to, to + 2) === ']]') to += 2;
                  view.dispatch({ changes: { from: from - 2, to, insert: link },
                    selection: { anchor: from - 2 + link.length }, userEvent: 'input.complete' });
                },
              })),
            };
          }] }),
          Prec.highest(keymap.of([{ key: 'Enter', run: view => {
            const { doc, selection: { main } } = view.state;
            const line = doc.lineAt(main.head);
            if (!main.empty || main.head !== line.to || !/^\s*[-+*]\s+\[[xX ]\]\s*$/.test(line.text)) return false;
            view.dispatch({ changes: { from: line.from, to: line.to }, userEvent: 'input' });
            return true;
          } }])),
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
          EditorView.domEventHandlers({
            paste: event => this.transferImages(event, event.clipboardData),
            drop: (event, view) => this.transferImages(event, event.dataTransfer, view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined),
            compositionstart: () => { this.ime = true; },
            compositionend: () => { this.finishComposition(); },
          }),
          EditorView.updateListener.of(update => this.onSourceUpdate(update)),
        ],
      }),
    });

    const owner = this;
    this.view = {
      get dom() { return owner.mode === 'edit' ? owner.tiptap.view.dom : owner.mode === 'source' ? owner.source.dom : owner.readHost; },
      get composing() { return owner.composing; },
      get contentDOM() { return owner.mode === 'source' ? owner.source.contentDOM : owner.tiptap.view.dom; },
      get state() {
        if (owner.mode !== 'edit') return owner.source.state;
        const { doc, selection } = owner.tiptap.state;
        return { doc, selection: { main: selection } };
      },
      focus: () => this.focusEditingSurface(),
      dispatch: spec => {
        if (this.mode !== 'edit') this.source.dispatch(spec);
        else if (spec.selection) this.setSelection({ start: spec.selection.anchor, end: spec.selection.head });
      },
      posAtCoords: point => this.mode === 'edit'
        ? this.tiptap.view.posAtCoords({ left: point.x, top: point.y })?.pos ?? null
        : this.source.posAtCoords(point),
      coordsAtPos: pos => this.mode === 'edit' ? this.tiptap.view.coordsAtPos(pos)
        : this.mode === 'source' ? this.source.coordsAtPos(pos) : null,
    };
    const signal = this.events.signal;
    this.imageResizer.addEventListener('pointerdown', event => this.resizeImage(event), { signal });
    this.imageResizer.addEventListener('keydown', event => this.resizeImageByKey(event), { signal });
    this.root.addEventListener('load', () => this.queueToolbar(), { signal, capture: true });
    this.root.addEventListener('keydown', event => this.linkShortcut(event), { signal, capture: true });
    this.root.addEventListener('keydown', event => this.shortcuts(event), { signal });
    this.root.addEventListener('keydown', event => this.inlineToolsShortcut(event), { signal, capture: true });
    this.root.addEventListener('focusin', () => this.queueToolbar(), { signal });
    this.root.addEventListener('focusout', () => this.queueToolbar(), { signal });
    this.root.addEventListener('click', event => this.handleLinkClick(event), { signal });
    this.root.addEventListener('pointermove', event => {
      if (this.mode !== 'edit' || this.inlineTools?.contains(event.target)) return;
      const hovered = event.target.closest?.('[data-edit-wiki]') || null;
      if (hovered === this.hoveredWiki) return;
      this.hoveredWiki = hovered;
      this.queueToolbar();
    }, { signal });
    this.root.addEventListener('pointerleave', () => {
      this.hoveredWiki = null;
      this.queueToolbar();
    }, { signal });
    this.root.addEventListener('contextmenu', event => this.handleContextMenu(event), { signal, capture: true });
    window.addEventListener('scroll', () => this.queueToolbar(), { signal, capture: true, passive: true });
    window.addEventListener('resize', () => this.queueToolbar(), { signal });
    const layout = new ResizeObserver(() => this.queueToolbar());
    layout.observe(this.root);
    signal.addEventListener('abort', () => layout.disconnect(), { once: true });
    this.setMode(options.mode);
    this.find = new TiptapFind(this);
    this.find.attach();
    instances.set(this.root, this);
  }

  get core() { return window.LoopKnowledgeCore; }

  surface(tag, className) {
    const element = document.createElement(tag);
    element.className = className;
    return element;
  }

  get composing() {
    return Boolean(this.ime || (this.mode === 'edit' ? this.tiptap?.view.composing : this.source?.composing));
  }

  finishComposition() {
    this.ime = false;
    clearTimeout(this.compositionTimer);
    this.compositionTimer = setTimeout(() => {
      if (this.destroyed || this.ime) return;
      if (this.composing) { this.finishComposition(); return; }
      if (this.mode === 'source' && this.spacingRanges?.length && this.options.autoSpacing?.()) {
        const changes = spacingAt(this.source.state, this.spacingRanges);
        if (changes.length) this.source.dispatch({ changes, userEvent: 'input.type.compose' });
      }
      this.spacingRanges = null;
      this.reportChange();
      if (this.pendingAssets.length) this.acceptSavedAssetReferences(this.pendingAssets.splice(0));
      for (const job of this.uploads) if (job.image) this.insertUploadedImage(job);
      if (this.requestedMode) {
        const mode = this.requestedMode;
        this.requestedMode = null;
        this.setMode(mode);
      }
      this.options.onSelectionChange?.();
    }, 25);
  }

  onSourceUpdate(update) {
    if (update.docChanged) {
      const breaks = new Map();
      for (const [pos, ending] of this.sourceFormat.breaks) {
        const next = update.changes.mapPos(pos, 1, MapMode.TrackAfter);
        if (next !== null) breaks.set(next, ending);
      }
      this.sourceFormat = { ...this.sourceFormat, breaks };
      for (const job of this.uploads) if (job.surface === 'source') job.pos = update.changes.mapPos(job.pos, 1);
      if (!this.loading) this.reportChange();
    }
    if ((update.selectionSet || update.docChanged) && !this.loading && !this.composing) this.options.onSelectionChange?.();
    if (this.mode === 'source' && !this.loading && this.find?.active) this.find.update();
  }

  reportChange() {
    if (this.destroyed || this.loading || this.composing || !this.mode) return;
    const markdown = this.getMarkdown();
    if (markdown === this.lastReported) return;
    this.lastReported = markdown;
    this.options.onChange?.(markdown);
  }

  getMarkdown() {
    if (this.composing) return this.lastReported;
    return this.mode === 'edit' ? this.editMarkdown() : this.sourceMarkdown();
  }

  editMarkdown() {
    const { doc } = this.tiptap.state;
    if (doc.eq(this.baseline)) return this.originalMarkdown;
    if (this.serializedDoc !== doc) {
      this.serializedDoc = doc;
      this.serializedMarkdown = this.preserveTaskMarkers(doc) ?? this.preserveImageReferenceSource(doc) ??
        tiptapJSONToMarkdown(this.tiptap.getJSON(), { originalMarkdown: this.originalMarkdown });
    }
    return this.serializedMarkdown;
  }

  // A checkbox edit only changes its marker. Keep untouched Markdown bytes,
  // including mixed line endings and optional spacing in legacy documents.
  preserveTaskMarkers(doc) {
    if (!/\[[ xX]\]/.test(this.originalMarkdown) || doc.content.size !== this.baseline.content.size) return null;
    const changed = new Map();
    let count = 0;
    this.baseline.descendants((node, pos) => {
      if (node.type.name !== 'taskItem') return;
      const current = doc.nodeAt(pos);
      if (current?.type === node.type && current.attrs.checked !== node.attrs.checked) changed.set(count, current.attrs.checked);
      count++;
    });
    if (!changed.size) return null;
    let index = 0;
    const markdown = this.originalMarkdown.replace(/^([ \t]*(?:[-+*]|\d+[.)])[ \t]+\[)([ xX])(?=\])/gm, (all, prefix) => {
      const checked = changed.get(index++);
      return checked === undefined ? all : prefix + (checked ? 'x' : ' ');
    });
    if (index !== count) return null;
    return createDocument(markdownToTiptapHTML(markdown), this.tiptap.schema).eq(doc) ? markdown : null;
  }

  preserveImageReferenceSource(doc) {
    if (doc.content.size !== this.baseline.content.size || !/^ {0,3}\[[^\]\r\n]+\]:/m.test(this.originalMarkdown)) return null;
    // An image-only layout edit must not inline the other uses of a shared
    // reference or remove its definition. Validate the patched source against
    // the actual editor document before returning it.
    const transform = new Transform(this.baseline);
    const updates = new Map();
    let imageCount = 0;
    doc.descendants((node, pos) => {
      if (node.type.name !== 'image') return;
      const previous = this.baseline.nodeAt(pos);
      if (previous?.type === node.type && node.attrs.title !== previous.attrs.title) {
        updates.set(imageCount, node.attrs);
        transform.setNodeAttribute(pos, 'title', node.attrs.title);
      }
      imageCount++;
    });
    if (!updates.size || !transform.doc.eq(doc)) return null;
    const format = this.core.sourceFormat(this.originalMarkdown);
    const source = EditorState.create({ doc: format.text, extensions: [
      yamlFrontmatter({ content: markdown({ extensions: [GFM] }) }),
    ] });
    const tree = ensureSyntaxTree(source, source.doc.length, 50);
    const changes = [];
    let index = 0;
    tree?.iterate({ enter: ({ name, node }) => {
      if (name !== 'Image') return;
      const attrs = updates.get(index++);
      if (!attrs) return false;
      const title = ' "' + attrs.title.replace(/&/g, '&amp;').replace(/\|/g, '&#124;').replace(/[\\"]/g, '\\$&') + '"';
      const destination = node.getChild('URL');
      if (destination) {
        const previous = node.getChild('LinkTitle');
        changes.push({ from: previous?.from ?? node.to - 1, to: previous?.to ?? node.to - 1,
          insert: previous ? title.trimStart() : title });
      } else {
        const closing = node.getChildren('LinkMark').find(mark => source.sliceDoc(mark.from, mark.to) === ']');
        if (closing) changes.push({ from: closing.to, to: node.to, insert: `(<${attrs.src.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)}>${title})` });
      }
      return false;
    } });
    if (index !== imageCount || changes.length !== updates.size) return null;
    const patched = this.core.serializeSource(source.update({ changes }).newDoc.toString(), format);
    const roundTrip = createDocument(markdownToTiptapHTML(patched), this.tiptap.schema);
    return roundTrip.eq(doc) ? patched : null;
  }

  getEditorText() { return this.core.sourceFormat(this.getMarkdown()).text; }

  sourceMarkdown() {
    return this.core.serializeSource(this.source.state.doc.toString(), this.sourceFormat);
  }

  syncSource(markdown, addToHistory = false) {
    const format = this.core.sourceFormat(markdown);
    const doc = this.source.state.doc.toString();
    if (doc !== format.text) {
      // Replace only the changed range, so selections and pending image anchors
      // outside it stay where the user left them.
      let from = 0;
      while (from < doc.length && doc[from] === format.text[from]) from++;
      let to = doc.length, end = format.text.length;
      while (to > from && end > from && doc[to - 1] === format.text[end - 1]) { to--; end--; }
      this.source.dispatch({ changes: { from, to, insert: format.text.slice(from, end) }, annotations: Transaction.addToHistory.of(addToHistory) });
    }
    this.sourceFormat = format;
  }

  replaceMarkdown(markdown) {
    if (this.destroyed || this.composing) return false;
    this.loading = true;
    try {
      if (this.mode === 'edit') this.loadEdit(markdown);
      else this.syncSource(markdown, true);
      if (this.mode === 'preview') this.renderReading();
    } finally {
      this.loading = false;
    }
    this.reportChange();
    return true;
  }

  setMode(mode = 'edit') {
    if (!modes.includes(mode)) mode = 'edit';
    if (this.options.allowEditing?.() === false) mode = 'preview';
    if (mode === 'edit' && this.options.sourceOnly?.()) mode = 'source';
    if (this.composing) { this.requestedMode = mode; return; }
    if (this.destroyed) return;
    this.find?.attach();
    if (this.mode === mode) return;
    this.cancelImageResize?.();
    this.closeCellMenu();
    const previous = this.mode;
    const focused = this.root.contains(document.activeElement) && !this.find?.dom.contains(document.activeElement);
    this.loading = true;
    try {
      if (previous === 'edit') this.syncSource(this.getMarkdown());
      const text = this.sourceMarkdown();
      if (mode === 'edit' && text !== this.editMarkdown()) this.loadEdit(text);
      this.mode = mode;
      this.root.dataset.mode = mode;
      this.editHost.hidden = mode !== 'edit';
      this.sourceHost.hidden = mode !== 'source';
      this.readHost.hidden = mode !== 'preview';
      if (mode === 'preview') this.renderReading();
      if (mode === 'source') this.source.requestMeasure();
    } finally {
      this.loading = false;
    }
    if (focused) this.focusEditingSurface();
    if (this.find) {
      this.find.syncQuery();
      this.find.update(true);
      if (this.find.active && this.find.index < 0) this.find.move(1, true);
    }
    this.queueToolbar();
    this.options.onSelectionChange?.();
  }

  loadEdit(markdown) {
    // Keep the replacement undoable as its own event. Its range covers every
    // position, so a quick edit would otherwise be grouped into it.
    const { state, view } = this.tiptap;
    const next = createDocument(markdownToTiptapHTML(markdown), state.schema);
    if (!state.doc.eq(next)) {
      const tr = closeHistory(state.tr.replaceWith(0, state.doc.content.size, next.content));
      tr.setSelection(Selection.near(tr.doc.resolve(clamp(state.selection.head, tr.doc.content.size))));
      view.dispatch(tr);
      view.dispatch(closeHistory(view.state.tr).setMeta('skipTrailingNode', true));
    }
    this.originalMarkdown = markdown;
    this.baseline = this.tiptap.state.doc;
    this.serializedDoc = null;
  }

  renderReading() {
    this.readHost.innerHTML = readingWithTables(this.renderer, this.getEditorText(), this.options, this.safeURL, this.core);
    for (const table of this.readHost.querySelectorAll('table')) {
      if (table.parentElement.classList.contains('kn-tiptap-reading-table') || table.closest('.kn-embed-body')) continue;
      const wrapper = this.surface('div', 'kn-tiptap-reading-table');
      if (table.dataset.sourceLine !== undefined) wrapper.dataset.sourceLine = table.dataset.sourceLine;
      table.replaceWith(wrapper);
      wrapper.append(table);
    }
    for (const box of this.readHost.querySelectorAll('input[type="checkbox"]')) box.disabled = true;
    this.updateTableLayout();
    if (this.find?.active && !this.loading) this.find.update(true);
    const rendered = this.readHost.firstChild;
    void this.renderer.enhance(this.readHost).then(() => {
      if (!this.destroyed && this.mode === 'preview' && this.find?.active && this.readHost.firstChild === rendered) this.find.update(true);
    });
  }

  async copyCode(button) {
    const text = button.closest('.kn-code')?.querySelector('pre code')?.textContent;
    if (text == null) return;
    try {
      await navigator.clipboard.writeText(text.replace(/\n$/, ''));
      button.textContent = '已复制';
    } catch {
      button.textContent = '复制失败';
    }
    setTimeout(() => { if (button.isConnected) button.textContent = '复制'; }, 1800);
  }

  handleLinkClick(event) {
    if (this.mode === 'preview' && this.readHost.contains(event.target)) {
      const copy = event.target.closest('.kn-code-copy');
      if (copy) return void this.copyCode(copy);
      const wiki = event.target.closest('[data-note-target]');
      if (wiki) {
        event.preventDefault();
        this.options.onOpenLink?.({ target: wiki.dataset.noteTarget, anchor: wiki.dataset.noteAnchor });
        return;
      }
    } else if (this.mode !== 'edit' || !this.editHost.contains(event.target)) return;
    const decorated = this.mode === 'edit' && event.target.closest('[data-edit-wiki]');
    if (decorated && !event.shiftKey && !this.composing) {
      event.preventDefault();
      this.options.onOpenLink?.({ target: decorated.dataset.editWiki, anchor: decorated.dataset.wikiAnchor });
      return;
    }
    if (this.mode === 'edit' && (event.metaKey || event.ctrlKey)) {
      const hit = this.tiptap.view.posAtCoords({ left: event.clientX, top: event.clientY });
      const wiki = hit && this.wikiAt(hit.pos);
      if (wiki) {
        event.preventDefault();
        this.options.onOpenLink?.(wiki);
        return;
      }
    }
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    if (this.mode === 'edit' && !(event.metaKey || event.ctrlKey)) return;
    this.openMarkdownLink(link.dataset.relativeNote || link.getAttribute('href'));
  }

  openMarkdownLink(url) {
    const href = this.safeURL(url?.replaceAll(' ', '%20'));
    if (!href) return false;
    if (href.startsWith('#')) {
      let anchor = href.slice(1);
      try { anchor = decodeURIComponent(anchor); } catch { /* Use the original fragment. */ }
      this.locateAnchor(anchor);
    } else if (/^(https?:|mailto:)/i.test(href)) this.options.onExternalLink?.(href);
    else this.options.onRelativeLink?.(href);
    return true;
  }

  sourceLinkAt(pos) {
    const { state } = this.source;
    const source = state.doc.toString();
    const wiki = this.core.links(source).find(link => link.from < pos && pos < link.to);
    if (wiki) return { wiki };
    let node = ensureSyntaxTree(state, Math.min(state.doc.length, pos + 100))
      ?.resolveInner(pos, -1);
    while (node && node.name !== 'Link' && node.name !== 'Autolink') node = node.parent;
    if (!node || pos <= node.from || pos >= node.to) return null;
    const destination = node.getChild('URL');
    if (!destination) return null;
    return { url: source.slice(destination.from, destination.to).replace(/^<|>$/g, '') };
  }

  linkShortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || this.composing ||
        event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    const surface = this.mode === 'source' ? this.source.contentDOM :
      this.mode === 'edit' ? this.tiptap.view.dom : null;
    if (!surface?.contains(event.target)) return;
    const { doc, schema, selection } = this.tiptap.state;
    const pos = selection.empty ? selection.head : selection.from;
    const wiki = this.mode === 'edit' && selection instanceof TextSelection ? this.wikiAt(pos) : null;
    const link = this.mode === 'edit' && selection instanceof TextSelection
      ? schema.marks.link.isInSet(doc.resolve(pos).nodeAfter?.marks ?? [])
      : null;
    // Keep the existing intra-cell line break when there is no link to open.
    if (this.mode === 'edit' && !link && !wiki && isInTable(this.tiptap.state)) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.mode === 'source') {
      const selection = this.source.state.selection.main;
      const link = this.sourceLinkAt(selection.empty ? selection.head : selection.from + 1);
      if (link?.wiki) this.options.onOpenLink?.(link.wiki);
      else if (link) this.openMarkdownLink(link.url);
    } else if (wiki) this.options.onOpenLink?.(wiki);
    else if (link) this.openMarkdownLink(link.attrs.href);
  }

  wikiAt(pos) {
    const selection = this.tiptap.state.doc.resolve(pos);
    if (!selection.parent.isTextblock || selection.parent.type.spec.code) return null;
    const text = selection.parent.textBetween(0, selection.parent.content.size, '\n', '\n');
    return this.core.links(text).find(link => link.from <= selection.parentOffset && selection.parentOffset < link.to) || null;
  }

  finishTableOnEnter(view, event) {
    if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        event.isComposing || event.keyCode === 229 || this.composing) return false;
    const { doc, selection } = view.state;
    if (!(selection instanceof TextSelection) || !isInTable(view.state)) return false;
    const cell = cellAround(selection.$head);
    if (!cell || cell.pos !== cellAround(selection.$anchor)?.pos) return false;
    event.preventDefault();
    if (!event.repeat && !this.tableSave) void this.saveInlineTable(view, doc, selection);
    return true;
  }

  async saveInlineTable(view, doc, selection) {
    this.tableSave = true;
    const unchanged = () => !this.destroyed && this.mode === 'edit' && this.root.isConnected &&
      view.hasFocus() && view.state.doc === doc && view.state.selection.eq(selection);
    try {
      const result = await this.options.onFinishInput?.();
      if (result === false || result?.success === false || result?.canceled) {
        throw new Error(result?.message || '本地保存失败，请重试');
      }
      this.tableSaveStatus.textContent = '';
      if (unchanged()) {
        const table = view.nodeDOM(findTable(selection.$head).pos);
        table.tabIndex = -1;
        table.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!this.destroyed) this.tableSaveStatus.textContent = error.message;
    } finally {
      this.tableSave = false;
    }
  }

  preserveContextSelection(event) {
    if (event.button !== 2 && !(event.button === 0 && event.ctrlKey && /Mac/.test(navigator.platform))) return false;
    if (!event.target.closest?.('td,th,img')) return false;
    // Block native caret placement and ProseMirror's resize/drag handlers.
    event.preventDefault();
    return true;
  }

  handleContextMenu(event) {
    if (this.composing || event.isComposing) return;
    const edit = this.mode === 'edit' && this.editHost.contains(event.target);
    const preview = this.mode === 'preview' && this.readHost.contains(event.target);
    if (!edit && !preview) return;
    const point = { x: event.clientX, y: event.clientY };
    const image = event.target.closest('img:not(.ProseMirror-separator)');
    const link = event.target.closest('a[href]');
    const href = link && !image && this.safeURL((link.dataset.relativeNote || link.getAttribute('href')).replaceAll(' ', '%20'));
    if (href && !href.startsWith('#')) {
      event.preventDefault();
      event.stopPropagation();
      this.closeCellMenu();
      this.options.onResourceMenu?.(href, link, point);
      return;
    }
    const cell = edit && event.target.closest('td,th');
    if (!image && !cell) return;
    event.preventDefault();
    event.stopPropagation();
    if (image) {
      this.closeCellMenu();
      this.options.onImageMenu?.(image, point, () => this.copyImage(image), edit ? this.editImageLayout(image) : null);
    } else {
      const { view } = this.tiptap;
      const { state } = view;
      const $cell = cellAround(state.doc.resolve(view.posAtDOM(cell, 0)));
      if (!$cell) return;
      this.selectContextCell($cell, point);
      this.openCellMenu(point);
    }
  }

  selectContextCell($cell, point) {
    const { state, view } = this.tiptap;
    const { selection, doc } = state;
    if (selection instanceof CellSelection) {
      let selected = false;
      selection.forEachCell((_node, pos) => { if (pos === $cell.pos) selected = true; });
      if (selected) return;
    }
    const hit = view.posAtCoords({ left: point.x, top: point.y });
    const $hit = hit && doc.resolve(hit.pos);
    const inside = $hit && cellAround($hit)?.pos === $cell.pos;
    let next = inside && Selection.findFrom($hit, 1, true);
    if (!next || cellAround(next.$head)?.pos !== $cell.pos) next = Selection.findFrom(doc.resolve($cell.pos + 1), 1, true);
    if (!next || cellAround(next.$head)?.pos !== $cell.pos) next = new CellSelection($cell);
    if (!next.eq(selection)) view.dispatch(state.tr.setSelection(next));
  }

  cellAlignment() {
    const { state } = this.tiptap;
    if (!isInTable(state)) return null;
    const values = new Set();
    if (state.selection instanceof CellSelection) {
      state.selection.forEachCell(node => values.add(node.attrs.textAlign ?? 'left'));
    } else values.add(selectionCell(state).nodeAfter.attrs.textAlign ?? 'left');
    return values.size === 1 ? values.values().next().value : null;
  }

  openCellMenu(point) {
    this.closeCellMenu();
    const menu = this.surface('div', 'surface-popover wb-menu kn-tiptap-cell-menu');
    const list = this.surface('div', 'wb-menu-list');
    const can = this.tiptap.can();
    const alignment = this.cellAlignment();
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '表格操作');
    menu.setAttribute('data-light-dismiss', '');
    menu.append(list);
    const enabled = [];
    const row = this.activeTableRow();
    const groups = row && !isHeaderRow(row) ? [...cellMenuGroups, [['row-fit', '自动行高']]] : cellMenuGroups;
    for (const [index, group] of groups.entries()) {
      if (index > 0) {
        const divider = this.surface('div', 'menu-divider');
        divider.setAttribute('role', 'separator');
        list.append(divider);
      }
      for (const [operation, label, value] of group) {
        const button = document.createElement('button');
        button.type = 'button';
        const text = document.createElement('span');
        text.textContent = label;
        button.append(text);
        button.setAttribute('role', value ? 'menuitemradio' : 'menuitem');
        button.tabIndex = -1;
        if (value) {
          const checked = alignment === value;
          button.setAttribute('aria-checked', String(checked));
          if (checked) button.insertAdjacentHTML('beforeend', window.shellIcon('check'));
        } else button.disabled = operation === 'row-fit' ? !row.style.height : !can[tableCommands[operation]]();
        if (!button.disabled) enabled.push(button);
        button.addEventListener('mousedown', event => event.preventDefault());
        button.addEventListener('click', () => {
          this.closeCellMenu(true);
          this.table(operation, value);
        });
        list.append(button);
      }
    }
    const events = new AbortController();
    const { signal } = events;
    this.cellMenu = { menu, events };
    const overlay = document.getElementById('overlay');
    if (overlay?.firstElementChild) window.shellCloseOverlay?.({ restoreFocus: false });
    (overlay && !overlay.firstElementChild ? overlay : document.body).append(menu);
    menu.style.left = Math.max(8, Math.min(point.x, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(point.y, window.innerHeight - menu.offsetHeight - 8)) + 'px';
    const focus = button => {
      for (const item of enabled) item.tabIndex = Number(item === button) - 1;
      button?.focus({ preventScroll: true });
      if (button) {
        const bounds = button.getBoundingClientRect(), box = list.getBoundingClientRect();
        if (bounds.top < box.top) list.scrollTop += bounds.top - box.top;
        else if (bounds.bottom > box.bottom) list.scrollTop += bounds.bottom - box.bottom;
      }
    };
    window.addEventListener('keydown', event => {
      if (!menu.contains(event.target)) return;
      const { key } = event;
      if (key === 'Tab') { this.closeCellMenu(true); return; }
      if (!['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'Escape') this.closeCellMenu(true);
      else {
        const active = enabled.indexOf(document.activeElement);
        const index = key === 'Home' ? 0 : key === 'End' ? enabled.length - 1
          : (active + (key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
        focus(enabled[index]);
      }
    }, { signal, capture: true });
    window.addEventListener('pointerdown', event => {
      if (!menu.contains(event.target)) this.closeCellMenu();
    }, { signal, capture: true });
    window.addEventListener('resize', () => this.closeCellMenu(true), { signal });
    window.addEventListener('blur', () => this.closeCellMenu(), { signal });
    focus(enabled[0]);
  }

  closeCellMenu(restoreFocus = false) {
    if (!this.cellMenu) return;
    const { menu, events } = this.cellMenu;
    this.cellMenu = null;
    events.abort();
    menu.remove();
    if (restoreFocus && this.root.isConnected) this.focusEditingSurface();
  }

  editImageLayout(image) {
    const findImage = () => {
      if (!image.isConnected || this.mode !== 'edit' || this.composing) return null;
      const { state, view } = this.tiptap;
      const pos = view.posAtDOM(image, 0);
      const node = state.doc.nodeAt(pos);
      return node?.type.name === 'image' ? { state, view, pos, node } : null;
    };
    const imageNode = findImage();
    const layout = this.options.imageLayout?.(imageNode?.node.attrs.title);
    if (!imageNode || !layout) return null;
    return {
      ...layout,
      set: patch => {
        const current = findImage();
        if (!current) return;
        const { state, view, pos, node } = current;
        const layout = this.options.imageLayout(node.attrs.title);
        const { title, align, width } = { ...layout, ...patch };
        if (!normalizedAlignment(align) || (width && (!Number.isFinite(width) || width < 32))) return;
        const suffix = `[loop-image ${width ? 'width=' + width + ' ' : ''}align=${align}]`;
        const next = [title, suffix].filter(Boolean).join(' ');
        if (next !== node.attrs.title) view.dispatch(closeHistory(state.tr.setNodeAttribute(pos, 'title', next)));
      },
      remove: image.closest('td,th') ? () => {
        const current = findImage();
        if (current) current.view.dispatch(current.state.tr.delete(current.pos, current.pos + current.node.nodeSize));
      } : null,
    };
  }

  selectedImage() {
    if (this.mode !== 'edit') return null;
    const { view, state } = this.tiptap;
    const { selection } = state;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return null;
    const image = view.nodeDOM(selection.from);
    return image instanceof HTMLImageElement && image.naturalWidth ? image : null;
  }

  copySelectedImage(event) {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
        event.isComposing || this.composing || event.key.toLowerCase() !== 'c') return false;
    const image = this.selectedImage();
    if (!image) return false;
    void this.copyImage(image);
    return true;
  }

  positionImageResizer() {
    const image = this.selectedImage();
    const button = this.imageResizer;
    if (!image?.getClientRects().length) { button.hidden = true; return; }
    const box = image.getBoundingClientRect();
    const body = viewportScroll(this.root).getBoundingClientRect();
    button.hidden = box.bottom < body.top || box.bottom > body.bottom;
    if (button.hidden) return;
    const root = this.root.getBoundingClientRect();
    button.classList.toggle('is-small', box.width < 36 || box.height < 36);
    button.style.left = `${box.right - root.left}px`;
    button.style.top = `${box.bottom - root.top}px`;
  }

  resizeImageByKey(event) {
    if (event.isComposing || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const image = this.selectedImage();
    if (!image) return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 10 : -10;
    this.editImageLayout(image)?.set({ width: Math.max(32, Math.round(image.getBoundingClientRect().width) + delta) });
  }

  resizeImage(event) {
    const image = this.selectedImage();
    if (!image || this.composing || event.button !== 0) return;
    const layout = this.editImageLayout(image);
    if (!layout) return;
    event.preventDefault();
    this.cancelImageResize?.();
    const { doc } = this.tiptap.state;
    const box = image.getBoundingClientRect();
    const ratio = image.naturalWidth / image.naturalHeight;
    const max = Math.min(12000, (image.closest('p') ?? this.tiptap.view.dom).clientWidth);
    const original = image.style.width;
    const label = document.createElement('span');
    label.className = 'kn-image-size';
    label.setAttribute('aria-hidden', 'true');
    this.imageResizer.append(label);
    let width = box.width;
    label.textContent = `${Math.round(width)} px`;
    const controller = new AbortController();
    const { signal } = controller;
    const finish = commit => {
      controller.abort();
      this.events.signal.removeEventListener('abort', cancel);
      this.cancelImageResize = null;
      label.remove();
      image.style.width = original;
      if (commit && this.tiptap.state.doc === doc && width !== box.width) layout.set({ width });
      this.positionImageResizer();
    };
    const cancel = () => finish(false);
    this.cancelImageResize = cancel;
    this.events.signal.addEventListener('abort', cancel, { once: true });
    window.addEventListener('pointermove', move => {
      if (move.pointerId !== event.pointerId) return;
      if (this.tiptap.state.doc !== doc || !image.isConnected) { cancel(); return; }
      move.preventDefault();
      const dx = move.clientX - event.clientX;
      const dy = (move.clientY - event.clientY) * ratio;
      width = Math.round(Math.max(32, Math.min(max, box.width + (Math.abs(dx) >= Math.abs(dy) ? dx : dy))));
      image.style.width = `${width}px`;
      label.textContent = `${width} px`;
      this.positionImageResizer();
    }, { signal, passive: false });
    window.addEventListener('pointerup', up => { if (up.pointerId === event.pointerId) finish(true); }, { signal });
    window.addEventListener('pointercancel', cancelEvent => { if (cancelEvent.pointerId === event.pointerId) cancel(); }, { signal });
    window.addEventListener('blur', cancel, { signal });
    document.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    }, { signal, capture: true });
  }

  async copyImage(image) {
    try {
      let source = image.currentSrc || image.src;
      const copy = data => window.personalTaskTrack?.clipboard?.copyImage(data);
      const rasterize = async picture => {
        await picture.decode();
        const canvas = document.createElement('canvas');
        canvas.width = picture.naturalWidth;
        canvas.height = picture.naturalHeight;
        canvas.getContext('2d').drawImage(picture, 0, 0);
        return canvas.toDataURL('image/png');
      };
      if (!/^(?:data:image\/(?:png|jpeg|gif|webp|avif|bmp);|https?:\/\/)/i.test(source)) source = await rasterize(image);
      let result = await copy(source);
      if (result?.code === 'RASTERIZE_SVG') {
        const url = this.safeURL(result.source, true);
        if (!url) throw new Error('这张图片无法安全转换');
        const image = new window.Image();
        image.src = url;
        result = await copy(await rasterize(image));
      }
      if (!result?.success) throw new Error(result?.message || '当前环境无法复制图片');
      this.options.onFeedback?.('已复制图片');
      return true;
    } catch (error) {
      this.options.onFeedback?.(error.message || '复制图片失败');
      return false;
    }
  }

  shortcuts(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || this.composing) return;
    const key = event.key.toLowerCase();
    const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
    if (key === 'escape' && this.find.active) {
      event.preventDefault();
      event.stopPropagation();
      this.find.clear(true);
      return;
    }
    if (key === 'f3' || (mod && key === 'g')) {
      event.preventDefault();
      event.stopPropagation();
      this.find.step(event.shiftKey ? -1 : 1);
      return;
    }
    if (!mod || event.shiftKey || !['s', '/', 'f'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 's') this.options.onSave?.();
    else if (key === 'f') this.openSearch();
    else {
      const mode = this.mode === 'source' ? 'edit' : 'source';
      if (this.options.onModeChange) this.options.onModeChange(mode);
      else this.setMode(mode);
    }
  }

  focusEditingSurface() {
    if (this.mode === 'edit') this.tiptap.view.focus();
    else if (this.mode === 'source') this.source.focus();
    else this.readHost.focus({ preventScroll: true });
  }

  getSelection() {
    const selection = this.view.state.selection.main;
    return { start: selection.anchor, end: selection.head, mode: this.mode,
      bookmark: this.mode === 'edit' ? selection.getBookmark() : null,
      doc: this.view.state.doc };
  }

  setSelection(range) {
    if (!range || this.composing) return;
    if (this.mode === 'edit') {
      const { view, state } = this.tiptap;
      const { doc } = state;
      const anchor = clamp(range.start, doc.content.size);
      const head = clamp(range.end ?? range.start, doc.content.size);
      const selection = range.doc === doc && range.bookmark ? range.bookmark.resolve(doc)
        : TextSelection.between(doc.resolve(anchor), doc.resolve(head));
      if (!selection.eq(state.selection)) view.dispatch(state.tr.setSelection(selection));
    } else {
      const length = this.source.state.doc.length;
      this.source.dispatch({ selection: { anchor: clamp(range.start, length), head: clamp(range.end ?? range.start, length) } });
    }
  }

  restoreSelection(range) {
    if (range?.mode && range.mode !== this.mode) return;
    this.setSelection(range);
    this.focusEditingSurface();
  }

  captureNavigationState() {
    const scroll = viewportScroll(this.root);
    return { selection: this.getSelection(), top: scroll?.scrollTop, left: scroll?.scrollLeft };
  }

  restoreNavigationState(saved) {
    if (!saved || this.destroyed) return;
    if (saved.selection?.mode === this.mode) this.setSelection(saved.selection);
    viewportScroll(this.root)?.scrollTo(saved.left ?? 0, saved.top ?? 0);
  }

  selectedText() {
    const { state } = this.view;
    const { from, to } = state.selection.main;
    if (this.mode !== 'edit') return state.doc.sliceString(from, to);
    const selection = this.tiptap.state.selection;
    if (selection instanceof CellSelection) {
      const rows = [];
      selection.content().content.forEach(row => {
        const cells = [];
        row.forEach(cell => cells.push(cell.textContent));
        rows.push(cells.join('\t'));
      });
      return rows.join('\n');
    }
    return state.doc.textBetween(from, to, '\n');
  }

  selectEditingSurface() {
    if (this.composing) return;
    if (this.mode === 'edit') {
      const { state, view } = this.tiptap;
      view.dispatch(state.tr.setSelection(new AllSelection(state.doc)));
    } else if (this.mode === 'source') this.setSelection({ start: 0, end: this.source.state.doc.length });
    this.focusEditingSurface();
  }

  insertText(text) {
    if (this.mode === 'preview' || this.composing) return false;
    if (this.mode === 'source') {
      this.source.dispatch(this.source.state.replaceSelection(String(text)));
    } else {
      const { state, view } = this.tiptap;
      const lines = String(text).split(/\r\n?|\n/);
      let tr = state.tr.insertText(lines[0]);
      for (const line of lines.slice(1)) {
        if (tr.selection.$from.parent.type.spec.code) tr.insertText('\n' + line);
        else if (tr.selection.$from.parent.canReplaceWith(tr.selection.$from.index(), tr.selection.$from.index(), state.schema.nodes.hardBreak)) {
          tr.replaceSelectionWith(state.schema.nodes.hardBreak.create(), false).insertText(line);
        } else tr.insertText(' ' + line);
      }
      if (tr.docChanged) view.dispatch(tr.scrollIntoView());
    }
    this.focusEditingSurface();
    return true;
  }

  selectedLink() {
    if (this.mode === 'source') {
      const { doc, selection: { main } } = this.source.state;
      const link = window.LoopShareMarkdown?.scan(doc.toString()).find(ref => ref.kind === 'link' && !ref.image &&
        !ref.definition && main.from >= ref.from && main.to <= ref.to);
      return link ? { ...link, href: link.destination } : null;
    }
    if (this.mode !== 'edit' || !this.tiptap.isActive('link')) return null;
    return this.tiptap.getAttributes('link');
  }

  canLinkSelection() {
    if (this.mode === 'source') {
      const { doc, selection: { main } } = this.source.state;
      return doc.lineAt(main.from).number === doc.lineAt(main.to).number;
    }
    if (this.mode !== 'edit') return false;
    const { selection } = this.tiptap.state;
    return selection instanceof TextSelection && selection.$from.sameParent(selection.$to) &&
      !selection.$from.parent.type.spec.code;
  }

  clearInlineFormat() { return this.format('clear'); }

  getFormatState() {
    if (this.mode === 'preview') return { heading: '0', undo: false, redo: false };
    if (this.mode === 'source') {
      const { state } = this.source;
      const { head } = state.selection.main;
      const names = [];
      for (let node = ensureSyntaxTree(state, head)?.resolveInner(head, -1); node; node = node.parent) names.push(node.name);
      const inline = names.includes('InlineCode');
      return {
        bold: names.includes('StrongEmphasis'), italic: names.includes('Emphasis'), strike: names.includes('Strikethrough'),
        inline, inlineCode: inline, highlight: /==[^=]*$/.test(state.doc.sliceString(state.doc.lineAt(head).from, head)) &&
          /^[^=]*==/.test(state.doc.sliceString(head, state.doc.lineAt(head).to)),
        heading: names.find(name => /^(?:ATX|Setext)Heading[1-6]$/.test(name))?.slice(-1) ?? '0',
        bullet: names.includes('BulletList'), ordered: names.includes('OrderedList'), task: names.includes('Task'),
        quote: names.includes('Blockquote'),
        code: names.includes('FencedCode') || names.includes('CodeBlock'), link: names.includes('Link'),
        undo: !!sourceUndoDepth(state), redo: !!sourceRedoDepth(state),
      };
    }
    const { tiptap } = this;
    const inline = tiptap.isActive('code');
    return {
      bold: tiptap.isActive('bold'), italic: tiptap.isActive('italic'), strike: tiptap.isActive('strike'),
      inline, inlineCode: inline, highlight: tiptap.isActive('highlight'), heading: String(tiptap.getAttributes('heading').level || 0),
      bullet: tiptap.isActive('bulletList'), ordered: tiptap.isActive('orderedList'), task: tiptap.isActive('taskList'),
      quote: tiptap.isActive('blockquote'), code: tiptap.isActive('codeBlock'), link: tiptap.isActive('link'),
      undo: !!undoDepth(tiptap.state), redo: !!redoDepth(tiptap.state),
    };
  }

  format(action, value) {
    if (this.mode === 'preview' || this.composing) return false;
    action = modeAliases[action] || action;
    if (action === 'table') return this.table('insert', value);
    if (this.mode === 'source') return this.formatSource(action, value);
    const { commands } = this.tiptap;
    let applied;
    if (action === 'heading') {
      const level = Number(value);
      applied = level ? commands.setHeading({ level: clamp(level, 6) || 1 }) : commands.setParagraph();
    } else if (action === 'link') {
      const href = this.safeURL(value);
      if (!href || !this.canLinkSelection()) return false;
      const { state, view } = this.tiptap;
      if (state.selection.empty) {
        const { from } = state.selection;
        view.dispatch(state.tr.insertText(href).addMark(from, from + href.length, state.schema.marks.link.create({ href })));
        applied = true;
      } else applied = commands.setLink({ href });
    } else if (action === 'clear') applied = commands.unsetAllMarks();
    else if (action === 'diagram') applied = commands.insertContent({
      type: 'codeBlock', attrs: { language: 'mermaid' }, content: [{ type: 'text', text: mermaidExample }],
    });
    else if (action === 'image') {
      const image = imageFromMarkdown(value, this.tiptap.schema);
      applied = !!image && commands.setImage(image.attrs);
    } else if (action === 'indent' || action === 'outdent') {
      const item = this.tiptap.isActive('taskItem') ? 'taskItem' : 'listItem';
      applied = action === 'indent' ? commands.sinkListItem(item) : commands.liftListItem(item);
    } else if (formatCommands[action]) applied = commands[formatCommands[action]]();
    else return false;
    if (applied) this.focusEditingSurface();
    return applied;
  }

  formatSource(action, value) {
    const { source } = this;
    if (action === 'undo' || action === 'redo') {
      const applied = (action === 'undo' ? undo : redo)(source);
      source.focus();
      return applied;
    }
    const { doc, selection: { main } } = source.state;
    const text = doc.sliceString(main.from, main.to);
    const marks = { bold: '**', italic: '*', strike: '~~', inlineCode: '`', highlight: '==' };
    const prefix = { bulletList: '- ', taskList: '- [ ] ', blockquote: '> ' };
    if (action === 'unlink') {
      const link = this.selectedLink();
      if (!link) return false;
      const project = pos => link.from + clamp(pos - link.labelFrom, link.labelTo - link.labelFrom);
      source.dispatch({
        changes: { from: link.from, to: link.to, insert: doc.sliceString(link.labelFrom, link.labelTo) },
        selection: { anchor: project(main.anchor), head: project(main.head) }, userEvent: 'input.format', annotations: isolateHistory.of('full'),
      });
      source.focus();
      return true;
    }
    if (action === 'indent' || action === 'outdent') {
      const first = doc.lineAt(main.from).number, last = doc.lineAt(Math.max(main.from, main.to - 1)).number;
      const changes = [];
      for (let number = first; number <= last; number++) {
        const line = doc.line(number);
        const indent = /^(?: {1,2}|\t)/.exec(line.text)?.[0] ?? '';
        if (action === 'indent') changes.push({ from: line.from, insert: '  ' });
        else if (indent) changes.push({ from: line.from, to: line.from + indent.length });
      }
      if (!changes.length) return false;
      source.dispatch({ changes, userEvent: 'input.format', annotations: isolateHistory.of('full') });
      source.focus();
      return true;
    }
    if (marks[action]) {
      const marker = marks[action];
      const changes = [];
      const first = doc.lineAt(main.from), last = doc.lineAt(Math.max(main.from, main.to - 1));
      for (let n = first.number; n <= last.number; n++) {
        const line = doc.line(n);
        let from = Math.max(line.from, main.from), to = Math.min(line.to, main.to);
        if (!main.empty) {
          if (from === line.from) from += /^\s*(?:(?:#{1,6}|>|[-+*](?: \[[ xX]\])?|\d+[.)])\s+)?/.exec(line.text)[0].length;
          to -= /\s*$/.exec(doc.sliceString(Math.min(from, to), to))[0].length;
          if (to <= from) continue;
        }
        const wrapped = doc.sliceString(Math.max(0, from - marker.length), from) === marker &&
          doc.sliceString(to, to + marker.length) === marker;
        const part = doc.sliceString(from, to);
        if (wrapped) changes.push({ from: from - marker.length, to: to + marker.length, insert: part });
        else if (part.length > marker.length * 2 && part.startsWith(marker) && part.endsWith(marker))
          changes.push({ from, to, insert: part.slice(marker.length, -marker.length) });
        else changes.push({ from, to, insert: marker + part + marker });
      }
      if (!changes.length) return false;
      const single = changes.length === 1;
      const item = changes[0];
      const padding = item.insert.length > item.to - item.from ? marker.length : 0;
      const start = item.from + padding, end = item.from + item.insert.length - padding;
      const span = single ? [start, end] : [main.from, main.to + changes.reduce((d, c) => d + c.insert.length - c.to + c.from, 0)];
      const [anchor, head] = main.anchor > main.head ? span.reverse() : span;
      source.dispatch({ changes, selection: { anchor, head }, userEvent: 'input.format', annotations: isolateHistory.of('full') });
      source.focus();
      return true;
    }
    if (action === 'heading' || action === 'orderedList' || prefix[action]) {
      const first = doc.lineAt(main.from), last = doc.lineAt(Math.max(main.from, main.to - 1));
      const level = clamp(value, 6);
      const changes = [];
      for (let line = first.number; line <= last.number; line++) {
        const current = doc.line(line);
        if (first.number !== last.number && !current.text.trim()) continue;
        const marker = /^(\s*)(?:#{1,6} +|[-*+] +(?:\[[ xX]\] +)?|\d+[.)] +|> *)?/.exec(current.text);
        const next = action === 'heading' ? (level ? '#'.repeat(level) + ' ' : '')
          : action === 'orderedList' ? (changes.length + 1) + '. ' : prefix[action];
        changes.push({ from: current.from + marker[1].length, to: current.from + marker[0].length, insert: next });
      }
      source.dispatch({ changes, userEvent: 'input.format', annotations: isolateHistory.of('full') });
      source.focus();
      return true;
    }
    if (action === 'link' && this.safeURL(value)) return this.insertText('[' + (text || value).replace(/[\[\]\\]/g, '\\$&') + '](' + value.replace(/[()\\]/g, '\\$&') + ')');
    if (action === 'codeBlock') {
      const fence = '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length + 1)));
      const opening = '\n\n' + fence + 'text\n';
      const cursor = main.from + opening.length;
      source.dispatch({ changes: { from: main.from, to: main.to, insert: opening + text + '\n' + fence + '\n\n' },
        selection: { anchor: cursor, head: cursor + text.length }, annotations: isolateHistory.of('full') });
      source.focus();
      return true;
    }
    if (action === 'hr') return this.insertText('\n\n---\n\n');
    if (action === 'diagram') return this.insertText('\n\n```mermaid\n' + mermaidExample + '\n```\n\n');
    if (action === 'image' && value) return this.insertText(value);
    if (action === 'clear' && text) return this.insertText(text.replace(/(\*\*|~~|`+|==|\*)(\S(?:[\s\S]*?\S)?)\1/g, '$2'));
    return false;
  }

  currentTable(pos = this.tiptap.state.selection.head) {
    const { doc, selection } = this.tiptap.state;
    if (selection.node?.type.name === 'table' && pos === selection.head) {
      return { node: selection.node, pos: selection.from, start: selection.from + 1 };
    }
    return findTable(doc.resolve(clamp(pos, doc.content.size)));
  }

  mapTableHeights(tr, operation, from, to) {
    const table = this.currentTable(), before = this.options.tableRowHeights;
    if (!table || !before?.length || !tr.docChanged) return tr;
    const i = this.tableIndex(table.pos), after = before.slice();
    if (operation === 'delete') after.splice(i, 1);
    else if (before[i]?.length && operation.startsWith('row-')) {
      const rows = Array.from({ length: table.node.childCount }, (_, r) => before[i][r] || 0);
      const { top, bottom } = selectedRect(this.tiptap.state);
      if (operation === 'row-move') rows.splice(to, 0, rows.splice(from, 1)[0]);
      else if (operation === 'row-delete') rows.splice(top, bottom - top);
      else if (operation === 'row-before') rows.splice(top, 0, 0);
      else if (operation === 'row-add') rows.splice(bottom, 0, 0);
      else return tr;
      if (rows.length) after[i] = rows;
      else after.splice(i, 1);
    } else return tr;
    return tr.step(new TableHeightsStep(before, after));
  }

  table(operation, index, value) {
    if (this.mode === 'preview' || this.composing) return false;
    const { tiptap } = this;
    const { commands } = tiptap;
    let applied;
    if (operation === 'insert') {
      const config = index && typeof index === 'object' ? index : { rows: index, cols: value };
      const rows = Math.round(clamp(config.rows ?? 3, 100)) || 1;
      const cols = Math.round(clamp(config.cols ?? 2, 30)) || 1;
      const withHeaderRow = config.withHeaderRow !== false;
      if (this.mode === 'source') {
        if (!withHeaderRow) return false;
        const row = (length, content) => '| ' + Array(length).fill(content).join(' | ') + ' |';
        const lines = [row(cols, '列'), row(cols, '---'), ...Array(rows - 1).fill(row(cols, ''))];
        return this.insertText('\n\n' + lines.join('\n') + '\n\n');
      }
      applied = commands.insertTable({ rows, cols, withHeaderRow });
    } else if (this.mode === 'source' || !this.currentTable()) return false;
    else if (operation === 'row-move' || operation === 'column-move') {
      const move = operation === 'row-move' ? moveTableRow : moveTableColumn;
      applied = move({ from: index, to: value })(tiptap.state, tr => tiptap.view.dispatch(closeHistory(this.mapTableHeights(tr, operation, index, value))));
    }
    else if (operation === 'align') applied = this.alignCells(value ?? index);
    else if (operation === 'cell') applied = this.replaceCellText(String(value ?? ''));
    else if (operation === 'row-fit') applied = this.setRowHeight(this.activeTableRow(), 0);
    else if (operation === 'merge-cells' && this.root && tiptap.can().mergeCells()) {
      const { top, bottom } = selectedRect(tiptap.state);
      const table = this.currentTable();
      const element = tiptap.view.nodeDOM(table.pos)?.querySelector(':scope > table');
      const widths = !element?.style.width ? renderedColumnWidths(element) : [];
      const freeze = widths.length && widths.every(width => width > 0) &&
        (bottom - top > 1 || Math.max(...widths) - Math.min(...widths) > 1);
      applied = tiptap.chain().command(({ tr }) => {
        if (freeze) writeColumnWidths(tr, table, widths);
        return true;
      }).mergeCells().run();
    }
    else if (operation === 'delete' && tiptap.state.selection.node?.type.name === 'table') applied = commands.deleteSelection();
    else if (tableCommands[operation]) applied = tiptap.chain()[tableCommands[operation]]()
      .command(({ tr }) => {
        closeHistory(this.mapTableHeights(tr, operation));
        return true;
      }).run();
    if (applied) this.focusEditingSurface();
    return !!applied;
  }

  replaceCellText(value) {
    const { state, view } = this.tiptap;
    if (!isInTable(state)) return false;
    const cell = selectionCell(state);
    const text = value ? state.schema.text(value) : null;
    const paragraph = state.schema.nodes.paragraph.create(null, text);
    const tr = state.tr.replaceWith(cell.pos + 1, cell.pos + cell.nodeAfter.nodeSize - 1, paragraph);
    view.dispatch(tr);
    return true;
  }

  alignCells(value) {
    const alignment = normalizedAlignment(value);
    if (!alignment) return false;
    const { selection } = this.tiptap.state;
    if (!(selection instanceof CellSelection)) return this.tiptap.commands.setCellAttribute('textAlign', alignment);
    const positions = [];
    selection.forEachCell((node, pos) => {
      if (node.attrs.textAlign !== alignment) positions.push(pos);
    });
    if (!positions.length) return false;
    // setCellAttribute short-circuits when the head cell already has the
    // requested value. Apply the official command per differing cell.
    const chain = this.tiptap.chain();
    for (const pos of positions) chain.setCellSelection({ anchorCell: pos }).setCellAttribute('textAlign', alignment);
    return chain.setCellSelection({ anchorCell: selection.$anchorCell.pos, headCell: selection.$headCell.pos }).run();
  }

  createTableToolbar() {
    const toolbar = this.surface('div', 'kn-tiptap-table-toolbar');
    toolbar.hidden = true;
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', '表格操作');
    this.tableButtons = tableButtons.map(([operation, label, description, value]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = description || label;
      if (description) button.setAttribute('aria-label', description);
      if (value) button.setAttribute('aria-pressed', 'false');
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', () => this.table(operation, value));
      toolbar.append(button);
      return { button, operation, value };
    });
    return toolbar;
  }

  queueToolbar() {
    if (!this.toolbar || this.destroyed || this.toolbarFrame) return;
    this.toolbarFrame = requestAnimationFrame(() => {
      this.toolbarFrame = 0;
      this.updateTableLayout();
      this.updateToolbar();
      this.updateInlineTools();
      this.positionImageResizer();
    });
  }

  inlineToolsShortcut(event) {
    const tools = this.inlineTools;
    if (!tools || tools.hidden || this.composing || event.isComposing) return;
    if (event.key === 'Escape') {
      this.dismissedInlineTools = this.inlineToolsKey;
      tools.hidden = true;
      return;
    }
    if (tools.dataset.kind !== 'slash' || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    const buttons = [...tools.querySelectorAll('button')];
    if (!buttons.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const index = buttons.findIndex(button => button.getAttribute('aria-pressed') === 'true');
    if (event.key === 'Enter') { buttons[Math.max(0, index)].click(); return; }
    const next = (index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length;
    buttons.forEach((button, position) => button.setAttribute('aria-pressed', String(position === next)));
    buttons[next].scrollIntoView({ block: 'nearest' });
  }

  updateInlineTools() {
    const toolbar = this.inlineTools;
    if (!toolbar) return;
    const { state, view } = this.tiptap;
    const { selection } = state;
    const hovered = this.hoveredWiki?.isConnected ? this.hoveredWiki : null;
    if (this.mode !== 'edit' || this.composing || !this.root.isConnected || (!hovered && !this.root.contains(document.activeElement))
      || !(selection instanceof TextSelection) || (!hovered && (selection.$from.parent.type.spec.code || isInTable(state)))) {
      toolbar.hidden = true;
      return;
    }
    const before = selection.$from.parent.textBetween(0, selection.$from.parentOffset);
    const slash = selection.empty && /(?:^|\s)\/([^\s/]{0,24})$/u.exec(before);
    const link = selection.empty && !slash ? this.selectedLink() : null;
    const wiki = selection.empty && !slash && (hovered
      ? { target: hovered.dataset.editWiki, anchor: hovered.dataset.wikiAnchor } : this.wikiAt(selection.from));
    const kind = slash ? 'slash' : wiki ? 'wiki' : link ? 'link' : selection.empty ? '' : 'selection';
    if (!kind) { this.dismissedInlineTools = ''; toolbar.hidden = true; return; }
    const formats = this.getFormatState();
    const key = JSON.stringify([kind, selection.from, selection.to, slash?.[1], link?.href, wiki?.target, wiki?.anchor, formats]);
    if (this.dismissedInlineTools === key) return;
    if (this.inlineToolsKey !== key) {
      this.inlineToolsKey = key;
      toolbar.dataset.kind = kind;
      const format = (label, action, value) => [label, () => {
        if (slash) {
          const from = this.tiptap.state.selection.from;
          this.tiptap.commands.deleteRange({ from: from - slash[1].length - 1, to: from });
        }
        this.format(action, value);
        this.focusEditingSurface();
      }, action];
      const items = kind === 'slash' ? [
        format('标题', 'heading', 2), format('项目列表', 'bullet'), format('编号列表', 'ordered'),
        format('待办清单', 'task'), format('引用', 'quote'), format('代码块', 'code'), format('表格', 'table', { rows: 3, cols: 3 }),
      ].filter(([label, , command]) => [label, command].some(value => value.includes(slash[1].toLowerCase())))
        : kind === 'wiki' ? [[`打开笔记 · ${wiki.target}`, () => this.options.onOpenLink?.(wiki)]]
        : kind === 'link' ? [
          ['打开链接', () => this.openMarkdownLink(link.href)], ['编辑链接', button => this.options.onEditLink?.(button)],
          ['移除链接', () => { this.tiptap.chain().extendMarkRange('link').unsetLink().focus().run(); }],
        ] : [format('粗体', 'bold'), format('斜体', 'italic'), format('行内代码', 'inline'), format('高亮', 'highlight'),
          ['链接', button => this.options.onEditLink?.(button)]];
      toolbar.replaceChildren(...items.map(([label, run, mark], index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (kind === 'slash' || mark) button.setAttribute('aria-pressed', String(kind === 'slash' ? index === 0 : Boolean(formats[mark])));
        button.addEventListener('click', () => run(button));
        return button;
      }));
    }
    if (!toolbar.childElementCount) { toolbar.hidden = true; return; }
    const pane = viewportScroll(this.root).getBoundingClientRect();
    const root = this.root.getBoundingClientRect();
    const hoveredRect = wiki && hovered?.getBoundingClientRect();
    const start = hoveredRect || view.coordsAtPos(selection.from);
    const end = hoveredRect || view.coordsAtPos(selection.to);
    const top = Math.max(0, pane.top) + 6;
    const bottom = Math.min(window.innerHeight, pane.bottom) - 6;
    const left = Math.max(0, pane.left) + 6;
    const right = Math.min(window.innerWidth, pane.right) - 6;
    toolbar.hidden = false;
    toolbar.style.maxWidth = Math.max(0, right - left) + 'px';
    const { offsetWidth: width, offsetHeight: height } = toolbar;
    if (end.bottom < top || start.top > bottom || bottom - top < height) { toolbar.hidden = true; return; }
    const above = start.top - height - 6;
    const preferred = kind !== 'slash' && above >= top ? above : end.bottom + 6;
    toolbar.style.left = Math.min(Math.max(left, start.left), right - width) - root.left + 'px';
    toolbar.style.top = Math.min(Math.max(top, preferred), bottom - height) - root.top + 'px';
  }

  updateTableLayout() {
    const target = this.rowResizer;
    if (this.mode === 'source' || !this.root.isConnected) { target.hidden = true; return; }
    const body = viewportScroll(this.root);
    if (!body) { target.hidden = true; return; }
    const host = this.mode === 'preview' ? this.readHost : this.editHost;
    const viewport = body.getBoundingClientRect();
    const top = viewport.top + body.clientTop;
    const tables = [...host.querySelectorAll('table')].filter(table => !table.closest('.kn-embed-body'));
    if (this.appliedRowHeightsHost !== host || this.appliedRowHeightsDoc !== this.tiptap.state.doc ||
        this.appliedRowHeightsFirstTable !== tables[0] || this.appliedRowHeights !== this.options.tableRowHeights) {
      this.appliedRowHeightsHost = host;
      this.appliedRowHeightsDoc = this.tiptap.state.doc;
      this.appliedRowHeightsFirstTable = tables[0];
      this.appliedRowHeights = this.options.tableRowHeights;
      tables.forEach((table, index) => {
        [...table.rows].forEach(row => {
          const height = isHeaderRow(row) || row.parentElement === table.tHead ? 0 : this.appliedRowHeights?.[index]?.[row.rowIndex];
          const value = height ? height + 'px' : '';
          if (row.style.height !== value) row.style.height = value;
        });
      });
    }
    const headers = tables.flatMap(table => {
      const header = tableHeader(table);
      if (!header) return [];
      const bounds = table.getBoundingClientRect();
      const offset = bounds.bottom > top && bounds.top < viewport.bottom
        ? Math.max(0, Math.min(top - bounds.top, bounds.height - header.offsetHeight)) : 0;
      return [[header, offset]];
    });
    for (const [header, offset] of headers) {
      const translate = offset ? `0px ${offset}px` : '';
      if (header.style.translate === translate) continue;
      header.toggleAttribute('data-table-pinned', offset > 0);
      header.style.translate = translate;
    }
    const row = this.activeTableRow();
    if (!row || isHeaderRow(row)) { target.hidden = true; return; }
    const rect = row.getBoundingClientRect(), root = this.root.getBoundingClientRect();
    const wrapper = row.closest('.tableWrapper').getBoundingClientRect();
    const header = tableHeader(row.closest('table'));
    if (rect.bottom <= (header?.hasAttribute('data-table-pinned') ? header.getBoundingClientRect().bottom : top) ||
        rect.bottom >= viewport.bottom) { target.hidden = true; return; }
    target.style.left = Math.max(rect.left, wrapper.left) - root.left + 'px';
    target.style.top = rect.bottom - root.top + 'px';
    target.setAttribute('aria-valuenow', String(Math.round(rect.height)));
    target.hidden = false;
  }

  activeTableRow() {
    if (this.mode !== 'edit' || !isInTable(this.tiptap.state)) return null;
    return this.tiptap.view.nodeDOM(selectionCell(this.tiptap.state).pos)?.closest('tr');
  }

  setRowHeight(row, value) {
    if (!row?.isConnected || isHeaderRow(row)) return false;
    const table = this.currentTable();
    if (!table) return false;
    const height = value ? Math.max(32, Math.round(clamp(value, 1600))) : 0;
    const index = this.tableIndex(table.pos);
    const heights = [...(this.options.tableRowHeights ?? [])];
    const rows = Array.from(row.closest('table').rows, (_, i) => heights[index]?.[i] || 0);
    if (rows[row.rowIndex] === height) return false;
    rows[row.rowIndex] = height;
    heights[index] = rows;
    const { state, view } = this.tiptap;
    view.dispatch(closeHistory(state.tr.step(new TableHeightsStep(this.options.tableRowHeights ?? [], heights))));
    view.dispatch(closeHistory(view.state.tr));
    this.queueToolbar();
    return true;
  }

  createRowResizer() {
    const handle = this.surface('div', 'kn-tiptap-row-resizer');
    handle.hidden = true;
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-label', '调整行高');
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.setAttribute('aria-valuemin', '32');
    handle.setAttribute('aria-valuemax', '1600');
    handle.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
      const row = this.activeTableRow();
      if (!row) return;
      event.preventDefault();
      this.setRowHeight(row, event.key === 'Home' ? 0 : row.offsetHeight + (event.key === 'ArrowDown' ? 8 : -8));
    });
    handle.addEventListener('pointerdown', event => {
      const row = this.activeTableRow();
      if (event.button !== 0 || !row || !event.isPrimary) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      this.rowResize = { row, start: event.clientY, height: row.offsetHeight, original: row.style.height };
    });
    handle.addEventListener('pointermove', event => {
      const drag = this.rowResize;
      if (!drag) return;
      drag.row.style.height = Math.max(32, Math.round(clamp(drag.height + event.clientY - drag.start, 1600))) + 'px';
      this.queueToolbar();
    });
    handle.addEventListener('pointerup', event => {
      const drag = this.rowResize;
      if (drag && event.clientY !== drag.start) this.setRowHeight(drag.row, drag.height + event.clientY - drag.start);
      else if (drag) drag.row.style.height = drag.original;
      this.rowResize = null;
    });
    const cancel = () => {
      if (!this.rowResize) return;
      this.rowResize.row.style.height = this.rowResize.original;
      this.rowResize = null;
      this.queueToolbar();
    };
    const { signal } = this.events;
    window.addEventListener('blur', cancel, { signal });
    window.addEventListener('keydown', event => {
      if (this.rowResize && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    }, { signal, capture: true });
    document.addEventListener('pointerleave', cancel, { signal });
    handle.addEventListener('dblclick', () => this.setRowHeight(this.activeTableRow(), 0));
    handle.addEventListener('pointercancel', cancel);
    handle.addEventListener('lostpointercapture', cancel);
    return handle;
  }

  updateToolbar() {
    const table = this.mode === 'edit' && this.currentTable();
    const wrapper = table && this.tiptap.view.nodeDOM(table.pos);
    const scroll = viewportScroll(this.root);
    const viewport = scroll?.getBoundingClientRect();
    if (!wrapper?.isConnected || !wrapper.getClientRects().length || !viewport) {
      this.toolbar.hidden = true;
      return;
    }
    const bounds = wrapper.getBoundingClientRect();
    const tableTop = wrapper.querySelector('table').getBoundingClientRect().top;
    const top = Math.max(0, viewport.top) + 8;
    const bottom = Math.min(window.innerHeight, viewport.bottom);
    if (bounds.bottom <= top || tableTop >= bottom) {
      this.toolbar.hidden = true;
      return;
    }
    const { selection } = this.tiptap.state;
    const can = this.tiptap.can();
    const inCell = isInTable(this.tiptap.state);
    const alignment = inCell ? selectionCell(this.tiptap.state).nodeAfter?.attrs.textAlign : null;
    for (const { button, operation, value } of this.tableButtons) {
      if (value) {
        button.disabled = !inCell;
        button.setAttribute('aria-pressed', String(alignment === value));
      } else {
        button.disabled = operation === 'delete' && selection.node?.type.name === 'table' ? false : !can[tableCommands[operation]]();
      }
    }
    this.toolbar.hidden = false;
    const root = this.root.getBoundingClientRect();
    const left = Math.max(viewport.left, bounds.left);
    const right = Math.min(viewport.left + scroll.clientWidth, bounds.right);
    this.toolbar.style.left = left - root.left + 'px';
    this.toolbar.style.maxWidth = Math.max(0, right - left) + 'px';
    const height = this.toolbar.offsetHeight;
    if (right <= left || bottom - top < height) {
      this.toolbar.hidden = true;
      return;
    }
    const above = tableTop - height - 5;
    const preferred = above >= top ? above : Math.max(top, tableTop + 5);
    let toolbarTop = Math.min(preferred, bottom - height);
    const actions = scroll.querySelector('.knowledge-note-actions')?.getBoundingClientRect();
    // The note actions are sticky inside the same pane and sit above this toolbar.
    if (actions?.height && actions.left < left + this.toolbar.getBoundingClientRect().width &&
        actions.right > left && actions.top < toolbarTop + height && actions.bottom > toolbarTop) {
      toolbarTop = actions.bottom + 6;
      if (toolbarTop + height > bottom) {
        this.toolbar.hidden = true;
        return;
      }
    }
    this.toolbar.style.top = toolbarTop - root.top + 'px';
  }

  // The shell's precise table dialog works with logical row/column indices.
  tableAt(pos) {
    if (this.mode !== 'edit') return null;
    const table = this.currentTable(pos);
    if (!table) return null;
    const map = TableMap.get(table.node);
    const grid = Array.from({ length: map.height }, (_, row) => Array.from({ length: map.width }, (_, column) => {
      const offset = map.map[row * map.width + column];
      const node = table.node.nodeAt(offset);
      return { from: table.start + offset + 2, to: table.start + offset + node.nodeSize - 2, value: node.textContent,
        align: node.attrs.textAlign };
    }));
    const row = grid.findIndex(cells => cells.some(cell => pos >= cell.from && pos <= cell.to));
    const rows = grid.map(cells => cells.map(cell => cell.value));
    rows.splice(1, 0, grid[0].map(cell => ({ center: ':---:', right: '---:' })[cell.align] || '---'));
    return { from: table.pos, to: table.pos + table.node.nodeSize, span: true, grid, rows, row: row > 0 ? row + 1 : 0 };
  }

  get tableColumn() {
    if (this.mode !== 'edit' || !isInTable(this.tiptap.state)) return 0;
    const table = this.currentTable();
    return table ? TableMap.get(table.node).colCount(selectionCell(this.tiptap.state).pos - table.start) : 0;
  }

  tableIndex(pos) {
    let index = 0;
    this.tiptap.state.doc.descendants((node, offset) => { if (node.type.name === 'table' && offset < pos) index++; });
    return index;
  }

  resizeTableColumn(column, width) {
    const table = this.currentTable();
    if (this.mode !== 'edit' || this.composing || !table) return false;
    const { state, view } = this.tiptap;
    const tr = state.tr;
    const element = this.root && view.nodeDOM(table.pos)?.querySelector(':scope > table');
    const widths = element && !element.style.width ? renderedColumnWidths(element) : [];
    const next = Math.round(clamp(width, 1600));
    if (widths[column] === next) return false;
    writeColumnWidths(tr, table, widths.length && widths.every(size => size > 0)
      ? widths.map((size, index) => index === column ? next : size) : { [column]: next });
    if (tr.docChanged) view.dispatch(tr);
    return tr.docChanged;
  }

  applyLegacyWidths() {
    const widths = this.options.tableColumnWidths;
    if (!widths?.length) return;
    const { state, view } = this.tiptap;
    const tr = state.tr;
    let index = 0;
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'table') writeColumnWidths(tr, { node, start: pos + 1 }, widths[index++], true);
    });
    if (tr.docChanged) view.dispatch(tr.setMeta('addToHistory', false));
  }

  decodeCell(text) { return { text }; }
  finishTableCell() {}

  formatDocument(rules) {
    if (this.composing) return null;
    const state = EditorState.create({ doc: this.getEditorText(), extensions: [yamlFrontmatter({ content: markdown() })] });
    const result = documentFormat(state, rules);
    if (!result?.changes.length) return result;
    if (this.mode === 'edit') {
      const next = state.update({ changes: result.changes }).state.doc.toString();
      this.loading = true;
      try { this.loadEdit(next); } finally { this.loading = false; }
      this.reportChange();
      if (this.find?.active) this.find.update();
    } else {
      this.source.dispatch({ changes: result.changes, userEvent: 'input.format', annotations: isolateHistory.of('full') });
      if (this.mode === 'preview') this.renderReading();
    }
    return result;
  }

  richLocations(lines) {
    const { state } = this.tiptap;
    if (this.locationCache?.doc === state.doc && this.locationCache.lines === lines) return this.locationCache.entries;
    const template = document.createElement('template');
    template.innerHTML = markdownToTiptapHTML(lines.toString(), { sourceLines: true });
    const nodes = Array.from(template.content.querySelectorAll('[data-loop-source-line]'));
    const points = nodes.map(node => ({ node, offset: 0 }));
    DOMParser.fromSchema(state.schema).parse(template.content, { findPositions: points });
    const entries = points.flatMap(({ node, pos }) => {
      const line = Number(node.dataset.loopSourceLine);
      return pos == null || pos > state.doc.content.size || line >= lines.lines ? [] : [{ line, pos, tag: node.tagName }];
    });
    this.locationCache = { doc: state.doc, lines, entries };
    return entries;
  }

  navigationLines() {
    if (this.mode !== 'edit') return this.source.state.doc;
    const markdown = this.editMarkdown();
    if (this.navigationMarkdown !== markdown) {
      this.navigationMarkdown = markdown;
      this.navigationText = Text.of(this.core.sourceFormat(markdown).text.split('\n'));
    }
    return this.navigationText;
  }

  readingLocations() {
    const source = this.source.state.doc;
    if (this.readingLocationCache?.source === source && this.readingLocationCache.firstChild === this.readHost.firstChild) {
      return this.readingLocationCache.entries;
    }
    const entries = Array.from(this.readHost.querySelectorAll('[data-source-line]'))
      .filter(element => !element.closest('.kn-embed-body'))
      .map(element => ({ line: Number(element.dataset.sourceLine), tag: element.tagName, element }));
    // The shared preview renderer omits location attributes on fences and
    // tables. Pair their source tokens with rendered blocks in document order.
    const template = document.createElement('template');
    template.innerHTML = markdownToTiptapHTML(source.toString(), { sourceLines: true, frontmatter: 'external' });
    for (const [tag, selector] of [['pre', '.kn-code,.kn-mermaid,pre:not(.kn-code pre,.kn-mermaid pre)'],
      ['table', 'table'], ['hr', 'hr']]) {
      const tokens = template.content.querySelectorAll(`${tag}[data-loop-source-line]`);
      const elements = Array.from(this.readHost.querySelectorAll(selector))
        .filter(element => !element.closest('.kn-embed-body,.kn-frontmatter,td,th'));
      if (tokens.length !== elements.length) continue;
      elements.forEach((element, index) => entries.push({
        line: Number(tokens[index].dataset.loopSourceLine), tag: element.tagName, element,
      }));
    }
    const valid = entries.filter(({ line }) => Number.isInteger(line) && line >= 0 && line < source.lines);
    valid.sort((a, b) => a.line - b.line);
    this.readingLocationCache = { source, firstChild: this.readHost.firstChild, entries: valid };
    return valid;
  }

  locationAt(offset, headingOnly = false) {
    const lines = this.navigationLines();
    const line = lines.lineAt(clamp(offset, lines.length));
    if (this.mode === 'source') return { top: this.source.documentTop + this.source.lineBlockAt(clamp(offset, lines.length)).top };
    const entries = this.mode === 'edit' ? this.richLocations(lines) : this.readingLocations();
    const heading = entries.find(entry => entry.line === line.number - 1 && /^H[1-6]$/.test(entry.tag));
    const entry = heading ?? (!headingOnly && entries.findLast(entry => entry.line <= line.number - 1));
    if (this.mode === 'preview') {
      const element = entry?.element ?? (!headingOnly && this.readHost);
      return element ? { top: element.getBoundingClientRect().top } : null;
    }
    if (headingOnly && !entry) return null;
    const { state, view } = this.tiptap;
    let pos = entry?.pos ?? 0;
    const $pos = state.doc.resolve(pos);
    if ($pos.parent.isTextblock && !headingOnly) {
      const block = $pos.parent.textBetween(0, $pos.parent.content.size, '\n', '\ufffc');
      let within = 0;
      const fragment = line.text.trim();
      if (entry && line.number - 1 > entry.line && fragment) within = Math.max(0, block.indexOf(fragment));
      const prefix = heading ? /^\s*#{1,6}\s+/.exec(line.text)?.[0].length ?? 0 : 0;
      pos = $pos.start() + clamp(within + offset - line.from - prefix, $pos.parent.content.size);
    }
    return { pos, top: view.coordsAtPos(pos).top };
  }

  headingAtHeight(headings, top) {
    if (this.destroyed || !headings?.length) return -1;
    if (this.mode === 'source') {
      const offset = this.source.lineBlockAtHeight(top - this.source.documentTop).from;
      return headings.findLastIndex(heading => heading.offset <= offset);
    }
    if (this.mode === 'edit' && (!this.tiptap || this.tiptap.isDestroyed || !this.tiptap.view.dom.isConnected)) return -1;
    const lines = this.navigationLines();
    const entries = this.mode === 'edit' ? this.richLocations(lines) : this.readingLocations();
    const visible = entries.findLast(entry => /^H[1-6]$/.test(entry.tag) && (entry.element
      ? entry.element.getBoundingClientRect().top : this.tiptap.view.coordsAtPos(entry.pos).top) <= top);
    if (!visible) return -1;
    return headings.findLastIndex(heading => heading.offset <= lines.line(visible.line + 1).from);
  }

  scrollToTop(top, { body = viewportScroll(this.root), nearest = false } = {}) {
    if (!body) return false;
    const viewport = body.getBoundingClientRect();
    const tools = this.root.closest('.knowledge-pane')?.querySelector('.knowledge-note-actions');
    const upper = Math.max(viewport.top + 36, (tools?.getBoundingClientRect().bottom ?? 0) + 4);
    if (!nearest || top < upper || top > viewport.bottom - 24) {
      body.scrollBy({ top: top - upper, behavior: scrollBehavior() });
    }
    return true;
  }

  scrollToHeading(pos, body) {
    if (this.composing) return false;
    const location = this.locationAt(pos, true);
    if (!location) return false;
    if (this.mode === 'source') {
      const { doc } = this.source.state;
      this.setSelection({ start: doc.lineAt(clamp(pos, doc.length)).from });
    } else if (this.mode === 'edit') this.setSelection({ start: location.pos });
    if (this.mode !== 'preview') this.focusEditingSurface();
    return this.scrollToTop(location.top, { body });
  }

  locate(pos) {
    if (this.composing) return false;
    const offset = clamp(pos, this.navigationLines().length);
    const location = this.locationAt(offset);
    if (!location) return false;
    if (this.mode === 'source') this.setSelection({ start: offset });
    else if (this.mode === 'edit') this.setSelection({ start: location.pos });
    if (this.mode !== 'preview') this.focusEditingSurface();
    return this.scrollToTop(location.top);
  }

  locateAnchor(anchor) {
    if (this.composing) return false;
    if (this.mode === 'preview' && anchor) {
      const element = Array.from(this.readHost.querySelectorAll('[id]'))
        .find(element => element.id === anchor && !element.closest('.kn-embed-body'));
      if (element) return this.scrollToTop(element.getBoundingClientRect().top);
    }
    const pos = this.core.anchorOffset(this.getEditorText(), anchor);
    if (typeof pos === 'number' && pos >= 0) return this.locate(pos);
    return false;
  }

  openSearch(query, options) {
    this.find.open(query, options);
  }

  transferImages(event, data, pos) {
    // Some applications also put a raster preview of a copied table on the clipboard.
    if (event.type === 'paste' && /<table[\s>]/i.test(data?.getData('text/html') || '')) return false;
    const files = Array.from(data?.files || []).filter(file => /^image\//i.test(file.type));
    if (!files.length && data?.items) {
      for (const item of data.items) {
        if (!/^image\//i.test(item.type)) continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.length) return false;
    event.preventDefault();
    void this.uploadFiles(files, null, pos);
    return true;
  }

  async uploadFiles(files, _cell, pos) {
    // Keep each insertion point mapped while the earlier files are staged.
    const jobs = Array.from(files ?? [], file => ({ file, ...this.uploadAnchor(pos) }));
    for (const job of jobs) this.uploads.add(job);
    for (const job of jobs) await this.upload(job.file, undefined, job);
  }

  uploadAnchor(pos) {
    return this.mode === 'edit'
      ? { surface: 'edit', pos: pos ?? this.tiptap.state.selection.head }
      : { surface: 'source', pos: pos ?? this.source.state.selection.main.head };
  }

  async upload(file, pos, job = { file, ...this.uploadAnchor(pos) }) {
    if (this.destroyed || this.mode === 'preview' && !this.uploads.has(job)) return false;
    this.uploads.add(job);
    this.status.textContent = '正在上传图片…';
    try {
      if (!imageType.test(file.type)) throw new Error('不支持的图片格式');
      if (file.size > 20 * 1024 * 1024) throw new Error('图片不能超过 20 MB');
      if (!this.options.uploadImage) throw new Error('图片上传不可用');
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      if (this.destroyed) return false;
      job.markdown = await this.options.uploadImage(dataUrl, file.name);
      if (this.destroyed) return false;
      job.image = imageFromMarkdown(job.markdown, this.tiptap.schema);
      if (!job.image) throw new Error('图片上传未返回有效引用');
      if (!this.composing) this.insertUploadedImage(job);
      return true;
    } catch (error) {
      this.uploads.delete(job);
      this.status.textContent = this.uploads.size ? '正在上传图片…' : '';
      const message = error.message || '图片上传失败';
      this.options.onFeedback?.(message);
      if (!this.destroyed) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = '重试';
        retry.addEventListener('click', () => {
          if (this.mode === 'preview') return;
          void this.upload(file);
        });
        this.status.replaceChildren(message + ' ', retry);
      }
      return false;
    }
  }

  insertUploadedImage(job) {
    this.uploads.delete(job);
    if (this.mode === 'edit') {
      const { state, view } = this.tiptap;
      const pos = job.surface === 'edit' ? job.pos : state.selection.head;
      const selection = Selection.near(state.doc.resolve(clamp(pos, state.doc.content.size)));
      const tr = closeHistory(state.tr.replaceRangeWith(selection.from, selection.to, job.image));
      view.dispatch(tr);
    } else {
      const { state } = this.source;
      const pos = job.surface === 'source' ? job.pos : state.selection.main.head;
      this.source.dispatch({ changes: { from: pos, insert: '\n\n' + job.markdown.trim() + '\n\n' }, userEvent: 'input.image' });
      if (this.mode === 'preview') this.renderReading();
    }
    this.status.textContent = this.uploads.size ? '正在上传图片…' : '';
  }

  acceptSavedAssetReferences(assets) {
    if (!assets?.length || this.destroyed) return;
    if (this.composing) { this.pendingAssets.push(...assets); return; }
    const references = new Map(assets.filter(asset => asset.source && asset.relativePath && asset.source !== asset.relativePath)
      .map(asset => [asset.source, asset.relativePath]));
    if (!references.size) return;
    for (const [source, path] of references) this.savedReferences.set(source, path);
    this.loading = true;
    try {
      if (this.mode === 'edit') {
        const { state, view } = this.tiptap;
        const clean = state.doc.eq(this.baseline);
        const tr = updateImageNodes(state.tr, references);
        if (tr.docChanged) view.dispatch(tr.setMeta('addToHistory', false));
        this.originalMarkdown = replaceImageReferences(this.originalMarkdown, references, this.core);
        if (clean) this.baseline = this.tiptap.state.doc;
        this.serializedDoc = null;
        this.syncSource(this.getMarkdown());
      } else {
        const changes = imageReferenceChanges(this.source.state.doc.toString(), references, this.core);
        if (changes.length) this.source.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
        if (this.mode === 'preview') this.renderReading();
      }
      this.lastReported = this.getMarkdown();
    } finally {
      this.loading = false;
    }
  }

  refresh() {
    if (this.destroyed) return;
    if (this.mode === 'preview') this.renderReading();
    const { state, view } = this.tiptap;
    state.doc.descendants((node, pos) => {
      if (node.type.name !== 'image') return;
      const image = view.nodeDOM(pos);
      if (image) paintImage(image, node.attrs, this.options, this.safeURL);
    });
    if (this.mode === 'source') this.source.requestMeasure();
    this.queueToolbar();
  }

  destroy() {
    if (this.destroyed) return Promise.resolve();
    this.destroyed = true;
    this.closeCellMenu();
    this.find.destroy();
    this.events.abort();
    clearTimeout(this.compositionTimer);
    cancelAnimationFrame(this.toolbarFrame);
    this.uploads.clear();
    this.tiptap.destroy();
    this.source.destroy();
    this.instances.delete(this.root);
    this.root.replaceChildren();
    return Promise.resolve();
  }
}

function updateImageNodes(tr, references) {
  tr.doc.descendants((node, pos) => {
    const replacement = node.type.name === 'image' && references.get(node.attrs.src);
    if (replacement && replacement !== node.attrs.src) tr.setNodeAttribute(pos, 'src', replacement);
  });
  return tr;
}

function imageReferenceChanges(markdown, references, core) {
  const scan = window.LoopShareMarkdown?.scan(markdown) ?? [];
  const edits = new Map();
  for (const ref of scan) {
    const path = ref.image && references.get(ref.destination);
    if (!path || !Number.isInteger(ref.destinationFrom)) continue;
    const encoded = path.replace(ref.html || markdown[ref.destinationFrom - 1] === '<' ? /[\u0000-\u0020<>\\]/g : /[\u0000-\u0020<>()\\]/g,
      character => '%' + character.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase());
    const replacement = ref.html ? core.escapeTableAttribute(encoded) : encoded;
    edits.set(ref.destinationFrom, { to: ref.destinationTo, replacement });
  }
  for (const ref of core.imageReferences(markdown)) {
    const path = references.get(ref.url);
    if (path && !edits.has(ref.from)) edits.set(ref.from, { to: ref.to, replacement: ref.html ? core.escapeTableAttribute(path) : path });
  }
  for (const { from, html } of noteTables(markdown, core)) {
    for (const match of html.matchAll(/<img\b[^>]*?\bsrc="([^"]*)"[^>]*>/gi)) {
      const raw = decodeAttribute(match[1]);
      const path = references.get(raw);
      if (!path) continue;
      const start = from + match.index + match[0].indexOf('src="') + 5;
      edits.set(start, { to: start + match[1].length, replacement: core.escapeTableAttribute(path) });
    }
  }
  return [...edits].sort(([a], [b]) => a - b)
    .map(([from, { to, replacement }]) => ({ from, to, insert: replacement }));
}

function replaceImageReferences(markdown, references, core) {
  for (const { from, to, insert } of imageReferenceChanges(markdown, references, core).reverse()) {
    markdown = markdown.slice(0, from) + insert + markdown.slice(to);
  }
  return markdown;
}

function decodeAttribute(value) {
  const element = document.createElement('textarea');
  element.innerHTML = value.replace(/</g, '&lt;');
  return element.value;
}

function noteTables(source, core, pattern = /^<table data-loop-table="1" data-align="[lcr]+">[\s\S]*?<\/table>/gm) {
  if (!/<table\b/i.test(source)) return [];
  const excluded = core.excludedRanges(source);
  return [...source.matchAll(pattern)]
    .filter(match => !excluded.some(([from, to]) => from <= match.index && match.index < to))
    .map(match => ({ from: match.index, html: match[0] }));
}

function readingWithTables(renderer, source, options, safeURL, core) {
  const tables = noteTables(source, core, /^<table(?=\s|>)[^\n>]*>[\s\S]*?<\/table>/gim).filter(({ html }) =>
    /\s(?:data-)?colwidth\s*=|<col(?:group)?\b/i.test(html) ||
    (html.startsWith('<table data-loop-table="1"') && (/<\/p>\s*<p>/i.test(html) || !core.parseSpanTable(html))));
  if (!tables.length) return renderer.render(source, { noteId: options.noteId, stack: [options.noteId] });
  // Retain pixel widths and paragraph boundaries from the editor's table
  // markup while keeping the shared renderer's source line mapping.
  let prefix = 'LoopReadingTable';
  while (source.includes(prefix)) prefix += 'X';
  let marked = source;
  const offsetLines = new Map();
  for (let index = tables.length - 1; index >= 0; index--) {
    const { from, html } = tables[index];
    const marker = prefix + index;
    offsetLines.set(marker, index);
    marked = marked.slice(0, from) + marker + html.replace(/[^\n]/g, '') + marked.slice(from + html.length);
  }
  const reading = document.createElement('template');
  reading.innerHTML = renderer.render(marked, { noteId: options.noteId, stack: [options.noteId] });
  for (const paragraph of reading.content.querySelectorAll('p')) {
    const index = offsetLines.get(paragraph.textContent);
    if (index === undefined) continue;
    const content = document.createElement('template');
    content.innerHTML = markdownToTiptapHTML(tables[index].html);
    const table = content.content.querySelector('table');
    if (!table) continue;
    for (const cell of table.tHead?.querySelectorAll('th:not([scope])') ?? []) cell.scope = 'col';
    for (const image of table.querySelectorAll('img')) {
      paintImage(image, { src: image.getAttribute('src'), alt: image.alt, title: image.title }, options, safeURL);
    }
    for (const link of table.querySelectorAll('a[href]')) {
      if (!safeURL(link.getAttribute('href'))) link.removeAttribute('href');
    }
    const columns = document.createElement('colgroup');
    let measured = 0;
    let automatic = 0;
    for (const cell of table.rows[0]?.cells ?? []) {
      const widths = cell.getAttribute('colwidth')?.split(',') ?? [];
      for (let index = 0; index < cell.colSpan; index++) {
        const col = document.createElement('col');
        const width = Number(widths[index]);
        if (width > 0) {
          col.style.width = width + 'px';
          measured += width;
        } else {
          automatic++;
        }
        columns.append(col);
      }
    }
    if (measured) {
      table.prepend(columns);
      table.setAttribute('data-col-sized', 'true');
      if (automatic) table.style.minWidth = measured + automatic * cellMinWidth + 'px';
      else table.style.width = measured + 'px';
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'kn-tiptap-reading-table';
    wrapper.dataset.sourceLine = paragraph.dataset.sourceLine;
    wrapper.append(table);
    paragraph.replaceWith(wrapper);
  }
  return reading.innerHTML;
}
