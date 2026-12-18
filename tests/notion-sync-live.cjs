// Runs only on an explicitly authorized isolated desktop with a disposable Notion parent.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { launchRepository, task } = require("./electron-ui-helpers.cjs");
const { createNotionApi, pageId, rich, title } = require("../app/main/notion-sync/api.cjs");

let phase = "runner configuration";
(async () => {
  assert.equal(process.env.LOOP_NOTION_ISOLATED_RUNNER, "1");
  assert.equal(process.env.LOOP_UI_TEST_HIDDEN, undefined);
  const executable = process.env.LOOP_APP_EXECUTABLE || "";
  const mode = process.env.LOOP_NOTION_TEST_MODE;
  const parent = pageId(process.env.LOOP_NOTION_TEST_PAGE);
  const token = process.env.LOOP_NOTION_TEST_TOKEN;
  assert.ok(["oauth", "token"].includes(mode) && path.isAbsolute(executable) && parent && token);
  const api = createNotionApi(token);
  const identifier = randomUUID();
  const initial = "Loop QA " + identifier;
  const incoming = initial + " cloud";
  const raw = "# 合成 Markdown\r\n\r\n| A | B |\r\n| - | - |\r\n| 1 | 2 |\r\n";
  let repo;
  try {
    phase = "dedicated parent accessibility";
    const target = await api.request("/pages/" + parent);
    assert.equal(target.id, parent);
    assert.equal(target.in_trash, false);
    phase = "installed application";
    repo = await launchRepository({ tasks: [task(identifier, { title: initial, notes: raw })] }, "notion-live", executable);
    const { page } = repo;
    await page.locator("#notion-side").click();
    if (mode === "oauth") {
      phase = "OAuth consent on isolated desktop";
      await page.locator('[data-notion-action="mode-oauth"]').click();
      await page.locator("[data-notion-submit]").click();
      console.log("Complete Notion consent in the isolated runner browser, granting only the authorized sandbox parent.");
      await page.locator("#notion-parent").waitFor({ timeout: 9 * 60_000 });
    } else {
      phase = "internal integration binding";
      await page.locator('[data-notion-action="mode-token"]').click();
      await page.evaluate(value => { document.querySelector("#notion-token").value = value; }, token);
    }
    await page.locator("#notion-parent").fill(parent);
    await page.locator("[data-notion-submit]").click();
    phase = "real Notion push";
    await page.waitForFunction(() => Boolean(notionStatus.connection && notionStatus.status === "synced"), undefined, { timeout: 120_000 });
    assert.equal(await page.evaluate(() => notionStatus.connection.method), mode);
    const blocks = await api.list("/blocks/" + parent + "/children");
    const candidates = blocks.filter(block => block.type === "child_database" && block.child_database.title === "Loop 同步");
    assert.equal(candidates.length, 1);
    const configured = await api.request("/databases/" + candidates[0].id);
    const rows = await api.list("/data_sources/" + configured.data_sources[0].id + "/query",
      { filter: { property: "Name", title: { equals: initial } } });
    assert.equal(rows.length, 1);
    assert.equal(title(rows[0].properties.Markdown.rich_text), raw);
    phase = "real Notion pull";
    await api.request("/pages/" + rows[0].id, { method: "PATCH", body: {
      properties: { "Edit title": { rich_text: rich(incoming) } },
    } });
    await page.locator('[data-notion-action="settings"]').first().click();
    await page.locator('[data-notion-action="sync"]').first().click();
    await page.waitForFunction(name => state.tasks.some(item => item.title === name), incoming, { timeout: 120_000 });
    assert.equal(await page.evaluate(id => state.tasks.find(item => item.id === id).notes, identifier), raw);
    console.log("Installed Loop passed real Notion push and pull using " + mode + ".");
  } finally {
    await repo?.close();
  }
})().catch(() => {
  // Never print request bodies, credentials, OAuth URLs, or Playwright call logs.
  console.error("Live Notion validation failed during " + phase + ".");
  process.exitCode = 1;
});
