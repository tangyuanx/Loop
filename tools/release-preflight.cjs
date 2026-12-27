// Run the same interaction fixtures as the candidate workflow in isolated
// development windows. The Electron guard audits every window at shutdown.
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const root = path.resolve(__dirname, '..');
const groups = {
  flow: {
    paths: /(?:flow|node-draft|node-interactions|task-closure|workspace-session)/,
    tests: [['flow-navigation'], ['flow-navigation', '--scale'], ['node-draft'], ['task-closure']],
  },
  light: {
    paths: /(?:light-task|widget|feature-guide|task-share|management24)/,
    tests: [['light-task'], ['widget-workspace'], ['feature-guides']],
  },
  knowledge: {
    paths: /(?:knowledge|workbench|milkdown|resource)/,
    tests: [['knowledge-outline-resize'], ['knowledge-navigation'], ['desktop-resource-layout'], ['resource-workbench']],
  },
};
const shared = /^(?:app\/main\/|app\/renderer\/(?:index.html|src\/(?:app|shell|actions|workspace)\.js)|package(?:-lock)?\.json|tests\/(?:electron-ui-helpers|workbench-helpers)\.cjs|tools\/|\.github\/)/;

function select(args) {
  if (!args.length || args[0] === '--all') return Object.keys(groups);
  if (args.length === 1 && args[0].startsWith('--base=')) {
    const base = args[0].slice(7);
    const git = (...params) => execFileSync('git', params, {cwd: root, encoding: 'utf8'});
    const sha = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim();
    const files = [...git('diff', '--name-only', sha, '--').split('\n'),
      ...git('ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean);
    if (files.some(file => shared.test(file))) return Object.keys(groups);
    const selected = Object.keys(groups).filter(key => files.some(file => groups[key].paths.test(file)));
    return selected.length ? selected : Object.keys(groups);
  }
  if (args.some(key => !Object.hasOwn(groups, key))) throw Error('Use --all, --base=SHA or group names: flow light knowledge');
  return [...new Set(args)];
}

const selected = select(process.argv.slice(2));
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-release-preflight-'));
console.log('Preflight evidence: ' + output);
const results = [];
function run(name, args, ui = false) {
  const log = path.join(output, name + '.log');
  const fd = fs.openSync(log, 'wx');
  const start = performance.now();
  const env = {...process.env, LOOP_UI_TEST_HIDDEN: '1', LOOP_REVIEW_OUTPUT: path.join(output, name),
    LOOP_WIDGET_QA_DIR: path.join(output, name), LOOP_OUTLINE_QA_DIR: path.join(output, name),
    LOOP_LAYOUT_EVIDENCE: path.join(output, name), LOOP_WORKBENCH_EVIDENCE: path.join(output, name)};
  delete env.LOOP_APP_EXECUTABLE;
  delete env.LOOP_KNOWLEDGE_QA_ONLY;
  const result = spawnSync(process.execPath, args, {cwd: root, env, stdio: ['ignore', fd, fd]});
  fs.closeSync(fd);
  const report = fs.readFileSync(log, 'utf8');
  const passed = result.status === 0 && (!ui || report.includes('Hidden Electron window audit'));
  const seconds = Math.round((performance.now() - start) / 100) / 10;
  results.push({name, passed, seconds, log});
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  console.log((passed ? 'PASS ' : 'FAIL ') + name + ' ' + seconds + 's');
  if (!passed) {
    console.error(result.error || report.slice(-1600));
    process.exitCode = 1;
  }
  return passed;
}
for (const name of ['build-milkdown', 'build-knowledge']) {
  if (!run(name, ['tools/' + name + '.cjs'])) process.exit(1);
}
for (const key of selected) {
  for (const [name, ...args] of groups[key].tests) {
    run(name + (args.length ? '-scale' : ''), ['tests/' + name + '.ui.cjs', ...args], true);
  }
}
