'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const os = require('node:os');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const { openWorkbenchNote } = require('./workbench-helpers.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');

// Synthetic clipboard payloads modeled on supported HTML and text formats.

const htmlOnly = html => ({ 'text/html': html });
const plainOnly = text => ({ 'text/plain': text });
const h2 = '<h2 data-lark-block-type="heading2" style="font-size:28px"><span style="font-size:30px">标题二</span></h2>';
const h3 = '<h3><strong>标题三</strong></h3>';
const pseudo = '<div data-lark-block-type="heading3" role="heading" aria-level="3"><p><span style="font-size:26px;font-weight:700">视觉标题</span></p></div>';
const plainSize = '<p>正常 <span style="font-size:26px">大字号</span> 正常</p>';
const colgroup = '<colgroup><col style="width:144px"><col width="236"></colgroup>';
const cellStyle = 'style="width:144px;text-align:right" data-colwidth="144"';
const headers = '<thead><tr><th scope="col">项目</th><th scope="col">说明</th></tr></thead>';
const body = '<tbody><tr><td ' + cellStyle + '><p><strong>甲</strong></p><p>乙</p></td><td colwidth="236"><p><a href="https://example.invalid/">链接</a><br>丙</p></td></tr></tbody>';
const table = '<table data-lark-table-id="fake-table" style="width:380px">' + colgroup + headers + body + '</table>';
const mixed = '<div data-lark-document="synthetic"><p>前文</p>' + h2 + table + '<div><p>后文</p></div></div>';
const mixedPlain = '前文\n标题二\n项目\t说明\n甲乙\t链接 丙\n后文';
const merged = '<table data-lark-table-id="fake-merged">' + colgroup + headers +
  '<tbody><tr><td rowspan="2" ' + cellStyle + '><p><strong>合并一</strong></p><p>合并二</p></td><td style="text-align:center">右一</td></tr>' +
  '<tr><td>右二</td></tr><tr><td colspan="2" data-colwidth="144,236"><p>跨列</p></td></tr></tbody></table>';
const colgroupOnlyMerged = '<table>' + colgroup + '<thead><tr><th colspan="2">跨列头</th></tr></thead>' +
  '<tbody><tr><td rowspan="2">跨行</td><td>右一</td></tr><tr><td>右二</td></tr></tbody></table>';
