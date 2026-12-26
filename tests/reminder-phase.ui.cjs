const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { launchRepository, task } = require("./electron-ui-helpers.cjs");

process.env.LOOP_UI_TEST_HIDDEN = "1";
const output = path.resolve(process.env.LOOP_REMINDER_PHASE_EVIDENCE || ".local-review/reminder-phase/screenshots");
const uiPreferences = {
  continuous: false, follow: false, workNavigationEnabled: true, deadlineReminders: false,
  autoBackupEnabled: false, firstRunComplete: true,
};

const click = (page, selector) => page.locator(selector).evaluate(control => control.click());
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const waitActive = (page, id) => page.waitForFunction(id =>
  state.activeTaskId === id && document.querySelector(".workspace")?.dataset.taskId === id, id);

async function send(app, channel, payload, count = 1) {
  await app.evaluate(({ BrowserWindow }, { channel, payload, count }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith("/app/renderer/index.html"));
    if (!window || window.isVisible() || window.isFocused()) throw Error("An unfocused, hidden main window is required.");
    for (let index = 0; index < count; index++) window.webContents.send(channel, payload);
  }, { channel, payload, count });
}

async function snapshot(run, filename) {
  await frame(run.page);
  await fs.mkdir(output, { recursive: true });
  const image = await run.app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith("/app/renderer/index.html"));
    if (!window || window.isVisible() || window.isFocused()) throw Error("The capture requires the hidden main window.");
    const image = await window.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty() || window.isVisible() || window.isFocused()) throw Error("Offscreen capture failed.");
    return image.toPNG().toString("base64");
  });
  await fs.writeFile(path.join(output, filename), Buffer.from(image, "base64"));
}

const delivery = (key, taskIds, titles = Object.fromEntries(taskIds.map(id => [id, id]))) => ({
  notificationId: key, taskIds, tasks: taskIds.map(id => ({ id, title: titles[id] })),
  at: new Date().toISOString(), stage: "upcoming", reminderMinutes: 60,
  title: "任务截止提醒", body: taskIds.length > 1 ? `${taskIds.length} 项任务将在 1 小时内截止。` : "任务将在 1 小时内截止。",
});

