// End-to-end smoke test: runs the built app against the local fixture pages.
//
//   CAMPAMP_FIXTURES=http://127.0.0.1:4876 npm run build
//   xvfb-run -a node scripts/smoke-test.cjs        (Linux without a display)
//   SHOTS=./shots node scripts/smoke-test.cjs      (also save screenshots; needs ImageMagick)
//
// Uses Playwright's Electron support (npm i -D playwright if it is missing).

const { _electron } = require('playwright');
const { execFileSync, spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const FIXTURES = 'http://127.0.0.1:4876';
const shots = process.env.SHOTS;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'campamp-smoke-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function snap(name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  execFileSync('import', ['-window', 'root', path.join(shots, `${name}.png`)]);
}

async function until(fn, label, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${label}`);
    await sleep(200);
  }
}

(async () => {
  const server = spawn(process.execPath, [path.join(root, 'scripts/fixture-server.mjs')], { stdio: 'ignore' });
  await sleep(500);
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), root],
    cwd: root,
    env: { ...process.env, CAMPAMP_FIXTURES: FIXTURES, CAMPAMP_USER_DATA: userData }
  });
  let failed = false;
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width: 1440, height: 900 }));
    // The Bandcamp panel is a page too: pick CampAmp's own window.
    const ui = await until(() => app.windows().find((p) => p.url().startsWith('file:')), 'CampAmp window');
    ui.on('pageerror', (e) => {
      console.error('UI error:', e.message);
      failed = true;
    });
    // A fresh library opens the first-run setup; this run goes straight to the app.
    await ui.click('.welcome [data-skip]');
    await ui.waitForSelector('.app');
    const library = () => ui.evaluate(() => window.campamp.library.get());
    const panelPage = (re) => app.windows().find((p) => re.test(p.url()));

    // 1. The Bandcamp panel loads and its preload adds chips to listing pages.
    const home = await until(() => panelPage(/127\.0\.0\.1:4876\/$/), 'panel to load');
    await until(async () => (await home.locator('.campamp-chip').count()) >= 10, 'chips on the home page');
    snap('01-dig-home');

    // 2. Typing in the address bar searches.
    await ui.click('.omnibox input');
    await ui.keyboard.type('dub');
    await ui.keyboard.press('Enter');
    const search = await until(() => panelPage(/\/search\?q=dub/), 'search page');
    const releaseResults = await until(async () => {
      const types = await search.locator('li.searchresult .itemtype').allTextContents();
      return types.filter((t) => /album|track/i.test(t)).length;
    }, 'search results');
    await until(async () => (await search.locator('li.searchresult .campamp-chip').count()) === releaseResults, 'a chip on every release result');

    // 3. A chip saves to the Dig Pile (trusted click inside the closed shadow root).
    const chip = await search.locator('li.searchresult .campamp-chip').first().boundingBox();
    await search.mouse.click(chip.x + 30, chip.y + 10);
    await until(async () => (await library()).playlists[0].entries.length === 1, 'chip save');
    const savedUrl = (await library()).playlists[0].entries[0].releaseUrl;
    snap('02-search-saved');

    // 4. Opening a release shows it above the panel and marks it seen.
    await search.locator('li.searchresult .heading a').nth(1).click();
    await until(() => ui.locator('.now-viewing .nv-title strong').count(), 'now viewing');
    const openedUrl = (await ui.evaluate(() => window.campamp.browser.getPage())).release.url;
    assert.ok((await library()).seen[openedUrl], 'opened release is marked seen');

    // 5. Play from the page.
    await ui.click('.nv-actions .button.primary');
    await until(async () => (await ui.locator('.scrubber .time').first().textContent()) !== '0:00', 'playback progress');
    snap('03-release-playing');

    // 6. Back on the search page the opened release is badged "Seen".
    await panelPage(/\/(album|track)\//).goBack();
    await until(async () => (await search.locator('li.searchresult .campamp-chip').count()) === releaseResults, 'search page again');
    await sleep(800);

    // 7. Playing a saved release that was never opened reads its page in the background.
    await ui.evaluate(() => {
      const button = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Dig Pile'));
      button.click();
    });
    await ui.waitForSelector('.table-row.entry-cols');
    await ui.click('.table-row.entry-cols .row-art');
    await until(async () => {
      const title = await ui.locator('.player-text strong').textContent();
      const time = await ui.locator('.scrubber .time').first().textContent();
      return title !== 'Nothing playing' && time !== '0:00' && time !== '--:--';
    }, 'background-resolved playback', 30000);
    console.log('Playing from Dig Pile:', await ui.locator('.player-text strong').textContent());
    snap('04-dig-pile');

    // 8. Exports of the Dig Pile (a wishlist), including the HTML shopping list.
    const out = path.join(userData, 'export');
    await app.evaluate(({ dialog }, out) => {
      dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: `${out}.${o.filters[0].extensions[0]}` });
    }, out);
    for (const fmt of ['csv', 'm3u8', 'txt', 'json', 'html']) {
      const file = await ui.evaluate((fmt) => window.campamp.playlists.export('dig-pile', fmt), fmt);
      assert.ok(fs.readFileSync(file, 'utf8').includes(savedUrl.split('/').pop()), `${fmt} export lists the saved release`);
    }

    // A CampAmp playlist you'll have rebuilt on Bandcamp under the same name (see 11b).
    const dc = await ui.evaluate(() => window.campamp.playlists.create('Dancing & Crying', 'playlist'));

    // 9. Link the fan page and sync the collection and wishlist.
    await ui.click('.nav-item:has-text("Collection")');
    await ui.fill('.link-account input', 'fan-user');
    await ui.click('.link-account button.primary');
    await until(async () => (await library()).sync.wishlist, 'collection and wishlist sync', 90000);
    await until(async () => !(await ui.evaluate(() => window.campamp.account.syncState())).running, 'sync to finish', 60000);
    let lib = await library();
    assert.equal(lib.account.username, 'fan-user');
    assert.equal(Object.keys(lib.collection).length, 22, 'every collection item loaded');
    assert.equal(Object.keys(lib.wishlist).length, 9, 'every wishlist item loaded');
    assert.deepEqual([lib.sync.collection.count, lib.sync.collection.expected], [22, 22]);
    console.log('Synced', Object.keys(lib.collection).length, 'owned and', Object.keys(lib.wishlist).length, 'wishlisted');
    snap('05-synced-dig');

    // 9b. Sync also brought in the playlists on your Bandcamp Playlists tab.
    const fromBandcamp = (name) => lib.playlists.find((p) => p.bandcamp && p.name === name);
    const late = fromBandcamp('Late Night Set');
    assert.ok(late, 'Bandcamp playlist imported by Sync');
    assert.equal(late.bandcamp.origin, 'imported');
    assert.equal(late.kind, 'playlist', 'your own Bandcamp playlist holds music you own');
    assert.equal(late.entries.length, 5);
    assert.ok(late.entries.every((e) => lib.collection[e.releaseUrl]), 'each track points at what you bought');
    const long = fromBandcamp('The Long One');
    assert.equal(long.bandcamp.totalCount, 30);
    assert.equal(long.entries.length, 30, 'a long playlist is loaded in full by scrolling it in Dig');
    assert.equal(long.bandcamp.complete, true);

    // Sync kept the track lists the collection page gave, so every release knows its tracks and running time.
    const unread = Object.keys(lib.collection).filter((u) => !lib.releases[u].tracks?.length);
    assert.deepEqual(unread, [], 'track lists for the whole collection, not just the first batch');
    assert.ok(Object.keys(lib.collection).every((u) => lib.releases[u].tracks.every((t) => t.duration > 0)), 'with times');
    const twins = lib.playlists.filter((p) => p.name === 'Dancing & Crying');
    assert.equal(twins.length, 1, 'no twin made of a CampAmp playlist rebuilt on Bandcamp');
    assert.equal(twins[0].id, dc);
    assert.equal(twins[0].bandcamp.origin, 'copy', 'it is tied to its Bandcamp copy instead');
    console.log('Imported Bandcamp playlists:', lib.playlists.filter((p) => p.bandcamp).map((p) => `${p.name} (${p.entries.length})`).join(', '));

    // 9c. An imported playlist plays.
    await ui.evaluate((id) => {
      const button = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Late Night Set'));
      button.click();
    }, late.id);
    await ui.waitForSelector('.playlist-header');
    await ui.click('.playlist-info .header-actions .button.primary');
    await until(async () => {
      const time = await ui.locator('.scrubber .time').first().textContent();
      return time !== '0:00' && time !== '--:--';
    }, 'imported playlist playback', 30000);
    console.log('Playing imported playlist:', await ui.locator('.player-text strong').textContent());

    // 9d. Export for DJ software: the music files on this computer, matched to the playlist's tracks.
    // Files named the way Bandcamp's downloads are, for four of the five tracks of "Late Night Set".
    const music = path.join(userData, 'Music');
    fs.mkdirSync(music, { recursive: true });
    const wav = Buffer.alloc(44 + 1600);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + 1600, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(1600, 40);
    const lateEntries = late.entries.map((e) => ({ e, r: lib.releases[e.releaseUrl] }));
    const written = [];
    for (const { e, r } of lateEntries.slice(0, 4)) {
      const name = e.track
        ? `${r.artist} - ${r.title} - ${String((r.tracks ?? []).findIndex((t) => t.title === e.track.title) + 1 || 1).padStart(2, '0')} ${e.track.title}.wav`
        : `${r.artist} - ${r.title}.wav`;
      fs.writeFileSync(path.join(music, name.replace(/[\\/:]/g, ' ')), wav);
      written.push(name);
    }
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      dialog.showMessageBox = async () => ({ response: 1 });
    }, music);
    await ui.evaluate(() => window.campamp.local.addFolder());
    await until(async () => {
      const state = await ui.evaluate(() => window.campamp.local.state());
      return late.entries.slice(0, 4).every((e) => state.downloaded[e.releaseUrl]);
    }, 'downloads matched to the playlist', 30000);
    const djOut = path.join(userData, 'dj');
    await app.evaluate(({ dialog }, out) => {
      dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: `${out}.${o.filters[0].extensions[0]}` });
    }, djOut);
    const djFile = await ui.evaluate((id) => window.campamp.playlists.export(id, 'dj'), late.id);
    const djText = fs.readFileSync(djFile, 'utf8');
    const djPaths = djText.split('\n').filter((l) => l && !l.startsWith('#'));
    assert.equal(djPaths.length, 4, 'a file per track on this computer');
    assert.ok(djPaths.every((p) => p.startsWith(music) && fs.existsSync(p)), 'paths are the real files');
    assert.match(djText, /# Not on this computer yet \(1\)/);
    console.log('DJ export:', djPaths.length, 'files,', 'one listed as still to download');

    // 9e. Download what you bought from Bandcamp, into one folder sorted by artist and album.
    const dlRoot = path.join(userData, 'Bandcamp downloads');
    fs.mkdirSync(dlRoot);
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      dialog.showMessageBox = async () => ({ response: 0 });
    }, dlRoot);
    assert.equal(await ui.evaluate(() => window.campamp.downloads.chooseFolder()), true);
    let dl = await ui.evaluate(() => window.campamp.downloads.state());
    assert.equal(dl.folder, dlRoot);
    assert.equal(dl.linked.length, 22, 'Sync kept a download link for every purchase');
    lib = await library();
    const onDiskBefore = (await ui.evaluate(() => window.campamp.local.state())).downloaded;
    const notOnDisk = Object.keys(lib.collection).filter((u) => !onDiskBefore[u]);
    const picks = [...notOnDisk.filter((u) => u.includes('/album/')).slice(0, 2), notOnDisk.find((u) => u.includes('/track/'))];
    await ui.evaluate(() => window.campamp.downloads.setFormat('wav'));
    // Pick them in Collection: Select, then click; Shift-click picks a range.
    await ui.click('.nav-item:has-text("Collection")');
    await ui.fill('.querybar .search-field input', '-is:downloaded');
    await ui.click('.querybar button:has-text("Select")');
    await ui.waitForSelector('.select-bar');
    const tiles = ui.locator('.grid .tile');
    assert.equal(await tiles.count(), notOnDisk.length);
    await tiles.nth(0).locator('.tile-select').click();
    await tiles.nth(3).locator('.tile-select').click({ modifiers: ['Shift'] });
    await ui.waitForSelector('.select-bar:has-text("4 picked")');
    await ui.click('.select-bar button:has-text("Clear")');
    for (const url of picks) await ui.click(`.tile[data-url="${url}"] .tile-select`);
    await ui.waitForSelector('.select-bar:has-text("3 picked")');
    snap('12b-picked');
    await ui.click('.page-header button:has-text("Download 3 picked")');
    await until(async () => (await ui.evaluate(() => window.campamp.downloads.state())).jobs.length === 3, 'three downloads queued');
    assert.equal(await ui.locator('.select-bar').count(), 0, 'picking ends once they are queued');
    await ui.click('.nav-item:has-text("Local files")');
    await ui.waitForSelector('.dl-job');
    dl = await until(async () => {
      const state = await ui.evaluate(() => window.campamp.downloads.state());
      return !state.running && state.jobs.every((j) => j.status === 'done' || j.status === 'failed') && state;
    }, 'downloads to finish', 120000);
    assert.deepEqual(dl.jobs.map((j) => j.error ?? j.status), ['done', 'done', 'done']);
    const downloadedJobs = dl.jobs;
    for (const url of picks) {
      const r = lib.releases[url];
      const folder = path.join(dlRoot, r.artist, r.kind === 'track' ? 'Tracks' : r.title);
      const wavs = fs.readdirSync(folder).filter((f) => f.endsWith('.wav'));
      assert.ok(wavs.length >= (r.kind === 'track' ? 1 : r.tracks.length), `${r.artist}/${r.title}: ${wavs.length} files`);
      if (r.kind === 'album') assert.ok(fs.existsSync(path.join(folder, 'cover.jpg')), 'cover art comes along');
    }
    assert.ok(!fs.existsSync(path.join(dlRoot, '.campamp-incoming')), 'no leftovers');

    // A zip with a file named to land outside its folder is refused whole (the fixture's MP3 zips are like that).
    const bad = notOnDisk.filter((u) => u.includes('/album/'))[2];
    await ui.evaluate(() => window.campamp.downloads.setFormat('mp3-320'));
    await ui.evaluate((url) => window.campamp.downloads.queue([url]), bad);
    const refusedJob = await until(async () => {
      const state = await ui.evaluate(() => window.campamp.downloads.state());
      return !state.running && state.jobs.find((j) => j.url === bad && j.status === 'failed');
    }, 'unsafe zip refused', 60000);
    assert.match(refusedJob.error, /outside its folder/);
    const badRelease = lib.releases[bad];
    assert.ok(!fs.existsSync(path.join(dlRoot, badRelease.artist, badRelease.title)), 'no folder left for it');
    for (const where of [userData, dlRoot, path.dirname(userData)]) assert.ok(!fs.existsSync(path.join(where, 'escape-test.txt')), 'nothing written outside');
    await ui.evaluate(() => window.campamp.downloads.setFormat('wav'));
    await until(async () => {
      const state = await ui.evaluate(() => window.campamp.local.state());
      return state.sources.some((s) => s.path === dlRoot) && picks.every((u) => state.downloaded[u]);
    }, 'downloads matched as on disk', 30000);
    await ui.waitForSelector('.dl-job.done >> nth=2');
    await ui.waitForSelector('.dl-job.failed');
    snap('13-downloads');
    await sleep(1500);
    assert.ok(!fs.readFileSync(path.join(userData, 'library.json'), 'utf8').includes('/download?'), 'download links stay out of the library (and its backups)');
    assert.ok(fs.readFileSync(path.join(userData, 'downloads.json'), 'utf8').includes('/download?'), 'they are kept in downloads.json');
    console.log('Downloaded:', downloadedJobs.map((j) => `${j.artist} - ${j.title} (${j.format})`).join(', '), '· refused an unsafe zip');

    // 10. A playlist from the collection; music you don't own is refused.
    await ui.click('.nav-item:has-text("Collection")');
    await ui.waitForSelector('.grid .tile');
    await ui.waitForSelector('.intro-card');
    snap('05b-collection');
    await ui.fill('.querybar .search-field input', 'type:album');
    await ui.click('.page-header button.primary');
    await ui.waitForSelector('.playlist-header');
    lib = await library();
    const owned = lib.playlists.find((p) => p.kind === 'playlist' && !p.bandcamp);
    assert.ok(owned && owned.entries.length > 0, 'playlist made from the collection');
    assert.ok(owned.entries.every((e) => lib.collection[e.releaseUrl]), 'playlist holds only owned releases');
    // The header counts tracks, and the running time is complete (no "at least").
    const tracks = owned.entries.reduce((n, e) => n + lib.releases[e.releaseUrl].tracks.length, 0);
    const header = await ui.locator('.playlist-info .subtle').first().textContent();
    assert.match(header, new RegExp(`^${tracks} tracks · \\d+:\\d\\d:\\d\\d`), `header: ${header}`);
    assert.doesNotMatch(header, /at least|not read/);
    console.log('Playlist header:', header);
    const wishUrl = Object.keys(lib.wishlist)[0];
    const refused = await ui.evaluate(
      ([id, url]) => window.campamp.library.saveRelease({ url, title: 'x' }, id),
      [owned.id, wishUrl]
    );
    assert.equal(refused.refused, 'not-owned');
    snap('06-playlist');

    // 11. A wishlist playlist with buy links; Buy opens the release in Dig.
    await ui.click('.nav-item:has-text("Wishlist")');
    await ui.waitForSelector('.grid .tile');
    snap('07-wishlist');
    await ui.click('.page-header button.primary');
    await ui.waitForSelector('.table-row.entry-cols.wish .buy-chip');
    snap('08-wishlist-playlist');
    const firstWish = (await library()).playlists.find((p) => p.kind === 'wishlist' && p.id !== 'dig-pile');
    await ui.click('.table-row.entry-cols.wish .buy-chip');
    await until(() => panelPage(new RegExp(firstWish.entries[0].releaseUrl.split('/').pop())), 'buy page in Dig');
    await ui.waitForSelector('.now-viewing .nv-actions .buy');
    snap('09-buy');
    const html = await ui.evaluate((id) => window.campamp.playlists.export(id, 'html'), firstWish.id);
    assert.equal((fs.readFileSync(html, 'utf8').match(/Buy on Bandcamp/g) ?? []).length, 9, 'a buy link per wishlist item');

    // 11b. Put a CampAmp playlist on Bandcamp: the checklist, then ticking it off.
    // The fixture's "Dancing & Crying" on Bandcamp holds tracks 1 and 3 of the first album in the collection.
    lib = await library();
    const albumUrl = Object.keys(lib.collection).find((u) => /\/album\/[^/]*-0$/.test(u));
    assert.ok(albumUrl);
    await ui.evaluate((url) => window.campamp.browser.navigate(url), albumUrl);
    await until(async () => (await library()).releases[albumUrl].tracks?.length, 'album tracks read');
    await ui.evaluate(([id, url]) => window.campamp.playlists.addMany(id, [url]), [dc, albumUrl]);
    const trackCount = (await library()).releases[albumUrl].tracks.length;
    const openDc = async () => {
      await ui.evaluate(() => {
        const button = [...document.querySelectorAll('.nav-item')].find((b) => b.textContent.includes('Dancing & Crying'));
        button.click();
      });
      await ui.waitForSelector('.playlist-header');
    };
    await openDc();
    await ui.click('.header-actions .button:has-text("On Bandcamp")');
    await ui.waitForSelector('.bc-panel .bc-row');
    assert.equal(await ui.locator('.bc-panel .bc-row').count(), trackCount, 'a checklist row per track of the album');
    assert.equal(await ui.locator('.bc-row.done').count(), 2, 'the two tracks on Bandcamp are ticked');
    await ui.click('.bc-steps button:has-text("Copy the list")');
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    assert.match(copied, new RegExp(`^Dancing & Crying: ${trackCount - 2} still to add on Bandcamp \\(2 already there\\)`));
    snap('10-checklist');

    // Untied, it can be tied again from the Bandcamp page itself.
    await ui.click('.bc-panel button:has-text("Untie")');
    await until(async () => !(await library()).playlists.find((p) => p.id === dc).bandcamp, 'untied');
    await ui.waitForSelector('.header-actions .button:has-text("Put on Bandcamp")');
    await ui.waitForSelector('.bc-steps button:has-text("Open my Bandcamp playlists")');
    await ui.click('.bc-steps button:has-text("Open my Bandcamp playlists")');
    const tab = await until(() => panelPage(/\/fan-user\/playlists$/), 'Playlists tab in Dig');
    await until(async () => (await tab.locator('.campamp-chip').count()) === 3, 'import chips on the Playlists tab');
    await ui.waitForSelector('.now-viewing.listing:has-text("Bandcamp playlists here")');
    snap('11-playlists-tab');
    await tab.click('a:has-text("Dancing & Crying")');
    await ui.waitForSelector('.nv-link select');
    assert.equal(await ui.locator('.nv-link select').inputValue(), dc, 'the playlist with the same name is picked');
    await ui.click('.nv-link button');
    await ui.waitForSelector(`.now-viewing:has-text("2 of ${trackCount} tracks")`);
    assert.equal((await library()).playlists.find((p) => p.id === dc).bandcamp.origin, 'copy');
    snap('12-checked-off');

    // 12. History and queue render.
    // (Menu shortcuts are native and do not reach the page through Playwright, so click.)
    await ui.click('.nav-item:has-text("History")');
    await ui.waitForSelector('.history-cols');
    await ui.click('.player-side .icon-button[title="Queue"]');
    await ui.waitForSelector('.queue-cols');

    await sleep(600);
    const stored = JSON.parse(fs.readFileSync(path.join(userData, 'library.json'), 'utf8'));
    assert.ok(stored.playlists[0].entries.length >= 1, 'library is written to disk');
    console.log(failed ? 'Smoke test finished with UI errors' : 'Smoke test passed');
  } finally {
    await app.close();
    server.kill();
  }
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
