const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { _electron: electron } = require("../tools/guarded-electron.cjs");

async function assertSurface(card, status) {
  await card.waitFor();
  await card.page().mouse.move(500, 60);
  assert.equal(await card.getAttribute("data-update-status"), status);
  const layout = await card.evaluate(node => {
    const top = node.querySelector(".upd-surface-top");
    const title = top.querySelector("h2");
    const close = top.querySelector(".upd-surface-close");
    const primary = node.querySelector(".upd-surface-primary");
    const footer = node.querySelector(".upd-surface-foot");
    const link = footer.querySelector('[data-update-prompt-action="open-github"]');
    const rect = node.getBoundingClientRect();
    const box = primary.getBoundingClientRect();
    const style = getComputedStyle(node);
    const center = el => el.getBoundingClientRect().y + el.getBoundingClientRect().height / 2;
    return {
      theme: document.documentElement.dataset.theme,
      width: rect.width, radius: style.borderRadius, blur: style.backdropFilter,
      inBounds: rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
        && node.scrollWidth <= node.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      titles: node.querySelectorAll(":scope > h2, :scope > header > h2").length,
      aligned: title.innerText.length > 0 && Math.abs(center(title) - center(close)) <= 3,
      close: [close.offsetWidth, close.offsetHeight, getComputedStyle(close).borderRadius, getComputedStyle(close).borderWidth],
      fullWidth: Math.abs(box.width - node.clientWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) < 1,
      weight: Number(getComputedStyle(primary).fontWeight),
      colors: [getComputedStyle(primary).backgroundColor, getComputedStyle(primary).color],
      footer: [getComputedStyle(footer).borderTopWidth, link.innerText, getComputedStyle(link).textDecorationLine],
      linkVisible: link.offsetWidth > 0 && link.getBoundingClientRect().bottom <= rect.bottom,
    };
  });
  assert.equal(layout.width, 332);
  assert.equal(layout.radius, "15px");
  assert.equal(layout.blur, "blur(24px)");
  assert.ok(layout.inBounds && layout.aligned && layout.fullWidth && layout.linkVisible, JSON.stringify(layout));
  assert.equal(layout.titles, 1);
  assert.deepEqual(layout.close, [24, 24, "50%", "1px"]);
  assert.ok(layout.weight >= 600);
  assert.deepEqual(layout.colors, layout.theme === "dark"
    ? ["rgb(231, 231, 234)", "rgb(24, 25, 28)"] : ["rgb(27, 28, 32)", "rgb(255, 255, 255)"]);
  assert.deepEqual(layout.footer, ["0px", "GitHub Releases", "underline"]);
  assert.equal(await card.locator(".update-release-link:visible").count(), 0);
}

async function assertTrigger(trigger, state, colorToken) {
  const info = await trigger.evaluate((node, token) => {
    const dot = getComputedStyle(node, "::after");
    const probe = document.createElement("span");
    node.appendChild(probe);
    const color = name => {
      probe.style.color = `var(--${name})`;
      return getComputedStyle(probe).color;
    };
    const active = node.hasAttribute("data-update-available");
    const result = {
      state: node.dataset.updateState,
      size: [node.offsetWidth, node.offsetHeight],
      neutral: getComputedStyle(node).color === color(active ? "workspace-text" : "workspace-muted"),
      active, hasDot: dot.content !== "none" && dot.display !== "none",
      dotMatches: !token || (dot.backgroundColor === color(token) && dot.width === "5px" && dot.height === "5px"
        && dot.boxShadow.includes(color("surface-navigation")) && dot.animationName === "none"),
    };
    probe.remove();
    return result;
  }, colorToken);
  assert.deepEqual(info, { state, size: [26, 26], neutral: true, active: !!colorToken, hasDot: !!colorToken, dotMatches: true });
}

