import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, pickUpdate } from '../src/shared/update.ts';

const DL = 'https://github.com/sparkly-quasar/CampAmp/releases/download';
const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: true,
  html_url: `https://github.com/sparkly-quasar/CampAmp/releases/tag/${tag}`,
  body: `Notes for ${tag}`,
  assets: [
    { name: `CampAmp-${tag.slice(1)}-arm64-mac.zip`, size: 10, browser_download_url: `${DL}/${tag}/CampAmp-${tag.slice(1)}-arm64-mac.zip`, digest: `sha256:${'a'.repeat(64)}` },
    { name: `CampAmp-${tag.slice(1)}-mac.zip`, size: 10, browser_download_url: `${DL}/${tag}/CampAmp-${tag.slice(1)}-mac.zip` },
    { name: `CampAmp-${tag.slice(1)}-arm64.dmg`, size: 10, browser_download_url: `${DL}/${tag}/CampAmp-${tag.slice(1)}-arm64.dmg` }
  ],
  ...extra
});

test('versions compare semantically, pre-releases first', () => {
  assert.ok(compareVersions('0.1.10', '0.1.9') > 0);
  assert.ok(compareVersions('v1.0.0', '0.9.9') > 0);
  assert.ok(compareVersions('1.0.0-beta.2', '1.0.0') < 0);
  assert.ok(compareVersions('1.0.0-beta.10', '1.0.0-beta.2') > 0);
  assert.equal(compareVersions('0.1.1', 'v0.1.1'), 0);
});

test('picks the newest release above the running one, with the right zip', () => {
  const releases = [release('v0.1.0'), release('v0.2.0'), release('v0.1.1'), release('v0.3.0', { draft: true })];
  const arm = pickUpdate(releases, '0.1.0', { platform: 'darwin', arch: 'arm64' });
  assert.equal(arm?.version, '0.2.0');
  assert.equal(arm?.asset?.name, 'CampAmp-0.2.0-arm64-mac.zip');
  assert.equal(arm?.asset?.sha256, 'a'.repeat(64));
  assert.equal(pickUpdate(releases, '0.1.0', { platform: 'darwin', arch: 'x64' })?.asset?.name, 'CampAmp-0.2.0-mac.zip');
  assert.equal(pickUpdate(releases, '0.1.0', { platform: 'win32', arch: 'x64' })?.asset, undefined, 'no build: update by hand');
  assert.equal(pickUpdate(releases, '0.2.0', { platform: 'darwin', arch: 'arm64' }), undefined, 'up to date');
  assert.equal(pickUpdate(releases, '0.1.0', { platform: 'darwin', arch: 'arm64', skipped: '0.2.0' }), undefined, 'skipped');
});

test('downloads only come from this repository', () => {
  const evil = release('v9.0.0', {
    assets: [{ name: 'CampAmp-9.0.0-arm64-mac.zip', size: 1, browser_download_url: 'https://evil.example/CampAmp.zip' }]
  });
  assert.equal(pickUpdate([evil], '0.1.0', { platform: 'darwin', arch: 'arm64' })?.asset, undefined);
});
