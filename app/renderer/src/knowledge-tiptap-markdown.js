import MarkdownIt from 'markdown-it';
import mark from 'markdown-it-mark';
import core from './knowledge-core.js';
import { installTableMarkdown } from './knowledge-table-markdown.js';

const markdown = new MarkdownIt({ html: true }).use(mark);
installTableMarkdown(markdown, core);
const { escapeHtml, unescapeAll } = markdown.utils;
const frontmatterLanguage = 'loop-yaml-frontmatter';
const frontmatterPattern = /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)(?:[\s\S]*?(?:\r\n|\r|\n))?(?:---|\.\.\.)[ \t]*(?:\r\n|\r|\n|$)/;
const sourceLineAttr = 'data-loop-source-line';

const alignments = { l: 'left', c: 'center', r: 'right' };
const alignment = value => {
  const normalized = String(value ?? '').trim().toLowerCase();
  return ['left', 'center', 'right'].includes(normalized) ? normalized : null;
};
const content = node => node?.content ?? [];
const attr = (name, value) => value == null ? '' : ` ${name}="${escapeHtml(String(value)).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;')}"`;
const textHTML = value => escapeHtml(value).replace(/\r/g, '&#13;');
const positiveInteger = (value, fallback = 1, max = Number.MAX_SAFE_INTEGER) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? Math.min(number, max) : fallback;
};

/** Return positive pixel widths and null placeholders, or null with no fixed widths. */
export function normalizeTableColwidths(widths) {
  if (!Array.isArray(widths)) return null;
  const normalized = Array.from(widths, width => {
    if (typeof width !== 'number' && (typeof width !== 'string' || !/^\s*\d+(?:\.\d+)?\s*$/.test(width))) return null;
    return positiveInteger(Math.round(Number(width)), null);
  });
  return normalized.some(width => width !== null) ? normalized : null;
}

function cellWidths(widths, colspan) {
  const normalized = normalizeTableColwidths(Array.isArray(widths) ? widths.slice(0, colspan) : null);
  if (!normalized) return null;
  // ProseMirror tables use 0 for unspecified positions in a partial width array.
  return Array.from({ length: colspan }, (_, column) => normalized[column] ?? 0).join(',');
}

function safeURL(value) {
  if (typeof value !== 'string') return null;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value.replace(/[\u0000-\u0020\u007f-\u009f\s]/g, ''))?.[1];
  return !scheme || /^(https?|ftps?|mailto|tel|sms|cid|xmpp|task-image|loop-asset)$/i.test(scheme)
    ? value
    : null;
}

markdown.validateLink = value => safeURL(value) !== null;
markdown.normalizeLink = value => value;

function codeHTML(value, language, line) {
  return `<pre${attr(sourceLineAttr, line)}><code${attr('class', language ? 'language-' + language : null)}>${textHTML(value)}</code></pre>`;
}

markdown.renderer.rules.fence = (tokens, index, _options, env) => {
  const { content: value, info, map } = tokens[index];
  return codeHTML(value.replace(/\n$/, ''), unescapeAll(info).trim().split(/\s+/)[0], env.sourceLines && map ? map[0] + env.lineOffset : null) + '\n';
};
markdown.renderer.rules.code_block = (tokens, index, _options, env) => {
  const { content: value, map } = tokens[index];
  return codeHTML(value.replace(/\n$/, ''), null, env.sourceLines && map ? map[0] + env.lineOffset : null) + '\n';
};
markdown.renderer.rules.html_block = (tokens, index, _options, env) => {
  const { content: value, map } = tokens[index];
  if (!env.sourceLines || !map) return value;
  return value.replace(/^(\s*<[a-z][\w-]*)(?=[\s/>])/i, '$1' + attr(sourceLineAttr, map[0] + env.lineOffset));
};
markdown.renderer.rules.hardbreak = () => '<br />';
// Keep Loop's one-line-per-source-line layout without serializing soft breaks as hard breaks.
markdown.renderer.rules.softbreak = () => '<br data-loop-soft-break="1" />';

