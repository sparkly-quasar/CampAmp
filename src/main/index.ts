import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { BackgroundReader, BandcampPanel, configureBandcampSession } from './bandcamp.ts';
import { LibraryStore } from './store.ts';
import { exportPlaylist, parseImport, toLibraryJson } from '../shared/export.ts';
import {
  canonicalReleaseUrl,
  isWebUrl,
  releaseFromCard,
  sanitizeCard,
  sanitizeRelease,
  sanitizeReport,
  type SanitizeOptions
} from '../shared/sanitize.ts';
import { DIG_PILE_ID, type Card, type ExportFormat, type PageReport, type PlaylistEntry, type Rect, type Release } from '../shared/types.ts';

// Local test pages (scripts/fixture-server.mjs) stand in for Bandcamp only in
// unpackaged development builds.
const fixtureOrigin = !app.isPackaged ? process.env.CAMPAMP_FIXTURES : undefined;
const sanitizeOptions: SanitizeOptions = { devOrigins: fixtureOrigin ? [fixtureOrigin] : [] };
const START_URL = fixtureOrigin ? `${fixtureOrigin}/` : 'https://bandcamp.com/discover';
const searchUrl = (q: string) => `${fixtureOrigin ?? 'https://bandcamp.com'}/search?q=${encodeURIComponent(q)}`;

if (process.env.CAMPAMP_USER_DATA && !app.isPackaged) app.setPath('userData', process.env.CAMPAMP_USER_DATA);

const STREAM_TTL_MS = 20 * 60 * 1000;

let mainWindow: BrowserWindow | undefined;
let panel: BandcampPanel | undefined;
let reader: BackgroundReader | undefined;
let store: LibraryStore;
let lastReport: PageReport | undefined;
let lastSeenUrl: string | undefined;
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

function saveRelease(release: Release, playlistId = DIG_PILE_ID, tracks?: PlaylistEntry['track'][]): number {
  return store.addToPlaylist(playlistId, bestRelease(release.url, release) ?? release, tracks);
}

function rememberPage(release: Release): void {
  pageCache.set(release.url, { release, at: Date.now() });
  if (pageCache.size > 300) pageCache.delete(pageCache.keys().next().value!);
  store.upsertRelease(release);
}

// ---------- menus ----------

