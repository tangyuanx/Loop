const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const renderer = path.join(root, 'app', 'renderer');
const read = (file) => fs.readFileSync(path.join(renderer, file), 'utf8');

test('stage1 foundation is the last shared stylesheet in every renderer entry', () => {
  for (const file of ['index.html', 'today-widget.html', 'widget-surface.html']) {
    const html = read(file);
    const links = [...html.matchAll(/<link[^>]+href="\.\/src\/([^"?]+)/g)].map((match) => match[1]);
    assert.equal(links.at(-1), 'foundation.css', `${file} must finish with foundation.css`);
    assert.match(html, /data-foundation-enabled/);
  }
});

test('stage1 foundation covers the shared input categories and neutral feedback contract', () => {
  const css = read('src/foundation.css');
  for (const marker of [
    '--in-bg', '--in-bg-focus', '--in-border', '--in-border-hover', '--in-border-focus', '--in-ring', '--in-shadow',
    '--input-line', '--input-hover', '--input-focus', '--focus-line', '--input-selection',
    '.list-search', '.widget-capture', '.brief21-input', '.manage24-title-input',
    '.record-editor', '#knowledge-source', '.kn-table-cell-editor', '.ProseMirror',
    '.cm-content', '.context-menu', '.control22-listbox', 'prefers-reduced-motion',
  ]) assert.ok(css.includes(marker), `foundation.css must own ${marker}`);
  assert.match(css, /\.list-search[\s\S]*box-shadow: inset 0 0 0 1px var\(--in-border-focus\), var\(--in-ring\)/);
  assert.doesNotMatch(css, /:focus(?:-within|-visible)?[^{}]*\{[^}]*var\(--green\)/);
  assert.doesNotMatch(css, /!important/);
});

test('frozen feature sheets remain present while the bridge/foundation own the migration', () => {
  const sheets = [
    'shell.css',
    'knowledge.css',
    'brief21.css',
    'controls22.css',
    'widget12.css',
    'widget13.css',
  ];
  for (const target of sheets) {
    const actual = read(`src/${target}`);
    assert.ok(actual.trim().length > 0, `${target} remains present in app/renderer/src`);
  }
});