test("#108 点击提醒定位、精确关联列表、草稿保护与失效目标", async () => {
  const due = new Date(2026, 11, 21, 15, 25).toISOString();
  const oldDue = new Date(2026, 11, 18, 9, 0).toISOString();
  const original = task("deleted-original", { title: "同名任务", groupId: "origin", deadlineAt: oldDue });
  const run = await launchRepository({
    uiPreferences, theme: "light", onboardingSeeded: true, activeGroupId: "origin",
    taskGroups: [{ id: "origin", title: "原分组" }, { id: "moved", title: "移动后的分组" }],
    tasks: [
      task("current", { title: "当前任务", groupId: "origin", priority: "high" }),
      task("target", { title: "提醒时的任务名", groupId: "origin", deadlineAt: oldDue }),
      task("other-linked", { title: "整理附件与回归记录", groupId: "origin", deadlineAt: due, notes: "# 验收笔记" }),
      task("same-name", { title: "同名任务", groupId: "origin", deadlineAt: oldDue }),
      ...Array.from({ length: 24 }, (_, index) => task(`other-${index}`, {
        title: `其他任务 ${index}`, groupId: "moved", order: index + 2,
        deadlineAt: new Date(2026, 11, 20, 9, index).toISOString(),
      })),
    ],
    recentlyDeleted: [{ kind: "task", id: "archive-deleted-original", objectId: original.id,
      title: original.title, groupId: "origin", groupTitle: "原分组", deletedAt: new Date().toISOString(),
      position: 1, record: original }],
  }, "deadline-navigation");
  const { page, app } = run;
  const one = delivery("single", ["target"], { target: "提醒时的任务名" });
  const multi = delivery("multi", ["deleted-original", "target", "wrong-id", "other-linked"],
    { "deleted-original": "同名任务", target: "提醒时的任务名", "wrong-id": "已永久删除的原任务", "other-linked": "附件" });
  const old = { id: "legacy", at: new Date().toISOString(), title: "旧提醒", body: "同名任务已到期。" };
  const sendOpen = (entry, count) => send(app, "deadline-reminders:open-task", entry, count);
  const currentState = () => page.evaluate(() => [
    state.activeGroupId, state.taskFilter, state.priorityFilter, state.taskDeadlineFilter,
    state.taskListSort, state.taskListTag, state.query, state.activeTaskId,
  ]);

  try {
    assert.equal(await page.evaluate(() => personalTaskTrack.deadlineReminders.rendererReady()), true);
    assert.equal(await page.evaluate(async () => (await personalTaskTrack.deadlineReminders.getState()).supported), false,
      "the hidden app never uses native desktop notifications");
    // Simulate business changes between notification delivery and click.
    await page.evaluate(({ due }) => {
      const target = state.tasks.find(task => task.id === "target");
      Object.assign(target, { title: "已改名并完成的任务", groupId: "moved", deadlineAt: due, status: "done" });
      state.activeTaskId = "current";
      state.calendarOpen = true;
      ensureCalendarState();
      state.taskFocus = true;
      shellSetTaskListCollapsed(true);
      shellBulk.active = true;
      shellBulk.scope = shellBulkScopeKey();
      render();
      globalThis.reminderBusinessBefore = JSON.stringify(state.tasks);
      globalThis.reminderRenderCount = 0;
      document.addEventListener("loop-work-navigation:rendered", () => reminderRenderCount++);
    }, { due });
    await sendOpen(one, 3);
    await waitActive(page, "target");
    await page.waitForFunction(() => {
      const row = document.querySelector('.task-item[data-task-id="target"]');
      const pane = document.querySelector("#task-results");
      return row?.getBoundingClientRect().bottom <= pane.getBoundingClientRect().bottom && pane.scrollTop > 0;
    });
    assert.match(await page.locator('.task-item[data-task-id="target"]').getAttribute("class"), /done.*jump-flash/);
    assert.deepEqual(await page.evaluate(() => [
      state.activeGroupId, state.calendarOpen, state.taskFocus, state.taskListCollapsed, shellBulk.active,
      reminderRenderCount, JSON.stringify(state.tasks) === reminderBusinessBefore,
    ]), ["moved", false, false, false, false, 1, true]);
    console.log("PASS 单项通知连续三次交付只导航一次，按实际分组定位，滚入已完成目标，业务数据逐字相同");

    await page.evaluate(() => {
      state.activeGroupId = "origin";
      state.activeTaskId = "current";
      state.taskFilter = "active";
      state.priorityFilter = "high";
      state.taskDeadlineFilter = "nodue";
      state.taskListSort = "title";
      state.query = "当前";
      state.taskListTag = "";
      render();
    });
    const originalView = await currentState();
    await send(app, "deadline-reminders:state", { supported: true, capability: "supported", delivered: [multi, one, old] });
    await page.evaluate(() => desktopReminderStatusPanel(document.body));
    await click(page, '[data-action="desk19-history"]');
    assert.match(await page.locator(".desk19-notification").first().innerText(), /查看关联任务（4 项）/);
    await click(page, '.desk19-notification:nth-child(2) [data-action="desk19-preview-dismiss"]');
    assert.equal(await page.locator(".desk19-notification").count(), 2);
    assert.deepEqual(await currentState(), originalView);
    await click(page, '.desk19-notification:nth-child(2) [data-action="desk19-preview-open"]');
    assert.match(await page.locator(".workspace-toast").innerText(), /缺少关联任务信息/);
    assert.deepEqual(await currentState(), originalView);
    await click(page, '.desk19-notification:first-child [data-action="desk19-preview-open"]');
    await waitActive(page, "target");
    assert.match(await page.locator(".desk19-scope-chip").innerText(), /到期提醒 · 关联 4 项/);
    assert.deepEqual(await page.locator(".desk19-scope-rows > li").evaluateAll(rows =>
      rows.map(row => row.dataset.taskId || row.dataset.reminderMissingId)),
    ["deleted-original", "target", "wrong-id", "other-linked"]);
    assert.match(await page.locator('.desk19-scope-row[data-task-id="target"]').innerText(), /已改名并完成的任务.*移动后的分组 · 截止 2026-12-21 15:25 · 已完成/s);
    assert.match(await page.locator('[data-reminder-missing-id="deleted-original"]').innerText(), /已移至最近删除/);
    assert.match(await page.locator('[data-reminder-missing-id="wrong-id"]').innerText(), /任务已不存在或不可用/);
    await snapshot(run, "108-scope-light.png");
    await page.evaluate(() => { state.theme = "dark"; render(); });
    await snapshot(run, "108-scope-dark.png");
    await click(page, '[data-action="desk19-scope-task"][data-task-id="other-linked"]');
    await waitActive(page, "other-linked");
    await page.evaluate(() => flushSave());
    const saved = JSON.parse(await fs.readFile(path.join(run.profile, "task-data.json"), "utf8"));
    assert.deepEqual([saved.activeGroupId, saved.taskFilter, saved.priorityFilter], ["origin", "active", "high"]);
    assert.equal(saved.reminderScope, undefined);
    await click(page, '[data-action="desk19-scope-exit"]');
    await waitActive(page, "current");
    assert.deepEqual(await currentState(), originalView);
    assert.equal(await page.locator(".desk19-scope-chip").count(), 0);
    console.log("PASS 多项通知预览、独立关闭 ×、旧提醒提示、任务最新详情、失效项、切换、退出还原和磁盘范围");

    await sendOpen(delivery("missing", ["deleted-original"], { "deleted-original": "同名任务" }));
    await page.locator(".workspace-toast").getByText("前往最近删除").waitFor();
    assert.deepEqual(await currentState(), originalView);
    await click(page, '.workspace-toast [data-action="desk19-archive"]');
    await page.locator(".tr-wrap").waitFor();
    assert.equal(await page.evaluate(() => recovery26Active), "archive-deleted-original");
    await click(page, '[data-action="toggle-calendar"]');
    await sendOpen({ taskId: "target" });
    await waitActive(page, "target");
    console.log("PASS 最近删除入口定位稳定归档 ID，绝不替代同名任务，旧单任务消息仍定位");

    await page.evaluate(() => {
      state.theme = "light";
      state.query = "";
      render();
      shellOpenCreateDialog();
    });
    await page.locator("#create-title").fill("窗口唤醒前尚未提交的草稿");
    await sendOpen(multi, 3);
    await page.locator(".desk19-guard[open]").waitFor();
    assert.equal(await page.locator(".desk19-guard").count(), 1);
    assert.match(await page.locator(".desk19-guard").innerText(), /未保存.*新建任务或速记/s);
    await snapshot(run, "108-draft-guard.png");
    await click(page, '.desk19-guard footer [data-reminder-choice="cancel"]');
    assert.equal(await page.locator("#create-title").inputValue(), "窗口唤醒前尚未提交的草稿");
    assert.equal(await page.evaluate(() => document.activeElement.id), "create-title");
    assert.equal(await page.locator(".desk19-scope-chip").count(), 0);
    await page.evaluate(() => { shellCreateSaving = true; });
    await sendOpen(multi);
    await page.locator(".workspace-toast").getByText("当前操作尚未完成，请稍后再打开提醒。").waitFor();
    assert.equal(await page.locator(".desk19-guard").count(), 0);
    await page.evaluate(() => { shellCreateSaving = false; });
    await sendOpen(multi);
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '[data-reminder-choice="discard"]');
    await page.locator(".desk19-scope-chip").waitFor();
    assert.equal(await page.locator("#create-form").count(), 0);
    assert.equal(await page.evaluate(() => state.createDraft), null);
    assert.equal(await page.evaluate(() => JSON.stringify(state.tasks) === reminderBusinessBefore), true);
    console.log("PASS 草稿拦截三连点、取消保留内容和焦点、忙碌弹层不关闭、可从相同提醒重试");

    await click(page, '[data-action="desk19-scope-exit"]');
    await page.locator(".desk19-scope-chip").waitFor({ state: "detached" });
    await page.evaluate(() => { clearWorkspaceFeedback(); });
    await sendOpen(delivery("permanent", ["wrong-id"], { "wrong-id": "已永久删除的原任务" }));
    await page.locator(".workspace-toast").getByText(/已不存在或不可用/).waitFor();
    assert.equal(await page.locator('.workspace-toast [data-action="desk19-archive"]').count(), 0);

    await page.evaluate(() => action({ action: "add-root-node", taskId: state.activeTaskId }));
    await page.locator("#node-title-draft").fill("未提交的处理流节点");
    const draftId = await page.locator("#node-title-draft").getAttribute("data-node-id");
    await sendOpen(delivery("node-edit", ["other-linked"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '.desk19-guard footer [data-reminder-choice="cancel"]');
    assert.equal(await page.locator("#node-title-draft").inputValue(), "未提交的处理流节点");
    assert.equal(await page.evaluate(() => document.activeElement.id), "node-title-draft");
    await sendOpen(delivery("node-edit", ["other-linked"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '[data-reminder-choice="save"]');
    await waitActive(page, "other-linked");
    assert.equal(await page.evaluate(id => state.tasks.find(task => findNode(task.nodes, id))?.nodes.find(node => node.id === id)?.title, draftId),
      "未提交的处理流节点");
    console.log("PASS 处理流节点编辑可取消保留，也可保存后继续定位");

    const brief = page.locator('.brief21-input[data-k="bg"]');
    if (!await brief.isVisible()) await page.locator("[data-brief21-toggle]").click();
    await brief.fill("保存或跳转前的简报修改");
    await sendOpen(delivery("brief-edit", ["target"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '.desk19-guard footer [data-reminder-choice="cancel"]');
    assert.equal(await brief.inputValue(), "保存或跳转前的简报修改");
    await sendOpen(delivery("brief-edit", ["target"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '[data-reminder-choice="discard"]');
    await waitActive(page, "target");
    assert.equal(await page.evaluate(() => state.tasks.find(task => task.id === "other-linked").description), "");
    console.log("PASS 简报保护涵盖自动保存编辑会话，取消保留，放弃恢复编辑前内容");

    await page.evaluate(() => shellOpenCreateDialog());
    await page.locator("#create-description").fill("待补标题的创建草稿");
    await sendOpen(delivery("invalid-create", ["other-linked"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '[data-reminder-choice="save"]');
    await page.locator(".desk19-guard [role=alert]").waitFor();
    assert.equal(await page.evaluate(() => state.activeTaskId), "target");
    await click(page, '.desk19-guard footer [data-reminder-choice="cancel"]');
    assert.equal(await page.locator("#create-description").inputValue(), "待补标题的创建草稿");
    await page.locator("#create-title").fill("保存后从提醒跳转的任务");
    await sendOpen(delivery("invalid-create", ["other-linked"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await click(page, '[data-reminder-choice="save"]');
    await waitActive(page, "other-linked");
    assert.equal(await page.evaluate(() => state.tasks.filter(task => task.title === "保存后从提醒跳转的任务").length), 1);
    console.log("PASS 创建草稿校验失败时留在原编辑，补全后保存一次并重试成功");

    await require('./workbench-helpers.cjs').openLegacyTaskNotes(page);
    await page.waitForFunction(() => knowledgeCurrentEntry()?.getMarkdown().includes("验收笔记"));
    await page.evaluate(() => knowledgeCurrentEntry().insertText("保留未写入文件的内容"));
    await sendOpen(delivery("knowledge-edit", ["target"]));
    await page.locator(".desk19-guard[open]").waitFor();
    assert.match(await page.locator(".desk19-guard-drafts").innerText(), /知识笔记/);
    await click(page, '.desk19-guard footer [data-reminder-choice="cancel"]');
    assert.match(await page.evaluate(() => knowledgeCurrentEntry().getMarkdown()), /保留未写入文件的内容/);
    await sendOpen(delivery("knowledge-edit", ["target"]));
    await page.locator(".desk19-guard[open]").waitFor();
    await page.locator('[data-reminder-choice="save"]').getByText("保留草稿并跳转").waitFor();
    await click(page, '[data-reminder-choice="save"]');
    await waitActive(page, "target");
    assert.match(await page.evaluate(() => state.tasks.find(task => task.id === "other-linked").notes), /保留未写入文件的内容/);
    console.log("PASS 知识笔记取消后保留编辑实例内容，也可保留草稿并定位");
    assert.deepEqual(run.errors, []);
  } finally { await run.close(); }
});

test("#39 当前阶段圆点、时间轴同步及独立减弱动态效果", async () => {
  const run = await launchRepository({ uiPreferences, theme: "light", onboardingSeeded: true, tasks: [task("work")] }, "phase-light");
  const { page, app } = run;
  const signature = () => page.evaluate(() => {
    const pill = document.querySelector(".work15-pill");
    const active = [...document.querySelectorAll(".work15-phase.active")];
    const segments = [...document.querySelectorAll(".work15-timeline .is-cur")];
    const read = dot => {
      const core = getComputedStyle(dot);
      const halo = getComputedStyle(dot, "::after");
      return { size: core.width, color: core.backgroundColor, opacity: core.opacity,
        halo: halo.content, animation: halo.animationName, duration: halo.animationDuration,
        timing: halo.animationTimingFunction, count: halo.animationIterationCount, inset: halo.top, haloOpacity: halo.opacity };
    };
    return { type: pill.dataset.phaseType, pill: read(pill.querySelector("i")),
      dates: document.querySelector(".work15-note")?.textContent,
      active: active.map(row => ({ id: row.dataset.phase, type: row.dataset.phaseType, dot: read(row.querySelector("i")) })),
      segments: segments.map(segment => [segment.dataset.phaseType, getComputedStyle(segment).backgroundColor]),
      setting: document.documentElement.dataset.reducedSettingsMotion, system: matchMedia("(prefers-reduced-motion: reduce)").matches };
  });
  const date = (day, hour, minute) => new Date(2026, 9, day, hour, minute);
  const tick = async (day, hour, minute) => {
    await page.clock.setSystemTime(date(day, hour, minute));
    await page.clock.fastForward(30_000);
  };
  const verify = async (type, id, behavior) => {
    const data = await signature();
    assert.equal(data.type, type);
    assert.equal(data.pill.size, "6px");
    assert.equal(data.pill.opacity, "1");
    assert.deepEqual(data.active.map(x => x.id), id ? [id] : []);
    assert.deepEqual(data.segments.map(x => x[0]), id ? [type] : []);
    const dots = [data.pill, ...data.active.map(x => x.dot)];
    if (id) assert.equal(data.segments[0][1], data.pill.color);
    for (const dot of dots) {
      assert.equal(dot.size, "6px");
      assert.equal(dot.color, data.pill.color);
      assert.equal(dot.opacity, "1");
      if (behavior === "animated") {
        assert.deepEqual([dot.animation, dot.duration, dot.timing, dot.count, dot.inset],
          ["work15-phase-breathe", "3s", "ease-in-out", "infinite", "-3px"]);
      } else {
        assert.equal(dot.animation, "none");
        if (behavior === "idle") assert.equal(dot.halo, "none");
        else assert.deepEqual([dot.halo, dot.inset, dot.haloOpacity], ['""', "-2.5px", behavior === "break" ? "0.16" : "0.22"]);
      }
    }
    console.log("PASS", type, id || "", behavior, data.pill.color, JSON.stringify(data.active));
    return data;
  };
  try {
    await page.clock.install({ time: date(30, 10, 20) });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      // Exercise the gap result even though the standard schedule constructs
      // adjacent phases. Every other case uses the workspace resolver unchanged.
      Object.defineProperty(window, "LoopWorkNavigationModel", {
        configurable: true,
        set(model) {
          Object.defineProperty(window, "LoopWorkNavigationModel", { value: {
            ...model,
            resolvePhase(at, navigation) {
              const phase = model.resolvePhase(at, navigation);
              return window.previewPhaseGap ? { ...phase, mode: "gap", remainingMinutes: 15 } : phase;
            },
          } });
        },
      });
      const watch = new MutationObserver(() => {
        const dot = document.querySelector(".work15-pill i");
        if (!dot) return;
        window.firstPhaseDot = { setting: document.documentElement.dataset.reducedSettingsMotion,
          animation: getComputedStyle(dot, "::after").animationName, halo: getComputedStyle(dot, "::after").top };
        watch.disconnect();
      });
      watch.observe(document, { childList: true, subtree: true });
    });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith("/app/renderer/index.html"));
      setImmediate(() => window.webContents.reload());
    });
    await page.waitForFunction(() => window.firstPhaseDot && workspaceLoaded);
    console.log("首个可显示阶段点", await page.evaluate(() => firstPhaseDot));
    assert.deepEqual(await page.evaluate(() => firstPhaseDot), { setting: "true", animation: "none", halo: "-2.5px" });
    await click(page, ".work15-pill");
    await click(page, '[data-work15="tab"][data-tab="schedule"]');
    const initial = await verify("work", "morning-work", "reduced");
    assert.equal(initial.system, false);
    assert.equal(initial.setting, "true");
    await snapshot(run, "39-application-reduced.png");

    await page.evaluate(() => LoopContinuity28.restorePreferences({ continuous: true, follow: false }));
    const work = await verify("work", "morning-work", "animated");
    await snapshot(run, "39-work-light.png");
    await tick(30, 11, 50);
    await verify("break", "lunch", "break");
    await tick(30, 15, 0);
    const meeting = await verify("meeting", "friday-meeting", "animated");
    await page.evaluate(() => { state.theme = "dark"; render(); });
    await snapshot(run, "39-meeting-dark.png");
    await tick(30, 17, 10);
    const growth = await verify("growth", "growth", "animated");
    assert.equal(new Set([work.pill.color, meeting.pill.color, growth.pill.color]).size, 3);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const system = await verify("growth", "growth", "reduced");
    assert.equal(system.setting, "false");
    assert.equal(system.system, true);
    await snapshot(run, "39-system-reduced.png");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await verify("growth", "growth", "animated");

    // Manual selection and the scheduled phase overlap; resolvePhase chooses one.
    await click(page, '[data-work15="phase"][data-phase="morning-work"]');
    await click(page, '[data-work15="tab"][data-tab="schedule"]');
    await verify("work", "morning-work", "animated");
    await tick(30, 18, 10);
    await verify("idle", "", "idle");
    await tick(31, 12, 0);
    await verify("idle", "", "idle");
    await page.evaluate(() => { state.workNavigation.config.growth.weekendStartTime = "12:00"; LoopWork.syncPill(); });
    await verify("growth", "weekend-growth", "animated");
    await tick(30, 9, 0);
    await verify("idle", "", "idle");
    await page.evaluate(() => { window.previewPhaseGap = true; });
    await tick(29, 15, 25);
    await verify("idle", "", "idle");
    await page.evaluate(() => { window.previewPhaseGap = false; });
    await tick(30, 10, 20);
    await verify("work", "morning-work", "animated");
    await page.evaluate(() => { loopSetPreviewClock("2026-10-29T10:20"); LoopWork.syncPill(); });
    const history = await verify("idle", "", "idle");
    assert.match(history.dates, /2026-10-29/);
    assert.deepEqual(run.errors, []);
  } finally { await run.close(); }
});
