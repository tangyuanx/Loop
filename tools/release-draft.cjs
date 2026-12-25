// Shared release manifests, payload inspection and tag verification.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {parseUpdateMetadata} = require('./verify-update-artifacts.cjs');
const {githubReleaseApi} = require('./github-release-api.cjs');

function requiredNames(platform, version) {
  if (platform === 'macOS') return ['latest-mac.yml', ...['x64', 'arm64'].flatMap(arch => ['dmg', 'zip'].flatMap(ext => {
    const name = `Loop-${version}-${arch}.${ext}`; return [name, name + '.blockmap'];
  }))];
  if (platform === 'Windows') return ['latest.yml', `Loop-${version}-x64-setup.exe`, `Loop-${version}-x64-setup.exe.blockmap`];
  throw Error('Unknown release platform: ' + platform);
}

function hashBytes(bytes, algorithm, encoding = 'hex') { return crypto.createHash(algorithm).update(bytes).digest(encoding); }
function describeFile(directory, name) {
  const file = path.join(directory, name), sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  const fd = fs.openSync(file, 'r'), buffer = Buffer.allocUnsafe(1024 * 1024);
  try { let count; while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) { sha256.update(buffer.subarray(0, count)); sha512.update(buffer.subarray(0, count)); } }
  finally { fs.closeSync(fd); }
  return {name, size: fs.statSync(file).size, sha256: sha256.digest('hex'), sha512: sha512.digest('base64')};
}

function createManifest(directory, platform, version, sha) {
  const assets = requiredNames(platform, version).map(name => describeFile(directory, name));
  const metadata = Object.fromEntries(assets.filter(a => a.name.endsWith('.yml')).map(a => [a.name, fs.readFileSync(path.join(directory, a.name), 'utf8')]));
  const manifest = {schema: 1, platform, tag: 'v' + version, version, sha, assets, metadata};
  validateManifests([manifest], version, sha, [platform]);
  return manifest;
}

function writeManifest(manifest) {
  fs.mkdirSync('release-manifests', {recursive: true});
  fs.writeFileSync(path.join('release-manifests', manifest.platform + '.json'), JSON.stringify(manifest, null, 2));
}

const platforms = ['macOS', 'Windows'];
const stableTag = /^v(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})$/;
const commitSha = /^[a-f0-9]{40}$/;
const candidateBranch = /^codex\/release-validation\/.+$/;
const numericId = /^[1-9]\d{0,14}$/;

function verifyPayload(root, version, sha) {
  const directories = platforms.map(platform => path.join(root, 'release-payload-' + platform));
  const manifests = directories.map((directory, index) =>
    JSON.parse(fs.readFileSync(path.join(directory, 'release-manifests', platforms[index] + '.json'), 'utf8')));
  const assets = validateManifests(manifests, version, sha);
  for (const [index, manifest] of manifests.entries()) {
    const directory = path.join(directories[index], 'release');
    const entries = fs.readdirSync(directory, {withFileTypes: true});
    if (entries.length !== manifest.assets.length || entries.some(entry => !entry.isFile())) {
      throw Error('Unexpected files in ' + manifest.platform + ' payload');
    }
    for (const {name} of manifest.assets) {
      const file = path.join(directory, name);
      if (!entries.some(entry => entry.name === name)) throw Error('Missing payload asset: ' + name);
      const actual = describeFile(directory, name), expected = assets.get(name);
      if (actual.size !== expected.size || actual.sha256 !== expected.sha256 || actual.sha512 !== expected.sha512) {
        throw Error('Payload digest or size mismatch: ' + name);
      }
      expected.file = file;
    }
  }
  return assets;
}

function verifyPackagedCandidate(file, manifest, platform, version, sha) {
  const assets = validateManifests([manifest], version, sha, [platform]);
  const name = path.basename(file);
  const expected = assets.get(name);
  if (!expected || !name.endsWith(platform === 'macOS' ? '.zip' : '-setup.exe')) {
    throw Error('Unexpected packaged candidate: ' + name);
  }
  const actual = describeFile(path.dirname(file), name);
  if (actual.size !== expected.size || actual.sha256 !== expected.sha256 || actual.sha512 !== expected.sha512) {
    throw Error('Packaged candidate digest or size mismatch: ' + name);
  }
}

