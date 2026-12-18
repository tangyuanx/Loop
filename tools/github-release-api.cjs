const fs = require('node:fs');

function githubReleaseApi(repo, token) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !token) throw Error('Missing repository or GitHub token');
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Cache-Control': 'no-cache',
  };
  async function request(url, label, options) {
    const response = await fetch(url, {...options, redirect: 'error'});
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw Object.assign(Error(`GitHub ${options.method} ${label}: HTTP ${response.status}` +
        (detail.message ? ' · ' + detail.message : '')), {status: response.status});
    }
    return response.status === 204 ? null : response.json();
  }
  const api = (route, method = 'GET', body) => request(`https://api.github.com/repos/${repo}/${route}`, route, {
    method,
    headers: {...headers, 'Content-Type': 'application/json'},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const upload = (id, {name, file, size}) => request(
    `https://uploads.github.com/repos/${repo}/releases/${id}/assets?name=${encodeURIComponent(name)}`, name, {
      method: 'POST',
      headers: {...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size)},
      body: fs.createReadStream(file),
      duplex: 'half',
      signal: AbortSignal.timeout(300000),
    });
  return {api, upload};
}

async function releaseList(api) {
  const releases = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await api('releases?per_page=100&page=' + page);
    releases.push(...batch);
    if (batch.length < 100) return releases;
  }
  throw Error('Release listing exceeded its pagination limit');
}

module.exports = {githubReleaseApi, releaseList};
