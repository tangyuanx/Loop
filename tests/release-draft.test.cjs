const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {requiredNames, createManifest, validateManifests, verifyPackagedCandidate, validateRemoteRelease, findRelease, checkCandidate, verifyPayload, ensureReleaseTag, shouldMakeLatest, selectRelease, verifyExchange} = require('../tools/release-draft.cjs');
const {auditDraft, deleteSelectedDraft, statusMarker} = require('../tools/audit-release-drafts.cjs');
const {inspectCandidate, promoteRelease, gateNames, verifyEvidence} = require('../tools/promote-release.cjs');
const {verifiedPublication, publishVerified} = require('../tools/resume-release-publication.cjs');
const version = '0.1.239', sha = 'a'.repeat(40), tag = 'v' + version;

function publicationFixture(t) {
  const original = fixture(t), repo = 'owner/repo', writes = [];
  const release = {...original.remote, id:9, author:{login:'github-actions[bot]'},target_commitish:sha,prerelease:false,body:'Original release notes\n'+statusMarker+'\nFailed publication'};
  const run = {id:13,name:'Release Desktop Apps',path:'.github/workflows/release.yml',event:'push',head_repository:{full_name:repo},head_sha:sha,head_branch:tag,status:'completed',conclusion:'failure',updated_at:'2026-11-08T00:00:00Z'};
  const jobs = ['Check source and prepare unpublished release','Release macOS','Release Windows','Publish complete verified release'].map(name=>({name,status:'completed',conclusion:name.startsWith('Publish')?'failure':'success'}));
  const artifacts = ['macOS','Windows'].map(platform=>({name:'release-manifest-'+platform,expired:false,size_in_bytes:1000}));
  const state = {release,run,jobs,artifacts,latest:'v0.1.238'};
  const api = async (route,method='GET',body)=>{
    if(method!=='GET'){writes.push({route,method,body});return {...release,...body,html_url:'https://github.com/owner/repo/releases/tag/'+tag};}
    if(route==='git/ref/tags/'+tag)return {object:{type:'commit',sha}};
    if(route.startsWith('actions/runs?'))return {workflow_runs:[run]};
    if(route.includes('/jobs?'))return {jobs};
    if(route.includes('/artifacts?'))return {artifacts};
    if(route.startsWith('releases?'))return [release];
    if(route==='releases/tags/'+tag){if(release.tag_name===tag)return release;throw Object.assign(Error('not published'),{status:404});}
    if(route==='releases/9')return release;
    if(route==='releases/latest')return {tag_name:state.latest};
    throw Error('Unexpected API route: '+route);
  };
  return {...original,repo,state,api,writes};
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-release-manifest-'));
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  const manifests = ['macOS', 'Windows'].map(platform => {
    const names = requiredNames(platform, version), directoryForPlatform = path.join(directory, platform);
    fs.mkdirSync(directoryForPlatform);
    for (const name of names) if (!name.endsWith('.yml')) fs.writeFileSync(path.join(directoryForPlatform, name), 'fixture:' + name);
    const binaries = names.filter(n => /\.(zip|dmg|exe)$/.test(n));
    const records = binaries.map(name => {
      const body = fs.readFileSync(path.join(directoryForPlatform, name));
      return {name, size:body.length, digest:crypto.createHash('sha512').update(body).digest('base64')};
    });
    const feed = ['version: ' + version, 'files:', ...records.flatMap(r => [`  - url: ${r.name}`, `    sha512: ${r.digest}`, `    size: ${r.size}`]), `path: ${records[0].name}`, `sha512: ${records[0].digest}`, ''].join('\n');
    fs.writeFileSync(path.join(directoryForPlatform, names.find(n => n.endsWith('.yml'))), feed);
    return createManifest(directoryForPlatform, platform, version, sha);
  });
  const assets = validateManifests(manifests, version, sha);
  const remote = {tag_name:tag, draft:true, assets:[...assets.values()].map(a => ({name:a.name, size:a.size, digest:'sha256:' + a.sha256, state:'uploaded'}))};
  return {directory, manifests, assets, remote};
}

