const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  chooseKnowledgeDirectory,
  moveKnowledgeDocument,
  readKnowledgeDocument,
  saveKnowledgeDocument,
} = require("../app/main/knowledge-file.cjs");
const { createKnowledgePathGate } = require("../app/main/knowledge-access.cjs");
const { dataFilePath, readTaskData, writeTaskData } = require("../app/main/storage.cjs");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loop-save-loc-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("knowledge path gate authorizes session, global default, task default, and bound note directories", async t => {
  const dir = await fixture(t);
  const globalDir = path.join(dir, "global-notes");
  const taskDir = path.join(dir, "task-notes");
  const boundDir = path.join(dir, "bound-notes");
  const sessionDir = path.join(dir, "session-notes");
  const unapprovedDir = path.join(dir, "private-other");
  for (const d of [globalDir, taskDir, boundDir, sessionDir, unapprovedDir]) {
    await fs.mkdir(d, { recursive: true });
  }
  const boundFile = path.join(boundDir, "existing.md");
  await fs.writeFile(boundFile, "# Existing\n");
  await writeTaskData(dir, {
    version: 2,
    tasks: [{ id: "task-1", title: "Task 1", nodes: [] }],
    knowledgeDocuments: [
      { id: "doc-1", title: "Existing", notes: "# Existing\n", knowledgeNote: { noteId: "doc-1", filePath: boundFile } },
    ],
    knowledgeWorkspace: { saveDirectoriesByTask: { "task-1": taskDir } },
    uiPreferences: { knowledgeDefaultSaveDir: globalDir },
  });

  const gate = createKnowledgePathGate({ userDataPath: dir, dataFilePath: dataFilePath(dir) });
  assert.equal(await gate.isDirectoryAllowed(globalDir), true);
  assert.equal(await gate.isDirectoryAllowed(taskDir), true);
  assert.equal(await gate.isDirectoryAllowed(boundDir), true);
  assert.equal(await gate.isDirectoryAllowed(sessionDir), false);
  assert.equal(await gate.isDirectoryAllowed(unapprovedDir), false);

  gate.approveDirectory(sessionDir);
  assert.equal(await gate.isDirectoryAllowed(sessionDir), true);
  assert.equal(await gate.isDirectoryAllowed(unapprovedDir), false);

  const restored = await readTaskData(dir);
  assert.equal(restored.uiPreferences.knowledgeDefaultSaveDir, globalDir);
});

test("chooseKnowledgeDirectory returns selected directory and handles cancellation", async t => {
  const dir = await fixture(t);
  const picked = await chooseKnowledgeDirectory({
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [dir] }) },
  });
  assert.equal(picked.success, true);
  assert.equal(picked.directory, path.resolve(dir));

  const canceled = await chooseKnowledgeDirectory({
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  });
  assert.equal(canceled.canceled, true);
});

test("saveKnowledgeDocument with createInDirectory writes unique filenames without overwriting", async t => {
  const dir = await fixture(t);
  const first = await saveKnowledgeDocument({
    createInDirectory: dir,
    suggestedName: "接口排查",
    content: "# 第一份\n",
  });
  assert.equal(first.success, true);
  assert.equal(first.filePath, path.join(dir, "接口排查.md"));
  assert.equal(await fs.readFile(first.filePath, "utf8"), "# 第一份\n");

  const second = await saveKnowledgeDocument({
    createInDirectory: dir,
    suggestedName: "接口排查",
    content: "# 第二份\n",
  });
  assert.equal(second.success, true);
  assert.equal(second.filePath, path.join(dir, "接口排查 (2).md"));
  assert.equal(await fs.readFile(first.filePath, "utf8"), "# 第一份\n");
  assert.equal(await fs.readFile(second.filePath, "utf8"), "# 第二份\n");
});

test("concurrent creates in the same directory cannot overwrite each other", async t => {
  const dir = await fixture(t);
  const results = await Promise.all(["one", "two"].map(content =>
    saveKnowledgeDocument({ createInDirectory: dir, title: "note.md", content })));
  assert.deepEqual(results.map(result => path.basename(result.filePath)).sort(), ["note (2).md", "note.md"]);
  assert.deepEqual(await Promise.all(results.map(result => fs.readFile(result.filePath, "utf8"))), ["one", "two"]);
});

