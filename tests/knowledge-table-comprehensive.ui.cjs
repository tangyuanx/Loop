'use strict';

// Run against the real Electron renderer and production file IPC. All notes,
// attachments, screenshots and JSON results live in a fresh temporary directory.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('../tools/guarded-electron.cjs');
const { writeTaskData } = require('../app/main/storage.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const wb = require('./workbench-helpers.cjs');

const root = path.resolve(__dirname, '..');
const TIMEOUT = 10_000;
const WIDTH_TOLERANCE = 4;
const bodySelector = '.knowledge-pane .knowledge-body';
const editorSelector = '.knowledge-body .kn-tiptap-content';
const sourceSelector = '.knowledge-body .kn-tiptap-source .cm-content';
const readerSelector = '.knowledge-body .kn-reading';
const beforeTable = '表格前独立正文。';
const afterTable = '表格后独立正文。';
const shortLines = ['正文审计第一行。', '正文审计最后一行。'];
const values = [['H0', 'H1', 'H2'], ['B0', 'B1', 'B2'], ['C0', 'C1', 'C2']];
const pipe = rows => [rows[0], ['---', '---', '---'], ...rows.slice(1)]
  .map(row => '| ' + row.join(' | ') + ' |').join('\n') + '\n';
const plain = pipe(values);
const withSurroundingText = markdown => beforeTable + '\n\n' + markdown.trimEnd() + '\n\n' + afterTable + '\n';
const imageRef = 'attachments/cell.png';
const imageAlt = '单元格图片';
const richText = { plain: '普通中文', bold: '加粗中文', code: 'code_42', link: '链接', href: 'https://example.invalid/loop-table' };

function htmlTable({ widths = [], spans = false, image = false } = {}) {
  const columnAttrs = (col, span = 1) => widths.length ? ' data-colwidth="' + widths.slice(col, col + span).join(',') + '"' : '';
  const headers = values[0].map((value, col) => '<th' + columnAttrs(col) + '><p>' + value + '</p></th>').join('');
  const body = spans ? [
    '<td colspan="2"' + columnAttrs(0, 2) + '><p>B0</p><p>B1</p></td>' +
    '<td rowspan="2"' + columnAttrs(2) + '><p>B2</p><p>C2</p></td>',
    '<td' + columnAttrs(0) + '><p>C0</p></td><td' + columnAttrs(1) + '><p>C1' +
    (image ? ' <img src="' + imageRef + '" alt="' + imageAlt + '">' : '') + '</p></td>',
  ] : values.slice(1).map(row => row.map((value, col) => '<td' + columnAttrs(col) + '><p>' + value + '</p></td>').join(''));
  return '<table data-loop-table="1" data-align="lll">\n<thead><tr>' + headers + '</tr></thead>\n<tbody>\n' +
    body.map(cells => '<tr>' + cells + '</tr>').join('\n') + '\n</tbody>\n</table>\n';
}

const fixtures = {
  'audit-light': shortLines.join('\n') + '\n',
  'audit-dark': shortLines.join('\n') + '\n',
  'resize-empty': '',
  'resize-content': plain,
  'resize-overflow': htmlTable({ widths: [120, 120, 120] }),
  'select-horizontal': plain,
  'select-vertical': plain,
  'select-square': plain,
  'select-shift': plain,
  'merge-horizontal': plain,
  'merge-vertical': plain,
  'merge-square': plain,
  'cell-align': plain,
  'resize-spans': htmlTable({ widths: [164, 172, 180], spans: true }),
  'row-column-plain': withSurroundingText(plain),
  'row-column-spans': withSurroundingText(htmlTable({ spans: true })),
  'keyboard-navigation': plain,
  'keyboard-format': pipe([values[0], ['', 'B1', 'B2'], values[2]]),
  'image-menu': htmlTable({ widths: [170, 180, 190], spans: true, image: true }),
  'modes-plain': plain,
  'modes-spans': plain,
  'modes-widths': htmlTable({ widths: [250, 270, 390] }),
  'modes-combined': htmlTable({ widths: [250, 270, 390], spans: true }),
};

const results = [];
const rendererErrors = [];
let app, page, run, profile, files, evidence, runtime, startupError;

const notePath = id => path.join(files, id + '.md');
const editor = () => page.locator(editorSelector);
const table = () => editor().locator('.tableWrapper > table');
const cell = (row, index) => table().locator('tr').nth(row).locator(':scope > :is(th, td)').nth(index);
const tableMenu = () => page.locator('.kn-tiptap-cell-menu');
const menuItem = (name, role = 'menuitem') => tableMenu().getByRole(role, { name, exact: true });
const markdown = () => page.evaluate(() => knowledgeCurrentEntry().getMarkdown());

function formatError(error) {
  return { message: error.message, stack: error.stack, actual: error.actual, expected: error.expected };
}

async function writeResults() {
  await fs.writeFile(path.join(evidence, 'results.json'), JSON.stringify({
    run, profile, files, runtime, startupError, results, rendererErrors,
  }, null, 2) + '\n');
}

async function runCase({ id, name, scenarios }) {
  const observations = [];
  for (const [fixture, exercise] of scenarios) {
    const detail = {};
    const errorStart = rendererErrors.length;
    const observation = { fixture, status: 'PASS', detail };
    try {
      if (startupError) throw Error('Electron setup failed before the scenario could run: ' + startupError.message);
      await openNote(fixture);
      await exercise(detail, fixture);
      assert.deepEqual(rendererErrors.slice(errorStart), [], 'Unexpected renderer errors during the scenario');
    } catch (error) {
      observation.status = 'FAIL';
      observation.error = formatError(error);
      observation.rendererErrors = rendererErrors.slice(errorStart);
      if (page && !page.isClosed()) {
        const screenshot = path.join(evidence, id + '-' + fixture + '.png');
        try {
          await page.screenshot({ path: screenshot, timeout: 3000 });
          observation.screenshot = screenshot;
        } catch (captureError) {
          observation.screenshotError = captureError.message;
        }
      }
    }
    observations.push(observation);
  }
  const result = { id, status: observations.some(item => item.status === 'FAIL') ? 'FAIL' : 'PASS', name, observations };
  results.push(result);
  console.log(JSON.stringify(result));
  await writeResults();
}

async function launch() {
  run = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-knowledge-table-comprehensive-'));
  profile = path.join(run, 'user-data');
  files = path.join(run, 'files');
  evidence = path.join(run, 'evidence');
  await fs.mkdir(evidence);
  await fs.mkdir(path.join(files, 'attachments'), { recursive: true });
  // Use a local, valid PNG fixture so image decoding needs no network.
  await fs.writeFile(path.join(files, imageRef), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNwb15OEmIY1TCqYfhqAADMHHEQvZZQygAAAABJRU5ErkJggg==',
    'base64',
  ));
  const stamp = new Date().toISOString();
  const tasks = await Promise.all(Object.entries(fixtures).map(async ([id, notes]) => {
    const filePath = notePath(id);
    await fs.writeFile(filePath, notes);
    const disk = await readKnowledgeDocument(filePath);
    assert.equal(disk.success, true, 'Could not read ' + filePath);
    return { id, title: id, notes, nodes: [], createdAt: stamp, updatedAt: stamp,
      knowledgeNote: { noteId: 'note-' + id, title: id, filePath, documentState: 'SAVED', dirty: false, ...disk } };
  }));
  await writeTaskData(profile, { version: 2, knowledgeSchemaVersion: 1, taskFilter: 'all',
    activeTaskId: tasks[0].id, theme: 'light', tasks });

  const env = { ...process.env, LOOP_USER_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.LOOP_APP_EXECUTABLE;
  const hidden = env.LOOP_UI_TEST_HIDDEN === "1";
  const args = packaged ? [] : [...(process.env.LOOP_NO_SANDBOX ? ['--no-sandbox'] : []), root,
    ...(hidden ? ["--loop-ui-test-hidden"] : [])];
  app = await _electron.launch({ executablePath: packaged || require('electron'), args, cwd: root, env, timeout: 25_000 });
  const mainWindow = window => window.url().endsWith('/app/renderer/index.html');
  page = app.windows().find(mainWindow) || await app.waitForEvent('window', { predicate: mainWindow, timeout: 20_000 });
  page.setDefaultTimeout(TIMEOUT);
  page.on('pageerror', error => rendererErrors.push(formatError(error)));
  page.on('crash', () => rendererErrors.push({ message: 'Electron renderer crashed' }));
  await page.locator('.navigation').waitFor();
  runtime = await app.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/app/renderer/index.html'));
    return { version: app.getVersion(), userData: app.getPath('userData'), appPath: app.getAppPath(),
      versions: process.versions, pid: process.pid, bounds: window.getBounds() };
  });
  assert.equal(await fs.realpath(runtime.userData), await fs.realpath(profile), 'Electron test profile isolation');
  if (!packaged) assert.equal(await fs.realpath(runtime.appPath), await fs.realpath(root), 'Electron loaded the requested workspace');
  if (hidden) assert.equal(await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/app/renderer/index.html'));
    window.setSize(1440, 900);
  });
}