const rowHeader = '<table><tbody><tr><td>首行 A</td><td>首行 B</td></tr><tr><th scope="row">行头</th><td>内容</td></tr></tbody></table>';
const visualHeader = '<table><thead><tr><td data-lark-cell-type="header">视觉表头 A</td><td>视觉表头 B</td></tr></thead><tbody><tr><td>甲</td><td>乙</td></tr></tbody></table>';
const minimalTable = '<table><tr><th>列 A</th><th>列 B</th></tr><tr><td><strong>甲</strong></td><td>乙</td></tr></table>';
const minimalMixed = '<h2>标题</h2>' + minimalTable + '<p>尾文</p>';
const rawColgroupAttrs = colgroupOnlyMerged.replace('style="width:144px"', 'width="144"');
const htmlMarkdown = '## Markdown 标题\n\n| 项目 | 说明 |\n| --- | --- |\n| 甲 | 乙 |\n\n后文';
const loopSeed = [
  '前文', '', '## 标题二 **强调**', '', '### 标题三', '',
  '<table data-loop-table="1" data-align="lr">',
  '<thead><tr><th data-colwidth="144"><p>项目</p></th><th data-colwidth="236"><p>说明</p></th></tr></thead>',
  '<tbody>',
  '<tr><td rowspan="2" data-colwidth="144"><p><strong>合并一</strong></p><p>合并二</p></td><td data-colwidth="236" style="text-align:right"><p><a href="https://example.invalid/">右一</a><br>补充</p></td></tr>',
  '<tr><td data-colwidth="236"><p>右二</p></td></tr>',
  '<tr><td colspan="2" data-colwidth="144,236"><p>跨列</p></td></tr>',
  '</tbody>', '</table>', '', '后文',
].join('\n');
const targetSeed = '| 目标 1 | 目标 2 |\n| --- | --- |\n| 旧 A | 旧 B |\n| 旧 C | 旧 D |';
const orderedTables = h2 + table + '<p>中间</p>' + table + '<p>末尾</p>';
const inbound = [
  { id:'semantic-heading', input:htmlOnly(h2) },
  { id:'semantic-h2-h3', input:htmlOnly(h2 + h3 + '<p>正文</p>') },
  { id:'heading-in-paragraph-middle', initial:'左右', caret:'middle', input:htmlOnly(h2) },
  { id:'metadata-heading-and-inline-size', input:htmlOnly(pseudo + plainSize) },
  { id:'standalone-rich-table', input:{ ...htmlOnly(table), ...plainOnly('项目\t说明\n纯文兜底\t丙') } },
  { id:'standalone-row-header', input:htmlOnly(rowHeader) },
  { id:'thead-td', input:htmlOnly(visualHeader) },
  { id:'standalone-merged', input:htmlOnly(merged) },
  { id:'merged-colgroup-logical-columns', input:htmlOnly(colgroupOnlyMerged) },
  { id:'merged-colgroup-width-attributes', input:htmlOnly(rawColgroupAttrs) },
  { id:'merged-cell-inline-width', input:htmlOnly('<table><tr><th colspan="2">头</th></tr><tr><td style="width:144px">甲</td><td width="236">乙</td></tr></table>') },
  { id:'minimal-mixed', input:{...htmlOnly(minimalMixed),...plainOnly('标题\n列 A\t列 B\n甲\t乙\n尾文')} },
  { id:'mixed-html-and-plain', input:{ ...htmlOnly(mixed), ...plainOnly(mixedPlain) } },
  { id:'mixed-html-only', input:htmlOnly(mixed) },
  { id:'mixed-two-tables', input:htmlOnly(orderedTables) },
  { id:'mixed-merged', input:htmlOnly(h2 + merged + '<p>后文</p>') },
  { id:'table-into-existing-cell', initial:targetSeed, caret:'body-cell', input:htmlOnly(table) },
  { id:'markdown-string-as-plain-mime', input:plainOnly(htmlMarkdown) },
  { id:'markdown-string-as-markdown-mime', input:{ 'text/markdown':htmlMarkdown } },
  { id:'tsv-as-plain-mime', input:plainOnly('项目\t说明\n甲\t乙') },
  { id:'csv-as-csv-mime', input:{ 'text/csv':'项目,说明\n甲,乙' } },
];
const stripMarker = html => html.replace(/\sdata-pm-slice="[^"]*"/g, '');

