// Production Electron. Chromium input only, with an isolated hidden workspace.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { launchRepository, resizeRepositoryWindow, task } = require("./electron-ui-helpers.cjs");

process.env.LOOP_UI_TEST_HIDDEN = "1";

(async () => {
  const h = await launchRepository({
    activeTaskId: "delivery",
    tasks: [
      task("delivery", { title: "发布核验", conclusion: "双平台验证已完成", nodes: [
        { id: "source", title: "核对更新清单与版本", status: "done" },
        { id: "packages", title: "回归实际安装包", status: "done", children: [
          { id: "windows", title: "Windows 升级测试", status: "done" },
          { id: "mac", title: "macOS 安装与更新", status: "done" },
        ] },
      ] }),
      task("next", { title: "整理兼容性记录", order: 2 }),
    ],
  }, "workspace-toast");
  const { page, app } = h;
  const toast = page.locator(".workspace-feedback");
  const message = toast.locator(".workspace-feedback-message > span");
  const close = toast.locator("[data-workspace-dismiss]");
  const progress = toast.locator(".workspace-feedback-progress");
  const output = process.env.LOOP_REVIEW_OUTPUT;
  const shot = async name => {
    if (!output) return;
    await fs.mkdir(output, { recursive: true });
    await page.screenshot({ path: path.join(output, name + ".png") });
  };
  const setTheme = theme => page.evaluate(theme => { state.theme = theme; render(); }, theme);
  const source = process.platform === "win32" ? "list" : "detail";
  const complete = () => page.locator(`[data-complete-source="${source}"][data-task-id="delivery"]`).click();
  const away = () => page.mouse.move(5, 5);
  const getClock = () => page.evaluate(() => ({
    deadline: workspaceFeedback?.deadline,
    duration: workspaceFeedback?.duration,
    time: workspaceFeedback?.progress?.currentTime,
  }));
  try {
    await resizeRepositoryWindow(app, page, 1260, 860);
    await page.evaluate(() => showWorkspaceFeedback("已更新任务安排"));
    await message.getByText("已更新任务安排").waitFor();
    assert.equal((await getClock()).duration, 3500);
    assert.equal(await progress.evaluate(el => el.offsetHeight), 2);
    const firstDeadline = (await getClock()).deadline;
    await page.evaluate(() => render());
    assert.equal((await getClock()).deadline, firstDeadline);
    await page.waitForFunction(deadline => performance.now() >= deadline - 200, firstDeadline);
    assert.equal(await toast.count(), 1);
    await toast.waitFor({ state: "detached" });
    await page.evaluate(() => render());
    assert.equal(await toast.count(), 0);

    await setTheme("light");
    await complete();
    assert.match(await message.innerText(), /已完成.*发布核验/);
    assert.equal((await getClock()).duration, 5500);
    const toastHost = await toast.elementHandle();
    const labelGeometry = await toast.evaluate(el => {
      const get = node => node.getBoundingClientRect();
      const row = el.querySelector(".workspace-feedback-message");
      const icon = get(row.querySelector("svg"));
      const text = get(row.querySelector("span"));
      const actions = el.querySelector(".workspace-feedback-actions");
      const style = getComputedStyle(el);
      return { icon: [icon.width, icon.height], gap: text.left - icon.right,
        alignment: Math.abs((icon.top + icon.bottom - text.top - text.bottom) / 2),
        separator: [el.querySelector(".workspace-feedback-separator").offsetWidth, el.querySelector(".workspace-feedback-separator").offsetHeight],
        underline: getComputedStyle(actions.querySelector("button")).textDecorationLine, bottom: innerHeight - get(el).bottom,
        background: style.backgroundColor,
        radius: style.borderRadius };
    });
    assert.deepEqual(labelGeometry.icon, [14, 14]);
    assert.equal(labelGeometry.gap, 7);
    assert.ok(labelGeometry.alignment < 1);
    assert.deepEqual(labelGeometry.separator, [1, 14]);
    assert.equal(labelGeometry.underline, "none");
    assert.equal(labelGeometry.bottom, 18);
    assert.equal(labelGeometry.radius, "10px");
    assert.equal(labelGeometry.background, "rgb(255, 255, 255)");
    await shot("light-toast");

    await page.waitForFunction(() => workspaceFeedback?.progress.currentTime >= 650);
    await toast.hover();
    const paused = await getClock();
    assert.equal(paused.deadline, null);
    await close.focus();
    await page.keyboard.press("Shift+Tab");
    const undo = toast.getByRole("button", { name: "撤销" });
    assert.equal(await undo.evaluate(el => document.activeElement === el), true);
    await setTheme("dark");
    assert.equal(await toast.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(33, 34, 39)");
    assert.equal(await toastHost.evaluate(el => el.isConnected), true);
    assert.equal(await undo.evaluate(el => document.activeElement === el), true);
    assert.equal((await getClock()).time, paused.time);
    await shot("dark-toast");
    await away();
    await page.waitForTimeout(5600);
    assert.equal(await toast.count(), 1);
    assert.equal((await getClock()).time, paused.time);
    assert.equal((await getClock()).deadline, null);
    await page.locator(".tb-cmdk").focus();
    const resumed = await getClock();
    assert.ok(resumed.deadline > 0);
    assert.ok(resumed.time >= paused.time);
    await page.waitForFunction(() => !workspaceFeedback);
    assert.equal(await page.evaluate(() => state.journeyReceipt), null);
    await toast.waitFor({ state: "detached" });
    await page.evaluate(() => render());
    assert.equal(await toast.count(), 0);
    assert.equal(await page.evaluate(() => state.tasks.find(task => task.id === "delivery").status), "done");
    await page.locator('.navigation [data-value=today]').click();
    await page.locator('.heading-list-actions [data-action="toggle-review"]').click();
    await page.getByText("发布核验", { exact: true }).first().waitFor();

    await page.evaluate(() => showWorkspaceError("磁盘写入失败，请重试。"));
    await toast.getByRole("alert").waitFor();
    assert.equal(await progress.count(), 0);
    await page.waitForTimeout(5600);
    await page.evaluate(() => render());
    assert.match(await message.innerText(), /磁盘写入失败/);
    await close.click();
    await toast.waitFor({ state: "detached" });
    await away();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 300, height: 680 });
    await page.evaluate(() => showWorkspaceFeedback("非常长的操作反馈应收缩并保持文字单行".repeat(20),
      '<button>查看处理结果</button><button>查看任务回顾</button><button>撤销</button>'));
    assert.equal(await progress.evaluate(el => getComputedStyle(el).transform), "none");
    assert.equal(await message.evaluate(el => {
      const style = getComputedStyle(el);
      return el.scrollWidth > el.clientWidth && style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis";
    }), true);
    assert.ok(await toast.evaluate(el => [...el.querySelectorAll("button")].every(button => {
      const box = button.getBoundingClientRect(), card = el.getBoundingClientRect();
      return box.left >= card.left && box.right <= card.right && box.bottom <= card.bottom;
    })));
    await shot("dark-toast-narrow");
    await close.click();
    assert.equal(await toast.count(), 0);
    assert.deepEqual(h.errors, []);
    console.log("PASS: hidden Electron, 3.5s/5.5s feedback, hover and keyboard pause, render continuity, expiry cleanup, persistent errors, narrow layout and reduced motion");
  } finally {
    await h.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