async function openNote(id) {
  await page.keyboard.press('Escape');
  await page.locator(`[data-task-row="${id}"] .task-select`).click();
  await wb.openLegacyTaskNotes(page);
  await page.waitForFunction(id => knowledgeCurrentEntry(id)?.tiptap &&
    document.querySelector('.knowledge-pane')?.dataset.taskId === id, id);
  await wb.minimizeTaskInfo(page);
  await setMode('edit');
  await page.waitForFunction(() => document.fonts.status === 'loaded');
  await paint();
}

async function setMode(value) {
  if (await page.evaluate(() => knowledgeCurrentEntry()?.mode) !== value) await wb.mode(page, value);
  const visible = { edit: editorSelector, source: sourceSelector, preview: readerSelector };
  await page.locator(visible[value]).waitFor({ state: 'visible' });
  for (const [mode, selector] of Object.entries(visible)) {
    if (mode !== value) await page.locator(selector).waitFor({ state: 'hidden' });
  }
}

async function paint() {
  await page.waitForFunction(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
}

async function selectedCells() {
  return table().locator('.selectedCell').evaluateAll(cells =>
    cells.map(el => [el.parentElement.rowIndex, el.cellIndex]));
}

async function assertSelection(expected) {
  assert.deepEqual(await selectedCells(), expected, 'Visible table cell selection');
}

async function tableSelection() {
  return editor().evaluate(root => {
    const { view, state: { selection } } = knowledgeCurrentEntry().tiptap;
    const active = selection.$headCell ? view.nodeDOM(selection.$headCell.pos) : view.domAtPos(selection.head).node;
    const origin = active?.nodeType === Node.ELEMENT_NODE ? active : active?.parentElement;
    const cell = origin?.closest('td, th');
    return {
      cells: selection.$anchorCell != null,
      collapsed: selection.empty,
      row: cell?.parentElement.rowIndex ?? null, column: cell?.cellIndex ?? null,
      editorFocused: document.activeElement === root,
    };
  });
}

async function assertCaret(row, column) {
  assert.deepEqual(await tableSelection(), { cells: false, collapsed: true, row, column, editorFocused: true },
    'The editing caret must remain in the expected cell');
}

async function openCellMenu(target) {
  // Hit cell padding, away from image nodes and the resize boundary on the right.
  await target.click({ button: 'right', position: { x: 8, y: 7 } });
  await tableMenu().waitFor();
  assert.ok(await page.locator('.wb-context-menu').isHidden(), 'Cell right-click opened the generic editor menu');
  assert.ok(await page.getByRole('menu', { name: '图片操作', exact: true }).isHidden(), 'Cell right-click opened the image menu');
}

async function dismissCellMenu() {
  await page.keyboard.press('Escape');
  await tableMenu().waitFor({ state: 'detached' });
}

async function cellCommand(target, name, role) {
  await openCellMenu(target);
  const command = menuItem(name, role);
  assert.ok(await command.isEnabled(), name + ' must be enabled');
  await command.click();
  await tableMenu().waitFor({ state: 'detached' });
  await paint();
}

async function selectRange(start, end, gesture = 'shift') {
  const from = cell(...start);
  const to = cell(...end);
  if (gesture === 'shift') {
    await from.click({ position: { x: 14, y: 15 } });
    await to.click({ position: { x: 14, y: 15 }, modifiers: ['Shift'] });
    return;
  }
  await from.scrollIntoViewIfNeeded();
  await to.scrollIntoViewIfNeeded();
  const [a, b] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  assert.ok(a && b, 'Both drag-selection endpoints must be visible');
  await page.mouse.move(a.x + 14, a.y + a.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(b.x + 14, b.y + b.height / 2, { steps: 12 });
  } finally {
    await page.mouse.up();
  }
}

async function tableSnapshot(locator = table()) {
  return locator.evaluate(element => {
    const rows = [...element.rows];
    const grid = rows.map(() => []);
    const cells = [];
    const problems = [];
    for (const [row, tr] of rows.entries()) {
      let col = 0;
      for (const td of tr.cells) {
        while (grid[row][col] !== undefined) col++;
        const key = row + ',' + col;
        const css = getComputedStyle(td);
        const align = css.textAlign === 'start' && css.direction === 'ltr' ? 'left' : css.textAlign;
        // Compare actual paragraph boundaries across edit, source HTML and
        // preview without depending on browser whitespace in the markup.
        const contents = td.cloneNode(true);
        for (const block of contents.querySelectorAll('p, li, blockquote, pre, br')) block.after(' ');
        const text = contents.textContent.trim().replace(/\s+/g, ' ');
        cells.push({ key, row, col, tag: td.localName, rowspan: td.rowSpan, colspan: td.colSpan, text, align,
          widths: (td.getAttribute('colwidth') || td.getAttribute('data-colwidth') || '').split(',').filter(Boolean).map(Number) });
        for (let y = row; y < row + td.rowSpan; y++) {
          for (let x = col; x < col + td.colSpan; x++) {
            if (!grid[y] || grid[y][x] !== undefined) problems.push({ cell: key, row: y, col: x });
            else grid[y][x] = key;
          }
        }
        col += td.colSpan;
      }
    }
    const columnCount = Math.max(0, ...grid.map(row => row.length));
    const slots = grid.map(row => Array.from({ length: columnCount }, (_, col) => row[col] ?? null));
    // Use the header's rendered cells for pixels. Test tables keep an
    // unmerged header so the measurement is independent of colgroup styles.
    const header = [...(rows[0]?.cells ?? [])];
    return { rows: rows.length, columns: columnCount, slots, cells, problems,
      geometry: { widths: header.map(td => td.getBoundingClientRect().width),
        fixed: [...element.querySelectorAll(':scope > colgroup > col')].map(col => col.style.width),
        tableW: element.getBoundingClientRect().width },
    };
  });
}

function assertGrid(shape, rows, columns) {
  assert.equal(shape.rows, rows, 'Physical row count');
  assert.equal(shape.columns, columns, 'Logical column count');
  assert.deepEqual(shape.problems, [], 'Table must have no overlapping or out-of-bounds spans');
  assert.ok(shape.slots.every(row => row.length === columns && row.every(key => key !== null)), 'Dense rectangular cell coverage');
  assert.equal(shape.cells.filter(item => item.row === 0 && item.tag === 'th').length, columns,
    'All header columns must remain header cells');
}

const cellAt = (shape, row, col) => shape.cells.find(item => item.key === shape.slots[row]?.[col]);
const topology = shape => ({ slots: shape.slots, cells: shape.cells.map(({ widths, ...data }) => data) });
const geometry = shape => ({ w0: shape.widths[0], w1: shape.widths[1], w2: shape.widths[2], tableW: shape.tableW });

async function dragColumn(column, amount, detail) {
  const header = cell(0, column);
  await header.scrollIntoViewIfNeeded();
  const box = await header.boundingBox();
  assert.ok(box, 'The column header must be rendered');
  const y = box.y + box.height / 2;
  const edge = box.x + box.width;
  const before = (await tableSnapshot()).geometry;
  detail.before = geometry(before);
  detail.column = column;
  detail.requestedDelta = amount;
  detail.bounds = box;
  detail.probes = [];
  let startX;
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  for (const distance of [2, 3, 1, 4]) {
    const x = Math.floor(edge - distance);
    if (x < 0 || x >= viewport.width || y < 0 || y >= viewport.height) continue;
    await page.mouse.move(x - 12, y);
    await page.mouse.move(x, y);
    const probe = await header.evaluate((header, { x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const { state, view } = knowledgeCurrentEntry().tiptap;
      const resizing = state.plugins.find(plugin => plugin.key.startsWith('tableColumnResizing'))?.getState(state);
      return { cursor: hit && getComputedStyle(hit).cursor, hit: hit?.outerHTML.slice(0, 180),
        onHeader: hit?.closest('th') === header,
        onHandle: resizing?.activeHandle >= 0 && view.nodeDOM(resizing.activeHandle) === header };
    }, { x, y });
    detail.probes.push({ x, y, ...probe });
    if (probe.onHeader && probe.onHandle && probe.cursor === 'col-resize') {
      startX = x;
      break;
    }
  }
  assert.notEqual(startX, undefined, 'No active column resize handle owned by the requested header');
  const endX = startX + amount;
  assert.ok(endX >= 0 && endX < viewport.width, 'The requested drag must fit in the real viewport: ' +
    JSON.stringify({ startX, endX, viewport, amount }));
  detail.drag = { from: [startX, y], to: [endX, y] };
  await page.mouse.down();
  try {
    await page.mouse.move(endX, y, { steps: 16 });
    detail.preview = (await tableSnapshot()).geometry;
  } finally {
    await page.mouse.up();
  }
  await paint();
  const after = (await tableSnapshot()).geometry;
  detail.after = { newW0: after.widths[0], newW1: after.widths[1], newW2: after.widths[2], newTableW: after.tableW };
  assert.deepEqual(after, detail.preview, 'Mouseup must preserve the preview geometry');
  return { before, after };
}

function independentWidths({ before, after }, column) {
  for (let index = 0; index < 3; index++) {
    if (index !== column) assert.ok(Math.abs(after.widths[index] - before.widths[index]) <= 2,
      'Other column ' + (index + 1) + ' changed by more than 2 CSS px');
  }
}

async function waitForDisk(id, expected, detail) {
  const file = notePath(id);
  const until = Date.now() + TIMEOUT;
  do {
    detail.disk = await fs.readFile(file, 'utf8');
    if (detail.disk === expected) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  } while (Date.now() < until);
  assert.equal(detail.disk, expected, 'Disk bytes differ from the editor Markdown in ' + file);
}

async function saveAndReload(id, detail, closeTab = false) {
  detail.file = notePath(id);
  detail.saved = await markdown();
  assert.notEqual(detail.saved, fixtures[id], 'The test must persist a real edit');
  await wb.more(page);
  await page.locator('.wb-more-menu [data-action="save-knowledge"]').click();
  await waitForDisk(id, detail.saved, detail);
  await page.waitForFunction(id => {
    const task = knowledgeAllDocuments().find(item => item.id === id);
    return task && knowledgeReceiptState(task).state === 'saved';
  }, id);
  if (closeTab) {
    const directory = page.locator('.kn-directory');
    const hadDirectory = await directory.isVisible();
    await wb.removeNoteFromTask(page, id);
    await page.locator(`[data-kn-document="${id}"]`).waitFor({ state: 'detached' });
    await table().waitFor({ state: 'detached' });
    await page.locator(`[data-kn-undo-membership="${id}"]`).click();
    await wb.selectNote(page, id);
    if (!hadDirectory && await directory.isVisible()) {
      await directory.getByRole('button', { name: '收起笔记目录' }).click();
    }
    await setMode('edit');
    await table().waitFor();
  }
  const previous = await table().elementHandle();
  try {
    await wb.more(page);
    await page.locator('.wb-more-menu [data-action="reload-knowledge"]').click();
    await page.waitForFunction(el => !el.isConnected, previous);
    await setMode('edit');
    await table().waitFor();
    detail.reloaded = await markdown();
    assert.equal(detail.reloaded, detail.saved, 'A fresh editor must read the exact Markdown from disk');
    assert.equal(await fs.readFile(detail.file, 'utf8'), detail.saved, 'Reload must retain all saved bytes');
  } finally {
    await previous.dispose();
  }
}

async function auditHorizontalLines(theme, detail) {
  if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) {
    await wb.setTheme(page, theme);
  }
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await editor().getByText(shortLines[0], { exact: false }).click();
  await paint();
  const pane = page.locator('.knowledge-pane');
  const scan = await pane.evaluate((pane, text) => {
    const rect = ({ left, top, right, bottom }) => ({ x: left, y: top, left, top, right, bottom,
      width: right - left, height: bottom - top });
    const ed = pane.querySelector('.kn-tiptap-content');
    const body = pane.querySelector('.knowledge-body');
    const footer = pane.querySelector('.knowledge-footer');
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    const lines = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const [index, line] of text.entries()) {
        const offset = node.data.indexOf(line);
        if (offset < 0) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + line.length);
        lines[index] = Array.from(range.getClientRects(), rect);
      }
    }
    const bodyRect = rect(body.getBoundingClientRect());
    const paneRect = rect(pane.getBoundingClientRect());
    const footerRect = footer?.checkVisibility() ? rect(footer.getBoundingClientRect()) : null;
    const region = rect({ left: Math.max(0, paneRect.left), right: Math.min(innerWidth, paneRect.right),
      top: Math.max(...(lines[1] ?? []).map(box => box.bottom)),
      bottom: Math.min(innerHeight, paneRect.bottom, footerRect?.top ?? bodyRect.bottom) });
    const colors = new Map();
    const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    function painted(color) {
      if (!colors.has(color)) {
        pixel.clearRect(0, 0, 1, 1);
        pixel.fillStyle = 'transparent';
        pixel.fillStyle = color;
        pixel.fillRect(0, 0, 1, 1);
        colors.set(color, pixel.getImageData(0, 0, 1, 1).data[3] > 0);
      }
      return colors.get(color);
    }
    function describe(el, css, pseudo, key) {
      const box = rect(el.getBoundingClientRect());
      const clipping = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      for (let container = pseudo ? el : el.parentElement; container; container = container.parentElement) {
        const style = getComputedStyle(container);
        if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return null;
        if (style.display === 'contents') continue;
        const clip = container.getBoundingClientRect();
        if (style.overflowX !== 'visible') {
          clipping.left = Math.max(clipping.left, clip.left + container.clientLeft);
          clipping.right = Math.min(clipping.right, clip.left + container.clientLeft + container.clientWidth);
        }
        if (style.overflowY !== 'visible') {
          clipping.top = Math.max(clipping.top, clip.top + container.clientTop);
          clipping.bottom = Math.min(clipping.bottom, clip.top + container.clientTop + container.clientHeight);
        }
      }
      if (['none', 'contents'].includes(css.display) || css.visibility !== 'visible' || Number(css.opacity) === 0) return null;
      if (pseudo && ['none', 'normal'].includes(css.content)) return null;
      const bands = [];
      for (const edge of ['Top', 'Bottom']) {
        const width = parseFloat(css['border' + edge + 'Width']);
        const borderStyle = css['border' + edge + 'Style'];
        if (width > 0 && !['none', 'hidden'].includes(borderStyle) && painted(css['border' + edge + 'Color'])) {
          bands.push({ edge: edge.toLowerCase(), width, kind: 'border' + edge });
        }
      }
      const shadows = css.boxShadow.match(/(?:\([^()]*\)|[^(),])+/g) ?? [];
      for (const shadow of shadows) {
        if (!/\binset\b/.test(shadow)) continue;
        const color = shadow.match(/[\w-]+\([^()]*\)/)?.[0] ?? css.color;
        const [x, y, blur = 0, spread = 0] = (shadow.replace(color, '').match(/-?(?:\d*\.)?\d+px/g) ?? []).map(parseFloat);
        if (!painted(color) || !Number.isFinite(y)) continue;
        for (const [edge, distance] of [['top', y], ['bottom', -y]]) {
          const width = distance + spread + blur / 2;
          if (width > 0) bands.push({ edge, width, insetX: Math.max(0, Math.abs(x) - spread), kind: 'inset boxShadow' });
        }
      }
      if (painted(css.backgroundColor) || css.backgroundImage !== 'none') bands.push({ kind: 'thin background' });
      if (!bands.length) return null;
      return { key, pseudo, tag: el.localName, className: el.getAttribute('class') ?? '', rect: box, clipping, bands,
        style: { borderTop: css.borderTop, borderBottom: css.borderBottom, borderTopWidth: css.borderTopWidth,
          borderTopStyle: css.borderTopStyle, borderTopColor: css.borderTopColor, borderBottomWidth: css.borderBottomWidth,
          borderBottomStyle: css.borderBottomStyle, borderBottomColor: css.borderBottomColor, boxShadow: css.boxShadow,
          background: css.background, backgroundColor: css.backgroundColor, backgroundImage: css.backgroundImage,
          content: css.content, display: css.display, position: css.position, opacity: css.opacity } };
    }
    const elements = [];
    function visit(el, key) {
      for (const pseudo of [null, '::before', '::after']) {
        const candidate = describe(el, getComputedStyle(el, pseudo), pseudo, key);
        if (candidate) elements.push(candidate);
      }
      Array.from(el.children).forEach((child, index) => visit(child, key + '/' + index));
    }
    visit(pane, '');
    return { lines, paneRect, bodyRect, footerRect, region, elements, focused: document.activeElement === ed,
      scanned: pane.querySelectorAll('*').length + 1 };
  }, shortLines);
  detail.theme = theme;
  detail.region = scan.region;
  detail.lines = scan.lines;
  detail.scannedElements = scan.scanned;
  assert.equal(scan.focused, true, 'The two-line note must be focused during the audit');
  assert.ok(scan.lines.length === 2 && scan.lines.every(line => line?.length) &&
    scan.lines[1][0].top > scan.lines[0].at(-1).top, 'The fixture must render two distinct lines');
  assert.ok(scan.region.height >= 120, 'A real blank area must exist below the final line');
  const offenders = [];
  const measureErrors = [];
  for (const candidate of scan.elements.filter(candidate => !candidate.pseudo)) {
    collectLines(candidate, candidate.rect, scan.region, offenders);
  }

  const pseudos = scan.elements.filter(candidate => candidate.pseudo);
  detail.pseudoCandidates = pseudos.length;
  if (pseudos.length) {
    // CSSOM exposes pseudo styles but has no pseudo getBoundingClientRect.
    // Read the actual Chromium layout boxes without inserting probe elements.
    const cdp = await page.context().newCDPSession(page);
    try {
      const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.knowledge-pane' });
      const { node } = await cdp.send('DOM.describeNode', { nodeId, depth: -1 });
      const nodes = new Map();
      function index(current, key) {
        nodes.set(key, current);
        (current.children ?? []).filter(child => child.nodeType === 1)
          .forEach((child, i) => index(child, key + '/' + i));
      }
      index(node, '');
      const paneBox = await cdpRect(cdp, node.backendNodeId);
      const dx = scan.paneRect.left - paneBox.left;
      const dy = scan.paneRect.top - paneBox.top;
      for (const candidate of pseudos) {
        try {
          const host = nodes.get(candidate.key);
          const pseudo = host?.pseudoElements?.find(node => '::' + node.pseudoType === candidate.pseudo);
          if (!pseudo) throw Error('Chromium did not expose the generated pseudo-element');
          const box = await cdpRect(cdp, pseudo.backendNodeId);
          collectLines(candidate, { ...box, x: box.x + dx, y: box.y + dy, left: box.left + dx,
            right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy }, scan.region, offenders);
        } catch (error) {
          measureErrors.push({ ...candidate, error: error.message });
        }
      }
    } finally {
      await cdp.detach();
    }
  }
  detail.offenders = offenders;
  detail.pseudoMeasurementErrors = measureErrors;
  assert.deepEqual(offenders, [], 'Visible horizontal lines below the note: ' + JSON.stringify(offenders));
  assert.deepEqual(measureErrors, [], 'Could not audit all styled pseudo-element layout boxes');
}

