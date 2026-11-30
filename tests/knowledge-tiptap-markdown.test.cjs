const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DOMParser: XMLParser } = require('@xmldom/xmldom');
const { DOMParser } = require('@tiptap/pm/model');
const { getSchema } = require('@tiptap/core');
const { StarterKit } = require('@tiptap/starter-kit');
const { Image } = require('@tiptap/extension-image');
const { TableKit } = require('@tiptap/extension-table');
const { TaskList } = require('@tiptap/extension-task-list');
const { TaskItem } = require('@tiptap/extension-task-item');
const core = require('../app/renderer/src/knowledge-core.js');
const share = require('../app/renderer/src/task-share-markdown.js');
const {
  markdownToTiptapHTML,
  tiptapJSONToMarkdown,
  normalizeTableColwidths,
} = require('../app/renderer/src/knowledge-tiptap-markdown.js');

const schema = getSchema([
  StarterKit,
  Image.configure({ inline: true }),
  TableKit,
  TaskList,
  TaskItem.configure({ nested: true }),
]);
const parser = DOMParser.fromSchema(schema);

function parseHTML(html) {
  // Adapt the XHTML fragment to the small DOM interface exercised by the real
  // Tiptap schema. The production converter itself only handles strings/JSON.
  const root = new XMLParser({
    errorHandler: (_, message) => assert.fail(message),
  }).parseFromString('<main>' + html + '</main>', 'application/xml').documentElement;
  const elements = Array.from(root.getElementsByTagName('*'));
  for (const element of elements) {
    const getAttribute = element.getAttribute.bind(element);
    element.getAttribute = name => element.hasAttribute(name) ? getAttribute(name) : null;
    element.children = Array.from(element.childNodes).filter(child => child.nodeType === 1);
    element.matches = selector => {
      const [, tag, name, value, excludedPrefix] =
        /^(\w+)(?:\[([\w-]+)(?:="([^"]*)")?\])?(?::not\(\[src\^="([^"]*)"\]\))?$/.exec(selector);
      return element.tagName === tag && (!name || element.hasAttribute(name)) &&
        (value === undefined || element.getAttribute(name) === value) &&
        (!excludedPrefix || !element.getAttribute('src').startsWith(excludedPrefix));
    };
    const firstElement = element.children[0];
    if (firstElement) {
      firstElement.classList = (firstElement.getAttribute('class') ?? '').split(/\s+/);
      element.firstElementChild = firstElement;
    }
    const style = element.getAttribute('style');
    element.style = { textAlign: /^text-align:(\w+)$/.exec(style)?.[1] ?? '' };
    element.querySelector = tag => element.getElementsByTagName(tag)[0] ?? null;
    // The converter has already mapped any colgroup widths to cell attributes.
    element.closest = () => null;
  }
  const doc = parser.parse(root);
  doc.check();
  return doc.toJSON();
}

function parse(markdown, options) {
  return parseHTML(markdownToTiptapHTML(markdown, options));
}

function roundTrip(markdown, options) {
  const json = parse(markdown, options);
  const serialized = tiptapJSONToMarkdown(json, options);
  assert.deepEqual(parse(serialized, options), json, serialized);
  return { json, serialized };
}

function descendants(node, type) {
  return (node.content ?? []).flatMap(child => [
    ...(child.type === type ? [child] : []),
    ...descendants(child, type),
  ]);
}

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const paragraph = (...children) => ({ type: 'paragraph', ...(children.length ? { content: children } : {}) });
const document = (...children) => ({ type: 'doc', content: children });