test('both platforms provide all 12 real-byte-verified draft assets', t => {
  const {assets, remote} = fixture(t); assert.equal(assets.size, 12); validateRemoteRelease(remote, assets, tag);
});
test('packaged checks use the installer and archive verified for publication', t => {
  const {directory, manifests} = fixture(t);
  for (const [platform, name] of [['macOS', `Loop-${version}-arm64.zip`], ['Windows', `Loop-${version}-x64-setup.exe`]]) {
    const file = path.join(directory, platform, name);
    const manifest = manifests.find(item => item.platform === platform);
    verifyPackagedCandidate(file, manifest, platform, version, sha);
    assert.throws(() => verifyPackagedCandidate(file, manifest, platform, version, 'b'.repeat(40)), /commit/);
    const original = fs.readFileSync(file);
    original[0] ^= 1;
    fs.writeFileSync(file, original);
    assert.throws(() => verifyPackagedCandidate(file, manifest, platform, version, sha), /digest/);
  }
});
test('publication recovery reuses the original verified candidate and cleans its failure label',async t=>{
  const f=publicationFixture(t),candidate=await verifiedPublication(f.api,f.repo,tag);
  assert.deepEqual(candidate,{tag,sha,version,runId:13,releaseId:9});
  const result=await publishVerified(f.api,candidate,f.manifests,sha,version);
  assert.equal(result.draft,false);assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].body.name,tag);assert.equal(f.writes[0].body.body,'Original release notes');assert.equal(f.writes[0].body.make_latest,'true');
});
test('publication recovery refuses failed native gates and active retries',async t=>{
  const f=publicationFixture(t);f.state.jobs.find(j=>j.name==='Release Windows').conclusion='failure';
  await assert.rejects(verifiedPublication(f.api,f.repo,tag),/Required gate/);assert.deepEqual(f.writes,[]);
  f.state.jobs.find(j=>j.name==='Release Windows').conclusion='success';f.state.run.status='in_progress';
  await assert.rejects(verifiedPublication(f.api,f.repo,tag),/still active/);
});
test('publication recovery requires every parallel gate and rejects missing or duplicated checks', async t => {
  const f = publicationFixture(t);
  f.state.jobs[0].name = 'Check source and prepare draft (parallel gates)';
  const parallelSteps = [
    'Windows installer upgrade',
    'Native desktop checks (macOS)', 'Native desktop checks (Windows)',
    'Packaged knowledge (macOS, editing)', 'Packaged knowledge (macOS, documents)',
    'Packaged knowledge (Windows, editing)', 'Packaged knowledge (Windows, documents)',
    'Verify task package on macOS', 'Verify task package on Windows',
  ];
  for (const name of parallelSteps) f.state.jobs.push({name, status: 'completed', conclusion: 'success'});
  assert.equal((await verifiedPublication(f.api, f.repo, tag)).runId, f.state.run.id);
  for (const name of parallelSteps) {
    const index = f.state.jobs.findIndex(job => job.name === name);
    const [job] = f.state.jobs.splice(index, 1);
    await assert.rejects(verifiedPublication(f.api, f.repo, tag), {message: `Required gate did not succeed: ${name}`});
    f.state.jobs.push(job);
  }
  const upgrade = f.state.jobs.find(job => job.name === 'Windows installer upgrade');
  f.state.jobs.push(upgrade);
  await assert.rejects(verifiedPublication(f.api, f.repo, tag), /Required gate.*Windows installer upgrade/);
  assert.deepEqual(f.writes, []);
});
test('publication recovery rejects foreign workflows, repositories and refs',async t=>{
  const f=publicationFixture(t);
  for(const [key,value] of [['path','other.yml'],['head_branch','main'],['event','pull_request']]){
    const saved=f.state.run[key];f.state.run[key]=value;await assert.rejects(verifiedPublication(f.api,f.repo,tag),/No failed/);f.state.run[key]=saved;
  }
  f.state.run.head_repository.full_name='foreign/repo';await assert.rejects(verifiedPublication(f.api,f.repo,tag),/No failed/);
  await assert.rejects(verifiedPublication(f.api,f.repo,'v1.2.3\nunsafe'),/stable release tag/);assert.deepEqual(f.writes,[]);
});
test('publication recovery requires original unexpired manifests and an unpublished bot draft',async t=>{
  const f=publicationFixture(t);f.state.artifacts[0].expired=true;await assert.rejects(verifiedPublication(f.api,f.repo,tag),/original verification manifest/);
  f.state.artifacts[0].expired=false;f.state.release.draft=false;await assert.rejects(verifiedPublication(f.api,f.repo,tag),/original unpublished/);
  f.state.release.draft=true;f.state.release.target_commitish='b'.repeat(40);await assert.rejects(verifiedPublication(f.api,f.repo,tag),/original unpublished/);assert.deepEqual(f.writes,[]);
});
test('publication recovery rejects substituted checkouts, manifests and server bytes',async t=>{
  const f=publicationFixture(t),candidate=await verifiedPublication(f.api,f.repo,tag);
  await assert.rejects(publishVerified(f.api,candidate,f.manifests,'b'.repeat(40),version),/checkout/);
  const changed=structuredClone(f.manifests);changed[0].sha='b'.repeat(40);await assert.rejects(publishVerified(f.api,candidate,changed,sha,version),/mismatch/);
  f.state.release.assets[0].digest='sha256:'+'0'.repeat(64);await assert.rejects(publishVerified(f.api,candidate,f.manifests,sha,version),/digest/);assert.deepEqual(f.writes,[]);
});
test('publication recovery keeps a newer Latest release',async t=>{
  const f=publicationFixture(t),candidate=await verifiedPublication(f.api,f.repo,tag);f.state.latest='v1.0.0';
  await publishVerified(f.api,candidate,f.manifests,sha,version);assert.equal(f.writes[0].body.make_latest,'false');
});
test('publication recovery refuses a tag moved after manifest validation',async t=>{
  const f=publicationFixture(t),candidate=await verifiedPublication(f.api,f.repo,tag);
  const moved=async(route,...args)=>route==='git/ref/tags/'+tag?{object:{type:'commit',sha:'b'.repeat(40)}}:f.api(route,...args);
  await assert.rejects(publishVerified(moved,candidate,f.manifests,sha,version),/Existing release tag/);assert.deepEqual(f.writes,[]);
});
test('publication recovery restores only a uniquely verified orphaned draft tag',async t=>{
  const f=publicationFixture(t);f.state.release.tag_name='untagged-a84c1a1a648a205f022a';f.state.release.name=tag+'（发布失败，未公开）';
  const candidate=await verifiedPublication(f.api,f.repo,tag);assert.equal(candidate.orphanedTag,true);
  const result=await publishVerified(f.api,candidate,f.manifests,sha,version);
  assert.equal(result.tag_name,tag);assert.equal('target_commitish' in f.writes[0].body,false);assert.equal(f.writes.length,1);
});
test('publication recovery refuses orphaned drafts with mismatched files or identity',async t=>{
  const f=publicationFixture(t);f.state.release.tag_name='untagged-a84c1a1a648a205f022a';f.state.release.name=tag+'（发布失败，未公开）';
  const originalName=f.state.release.assets[0].name;
  f.state.release.assets[0].name='unexpected.yml';await assert.rejects(verifiedPublication(f.api,f.repo,tag),/unique original/);
  f.state.release.assets[0].name=originalName;f.state.release.author.login='maintainer';await assert.rejects(verifiedPublication(f.api,f.repo,tag),/unique original/);
  assert.deepEqual(f.writes,[]);
});
test('a missing or duplicated platform cannot publish', t => {
  const {manifests} = fixture(t);
  assert.throws(() => validateManifests([manifests[0]], version, sha), /platform/);
  assert.throws(() => validateManifests([manifests[0], manifests[0]], version, sha), /platform/);
});
test('a stale commit or version cannot supply the current release', t => {
  const {manifests} = fixture(t);
  for (const field of ['sha','version','tag']) {
    const changed = structuredClone(manifests); changed[0][field] = 'stale';
    assert.throws(() => validateManifests(changed, version, sha), /mismatch/);
  }
});
test('feed contents must match the bytes hashed by the native runner', t => {
  const {manifests} = fixture(t); manifests[0].metadata['latest-mac.yml'] += '# changed';
  assert.throws(() => validateManifests(manifests, version, sha), /content digest/);
});
test('feed SHA-512 and artifact SHA-512 must agree', t => {
  const {manifests} = fixture(t); manifests[0].assets.find(a => a.name.endsWith('.zip')).sha512 = Buffer.alloc(64).toString('base64');
  assert.throws(() => validateManifests(manifests, version, sha), /artifact digest/);
});
test('missing or substituted platform files cannot publish', t => {
  const {manifests} = fixture(t), missing = structuredClone(manifests); missing[0].assets.pop();
  assert.throws(() => validateManifests(missing, version, sha), /Incomplete/);
  const changed = structuredClone(manifests); changed[0].assets[1].name = '../unexpected.zip';
  assert.throws(() => validateManifests(changed, version, sha), /Unexpected/);
});
test('server digest, file size and completed upload are required for every asset', t => {
  const {assets, remote} = fixture(t);
  for (const [field,value] of [['digest',null], ['digest','sha256:' + '0'.repeat(64)], ['size',0], ['state','starter']]) {
    const changed = structuredClone(remote); changed.assets[0][field] = value;
    assert.throws(() => validateRemoteRelease(changed, assets, tag), /Remote asset/);
  }
  const missing = structuredClone(remote); missing.assets.pop(); assert.throws(() => validateRemoteRelease(missing, assets, tag), /incomplete/);
  const duplicate = structuredClone(remote); duplicate.assets[1] = duplicate.assets[0]; assert.throws(() => validateRemoteRelease(duplicate, assets, tag), /Remote asset/);
});
test('published releases and other tags are immutable to this flow', t => {
  const {assets, remote} = fixture(t);
  assert.throws(() => validateRemoteRelease({...remote,draft:false}, assets, tag), /published/);
  assert.throws(() => validateRemoteRelease({...remote,tag_name:'v0.1.238'}, assets, tag), /mismatched/);
});
test('release mutations are refused outside the Actions environment', () => {
  const env = {...process.env}; delete env.GITHUB_ACTIONS; delete env.GH_TOKEN;
  const result = spawnSync(process.execPath, [path.join(__dirname, '../tools/release-draft.cjs'), 'publish'], {env,encoding:'utf8'});
  assert.equal(result.status, 1); assert.match(result.stderr, /restricted to GitHub Actions/);
});
test('draft lookup falls back from the published tag endpoint to authenticated listings', async () => {
  const draft = {id:123,tag_name:tag,draft:true}, calls = [];
  const found = await findRelease(async route => {
    calls.push(route); if (route.startsWith('releases/tags/')) throw Object.assign(Error('not published'), {status:404});
    return [draft];
  }, tag);
  assert.equal(found, draft); assert.equal(calls.length, 2);
});
test('draft lookup distinguishes an absent release from access failures', async () => {
  assert.equal(await findRelease(async route => {if (route.startsWith('releases/tags/')) throw Object.assign(Error('missing'), {status:404}); return [];}, tag), null);
  await assert.rejects(findRelease(async () => {throw Object.assign(Error('denied'), {status:403});}, tag), /denied/);
});