test("a move protects source edits made in the picker and while the destination is written", async t => {
  const dir = await fixture(t);
  const sourceFilePath = path.join(dir, "source.md");
  const target = path.join(dir, "target.md");
  const original = await saveKnowledgeDocument({ filePath: sourceFilePath, content: "original" });
  const payload = { sourceFilePath, content: "draft", expectedLastSavedHash: original.lastSavedHash };
  const conflict = await moveKnowledgeDocument(payload, {
    dialog: { showSaveDialog: async () => {
      await fs.writeFile(sourceFilePath, "external change");
      return { filePath: target };
    } },
  });
  assert.equal(conflict.code, "EXTERNAL_CHANGE_REQUIRES_CONFIRMATION");
  assert.equal(await fs.readFile(sourceFilePath, "utf8"), "external change");
  await assert.rejects(fs.access(target), { code: "ENOENT" });

  await fs.writeFile(sourceFilePath, "original");
  const moved = await moveKnowledgeDocument(payload, {
    dialog: { showSaveDialog: async () => ({ filePath: target }) },
    fsOps: { rename: async (from, to) => {
      await fs.rename(from, to);
      await fs.writeFile(sourceFilePath, "late edit");
    } },
  });
  assert.equal(moved.success, true);
  assert.equal(moved.oldFileRemoved, false);
  assert.equal(await fs.readFile(target, "utf8"), "draft");
  assert.equal(await fs.readFile(sourceFilePath, "utf8"), "late edit");
});

test("moveKnowledgeDocument atomically relocates note + relative attachments and deletes old file", async t => {
  const dir = await fixture(t);
  const srcDir = path.join(dir, "src");
  const dstDir = path.join(dir, "dst");
  await fs.mkdir(path.join(srcDir, "attachments"), { recursive: true });
  await fs.mkdir(dstDir, { recursive: true });

  const srcFile = path.join(srcDir, "架构决策.md");
  const srcImg = path.join(srcDir, "attachments", "diagram.png");
  const content = "# 架构决策\n\n![架构图](./attachments/diagram.png)\n";
  await fs.writeFile(srcImg, "PNG_BYTES");
  const saved = await saveKnowledgeDocument({ filePath: srcFile, content });
  assert.equal(saved.success, true);

  const moved = await moveKnowledgeDocument({
    sourceFilePath: srcFile,
    targetDirectory: dstDir,
    suggestedName: "架构决策",
    content,
    expectedLastSavedHash: saved.lastSavedHash,
  });
  assert.equal(moved.success, true, moved.message);
  assert.equal(moved.operation, "move");
  assert.equal(moved.filePath, path.join(dstDir, "架构决策.md"));
  assert.equal(moved.previousFilePath, srcFile);
  assert.equal(moved.oldFileRemoved, true);
  assert.equal(await fs.readFile(moved.filePath, "utf8"), content);
  assert.equal(await fs.readFile(path.join(dstDir, "attachments", "diagram.png"), "utf8"), "PNG_BYTES");
  await assert.rejects(fs.access(srcFile));
});

test("moveKnowledgeDocument guards against same location, duplicate binding, and external change", async t => {
  const dir = await fixture(t);
  const srcDir = path.join(dir, "src");
  const dstDir = path.join(dir, "dst");
  await fs.mkdir(srcDir, { recursive: true });
  await fs.mkdir(dstDir, { recursive: true });

  const srcFile = path.join(srcDir, "note.md");
  await fs.writeFile(srcFile, "# v1\n");
  const baseline = await readKnowledgeDocument(srcFile);

  const same = await moveKnowledgeDocument({
    sourceFilePath: srcFile,
    targetDirectory: srcDir,
    content: "# v1\n",
    expectedLastSavedHash: baseline.lastSavedHash,
  });
  assert.equal(same.success, false);
  assert.equal(same.code, "SAME_LOCATION");

  const dupTarget = path.join(dstDir, "bound-other.md");
  const dup = await moveKnowledgeDocument({
    sourceFilePath: srcFile,
    content: "# v1\n",
    expectedLastSavedHash: baseline.lastSavedHash,
    boundPaths: [dupTarget],
  }, {
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: dupTarget }) },
  });
  assert.equal(dup.success, false);
  assert.equal(dup.code, "DUPLICATE_BINDING");

  await fs.writeFile(srcFile, "# external edit\n");
  const conflict = await moveKnowledgeDocument({
    sourceFilePath: srcFile,
    targetDirectory: dstDir,
    content: "# local edit\n",
    expectedLastSavedHash: baseline.lastSavedHash,
  });
  assert.equal(conflict.success, false);
  assert.equal(conflict.code, "EXTERNAL_CHANGE_REQUIRES_CONFIRMATION");
  assert.equal(await fs.readFile(srcFile, "utf8"), "# external edit\n");
  await assert.rejects(fs.access(path.join(dstDir, "note.md")));
});