test('round-trips standard blocks, nested quote/list structure, tasks, and inline marks', () => {
  const source = [
    '# 一级', '## 二级', '### 三级', '#### 四级', '##### 五级', '###### 六级 ##', '',
    '**粗体**、*斜体*、~~删除线~~、`inline`  ',
    '[笔记](../资料/页.md?one=1&two=2 "link title") ', '',
    '![relative](./images/a.png "picture") ![task](task-image:abc) ![asset](loop-asset:img)', '',
    '- 第一项', '  - 嵌套无序', '  - 另一项', '- 最后一项', '',
    '9. 番号', '', '   3. nested ordered', '10. next', '',
    '- [ ] 未完成', '- [x] 已完成', '  - [X] 嵌套完成', '- 普通项', '- [ ]', '',
    '> 引用', '>', '> > 嵌套引用', '',
    '````js', '  const fence = "```";', '', '  console.log(fence);', '', '````', '',
    '***',
  ].join('\n');
  const { json, serialized } = roundTrip(source);
  assert.deepEqual(descendants(json, 'heading').map(node => node.attrs.level), [1, 2, 3, 4, 5, 6]);
  assert.equal(descendants(json, 'hardBreak').length, 1);
  assert.equal(descendants(json, 'horizontalRule').length, 1);
  assert.equal(descendants(json, 'blockquote').length, 2);
  assert.deepEqual(descendants(json, 'orderedList').map(node => node.attrs.start), [9, 3]);
  assert.deepEqual(descendants(json, 'taskItem').map(node => node.attrs.checked), [false, true, true, false]);
  assert.ok(descendants(json, 'bulletList').length >= 3);
  const code = descendants(json, 'codeBlock')[0];
  assert.equal(code.attrs.language, 'js');
  assert.equal(code.content[0].text, '  const fence = "```";\n\n  console.log(fence);\n');
  assert.match(serialized, /````js\n/);
  assert.deepEqual(descendants(json, 'image').map(node => [
    node.attrs.src, node.attrs.alt, node.attrs.title,
  ]), [
    ['./images/a.png', 'relative', 'picture'],
    ['task-image:abc', 'task', null],
    ['loop-asset:img', 'asset', null],
  ]);
  const marks = descendants(json, 'text').flatMap(node => node.marks ?? []);
  assert.deepEqual(marks.map(mark => mark.type), ['bold', 'italic', 'strike', 'code', 'link']);
  assert.equal(marks.at(-1).attrs.href, '../资料/页.md?one=1&two=2');
  assert.equal(marks.at(-1).attrs.title, 'link title');
});

test('round-trips a GFM table with three alignments, escaped pipes and code spans', () => {
  const source = [
    '| 左 | 中 | 右 |', '| :--- | :---: | ---: |',
    '| a\\|b | `a\\|b` | **粗体**与[链接](./path "标题") |',
    '| c\\\\\\|d | `` `\\|x` `` | ![图](task-image:1) |',
  ].join('\n');
  const { json, serialized } = roundTrip(source);
  const table = json.content[0];
  assert.equal(table.type, 'table');
  assert.deepEqual(table.content[0].content.map(cell => cell.attrs.align), ['left', 'center', 'right']);
  assert.equal(table.content[1].content[0].content[0].content[0].text, 'a|b');
  assert.equal(table.content[1].content[1].content[0].content[0].text, 'a|b');
  assert.equal(table.content[2].content[0].content[0].content[0].text, 'c\\|d');
  assert.match(serialized, /^\| 左 \| 中 \| 右 \|\n\| :--- \| :---: \| ---: \|/);
  assert.match(serialized, /\| a\\\|b \| `a\\\|b` \|/);
  assert.doesNotMatch(serialized, /<table/);
  assert.equal(tiptapJSONToMarkdown(document(paragraph(), table, paragraph(), paragraph())), serialized);
  const before = paragraph(text('表格前'));
  const after = paragraph(text('表格后'));
  assert.equal(tiptapJSONToMarkdown(document(before, paragraph(), table, paragraph(), after)),
    '表格前\n\n' + serialized + '\n\n表格后');
});

test('preserves mixed spans, marks and block content in Loop HTML', () => {
  const source = [
    '<table data-loop-table="1" data-align="lcr">',
    '<thead><tr><th colspan="2">联合表头</th><th>右</th></tr></thead>',
    '<tbody>',
    '<tr><td rowspan="2">竖向 &lt; &gt; &amp;</td><td colspan="2"><p><strong>加粗</strong> <em>斜体</em> <code>x|y</code></p><p>第二段</p><ul><li><p>列表项</p></li></ul></td></tr>',
    '<tr><td>中</td><td>右</td></tr>',
    '</tbody>',
    '</table>',
  ].join('\n');
  const { json, serialized } = roundTrip(source);
  const table = json.content[0];
  assert.deepEqual(table.content.map(row => row.content.map(cell => [cell.attrs.rowspan, cell.attrs.colspan])), [
    [[1, 2], [1, 1]], [[2, 1], [1, 2]], [[1, 1], [1, 1]],
  ]);
  assert.deepEqual(table.content[1].content[1].content.map(node => node.type), ['paragraph', 'paragraph', 'bulletList']);
  assert.equal(table.content[2].content[0].attrs.align, 'center');
  assert.match(serialized, /^<table data-loop-table="1" data-align="lcr">/);
  assert.match(serialized, /rowspan="2"/);
  assert.match(serialized, /colspan="2"/);
  assert.match(serialized, /<strong>加粗<\/strong> <em>斜体<\/em> <code>x\|y<\/code>/);
  assert.ok(core.parseSpanTable(serialized));
});

