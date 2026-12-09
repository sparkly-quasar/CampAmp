import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalReleaseUrl, cleanDate, cleanUsername, fanPageFromUrl, isBcbitsUrl, isStreamUrl, mergeRelease, sanitizeFanPage, sanitizeReport, sanitizeRelease } from '../src/shared/sanitize.ts';

test('canonical release URLs', () => {
  assert.equal(canonicalReleaseUrl('https://Artist.Bandcamp.com/album/night-drive/?from=search#x'), 'https://artist.bandcamp.com/album/night-drive');
  assert.equal(canonicalReleaseUrl('/track/rain', 'https://mara.bandcamp.com/'), 'https://mara.bandcamp.com/track/rain');
  assert.equal(canonicalReleaseUrl('http://artist.bandcamp.com/album/x'), undefined);
  assert.equal(canonicalReleaseUrl('https://artist.bandcamp.com/music'), undefined);
  assert.equal(canonicalReleaseUrl('javascript:alert(1)'), undefined);
  assert.equal(canonicalReleaseUrl('http://127.0.0.1:4876/album/x', undefined, { devOrigins: ['http://127.0.0.1:4876'] }), 'http://127.0.0.1:4876/album/x');
});

test('only Bandcamp CDN media', () => {
  assert.ok(isBcbitsUrl('https://f4.bcbits.com/img/a1_10.jpg'));
  assert.ok(isBcbitsUrl('https://t4.bcbits.com/stream/abc/mp3-128/1?p=0'));
  assert.ok(!isBcbitsUrl('https://evil.com/bcbits.com/x.jpg'));
  assert.ok(!isBcbitsUrl('https://bcbits.com.evil.com/x.jpg'));
  assert.ok(!isBcbitsUrl('http://f4.bcbits.com/img/a1.jpg'));
});

test('stream links: the CDN, or Bandcamp\'s own redirect to it', () => {
  assert.ok(isStreamUrl('https://t4.bcbits.com/stream/abc/mp3-128/1?p=0&ts=1&t=x'));
  assert.ok(isStreamUrl('https://bandcamp.com/stream_redirect?enc=mp3-128&track_id=1&ts=1&t=x'));
  assert.ok(isStreamUrl('https://artist.bandcamp.com/stream_redirect?enc=mp3-128&track_id=1'));
  assert.ok(!isStreamUrl('http://bandcamp.com/stream_redirect?enc=mp3-128'));
  assert.ok(!isStreamUrl('https://bandcamp.com/album/x'));
  assert.ok(!isStreamUrl('https://bandcamp.com.evil.com/stream_redirect'));
  const r = sanitizeRelease({
    url: 'https://a.bandcamp.com/album/x',
    title: 'X',
    tracks: [{ title: 'One', streamUrl: 'https://bandcamp.com/stream_redirect?enc=mp3-128&track_id=1&ts=1&t=x' }]
  })!;
  assert.ok(r.tracks![0].streamUrl, 'a redirect link survives sanitizing, so the track can play');
});

test('dates', () => {
  assert.equal(cleanDate('01 Mar 2021 00:00:00 GMT'), '2021-03-01');
  assert.equal(cleanDate('March 3, 2023'), '2023-03-03');
  assert.equal(cleanDate('2020-02-02'), '2020-02-02');
  assert.equal(cleanDate('not a date'), undefined);
});

test('release sanitizing drops bad fields', () => {
  const r = sanitizeRelease({
    url: 'https://a.bandcamp.com/album/x?y=1',
    title: '  Night   Drive ',
    artist: 'Kessler',
    artUrl: 'https://evil.example/x.jpg',
    tags: ['Dub Techno', 'dub techno', 5, ''],
    price: '7.5',
    currency: 'usd',
    tracks: [{ title: 'One', duration: 300, streamUrl: 'https://t4.bcbits.com/stream/1' }, { title: '' }, { title: 'Two', streamUrl: 'https://evil/x' }]
  })!;
  assert.equal(r.url, 'https://a.bandcamp.com/album/x');
  assert.equal(r.title, 'Night Drive');
  assert.equal(r.artUrl, undefined);
  assert.deepEqual(r.tags, ['dub techno']);
  assert.equal(r.price, 7.5);
  assert.equal(r.currency, 'USD');
  assert.equal(r.tracks!.length, 2);
  assert.equal(r.tracks![0].streamUrl, 'https://t4.bcbits.com/stream/1');
  assert.equal(r.tracks![1].streamUrl, undefined);
});

