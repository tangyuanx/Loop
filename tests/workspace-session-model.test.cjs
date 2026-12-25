const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizePosition, positionKey, createHistory, normalizeRecentJumps, searchFlowNodes, quickNodeStatus, nextPendingNode, nextQuickNote } =
  require('../app/renderer/src/workspace-session-model.js');

test('session positions reject invalid routes, IDs, panes and scroll offsets', () => {
  assert.equal(normalizePosition(null), null);
  assert.equal(normalizePosition({ route: 'unknown' }), null);
  const position = normalizePosition({
    route: 'tasks', pane: 'history', taskId: 42, taskFilter: 'outside',
    scroll: { flow: -1, note: Infinity, repository: 420, workspace: '10' },
  });
  assert.equal(position.pane, 'history');
  assert.equal(normalizePosition({ route: 'tasks', pane: 'invalid' }).pane, 'flow');
  assert.equal(position.taskId, '');
  assert.equal(position.taskFilter, 'all');
  assert.deepEqual(position.scroll, { flow: 0, note: 0, workspace: 0, repository: 420, agenda: 0, review: 0 });
  assert.equal(positionKey(position), positionKey({ ...position, scroll: { flow: 24 } }));
});

test('history updates reading position, skips invalid entries, and drops forward history after a new visit', () => {
  const history = createHistory(3);
  const position = (taskId, overrides) => normalizePosition({ route: 'tasks', taskId, ...overrides });
  const available = entry => entry.taskId !== 'deleted';
  history.record(position('old'));
  history.record(position('a', { nodeId: 'n' }));
  history.record(position('a', { nodeId: 'n', scroll: { flow: 300 } }));
  history.record(position('deleted'));
  history.record(position('b', { pane: 'notes', noteId: 'note' }));
  assert.equal(history.peek(-1, available).nodeId, 'n');
  assert.equal(history.current().taskId, 'b');
  assert.equal(history.move(-1, available).scroll.flow, 300);
  assert.equal(history.canMove(-1, available), false);
  assert.equal(history.move(1, available).noteId, 'note');
  assert.equal(history.move(-1, available).nodeId, 'n');
  history.record(position('c'));
  assert.equal(history.canMove(1, available), false);
});

test('recent jumps preserve order, deduplicate and remove invalid entries within the limit', () => {
  const jump = (type, key) => ({ type, key });
  const result = normalizeRecentJumps([
    jump('task', 'a'), null, jump('task', 'a'), jump('node', 'deleted'), jump('cmd', 'ignored'),
    ...Array.from({ length: 10 }, (_, index) => jump('note', String(index))),
  ], entry => entry.key !== 'deleted');
  assert.equal(result.length, 8);
  assert.deepEqual(result.map(entry => entry.key), ['a', '0', '1', '2', '3', '4', '5', '6']);
  assert.deepEqual(normalizeRecentJumps(JSON.parse(JSON.stringify(result))), result);
});

test('the quick status action completes every pending status and reopens completed nodes', () => {
  for (const status of ['todo', 'review', 'custom-waiting']) assert.equal(quickNodeStatus(status), 'done');
  assert.equal(quickNodeStatus('done'), 'todo');
});

test('pending and quick triage advance in order, wrap once, and stop when empty', () => {
  const nodes = [
    { id: 'first', status: 'review' }, { id: 'done', status: 'done' },
    { id: 'custom', status: 'custom-waiting' }, { id: 'last', status: 'done' },
  ];
  assert.equal(nextPendingNode(nodes, 'done').id, 'custom');
  assert.equal(nextPendingNode(nodes, 'last').id, 'first');
  assert.equal(nextPendingNode([nodes[1]], 'done'), null);
  assert.equal(nextQuickNote(['a', 'b', 'c', 'd'], new Set(['b', 'c']), 'b'), 'd');
  assert.equal(nextQuickNote(['a', 'b'], new Set(['b']), 'b'), 'a');
  assert.equal(nextQuickNote(['a'], new Set(['a']), 'a'), '');
});

test('flow search includes titles, records and conclusions in collapsed and completed branches', () => {
  const leaf = { id: 'leaf', title: '已完成', status: 'done', conclusion: '验证 ALPHA' };
  const parent = { id: 'parent', title: '未完成 Alpha', collapsed: true, children: [leaf] };
  const record = { id: 'record', title: '记录', note: 'alpha' };
  const results = searchFlowNodes([parent, record], ' Alpha ');
  assert.deepEqual(results.map(({ node, parent, level, bodyMatch }) => [node.id, parent?.id, level, bodyMatch]), [
    ['parent', undefined, 1, false], ['leaf', 'parent', 2, true], ['record', undefined, 1, true],
  ]);
  assert.equal(parent.collapsed, true);
});
