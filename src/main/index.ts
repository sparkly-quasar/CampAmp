import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { BANDCAMP_PARTITION, BackgroundReader, BandcampPanel, configureBandcampSession, isBandcampApi, watchPageAnswers } from './bandcamp.ts';
import { LibraryStore } from './store.ts';
import { LOCAL_SCHEME, LocalLibrary } from './local.ts';
import { Updater } from './updater.ts';
import { Downloader } from './downloads.ts';
import { fanDownloadLinks, formatLabel, isDownloadFormat, sanitizeDownloadPage, type FanDownloadLink } from '../shared/downloads.ts';
import { extensionOf } from '../shared/local.ts';
import { exportPlaylist, parseImport, toLibraryJson } from '../shared/export.ts';
import { djTracks, toDjM3u8 } from '../shared/djexport.ts';
import { fanTrackLists, type FanTrackList } from '../shared/fantracks.ts';
import {
  bandcampPlaylistUrl,
  mergePlaylistTracks,
  playlistOwner,
  playlistTrackFromJson,
  playlistsTabUrl,
  sanitizeBandcampPlaylist,
  sanitizePlaylistLinks,
  sanitizePlaylistTracks,
  tracksInPlayerJson
} from '../shared/bcplaylist.ts';
import {
  canonicalReleaseUrl,
  cleanUsername,
  fanPageUrl,
  isWebUrl,
  releaseFromCard,
  sanitizeCard,
  sanitizeRelease,
  sanitizeReport,
  type SanitizeOptions
} from '../shared/sanitize.ts';
import {
  DIG_PILE_ID,
  type BandcampPlaylist,
  type BandcampPlaylistTrack,
  type ExportFormat,
  type CardStatus,
  type FanCard,
  type FanTab,
  type PageReport,
  type PlaylistEntry,
  type PlaylistKind,
  type Rect,
  type Release,
  type SaveResult,
  type SyncState
} from '../shared/types.ts';

// Local test pages (scripts/fixture-server.mjs) stand in for Bandcamp only in
// unpackaged development builds.
const fixtureOrigin = !app.isPackaged ? process.env.CAMPAMP_FIXTURES : undefined;
const sanitizeOptions: SanitizeOptions = { devOrigins: fixtureOrigin ? [fixtureOrigin] : [] };
const START_URL = fixtureOrigin ? `${fixtureOrigin}/` : 'https://bandcamp.com/discover';
const BANDCAMP_ORIGIN = fixtureOrigin ?? 'https://bandcamp.com';
const searchUrl = (q: string) => `${BANDCAMP_ORIGIN}/search?q=${encodeURIComponent(q)}`;

if (process.env.CAMPAMP_USER_DATA && !app.isPackaged) app.setPath('userData', process.env.CAMPAMP_USER_DATA);

// Matched music files on this computer reach the player through this scheme, on
// CampAmp's own window only (the Bandcamp panel's session never has it).
protocol.registerSchemesAsPrivileged([
  { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }
]);

const STREAM_TTL_MS = 20 * 60 * 1000;

let mainWindow: BrowserWindow | undefined;
let panel: BandcampPanel | undefined;
let reader: BackgroundReader | undefined;
let store: LibraryStore;
let local: LocalLibrary;
let updater: Updater;
let downloader: Downloader;
let lastReport: PageReport | undefined;
let lastSeenUrl: string | undefined;
/** A release to show Bandcamp's buy button for once its page has loaded. */
let pendingBuy: string | undefined;
/** Release details with stream links from pages read this session. */
const pageCache = new Map<string, { release: Release; at: number }>();

const preloadPath = (name: string) => path.join(__dirname, '../preload', `${name}.js`);

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.focus();
});

function fromMainWindow(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return !!mainWindow && event.sender === mainWindow.webContents && event.senderFrame === mainWindow.webContents.mainFrame;
}

function fromBandcamp(event: IpcMainInvokeEvent | IpcMainEvent): 'visible' | 'background' | undefined {
  if (panel && event.sender === panel.contents) return 'visible';
  if (reader?.contents && event.sender === reader.contents) return 'background';
  return undefined;
}

/** Register a handler for CampAmp's own window; calls from anywhere else are refused. */
function handle(channel: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!fromMainWindow(event)) throw new Error('Refused');
    return fn(...args);
  });
}

function sendToUi(channel: string, value: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value);
}

function toRelease(input: unknown): Release | undefined {
  const release = sanitizeRelease(input, sanitizeOptions);
  if (release) return release;
  const card = sanitizeCard(input, sanitizeOptions);
  return card ? releaseFromCard(card) : undefined;
}

/** Best known details for a release: this session's page reads first, then the library. */
function bestRelease(url: string, fallback?: Release): Release | undefined {
  return pageCache.get(url)?.release ?? store.get().releases[url] ?? fallback;
}

function cleanTracks(raw: unknown): PlaylistEntry['track'][] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tracks = sanitizeRelease({ url: 'https://x.bandcamp.com/album/x', title: 'x', tracks: raw }, sanitizeOptions)?.tracks;
  return tracks?.map((t) => ({ title: t.title, trackNum: t.trackNum, url: t.url, duration: t.duration }));
}

/** Save to a playlist (owned music) or wishlist (the rest); the Dig Pile when none is named. */
function saveRelease(release: Release, playlistId?: string, tracks?: PlaylistEntry['track'][]): SaveResult {
  const target = playlistId ?? (store.kindFor(bestRelease(release.url, release) ?? release) === 'playlist' ? undefined : DIG_PILE_ID);
  if (!target) return { added: 0, refused: 'owned' };
  return store.addToPlaylist(target, bestRelease(release.url, release) ?? release, tracks);
}

function notice(message: string): void {
  sendToUi('app:notice', message);
}

function explainRefusal(result: SaveResult, release: Release): void {
  if (result.refused === 'not-owned') notice(`Playlists are for music you own. "${release.title}" can go on a wishlist instead.`);
  else if (result.refused === 'owned') notice(`You already own "${release.title}". Add it to a playlist instead.`);
}

function rememberPage(release: Release): void {
  pageCache.set(release.url, { release, at: Date.now() });
  if (pageCache.size > 300) pageCache.delete(pageCache.keys().next().value!);
  store.upsertRelease(release);
}

// ---------- menus ----------

function newListName(kind: PlaylistKind): string {
  const count = store.get().playlists.filter((p) => p.kind === kind).length + 1;
  return kind === 'wishlist' ? `Wishlist ${count}` : `Playlist ${count}`;
}