test('merge keeps stored details and never stores stream links', () => {
  const stored = sanitizeRelease({ url: 'https://a.bandcamp.com/album/x', title: 'X', tags: ['ambient'], label: 'L' })!;
  const fresh = sanitizeRelease({ url: 'https://a.bandcamp.com/album/x', title: 'X2', tags: [], tracks: [{ title: 'One', streamUrl: 'https://t4.bcbits.com/s' }] })!;
  const merged = mergeRelease(stored, fresh);
  assert.equal(merged.title, 'X2');
  assert.deepEqual(merged.tags, ['ambient']);
  assert.equal(merged.label, 'L');
  assert.equal(merged.tracks![0].streamUrl, undefined);
});

test('page reports dedupe cards and reject junk', () => {
  const report = sanitizeReport({
    url: 'https://bandcamp.com/search?q=x',
    cards: [
      { url: 'https://a.bandcamp.com/album/x', title: 'X' },
      { url: 'https://a.bandcamp.com/album/x/', title: 'X again' },
      { url: 'https://a.bandcamp.com/merch', title: 'Shirt' },
      { url: 'https://b.bandcamp.com/track/y', title: '' }
    ]
  })!;
  assert.equal(report.cards.length, 1);
  assert.equal(sanitizeReport({ url: 'file:///etc/passwd', cards: [] }), undefined);
});

test('fan page URLs', () => {
  assert.deepEqual(fanPageFromUrl('https://bandcamp.com/DJ-Someone'), { username: 'dj-someone', tab: 'collection' });
  assert.deepEqual(fanPageFromUrl('https://bandcamp.com/dj-someone/wishlist?x=1'), { username: 'dj-someone', tab: 'wishlist' });
  assert.equal(fanPageFromUrl('https://bandcamp.com/discover'), undefined);
  assert.equal(fanPageFromUrl('https://bandcamp.com/search'), undefined);
  assert.equal(fanPageFromUrl('https://artist.bandcamp.com/music'), undefined);
  assert.equal(fanPageFromUrl('https://bandcamp.com.evil.com/someone'), undefined);
  assert.equal(fanPageFromUrl('http://bandcamp.com/someone'), undefined);
  assert.equal(fanPageFromUrl('https://bandcamp.com/someone/following'), undefined);
  assert.equal(cleanUsername('@DJ-Someone '), 'dj-someone');
  assert.equal(cleanUsername('https://bandcamp.com/dj-someone/wishlist'), 'dj-someone');
  assert.equal(cleanUsername('no spaces allowed'), undefined);
});

test('fan pages are only trusted for the URL they came from', () => {
  const items = [{ url: 'https://a.bandcamp.com/album/x?from=fanpage', title: 'X', date: '12 Jan 2021 10:00:00 GMT' }];
  const ok = sanitizeFanPage({ tab: 'collection', ownPage: true, expected: '12', items }, 'https://bandcamp.com/dj-someone')!;
  assert.equal(ok.username, 'dj-someone');
  assert.equal(ok.expected, 12);
  assert.equal(ok.items[0].url, 'https://a.bandcamp.com/album/x');
  assert.equal(ok.items[0].date, '2021-01-12');
  // A page claiming to be a wishlist while on the collection URL, or not on bandcamp.com at all, is ignored.
  assert.equal(sanitizeFanPage({ tab: 'wishlist', items }, 'https://bandcamp.com/dj-someone'), undefined);
  assert.equal(sanitizeFanPage({ tab: 'collection', items }, 'https://evil.example/dj-someone'), undefined);
  const report = sanitizeReport({ url: 'https://someartist.bandcamp.com/album/y', cards: [], fan: { tab: 'collection', items } })!;
  assert.equal(report.fan, undefined);
});
