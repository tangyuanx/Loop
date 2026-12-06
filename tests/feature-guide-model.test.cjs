const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../app/renderer/src/feature-guide-model.js');
const { normalizeTaskData } = require('../app/main/storage.cjs');

const guides = [
  { id: 'first', introducedIn: '0.2.117' },
  { id: 'later', introducedIn: '0.3.0' },
];
const begin = (value, version, hasWorkspace = true) => model.startSession(value, { version, hasWorkspace, guides });

test('versions compare as SemVer, including numeric components, prereleases and build metadata', () => {
  assert.equal(model.compareVersions('v0.2.99', '0.2.117'), -1);
  assert.equal(model.compareVersions('0.2.117-beta.10', '0.2.117-beta.2'), 1);
  assert.equal(model.compareVersions('0.2.117-beta.1', '0.2.117-beta.exp'), -1);
  assert.equal(model.compareVersions('0.2.117-rc.1', '0.2.117'), -1);
  assert.equal(model.compareVersions('0.2.117+ignored', 'v0.2.117'), 0);
  assert.equal(model.normalizeVersion('v0.2.117-beta.01'), '');
  assert.equal(model.normalizeVersion('0.02.117'), '');
  assert.equal(model.normalizeVersion(undefined), '');
});

test('fresh installations skip shipped guides, but old and empty existing databases migrate', () => {
  assert.deepEqual(begin({}, '0.2.117', false), { lastSeenAppVersion: '0.2.117' });
  assert.deepEqual(begin({}, '0.2.116'), { lastSeenAppVersion: '0.2.116' });
  assert.deepEqual(begin({}, '0.2.117'), {
    lastSeenAppVersion: '0.2.117', pendingFeatureGuides: ['first'],
  });
  assert.deepEqual(begin({ lastSeenAppVersion: '0.2.116' }, '0.2.117-beta.1'), {
    lastSeenAppVersion: '0.2.117-beta.1',
  });
  assert.deepEqual(begin({}, ''), {});
});

test('cross-version upgrades preserve pending guides and never requeue a learned guide', () => {
  const upgrade = begin({ lastSeenAppVersion: '0.2.116' }, '0.3.2');
  assert.deepEqual(upgrade, { lastSeenAppVersion: '0.3.2', pendingFeatureGuides: ['first', 'later'] });
  assert.deepEqual(begin(upgrade, '0.3.2'), upgrade);
  assert.deepEqual(begin(upgrade, '0.2.116'), upgrade);
  const learned = { version: '0.3.2', time: '2026-12-06T08:00:00.000Z', reason: 'used' };
  assert.deepEqual(begin({ ...upgrade, seenFeatureGuides: { first: learned } }, '0.3.3'), {
    lastSeenAppVersion: '0.3.3', pendingFeatureGuides: ['later'], seenFeatureGuides: { first: learned },
  });
  assert.deepEqual(begin({
    ...begin({}, '0.2.117', false), seenFeatureGuides: { later: learned },
  }, '0.3.2'), { lastSeenAppVersion: '0.3.2', seenFeatureGuides: { later: learned } });
});

test('Electron normalization preserves the shared browser preference fields across writes', () => {
  const values = {
    lastSeenAppVersion: 'v0.3.2+build',
    seenFeatureGuides: {
      first: { version: '0.3.2', reason: 'dismissed', time: '2026-12-06T08:00:00Z' },
      invalid: { version: '0.3.2', reason: 'opened', time: 'yesterday' },
      'bad id': { version: '0.3.2', reason: 'used', time: '2026-12-06T08:00:00Z' },
    },
    pendingFeatureGuides: ['first', 'later', 'later', 'bad id', null],
  };
  const normalized = {
    lastSeenAppVersion: '0.3.2',
    seenFeatureGuides: { first: { version: '0.3.2', reason: 'dismissed', time: '2026-12-06T08:00:00.000Z' } },
    pendingFeatureGuides: ['later'],
  };
  assert.deepEqual(model.normalizePreferences(values), normalized);
  const diskPrefs = normalizeTaskData({ tasks: [], uiPreferences: { ...values, follow: false } }).uiPreferences;
  assert.equal(diskPrefs.follow, false);
  assert.deepEqual(model.normalizePreferences(diskPrefs), normalized);
});