markdown.core.ruler.before('inline', 'tiptap_callouts', ({ tokens }) => {
  for (let index = 0; index < tokens.length; index++) {
    const [quote, paragraph, inline, close] = tokens.slice(index, index + 4);
    if (quote.type !== 'blockquote_open' || paragraph?.type !== 'paragraph_open' || inline?.type !== 'inline') continue;
    const callout = /^\[!([a-z][\w-]*)\]([+-]?)[ \t]*([^\n]*)(?:\n|$)/i.exec(inline.content);
    if (!callout) continue;
    const [, type, fold, title] = callout;
    quote.attrSet('data-loop-callout', type);
    if (fold) quote.attrSet('data-loop-callout-fold', fold);
    if (title) quote.attrSet('data-loop-callout-title', title);
    inline.content = inline.content.slice(callout[0].length);
    if (!inline.content && close?.type === 'paragraph_close' && tokens[index + 4]?.type !== 'blockquote_close') {
      tokens.splice(index + 1, 3);
    }
  }
});

// Tiptap task lists contain task items exclusively. Split mixed Markdown lists
// into consecutive runs so regular list items and task items keep their order.
markdown.core.ruler.before('inline', 'tiptap_lists', state => {
  const tokens = [];
  const lists = [];
  for (const [index, token] of state.tokens.entries()) {
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      lists.push({ tag: token.tag, start: Number(token.attrGet('start') ?? 1), items: 0, task: null });
      continue;
    }
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      closeList(lists.pop());
      continue;
    }
    if (token.type === 'list_item_open') {
      const list = lists.at(-1);
      const paragraph = state.tokens[index + 1];
      const inline = state.tokens[index + 2];
      const task = paragraph?.type === 'paragraph_open' && inline?.type === 'inline'
        ? /^\[([ xX])\](?:[ \t]+|$)/.exec(inline.content)
        : null;
      if (list.task !== Boolean(task)) {
        closeList(list);
        list.task = Boolean(task);
        const tag = task ? 'ul' : list.tag;
        const start = list.start + list.items;
        tokens.push(htmlToken(`<${tag}${task ? ' data-type="taskList"' : attr('start', tag === 'ol' && start !== 1 ? start : null)}>`));
      }
      list.items++;
      if (task) {
        inline.content = inline.content.slice(task[0].length);
        token.attrSet('data-type', 'taskItem');
        token.attrSet('data-checked', String(task[1] !== ' '));
      }
    }
    if (token.type === 'paragraph_open' || token.type === 'paragraph_close') token.hidden = false;
    tokens.push(token);
  }
  state.tokens = tokens;

  function htmlToken(value) {
    const token = new state.Token('html_block', '', 0);
    token.content = value + '\n';
    return token;
  }

  function closeList(list) {
    if (list.task !== null) tokens.push(htmlToken(`</${list.task ? 'ul' : list.tag}>`));
  }
});

const htmlTokens = () => /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'"<>])*)>/gi;
const htmlTags = new Set('p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code hr br strong b em i s del strike mark a img table thead tbody tfoot tr th td'.split(' '));
const voidTags = new Set(['img', 'br', 'hr']);
const activeTags = new Set('script style iframe object embed svg math template textarea title xmp noscript'.split(' '));

// Markdown-it's generic HTML block ends at a blank line. Keep a complete raw
// table together so blank lines in imported cells or code stay inside the cell.
markdown.block.ruler.before('html_block', 'tiptap_table', (state, start, end, silent) => {
  if (state.sCount[start] - state.blkIndent >= 4) return false;
  const offset = state.bMarks[start] + state.tShift[start];
  if (!/^<table(?=[\s>])/i.test(state.src.slice(offset, offset + 7))) return false;
  if (silent) return true;
  const tags = htmlTokens();
  tags.lastIndex = offset;
  const bound = state.eMarks[end - 1];
  let depth = 0;
  let match;
  while ((match = tags.exec(state.src)) && tags.lastIndex <= bound) {
    if (match[2]?.toLowerCase() !== 'table') continue;
    depth += match[1] ? -1 : 1;
    if (depth) continue;
    let next = start + 1;
    while (next < end && state.eMarks[next - 1] < tags.lastIndex) {
      if (!state.isEmpty(next) && state.sCount[next] < state.blkIndent) return false;
      next++;
    }
    const token = state.push('html_block', '', 0);
    token.map = [start, next];
    token.content = state.getLines(start, next, state.blkIndent, true);
    state.line = next;
    return true;
  }
  return false;
}, { alt: ['paragraph', 'reference', 'blockquote'] });

