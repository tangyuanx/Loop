// Shared release manifests, payload inspection and tag verification.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {parseUpdateMetadata} = require('./verify-update-artifacts.cjs');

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
    if (feed.version !== version || !feed.files.length) throw Error('Update feed version or files mismatch');
    const targets = [...feed.files];
    if (feed.path && !targets.some(t => t.url === feed.path)) targets.push({url: feed.path, sha512: feed.sha512});
    for (const target of targets) {
      const asset = assets.get(target.url);
      if (!asset || !names.includes(target.url)) throw Error('Update feed references missing or cross-platform artifact');
      const digest = /^[a-f0-9]{128}$/i.test(target.sha512 || '') ? Buffer.from(target.sha512, 'hex').toString('base64') : target.sha512;
      if (asset.sha512 !== digest || (target.size && Number(target.size) !== asset.size)) throw Error('Update feed artifact digest or size mismatch');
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
  await api('git/refs', 'POST', {ref: 'refs/tags/' + tag, sha});
  await assertReleaseTag(api, tag, sha);
}

function checkCandidate({event, ref, sha, expectedSha, version, lock}) {
  if (!stableTag.test('v' + version) || lock.version !== version || lock.packages?.['']?.version !== version) {
    throw Error('Expected matching stable package and lockfile versions');
  }
  if (!commitSha.test(sha) || !ref.startsWith('refs/heads/')) throw Error('Expected a branch and a fixed commit');
  if (event === 'push' && candidateBranch.test(ref.slice('refs/heads/'.length))) return;
  if (event === 'workflow_dispatch' && expectedSha === sha) return;
  throw Error('Use a release-validation branch or dispatch with the exact selected branch SHA');
}

async function run(command) {
  if (process.env.GITHUB_ACTIONS !== 'true') throw Error('Release commands are restricted to GitHub Actions');
  const sha = process.env.GITHUB_SHA, version = require('../package.json').version;
  if (!/^[a-f0-9]{40}$/.test(sha || '') || execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() !== sha) {
    throw Error('Checkout does not match the release commit');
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
  platforms, stableTag, commitSha, candidateBranch, checkCandidate,
  requiredNames, createManifest, validateManifests, verifyPackagedCandidate, verifyPayload,
  validateRemoteRelease, findRelease, readReleaseTag, ensureReleaseTag, assertReleaseTag, shouldMakeLatest,
};
if (require.main === module) run(process.argv[2]).catch(error => {console.error(error.message); process.exitCode = 1;});