async function cdpRect(cdp, backendNodeId) {
  const { model: { border } } = await cdp.send('DOM.getBoxModel', { backendNodeId });
  const xs = [border[0], border[2], border[4], border[6]];
  const ys = [border[1], border[3], border[5], border[7]];
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  return { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top };
}

function collectLines({ bands, clipping, rect: hostRect, ...candidate }, box, region, offenders) {
  if (box.width <= 0 || box.height <= 0) return;
  for (const band of bands) {
    let { left, right, top, bottom } = box;
    if (band.edge === 'top') bottom = Math.min(bottom, top + band.width);
    if (band.edge === 'bottom') top = Math.max(top, bottom - band.width);
    if (band.kind === 'thin background' && (box.height < 1 || box.height > 3 || box.width < 120)) continue;
    left = Math.max(region.left, clipping.left, left + (band.insetX ?? 0));
    right = Math.min(region.right, clipping.right, right - (band.insetX ?? 0));
    top = Math.max(region.top, clipping.top, top);
    bottom = Math.min(region.bottom, clipping.bottom, bottom);
    if (right - left < (band.kind === 'thin background' ? 120 : 1) || bottom - top < 0.25) continue;
    offenders.push({ ...candidate, rect: box, hostRect, kind: band.kind,
      lineRect: { x: left, y: top, width: right - left, height: bottom - top } });
  }
}