function htmlAttributes(source) {
  const attrs = Object.create(null);
  const fields = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const [, name, double, single, bare] of source.matchAll(fields)) {
    // Decode HTML entities without treating a backslash as a Markdown escape.
    attrs[name.toLowerCase()] ??= (double ?? single ?? bare ?? '').replace(/&(?:#x?[0-9a-f]+|[a-z][\da-z]*);/gi, unescapeAll);
  }
  return attrs;
}

function cssValue(style, name) {
  return style?.split(';').map(rule => rule.trim().split(/\s*:\s*/, 2))
    .filter(([property]) => property.toLowerCase() === name).at(-1)?.[1]?.trim();
}

function pixelWidth({ style, width }) {
  const css = cssValue(style, 'width');
  const value = /^\d+(?:\.\d+)?px$/i.test(css) ? css : width?.trim();
  return /^\d+(?:\.\d+)?(?:px)?$/i.test(value) ? Number.parseFloat(value) : null;
}

export function tableHeaderScope(value) {
  const scope = value?.trim().toLowerCase();
  return ['row', 'rowgroup', 'colgroup'].includes(scope) ? scope : null;
}

function rowLayout() {
  const occupiedUntil = new Map();
  let row = -1;
  let column = 0;
  return {
    nextGroup() { occupiedUntil.clear(); },
    nextRow() { row++; column = 0; },
    place(rowspan, colspan) {
      while ((occupiedUntil.get(column) ?? -1) > row) column++;
      const start = column;
      for (; column < start + colspan; column++) {
        if (rowspan > 1) occupiedUntil.set(column, row + rowspan);
      }
      return start;
    },
  };
}

export function htmlTableLayout() {
  const widths = [];
  const layout = rowLayout();
  let group;
  const appendColumns = (attrs, fallback = null) => {
    const span = Math.min(1000 - widths.length, positiveInteger(attrs.span, 1, 1000));
    const width = normalizeTableColwidths([pixelWidth(attrs)])?.[0] ?? fallback;
    widths.push(...Array(span).fill(width));
  };
  return {
    nextRow: layout.nextRow,
    nextGroup: layout.nextGroup,
    beginColumns(attrs) {
      group = { attrs, start: widths.length, width: normalizeTableColwidths([pixelWidth(attrs)])?.[0] ?? null };
    },
    addColumn(attrs) {
      appendColumns(attrs, group?.width);
    },
    endColumns() {
      if (group?.start === widths.length) appendColumns(group.attrs);
      group = undefined;
    },
    cell(attrs, { rowspan = positiveInteger(attrs.rowspan, 1, 65534),
      colspan = positiveInteger(attrs.colspan, 1, 1000) } = {}) {
      const column = layout.place(rowspan, colspan);
      const explicit = normalizeTableColwidths(attrs.colwidth?.split(',')) ??
        normalizeTableColwidths(attrs['data-colwidth']?.split(','));
      // An undivided width for a merged cell gives no per-column width.
      const fallback = colspan === 1 ? pixelWidth(attrs) : null;
      const resolved = explicit ?? Array.from({ length: colspan }, (_, index) => widths[column + index] ?? fallback);
      return { column, rowspan, colspan, width: cellWidths(resolved, colspan) };
    },
  };
}

function mediaAttributes(urlName, attrs) {
  const url = safeURL(attrs[urlName]);
  if (url === null) return null;
  return attr(urlName, url) + (urlName === 'src' ? attr('alt', attrs.alt) : '') +
    attr('title', attrs.title) + attr('data-loop-wiki', attrs['data-loop-wiki']);
}

function cleanHTML(html, sourceLines = false) {
  const output = [];
  const tables = [];
  let offset = 0;
  let ignored = null;
  let legacyBreak = false;

  for (const match of html.matchAll(htmlTokens())) {
    if (!ignored) {
      const text = html.slice(offset, match.index);
      output.push((legacyBreak ? text.replace(/^&#(?:10|x0*a);/i, '') : text).replace(/</g, '&lt;'));
    }
    legacyBreak = false;
    offset = match.index + match[0].length;
    const [, closing, name, attributes] = match;
    if (!name) continue;
    const tag = name.toLowerCase();
    if (ignored) {
      if (closing && tag === ignored) ignored = null;
      continue;
    }
    if (activeTags.has(tag)) {
      if (!closing && tag !== 'embed') ignored = tag;
      continue;
    }

    const table = tables.at(-1);
    if (closing) {
      if (tag === 'table') tables.pop();
      if (tag === 'colgroup') table?.layout.endColumns();
      if (htmlTags.has(tag) && !voidTags.has(tag)) output.push(`</${tag}>`);
      continue;
    }

    const attrs = htmlAttributes(attributes);
    let safeAttrs = '';
    if (tag === 'table') {
      const columns = /^[lcr]+$/.test(attrs['data-align']) ? attrs['data-align'] : '';
      tables.push({ columns, layout: htmlTableLayout(), legacy: attrs['data-loop-table'] === '1' });
      safeAttrs = attr('data-loop-table', attrs['data-loop-table'] === '1' ? '1' : null) +
        attr('data-align', columns || null);
    } else if (tag === 'colgroup' && table) {
      table.layout.beginColumns(attrs);
    } else if (tag === 'col' && table) {
      table.layout.addColumn(attrs);
    } else if (['thead', 'tbody', 'tfoot'].includes(tag) && table) {
      table.layout.nextGroup();
    } else if (tag === 'tr' && table) {
      table.layout.endColumns();
      table.layout.nextRow();
    } else if (tag === 'th' || tag === 'td') {
      const { rowspan, colspan, column, width } = (table?.layout ?? htmlTableLayout()).cell(attrs);
      const legacy = table?.columns[column];
      const align = alignment(cssValue(attrs.style, 'text-align')) ?? alignment(attrs.align) ??
        alignment(attrs['data-align']) ?? (legacy === 'l' ? null : alignments[legacy]);
      safeAttrs = spanAttributes(rowspan, colspan) + attr('colwidth', width) + alignStyle(align) +
        attr('scope', tag === 'th' ? tableHeaderScope(attrs.scope) : null);
    } else if (!htmlTags.has(tag)) {
      continue;
    } else if (tag === 'a' || tag === 'img') {
      safeAttrs = mediaAttributes(tag === 'a' ? 'href' : 'src', attrs);
      if (safeAttrs === null) continue;
    } else if (tag === 'blockquote' && /^[a-z][\w-]*$/i.test(attrs['data-loop-callout'])) {
      safeAttrs = calloutAttributes({ callout: attrs['data-loop-callout'],
        calloutTitle: attrs['data-loop-callout-title'], calloutFold: /^[+-]$/.test(attrs['data-loop-callout-fold']) ? attrs['data-loop-callout-fold'] : null });
    } else if (tag === 'ol') {
      const start = Number(attrs.start);
      safeAttrs = attr('start', /^-?\d{1,9}$/.test(attrs.start) && start !== 1 ? start : null);
    } else if (tag === 'ul' && attrs['data-type'] === 'taskList') {
      safeAttrs = ' data-type="taskList"';
    } else if (tag === 'li' && attrs['data-type'] === 'taskItem') {
      safeAttrs = ` data-type="taskItem" data-checked="${attrs['data-checked'] === 'true'}"`;
    } else if (tag === 'code') {
      safeAttrs = attr('class', attrs.class?.split(/\s+/).find(name => /^language-.+/.test(name)));
    } else if (tag === 'br') {
      legacyBreak = Boolean(table?.legacy);
      if (attrs['data-loop-soft-break'] === '1') safeAttrs = ' data-loop-soft-break="1"';
    }
    if (sourceLines && /^\d+$/.test(attrs[sourceLineAttr])) safeAttrs += attr(sourceLineAttr, attrs[sourceLineAttr]);
    if (htmlTags.has(tag)) output.push(`<${tag}${safeAttrs}${voidTags.has(tag) ? ' /' : ''}>`);
  }
  if (!ignored) output.push(html.slice(offset).replace(/</g, '&lt;'));
  return output.join('');
}

const spanAttributes = (rowspan, colspan) => attr('rowspan', rowspan > 1 ? rowspan : null) +
  attr('colspan', colspan > 1 ? colspan : null);
const alignStyle = align => attr('style', align ? 'text-align:' + align : null);
const calloutAttributes = attrs => attr('data-loop-callout', attrs?.callout) +
  attr('data-loop-callout-title', attrs?.calloutTitle) + attr('data-loop-callout-fold', attrs?.calloutFold);

/**
 * YAML frontmatter travels in a leading codeBlock with a reserved language so
 * the stock Tiptap schema can carry it without a custom node or shared state.
 * With { frontmatter: 'external' }, the caller retains it in originalMarkdown
 * and the editor receives only the body.
 */
export function markdownToTiptapHTML(source, options = {}) {
  const value = String(source ?? '');
  const frontmatter = frontmatterPattern.exec(value)?.[0] ?? '';
  const env = { sourceLines: options.sourceLines, lineOffset: (frontmatter.match(/\r\n?|\n/g) ?? []).length };
  const tokens = markdown.parse(value.slice(frontmatter.length), env);
  if (env.sourceLines) {
    for (const token of tokens) {
      if (token.tag && token.nesting >= 0 && token.map) token.attrSet(sourceLineAttr, token.map[0] + env.lineOffset);
    }
  }
  const body = cleanHTML(markdown.renderer.render(tokens, markdown.options, env), env.sourceLines).trim();
  const metadata = frontmatter && options.frontmatter !== 'external'
    ? codeHTML(frontmatter, frontmatterLanguage, env.sourceLines ? 0 : null)
    : '';
  return metadata + body || '<p></p>';
}

const markTags = { bold: 'strong', italic: 'em', strike: 's', highlight: 'mark', code: 'code' };
const markDelimiters = { bold: '**', italic: '*', strike: '~~', highlight: '==' };
const markOrder = ['link', 'italic', 'bold', 'strike', 'highlight', 'code'];
const sameMark = (a, b) => a?.type === b?.type && (a?.type !== 'link' ||
  a.attrs?.href === b.attrs?.href && a.attrs?.title === b.attrs?.title);

function escapeMarkdown(value, escapeBrackets = true) {
  const characters = escapeBrackets ? /[\\`*_\[\]<>!&~]/g : /[\\`*_<>!&~]/g;
  return value.replace(characters, (character, i) => {
    // Intraword underscores and Windows path separators before alphanumerics
    // are already literal CommonMark. Keep these readable when editing a cell.
    if (character === '_' && /\w/.test(value[i - 1] || '') && /\w/.test(value[i + 1] || '')) return character;
    if (character === '\\' && /\w/.test(value[i + 1] || '')) return character;
    return '\\' + character;
  }).replace(/={2,}/g, run => run.replace(/=/g, '\\='));
}

function escapeInlineHTML(value) {
  return textHTML(value).replace(/[\\`*_\[\]!~|=]/g, char => `&#${char.charCodeAt(0)};`);
}

function destination(url) {
  const escaped = url.replace(/[&<>\r\n]/g, char => `&#${char.charCodeAt(0)};`).replace(/\\/g, '\\\\');
  return /[\s<>]/.test(url) ? `<${escaped}>` : escaped.replace(/[()]/g, '\\$&');
}

function optionalTitle(title) {
  if (title == null) return '';
  const value = String(title).replace(/[&\r\n]/g, char => `&#${char.charCodeAt(0)};`).replace(/[\\"]/g, '\\$&');
  return ` "${value}"`;
}

function imageContent(node, format) {
  const attrs = node.attrs ?? {};
  const src = safeURL(attrs.src);
  if (src === null) return '';
  const alt = String(attrs.alt ?? '');
  if (format === 'markdown') return `![${escapeMarkdown(alt)}](${destination(src)}${optionalTitle(attrs.title)})`;
  return `<img${mediaAttributes('src', attrs)} />`;
}

function codeSpan(value) {
  const ticks = '`'.repeat(longestBacktickRun(value) + 1);
  const pad = /^`|`$/.test(value) || /^ .* $/.test(value) && /[^ ]/.test(value) ? ' ' : '';
  return ticks + pad + value + pad + ticks;
}

function longestBacktickRun(value) {
  let longest = 0;
  for (const [run] of value.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  return longest;
}

// Group adjacent nodes with equal marks, keeping a link or emphasis intact
// when a part of its label has additional formatting.
function renderInline(nodes, format, escapeBrackets = true) {
  const parts = nodes.map(node => ({
    node,
    marks: markOrder.flatMap(type => (node.marks ?? []).filter(mark => mark.type === type)),
  }));

  function renderRange(start, end, depth) {
    let result = '';
    for (let at = start; at < end;) {
      const mark = parts[at].marks[depth];
      if (!mark) {
        const node = parts[at++].node;
        if (node.type === 'hardBreak') {
          const soft = node.attrs?.soft;
          result += format === 'markdown' ? (soft ? '\n' : '  \n') : (soft ? '<br data-loop-soft-break="1" />' : '<br />');
        } else if (node.type === 'image') result += imageContent(node, format);
        else {
          const value = node.text ?? '';
          result += format === 'markdown'
            ? escapeMarkdown(value, escapeBrackets)
            : (format === 'inlineHTML' ? escapeInlineHTML(value) : textHTML(value));
        }
        continue;
      }
      let next = at + 1;
      while (next < end && sameMark(parts[next].marks[depth], mark)) next++;
      const inner = mark.type === 'code' && format === 'markdown'
        ? codeSpan(parts.slice(at, next).map(part => part.node.text ?? '').join(''))
        : renderRange(at, next, depth + 1);
      if (mark.type === 'link') {
        const attrs = mark.attrs ?? {};
        const href = safeURL(attrs.href);
        result += href === null ? inner : format === 'markdown'
          ? `[${inner}](${destination(href)}${optionalTitle(attrs.title)})`
          : `<a${mediaAttributes('href', attrs)}>${inner}</a>`;
      } else if (format === 'markdown') {
        const delimiter = markDelimiters[mark.type] ?? '';
        result += delimiter + inner + delimiter;
      } else {
        const tag = markTags[mark.type];
        result += `<${tag}>${inner}</${tag}>`;
      }
      at = next;
    }
    return result;
  }
  return renderRange(0, parts.length, 0);
}

function inlineMarkdown(nodes) {
  let expectedHTML;
  const roundTrips = value => cleanHTML(markdown.renderInline(value)) === (expectedHTML ??= renderInline(nodes, 'html'));
  const value = renderInline(nodes, 'markdown');
  // Delimiter runs can collide or fail CommonMark's flanking rules after edits.
  // Safe inline HTML preserves those exact mark boundaries, including in GFM.
  if (nodes[0]?.type === 'hardBreak' || nodes.at(-1)?.type === 'hardBreak' ||
      nodes.some(node => node.marks?.length || node.type === 'hardBreak' || node.type === 'image') &&
      !roundTrips(value)) {
    return renderInline(nodes, 'inlineHTML');
  }
  if (nodes.some(node => /[\[\]]/.test(node.text ?? ''))) {
    // Leave literal brackets readable when they cannot become Markdown links.
    const unescaped = renderInline(nodes, 'markdown', false);
    if (roundTrips(unescaped)) return unescaped;
  }
  return value;
}

function headingLevel(node) {
  return positiveInteger(node.attrs?.level, 1, 6);
}

function indentedItem(value, prefix, indent) {
  const [first, ...lines] = value.split('\n');
  return [first ? prefix + first : prefix.trimEnd(), ...lines.map(line => line ? ' '.repeat(indent) + line : '')].join('\n');
}

function listStart(node) {
  const start = Number(node.attrs?.start ?? 1);
  return Number.isSafeInteger(start) && Math.abs(start) <= 999999999 ? start : 1;
}

function listHTML(node) {
  const tag = node.type === 'orderedList' ? 'ol' : 'ul';
  const task = node.type === 'taskList';
  const start = listStart(node);
  const attrs = task ? ' data-type="taskList"' : attr('start', tag === 'ol' && start !== 1 ? start : null);
  const items = content(node).map(item => {
    const itemAttrs = task ? ` data-type="taskItem" data-checked="${Boolean(item.attrs?.checked)}"` : '';
    return `<li${itemAttrs}>${content(item).map(blockHTML).join('')}</li>`;
  }).join('');
  return `<${tag}${attrs}>${items}</${tag}>`;
}

function blockHTML(node) {
  const children = content(node);
  switch (node.type) {
    case 'paragraph': return `<p>${renderInline(children, 'html')}</p>`;
    case 'heading': {
      const tag = 'h' + headingLevel(node);
      return `<${tag}>${renderInline(children, 'html')}</${tag}>`;
    }
    case 'blockquote': return `<blockquote${calloutAttributes(node.attrs)}>${children.map(blockHTML).join('')}</blockquote>`;
    case 'bulletList':
    case 'orderedList':
    case 'taskList': return listHTML(node);
    case 'horizontalRule': return '<hr />';
    case 'codeBlock': return codeHTML(children.map(child => child.text ?? '').join(''), node.attrs?.language);
    case 'image': return imageContent(node, 'html');
    case 'table': return serializeTable(node, true);
    default: return children.map(blockHTML).join('');
  }
}

function tableRows(node) {
  const layout = rowLayout();
  return content(node).map(row => {
    layout.nextRow();
    return content(row).map(cell => {
      const attrs = cell.attrs ?? {};
      const rowspan = positiveInteger(attrs.rowspan, 1, 65534);
      const colspan = positiveInteger(attrs.colspan, 1, 1000);
      return {
        cell, rowspan, colspan,
        column: layout.place(rowspan, colspan),
        width: cellWidths(attrs.colwidth, colspan),
        align: alignment(attrs.align ?? attrs.textAlign),
      };
    });
  });
}

function simpleCell(entry, row, headerAlign) {
  const children = content(entry.cell);
  // GFM fixes the first row as the header and uses one alignment per column.
  return entry.rowspan === 1 && entry.colspan === 1 && !entry.width && !entry.cell.attrs?.scope &&
    entry.cell.type === (row === 0 ? 'tableHeader' : 'tableCell') &&
    entry.align === headerAlign &&
    children.length === 1 && children[0].type === 'paragraph' &&
    content(children[0]).every(node =>
      !node.attrs?.soft && !/[\r\n]/.test(node.text ?? '') && !/[\r\n]/.test(node.attrs?.alt ?? ''));
}

function pipeCell(cell) {
  const nodes = content(content(cell)[0]);
  const value = nodes.some(node => node.type === 'hardBreak')
    ? renderInline(nodes, 'inlineHTML').replace(/<br \/>/g, '<br>')
    : inlineMarkdown(nodes);
  if (!value.includes('\\`')) return core.escapeTablePipes(value);
  const unescaped = value.replace(/\\`/g, '`');
  const safe = cleanHTML(markdown.renderInline(unescaped)) === cleanHTML(markdown.renderInline(value)) ? unescaped : value;
  return core.escapeTablePipes(safe);
}

function serializeTable(node, forceHTML = false) {
  const rows = tableRows(node);
  const header = rows[0];
  if (!header?.length) return '';
  if (!forceHTML && rows.every((row, index) => row.length === header.length &&
      row.every((cell, column) => simpleCell(cell, index, header[column].align)))) {
    const values = rows.map(row => row.map(({ cell }) => pipeCell(cell)));
    const delimiters = { left: ':---', center: ':---:', right: '---:' };
    values.splice(1, 0, header.map(({ align }) => delimiters[align] ?? '---'));
    return values.map(row => '| ' + row.join(' | ') + ' |').join('\n');
  }

  const unset = Symbol('unset');
  const columns = [];
  for (const row of rows) {
    for (const { column, colspan, align } of row) {
      for (let index = column; index < column + colspan; index++) {
        if (columns[index] === undefined) columns[index] = unset;
      }
      columns[column] = columns[column] === unset || columns[column] === align ? align : null;
    }
  }
  const align = Array.from(columns, value => (value && value !== unset ? value[0] : 'l')).join('');
  const htmlRows = rows.map(row => '<tr>' + row.map(entry => {
    const { cell, rowspan, colspan, width, align } = entry;
    const tag = cell.type === 'tableHeader' ? 'th' : 'td';
    const attrs = spanAttributes(rowspan, colspan) + alignStyle(align) + attr('data-colwidth', width) +
      attr('scope', tag === 'th' ? tableHeaderScope(cell.attrs?.scope) : null);
    // Keep each row on one line for Loop's legacy HTML table reader.
    const value = content(cell).map(blockHTML).join('').replace(/\n/g, '&#10;');
    return `<${tag}${attrs}>${value}</${tag}>`;
  }).join('') + '</tr>');
  const hasHeader = header.every(({ cell, rowspan }) => cell.type === 'tableHeader' && rowspan === 1);
  const thead = hasHeader ? `\n<thead>${htmlRows.shift()}</thead>` : '';
  return `<table data-loop-table="1" data-align="${align}">${thead}\n<tbody>\n${htmlRows.join('\n')}${htmlRows.length ? '\n' : ''}</tbody>\n</table>`;
}

function blockMarkdown(node, alternateListMarker) {
  const children = content(node);
  switch (node.type) {
    case 'paragraph': {
      const value = inlineMarkdown(children);
      if (!value) return '<p></p>';
      return value.replace(/^(#{1,6}(?=\s|$)|[-+](?=\s|$)|-{3,}(?=\s*$)|[+ -]+(?=$))/gm, '\\$&')
        .replace(/^(\d{1,9})([.)])(?=\s|$)/gm, '$1\\$2');
    }
    case 'heading': return '#'.repeat(headingLevel(node)) + ' ' + inlineMarkdown(children).replace(/#+\s*$/, value => value.replace(/#/g, '\\#'));
    case 'blockquote': {
      const { callout, calloutTitle, calloutFold } = node.attrs ?? {};
      const marker = callout ? `> [!${callout}]${calloutFold ?? ''}${calloutTitle ? ' ' + calloutTitle : ''}\n>\n` : '';
      return marker + markdownBlocks(children).split('\n').map(line => line ? '> ' + line : '>').join('\n');
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const start = listStart(node);
      if (node.type === 'orderedList' && (start < 0 || start + children.length - 1 > 999999999)) return listHTML(node);
      if (node.type !== 'taskList' && children.some(item => {
        const [first, second] = content(item);
        return second && first?.type === 'paragraph' && !content(first).length;
      })) return listHTML(node);
      return children.map((item, index) => {
        const marker = node.type === 'orderedList'
          ? `${start + index}${alternateListMarker ? ')' : '.'} `
          : alternateListMarker ? '+ ' : '- ';
        const [first, ...rest] = content(item);
        const emptyFirst = first?.type === 'paragraph' && !content(first).length;
        const body = emptyFirst ? (rest.length ? '\n\n' + markdownBlocks(rest) : '') : markdownBlocks(content(item));
        const task = node.type === 'taskList' ? (item.attrs?.checked ? '[x] ' : '[ ] ') : '';
        return indentedItem(body, marker + task, marker.length);
      }).join('\n');
    }
    case 'codeBlock': {
      const value = children.map(child => child.text ?? '').join('');
      const language = String(node.attrs?.language ?? '').trim().split(/\s+/)[0]
        .replace(/[&\\`]/g, char => `&#${char.charCodeAt(0)};`);
      const fence = '`'.repeat(Math.max(3, longestBacktickRun(value) + 1));
      return `${fence}${language}\n${value}${value ? '\n' : ''}${fence}`;
    }
    case 'horizontalRule': return '***';
    case 'image': return inlineMarkdown([node]);
    case 'table': return serializeTable(node);
    default: return markdownBlocks(children);
  }
}

function markdownBlocks(nodes) {
  let previousType;
  let alternateListMarker = false;
  return nodes.map(node => {
    // Markdown merges adjacent lists using the same marker, even with a blank line.
    alternateListMarker = node.type === previousType && !alternateListMarker;
    previousType = node.type;
    return blockMarkdown(node, alternateListMarker);
  }).filter(Boolean).join('\n\n');
}

function withoutTableCaretParagraphs(nodes) {
  const blocks = [];
  let blanks = [];
  for (const node of nodes) {
    if (node.type === 'paragraph' && !content(node).length) {
      blanks.push(node);
      continue;
    }
    if (node.type !== 'table' && blocks.at(-1)?.type !== 'table') blocks.push(...blanks);
    blocks.push(node);
    blanks = [];
  }
  return blocks;
}

/**
 * In external frontmatter mode, pass { frontmatter: 'external', originalMarkdown }
 * to restore the exact source bytes. In the default mode originalMarkdown is
 * optional and restores the original line endings if the YAML was untouched.
 */
export function tiptapJSONToMarkdown(docJSON, options = {}) {
  const nodes = content(docJSON);
  const original = frontmatterPattern.exec(options.originalMarkdown ?? '')?.[0] ?? '';
  const first = nodes[0];
  let frontmatter = options.frontmatter === 'external' ? original : '';
  let bodyNodes = nodes;
  if (options.frontmatter !== 'external' && first?.type === 'codeBlock' && first.attrs?.language === frontmatterLanguage) {
    const value = content(first).map(child => child.text ?? '').join('');
    if (frontmatterPattern.exec(value)?.[0] === value) {
      frontmatter = original.replace(/\r\n?/g, '\n') === value ? original : value;
      bodyNodes = nodes.slice(1);
    }
  }
  // TrailingNode supplies a place for the caret after a table. Markdown already
  // separates block content with blank lines, so omit these empty paragraphs.
  const body = markdownBlocks(withoutTableCaretParagraphs(bodyNodes));
  const originalBody = (options.originalMarkdown ?? '').slice(original.length);
  const newline = originalBody.match(/\r\n|\r|\n/)?.[0] || '\n';
  const ending = body ? originalBody.match(/[\r\n]+$/)?.[0] ?? '' : '';
  return frontmatter + (frontmatter && body && !/[\r\n]$/.test(frontmatter) ? '\n' : '') + body.replace(/\n/g, newline) + ending;
}
