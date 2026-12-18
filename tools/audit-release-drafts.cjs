const fs = require('node:fs');
const path = require('node:path');
const {execFile, execFileSync} = require('node:child_process');
const {promisify} = require('node:util');
const exec = promisify(execFile);
const semver = require('semver');
const {stableTag, commitSha, readReleaseTag} = require('./release-draft.cjs');
const {releaseList} = require('./github-release-api.cjs');

const statusMarker = '<!-- loop-release-status -->';
const failure = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required']);

function historicalTag(release) {
  if (stableTag.test(release.tag_name)) return release.tag_name;
  if (!/^untagged-[a-f0-9]+$/.test(release.tag_name)) return null;
  return /^((?:v\d+)\.\d+\.\d+)（发布失败，未公开）$/.exec(release.name || '')?.[1] || null;
}

async function auditDraft(api, release, releases, repo) {
  const tag = historicalTag(release);
  const target = release.target_commitish;
  const highest = releases.filter(r => r.draft === false && r.prerelease === false && stableTag.test(r.tag_name))
    .sort((left, right) => semver.rcompare(left.tag_name, right.tag_name))[0];
  const isHistorical = release.draft === true && release.prerelease === false && tag &&
    stableTag.test(tag) && commitSha.test(target) && release.author?.login === 'github-actions[bot]' &&
    String(release.body || '').includes(statusMarker);
  if (!isHistorical) return {release, tag, disposition: 'protected identity'};
  const tagSha = await readReleaseTag(api, tag);
  const runs = [];
  for (let page = 1; page <= 20; page++) {
    const result = await api('actions/workflows/release.yml/runs?head_sha=' + target + '&per_page=100&page=' + page);
    runs.push(...result.workflow_runs.filter(run => run.path?.split('@')[0] === '.github/workflows/release.yml' &&
      run.event === 'push' && run.head_sha === target && run.head_repository?.full_name === repo &&
      [tag, 'release/' + tag].includes(run.head_branch)));
    if (result.workflow_runs.length < 100) break;
    if (page === 20) throw Error('Candidate run listing exceeded its pagination limit');
  }
  const publicRecord = releases.find(r => !r.draft && r.tag_name === tag);
  const superseded = highest && semver.lt(tag, highest.tag_name);
  const terminalFailures = runs.length > 0 && runs.every(run => run.status === 'completed' && failure.has(run.conclusion));
  const auditedRuns = await Promise.all(runs.map(async run => {
    const base = 'actions/runs/' + run.id;
    const [artifacts, jobs] = await Promise.all([
      api(base + '/artifacts?per_page=100'), api(base + '/jobs?filter=latest&per_page=100'),
    ]);
    return {
      id: run.id, attempt: run.run_attempt, status: run.status, conclusion: run.conclusion,
      url: run.html_url,
      jobs: jobs.jobs.map(({name, status, conclusion}) => ({name, status, conclusion})),
      artifacts: artifacts.artifacts.map(({id, name, expired, size_in_bytes}) => ({id, name, expired, size_in_bytes})),
    };
  }));
  const hasRecoveryEvidence = auditedRuns.some(run => run.conclusion === 'failure' &&
    run.jobs.some(job => job.name === 'Publish complete verified release' && job.conclusion === 'failure') &&
    run.jobs.every(job => job.name === 'Publish complete verified release' || job.conclusion === 'success') &&
    ['macOS', 'Windows'].every(platform => run.artifacts.some(artifact =>
      artifact.name === 'release-manifest-' + platform && !artifact.expired && artifact.size_in_bytes > 0)));
  const disposition = publicRecord || release.published_at ? 'protected public history' :
    !tagSha || tagSha !== target ? 'protected tag identity' :
    hasRecoveryEvidence && release.assets.length === 12 ? 'recovery evidence available' :
    superseded && terminalFailures ? 'superseded terminal failure' : 'protected active, current or inconclusive';
  return {
    release, tag, tagSha, latestStable: highest?.tag_name, publicRecord: publicRecord?.id ?? null,
    runs: auditedRuns, disposition,
  };
}