async function choosePlaylist(): Promise<string | undefined> {
  if (!mainWindow) return undefined;
  return new Promise((resolve) => {
    let chosen: string | undefined;
    const items: Electron.MenuItemConstructorOptions[] = store.get().playlists.map((p) => ({
      label: p.name,
      click: () => (chosen = p.id)
    }));
    items.push(
      { type: 'separator' },
      { label: 'New Playlist', click: () => (chosen = store.createPlaylist(`Playlist ${store.get().playlists.length}`).id) }
    );
    Menu.buildFromTemplate(items).popup({ window: mainWindow, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
}

async function releaseMenu(release: Release): Promise<void> {
  if (!mainWindow) return;
  const saved = store.isSaved(release.url);
  const items: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Open in Dig',
      click: () => {
        panel?.navigate(release.url);
        sendToUi('app:navigate', 'dig');
      }
    },
    {
      label: 'Add to Playlist',
      submenu: store.get().playlists.map((p) => ({ label: p.name, click: () => saveRelease(release, p.id) }))
    },
    { type: 'separator' },
    { label: 'Open in Browser', click: () => void shell.openExternal(release.url) },
    { label: 'Copy Link', click: () => clipboard.writeText(release.url) }
  ];
  if (saved) {
    items.push({ type: 'separator' }, { label: 'Remove from CampAmp', click: () => store.removeRelease(release.url) });
  }
  Menu.buildFromTemplate(items).popup({ window: mainWindow });
}

async function chooseExportFormat(): Promise<ExportFormat | undefined> {
  if (!mainWindow) return undefined;
  return new Promise((resolve) => {
    let chosen: ExportFormat | undefined;
    const option = (label: string, format: ExportFormat): Electron.MenuItemConstructorOptions => ({
      label,
      click: () => (chosen = format)
    });
    Menu.buildFromTemplate([
      option('CSV (spreadsheet)', 'csv'),
      option('M3U8 playlist (Bandcamp links)', 'm3u8'),
      option('Text list', 'txt'),
      option('CampAmp JSON (re-importable)', 'json')
    ]).popup({ window: mainWindow, callback: () => setTimeout(() => resolve(chosen), 0) });
  });
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 80) || 'playlist';
}

// ---------- IPC: CampAmp's window ----------

function registerUiHandlers(): void {
  handle('library:get', () => store.get());
  handle('library:save', (raw: unknown, playlistId?: unknown, tracks?: unknown) => {
    const release = toRelease(raw);
    if (!release) return 0;
    return saveRelease(release, typeof playlistId === 'string' ? playlistId : DIG_PILE_ID, cleanTracks(tracks));
  });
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

  handle('playlist:create', (name: unknown) => store.createPlaylist(typeof name === 'string' ? name : '').id);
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
      detail: `${playlist.entries.length} items. Releases saved in other playlists stay there.`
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
    const fmt = (['csv', 'm3u8', 'json', 'txt'] as const).find((f) => f === format) ?? (await chooseExportFormat());
    if (!fmt) return undefined;
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
      title: `Export "${playlist.name}"`,
      defaultPath: `${safeFileName(playlist.name)}.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }]
    });
    if (canceled || !filePath) return undefined;
    await fs.writeFile(filePath, exportPlaylist(fmt, playlist, store.get().releases), 'utf8');
    return filePath;
  });
  handle('playlist:choose', () => choosePlaylist());

  handle('browser:navigate', (input: unknown) => {
    if (typeof input === 'string') panel?.navigate(input.slice(0, 2048));
  });
  handle('browser:back', () => panel?.contents.navigationHistory.goBack());
  handle('browser:forward', () => panel?.contents.navigationHistory.goForward());
  handle('browser:reload', () => panel?.contents.reload());
  handle('browser:stop', () => panel?.contents.stop());
  handle('browser:show-buy', () => panel?.showBuy());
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
    const ok = await reader?.read(clean);
    const fresh = pageCache.get(clean);
    if (ok && fresh && fresh.at > (cached?.at ?? 0)) return fresh.release;
    return undefined;
  });

  handle('menu:release', (raw: unknown) => {
    const release = toRelease(raw);
    if (release) return releaseMenu(bestRelease(release.url, release)!);
  });
}

// ---------- IPC: the Bandcamp panel's preload ----------

function registerPanelHandlers(): void {
  ipcMain.on('campamp:page-report', (event, raw: unknown) => {
    const source = fromBandcamp(event);
    if (!source || event.senderFrame !== event.sender.mainFrame) return;
    const report = sanitizeReport(raw, sanitizeOptions);
    if (!report) return;
    if (report.release) rememberPage(report.release);
    if (source === 'background') {
      reader?.reported(report.release?.url);
      return;
    }
    lastReport = report;
    if (report.release && report.release.url !== lastSeenUrl) {
      lastSeenUrl = report.release.url;
      store.markSeen(report.release.url);
    }
    sendToUi('browser:page', report);
  });

  ipcMain.handle('campamp:card-status', (event, urls: unknown) => {
    const statuses: Record<string, 'saved' | 'seen'> = {};
    if (!fromBandcamp(event) || !Array.isArray(urls)) return { statuses, dimSeen: false };
    const library = store.get();
    const saved = new Set(library.playlists.flatMap((p) => p.entries.map((e) => e.releaseUrl)));
    for (const url of urls.slice(0, 1000)) {
      if (typeof url !== 'string') continue;
      if (saved.has(url)) statuses[url] = 'saved';
      else if (library.seen[url]) statuses[url] = 'seen';
    }
    return { statuses, dimSeen: library.settings.dimSeen };
  });

  ipcMain.on('campamp:save-card', (event, raw: unknown) => {
    if (fromBandcamp(event) !== 'visible') return;
    const card = sanitizeCard(raw, sanitizeOptions);
    if (card) saveRelease(releaseFromCard(card));
  });

  ipcMain.on('campamp:card-menu', async (event, raw: unknown) => {
    if (fromBandcamp(event) !== 'visible') return;
    const card = sanitizeCard(raw, sanitizeOptions);
    if (!card) return;
    const playlistId = await choosePlaylist();
    if (playlistId) saveRelease(releaseFromCard(card), playlistId);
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
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Dig', accelerator: 'CmdOrCtrl+1', click: go('dig') },
        { label: 'Library', accelerator: 'CmdOrCtrl+2', click: go('library') },
        { label: 'History', accelerator: 'CmdOrCtrl+3', click: go('history') },
        { label: 'Queue', accelerator: 'CmdOrCtrl+4', click: go('queue') },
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
      if (release) saveRelease(bestRelease(url, { ...release, updatedAt: 0 })!);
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
  store.onChange((library) => {
    sendToUi('library:changed', library);
    panel?.contents.send('campamp:refresh');
  });
  configureBandcampSession();
  registerUiHandlers();
  registerPanelHandlers();
  buildAppMenu();
  createWindow();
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
  void store.flush().finally(() => {
    flushed = true;
    app.quit();
  });
});
