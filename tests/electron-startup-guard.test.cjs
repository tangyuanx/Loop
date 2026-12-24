const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { closeSync, realpathSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {assertElectronEnvironmentAllowed,assertElectronStartupAllowed,pauseElectronStartup,clearElectronStartupPause} = require('../tools/electron-startup-guard.cjs');
const {createGuardedElectron} = require('../tools/guarded-electron.cjs');
const {auditFileIdentity, openHiddenWindowAudit} = require('../app/main/hidden-window-audit.cjs');
const desktop = {platform:'darwin',env:{}};
const restricted = {platform:'darwin',env:{CODEX_SANDBOX:'seatbelt'}};

test('fresh workspaces do not inherit another local runtime failure', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'loop-startup-guard-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await assertElectronStartupAllowed(root,desktop);
});

test('persisted startup failure blocks further GUI attempts until explicitly cleared', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'loop-startup-guard-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await pauseElectronStartup({reason:'SIGABRT',signal:'SIGABRT'},root);
  await assert.rejects(assertElectronStartupAllowed(root,desktop),{code:'LOOP_ELECTRON_STARTUP_PAUSED'});
  // Repeated checks retain the pause; they never clear it or start a process.
  await assert.rejects(assertElectronStartupAllowed(root,desktop),{code:'LOOP_ELECTRON_STARTUP_PAUSED'});
  await clearElectronStartupPause(root);
  await assertElectronStartupAllowed(root,desktop);
  await assert.rejects(assertElectronStartupAllowed(root,restricted),{code:'LOOP_ELECTRON_SANDBOX_BLOCKED'},
    'clearing a pause in a different terminal does not lift this process sandbox');
});

test('damaged pause metadata still prevents accidental crash loops', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'loop-startup-guard-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'.local-review'));
  await fs.writeFile(path.join(root,'.local-review/electron-startup-paused.json'),'{interrupted');
  await assert.rejects(assertElectronStartupAllowed(root,desktop),{code:'LOOP_ELECTRON_STARTUP_PAUSED'});
});

test('macOS Seatbelt is rejected before any GUI runtime is loaded or launched', async () => {
  assert.throws(()=>assertElectronEnvironmentAllowed(restricted),{code:'LOOP_ELECTRON_SANDBOX_BLOCKED'});
  assert.doesNotThrow(()=>assertElectronEnvironmentAllowed(desktop));
  assert.doesNotThrow(()=>assertElectronEnvironmentAllowed({platform:'win32',env:restricted.env}));
  assert.doesNotThrow(()=>assertElectronEnvironmentAllowed({platform:'linux',env:restricted.env}));
  let launched=0,paused=0;
  const electron=createGuardedElectron({check:()=>assertElectronEnvironmentAllowed(restricted),
    launch:()=>{launched++;},pause:()=>{paused++;}});
  for(let i=0;i<3;i++) await assert.rejects(electron.launch({}),{code:'LOOP_ELECTRON_SANDBOX_BLOCKED'});
  assert.equal(launched,0); assert.equal(paused,0,'an environment restriction must not poison other execution contexts');
});

test('approved desktop launch preserves options and result; startup failure pauses future attempts', async () => {
  const options={args:['/isolated/app'],env:{LOOP_USER_DATA_DIR:'/isolated/profile'}};
  const result={window:'test'}, order=[];
  const electron=createGuardedElectron({check:()=>order.push('check'),launch:input=>{
    assert.equal(input,options); order.push('launch');return result;
  }});
  assert.equal(await electron.launch(options),result); assert.deepEqual(order,['check','launch']);
  const failure=Error('Process failed to launch!'); let pause;
  const broken=createGuardedElectron({check:()=>{},launch:()=>{throw failure;},pause:details=>{pause=details;}});
  await assert.rejects(broken.launch(options),error=>error===failure);
  assert.match(pause.error,/Process failed to launch/);
  pause=null;
  const unrelated=createGuardedElectron({check:()=>{},launch:()=>{throw Error('invalid argument');},pause:()=>{pause=true;}});
  await assert.rejects(unrelated.launch({}),/invalid argument/); assert.equal(pause,null);
});