async function testEmptyResize(detail) {
  await editor().click();
  assert.equal(await table().count(), 0, 'The note must initially be table-free');
  assert.equal((await editor().textContent()).trim(), '', 'The note must initially be blank');
  const inserted = await page.evaluate(() => knowledgeCurrentEntry().table('insert', { rows: 3, cols: 3 }));
  assert.equal(inserted, true, 'The production editor insert-table command must succeed');
  await table().waitFor();
  const initial = await tableSnapshot();
  assertGrid(initial, 3, 3);
  assert.ok(initial.cells.every(item => item.text === '' && item.widths.length === 0), 'The default table must have nine unedited empty cells');
  await dragColumn(2, -80, detail);
  const { before, after } = detail;
  const failures = [];
  if (after.newW2 > before.w2 - 30) failures.push('The third column must shrink by at least 30 CSS px');
  if (Math.abs(after.newW0 - before.w0) > 2 || Math.abs(after.newW1 - before.w1) > 2) {
    failures.push('The first and second columns must each stay within 2 CSS px of their original widths');
  }
  if (after.newTableW > before.tableW - 30) failures.push('The table must shrink by at least 30 CSS px');
  assert.deepEqual(failures, [], JSON.stringify({ before, after, failures }));
  const resized = await tableSnapshot();
  assert.deepEqual(topology(resized), topology(initial), 'Resizing an empty table must preserve its cells');
  await page.keyboard.press('ControlOrMeta+z');
  await paint();
  assert.deepEqual(await tableSnapshot(), initial, 'One undo must restore automatic widths and leave the inserted table intact');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await paint();
  assert.deepEqual(await tableSnapshot(), resized, 'One redo must restore the entire resize');
}

async function testIndependentResize(detail) {
  const initial = await tableSnapshot();
  assertGrid(initial, 3, 3);
  assert.deepEqual(initial.cells.map(item => item.text), values.flat());
  detail.drags = [];
  const failures = [];
  for (const [column, delta] of [[0, 60], [1, -50], [2, 70], [0, -300]]) {
    const record = {};
    detail.drags.push(record);
    try {
      const result = await dragColumn(column, delta, record);
      const { before, after } = result;
      independentWidths(result, column);
      const changed = after.widths[column] - before.widths[column];
      assert.ok(Math.abs(after.tableW - before.tableW - changed) <= 2, 'The table width must track the target column');
      if (delta === -300) {
        assert.equal(after.fixed[column], '56px', 'Extreme narrowing must commit the 56px minimum');
        assert.ok(after.widths[column] >= 52 && after.widths[column] <= 60, 'Extreme narrowing must stop at the minimum column width');
        assert.ok(changed < -30, 'The min-width drag must actually narrow the column');
      } else {
        assert.ok(Math.abs(changed - delta) <= WIDTH_TOLERANCE, 'Target column drag must track the requested distance within 4 CSS px');
      }
    } catch (error) {
      record.error = formatError(error);
      failures.push({ column, delta, ...record.error });
    }
  }
  detail.final = await tableSnapshot();
  assert.deepEqual(topology(detail.final), topology(initial), 'Column drags must preserve all cell contents');
  assert.deepEqual(failures, [], 'Each of the four independent column drags must pass');
}

