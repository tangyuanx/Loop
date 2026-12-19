// Run only on an explicitly authorized isolated desktop with a disposable Notion parent.
const assert = require("node:assert/strict");
const path = require("node:path");
const { createNotionApi, pageId } = require("../app/main/notion-sync/api.cjs");
const { oauthOrigin } = require("../app/main/notion-sync/oauth.cjs");
const { runNotionTwoClient } = require("./fixtures/notion-two-client.cjs");

let phase = "runner configuration";
(async () => {
  assert.equal(process.env.LOOP_NOTION_ISOLATED_RUNNER, "1");
  assert.equal(process.env.LOOP_UI_TEST_HIDDEN, undefined);
  const executable = process.env.LOOP_APP_EXECUTABLE || "";
  const mode = process.env.LOOP_NOTION_TEST_MODE;
  const parent = pageId(process.env.LOOP_NOTION_TEST_PAGE);
  const token = process.env.LOOP_NOTION_TEST_TOKEN;
  const expectedOrigin = oauthOrigin(process.env.LOOP_NOTION_EXPECTED_OAUTH_ORIGIN);
  assert.ok(["oauth", "token"].includes(mode) && path.isAbsolute(executable) && parent && token && expectedOrigin);
  delete process.env.LOOP_NOTION_TEST_TOKEN;
  const api = createNotionApi(token);
  phase = "dedicated parent accessibility";
  const target = await api.request("/pages/" + parent);
  assert.equal(target.id, parent);
  assert.notEqual(target.in_trash, true);
  await runNotionTwoClient({
    mode, token, parent, api, executable,
    onPhase: name => { phase = name; console.log("Live Notion check: " + name); },
    onConsent: () => console.log("Complete consent in the isolated runner browser for the authorized sandbox parent."),
    checkPackage: async client => {
      phase = "packaged OAuth origin";
      const origin = await client.app.evaluate(({ app }) =>
        process.mainModule.require(app.getAppPath() + "/package.json").notionOAuthOrigin);
      assert.equal(origin, expectedOrigin);
      phase = "verified packaged runtime";
    },
  });
  console.log("Installed Loop passed the two-client Notion acceptance using " + mode + ".");
})().catch(() => {
  // Never print request bodies, credentials, OAuth URLs, or Playwright call logs.
  console.error("Live Notion validation failed during " + phase + ".");
  process.exitCode = 1;
});
