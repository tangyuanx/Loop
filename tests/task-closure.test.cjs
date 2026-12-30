const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeTaskData } = require('../app/main/storage.cjs');
const { taskShareStore } = require('../app/main/task-share-store.cjs');
const { collect, applyRecords } = require('../app/main/notion-sync/model.cjs');
const closure = require('../app/renderer/src/task-closure-model.js');
const { project } = require('../app/renderer/src/task-share-model.js');
const { prepareContent, markdownDocuments } = require('../app/main/task-share-content.cjs');
const { validateTask } = require('../app/main/task-share-format.cjs');
const { prepareImport } = require('../app/main/task-share-import-model.cjs');

const stamp = '2026-12-16T08:00:00.000Z';
const nextTitle = '确认 [部署] 窗口';
const followUp = '2026-12-18';
const context = { nextActionNodeId: 'child', blockedReason: '等待部署窗口', blockedFollowUpAt: followUp };

function task(extra = {}) {
  return { id: 'work', title: '上线', status: 'active', createdAt: stamp, updatedAt: stamp,
    nodes: [{ id: 'parent', title: '上线核对', status: 'todo', collapsed: true, children: [
      { id: 'child', title: nextTitle, status: 'review', order: 2, conclusion: '窗口仍待定\n补核名单', children: [] },
      { id: 'check', title: '回归 *通过*', status: 'done', order: 1, conclusion: '**通过**', children: [] },
    ] }], ...extra };
}

test('wrap-up reschedules only due follow-ups without changing the original deadline, time or reason', () => {
  const day = '2026-12-16';
  const owner = task({ ...context, tags: { blocked: true, today: true }, deadlineAt: stamp, blockedFollowUpTime: '15:30' });
  for (const due of ['2026-12-15', day, '2026-12-25']) {
    const before = { ...owner, blockedFollowUpAt: due };
    const after = { ...before, ...closure.wrapFields(before, 'date', followUp, day) };
    assert.equal(after.plannedDate, followUp);
    assert.equal(after.blockedFollowUpAt, due <= day ? followUp : due);
    assert.equal(after.blockedFollowUpTime, '15:30');
    assert.equal(after.blockedReason, context.blockedReason);
    assert.equal(after.deadlineAt, stamp);
    assert.equal(closure.followDue(after, day), false);
    assert.equal(before.tags.today, true);
    assert.equal(after.tags.today, false);
  }
});

test('next actions support multiple unfinished nodes and is cleared on completion or subtree removal', () => {
  const owner = task();
  const [child, done] = owner.nodes[0].children;
  assert.equal(closure.nextActionSummary(owner), '');
  assert.equal(closure.toggleNextAction(owner, done), false);
  assert.equal(closure.toggleNextAction(owner, child), true);
  assert.equal(closure.nextActionSummary(owner), nextTitle);
  assert.equal(closure.toggleNextAction(owner, owner.nodes[0]), true);
  assert.equal(owner.nextActionNodeId, 'parent');
  assert.equal(closure.toggleNextAction(owner, owner.nodes[0]), true);
  assert.equal(owner.nextActionNodeId, 'child');
  assert.deepEqual(owner.nextActionNodeIds, ['child']);
  child.status = 'done';
  assert.equal(closure.normalizeFields(owner).nextActionNodeId, '');
  child.status = 'review';
  owner.nodes.length = 0;
  assert.equal(closure.normalizeFields(owner).nextActionNodeId, '');
});

test('storage and the task-share store preserve existing and optional task fields', async () => {
  const legacy = normalizeTaskData({ tasks: [task()] });
  for (const key of Object.keys(context)) assert.equal(Object.hasOwn(legacy.tasks[0], key), false);
  let disk = normalizeTaskData({ tasks: [task(context)] });
  assert.equal(closure.blockedContext(disk.tasks[0]), `等待部署窗口 · 跟进 ${followUp}`);
  assert.deepEqual(closure.normalizeFields(disk.tasks[0]), context);
  assert.equal(closure.followUpDate('2028-02-29'), '2028-02-29');
  for (const invalid of ['2026-02-29', '2026-11-31', stamp, 20261218]) assert.equal(closure.followUpDate(invalid), '');
  const store = taskShareStore({ read: async () => disk, write: async data => (disk = normalizeTaskData(data)), assertWritable() {} });
  const submitted = await store.readForRenderer();
  await store.save({ ...submitted, tasks: [task({ title: '旧版渲染器改名' })] }, submitted.shareRevision);
  assert.deepEqual(closure.normalizeFields(disk.tasks[0]), context);
  await store.append(0, async (previous, commit) => {
    await commit({ ...previous, tasks: [...previous.tasks, { ...task(), id: 'imported' }] });
    return {};
  });
  assert.deepEqual(closure.normalizeFields(disk.tasks[0]), context);
  await store.save({ ...disk, tasks: [{ ...disk.tasks[0], blockedReason: '', blockedFollowUpAt: '' }, disk.tasks[1]] }, 1);
  assert.deepEqual(closure.normalizeFields(disk.tasks[0]), { ...context, blockedReason: '', blockedFollowUpAt: '' });
});

