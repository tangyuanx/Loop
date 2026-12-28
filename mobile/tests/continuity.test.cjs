const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { buildSync } = require("esbuild");
const { chromium } = require("playwright-core");
const { notionFixture } = require("../../tests/fixtures/notion-api.cjs");
const { synchronize } = require("../../shared/notion-sync/engine.cjs");
const { createRemote } = require("../../shared/notion-sync/remote.cjs");
const { createNotionApi } = require("../../shared/notion-sync/api.cjs");
const { normalizeTaskData } = require("../../app/main/storage.cjs");
const bundle = buildSync({
  absWorkingDir: path.resolve(__dirname, ".."), entryPoints: ["src/app.js"], bundle: true, write: false,
  inject: ["./src/globals.js"], define: { LOOP_OAUTH_ORIGIN: JSON.stringify("https://notion-fixture.invalid") },
  alias: { "node:crypto": "./src/crypto.js", "node:zlib": "./src/compression.js", "node:timers/promises": "./src/timers.js",
    "@capacitor/core": "./tests/native.js", "@capacitor/browser": "./tests/native.js",
    "@aparajita/capacitor-secure-storage": "./tests/native.js" },
}).outputFiles[0].text;

const button = (page, text) => page.getByRole("button", { name: text, exact: true });
async function device(browser, width, height, colorScheme, server, errors, native = true) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, colorScheme });
  page.setDefaultTimeout(14000);
  page.on("pageerror", error => errors.push(error.message));
  let stored;
  await page.exposeFunction("fixtureGet", () => stored || null);
  await page.exposeFunction("fixtureSet", (key, value) => { stored = value; });
  await page.exposeFunction("fixtureRemove", () => { stored = null; });
  await page.exposeFunction("loopFixtureRequest", async request => {
    const { pathname, search } = new URL(request.url);
    assert.equal(request.disableRedirects, true);
    const response = await fetch(new URL(server.base).origin + pathname + search, {
      method: request.method, headers: request.headers, body: JSON.stringify(request.data),
    });
    return { status: response.status, data: await response.json(), headers: Object.fromEntries(response.headers) };
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, "http://localhost");
    const asset = { "/": "index.html", "/app.css": "app.css", "/app.js": "app.js" }[url.pathname];
    if (!asset) return route.abort();
    if (native && asset === "app.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
    return route.fulfill({ path: path.resolve(__dirname, "../dist", asset) });
  });
  await page.goto("http://localhost/");
  await page.locator(".list").waitFor();
  return page;
}
async function bind(page) {
  await page.locator("#account").tap();
  await button(page, "使用 Notion 授权").tap();
  await page.getByRole("button", { name: /^Sandbox parent/ }).tap();
  await button(page, "保存快照并连接").tap();
  await button(page, "立即同步").waitFor();
}
async function check(page, name) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(await page.locator("button:visible").evaluateAll(els => els.filter(el =>
    el.offsetHeight < 44 || el.offsetWidth < 44).map(el => el.textContent)), []);
  if (process.env.LOOP_MOBILE_EVIDENCE) {
    await fs.mkdir(process.env.LOOP_MOBILE_EVIDENCE, { recursive: true });
    await page.screenshot({ path: path.join(process.env.LOOP_MOBILE_EVIDENCE, name + ".png") });
  }
}

