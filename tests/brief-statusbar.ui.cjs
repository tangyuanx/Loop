const { openTaskHistory, assertNoWorkbenchCompletion } = require('./workbench-helpers.cjs');
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { readKnowledgeDocument } = require("../app/main/knowledge-file.cjs");
const { verifyWorkspaceBackup } = require("../app/main/workspace-backup.cjs");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

process.env.LOOP_UI_TEST_HIDDEN = "1";

(async () => {
  const output = process.env.LOOP_REVIEW_OUTPUT;
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "loop-statusbar-note-"));
  const file = path.join(fixture, "当前笔记.md");
  const localText = "# Loop 本机版本\n";
  await fs.writeFile(file, localText);
  const diskNote = await readKnowledgeDocument(file);
  const h = await launchRepository({ activeTaskId: "brief", tasks: [
    task("brief", { title: "简报验收", description: "背景", hypothesis: "进展", notes: localText,
      knowledgeNote: { ...diskNote, title: "当前笔记", documentState: "SAVED", noteId: "brief-file" },
      nodes: [{ id: "first", title: "推进事项", children: [] }] }),
    task("quick", { title: "速记验收", notes: "测试速记", captureSource: "today-widget", order: 2 }),
    task("blank", { title: "首次处理流", order: 3 }),
  ] }, "brief-statusbar");
  const { page, app, profile } = h;
  const anchor = page.locator(".nav-bottom .sb-btn");
  const banner = page.locator(".workspace-save-alert");
  const pop = page.locator(".sb-pop");
  const conclusion = page.locator('[data-brief21-key="brief:conclusion"]');
  const shot = async (name, locator = page) => {
    if (output) {
      await fs.mkdir(output, { recursive: true });
      await locator.screenshot({ path: path.join(output, name + ".png") });
    }
  };
  const checkAnchor = async () => {
    await pop.waitFor();
    await page.waitForFunction(() => {
      const pop = document.querySelector(".sb-pop");
      const anchor = document.querySelector(".nav-bottom .sb-btn");
      const popRect = pop.getBoundingClientRect(), anchorRect = anchor.getBoundingClientRect();
      return Math.abs(anchorRect.top - popRect.bottom - 8) < 0.5 && Math.abs(anchorRect.left - popRect.left) < 0.5;
    }).catch(async error => {
      console.error("Save status popover geometry", { popup: await pop.boundingBox(), anchor: await anchor.boundingBox() });
      throw error;
    });
    assert.equal(await pop.evaluate(el => el.style.top), "");
    assert.equal(await pop.evaluate(el => getComputedStyle(el).width), "316px");
    assert.equal(await pop.locator("[data-sb-st]").count(), 0);
  };
  const waitStatus = async kind => { await page.locator(`.sb-btn.${kind}`).waitFor({ state: "attached" }); };
  const clickStatus = async () => { await anchor.click(); await checkAnchor(); };
  const toggleNav = () => page.locator('.app [data-action="toggle-nav"]:visible').click();
  const noFooter = async () => assert.equal(await page.locator(".workspace-foot, [data-flow-shortcuts]").count(), 0);
  const switchPane = pane => pane === "notes" ? require("./workbench-helpers.cjs").openLegacyTaskNotes(page) : page.locator(`[data-pane="${pane}"]`).click();
  const flow = () => page.evaluate(() => {
    state.activeTaskId = "brief";
    state.taskPane = "flow";
    state.calendarOpen = state.reviewOpen = state.settingsOpen = state.trashOpen = false;
    render();
  });
  try {
    await resizeRepositoryWindow(app, page, 1260, 860);
    assert.deepEqual(await anchor.evaluate(button => {
      const dot = getComputedStyle(button, "::before");
      return [button.offsetWidth, button.offsetHeight, dot.width, dot.height, button.textContent];
    }), [24, 24, "6px", "6px", ""]);
    assert.equal(await anchor.evaluate(button => button.previousElementSibling.dataset.action), "toggle-settings");
    assert.equal(await anchor.evaluate(button => button.nextElementSibling.hasAttribute("data-brand-update-slot")), true);
    await app.evaluate(({ dialog }, taskData) => {
      dialog.showMessageBox = async () => ({ response: 1 });
      const fs = process.mainModule.require("node:fs/promises");
      const rename = fs.rename;
      fs.rename = async (from, to, ...rest) => {
        if (to === taskData) {
          if (global.statusbarWriteFailure) throw Object.assign(new Error("测试磁盘写入失败"), { code: "ENOSPC" });
          if (global.statusbarHoldWrite) await new Promise(resolve => { global.statusbarReleaseWrite = resolve; });
        }
        return rename(from, to, ...rest);
      };
    }, path.join(profile, "task-data.json"));

    for (const theme of ["light", "dark"]) {
      await flow();
      await page.evaluate(theme => {
        state.theme = theme;
        shellActiveTask().conclusion = "";
        brief21SetOpen("brief", false);
        render();
      }, theme);
      const summary = page.locator(".brief-h .brief-preview");
      assert.equal(await summary.textContent(), "进展");
      await shot(theme + "-brief-progress", page.locator(".brief-h"));
      await summary.click();
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.k), "judge");
      await conclusion.focus();
      assert.equal(await conclusion.evaluate(el => document.activeElement === el), true);
      await conclusion.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
      const focus = await conclusion.evaluate(el => {
        const style = getComputedStyle(el);
        const row = getComputedStyle(el.closest(".brief-row"));
        return { border: style.borderTopWidth, outline: style.outlineStyle, shadow: style.boxShadow,
          background: style.backgroundColor, parentShadow: row.boxShadow,
          surface: getComputedStyle(el.closest(".brief-content")).backgroundColor };
      });
      assert.equal(focus.border, "0px");
      assert.equal(focus.outline, "none");
      assert.equal(focus.parentShadow, "none");
      assert.equal(focus.shadow, "none");
      assert.equal(focus.background, "rgba(0, 0, 0, 0)");
      assert.equal(focus.surface, theme === "light" ? "rgba(19, 23, 31, 0.024)" : "rgba(255, 255, 255, 0.04)");
      await shot(theme + "-brief-focus", page.locator(".brief21-docked"));
      for (const key of ["Tab", "Enter", "Escape"]) {
        await conclusion.dispatchEvent("keydown", { key, shiftKey: key === "Tab", isComposing: true, keyCode: 229 });
        assert.equal(await conclusion.evaluate(el => document.activeElement === el), true);
      }
      await conclusion.press("Shift+Tab");
      const progress = page.locator('[data-edit="brief"][data-k="judge"]');
      assert.equal(await progress.evaluate(el => document.activeElement === el), true);
      await progress.press("Shift+Tab");
      const background = page.locator('[data-edit="brief"][data-k="bg"]');
      assert.equal(await background.evaluate(el => document.activeElement === el), true);
      await background.press("Tab");
      await progress.press("Tab");
      await conclusion.press("Tab");
      assert.equal(await conclusion.evaluate(el => document.activeElement === el), false);
      await conclusion.fill("本次编辑按 Escape 撤销");
      await conclusion.press("Escape");
      await page.waitForFunction(() => document.activeElement?.dataset.k !== "concl");
      assert.equal(await conclusion.inputValue(), "");
      await page.evaluate(() => flushSave());
      await app.evaluate(() => { global.statusbarHoldWrite = true; });
      const firstLine = "原型第一行预览 " + "这是针对固定属性坞的长结论。".repeat(20);
      await conclusion.fill(firstLine + "\n第二行不出现在预览中");
      await waitStatus("saving");
      assert.match(await anchor.getAttribute("aria-label"), /正在保存到本机/);
      assert.equal(await anchor.evaluate(button => getComputedStyle(button, "::before").animationName), "sbPulse");
      await clickStatus();
      await shot(theme + "-saving", pop);
      await page.keyboard.press("Escape");
      await app.evaluate(() => { global.statusbarHoldWrite = false; global.statusbarReleaseWrite?.(); });
      await conclusion.focus();
      await conclusion.press("Enter");
      await page.waitForFunction(() => document.activeElement?.dataset.k !== "concl");
      await waitStatus("saved");
      assert.match(await anchor.getAttribute("title"), /已保存到本机 · \d{2}:\d{2}/);
      await page.locator("[data-brief21-toggle]").click();
      const preview = page.locator(".brief-preview");
      assert.equal(await preview.textContent(), "结论" + firstLine);
      assert.ok(await preview.evaluate(el => {
        const dock = el.nextElementSibling.getBoundingClientRect();
        return el.scrollWidth > el.clientWidth && el.getBoundingClientRect().right <= dock.left;
      }));
      assert.deepEqual(await preview.evaluate(el => [getComputedStyle(el).fontSize, getComputedStyle(el).textOverflow, getComputedStyle(el).maxWidth]), ["12px", "ellipsis", "420px"]);
      await page.evaluate(() => { document.documentElement.removeAttribute("data-brief-sans"); });
      assert.equal(await preview.evaluate(el => getComputedStyle(el).fontSize), "12.5px");
      await page.evaluate(() => { document.documentElement.setAttribute("data-brief-sans", ""); });
      await shot(theme + "-brief-preview", page.locator(".brief-h"));
      await preview.click();
      assert.equal(await conclusion.evaluate(el => document.activeElement === el), true);

      await app.evaluate(() => { global.statusbarWriteFailure = true; });
      await conclusion.fill("磁盘失败后保留并重试 " + theme);
      await waitStatus("error");
      await banner.getByText("本机保存失败").waitFor();
      await clickStatus();
      assert.match(await pop.innerText(), /测试磁盘写入失败/);
      await page.keyboard.press("Escape");
      assert.equal(await anchor.evaluate(button => button === document.activeElement), true);
      await toggleNav();
      await anchor.waitFor({ state: "hidden" });
      await page.locator(".navigation").waitFor({ state: "hidden" });
      await shot(theme + "-save-alert");
      await banner.getByRole("button", { name: "导出备份…" }).click();
      await page.locator("#encrypted-backup-fields").waitFor();
      await page.keyboard.press("Escape");
      await page.evaluate(() => {
        window.clearTimeout(saveTimer);
        saveTimer = 0;
      });
      await page.waitForFunction(() => !saveInFlight);
      await app.evaluate(() => { global.statusbarWriteFailure = false; });
      await banner.getByRole("button", { name: "重试保存" }).click();
      await waitStatus("saved");
      await banner.waitFor({ state: "detached" });
      assert.equal(JSON.parse(await fs.readFile(path.join(profile, "task-data.json"), "utf8")).tasks[0].conclusion,
        "磁盘失败后保留并重试 " + theme);
      const notice = page.locator(".workspace-feedback");
      await notice.getByText("本机保存已恢复正常").waitFor();
      await notice.getByRole("button", { name: "关闭操作反馈" }).click();
      await toggleNav();
      await page.waitForFunction(() => !document.getAnimations().some(a => a.playState === "running" && a.effect.getComputedTiming().endTime !== Infinity));
      await noFooter();
      await shot(theme + "-workspace-dot");
      await clickStatus();
      await shot(theme + "-saved", pop);
      await shot(theme + "-snapshot-popover");
      await page.keyboard.press("Escape");

      await switchPane("notes");
      await page.locator(".knowledge-pane[data-task-id]").waitFor();
      const fileText = "# 外部版本 " + theme + "\n";
      await fs.writeFile(file, fileText);
      await waitStatus("conflict");
      if (await page.locator("[data-knowledge-conflict]").isVisible()) await page.keyboard.press("Escape");
      await toggleNav();
      await anchor.waitFor({ state: "hidden" });
      await page.locator(".navigation").waitFor({ state: "hidden" });
      await shot(theme + "-conflict-alert");
      await banner.getByRole("button", { name: theme === "light" ? "保留本机版本" : "载入磁盘版本" }).click();
      await waitStatus("saved");
      await banner.waitFor({ state: "detached" });
      await toggleNav();
      assert.equal(await fs.readFile(file, "utf8"), theme === "light" ? localText : fileText);
      assert.equal(await page.evaluate(() => knowledgeActiveDocument().notes), theme === "light" ? localText : fileText);
    }

    await toggleNav();
    await anchor.waitFor({ state: "hidden" });
    await page.locator(".navigation").waitFor({ state: "hidden" });
    await page.evaluate(() => {
      dataProtectionMessage = "恢复未完成，已暂停写入。";
      dataTransferInProgress = true;
      updateLocalSaveReceipt();
    });
    await banner.getByText("只读保护 · 未写入").waitFor();
    await shot("dark-protected-alert");
    await banner.getByRole("button", { name: "数据与备份" }).click();
    await page.locator('[data-current-settings="data"]').waitFor();
    await banner.getByText("只读保护 · 未写入").waitFor();
    assert.equal(await page.locator('[data-action="open-backup-restore"]').isDisabled(), true);
    assert.equal(await page.locator('[data-action="open-encrypted-backup"]').isDisabled(), true);
    await page.evaluate(() => {
      dataProtectionMessage = "";
      dataTransferInProgress = false;
      updateLocalSaveReceipt();
    });
    await banner.waitFor({ state: "detached" });
    await page.locator(".topbar-back-btn").click();
    if (!await anchor.isVisible()) {
      await toggleNav();
      await page.waitForFunction(() => !document.getAnimations().some(a => a.playState === "running" && a.effect.getComputedTiming().endTime !== Infinity));
    }

    await clickStatus();
    const snapshot = pop.getByRole("button", { name: "立即创建保护快照" });
    await snapshot.click();
    await page.waitForFunction(() => dataBackupOverview?.snapshots.some(snapshot => snapshot.kind === "manual"));
    const snapshotId = await page.evaluate(() => dataBackupOverview.snapshots.find(snapshot => snapshot.kind === "manual").id);
    assert.match(await pop.locator(".sb-pop-meta").innerText(), /\d+ 份/);
    await verifyWorkspaceBackup(path.join(profile, "workspace-snapshots", snapshotId));
    await pop.getByRole("button", { name: "导出加密备份…" }).click();
    await page.locator("#encrypted-backup-fields").waitFor();
    await page.keyboard.press("Escape");
    await clickStatus();
    await pop.getByRole("button", { name: "打开数据与备份设置" }).click();
    await page.locator('[data-current-settings="data"]').waitFor();
    await noFooter();
    assert.match(await page.locator("[data-verified-snapshots]").innerText(), /保护快照/);
    for (const route of ["calendarOpen", "reviewOpen", "trashOpen"]) {
      await page.evaluate(route => {
        state.calendarOpen = state.reviewOpen = state.settingsOpen = state.trashOpen = false;
        state[route] = true;
        render();
      }, route);
      await noFooter();
      await clickStatus();
      await page.keyboard.press("Escape");
    }
    await flow();
    await openTaskHistory(page);
    await noFooter();
    await page.keyboard.press("Escape");
    await switchPane("notes");
    const metadata = page.locator(".knowledge-pane [data-kn-status-meta]");
    const wordCount = metadata.locator("[data-note-metadata]");
    const originalCount = await wordCount.textContent();
    assert.match(originalCount, /\d+ 字/);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.statusTestCopiedPath = text; } } });
    });
    await metadata.getByRole("button").click();
    assert.equal(await page.evaluate(() => window.statusTestCopiedPath), await page.evaluate(() => knowledgeRelativePath(knowledgeActiveDocument())));
    const editor = page.locator(".kn-tiptap-content[contenteditable='true']");
    await editor.click();
    await page.keyboard.insertText("更新统计");
    await page.waitForFunction(old => document.querySelector("[data-note-metadata]").textContent !== old, originalCount);
    await shot("dark-knowledge-metadata");
    await page.locator('[data-task-row="blank"] .task-select').click();
    await switchPane("flow");
    await page.locator(".flow-start .add-node").waitFor();
    assert.equal(await page.locator(".flow-start kbd").count(), 0);
    await noFooter();
    await page.locator('.navigation [data-value="today"]').click();
    await page.locator('.quick-inbox-button').click();
    await page.locator('[data-task-row="quick"] .task-select').click();
    await noFooter();
    await page.locator("#quickBody").fill("速记编辑更新");
    await assertNoWorkbenchCompletion(page, ".note-ws");
    assert.equal(await page.locator(".note-ws-head [data-quick-word-count]").innerText(), "6 字");
    await page.evaluate(() => { state.activeTaskId = null; state.searchOpen = true; state.query = "无匹配状态栏测试"; render(); });
    await page.locator(".workspace-empty").waitFor();
    await noFooter();
    assert.deepEqual(h.errors, []);
    console.log("PASS: brief preview and keyboard, navigation save indicator, real retry and conflict actions, protected workspace, snapshots and footer removal");
  } catch (error) {
    if (output) {
      await shot("last-failure").catch(() => {});
      console.error(await page.evaluate(() => ({
        theme: state.theme, status: workspaceSaveStatus().kind, active: saveStatusAction,
        overlay: shellOverlay()?.innerText, fileState: knowledgeActiveDocument()?.knowledgeNote?.documentState,
        recoveryErrors: [...knowledgeRecoveryWriteErrors.values()].map(error => error.message),
      })));
    }
    throw error;
  } finally {
    await h.close();
    await fs.rm(fixture, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