test('candidate pins the requested SHA and stable versions and excludes tag pushes', () => {
  const lock = {version, packages: {'': {version}}};
  const candidate = {event:'push', ref:'refs/heads/codex/release-validation/test', sha, version, lock};
  assert.doesNotThrow(() => checkCandidate(candidate));
  assert.doesNotThrow(() => checkCandidate({...candidate, event:'workflow_dispatch', ref:'refs/heads/main', expectedSha:sha}));
  for (const change of [
    {ref:'refs/tags/' + tag}, {ref:'refs/heads/release/' + tag},
    {event:'workflow_dispatch', expectedSha:'b'.repeat(40)}, {version:'0.1.0239'}, {lock:{version}},
  ]) assert.throws(() => checkCandidate({...candidate, ...change}), /Expected|exact/);
});

test('release branches create and verify an absent tag exactly once', async () => {
  const calls = []; let created = false;
  await ensureReleaseTag(async (route, method, body) => {
    calls.push({route, method, body});
    if (method === 'POST') { created = true; return {}; }
    if (!created) throw Object.assign(Error('missing'), {status:404});
    return {object:{type:'commit',sha}};
  }, tag, sha);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], {route:'git/refs', method:'POST', body:{ref:'refs/tags/' + tag,sha}});
});

test('release branches reuse matching tags but never move another commit or ignore access errors', async () => {
  const calls = [];
  await ensureReleaseTag(async (route, method) => { calls.push(method); return {object:{type:'commit',sha}}; }, tag, sha);
  assert.equal(calls.length, 1);
  await assert.rejects(ensureReleaseTag(async () => ({object:{type:'commit',sha:'b'.repeat(40)}}), tag, sha), /refusing to replace/);
  await assert.rejects(ensureReleaseTag(async () => {throw Object.assign(Error('denied'), {status:403});}, tag, sha), /denied/);
  await ensureReleaseTag(async route => ({object:{type:route.startsWith('git/tags/')?'commit':'tag',sha}}), tag, sha);
});

