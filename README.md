# CampAmp

A desktop companion for digging through Bandcamp: search and browse the real
bandcamp.com inside the app, see your Bandcamp collection and wishlist, build playlists from music you own
and wishlists with buy links for music you don't, filter
everything you've seen with a proper search language, listen in a good-looking
player, and buy through Bandcamp's own checkout without leaving the window.

CampAmp is built around one rule: **it is a browser for Bandcamp, not a scraper.**
Bandcamp has no public API and blocks automated access, so CampAmp never makes
requests of its own in bulk. Everything it knows comes from pages you open in its
Bandcamp panel, read the way a browser extension would.

![Collection: owned releases, some with files on disk, one playing from its file](docs/screenshots/collection.png)

| | |
| --- | --- |
| ![Dig: Bandcamp search results with CampAmp's save chips and the dig session list](docs/screenshots/dig.png) | ![First-run setup: sign in on Bandcamp's own page](docs/screenshots/setup.png) |
| **Dig** Bandcamp with save chips and a session list | **First-run setup** signs you in and runs the first sync |
| ![Local files: watched folders and the Apple Music library, matched to Bandcamp](docs/screenshots/local-files.png) | |
| **Local files** match your downloads to Bandcamp | |

*Screenshots use CampAmp's made-up test pages, not real Bandcamp releases.*

## Install