test('retains external HTML colgroup and cell widths through colspans and rowspans', () => {
  const source = [
    '<table><colgroup><col style="width: 160px"><col width=200><col style="width: 90px"></colgroup>',
    '<thead><tr><th colspan="2" data-colwidth="170,210">wide</th><th align="right">right</th></tr></thead>',
    '<tbody><tr><td rowspan="2">tall</td><td colwidth=205 style="text-align: center">middle</td><td>end</td></tr>',
    '<tr><td colspan="2" data-colwidth="0,240">partial</td></tr></tbody></table>',
  ].join('\n');
  const { json, serialized } = roundTrip(source);
  assert.deepEqual(json.content[0].content.map(row => row.content.map(cell => cell.attrs.colwidth)), [
    [[170, 210], [90]], [[160], [205], [90]], [[0, 240]],
  ]);
  assert.match(serialized, /data-colwidth="170,210"/);
  assert.match(serialized, /data-colwidth="0,240"/);
  assert.match(markdownToTiptapHTML(serialized), /colwidth="170,210"/);
  assert.doesNotMatch(markdownToTiptapHTML(serialized), /data-colwidth=/);
  assert.deepEqual(normalizeTableColwidths([160, '200', 0, null, -1, Infinity, 'bad', 42.6]), [
    160, 200, null, null, null, null, null, 43,
  ]);
  assert.equal(normalizeTableColwidths(null), null);
  assert.equal(normalizeTableColwidths([0, NaN]), null);
});

test('reads a historical table and keeps images/links discoverable by Loop', () => {
  const source = [
    '<table data-loop-table="1" data-align="lcr">',
    '<thead><tr><th>图</th><th style="text-align:center">笔记</th><th style="text-align:right">归档</th></tr></thead>',
    '<tbody>',
    '<tr><td colspan="2"><img src="task-image:abc" alt="原图 &amp; 备注" title="图像 &quot;标题&quot;"> <a href="../notes/a.md?x=1&amp;y=2" title="笔记标题">打开</a></td><td style="text-align:right"><img src="./assets/a.png" alt="alt"></td></tr>',
    '</tbody>',
    '</table>',
  ].join('\n');
  const { json, serialized } = roundTrip(source);
  assert.equal(json.content[0].content[0].content[1].attrs.align, 'center');
  assert.deepEqual(core.spanTableImages(serialized).map(image => [image.url, image.label]), [
    ['task-image:abc', '原图 & 备注'], ['./assets/a.png', 'alt'],
  ]);
  assert.deepEqual(core.spanTableLinks(serialized).map(link => [link.url, link.label]), [
    ['../notes/a.md?x=1&y=2', '打开'],
  ]);
  assert.match(serialized, /title="图像 &quot;标题&quot;"/);
  assert.match(serialized, /title="笔记标题"/);
});

