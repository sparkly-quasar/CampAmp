// The Bandcamp panel: the real bandcamp.com in a browser view inside CampAmp's
// window, signed in with the user's own session. Search, browsing, sign-in and
// checkout all happen here, on Bandcamp's own pages.

import { BrowserWindow, Menu, WebContentsView, clipboard, session, shell, type WebContents } from 'electron';
import type { BandcampPlaylist, BandcampPlaylistLink, BrowserState, FanPage, FanTab, PageReport, Rect, Release } from '../shared/types.ts';
import { canonicalReleaseUrl } from '../shared/sanitize.ts';
import type { DownloadPage } from '../shared/downloads.ts';

export const BANDCAMP_PARTITION = 'persist:bandcamp';

export interface PanelOptions {
  preload: string;
  startUrl: string;
  searchUrl: (query: string) => string;
  devOrigins: string[];
  onState: (state: BrowserState) => void;
  onSaveLink: (url: string) => void;
}

/** Popups Bandcamp opens during sign-in and checkout stay inside the app. */
function isCheckoutPopupHost(hostname: string): boolean {
  return ['bandcamp.com', 'paypal.com', 'paypalobjects.com'].some((h) => hostname === h || hostname.endsWith(`.${h}`));
}

function isHttp(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

export function configureBandcampSession(): void {
  const ses = session.fromPartition(BANDCAMP_PARTITION);
  const allowed = new Set(['fullscreen', 'clipboard-sanitized-write']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

function webPreferences(preload: string): Electron.WebPreferences {
  return {
    partition: BANDCAMP_PARTITION,
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: true
  };
}

function guardNavigation(contents: WebContents, parent: BrowserWindow, preload: string): void {
  const block = (event: Electron.Event, url: string) => {
    if (!isHttp(url)) event.preventDefault();
  };
  contents.on('will-navigate', block);
  contents.on('will-redirect', block);
  contents.setWindowOpenHandler(({ url }) => {
    if (!isHttp(url)) return { action: 'deny' };
    if (isCheckoutPopupHost(new URL(url).hostname)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent,
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          webPreferences: webPreferences(preload)
        }
      };
    }
    void shell.openExternal(url);
    return { action: 'deny' };
  });
}

export class BandcampPanel {
  readonly view: WebContentsView;
  private visible = false;

  constructor(
    private readonly window: BrowserWindow,
    private readonly options: PanelOptions
  ) {
    this.view = new WebContentsView({ webPreferences: webPreferences(options.preload) });
    this.view.setBackgroundColor('#ffffff');
    this.view.setVisible(false);
    window.contentView.addChildView(this.view);
    const contents = this.view.webContents;
    guardNavigation(contents, window, options.preload);

    const emit = () => this.options.onState(this.state());
    for (const event of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated'] as const) {
      contents.on(event as 'did-start-loading', emit);
    }
    contents.on('context-menu', (_event, params) => this.contextMenu(params));
    void contents.loadURL(options.startUrl);
  }

  get contents(): WebContents {
    return this.view.webContents;
  }

  state(): BrowserState {
    const contents = this.contents;
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
      loading: contents.isLoading()
    };
  }

  setBounds(rect: Rect | null): void {
    if (!rect || rect.width < 2 || rect.height < 2) {
      this.visible = false;
      this.view.setVisible(false);
      return;
    }
    this.view.setBounds({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    });
    if (!this.visible) {
      this.visible = true;
      this.view.setVisible(true);
    }
  }

  /** A URL opens directly; anything else becomes a Bandcamp search. */
  navigate(input: string): void {
    const text = input.trim();
    if (!text) return;
    let target: string;
    if (/^https?:\/\//i.test(text)) target = text;
    else if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(text)) target = `https://${text}`;
    else target = this.options.searchUrl(text);
    if (isHttp(target)) void this.contents.loadURL(target);
  }

  showBuy(): void {
    this.contents.send('campamp:show-buy');
  }

  private contextMenu(params: Electron.ContextMenuParams): void {
    const contents = this.contents;
    const items: Electron.MenuItemConstructorOptions[] = [];
    const releaseLink = params.linkURL
      ? canonicalReleaseUrl(params.linkURL, undefined, { devOrigins: this.options.devOrigins })
      : undefined;
    if (releaseLink) {
      items.push({ label: 'Save to Dig Pile', click: () => this.options.onSaveLink(releaseLink) });
    }
    if (params.linkURL && isHttp(params.linkURL)) {
      items.push(
        { label: 'Open Link in Browser', click: () => void shell.openExternal(params.linkURL) },
        { label: 'Copy Link', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' }
      );
    }
    if (params.isEditable) {
      items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' });
    } else if (params.selectionText) {
      items.push({ role: 'copy' }, { type: 'separator' });
    }
    items.push(
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Reload', click: () => contents.reload() },
      { label: 'Open Page in Browser', click: () => void shell.openExternal(contents.getURL()) }
    );
    Menu.buildFromTemplate(items).popup({ window: this.window });
  }
}

/**
 * Opens a release page out of sight, in the same Bandcamp session, when the
 * user presses play on something saved: Bandcamp's preview links expire, so
 * the page is read again for fresh ones. One page per click, never in bulk.
 * Downloads use it too, one purchase's download page at a time.
 */
export class BackgroundReader {
  private window: BrowserWindow | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private waiting: ((report: PageReport | undefined) => void) | undefined;

  constructor(private readonly preload: string) {}

  get contents(): WebContents | undefined {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : undefined;
  }

  private ensureWindow(): BrowserWindow {
    if (!this.window || this.window.isDestroyed()) {
      this.window = new BrowserWindow({ show: false, width: 1024, height: 768, webPreferences: webPreferences(this.preload) });
      this.window.webContents.setAudioMuted(true);
      this.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    }
    return this.window;
  }

  /** Called by the main process with each report from this reader's page. */
  reported(report: PageReport): void {
    this.waiting?.(report);
  }

  /**
   * Load a release page; resolves to the release it reported, or undefined after
   * the timeout. Its URL can differ from the one asked for: Bandcamp redirects
   * some addresses (custom domains, renamed releases) to another canonical URL.
   */
  async read(url: string, timeoutMs = 25000): Promise<Release | undefined> {
    return (await this.load(url, (report) => !!report.release, timeoutMs))?.release;
  }

  /** Load one tab of a fan page; resolves to what its first page lists, or undefined after the timeout. */
  async readFan(url: string, tab: FanTab, timeoutMs = 25000): Promise<FanPage | undefined> {
    const report = await this.load(
      url,
      // Early reports can come before the list is there; wait for items, or a count of none.
      (r) => r.fan?.tab === tab && (r.fan.items.length > 0 || r.fan.expected === 0),
      timeoutMs
    );
    return report?.fan;
  }

  /** Load a playlist page on Bandcamp; resolves to its tracks, or undefined after the timeout. */
  async readPlaylist(url: string, timeoutMs = 25000): Promise<BandcampPlaylist | undefined> {
    return (await this.load(url, (r) => !!r.bandcampPlaylist, timeoutMs))?.bandcampPlaylist;
  }

  /** Load a purchase's download page (your link to it, from your collection); resolves to its formats. */
  async readDownloadPage(url: string, timeoutMs = 30000): Promise<DownloadPage | undefined> {
    return (await this.load(url, (r) => !!r.download && (r.download.items.length > 0 || !!r.download.unverified), timeoutMs))?.download;
  }

  /**
   * Load a page that lists playlists (your Playlists tab); resolves to the links
   * on it. Bandcamp fills that list in after the page loads, so this waits for
   * links, and gives what it has (maybe none) after the timeout.
   */
  async readPlaylistLinks(url: string, timeoutMs = 15000): Promise<BandcampPlaylistLink[] | undefined> {
    const report = await this.load(url, (r) => !!r.playlistLinks?.length, timeoutMs, true);
    return report ? (report.playlistLinks ?? []) : undefined;
  }

  private load(
    url: string,
    accept: (report: PageReport) => boolean,
    timeoutMs: number,
    lastOnTimeout = false
  ): Promise<PageReport | undefined> {
    const run = async () => {
      const window = this.ensureWindow();
      let last: PageReport | undefined;
      const done = new Promise<PageReport | undefined>((resolve) => {
        const timer = setTimeout(() => finish(lastOnTimeout ? last : undefined), timeoutMs);
        const finish = (report: PageReport | undefined) => {
          clearTimeout(timer);
          this.waiting = undefined;
          resolve(report);
        };
        this.waiting = (report) => {
          if (report && !report.url.startsWith('about:')) last = report;
          if (report && accept(report)) finish(report);
        };
      });
      window.webContents.loadURL(url).catch(() => undefined);
      const report = await done;
      void window.webContents.loadURL('about:blank').catch(() => undefined);
      return report;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  destroy(): void {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
  }
}

/**
 * Reads the JSON answers a Bandcamp page's own scripts get (say, the next part
 * of a list as you scroll), the way the browser's developer tools show them.
 * CampAmp sends nothing itself. Returns a function that stops watching.
 */
export function watchPageAnswers(
  contents: WebContents,
  isWanted: (url: string) => boolean,
  onJson: (json: unknown, url: string) => void
): () => void {
  const dbg = contents.debugger;
  let attached = false;
  const pending = new Map<string, string>();
  const onMessage = (_event: Electron.Event, method: string, params: any) => {
    if (method === 'Network.responseReceived') {
      const url = params?.response?.url;
      if (typeof url === 'string' && isWanted(url)) pending.set(params.requestId, url);
      return;
    }
    if (method !== 'Network.loadingFinished') return;
    const url = pending.get(params?.requestId);
    if (!url) return;
    pending.delete(params.requestId);
    dbg
      .sendCommand('Network.getResponseBody', { requestId: params.requestId })
      .then(({ body, base64Encoded }: { body: string; base64Encoded: boolean }) => {
        if (typeof body !== 'string' || body.length > 8_000_000) return;
        onJson(JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body), url);
      })
      .catch(() => undefined);
  };
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      attached = true;
    }
    dbg.on('message', onMessage);
    void dbg.sendCommand('Network.enable').catch(() => undefined);
  } catch {
    // DevTools may be open on the panel; what the page shows still gets read.
  }
  return () => {
    dbg.removeListener('message', onMessage);
    if (attached && dbg.isAttached()) {
      try {
        dbg.detach();
      } catch {
        /* already gone */
      }
    }
  };
}

/** A JSON answer from Bandcamp itself (or the local test pages) to one of its own API paths. */
export function isBandcampApi(raw: string, pattern: RegExp, devOrigin?: string): boolean {
  try {
    const url = new URL(raw);
    const bandcamp = (url.protocol === 'https:' && url.hostname === 'bandcamp.com') || (!!devOrigin && url.origin === devOrigin);
    return bandcamp && url.pathname.startsWith('/api/') && pattern.test(url.pathname);
  } catch {
    return false;
  }
}