test('retrying an older release cannot take Latest from a newer published version', () => {
  assert.equal(shouldMakeLatest('0.2.8','v0.2.11'),false);
  assert.equal(shouldMakeLatest('0.2.12','v0.2.11'),true);
  assert.equal(shouldMakeLatest('0.2.11','v0.2.11'),true);
  assert.equal(shouldMakeLatest('0.2.12-beta.1','v0.2.11'),false);
  assert.equal(shouldMakeLatest('0.2.12',null),true);
  assert.throws(()=>shouldMakeLatest('0.2.12','unknown'),/Invalid/);
});

function promoteFixture(t) {
  const f = fixture(t);
  const candidate = {repo:'owner/repo', tag, version, sha, runId:'13'};
  for (const manifest of f.manifests) {
    const directory = path.join(f.directory, 'release-payload-' + manifest.platform);
    fs.mkdirSync(path.join(directory, 'release-manifests'), {recursive:true});
    fs.renameSync(path.join(f.directory, manifest.platform), path.join(directory, 'release'));
    fs.writeFileSync(path.join(directory, 'release-manifests', manifest.platform + '.json'), JSON.stringify(manifest));
  }
  const assets = verifyPayload(f.directory, version, sha);
  const writes = [];
  const state = {tagSha:null, release:null, failUpload:false, loseDraftResponse:false, loseTagResponse:false,
    loseUploadResponse:false, losePublishResponse:false, newer:false};
  const missing = () => { throw Object.assign(Error('missing'), {status:404}); };
  const api = async (route, method='GET', body) => {
    if (method !== 'GET') writes.push({route, method, body});
    if (route === 'git/ref/tags/' + tag) return state.tagSha ? {object:{type:'commit', sha:state.tagSha}} : missing();
    if (route === 'git/refs' && method === 'POST') {
      assert.equal(state.release.assets.length, 12);
      assert.equal(state.release.draft, true);
      state.tagSha = body.sha;
      if (state.loseTagResponse) throw Error('response lost after creating the tag');
      return {};
    }
    if (route.startsWith('releases?')) return [
      ...(state.release ? [structuredClone(state.release)] : []),
      ...(state.newer ? [{tag_name:'v1.0.0', draft:false, prerelease:false}] : []),
    ];
    if (route === 'releases' && method === 'POST') {
      state.release = {...body, id:1, author:{login:'github-actions[bot]'}, assets:[]};
      if (state.loseDraftResponse) throw Error('response lost after staging the draft');
      return structuredClone(state.release);
    }
    if (route === 'releases/1' && method === 'PATCH') {
      assert.equal(state.release.assets.length, 12);
      assert.equal(state.tagSha, sha);
      Object.assign(state.release, body);
      if (state.losePublishResponse) throw Error('response lost after publication');
    }
    if (route === 'releases/1' || route === 'releases/latest') return structuredClone(state.release);
    if (route.startsWith('releases/assets/') && method === 'DELETE') {
      state.release.assets = state.release.assets.filter(asset => route !== 'releases/assets/' + asset.id);
      return null;
    }
    throw Error('Unexpected request ' + route);
  };
  const upload = async (id, asset) => {
    assert.equal(id, 1);
    writes.push({method:'upload', name:asset.name});
    const remote = {name:asset.name, id:writes.length, size:asset.size, state:'uploaded',
      digest:'sha256:' + asset.sha256, uploader:{login:'github-actions[bot]'}};
    if (state.failUpload && state.release.assets.length === 2) {
      state.release.assets.push({...remote, size:0, state:'starter', digest:null});
      throw Error('temporary upload failure');
    }
    state.release.assets.push(remote);
    if (state.loseUploadResponse) throw Error('response lost after uploading an asset');
  };
  return {...f, assets, candidate, state, writes, client:{api,upload}};
}