test('save and share scanners keep exact destinations inside resized and merged Loop table cells', () => {
  const source = [
    '<table data-loop-table="1" data-align="lc">',
    '<thead><tr><th data-colwidth="185"><img src="task-image:header" alt="表头" /></th><th data-colwidth="200" style="text-align:center">链接</th></tr></thead>',
    '<tbody><tr><td colspan="2" style="text-align:center" data-colwidth="185,200"><img src="task-image:merged" alt="图片" /> <a href="../notes/a.md?x=1&amp;y=2">打开</a></td></tr></tbody>',
    '</table>',
  ].join('\n');
  const images = ['task-image:header', 'task-image:merged'];
  const href = '../notes/a.md?x=1&y=2';
  assert.deepEqual(core.imageReferences(source).map(ref => ref.url), images);
  assert.deepEqual(core.spanTableImages(source).map(ref => ref.url), images);
  assert.deepEqual(core.spanTableLinks(source).map(ref => ref.url), [href]);
  const references = share.scan(source);
  assert.deepEqual(references.map(ref => [ref.image, ref.destination]), [
    [true, images[0]], [true, images[1]], [false, href],
  ]);
  assert.deepEqual(references.map(ref => source.slice(ref.destinationFrom, ref.destinationTo)), [
    ...images, '../notes/a.md?x=1&amp;y=2',
  ]);
  const rewritten = share.updateDestinations(source, new Map([[images[1], './assets/merged.png']]));
  assert.match(rewritten, /data-colwidth="185,200"><img src="\.\/assets\/merged.png"/);
  for (const malformed of ['-185', '185px', '185,', '185,200,300', '185" onclick="x', '185" data-colwidth="185']) {
    assert.equal(core.parseSpanTable(source.replace('185,200', malformed)), null, malformed);
  }
  assert.equal(core.spanTableImages('```html\n' + source + '\n```').length, 0);
});

test('navigation annotations retain absolute lines after YAML, raw headings and blank lines', () => {
  const source = [
    '---', 'title: 测试', '---', '',
    '<h1>未编入大纲</h1>', '',
    'Setext', '======', '',
    '正文 ^body', '',
    '## 下一级', '',
    '```text', '# 代码', '```',
  ].join('\n');
  const html = markdownToTiptapHTML(source, { sourceLines: true });
  assert.match(html, /<pre data-loop-source-line="0"><code class="language-loop-yaml-frontmatter">/);
  assert.match(html, /<h1 data-loop-source-line="4">未编入大纲<\/h1>/);
  assert.match(html, /<h1 data-loop-source-line="6">Setext<\/h1>/);
  assert.match(html, /<p data-loop-source-line="9">正文 \^body<\/p>/);
  assert.match(html, /<h2 data-loop-source-line="11">下一级<\/h2>/);
  assert.match(html, /<pre data-loop-source-line="13"><code class="language-text">/);
  assert.deepEqual(parseHTML(html), parse(source));
});

test('preserves a width-only table and leaves standard external body-only cells as data cells', () => {
  const gfm = parse('| Head |\n| --- |\n| Body |');
  gfm.content[0].content[1].content[0].attrs.colwidth = [190];
  const serialized = tiptapJSONToMarkdown(gfm);
  assert.match(serialized, /<td data-colwidth="190">/);
  assert.deepEqual(parse(serialized), gfm);

  const bodyOnly = '<TABLE>\n<TR><TD>一</TD><TD><p>二</p>\n\n<p>三</p></TD></TR>\n</TABLE>';
  const { json } = roundTrip(bodyOnly);
  assert.deepEqual(json.content[0].content[0].content.map(cell => cell.type), ['tableCell', 'tableCell']);
  assert.equal(json.content[0].content[0].content[1].content.length, 2);
});

test('passes leading YAML through the schema and optionally preserves the original bytes out of band', () => {
  const front = '---\ntitle: "中文 * <script>"\ntags: [alpha, beta]\n...\n';
  const { json, serialized } = roundTrip(front + '# 正文');
  assert.equal(json.content[0].type, 'codeBlock');
  assert.equal(json.content[0].content[0].text, front);
  assert.equal(serialized, front + '# 正文');

  const frontCRLF = '\uFEFF---\r\ntitle: 测试\r\n---\r\n';
  const originalMarkdown = frontCRLF + '# 正文';
  assert.equal(tiptapJSONToMarkdown(parse(originalMarkdown), { originalMarkdown }), originalMarkdown);
  const options = { frontmatter: 'external', originalMarkdown };
  assert.equal(parse(originalMarkdown, options).content[0].type, 'heading');
  assert.equal(roundTrip(originalMarkdown, options).serialized, originalMarkdown);
  assert.equal(roundTrip('---\n---\n').serialized, '---\n---\n');
});

