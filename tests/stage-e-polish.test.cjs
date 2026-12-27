const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const templates = require('../app/renderer/src/task-template-model.js');
const { normalizeTaskData, readTaskData, writeTaskData, validateTaskDataStructure } = require('../app/main/storage.cjs');
const { collect, applyRecords } = require('../app/main/notion-sync/model.cjs');
const { missingReferences } = require('../app/main/knowledge-resources.cjs');
const { repairLocalReference } = require('../app/renderer/src/task-share-markdown.js');
const { taskShareStore } = require('../app/main/task-share-store.cjs');

test('templates keep brief headings and tree shape with fresh identities and empty work records', () => {
  const source = {
    id: 'original', groupId: 'work', description: '# 准备\n\n内部说明\n\n~~~md\n# 字面量\n~~~\n\n## 验收',
    hypothesis: '待达成目标\n==========\n已有内容', conclusion: '个人结论', notes: '个人记录',
    history: [['昨天', '个人历史']], knowledgeNoteIds: ['private-note'],
    nodes: [
      { id: 'later', title: '第二步', order: 2, status: 'done', conclusion: '私有' },
      { id: 'earlier', title: '第一步', order: 1, status: 'review', collapsed: true, children: [
        { id: 'child', title: '下级', status: 'done', note: '私有', completedAt: '2026-01-01' },
      ] },
    ],
  };
  const template = templates.capture(source, 'template-1', '  项目检查  ');
  assert.deepEqual(template, {
    id: 'template-1', title: '项目检查', groupId: 'work',
    brief: { description: '# 准备\n\n## 验收', hypothesis: '# 待达成目标' },
    nodes: [{ title: '第一步', children: [{ title: '下级', children: [] }] }, { title: '第二步', children: [] }],
  });
  assert.equal(templates.count(template.nodes), 3);
  const stamp = '2026-12-20T10:00:00.000Z';
  let index = 0;
  const nextId = () => 'new-' + ++index;
  const tree = templates.instantiate(template.nodes, 'new-task', stamp, nextId);
  assert.deepEqual(tree.map(node => [node.title, node.type, node.parentId, node.order]), [
    ['第一步', 'step', null, 1], ['第二步', 'step', null, 2],
  ]);
  assert.equal(tree[0].children[0].parentId, tree[0].id);
  for (const node of [...tree, ...tree[0].children]) {
    assert.equal(node.taskId, 'new-task');
    assert.equal(node.status, 'todo');
    assert.equal(node.createdAt, stamp);
    assert.deepEqual([node.note, node.hypothesis, node.conclusion, node.completedAt], ['', '', '', '']);
  }
  assert.notEqual(templates.instantiate(template.nodes, 'another-task', stamp, nextId)[0].id, tree[0].id);
  assert.equal(source.nodes[1].children[0].status, 'done');
});

test('older workspace records migrate as before and templates stay local across disk and Notion changes', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-template-storage-'));
  t.after(() => fs.rm(profile, { recursive: true, force: true }));
  const legacy = { version: 2, tasks: [{ id: 'legacy', title: '旧任务', knowledgeNote: '旧的笔记' }] };
  validateTaskDataStructure(legacy);
  assert.equal(Object.hasOwn(normalizeTaskData(legacy), 'taskTemplates'), false);
  const template = templates.capture({ groupId: '', nodes: [{ title: '检查旧数据' }] }, 'local', '本机模板');
  const written = await writeTaskData(profile, { ...legacy, taskTemplates: [template, template, {}, null] });
  assert.deepEqual(written.taskTemplates, [template]);
  const restored = await readTaskData(profile);
  assert.equal(restored.tasks[0].notes, '旧的笔记');
  assert.deepEqual(restored.taskTemplates, [template]);
  assert.equal(JSON.stringify([...collect(restored)]).includes('本机模板'), false);
  const updated = applyRecords(restored, [{ kind: 'task', id: 'legacy', value: { ...restored.tasks[0], title: '同步后的任务' } }]);
  assert.equal(updated.tasks[0].title, '同步后的任务');
  assert.deepEqual(updated.taskTemplates, [template]);
});

