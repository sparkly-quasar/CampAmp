import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bandcampPlaylistUrl,
  checkedRows,
  checklistRows,
  checklistText,
  entriesFromBandcamp,
  mergePlaylistTracks,
  playlistOwner,
  playlistTrackFromJson,
  tracksInPlayerJson,
  sanitizeBandcampPlaylist,
  sanitizePlaylistLinks
} from '../src/shared/bcplaylist.ts';
import { fanTrackLists } from '../src/shared/fantracks.ts';
import type { BandcampPlaylist, Playlist, Release } from '../src/shared/types.ts';

test('playlist page URLs', () => {
  assert.equal(bandcampPlaylistUrl('https://bandcamp.com/Kelan/playlist/dancing-crying/?from=x#y'), 'https://bandcamp.com/kelan/playlist/dancing-crying');
  assert.equal(bandcampPlaylistUrl('https://artist.bandcamp.com/kelan/playlist/x'), undefined);
  assert.equal(bandcampPlaylistUrl('http://bandcamp.com/kelan/playlist/x'), undefined);
  assert.equal(bandcampPlaylistUrl('https://bandcamp.com/kelan/playlists'), undefined);
  assert.equal(bandcampPlaylistUrl('https://bandcamp.com/kelan/playlist/x/edit'), undefined);
  assert.equal(bandcampPlaylistUrl('http://127.0.0.1:4876/fan-user/playlist/x', { devOrigins: ['http://127.0.0.1:4876'] }), 'http://127.0.0.1:4876/fan-user/playlist/x');
  assert.equal(playlistOwner('https://bandcamp.com/kelan/playlist/x'), 'kelan');
});

test('a playlist report is only taken from its own page', () => {
  const raw = {
    url: 'https://bandcamp.com/kelan/playlist/late',
    title: '  Late  ',
    isPrivate: true,
    totalCount: 2,
    complete: false,
    tracks: [
      { title: 'One', artist: 'A', url: 'https://a.bandcamp.com/track/one', albumUrl: 'https://a.bandcamp.com/album/lp', artUrl: 'https://f4.bcbits.com/img/a1_7.jpg', duration: 200 },
      { title: 'Two', artUrl: 'https://evil.example/x.jpg', duration: -3 },
      { title: '' }
    ]
  };
  const p = sanitizeBandcampPlaylist(raw, 'https://bandcamp.com/kelan/playlist/late?from=menubar')!;
  assert.equal(p.title, 'Late');
  assert.equal(p.tracks.length, 2);
  assert.equal(p.tracks[1].artUrl, undefined);
  assert.equal(p.tracks[1].duration, undefined);
  assert.equal(p.complete, true, 'all of Bandcamp\'s count is there');
  assert.equal(sanitizeBandcampPlaylist(raw, 'https://bandcamp.com/someone-else/playlist/late'), undefined);
  assert.deepEqual(
    sanitizePlaylistLinks([{ url: 'https://bandcamp.com/kelan/playlist/a', title: 'A' }, { url: 'https://bandcamp.com/kelan/playlist/a' }, { url: 'https://evil/x' }, { url: 'https://bandcamp.com/kelan/playlist/b-side' }]),
    [
      { url: 'https://bandcamp.com/kelan/playlist/a', title: 'A' },
      { url: 'https://bandcamp.com/kelan/playlist/b-side', title: 'b side' }
    ]
  );
});

const bc: BandcampPlaylist = {
  url: 'https://bandcamp.com/kelan/playlist/late',
  title: 'Late',
  complete: true,
  tracks: [
    { title: 'Album Cut', artist: 'A', url: 'https://a.bandcamp.com/track/album-cut', albumUrl: 'https://a.bandcamp.com/album/lp', albumTitle: 'LP' },
    { title: 'Single', artist: 'B', url: 'https://b.bandcamp.com/track/single', albumUrl: 'https://b.bandcamp.com/album/ep' },
    { title: 'Loose', artist: 'C', url: 'https://c.bandcamp.com/track/loose' }
  ]
};

test('imported tracks point at what you bought: the album, or the track on its own', () => {
  const owned = new Set(['https://a.bandcamp.com/album/lp', 'https://b.bandcamp.com/track/single', 'https://c.bandcamp.com/track/loose']);
  const entries = entriesFromBandcamp(bc, (u) => owned.has(u));
  assert.equal(entries[0].release.url, 'https://a.bandcamp.com/album/lp');
  assert.equal(entries[0].release.title, 'LP');
  assert.deepEqual(entries[0].track, { title: 'Album Cut', url: 'https://a.bandcamp.com/track/album-cut', duration: undefined });
  assert.equal(entries[1].release.url, 'https://b.bandcamp.com/track/single');
  assert.equal(entries[1].track, undefined);
  assert.equal(entries[2].release.url, 'https://c.bandcamp.com/track/loose');
});