test('hidden launch rejects a missing flag, non-isolated profile or packaged executable before reaching Electron', async t => {
  const cwd = path.resolve(__dirname, '..');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-hidden-guard-'));
  t.after(() => fs.rm(profile, { recursive:true, force:true }));
  const executablePath = path.join(cwd, 'development-electron');
  const env = { LOOP_UI_TEST_HIDDEN:'1', LOOP_USER_DATA_DIR:profile };
  const options = { cwd, env, executablePath, args:[cwd, '--loop-ui-test-hidden'] };
  let launches = 0;
  const electron = createGuardedElectron({
    environment: { LOOP_UI_TEST_HIDDEN:'1' }, developmentExecutable: () => executablePath,
    check: () => {}, launch: () => { launches++; },
  });
  for (const invalid of [
    { ...options, args:[cwd] },
    { ...options, args:[profile, cwd, '--loop-ui-test-hidden'] },
    { ...options, env:{ ...env, LOOP_UI_TEST_HIDDEN:'0' } },
    { ...options, env:{ ...env, LOOP_USER_DATA_DIR:'relative-profile' } },
    { ...options, env:{ ...env, LOOP_USER_DATA_DIR:cwd } },
    { ...options, executablePath:path.join(cwd, 'installed-loop') },
  ]) {
    await assert.rejects(electron.launch(invalid), { code:'LOOP_HIDDEN_LAUNCH_INVALID' });
  }
  assert.equal(launches, 0);
});

test('hidden launches use separate complete window audits on restart, without loading Electron', async t => {
  const cwd = path.resolve(__dirname, '..');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-hidden-audit-'));
  t.after(() => fs.rm(profile, { recursive:true, force:true }));
  const executablePath = path.join(cwd, 'development-electron');
  const options = { cwd, executablePath, args:[cwd, '--loop-ui-test-hidden'],
    env:{ LOOP_UI_TEST_HIDDEN:'1', LOOP_USER_DATA_DIR:profile } };
  const files = [];
  const electron = createGuardedElectron({
    check: () => {}, developmentExecutable: () => executablePath, environment: {},
    launch: async ({ args, env }) => {
      assert.ok(args.includes('--loop-ui-test-hidden'));
      assert.equal(env.LOOP_UI_TEST_HIDDEN, '1');
      files.push(env.LOOP_UI_WINDOW_AUDIT);
      assert.equal(path.relative(realpathSync.native(profile), path.dirname(files.at(-1))), '');
      const events = [{ type:'created', id:1, visible:false, focused:false }];
      if (files.length === 2) events.push({ type:'show', id:1, visible:true, focused:false });
      return { async close() {
        await fs.writeFile(env.LOOP_UI_WINDOW_AUDIT, events.map(event => JSON.stringify(event)).join('\n'));
      } };
    },
  });
  await (await electron.launch(options)).close();
  await assert.rejects((await electron.launch(options)).close(), /window audit failed/);
  const updaterFixture = path.join(cwd, 'tests', 'fixtures', 'updater-ui-main.cjs');
  const fixtureOptions = { ...options, args:[updaterFixture, '--loop-ui-test-hidden'],
    env:{ LOOP_USER_DATA_DIR:profile } };
  await (await electron.launch(fixtureOptions)).close();
  assert.notEqual(files[0], files[1]);
  assert.equal(new Set(files).size, 3);
});

test('the hidden audit accepts Windows case and separator variants after native resolution', () => {
  const profile = 'C:\\Users\\RUNNER~1\\Temp\\loop-test';
  const audit = 'c:/Users/runneradmin/temp/LOOP-TEST/.hidden-windows-abcd.jsonl';
  const nativeProfile = 'C:\\Users\\runneradmin\\Temp\\loop-test';
  const nativeAudit = 'c:\\USERS\\runneradmin\\Temp\\Loop-Test\\.hidden-windows-abcd.jsonl';
  const identity = '4:8';
  const regular = { dev:4n, ino:8n, nlink:1n, isFile:() => true };
  const seen = [];
  const options = {
    paths:path.win32,
    realpath(input) {
      seen.push(input);
      return input === audit ? nativeAudit : nativeProfile;
    },
    stat:() => ({ dev:4n, ino:2n }),
    lstat:() => regular,
    fstat:() => regular,
    open(filename) { assert.equal(filename, nativeAudit); return 7; },
  };
  const result = openHiddenWindowAudit(profile, audit, identity, options);
  assert.equal(result, 7);
  assert.deepEqual(seen, [profile, audit, path.win32.dirname(audit)]);
  assert.throws(() => openHiddenWindowAudit(profile, audit, identity, {
    ...options,
    stat:filename => ({ dev:4n, ino:filename === nativeProfile ? 2n : 3n }),
    open:() => assert.fail('a distinct case-sensitive directory must not be opened'),
  }), /inside the isolated profile/);
});