async function assertFocus(control) {
  const cue = await control.evaluate(el => {
    const css = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.color = "var(--focus-line)";
    el.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { visible: el.matches(":focus-visible"), expected, shadow: css.boxShadow,
      outline: css.outlineColor, border: css.borderColor };
  });
  assert.ok(cue.visible && cue.shadow.includes(cue.expected), JSON.stringify(cue));
  for (const color of [cue.shadow, cue.outline, cue.border]) {
    for (const [, r, g, b] of color.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
      assert.ok(+g <= Math.max(+r, +b), `unexpected green keyboard cue: ${color}`);
    }
  }
}

async function captureCard(page, card, evidence, name) {
  await card.locator(".upd-surface-status").click();
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  const { x, y, width, height } = await card.boundingBox();
  const session = await page.context().newCDPSession(page);
  try {
    const { data } = await session.send("Page.captureScreenshot", {
      clip: { x: x - 12, y: y - 12, width: width + 24, height: height + 24, scale: 2 / await page.evaluate(() => devicePixelRatio) },
    });
    await fs.writeFile(path.join(evidence, `update-card-${name}.png`), Buffer.from(data, "base64"));
  } finally {
    await session.detach();
  }
}

(async () => {
  const root = path.resolve(__dirname, "..");
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "loop-updater-ui-"));
  const evidence = path.resolve(process.env.LOOP_UPDATE_QA_DIR || ".local-review/updater");
  await fs.mkdir(evidence, { recursive: true });
  const env = { ...process.env, LOOP_USER_DATA_DIR: profile, TZ: "Asia/Shanghai" };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await electron.launch({ executablePath: require("electron"),
      args: [...(process.env.LOOP_UPDATE_HEADLESS ? ["--no-sandbox", "--disable-gpu", "--ozone-platform=headless"] : []), path.join(__dirname, "fixtures/updater-ui-main.cjs"), ...(env.LOOP_UI_TEST_HIDDEN === "1" ? ["--loop-ui-test-hidden"] : [])],
      cwd: root, env,
    });
    let page;
    for (let attempts = 0; attempts < 100 && !page; attempts++) {
      page = app.windows().find((item) => item.url().endsWith("/app/renderer/index.html"));
      if (!page) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(page, "the production main window opens");
    if (env.LOOP_UI_TEST_HIDDEN === "1") assert.equal(await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(window => !window.isVisible() && !window.isFocused())), true);
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.locator(".app").waitFor();
    assert.equal(await page.locator('[data-action="open-update-panel"][data-update-available]').count(), 0, "no update indication before a release is detected");
    const actualProfile = await app.evaluate(({ app }) => app.getPath("userData"));
    assert.equal(await fs.realpath(actualProfile), await fs.realpath(profile));
    await page.waitForFunction(() => appUpdateState.currentVersion === "0.1.220");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const trigger = page.locator('.nav-bottom [data-action="open-update-panel"]');
    const popover = page.locator(".utility-popover");
    const prompt = page.locator("#updatePromptHost > .upd-prompt");
    const popoverCheck = popover.locator('[data-update-action="check"]');
    const github = '[data-update-prompt-action="open-github"]';
    const theme = value => page.evaluate(value => { applySetting("theme", value); render(); }, value);
    await assertTrigger(trigger, "idle");
    await trigger.click();
    await assertSurface(popover, "idle");
    await app.evaluate(() => { global.__loopUpdaterTest.releaseVersion = ""; });
    await popoverCheck.click();
    await page.waitForFunction(() => appUpdateState.status === "latest");
    await page.keyboard.press("Escape");
    for (const mode of ["light", "dark"]) {
      await theme(mode);
      await assertTrigger(trigger, "latest");
      await trigger.click();
      await assertSurface(popover, "latest");
      await captureCard(page, popover, evidence, `${mode}-latest`);
      await page.keyboard.press("Escape");
      await page.locator(".nav-bottom .sb-btn").focus();
      await page.keyboard.press("Tab");
      await assertFocus(trigger);
      await page.keyboard.press("Enter");
      await assertFocus(popover.locator(".upd-surface-close"));
      await page.keyboard.press("Tab");
      await assertFocus(popoverCheck);
      await page.keyboard.press("Tab");
      await assertFocus(popover.locator(github));
      await page.keyboard.press("Escape");
      await assertFocus(trigger);
    }
    await trigger.click();
    await popover.locator(github).click();
    assert.equal(await app.evaluate(() => global.__loopUpdaterTest.openedRelease), "https://github.com/tangyuanx/Loop/releases");
    await popoverCheck.click();
    await page.waitForFunction(() => appUpdateState.status === "latest");
    await app.evaluate(() => { global.__loopUpdaterTest.releaseVersion = "0.1.251"; });
    // The fixture runs as an eligible Windows client. Exercise the other
    // presentation states without invoking a real platform installer.
    for (const status of ["unsupported", "preparing", "installing", "error"]) {
      await page.evaluate(status => {
        appUpdateState = normalizeAppUpdateState({ supported: status !== "unsupported", status, retryAction: "install" });
        refreshUpdateSurfaces();
      }, status);
      await assertSurface(popover, status);
      assert.equal(await trigger.isDisabled(), ["preparing", "installing"].includes(status));
      assert.equal(await popover.locator(".upd-surface-primary").isDisabled(), status !== "error");
    }
    for (const status of ["available", "downloaded"]) {
      await page.evaluate(status => {
        appUpdateState = normalizeAppUpdateState({ status, supported: true, macInstaller: true, version: "0.1.251" });
        refreshUpdateSurfaces();
      }, status);
      assert.equal(await popover.locator(".upd-surface-primary").innerText(), status === "available" ? "下载并更新" : "备份并退出");
    }
    await page.evaluate(async () => {
      appUpdateState = normalizeAppUpdateState(await desktopUpdates.getState());
      refreshUpdateSurfaces();
    });
    await page.keyboard.press("Escape");
    await theme("light");
    await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
    await page.locator('[data-action="set-settings-page"][data-page="updates"]').click();
    const settings = page.locator("[data-shell-update-detail]");
    const settingsCheck = settings.locator('[data-update-action="check"]');
    assert.equal(await settingsCheck.isEnabled(), true, "manual checks work before an update is detected");
    await app.evaluate(() => global.__loopUpdaterTest.controller.checkForUpdates("automatic"));
    await page.waitForFunction(() => appUpdateState.releaseNotesStatus === "ready");
    await page.locator(".set-nav-dot").waitFor();
    assert.equal(await settingsCheck.isEnabled(), true, "manual check remains available after automatic detection");
    await page.locator('.topbar-back-btn').click();
    await assertTrigger(trigger, "available", "accent-position");
    await prompt.locator('[data-update-prompt-action="skip"]').click();
    await page.waitForFunction(() => appUpdateState.skippedVersion === "0.1.251");
    await assertTrigger(trigger, "available");
    await trigger.click();
    await assertSurface(popover, "available");
    await captureCard(page, popover, evidence, "light-available");
    await popover.locator(".upd-surface-close").focus();
    await page.keyboard.press("Tab");
    await assertFocus(popover.locator('[data-update-release="0.1.251"] > summary'));
    assert.equal(await page.locator('.utility-popover [data-update-action="download"]').innerText(), "下载更新");
    assert.equal(await page.locator('.utility-popover [data-update-release="0.1.251"]').getAttribute("open"), "");
    await app.evaluate(() => { global.__loopUpdaterTest.pauseCheck = true; });
    await popoverCheck.click();
    await page.waitForFunction(() => appUpdateState.status === "checking");
    await assertTrigger(trigger, "checking");
    await assertSurface(popover, "checking");
    assert.equal(await popoverCheck.isDisabled(), true);
    await popoverCheck.dispatchEvent("click");
    assert.equal(await popoverCheck.innerText(), "检查中…");
    assert.equal(await settings.count(), 0, 'workspace and settings use separate views');
    assert.equal(await popover.locator('[data-update-action="download"]').count(), 0);
    assert.equal(await app.evaluate(() => global.__loopUpdaterTest.checks), 4);
    await page.keyboard.press("Escape");
    const settingsOpen = async () => {
      await page.locator('.nav-bottom [data-action="toggle-settings"]').click();
      await page.locator('[data-action="set-settings-page"][data-page="updates"]').click();
    };
    await settingsOpen();
    assert.equal(await settingsCheck.isDisabled(), true);
    await app.evaluate(() => global.__loopUpdaterTest.finishCheck());
    await page.waitForFunction(() => appUpdateState.status === "available");
    await page.locator('.topbar-back-btn').click();
    await page.locator('[data-action="open-update-panel"]').click();
    await popover.getByText("已重新检查，可用版本未变化。").waitFor();
    await page.screenshot({ path: path.join(evidence, "same-version-popover.png") });
    await page.keyboard.press("Escape");
    await settingsOpen();
    await settings.getByText("已重新检查，可用版本未变化。").waitFor();
    await page.locator('[data-update-prompt-action="restore-skip"]').click();
    await page.waitForFunction(() => !appUpdateState.skippedVersion);
    await app.evaluate(() => { global.__loopUpdaterTest.failCheck = true; });
    await settingsCheck.click();
    await settings.getByText("检查更新失败", { exact: true }).waitFor();
    assert.equal(await settingsCheck.innerText(), "重试检查");
    await page.locator(".topbar-back-btn").click();
    await assertTrigger(trigger, "error", "status-danger");
    await trigger.click();
    await assertSurface(popover, "error");
    assert.equal(await popoverCheck.innerText(), "重试检查");
    await page.keyboard.press("Escape");
    await settingsOpen();
    await app.evaluate(() => { global.__loopUpdaterTest.releaseVersion = "0.1.252"; });
    await settingsCheck.click();
    await page.waitForFunction(() => appUpdateState.version === "0.1.252" && appUpdateState.releaseNotesStatus === "ready");
    assert.equal(await settings.getByText("已重新检查，可用版本未变化。").count(), 0);
    assert.equal(await settings.getByLabel("更新版本 v0.1.252").count(), 1);
    assert.equal(await page.locator(".upd-card " + github).innerText(), "GitHub Releases");
    assert.equal(await page.locator(".upd-card .update-release-link:visible").count(), 0);
    await page.screenshot({ path: path.join(evidence, "higher-version-settings.png") });
    await page.locator(".topbar-back-btn").click();
    await assertSurface(prompt, "available");
    await theme("dark");
    await prompt.locator('[data-update-action="download"]').click();
    await page.waitForFunction(() => appUpdateState.percent === 37);
    await assertTrigger(trigger, "downloading", "accent-position");
    await assertSurface(prompt, "downloading");
    await captureCard(page, prompt, evidence, "dark-downloading");
    const bar = await prompt.locator(".update-progress").elementHandle();
    await app.evaluate(() => global.__loopUpdaterTest.progress(56));
    await page.waitForFunction(() => appUpdateState.percent === 56);
    assert.equal(await bar.evaluate(el => el.isConnected && el.getAttribute("aria-valuenow")), "56");
    await prompt.locator(".upd-surface-primary").click();
    await prompt.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1024, height: 680 });
    await trigger.click();
    await assertSurface(popover, "downloading");
    await popover.locator(".upd-surface-primary").click();
    await popover.waitFor({ state: "detached" });
    await trigger.click();
    await assertSurface(popover, "downloading");
    await popover.locator(".upd-surface-close").focus();
    await page.keyboard.press("Tab");
    await assertFocus(popover.locator('[data-update-release="0.1.252"] > summary'));
    await captureCard(page, popover, evidence, "dark-downloading-details");
    await popover.getByText("取消下载", { exact: true }).click();
    await page.waitForFunction(() => appUpdateState.status === "available");
    assert.equal(await app.evaluate(() => global.__loopUpdaterTest.cancelled), true);
    await assertSurface(popover, "available");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1280, height: 820 });
    await settingsOpen();
    assert.equal(await page.locator(".update-release-notes").count(), 1);
    assert.match(await page.locator(".update-release-notes").innerText(), /本次涵盖 32 个版本/);
    assert.equal(await page.locator('[data-update-release="0.1.252"]').getAttribute("open"), "");
    assert.equal(await page.locator('[data-update-release="earlier"]').getAttribute("open"), null);
    await page.locator('[data-update-release="earlier"]>summary').click();
    await page.locator('[data-update-release="0.1.250"]>summary').click();
    assert.match(await page.locator('[data-update-release="0.1.250"]').innerText(), /版本 250/);
    await page.evaluate(() => { document.querySelector("[data-update-notes-scroll]").scrollTop = 100; });
    await page.locator('[data-update-action="download"]').click();
    await page.waitForFunction(() => appUpdateState.status === "downloading");
    assert.equal(await settingsCheck.isDisabled(), true);
    assert.equal(await app.evaluate(() => global.__loopUpdaterTest.downloadVersion), "0.1.252");
    assert.equal(await trigger.isEnabled(), true, "the progress card can reopen while downloading");
    assert.equal(await page.locator('[data-update-release="0.1.250"]').getAttribute("open"), "");
    assert.ok(await page.locator("[data-update-notes-scroll]").evaluate((node) => node.scrollTop) >= 90);
    await page.locator('[data-update-release="0.1.250"]>summary').focus();
    await app.evaluate(() => global.__loopUpdaterTest.progress(72));
    await page.waitForFunction(() => appUpdateState.percent === 72);
    assert.equal(await page.evaluate(() => document.activeElement?.parentElement?.dataset.updateRelease), "0.1.250");
    assert.equal(await page.locator('[data-update-release="earlier"]').getAttribute("open"), "");
    await app.evaluate(() => global.__loopUpdaterTest.finishDownload());
    await page.waitForFunction(() => appUpdateState.status === "downloaded");
    assert.equal(await settingsCheck.isDisabled(), true);
    assert.equal(await page.locator('[data-action="open-update-panel"]').isEnabled(), true, "downloaded update stays reachable until installed");
    assert.deepEqual(await app.evaluate(() => {
      const { downloads, preparations, installs } = global.__loopUpdaterTest;
      return { downloads, preparations, installs };
    }), { downloads: 2, preparations: 0, installs: 0 });
    await page.locator('[data-update-release="earlier"]>summary').click();
    await page.evaluate(() => { document.querySelector("[data-update-notes-scroll]").scrollTop = 0; });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => { applySetting("theme", value); render(); }, theme);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      await page.screenshot({ path: path.join(evidence, `downloaded-${theme}.png`) });
      const box = await page.locator(".update-release-notes").boundingBox();
      assert.ok(box.width > 200 && box.width < 1100);
    }
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.screenshot({ path: path.join(evidence, "downloaded-compact.png") });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.locator(".topbar-back-btn").click();
    await assertSurface(prompt, "downloaded");
    await assertTrigger(trigger, "downloaded", "status-done");
    await trigger.click();
    await assertSurface(popover, "downloaded");
    await popover.locator('[data-update-action="install"]').click();
    await page.waitForFunction(() => appUpdateState.status === "installing");
    assert.equal(await popover.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const overlay = document.querySelector("[data-update-install-overlay]");
      return overlay?.contains(document.elementFromPoint(rect.x + 20, rect.y + 20))
        && overlay.offsetWidth === innerWidth && overlay.offsetHeight === innerHeight;
    }), true, "the save overlay covers the open update card and the entire window");
    assert.deepEqual(await app.evaluate(() => {
      const { downloads, preparations, installs } = global.__loopUpdaterTest;
      return { downloads, preparations, installs };
    }), { downloads: 2, preparations: 1, installs: 1 });
    assert.deepEqual(errors, []);
    console.log("PASS real Electron: both themes, neutral focus, all states, skip, rechecks, failure recovery, notes, progress, cancellation and installation handshake");
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
