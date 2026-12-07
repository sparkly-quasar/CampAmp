import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bandcampHost, detailsFromName, matchReleases, normalize, type LocalTrack } from '../src/shared/local.ts';
import type { Release } from '../src/shared/types.ts';

const release = (url: string, title: string, artist: string, kind: Release['kind'] = 'album'): Release => ({
  url, kind, title, artist, tags: [], updatedAt: 1
});
let n = 0;
const file = (path: string, details: Partial<LocalTrack> = {}): LocalTrack => ({ id: `f${++n}`, sourceId: 's', path, ...details });

test('names normalize across case, accents, punctuation and "the"', () => {
  assert.equal(normalize('The Señor & Co. — Live!'), 'senor and co live');
  assert.equal(bandcampHost('Visit https://some-artist.bandcamp.com'), 'some-artist.bandcamp.com');
  assert.equal(bandcampHost('Cm - Energy 6'), undefined);
});

test('Bandcamp download names and other common names', () => {
  assert.deepEqual(detailsFromName('/m/Vesna K - Echo Rain/Vesna K - Echo Rain - 03 Low Tide.flac'), {
    artist: 'Vesna K', album: 'Echo Rain', trackNum: 3, title: 'Low Tide'
  });
  assert.deepEqual(detailsFromName('/m/Vesna K - Echo Rain/03 Low Tide_PN.mp3'), {
    artist: 'Vesna K', album: 'Echo Rain', trackNum: 3, title: 'Low Tide'
  });
  assert.deepEqual(detailsFromName('/m/Processed/Halyard - Static Garden_PN.mp3'), { artist: 'Halyard', title: 'Static Garden' });
});

test('albums match on title and artist; tracks on title; others stay unmatched', () => {
  const album = release('https://vesnak.bandcamp.com/album/echo-rain', 'Echo Rain', 'Vesna K');
  const single = release('https://halyard.bandcamp.com/track/static-garden', 'Static Garden', 'Halyard', 'track');
  const other = release('https://x.bandcamp.com/album/echo-rain', 'Echo Rain', 'Somebody Else');
  const files = [
    file('/a/1.flac', { album: 'Echo Rain', artist: 'Vesna K', title: 'One', trackNum: 1 }),
    file('/a/2.flac', { album: 'Echo Rain (Deluxe)', albumArtist: 'Vesna K', artist: 'Vesna K feat. Mo', title: 'Two', trackNum: 2 }),
    file('/b/Halyard - Static Garden_PN.mp3', { ...detailsFromName('/b/Halyard - Static Garden_PN.mp3'), fromName: true })
  ];
  const matches = matchReleases([album, single, other], files);
  assert.deepEqual(matches.get(album.url)?.map((t) => t.title), ['One', 'Two']);
  assert.deepEqual(matches.get(single.url)?.map((t) => t.path), ['/b/Halyard - Static Garden_PN.mp3']);
  assert.equal(matches.has(other.url), false);
});

test("the Bandcamp address in a comment matches even when the artist tag doesn't", () => {
  const album = release('https://labelname.bandcamp.com/album/night-shift', 'Night Shift', 'Real Artist');
  const files = [file('/c/1.mp3', { album: 'Night Shift', artist: 'R. Artist', title: 'Intro', comment: 'Visit https://labelname.bandcamp.com' })];
  assert.equal(matchReleases([album], files).get(album.url)?.length, 1);
});

test('duplicate copies of a track count once, preferring tagged lossless files', () => {
  const album = release('https://a.bandcamp.com/album/lp', 'LP', 'A');
  const files = [
    file('/x/A - LP - 01 Song.mp3', { ...detailsFromName('/x/A - LP - 01 Song.mp3'), fromName: true }),
    file('/y/01 Song.flac', { album: 'LP', artist: 'A', title: 'Song', trackNum: 1 }),
    file('/z/01 Song.mp3', { album: 'LP', artist: 'A', title: 'Song', trackNum: 1 })
  ];
  assert.deepEqual(matchReleases([album], files).get(album.url)?.map((t) => t.path), ['/y/01 Song.flac']);
});