test('Notion task records round-trip closure fields, preserving legacy omissions and honoring explicit clears', () => {
  const original = normalizeTaskData({ tasks: [task(context)] });
  const record = collect(original).get('task:work');
  assert.deepEqual(closure.normalizeFields(record.value), context);
  assert.deepEqual(closure.normalizeFields(applyRecords({}, [record]).tasks[0]), context);

  const legacy = collect(normalizeTaskData({ tasks: [task({ title: '旧版同步改名' })] })).get('task:work');
  const merged = applyRecords(original, [legacy]).tasks[0];
  assert.equal(merged.title, '旧版同步改名');
  assert.deepEqual(closure.normalizeFields(merged), context);

  const changed = { ...legacy, value: { ...legacy.value, blockedReason: '', blockedFollowUpAt: '', nodes: [] } };
  assert.deepEqual(closure.normalizeFields(applyRecords(original, [changed]).tasks[0]),
    { nextActionNodeId: '', blockedReason: '', blockedFollowUpAt: '' });
  const archived = applyRecords(original, [{ ...record, value: null }], { archive: true });
  assert.deepEqual(closure.normalizeFields(archived.recentlyDeleted[0].record), context);
  assert.deepEqual(closure.normalizeFields(applyRecords(archived, [legacy], { archive: true }).tasks[0]), context);
});