function validateManifests(manifests, version, sha, platforms = ['macOS', 'Windows']) {
  const expected = platforms.flatMap(platform => requiredNames(platform, version)), assets = new Map();
  if (manifests.length !== platforms.length || new Set(manifests.map(m => m.platform)).size !== platforms.length) throw Error('Missing or duplicate platform manifests');
  for (const manifest of manifests) {
    if (manifest.schema !== 1 || !platforms.includes(manifest.platform) || manifest.version !== version || manifest.tag !== 'v' + version || manifest.sha !== sha) throw Error('Release manifest version, commit or platform mismatch');
    const names = requiredNames(manifest.platform, version);
    if (manifest.assets.length !== names.length) throw Error('Incomplete platform asset set');
    for (const asset of manifest.assets) {
      if (!names.includes(asset.name) || assets.has(asset.name)) throw Error('Unexpected or duplicate release asset');
      if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || !/^[a-f0-9]{64}$/.test(asset.sha256) || !/^[A-Za-z0-9+/]{86}==$/.test(asset.sha512)) throw Error('Invalid release asset digest or size');
      assets.set(asset.name, asset);
    }
    const feedName = manifest.platform === 'macOS' ? 'latest-mac.yml' : 'latest.yml';
    if (Object.keys(manifest.metadata).length !== 1 || typeof manifest.metadata[feedName] !== 'string' || Buffer.byteLength(manifest.metadata[feedName]) > 32768) throw Error('Missing or invalid update feed');
    const bytes = Buffer.from(manifest.metadata[feedName]), feedAsset = assets.get(feedName);
    if (bytes.length !== feedAsset.size || hashBytes(bytes, 'sha256') !== feedAsset.sha256 || hashBytes(bytes, 'sha512', 'base64') !== feedAsset.sha512) throw Error('Update feed content digest mismatch');
    const feed = parseUpdateMetadata(bytes.toString());
    const destinations = names.filter(name => /\.(?:dmg|zip|exe)$/.test(name));
    const urls = new Set(feed.files.map(target => target.url));
    if (feed.version !== version || feed.files.length !== destinations.length ||
        destinations.some(name => !urls.has(name)) || !urls.has(feed.path)) {
      throw Error('Update feed version or files mismatch');
    }
    const digest = value => /^[a-f0-9]{128}$/i.test(value || '') ? Buffer.from(value, 'hex').toString('base64') : value;
    if (assets.get(feed.path).sha512 !== digest(feed.sha512)) throw Error('Update feed primary artifact digest mismatch');
    for (const target of feed.files) {
      const asset = assets.get(target.url);
      if (asset.sha512 !== digest(target.sha512) || !/^[1-9]\d*$/.test(target.size || '') ||
          Number(target.size) !== asset.size) throw Error('Update feed artifact digest or size mismatch');
    }
  }
  if (assets.size !== expected.length || expected.some(name => !assets.has(name))) throw Error('Incomplete cross-platform release');
  return assets;
}

function validateRemoteRelease(release, assets, tag, draft = true) {
  if (release.tag_name !== tag || release.draft !== draft || release.prerelease === true) {
    throw Error('Refusing a published or mismatched release');
  }
  if (release.assets.length !== assets.size) throw Error('Remote release asset set is incomplete or contains unexpected files');
  const seen = new Set();
  for (const remote of release.assets) {
    const local = assets.get(remote.name);
    if (!local || seen.has(remote.name) || remote.state !== 'uploaded' || remote.size !== local.size || remote.digest !== 'sha256:' + local.sha256) throw Error('Remote asset digest, size or state mismatch: ' + remote.name);
    seen.add(remote.name);
  }
}

async function findRelease(api, tag) {
  try { return await api('releases/tags/' + encodeURIComponent(tag)); }
  catch (error) { if (error.status !== 404) throw error; }
  // The tag endpoint only finds published releases. Authenticated release
  // listings include drafts; subsequent jobs use the numeric ID directly.
  for (let page = 1; page <= 10; page++) {
    const releases = await api(`releases?per_page=100&page=${page}`);
    const release = releases.find(r => r.tag_name === tag);
    if (release) return release;
    if (releases.length < 100) return null;
  }
  throw Error('Draft lookup pagination limit reached; refusing to create a duplicate');
}