test('all 12 payload bytes, including untested sidecars, are required before promotion', t => {
  const f = promoteFixture(t);
  const file = [...f.assets.values()].find(asset => asset.name.endsWith('.blockmap')).file;
  const bytes = fs.readFileSync(file);
  bytes[0] ^= 1;
  fs.writeFileSync(file, bytes);
  assert.throws(() => verifyPayload(f.directory, version, sha), /Payload digest/);
  assert.deepEqual(f.writes, []);
});

test('dry run and conflicts never create or replace a tag, draft or asset', async t => {
  const f = promoteFixture(t);
  assert.equal(await promoteRelease(f.client, f.candidate, f.assets, 'notes', true), null);
  f.state.tagSha = 'b'.repeat(40);
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /already points/);
  f.state.tagSha = null;
  f.state.newer = true;
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /newer stable/);
  f.state.newer = false;
  f.state.release = {...f.remote, author:{login:'maintainer'}, id:1, prerelease:false};
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /Existing draft/);
  assert.deepEqual(f.writes, []);
});

test('retry reuses the draft and uploaded bytes after an interrupted upload', async t => {
  const f = promoteFixture(t);
  f.state.failUpload = true;
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /temporary upload/);
  assert.equal(f.state.release.draft, true);
  assert.equal(f.state.release.assets.length, 3);
  assert.equal(f.state.tagSha, null);
  f.state.failUpload = false;
  const published = await promoteRelease(f.client, f.candidate, f.assets, 'notes', false);
  assert.equal(published.draft, false);
  assert.equal(f.writes.filter(write => write.method === 'POST').length, 2);
  assert.equal(f.writes.filter(write => write.method === 'DELETE').length, 1);
  assert.equal(f.writes.filter(write => write.method === 'PATCH').length, 1);
  assert.equal(f.writes.filter(write => write.method === 'upload').length, 13);
});

