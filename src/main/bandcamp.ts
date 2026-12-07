// The Bandcamp panel: the real bandcamp.com in a browser view inside CampAmp's
// window, signed in with the user's own session. Search, browsing, sign-in and
// checkout all happen here, on Bandcamp's own pages.

import { BrowserWindow, Menu, WebContentsView, clipboard, session, shell, type WebContents } from 'electron';
import type { BrowserState, Rect } from '../shared/types.ts';
import { canonicalReleaseUrl } from '../shared/sanitize.ts';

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
 */
export class BackgroundReader {
  private window: BrowserWindow | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private waiting: ((url: string | undefined) => void) | undefined;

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

  /** Called by the main process when this reader's page reports a release. */
  reported(releaseUrl: string | undefined): void {
    this.waiting?.(releaseUrl);
  }

  /** Load the page; resolves once its release was reported, or after the timeout. */
  read(url: string, timeoutMs = 25000): Promise<boolean> {
    const run = async () => {
      const window = this.ensureWindow();
      const done = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => finish(false), timeoutMs);
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          this.waiting = undefined;
          resolve(ok);
        };
        this.waiting = (reported) => {
          if (reported) finish(true);
        };
      });
      window.webContents.loadURL(url).catch(() => this.waiting?.(undefined));
      const ok = await done;
      void window.webContents.loadURL('about:blank').catch(() => undefined);
      return ok;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  destroy(): void {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
  }
}
