const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {
  platforms, stableTag, commitSha, candidateBranch, verifyPayload,
  validateRemoteRelease, readReleaseTag, ensureReleaseTag, assertReleaseTag,
} = require('./release-draft.cjs');
const {githubReleaseApi, releaseList} = require('./github-release-api.cjs');
const {parseUpdateMetadata} = require('./verify-update-artifacts.cjs');
const semver = require('semver');

const workflowPath = '.github/workflows/release.yml';
const gateNames = [
  'Check candidate source', 'Windows installer upgrade', 'Verify complete candidate payload',
  ...platforms.flatMap(platform => [
    `Native desktop checks (${platform})`, `Release ${platform}`, `Verify task package on ${platform}`,
    ...['editing', 'documents'].map(suite => `Packaged knowledge (${platform}, ${suite})`),
  ]),
];
const numericId = /^[1-9]\d{0,14}$/;

async function inspectCandidate(api, {repo, runId, tag, verifySource}) {
  if (!numericId.test(runId || '') || !stableTag.test(tag || '') || !semver.valid(tag)) {
    throw Error('Expected a numeric candidate run ID and stable tag vMAJOR.MINOR.PATCH');
  }
  const workflow = await api('actions/workflows/release.yml');
  const run = await api('actions/runs/' + runId);
  const canonicalRef = run.event === 'push' ? candidateBranch.test(run.head_branch || '') :
    run.event === 'workflow_dispatch' && run.head_branch === 'main';
  if (String(run.id) !== runId || workflow.path !== workflowPath || run.workflow_id !== workflow.id ||
      run.path?.split('@')[0] !== workflowPath || run.repository?.full_name !== repo ||
      run.head_repository?.full_name !== repo || !canonicalRef || !commitSha.test(run.head_sha || '') ||
      run.status !== 'completed' || run.conclusion !== 'success') {
    throw Error('Expected a successful same-repository release candidate workflow run');
  }
  const sha = run.head_sha, version = tag.slice(1);
  verifySource(sha, version);
  const {jobs, total_count: jobCount} = await api(`actions/runs/${runId}/jobs?filter=latest&per_page=100`);
  if (jobCount !== jobs.length || jobs.length !== gateNames.length) throw Error('Unexpected candidate gate set');
  for (const name of gateNames) {
    const matches = jobs.filter(job => job.name === name);
    if (matches.length !== 1 || matches[0].status !== 'completed' || matches[0].conclusion !== 'success') {
      throw Error('Required candidate gate did not succeed: ' + name);
    }
  }
  const {artifacts, total_count: artifactCount} = await api(`actions/runs/${runId}/artifacts?per_page=100`);
  if (artifactCount !== artifacts.length) throw Error('Unexpected candidate artifact count');
  const artifactIds = platforms.map(platform => {
    const name = 'release-payload-' + platform;
    const matches = artifacts.filter(artifact => artifact.name === name);
    const artifact = matches[0];
    if (matches.length !== 1 || artifact.expired !== false || artifact.size_in_bytes <= 0 ||
        !numericId.test(String(artifact.id)) || artifact.workflow_run?.head_sha !== sha ||
        String(artifact.workflow_run?.id) !== runId) {
      throw Error('Missing, expired or mismatched verified artifact: ' + name);
    }
    return String(artifact.id);
  }).join(',');
  return {runId, tag, version, sha, artifactIds};
}

function safeDraft(release, candidate, marker) {
  return release.draft === true && release.prerelease === false && release.tag_name === candidate.tag &&
    release.target_commitish === candidate.sha && release.author?.login === 'github-actions[bot]' &&
    String(release.body || '').endsWith(marker);
}

function verifyStagedAssets(release, assets) {
  const seen = new Set(), starters = [];
  for (const remote of release.assets) {
    const local = assets.get(remote.name);
    if (!local || seen.has(remote.name)) throw Error('Unexpected draft asset: ' + remote.name);
    if (remote.state === 'starter' && remote.size === 0 && !remote.digest &&
        remote.uploader?.login === 'github-actions[bot]' && numericId.test(String(remote.id))) {
      starters.push(remote.id);
    } else if (remote.state !== 'uploaded' || remote.size !== local.size || remote.digest !== 'sha256:' + local.sha256) {
      throw Error('Existing draft asset differs from the verified payload: ' + remote.name);
    }
    seen.add(remote.name);
  }
  return {seen, starters};
}