async function main() {
  process.env.LOOP_UI_TEST_HIDDEN = '1';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-clipboard-fixtures-'));
  const file = path.join(dir, 'synthetic-note.md');
  let run;
  try {
    await fs.writeFile(file, '# 合成启动笔记');
    const disk = await readKnowledgeDocument(file);
    assert.ok(disk.success);
    run = await launchRepository({
      activeTaskId:'clipboard-fixture', taskPane:'notes', onboardingSeeded:true,
      tasks:[task('clipboard-fixture', {
        notes:'# 合成启动笔记',
        knowledgeNote:{ ...disk, title:'合成启动笔记', documentState:'SAVED', dirty:false }
      })],
    }, 'knowledge-clipboard-tables');
    const { app, page } = run;
    const windowsAuditPaths = process.platform === 'win32' ? await app.evaluate(() => {
      const { realpathSync } = process.getBuiltinModule('node:fs');
      const path = process.getBuiltinModule('node:path');
      const profile = process.env.LOOP_USER_DATA_DIR;
      const auditParent = path.dirname(process.env.LOOP_UI_WINDOW_AUDIT);
      const previousProfile = realpathSync(profile);
      return {
        previousExactMatch: auditParent === previousProfile,
        previousWindowsPathMatch: path.relative(auditParent, previousProfile) === '',
        nativeWindowsPathMatch: path.relative(realpathSync.native(auditParent), realpathSync.native(profile)) === '',
      };
    }) : null;
    if (windowsAuditPaths) console.log('Windows audit path comparison', JSON.stringify(windowsAuditPaths));
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setFocusEmulationEnabled', { enabled:false });
    const windowState = () => app.evaluate(({ BrowserWindow, app }) => ({
      windows: BrowserWindow.getAllWindows().map(window => ({ visible:window.isVisible(), focused:window.isFocused() })),
      electron:process.versions.electron, chromium:process.versions.chrome, loop:app.getVersion()
    }));
    const before = await windowState();
    await app.evaluate(({ app, BrowserWindow }) => {
      globalThis.probeWindowEvents = [];
      app.on('browser-window-focus', () => globalThis.probeWindowEvents.push('focus'));
      function checkShow(window) {
        window.on('show', () => globalThis.probeWindowEvents.push('show'));
      }
      BrowserWindow.getAllWindows().forEach(checkShow);
      app.on('browser-window-created', (_event, window) => checkShow(window));
    });
    await openWorkbenchNote(page, 'clipboard-fixture', { preserveDocumentFocus: true });
    assert.equal(await page.evaluate(() => document.hasFocus()), false, 'the clipboard fixtures start without document focus');
    await page.waitForFunction(() => !!knowledgeCurrentEntry()?.tiptap);
    const execute = (kind, params) => page.evaluate(({ kind, params }) => {
      const editor = knowledgeCurrentEntry();
      const tiptap = editor.tiptap;
      editor.setMode('edit');

      function reset(markdown) {
        editor.loadEdit(markdown);
        tiptap.commands.setTextSelection(1);
      }
      function cellPositions() {
        const positions = [];
        tiptap.state.doc.descendants((node, pos) => {
          if (['tableCell','tableHeader'].includes(node.type.name)) positions.push({ pos, type:node.type.name });
        });
        return positions;
      }
      function snapshot() {
        const dom = tiptap.view.dom;
        return {
          hasFocus: document.hasFocus(),
          json:tiptap.getJSON(),
          markdown:editor.getMarkdown(),
          html:tiptap.getHTML(),
          renderedBlocks:Array.from(dom.children, child => ({ tag:child.tagName, text:child.textContent })),
          headings:Array.from(dom.querySelectorAll('h1,h2,h3,h4,h5,h6'), heading => [heading.tagName, heading.outerHTML]),
          tables:Array.from(dom.querySelectorAll('table'), table => ({
            columns:Array.from(table.querySelectorAll(':scope > colgroup > col'), col => ({
              width:col.style.width, minWidth:col.style.minWidth, offset:Math.round(col.getBoundingClientRect().width)
            })),
            rows:Array.from(table.rows, row => Array.from(row.cells, cell => ({
              tag:cell.tagName, html:cell.innerHTML, colspan:cell.colSpan, rowspan:cell.rowSpan,
              colwidth:cell.getAttribute('colwidth'), scope:cell.getAttribute('scope'), align:cell.style.textAlign
            }))),
          })),
        };
      }
      if (kind === 'paste') {
        reset(params.initial ?? '');
        if (params.caret === 'middle') tiptap.commands.setTextSelection(2);
        if (params.caret === 'body-cell') tiptap.commands.setTextSelection(cellPositions().find(cell=>cell.type==='tableCell').pos+2);
        if (params.caret === 'body-range') {
          const cells = cellPositions().filter(cell => cell.type === 'tableCell');
          tiptap.commands.setCellSelection({ anchorCell:cells[0].pos, headCell:cells.at(-1).pos });
        }
        const transfer = new DataTransfer();
        for (const [type, value] of Object.entries(params.input)) transfer.setData(type, value);
        if (params.imagePreview) transfer.items.add(new File(['preview'], 'preview.png', { type:'image/png' }));
        const event = new ClipboardEvent('paste', { clipboardData:transfer, bubbles:true, cancelable:true });
        tiptap.view.dom.dispatchEvent(event);
        return { defaultPrevented:event.defaultPrevented, trusted:event.isTrusted, ...snapshot() };
      }
      if (kind === 'native-control') {
        reset('');
        const accepted = tiptap.view.pasteHTML(params.html);
        return { accepted, ...snapshot() };
      }
      if (kind === 'source') {
        reset(params.markdown);
        return snapshot();
      }

      if (params.markdown !== undefined) reset(params.markdown);
      const beforeCopy = snapshot();
      const doc = tiptap.state.doc;
      if (params.selection === 'all') tiptap.commands.selectAll();
      else if (params.selection === 'table-node') {
        let pos;
        doc.forEach((node, at) => { if (node.type.name === 'table') pos = at; });
        tiptap.commands.setNodeSelection(pos);
      } else if (params.selection === 'text-range' || params.selection === 'h2-text') {
        const eligible = [];
        doc.forEach((node, at) => {
          if (node.isTextblock && node.textContent) eligible.push({ node, at });
        });
        const first = params.selection === 'h2-text' ? eligible.find(({ node }) => node.type.name==='heading') : eligible[0];
        const last = params.selection === 'h2-text' ? first : eligible.at(-1);
        tiptap.commands.setTextSelection({ from:first.at+1, to:last.at+1+last.node.content.size });
      } else if (params.selection === 'cells') {
        const cells = cellPositions();
        tiptap.commands.setCellSelection({ anchorCell:cells[0].pos, headCell:cells.at(-1).pos });
      } else if (params.selection === 'rectangle') {
        const cells = cellPositions();
        tiptap.commands.setCellSelection({ anchorCell:cells[params.anchor].pos, headCell:cells[params.head].pos });
      } else throw new Error('Unknown selection');
      const sel = tiptap.state.selection;
      const transfer = new DataTransfer();
      const event = new ClipboardEvent('copy', { clipboardData:transfer, bubbles:true, cancelable:true });
      tiptap.view.dom.dispatchEvent(event);
      return {
        beforeCopy, selection:sel.toJSON(), defaultPrevented:event.defaultPrevented, trusted:event.isTrusted,
        types:[...transfer.types], payload:Object.fromEntries([...transfer.types].map(type => [type, transfer.getData(type)])),
      };
    }, { kind, params });
    const artifacts = { candidate:process.env.LOOP_CANDIDATE_SHA, before, windowsAuditPaths, inbound:{}, sourceControls:{}, nativeControls:{}, outbound:{} };
    for (const fixture of inbound) {
      const result = await execute('paste', fixture);
      const sourceRoundtrip = await execute('source', { markdown:result.markdown });
      artifacts.inbound[fixture.id] = { fixture, result, sourceRoundtrip };
    }
    for (const [id, markdown] of Object.entries({ markdown:htmlMarkdown, standaloneHTML:table, colgroupLogical:colgroupOnlyMerged, mixedHTML:mixed, loopSeed })) {
      artifacts.sourceControls[id] = { markdown, result:await execute('source', { markdown }) };
    }
    for (const [id, html] of Object.entries({ minimalMixed, mixed, table, rowHeader, colgroupOnlyMerged, rawColgroupAttrs })) {
      artifacts.nativeControls[id] = { html, result:await execute('native-control', { html }) };
    }
    for (const [id, selection, markdown] of [
      ...['all','text-range','h2-text','table-node','cells'].map(selection => [selection, selection, loopSeed]),
      ['simple-table-node','table-node',minimalTable],
      ['simple-cells','cells',minimalTable]
    ]) {
      const copy = await execute('copy', { markdown, selection });
      assert.ok(copy.defaultPrevented, selection + ' copy does not run native default clipboard action');
      assert.equal(copy.trusted, false);
      assert.deepEqual([...copy.types].sort(), ['text/html','text/plain']);
      const original = copy.payload['text/html'];
      const plain = copy.payload['text/plain'];
      artifacts.outbound[id] = {
        copy,
        loopReparse:await execute('paste', { input:copy.payload }),
        loopReparseHtmlOnly:await execute('paste', { input:htmlOnly(original) }),
        loopReparseWithoutMarker:await execute('paste', { input:{ ...htmlOnly(stripMarker(original)), ...plainOnly(plain) } }),
        loopReparsePlainOnly:await execute('paste', { input:plainOnly(plain) }),
      };
    }
    artifacts.after = await windowState();
    artifacts.windowEvents = await app.evaluate(() => globalThis.probeWindowEvents);
    artifacts.pageErrors = run.errors;
    const output = process.env.LOOP_CLIPBOARD_EVIDENCE;
    const saveEvidence = () => output && fs.writeFile(output, JSON.stringify(artifacts, null, 2) + '\n');
    await saveEvidence();
    for (const sample of [artifacts.before, artifacts.after]) {
      assert.ok(sample.windows.length);
      assert.ok(sample.windows.every(window => !window.visible && !window.focused));
    }
    assert.deepEqual(artifacts.windowEvents, []);
    assert.deepEqual(artifacts.pageErrors, []);
    const kinds = snapshot => snapshot.json.content.map(node => node.type);
    const result = id => artifacts.inbound[id].result;
    const firstTable = id => result(id).tables[0];
    const header = id => firstTable(id).rows.map(row => row.map(cell => [cell.tag, cell.scope]));
    const widths = id => firstTable(id).columns.map(col => col.width);
    const rich = table => {
      assert.deepEqual(table.columns.map(col => col.width), ['144px', '236px']);
      assert.deepEqual(table.rows[0].map(({ tag, scope }) => [tag, scope]), [['TH', 'col'], ['TH', 'col']]);
      assert.equal(table.rows[1][0].align, 'right');
      assert.equal(table.rows[1][0].html, '<p><strong>甲</strong></p><p>乙</p>');
      assert.match(table.rows[1][1].html, /<a [^>]*href="https:\/\/example\.invalid\/"[^>]*>链接<\/a><br>丙/);
    };
    for (const { fixture, result, sourceRoundtrip } of Object.values(artifacts.inbound)) {
      assert.equal(result.defaultPrevented, fixture.id !== 'markdown-string-as-markdown-mime', fixture.id);
      assert.equal(result.trusted, false, fixture.id);
      assert.equal(result.hasFocus, false, fixture.id);
      assert.deepEqual(sourceRoundtrip.json, result.json, fixture.id + ' Markdown round trip');
    }
    assert.deepEqual(result('semantic-heading').headings.map(([tag]) => tag), ['H2']);
    assert.deepEqual(kinds(result('semantic-h2-h3')), ['heading', 'heading', 'paragraph']);
    assert.match(result('semantic-h2-h3').html, /<h3><strong>标题三<\/strong><\/h3>/);
    assert.deepEqual(kinds(result('heading-in-paragraph-middle')), ['paragraph']);
    assert.equal(result('heading-in-paragraph-middle').renderedBlocks[0].text, '左标题二右');
    assert.deepEqual(kinds(result('metadata-heading-and-inline-size')), ['paragraph', 'paragraph']);
    assert.doesNotMatch(result('metadata-heading-and-inline-size').html, /font-size|data-lark/);
    rich(firstTable('standalone-rich-table'));
    assert.deepEqual(header('standalone-row-header'), [[['TD', null], ['TD', null]], [['TH', 'row'], ['TD', null]]]);
    assert.deepEqual(header('thead-td'), Array.from({ length:2 }, () => [['TD', null], ['TD', null]]));
    for (const id of ['standalone-merged', 'merged-colgroup-logical-columns', 'merged-colgroup-width-attributes', 'merged-cell-inline-width', 'mixed-merged']) {
      assert.deepEqual(widths(id), ['144px', '236px'], id);
    }
    const mergedRows = firstTable('standalone-merged').rows;
    assert.equal(mergedRows[1][0].rowspan, 2);
    assert.equal(mergedRows[3][0].colspan, 2);
    assert.equal(mergedRows[2][0].colwidth, '236');
    assert.equal(mergedRows[1][1].align, 'center');
    assert.match(mergedRows[1][0].html, /<p><strong>合并一<\/strong><\/p><p>合并二<\/p>/);
    assert.deepEqual(kinds(result('minimal-mixed')), ['heading', 'table', 'paragraph']);
    for (const id of ['mixed-html-and-plain', 'mixed-html-only']) {
      assert.deepEqual(kinds(result(id)), ['paragraph', 'heading', 'table', 'paragraph']);
      rich(firstTable(id));
    }
    assert.deepEqual(result('mixed-html-and-plain').json, result('mixed-html-only').json);
    assert.deepEqual(kinds(result('mixed-two-tables')), ['heading', 'table', 'paragraph', 'table', 'paragraph']);
    assert.match(result('mixed-two-tables').renderedBlocks[2].text, /中间/);
    for (const table of result('mixed-two-tables').tables) rich(table);
    assert.deepEqual(kinds(result('mixed-merged')), ['heading', 'table', 'paragraph']);
    const placed = firstTable('table-into-existing-cell').rows;
    assert.equal(result('table-into-existing-cell').tables.length, 1);
    assert.match(placed[0][0].html, /目标 1/);
    assert.match(placed[1][0].html, /项目/);
    assert.match(placed[2][0].html, /<strong>甲<\/strong>/);
    assert.match(result('markdown-string-as-plain-mime').html, /## Markdown 标题/);
    assert.equal(result('markdown-string-as-plain-mime').tables.length, 0);
    assert.equal(result('markdown-string-as-markdown-mime').html, '<p></p>');
    for (const id of ['tsv-as-plain-mime', 'csv-as-csv-mime']) {
      assert.deepEqual(header(id), [[['TH', 'col'], ['TH', 'col']], [['TD', null], ['TD', null]]]);
      assert.deepEqual(firstTable(id).rows.map(row => row.map(cell => cell.html)),
        [['<p>项目</p>', '<p>说明</p>'], ['<p>甲</p>', '<p>乙</p>']]);
    }

    for (const id of ['all', 'text-range', 'h2-text', 'table-node', 'cells', 'simple-table-node', 'simple-cells']) {
      const { copy, loopReparse, loopReparseHtmlOnly, loopReparseWithoutMarker } = artifacts.outbound[id];
      assert.equal(copy.beforeCopy.hasFocus, false, id);
      assert.equal(loopReparse.defaultPrevented, true, id);
      assert.deepEqual(loopReparseHtmlOnly.json, loopReparse.json, id);
      assert.deepEqual(loopReparseWithoutMarker.json, loopReparse.json, id + ' with no PM marker');
      if (id === 'h2-text') {
        assert.equal(loopReparse.json.content[0].type, 'heading');
        assert.equal(loopReparse.json.content[0].attrs.level, 2);
        assert.ok(loopReparse.json.content.slice(1).every(node => node.type === 'paragraph' && !node.content));
        assert.match(copy.payload['text/html'], /<strong>强调<\/strong>/);
      } else {
        assert.deepEqual(loopReparse.tables[0].rows, copy.beforeCopy.tables[0].rows, id);
        assert.match(copy.payload['text/html'], /<table[ \>]/);
        assert.match(copy.payload['text/html'], /<strong>/);
        if (!id.startsWith('simple')) {
          assert.match(copy.payload['text/html'], /colgroup.*rowspan.*href=.*colspan/);
          assert.deepEqual(loopReparse.tables[0].columns.map(col => col.width), ['144px', '236px']);
        }
      }
    }
    for (const id of ['all', 'text-range']) {
      assert.deepEqual(kinds(artifacts.outbound[id].loopReparse), ['paragraph', 'heading', 'heading', 'table', 'paragraph']);
    }
    assert.equal(artifacts.outbound['simple-cells'].copy.payload['text/plain'], '列 A\t列 B\n甲\t乙');
    assert.match(artifacts.outbound.cells.copy.payload['text/plain'], /"合并一\n合并二"\t"右一\n补充"/);
    assert.deepEqual(artifacts.outbound.cells.loopReparsePlainOnly.tables[0].rows.map(row => row.length), [2, 2, 2, 2]);

    const partialSeed = '<table><tr><th scope="colgroup" colspan="2" colwidth="110,150">跨列外沿</th><th width="200">头 C</th></tr>' +
      '<tr><td rowspan="2" width="110">跨行外沿</td><td width="150">含&#9;tab "引号"<br>续行</td><td width="200"><strong>保留粗体</strong></td></tr>' +
      '<tr><td>左</td><td>右</td></tr><tr><td>底 A</td><td>底 B</td><td>底 C</td></tr></table>';
    artifacts.extra = {};
    for (const [key, anchor, head, spans] of [['left', 1, 5, [2, 2, 2]], ['bottom', 0, 4, [3, 3]], ['top', 6, 7, [3, 3]]]) {
      const copy = await execute('copy', { markdown:partialSeed, selection:'rectangle', anchor, head });
      const html = await execute('paste', { input:htmlOnly(stripMarker(copy.payload['text/html'])) });
      const plain = await execute('paste', { input:plainOnly(copy.payload['text/plain']) });
      artifacts.extra[key] = { copy, html, plain };
      assert.deepEqual(html.tables[0].rows.map(row => row.reduce((sum, cell) => sum + cell.colspan, 0)),
        spans, key);
    }
    const cropped = artifacts.extra.left.html.tables[0];
    assert.deepEqual(cropped.columns.map(col => col.width), ['150px', '200px']);
    assert.equal(cropped.rows[0][0].scope, 'colgroup');
    assert.equal(cropped.rows[0][0].html.replace(/<br class="ProseMirror-trailingBreak">/, ''), '<p></p>');
    assert.equal(cropped.rows[0][0].colspan, 1);
    assert.doesNotMatch(artifacts.extra.left.copy.payload['text/html'], /跨列外沿|跨行外沿/);
    assert.equal(artifacts.extra.top.html.tables[0].rows[0][0].html.replace(/<br class="ProseMirror-trailingBreak">/, ''), '<p></p>');
    assert.equal(artifacts.extra.top.html.tables[0].rows[0][0].colwidth, '110');
    assert.equal(artifacts.extra.bottom.html.tables[0].rows[1][0].rowspan, 1);

    const firstTSV = await execute('paste', { input:plainOnly('A\tB\n"a\tb ""c""\nnext"\tx') });
    const escaped = await execute('copy', { selection:'cells' });
    const reparsed = await execute('paste', { input:plainOnly(escaped.payload['text/plain']) });
    artifacts.extra.escaped = { firstTSV, escaped, reparsed };
    assert.equal(escaped.payload['text/plain'], 'A\tB\n"a\tb ""c""\nnext"\tx');
    assert.deepEqual(reparsed.json, firstTSV.json);
    await execute('paste', { input:plainOnly('A\tB\n"line ""quoted""\nnext"\tx') });
    const singleColumn = await execute('copy', { selection:'rectangle', anchor:0, head:2 });
    const narrow = await execute('paste', { input:plainOnly(singleColumn.payload['text/plain']) });
    artifacts.extra.singleColumn = { singleColumn, narrow };
    assert.equal(singleColumn.payload['text/plain'], 'A\n"line ""quoted""\nnext"');
    assert.deepEqual(narrow.tables[0].rows.map(row => row.map(cell => cell.html)), [['<p>A</p>'], ['<p>line "quoted"<br>next</p>']]);

    const widthsEdgeCase = '<table><colgroup><col span="2" style="width:120px"><col width="0"></colgroup>' +
      '<tbody><tr><td rowspan="0">跨到本组结尾</td><td colwidth="x">无效宽度</td><td style="width:25%" width="180">像素后备</td></tr>' +
      '<tr><td colspan="2" width="730">不分配跨列总宽</td></tr></tbody>' +
      '<tbody><tr><td>另一组</td><td>列二</td><td>列三</td></tr></tbody></table>';
    const edge = await execute('paste', { input:htmlOnly(widthsEdgeCase) });
    artifacts.extra.widths = edge;
    assert.deepEqual(edge.tables[0].columns.map(col => col.width), ['120px', '120px', '180px']);
    assert.equal(edge.tables[0].rows[0][0].rowspan, 2);
    assert.equal(edge.tables[0].rows[1][0].colwidth, '120,180');
    assert.equal(edge.tables[0].rows[2].length, 3);
    const auto = await execute('paste', { input:htmlOnly('<table><tr><td colspan="2" width="750">总宽</td></tr>' +
      '<tr><td style="width:50%">百分比</td><td colwidth="-8" width="no">无效宽度</td></tr></table>') });
    assert.deepEqual(auto.tables[0].columns.map(col => col.width), ['', '']);
    const widthPrecedence = await execute('paste', { input:htmlOnly('<table><colgroup span="2" width="100"></colgroup>' +
      '<tr><td colwidth="x" data-colwidth="150" width="250">显式宽度</td><td width="250">列组宽度</td></tr></table>') });
    assert.deepEqual(widthPrecedence.tables[0].columns.map(col => col.width), ['150px', '100px']);
    const emptyHTML = await execute('paste', { input:{ ...plainOnly('项目\t说明\n甲\t乙'), ...htmlOnly('<meta charset="utf-8"><span> </span>') } });
    assert.deepEqual(emptyHTML.json, result('tsv-as-plain-mime').json);
    for (const input of [plainOnly('A\tB\nC\tD'), { 'text/csv':'A,B\nC,D' }]) {
      const range = await execute('paste', { input, initial:targetSeed, caret:'body-range' });
      assert.deepEqual(range.tables[0].rows.map(row => row.map(cell => cell.html)),
        [['<p>目标 1</p>', '<p>目标 2</p>'], ['<p>A</p>', '<p>B</p>'], ['<p>C</p>', '<p>D</p>']]);
    }
    const imagePreview = await execute('paste', { input:htmlOnly(minimalMixed), imagePreview:true });
    assert.deepEqual(imagePreview.json, result('minimal-mixed').json);
    const middle = await execute('paste', { input:htmlOnly(minimalMixed), initial:'左右', caret:'middle' });
    assert.deepEqual(kinds(middle), ['paragraph', 'heading', 'table', 'paragraph', 'paragraph']);
    assert.deepEqual(middle.renderedBlocks.filter(block => block.tag === 'P').map(block => block.text), ['左', '尾文', '右']);

    const saved = await execute('paste', { input:htmlOnly(h2 + table + rowHeader + '<p>后文</p>') });
    assert.equal((await page.evaluate(() => saveKnowledgeTask(knowledgeActiveDocument().id))).success, true);
    const persisted = await fs.readFile(file, 'utf8');
    assert.equal(persisted, saved.markdown);
    assert.deepEqual((await execute('source', { markdown:persisted })).json, saved.json);
    const rendered = await page.evaluate(() => {
      const editor = knowledgeCurrentEntry();
      editor.setMode('preview');
      return {
        kinds:[...editor.readHost.querySelectorAll('h2,table')].map(node => node.tagName),
        rowScope:editor.readHost.querySelector('th[scope="row"]')?.textContent,
        href:editor.readHost.querySelector('td a')?.getAttribute('href'),
      };
    });
    assert.deepEqual(rendered, { kinds:['H2','TABLE','TABLE'], rowScope:'行头', href:'https://example.invalid/' });
    artifacts.extra.saved = { saved, persisted, rendered };
    await saveEvidence();
    console.log(JSON.stringify({ evidence:output, inbound:inbound.length, outbound:Object.keys(artifacts.outbound),
      versions:artifacts.after, windowEvents:artifacts.windowEvents, pageErrors:artifacts.pageErrors }, null, 2));
  } finally {
    await run?.close();
    await fs.rm(dir, { recursive:true, force:true });
  }
}

main().catch(error => { console.error(error); process.exitCode=1; });
