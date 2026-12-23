// All real Electron UI suites use this entry before creating a GUI process.
const fs = require('node:fs/promises');
const { constants, realpath } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { auditFileIdentity } = require('../app/main/hidden-window-audit.cjs');
const {assertElectronStartupAllowed, pauseElectronStartup} = require('./electron-startup-guard.cjs');
const nativeRealpath = promisify(realpath.native);

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function hiddenLaunchProfile(options, environment, developmentExecutable) {
  const { cwd, args = [], env = {}, executablePath } = options;
  const hiddenFlag = '--loop-ui-test-hidden';
  if (environment.LOOP_UI_TEST_HIDDEN !== '1' && env.LOOP_UI_TEST_HIDDEN !== '1' && !args.includes(hiddenFlag)) return null;
  const fail = message => Object.assign(new Error(message), { code: 'LOOP_HIDDEN_LAUNCH_INVALID' });
  const entry = args.find(arg => !arg.startsWith('-'));
  if (env.LOOP_UI_TEST_HIDDEN === '0' || !path.isAbsolute(cwd || '') ||
      (entry !== cwd && entry !== path.join(cwd, 'tests', 'fixtures', 'updater-ui-main.cjs')) ||
      !args.includes(hiddenFlag) || executablePath !== developmentExecutable()) {
    throw fail('Hidden UI tests require the development executable, an absolute app entry, and --loop-ui-test-hidden.');
  }
  if (!path.isAbsolute(env.LOOP_USER_DATA_DIR || '')) {
    throw fail('Hidden UI tests require an absolute, isolated LOOP_USER_DATA_DIR.');
  }
  const [profile, workspace, temporary] = await Promise.all([
    nativeRealpath(env.LOOP_USER_DATA_DIR).catch(() => null), nativeRealpath(cwd), nativeRealpath(os.tmpdir()),
  ]);
  if (!profile || !(isWithin(temporary, profile) || isWithin(path.join(workspace, '.local-review'), profile))) {
    throw fail('Hidden UI tests require an existing profile under the temporary directory or the workspace review directory.');
  }
  return profile;
}

async function assertHiddenWindowAudit(auditPath, identity) {
  const named = await fs.lstat(auditPath, { bigint: true });
  if (!named.isFile() || named.nlink !== 1n || auditFileIdentity(named) !== identity) {
    throw new Error('Hidden Electron window audit file changed.');
  }
  const handle = await fs.open(auditPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  let log;
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || auditFileIdentity(stat) !== identity) {
      throw new Error('Hidden Electron window audit file changed.');
    }
    log = await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
  const events = log.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const windows = events.filter(event => event.type === 'created');
  const violations = events.filter(event => event.type !== 'created' || event.visible || event.focused);
  if (!windows.length || violations.length) {
    throw new Error('Hidden Electron window audit failed: ' + JSON.stringify({ windows: windows.length, violations }));
  }
  console.log('Hidden Electron window audit', JSON.stringify({ windows: windows.length, violations }));
}

function createGuardedElectron({
  check = assertElectronStartupAllowed,
  launch = options => require('playwright-core')._electron.launch(options),
  pause = pauseElectronStartup,
  environment = process.env,
  developmentExecutable = () => require('electron'),
} = {}) {
  return {async launch(options) {
    await check();
    const profile = await hiddenLaunchProfile(options, environment, developmentExecutable);
    let auditPath, identity;
    if (profile) {
      auditPath = path.join(profile, '.hidden-windows-' + randomUUID() + '.jsonl');
      const handle = await fs.open(auditPath, 'wx', 0o600);
      try {
        identity = auditFileIdentity(await handle.stat({ bigint: true }));
      } finally {
        await handle.close();
      }
      options = { ...options, env: { ...options.env, LOOP_UI_TEST_HIDDEN: '1',
        LOOP_UI_WINDOW_AUDIT: auditPath, LOOP_UI_WINDOW_AUDIT_IDENTITY: identity } };
    }
    try {
      const application = await launch(options);
      if (auditPath) {
        const close = application.close.bind(application);
        application.assertHiddenWindowAudit = () => assertHiddenWindowAudit(auditPath, identity);
        application.close = async (...args) => {
          await close(...args);
          await application.assertHiddenWindowAudit();
        };
      }
      return application;
    } catch (error) {
      if (/Process failed to launch|SIGABRT/.test(error.message)) {
        try { await pause({reason:'Electron UI startup failed', error:error.message}); }
        catch (failure) { error.startupPauseError = failure.message; }
      }
      throw error;
    }
  }};
}

module.exports = {_electron:createGuardedElectron(), createGuardedElectron};