test('the hidden audit rejects outside paths, links, and replacements before recording', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-audit-containment-'));
  t.after(() => fs.rm(folder, { recursive:true, force:true }));
  const profile = path.join(folder, 'profile');
  const sibling = path.join(folder, 'profile-external');
  const outside = path.join(folder, 'external');
  await Promise.all([profile, sibling, outside].map(dir => fs.mkdir(dir)));
  const file = '.hidden-windows-abcd.jsonl';
  const audit = path.join(profile, file);
  await fs.writeFile(audit, '');
  const identity = auditFileIdentity(await fs.stat(audit, { bigint:true }));
  closeSync(openHiddenWindowAudit(profile, audit, identity));
  for (const parent of [sibling, outside]) {
    const other = path.join(parent, file);
    await fs.writeFile(other, '');
    const otherIdentity = auditFileIdentity(await fs.stat(other, { bigint:true }));
    assert.throws(() => openHiddenWindowAudit(profile, other, otherIdentity), /inside the isolated profile/);
  }
  const junction = path.join(profile, 'redirect');
  await fs.symlink(outside, junction, 'junction');
  const redirected = path.join(junction, file);
  const redirectedIdentity = auditFileIdentity(await fs.stat(redirected, { bigint:true }));
  assert.throws(() => openHiddenWindowAudit(profile, redirected, redirectedIdentity), /inside the isolated profile/);
  const hardlink = path.join(outside, 'shared.log');
  await fs.link(audit, hardlink);
  assert.throws(() => openHiddenWindowAudit(profile, audit, identity), /inside the isolated profile/);
  await fs.unlink(hardlink);
  await fs.rename(audit, audit + '.original');
  await fs.writeFile(audit, '');
  assert.throws(() => openHiddenWindowAudit(profile, audit, identity), /inside the isolated profile/);
  // A changed identity between lstat and open is refused and its descriptor is closed.
  const newIdentity = auditFileIdentity(await fs.stat(audit, { bigint:true }));
  const newStat = await fs.stat(audit, { bigint:true });
  let closed = null;
  assert.throws(() => openHiddenWindowAudit(profile, audit, newIdentity, {
    open:() => 11,
    fstat:() => ({ dev:newStat.dev, ino:newStat.ino + 1n, nlink:1n, isFile:() => true }),
    close:fd => { closed = fd; },
  }), /inside the isolated profile/);
  assert.equal(closed, 11);
});

test('npm and review retry entry points fail safely inside Seatbelt without starting Electron', {skip:process.platform!=='darwin'}, () => {
  const {spawnSync}=require('node:child_process');
  for (const args of [['tools/launch-electron.cjs','--version'],['tools/review-editing-stage1.cjs','--retry-desktop-startup']]) {
    const result=spawnSync(process.execPath,args,{cwd:path.resolve(__dirname,'..'),env:{...process.env,CODEX_SANDBOX:'seatbelt'},encoding:'utf8',timeout:10000});
    assert.equal(result.error,undefined); assert.equal(result.status,1); assert.equal(result.signal,null);
    assert.match(result.stderr,/Seatbelt/); assert.doesNotMatch(result.stderr,/Process failed to launch/);
  }
});

test('every Electron UI launcher uses the shared guarded entry', async () => {
  const root=path.resolve(__dirname,'..');
  for (const directory of ['tests','tools']) {
    for (const entry of await fs.readdir(path.join(root,directory))) {
      if(!entry.endsWith('.cjs')||entry.startsWith('._')||entry==='guarded-electron.cjs')continue;
      const source=await fs.readFile(path.join(root,directory,entry),'utf8');
      if(/(?:electron|_electron)\.launch\(/.test(source)) {
        assert.match(source,/require\(['"][^'"]*guarded-electron\.cjs['"]\)/,directory+'/'+entry);
        assert.doesNotMatch(source,/require\(['"]playwright-core['"]\)/,directory+'/'+entry);
      }
    }
  }
  const pkg=require('../package.json');
  assert.equal(pkg.scripts.dev,'node tools/launch-electron.cjs .');
  assert.equal(pkg.scripts.start,'node tools/launch-electron.cjs .');
});