/** Native menu of playlists (or wishlists); resolves to the chosen id, or a new list's. */
async function choosePlaylist(kind: PlaylistKind): Promise<string | undefined> {
  if (!mainWindow) return undefined;
  return new Promise((resolve) => {
    let chosen: string | undefined;
    const items: Electron.MenuItemConstructorOptions[] = store
      .get()
      .playlists.filter((p) => p.kind === kind)
      .map((p) => ({ label: p.name, click: () => (chosen = p.id) }));
    if (items.length) items.push({ type: 'separator' });
    items.push({
      label: kind === 'wishlist' ? 'New Wishlist' : 'New Playlist',
      click: () => (chosen = store.createPlaylist(newListName(kind), kind).id)
    });
    Menu.buildFromTemplate(items).popup({ window: mainWindow, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
}

function addTo(release: Release, playlistId: string, tracks?: PlaylistEntry['track'][]): void {
  const result = saveRelease(release, playlistId, tracks);
  if (result.refused) explainRefusal(result, release);
  else if (result.added) notice(`Added "${tracks?.[0]?.title ?? release.title}" to ${store.playlist(playlistId)?.name}`);
  else notice(`Already in ${store.playlist(playlistId)?.name}`);
}

function openForBuying(url: string): void {
  pendingBuy = url;
  panel?.navigate(url);
  sendToUi('app:navigate', 'dig');
}

async function releaseMenu(release: Release): Promise<void> {
  if (!mainWindow) return;
  const kind = store.kindFor(bestRelease(release.url, release) ?? release);
  const owned = kind === 'playlist';
  const lists = store.get().playlists.filter((p) => p.kind === kind);
  const listItems = (tracks?: PlaylistEntry['track'][]): Electron.MenuItemConstructorOptions[] => [
    ...lists.map((p) => ({ label: p.name, click: () => addTo(release, p.id, tracks) })),
    ...(lists.length ? [{ type: 'separator' as const }] : []),
    {
      label: owned ? 'New Playlist' : 'New Wishlist',
      click: () => addTo(release, store.createPlaylist(newListName(kind), kind).id, tracks)
    }
  ];
  const items: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Open in Dig',
      click: () => {
        panel?.navigate(release.url);
        sendToUi('app:navigate', 'dig');
      }
    },
    { label: owned ? 'Add to Playlist' : 'Add to Wishlist', submenu: listItems() }
  ];
  const tracks = bestRelease(release.url, release)?.tracks;
  if (owned && tracks && tracks.length > 1) {
    items.push({
      label: 'Add One Track to Playlist',
      submenu: tracks.slice(0, 60).map((t) => ({
        label: t.title,
        submenu: listItems([{ title: t.title, trackNum: t.trackNum, url: t.url, duration: t.duration }])
      }))
    });
  }
  if (!owned) items.push({ label: 'Buy on Bandcamp', click: () => openForBuying(release.url) });
  const onDisk = local?.firstPath(release.url);
  if (!onDisk && store.get().collection[release.url]) {
    items.push({ label: 'Download from Bandcamp', click: () => void queueDownloads([release.url]) });
  }
  if (onDisk) {
    items.push({
      label: process.platform === 'darwin' ? 'Show File in Finder' : 'Show File in Folder',
      click: () => shell.showItemInFolder(onDisk)
    });
  }
  items.push(
    { type: 'separator' },
    { label: 'Open in Browser', click: () => void shell.openExternal(release.url) },
    { label: 'Copy Link', click: () => clipboard.writeText(release.url) }
  );
  if (store.isSaved(release.url)) {
    items.push({ type: 'separator' }, { label: 'Remove from All Lists', click: () => store.removeRelease(release.url) });
  }
  Menu.buildFromTemplate(items).popup({ window: mainWindow });
}

// ---------- syncing your Bandcamp collection and wishlist ----------

let syncState: SyncState = { running: false, loaded: 0 };
let syncAbort: (() => void) | undefined;
let syncWaiter: ((progress: { loaded: number; expected?: number; done: boolean }) => void) | undefined;
/** Track lists a sync has found for items it hasn't stored yet. */
let syncTrackLists: FanTrackList[] | undefined;
/** The newest full item list a fan-page report gave for each tab during a sync. */
const syncItems: Partial<Record<FanTab, FanCard[]>> = {};

function setSync(next: Partial<SyncState>): void {
  syncState = { ...syncState, ...next };
  sendToUi('sync:state', syncState);
}

/**
 * Opens your fan page in the visible Bandcamp panel and lets its script press
 * "view all" and scroll until every item has loaded, tab by tab.
 */
async function syncFanPage(tabs: FanTab[]): Promise<void> {
  const username = store.get().account?.username;
  if (!username || !panel || syncState.running) return;
  sendToUi('app:navigate', 'dig');
  let stopped = false;
  syncAbort = () => {
    stopped = true;
    panel?.contents.send('campamp:sync-stop');
    syncWaiter?.({ loaded: syncState.loaded, done: true });
  };
  const summary: string[] = [];
  try {
    for (const tab of tabs) {
      if (stopped) break;
      setSync({ running: true, tab, loaded: 0, expected: undefined, result: undefined });
      delete syncItems[tab];
      // As the page scrolls, its scripts fetch the next items with their track lists: keep those.
      const canonical = (u: unknown) => canonicalReleaseUrl(u, undefined, sanitizeOptions);
      // Kept until the sync stores the items they belong to.
      const trackLists: FanTrackList[] = [];
      syncTrackLists = trackLists;
      const stopWatching =
        tab === 'collection'
          ? watchPageAnswers(
              panel.contents,
              (u) => isBandcampApi(u, /collection_items/, fixtureOrigin),
              (json) => {
                if (!lastReport?.fan?.ownPage) return;
                trackLists.push(...fanTrackLists(json, undefined, canonical));
                downloader.setLinks(fanDownloadLinks(json, canonical));
              }
            )
          : () => undefined;
      await panel.contents.loadURL(fanPageUrl(username, tab, BANDCAMP_ORIGIN)).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 1200));
      if (stopped) break;
      const progress = await new Promise<{ loaded: number; expected?: number; done: boolean }>((resolve) => {
        const timeout = setTimeout(() => resolve({ loaded: syncState.loaded, expected: syncState.expected, done: true }), 15 * 60 * 1000);
        syncWaiter = (p) => {
          if (p.done) {
            clearTimeout(timeout);
            resolve(p);
          }
        };
        panel?.contents.send('campamp:sync-start');
      });
      syncWaiter = undefined;
      stopWatching();
      const items = syncItems[tab] ?? [];
      // Only a run that loaded Bandcamp's full count may drop items that are gone.
      const complete = !stopped && progress.expected !== undefined && items.length >= progress.expected;
      store.recordFanItems(tab, items, { complete, expected: progress.expected });
      syncTrackLists = undefined;
      if (trackLists.length) applyFanTrackLists(trackLists);
      const label = tab === 'collection' ? 'in your collection' : 'on your wishlist';
      summary.push(
        progress.expected !== undefined && items.length < progress.expected
          ? `${items.length} of ${progress.expected} ${label}`
          : `${items.length} ${label}`
      );
    }
    if (!stopped && tabs.includes('collection')) {
      setSync({ running: true, tab: undefined, loaded: 0, expected: undefined });
      const playlists = await syncBandcampPlaylists().catch(() => undefined);
      if (playlists) summary.push(playlists);
    }
  } finally {
    syncAbort = undefined;
    setSync({
      running: false,
      result: stopped ? `Sync stopped: ${summary.join(', ') || 'nothing loaded'}` : `Synced: ${summary.join(', ')}`
    });
  }
}