async function promoteRelease({api, upload}, candidate, assets, notes, dryRun) {
  const {tag, sha, version, runId} = candidate;
  const payload = [...assets.values()].map(({name, size, sha256}) => [name, size, sha256]).sort();
  const payloadDigest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const marker = `<!-- loop-release-promotion ${tag} ${sha} ${runId} ${payloadDigest} -->`;
  const tagSha = await readReleaseTag(api, tag);
  if (tagSha && tagSha !== sha) throw Error(`${tag} already points to ${tagSha}, expected ${sha}`);
  const releases = await releaseList(api);
  const matches = releases.filter(r => r.tag_name === tag || String(r.body || '').endsWith(marker));
  if (matches.length > 1) throw Error('Multiple release records match ' + tag);
  const newerStable = r => !r.draft && !r.prerelease && stableTag.test(r.tag_name) && semver.gt(r.tag_name, version);
  let release = matches[0];
  if (release && !release.draft) {
    if (tagSha !== sha) throw Error('Published release tag does not match the candidate');
    validateRemoteRelease(release, assets, tag, false);
    if (!releases.some(newerStable) && (await api('releases/latest')).id !== release.id) {
      throw Error('Existing release assets are correct, but GitHub does not report this release as Latest');
    }
    return release;
  }
  if (releases.some(newerStable)) {
    throw Error('A newer stable release is already public');
  }
  if (release) {
    if (!safeDraft(release, candidate, marker)) {
      throw Error('Existing draft is not bound to this verified commit and payload');
    }
    verifyStagedAssets(release, assets);
  }
  if (dryRun) return null;

  if (!release) {
    try {
      release = await api('releases', 'POST', {
        tag_name: tag, target_commitish: sha, name: tag, draft: true, prerelease: false, make_latest: 'false',
        body: `${notes.trim()}\n\n[Candidate checks](https://github.com/${candidate.repo}/actions/runs/${runId})\n\n${marker}`.trim(),
      });
    } catch (error) {
      const current = (await releaseList(api)).filter(item => item.tag_name === tag);
      if (current.length !== 1 || !safeDraft(current[0], candidate, marker)) throw error;
      [release] = current;
    }
  }
  const route = 'releases/' + release.id;
  const readDraft = async () => {
    const current = await api(route);
    if (!safeDraft(current, candidate, marker)) throw Error('Draft identity changed during staging');
    return current;
  };
  const {seen, starters} = verifyStagedAssets(await readDraft(), assets);
  // GitHub can leave an empty starter after an upload error.
  for (const id of starters) {
    const current = await readDraft();
    if (!verifyStagedAssets(current, assets).starters.includes(id)) {
      throw Error('Starter asset changed before cleanup');
    }
    try {
      await api('releases/assets/' + id, 'DELETE');
    } catch (error) {
      if ((await readDraft()).assets.some(asset => asset.id === id)) throw error;
    }
    seen.delete(current.assets.find(asset => asset.id === id).name);
  }
  for (const asset of assets.values()) {
    if (seen.has(asset.name)) continue;
    try {
      await upload(release.id, asset);
    } catch (error) {
      const current = await readDraft();
      const staged = verifyStagedAssets(current, assets);
      if (!staged.seen.has(asset.name) ||
          current.assets.some(item => item.name === asset.name && staged.starters.includes(item.id))) throw error;
    }
  }
  validateRemoteRelease(await readDraft(), assets, tag);
  if ((await releaseList(api)).some(newerStable)) {
    throw Error('A newer stable release became public during staging');
  }
  await ensureReleaseTag(api, tag, sha);
  await assertReleaseTag(api, tag, sha);
  let patchFailure;
  try {
    await api(route, 'PATCH', {tag_name: tag, draft: false, make_latest: 'true'});
  } catch (error) {
    patchFailure = error;
  }
  const published = await api(route);
  if (published.draft && patchFailure) throw patchFailure;
  validateRemoteRelease(published, assets, tag, false);
  await assertReleaseTag(api, tag, sha);
  const latest = await api('releases/latest');
  if (latest.id !== published.id) throw Error('GitHub did not report this release as Latest');
  return published;
}

function git(...args) {
  return execFileSync('git', args, {encoding: 'utf8'}).trim();
}

