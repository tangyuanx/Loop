const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { normalizeTaskData } = require("../app/main/storage.cjs");

const root = path.resolve(__dirname, "..");

test("storage.cjs conditionally persists uiPreferences.firstLaunchSetupDone", () => {
  const withoutFlag = normalizeTaskData({
    tasks: [],
    uiPreferences: { briefSerif: false, deadlineReminders: true, deadlineReminderLead: 30 },
  });
  assert.equal(Object.hasOwn(withoutFlag.uiPreferences, "firstLaunchSetupDone"), false);

  const falseFlag = normalizeTaskData({
    tasks: [],
    uiPreferences: { firstLaunchSetupDone: false },
  });
  assert.equal(Object.hasOwn(falseFlag.uiPreferences, "firstLaunchSetupDone"), false);

  const doneFlag = normalizeTaskData({
    tasks: [],
    uiPreferences: { firstLaunchSetupDone: true, knowledgeDefaultSaveDir: "/tmp/notes" },
  });
  assert.equal(doneFlag.uiPreferences.firstLaunchSetupDone, true);
  assert.equal(doneFlag.uiPreferences.knowledgeDefaultSaveDir, "/tmp/notes");
});

test("renderer index.html, settings, actions, preload and feature-guides wire onboarding cleanly", async () => {
  const [html, css, js, settingsJs, actionsJs, guidesJs, preloadCjs, mainCjs] = await Promise.all([
    fs.readFile(path.join(root, "app/renderer/index.html"), "utf8"),
    fs.readFile(path.join(root, "app/renderer/src/onboarding.css"), "utf8"),
    fs.readFile(path.join(root, "app/renderer/src/onboarding.js"), "utf8"),
    fs.readFile(path.join(root, "app/renderer/src/settings.js"), "utf8"),
    fs.readFile(path.join(root, "app/renderer/src/actions.js"), "utf8"),
    fs.readFile(path.join(root, "app/renderer/src/feature-guides.js"), "utf8"),
    fs.readFile(path.join(root, "app/main/preload.cjs"), "utf8"),
    fs.readFile(path.join(root, "app/main/main.cjs"), "utf8"),
  ]);

  assert.ok(html.indexOf("src/onboarding.css") > html.indexOf("src/system-workspace.css"), "onboarding.css loads after system-workspace.css");
  assert.ok(html.indexOf("src/onboarding.css") < html.indexOf("src/foundation.css"), "onboarding.css loads before foundation.css");
  assert.ok(html.includes('<div id="onboardingHost" hidden></div>'), "index.html mounts #onboardingHost");
  assert.ok(html.indexOf("src/onboarding.js") > html.indexOf("src/continuity28.js"), "onboarding.js loads after continuity28.js");

  assert.match(settingsJs, /data-action="open-onboarding"/);
  assert.match(actionsJs, /case "open-onboarding":/);
  assert.match(guidesJs, /window\.LoopOnboarding\?\.isOpen\?\.\(\)/);
  assert.match(preloadCjs, /onboardingPolicy:\s*ipcRenderer\.sendSync\("app:onboarding-policy"\)/);
  assert.match(mainCjs, /ipcMain\.on\("app:onboarding-policy"/);

  // Guard neutral focus contract: no green border/outline/ring declarations in onboarding.css
  assert.equal(/--status-done[^;\n]*(border|outline|box-shadow)/i.test(css), false);
  assert.match(css, /\.ob-input-wrap:focus-within/);
  assert.match(css, /var\(--in-border-focus\)/);
  assert.match(js, /prevScroll/);
  assert.match(js, /preventScroll:\s*true/);
});

test("LoopOnboarding.shouldAutoOpen gates strictly on brand-new installation and policy", async () => {
  const source = await fs.readFile(path.join(root, "app/renderer/src/onboarding.js"), "utf8");
  const noopEl = {
    id: "onboardingHost",
    dataset: {},
    hidden: true,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    addEventListener() {},
    querySelector() { return null; },
    focus() {},
  };
  const sandbox = {
    window: {
      location: { search: "" },
      personalTaskTrack: { onboardingPolicy: { autoOpen: true } },
      matchMedia: () => ({ matches: false }),
      setTimeout,
    },
    document: {
      body: { classList: { add() {}, remove() {} }, appendChild() {} },
      getElementById: (id) => (id === "onboardingHost" ? noopEl : null),
      createElement: () => noopEl,
    },
    URLSearchParams,
    state: { tasks: [], onboardingSeeded: false, uiPreferences: {} },
    dataProtectionMessage: "",
  };
  vm.runInNewContext(source, sandbox, { filename: "onboarding.js" });
  const api = sandbox.window.LoopOnboarding;
  assert.ok(api && typeof api.shouldAutoOpen === "function");

  assert.equal(api.shouldAutoOpen(false), true, "brand-new launch auto-opens");
  assert.equal(api.shouldAutoOpen(true), false, "existing workspace never auto-opens");

  sandbox.state.uiPreferences = { firstLaunchSetupDone: true };
  assert.equal(api.shouldAutoOpen(false), false, "completed setup does not reopen");
  sandbox.state.uiPreferences = {};

  sandbox.state.onboardingSeeded = true;
  assert.equal(api.shouldAutoOpen(false), false, "already seeded workspace does not auto-open");
  sandbox.state.onboardingSeeded = false;

  sandbox.state.tasks = [{ id: "t1", title: "Existing" }];
  assert.equal(api.shouldAutoOpen(false), false, "non-empty tasks do not auto-open");
  sandbox.state.tasks = [];

  sandbox.dataProtectionMessage = "recovery";
  assert.equal(api.shouldAutoOpen(false), false, "data protection mode blocks auto-open");
  sandbox.dataProtectionMessage = "";

  sandbox.window.personalTaskTrack.onboardingPolicy.autoOpen = false;
  assert.equal(api.shouldAutoOpen(false), false, "hidden UI test policy suppresses auto-open");
});
