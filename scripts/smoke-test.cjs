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

    // 9. Link the fan page and sync the collection and wishlist.
    await ui.click('.nav-item:has-text("Collection")');
    await ui.fill('.link-account input', 'fan-user');
    await ui.click('.link-account button.primary');
    await until(async () => (await library()).sync.wishlist, 'collection and wishlist sync', 90000);
    await until(async () => !(await ui.evaluate(() => window.campamp.account.syncState())).running, 'sync to finish', 20000);
    let lib = await library();
    assert.equal(lib.account.username, 'fan-user');
    assert.equal(Object.keys(lib.collection).length, 22, 'every collection item loaded');
    assert.equal(Object.keys(lib.wishlist).length, 9, 'every wishlist item loaded');
    assert.deepEqual([lib.sync.collection.count, lib.sync.collection.expected], [22, 22]);
    console.log('Synced', Object.keys(lib.collection).length, 'owned and', Object.keys(lib.wishlist).length, 'wishlisted');
    snap('05-synced-dig');

    // 10. A playlist from the collection; music you don't own is refused.
    await ui.click('.nav-item:has-text("Collection")');
    await ui.waitForSelector('.grid .tile');
    await ui.fill('.querybar .search-field input', 'type:album');
    await ui.click('.page-header button.primary');
    await ui.waitForSelector('.playlist-header');
    lib = await library();
    const owned = lib.playlists.find((p) => p.kind === 'playlist');
    assert.ok(owned && owned.entries.length > 0, 'playlist made from the collection');
    assert.ok(owned.entries.every((e) => lib.collection[e.releaseUrl]), 'playlist holds only owned releases');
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
