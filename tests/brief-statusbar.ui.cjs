const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { readKnowledgeDocument } = require("../app/main/knowledge-file.cjs");
const { verifyWorkspaceBackup } = require("../app/main/workspace-backup.cjs");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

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
  ] }, "brief-statusbar");
  const { page, app, profile } = h;
  const bar = page.locator(".statusbar");
  const anchor = bar.locator(".sb-btn");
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
      const anchor = document.querySelector(".sb-btn");
      return Math.abs(anchor.getBoundingClientRect().top - pop.getBoundingClientRect().bottom - 8) < 0.5;
    });
    assert.equal(await pop.evaluate(el => el.style.top), "");
    assert.equal(await pop.evaluate(el => getComputedStyle(el).width), "316px");
    assert.equal(await pop.locator("[data-sb-st]").count(), 0);
  };
  const waitStatus = async kind => { await page.locator(`.sb-btn.${kind}`).waitFor(); };
  const clickStatus = async () => { await anchor.click(); await checkAnchor(); };
  const switchPane = pane => page.locator(`[data-pane="${pane}"]`).click();
  const flow = () => page.evaluate(() => {
    state.activeTaskId = "brief";
    state.taskPane = "flow";
    state.calendarOpen = state.reviewOpen = state.settingsOpen = state.trashOpen = false;
    render();
  });
  try {
    await resizeRepositoryWindow(app, page, 1260, 860);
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
      const warning = page.locator(".brief-h .brief-missing-conclusion");
      assert.equal(await warning.textContent(), "缺结论 · 去补写");
      await shot(theme + "-brief-missing", page.locator(".brief-h"));
      await warning.click();
      assert.equal(await conclusion.evaluate(el => document.activeElement === el), true);
      const focus = await conclusion.evaluate(el => {
        const style = getComputedStyle(el);
        const row = getComputedStyle(el.closest(".brief-row"));
        return { border: style.borderTopWidth, outline: style.outlineStyle, shadow: style.boxShadow,
          background: style.backgroundColor, parentShadow: row.boxShadow };
      });
      assert.deepEqual(focus, {
        border: "0px", outline: "none",
        shadow: theme === "light" ? "rgb(142, 143, 149) 0px -1px 0px 0px inset" : "rgb(140, 141, 148) 0px -1px 0px 0px inset",
        background: theme === "light" ? "rgba(24, 26, 32, 0.067)" : "rgba(255, 255, 255, 0.086)",
        parentShadow: "none",
      });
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
      assert.equal(await anchor.innerText(), "正在保存到本机…");
      await clickStatus();
      await shot(theme + "-saving", pop);
      await page.keyboard.press("Escape");
      await app.evaluate(() => { global.statusbarHoldWrite = false; global.statusbarReleaseWrite?.(); });
      await conclusion.focus();
      await conclusion.press("Enter");
      await page.waitForFunction(() => document.activeElement?.dataset.k !== "concl");
      await waitStatus("saved");
      assert.match(await anchor.locator(".sb-time").textContent(), /^\d{2}:\d{2}$/);
      await page.locator("[data-brief21-toggle]").click();
      const preview = page.locator(".brief-preview");
      assert.equal(await preview.textContent(), "结论" + firstLine);
      assert.ok(await preview.evaluate(el => {
        const dock = el.nextElementSibling.getBoundingClientRect();
        return el.scrollWidth > el.clientWidth && el.getBoundingClientRect().right <= dock.left;
      }));
      assert.deepEqual(await preview.evaluate(el => [getComputedStyle(el).fontSize, getComputedStyle(el).textOverflow, getComputedStyle(el).maxWidth]), ["12.5px", "ellipsis", "420px"]);
      await page.evaluate(() => { document.documentElement.setAttribute("data-brief-sans", ""); });
      assert.equal(await preview.evaluate(el => getComputedStyle(el).fontSize), "12px");
      await page.evaluate(() => { document.documentElement.removeAttribute("data-brief-sans"); });
      await shot(theme + "-brief-preview", page.locator(".brief-h"));
      await preview.click();
      assert.equal(await conclusion.evaluate(el => document.activeElement === el), true);

      await app.evaluate(() => { global.statusbarWriteFailure = true; });
      await conclusion.fill("磁盘失败后保留并重试 " + theme);
      await waitStatus("error");
      await clickStatus();
      await shot(theme + "-error", pop);
      assert.match(await pop.innerText(), /测试磁盘写入失败/);
      await app.evaluate(() => { global.statusbarWriteFailure = false; });
      await pop.getByRole("button", { name: "立即重试保存" }).click();
      await waitStatus("saved");
      await checkAnchor();
      assert.equal(JSON.parse(await fs.readFile(path.join(profile, "task-data.json"), "utf8")).tasks[0].conclusion,
        "磁盘失败后保留并重试 " + theme);
      await shot(theme + "-saved", pop);
      await page.keyboard.press("Escape");

      await switchPane("notes");
      await page.locator(".knowledge-pane[data-task-id]").waitFor();
      const fileText = "# 外部版本 " + theme + "\n";
      await fs.writeFile(file, fileText);
      await waitStatus("conflict");
      if (await page.locator("[data-knowledge-conflict]").isVisible()) await page.keyboard.press("Escape");
      await bar.getByRole("button", { name: "查看冲突" }).click();
      await checkAnchor();
      assert.match(await pop.innerText(), /当前笔记\.md/);
      await shot(theme + "-conflict", pop);
      await pop.getByRole("button", { name: theme === "light" ? "保留本机版本" : "载入磁盘版本" }).click();
      await waitStatus("saved");
      assert.equal(await fs.readFile(file, "utf8"), theme === "light" ? localText : fileText);
      assert.equal(await page.evaluate(() => knowledgeActiveDocument().notes), theme === "light" ? localText : fileText);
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
    assert.equal(await bar.count(), 1);
    assert.match(await page.locator("[data-verified-snapshots]").innerText(), /保护快照/);
    for (const route of ["calendarOpen", "reviewOpen", "trashOpen"]) {
      await page.evaluate(route => {
        state.calendarOpen = state.reviewOpen = state.settingsOpen = state.trashOpen = false;
        state[route] = true;
        render();
      }, route);
      assert.equal(await bar.count(), 1);
      await clickStatus();
      await page.keyboard.press("Escape");
    }
    await flow();
    await switchPane("history");
    assert.equal(await bar.count(), 1);
    await page.locator('[data-task-row="quick"] .task-select').click();
    assert.equal(await bar.count(), 1);
    await bar.locator("[data-quick-word-count]").waitFor();
    assert.match(await bar.locator(".keys").innerText(), /字/);
    await page.evaluate(() => { state.activeTaskId = null; state.searchOpen = true; state.query = "无匹配状态栏测试"; render(); });
    await page.locator(".workspace-empty").waitFor();
    assert.equal(await bar.count(), 1);
    assert.deepEqual(h.errors, []);
    console.log("PASS: brief preview and keyboard, real saving/retry, both conflict actions, snapshot verification and all workspace footers");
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