// ---------- playlists on Bandcamp ----------

function importBandcamp(bc: BandcampPlaylist): string {
  const { playlist, created } = store.importBandcampPlaylist(bc);
  const part = bc.complete ? '' : ` (only ${bc.tracks.length} of its ${bc.totalCount ?? ''} tracks loaded: open it in Dig and import again for the rest)`;
  if (playlist.bandcamp?.origin === 'copy') notice(`Checked "${playlist.name}" against Bandcamp${part}`);
  else notice(`${created ? 'Imported' : 'Updated'} "${playlist.name}" from Bandcamp${part}`);
  return playlist.id;
}

// ---------- loading every track of a long Bandcamp playlist ----------

/** Tracks of the playlist being loaded in the panel, from each place they show up. */
interface PlaylistLoad {
  url: string;
  latest?: BandcampPlaylist;
  fromPage: BandcampPlaylistTrack[];
  fromPlayer: BandcampPlaylistTrack[];
  fromLinks: BandcampPlaylistTrack[];
  playerDone: boolean;
}
let playlistLoad: PlaylistLoad | undefined;

/**
 * Bandcamp's page holds only the first part of a long playlist; the rest loads
 * as you scroll. So this opens the playlist in Dig and scrolls it to the end, at
 * reading pace, like a sync. The tracks come from what the page itself loads:
 * the answers its player gets (read the way the browser's developer tools show
 * them) and the track links it adds. CampAmp sends no requests of its own.
 */
async function loadFullPlaylist(url: string, withinSync = false): Promise<BandcampPlaylist | undefined> {
  if (!panel || (syncState.running && !withinSync) || playlistLoad) return undefined;
  const contents = panel.contents;
  const state: PlaylistLoad = { url, fromPage: [], fromPlayer: [], fromLinks: [], playerDone: false };
  playlistLoad = state;
  const playerDone = () => state.playerDone;
  const previousSync = syncState;
  let stopped = false;
  const previousAbort = syncAbort;
  syncAbort = () => {
    stopped = true;
    previousAbort?.();
  };

  const canonical = (u: unknown) => canonicalReleaseUrl(u, undefined, sanitizeOptions);
  const stopWatching = watchPageAnswers(
    contents,
    (u) => isBandcampApi(u, /player|playlist/, fixtureOrigin),
    (json) => {
      const found = tracksInPlayerJson(json);
      if (!found) return;
      state.fromPlayer.push(...sanitizePlaylistTracks(found.tracks.map((t) => playlistTrackFromJson(t, canonical)), sanitizeOptions));
      if (!found.nextCursor) state.playerDone = true;
    }
  );
  try {
    sendToUi('app:navigate', 'dig');
    if (bandcampPlaylistUrl(contents.getURL(), sanitizeOptions) !== url) await contents.loadURL(url).catch(() => undefined);
    const merged = () => mergePlaylistTracks(state.fromPage, state.fromPlayer, state.fromLinks);
    // The page reports as it loads (see the page-report handler), so read it fresh each time.
    const current = (): BandcampPlaylist | undefined => state.latest;
    for (let i = 0; i < 40 && !current() && !stopped; i++) await new Promise((r) => setTimeout(r, 250));
    const first = current();
    if (!first) return undefined;
    const total = first.totalCount;
    setSync({ running: true, tab: undefined, playlist: first.title, loaded: merged().length, expected: total, result: undefined });
    if (!first.complete) {
      contents.send('campamp:playlist-load-start');
      const started = Date.now();
      let last = -1;
      let still = 0;
      while (!stopped && Date.now() - started < 15 * 60 * 1000) {
        await new Promise((r) => setTimeout(r, 1000));
        const count = merged().length;
        setSync({ loaded: count });
        if (total !== undefined && count >= total) break;
        still = count === last ? still + 1 : 0;
        last = count;
        // Nothing new for a while: the page has shown all it will.
        if (still >= (playerDone() ? 3 : 12)) break;
      }
      contents.send('campamp:sync-stop');
    }
    const tracks = merged();
    const latest = current() ?? first;
    return { ...latest, tracks, complete: total !== undefined ? tracks.length >= total : latest.complete || playerDone() };
  } finally {
    stopWatching();
    playlistLoad = undefined;
    syncAbort = previousAbort;
    if (withinSync) setSync({ ...previousSync, playlist: undefined });
    else setSync({ running: false, playlist: undefined, result: stopped ? 'Stopped loading the playlist' : undefined });
  }
}

/** A Bandcamp playlist with every track: as read if it was all there, else loaded in full in Dig. */
async function wholePlaylist(bc: BandcampPlaylist, withinSync = false): Promise<BandcampPlaylist> {
  if (bc.complete || !panel) return bc;
  return (await loadFullPlaylist(bc.url, withinSync)) ?? bc;
}

/** Import one Bandcamp playlist (on your click): read out of sight, or in Dig when it's long. */
async function importPlaylistFrom(url: string): Promise<string | undefined> {
  let bc = lastReport?.bandcampPlaylist?.url === url ? lastReport.bandcampPlaylist : undefined;
  if (!bc) {
    notice('Reading the playlist from Bandcamp…');
    bc = await reader?.readPlaylist(url);
  }
  if (!bc) {
    notice("Couldn't read that playlist. Open it in Dig, then press Import there.");
    return undefined;
  }
  return importBandcamp(await wholePlaylist(bc));
}

let playlistSyncing = false;

/**
 * Reads your Playlists tab on Bandcamp, then each playlist on it, one page at a
 * time out of sight: imports new ones, refreshes ones CampAmp already has.
 */
async function syncBandcampPlaylists(): Promise<string | undefined> {
  const username = store.get().account?.username;
  if (!username || !reader || playlistSyncing) return undefined;
  playlistSyncing = true;
  try {
    const links = await reader.readPlaylistLinks(playlistsTabUrl(username, BANDCAMP_ORIGIN));
    if (!links) return "Couldn't open your Playlists on Bandcamp";
    // Your own playlists only: the tab can also show ones you follow.
    const mine = links.filter((l) => playlistOwner(l.url) === username);
    // Ones CampAmp already ties to something are read again even if the tab didn't list them.
    const known = store.get().playlists.map((p) => p.bandcamp?.url).filter((u): u is string => !!u && playlistOwner(u) === username);
    const urls = [...new Set([...mine.map((l) => l.url), ...known])].slice(0, 100);
    let imported = 0;
    let updated = 0;
    for (const url of urls) {
      let bc = await reader.readPlaylist(url);
      if (!bc) continue;
      // A long one is loaded in full in Dig, where it can scroll.
      if (!bc.complete) bc = await wholePlaylist(bc, syncState.running);
      if (store.importBandcampPlaylist(bc).created) imported++;
      else updated++;
    }
    if (!urls.length) return 'no playlists on Bandcamp yet';
    return [imported && `${imported} playlist${imported === 1 ? '' : 's'} imported`, updated && `${updated} updated`].filter(Boolean).join(', ') || undefined;
  } finally {
    playlistSyncing = false;
  }
}