async function overflowLayout() {
  return page.locator(bodySelector).evaluate(body => {
    const wrap = body.querySelector('.tableWrapper');
    const tab = wrap.querySelector('table');
    const rect = el => {
      const { left, right, width } = el.getBoundingClientRect();
      return { left, right, width };
    };
    return {
      wrapper: { ...rect(wrap), client: wrap.clientWidth, scroll: wrap.scrollWidth,
        scrollLeft: wrap.scrollLeft, overflow: getComputedStyle(wrap).overflowX },
      table: rect(tab),
      body: { ...rect(body), client: body.clientWidth, scroll: body.scrollWidth, scrollLeft: body.scrollLeft },
      document: { client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, x: scrollX },
    };
  });
}

async function testOverflow(detail) {
  detail.before = await overflowLayout();
  assert.ok(detail.before.table.width < detail.before.wrapper.client, 'The test must start with a table that fits');
  detail.drags = [{}, {}, {}];
  for (const [index, column] of [2, 1, 0].entries()) {
    const header = cell(0, column);
    await header.scrollIntoViewIfNeeded();
    const box = await header.boundingBox();
    assert.ok(box, 'The column header must be rendered');
    const viewport = await page.evaluate(() => innerWidth);
    const delta = Math.min(340, Math.floor(viewport - box.x - box.width - 8));
    assert.ok(delta >= 40, 'Each column needs enough viewport space for a meaningful resize');
    const { before, after } = await dragColumn(column, delta, detail.drags[index]);
    assert.ok(after.widths[column] >= before.widths[column] + delta - WIDTH_TOLERANCE,
      'Each target column must widen by the distance dragged');
  }
  detail.expanded = await overflowLayout();
  const { wrapper, body, document, table: tab } = detail.expanded;
  assert.ok(tab.width > body.client, 'The table itself must become wider than the knowledge body');
  assert.ok(wrapper.scroll > wrapper.client && ['auto', 'scroll'].includes(wrapper.overflow), 'Only the table wrapper must offer a horizontal scrollbar');
  assert.ok(wrapper.left >= body.left - 1 && wrapper.right <= body.right + 1, 'Wrapper must remain inside the body');
  assert.ok(body.scroll <= body.client && document.scroll <= document.client, 'No horizontal body or document overflow');
  for (const edge of ['left', 'right', 'width']) {
    assert.ok(Math.abs(body[edge] - detail.before.body[edge]) <= 1, 'Resizing must not shift the body ' + edge);
  }
  await cell(0, 0).hover();
  // Move away from the resize boundary before sending native wheel input.
  await page.mouse.wheel(400, 0);
  await page.waitForFunction(selector => document.querySelector(selector).scrollLeft > 20, editorSelector + ' .tableWrapper');
  detail.scrolled = await overflowLayout();
  assert.ok(detail.scrolled.wrapper.scrollLeft > 20, 'Real wheel input must scroll the table');
  assert.equal(detail.scrolled.body.scrollLeft, detail.before.body.scrollLeft);
  assert.equal(detail.scrolled.document.x, detail.before.document.x);
  assert.equal(detail.scrolled.body.left, detail.expanded.body.left, 'The note body must not shift while scrolling the table');
  assert.ok(detail.scrolled.table.left < tab.left - 20, 'The visible table content must move horizontally');
}

async function testSelection(detail, { start, end, expected, gesture }) {
  await selectRange(start, end, gesture);
  detail.initial = await selectedCells();
  await assertSelection(expected);
  await openCellMenu(cell(...end));
  detail.inside = { selected: await selectedCells(), mergeEnabled: await menuItem('合并单元格').isEnabled() };
  assert.deepEqual(detail.inside, { selected: expected, mergeEnabled: true }, 'Right-click inside must preserve the complete selected range');
  await dismissCellMenu();
  await openCellMenu(cell(2, 2));
  detail.outside = { selected: await selectedCells(), caret: await tableSelection(), mergeEnabled: await menuItem('合并单元格').isEnabled() };
  assert.equal(detail.outside.mergeEnabled, false, 'Right-click outside must disable merge');
  assert.deepEqual([detail.outside.caret.row, detail.outside.caret.column], [2, 2], 'The selection must move to the right-clicked cell');
  assert.deepEqual(detail.outside.selected, detail.outside.caret.cells ? [[2, 2]] : [], 'The previous cell range must be cleared');
  if (!detail.outside.caret.cells) assert.ok(detail.outside.caret.collapsed, 'The new single-cell caret must be collapsed');
  await dismissCellMenu();
}

async function testMerge(detail, { rowspan, colspan, useHistory = false }) {
  const expected = values.slice(1, 1 + rowspan).flatMap(row => row.slice(0, colspan));
  const selected = Array.from({ length: rowspan }, (_, row) =>
    Array.from({ length: colspan }, (_, col) => [row + 1, col])).flat();
  const unaffected = item => !(item.row >= 1 && item.row < 1 + rowspan && item.col < colspan);
  detail.before = await tableSnapshot();
  assertGrid(detail.before, 3, 3);
  await selectRange([1, 0], [rowspan, colspan - 1]);
  await assertSelection(selected);
  await cellCommand(cell(1, 0), '合并单元格');
  detail.merged = await tableSnapshot();
  assertGrid(detail.merged, 3, 3);
  // Vertical merges freeze auto-sized columns at their measured widths to
  // keep the table from reflowing when the physical cells change.
  const widths = detail.before.geometry.widths.map(Math.round);
  const surroundings = detail.before.cells.filter(unaffected).map(item =>
    rowspan > 1 ? { ...item, widths: widths.slice(item.col, item.col + item.colspan) } : item);
  assert.deepEqual(detail.merged.cells.filter(unaffected), surroundings, 'Merge must preserve surrounding cells and their effective widths');
  assert.equal(detail.merged.cells.length, 10 - expected.length, 'Merge must reduce the number of physical cells by the covered area');
  for (const [row, col] of selected) assert.equal(detail.merged.slots[row][col], '1,0');
  const merged = cellAt(detail.merged, 1, 0);
  assert.deepEqual([merged.rowspan, merged.colspan], [rowspan, colspan], 'Merged DOM attributes');
  detail.mergedParagraphs = await cell(1, 0).locator('p').allTextContents();
  assert.deepEqual(detail.mergedParagraphs, expected, 'Each original cell paragraph must survive the merge in reading order');

  if (useHistory) {
    await page.keyboard.press('ControlOrMeta+z');
    await paint();
    detail.undone = await tableSnapshot();
    assert.deepEqual(detail.undone, detail.before, 'Undo must restore each original physical cell, text, span and width');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await paint();
    detail.redone = await tableSnapshot();
    assert.deepEqual(detail.redone, detail.merged, 'Redo must restore the complete merged structure');
    assert.deepEqual(await cell(1, 0).locator('p').allTextContents(), expected);
  }
  await cellCommand(cell(1, 0), '拆分单元格');
  detail.split = await tableSnapshot();
  assertGrid(detail.split, 3, 3);
  assert.equal(detail.split.cells.length, 9);
  assert.ok(detail.split.cells.every(item => item.rowspan === 1 && item.colspan === 1), 'Split must remove each span');
  assert.deepEqual(detail.split.cells.filter(unaffected), surroundings);
  assert.deepEqual(await cell(1, 0).locator('p').allTextContents(), expected, 'Split must preserve the merged text in its anchor cell');
  for (const [row, col] of selected.slice(1)) assert.equal(cellAt(detail.split, row, col).text, '', 'Split must reopen each covered cell without duplicating content');
}

