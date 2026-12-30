const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { captureHiddenPage, launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");
const { dataFilePath } = require("../app/main/storage.cjs");
const { createWorkbenchFiles } = require("../app/main/workbench-files.cjs");

function fixturePdf() {
  const stream = "BT /F1 16 Tf 24 120 Td (Loop offline PDF) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((value, index) => {
    const offset = Buffer.byteLength(body);
    body += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return body + `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(body)}\n%%EOF\n`;
}

const evidence = path.resolve(process.env.LOOP_WORKBENCH_EVIDENCE || ".local-review/resource-workbench");
const original = "\ufeff# 本地文件\r\n\r\nLOCAL_WORKBENCH_PRIVATE_4091\r\n";
const flowTask = task("workbench-task", {
  title: "交付处理流",
  tags: { blocked: true }, blockedReason: "等交付清单", blockedFollowUpAt: "2026-11-30", blockedFollowUpTime: "16:30",
  description: "处理流简报在对照阅读中保持展开。",
  nodes: [{ id: "first-node", title: "核对项目资料", note: "真实节点草稿", status: "todo", children: [] }],
});
const completedTask = task("workbench-completed", { title: "已交付例项", status: "done", conclusion: "保留任务列表的结论" });

async function run() {
  process.env.LOOP_UI_TEST_HIDDEN = "1";
  await fs.mkdir(evidence, { recursive: true });
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-ui-resource-workbench-")));
  const localDir = await fs.mkdtemp(path.join(profile, "fixtures-"));
  const markdown = path.join(localDir, "本机资料.markdown");
  const code = path.join(localDir, "配置.yaml");
  const pdf = path.join(localDir, "项目 说明 #é.pdf");
  const image = path.join(localDir, "图片.png");
  await Promise.all([fs.writeFile(markdown, original), fs.writeFile(code, "mode: offline\npath: <script>literal</script>\n"),
    fs.writeFile(pdf, fixturePdf()), fs.writeFile(image, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9+Kw8AAAAASUVORK5CYII=", "base64"))]);
  const registry = createWorkbenchFiles(profile);
  const [md, yaml, pdfItem, picture] = await Promise.all([markdown, code, pdf, image].map(file => registry.approve(file)));
  for (const item of [md, yaml, pdfItem, picture]) assert.equal(item.success, true, item.message);
  const server = http.createServer((request, response) => {
    response.writeHead(request.url === "/restricted" ? 403 : 200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" });
    response.end(`<!doctype html><meta charset="utf-8"><title>参考网页 ${request.url}</title>
      <main style="font:20px system-ui;padding:18px"><h1>项目参考网页</h1><p>独立预览 ${request.url}</p><a href="/second">下一页</a></main>
      <script>document.cookie="loop-fixture=ready; path=/"; window.runtime = [typeof require, typeof process, typeof window.personalTaskTrack];</script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/first`;
  let h;
  try {
    // Real app and reader, with native chooser authorization seeded through the
    // same registry writer. The OS picker requires an isolated desktop runner.
    h = await launchRepository({ tasks: [], knownEmpty: true,
      uiPreferences: { lastSeenAppVersion: require("../package.json").version } }, "resource-workbench", "", [], { profile });
    const { page, app } = h;
    const menuActions = new Set(["source", "split", "exit-dual", "outline", "file-source", "expand"]);
    const click = async (action, scope = page) => {
      const target = scope.locator(`[data-resource-action="${action}"]`).first();
      if (scope === page && menuActions.has(action) && !(await target.isVisible().catch(() => false))) {
        await page.locator('[data-resource-action="note-menu"]').first().click();
        await page.locator(`.resource-menu [data-resource-action="${action}"]`).first().click();
        return;
      }
      await target.click();
    };
    const open = key => page.evaluate(key => openResourceWorkbench(key), key);
    const layout = (width, height) => resizeRepositoryWindow(app, page, width, height);
    const noteContent = () => page.locator(".resource-reader .kn-tiptap-content");
    const exitSplit = page.getByRole("button", { name: "退出分屏", exact: true });
    const openOutline = async () => {
      await click("outline");
      const outline = page.getByRole("navigation", { name: "笔记大纲" });
      const chapter = outline.getByRole("button", { name: "定位章节", exact: true });
      await chapter.click();
      await page.waitForFunction(() => document.querySelector(".kn-outline-link.is-active")?.textContent === "定位章节");
      const panelColor = await outline.evaluate(navigation => {
        const panel = navigation.closest(".kn-side-panel");
        const bounds = panel.getBoundingClientRect();
        const line = panel.closest(".knowledge-body").querySelector(".resource-doc-head").getBoundingClientRect().bottom - 0.5;
        return {
          background: getComputedStyle(panel).backgroundColor,
          coversHeader: line > bounds.top && line < bounds.bottom &&
            panel.contains(document.elementFromPoint(bounds.left + 10, line)),
        };
      });
      assert.match(panelColor.background, /^rgb\(/, "the outline uses the opaque theme surface");
      assert.equal(panelColor.coversHeader, true, "the outline covers the document header divider");
    };
    const neutralField = async field => {
      const appearance = (focused = false) => field.evaluate(async (input, focused) => {
        const surfaces = [input, input.parentElement];
        if (focused) {
          await Promise.all(surfaces.flatMap(node => node.getAnimations().map(a => a.finished)));
          if (document.activeElement !== input) throw new Error("Field lost focus before style inspection");
        }
        if (!input.isConnected) throw new Error("Field detached before style inspection");
        return surfaces.map(element => {
          const css = getComputedStyle(element);
          return { background: css.backgroundColor, shadow: css.boxShadow, outline: css.outlineStyle,
            border: css.borderTopWidth === "0px" ? "" : css.borderTopColor };
        });
      }, focused);
      const idle = await appearance();
      await field.hover();
      const hover = await appearance();
      await field.focus();
      const focus = await appearance(true);
      for (const state of [idle, hover, focus]) for (const surface of state) {
        for (const color of [surface.shadow, surface.border].flatMap(value => value.match(/rgba?\([^)]*\)/g) || [])) {
          const [r, g, b] = color.match(/\d+/g).slice(0, 3).map(Number);
          assert.ok(g < r + 12 || g < b + 12, "the field and its parent retain a neutral edge");
        }
      }
      assert.equal(focus[0].outline, "none");
      assert.equal(focus[0].background, idle[0].background);
      const wrapped = await field.evaluate(el => el.parentElement.matches(".resource-omni, .resource-index-search, .resource-add-field"));
      const frame = wrapped ? 1 : 0;
      assert.match(focus[frame].shadow, /0px 0px 0px 1px inset/);
      if (wrapped) assert.equal(focus[0].shadow, "none");
      for (const surface of focus) assert.doesNotMatch(surface.shadow, /0px -1px .*inset/);
      await field.blur();
    };
    const shot = async label => {
      console.log(`Resource workbench capture: ${label}`);
      await page.waitForFunction(() => document.fonts.ready.then(() => true));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await captureHiddenPage(app, path.join(evidence, label + ".png"));
      if (!/-(?:pdf|web-note|task-split)$/.test(label)) return;
      const native = await app.evaluate(async ({ BrowserWindow }, expectPdf) => {
        const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/app/renderer/index.html"));
        const view = win.contentView.children.find(view => view.webContents && view.getVisible()
          && /^(?:https?:|file:.*\.pdf)/i.test(view.webContents.getURL()));
        if (!view) return null;
        let contents;
        let ink = false;
        for (let attempt = 0; attempt < (expectPdf ? 12 : 1); attempt++) {
          contents = await view.webContents.capturePage(undefined, { stayHidden: true });
          if (!expectPdf) break;
          const { width, height } = contents.getSize();
          const pixels = contents.toBitmap();
          const tone = (x, y) => pixels[4 * (y * width + x)];
          // Inspect the paper interior so the PDF page border, dark
          // background and scrollbars cannot stand in for the test text.
          for (let y = Math.round(height * .14); !ink && y < height * .65; y += 2) {
            for (let x = Math.round(width * .08); x < width * .76; x += 2) {
              if (tone(x, y) < 90 && tone(x, y - 15) > 240 && tone(x, y + 15) > 240) { ink = true; break; }
            }
          }
          if (ink) break;
          await new Promise(resolve => setTimeout(resolve, 90));
        }
        const frames = view.webContents.mainFrame.framesInSubtree.map(frame => new URL(frame.url).protocol);
        return { bounds: view.getBounds(), url: view.webContents.getURL(), frames, ink, data: contents.toPNG().toString("base64") };
      }, label.endsWith("-pdf"));
      assert.ok(native?.data, "the native child view yields image bytes");
      if (label.endsWith("-pdf")) {
        const viewport = await page.locator(".resource-native-viewport").boundingBox();
        assert.ok(viewport?.width > 0 && viewport.height > 0);
        assert.ok(native.bounds.width > 0 && native.bounds.height > 0);
        for (const axis of ["x", "y", "width", "height"]) {
          assert.ok(Math.abs(viewport[axis] - native.bounds[axis]) <= 1, JSON.stringify({ viewport, bounds: native.bounds }));
        }
        console.log("PDF ready", label, native.bounds, native.frames);
      }
      if (label.endsWith("-pdf")) assert.ok(native.frames.includes("chrome-extension:") && native.frames.filter(frame => frame === "file:").length > 1,
        "the PDF viewer has loaded both the extension and the document frame");
      if (label.endsWith("-pdf")) assert.equal(native.ink, true, "native PDF capture contains the rendered fixture text");
      await fs.writeFile(path.join(evidence, label + "-native.png"), Buffer.from(native.data, "base64"));
      await fs.writeFile(path.join(evidence, label + "-native.json"), JSON.stringify({ bounds: native.bounds,
        protocol: new URL(native.url).protocol, frames: native.frames }));
    };
    await layout(1280, 820);
    await page.evaluate(() => { state.tasks = []; state.activeTaskId = ""; render(); });
    await click("enter");
    await page.getByRole("heading", { name: "打开一份资料，或直接开始记录" }).waitFor();
    const emptyBack = page.getByRole("button", { name: "后退", exact: true });
    assert.equal(await emptyBack.getAttribute("title"), "后退");
    await emptyBack.click();
    await page.getByRole("region", { name: "知识笔记工作台", exact: true }).waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => [state.activeTaskId, state.tasks.length]), ["", 0]);
    await page.getByRole("button", { name: "前进", exact: true }).click();
    await page.getByRole("heading", { name: "打开一份资料，或直接开始记录" }).waitFor();
    assert.equal(await emptyBack.getAttribute("title"), "后退");
    assert.equal(await page.evaluate(() => state.tasks.length), 0);
    await shot("light-1280-start");
    const omni = page.locator("[data-resource-omni]");
    const submit = page.locator("[data-resource-submit]");
    assert.equal(await page.locator(".resource-omni-hint").innerText(), "⌘O 打开文件");
    assert.equal(await submit.isVisible(), false);
    await omni.fill("https://example.org");
    assert.equal(await submit.innerText(), "↵ 打开网页");
    await omni.fill("");
    await page.locator("[data-resource-omni]").fill("研发笔记");
    assert.equal(await submit.innerText(), "↵ 新建笔记");
    await page.locator("[data-resource-omni]").press("Enter");
    await noteContent().waitFor();
    const noteKey = await page.evaluate(() => resourceWorkbench.active);
    await noteContent().fill("第一段正式笔记");
    await page.waitForFunction(() => resourceWorkbenchNote()?.notes.includes("第一段正式笔记"));
    await page.locator("[data-resource-title]").fill("研发笔记 · 主文档");
    await page.locator("[data-resource-title]").press("Enter");
    const receipt = key => page.locator(`.knowledge-pane[data-task-id="${key.slice(5)}"] [data-resource-note-status]`);
    await receipt(noteKey).getByText("已保存在 Loop", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await receipt(noteKey).isVisible(), false);
    await click("source");
    await page.locator(".resource-reader .cm-content").filter({ visible: true }).waitFor();
    await click("source");
    await noteContent().waitFor();
    await page.evaluate(() => {
      const editor = knowledgeCurrentEntry();
      editor.setSelection({ start: 1, end: 4 });
      editor.focusEditingSurface();
    });
    const selectionTools = page.locator('.kn-inline-tools[data-kind="selection"]');
    await selectionTools.waitFor();
    assert.equal(await selectionTools.evaluate(toolbar => {
      const bounds = toolbar.getBoundingClientRect();
      const pane = toolbar.closest(".knowledge-body").getBoundingClientRect();
      return bounds.left >= pane.left && bounds.right <= pane.right && bounds.top >= pane.top && bounds.bottom <= pane.bottom;
    }), true);
    await shot("light-1280-selection");
    await selectionTools.getByRole("button", { name: "粗体" }).click();
    assert.equal(await page.evaluate(() => knowledgeCurrentEntry().mode), "edit");
    assert.match(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), /\*\*第一段\*\*/);
    await noteContent().press("End");
    await noteContent().press("Enter");
    await page.keyboard.insertText("/quote");
    await page.locator('.kn-inline-tools[data-kind="slash"]').getByRole("button", { name: "引用" }).waitFor();
    await shot("light-1280-slash");
    await noteContent().press("Enter");
    assert.equal(await noteContent().locator("blockquote").count(), 1);
    await noteContent().press("ControlOrMeta+z");
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.activeElement?.blur());
    await shot("light-1280-note");
    assert.equal(await page.locator(".resource-reader [data-note-save]").count(), 0);
    await open(md.id);
    await page.locator(".resource-local-editor .kn-reading").filter({ visible: true }).waitFor();
    assert.deepEqual(await fs.readFile(markdown), Buffer.from(original));
    assert.equal(await page.evaluate(() => state.knowledgeDocuments.length), 1);
    await shot("light-1280-local-read");
    await click("unlock");
    let edit = page.locator(".resource-local-editor .kn-tiptap-content");
    await edit.waitFor();
    await edit.fill("只写入本机原件");
    await click("file-save");
    await page.waitForFunction(() => resourceViews.get(resourceWorkbench.active)?.content.includes("只写入本机原件"));
    assert.match(await fs.readFile(markdown, "utf8"), /^\ufeff# 只写入本机原件\r\n$/);
    await shot("light-1280-local-edit");
    await edit.fill("本机冲突草稿");
    await fs.writeFile(markdown, original);
    await page.getByText("原文件已变化，本机草稿已保留。").waitFor();
    assert.equal(await page.locator('[data-resource-action="file-save"]').isDisabled(), true);
    await page.getByRole("button", { name: "另存为托管副本" }).click();
    await noteContent().getByText("本机冲突草稿").waitFor();
    const draftCopy = await page.evaluate(() => resourceWorkbenchNote());
    assert.match(draftCopy.notes, /本机冲突草稿/);
    assert.equal(draftCopy.knowledgeNote.filePath, null);
    assert.deepEqual(await fs.readFile(markdown), Buffer.from(original));
    assert.match(await page.evaluate(key => resourceDrafts.get(key)?.content, md.id), /本机冲突草稿/);
    await open(md.id);
    await click("recover-draft");
    await click("recover-draft-confirm");
    await edit.getByText("本机冲突草稿").waitFor();
    assert.deepEqual(await fs.readFile(markdown), Buffer.from(original));
    await click("file-save");
    await page.waitForFunction(() => resourceViews.get(resourceWorkbench.active)?.content.includes("本机冲突草稿"));
    assert.match(await fs.readFile(markdown, "utf8"), /^\ufeff# 本机冲突草稿\r\n$/);
    await click("file-lock");
    // Empty is still a real edited draft and must win over the original.
    await click("unlock");
    await edit.fill("");
    await page.waitForFunction(key => resourceDrafts.get(key)?.content === "", md.id);
    await click("import");
    assert.equal(await page.evaluate(() => resourceWorkbenchNote()?.notes), "");
    assert.match(await fs.readFile(markdown, "utf8"), /本机冲突草稿/);
    await open(md.id);
    await page.evaluate(key => clearResourceDraft(key), md.id);
    await click("file-lock");
    await open(yaml.id);
    await page.locator(".resource-code").filter({ hasText: "<script>literal</script>" }).waitFor();
    await shot("light-1280-code");
    await click("import");
    await noteContent().locator("pre").filter({ hasText: "mode: offline" }).waitFor();
    assert.equal(await fs.readFile(code, "utf8"), "mode: offline\npath: <script>literal</script>\n");
    assert.equal(await page.evaluate(() => resourceWorkbenchNote()?.knowledgeNote.filePath), null);
    const wiki = await page.evaluate(() => {
      const target = knowledgeAddDocument("直达目标", "## 定位章节\n\n唯一目标正文。", null);
      const first = knowledgeAddDocument("同名目的", "## 定位章节\n\n第一份同名笔记。", null);
      const second = knowledgeAddDocument("同名目的", "## 定位章节\n\n第二份同名笔记。", null);
      const origin = knowledgeAddDocument("双链复核", "编辑起点。 [[直达目标#定位章节|唯一链接]] 和 [[同名目的#定位章节|同名链接]]", null);
      openResourceWorkbench(resourceNoteKey(origin.id));
      return { origin: resourceNoteKey(origin.id), target: resourceNoteKey(target.id), first: resourceNoteKey(first.id), second: resourceNoteKey(second.id) };
    });
    const direct = page.locator('.kn-edit-wiki[data-edit-wiki="直达目标"]');
    await direct.waitFor();
    const selectOrigin = () => page.evaluate(() => {
      const editor = knowledgeCurrentEntry();
      editor.setSelection({ start: 1, end: 5 });
      editor.focusEditingSurface();
    });
    await selectOrigin();
    await direct.hover();
    // Move only a caret into the token to expose the compact open action.
    await page.evaluate(() => {
      const editor = knowledgeCurrentEntry();
      const position = editor.tiptap.view.posAtDOM(document.querySelector(".kn-edit-wiki"), 0);
      editor.setSelection({ start: position + 1, end: position + 1 });
    });
    await page.getByRole("toolbar", { name: "正文编辑工具" }).getByRole("button", { name: /打开笔记/ }).waitFor();
    await shot("light-1280-wiki");
    await selectOrigin();
    await direct.click();
    await page.waitForFunction(key => resourceWorkbench.active === key, wiki.target);
    await open(wiki.origin);
    await page.waitForFunction(() => knowledgeCurrentEntry()?.selectedText() === "编辑起点");
    const ambiguous = page.locator('.kn-edit-wiki[data-edit-wiki="同名目的"]');
    await ambiguous.click();
    const switcher = page.getByRole("dialog", { name: "切换笔记" });
    assert.equal(await page.evaluate(() => state.tasks.length), 0);
    assert.equal(await switcher.getByRole("option").count(), 2);
    await switcher.locator(`[data-kn-switch="${wiki.second.slice(5)}"]`).click();
    await page.waitForFunction(key => resourceWorkbench.active === key, wiki.second);
    await openOutline();
    await shot("light-1280-outline");
    await page.getByRole("button", { name: "关闭大纲" }).click();
    await page.getByRole("navigation", { name: "笔记大纲" }).waitFor({ state: "detached" });
    await receipt(wiki.second).getByText("已保存在 Loop", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await receipt(wiki.second).isVisible(), false);

    await page.evaluate(() => flushSave());
    const storeFile = dataFilePath(profile);
    const readStoredNote = async key => {
      const data = JSON.parse(await fs.readFile(storeFile, "utf8"));
      return data.knowledgeDocuments.find(note => note.id === key.slice(5)).notes.trim();
    };
    const secondBeforeWrite = await readStoredNote(wiki.second);
    await app.evaluate((_, prefix) => {
      const fs = process.mainModule.require("node:fs/promises");
      const realOpen = fs.open;
      globalThis.reviewWriteState = { mode: "block", blocked: 0, release: null, restore: () => { fs.open = realOpen; } };
      fs.open = async function(file, ...args) {
        const state = globalThis.reviewWriteState;
        if (String(file).startsWith(prefix)) {
          if (state.mode === "fail") throw Object.assign(new Error("workbench receipt test"), { code: "ENOSPC" });
          if (state.mode === "block") {
            state.blocked++;
            await new Promise(resolve => { state.release = resolve; });
          }
        }
        return realOpen.call(this, file, ...args);
      };
    }, `${storeFile}.tmp-`);
    const waitForWrite = async count => {
      for (let i = 0; i < 100; i++) {
        if (await app.evaluate(() => reviewWriteState.blocked) >= count) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail("expected a real task store write");
    };
    const firstEditor = page.locator(`.knowledge-pane[data-task-id="${wiki.first.slice(5)}"] .kn-tiptap-content`);
    const secondEditor = page.locator(`.knowledge-pane[data-task-id="${wiki.second.slice(5)}"] .kn-tiptap-content`);
    const flushNoteDrafts = () => page.evaluate(() => {
      captureMountedMilkdownDrafts();
      flushNodeNoteDrafts({ persist: true });
      void flushSave();
    });
    try {
      await page.evaluate(({ first, second }) => {
        resourceWorkbench.companion = first;
        openResourceWorkbench(second);
      }, wiki);
      await firstEditor.fill("并发写入甲");
      await flushNoteDrafts();
      await waitForWrite(1);
      await secondEditor.fill("并发写入乙");
      await flushNoteDrafts();
      await app.evaluate(() => reviewWriteState.release());
      await waitForWrite(2);
      await receipt(wiki.first).getByText("已保存在 Loop", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await receipt(wiki.first).isVisible(), false);
      assert.notEqual(await receipt(wiki.second).innerText(), "已保存在 Loop");
      assert.match(await readStoredNote(wiki.first), /^(?:## )?并发写入甲$/);
      assert.equal(await readStoredNote(wiki.second), secondBeforeWrite);
      await app.evaluate(() => { reviewWriteState.mode = "normal"; reviewWriteState.release(); });
      await receipt(wiki.second).getByText("已保存在 Loop", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await receipt(wiki.second).isVisible(), false);
      const secondAfterWrite = await readStoredNote(wiki.second);
      assert.match(secondAfterWrite, /^(?:## )?并发写入乙$/);
      await app.evaluate(() => { reviewWriteState.mode = "fail"; });
      await secondEditor.fill("失败但仍在本页");
      await flushNoteDrafts();
      await receipt(wiki.second).getByText("本地保存失败 · 当前内容仍在本页", { exact: true }).waitFor();
      assert.equal(await receipt(wiki.first).innerText(), "已保存在 Loop");
      assert.match(await secondEditor.innerText(), /失败但仍在本页/);
      assert.equal(await readStoredNote(wiki.second), secondAfterWrite);
      await app.evaluate(() => { reviewWriteState.mode = "normal"; });
      await page.evaluate(() => flushSave());
      await receipt(wiki.second).getByText("已保存在 Loop", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await receipt(wiki.second).isVisible(), false);
      assert.match(await readStoredNote(wiki.second), /^(?:## )?失败但仍在本页$/);
      console.log("Resource workbench passed queued writes, failed write and retry on disk.");
      await click("exit-dual");
    } finally {
      await app.evaluate(() => { reviewWriteState.mode = "normal"; reviewWriteState.release?.(); reviewWriteState.restore(); });
    }
    await open(pdfItem.id);
    await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.status === "ready");
    await shot("light-1280-pdf");
    await open(picture.id);
    await page.locator("img.resource-image").waitFor();
    await open(noteKey);
    await page.locator('[data-resource-tab][aria-selected="true"]').click({ button: "right" });
    await click("companion");
    await page.evaluate(url => openWorkbenchWeb(url), url);
    await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.status === "ready");
    const webKey = await page.evaluate(() => resourceWorkbench.active);
    await page.locator(".resource-dual .kn-tiptap-content").waitFor();
    await click("favorite");
    const viewInfo = () => app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/app/renderer/index.html"));
      const views = win.contentView.children.filter(view => view.webContents?.getURL().startsWith("http://127.0.0.1"));
      const view = views.find(view => view.getVisible()) || views[0];
      return { visible: view?.getVisible(), bounds: view?.getBounds(),
        info: await view?.webContents.executeJavaScript("window.runtime"), url: view?.webContents.getURL(),
        rendererId: view?.webContents.id, count: win.contentView.children.filter(child => child.webContents).length };
    });
    await page.waitForFunction(() => Boolean(JSON.parse(resourceViewPayload || "{}").bounds));
    let native = await viewInfo();
    assert.deepEqual(native.info, ["undefined", "undefined", "undefined"]);
    assert.ok(native.visible && native.bounds.width > 190 && native.bounds.height > 230);
    await shot("light-1280-web-note");
    await page.locator("[data-resource-address] input").fill(url.replace("/first", "/second"));
    await page.locator("[data-resource-address] input").press("Enter");
    await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.url.endsWith("/second"));
    await page.locator('[data-resource-action="web-back"]:enabled').click();
    await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.url.endsWith("/first"));
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog", { name: "全局搜索与命令" }).waitFor();
    await page.waitForFunction(() => {
      const placement = JSON.parse(resourceViewPayload || "{}");
      return placement.id && !placement.bounds;
    });
    assert.equal((await viewInfo()).visible, false);
    await shot("light-1280-command-cover");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => Boolean(JSON.parse(resourceViewPayload || "{}").bounds));
    assert.equal((await viewInfo()).rendererId, native.rendererId);
    // A disconnected fixture normally opens authorization from the sidebar.
    // Invoke the production status popover directly without starting OAuth.
    await page.evaluate(() => openNotionPopover(document.querySelector("#notion-side")));
    await page.locator("#notion-popover:popover-open").waitFor();
    await page.waitForFunction(() => {
      const placement = JSON.parse(resourceViewPayload || "{}");
      return placement.id && !placement.bounds;
    });
    assert.equal((await viewInfo()).visible, false);
    await shot("light-1280-notion-cover");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => Boolean(JSON.parse(resourceViewPayload || "{}").bounds));
    assert.equal((await viewInfo()).rendererId, native.rendererId);
    await page.locator("[data-resource-address] input").fill(url.replace("/first", "/second"));
    await page.locator("[data-resource-address] input").press("Enter");
    await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.url.endsWith("/second"));
    for (let index = 0; index < 5; index++) {
      await page.evaluate(href => openWorkbenchWeb(href), url.replace("/first", `/lru-${index}`));
      await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.status === "ready");
      await page.waitForFunction(() => Boolean(JSON.parse(resourceViewPayload || "{}").bounds));
      assert.ok((await viewInfo()).count <= 4);
    }
    await page.waitForFunction(key => resourceDescriptor(key)?.status === "sleeping", webKey);
    assert.ok(await page.locator(`[data-resource-tab="${webKey}"]`).count());
    await open(webKey);
    await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.status === "ready");
    await page.waitForFunction(() => Boolean(JSON.parse(resourceViewPayload || "{}").bounds));
    const restoredWeb = await viewInfo();
    assert.notEqual(restoredWeb.rendererId, native.rendererId);
    assert.ok(restoredWeb.url.endsWith("/second"));
    await page.evaluate(href => openWorkbenchWeb(href), url.replace("/first", "/restricted"));
    const fallback = page.locator(".resource-native-error");
    await fallback.getByRole("button", { name: "在系统浏览器中打开" }).waitFor();
    assert.match(await fallback.innerText(), /限制了访问或登录/);
    await shot("light-1280-web-restricted");
    await open(webKey);

    // The tab plus with the index closed gives the start page the entire canvas.
    const splitTabs = await page.evaluate(() => [...resourceWorkbench.tabs]);
    const canvas = page.locator(".resource-canvas");
    const splitNote = canvas.locator(".kn-tiptap-content");
    await splitNote.waitFor();
    assert.equal(await canvas.locator(":scope > .resource-reader").count(), 2);
    const noteScroll = canvas.locator("[data-knowledge-scroll]");
    const retainedParagraph = "离开分屏时应保留的笔记草稿";
    const originalNote = await page.evaluate(() => knowledgeCurrentEntry().getMarkdown());
    const savedScroll = await noteScroll.evaluate((body, message) => {
      const editor = knowledgeCurrentEntry();
      editor.tiptap.commands.insertContentAt(editor.tiptap.state.doc.content.size,
        Array.from({ length: 45 }, (_, index) => ({ type: "paragraph", content: [{ type: "text", text: message + index }] })));
      body.scrollTop = 310;
      return body.scrollTop;
    }, retainedParagraph);
    assert.ok(savedScroll > 0);
    await click("new-tab");
    await page.getByRole("heading", { name: "打开一份资料，或直接开始记录" }).waitFor();
    assert.equal(await canvas.locator(":scope > .resource-reader").count(), 1, "opening the start page gives the start page the entire canvas");
    assert.equal(await page.evaluate(() => resourceWorkbench.companion), "");
    const startLayout = await canvas.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const surface = element.querySelector(".resource-start");
      const scroll = surface.getBoundingClientRect();
      const content = surface.querySelector(".resource-start-inner").getBoundingClientRect();
      return { canvasWidth: bounds.width, startWidth: scroll.width,
        centerOffset: content.left + content.width / 2 - scroll.left - surface.clientWidth / 2 };
    });
    assert.equal(startLayout.canvasWidth, startLayout.startWidth);
    assert.ok(Math.abs(startLayout.centerOffset) < 2, JSON.stringify(startLayout));
    await page.locator("[data-resource-omni]").fill("配置.yaml");
    assert.equal(await submit.innerText(), "↵ 打开");
    await page.locator("[data-resource-results] .resource-index-row").getByText("配置.yaml", { exact: true }).click();
    await canvas.locator(".resource-code").waitFor();
    assert.equal(await splitNote.count(), 0, "opening a resource from the start page does not revive the old companion");
    assert.deepEqual(await page.evaluate(() => [...resourceWorkbench.tabs]), splitTabs.includes("start") ? splitTabs : [...splitTabs, "start"]);
    await page.locator(`[data-resource-tab="${noteKey}"]`).click();
    await splitNote.getByText(retainedParagraph + "0", { exact: true }).waitFor({ state: "attached" });
    await page.waitForFunction(top => document.querySelector(".resource-canvas [data-knowledge-scroll]")?.scrollTop === top, savedScroll)
      .catch(async error => {
        const actual = await noteScroll.evaluate(body => ({ scroll: body.scrollTop, cached: cachedKnowledgePanes.get(body.closest(".knowledge-pane").dataset.taskId)?.scrollTop }));
        throw new Error(`Expected the original scroll ${savedScroll}, found ${JSON.stringify(actual)}`, { cause: error });
      });
    await page.evaluate(() => knowledgeCurrentEntry().tiptap.commands.undo());
    await page.waitForFunction(markdown => knowledgeCurrentEntry()?.getMarkdown() === markdown, originalNote);
    await page.locator('[data-resource-tab][aria-selected="true"]').click({ button: "right" });
    await click("companion");
    await open(webKey);
    await canvas.locator(".kn-tiptap-content").waitFor();

    await page.evaluate(({ flow, completed }) => {
      state.tasks = normalizeTasks([flow, completed], state.knowledgeDocuments);
      state.activeTaskId = flow.id;
      state.taskFilter = "all";
      state.knowledgeOpen = false;
      render();
    }, { flow: flowTask, completed: completedTask });
    assert.equal(await page.locator('[data-task-row="workbench-completed"] .task-item-title').innerText(), completedTask.title);
    await page.evaluate(() => shellNavigateFlowNode(shellActiveTask(), "first-node"));
    await page.getByText("核对项目资料", { exact: true }).first().waitFor();
    assert.match(await page.locator('.brief21-docked.is-folded .pd-context').innerText(), /等交付清单.*跟进 2026-11-30 16:30/);
    await click("task-add");
    await page.locator(`.resource-add-results [data-key="${webKey}"]`).click();
    await page.locator(".task-unified-workbench").waitFor();
    assert.equal(await page.evaluate(() => state.selectedNodeId), "first-node");
    assert.equal(await page.locator(".app.list-collapsed").count(), 1);
    assert.equal(await page.locator(".task-unified-tabbar [role='tablist']").count(), 1);
    assert.equal(await page.evaluate(() => resourceWorkbench.companion), noteKey);
    await page.waitForFunction(() => resourceDescriptor(resourceVisibleKey())?.status === "ready");
    await shot("light-1280-task-split");
    assert.equal(await page.evaluate(() => resourceLinkedTasks(resourceVisibleKey())[0]?.id), flowTask.id);
    await click("expand");
    const back = page.getByRole("button", { name: "后退", exact: true });
    await page.locator(".resource-tabstrip").waitFor();
    assert.equal(await back.getAttribute("title"), "返回任务：交付处理流");
    await page.keyboard.press("Control+[");
    await page.locator(".task-unified-workbench").waitFor();
    assert.equal(await page.evaluate(() => state.selectedNodeId), "first-node");
    await page.keyboard.press("Control+]");
    await page.locator(".resource-tabstrip").waitFor();
    await back.click();
    assert.equal(await page.evaluate(() => state.selectedNodeId), "first-node");
    await page.evaluate(() => window.personalTaskTrack.storage.read()).then(data => {
      const encoded = JSON.stringify(data);
      for (const token of [markdown, "LOCAL_WORKBENCH_PRIVATE_4091", md.id, webKey]) assert.ok(!encoded.includes(token), token);
      assert.deepEqual(data.knowledgeDocuments.filter(note => note.notes.includes("本机冲突草稿")).map(note => note.id), [draftCopy.id]);
    });
    await page.evaluate(() => { enterResourceWorkbench(); resourceWorkbench.index = true; render(); });
    await click("exit-dual");
    assert.equal(await canvas.locator(":scope > .resource-reader").count(), 1);
    for (const [theme, width, height] of [["light", 1280, 820], ["dark", 1280, 820], ["light", 1024, 720], ["dark", 1024, 720]]) {
      console.log(`Resource workbench viewport start: ${theme} ${width}x${height}`);
      await layout(width, height);
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      if (!await page.locator(".resource-index").isVisible()) await click("index");
      assert.equal(await page.locator(".resource-index").isVisible(), true);
      const indexPanel = page.locator(".resource-index");
      await indexPanel.getByRole("button", { name: "文件", exact: true }).click();
      await click("index-search");
      const search = page.getByRole("searchbox", { name: "搜索资料" });
      await neutralField(search);
      await search.fill("配置");
      await page.waitForFunction(() => document.querySelectorAll(".resource-index .resource-index-row").length === 1);
      assert.equal(await indexPanel.locator(".resource-index-row").count(), 1);
      assert.match(await indexPanel.locator(".resource-index-row").innerText(), /配置.yaml/);
      await click("index-search");
      await indexPanel.getByRole("button", { name: "网页", exact: true }).click();
      await click("index-task-filter");
      await click("only-starred");
      await page.waitForFunction(() => document.querySelectorAll(".resource-index .resource-index-row").length === 1);
      assert.equal(await indexPanel.locator(".resource-index-row").count(), 1);
      await click("index-task-filter");
      await click("only-starred");
      await indexPanel.getByRole("button", { name: "全部", exact: true }).click();
      await click("create-index-note");
      await page.getByRole("menuitem", { name: "打开本地文件…" }).waitFor();
      await page.keyboard.press("Escape");
      const strip = page.locator(".resource-tabstrip");
      assert.equal(await strip.evaluate(element => getComputedStyle(element).scrollbarWidth), "none");
      const selectedTab = strip.getByRole("tab", { selected: true });
      assert.equal(await selectedTab.evaluate(button => getComputedStyle(button).fontWeight), "600");
      assert.notEqual(await selectedTab.evaluate(button => getComputedStyle(button.parentElement).boxShadow), "none");
      const idleTab = strip.locator('.resource-tab:has([aria-selected="false"])').first();
      await idleTab.hover();
      await idleTab.locator('[data-resource-action="close-tab"]').hover();
      assert.notEqual(await idleTab.evaluate(tab => getComputedStyle(tab).backgroundColor), "rgba(0, 0, 0, 0)");
      const addTab = page.locator('.topbar [data-resource-action="new-tab"]');
      await addTab.hover();
      assert.notEqual(await addTab.evaluate(button => getComputedStyle(button).backgroundColor), "rgba(0, 0, 0, 0)");
      assert.ok(await strip.evaluate(element => {
        if (element.scrollWidth <= element.clientWidth) return true;
        element.scrollLeft = 0;
        element.dispatchEvent(new WheelEvent("wheel", { deltaY: 240, cancelable: true }));
        return element.scrollLeft > 0;
      }));
      await strip.getByRole("tab", { selected: true }).press("End");
      assert.equal(await page.evaluate(() => resourceWorkbench.active), await page.evaluate(() => resourceWorkbench.tabs.at(-1)));
      if (await indexPanel.isVisible()) await click("index");
      await indexPanel.waitFor({ state: "detached" });
      await click("index");
      await indexPanel.waitFor();
      for (const [kind, key] of [["start", "start"], ["note", noteKey], ["local-read", md.id],
        ["code", yaml.id], ["pdf", pdfItem.id], ["web-note", webKey]]) {
        if (kind === "web-note") {
          await open(noteKey);
          if (!await page.evaluate(key => resourceWorkbench.companion === key, noteKey)) {
            await page.locator('[data-resource-tab][aria-selected="true"]').click({ button: "right" });
    await click("companion");
          }
        }
        await open(key);
        if (kind === "pdf" || kind === "web-note") await page.waitForFunction(() => resourceDescriptor(resourceWorkbench.active)?.status === "ready");
        if (kind === "web-note") await splitNote.waitFor();
        assert.equal(await canvas.locator(":scope > .resource-reader").count(), kind === "web-note" ? 2 : 1);
        if (kind === "local-read") await page.locator(".resource-local-editor .kn-reading").waitFor();
        if (kind === "start") await neutralField(page.locator("[data-resource-omni]"));
        if (kind === "note") await neutralField(page.locator("[data-resource-title]"));
        await shot(`${theme}-${width}-${kind}`);
        if (kind === "web-note") {
          const openTabs = await page.evaluate(() => [...resourceWorkbench.tabs]);
          await click("exit-dual");
          assert.equal(await canvas.locator(":scope > .resource-reader").count(), 1);
          assert.deepEqual(await page.evaluate(() => [...resourceWorkbench.tabs]), openTabs, "explicit exit leaves both tabs open");
          assert.equal(await page.evaluate(() => resourceWorkbench.active), webKey);
        }
      }
      if (theme === "dark" && width === 1024) {
        await open(wiki.target);
        await openOutline();
        await shot("dark-1024-outline");
        await page.getByRole("button", { name: "关闭大纲" }).click();
      }
      await open(md.id);
      assert.equal(await page.locator(".resource-dual").count(), 0);
      await click("unlock");
      await page.locator(".resource-local-editor .kn-tiptap-content").filter({ visible: true }).waitFor();
      await shot(`${theme}-${width}-local-edit`);
      await click("file-lock");
      await page.locator(".resource-local-editor .kn-reading").filter({ visible: true }).waitFor();
      await page.locator('.navigation [data-value="active"]').click();
      const linked = page.locator(`.task-material-row [data-resource-action="quick-open"][data-key="${webKey}"]`);
      if (await linked.isVisible()) {
        assert.equal(await linked.innerText(), await page.evaluate(key => resourceDescriptor(key).title, webKey));
        await linked.click();
      } else if (await page.locator(`.task-unified-tabbar [role="tab"][data-key="${webKey}"]`).count()) {
        await page.locator(`.task-unified-tabbar [role="tab"][data-key="${webKey}"]`).click();
      }
      await page.locator(".task-unified-workbench").waitFor();
      await page.waitForFunction(() => resourceDescriptor(resourceVisibleKey())?.status === "ready");
      await shot(`${theme}-${width}-task-split`);
      await click("expand");
      console.log(`Resource workbench viewport passed: ${theme} ${width}x${height}`);
    }
    assert.deepEqual(h.errors, []);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible() && !win.isFocused())), true);
    console.log("Resource workbench flushing and restarting the isolated workspace.");
    await page.evaluate(() => flushSave());
    await h.close();
    h = await launchRepository(null, "resource-workbench-restart", "", [], { profile });
    await h.page.waitForFunction(() => resourceIndexLoaded);
    assert.equal(await h.page.evaluate(key => resourceWorkbench.web[key].favorite, webKey), true);
    assert.equal(await h.page.evaluate(key => resourceLinkedTasks(key)[0]?.id, webKey), flowTask.id);
    assert.ok(await h.page.evaluate(key => resourceWorkbench.tabs.includes(key), md.id));
    assert.deepEqual(h.errors, []);
    console.log("Resource workbench passed navigation, local-only reads and writes, conflicts, native views, task links and restart.");
  } catch (error) {
    if (h) {
      console.error("Renderer errors", h.errors);
      await captureHiddenPage(h.app, path.join(evidence, "failed.png"))
        .catch(captureError => console.warn("Could not capture failure:", captureError.message));
    }
    throw error;
  } finally {
    await h?.close({ force: true });
    await new Promise(resolve => server.close(resolve));
    await fs.rm(profile, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
