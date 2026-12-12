import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDownloadLink,
  downloadFileName,
  downloadItemsFromBlob,
  fanDownloadLinks,
  isFileServerUrl,
  parseStatDownload,
  pickDownloadItem,
  pickFormat,
  releaseFolderParts,
  safeName,
  sanitizeDownloadPage,
  statDownloadUrl,
  zipEntryName
} from '../src/shared/downloads.ts';
import { canonicalReleaseUrl } from '../src/shared/sanitize.ts';

const canonical = (u: unknown) => canonicalReleaseUrl(u);
const LINK = 'https://bandcamp.com/download?from=collection&payment_id=1&sig=abc&sitem_id=9';

test('download links come only from bandcamp.com/download', () => {
  assert.equal(cleanDownloadLink(LINK), LINK);
  assert.equal(cleanDownloadLink(`${LINK}#x`), LINK);
  assert.equal(cleanDownloadLink('http://bandcamp.com/download?sitem_id=9'), undefined, 'https only');
  assert.equal(cleanDownloadLink('https://evil.com/download?sitem_id=9'), undefined);
  assert.equal(cleanDownloadLink('https://artist.bandcamp.com/download?sitem_id=9'), undefined);
  assert.equal(cleanDownloadLink('https://bandcamp.com/download'), undefined, 'needs its query');
  assert.equal(cleanDownloadLink('https://bandcamp.com/settings?x=1'), undefined);
  assert.equal(cleanDownloadLink('https://user:pw@bandcamp.com/download?x=1'), undefined);
  assert.equal(cleanDownloadLink('http://127.0.0.1:4876/download?sitem_id=1', { devOrigins: ['http://127.0.0.1:4876'] }), 'http://127.0.0.1:4876/download?sitem_id=1');
});

test('download links from the fan page data and from scrolling answers', () => {
  const item = (n: number) => ({ item_url: `https://a.bandcamp.com/album/r${n}?from=fanpage`, sale_item_type: 'p', sale_item_id: n });
  const blob = {
    item_cache: { collection: { a1: item(1), a2: item(2) } },
    collection_data: { redownload_urls: { p1: LINK, p2: 42 } }
  };
  assert.deepEqual(fanDownloadLinks(blob, canonical), [{ url: 'https://a.bandcamp.com/album/r1', link: LINK }]);
  const scrolled = { items: [item(3), { item_url: 'https://a.bandcamp.com/album/r4' }], redownload_urls: { p3: LINK } };
  assert.deepEqual(fanDownloadLinks(scrolled, canonical), [{ url: 'https://a.bandcamp.com/album/r3', link: LINK }]);
  assert.deepEqual(fanDownloadLinks({ items: [item(5)] }, canonical), [], 'no links, no pairs');
  assert.deepEqual(fanDownloadLinks(null, canonical), []);
});

const FLAC = 'https://p4.bcbits.com/download/album/abc/flac/123?id=123&sig=x';

test('a download page is read only from a download page, with files on Bandcamp only', () => {
  const raw = downloadItemsFromBlob({
    digital_items: [
      {
        title: ' Night  Drive ',
        artist: 'Ostra',
        item_type: 'album',
        downloads: {
          flac: { url: FLAC, size_mb: '412.3MB' },
          'mp3-320': { url: 'https://evil.example/download/album?x' },
          'made-up': { url: FLAC }
        }
      }
    ]
  });
  const page = sanitizeDownloadPage(raw, LINK);
  assert.deepEqual(page, {
    url: LINK,
    items: [{ title: 'Night Drive', artist: 'Ostra', kind: 'album', formats: { flac: FLAC }, sizes: { flac: 412.3 } }]
  });
  assert.equal(sanitizeDownloadPage(raw, 'https://bandcamp.com/discover'), undefined, 'not a download page');
  assert.equal(isFileServerUrl('http://p4.bcbits.com/x'), false);
  assert.equal(isFileServerUrl('https://popplers5.bandcamp.com/download/album?enc=flac'), true);
});