test("offline capture, touch, restart, shared protocol round trip across phone, desktop and iPad", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LOOP_HEADLESS_SHELL });
  t.after(() => browser.close());
  const fixture = notionFixture(), server = await fixture.start();
  t.after(server.close);
  const errors = [];
  const local = await device(browser, 360, 800, "light", server, errors, false);
  await local.locator("#account").tap();
  await local.getByText(/未启用系统授权/).waitFor();
  await local.close();
  const phone = await device(browser, 390, 844, "light", server, errors);
  await button(phone, "记一下").tap();
  await phone.getByLabel("标题").fill("路上记下的线索");
  await phone.getByLabel("补充内容").fill("核对收件箱");
  await button(phone, "保存到本机").tap();
  await phone.getByRole("heading", { name: "路上记下的线索" }).waitFor();
  await phone.reload();
  await button(phone, "速记").tap();
  await phone.locator(".row").tap();
  await phone.getByLabel("下一步内容").fill("确认需求");
  await button(phone, "添加下一步").tap();
  await phone.locator(".detail").getByText("确认需求", {exact:true}).waitFor();
  await check(phone, "phone");
  assert.equal(fixture.calls.length, 0);
  await bind(phone);
  await button(phone, "立即同步").tap();
  await phone.locator("dialog [role=status]").filter({ hasText: /已上传 1 项/ }).waitFor();
  let data = normalizeTaskData({});
  const ledger = {};
  const desktop = () => synchronize({
    extended: true, read: async () => data, apply: async plan => { data = await plan(data) || data; },
    normalize: normalizeTaskData, ledger, persist: async () => {}, listConflicts: async () => [],
    preserveConflict: async record => { assert.ok(record.value.resolution, "desktop receives the completed decision"); },
    remote: createRemote(createNotionApi("fixture-token", { base: server.base, spacing: 0 })), parent: fixture.parentId,
  });
  await desktop();
  const task = data.tasks[0];
  assert.equal(task.continuation.target, "desktop");
  assert.equal(task.nodes[0].title, "确认需求");
  task.continuation = { target: "tablet", at: new Date().toISOString(), nodeId: task.nodes[0].id };
  task.title = "电脑整理后交给平板";
  data.taskTemplates = [{id:"action",title:"验收",nodes:[{title:"核对",children:[]}]}];
  await desktop();
  const pad = await device(browser, 1024, 768, "dark", server, errors);
  await bind(pad);
  await button(pad, "只接收").tap();
  await pad.locator("dialog [role=status]").filter({hasText:/接收 [1-9]/}).waitFor();
  await button(pad, "关闭").tap();
  await pad.locator(".row").first().tap();
  await pad.getByRole("heading", {name:"电脑整理后交给平板"}).waitFor();
  await pad.getByText("上次接续位置").waitFor();
  await check(pad, "ipad-dark");
  await button(pad, "写结论").tap();
  await pad.getByLabel("结论").fill("已核对附件与时间");
  await button(pad, "保存并交给电脑").tap();
  await pad.locator(".detail").getByText("已核对附件与时间").waitFor();
  await button(pad, "完成事项").tap();
  await pad.getByText(/还有 1 个节点未完成/).waitFor();
  await button(pad, "关闭").tap();
  await button(pad,"设为今日重点").tap();
  await button(pad,"移出今日重点").waitFor();
  await pad.locator("#account").tap();
  await button(pad, "立即同步").tap();
  await pad.locator("dialog [role=status]").filter({hasText:/已上传 [1-9]/}).waitFor();
  await desktop();
  assert.deepEqual(data.dayPlans[0].focus, [task.id]);
  assert.equal(data.tasks[0].conclusion, "已核对附件与时间");
  assert.equal(data.tasks[0].continuation.target, "desktop");
  assert.equal(data.tasks[0].status, "active");
  await button(pad, "关闭").tap();
  await button(pad, "写结论").tap();
  await pad.getByLabel("结论").fill("平板上的新结论");
  await button(pad, "保存结论").tap();
  await pad.locator(".detail").getByText("平板上的新结论").waitFor();
  data.tasks[0].conclusion = "桌面上的新结论";
  await desktop();
  await pad.locator("#account").tap();
  await button(pad, "立即同步").tap();
  await pad.getByRole("button", {name:/比较冲突版本/}).tap();
  await pad.locator("dialog").getByRole("button", {name:"电脑整理后交给平板"}).tap();
  await pad.getByRole("heading", {name:"比较冲突版本"}).waitFor();
  await check(pad, "conflict");
  await pad.locator("dialog article").filter({hasText:"平板上的新结论"}).getByRole("button", {name:/选择版本/}).tap();
  await button(pad,"确认并同步").tap();
  await pad.getByText(/已确认冲突结果/).waitFor({timeout:30000});
  assert.equal(await pad.getByRole("button",{name:/比较冲突版本/}).count(), 0);
  await desktop();
  assert.equal(data.tasks[0].conclusion, "平板上的新结论");
  assert.deepEqual(errors, []);
});

