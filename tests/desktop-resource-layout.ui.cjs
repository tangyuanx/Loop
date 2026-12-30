const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const os = require("node:os");
const { captureHiddenPage, launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

process.env.LOOP_UI_TEST_HIDDEN = "1";
const evidence = path.resolve(process.env.LOOP_LAYOUT_EVIDENCE || ".local-review/desktop-resource-layout");
const noteId = "fixture-note";
const noteTitle = "窗口层级调研 · 置顶与穿透方案";
const localTitle = "本机架构记录.md";
const pdfTitle = "设计规格说明.pdf";
const clock = new Date(2026, 11, 25, 12);
const mainTask = task("materials", {
  title: "浮窗置顶与鼠标穿透调研",
  description: "从旧版升级后，今日浮窗有时会被其他窗口盖住。全屏切换或重启也可能影响窗口层级，需记录两个平台首次启动时的实际表现。",
  hypothesis: "重新应用置顶状态前，先用新装与覆盖升级两套独立资料复现。比对窗口创建顺序、层级参数、焦点切换与最小化后的恢复。",
  conclusion: "使用任务资料完成记录，保留处理流的父子关系与原始结论。",
  knowledgeNoteIds: [noteId],
  nodes: [{
    id: "parent", title: "复现窗口层级变化", status: "todo", children: [
      { id: "child", title: "核对浮窗焦点与穿透", status: "todo", note: "本节点记录保留在任务中。" },
    ],
  }, ...Array.from({ length: 30 }, (_, i) => ({ id: "other-" + i, title: "复核路径 " + (i + 1), status: "todo" }))],
});
const emptyTask = task("empty", { title: "零资料对照任务", description: mainTask.description, hypothesis: mainTask.hypothesis, conclusion: mainTask.conclusion });
const linkedNotes = Array.from({ length: 9 }, (_, i) => ({
  id: "linked-" + i, title: "第 " + (i + 1) + " 轮多平台窗口层级与鼠标穿透验收记录", notes: "独立验证记录。",
}));
const blockedTask = task("blocked", {
  title: "核对多平台窗口层级与鼠标穿透方案，复查重新启动和切换全屏前后的任务状态与交付清单",
  tags: { blocked: true }, blockedReason: "等待窗口层级与穿透方案的完整复查结果",
  blockedFollowUpAt: "2026-12-31", blockedFollowUpTime: "16:30", conclusion: mainTask.conclusion,
  knowledgeNoteIds: linkedNotes.map(note => note.id),
});
const documents = [
  { id: noteId, title: noteTitle, creatorTaskId: mainTask.id,
    notes: [
      "先对照系统窗口层级和首次启动时的交互，再核对速记、隐私提示与保存回执。",
      "## 当前判断",
      "分别记录首次启动、快速切换工作区和从最小化恢复后的表现，再检查窗口层级。",
      "| 场景 | 观察项 | 复查路径 |\n| --- | --- | --- |\n| 首次启动 | 窗口层级 | 独立测试资料 |\n| 返回任务 | 原节点与滚动 | 顶栏后退 |\n| 速览网页 | 弹层遮挡 | 添加关联资料 |",
      "## 验证路径",
      "- [x] 核对原生网页视图在弹层下方隐藏。\n- [x] 使用隔离工作区记录。\n- [ ] 完成双平台安装包验收。",
      "[[note:other|跳转到其他工作记录]]",
    ].join("\n\n") },
  { id: "existing", title: "跨平台验收记录", notes: "保留已有笔记正文。" },
  { id: "other", title: "其他工作记录", notes: "第二份可分屏笔记。" },
  ...linkedNotes,
];
const measure = {
  window: ".app", nav: ".navigation", top: ".topbar", work: ".workspace", index: ".resource-index", tabs: ".resource-tabstrip",
  tabbar: ".resource-tabbar", paper: ".resource-reader .knowledge-page", brief: ".brief21-docked",
  briefRows: ".brief21-docked > .brief-rows", materials: ".brief21-docked > .task-material-row",
  firstChip: ".task-material-chip", flowTabs: ".tabs-bar", add: ".resource-add-popover",
  preview: ".task-unified-workbench", previewBar: ".task-unified-tabbar", webBar: ".task-unified-workbench .resource-browser-bar",
  footer: ".nav-bottom", date: ".nav-footer-date", share: ".ws-title-row .task-menu-action",
};
const delayFrame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function geometry(page) {
  return page.evaluate(selectors => Object.fromEntries(Object.entries(selectors).map(([key, selector]) => {
    const element = document.querySelector(selector);
    if (!element?.getClientRects().length) return [key, null];
    const { x, y, width, height } = element.getBoundingClientRect();
    return [key, { x, y, width, height }];
  })), measure);
}

async function checkTaskHeader(page) {
  const header = await page.locator(".ws-task-head").evaluate(head => {
    const button = head.querySelector(".ws-title-complete");
    const box = button.getBoundingClientRect();
    const title = head.querySelector(".task-title");
    const text = title.querySelector(".title-edit > span").getBoundingClientRect();
    const line = parseFloat(getComputedStyle(title).lineHeight);
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    const row = head.querySelector(".task-material-row");
    const chips = [...row.querySelectorAll(".task-material-chip")];
    const ellipsis = el => el.scrollWidth > el.clientWidth && el.clientWidth > 0 &&
      getComputedStyle(el).textOverflow === "ellipsis" && getComputedStyle(el).overflowX === "hidden";
    return {
      wrappedTitle: text.height > line, gap: title.getBoundingClientRect().left - box.right,
      firstLineOffset: y - (text.top + line / 2), width: box.width, height: box.height,
      hits: [[0, 0], [-8, 0], [8, 0], [0, -8], [0, 8]].every(([dx, dy]) =>
        document.elementFromPoint(x + dx, y + dy)?.closest("button") === button),
      overflow: [head, head.querySelector(".brief-h"), row].map(el => el.scrollWidth - el.clientWidth),
      contextEllipsis: ellipsis(row.querySelector(":scope > .pd-context")),
      chips: chips.length, namesEllipsized: chips.every(chip => ellipsis(chip.querySelector("button > span"))),
      lines: new Set(chips.map(chip => chip.offsetTop)).size,
    };
  });
  const details = JSON.stringify(header);
  assert.ok(header.wrappedTitle && Math.abs(header.firstLineOffset) <= 1, details);
  assert.ok(header.gap >= 8 && header.gap <= 10, details);
  assert.ok(header.width >= 20 && header.height >= 20 && header.hits, details);
  assert.ok(header.overflow.every(delta => delta <= 0), details);
  assert.equal(header.chips, linkedNotes.length);
  assert.ok(header.contextEllipsis && header.namesEllipsized && header.lines > 1, details);
  return header;
}

async function verifyNeutral(field) {
  const appearance = () => field.evaluate(input => [input, input.parentElement].map(element => {
    const css = getComputedStyle(element);
    const borders = ["Top", "Right", "Bottom", "Left"].filter(side => parseFloat(css["border" + side + "Width"]) > 0);
    return { background: css.backgroundColor, shadow: css.boxShadow,
      outline: css.outlineStyle === "none" ? "" : css.outlineColor,
      border: borders.map(side => css["border" + side + "Color"]).join(" ") };
  }));
  await field.blur();
  const idle = await appearance();
  await field.hover();
  const hover = await appearance();
  await field.focus();
  const focus = await appearance();
  assert.equal(idle[0].background, "rgba(0, 0, 0, 0)", "the inner input is transparent");
  assert.deepEqual(idle.map(skin => skin.background), hover.map(skin => skin.background));
  assert.deepEqual(idle.map(skin => skin.background), focus.map(skin => skin.background));
  assert.equal(focus[0].shadow, "none");
  assert.match(focus[1].shadow, /0px 0px 0px 1px inset/);
  for (const state of [idle, hover, focus]) {
    for (const { border, outline, shadow } of state) {
      for (const color of [border, outline, shadow].join(" ").matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
        const [, r, g, b] = color.map(Number);
        assert.ok(g <= Math.max(r, b) + 6, "inputs and their containers have neutral edges");
      }
    }
  }
  await field.blur();
}

async function run() {
  await fs.mkdir(evidence, { recursive: true });
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" });
    response.end(`<!doctype html><meta charset="utf-8"><title>同步与恢复参考</title>
      <main style="font:14px system-ui;margin:32px"><h1>同步与恢复参考</h1><p>此页面由本机测试服务器提供。</p>
      <p>离线访问、保存与恢复。</p></main>
      <script>window.runtime = [typeof require, typeof process, typeof window.personalTaskTrack];</script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${server.address().port}/reference`;
  const data = { activeTaskId: mainTask.id, knownEmpty: true, theme: "light", sidebarWidth: 318,
    uiPreferences: { lastSeenAppVersion: require("../package.json").version },
    tasks: [mainTask, emptyTask, blockedTask], knowledgeDocuments: documents };
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-desktop-resource-layout-")));
  let run;
  let closed = false;
  const report = { checks: [], metrics: {}, runtimes: [], nativeViews: {}, boundaries: {}, narrowLayout: {} };
  const pass = label => { report.checks.push(label); console.log("PASS " + label); };
  try {
    run = await launchRepository(data, "desktop-resource-layout", "", [], { profile });
    const { page, app } = run;
    report.runtimes.push(run.runtime);
    const file = path.join(profile, localTitle);
    const pdf = path.join(profile, pdfTitle);
    await fs.writeFile(file, "# 架构记录\n\n本机文件 fixture。\n");
    // Minimal PDF for the local chip type. Full PDF rendering is guarded by
    // resource-workbench.ui.cjs and its native PDF content assertion.
    await fs.writeFile(pdf, "%PDF-1.4\n%%EOF\n");
    await app.evaluate(({ dialog }, files) => {
      // This fixture substitutes only the OS chooser result. Production
      // authorization, read, unlock, save and import still run through IPC.
      const pending = [...files];
      dialog.showOpenDialog = async () => {
        if (!pending.length) throw new Error("Unexpected native chooser request");
        return { canceled: false, filePaths: [pending.shift()] };
      };
    }, [file, pdf]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.setFixedTime(clock);
    await page.evaluate(() => render());
    const control = (action, scope = page) => scope.locator(`[data-resource-action="${action}"]`);
    const add = page.locator('.task-work-area [data-resource-action="task-add"], .task-unified-tabbar [data-resource-action="task-add"]').first();
    const popup = page.getByRole("dialog", { name: "添加关联资料", exact: true });
    const buttons = page.locator(".task-material-row [data-resource-action='quick-open']");
    const row = page.locator(".task-material-row");
    const quick = page.locator(".task-unified-workbench");
    const taskTabbar = page.locator(".task-unified-tabbar");
    const date = page.locator(".nav-footer-date");
    const settings = page.locator('.nav-bottom [data-action="toggle-settings"]');
    const back = page.getByRole("button", { name: "后退", exact: true });
    const forward = page.getByRole("button", { name: "前进", exact: true });
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    const more = page.locator(".ws-title-row .task-menu-action");
    const work = page.getByRole("region", { name: "知识笔记工作台", exact: true });
    const canvas = work.locator(".resource-canvas");
    const selectTask = async id => {
      await page.locator(`.task-select[data-task-id="${id}"]`).click();
      await page.locator(`.workspace[data-task-id="${id}"]`).waitFor();
    };
    const openChip = title => buttons.filter({ hasText: title }).click();
    const closeQuick = () => taskTabbar.locator('[data-resource-action="task-tab-select"][data-key="flow"]').click();
    const clickQuickMenu = async action => {
      await control("note-menu", quick).first().click();
      await page.locator(`.resource-menu [data-resource-action="${action}"]`).first().click();
    };
    const shot = async (name, extra = false) => {
      await page.waitForFunction(() => document.fonts.ready.then(() => true));
      await delayFrame(page);
      report.metrics[name] = await geometry(page);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + " fits the viewport without horizontal scrolling");
      await captureHiddenPage(app, path.join(evidence, name + ".png"));
      if (extra) {
        const native = await app.evaluate(async ({ BrowserWindow }, address) => {
          const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith("/app/renderer/index.html"));
          const view = main.contentView.children.find(view => view.webContents?.getURL() === address && view.getVisible());
          if (!view) return null;
          const image = await view.webContents.capturePage(undefined, { stayHidden: true });
          return { bounds: view.getBounds(), data: image.toPNG().toString("base64"),
            runtime: await view.webContents.executeJavaScript("window.runtime") };
        }, address);
        assert.ok(native?.data, "quick web is rendered in a real Electron WebContentsView");
        assert.deepEqual(native.runtime, ["undefined", "undefined", "undefined"]);
        report.nativeViews[name] = native.bounds;
        await fs.writeFile(path.join(evidence, name + "-native.png"), Buffer.from(native.data, "base64"));
      }
    };
    const layout = async (width, height) => {
      const result = await resizeRepositoryWindow(app, page, width, height);
      assert.deepEqual(result.viewport, [width, height]);
    };
    const update = status => page.evaluate(status => {
      appUpdateState = normalizeAppUpdateState({ status, supported: true, version: "9.9.9", percent: 42,
        activePrompt: false, errorCode: status === "error" ? "CHECK_FAILED" : "" });
      refreshUpdateSurfaces();
    }, status);
    const activateBrief = async () => {
      const toggle = page.locator("[data-brief21-toggle]");
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
    };
    const resetFlowScroll = async () => {
      await delayFrame(page);
      await page.locator("[data-processing-flow-scroll]").evaluate(element => { element.scrollTop = 0; });
    };

    await layout(1361, 820);
    await page.locator(".navigation").getByRole("button", { name: "知识笔记", exact: true }).click();
    const strip = page.getByRole("tablist", { name: "资料页签", exact: true });
    const scrollTabsTo = async (end, faded) => {
      await strip.evaluate((element, end) => { element.scrollLeft = end ? element.scrollWidth : 0; }, end);
      // The scroll event updates the mask separately from the scroll offset.
      await page.waitForFunction(({ end, faded }) => {
        const element = document.querySelector(".resource-tabstrip");
        if (!element) return false;
        const atEdge = end ? element.scrollWidth - element.clientWidth - element.scrollLeft <= 1 : element.scrollLeft === 0;
        const mask = getComputedStyle(element).maskImage;
        return atEdge && (faded ? mask.startsWith("linear-gradient(") : mask === "none");
      }, { end, faded });
    };
    await strip.waitFor();
    await strip.getByRole("tab", { name: "起始页", selected: true }).waitFor();
    await strip.getByRole("button", { name: "关闭 起始页" }).click();
    assert.equal(await strip.getByRole("tab").count(), 0);
    await control("index", page.locator(".topbar")).click();
    await control("new-tab", page.locator(".topbar")).click();
    const newTab = strip.getByRole("tab", { name: "未命名", exact: true });
    assert.ok(await newTab.evaluate(button => {
      const tab = button.closest(".resource-tab").getBoundingClientRect();
      const bar = button.closest('[role="tablist"]').getBoundingClientRect();
      return tab.left > bar.left && tab.right < bar.right;
    }), "a single knowledge tab has room for both edges");
    await newTab.dblclick();
    const heading = work.getByRole("textbox", { name: "笔记标题", exact: true });
    assert.equal(await heading.evaluate(input => input === document.activeElement), true);
    await heading.fill("页签改名验证");
    await heading.press("Enter");
    await strip.getByRole("tab", { name: "页签改名验证", exact: true }).waitFor();
    await layout(1024, 720);
    assert.equal(await strip.evaluate(element => element.scrollWidth <= element.clientWidth), true);
    assert.equal(await strip.evaluate(element => getComputedStyle(element).maskImage), "none");
    await page.locator(".topbar").getByRole("button", { name: "关闭 页签改名验证", exact: true }).click();
    assert.equal(await strip.getByRole("tab").count(), 0);
    await page.locator('.navigation [data-value="active"]').click();
    await layout(1361, 820);
    pass("blank knowledge workbench, direct plus, single-tab rename and close");

    await selectTask(emptyTask.id);
    assert.equal(await row.count(), 0, "empty task does not mount a materials row");
    assert.equal(await control("task-add").count(), 1);
    assert.ok(await add.evaluate(button => Boolean(button.closest(".brief-h"))));
    await add.click();
    await popup.waitFor();
    await popup.getByRole("button", { name: "新建", exact: true }).click();
    const quickEditor = quick.locator(".kn-tiptap-content");
    await quickEditor.waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains("kn-tiptap-content"));
    await quickEditor.fill("无标题速记草稿 · 实际落盘");
    await page.waitForFunction(() => {
      const note = resourceWorkbenchNote();
      return note && note.notes.includes("无标题速记草稿 · 实际落盘");
    });
    const createdKey = await page.evaluate(() => resourceVisibleKey());
    assert.ok(createdKey.startsWith("note:"));
    assert.equal(await page.locator(".app.list-collapsed").count(), 1, "task list auto-collapses for unified note canvas");
    await closeQuick();
    await activateBrief();
    await row.getByRole("button", { name: "解除关联 未命名", exact: true }).focus();
    await page.keyboard.press("Enter");
    await row.waitFor({ state: "detached" });
    const stored = await page.evaluate(() => personalTaskTrack.storage.read());
    assert.equal(stored.knowledgeDocuments.find(note => note.id === createdKey.slice(5))?.notes.trim(), "无标题速记草稿 · 实际落盘");
    assert.ok(!stored.tasks.find(task => task.id === "empty").knowledgeNoteIds.includes(createdKey.slice(5)));
    pass("empty slot, blank creation, body focus, persisted quick edit and non-destructive unlink");

    await selectTask(mainTask.id);
    await activateBrief();
    await activateBrief();
    await control("task-add", row).click();
    await popup.locator("#resource-add-filter").fill("跨平台");
    assert.equal(await popup.locator(".resource-add-results > button").count(), 1);
    await popup.getByRole("button", { name: /跨平台验收记录/ }).click();
    await quickEditor.getByText("保留已有笔记正文。").waitFor();
    const taskList = page.locator(".task-list-pane");
    assert.equal(await page.locator(".app.list-collapsed").count(), 1, "unified note canvas auto-collapses list");
    await page.getByRole("button", { name: "展开任务列表", exact: true }).click();
    await taskList.waitFor();
    await taskList.getByRole("button", { name: "收起任务列表", exact: true }).click();
    await taskList.waitFor({ state: "hidden" });
    await closeQuick();
    assert.equal(await taskList.isVisible(), false, "returning to flow respects the last manual list choice");
    await page.getByRole("button", { name: "展开任务列表", exact: true }).click();
    await taskList.waitFor();
    await row.getByRole("button", { name: "解除关联 跨平台验收记录", exact: true }).focus();
    await page.keyboard.press("Enter");
    await buttons.filter({ hasText: "跨平台验收记录" }).waitFor({ state: "detached" });
    pass("filter and attach existing note, list toggle, automatic restore and unlink");

    await control("task-add", row).click();
    await control("task-file", popup).click();
    await quick.locator(".kn-reading").getByText("本机文件 fixture。").waitFor();
    assert.equal(await quick.locator(".kn-reading").isVisible(), true);
    await control("unlock", quick).click();
    await quick.locator(".kn-tiptap-content").waitFor();
    await control("file-lock", quick).click();
    await quick.locator(".kn-reading").waitFor();
    assert.match(await fs.readFile(file, "utf8"), /本机文件 fixture/);
    await closeQuick();
    await layout(1361, 820);
    await control("task-add", row).click();
    await control("task-file", popup).click();
    await quick.waitFor();
    await closeQuick();
    await page.locator(".task-material-chip[data-resource-kind='pdf']").waitFor();
    await control("task-add", row).click();
    const url = popup.locator("#resource-add-web");
    await url.fill("https://user:password@invalid.test/");
    await url.press("Enter");
    await popup.getByRole("alert").filter({ visible: true }).waitFor();
    await url.fill(address);
    await url.press("Enter");
    await page.waitForFunction(() => resourceDescriptor(resourceVisibleKey())?.status === "ready");
    await closeQuick();
    await openChip(noteTitle);
    await quickEditor.waitFor();
    await closeQuick();
    pass("native chooser fixture, local read-only and explicit unlock, PDF type, validated URL and tab switch");

    await layout(1280, 820);
    const flow = page.locator("[data-processing-flow-scroll]");
    await page.evaluate(() => shellNavigateFlowNode(shellActiveTask(), "child"));
    await delayFrame(page);
    const brief = page.getByRole("textbox", { name: "进展", exact: true });
    await brief.focus();
    await brief.evaluate(input => input.setSelectionRange(2, 6));
    await flow.evaluate(element => element.scrollTo({ top: 240, behavior: "instant" }));
    await delayFrame(page);
    const scroll = await flow.evaluate(element => element.scrollTop);
    assert.ok(scroll > 0);
    await openChip(noteTitle);
    await quickEditor.waitFor();
    assert.equal(await taskTabbar.locator('[data-resource-action="task-toggle-split"]').count(), 0);
    await clickQuickMenu("task-toggle-split");
    await page.locator(".task-unified-split").waitFor();
    assert.equal(await page.locator(".navigation").isVisible(), true);
    const separator = page.getByRole("separator", { name: "调整处理流与笔记宽度", exact: true });
    const initialWidth = (await quick.boundingBox()).width;
    await separator.press("ArrowLeft");
    assert.ok((await quick.boundingBox()).width > initialWidth);
    await separator.dblclick();
    assert.equal((await quick.boundingBox()).width, initialWidth);
    await taskTabbar.locator('[data-resource-action="task-toggle-split"]').click();
    await page.locator(".task-unified-split").waitFor({ state: "detached" });
    await clickQuickMenu("source");
    await quick.locator(".cm-content").filter({ visible: true }).waitFor();
    await clickQuickMenu("source");
    await quickEditor.waitFor();
    await clickQuickMenu("expand");
    await work.waitFor();
    assert.equal(await back.getAttribute("title"), "返回任务：" + mainTask.title);
    await page.keyboard.press(mod + "+[");
    await quick.waitFor();
    assert.equal(await page.evaluate(() => state.selectedNodeId), "child");
    await clickQuickMenu("expand");
    const sourceTab = strip.getByRole("tab", { name: noteTitle, exact: true, selected: true });
    const linkedTab = strip.getByRole("tab", { name: "其他工作记录", exact: true, selected: true });
    const noteLink = canvas.locator('.kn-edit-wiki[data-edit-wiki="note:other"]');
    await sourceTab.waitFor();
    for (const close of ["button", "escape"]) {
      await settings.click();
      const returnButton = page.locator('.topbar [data-action="close-settings"]');
      await returnButton.waitFor();
      await page.locator('.set-nav [data-page="appearance"]').click();
      if (close === "button") await returnButton.click();
      else await page.keyboard.press("Escape");
      await returnButton.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => state.selectedNodeId), "child");
      assert.ok(await work.isVisible(), close + " returns to the knowledge workspace");
      assert.ok(await sourceTab.isVisible(), close + " returns to the expanded knowledge tab");
      assert.equal(await back.getAttribute("title"), "返回任务：" + mainTask.title);
    }
    pass("settings returns to the expanded knowledge tab and preserves its task history");
    await noteLink.click();
    await linkedTab.waitFor();
    assert.equal(await back.getAttribute("title"), "后退");
    await back.click();
    await sourceTab.waitFor();
    assert.equal(await back.getAttribute("title"), "返回任务：" + mainTask.title);
    await forward.click();
    await linkedTab.waitFor();
    await page.keyboard.press(mod + "+[");
    await sourceTab.waitFor();
    await back.click();
    await quick.waitFor();
    assert.equal(await page.evaluate(() => state.selectedNodeId), "child");
    await page.keyboard.press(mod + "+]");
    await sourceTab.waitFor();
    assert.equal(await back.getAttribute("title"), "返回任务：" + mainTask.title);
    await back.click();
    await quick.waitFor();
    await closeQuick();
    pass("unified tab split, source toggle, and expansion history return to the original node");

    await selectTask(emptyTask.id);
    await page.locator(".navigation").getByRole("button", { name: "知识笔记", exact: true }).click();
    await sourceTab.waitFor();
    assert.equal(await back.getAttribute("title"), "后退");
    await noteLink.click();
    await linkedTab.waitFor();
    await back.click();
    await sourceTab.waitFor();
    assert.equal(await back.getAttribute("title"), "后退");
    await page.keyboard.press(mod + "+[");
    await work.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => state.activeTaskId), emptyTask.id);
    assert.equal(await quick.count(), 0);
    await selectTask(mainTask.id);
    await activateBrief();
    pass("ordinary knowledge entry after switching tasks uses its own consecutive history and does not reuse the earlier preview origin");

    await more.click();
    let share = page.getByRole("menuitem", { name: "分享／导出任务…", exact: true });
    await share.click();
    const shareDialog = page.getByRole("dialog", { name: `分享「${mainTask.title}」`, exact: true });
    await shareDialog.waitFor();
    await page.keyboard.press("Escape");
    await shareDialog.waitFor({ state: "detached" });
    await page.locator(`[data-task-row="${emptyTask.id}"]`).click({ button: "right" });
    share = page.getByRole("menuitem", { name: "分享／导出任务…", exact: true });
    await share.click();
    const otherShare = page.getByRole("dialog", { name: `分享「${emptyTask.title}」`, exact: true });
    await otherShare.waitFor();
    await page.keyboard.press("Escape");
    await otherShare.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => state.activeTaskId), mainTask.id);
    await page.waitForFunction(id => document.activeElement?.dataset.taskId === id, emptyTask.id);
    await settings.click();
    await page.locator('[data-action="set-settings-page"][data-page="appearance"]').click();
    for (const theme of ["dark", "system", "light"]) {
      const card = page.locator(`[data-setting-button="theme"][data-value="${theme}"]`);
      await card.click();
      assert.equal(await card.getAttribute("aria-pressed"), "true");
    }
    await back.click();
    pass("share through title and context menu, real preview and all settings theme choices");

    assert.equal(await date.count(), 0, "ambient footer date is removed in de-cluttered layout");
    const settingsSize = await settings.boundingBox();
    for (const status of ["checking", "available", "downloading", "downloaded", "error"]) {
      await update(status);
      assert.deepEqual(await settings.boundingBox(), settingsSize, "update state never squeezes Settings");
    }
    await update("latest");
    assert.equal(await page.evaluate(() => flushSave()), true);
    await page.waitForFunction(() => !saveTimer && !saveInFlight && !pendingPayload);
    pass("footer removes ambient date and keeps Settings geometry stable across update states");

    const webTitle = "同步与恢复参考";
    for (const [width, height] of [[1280, 820], [1024, 720]]) {
      await layout(width, height);
      for (const theme of ["light", "dark"]) {
        const stem = theme + "-" + width + "-";
        await page.evaluate(theme => { state.theme = theme; render(); }, theme);
        await page.locator(".navigation").getByRole("button", { name: "知识笔记", exact: true }).click();
        if (!(await work.locator(".resource-index").count())) {
          await page.locator('.topbar [data-resource-action="index"]').click();
        }
        for (const title of [noteTitle, localTitle, webTitle, noteTitle]) {
          if (!await work.locator(".resource-index").count()) await control("index", page.locator(".topbar")).click();
          await control("open", work).filter({ hasText: title }).first().click();
        }
        await canvas.locator(".kn-tiptap-content").waitFor();
        await delayFrame(page);
        if (!await work.locator(".resource-index").count()) await control("index", page.locator(".topbar")).click();
        const bounds = await geometry(page);
        assert.equal(bounds.index.width, 276);
        assert.equal(bounds.index.y, bounds.top.y + bounds.top.height);
        assert.equal(bounds.index.y + bounds.index.height, height);
        assert.ok(bounds.tabs.x + bounds.tabs.width <= bounds.tabbar.x + bounds.tabbar.width + 2);
        assert.ok(bounds.tabbar.y >= bounds.top.y && bounds.tabbar.y + bounds.tabbar.height <= bounds.top.y + bounds.top.height + 2,
          "knowledge tabs live directly inside the unified topbar");
        assert.equal(await work.locator(".resource-index-list").evaluate(el => getComputedStyle(el).scrollbarWidth), "none");
        const floatTools = canvas.locator(".resource-float-tools");
        await control("note-menu", floatTools).click();
        await page.getByRole("menuitem", { name: "打开 / 最近打开…", exact: true }).waitFor();
        await page.getByRole("menuitem", { name: "页面内查找 (⌘F)", exact: true }).click();
        const find = canvas.locator(".kn-find");
        await find.filter({ visible: true }).waitFor();
        await find.getByRole("button", { name: "关闭查找" }).click();
        await find.waitFor({ state: "hidden" });
        const tabOverflow = () => strip.evaluate(element => {
          const title = element.lastElementChild.querySelector('[role="tab"] span');
          const titleBounds = title.getBoundingClientRect();
          const stripBounds = element.getBoundingClientRect();
          return {
            viewport: element.clientWidth, content: element.scrollWidth, scrollLeft: element.scrollLeft,
            mask: getComputedStyle(element).maskImage,
            lastTitle: title.textContent,
            lastTitleLeft: titleBounds.left - stripBounds.left,
            lastTitleRight: titleBounds.right - stripBounds.right,
          };
        });
        const overflows = await strip.evaluate(element => element.scrollWidth > element.clientWidth + 1);
        await scrollTabsTo(false, width <= 1100 && overflows);
        const tabLayout = await tabOverflow();
        report.narrowLayout[stem + "tabs"] = tabLayout;
        await control("new-tab", page.locator(".topbar")).click({ trial: true });
        await shot(stem + "knowledge");
        assert.equal(await page.locator('.topbar [data-action="toggle-theme"], .topbar [data-action="share-task"], .topbar .preview-date').count(), 0);
        await page.locator('.navigation [data-value="active"]').click();
        await row.waitFor();
        await activateBrief();
        await resetFlowScroll();
        await shot(stem + "materials");
        const materials = report.metrics[stem + "materials"];
        assert.equal(materials.materials.height, 28);
        assert.equal(materials.firstChip.height, 24);
        assert.ok(materials.materials.y >= materials.briefRows.y + materials.briefRows.height);
        assert.equal(materials.materials.y + materials.materials.height, materials.brief.y + materials.brief.height);
        assert.ok(materials.flowTabs.y >= materials.materials.y + materials.materials.height - 2);
        const rowAdd = control("task-add", row);
        await rowAdd.click();
        const addAnchor = await rowAdd.boundingBox();
        await popup.waitFor();
        for (const id of ["resource-add-note", "resource-add-filter", "resource-add-web"]) {
          await verifyNeutral(popup.locator("#" + id));
        }
        await shot(stem + "add");
        const addBounds = report.metrics[stem + "add"].add;
        assert.equal(addBounds.width, 336);
        assert.ok(await popup.evaluate(el => [el, ...el.querySelectorAll(".resource-add-local")].every(
          item => item.scrollWidth <= item.clientWidth + 1)), "file actions stay within the picker");
        const below = addAnchor.y + addAnchor.height + 6;
        const expectedTop = below + addBounds.height <= height - 16
          ? below : Math.max(52, addAnchor.y - addBounds.height - 6);
        assert.ok(Math.abs(addBounds.y - expectedTop) <= 1, "picker flips above the chip row when it cannot fit below");
        await page.keyboard.press("Escape");
        await openChip(noteTitle);
        await quickEditor.waitFor();
        await shot(stem + "note");
        assert.equal(report.metrics[stem + "note"].previewBar.height, 36);
        assert.equal(await quick.locator(".resource-loc-pill").isVisible(), true);
        await closeQuick();
        await openChip(webTitle);
        await page.waitForFunction(() => resourceDescriptor(resourceVisibleKey())?.status === "ready" && !!JSON.parse(resourceViewPayload || "{}").bounds);
        await shot(stem + "web", true);
        assert.equal(report.metrics[stem + "web"].webBar.height, 36);
        await control("task-add", taskTabbar).click();
        await popup.waitFor();
        await page.waitForFunction(() => !JSON.parse(resourceViewPayload || "{}").bounds);
        assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().flatMap(win => win.contentView.children)
          .some(view => view.webContents?.getURL().startsWith("http://127.0.0.1") && view.getVisible())), false);
        await page.keyboard.press("Escape");
        await closeQuick();
        await selectTask(emptyTask.id);
        await activateBrief();
        await shot(stem + "empty");
        assert.equal(report.metrics[stem + "empty"].materials, null);
        assert.equal(await control("task-add").count(), 1);
        const afterFields = layout => layout.flowTabs.y - layout.briefRows.y - layout.briefRows.height;
        assert.ok(Math.abs(afterFields(materials) - afterFields(report.metrics[stem + "empty"]) - 33) < 2);
        await selectTask(blockedTask.id);
        await activateBrief();
        for (const mode of ["expanded", "folded"]) {
          if (mode === "folded") await page.locator("[data-brief21-toggle]").click();
          await shot(stem + mode);
          assert.equal(await page.locator(".brief-rows").isVisible(), mode === "expanded");
          report.narrowLayout[stem + mode] = await checkTaskHeader(page);
          await row.locator(".pd-context").click({ trial: true });
          await row.locator(".task-material-chip").last().locator('[data-resource-action="task-unlink"]').click({ trial: true });
          await control("task-add", row).click({ trial: true });
        }
        await selectTask(mainTask.id);
        await activateBrief();
        await update("downloading");
        await shot(stem + "date-alert");
        assert.equal(report.metrics[stem + "date-alert"].date, null);
        await update("latest");
        await more.click();
        await page.getByRole("menuitem", { name: "分享／导出任务…", exact: true }).waitFor();
        await shot(stem + "share");
        await page.keyboard.press("Escape");
        pass(theme + " " + width + "×" + height + " task heading, folded and expanded materials, index and tab bounds, quick bars and native occlusion");
      }
    }
    const listDivider = page.getByRole("separator", { name: "调整任务列表宽度", exact: true });
    const narrowListWidth = (await taskList.boundingBox()).width;
    assert.equal(narrowListWidth, 262);
    await listDivider.waitFor();
    await listDivider.press("ArrowRight");
    assert.ok((await taskList.boundingBox()).width > narrowListWidth);
    await listDivider.press("ArrowLeft");
    assert.equal((await taskList.boundingBox()).width, narrowListWidth);
    pass("1024px task repository keeps its 262px default and keyboard resize after repeated navigation");
    assert.deepEqual(run.errors, []);
    await run.close();
    closed = true;
    for (const filename of await fs.readdir(profile)) {
      if (filename.startsWith(".hidden-windows-")) await fs.copyFile(path.join(profile, filename), path.join(evidence, filename));
    }
    pass("hidden window audit and renderer error check");
  } catch (error) {
    if (run && !closed) {
      await captureHiddenPage(run.app, path.join(evidence, "failure.png"))
        .catch(captureError => console.warn("Could not capture failure:", captureError.message));
      await run.close({ force: true });
    }
    throw error;
  } finally {
    await fs.writeFile(path.join(evidence, "report.json"), JSON.stringify(report, null, 2));
    await fs.rm(profile, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