test('lost successful responses are recovered by observable remote state', async t => {
  const f = promoteFixture(t);
  for (const key of ['loseDraftResponse', 'loseTagResponse', 'loseUploadResponse', 'losePublishResponse']) f.state[key] = true;
  assert.equal((await promoteRelease(f.client, f.candidate, f.assets, 'notes', false)).draft, false);
  const writes = f.writes.length;
  assert.equal((await promoteRelease(f.client, f.candidate, f.assets, 'notes', false)).draft, false);
  assert.equal(f.writes.length, writes);
  assert.equal(f.writes.filter(write => write.method === 'POST').length, 2);
  assert.equal(f.writes.filter(write => write.method === 'upload').length, 12);
  assert.equal(f.writes.filter(write => write.method === 'PATCH').length, 1);
});

test('a different run or an unowned placeholder cannot mutate the draft', async t => {
  const f = promoteFixture(t);
  f.state.failUpload = true;
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /temporary upload/);
  const writes = f.writes.length;
  await assert.rejects(promoteRelease(f.client, {...f.candidate, runId:'14'}, f.assets, 'notes', false), /Existing draft/);
  f.state.release.assets[2].uploader.login = 'maintainer';
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /differs/);
  assert.equal(f.writes.length, writes);
});

test('a conflicting digest in a resumed draft is never replaced', async t => {
  const f = promoteFixture(t);
  f.state.failUpload = true;
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /temporary upload/);
  f.state.release.assets[0].digest = 'sha256:' + '0'.repeat(64);
  const previous = f.writes.length;
  await assert.rejects(promoteRelease(f.client, f.candidate, f.assets, 'notes', false), /differs/);
  assert.equal(f.writes.length, previous);
});