async function testAlignment(detail, id) {
  detail.before = await tableSnapshot();
  assertGrid(detail.before, 3, 3);
  assert.ok(detail.before.cells.every(item => item.align === 'left'), 'Table headers and body cells must default to left alignment');
  await selectRange([1, 0], [1, 1]);
  await assertSelection([[1, 0], [1, 1]]);
  await cellCommand(cell(1, 0), '合并单元格');
  await cellCommand(cell(1, 0), '居中', 'menuitemradio');
  detail.center = await tableSnapshot();
  assertGrid(detail.center, 3, 3);
  assert.equal(cellAt(detail.center, 1, 0).colspan, 2);
  assert.deepEqual(detail.center.cells.map(item => [item.key, item.align]),
    detail.center.cells.map(item => [item.key, item.key === '1,0' ? 'center' : 'left']),
    'Center alignment must apply to the merged cell only');
  await cellCommand(cell(1, 0), '右对齐', 'menuitemradio');
  detail.mergedRight = await tableSnapshot();
  assert.deepEqual(detail.mergedRight.cells, detail.center.cells.map(item =>
    item.key === '1,0' ? { ...item, align: 'right' } : item), 'Right alignment must apply to the merged cell only');
  // Persist both alignment values in the same table to catch column bleed on reload.
  await cellCommand(cell(1, 0), '居中', 'menuitemradio');
  await selectRange([2, 0], [2, 1], 'drag');
  await assertSelection([[2, 0], [2, 1]]);
  await cellCommand(cell(2, 0), '右对齐', 'menuitemradio');
  detail.batch = await tableSnapshot();
  assert.deepEqual(detail.batch.cells, detail.center.cells.map(item =>
    ['2,0', '2,1'].includes(item.key) ? { ...item, align: 'right' } : item), 'Batch alignment must affect both selected cells and no others');
  await saveAndReload(id, detail, true);
  detail.reopened = await tableSnapshot();
  assert.deepEqual(detail.reopened, detail.batch, 'Every cell must keep its alignment after closing and reloading the disk file');
}

function assertFixtureSpans(shape, rowspan = 2, colspan = 2) {
  const horizontal = cellAt(shape, 1, 0);
  const vertical = shape.cells.find(item => item.key === '1,' + colspan);
  assert.deepEqual([horizontal?.rowspan, horizontal?.colspan], [1, colspan]);
  assert.deepEqual([vertical?.rowspan, vertical?.colspan], [rowspan, 1]);
  assert.equal(shape.cells.filter(item => item.rowspan > 1 || item.colspan > 1).length, 2);
}

