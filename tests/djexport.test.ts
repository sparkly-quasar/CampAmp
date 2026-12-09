import { test } from 'node:test';
import assert from 'node:assert/strict';
import { djTracks, toDjM3u8 } from '../src/shared/djexport.ts';
import type { Playlist, Release } from '../src/shared/types.ts';
import type { LocalTrack } from '../src/shared/local.ts';

const lp: Release = {
  url: 'https://a.bandcamp.com/album/lp', kind: 'album', title: 'LP', artist: 'A', tags: [], updatedAt: 1,
  tracks: [
    { title: 'One', trackNum: 1, url: 'https://a.bandcamp.com/track/one' },
    { title: 'Two', trackNum: 2, url: 'https://a.bandcamp.com/track/two' },
    { title: 'Three', trackNum: 3, url: 'https://a.bandcamp.com/track/three' }
  ]
};
const ep: Release = {
  url: 'https://b.bandcamp.com/album/ep', kind: 'album', title: 'EP', artist: 'B', tags: [], updatedAt: 1,
  tracks: [{ title: 'Side A', trackNum: 1 }, { title: 'Side B', trackNum: 2 }]
};
const single: Release = { url: 'https://c.bandcamp.com/track/single', kind: 'track', title: 'Single', artist: 'C', tags: [], updatedAt: 1 };
const releases = { [lp.url]: lp, [ep.url]: ep, [single.url]: single };

const file = (path: string, title: string, trackNum?: number, extra: Partial<LocalTrack> = {}): LocalTrack =>
  ({ id: path, sourceId: 's', path, title, trackNum, artist: 'A', duration: 200, ...extra });
const files: Record<string, LocalTrack[]> = {
  [lp.url]: [
    file('/m/A/LP/01 One.flac', 'One', 1),
    file('/m/A/LP/02 Two.flac', 'Two', 2),
    // The same track again as an MP3, in another folder: only one copy goes in.
    file('/m/mp3/A - LP - 01 One.mp3', 'One', 1)
  ],
  [single.url]: [file('/m/C - Single.mp3', 'Single (Original Mix)', undefined, { artist: 'C' })]
};

test('a DJ export lists your files in playlist order and what has none yet', () => {
  const playlist: Playlist = {
    id: 'p', kind: 'playlist', name: 'Friday', createdAt: 0, updatedAt: 0,
    entries: [
      { id: '1', releaseUrl: single.url, addedAt: 0 },
      { id: '2', releaseUrl: lp.url, track: { title: 'two', trackNum: 2 }, addedAt: 0 },
      { id: '3', releaseUrl: lp.url, addedAt: 0 },
      { id: '4', releaseUrl: ep.url, addedAt: 0 }
    ]
  };
  const result = djTracks(playlist, releases, (url) => files[url] ?? []);
  assert.deepEqual(result.found.map((t) => t.path), ['/m/C - Single.mp3', '/m/A/LP/02 Two.flac', '/m/A/LP/01 One.flac']);
  assert.deepEqual(result.missing.map((m) => m.title), ['Three', 'Side A', 'Side B']);

  const m3u = toDjM3u8(playlist, result);
  assert.match(m3u, /^#EXTM3U\n#PLAYLIST:Friday\n#EXTINF:200,C - Single \(Original Mix\)\n\/m\/C - Single\.mp3\n/);
  assert.match(m3u, /# Not on this computer yet \(3\)/);
  assert.match(m3u, /# A - Three \(LP\) https:\/\/a\.bandcamp\.com\/track\/three/);
  // DJ software reads every line that isn't a comment as a file: only the found files are.
  const paths = m3u.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(paths, result.found.map((t) => t.path));
});
