const assert = require("node:assert/strict");
const path = require("node:path");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

(async () => {
  const ownerId = "target/中文";
  const noteTitle = "实施步骤与现场整理记录的长章节标题用于检查省略";
  const recentId = "recent-note";
  const secondaryId = "secondary-note";
  const stamp = new Date().toISOString();
  const h = await launchRepository({
    activeTaskId: "start",
    tasks: [
      task("start", { title: "开始检查" }),
      task(ownerId, {
        title: "联查目标", status: "done", resolvedAt: stamp, hypothesis: "联查进展",
        knowledgeNoteIds: [ownerId, secondaryId],
        notes: `# 交付记录\n\n## ${noteTitle}\n\n这是知识笔记中的词句联查。\n`,
        nodes: [{
          id: "parent", title: "折叠父节点", collapsed: true, children: [{
            id: "done", title: "归档步骤", status: "done", conclusion: "```text\n联查结论 <script>\n```",
          }, { id: "review", title: "联查待确认", status: "review" }],
        }],
      }),
      task("capture", { title: "速记收件", captureSource: "today-widget", description: "联查速记正文" }),
    ],
    knowledgeDocuments: [
      { id: secondaryId, creatorTaskId: ownerId, title: "副页", notes: "# 副页", createdAt: stamp, updatedAt: stamp },
      { id: recentId, title: "本地记录", notes: "# 本地记录\n\n最近打开的联查文本", createdAt: stamp, updatedAt: stamp },
    ],
    knowledgeWorkspace: { recentIds: [recentId] },
  }, "command-palette");
  const { page, app, errors } = h;
  const shortcut = process.platform === "darwin" ? "Meta+k" : "Control+k";
  const entry = page.locator(".tb-cmdk");
  const palette = page.locator(".command-palette");
  const input = palette.getByRole("combobox");
  const option = (type, text) => palette.locator(`.pal-item[data-kind="${type}"]`).filter({ hasText: text });
  const activeScope = () => palette.locator(".pal-scopes .on").getAttribute("data-scope");
  const selectedPreview = () => palette.locator(".pal-pv-title").innerText();
  const focusIs = locator => locator.evaluate(element => document.activeElement === element);
  const enter = async value => {
    await page.keyboard.press(shortcut);
    await input.fill(value);
    await input.press("Enter");
  };
  try {
    await resizeRepositoryWindow(app, page, 1280, 850);
    await entry.click();
    assert.equal(await focusIs(input), true);
    assert.equal(await entry.getAttribute("aria-expanded"), "true");
    await input.press(shortcut);
    await palette.waitFor({ state: "detached" });
    assert.equal(await focusIs(entry), true);
    await page.locator('[data-action="open-list-search"]').click();
    const local = page.locator("#search");
    await local.fill("开始");
    await local.press(shortcut);
    assert.equal(await focusIs(input), true);
    await input.press("Escape");
    assert.equal(await focusIs(local), true);
    assert.equal(await local.inputValue(), "开始");
    await local.press(shortcut);
    await page.locator(".command-backdrop").click({ position: { x: 5, y: 5 } });
    assert.equal(await focusIs(local), true);

    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await entry.click();
      const field = palette.locator(".command-search");
      const appearance = () => field.evaluate(host => {
        const outer = getComputedStyle(host), inner = getComputedStyle(host.querySelector("input"));
        return { outer: { background: outer.backgroundColor, outline: outer.outlineStyle, border: outer.borderBottomColor, shadow: outer.boxShadow },
          inner: { background: inner.backgroundColor, border: inner.borderBottomWidth, outline: inner.outlineStyle, shadow: inner.boxShadow } };
      });
      const focused = await appearance();
      await input.evaluate(el => el.blur());
      await field.hover();
      const idle = await appearance();
      assert.equal(focused.outer.background, idle.outer.background);
      assert.equal(focused.outer.outline, "none");
      assert.equal(idle.outer.shadow, "none");
      assert.equal(focused.outer.shadow, "none");
      assert.notEqual(focused.outer.border, idle.outer.border);
      for (const value of [focused.outer.border]) {
        const [, r, g, b] = value.match(/rgba?\((\d+), (\d+), (\d+)/).map(Number);
        assert.ok(g <= r + 5 && g <= b + 5);
      }
      assert.deepEqual(focused.inner, { background: "rgba(0, 0, 0, 0)", border: "0px", outline: "none", shadow: "none" });
      assert.deepEqual(focused.inner, idle.inner);
      await input.fill("联查");
      const shotDir = process.env.LOOP_REVIEW_OUTPUT;
      if (shotDir) await page.screenshot({ path: path.join(shotDir, `palette-${theme}.png`) });
      await input.press("Escape");
    }

    await page.keyboard.press(shortcut);
    await input.fill("联查");
    for (const type of ["task", "node", "note", "quick"]) {
      assert.ok(await palette.locator(`.pal-item[data-kind="${type}"] mark`).count(), type);
    }
    assert.match(await palette.locator('[data-scope="all"]').innerText(), /6$/);
    assert.match(await palette.locator('[data-scope="node"]').innerText(), /2$/);
    assert.match(await palette.locator('[data-scope="note"]').innerText(), /2$/);
    const longBadge = option("note", noteTitle).locator(".pal-badge");
    assert.equal(await longBadge.getAttribute("title"), noteTitle);
    assert.equal(await longBadge.evaluate(el => getComputedStyle(el).textOverflow === "ellipsis" && el.clientWidth <= 116 && el.scrollWidth > el.clientWidth), true);
    const before = await selectedPreview();
    await input.evaluate(el => { window.paletteFirstOption = document.getElementById(el.getAttribute("aria-activedescendant")); });
    await input.press("ArrowDown");
    assert.notEqual(await selectedPreview(), before);
    assert.equal(await page.evaluate(() => window.paletteFirstOption === document.querySelector(".pal-item")), true);
    await option("quick", "速记收件").hover();
    assert.equal(await selectedPreview(), "速记收件");

    await input.press("Tab");
    assert.equal(await activeScope(), "task");
    await input.press("Shift+Tab");
    assert.equal(await activeScope(), "all");
    assert.equal(await focusIs(input), true);
    for (const [value, type, label] of [[">", "cmd", "命令模式"], ["#", "node", "节点与结论"], ["@", "note", "知识笔记"]]) {
      await input.fill(value);
      assert.equal(await activeScope(), type);
      assert.match(await palette.locator(".pal-prefix").innerText(), new RegExp(label));
      assert.equal(await palette.locator(`.pal-item:not([data-kind="${type}"])`).count(), 0);
    }
    await input.fill("#联查结论");
    await input.dispatchEvent("compositionstart");
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229, bubbles: true });
    assert.equal(await palette.count(), 1);
    await input.dispatchEvent("compositionend");
    await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true });
    assert.equal(await palette.count(), 1);
    await input.press("Escape");

    await page.evaluate(() => { shellHideCompletedNodes = true; shellReviewOnly = true; });
    await enter("#联查结论");
    const conclusion = page.locator('.flow-row[data-node-id="done"] .node-conclusion-preview');
    await conclusion.waitFor();
    assert.match(await conclusion.innerText(), /联查结论 <script>/);
    await page.locator('.flow-row[data-node-id="done"] .node-conclusion-preview.jump-flash').waitFor();
    assert.equal(await page.evaluate(() => {
      const parent = findNode(shellActiveTask().nodes, "parent");
      return parent.collapsed && shellHideCompletedNodes && shellReviewOnly && state.selectedNodeId === "done";
    }), true);

    await enter("@词句联查");
    const find = page.locator(".kn-find [name=search]:visible");
    await find.waitFor();
    assert.equal(await find.inputValue(), "词句联查");
    assert.equal(await page.locator(".kn-find-count:visible").innerText(), "1/1");
    assert.equal(await page.evaluate(() => knowledgeActiveDocument()?.id), ownerId);
    await find.press(shortcut);
    assert.match(await palette.locator('.pal-list [aria-label="最近访问"] .pal-item').first().innerText(), /联查目标/);
    assert.equal(await palette.locator('.pal-list [aria-label="最近访问"] .pal-item').first().getAttribute("data-kind"), "note");
    await input.press("Escape");
    await enter("@最近打开的联查文本");
    assert.equal(await page.evaluate(() => knowledgeActiveDocument()?.id), recentId);
    await enter("@副页");
    assert.equal(await page.evaluate(() => knowledgeActiveDocument()?.id), secondaryId);
    await enter(">切换知识笔记源码");
    await page.waitForFunction(() => knowledgeCurrentEntry()?.mode === "source");
    await enter(">切回知识笔记富文本");
    await page.waitForFunction(() => knowledgeCurrentEntry()?.mode === "edit");
    await enter(">开启知识笔记双栏");
    await page.locator(".resource-dual").waitFor();
    assert.equal(await page.locator(".resource-dual .knowledge-pane").count(), 2);
    await enter(">合并知识笔记");
    await page.locator(".resource-dual").waitFor({ state: "detached" });

    await page.keyboard.press(shortcut);
    await palette.locator('[data-scope="quick"]').click();
    await input.fill("联查速记正文");
    await input.press("Enter");
    assert.equal(await page.evaluate(() => state.quickInboxOpen && state.activeTaskId === "capture"), true);
    await page.locator('[data-task-row="capture"].selected').waitFor();
    await enter(`loop://task/${encodeURIComponent(ownerId)}`);
    assert.equal(await page.evaluate(() => state.taskPane === "flow" && !state.quickInboxOpen && shellActiveTask().id), ownerId);
    assert.equal(await page.locator(".task-item.selected.done").count(), 1);

    for (const [query, route] of [["日历", "calendar"], ["回顾", "review"], ["最近删除", "trash"], ["今日", "today"]]) {
      await enter(`>前往「${query}」`);
      assert.equal(await page.evaluate(() => shellRoute()), route);
      assert.equal(await entry.isVisible(), true);
    }
    await enter(`loop://task/${encodeURIComponent(ownerId)}`);
    assert.equal(await page.evaluate(() => shellRoute() === "today" && state.todayDoneOpen), true);
    await enter(">前往「任务」");
    assert.equal(await page.evaluate(() => shellRoute()), "tasks");
    await enter(">新建任务或速记");
    await page.locator("#create-form").waitFor();
    await page.keyboard.press("Escape");

    await page.evaluate(() => LoopManual27.open());
    await page.keyboard.press(shortcut);
    assert.equal(await focusIs(page.locator("#manual27-search")), true);
    assert.equal(await palette.count(), 0);
    await entry.click();
    await input.press(shortcut);
    await palette.waitFor({ state: "detached" });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .find(window => window.webContents.getURL().endsWith("/app/renderer/index.html")).webContents.setZoomFactor(2));
    await page.waitForFunction(() => innerWidth < 720);
    await entry.click();
    assert.equal(await entry.locator("span").isVisible(), false);
    assert.equal(await palette.locator(".pal-pv").isVisible(), false);
    const margins = await palette.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return [rect.left, innerWidth - rect.right];
    });
    assert.ok(margins.every(margin => margin >= 15.5), `Expected 16px on each side, got ${margins.join(" and ")}`);
    await input.press("Escape");

    await page.evaluate(() => { dataTransferInProgress = true; });
    await page.keyboard.press(shortcut);
    assert.equal(await palette.count(), 0);
    await page.evaluate(() => { dataTransferInProgress = false; });
    assert.deepEqual(errors, []);
    console.log("Command palette passed in real Electron.");
  } finally {
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