async function testResizeSpans(detail, id) {
  detail.initial = await tableSnapshot();
  assertGrid(detail.initial, 3, 3);
  assertFixtureSpans(detail.initial);
  detail.resize = {};
  const drag = await dragColumn(1, 60, detail.resize);
  assert.ok(Math.abs(drag.after.widths[1] - drag.before.widths[1] - 60) <= WIDTH_TOLERANCE, 'Resize the second logical column covered by a merged cell');
  independentWidths(drag, 1);
  detail.edited = await tableSnapshot();
  assertGrid(detail.edited, 3, 3);
  assert.deepEqual(topology(detail.edited), topology(detail.initial), 'Resizing must preserve spans and text');
  const intendedWidth = detail.edited.cells.find(item => item.key === '0,1').widths[0];
  assert.ok(intendedWidth > detail.initial.cells.find(item => item.key === '0,1').widths[0] + 50);
  for (let row = 0; row < 3; row++) {
    const item = cellAt(detail.edited, row, 1);
    assert.equal(item.widths[1 - item.col], intendedWidth, 'The resized width must map to logical column 2 through its colspan');
  }
  await saveAndReload(id, detail);
  assert.match(detail.disk, /<table data-loop-table="1"/);
  assert.match(detail.disk, /colspan="2"/);
  assert.match(detail.disk, /rowspan="2"/);
  assert.match(detail.disk, /data-colwidth="/);
  detail.reopened = await tableSnapshot();
  assert.deepEqual(detail.reopened, detail.edited, 'Both spans, every cell width and the rendered dimensions must survive disk reload');
}

async function verifyMatrix(detail, label, expected) {
  const shape = await tableSnapshot();
  detail[label] = shape;
  assertGrid(shape, expected.length, expected[0].length);
  assert.deepEqual(shape.slots.map((row, y) => row.map((_, x) => cellAt(shape, y, x).text)), expected,
    label + ' must keep content in the exact logical coordinates');
  return shape;
}

async function deleteTable(detail) {
  await cellCommand(cell(1, 0), '删除表格');
  await table().waitFor({ state: 'detached' });
  assert.equal(await editor().locator('table, .tableWrapper, .column-resize-handle, .selectedCell').count(), 0);
  detail.remainingText = (await editor().locator(':scope > p').allTextContents()).filter(Boolean);
  assert.deepEqual(detail.remainingText, [beforeTable, afterTable], 'Delete table must preserve the surrounding paragraphs in order');
  detail.remainingMarkdown = await markdown();
  assert.equal(detail.remainingMarkdown.trim(), beforeTable + '\n\n' + afterTable, 'Deleting the table must leave only the two surrounding paragraphs on disk serialization');
}

async function testRowsAndColumns(detail) {
  const blank = ['', '', ''];
  await verifyMatrix(detail, 'initial', values);
  await cellCommand(cell(1, 1), '上方插入行');
  await verifyMatrix(detail, 'rowAbove', [values[0], blank, values[1], values[2]]);
  await cellCommand(cell(3, 1), '下方插入行');
  await verifyMatrix(detail, 'rowBelow', [values[0], blank, values[1], values[2], blank]);
  await cellCommand(cell(2, 1), '删除当前行');
  const rows = [values[0], blank, values[2], blank];
  await verifyMatrix(detail, 'rowDeleted', rows);
  await cellCommand(cell(0, 0), '左侧插入列');
  await verifyMatrix(detail, 'columnLeft', rows.map(row => ['', ...row]));
  await cellCommand(cell(0, 3), '右侧插入列');
  await verifyMatrix(detail, 'columnRight', rows.map(row => ['', ...row, '']));
  await cellCommand(cell(0, 2), '删除当前列');
  await verifyMatrix(detail, 'columnDeleted', rows.map(([first, , last]) => ['', first, last, '']));
  await deleteTable(detail);
}

async function testRowsAndColumnsWithSpans(detail) {
  const base = [values[0], ['B0 B1', 'B0 B1', 'B2 C2'], ['C0', 'C1', 'B2 C2']];
  const initial = await verifyMatrix(detail, 'initial', base);
  assertFixtureSpans(initial);
  await cellCommand(cell(1, 0), '下方插入行');
  const rowAdded = await verifyMatrix(detail, 'rowAddedInsideSpan', [base[0], base[1], ['', '', 'B2 C2'], base[2]]);
  assertFixtureSpans(rowAdded, 3);
  assert.deepEqual(rowAdded.slots.map(row => row[2]), ['0,2', '1,2', '1,2', '1,2']);
  await cellCommand(cell(2, 0), '删除当前行');
  assert.deepEqual(topology(await verifyMatrix(detail, 'rowRemovedInsideSpan', base)), topology(initial));

  await cellCommand(cell(0, 0), '右侧插入列');
  const columnAdded = await verifyMatrix(detail, 'columnAddedInsideSpan', [
    ['H0', '', 'H1', 'H2'], ['B0 B1', 'B0 B1', 'B0 B1', 'B2 C2'], ['C0', '', 'C1', 'B2 C2'],
  ]);
  assertFixtureSpans(columnAdded, 2, 3);
  assert.deepEqual(columnAdded.slots[1], ['1,0', '1,0', '1,0', '1,3']);
  await cellCommand(cell(0, 1), '删除当前列');
  assert.deepEqual(topology(await verifyMatrix(detail, 'columnRemovedInsideSpan', base)), topology(initial));
  await deleteTable(detail);
}

async function cellBreak() {
  return cell(3, 0).locator('p').evaluate(p => [...p.childNodes]
    .filter(node => !node.classList?.contains('ProseMirror-trailingBreak'))
    .map(node => node.nodeName === 'BR' ? '<br>' : node.textContent));
}

async function testKeyboardNavigation(detail, id) {
  const start = await tableSnapshot();
  assertGrid(start, 3, 3);
  detail.navigation = [];
  async function check(label, row, col) {
    detail.navigation.push({ label, ...await tableSelection() });
    await assertCaret(row, col);
    if (label.includes('Tab')) assert.ok(await page.evaluate(() => {
      const { $head } = knowledgeCurrentEntry().tiptap.state.selection;
      return $head.parentOffset === $head.parent.content.size;
    }), 'Tab navigation must place the caret at the end of the destination cell');
  }
  await cell(1, 0).click();
  await check('initial', 1, 0);
  await page.keyboard.press('Tab');
  await check('Tab', 1, 1);
  await page.keyboard.press('Shift+Tab');
  await check('Shift+Tab', 1, 0);
  await cell(1, 2).click();
  await page.keyboard.press('Tab');
  await check('Tab across a row boundary', 2, 0);
  await page.keyboard.press('Shift+Tab');
  await check('Shift+Tab across a row boundary', 1, 2);
  detail.beforeLastTab = await tableSnapshot();
  assert.deepEqual(detail.beforeLastTab, start, 'Navigation must not alter the table before the last cell');
  await cell(2, 2).click();
  await page.keyboard.press('Tab');
  await check('Tab from final cell', 3, 0);
  const afterLastTab = await verifyMatrix(detail, 'newRow', [...values, ['', '', '']]);
  assert.deepEqual(afterLastTab.cells.filter(item => item.row < 3), start.cells);
  await page.keyboard.insertText('换行前');
  await page.keyboard.press('ControlOrMeta+Enter');
  await check('Cmd/Ctrl+Enter', 3, 0);
  await page.keyboard.insertText('换行后');
  detail.break = await cellBreak();
  assert.deepEqual(detail.break, ['换行前', '<br>', '换行后'], 'The shortcut must insert a real line break inside the current cell');
  await check('type after line break', 3, 0);
  assertGrid(await tableSnapshot(), 4, 3);
  await saveAndReload(id, detail);
  detail.reloadedBreak = await cellBreak();
  assert.deepEqual(detail.reloadedBreak, detail.break, 'The intra-cell line break must survive disk reload');
}

async function richCellSnapshot() {
  return cell(1, 0).locator('p').evaluate(p => ({
    text: p.textContent,
    strong: [...p.querySelectorAll('strong')].map(el => el.textContent),
    code: [...p.querySelectorAll('code')].map(el => el.textContent),
    links: [...p.querySelectorAll('a')].map(el => ({ text: el.textContent, href: el.getAttribute('href') })),
  }));
}

async function testRichCell(detail, id) {
  await cell(1, 0).click();
  await assertCaret(1, 0);
  assert.equal((await cell(1, 0).textContent()).trim(), '');
  await page.keyboard.insertText(richText.plain + ' ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.insertText(richText.bold);
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.insertText(' ');
  await page.keyboard.press('ControlOrMeta+e');
  await page.keyboard.insertText(richText.code);
  await page.keyboard.press('ControlOrMeta+e');
  await page.keyboard.insertText(' ' + richText.link);
  const endHandle = await page.waitForFunction(label => {
    const { empty, head, $head } = knowledgeCurrentEntry().tiptap.state.selection;
    return empty && $head.parentOffset === $head.parent.content.size && $head.parent.textContent.endsWith(label) && head;
  }, richText.link);
  const end = await endHandle.jsonValue();
  await endHandle.dispose();
  let offset = 0;
  for (const character of [...richText.link].reverse()) {
    offset += character.length;
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForFunction(({ end, offset }) => {
      const { anchor, head } = knowledgeCurrentEntry().tiptap.state.selection;
      return anchor === end && head === end - offset;
    }, { end, offset });
  }
  assert.equal(await page.evaluate(() => knowledgeCurrentEntry().selectedText()), richText.link, 'The link label must be selected via keyboard');
  await wb.more(page);
  await page.locator('.wb-more-menu [data-wb-action="format"]').click();
  const formatMenu = page.locator('.wb-context-menu');
  // The format menu uses the production selection snapshot from the editor.
  await formatMenu.getByRole('menuitem', { name: '添加链接…', exact: true }).click();
  await page.locator('#wb-link').fill(richText.href);
  await page.locator('#wb-link-insert').click();
  await page.locator('#wb-link').waitFor({ state: 'detached' });
  const expected = { text: [richText.plain, richText.bold, richText.code, richText.link].join(' '),
    strong: [richText.bold], code: [richText.code], links: [{ text: richText.link, href: richText.href }] };
  detail.edited = await richCellSnapshot();
  assert.deepEqual(detail.edited, expected, 'Chinese text and each rich-text mark must be attached to its exact run');
  const editedTable = await tableSnapshot();
  await saveAndReload(id, detail);
  detail.reopened = await richCellSnapshot();
  assert.deepEqual(detail.reopened, expected, 'Each mark and link target must survive file reload');
  assert.deepEqual(await tableSnapshot(), editedTable, 'Rich editing and reload must preserve the surrounding grid');
}

async function cellImageSnapshot() {
  const image = cell(2, 1).getByAltText(imageAlt, { exact: true });
  await image.waitFor({ state: 'visible' });
  await page.waitForFunction(({ selector, alt }) => {
    const img = [...document.querySelectorAll(selector)].find(el => el.alt === alt);
    return img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0;
  }, { selector: editorSelector + ' img', alt: imageAlt });
  return image.evaluate(img => ({
    alt: img.alt, reference: img.dataset.loopSrc, loaded: img.complete && img.naturalWidth > 0,
    width: img.naturalWidth, height: img.naturalHeight,
    p: img.parentElement.localName, surroundingText: img.parentElement.textContent.trim(),
  }));
}

async function testImageMenu(detail, id) {
  detail.before = await cellImageSnapshot();
  assert.equal(detail.before.reference, imageRef);
  assert.equal(detail.before.surroundingText, 'C1');
  const image = cell(2, 1).getByAltText(imageAlt, { exact: true });
  await image.click({ button: 'right' });
  const imageMenu = page.getByRole('menu', { name: '图片操作', exact: true });
  await imageMenu.waitFor();
  assert.ok(await imageMenu.getByRole('menuitem', { name: '复制图片', exact: true }).isEnabled());
  assert.ok(await tableMenu().isHidden(), 'Image context must take precedence over its parent table cell');
  assert.ok(await page.locator('.wb-context-menu').isHidden());
  await page.keyboard.press('Escape');
  await imageMenu.waitFor({ state: 'hidden' });
  await openCellMenu(cell(2, 1));
  assert.ok(await menuItem('删除表格').isEnabled(), 'Right-click on padding in the same cell must open cell operations');
  await dismissCellMenu();
  await cell(2, 1).getByText('C1', { exact: true }).click({ button: 'right', position: { x: 5, y: 8 } });
  await tableMenu().waitFor();
  assert.ok(await imageMenu.isHidden(), 'Right-click on text in the same cell must not route to the image menu');
  await dismissCellMenu();

  // Make a real edit before saving the image-bearing, merged and resized table.
  detail.resize = {};
  const change = await dragColumn(1, 48, detail.resize);
  assert.ok(change.after.widths[1] >= change.before.widths[1] + 44);
  detail.table = await tableSnapshot();
  assertGrid(detail.table, 3, 3);
  assertFixtureSpans(detail.table);
  await saveAndReload(id, detail);
  assert.ok(detail.disk.includes('src="' + imageRef + '"'), 'The note must store the original relative image reference');
  assert.match(detail.disk, /data-colwidth="/);
  detail.reopened = await cellImageSnapshot();
  assert.deepEqual(detail.reopened, detail.before, 'Image reference, decoding and surrounding text must all survive reload');
  assert.deepEqual(await tableSnapshot(), detail.table, 'The image-bearing table must retain width and merged structure together');
}

async function testModeRoundTrip(detail, id) {
  const custom = id === 'modes-widths' || id === 'modes-combined';
  const spans = id === 'modes-spans' || id === 'modes-combined';
  if (id === 'modes-spans') {
    await selectRange([1, 0], [1, 1]);
    await assertSelection([[1, 0], [1, 1]]);
    await cellCommand(cell(1, 0), '合并单元格');
  }
  await cell(2, 0).click({ position: { x: 12, y: 16 } });
  await assertCaret(2, 0);
  await page.keyboard.insertText('往返');
  detail.edited = await tableSnapshot();
  assertGrid(detail.edited, 3, 3);
  assert.match(cellAt(detail.edited, 2, 0).text, /往返/);
  assert.equal(detail.edited.cells.some(item => item.rowspan > 1 || item.colspan > 1), spans);
  assert.equal(detail.edited.cells.some(item => item.widths.length > 0), custom);
  if (id === 'modes-combined') assertFixtureSpans(detail.edited);
  const mergedParagraphs = spans ? await cell(1, 0).locator('p').allTextContents() : [];

  const editedMarkdown = await markdown();
  await setMode('source');
  detail.source = await page.locator(sourceSelector).evaluate(el => ({
    markdown: knowledgeCurrentEntry().source.state.doc.toString(),
    lines: [...el.querySelectorAll('.cm-line')].map(line => line.textContent),
  }));
  assert.equal(detail.source.markdown, editedMarkdown, 'CodeMirror must present exactly the current edit-mode Markdown');
  assert.equal(detail.source.lines.join('\n').trimEnd(), editedMarkdown.trimEnd(), 'Source text must be rendered in the visible CodeMirror surface');
  if (!custom && !spans) {
    const expected = pipe(detail.edited.slots.map((row, y) => row.map((_, x) => cellAt(detail.edited, y, x).text)));
    assert.equal(detail.source.markdown.trimEnd(), expected.trimEnd(), 'An ordinary table must serialize as clean GFM with three pipe columns and a delimiter row');
    assert.doesNotMatch(detail.source.markdown, /<table\b|data-colwidth|rowspan|colspan/);
  } else {
    assert.match(detail.source.markdown, /^<table data-loop-table="1"[\s>]/m);
    assert.equal(/\b(?:rowspan|colspan)="2"/.test(detail.source.markdown), spans);
    assert.equal(/\bdata-colwidth="/.test(detail.source.markdown), custom);
    const sourceTable = await page.evaluateHandle(markdown => {
      const template = document.createElement('template');
      template.innerHTML = markdown;
      return template.content.querySelector('table[data-loop-table="1"]');
    }, detail.source.markdown);
    const snapshot = await tableSnapshot(sourceTable);
    await sourceTable.dispose();
    const cells = shape => shape.cells.map(({ tag, rowspan, colspan, text, widths }) => ({ tag, rowspan, colspan, text, widths }));
    assert.deepEqual(cells(snapshot), cells(detail.edited), 'Source HTML must represent the exact edited grid, spans and saved widths');
  }

  await setMode('preview');
  const readingTable = page.locator(readerSelector + ' table');
  await readingTable.waitFor();
  await paint();
  detail.preview = await tableSnapshot(readingTable);
  assertGrid(detail.preview, 3, 3);
  assert.deepEqual(detail.preview.slots, detail.edited.slots, 'Preview must render the same logical cells and spans');
  const structure = shape => shape.cells.map(({ key, tag, rowspan, colspan, text }) => ({ key, tag, rowspan, colspan, text }));
  assert.deepEqual(structure(detail.preview), structure(detail.edited), 'Preview must preserve each cell’s text, header role and spans');
  if (spans) assert.deepEqual(await readingTable.locator('tr').nth(1).locator('td').first().locator('p').allTextContents(),
    mergedParagraphs, 'The merged cell must preserve each original paragraph in preview');
  if (custom) {
    assert.deepEqual(detail.preview.geometry.fixed, detail.edited.geometry.fixed, 'Preview must apply the same fixed colgroup widths');
    assert.equal(detail.preview.geometry.fixed.length, 3);
    for (const [index, width] of detail.preview.geometry.widths.entries()) {
      assert.ok(Math.abs(width - detail.edited.geometry.widths[index]) <= 1, 'Preview must render the saved width for column ' + (index + 1));
    }
    assert.ok(Math.abs(detail.preview.geometry.tableW - detail.edited.geometry.tableW) <= 1, 'Preview must render the same aggregate table width');
  }

  await setMode('edit');
  detail.backInEdit = await tableSnapshot();
  assert.equal(await markdown(), editedMarkdown, 'View switches must preserve exact Markdown');
  assert.deepEqual(detail.backInEdit, detail.edited, 'Source and preview must round-trip the complete edit grid');
  await saveAndReload(id, detail);
  detail.reopened = await tableSnapshot();
  assert.equal(detail.disk, editedMarkdown);
  assert.deepEqual(detail.reopened, detail.edited, 'Disk reload must retain every cell, span, alignment and width');
}

const cases = [
  { id: 'T00', name: 'Horizontal line audit', scenarios: [
    ['audit-light', detail => auditHorizontalLines('light', detail)],
    ['audit-dark', detail => auditHorizontalLines('dark', detail)],
  ] },
  { id: 'T01', name: 'Narrow the last column of a newly inserted empty table', scenarios: [['resize-empty', testEmptyResize]] },
  { id: 'T02', name: 'Independent column widening, narrowing and minimum width', scenarios: [['resize-content', testIndependentResize]] },
  { id: 'T03', name: 'Horizontal table scrolling and body geometry', scenarios: [['resize-overflow', testOverflow]] },
  { id: 'T04', name: 'Drag and Shift-click cell selections with context-menu protection', scenarios: [
    ['select-horizontal', detail => testSelection(detail, { start: [1, 0], end: [1, 1], expected: [[1, 0], [1, 1]], gesture: 'drag' })],
    ['select-vertical', detail => testSelection(detail, { start: [1, 0], end: [2, 0], expected: [[1, 0], [2, 0]], gesture: 'drag' })],
    ['select-square', detail => testSelection(detail, { start: [1, 0], end: [2, 1], expected: [[1, 0], [1, 1], [2, 0], [2, 1]], gesture: 'drag' })],
    ['select-shift', detail => testSelection(detail, { start: [1, 0], end: [2, 1], expected: [[1, 0], [1, 1], [2, 0], [2, 1]], gesture: 'shift' })],
  ] },
  { id: 'T05', name: 'Horizontal, vertical and rectangular merge/split with undo and redo', scenarios: [
    ['merge-horizontal', detail => testMerge(detail, { rowspan: 1, colspan: 2 })],
    ['merge-vertical', detail => testMerge(detail, { rowspan: 2, colspan: 1 })],
    ['merge-square', detail => testMerge(detail, { rowspan: 2, colspan: 2, useHistory: true })],
  ] },
  { id: 'T06', name: 'Merged-cell and batch alignment with disk reload', scenarios: [['cell-align', testAlignment]] },
  { id: 'T07', name: 'Resize a table with both span directions and reload from disk', scenarios: [['resize-spans', testResizeSpans]] },
  { id: 'T08', name: 'Insert and delete rows, columns and whole tables with both span directions', scenarios: [
    ['row-column-plain', testRowsAndColumns], ['row-column-spans', testRowsAndColumnsWithSpans],
  ] },
  { id: 'T09', name: 'Keyboard navigation, line break and rich cell input', scenarios: [
    ['keyboard-navigation', testKeyboardNavigation], ['keyboard-format', testRichCell],
  ] },
  { id: 'T10', name: 'Image and cell context-menu routing with image persistence', scenarios: [['image-menu', testImageMenu]] },
  { id: 'T11', name: 'Edit, source, preview and on-disk table round trips', scenarios: [
    ['modes-plain', testModeRoundTrip], ['modes-spans', testModeRoundTrip],
    ['modes-widths', testModeRoundTrip], ['modes-combined', testModeRoundTrip],
  ] },
];

async function main() {
  try {
    await launch();
  } catch (error) {
    startupError = formatError(error);
    console.error(JSON.stringify({ stage: 'startup', error: startupError }));
    if (!evidence) throw error;
  }
  try {
    for (const test of cases) await runCase(test);
  } finally {
    try {
      await app?.close();
    } catch (error) {
      rendererErrors.push(formatError(error));
    }
    await writeResults();
  }
  const failed = results.filter(result => result.status === 'FAIL').length;
  console.log(JSON.stringify({ suite: 'knowledge-table-comprehensive', passed: results.length - failed, failed,
    rendererErrors: rendererErrors.length, evidence: path.join(evidence, 'results.json') }));
  if (failed || rendererErrors.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