test('handles blank input, CJK and literal Markdown characters safely', () => {
  for (const source of ['', '  \n\n\t\n']) {
    assert.equal(markdownToTiptapHTML(source), '<p></p>');
    assert.equal(roundTrip(source).serialized, '');
  }
  assert.equal(tiptapJSONToMarkdown(null), '');
  const literals = '中文，符号 | * _ [ ] < > &amp; ! \\ #';
  const json = document(paragraph(text(literals)), paragraph(text('1. 原文')), paragraph(text('---')));
  const printed = tiptapJSONToMarkdown(json);
  assert.deepEqual(parse(printed), json, printed);
  const rules = document({ type: 'horizontalRule' }, paragraph(text('内容')), { type: 'horizontalRule' });
  assert.deepEqual(parse(tiptapJSONToMarkdown(rules)), rules);
});

test('preserves edited mark boundaries and falls back to inline HTML when delimiters collide', () => {
  const source = '中文字<strong>带空格 </strong><em>不同</em><strong><em>重叠</em></strong><br />结束';
  const { json, serialized } = roundTrip(source);
  assert.match(serialized, /<strong>/);
  assert.equal(descendants(json, 'hardBreak').length, 1);
  assert.deepEqual(descendants(json, 'text').filter(node => node.marks).map(node => node.marks.map(mark => mark.type)), [
    ['bold'], ['italic'], ['bold', 'italic'],
  ]);
  const media = roundTrip('<p><img src="./path(1).png" title="" /> <img src="loop-asset:img" alt="" /></p>');
  assert.deepEqual(descendants(media.json, 'image').map(image => [image.attrs.alt, image.attrs.title]), [
    [null, ''], ['', null],
  ]);
});

test('keeps adjacent lists distinct and preserves standalone hard breaks and fence info', () => {
  const lists = '- one\n\n+ two\n\n- three\n\n9. alpha\n\n4) beta';
  const { json } = roundTrip(lists);
  assert.equal(descendants(json, 'bulletList').length, 3);
  assert.deepEqual(descendants(json, 'orderedList').map(node => node.attrs.start), [9, 4]);

  roundTrip('<ul><li><p></p><ul><li><p>nested</p></li></ul></li></ul>');
  const breaks = parse('<p><br />中间<br /></p>');
  assert.deepEqual(parse(tiptapJSONToMarkdown(breaks)), breaks);
  const code = parse('<pre><code class="language-&amp;copy;">内容</code></pre>');
  assert.deepEqual(parse(tiptapJSONToMarkdown(code)), code);
});

test('keeps nested complex tables within their Markdown container', () => {
  const table = [
    '<table><thead><tr><th colspan="2">H</th></tr></thead>',
    '<tbody><tr><td>One</td><td><p>Two</p>\n\n<p>Three</p></td></tr></tbody>',
    '</table>',
  ];
  const quoted = roundTrip(table.join('\n').split('\n').map(line => '> ' + line).join('\n'));
  assert.equal(quoted.json.content[0].content[0].type, 'table');
  const listed = roundTrip('- table:\n\n' + table.join('\n').split('\n').map(line => '  ' + line).join('\n'));
  assert.equal(listed.json.content[0].content[0].content[1].type, 'table');
});

test('filters active HTML and unsafe URLs while keeping supported cell markup', () => {
  const source = '<table onclick="bad()"><tr><td style="text-align:center;background:url(x)">' +
    '<script>bad()</script><svg><a href="https://example.com">bad</a></svg>' +
    '<a href="java&#x09;script:alert(1)" onclick="bad()">blocked</a>' +
    '<img src="javascript:alert(1)" onerror="bad()"><img src="./a.png" onerror="bad()" alt="x > y">' +
    '</td></tr></table>';
  const html = markdownToTiptapHTML(source);
  assert.doesNotMatch(html, /script|onerror|onclick|background|<svg|bad\(/i);
  assert.match(html, /style="text-align:center"/);
  assert.match(html, /<img src=".\/a\.png" alt="x &gt; y" \/>/);
  assert.doesNotMatch(markdownToTiptapHTML('<img src=invalid onerror=alert(1) " >'), /<img/i);

  const unsafeLink = document(paragraph(text('label', [{ type: 'link', attrs: { href: 'vbscript:bad' } }])));
  assert.equal(tiptapJSONToMarkdown(unsafeLink), 'label');
});