test('picking the item and the format', () => {
  const page = {
    url: LINK,
    items: [
      { title: 'Other Album', formats: { flac: FLAC }, sizes: {} },
      { title: 'Night Drive', formats: { 'mp3-320': FLAC, wav: FLAC }, sizes: {} },
      { title: 'Pre-order', formats: {}, sizes: {} }
    ]
  };
  assert.equal(pickDownloadItem(page, { title: 'night drive', kind: 'album' })?.title, 'Night Drive');
  assert.equal(pickDownloadItem({ url: LINK, items: [page.items[2]] }, { title: 'x', kind: 'album' }), undefined, 'nothing to download');
  const item = page.items[1];
  assert.equal(pickFormat(item, 'flac'), 'wav', 'lossless asked for: the nearest lossless');
  assert.equal(pickFormat(item, 'mp3-v0'), 'mp3-320', 'lossy asked for: the nearest lossy');
  assert.equal(pickFormat({ title: 'x', formats: {}, sizes: {} }, 'flac'), undefined);
});

test('waiting for Bandcamp to prepare a file', () => {
  const stat = statDownloadUrl(FLAC, 7)!;
  assert.match(stat, /^https:\/\/p4\.bcbits\.com\/statdownload\/album\/abc\/flac\/123\?id=123&sig=x&\.vrs=1&\.rand=7$/);
  assert.equal(statDownloadUrl('https://p4.bcbits.com/files/x', 1), undefined);
  const ready = 'https://p4.bcbits.com/download/album/abc/flac/123?ready=1';
  assert.deepEqual(parseStatDownload(`if (window.Downloads) { Downloads.statResult({"result":"ok","download_url":"${ready}"}) };`), { ready });
  assert.deepEqual(parseStatDownload('{"result":"err","retry_url":"https://p4.bcbits.com/statdownload/x"}'), { wait: true });
  assert.equal(parseStatDownload('{"result":"ok","download_url":"https://evil.example/x"}'), undefined, 'only Bandcamp file servers');
  assert.equal(parseStatDownload('<html>not json</html>'), undefined);
});

test('folder and file names are safe everywhere', () => {
  assert.equal(safeName('AC/DC: Live?'), 'AC DC Live');
  assert.equal(safeName('...'), 'Unknown');
  assert.equal(safeName(' .hidden. '), 'hidden');
  assert.equal(safeName('CON'), 'CON_');
  assert.equal(safeName('nul.txt'), 'nul.txt_');
  assert.equal(safeName('a'.repeat(150)).length, 100);
  assert.equal(safeName(`${'a'.repeat(99)}😀`).length, 99, 'no half characters');
  assert.deepEqual(releaseFolderParts({ artist: 'Ruth & the Dials', title: 'Low/Tide', kind: 'album' }), ['Ruth & the Dials', 'Low Tide']);
  assert.deepEqual(releaseFolderParts({ artist: '', title: 'One', kind: 'track' }), ['Unknown artist', 'Tracks']);
});

test('zip entries land in the release folder and nowhere else', () => {
  assert.equal(zipEntryName('Ostra - Night Drive - 01 Fog.flac'), 'Ostra - Night Drive - 01 Fog.flac');
  assert.equal(zipEntryName('../../.ssh/authorized_keys'), 'authorized_keys', 'flattened into the release folder');
  assert.equal(zipEntryName('.DS_Store'), undefined, 'hidden file');
  assert.equal(zipEntryName('../../evil.sh'), 'evil.sh');
  assert.equal(zipEntryName('C:\\Windows\\evil.dll'), 'evil.dll');
  assert.equal(zipEntryName('sub/dir/'), undefined, 'a folder');
  assert.equal(zipEntryName('__MACOSX/._cover.jpg'), undefined);
  assert.equal(zipEntryName('cover.JPG'), 'cover.jpg');
  assert.equal(zipEntryName('..'), undefined);
  assert.equal(downloadFileName('Ostra - Fog.flac', { artist: 'Ostra', title: 'Fog' }, '.flac'), 'Ostra - Fog.flac');
  assert.equal(downloadFileName(undefined, { artist: 'Ostra', title: 'Fog/2' }, '.mp3'), 'Ostra - Fog 2.mp3');
});
