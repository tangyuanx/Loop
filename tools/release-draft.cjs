// Installers go straight from native runners to a draft. The final job only
// exchanges small manifests and checks GitHub's server-computed SHA-256 values.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const semver = require('semver');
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

function readManifests() {
  return ['macOS', 'Windows'].map(platform =>
    JSON.parse(fs.readFileSync(path.join('release-manifests', platform + '.json'), 'utf8')));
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

function validateRemoteRelease(release, assets, tag) {
  if (release.tag_name !== tag || release.draft !== true) throw Error('Refusing to modify a published or mismatched release');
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

function resolveReleaseTag(ref, refType, version) {
  const tag = 'v' + version;
  if (refType === 'tag' && ref === tag) return tag;
  if (refType === 'branch' && ref === 'release/' + tag) return tag;
  throw Error('Release ref does not match the package version');
}

function shouldMakeLatest(version, latestTag) {
  if (!semver.valid(version) || (latestTag && !semver.valid(latestTag))) throw Error('Invalid release version');
  return !semver.prerelease(version) && (!latestTag || semver.gte(version, latestTag));
}

async function assertReleaseTag(api, tag, sha) {
  let target=(await api('git/ref/tags/'+encodeURIComponent(tag))).object;
  for(let depth=0;target?.type==='tag'&&depth<8;depth++)target=(await api('git/tags/'+target.sha)).object;
  if(target?.type!=='commit'||target.sha!==sha)throw Error('Existing release tag does not match the verified candidate');
}

async function ensureReleaseTag(api, tag, sha) {
  let ref;
  try { ref = await api('git/ref/tags/' + encodeURIComponent(tag)); }
  catch (error) { if (error.status !== 404) throw error; }
  if (!ref) {
    await api('git/refs', 'POST', {ref: 'refs/tags/' + tag, sha});
    ref = await api('git/ref/tags/' + encodeURIComponent(tag));
  }
  let target = ref.object;
  for (let depth = 0; target?.type === 'tag' && depth < 8; depth++) {
    target = (await api('git/tags/' + target.sha)).object;
  }
  if (target?.type !== 'commit' || target.sha !== sha) throw Error('Release tag points to a different commit; refusing to replace it');
}

async function run(command) {
  if (process.env.GITHUB_ACTIONS !== 'true') throw Error('Release commands are restricted to GitHub Actions');
  const repo = process.env.GITHUB_REPOSITORY, sha = process.env.GITHUB_SHA, version = require('../package.json').version;
  if (!/^[a-f0-9]{40}$/.test(sha || '') || execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() !== sha) {
    throw Error('Checkout does not match the release commit');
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
    const assets = validateManifests(readManifests(), version, sha);
    console.log(`Validated ${assets.size} assets and both update feeds for ${sha}.`);
    return;
  }

  const tag = resolveReleaseTag(process.env.GITHUB_REF_NAME, process.env.GITHUB_REF_TYPE, version);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !process.env.GH_TOKEN) throw Error('Invalid release identity or missing workflow token');
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(`https://api.github.com/repos/${repo}/${route}`, {
      method, headers: {Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json', 'Cache-Control': 'no-cache'},
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) { const error = Error(`GitHub ${method} ${route}: HTTP ${response.status}`); error.status = response.status; throw error; }
    return response.json();
  };
  const getRelease = async () => {
    if (/^[1-9]\d*$/.test(process.env.RELEASE_ID || '')) return api('releases/' + process.env.RELEASE_ID);
    const release = await findRelease(api, tag);
    if (!release) throw Error('Release draft is missing');
    return release;
  };
  if (command === 'prepare') {
    let release = await findRelease(api, tag);
    if (release && !release.draft) throw Error('Release is already published; use a new version');
    // GITHUB_TOKEN-created tags do not trigger a second workflow run. The
    // current release-branch run continues through the same native gates.
    if (process.env.GITHUB_REF_TYPE === 'branch') await ensureReleaseTag(api, tag, sha);
    if (!release) {
      const notes = path.join('docs', 'release-notes', tag + '.md');
      release = await api('releases', 'POST', {tag_name: tag, target_commitish: sha, name: tag, draft: true, prerelease: version.includes('-'),
        ...(fs.existsSync(notes) ? {body: fs.readFileSync(notes, 'utf8')} : {generate_release_notes: true})});
    }
    if (release.tag_name !== tag || !release.draft) throw Error('Release is already published; use a new version');
    const marker='<!-- loop-release-status -->';
    if (String(release.body || '').includes(marker)) {
      await assertReleaseTag(api,tag,sha);
      release=await api('releases/' + release.id, 'PATCH', {
        tag_name:tag, draft:true, name:tag, body:String(release.body).split(marker)[0].trimEnd(),
      });
    }
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `release_id=${release.id}\n`);
    console.log(`Prepared draft ${tag}; it stays unpublished until all platform gates succeed.`);
  } else if (command === 'upload') {
    const platform = process.env.RELEASE_PLATFORM, directory = path.resolve('release');
    const manifest = createManifest(directory, platform, version, sha), release = await getRelease();
    if (!release.draft || release.tag_name !== tag) throw Error('Refusing to upload to a published release');
    execFileSync('gh', ['release', 'upload', tag, ...manifest.assets.map(a => path.join(directory, a.name)), '--repo', repo, '--clobber'], {stdio: 'inherit'});
    const uploaded = await getRelease();
    for (const asset of manifest.assets) {
      const remote = uploaded.assets.find(a => a.name === asset.name);
      if (!remote || remote.state !== 'uploaded' || remote.size !== asset.size || remote.digest !== 'sha256:' + asset.sha256) throw Error('Uploaded asset failed server digest verification: ' + asset.name);
    }
    writeManifest(manifest);
    console.log(`Verified ${manifest.assets.length} ${platform} assets in draft ${tag}.`);
  } else if (command === 'publish') {
    const assets = validateManifests(readManifests(), version, sha), release = await getRelease();
    validateRemoteRelease(release, assets, tag);
    let latest;
    try { latest=await api('releases/latest'); }
    catch (error) { if(error.status!==404)throw error; }
    await assertReleaseTag(api,tag,sha);
    const published = await api('releases/' + release.id, 'PATCH', {tag_name:tag, draft: false, make_latest: shouldMakeLatest(version,latest?.tag_name) ? 'true' : 'false'});
    if (published.draft) throw Error('Release is still a draft');
    console.log(`Published ${tag}: ${assets.size} verified assets; ${published.html_url}`);
  } else throw Error('Expected prepare, upload, publish, manifest, verify or verify-candidate');
}

module.exports = {requiredNames, createManifest, validateManifests, verifyPackagedCandidate, validateRemoteRelease, findRelease, resolveReleaseTag, ensureReleaseTag, assertReleaseTag, shouldMakeLatest};
if (require.main === module) run(process.argv[2]).catch(error => {console.error(error.message); process.exitCode = 1;});