function shouldMakeLatest(version, latestTag) {
  const semver = require('semver');
  if (!semver.valid(version) || (latestTag && !semver.valid(latestTag))) throw Error('Invalid release version');
  return !semver.prerelease(version) && (!latestTag || semver.gte(version, latestTag));
}

async function readReleaseTag(api, tag) {
  let target;
  try { target = (await api('git/ref/tags/' + encodeURIComponent(tag))).object; }
  catch (error) { if (error.status === 404) return null; throw error; }
  for (let depth = 0; target?.type === 'tag' && depth < 8; depth++) {
    target = (await api('git/tags/' + target.sha)).object;
  }
  if (target?.type !== 'commit' || !commitSha.test(target.sha)) throw Error('Invalid release tag target');
  return target.sha;
}

async function assertReleaseTag(api, tag, sha) {
  if (await readReleaseTag(api, tag) !== sha) throw Error('Existing release tag does not match the verified candidate');
}

async function ensureReleaseTag(api, tag, sha) {
  const existing = await readReleaseTag(api, tag);
  if (existing === sha) return;
  if (existing) throw Error('Release tag points to a different commit; refusing to replace it');
  try {
    await api('git/refs', 'POST', {ref: 'refs/tags/' + tag, sha});
  } catch (error) {
    if (await readReleaseTag(api, tag) !== sha) throw error;
  }
  await assertReleaseTag(api, tag, sha);
}

function assertCandidateIdentity({ref, sha, version, lock}) {
  if (!stableTag.test('v' + version) || lock.version !== version || lock.packages?.['']?.version !== version) {
    throw Error('Expected matching stable package and lockfile versions');
  }
  if (!commitSha.test(sha) || !ref.startsWith('refs/heads/')) throw Error('Expected a branch and a fixed commit');
}

function checkCandidate({event, ref, sha, expectedSha, version, lock}) {
  assertCandidateIdentity({ref, sha, version, lock});
  if (event === 'push' && candidateBranch.test(ref.slice('refs/heads/'.length))) return;
  if (event === 'workflow_dispatch' && expectedSha === sha) return;
  throw Error('Use a release-validation branch or dispatch with the exact selected branch SHA');
}

function isVersionedRelease(previous, version, hasNotes, hadNotes) {
  if (!stableTag.test('v' + previous) || !stableTag.test('v' + version) || !hasNotes || hadNotes) return false;
  const before = previous.split('.').map(Number);
  const after = version.split('.').map(Number);
  const changed = after.findIndex((value, index) => value !== before[index]);
  return changed >= 0 && after[changed] > before[changed];
}

function selectRelease({event, ref, sha, expectedSha, version, lock, previousVersion, hasNotes, hadNotes}) {
  if (ref !== 'refs/heads/main') throw Error('Desktop releases require trusted main');
  if (event === 'push') {
    if (!isVersionedRelease(previousVersion, version, hasNotes, hadNotes)) return false;
    assertCandidateIdentity({ref, sha, version, lock});
  } else {
    checkCandidate({event, ref, sha, expectedSha, version, lock});
  }
  if (!hasNotes) throw Error('Missing release notes for v' + version);
  return true;
}

function git(...args) {
  return execFileSync('git', args, {encoding: 'utf8'}).trim();
}

function routeRelease(env, version, lock) {
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const notes = 'docs/release-notes/v' + version + '.md';
  const before = event.before;
  const compare = env.GITHUB_EVENT_NAME === 'push' && commitSha.test(before || '') && !/^0+$/.test(before);
  if (compare) git('merge-base', '--is-ancestor', before, env.GITHUB_SHA);
  return selectRelease({
    event: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, sha: env.GITHUB_SHA, expectedSha: env.EXPECTED_SHA,
    version, lock, previousVersion: compare ? JSON.parse(git('show', before + ':package.json')).version : null,
    hasNotes: Boolean(git('ls-tree', env.GITHUB_SHA, '--', notes)),
    hadNotes: compare && Boolean(git('ls-tree', before, '--', notes)),
  });
}

function verifyExchange({MAC_PAYLOAD, WINDOWS_PAYLOAD, MAC_SENDER, WINDOWS_SENDER, MAC_RECEIVER, WINDOWS_RECEIVER}) {
  const artifacts = [MAC_PAYLOAD, WINDOWS_PAYLOAD, MAC_SENDER, WINDOWS_SENDER];
  if (artifacts.some(id => !numericId.test(id || '')) || new Set(artifacts).size !== artifacts.length ||
      MAC_RECEIVER !== WINDOWS_SENDER || WINDOWS_RECEIVER !== MAC_SENDER) {
    throw Error('Both platforms must import the exact peer artifact for the selected payloads. Re-run all jobs.');
  }
}

