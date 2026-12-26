const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');
const { openWorkbenchNote } = require('./workbench-helpers.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const { readTaskData } = require('../app/main/storage.cjs');

const row = (columns, value) => '| ' + Array.from({ length: columns }, (_, i) => value(i)).join(' | ') + ' |';
const large = [
  '# 200 × 20',
  '',
  row(20, i => `列 ${i + 1}`),
  row(20, () => '---'),
  ...Array.from({ length: 200 }, (_, i) => row(20, c => `R${i + 1}C${c + 1}`)),
  '',
  '表格之后的正文',
].join('\n');
const nested = [
  '# 多种表格',
  '',
  '> | 引用 A | 引用 B |',
  '> | - | -- |',
  '> | 甲 | 乙 |',
  '',
  '> [!NOTE] 提示',
  '>',
  '> | 提示 A | 提示 B |',
  '> | - | -- |',
  '> | 丙 | 丁 |',
  '',
  '- 列表',
  '',
  '  | 列表 A | 列表 B |',
  '  | - | -- |',
  '  | 戊 | 己 |',
  '',
  '| 代码 | 相邻列 |',
  '|-|-|',
  '| `x|y` | 单 |',
  '| ``x|y`` | 双 |',
  '| ```x|y``` | 三 |',
  '| `x\\|y` | 已转义 |',
  '| 未闭合 `x | 保留 |',
  '',
  '正文',
].join('\n');

const wideText = '这是用于核对合并前后列宽保持一致的长文字。'.repeat(3);
const mergeLayout = [
  '# 合并与滚动稳定性', '',
  '| 项目 | 内容与自动列宽 | 备注 |', '| - | - | - |',
  '| 合并甲<br><br>原有空行 | ' + wideText + ' | A |',
  '| 合并乙 | ' + wideText + ' | B |',
  ...Array.from({ length: 78 }, (_, i) => `| 项目 ${i} | 说明 | C |`),
  '',
  ...Array.from({ length: 340 }, (_, i) => `表格之后第 ${i} 行，用于核对滚动时页面位置和正文稳定。\n`),
].join('\n');

const columnWidths = table => table.locator('colgroup col').evaluateAll(columns =>
  columns.map(column => Math.round(column.getBoundingClientRect().width)));
const bodyRows = table => table.locator('tr:has(> td)');

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-table-report-'));
  const file = path.join(folder, 'Tables.md');
  let run;
  try {
    await fs.writeFile(file, large);
    const disk = await readKnowledgeDocument(file);
    assert.ok(disk.success);
    run = await launchRepository({
      activeTaskId: 'tables', taskPane: 'notes',
      tasks: [task('tables', { title: '表格核对', notes: large,
        knowledgeNote: { ...disk, title: '表格核对', documentState: 'SAVED', dirty: false } })],
    }, 'table-report', process.env.LOOP_APP_EXECUTABLE);
    const { page, app, errors } = run;
    // Fit a supported desktop viewport. Column comparisons below use the
    // rendered widths before and after each operation on the same display.
    const windowGeometry = await resizeRepositoryWindow(app, page, 1280, 820);
    assert.equal(windowGeometry.nativeSize[0], 1280, JSON.stringify(windowGeometry));
    assert.ok(windowGeometry.viewport[0] >= 1024, JSON.stringify(windowGeometry));
    await openWorkbenchNote(page, 'tables');
    const editorField = page.locator('.kn-tiptap-content');
    const tables = editorField.locator('table');
    const menu = page.locator('.kn-tiptap-cell-menu');
    const command = async (target, name, position) => {
      await target.click({ button: 'right', position });
      await menu.getByRole('menuitem', { name, exact: true }).click();
      await menu.waitFor({ state: 'detached' });
    };
    const caretIn = cell => cell.evaluate(node => {
      const selection = getSelection();
      return selection.isCollapsed && node.contains(selection.anchorNode);
    });
    const source = () => page.evaluate(() => knowledgeCurrentEntry().getEditorText());
    const mode = value => page.evaluate(value => knowledgeCurrentEntry().setMode(value), value);
    const save = async () => {
      const result = await page.evaluate(() => saveKnowledgeTask(knowledgeActiveDocument().id));
      assert.notEqual(result, false);
      assert.equal(await fs.readFile(file, 'utf8'), await source());
    };
    const fixture = markdown => page.evaluate(markdown => {
      const editor = knowledgeCurrentEntry();
      editor.setMode('source');
      const { source } = editor;
      source.dispatch({ changes: { from: 0, to: source.state.doc.length, insert: markdown }, selection: { anchor: 0 } });
      editor.setMode('edit');
      editor.setSelection({ start: 0 });
      editor.root.closest('.knowledge-body').scrollTop = 0;
    }, markdown);
    const scrollToMiddle = async mode => {
      // Resolve the live table and scroll its pane in the same frame. A refresh
      // can replace the 4,000-cell table while Playwright waits for a stable cell.
      await page.waitForFunction(mode => {
        const entry = knowledgeCurrentEntry();
        if (entry?.mode !== mode) return false;
        const body = entry.root.closest('.knowledge-body');
        const surface = mode === 'preview' ? '.kn-reading' : '.kn-tiptap-content';
        const table = entry.root.querySelector(surface + ' table');
        const target = table?.querySelectorAll('tr:has(> td)')[100]?.cells[0];
        if (!body?.isConnected || !target?.offsetHeight || !body.clientHeight) return false;
        const viewport = body.getBoundingClientRect();
        const row = target.getBoundingClientRect();
        const delta = row.top + row.height / 2 - viewport.top - body.clientHeight / 2;
        if (Math.abs(delta) > 2) {
          body.scrollTop += delta;
          return false;
        }
        const header = mode === 'preview' ? table.tHead : table.rows[0];
        return header?.hasAttribute('data-table-pinned') &&
          Math.abs(header.getBoundingClientRect().top - viewport.top) <= 2;
      }, mode);
    };
    await tables.first().waitFor();
    assert.equal(await bodyRows(tables.first()).count(), 200, 'full table before any scrolling');
    assert.equal(await tables.first().locator('th[scope=col]').count(), 20);
    const height = await tables.first().evaluate(table => table.offsetHeight);
    await scrollToMiddle('edit');
    assert.equal(await bodyRows(tables.first()).count(), 200);
    assert.equal(await tables.first().evaluate(table => table.offsetHeight), height);
    await mode('preview');
    const reading = page.locator('.kn-reading table').first();
    assert.equal(await reading.locator('tbody tr').count(), 200);
    assert.equal(await reading.locator('th[scope=col]').count(), 20);
    await scrollToMiddle('preview');
    await mode('edit');
    await fixture(nested);
    await page.waitForFunction(() => document.querySelectorAll('.kn-tiptap-content table').length === 4);
    assert.equal(await page.locator('.milkdown-fallback').count(), 0);
    assert.equal(await editorField.locator('.kn-callout-title').textContent(), '提示');
    const bodyCell = (table, r, c) => bodyRows(tables.nth(table)).nth(r).locator('td').nth(c);
    const expectSource = text => page.waitForFunction(text => knowledgeCurrentEntry().getEditorText().includes(text), text);
    for (const [table, prefix, name] of [[0, '> ', '引用'], [1, '> ', '提示'], [2, '  ', '列表']]) {
      await command(bodyCell(table, 0, 0), '下方插入行');
      await expectSource(prefix + '|  |  |');
      assert.equal(await bodyRows(tables.nth(table)).count(), 2);
      await command(tables.nth(table).locator('th').last(), '右侧插入列');
      await expectSource(prefix + `| ${name} A | ${name} B |  |`);
      assert.equal(await tables.nth(table).locator('th[scope=col]').count(), 3);
    }
    for (const [index, delimiter] of ['`','``','```','`'].entries()) {
      const cell = bodyCell(3, index, 0);
      assert.equal(await cell.locator('code').textContent(), 'x|y');
      await cell.locator('code').click();
      await page.keyboard.press('ControlOrMeta+a');
      assert.equal(await cell.evaluate(node => {
        const selection = getSelection();
        return node.contains(selection.anchorNode) && node.contains(selection.focusNode) && selection.toString() === 'x|y';
      }), true);
      await page.keyboard.insertText('替换' + index);
      await page.keyboard.press('Tab');
      assert.ok(await caretIn(bodyCell(3, index, 1)));
      assert.equal(await cell.textContent(), '替换' + index, delimiter + ' code delimiter');
      assert.equal(await bodyCell(3, index, 1).textContent(), ['单', '双', '三', '已转义'][index]);
    }
    assert.match(await source(), /\| 未闭合 `x \| 保留 \|/);
    await save();
    await mode('preview');
    assert.equal(await page.locator('.kn-reading blockquote table').count(), 2);
    assert.equal(await page.locator('.kn-reading li table').count(), 1);
    await mode('edit');

    const small = '# 合并与粘贴\n\n| A | B |\n| - | - |\n| **alpha** text | beta |\n| gamma | delta |';
    await fixture(small);
    const table = tables.first();
    const cell = (r, c) => bodyCell(0, r, c);
    const drag = async (from, to) => {
      await page.mouse.move(from.x, from.y); await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 15 }); await page.mouse.up();
    };
    await cell(0, 0).click();
    const [first, last] = await cell(0, 0).locator('strong').evaluate(node => {
      const text = node.firstChild;
      return [0, 4].map(offset => {
        const range = new Range(); range.setStart(text, offset); range.collapse(true);
        const box = range.getBoundingClientRect();
        return { x: box.x, y: box.y + box.height / 2 };
      });
    });
    await drag(first, last);
    assert.ok(await cell(0, 0).evaluate(field => {
      const selection = getSelection();
      return selection.toString().length > 0 && field.contains(selection.anchorNode) && field.contains(selection.focusNode);
    }), 'text selection stays inside an active cell');
    const selectedCells = table.locator('td.selectedCell');
    assert.equal(await selectedCells.count(), 0);
    const center = async locator => {
      const box = await locator.boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    // Open a fresh cell for the range gesture. Starting on selected glyphs
    // in the previous cell would invoke the OS text drag instead.
    const rangeStart = cell(1,0);
    await rangeStart.click();
    assert.ok(await caretIn(rangeStart));
    await drag(await center(rangeStart), await center(cell(0,1)));
    assert.equal(await selectedCells.count(), 4, 'drag from the active editor selects four cells');
    assert.ok(await editorField.evaluate(el => el.classList.contains('ProseMirror-hideselection')));
    await page.keyboard.press('Escape');
    assert.equal(await selectedCells.count(), 0);
    await drag(await center(cell(1,1)), await center(cell(0,0)));
    assert.equal(await selectedCells.count(), 4, 'drag also starts from a rendered cell');
    // Give the clipboard event a local DataTransfer so it never overwrites the host clipboard.
    const copied = await table.evaluate(target => {
      const clipboardData = new DataTransfer();
      target.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }));
      return [clipboardData.getData('text/plain'), clipboardData.getData('text/html')];
    });
    assert.equal(copied[0], 'alpha text\tbeta\ngamma\tdelta');
    assert.match(copied[1], /<td[^>]*><p><strong>alpha<\/strong> text<\/p><\/td><td[^>]*><p>beta<\/p><\/td>/);
    await command(cell(1,1), '合并单元格');
    await table.locator('td[rowspan="2"][colspan="2"]').waitFor();
    assert.equal(await table.locator('th[scope=col]').count(), 2);
    assert.match(await source(), /<strong>alpha<\/strong> text<\/p><p>beta<\/p><p>gamma<\/p><p>delta/);

    const paste = async (target, entries) => target.evaluate((node, entries) => {
      const clipboardData = new DataTransfer();
      for (const [type, text] of Object.entries(entries)) clipboardData.setData(type, text);
      node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }, entries);
    for (const [entries, expected] of [
      [{ 'text/plain': 'Name\tValue\r\nLead\ta|b' }, '| Lead | a\\|b |'],
      [{ 'text/plain': 'Name,Value\nLead,"a,b"' }, '| Lead | a,b |'],
      [{ 'text/html': '<table><tr><th>Name</th><th>Value</th></tr><tr><td>Lead</td><td>a<br>b<script>ignored()</script></td></tr></table>' }, '| Lead | a<br>b |'],
    ]) {
      await fixture('');
      await editorField.focus();
      await paste(editorField, entries);
      await expectSource(expected);
      assert.equal(await bodyCell(0, 0, 0).textContent(), 'Lead');
    }
    for (const [entries, expected] of [
      [{ 'text/plain': 'Lead,"a,b"\nNext,last' }, '| Lead | a,b |\n| Next | last |'],
      [{ 'text/html': '<table><tr><td>Lead</td><td>a|b</td></tr><tr><td>Next</td><td>last</td></tr></table>' }, '| Lead | a\\|b |\n| Next | last |'],
    ]) {
      await fixture(small);
      await cell(0,0).waitFor();
      await page.waitForTimeout(550);
      await cell(0,0).click();
      assert.ok(await caretIn(cell(0,0)));
      await paste(cell(0,0), entries);
      await expectSource(expected);
      assert.equal(await cell(1,1).textContent(), 'last');
    }

    await fixture(mergeLayout);
    await table.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    try {
      await page.waitForFunction(() => {
        const table = document.querySelector('.kn-edit-surface:not([hidden]) .kn-tiptap-content table');
        if (table?.rows[0]?.cells[0]?.textContent.trim() !== '项目') return false;
        const widths = Array.from(table.querySelectorAll('colgroup col'), column => Math.round(column.getBoundingClientRect().width));
        return widths.length === 3 && widths[1] > widths[0] + 50;
      });
    } catch (error) {
      console.error('Automatic table column geometry:', await table.evaluate(table => {
        return {
          viewport: [innerWidth, innerHeight], wrapper: table.parentElement.clientWidth, table: table.clientWidth,
          headings: [...table.rows[0].cells].map(cell => [cell.textContent, cell.clientWidth]),
          columns: [...table.querySelectorAll('colgroup col')].map(col => [col.style.width, col.getBoundingClientRect().width]),
        };
      }));
      throw error;
    }
    const originalWidths = await columnWidths(table);
    assert.ok(originalWidths[1] > originalWidths[0] + 50);
    const mergeRectangle = async () => {
      await cell(0,0).click({ position: { x: 9, y: 9 } });
      await cell(1,1).click({ position: { x: 9, y: 9 }, modifiers: ['Shift'] });
      assert.equal(await selectedCells.count(), 4);
      await command(cell(1,1), '合并单元格', { x: 9, y: 9 });
      const merged = table.locator('td[rowspan="2"][colspan="2"]');
      await merged.waitFor();
      await page.keyboard.press('Tab');
      assert.equal(await selectedCells.count(), 0);
      assert.ok(await caretIn(cell(0,1)));
      return merged;
    };
    const merged = await mergeRectangle();
    assert.deepEqual(await columnWidths(table), originalWidths);
    const hardBreaks = 'br:not(.ProseMirror-trailingBreak)';
    assert.equal(await merged.locator(hardBreaks).count(), 2, await merged.innerHTML());
    assert.deepEqual(await merged.locator(':scope > p').allTextContents(), ['合并甲原有空行', wideText, '合并乙', wideText]);
    assert.match(await source(), /合并甲<br\s*\/?><br\s*\/?>原有空行<\/p><p>这/);
    assert.doesNotMatch(await source(), /(?:<br\s*\/?>){2}合并乙|<p><\/p><p>合并乙/);
    await mode('preview');
    assert.deepEqual(await columnWidths(reading), originalWidths);
    await mode('edit');
    await merged.waitFor();
    await page.locator('.knowledge-body').evaluate(body => { body.scrollTop = 0; });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    await page.evaluate(() => {
      const editor = knowledgeCurrentEntry(), body = editor.root.closest('.knowledge-body'), samples = [];
      const rich = editor.tiptap.view.dom, merged = rich.querySelector('td[rowspan="2"][colspan="2"]');
      function sample() {
        samples.push({ top: body.scrollTop, height: body.scrollHeight,
          raw: !editor.sourceHost.hidden || rich.textContent.includes('<table data-loop-table='),
          merged: rich.contains(merged) && merged.getBoundingClientRect().height > 0 });
        window.tableScrollProbe.frame = requestAnimationFrame(sample);
      }
      window.tableScrollProbe = { samples };
      sample();
    });
    const body = await page.locator('.knowledge-body').boundingBox();
    await page.mouse.move(body.x + body.width - 36, body.y + body.height / 2);
    for (const delta of [3400, 2500, 900, 350, 350, -200, 1200, -1000, -1700, -1200, 99999, -99999]) {
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    }
    const frames = await page.evaluate(() => {
      const { samples, frame } = window.tableScrollProbe;
      cancelAnimationFrame(frame);
      delete window.tableScrollProbe;
      return samples;
    });
    assert.ok(Math.max(...frames.map(frame => frame.top)) > 9000, 'wheel reached deeply past the table');
    assert.ok(frames.at(-1).top < 100, 'wheel returned to the table');
    assert.ok(frames.every(frame => !frame.raw), 'scroll never exposes the merged table source');
    assert.ok(frames.every(frame => frame.merged), 'scroll keeps the native merged table mounted');
    const heights = frames.map(frame => frame.height);
    const shortest = Math.min(...heights);
    const tallest = Math.max(...heights);
    assert.ok(tallest - shortest < 80, 'scroll never substitutes source height for the table: ' +
      JSON.stringify({ shortest: frames.find(frame => frame.height === shortest), tallest: frames.find(frame => frame.height === tallest) }));
    assert.deepEqual(await columnWidths(table), originalWidths);

    await command(merged, '拆分单元格', { x: 9, y: 9 });
    await merged.waitFor({ state: 'detached' });
    assert.deepEqual(await bodyRows(table).evaluateAll(rows => rows.slice(0, 2).map(row => row.cells.length)), [3, 3]);
    assert.deepEqual(await columnWidths(table), originalWidths);
    const heading = table.locator('th').nth(1);
    await heading.scrollIntoViewIfNeeded();
    const handle = await heading.evaluate(cell => {
      const wrapper = cell.closest('.tableWrapper');
      const bounds = wrapper.getBoundingClientRect(), right = cell.getBoundingClientRect().right;
      if (right > bounds.right - 8) wrapper.scrollLeft += right - bounds.right + 8;
      const box = cell.getBoundingClientRect();
      return { x: box.right - 2, y: box.top + box.height / 2 };
    });
    await page.mouse.move(handle.x, handle.y);
    await page.locator('.kn-tiptap-content.resize-cursor').waitFor();
    await drag(handle, { x: handle.x + 275 - originalWidths[1], y: handle.y });
    const customWidths = await columnWidths(table);
    assert.deepEqual(customWidths, [originalWidths[0], 275, originalWidths[2]]);
    await mergeRectangle();
    assert.deepEqual(await columnWidths(table), customWidths);
    await save();
    await page.waitForFunction(() => !pendingPayload && !saveInFlight);
    const documentId = await page.evaluate(() => knowledgeActiveDocument().id);
    const data = await readTaskData(run.profile);
    const savedNote = [...data.knowledgeDocuments, ...data.tasks].find(note => note.id === documentId);
    const savedMerge = await source();
    assert.equal(savedNote?.notes, savedMerge);
    const widthsOnDisk = await page.evaluate(text => {
      const fragment = text.slice(text.indexOf('<table data-loop-table="1"'));
      if (!LoopKnowledgeCore.parseSpanTable(fragment)) return null;
      const table = new DOMParser().parseFromString(fragment, 'text/html').querySelector('table');
      return Array.from(table.tHead.rows[0].cells, cell => Number(cell.getAttribute('data-colwidth')));
    }, savedNote.notes);
    assert.deepEqual(widthsOnDisk, customWidths);
    const legacyMerge = savedMerge.replace(/(<td rowspan="2" colspan="2"[^>]*>)<p>(.*?)<\/p>(<\/td>)/s,
      (_whole, open, value, close) => open + value.replace(/<\/p><p>|<br\s*\/?>/g, '<br>&#10;') + close);
    assert.notEqual(legacyMerge, savedMerge);
    await fixture(legacyMerge);
    assert.equal(await merged.locator(hardBreaks).count(), 5);
    await mode('preview');
    assert.equal(await reading.locator('td[rowspan="2"][colspan="2"] br').count(), 5);
    assert.deepEqual(await columnWidths(reading), customWidths);
    assert.equal(await source(), legacyMerge, 'rendering historical merges preserves the saved source');
    assert.deepEqual(errors, []);
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), run.profile);
    console.log('Table report: rendering, source fidelity, commands, clipboard, merge widths/spacing, wheel scrolling and disk passed.');
  } finally {
    await run?.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
