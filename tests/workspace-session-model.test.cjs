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

test('quick status cycles through review and completes custom states directly', () => {
  assert.equal(quickNodeStatus('todo'), 'review');
  assert.equal(quickNodeStatus('review'), 'done');
  assert.equal(quickNodeStatus('custom_waiting'), 'done');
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

test('legacy review states migrate before normalization, including archived subtrees and activity', () => {
  const { normalizeTaskData } = require('../app/main/storage.cjs');
  const { migrateDuplicateBuiltInStates, normalizeDefinitions } = require('../app/renderer/src/node-states.js');
  const keep = { id: 'custom_keep', name: '待确认日期', color: '#b6402e' };
  const nodeStates = [keep, { id: 'custom_red', name: '待确认', color: '#b6402e' },
    { id: 'custom_alt', name: ' 待确认 ', color: '#81735e' }];
  assert.deepEqual(normalizeDefinitions([...nodeStates, { id: 'custom_a', name: ' 未完成' },
    { id: 'custom_b', name: '已完成 ' }]), [keep]);
  const branch = { id: 'parent', status: 'custom_red', collapsed: true, children: [
    { id: 'child', status: 'custom_alt', note: '留存记录', children: [{ id: 'leaf', status: keep.id }] },
  ] };
  const task = { id: 'task', status: 'active', nodes: [branch] };
  const data = {
    tasks: [task], nodeStates,
    recentlyDeleted: [
      { id: 'a', kind: 'node', record: branch },
      { id: 'b', kind: 'task', record: task },
      { id: 'c', kind: 'group', members: [{ record: task }] },
      { id: 'd', kind: 'quick', record: task },
    ],
    taskActivity: [{ id: 'event', targetKind: 'node', targetId: 'child', taskId: 'task', at: '2026-10-01', kind: 'changed',
      changes: [{ field: 'status', before: 'custom_alt', after: { id: 'custom_red', title: '待确认' } },
        { field: 'note', before: 'custom_red', after: '留存记录' }] }],
  };
  const original = structuredClone(data);
  const migrated = migrateDuplicateBuiltInStates(data);
  assert.equal(migrateDuplicateBuiltInStates(migrated), migrated);
  const saved = normalizeTaskData(data);
  assert.deepEqual(data, original);
  assert.deepEqual(saved.nodeStates, [keep]);
  const [node, archived, group, quick] = saved.recentlyDeleted;
  for (const root of [saved.tasks[0].nodes[0], node.record, archived.record.nodes[0], group.members[0].record.nodes[0], quick.record.nodes[0]]) {
    assert.equal(root.status, 'review');
    assert.equal(root.collapsed, true);
    assert.equal(root.children[0].status, 'review');
    assert.equal(root.children[0].note, '留存记录');
    assert.equal(root.children[0].children[0].status, keep.id);
  }
  const review = { id: 'review', title: '待确认' };
  assert.deepEqual(saved.taskActivity[0].changes, [{ field: 'status', before: review, after: review }, data.taskActivity[0].changes[1]]);
});