test('the checklist spells out releases and ticks off what is on Bandcamp', () => {
  const releases: Record<string, Release> = {
    'https://a.bandcamp.com/album/lp': {
      url: 'https://a.bandcamp.com/album/lp', kind: 'album', title: 'LP', artist: 'A', tags: [], updatedAt: 1,
      tracks: [
        { title: 'Album Cut', url: 'https://a.bandcamp.com/track/album-cut' },
        { title: 'Other Cut', url: 'https://a.bandcamp.com/track/other-cut' }
      ]
    },
    'https://d.bandcamp.com/album/unread': { url: 'https://d.bandcamp.com/album/unread', kind: 'album', title: 'Unread', artist: 'D', tags: [], updatedAt: 0 },
    'https://b.bandcamp.com/album/ep': { url: 'https://b.bandcamp.com/album/ep', kind: 'album', title: 'EP', artist: 'B', tags: [], updatedAt: 1 }
  };
  const playlist: Playlist = {
    id: 'p', kind: 'playlist', name: 'Dancing & Crying', createdAt: 0, updatedAt: 0,
    entries: [
      { id: '1', releaseUrl: 'https://a.bandcamp.com/album/lp', addedAt: 0 },
      { id: '2', releaseUrl: 'https://d.bandcamp.com/album/unread', addedAt: 0 },
      // Saved without its URL: matched on artist and title (punctuation aside).
      { id: '3', releaseUrl: 'https://b.bandcamp.com/album/ep', track: { title: 'single!' }, addedAt: 0 }
    ]
  };
  const rows = checklistRows(playlist, releases);
  assert.deepEqual(rows.map((r) => r.title), ['Album Cut', 'Other Cut', 'Unread', 'single!']);
  assert.ok(rows[2].wholeRelease);
  const done = checkedRows(rows, bc.tracks);
  assert.deepEqual([...done], ['https://a.bandcamp.com/track/album-cut', 'https://b.bandcamp.com/album/ep#single']);
  const text = checklistText(playlist.name, rows, done);
  assert.match(text, /^Dancing & Crying: 2 still to add on Bandcamp \(2 already there\)/);
  assert.match(text, /1\. A - Other Cut \(from LP\)/);
  assert.match(text, /2\. D - every track of "Unread"/);
});

test('a long playlist is put together from the page, the parts it loaded, and its links', () => {
  const page = [{ title: 'One', artist: 'A', url: 'https://a.bandcamp.com/track/one', albumUrl: 'https://a.bandcamp.com/album/lp' }];
  const player = [
    { title: 'One', artist: 'A', url: 'https://a.bandcamp.com/track/one', albumUrl: 'https://a.bandcamp.com/album/lp' },
    { title: 'Two', artist: 'B', url: 'https://b.bandcamp.com/track/two', albumUrl: 'https://b.bandcamp.com/album/ep' }
  ];
  // A link only: kept, after the rest; a link for a track already known adds nothing.
  const links = [{ title: 'Two', url: 'https://b.bandcamp.com/track/two' }, { title: 'Three', url: 'https://c.bandcamp.com/track/three' }];
  const merged = mergePlaylistTracks(page, player, links);
  assert.deepEqual(merged.map((t) => t.title), ['One', 'Two', 'Three']);
  assert.equal(merged[1].albumUrl, 'https://b.bandcamp.com/album/ep', 'the fuller copy of a track wins');
  // A bare link seen first is filled in by a fuller copy later.
  const filled = mergePlaylistTracks(links, player);
  assert.equal(filled[0].artist, 'B');
  assert.equal(filled[0].albumUrl, 'https://b.bandcamp.com/album/ep');

  const answer = tracksInPlayerJson({ tracklist: { tracks: [{ title: 'Four', artistName: 'D', url: 'https://d.bandcamp.com/track/four', album: { url: 'https://d.bandcamp.com/album/x', title: 'X', artId: 42 }, duration: 99 }], nextCursor: null } })!;
  assert.equal(answer.nextCursor, undefined, "no cursor means the last part");
  const t = playlistTrackFromJson(answer.tracks[0], (u) => (typeof u === 'string' ? u : undefined));
  assert.deepEqual(t, { title: 'Four', artist: 'D', url: 'https://d.bandcamp.com/track/four', albumUrl: 'https://d.bandcamp.com/album/x', albumTitle: 'X', artUrl: 'https://f4.bcbits.com/img/a0000000042_7.jpg', duration: 99 });
  assert.equal(tracksInPlayerJson({ ok: true }), undefined);
});

test('track lists from the fan page: its own data, and what it loads as it scrolls', () => {
  const canonical = (u: unknown) => (typeof u === 'string' ? u.replace(/\?.*$/, '') : undefined);
  const track = { title: 'One', artist: 'A', track_number: 1, duration: 200 };
  const fromPage = fanTrackLists(
    { item_cache: { collection: { a1: { item_url: 'https://a.bandcamp.com/album/lp?x', tralbum_type: 'a', tralbum_id: 1 } } }, tracklists: { collection: { a1: [track] } } },
    'collection',
    canonical
  );
  assert.deepEqual(fromPage, [{ url: 'https://a.bandcamp.com/album/lp', tracks: [{ title: 'One', artist: 'A', trackNum: 1, duration: 200 }] }]);
  const fromScroll = fanTrackLists(
    { items: [{ item_url: 'https://b.bandcamp.com/track/t', tralbum_type: 't', tralbum_id: 7 }, { item_url: 'https://c.bandcamp.com/album/none', tralbum_type: 'a', tralbum_id: 8 }], tracklists: { t7: [track] } },
    undefined,
    canonical
  );
  assert.deepEqual(fromScroll.map((l) => l.url), ['https://b.bandcamp.com/track/t']);
  assert.deepEqual(fanTrackLists({ items: [] }, undefined, canonical), []);
});
