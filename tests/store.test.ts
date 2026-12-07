import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LibraryStore } from '../src/main/store.ts';
import { DIG_PILE_ID, type Release } from '../src/shared/types.ts';

const release = (slug: string, extra: Partial<Release> = {}): Release => ({
  url: `https://a.bandcamp.com/album/${slug}`, kind: 'album', title: slug, artist: 'A', tags: [], updatedAt: 1, ...extra
});
const fresh = () => new LibraryStore(path.join(mkdtempSync(path.join(tmpdir(), 'campamp-test-')), 'library.json'));

test('playlists only take music you own; wishlists only what you do not', () => {
  const store = fresh();
  store.linkAccount('dj-someone');
  store.recordFanItems('collection', [{ url: release('owned').url, title: 'owned' }]);
  const playlist = store.createPlaylist('Set', 'playlist');
  assert.deepEqual(store.addToPlaylist(playlist.id, release('owned')), { added: 1 });
  assert.deepEqual(store.addToPlaylist(playlist.id, release('owned')), { added: 0 });
  assert.deepEqual(store.addToPlaylist(playlist.id, release('not-mine')), { added: 0, refused: 'not-owned' });
  assert.deepEqual(store.addToPlaylist(DIG_PILE_ID, release('owned')), { added: 0, refused: 'owned' });
  assert.deepEqual(store.addToPlaylist(DIG_PILE_ID, release('not-mine')), { added: 1 });
});

test('a track of an owned album counts as owned', () => {
  const store = fresh();
  store.linkAccount('dj-someone');
  store.recordFanItems('collection', [{ url: release('lp').url, title: 'lp' }]);
  const track: Release = { url: 'https://a.bandcamp.com/track/one', kind: 'track', title: 'One', artist: 'A', tags: [], updatedAt: 1, albumUrl: release('lp').url };
  const playlist = store.createPlaylist('Set', 'playlist');
  assert.equal(store.addToPlaylist(playlist.id, track).added, 1);
});

test('buying something moves it out of wishlists on request', () => {
  const store = fresh();
  store.linkAccount('dj-someone');
  store.addToPlaylist(DIG_PILE_ID, release('later'));
  store.addToPlaylist(DIG_PILE_ID, release('still-want'));
  store.recordFanItems('collection', [{ url: release('later').url, title: 'later' }]);
  assert.equal(store.removeOwned(DIG_PILE_ID), 1);
  assert.deepEqual(store.playlist(DIG_PILE_ID)!.entries.map((e) => e.releaseUrl), [release('still-want').url]);
});

test('only a complete sync drops items that left the collection', () => {
  const store = fresh();
  store.linkAccount('dj-someone');
  store.recordFanItems('collection', [{ url: release('a').url, title: 'a' }, { url: release('b').url, title: 'b' }]);
  store.recordFanItems('collection', [{ url: release('a').url, title: 'a' }]);
  assert.equal(Object.keys(store.get().collection).length, 2);
  store.recordFanItems('collection', [{ url: release('a').url, title: 'a' }], { complete: true, expected: 1 });
  assert.deepEqual(Object.keys(store.get().collection), [release('a').url]);
  assert.equal(store.get().releases[release('b').url], undefined);
  assert.deepEqual({ count: store.get().sync.collection!.count, expected: store.get().sync.collection!.expected }, { count: 1, expected: 1 });
});

test('a quick check only adds, and keeps the time of the last full sync', () => {
  const store = fresh();
  store.linkAccount('dj-someone');
  store.recordFanItems('collection', [{ url: release('a').url, title: 'a' }, { url: release('b').url, title: 'b' }], { complete: true, expected: 2 });
  const fullAt = store.get().sync.collection!.at;
  store.recordFanItems('collection', [{ url: release('new').url, title: 'new' }, { url: release('a').url, title: 'a' }], { quick: true, expected: 3 });
  const info = store.get().sync.collection!;
  assert.deepEqual(Object.keys(store.get().collection).sort(), [release('a').url, release('b').url, release('new').url].sort());
  assert.equal(info.at, fullAt);
  assert.ok(info.checkedAt! >= fullAt);
  assert.deepEqual([info.count, info.expected], [3, 3]);
});

test('linking a different fan clears the previous collection', () => {
  const store = fresh();
  store.linkAccount('one');
  store.recordFanItems('wishlist', [{ url: release('w').url, title: 'w' }]);
  store.linkAccount('one');
  assert.equal(Object.keys(store.get().wishlist).length, 1);
  store.linkAccount('two');
  assert.equal(Object.keys(store.get().wishlist).length, 0);
});

test('old library files load with their lists as wishlists', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'campamp-test-'));
  const file = path.join(dir, 'library.json');
  writeFileSync(file, JSON.stringify({
    version: 1,
    releases: { [release('x').url]: release('x') },
    playlists: [{ id: 'old', name: 'Old', entries: [{ id: 'e', releaseUrl: release('x').url, addedAt: 1 }], createdAt: 1, updatedAt: 1 }],
    seen: {},
    settings: { dimSeen: false, volume: 0.3 }
  }));
  const store = new LibraryStore(file);
  await store.load();
  const lib = store.get();
  assert.equal(lib.playlists[0].id, DIG_PILE_ID);
  assert.equal(lib.playlists.find((p) => p.id === 'old')!.kind, 'wishlist');
  assert.deepEqual(lib.collection, {});
  assert.equal(lib.settings.volume, 0.3);
  store.markSeen(release('x').url);
  await store.flush();
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).seen[release('x').url]);
});