function verifySource(sha, version) {
  // First-parent history excludes unreviewed intermediate commits from a
  // merged branch. Only a ref actually landed on main is eligible.
  if (!git('rev-list', '--first-parent', 'HEAD').split('\n').includes(sha)) {
    throw Error('Candidate SHA is not on main’s first-parent history');
  }
  if (git('rev-parse', sha + ':' + workflowPath) !== git('rev-parse', 'HEAD:' + workflowPath)) {
    throw Error('Candidate ran a different version of the release gates');
  }
  const manifest = JSON.parse(git('show', sha + ':package.json'));
  const lock = JSON.parse(git('show', sha + ':package-lock.json'));
  if (manifest.version !== version || lock.version !== version || lock.packages?.['']?.version !== version) {
    throw Error('Candidate package versions do not match the requested tag');
  }
}

async function main(command, payloadPath) {
  if (command === 'finalize') {
    const {GITHUB_ACTIONS, GITHUB_REF, GITHUB_EVENT_NAME, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha,
      GITHUB_WORKFLOW_REF, GITHUB_RUN_ID: runId, DRY_RUN, GH_TOKEN} = process.env;
    if (GITHUB_ACTIONS !== 'true' || GITHUB_REF !== 'refs/heads/main' ||
        !['push', 'workflow_dispatch'].includes(GITHUB_EVENT_NAME) ||
        GITHUB_WORKFLOW_REF !== `${repo}/${workflowPath}@refs/heads/main` || !numericId.test(runId || '') ||
        !commitSha.test(sha || '') || git('rev-parse', 'HEAD') !== sha || !['true', 'false'].includes(DRY_RUN)) {
      throw Error('Finalization requires the trusted main release workflow and its exact checkout');
    }
    const version = require('../package.json').version, lock = require('../package-lock.json'), tag = 'v' + version;
    if (!stableTag.test(tag) || lock.version !== version || lock.packages?.['']?.version !== version) {
      throw Error('Finalization requires matching stable package and lockfile versions');
    }
    const candidate = {repo, runId, sha, version, tag};
    const assets = verifyPayload(path.resolve(payloadPath), version, sha);
    const feeds = ['latest.yml', 'latest-mac.yml'].map(name => {
      const {version, files} = parseUpdateMetadata(fs.readFileSync(assets.get(name).file, 'utf8'));
      return {name, version, files};
    });
    const evidence = {candidate, feeds, assets: Array.from(assets.values(), ({name, size, sha256, sha512}) => ({name, size, sha256, sha512}))};
    fs.writeFileSync('release-verification.json', JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence));
    const notes = fs.readFileSync(`docs/release-notes/${tag}.md`, 'utf8');
    const result = await promoteRelease(githubReleaseApi(repo, GH_TOKEN), candidate, assets, notes, DRY_RUN === 'true');
    const message = result ? `Verified public release ${result.html_url}` :
      `Verified ${assets.size} assets and both update feeds for ${tag} at ${sha}. No remote writes.`;
    console.log(message);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
    return;
  }
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' ||
      process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      git('rev-parse', 'HEAD') !== process.env.GITHUB_SHA) {
    throw Error('Promotion requires a workflow dispatch on trusted main');
  }
  const repo = process.env.GITHUB_REPOSITORY;
  const client = githubReleaseApi(repo, process.env.GH_TOKEN);
  const candidate = await inspectCandidate(client.api, {
    repo, runId: process.env.CANDIDATE_RUN_ID, tag: process.env.RELEASE_TAG, verifySource,
  });
  if (command === 'inspect') {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `artifact_ids=${candidate.artifactIds}\nrun_id=${candidate.runId}\n`);
    return;
  }
  if (command !== 'promote' || candidate.artifactIds !== process.env.VERIFIED_ARTIFACT_IDS ||
      !['true', 'false'].includes(process.env.DRY_RUN)) {
    throw Error('Invalid promotion invocation or candidate artifacts changed during download');
  }
  const assets = verifyPayload(path.resolve(payloadPath), candidate.version, candidate.sha);
  const notesPath = `docs/release-notes/${candidate.tag}.md`;
  const notes = git('ls-tree', candidate.sha, '--', notesPath) ? git('show', candidate.sha + ':' + notesPath) : candidate.tag;
  const dryRun = process.env.DRY_RUN === 'true';
  const result = await promoteRelease(client, {...candidate, repo}, assets, notes, dryRun);
  const message = result ? `Verified public release ${result.html_url}` :
    `Dry run verified all ${assets.size} assets for ${candidate.tag} at ${candidate.sha}. No remote writes.`;
  console.log(message);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
}

module.exports = {inspectCandidate, promoteRelease, gateNames};
if (require.main === module) main(...process.argv.slice(2)).catch(error => {console.error(error.message); process.exitCode = 1;});