/** Don't check again within this long of the last sync or check (say, across quick restarts). */
const QUICK_SYNC_MIN_GAP_MS = 30 * 60 * 1000;
let quickSyncing = false;

/**
 * The quick check on launch: reads only the first page of each fan-page tab, out
 * of sight in the background reader (two page loads, no scrolling). Bandcamp
 * lists the newest items first, so new purchases and wishlist items are on it.
 * It only adds; a full sync is still what drops items that left Bandcamp.
 */
async function quickSync(): Promise<void> {
  const library = store.get();
  const username = library.account?.username;
  if (!username || !reader || syncState.running || quickSyncing) return;
  quickSyncing = true;
  const found: string[] = [];
  let behind = false;
  try {
    for (const tab of ['collection', 'wishlist'] as FanTab[]) {
      if (syncState.running || store.get().account?.username !== username) return;
      const before = new Set(Object.keys(store.get()[tab]));
      const fan = await reader.readFan(fanPageUrl(username, tab, BANDCAMP_ORIGIN), tab);
      if (!fan || fan.username !== username || syncState.running) continue;
      const fresh = fan.items.filter((item) => !before.has(item.url)).length;
      store.recordFanItems(tab, fan.items, { quick: true, expected: fan.expected });
      if (fresh) found.push(`${fresh} new ${tab === 'collection' ? 'in your collection' : 'on your wishlist'}`);
      if (fan.expected !== undefined && Object.keys(store.get()[tab]).length < fan.expected) behind = true;
    }
  } finally {
    quickSyncing = false;
  }
  if (found.length) notice(`From Bandcamp: ${found.join(', ')}${behind ? '. Press Sync to load the rest.' : ''}`);
  else if (behind) notice('Bandcamp lists more than CampAmp has loaded. Press Sync in Collection to load the rest.');
}

function quickSyncOnLaunch(): void {
  const library = store.get();
  if (!library.account || library.settings.quickSync === false) return;
  const last = Math.max(
    ...(['collection', 'wishlist'] as const).map((t) => Math.max(library.sync[t]?.at ?? 0, library.sync[t]?.checkedAt ?? 0))
  );
  if (Date.now() - last < QUICK_SYNC_MIN_GAP_MS) return;
  // Let the window and the Bandcamp panel get going first.
  setTimeout(() => void quickSync(), 5000);
}

async function chooseExportFormat(kind: PlaylistKind): Promise<ExportFormat | 'dj' | undefined> {
  if (!mainWindow) return undefined;
  return new Promise((resolve) => {
    let chosen: ExportFormat | 'dj' | undefined;
    const option = (label: string, format: ExportFormat | 'dj'): Electron.MenuItemConstructorOptions => ({
      label,
      click: () => (chosen = format)
    });
    Menu.buildFromTemplate([
      ...(kind === 'playlist'
        ? [option('For DJ Software: Rekordbox, Serato, Traktor… (your music files)', 'dj'), { type: 'separator' as const }]
        : []),
      option('CSV (spreadsheet)', 'csv'),
      option('M3U8 playlist (Bandcamp links)', 'm3u8'),
      option('Text list', 'txt'),
      option('Shopping list web page (HTML, with buy links)', 'html'),
      option('CampAmp JSON (re-importable)', 'json')
    ]).popup({ window: mainWindow, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
}

/**
 * An M3U8 of the playlist's music files on this computer, which DJ software
 * imports as a playlist. Says what had no file, so you know what to download.
 */
async function exportForDj(id: string): Promise<string | undefined> {
  const playlist = store.playlist(id);
  if (!playlist || !mainWindow) return undefined;
  const result = djTracks(playlist, store.get().releases, (url) => local.tracksFor(url));
  if (!result.found.length) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['Open Local Files', 'Cancel'],
      defaultId: 0,
      message: `None of "${playlist.name}" is on this computer yet`,
      detail:
        'DJ software plays your own music files, so CampAmp exports the ones it has matched to your Bandcamp purchases. ' +
        'Download the releases from Bandcamp, then point CampAmp at the folder they are in (Local files).'
    });
    if (response === 0) sendToUi('app:navigate', 'local');
    return undefined;
  }
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: `Export "${playlist.name}" for DJ software`,
    defaultPath: `${safeFileName(playlist.name)}.m3u8`,
    filters: [{ name: 'M3U8 playlist', extensions: ['m3u8'] }]
  });
  if (canceled || !filePath) return undefined;
  await fs.writeFile(filePath, toDjM3u8(playlist, result), 'utf8');
  const how =
    'Import it in Rekordbox (File → Import → Import Playlist), Serato (drag the file onto the crate list) or Traktor (right-click Playlists → Import Playlist).';
  if (result.missing.length) {
    const list = result.missing.slice(0, 12).map((m) => `• ${m.artist ? `${m.artist} - ` : ''}${m.title}`);
    if (result.missing.length > 12) list.push(`…and ${result.missing.length - 12} more (listed at the end of the file)`);
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      message: `Exported ${result.found.length} tracks. ${result.missing.length} aren't on this computer yet.`,
      detail: `Download these from Bandcamp and export again to include them:\n\n${list.join('\n')}\n\n${how}`
    });
  } else {
    await dialog.showMessageBox(mainWindow, { type: 'info', message: `Exported all ${result.found.length} tracks.`, detail: how });
  }
  return filePath;
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 80) || 'playlist';
}

// ---------- downloading what you bought ----------

async function chooseDownloadFolder(): Promise<boolean> {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose where CampAmp puts your Bandcamp downloads',
    buttonLabel: 'Use This Folder',
    defaultPath: downloader.folder,
    properties: ['openDirectory', 'createDirectory']
  });
  if (canceled || !filePaths[0]) return false;
  downloader.setFolder(filePaths[0]);
  // Music already in it shows up too.
  void local.ensureWatched(downloader.folder).catch((error) => notice(error instanceof Error ? error.message : String(error)));
  return true;
}

/**
 * Queue releases from your collection that aren't on this computer yet. Asks
 * first when it is more than one, saying how many, in what format and where.
 */