Download the latest build from
[Releases](https://github.com/sparkly-quasar/CampAmp/releases). There is a Mac
build for Apple Silicon (M1 and later); on Windows, Linux or an Intel Mac, build
it from source (see [Development](#development)).

**CampAmp isn't code-signed or notarized by Apple yet**, so macOS won't open it
with a plain double-click the first time. To install:

1. Open the `.dmg` and drag **CampAmp** into **Applications**.
2. Open CampAmp from Applications. macOS says it can't verify the app; click
   **Done** (or **OK**), not Move to Trash.
3. Open **System Settings → Privacy & Security**, scroll down to the message
   about CampAmp, and click **Open Anyway**. Confirm with your password or
   Touch ID.
4. Open CampAmp again and click **Open**. From now on it opens normally.

If macOS instead says the app **"is damaged and can't be opened"**, the download
was quarantined more strictly. After dragging it to Applications, run this
once in Terminal, then open it as usual:

```sh
xattr -dr com.apple.quarantine /Applications/CampAmp.app
```

That only removes the "downloaded from the internet" flag from CampAmp itself.
Only do this for a copy you downloaded from this repository's Releases page.

### Updates

From 0.1.1 on, CampAmp asks GitHub for a newer release each time it starts. If
there is one, choose **Install and Restart**: CampAmp downloads the release's
Mac `.zip`, checks it against the SHA-256 checksum GitHub published for it and
checks that the app inside is a validly signed CampAmp of that version, then
replaces itself and relaunches. You can also pick **Later** or **Skip This
Version**. To update this way, CampAmp has to be in Applications (or another
folder you can write to), not running from the disk image. *File → Check for
Updates…* checks any time, and *File → Check for Updates on Launch* turns the
check off. The check only reads this repository's public release list; nothing
about you or your library is sent.

**Updating from 0.1.0:** 0.1.0 has no updater, so install 0.1.1 by hand once
(the steps above). Later versions arrive on their own.

## Features

- **Dig**: bandcamp.com in a panel with its own address bar. Type words to search
  Bandcamp, or paste any Bandcamp link. Sign-in and checkout happen on Bandcamp's
  own pages, and the session is remembered.
- **Save chips on listing pages**: search results, Discover, tag and fan pages get
  a small `+ Dig Pile` chip and a `⋯` menu (add to any playlist) on every release.
  Releases already saved say *In CampAmp*. Releases you've opened say *Seen* and,
  with **Fade seen** on, fade out so you don't dig the same record twice.
- **Now viewing**: on a release page, the bar above shows artwork, tracks,
  running time, year, label, location, price and tags, with Play, Save, Playlist
  and **Buy** (scrolls Bandcamp's page to its buy button).
- **Dig session**: every release from every page you visit this session is
  collected in a side list, so you can page through ten pages of search results
  and then filter the lot together (hides seen ones by default).
- **Collection and Wishlist**: link your Bandcamp fan account (open your own
  fan page in Dig and click *It's mine, link it*, or type your username) and
  press **Sync**. CampAmp opens your collection and wishlist pages in the visible
  panel and loads them the way scrolling would, then lists everything you own
  and everything you've wishlisted, with the tag cloud and search language.
  Releases that disappear from Bandcamp are only dropped after a sync that
  loaded the whole page. *Play all* and *Shuffle* play what the search is
  showing, and a short card (until you close it) says what the page is for.
- **First-run setup**: a short wizard signs you in on Bandcamp's own page,
  fills in your username from the signed-in account, and runs the first sync.
  *File → Run Setup Again…* brings it back.
- **Check on launch**: each time CampAmp starts (at most every 30 minutes), it
  opens the first page of your collection and wishlist out of sight, two page
  loads with no scrolling, and adds anything new. Bandcamp lists the newest
  first, so new purchases show up without a full sync. It only adds; a full
  Sync is what notices items that left. Turn it off with *Check on launch* in
  Collection, or run it any time from *File → Check Bandcamp for New Items*.
- **Local files**: point CampAmp at the folders your music lives in (it keeps
  watching them), and on a Mac, connect the Apple Music library too. It reads
  tags only, never changing a file, and matches files to your Bandcamp releases:
  albums by album title plus artist (or the `artist.bandcamp.com` address
  Bandcamp writes in a download's comment), single tracks by title plus artist.
  Files without tags fall back to Bandcamp's download naming, `Artist - Album -
  01 Title`. Matched releases get an *On disk* badge, `is:downloaded` works in
  every search, and they play from your file at full quality (FLAC, WAV, MP3,
  AAC; for formats the player can't decode, like AIFF, Bandcamp's preview plays
  instead). Online-only cloud files (Dropbox, iCloud) are matched by name, so
  nothing is downloaded just to read tags. The Apple Music library is read
  through Apple's own read-only iTunesLibrary framework; a packaged Mac build
  asks permission the first time.
- **Download what you bought**: Bandcamp downloads, all in one folder, sorted
  as `Artist/Album` (single tracks in `Artist/Tracks`). In Local files, pick the
  folder (`Music/CampAmp` to start with) and the format (FLAC, AIFF, WAV, ALAC,
  MP3 320 or V0, AAC, Ogg), then *Download N owned, not on disk*. In
  Collection, press **Select** to pick releases (click to pick, Shift-click to
  pick everything in between, Cmd/Ctrl+A for all shown, *Pick the N not on
  disk*), then *Download N picked*; picks survive changing the search, and
  *Play* and *Make playlist* work on them too. Without picks, *Download* takes
  whatever the search is showing. A release's menu has *Download from
  Bandcamp*, and *File → Download My Collection…* does the lot.
  It works the way you would by hand: your collection page on Bandcamp has a
  download link per purchase (Sync keeps them, so sign in first), and for each
  release CampAmp opens that download page out of sight, picks the format, waits
  while Bandcamp encodes it (its file link answers 503 until then), saves it
  through your own sign-in, and unzips it. One release at a time, with a short
  pause between that grows if Bandcamp asks for a slower pace (429); you can
  stop any time. A file that comes back as a web page or too small to be music
  is tried once more. An account whose email address Bandcamp hasn't verified
  gets no downloads, and CampAmp says so. The folder is watched like any other, so downloads show up *On
  disk*, play from the file and go into DJ exports straight away. If Bandcamp
  doesn't offer the format you picked, the closest one comes instead (lossless
  for lossless). CampAmp only adds files: a file already there with the same
  name and size is left alone, and a different one with that name gets
  `(2)` added. A zip holding a file named to land outside its folder (`../`) is
  refused whole. The download links are kept in `downloads.json`, not in the
  library, so backups don't carry them (anyone with one can download that
  purchase), and unlinking your fan page forgets them.
- **Playlists are for music you own.** CampAmp refuses to add something that
  isn't in your collection to a playlist (a single track counts as owned when you
  own its album). Filter your collection and click *Make playlist from these*.
- **Playlists on Bandcamp.** Bandcamp has its own playlists (tracks you own,
  shareable by link once public), but builds and edits them only in its phone
  app. CampAmp reads them and helps you make them:
  - *Bring them in.* Sync also reads your Playlists tab on Bandcamp and imports
    each playlist on it (*File → Import My Bandcamp Playlists* does just that).
    On any Bandcamp playlist page in Dig, *Import to CampAmp* does one, and a
    `↓ CampAmp` chip sits next to every playlist link. A playlist imported this
    way follows Bandcamp's: reading it again brings over changes made in the app.
  - *Put one on Bandcamp.* On a CampAmp playlist, *Put on Bandcamp* gives the
    steps and a checklist (whole releases spelled out track by track, since
    Bandcamp's playlists hold tracks), with *Copy the list* to have it on your
    phone. Open the finished playlist in Dig and pick the CampAmp playlist in the
    bar (a playlist with the same name is picked for you): its tracks get ticked
    off, and again each time you reload it after adding more.
  - Bandcamp's page holds only the first part of a long playlist. To get the
    rest, CampAmp scrolls the playlist in the Dig panel, the way you would, and
    keeps what the page loads (a progress bar shows how far it is). It makes no
    requests of its own. If it stops short, it says how many tracks it got.
- **Playlist sizes count tracks.** The header and sidebar give a playlist's
  length in tracks and its running time. Sync reads the track lists of your
  collection, so those numbers are real; until a release's track list has been
  read, the header says so and gives the time as "at least".
- **Wishlists are for music you don't own yet.** The Dig Pile is the default
  one, and you can make as many as you like (or one straight from your synced
  Bandcamp wishlist). Every row has a **Buy** button that opens Bandcamp's
  checkout in the panel, the header totals prices per currency, and once you've
  bought something, *Clear owned* takes it off. Export a wishlist as an **HTML
  shopping list** with a buy link per release.
- **Playlists and wishlists** hold whole releases or single tracks, reorder by
  drag and drop, and rename by double-click.
- **Player**: Bandcamp's streams (128 kbps; for music you own, when you're
  signed in, the better MP3 V0 stream Bandcamp gives owners, falling back to
  128 kbps if that won't play), with queue, shuffle, repeat,
  seek, volume and OS media keys. Playing something you saved earlier reads its
  page again in the background (one page, on your click) because Bandcamp's
  stream links expire.
- **Export for DJ software**: on a playlist, *Export → For DJ Software* writes
  an M3U8 of the music files on this computer that CampAmp matched to its
  tracks (see Local files), which Rekordbox, Serato and Traktor import as a
  playlist. Tracks with no file yet are listed when you export, and as comments
  at the end of the file, so you know what to download.
- **Export**: CSV (spreadsheets, with prices), M3U8 (Bandcamp links with
  `#EXTINF` lines), a plain text list (wishlists add a `Buy:` link per line), an
  HTML shopping list, and CampAmp JSON that imports back in. **Back up** writes
  the whole library, collection and wishlist included; **Import** reads a
  playlist or a backup. Imported playlists become wishlists unless you own
  everything in them.
- **History** of every release you've opened.

### Search language

Used by the library, playlists, history and the dig session.

| Query | Means |
| --- | --- |
| `dub techno` | all words, in title, artist, label, tags or location |
| `"night drive"` | exact phrase |
| `-ambient` | leave out |
| `tag:techno` / `-tag:minimal` | tag contains these words, or doesn't |
| `tag:dub\|ambient` | either tag |
| `artist:` `label:` `title:` `loc:` | search one field |
| `year:2021` `year:2018-2021` `year:>2020` | release year |
| `price:<5` `is:nyp` `is:free` | price |
| `type:album` `type:track` | release type |
| `is:owned` `-is:owned` | in your Bandcamp collection, or not |
| `is:wishlist` | on your Bandcamp wishlist |
| `is:downloaded` `-is:downloaded` | has music files on this computer, or not |
| `-is:seen` `is:saved` | your history |

Click a tag in the tag cloud to require it; Alt-click (or Shift-click) to exclude it.

### Shortcuts

Space play/pause · Ctrl/Cmd+1-5 Dig, Collection, Wishlist, History, Queue · Ctrl/Cmd+L search
Bandcamp · Ctrl/Cmd+Alt+Left/Right previous/next · media keys.

## Development

Needs Node 20 or later.

```sh
npm install
npm run dev          # app with hot reload, against bandcamp.com
npm test             # unit tests (search language, sanitizing, export/import, library rules)
npm run typecheck
```

### Working without bandcamp.com

`scripts/fixture-server.mjs` serves made-up releases on local pages shaped like
Bandcamp's (search results, Discover-style grids, release pages with
`data-tralbum`), plus a made-up fan page (`/fan-user`, with a collection and a
wishlist that load in batches as you scroll), with generated artwork and test
tones. Unpackaged builds point
the panel at it when `CAMPAMP_FIXTURES` is set:

```sh
npm run fixtures &           # http://127.0.0.1:4876
npm run dev:fixtures
```

End-to-end smoke test (uses Playwright's Electron support; `npm i -D playwright`
if you don't have it, and `xvfb-run -a` on a Linux machine without a display):

```sh
npm run build:fixtures
npm run smoke                # SHOTS=./shots npm run smoke also saves screenshots
```

### Packaging

```sh
npm run dist:mac            # .dmg and .zip, signed with your Developer ID
npm run dist:mac:unsigned   # .dmg and .zip with an ad-hoc signature, for releases without a Developer ID
npm run dist:win            # NSIS installer
npm run dist:linux          # AppImage and .deb
```

Installers land in `release/`. To release, bump the version in
`package.json`, add `docs/release-notes-<version>.md`, and push a tag
`v<version>`: GitHub Actions builds the Apple Silicon app on a Mac runner and
drafts a pre-release with the `.dmg`, the `.zip` and their checksums. Publish
the draft to make it visible to CampAmp's updater. Releases so far use `dist:mac:unsigned`: an
ad-hoc signature (and no hardened runtime, which an ad-hoc signature can't
satisfy) gets the normal "Open Anyway" path in macOS instead of "damaged". For a public release you will want code signing
(an Apple Developer ID with notarization, and a Windows code-signing
certificate), or macOS and Windows will warn people away from the app. The icon
is drawn by `scripts/make-icon.py`.

## How it's put together

```
src/main/           Electron main process
  index.ts            window, menus, IPC (every message is checked)
  bandcamp.ts         the Bandcamp panel, checkout popups, background page reader
  store.ts            library.json in the user-data folder (atomic writes)
  local.ts            music files on this computer: watched folders, Apple Music, the campamp-local:// player URLs
  updater.ts          checks GitHub releases on launch; on a Mac, downloads, verifies and swaps in the new app
  downloads.ts        downloads your purchases one at a time and unzips them into Artist/Album folders
src/preload/
  index.ts            the typed bridge for CampAmp's own UI (window.campamp)
  bandcamp.ts         runs in Bandcamp pages: reads release and fan-page data,
                      adds the chips, loads fan pages during a sync
src/renderer/       React UI (sidebar, Dig, library, playlists, player)
src/shared/         types, search language, sanitizing, export formats,
                      Bandcamp playlists (bcplaylist.ts), download pages and file names (downloads.ts)
scripts/            fixture server, smoke test, icon generator
tests/              unit tests (node --test)
```

Security notes: the Bandcamp panel and CampAmp's UI are separate, sandboxed and
context-isolated; the panel's script has no Node access and its reports are
re-validated in the main process (only `https` release URLs and Bandcamp's
`bcbits.com` CDN for images and audio). Bandcamp's pages never see CampAmp's
API. Payment details are only ever typed into Bandcamp's or PayPal's own pages.

## Known limits

- **Untested against the live site so far.** The page reading targets
  Bandcamp's long-standing release-page data (`data-tralbum`, JSON-LD), its
  search result markup, and, for Discover and everything else, any link to an
  `/album/` or `/track/` page. Fan pages are read from their embedded page data
  with the item grid as a fallback. If Bandcamp changes its markup, chips or details
  may go missing until `src/preload/bandcamp.ts` is updated.
- **Sync while signed in.** Bandcamp only shows hidden and private items on
  your own fan page when you're signed in, so sign in in the panel before
  syncing. Very large collections and long playlists take a while, since they
  load at scrolling speed.
- **Bandcamp playlists are read-only from here.** As of late 2026 Bandcamp
  has no way to build or edit a playlist on the web, so CampAmp can't make one
  for you; it gives you the checklist and checks the result.
- **Bot protection.** Bandcamp shows a JavaScript challenge to some traffic. In
  the panel that is just a page you pass like in any browser; the background page
  reader can't show it, so playing a saved release may then fail until you open
  it in Dig once.
- **Downloads are untested against the live site too.** They read Bandcamp's
  collection page (`redownload_urls`, and each item's `.redownload-item` link)
  and download page (`digital_items`), and wait out encoding (503), the same
  way [Batchcamp](https://github.com/hyphmongo/batchcamp), a Firefox and
  Chrome extension that bulk-downloads Bandcamp purchases, does; but none of
  it could be checked against bandcamp.com from here. If downloads fail with "the
  download page didn't open", open your collection in Dig signed in and try
  one; if that works by hand, `src/shared/downloads.ts` needs updating. The
  queue doesn't survive quitting CampAmp: press Download again and it picks up
  what still isn't on disk.
- **Streams, unless it's on disk.** Playback of music with no file on this computer uses the streams the website plays;
  tracks the artist hasn't made streamable are skipped, with a message saying
  so. If no track of a release plays, the message says Bandcamp's page gave
  CampAmp no streams: open the release in Dig and press Play there to check. Plays in CampAmp may not
  count in an artist's Bandcamp play stats.
- **Not affiliated with Bandcamp.** Before a public release, check the name and
  any artwork against Bandcamp's trademark guidelines.

## Roadmap

- BPM and key analysis (on previews or on purchased downloads)
- Rekordbox XML / Traktor NML export, to carry more than a track list (with BPM, key and cues once there are any)
- Notes and ratings on releases; smart playlists from saved queries
