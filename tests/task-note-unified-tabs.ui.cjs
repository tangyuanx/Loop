const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

async function assertNeutralInput(field) {
  const inspect = () => field.evaluate(input => [input, input.parentElement].map(el => {
    const css = getComputedStyle(el);
    return {
      background: css.backgroundColor,
      shadow: css.boxShadow,
      outline: css.outlineStyle,
      outlineColor: css.outlineStyle === "none" ? "" : css.outlineColor,
      borders: ["Top", "Right", "Bottom", "Left"].map(side =>
        css["border" + side + "Width"] === "0px" ? "" : css["border" + side + "Color"]),
    };
  }));
  await field.blur();
  const idle = await inspect();
  await field.hover();
  const hover = await inspect();
  await field.focus();
  await field.evaluate(el => Promise.all([el, el.parentElement].flatMap(n => n.getAnimations().map(a => a.finished))));
  const focus = await inspect();
  for (const state of [idle, hover, focus]) {
    for (const surface of state) {
      for (const color of [surface.shadow, surface.outlineColor, ...surface.borders].flatMap(v => v.match(/rgba?\([^)]*\)/g) || [])) {
        const [r, g, b] = color.match(/\d+/g).slice(0, 3).map(Number);
        assert.ok(g < r + 12 || g < b + 12, `Expected neutral non-green border/shadow, got ${color}`);
      }
    }
  }
  assert.equal(focus[0].outline, "none");
  await field.blur();
}