async function deleteSelectedDraft(api, repo, id, backupDirectory, verifyBackup) {
  const releases = await releaseList(api);
  const original = releases.find(r => String(r.id) === id);
  if (!original?.draft) throw Error('The selected release is missing or public');
  const first = await auditDraft(api, original, releases, repo);
  if (first.disposition !== 'superseded terminal failure') throw Error('Selected draft is protected: ' + first.disposition);
  await verifyBackup(first, backupDirectory);
  const reread = await api('releases/' + id);
  const fresh = await auditDraft(api, reread, await releaseList(api), repo);
  const snapshot = ({release, tag, tagSha}) => JSON.stringify({
    tag, tagSha, name: release.name, body: release.body,
    assets: release.assets.map(({id, name, size, digest}) => ({id, name, size, digest})),
  });
  if (fresh.disposition !== first.disposition || snapshot(first) !== snapshot(fresh)) {
    throw Error('The draft, tag, assets or associated runs changed during backup verification');
  }
  await api('releases/' + id, 'DELETE');
}

function verifyBackup(audit, directory) {
  // Exclusive creation preserves earlier backup files and records the API
  // evidence alongside the original assets before a maintainer deletes a draft.
  for (const {name, size, digest} of audit.release.assets) {
    if (path.basename(name) !== name || !/^sha256:[a-f0-9]{64}$/.test(digest || '')) {
      throw Error('Unsafe filename or missing server digest for ' + name);
    }
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size !== size ||
        execFileSync('shasum', ['-a', '256', './' + name], {encoding: 'utf8', cwd: directory}).split(/\s+/)[0] !== digest.slice(7)) {
      throw Error('Backup asset mismatch: ' + name);
    }
  }
  fs.writeFileSync(path.join(directory, 'draft-audit-' + new Date().toISOString().replace(/:/g, '-') + '.json'),
    JSON.stringify(audit, null, 2) + '\n', {flag: 'wx'});
}

async function main([command, ...args]) {
  const repo = 'tangyuanx/Loop';
  // Keep evidence gathering authenticated locally so GitHub includes drafts.
  // For read-only inventory use gh's configured credential without printing it.
  const api = async (route, method = 'GET') => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const {stdout} = await exec('gh', ['api', '-X', method, 'repos/' + repo + '/' + route], {
          encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
        });
        return stdout ? JSON.parse(stdout) : null;
      } catch (error) {
        const status = Number(/HTTP (\d{3})/.exec(error.stderr || '')?.[1]);
        if ((status >= 400 && status < 500) || method !== 'GET' || attempt === 2) {
          throw Object.assign(Error(error.stderr?.trim() || error.message), {status});
        }
      }
    }
  };
  if (command === '--delete-draft' && /^[1-9]\d*$/.test(args[0] || '') &&
      args[1] === '--backup-dir' && args[2] && args.length === 3) {
    await deleteSelectedDraft(api, repo, args[0], path.resolve(args[2]), verifyBackup);
    console.log('Deleted backed-up draft ' + args[0] + '. Its tag was retained.');
  } else if (command === '--dry-run' && args.length === 0) {
    const releases = await releaseList(api);
    const drafts = releases.filter(r => r.draft);
    for (let start = 0; start < drafts.length; start += 4) {
      const audits = await Promise.allSettled(drafts.slice(start, start + 4).map(draft => auditDraft(api, draft, releases, repo)));
      for (const [index, result] of audits.entries()) {
        if (result.status === 'fulfilled') console.log(JSON.stringify(result.value));
        else {
          console.log(JSON.stringify({release: drafts[start + index], disposition: 'protected audit error', error: result.reason.message}));
          process.exitCode = 1;
        }
      }
    }
  } else throw Error('Use --dry-run or --delete-draft RELEASE_ID --backup-dir DIRECTORY');
}

module.exports = {auditDraft, deleteSelectedDraft, statusMarker};
if (require.main === module) main(process.argv.slice(2)).catch(error => {console.error(error.message); process.exitCode = 1;});
