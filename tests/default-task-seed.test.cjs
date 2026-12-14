const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { importDefaultExampleTask } = require('../app/main/default-task-seed.cjs');
const { readTaskData, verifyTaskWorkspace, writeTaskData } = require('../app/main/storage.cjs');
const { managedAsset } = require('../app/main/task-share-assets.cjs');
const { taskShareStore } = require('../app/main/task-share-store.cjs');

const appPath = path.resolve(__dirname, '..');
const now = () => new Date('2026-11-29T08:00:00.000Z');
const pathToData = profile => path.join(profile, 'task-data.json');

async function fixture(t) {
  const userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-example-test-'));
  t.after(() => fs.rm(userDataPath, { force: true, recursive: true }));
  return { userDataPath, appPath, now };
}

function allNodes(nodes) {
  return nodes.flatMap(node => [node, ...allNodes(node.children)]);
}

function exampleStore(userDataPath, write = data => writeTaskData(userDataPath, data)) {
  return taskShareStore({ read: () => readTaskData(userDataPath), write, assertWritable() {} });
}

test('an explicit import in an empty workspace stores the complete example', async t => {
  const profile = await fixture(t);
  const { userDataPath } = profile;
  await writeTaskData(userDataPath, {
    tasks: [], taskGroups: [{ id: 'group_inbox', title: '默认' }], activeGroupId: 'group_all', taskFilter: 'active',
  });
  const result = await importDefaultExampleTask({ ...profile, store: exampleStore(userDataPath), revision: 0 });
  assert.equal(result.success, true);
  const data = await readTaskData(userDataPath);
  assert.equal(data.onboardingSeeded, true);
  assert.equal(data.tasks.length, 1);
  assert.equal(data.activeGroupId, 'group_all');
  assert.equal(data.taskFilter, 'active');
  assert.equal(data.taskGroups[0].id, 'group_inbox');
  await fs.access(path.join(userDataPath, 'task-data.workspace'));

  const [example] = data.tasks;
  assert.equal(example.isExample, true);
  assert.equal(example.title, '示例：排查搜索结果为什么跳回旧查询');
  assert.equal(example.createdAt, now().toISOString());
  const nodes = allNodes(example.nodes);
  assert.equal(nodes.length, 20);
  const related = nodes.find(node => node.downstreamNodeIds.length);
  assert.ok(nodes.some(node => node.id === related.downstreamNodeIds[0]));
  assert.equal(example.deadlineAt, '');
  assert.equal(example.deadlineReminderMinutes, null);
  assert.equal(example.recurrence.frequency, 'none');
  assert.deepEqual(example.tags, { today: false, later: false, blocked: false });
  assert.deepEqual(data.nodeStates, []);

  const tabs = data.knowledgeWorkspace.tabsByTask[example.id];
  assert.equal(tabs.length, 4);
  assert.equal(data.knowledgeWorkspace.lastByTask[example.id], example.id);
  assert.equal(example.knowledgeNote.title, '排查路线');
  assert.deepEqual(data.knowledgeDocuments.map(note => note.title), ['排查证据', '排查复盘', '功能练习']);
  for (const note of [example, ...data.knowledgeDocuments]) {
    assert.equal(note.knowledgeNote.filePath, null);
  }
  assert.equal(example.sharedAssets.length, 3);
  for (const asset of example.sharedAssets) {
    assert.ok(await managedAsset(userDataPath, data, asset.id, asset.owners[0]));
  }
});

test('startup verification preserves existing empty data and detects a missing database', async t => {
  const profile = await fixture(t);
  const { userDataPath } = profile;
  const database = pathToData(userDataPath);
  const original = '{"version":2,"tasks":[]}\n';
  await fs.writeFile(database, original);
  assert.ok(await verifyTaskWorkspace(userDataPath));
  assert.equal(await fs.readFile(database, 'utf8'), original);
  await fs.rm(database);
  await assert.rejects(verifyTaskWorkspace(userDataPath), { code: 'MISSING_TASK_DATA' });
  await assert.rejects(fs.access(database), { code: 'ENOENT' });
});

test('a failed first write rolls back staged attachments and can retry', async t => {
  const profile = await fixture(t);
  const error = new Error('first write failed');
  let fail = true;
  const store = exampleStore(profile.userDataPath, data => {
    if (fail) throw error;
    return writeTaskData(profile.userDataPath, data);
  });
  await assert.rejects(importDefaultExampleTask({ ...profile, store, revision: 0 }), error);
  assert.equal(await readTaskData(profile.userDataPath), null);
  const files = await fs.readdir(profile.userDataPath, { recursive: true });
  assert.ok(files.every(file => !/\.(png|svg|pdf|md|json)$/.test(file)), files.join(', '));
  fail = false;
  assert.equal((await importDefaultExampleTask({ ...profile, store, revision: 0 })).success, true);
});

test('manual imports keep existing records and give each copy independent tabs and assets', async t => {
  const profile = await fixture(t);
  const { userDataPath } = profile;
  await writeTaskData(userDataPath, {
    tasks: [{ id: 'existing', title: '原有任务', groupId: 'custom', nodes: [] }],
    taskGroups: [{ id: 'custom', title: '自定义' }, { id: 'group_inbox', title: '默认' }],
  });
  const store = taskShareStore({
    read: () => readTaskData(userDataPath),
    write: data => writeTaskData(userDataPath, data),
    assertWritable() {},
  });
  const first = await importDefaultExampleTask({ ...profile, store, revision: 0, groupId: 'custom' });
  const second = await importDefaultExampleTask({ ...profile, store, revision: first.revision, groupId: 'missing' });
  assert.equal(first.success, true);
  assert.equal(second.success, true);
  assert.equal(first.task.groupId, 'custom');
  assert.equal(second.task.groupId, 'group_inbox');
  assert.notEqual(first.task.id, second.task.id);
  assert.ok(second.tabs.every(id => !first.tabs.includes(id)));
  assert.ok(second.task.sharedAssets.every(asset => !first.task.sharedAssets.some(other => other.id === asset.id)));
  const data = await readTaskData(userDataPath);
  assert.equal(data.tasks.length, 3);
  assert.equal(data.tasks.find(task => task.id === 'existing').title, '原有任务');
  assert.equal(data.onboardingSeeded, true);
  for (const { task } of [first, second]) {
    for (const asset of task.sharedAssets) {
      const file = await managedAsset(userDataPath, data, asset.id, asset.owners[0]);
      assert.equal(path.basename(path.dirname(file.file)), task.id);
    }
  }
});