test("narrow phone and split layout preserve tree identity, neutral focus, search, and a local quick filing", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LOOP_HEADLESS_SHELL });
  t.after(() => browser.close());
  const errors = [];
  const page = await device(browser, 320, 568, "light", null, errors, false);
  await check(page, "small-today");
  await button(page, "任务").tap();
  await button(page, "新建事项").tap();
  await page.getByLabel("标题").fill("整理调研记录");
  await button(page, "保存到本机").tap();
  await page.getByRole("heading",{name:"整理调研记录"}).waitFor();
  for (const name of ["整理","核对"]) {
    const field = page.getByLabel("下一步内容");
    await field.fill(name);
    const styles = await field.evaluate(el => [el,el.parentElement].map(node => {
      const style = getComputedStyle(node);
      return [style.borderColor, style.boxShadow, style.outlineColor];
    }));
    for (const style of styles.flat()) for (const match of style.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
      const [,r,g,b] = match.map(Number);
      assert.ok(g < r+14 || g < b+14, "no green focus");
    }
    await button(page, "添加下一步").tap();
    await page.locator(".branch").filter({hasText:name}).first().waitFor();
  }
  const nodes = () => page.locator(".branch").evaluateAll(all => all.map(node => node.dataset.node));
  const before = await nodes();
  await page.locator(".branch .more").nth(1).tap();
  await button(page, "移为上一个节点的下级").tap();
  await page.locator(".branch").filter({hasText:"› 核对"}).waitFor();
  assert.deepEqual(await nodes(), before);
  await page.locator(".branch .more").nth(1).tap();
  await button(page, "移到上一级").tap();
  await page.locator("dialog").waitFor({state:"hidden"});
  await page.locator(".branch .more").nth(1).tap();
  await button(page, "上移").tap();
  await page.locator("dialog").waitFor({state:"hidden"});
  assert.deepEqual(await nodes(), before.slice().reverse());
  await button(page, "设为今日重点").tap();
  await button(page, "移出今日重点").waitFor();
  await button(page, "今日").tap();
  await page.locator(".row").waitFor();
  await check(page,"today-focus");
  await button(page, "记一下").tap();
  await page.getByLabel("标题").fill("补充一条线索");
  await button(page, "保存到本机").tap();
  await button(page, "编辑速记").tap();
  await page.getByLabel("补充内容").fill("路上补充");
  await button(page, "保存到本机").tap();
  await page.locator(".detail").getByText("路上补充").waitFor();
  await button(page, "归入已有处理流").tap();
  await button(page, "整理调研记录").tap();
  await page.locator(".branch").filter({hasText:"补充一条线索"}).waitFor();
  await page.setViewportSize({ width: 834, height: 1000 });
  await page.emulateMedia({colorScheme:"dark"});
  await page.reload();
  await button(page, "查找事项和笔记").tap();
  await page.getByLabel("搜索内容").fill("调研");
  await page.locator("#results button").tap();
  await page.locator(".branch").nth(2).waitFor();
  assert.deepEqual((await nodes()).slice(0,2),before.slice().reverse());
  await check(page,"tablet-local");
  await button(page,"速记").tap();
  await page.locator(".empty").waitFor();
  assert.equal(await page.locator(".row").count(),0);
  assert.deepEqual(errors,[]);
});

test("mobile credentials stay separate, inaccessible secure storage and wiped profiles fail closed", async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LOOP_HEADLESS_SHELL });
  t.after(() => browser.close());
  const fixture = notionFixture(), server = await fixture.start();
  t.after(server.close);
  const errors = [];
  const phone = await device(browser, 390, 844, "dark", server, errors);
  await bind(phone);
  await phone.reload();
  await phone.locator("#account").tap();
  await button(phone, "立即同步").waitFor();
  const before = fixture.calls.length;
  const clean = await phone.evaluate(async () => {
    const db = await new Promise(resolve => {
      const r = indexedDB.open("loop-continuity");
      r.onsuccess = () => resolve(r.result);
    });
    const all = await new Promise(resolve => {
      const r = db.transaction("records").objectStore("records").getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    return !/accessToken|refreshToken|fixture-token|verifier/.test(JSON.stringify(all));
  });
  assert.ok(clean);
  await phone.evaluate(() => window.fixtureRemove());
  await button(phone, "立即同步").tap();
  await phone.locator("dialog [role=status]").filter({ hasText: /系统凭证不可用/ }).waitFor();
  assert.equal(fixture.calls.length, before);
  await phone.reload();
  await bind(phone);
  const bound = fixture.calls.length;
  await phone.evaluate(async () => {
    const db = await new Promise(resolve => {
      const r = indexedDB.open("loop-continuity");
      r.onsuccess = () => resolve(r.result);
    });
    await new Promise(resolve => {
      const tx = db.transaction("records", "readwrite");
      tx.objectStore("records").clear();
      tx.oncomplete = resolve;
    });
    db.close();
  });
  await phone.reload();
  await phone.getByText(/本机工作区与原授权不匹配/).waitFor();
  await phone.locator("#account").tap();
  await button(phone, "使用 Notion 授权").waitFor();
  assert.equal(await button(phone, "立即同步").count(), 0);
  assert.equal(fixture.calls.length, bound);
  assert.deepEqual(errors, []);
});