async function queueDownloads(raw: unknown[]): Promise<{ queued: number; noLink: number; onDisk: number }> {
  const library = store.get();
  const onDiskNow = local.state().downloaded;
  const urls = [...new Set(raw.slice(0, 20000).map((u) => canonicalReleaseUrl(u, undefined, sanitizeOptions)).filter((u): u is string => !!u))];
  const owned = urls.filter((u) => library.collection[u]);
  const wanted = owned.filter((u) => !onDiskNow[u]);
  const ready = wanted.filter((u) => downloader.hasLink(u));
  const result = { queued: 0, noLink: wanted.length - ready.length, onDisk: owned.length - wanted.length };
  const noLinkText = (n: number) =>
    `${n === 1 ? 'One has' : `${n} have`} no download link yet. Sign in to Bandcamp in Dig, then press Sync in Collection: ` +
    'your collection page on Bandcamp has a download link for each purchase, and Sync keeps them.';
  if (!ready.length) {
    if (result.noLink && mainWindow) {
      await dialog.showMessageBox(mainWindow, {
        type: 'info',
        message: "CampAmp can't download these yet",
        detail: noLinkText(result.noLink)
      });
    } else if (result.onDisk) notice('Already on this computer');
    return result;
  }
  if (ready.length > 1 && mainWindow) {
    const extra = [
      result.noLink ? noLinkText(result.noLink) : '',
      result.onDisk ? `${result.onDisk} already on this computer are skipped.` : ''
    ].filter(Boolean);
    for (;;) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['Download', 'Change Folder…', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        message: `Download ${ready.length} releases from Bandcamp?`,
        detail:
          `As ${formatLabel(downloader.format)}, into ${downloader.folder}, sorted into a folder per artist and album. ` +
          'CampAmp downloads them one at a time, with a short pause between, through your own Bandcamp sign-in, so a big collection takes a while. ' +
          'You can keep using CampAmp meanwhile, and stop any time in Local files (where you can also change the format).' +
          (extra.length ? `\n\n${extra.join('\n\n')}` : '')
      });
      if (response === 2) return result;
      if (response === 0) break;
      await chooseDownloadFolder();
    }
  }
  result.queued = downloader.enqueue(ready);
  if (result.queued) notice(result.queued === 1 ? `Downloading "${library.releases[ready[0]]?.title ?? 'it'}"…` : `Downloading ${result.queued} releases…`);
  return result;
}

function registerDownloadHandlers(): void {
  handle('downloads:state', () => downloader.state());
  handle('downloads:queue', (urls: unknown) => (Array.isArray(urls) ? queueDownloads(urls) : { queued: 0, noLink: 0, onDisk: 0 }));
  handle('downloads:stop', () => downloader.stop());
  handle('downloads:clear', () => downloader.clearFinished());
  handle('downloads:retry', () => downloader.retryFailed());
  handle('downloads:set-format', (format: unknown) => {
    if (isDownloadFormat(format)) downloader.setFormat(format);
  });
  handle('downloads:choose-folder', () => chooseDownloadFolder());
  handle('downloads:open-folder', async (folder?: unknown) => {
    // Only the download folder, or a release folder CampAmp made in it.
    const known = new Set([downloader.folder, ...Object.values(downloader.state().done).map((d) => d.folder)]);
    const target = typeof folder === 'string' && known.has(folder) ? folder : downloader.folder;
    await fs.mkdir(target, { recursive: true }).catch(() => undefined);
    await shell.openPath(target);
  });
}

// ---------- IPC: CampAmp's window ----------