async function run() {
  process.env.LOOP_UI_TEST_HIDDEN = "1";
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-ui-task-unified-tabs-")));
  const taskDir = path.join(profile, "task-notes-dir");
  const moveDir = path.join(profile, "moved-notes-dir");
  const globalDir = path.join(profile, "global-notes-dir");
  await Promise.all([taskDir, moveDir, globalDir].map(d => fs.mkdir(d, { recursive: true })));

  const emptyTask = task("task-empty", {
    title: "空白复杂任务",
    description: "验证无资料时顶栏保持极简。",
    nodes: [{ id: "node-empty-1", title: "初始步骤", status: "todo", children: [] }],
  });
  const mainTask = task("task-main", {
    title: "接口联调与文档沉淀",
    description: "验证方案 B 顶栏融合工作台页签与保存位置一等属性。",
    nodes: [
      { id: "node-1", title: "梳理鉴权方案", status: "todo", children: [] },
      { id: "node-2", title: "补齐异常重试", status: "todo", children: [] },
    ],
  });
  const lightItem = task("task-light", {
    title: "跟进周会纪要",
    kind: "light",
    memo: "会后把纪要整理成独立笔记。",
    nodes: [],
  });
  const nodeLinkedNote = {
    id: "note-node-source",
    title: "鉴权时序草稿",
    notes: "# 鉴权时序草稿\n\n来自节点沉淀的笔记。",
    creatorTaskId: mainTask.id,
    sourceNodeId: "node-1",
    knowledgeNote: {
      noteId: "note-node-source",
      title: "鉴权时序草稿",
      filePath: "",
      isDeleted: false,
    },
  };
  mainTask.knowledgeNoteIds = [nodeLinkedNote.id];
  lightItem.knowledgeNoteIds = [nodeLinkedNote.id];

  let h;
  try {
    h = await launchRepository({
      tasks: [emptyTask, mainTask, lightItem],
      knowledgeDocuments: [nodeLinkedNote],
      knowledgeWorkspace: {
        saveDirectoriesByTask: {
          [mainTask.id]: taskDir,
          [emptyTask.id]: moveDir,
        },
      },
      uiPreferences: {
        lastSeenAppVersion: require("../package.json").version,
        knowledgeDefaultSaveDir: globalDir,
      },
    }, "task-note-unified-tabs", "", [], { profile });

    const { page, app } = h;
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = dialog.showSaveDialog = async () => {
        throw new Error("Unexpected native picker in the hidden save-location test");
      };
    });
    await resizeRepositoryWindow(app, page, 1280, 820);

    // 1. Empty complex task stays minimal (no task-unified-tabbar)
    await page.locator(`[data-task-row="${emptyTask.id}"] .task-select`).click();
    assert.equal(await page.locator(".task-unified-tabbar").count(), 0, "empty task has no topbar tabs");
    assert.equal(await page.locator('[data-resource-action="task-add"]').count(), 1, "single + 资料 trigger in dock");

    // 2. Main task has linked note -> topbar shows unified tabbar + node inline badge
    await page.locator(`[data-task-row="${mainTask.id}"] .task-select`).click();
    await page.locator(".task-unified-tabbar").waitFor();
    const nodeBadge = page.locator(".node-kn-badge").first();
    await nodeBadge.waitFor();
    assert.match(await nodeBadge.innerText(), /鉴权时序草稿/);

    // Clicking the node badge opens the note directly in the task topbar tab (full workbench canvas)
    await nodeBadge.click();
    await page.locator(".task-unified-workbench").waitFor();
    assert.equal(await page.locator(".ws-task-head").count(), 0, "task header hidden when viewing note canvas");
    assert.equal(await page.locator(".app.list-collapsed").count(), 1, "task list auto-collapsed for note canvas");
    assert.equal(await page.locator('.task-unified-tabbar [role="tab"][aria-selected="true"]').innerText(), "鉴权时序草稿");
    const selectedTab = page.locator('.task-unified-tabbar [role="tab"][aria-selected="true"]');
    await selectedTab.press("Home");
    assert.equal(await selectedTab.innerText(), "处理流");
    await page.keyboard.press("ControlOrMeta+Shift+F");
    const focusTitle = page.locator('.app.task-focus .topbar [data-action="edit-task-title"]');
    await focusTitle.waitFor();
    assert.equal(await page.locator(".task-unified-tabbar").count(), 0);
    await page.locator(".task-work-main.is-unified-scroll").dispatchEvent("scroll");
    assert.equal(await focusTitle.isVisible(), true, "task focus keeps the editable title at the top of the flow");
    await page.locator(".tb-focus-exit").click();
    assert.equal(await selectedTab.innerText(), "处理流");
    await selectedTab.press("ArrowRight");
    assert.equal(await selectedTab.innerText(), "鉴权时序草稿");
    const checkPickerFocus = async () => {
      await page.locator('.task-unified-workbench [data-resource-action="note-menu"]').click();
      await page.locator('.resource-menu [data-resource-action="link-task"]').click();
      await assertNeutralInput(page.locator(".resource-task-picker-search input"));
      await page.keyboard.press("Escape");
    };
    await checkPickerFocus();

    // 3. Create new note from topbar + with task default save directory
    await page.locator('.task-unified-tabbar [data-resource-action="task-add"]').click();
    const pop = page.locator(".resource-add-popover");
    await pop.waitFor();
    const locPillInPop = pop.locator(".resource-add-loc-row .resource-loc-pill");
    await locPillInPop.waitFor();
    assert.match(await locPillInPop.innerText(), /task-notes-dir/);
    const titleInput = pop.locator("#resource-add-note");
    await assertNeutralInput(titleInput);
    await titleInput.fill("联调记录");
    await pop.getByRole("button", { name: "新建", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.task-unified-tabbar [role="tab"][aria-selected="true"]')?.textContent === "联调记录");
    const createdPath = path.join(taskDir, "联调记录.md");
    await page.waitForFunction(expected => {
      const note = resourceWorkbenchNote();
      return note?.knowledgeNote?.filePath === expected && !knowledgeFileWriteBusy.has(note.id);
    }, createdPath);
    assert.equal(await fs.readFile(createdPath, "utf8").then(() => true, () => false), true, "new note created directly in task default dir");

    // Save location pill in note header shows bound path
    const headLocPill = page.locator(".resource-doc-head .resource-loc-pill");
    await headLocPill.waitFor();
    assert.match(await headLocPill.innerText(), /task-notes-dir\/联调记录\.md/);

    // 4. Move save location atomically to moveDir (old file deleted, new file created)
    const noteId = await page.evaluate(() => resourceWorkbenchNote()?.id);
    const moved = await page.evaluate(async ({ noteId, moveDir }) => {
      return moveKnowledgeTask(noteId, { targetDirectory: moveDir });
    }, { noteId, moveDir });
    assert.equal(moved?.success, true, JSON.stringify(moved));
    const movedPath = path.join(moveDir, "联调记录.md");
    assert.equal(await fs.access(movedPath).then(() => true, () => false), true, "moved file exists at destination");
    assert.equal(await fs.access(createdPath).then(() => true, () => false), false, "old file removed after move");
    assert.match(await headLocPill.innerText(), /moved-notes-dir\/联调记录\.md/);

    // 5. Rename note in title input -> syncs disk filename
    const docTitle = page.locator(".resource-doc-head [data-resource-title]");
    await assertNeutralInput(docTitle);
    await docTitle.fill("联调记录最终版");
    await docTitle.press("Enter");
    const renamedPath = path.join(moveDir, "联调记录最终版.md");
    await page.waitForFunction(expected => resourceWorkbenchNote()?.knowledgeNote?.filePath === expected, renamedPath);
    assert.equal(await fs.access(renamedPath).then(() => true, () => false), true, "disk filename synced on title rename");
    assert.equal(await fs.access(movedPath).then(() => true, () => false), false, "old filename removed after rename");

    // 6. Spacious 2-column split (对照处理流) hides BOTH nav & list, then exits cleanly
    await page.locator('[data-resource-action="task-toggle-split"]').click();
    await page.locator(".task-unified-split").waitFor();
    assert.equal(await page.locator(".app.sidebar-hidden.list-collapsed").count(), 1, "split hides both nav and task list");
    assert.equal(await page.locator(".task-unified-split-flow").isVisible(), true);
    assert.equal(await page.locator(".task-unified-split-kb .task-unified-workbench").isVisible(), true);
    await page.locator('[data-resource-action="task-toggle-split"]').click();
    await page.locator(".task-unified-split").waitFor({ state: "detached" });
    assert.equal(await page.locator(".app.sidebar-hidden").count(), 0, "nav restored when exiting split");
    assert.equal(await page.locator(".app.list-collapsed").count(), 1, "list remains collapsed on full note canvas");

    // 7. Close tab (×) NEVER unlinks note from task
    const closeBtn = page.locator('.task-unified-tabbar [data-resource-action="task-tab-close"][data-key="note:' + noteId + '"]');
    await closeBtn.click();
    await page.locator('.task-unified-tabbar [data-resource-action="task-tab-close"][data-key="note:' + nodeLinkedNote.id + '"]').click();
    await page.locator(".ws-task-head").waitFor();
    const stillLinked = await page.evaluate(({ taskId, noteId }) => {
      const t = state.tasks.find(item => item.id === taskId);
      return t?.knowledgeNoteIds?.includes(noteId) === true;
    }, { taskId: mainTask.id, noteId });
    assert.equal(stillLinked, true, "closing task tab never unlinks note from task");

    // 8. Light task linked note strip + one-click return chip
    await page.locator(`[data-task-row="${lightItem.id}"] .task-select`).click();
    const ltMatRow = page.locator(".lt-mat-row");
    await ltMatRow.waitFor();
    const ltPill = ltMatRow.locator(".lt-mat-pill").first();
    assert.match(await ltPill.innerText(), /鉴权时序草稿/);
    await ltPill.click();
    await page.locator(".light-return-chip").waitFor();
    await page.locator(".light-return-chip").click();
    await ltMatRow.waitFor();
    await ltMatRow.locator(".lt-mat-add").click();
    await pop.locator(`[data-resource-action="task-attach"][data-key="note:${noteId}"]`).click();
    await page.locator(".light-return-chip").click();
    await ltMatRow.getByText("联调记录最终版", { exact: true }).waitFor();

    // 9. Dark theme neutral input focus check (zero green border)
    await page.evaluate(() => { state.theme = "dark"; render(); });
    await page.locator('button[data-action="close-light-float"]').click();
    await page.locator(`[data-task-row="${mainTask.id}"] .task-select`).click();
    await page.locator('.task-unified-tabbar [data-resource-action="task-add"]').click();
    await assertNeutralInput(page.locator("#resource-add-note"));
    await page.keyboard.press("Escape");
    await nodeBadge.click();
    await checkPickerFocus();
    await assertNeutralInput(docTitle);

    // 10. Settings global default save location row
    await page.locator('.navigation [data-action="toggle-settings"]').click();
    await page.getByRole("button", { name: "数据与备份" }).click();
    const settingsDoc = page.locator("[data-settings-document]");
    await settingsDoc.getByText("知识笔记默认保存位置").waitFor();
    assert.match(await settingsDoc.innerText(), /global-notes-dir/);

    assert.deepEqual(h.errors, [], `Unexpected renderer errors: ${JSON.stringify(h.errors)}`);
    console.log("PASS task-note-unified-tabs hidden Electron UI checks (light + dark, tabs, split, save-location, move, rename, light-task, settings)");
  } finally {
    await h?.close({ force: true });
    await fs.rm(profile, { recursive: true, force: true });
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