test('resource probes only referenced local files, report missing paths, and preserve valid notes and code literals', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-reference-probe-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, 'attachments'));
  await fs.writeFile(path.join(directory, '有效附件.txt'), 'present');
  await fs.writeFile(path.join(directory, '其它笔记.md'), '# 存在');
  const stale = pathToFileURL(path.join(directory, '长路径 已移动.md')).href;
  const origin = { id: 'source', knowledgeNote: { filePath: path.join(directory, 'source.md') }, notes: [
    '# 标题', '![无图](attachments/missing.png)', '![导入的图](loop-asset:unknown)', '![内置图](task-image:cached)',
    '[附件](<./有效附件.txt>)', '[链接](./其它笔记.md#heading)', `[迁移](${stale})`,
    '[目录](./attachments)', '![引用式][picture]', '[picture]: <./removed image.png>', '[unused]: ./unused.txt',
    '[网页](https://example.com/a.md)', '[定位](#local)', '`[字面量](./ignored.pdf)`',
    '~~~md', '![示例图](./ignored.png)', '~~~', '[[内部链接]]',
  ].join('\n\n') };
  const checked = await missingReferences(origin, { attachments: { images: { cached: 'data:image/png;base64,abc' } } }, directory, {
    async findAsset() { return null; },
  });
  assert.deepEqual(checked.map(({ href, image }) => [href, image]), [
    ['attachments/missing.png', true], ['loop-asset:unknown', true], [stale, false],
    ['./attachments', false], ['./removed image.png', true],
  ]);
  await fs.writeFile(path.join(directory, 'attachments/missing.png'), 'present');
  assert.equal((await missingReferences(origin, {}, directory)).some(ref => ref.href === 'attachments/missing.png'), false);
});

test('repair preserves unaffected links, code literals and Markdown document structure', () => {
  const source = '[附件][shared]\n![图片][shared]\n\n[shared]: <./旧 图片.png> "标题"\n\n`![示例][shared]`';
  const image = { href: './旧 图片.png', image: true };
  const changed = repairLocalReference(source, image, 'task-image:replacement');
  assert.match(changed, /!\[图片\]\(<task-image:replacement>\)/);
  assert.match(changed, /\[附件\]\[shared\]/);
  assert.match(changed, /\[shared\]: <\.\/旧 图片.png> "标题"/);
  assert.ok(changed.endsWith('`![示例][shared]`'));
  const attachment = { ...image, image: false };
  const removed = repairLocalReference(changed, attachment);
  assert.ok(removed.startsWith('附件\n'));
  assert.ok(!removed.includes('[shared]:'));
});

test('an older renderer save preserves the local templates with explicit deletion supported', async () => {
  const template = templates.capture({ nodes: [] }, 'local', '旧版本兼容');
  const original = { tasks: [{ id: 'legacy' }], taskTemplates: [template] };
  const store = taskShareStore({ read: async () => original, write: async data => data, assertWritable() {} });
  assert.deepEqual((await store.save({ tasks: [{ id: 'legacy' }] }, 0)).taskTemplates, [template]);
  assert.deepEqual((await store.save({ tasks: [{ id: 'legacy' }], taskTemplates: [] }, 0)).taskTemplates, []);
});

test('daily picks have no quota, survive disk, and keep deadlines independent of follow-up', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-daily-'));
  t.after(() => fs.rm(profile, { recursive: true, force: true }));
  const focus = Array.from({ length: 168 }, (_, i) => 'task-' + i);
  const day = '2028-02-29';
  const tasks = focus.map(id => ({ id, tags: { blocked: true }, plannedDate: day,
    blockedFollowUpAt: day, blockedFollowUpTime: '16:00', deadlineAt: '2028-03-01T10:00:00.000Z' }));
  const plans = [{ id: day, focus, folded: true }, { id: '2028-03-01', focus: [], folded: false }];
  await writeTaskData(profile, { tasks, dayPlans: [...plans, { id: '2028-02-30', focus }] });
  const data = await readTaskData(profile);
  assert.deepEqual(data.dayPlans, plans);
  assert.equal(data.tasks[0].blockedFollowUpTime, '16:00');
  assert.equal(data.tasks[0].deadlineAt, tasks[0].deadlineAt);
  const remote = applyRecords(data, [collect(data).get('task:task-0')]);
  assert.deepEqual(remote.dayPlans, plans);
  assert.equal(remote.tasks[0].blockedFollowUpAt, day);
  assert.equal(remote.tasks[0].plannedDate, day);
});

test('same-name flow templates optionally retain notes and references, never completion state', () => {
  const source = { nodes: [{ title: 'step', status: 'done', note: 'details', conclusion: 'result' }] };
  const templatesList = templates.normalize(['a', 'b'].map(id => templates.capture(source, id, 'same', { includeNotes: true, references: ['note:x'] })));
  assert.equal(templatesList.length, 2);
  const [template] = templatesList;
  assert.deepEqual(template.references, ['note:x']);
  const [copy] = templates.instantiate(template.nodes, 'dest', 'today', () => 'id', null, true);
  assert.equal(copy.status, 'todo');
  assert.equal(copy.note, 'details');
  assert.equal(copy.conclusion, '');
});