test('failed readback leaves the release private even after all uploads', async t => {
  const f = promoteFixture(t);
  const upload = async (id, asset) => {
    await f.client.upload(id, asset);
    if (f.state.release.assets.length === 12) f.state.release.assets[11].size = 1;
  };
  await assert.rejects(promoteRelease({...f.client, upload}, f.candidate, f.assets, 'notes', false), /Remote asset/);
  assert.equal(f.state.release.draft, true);
  assert.equal(f.state.tagSha, null);
  assert.equal(f.writes.some(write => write.method === 'PATCH'), false);
});

test('only an explicit versioned main push or an exact main dispatch selects a release', () => {
  const candidate = {event:'push', ref:'refs/heads/main', sha, version, previousVersion:'0.1.238',
    lock:{version, packages:{'':{version}}}, hasNotes:true, hadNotes:false};
  assert.equal(selectRelease(candidate), true);
  for (const change of [{previousVersion:version}, {previousVersion:'0.1.240'}, {hasNotes:false}, {hadNotes:true}]) {
    assert.equal(selectRelease({...candidate, ...change}), false);
  }
  assert.throws(() => selectRelease({...candidate, ref:'refs/heads/topic'}), /trusted main/);
  assert.equal(selectRelease({...candidate, ref:'refs/heads/codex/release-validation/test', previousVersion:version}), true);
  assert.throws(() => selectRelease({...candidate, event:'pull_request'}), /fixed|exact/);
  assert.throws(() => selectRelease({...candidate, event:'workflow_dispatch', expectedSha:'b'.repeat(40)}), /exact/);
  assert.equal(selectRelease({...candidate, event:'workflow_dispatch', expectedSha:sha}), true);
  assert.throws(() => selectRelease({...candidate, lock:{version:'0.1.238'}}), /lockfile/);
});

test('the exchange binds each import to its exact peer build across partial retries', () => {
  const exchange = {MAC_PAYLOAD:'18', WINDOWS_PAYLOAD:'19', MAC_SENDER:'24', WINDOWS_SENDER:'25',
    MAC_RECEIVER:'25', WINDOWS_RECEIVER:'24'};
  assert.doesNotThrow(() => verifyExchange(exchange));
  assert.throws(() => verifyExchange({...exchange, MAC_SENDER:'26'}), /affected import/);
  assert.doesNotThrow(() => verifyExchange({...exchange, MAC_SENDER:'26', WINDOWS_RECEIVER:'26'}));
  assert.throws(() => verifyExchange({...exchange, WINDOWS_PAYLOAD:'18'}), /affected import/);
  assert.throws(() => verifyExchange({...exchange, MAC_RECEIVER:undefined}), /affected import/);
});

test('promotion rejects forks, arbitrary workflows, failed gates and substituted artifacts', async () => {
  const repo = 'owner/repo', runId = '13';
  const run = {id:13, path:'.github/workflows/release.yml', workflow_id:8, event:'push',
    repository:{full_name:repo}, head_repository:{full_name:repo}, head_sha:sha,
    head_branch:'main', run_attempt:2, status:'completed', conclusion:'success'};
  const jobs = gateNames.map(name => ({name, status:'completed', conclusion:'success'}));
  const artifacts = ['macOS','Windows'].map((platform, index) => ({
    name:'release-payload-' + platform + '-1', id:20+index, expired:false, size_in_bytes:1000, workflow_run:{id:13, head_sha:sha},
  }));
  artifacts.push({...artifacts[0], name:'release-verification-2', id:22});
  const api = async route => {
    if (route === 'actions/workflows/release.yml') return {id:8, path:run.path};
    if (route === 'actions/runs/13') return run;
    if (route.includes('/jobs?')) return {jobs, total_count:jobs.length};
    if (route.includes('/artifacts?')) return {artifacts, total_count:artifacts.length};
    throw Error('Unexpected request');
  };
  const inspect = (change = {}) => inspectCandidate(api, {repo, runId, tag, verifySource:()=>{}, ...change});
  const candidate = await inspect();
  assert.equal(candidate.artifactIds, '20,21');
  assert.equal(candidate.verificationId, '22');
  run.head_branch = 'codex/release-validation/test';
  await assert.rejects(inspect(), /same-repository/);
  run.head_branch = 'main';
  const asset = {name:'test', size:42, sha256:'abc', sha512:'def'};
  const assets = new Map([[asset.name, asset]]);
  const evidence = {candidate: {...candidate, repo}, assets: [{...asset}]};
  verifyEvidence(evidence, {...candidate, repo}, assets);
  assert.throws(() => verifyEvidence(evidence, {...candidate, repo, artifactIds:'30,21'}, assets), /artifactIds/);
  evidence.assets[0].sha256 = 'other';
  assert.throws(() => verifyEvidence(evidence, {...candidate, repo}, assets), /match payload/);
  for (const [key, value] of [['workflow_id', 9], ['head_repository', {full_name:'fork/repo'}],
    ['event','pull_request'], ['head_branch','arbitrary'], ['conclusion','failure']]) {
    const old = run[key];
    run[key] = value;
    await assert.rejects(inspect(), /same-repository release candidate/);
    run[key] = old;
  }
  await assert.rejects(inspect({verifySource:()=>{throw Error('off main');}}), /off main/);
  jobs[1].conclusion = 'failure';
  await assert.rejects(inspect(), /Required candidate gate/);
  jobs[1].conclusion = 'success';
  artifacts[0].workflow_run.id = 14;
  await assert.rejects(inspect(), /mismatched verified artifact/);
});

