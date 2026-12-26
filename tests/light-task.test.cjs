const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { writeTaskData, readTaskData, normalizeTaskData } = require('../app/main/storage.cjs');
const { project } = require('../app/renderer/src/task-share-model.js');
const { prepareContent, markdownDocuments } = require('../app/main/task-share-content.cjs');
const { writeTaskPackage, readTaskPackage } = require('../app/main/task-share-format.cjs');
const { prepareImport } = require('../app/main/task-share-import-model.cjs');

const memo = '  首行\n\n[链接](https://example.org)\n尾行  ';
const light = { id: 'light', title: '待办', kind: 'light', memo, nodes: [], status: 'active' };

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-light-task-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('旧任务保留节点和知识笔记，轻事项及回收站快照完整读写', async t => {
  const root = await directory(t);
  const legacy = { id: 'old', title: '旧任务', description: '背景', notes: '笔记',
    nodes: [{ id: 'step', title: '步骤', children: [] }] };
  const data = normalizeTaskData({ version: 2, tasks: [legacy, light, { ...light, id: 'unknown', kind: 'other' }],
    recentlyDeleted: [{ id: 'deleted', kind: 'task', objectId: 'archived', deletedAt: new Date().toISOString(),
      record: { ...light, id: 'archived' } }] });
  await writeTaskData(root, data);
  const stored = await readTaskData(root);
  const [old, current, unknown] = stored.tasks;
  assert.equal(old.kind, 'complex');
  assert.equal(old.memo, '');
  assert.equal(old.description, legacy.description);
  assert.equal(old.notes, legacy.notes);
  assert.equal(old.nodes[0].title, '步骤');
  assert.equal(current.kind, 'light');
  assert.equal(current.memo, memo);
  assert.equal(unknown.kind, 'complex');
  assert.equal(stored.recentlyDeleted[0].record.memo, memo);
  assert.equal(stored.recentlyDeleted[0].record.kind, 'light');
});

test('任务包与 Markdown 保留备注，排除简报时不会泄露备注', async t => {
  const root = await directory(t);
  const snapshot = { task: light, documents: [], tabIds: [] };
  const source = project(snapshot, { preset: 'full' });
  const { pack } = await prepareContent({ tasks: [light] }, { taskId: light.id, ...source }, { directory: root, userData: root });
  const file = path.join(root, 'task.looptask');
  await writeTaskPackage(file, pack, [], 'test');
  const extract = path.join(root, 'extract');
  await fs.mkdir(extract);
  const parsed = await readTaskPackage(file, extract);
  const imported = prepareImport({ tasks: [] }, parsed.pack).task;
  assert.equal(imported.kind, 'light');
  assert.equal(imported.memo, memo);
  assert.match(markdownDocuments(pack)[0].bytes.toString(), /## 备注\n\n  首行/);
  assert.equal(project(snapshot, { preset: 'flow' }).task.memo, undefined);
  assert.equal(prepareImport({ tasks: [] }, { ...pack, task: { ...pack.task, kind: undefined } }).task.kind, 'complex');
});
