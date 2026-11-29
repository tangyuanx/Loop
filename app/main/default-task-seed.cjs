const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readTaskPackage } = require('./task-share-format.cjs');
const { assertAssetTypes, remapImportedContent } = require('./task-share-content.cjs');
const { ASSET_DIRECTORY, stageImportedAssets } = require('./task-share-assets.cjs');
const { prepareImport } = require('./task-share-import-model.cjs');

const exampleFile = 'loop-onboarding.looptask';
const inboxId = 'group_inbox';

async function readBundledExamplePackage(appPath, tempDir) {
  const bundled = path.join(appPath, 'app', 'resources', 'onboarding', exampleFile);
  const local = path.join(tempDir, exampleFile);
  // Electron can read an asar entry as bytes. The zip reader needs a real file.
  await fs.writeFile(local, await fs.readFile(bundled), { mode: 0o600 });
  const contents = await readTaskPackage(local, tempDir);
  await assertAssetTypes(contents.assets);
  return contents;
}

async function appendExample({ userDataPath, appPath, data, write, groupId, now }) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-default-example-'));
  try {
    const { pack, assets } = await readBundledExamplePackage(appPath, tempDir);
    const selectedGroup = data.taskGroups?.find(group => group.id === groupId)
      || data.taskGroups?.find(group => group.id === inboxId);
    const plan = prepareImport(data, pack, { groupId: selectedGroup?.id || '', now });
    const owners = remapImportedContent(pack, plan, assets);
    const staged = await stageImportedAssets(userDataPath, plan.task.id, assets, owners);
    plan.task.sharedAssets = staged.index;
    plan.task.isExample = true;
    const knowledgeWorkspace = {
      ...data.knowledgeWorkspace,
      tabsByTask: { ...data.knowledgeWorkspace?.tabsByTask, [plan.task.id]: plan.tabs },
      lastByTask: { ...data.knowledgeWorkspace?.lastByTask, [plan.task.id]: plan.tabs[0] || '' },
    };
    let saved;
    try {
      saved = await write({
        ...data,
        tasks: [...(data.tasks || []), plan.task],
        knowledgeDocuments: [...(data.knowledgeDocuments || []), ...plan.documents],
        nodeStates: plan.nodeStates,
        knowledgeWorkspace,
        onboardingSeeded: true,
      });
    } catch (error) {
      await staged.abort().catch(() => {});
      throw error;
    }
    await staged.finish().catch(error => console.error('Example import journal cleanup failed', error.code));
    return {
      task: saved.tasks.find(task => task.id === plan.task.id),
      documents: plan.documents,
      nodeStates: saved.nodeStates,
      tabs: plan.tabs,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(error =>
      console.error('Example import staging cleanup failed', error.code));
  }
}

async function seedFreshWorkspaceIfNeeded({ userDataPath, appPath, verifyTaskWorkspace, writeTaskData, now }) {
  const existing = await verifyTaskWorkspace(userDataPath);
  if (existing) return { seeded: false, reason: 'existing-workspace' };
  try {
    await appendExample({
      userDataPath, appPath, now, groupId: inboxId,
      data: {
        taskGroups: [{ id: inboxId, title: '默认', order: 1 }],
        activeGroupId: 'group_all',
        taskFilter: 'active',
      },
      write: data => writeTaskData(userDataPath, data),
    });
    return { seeded: true };
  } catch (error) {
    // A failed first write must leave an empty profile retryable. Only remove
    // the asset root when it is empty after aborting this import.
    await fs.rmdir(path.join(userDataPath, ASSET_DIRECTORY)).catch(() => {});
    throw error;
  }
}

async function importDefaultExampleTask({ userDataPath, appPath, store, revision, groupId, now }) {
  return store.append(revision, (data, write) => appendExample({ userDataPath, appPath, data, write, groupId, now }));
}

module.exports = { readBundledExamplePackage, seedFreshWorkspaceIfNeeded, importDefaultExampleTask };
