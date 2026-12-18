const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("../tools/guarded-electron.cjs");
const { launchRepository } = require("./electron-ui-helpers.cjs");

async function verifyDelayedDraftBroadcasts() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "loop-widget-draft-order-"));
  const preferences = path.join(profile, "today-widget-preferences.json");
  const oldDraft = "单次点击后直接输入";
  const newDraft = "尚未提交的草稿\n保留完整补充内容";
  const diskDraft = async () => JSON.parse(await fs.readFile(preferences, "utf8")).quickCaptureDraft;
  let run;
  try {
    await fs.writeFile(preferences, JSON.stringify({ quickCaptureDraft: oldDraft }));
    run = await launchRepository(null, "widget-draft-order", "", [], { profile });
    const { app, page } = run;
    const widget = app.windows().find(window => window.url().endsWith("/today-widget.html")) || await app.waitForEvent("window");
    const input = widget.locator("#widget-capture");
    const waitForDraft = draft => widget.waitForFunction(value => document.querySelector("#widget-capture")?.value === value, draft);
    const setPreferences = patch => page.evaluate(value => personalTaskTrack.todayWidget.setPreferences(value), patch);
    const flushOnBlur = () => widget.evaluate(() => window.dispatchEvent(new Event("blur")));
    await waitForDraft(oldDraft);

    // Delay real state messages at the IPC boundary without changing their
    // contents or order. All other production IPC continues to run.
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith("/today-widget.html")).webContents;
      const send = contents.send;
      const queue = [];
      contents.send = function (channel, ...args) {
        if (channel === "today-widget:state") queue.push(args[0]);
        else send.call(this, channel, ...args);
      };
      globalThis.draftBroadcasts = {
        pending: () => queue.map(state => state.quickCaptureDraft),
        releaseOne: () => send.call(contents, "today-widget:state", queue.shift()),
        releaseAll() {
          contents.send = send;
          for (const state of queue.splice(0)) send.call(contents, "today-widget:state", state);
        },
      };
    });
    await setPreferences({ fadeMode: "ultra" });
    await input.fill(newDraft);
    await input.evaluate(el => {
      globalThis.draftComposer = el;
      el.setSelectionRange(2, 6);
    });
    await page.evaluate(() => personalTaskTrack.todayWidget.hide());
    // Run the production blur handler at a fixed point even in hidden mode.
    await flushOnBlur();
    await widget.waitForFunction(async draft => (await personalTaskTrack.todayWidget.getState()).quickCaptureDraft === draft, newDraft);
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    const queuedDrafts = await app.evaluate(() => draftBroadcasts.pending());
    assert.equal(queuedDrafts[0], oldDraft);
    assert.ok(queuedDrafts.includes(newDraft), "the new draft echo is queued behind the old state");
    assert.equal(await diskDraft(), newDraft, "the new draft is on disk before the old state arrives");

    await widget.evaluate(() => {
      globalThis.receivedDrafts = [];
      personalTaskTrack.todayWidget.onState(state => receivedDrafts.push(state.quickCaptureDraft));
    });
    await app.evaluate(() => draftBroadcasts.releaseOne());
    await widget.waitForFunction(() => receivedDrafts.length > 0);
    assert.deepEqual(await widget.evaluate(() => receivedDrafts), [oldDraft]);
    assert.equal(await input.inputValue(), newDraft, "delayed old state must not replace the new draft before its echo arrives");
    assert.equal(await widget.evaluate(() => JSON.parse(localStorage.getItem("loop-widget-input-drafts")).capture), newDraft);

    await app.evaluate(() => draftBroadcasts.releaseAll());
    await widget.waitForFunction(draft => receivedDrafts.includes(draft), newDraft);
    assert.equal(await input.inputValue(), newDraft);
    assert.deepEqual(await input.evaluate(el => [el === draftComposer, el.selectionStart, el.selectionEnd]), [true, 2, 6]);
    await flushOnBlur();
    await setPreferences({ fadeMode: "soft" });
    assert.equal(await diskDraft(), newDraft, "a later blur must not write back the old draft");

    await widget.reload();
    await waitForDraft(newDraft);
    for (const draft of ["主窗显式替换", ""]) {
      await setPreferences({ quickCaptureDraft: draft });
      await waitForDraft(draft);
      assert.equal(await diskDraft(), draft);
    }
    assert.deepEqual(run.errors, []);
    console.log("PASS delayed FIFO draft broadcasts preserve text, disk, editor and selection through reopen and reload; explicit changes still apply");
  } finally {
    await run?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

/**
 * Regression for the today-widget quick-capture draft.
 *
 * The main process echoes the stored draft on every state broadcast (dragging,
 * resizing, automatic fade). That echo used to replace text the user had typed but not
 * yet published, silently dropping the last keystrokes. A deliberate clear from
 * the main window (promote, delete) must still reach the widget.
 */
(async () => {
  const repository = path.join(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "loop-widget-draft-ui-"));
  let app;
  try {
    const env = { ...process.env, LOOP_USER_DATA_DIR: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await electron.launch({
      executablePath: require("electron"),
      args: [repository, ...(env.LOOP_UI_TEST_HIDDEN === "1" ? ["--loop-ui-test-hidden"] : [])],
      cwd: repository,
      env,
    });
    await app.firstWindow();
    const deadline = Date.now() + 15_000;
    let main = null;
    let widget = null;
    while (Date.now() < deadline && !(main && widget)) {
      for (const candidate of app.windows()) {
        if (candidate.url().endsWith("/app/renderer/index.html")) main = candidate;
        if (candidate.url().endsWith("/app/renderer/today-widget.html")) widget = candidate;
      }
      if (!main || !widget) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!main || !widget) throw new Error("Loop must open both the main window and the today widget");
    // The main window's root is `.app` (the `.ops-app` class this test used to
    // wait for no longer exists anywhere in the rebuilt front end).
    await main.locator(".app").first().waitFor();
    await widget.locator(".today-widget").waitFor();
    await widget.locator("#widget-capture").waitFor();
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    if (env.LOOP_UI_TEST_HIDDEN === "1") assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);

    const readDraft = () => widget.evaluate(() => document.querySelector("#widget-capture").value);
    const storeDraft = (draft) => main.evaluate(
      (value) => window.personalTaskTrack.todayWidget.setPreferences({ quickCaptureDraft: value }),
      draft,
    );
    const broadcastState = () => main.evaluate(
      () => window.personalTaskTrack.todayWidget.setPreferences({ fadeMode: "ultra" }),
    );

    await storeDraft("已恢复的草稿");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await readDraft(), "已恢复的草稿", "a stored draft must still be restored into the widget");

    await widget.evaluate(() => {
      const input = document.querySelector("#widget-capture");
      input.focus();
      input.value = "已恢复的草稿 + 新输入";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await widget.locator(".wg-compose").evaluate(el => {
      const input = el.querySelector("#widget-capture");
      assertNeutral(input, el.querySelector(".wg-capture"));
      function assertNeutral(field, wrapper) {
        const inputStyle = getComputedStyle(field);
        const wrapperStyle = getComputedStyle(wrapper);
        if (inputStyle.borderTopWidth !== "0px" || inputStyle.outlineStyle !== "none" || inputStyle.boxShadow !== "none" || !wrapperStyle.boxShadow.includes("inset")) {
          throw new Error("Expected only a neutral inset focus line on the capture wrapper");
        }
      }
    });
    assert.equal(await widget.locator(".today-widget.has-draft").count(), 1);
    await broadcastState();
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(
      await readDraft(),
      "已恢复的草稿 + 新输入",
      "a state broadcast must not replace text the user is still typing",
    );

    // Hiding and re-showing the window must not drop what has been typed.
    await main.evaluate(() => window.personalTaskTrack.todayWidget.hide());
    await new Promise((resolve) => setTimeout(resolve, 300));
    await main.evaluate(() => window.personalTaskTrack.todayWidget.show());
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(
      await readDraft(),
      "已恢复的草稿 + 新输入",
      "an unsubmitted draft must survive hiding and re-showing the widget",
    );

    await new Promise((resolve) => setTimeout(resolve, 500));
    await storeDraft("");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(await readDraft(), "", "an explicit clear must still reach the widget");

    const field = widget.getByRole("textbox", { name: "快速记录内容" });
    assert.equal(await widget.locator(".wg-qswitch").count(), 0);
    await field.click();
    await widget.keyboard.insertText("点击提示直接输入");
    assert.equal(await readDraft(), "点击提示直接输入");
    await widget.keyboard.press("Enter");
    await widget.locator(".wg-qswitch").click();
    await widget.locator(".wg-row").getByText("点击提示直接输入", { exact: true }).waitFor();
    await widget.waitForFunction(() => document.querySelector('.widget-compose-foot').hidden);
    assert.equal(await widget.locator('#widget-feedback').innerText(), '');
    console.log("PASS empty quick lane accepts and saves input after one click; draft continuity preserved");
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().then(verifyDelayedDraftBroadcasts).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
