import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportPlaylist, parseImport, toLibraryJson } from '../src/shared/export.ts';
import type { Library, Playlist, Release } from '../src/shared/types.ts';

const releases: Record<string, Release> = {
  'https://a.bandcamp.com/album/x': {
    url: 'https://a.bandcamp.com/album/x', kind: 'album', title: 'Night, Drive', artist: 'Kessler', tags: ['dub techno'], label: 'Hessle', releaseDate: '2021-03-01', updatedAt: 1,
    tracks: [
      { title: 'One', duration: 301, url: 'https://a.bandcamp.com/track/one' },
      { title: '=cmd()', duration: 62 }
    ]
  },
  'https://b.bandcamp.com/track/y': { url: 'https://b.bandcamp.com/track/y', kind: 'track', title: 'Rain "Loop"', artist: 'Mara', tags: [], updatedAt: 1 }
};
const playlist: Playlist = {
  id: 'p', name: 'Warm-up', createdAt: 0, updatedAt: 0,
  entries: [
    { id: '1', releaseUrl: 'https://a.bandcamp.com/album/x', addedAt: 0 },
    { id: '2', releaseUrl: 'https://b.bandcamp.com/track/y', addedAt: 0 }
  ]
};
let n = 0;
const makeId = () => `id${++n}`;

test('csv expands albums, escapes quotes and blocks formulas', () => {
  const csv = exportPlaylist('csv', playlist, releases);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[1], /^1,Kessler,One,"Night, Drive",track,Hessle,2021-03-01,dub techno,5:01,https:\/\/a\.bandcamp\.com\/track\/one$/);
  assert.match(lines[2], /,'=cmd\(\),/);
  assert.match(lines[3], /"Rain ""Loop"""/);
});

test('m3u8 has extinf lines and page links', () => {
  const m3u = exportPlaylist('m3u8', playlist, releases);
  assert.ok(m3u.startsWith('#EXTM3U\n#PLAYLIST:Warm-up\n'));
  assert.ok(m3u.includes('#EXTINF:301,Kessler - One\n#EXTALB:Night, Drive\nhttps://a.bandcamp.com/track/one\n'));
  assert.ok(m3u.includes('#EXTINF:62,Kessler - =cmd()\n#EXTALB:Night, Drive\nhttps://a.bandcamp.com/album/x\n'));
});

test('txt lists releases without expanding', () => {
  const txt = exportPlaylist('txt', playlist, releases);
  assert.equal(txt.split('\n').filter((l) => /^\d+\./.test(l)).length, 2);
});

test('json playlist round-trips through import', () => {
  const json = exportPlaylist('json', playlist, releases);
  const result = parseImport(json, makeId);
  assert.equal(result.playlists.length, 1);
  assert.equal(result.playlists[0].name, 'Warm-up');
  assert.equal(result.playlists[0].entries.length, 2);
  assert.equal(result.releases.length, 2);
});

test('library backup round-trips, and junk is rejected', () => {
  const library: Library = { version: 1, releases, playlists: [playlist], seen: { 'https://a.bandcamp.com/album/x': 5, 'not a url': 3 }, settings: { dimSeen: true, volume: 0.5 } };
  const result = parseImport(toLibraryJson(library), makeId);
  assert.equal(result.playlists.length, 1);
  assert.deepEqual(Object.keys(result.seen), ['https://a.bandcamp.com/album/x']);
  assert.throws(() => parseImport('{"format":"other"}', makeId));
  assert.throws(() => parseImport('not json', makeId));
});