async function waitForPeer(api, {name, runId, sha}, {attempts = 172, interval = 15000} = {}) {
  for (let i = 0; i < attempts; i++) {
    const {total_count: count, artifacts} = await api(`actions/runs/${runId}/artifacts?name=${encodeURIComponent(name)}`);
    if (count === 1 && artifacts.length === 1) {
      const [artifact] = artifacts;
      if (artifact.name !== name || artifact.expired !== false || artifact.size_in_bytes <= 0 ||
          !numericId.test(String(artifact.id)) || String(artifact.workflow_run?.id) !== runId ||
          artifact.workflow_run?.head_sha !== sha) throw Error('Peer artifact does not belong to the expected candidate');
      return String(artifact.id);
    }
    if (count !== 0 || artifacts.length) throw Error('Ambiguous peer artifact: ' + name);
    if (i + 1 < attempts) await delay(interval);
  }
  throw Error('Peer artifact did not arrive: ' + name + '. Re-run all jobs if a platform gate failed.');
}

async function run(command) {
  if (process.env.GITHUB_ACTIONS !== 'true') throw Error('Release commands are restricted to GitHub Actions');
  const sha = process.env.GITHUB_SHA, version = require('../package.json').version;
  if (!/^[a-f0-9]{40}$/.test(sha || '') || execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() !== sha) {
    throw Error('Checkout does not match the release commit');
  }
  if (command === 'route') {
    const release = routeRelease(process.env, version, require('../package-lock.json'));
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `release=${release}\n`);
    console.log(release ? `Checking candidate v${version} at ${sha}.` : 'No new version and release notes on this push.');
    return;
  }
  if (command === 'verify-exchange') {
    verifyExchange(process.env);
    console.log('Both platform jobs imported the exact peer sample artifacts.');
    return;
  }
  if (command === 'wait-peer') {
    const {GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, RELEASE_PLATFORM: platform} = process.env;
    if (!numericId.test(runId) || !numericId.test(attempt) || !platforms.includes(platform)) throw Error('Invalid platform or run identity');
    const name = 'task-share-sender-' + platforms.find(peer => peer !== platform) + '-' + attempt;
    const {api} = githubReleaseApi(process.env.GITHUB_REPOSITORY, process.env.GH_TOKEN);
    const artifactId = await waitForPeer(api, {name, runId, sha});
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `artifact_id=${artifactId}\n`);
    return;
  }
  if (command === 'check-candidate') {
    checkCandidate({
      event: process.env.GITHUB_EVENT_NAME, ref: process.env.GITHUB_REF, sha,
      expectedSha: process.env.EXPECTED_SHA, version, lock: require('../package-lock.json'),
    });
    console.log(`Checking candidate v${version} at ${sha}.`);
    return;
  }
  if (command === 'manifest') {
    writeManifest(createManifest(path.resolve('release'), process.env.RELEASE_PLATFORM, version, sha));
    return;
  }
  if (command === 'verify-candidate') {
    const [file, manifestFile, platform] = process.argv.slice(3);
    verifyPackagedCandidate(file, JSON.parse(fs.readFileSync(manifestFile, 'utf8')), platform, version, sha);
    console.log(`Verified ${path.basename(file)} against the publication manifest.`);
    return;
  }
  if (command === 'verify') {
    const assets = verifyPayload(process.argv[3], version, sha);
    console.log(`Validated the complete ${assets.size}-asset payload and both update feeds for ${sha}.`);
    return;
  }
  throw Error('Expected check-candidate, manifest, verify or verify-candidate');
}

module.exports = {
  platforms, stableTag, commitSha, candidateBranch, checkCandidate, selectRelease, verifyExchange, waitForPeer,
  requiredNames, createManifest, validateManifests, verifyPackagedCandidate, verifyPayload,
  validateRemoteRelease, findRelease, readReleaseTag, ensureReleaseTag, assertReleaseTag, shouldMakeLatest,
};
if (require.main === module) run(process.argv[2]).catch(error => {console.error(error.message); process.exitCode = 1;});
