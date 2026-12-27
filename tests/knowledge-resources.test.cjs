const test=require('node:test'),assert=require('node:assert/strict');
const {resolveResource,destinations}=require('../app/main/knowledge-resources.cjs');
const {normalizeTaskData}=require('../app/main/storage.cjs');
test('resource paths preserve encoded hash, Chinese/space, Windows drive and relative anchors',()=>{
 assert.equal(resolveResource('./代码%20文件.c#section','/notes/source.md','darwin').filePath,'/notes/代码 文件.c');
 assert.equal(resolveResource('./a%23b.md#section','/notes/source.md','darwin').filePath,'/notes/a#b.md');
 assert.equal(resolveResource('../src/main.c','D:\\notes\\source.md','win32').filePath,'D:\\src\\main.c');
 assert.equal(resolveResource('file:///D:/notes/%E4%B8%AD%20a.md','','win32').filePath,'D:\\notes\\中 a.md');
 assert.throws(()=>resolveResource('D:\\notes\\a.md','','darwin'),/Windows/);
 assert.throws(()=>resolveResource('./a.c'),/先保存/);
 for(const href of ['javascript:alert(1)','data:text/html,test','vbscript:test'])assert.throws(()=>resolveResource(href),/不支持/);
});
test('link authorization excludes code/images and handles balanced paths/angle spaces',()=>{
 assert.deepEqual(destinations('`[隐藏](./secret.c)`\n![图片](./pic.png)\n[代码](<./代码 文件.c>)\n[括号](./a(b).c)\n```\n[隐藏](./secret2.c)\n```'),['./代码 文件.c','./a(b).c']);
 assert.equal(resolveResource('/tmp/a.js').kind,'code');assert.equal(resolveResource('/tmp/a.js').canExternal,false);
 assert.equal(resolveResource('/tmp/a.exe').canExternal,false);assert.equal(resolveResource('/tmp/a.docx').canExternal,true);
});
test('node states and shared resource preference survive desktop normalization without changing completion semantics',()=>{
 const data=normalizeTaskData({nodeStates:[{id:'custom_wait',name:'等待中',color:'#847c55'}],knowledgeWorkspace:{resourceOpenMode:'external'},tasks:[{id:'a',nodes:[{id:'n',status:'custom_wait'}]}]});
 assert.equal(data.tasks[0].nodes[0].status,'custom_wait');assert.equal(data.nodeStates[0].name,'等待中');assert.equal(data.knowledgeWorkspace.resourceOpenMode,'external');
 assert.equal(normalizeTaskData({}).knowledgeWorkspace.resourceOpenMode,'internal');
});

const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { registerKnowledgeResources } = require("../app/main/knowledge-resources.cjs");
const { createWorkbenchFiles } = require("../app/main/workbench-files.cjs");

function nativeResourceFixture(t, options = {}) {
  const handlers = new Map();
  const notifications = [];
  const children = new Set();
  const loads = [];
  const partition = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
    webRequest: { onBeforeRequest() {} },
  });
  const webContents = { mainFrame: {}, send(_channel, state) { notifications.push(state); } };
  const win = Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => false, getContentBounds: () => ({ width: 800, height: 600 }),
    contentView: { addChildView: view => children.add(view), removeChildView: view => children.delete(view) },
  });
  class View {
    constructor() {
      this.webContents = Object.assign(new EventEmitter(), {
        session: partition, isDestroyed: () => this.destroyed === true,
        close: () => { this.destroyed = true; },
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        setWindowOpenHandler() {},
        loadURL: href => { loads.push({ view: this, href }); return Promise.resolve(); },
      });
    }
    setVisible(visible) { this.visible = visible; }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const server = registerKnowledgeResources({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    WebContentsView: View, getWindow: () => win, userData: "/fixture", session: { fromPartition: () => partition }, ...options,
  });
  t.after(() => server.closeAll());
  const sender = { sender: webContents, senderFrame: webContents.mainFrame };
  const invoke = (name, payload, event = sender) => handlers.get("knowledge-resource:" + name)(event, payload);
  return { invoke, children, loads, notifications, partition };
}

test("PDF navigation accepts the approved document and built-in viewer, and failures settle only their own view", async t => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-pdf-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "中文 文件 #é.pdf");
  await fs.writeFile(file, "%PDF-1.4");
  const { invoke, loads, notifications, partition } = nativeResourceFixture(t, { userData: directory });
  const open = () => invoke("dropped-local", { paths: [file] });
  const [first] = await open();
  const { view, href } = loads[0];
  const viewer = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";
  const documentUrl = new URL(href);
  documentUrl.pathname = decodeURIComponent(documentUrl.pathname).normalize("NFD").replace("#", "%23");
  const check = (name, url) => {
    let blocked = false;
    view.webContents.emit(name, { url, preventDefault() { blocked = true; } });
    return blocked;
  };
  assert.equal(check("will-navigate", documentUrl.href), false);
  assert.equal(check("will-redirect", viewer), false);
  const frames = [{ url: href }, { url: viewer }];
  view.webContents.mainFrame = { framesInSubtree: frames };
  view.webContents.emit("did-frame-finish-load");
  assert.equal(notifications.at(-1).status, "loading");
  frames.push({ url: documentUrl.href });
  view.webContents.emit("did-frame-finish-load");
  assert.equal(notifications.at(-1).status, "ready");
  assert.equal(check("will-navigate", "file:///other.pdf"), true);
  assert.equal(check("will-frame-navigate", "chrome-extension://other/index.html"), true);
  await invoke("close", { id: first.viewId });
  const [second] = await open();
  const next = loads[1].view;
  let canceled = false;
  partition.emit("will-download", { preventDefault() { canceled = true; } }, {}, next.webContents);
  assert.equal(canceled, true);
  assert.equal(notifications.at(-1).id, second.viewId);
  assert.equal(notifications.at(-1).status, "failed");
  assert.match(notifications.at(-1).message, /下载/);
  assert.equal(next.visible, false);
  next.webContents.mainFrame = { framesInSubtree: frames };
  next.webContents.emit("did-frame-finish-load");
  assert.equal(notifications.at(-1).status, "failed");
  await invoke("close", { id: second.viewId });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await open();
  t.mock.timers.tick(20_000);
  assert.equal(notifications.at(-1).status, "failed");
  assert.match(notifications.at(-1).message, /超时/);
});