test('task package maps the next action across portable IDs and excludes unselected scope', async () => {
  const owner = normalizeTaskData({ tasks: [task(context)] }).tasks[0];
  const snapshot = { task: owner };
  assert.equal(project(snapshot, { preset: 'brief' }).task.nextActionNodeId, undefined);
  assert.equal(project(snapshot, { preset: 'flow' }).task.blockedReason, undefined);
  const source = { ...project(snapshot), taskId: owner.id };
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-closure-pack-'));
  try {
    const { pack } = await prepareContent({ tasks: [owner] }, source, { directory: folder, userData: folder });
    validateTask(pack);
    assert.notEqual(pack.task.nextActionNodeId, owner.nextActionNodeId);
    assert.match(markdownDocuments(pack)[0].bytes.toString(), /卡住原因：等待部署窗口/);
    const { task: imported } = prepareImport({}, pack, { taskId: 'new' });
    assert.equal(closure.nextActionSummary(imported), nextTitle);
    assert.equal(imported.blockedReason, context.blockedReason);
    assert.equal(imported.blockedFollowUpAt, followUp);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

test('subtree Markdown retains sorted hierarchy, statuses and conclusions without changing the tree', () => {
  const [root] = task().nodes;
  const before = structuredClone(root);
  const markdown = closure.buildSubtreeMarkdown(root, status => ({ todo: '未完成', done: '已完成', review: '待确认' })[status]);
  assert.equal(markdown, [
    '# 上线核对', '', '- [ ] 上线核对（未完成）',
    '  - [x] 回归 \\*通过\\*（已完成）', '    - 结论：**通过**',
    '  - [ ] 确认 \\[部署\\] 窗口（待确认）', '    - 结论：窗口仍待定', '      补核名单', '',
  ].join('\n'));
  assert.deepEqual(root, before);
});

test('review Markdown includes selected conclusions, current blockers and stale open work', () => {
  const today = new Date('2026-12-18T09:00:00Z');
  const blocked = closure.reviewOpenItem(task(context), { blocked: true, overdue: false, pending: 1,
    latest: Date.parse('2026-11-30T09:00:00Z'), today });
  const current = closure.reviewOpenItem(task({ title: '刚刚推进', conclusion: '已有结论' }), { blocked: false,
    latest: Date.parse('2026-12-17T09:00:00Z'), today });
  assert.equal(blocked.stale, true);
  assert.equal(current.stale, false);
  const closed = task({ title: '已完成', conclusion: '部署通过' });
  const data = { period: '本周', dates: '12/14 – 12/20', today, doneNodes: 1, doneConclusions: 1, stuckCount: 1,
    coverage: 100, done: [{ task: closed, date: today, nodeConclusions: [{ title: '验证', conclusion: '记录样本' }] }],
    open: [blocked, current] };
  const format = { groupTitle: () => '默认', shortDate: () => '12/18', dayKey: () => '2026-12-18' };
  const markdown = closure.buildReviewMarkdown(data, { metrics: true, closed: true, open: true }, format);
  assert.match(markdown, /本周复盘.*12\/14/);
  assert.match(markdown, /结论：部署通过[\s\S]*验证[\s\S]*结论：记录样本/);
  assert.match(markdown, /当前卡住[\s\S]*等待部署窗口（跟进 2026-12-18）/);
  assert.match(markdown, /尚未闭环项[\s\S]*停滞 14 天以上 · 缺结论/);
  assert.match(markdown, /- \[ \] \*\*刚刚推进\*\*\n/);
  assert.doesNotMatch(closure.buildReviewMarkdown(data, { closed: true }, format), /核心指标|当前卡住|尚未闭环项/);
});

test('multiline captures, legacy next actions, invalid marks and Notion round trips', () => {
  assert.deepEqual(closure.splitLines('  1. first\n- [ ] next\r\n\n• also\n- [x] last'), ['first', 'next', 'also', 'last']);
  const owner = task(context);
  closure.toggleNextAction(owner, owner.nodes[0]);
  owner.nextActionNodeIds.push('invalid', 'check', 'child');
  const data = normalizeTaskData({ tasks: [owner] });
  const synced = applyRecords({}, [collect(data).get('task:work')]);
  assert.deepEqual(synced.tasks[0].nextActionNodeIds, ['child', 'parent']);
  assert.equal(synced.tasks[0].nextActionNodeId, 'parent');
  synced.tasks[0].nodes[0].status = 'done';
  assert.equal(closure.nextActionSummary(synced.tasks[0]), nextTitle);
});

test('agenda preserves overlaps, reuses lanes, and rejects malformed times and duplicate IDs', () => {
  const slot = (id, start, end) => ({ id, title: '日程', start, end });
  const slots = [
    slot('a', '09:00', '11:00'), slot('b', '09:30', '10:00'),
    slot('c', '10:00', '11:00'), slot('d', '23:55', '00:00'),
  ];
  const dayPlans = [{ id: '2028-02-29', slots: [
    ...slots, slots[0], slot('e', '09:00', '08:00'), slot('f', '12:59', '24:00'),
    { ...slots[1], id: 'g', title: '  ' },
  ] }];
  const [day] = normalizeTaskData({ dayPlans, tasks: [task()] }).dayPlans;
  assert.deepEqual(day.slots, slots);
  const layout = closure.agendaColumns([...day.slots].reverse());
  assert.deepEqual(layout.map(({ id, column, columns }) => [id, column, columns]),
    [['a', 0, 2], ['b', 1, 2], ['c', 1, 2], ['d', 0, 1]]);
  assert.equal(layout.at(-1).to, 1440);
});

test('blocked follow-ups remain due across days and clear invalid dates and times', () => {
  const owner = task({ ...context, tags: { blocked: true }, blockedFollowUpTime: '23:59' });
  assert.equal(closure.followDue(owner, '2026-12-17'), false);
  assert.equal(closure.followDue(owner, '2026-12-19'), true);
  assert.equal(closure.followDue({ ...owner, status: 'done' }, '2026-12-19'), false);
  assert.equal(closure.normalizeFields({ ...owner, blockedFollowUpTime: '25:00' }).blockedFollowUpTime, '');
  const invalid = closure.normalizeFields({ ...owner, blockedFollowUpAt: '2026-02-29' });
  assert.equal(invalid.blockedFollowUpAt, '');
  assert.equal(invalid.blockedFollowUpTime, '');
});
