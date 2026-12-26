const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createWorkbenchFiles, readWorkbenchFile } = require("../app/main/workbench-files.cjs");
const { resolveResource } = require("../app/main/knowledge-resources.cjs");

async function fixture(t) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-workbench-test-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test("direct open keeps paths and original content in the local file store and requires an edit grant", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "本机 #资料.markdown");
  const original = Buffer.from("\ufeff# 本机\r\n\r\n密码测试样本\r\n");
  await fs.writeFile(file, original);
  const store = createWorkbenchFiles(directory);
  const [opened, duplicate] = await Promise.all([store.approve(file), store.approve(file)]);
  assert.equal(opened.kind, "markdown");
  assert.equal(opened.id, duplicate.id);
  assert.equal(opened.content, "# 本机\n\n密码测试样本\n");
  assert.equal((await store.save(opened.id, "未经授权", opened.lastSavedHash)).code, "EDIT_REQUIRED");
  assert.deepEqual(await fs.readFile(file), original);
  const restarted = createWorkbenchFiles(directory);
  assert.deepEqual(await restarted.list(), [{ id: opened.id, title: path.basename(file), kind: "markdown", local: true }]);
  assert.equal(await fs.readFile(path.join(directory, "workbench-local-files.json"), "utf8").then(json => json.includes("密码测试样本")), false);
  assert.equal((await restarted.open(opened.id)).content, opened.content);
  const edit = await restarted.unlock(opened.id);
  assert.equal((await restarted.save(opened.id, "# 保存\n", edit.lastSavedHash)).success, true);
  assert.deepEqual(await fs.readFile(file), Buffer.from("\ufeff# 保存\r\n"));
  restarted.lock(opened.id);
  assert.equal((await restarted.save(opened.id, "禁止", edit.lastSavedHash)).code, "EDIT_REQUIRED");
});

test("local save detects external changes and preserves UTF-16 and legacy newline bytes", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "编码.txt");
  const encode = text => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]);
  await fs.writeFile(file, encode("旧内容\r"));
  const store = createWorkbenchFiles(directory);
  const opened = await store.approve(file);
  const edit = await store.unlock(opened.id);
  await fs.writeFile(file, encode("外部写入\r"));
  const conflict = await store.save(opened.id, "草稿\n", edit.lastSavedHash);
  assert.equal(conflict.code, "EXTERNAL_CHANGE");
  assert.equal(conflict.current.content, "外部写入\n");
  assert.deepEqual(await fs.readFile(file), encode("外部写入\r"));
  const renewed = await store.unlock(opened.id);
  assert.equal((await store.save(opened.id, "恢复草稿\n", renewed.lastSavedHash)).success, true);
  assert.deepEqual(await fs.readFile(file), encode("恢复草稿\r"));
});

test("undecodable bytes and changed links are protected while mixed newline bytes round-trip", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "source.js");
  const other = path.join(directory, "other.js");
  await fs.writeFile(file, Buffer.from([0xff, 0, 0xee]));
  assert.equal((await readWorkbenchFile(file)).editable, false);
  await fs.writeFile(file, "a\r\nb\nc\r");
  const store = createWorkbenchFiles(directory);
  const { id } = await store.approve(file);
  const mixed = await store.unlock(id);
  assert.equal(mixed.mixedLineEndings, true);
  assert.equal(mixed.content, "a\r\nb\nc\r");
  assert.equal((await store.save(id, mixed.content.replace("b", "中"), mixed.lastSavedHash)).success, true);
  assert.equal(await fs.readFile(file, "utf8"), "a\r\n中\nc\r");
  await fs.writeFile(other, "private");
  await fs.unlink(file);
  try { await fs.symlink(other, file); }
  catch (error) {
    if (process.platform === "win32" && error.code === "EPERM") return;
    throw error;
  }
  assert.equal((await store.open(id)).success, false);
  assert.equal(await fs.readFile(other, "utf8"), "private");
});

test("reference URLs keep web credentials out of persisted workbench addressing", () => {
  assert.throws(() => resolveResource("https://user:password@example.com/"), /登录凭据/);
  assert.equal(resolveResource("https://example.com/docs").kind, "web");
});

test("local search only reads approved text, skips missing references and drops forgotten grants", async t => {
  const directory = await fixture(t);
  const files = createWorkbenchFiles(directory);
  const file = path.join(directory, "Example.ts");
  await fs.writeFile(file, "const privateMarker = 1;");
  assert.deepEqual(await files.search("privateMarker"), []);
  const { id } = await files.approve(file);
  assert.deepEqual(await files.search("privatemarker"), [id]);
  assert.deepEqual(await files.search("EXAMPLE.ts"), [id]);
  assert.deepEqual(await files.search(path.basename(directory)), [id]);
  assert.equal((await files.save(id, "replace")).success, false);
  await fs.rename(file, file + ".bak");
  assert.deepEqual(await files.search("privateMarker"), []);
  await fs.rename(file + ".bak", file);
  await files.forget(id);
  assert.deepEqual(await createWorkbenchFiles(directory).catalog(), []);
  assert.deepEqual(await files.search("privateMarker"), []);
  assert.equal(await fs.readFile(file, "utf8"), "const privateMarker = 1;");
});