function registerUiHandlers(): void {
  handle('library:get', () => store.get());
  handle('library:save', (raw: unknown, playlistId?: unknown, tracks?: unknown): SaveResult => {
    const release = toRelease(raw);
    if (!release) return { added: 0, refused: 'missing' };
    return saveRelease(release, typeof playlistId === 'string' ? playlistId : undefined, cleanTracks(tracks));
  });
  handle('account:link', (username: unknown) => {
    const clean = cleanUsername(username);
    if (!clean) return false;
    store.linkAccount(clean);
    return true;
  });
  handle('account:unlink', async () => {
    const { response } = await dialog.showMessageBox(mainWindow!, {
      type: 'question',
      buttons: ['Unlink', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'Unlink your Bandcamp fan page?',
      detail: 'CampAmp forgets your synced collection and wishlist. Your playlists stay, and nothing changes on Bandcamp.'
    });
    if (response === 0) {
      store.unlinkAccount();
      downloader.forgetLinks();
    }
  });
  handle('account:sync', (tab?: unknown) =>
    syncFanPage(tab === 'collection' || tab === 'wishlist' ? [tab] : ['collection', 'wishlist'])
  );
  handle('account:sync-stop', () => syncAbort?.());
  handle('account:quick-sync', () => quickSync());
  handle('account:sync-state', () => syncState);
  handle('library:remove-release', (url: unknown) => {
    if (typeof url === 'string') store.removeRelease(url);
  });
  handle('library:clear-seen', () => store.clearSeen());
  handle('library:forget-seen', (url: unknown) => {
    if (typeof url === 'string') store.forgetSeen(url);
  });
  handle('library:settings', (settings: unknown) => {
    if (settings && typeof settings === 'object') store.setSettings(settings);
  });
  handle('library:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
      title: 'Back up CampAmp library',
      defaultPath: `campamp-library-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'CampAmp library', extensions: ['json'] }]
    });
    if (canceled || !filePath) return undefined;
    await fs.writeFile(filePath, toLibraryJson(store.get()), 'utf8');
    return filePath;
  });
  handle('library:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: 'Import a CampAmp playlist or library',
      properties: ['openFile'],
      filters: [{ name: 'CampAmp JSON', extensions: ['json'] }]
    });
    if (canceled || !filePaths[0]) return undefined;
    try {
      const stat = await fs.stat(filePaths[0]);
      if (stat.size > 50 * 1024 * 1024) throw new Error('That file is too large to be a CampAmp export.');
      const data = parseImport(await fs.readFile(filePaths[0], 'utf8'), randomUUID);
      return store.importData(data);
    } catch (error) {
      await dialog.showMessageBox(mainWindow!, {
        type: 'error',
        message: 'Could not import that file',
        detail: error instanceof Error ? error.message : String(error)
      });
      return undefined;
    }
  });

  handle('playlist:create', (name: unknown, kind: unknown) =>
    store.createPlaylist(typeof name === 'string' ? name : '', kind === 'playlist' ? 'playlist' : 'wishlist').id
  );
  handle('playlist:add-many', (id: unknown, urls: unknown) => {
    if (typeof id !== 'string' || !Array.isArray(urls)) return { added: 0, refused: 0 };
    return store.batch(() => {
      let added = 0;
      let refused = 0;
      for (const raw of urls.slice(0, 20000)) {
        const url = canonicalReleaseUrl(raw, undefined, sanitizeOptions);
        const release = url ? bestRelease(url) : undefined;
        if (!release) continue;
        const result = store.addToPlaylist(id, release);
        added += result.added;
        if (result.refused) refused++;
      }
      return { added, refused };
    });
  });
  handle('playlist:remove-owned', (id: unknown) => (typeof id === 'string' ? store.removeOwned(id) : 0));
  handle('playlist:rename', (id: unknown, name: unknown) => {
    if (typeof id === 'string' && typeof name === 'string') store.renamePlaylist(id, name);
  });
  handle('playlist:delete', async (id: unknown) => {
    const playlist = typeof id === 'string' ? store.playlist(id) : undefined;
    if (!playlist || playlist.id === DIG_PILE_ID) return;
    const { response } = await dialog.showMessageBox(mainWindow!, {
      type: 'question',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Delete "${playlist.name}"?`,
      detail: `${playlist.entries.length} items. Releases in other lists stay there.`
    });
    if (response === 0) store.deletePlaylist(playlist.id);
  });
  handle('playlist:remove-entries', (id: unknown, entryIds: unknown) => {
    if (typeof id === 'string' && Array.isArray(entryIds)) {
      store.removeEntries(id, entryIds.filter((e): e is string => typeof e === 'string'));
    }
  });
  handle('playlist:move-entry', (id: unknown, entryId: unknown, toIndex: unknown) => {
    if (typeof id === 'string' && typeof entryId === 'string' && typeof toIndex === 'number') {
      store.moveEntry(id, entryId, toIndex);
    }
  });
  handle('playlist:export', async (id: unknown, format?: unknown) => {
    const playlist = typeof id === 'string' ? store.playlist(id) : undefined;
    if (!playlist) return undefined;
    const fmt =
      (['csv', 'm3u8', 'json', 'txt', 'html', 'dj'] as const).find((f) => f === format) ?? (await chooseExportFormat(playlist.kind));
    if (!fmt) return undefined;
    if (fmt === 'dj') return exportForDj(playlist.id);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
      title: `Export "${playlist.name}"`,
      defaultPath: `${safeFileName(playlist.name)}.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }]
    });
    if (canceled || !filePath) return undefined;
    await fs.writeFile(filePath, exportPlaylist(fmt, playlist, store.get().releases), 'utf8');
    return filePath;
  });
  handle('bandcamp:import-current', async () => {
    const bc = lastReport?.bandcampPlaylist;
    return bc ? importBandcamp(await wholePlaylist(bc)) : undefined;
  });
  handle('bandcamp:link-current', async (id: unknown) => {
    const first = lastReport?.bandcampPlaylist;
    if (typeof id !== 'string' || !first) return false;
    const bc = await wholePlaylist(first);
    if (!store.linkBandcamp(id, bc)) return false;
    notice(`Checking "${store.playlist(id)?.name}" against "${bc.title}" on Bandcamp`);
    return true;
  });
  handle('bandcamp:unlink', (id: unknown) => {
    if (typeof id === 'string') store.unlinkBandcamp(id);
  });
  handle('bandcamp:open-playlists', () => {
    const username = store.get().account?.username;
    panel?.navigate(username ? playlistsTabUrl(username, BANDCAMP_ORIGIN) : `${BANDCAMP_ORIGIN}/login`);
    sendToUi('app:navigate', 'dig');
  });
  handle('bandcamp:sync-playlists', () => syncBandcampPlaylists());
  handle('app:copy-text', (text: unknown) => {
    if (typeof text === 'string' && text.length < 200000) clipboard.writeText(text);
  });
  handle('playlist:choose', (kind: unknown) => choosePlaylist(kind === 'playlist' ? 'playlist' : 'wishlist'));

  handle('browser:navigate', (input: unknown) => {
    if (typeof input === 'string') panel?.navigate(input.slice(0, 2048));
  });
  handle('browser:sign-in', () => panel?.navigate(`${BANDCAMP_ORIGIN}/login`));
  handle('browser:home', () => panel?.navigate(START_URL));
  handle('browser:back', () => panel?.contents.navigationHistory.goBack());
  handle('browser:forward', () => panel?.contents.navigationHistory.goForward());
  handle('browser:reload', () => panel?.contents.reload());
  handle('browser:stop', () => panel?.contents.stop());
  handle('browser:show-buy', () => panel?.showBuy());
  handle('browser:buy', (url: unknown) => {
    const clean = canonicalReleaseUrl(url, undefined, sanitizeOptions);
    if (clean) openForBuying(clean);
  });
  handle('browser:get-page', () => lastReport);
  handle('browser:open-external', (url: unknown) => {
    if (isWebUrl(url)) void shell.openExternal(url);
  });
  ipcMain.on('browser:bounds', (event, rect: Rect | null) => {
    if (!fromMainWindow(event)) return;
    const valid =
      rect && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((rect as unknown as Record<string, number>)[k]));
    panel?.setBounds(valid ? rect : null);
  });

  handle('player:resolve', async (url: unknown, force?: unknown) => {
    const clean = canonicalReleaseUrl(url, undefined, sanitizeOptions);
    if (!clean) return undefined;
    const cached = pageCache.get(clean);
    if (cached && !force && Date.now() - cached.at < STREAM_TTL_MS) return cached.release;
    const fresh = await reader?.read(clean);
    if (!fresh) return undefined;
    // Bandcamp may have sent the reader to another canonical address: remember it under both.
    if (fresh.url !== clean) pageCache.set(clean, { release: fresh, at: Date.now() });
    return fresh;
  });

  handle('menu:release', (raw: unknown) => {
    const release = toRelease(raw);
    if (release) return releaseMenu(bestRelease(release.url, release)!);
  });
}

// ---------- music files on this computer ----------

const AUDIO_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aif': 'audio/aiff', '.aiff': 'audio/aiff'
};

/** Serves one matched file, with byte ranges so the player can seek. */
async function serveLocalFile(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const id = url.hostname === 'file' ? url.pathname.replace(/^\//, '') : '';
  const filePath = /^[0-9a-f]{20}$/.test(id) ? local.matchedPath(id) : undefined;
  if (!filePath) return new Response('Not found', { status: 404 });
  const stat = await fs.stat(filePath).catch(() => undefined);
  if (!stat?.isFile()) return new Response('Not found', { status: 404 });
  const type = AUDIO_TYPES[extensionOf(filePath)] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  let start = 0;
  let end = stat.size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), end);
    } else start = Math.max(0, stat.size - Number(range[2]));
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
  }
  const body = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream;
  const headers: Record<string, string> = { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  return new Response(body, { status: range ? 206 : 200, headers });
}

function registerLocalHandlers(): void {
  protocol.handle(LOCAL_SCHEME, serveLocalFile);
  handle('local:state', () => local.state());
  handle('local:add-folder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      title: 'Choose a music folder for CampAmp to watch',
      buttonLabel: 'Watch Folder',
      properties: ['openDirectory']
    });
    if (canceled || !filePaths[0]) return;
    try {
      await local.addFolder(filePaths[0]);
    } catch (error) {
      notice(error instanceof Error ? error.message : String(error));
    }
  });
  handle('local:add-apple-music', () => {
    if (process.platform === 'darwin') local.addAppleMusic();
  });
  handle('local:remove', async (id: unknown) => {
    const source = local.state().sources.find((s) => s.id === id);
    if (!source) return;
    const { response } = await dialog.showMessageBox(mainWindow!, {
      type: 'question',
      buttons: ['Stop Watching', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: source.kind === 'apple-music' ? 'Disconnect the Apple Music library?' : `Stop watching "${path.basename(source.path ?? '')}"?`,
      detail: 'CampAmp forgets these files. Nothing on disk or in Apple Music changes.'
    });
    if (response === 0) local.removeSource(source.id);
  });
  handle('local:rescan', (id?: unknown) => local.scan(typeof id === 'string' ? id : undefined));
  handle('local:files', (url: unknown) => (typeof url === 'string' ? local.filesFor(url) : []));
}

/**
 * Keep the track lists your own fan page gave (signed in, Bandcamp lists every
 * track you bought; someone else's page lists only a featured one).
 */
function applyFanTrackLists(lists: FanTrackList[]): void {
  const clean = lists
    .map(({ url, tracks }) => ({
      url,
      // Titles, artists, numbers and times only: checked like a release page's.
      tracks: (sanitizeRelease({ url: 'https://x.bandcamp.com/album/x', title: 'x', tracks }, sanitizeOptions)?.tracks ?? []).map(
        ({ title, artist, trackNum, duration }) => ({ title, artist, trackNum, duration })
      )
    }))
    .filter((l) => l.tracks.length);
  if (clean.length) store.applyTrackLists(clean);
}

function handleFanPage(fan: NonNullable<PageReport['fan']>, trackLists?: FanTrackList[], downloadLinks?: FanDownloadLink[]): void {
  const account = store.get().account;
  if (!account) {
    // Bandcamp says this is the signed-in fan's own page: link it.
    if (fan.ownPage) {
      store.linkAccount(fan.username);
      notice(`Linked your Bandcamp fan page (${fan.username}). Press Sync in Collection to load everything.`);
    } else return;
  } else if (account.username !== fan.username) return;
  if (syncState.running && syncState.tab === fan.tab) syncItems[fan.tab] = fan.items;
  else store.recordFanItems(fan.tab, fan.items, { expected: fan.expected });
  // Your own collection page, signed in, has a download link per purchase (checked again in the downloader).
  if (fan.ownPage && fan.tab === 'collection' && downloadLinks?.length) downloader.setLinks(downloadLinks);
  if (!fan.ownPage || fan.tab !== 'collection' || !trackLists?.length) return;
  if (syncState.running && syncState.tab === 'collection' && syncTrackLists) syncTrackLists.push(...trackLists);
  else applyFanTrackLists(trackLists);
}

// ---------- IPC: the Bandcamp panel's preload ----------

function registerPanelHandlers(): void {
  ipcMain.on('campamp:page-report', (event, raw: unknown) => {
    const source = fromBandcamp(event);
    if (!source || event.senderFrame !== event.sender.mainFrame) return;
    const report = sanitizeReport(raw, sanitizeOptions);
    if (!report) return;
    const extra = raw as Record<string, unknown>;
    const bandcampPlaylist = sanitizeBandcampPlaylist(extra.bandcampPlaylist, report.url, sanitizeOptions);
    if (bandcampPlaylist) report.bandcampPlaylist = bandcampPlaylist;
    const playlistLinks = sanitizePlaylistLinks(extra.playlistLinks, sanitizeOptions);
    if (playlistLinks.length) report.playlistLinks = playlistLinks;
    const download = sanitizeDownloadPage(extra.download, report.url, sanitizeOptions);
    if (download) report.download = download;
    if (report.release) rememberPage(report.release);
    if (source === 'background') {
      reader?.reported(report);
      return;
    }
    if (bandcampPlaylist && playlistLoad?.url === bandcampPlaylist.url) {
      const raw = extra.bandcampPlaylist as Record<string, unknown>;
      playlistLoad.latest = bandcampPlaylist;
      playlistLoad.fromPage = sanitizePlaylistTracks(raw.tracks, sanitizeOptions);
      playlistLoad.fromLinks = sanitizePlaylistTracks(raw.linkedTracks, sanitizeOptions);
    } else if (bandcampPlaylist) {
      // Opening a Bandcamp playlist you tied to a CampAmp one ticks off its checklist.
      store.noteBandcampPlaylist(bandcampPlaylist);
    }
    lastReport = report;
    if (report.release && report.release.url !== lastSeenUrl) {
      lastSeenUrl = report.release.url;
      store.markSeen(report.release.url);
    }
    if (report.release && pendingBuy === report.release.url) {
      pendingBuy = undefined;
      setTimeout(() => panel?.showBuy(), 400);
    }
    if (report.fan) {
      const rawFan = (extra.fan ?? {}) as Record<string, unknown>;
      const canonical = (u: unknown) => canonicalReleaseUrl(u, undefined, sanitizeOptions);
      // Re-checked here: the panel's list could claim anything.
      const lists = Array.isArray(rawFan.trackLists)
        ? (rawFan.trackLists as FanTrackList[])
            .slice(0, 20000)
            .map((l) => ({ url: canonical(l?.url), tracks: Array.isArray(l?.tracks) ? l.tracks : [] }))
            .filter((l): l is FanTrackList => !!l.url)
        : undefined;
      const links = Array.isArray(rawFan.downloadLinks) ? (rawFan.downloadLinks as FanDownloadLink[]) : undefined;
      handleFanPage(report.fan, lists, links);
    }
    sendToUi('browser:page', report);
  });

  ipcMain.on('campamp:import-playlist-link', (event, raw: unknown) => {
    if (fromBandcamp(event) !== 'visible') return;
    const url = bandcampPlaylistUrl(raw, sanitizeOptions);
    if (url) void importPlaylistFrom(url);
  });

  ipcMain.on('campamp:sync-progress', (event, raw: unknown) => {
    if (fromBandcamp(event) !== 'visible' || !syncState.running || !raw || typeof raw !== 'object') return;
    const p = raw as Record<string, unknown>;
    const loaded = typeof p.loaded === 'number' ? p.loaded : 0;
    const expected = typeof p.expected === 'number' ? p.expected : undefined;
    setSync({ loaded, expected });
    syncWaiter?.({ loaded, expected, done: p.done === true });
  });

  ipcMain.handle('campamp:card-status', (event, urls: unknown) => {
    const statuses: Record<string, CardStatus> = {};
    if (!fromBandcamp(event) || !Array.isArray(urls)) return { statuses, dimSeen: false };
    const library = store.get();
    const saved = new Set(library.playlists.flatMap((p) => p.entries.map((e) => e.releaseUrl)));
    for (const url of urls.slice(0, 5000)) {
      if (typeof url !== 'string') continue;
      if (store.isOwned(url)) statuses[url] = 'owned';
      else if (saved.has(url)) statuses[url] = 'saved';
      else if (library.wishlist[url]) statuses[url] = 'wishlist';
      else if (library.seen[url]) statuses[url] = 'seen';
    }
    return { statuses, dimSeen: library.settings.dimSeen };
  });

  ipcMain.on('campamp:save-card', (event, raw: unknown) => {
    if (fromBandcamp(event) !== 'visible') return;
    const card = sanitizeCard(raw, sanitizeOptions);
    if (!card) return;
    const release = releaseFromCard(card);
    const result = saveRelease(release);
    if (result.refused) explainRefusal(result, release);
    else if (result.added) notice(`Saved "${release.title}" to Dig Pile`);
  });

  ipcMain.on('campamp:card-menu', async (event, raw: unknown) => {
    if (fromBandcamp(event) !== 'visible') return;
    const card = sanitizeCard(raw, sanitizeOptions);
    if (!card) return;
    const release = releaseFromCard(card);
    const playlistId = await choosePlaylist(store.kindFor(release));
    if (playlistId) addTo(release, playlistId);
  });
}

// ---------- window and app menu ----------

function buildAppMenu(): void {
  const go = (view: string) => () => sendToUi('app:navigate', view);
  const command = (name: 'toggle' | 'next' | 'previous') => () => sendToUi('player:command', name);
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Import Playlist or Library…', click: () => sendToUi('app:navigate', 'import') },
        { label: 'Back Up Library…', click: () => sendToUi('app:navigate', 'backup') },
        { type: 'separator' },
        { label: 'Sync Bandcamp Collection and Wishlist', click: () => void syncFanPage(['collection', 'wishlist']) },
        { label: 'Check Bandcamp for New Items', click: () => void quickSync() },
        { label: 'Download My Collection…', click: () => void queueDownloads(Object.keys(store.get().collection)) },
        {
          label: 'Import My Bandcamp Playlists',
          click: () =>
            void syncBandcampPlaylists().then((result) => result && notice(`Bandcamp playlists: ${result}`))
        },
        { label: 'Run Setup Again…', click: () => sendToUi('app:navigate', 'welcome') },
        { type: 'separator' },
        { label: 'Check for Updates…', click: () => void updater.check(true) },
        {
          label: 'Check for Updates on Launch',
          type: 'checkbox',
          checked: store.get().settings.updateCheck !== false,
          click: (item) => store.setSettings({ updateCheck: item.checked })
        },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Dig', accelerator: 'CmdOrCtrl+1', click: go('dig') },
        { label: 'Collection', accelerator: 'CmdOrCtrl+2', click: go('collection') },
        { label: 'Wishlist', accelerator: 'CmdOrCtrl+3', click: go('wishlist') },
        { label: 'History', accelerator: 'CmdOrCtrl+4', click: go('history') },
        { label: 'Queue', accelerator: 'CmdOrCtrl+5', click: go('queue') },
        { type: 'separator' },
        { label: 'Search Bandcamp', accelerator: 'CmdOrCtrl+L', click: go('omnibox') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(!app.isPackaged ? [{ role: 'toggleDevTools' as const }] : [])
      ]
    },
    {
      label: 'Playback',
      submenu: [
        { label: 'Play / Pause', click: command('toggle') },
        { label: 'Next Track', accelerator: 'CmdOrCtrl+Alt+Right', click: command('next') },
        { label: 'Previous Track', accelerator: 'CmdOrCtrl+Alt+Left', click: command('previous') }
      ]
    },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1040,
    minHeight: 640,
    show: false,
    title: 'CampAmp',
    backgroundColor: '#131118',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: preloadPath('index'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('focus', () => local?.refreshAppleMusic());

  const contents = mainWindow.webContents;
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  panel = new BandcampPanel(mainWindow, {
    preload: preloadPath('bandcamp'),
    startUrl: START_URL,
    searchUrl,
    devOrigins: sanitizeOptions.devOrigins ?? [],
    onState: (state) => sendToUi('browser:state', state),
    onSaveLink: (url) => {
      const release = sanitizeRelease({ url, title: url.split('/').pop()?.replace(/-/g, ' ') }, sanitizeOptions);
      if (!release) return;
      const best = bestRelease(url, { ...release, updatedAt: 0 })!;
      const result = saveRelease(best);
      if (result.refused) explainRefusal(result, best);
      else if (result.added) notice(`Saved "${best.title}" to Dig Pile`);
    }
  });
  reader = new BackgroundReader(preloadPath('bandcamp'));

  if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('closed', () => {
    reader?.destroy();
    mainWindow = undefined;
    panel = undefined;
  });
}

app.whenReady().then(async () => {
  app.setName('CampAmp');
  store = new LibraryStore(path.join(app.getPath('userData'), 'library.json'));
  await store.load();
  local = new LocalLibrary(path.join(app.getPath('userData'), 'local-library.json'), (state) => sendToUi('local:changed', state));
  await local.load();
  local.setReleases(Object.values(store.get().releases));
  let rematchTimer: ReturnType<typeof setTimeout> | undefined;
  store.onChange((library) => {
    sendToUi('library:changed', library);
    panel?.contents.send('campamp:refresh');
    // New releases (a sync, a save) may have files on disk.
    clearTimeout(rematchTimer);
    rematchTimer = setTimeout(() => local.setReleases(Object.values(store.get().releases)), 800);
  });
  registerLocalHandlers();
  local.start();
  configureBandcampSession();
  downloader = new Downloader({
    file: path.join(app.getPath('userData'), 'downloads.json'),
    defaultFolder: path.join(app.getPath('music'), 'CampAmp'),
    session: () => session.fromPartition(BANDCAMP_PARTITION),
    readPage: async (link) => reader?.readDownloadPage(link),
    release: (url) => store.get().releases[url],
    onChange: (state) => sendToUi('downloads:changed', state),
    onDownloaded: (root) => local.ensureWatched(root),
    onPinned: (pinned) => local.setPinned(pinned),
    sanitizeOptions
  });
  await downloader.load();
  downloader.attach();
  registerDownloadHandlers();
  registerUiHandlers();
  registerPanelHandlers();
  buildAppMenu();
  updater = new Updater({
    window: () => mainWindow,
    notice,
    skipped: () => store.get().settings.skippedVersion,
    skip: (version) => store.setSettings({ skippedVersion: version })
  });
  createWindow();
  quickSyncOnLaunch();
  // Installed builds ask GitHub for a newer release once the window is up.
  if (app.isPackaged && store.get().settings.updateCheck !== false) setTimeout(() => void updater.check(false), 8000);
  app.on('activate', () => {
    if (!mainWindow) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let flushed = false;
app.on('before-quit', (event) => {
  if (flushed || !store) return;
  event.preventDefault();
  void Promise.all([store.flush(), local?.stop(), downloader?.flush()]).finally(() => {
    flushed = true;
    app.quit();
  });
});