function auditFixture() {
  const repo = 'owner/repo';
  const release = {id:1, tag_name:tag, name:tag, draft:true, prerelease:false, published_at:null,
    assets:[{id:9, name:'original.zip', size:100, digest:'sha256:' + 'a'.repeat(64)}],
    author:{login:'github-actions[bot]'}, target_commitish:sha, body:statusMarker};
  const publicRelease = {id:2, tag_name:'v1.0.0', draft:false, prerelease:false};
  const run = {id:13, path:'.github/workflows/release.yml', head_sha:sha, head_branch:tag, event:'push',
    head_repository:{full_name:repo}, status:'completed', conclusion:'failure'};
  const releases = [release, publicRelease], runs = [run], writes = [];
  const api = async (route, method='GET') => {
    if (method !== 'GET') { writes.push({route, method}); return null; }
    if (route.startsWith('releases?')) return structuredClone(releases);
    if (route === 'releases/1') return structuredClone(release);
    if (route.startsWith('git/ref/tags/')) return {object:{type:'commit', sha}};
    if (route.startsWith('actions/workflows/release.yml/runs?')) return {workflow_runs:runs};
    if (route.includes('/jobs?')) return {jobs:[]};
    if (route.includes('/artifacts?')) return {artifacts:[]};
    throw Error('Unexpected request ' + route);
  };
  return {repo, release, publicRelease, run, releases, runs, writes, api};
}

test('read-only audit protects public history, active runs and versions newer than Latest', async () => {
  const f = auditFixture();
  const inspect = () => auditDraft(f.api, f.release, f.releases, f.repo);
  assert.equal((await inspect()).disposition, 'superseded terminal failure');
  f.runs.push({...f.run, status:'in_progress'});
  assert.match((await inspect()).disposition, /protected active/);
  f.runs.pop();
  f.publicRelease.tag_name = 'v0.1.238';
  assert.match((await inspect()).disposition, /protected active/);
  f.publicRelease.tag_name = tag;
  assert.equal((await inspect()).disposition, 'protected public history');
  assert.deepEqual(f.writes, []);
});

test('selected cleanup requires backup and a fresh obsolete draft and never deletes the tag', async () => {
  const f = auditFixture();
  const remove = backup => deleteSelectedDraft(f.api, f.repo, '1', 'backup', backup);
  await assert.rejects(remove(async()=>{throw Error('backup missing');}), /backup missing/);
  await assert.rejects(remove(async()=>{f.run.status = 'in_progress';}), /changed/);
  assert.deepEqual(f.writes, []);
  f.run.status = 'completed';
  await remove(async audit => assert.equal(audit.release.assets.length, 1));
  assert.deepEqual(f.writes, [{route:'releases/1', method:'DELETE'}]);
});
