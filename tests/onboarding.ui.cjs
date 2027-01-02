// Exercise the real first-run policy in a disposable Electron profile.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { launchRepository } = require("./electron-ui-helpers.cjs");

process.env.LOOP_UI_TEST_HIDDEN = "1";
process.env.LOOP_TEST_ONBOARDING = "1";

async function main() {
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loop-setup-")));
  const title = "整理本周发布清单";
  const launch = () => launchRepository(null, "setup", "", [], { profile });
  let run;
  try {
    run = await launch();
    const page = run.page;
    const host = page.locator("#onboardingHost");
    await host.waitFor();
    await host.locator('[data-ob="theme"][data-v="dark"]').click();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    await host.locator('[data-ob="next"]').click();
    const widget = host.locator('[data-ob="toggle"][data-k="widgetOn"]');
    if (await widget.getAttribute("aria-checked") === "true") await widget.click();
    assert.equal(await widget.getAttribute("aria-checked"), "false");
    await host.locator('[data-ob="next"]').click();
    await host.locator('[data-ob="startMode"][data-v="first-task"]').click();
    await host.locator("#obFirstTitleIn").fill(title);
    await host.locator('[data-ob="finish"]').click();
    await host.waitFor({ state: "hidden" });
    await page.waitForFunction(title => state.tasks.some(task => task.title === title), title);
    assert.ok(await page.evaluate(() => flushSave()));
    assert.deepEqual(run.errors, []);
    await run.close();
    run = null;

    run = await launch();
    const restored = run.page;
    assert.equal(await restored.locator("#onboardingHost").isVisible(), false);
    assert.deepEqual(await restored.evaluate(() => ({
      titles: state.tasks.map(task => task.title),
      completed: state.uiPreferences.firstLaunchSetupDone,
      theme: state.theme,
    })), { titles: [title], completed: true, theme: "dark" });
    await restored.locator('.nav-bottom [data-action="toggle-settings"]').click();
    await restored.locator('[data-action="set-settings-page"][data-page="help"]').click();
    await restored.locator('[data-action="open-onboarding"]').click();
    const replay = restored.locator("#onboardingHost");
    await replay.waitFor();
    await replay.locator('[data-ob="skip"]').click();
    await replay.waitFor({ state: "hidden" });
    assert.deepEqual(await restored.evaluate(() => state.tasks.map(task => task.title)), [title]);
    assert.deepEqual(run.errors, []);
    console.log("PASS first launch, theme, widget preference, task creation, restart, replay without duplication");
  } finally {
    await run?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