test("opening a local relative link requires a live approved Markdown source and a persisted link", async t => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-resource-link-")));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const reference = path.join(directory, "references");
  await fs.mkdir(reference);
  const source = path.join(reference, "source.md");
  const target = path.join(reference, "target.md");
  await fs.writeFile(source, "[Open](./target.md)\n\n`[Not a link](./other.md)`");
  await fs.writeFile(target, "# Fixture target");
  await fs.writeFile(path.join(reference, "other.md"), "# Unlisted fixture");
  const registry = createWorkbenchFiles(directory);
  const approved = await registry.approve(source);
  const { invoke } = nativeResourceFixture(t, { userData: directory });
  const open = (href, id = approved.id) => invoke("open-local-link", { id, href });
  const rejectedFrame = await invoke("open-local-link", { id: approved.id, href: "./target.md" }, { sender: {}, senderFrame: {} });
  assert.equal(rejectedFrame.success, false);
  assert.match(rejectedFrame.message, /来源无效/);
  assert.equal((await open("./other.md")).success, false);
  assert.equal((await open("./target.md", "local_missing")).success, false);
  const opened = await open("./target.md");
  assert.equal(opened.success, true);
  assert.equal(opened.title, "target.md");
  assert.equal(opened.content, "# Fixture target");
  assert.equal(opened.filePath, undefined);
  const denied = await invoke("save-local", { id: opened.id, content: "Changed", expected: opened.lastSavedHash });
  assert.equal(denied.code, "EDIT_REQUIRED");
  await fs.writeFile(source, "The link was removed on disk.");
  assert.equal((await open("./target.md")).success, false);
  assert.deepEqual((await invoke("list-local")).items.map(item => item.title), ["source.md", "target.md"]);
  assert.equal(await fs.readFile(target, "utf8"), "# Fixture target");
});

test("native resource LRU preserves covered panes and restores the latest accepted URL", async t => {
  const { invoke, children, loads, notifications } = nativeResourceFixture(t, { maxNativeViews: 3 });
  const open = name => invoke("open", { href: "https://example.invalid/" + name });
  const bounds = { x: 0, y: 0, width: 300, height: 300 };
  const first = await open("first");
  const second = await open("second");
  const third = await open("third");
  const [firstView, secondView, thirdView] = [...children];
  await invoke("show", { views: [{ id: first.id, bounds }, { id: second.id }] });
  assert.equal(firstView.visible, true);
  assert.equal(secondView.visible, false);
  thirdView.webContents.emit("did-navigate", {}, "https://example.invalid/after-redirect", 200);
  thirdView.webContents.emit("did-navigate", {}, "https://name:secret@example.invalid/invalid", 200);
  await open("fourth");
  assert.equal(children.size, 3);
  assert.equal(children.has(thirdView), false);
  assert.equal(children.has(firstView), true);
  assert.equal(children.has(secondView), true);
  assert.equal(notifications.findLast(change => change.id === third.id).status, "sleeping");
  const count = notifications.length;
  thirdView.webContents.emit("did-finish-load");
  thirdView.webContents.emit("did-navigate", {}, "https://example.invalid/obsolete", 200);
  assert.equal(notifications.length, count);
  await invoke("show", { id: third.id, bounds });
  assert.equal(loads.at(-1).href, "https://example.invalid/after-redirect");
  assert.equal(loads.at(-1).view.visible, true);
  await invoke("close", { id: third.id });
  assert.equal(children.has(loads.at(-1).view), false);
  await invoke("show", { id: third.id, bounds });
  assert.equal(loads.at(-1).href, "https://example.invalid/after-redirect");
  assert.equal(children.has(loads.at(-1).view), false, "a closed resource cannot mount again");
});

test("idle native views expire while an obscured active view remains mounted", async t => {
  const { invoke, children, loads, notifications } = nativeResourceFixture(t, { nativeViewIdleMs: 30 });
  const first = await invoke("open", { href: "https://example.invalid/first" });
  const second = await invoke("open", { href: "https://example.invalid/second" });
  const [firstView, secondView] = [...children];
  await invoke("show", { id: first.id });
  await delay(55);
  assert.deepEqual([...children], [firstView]);
  assert.equal(notifications.findLast(change => change.id === second.id).status, "sleeping");
  assert.equal(firstView.visible, false);
  await invoke("show", { id: first.id, bounds: { x: 0, y: 0, width: 100, height: 100 } });
  assert.equal(firstView.visible, true);
  assert.equal(loads.length, 2, "closing a transient cover does not reload the page");
  await invoke("show", { id: second.id, bounds: { x: 0, y: 0, width: 100, height: 100 } });
  assert.equal(loads.length, 3);
  assert.notEqual(loads.at(-1).view, secondView);
  await delay(55);
  assert.deepEqual([...children], [loads.at(-1).view]);
});
