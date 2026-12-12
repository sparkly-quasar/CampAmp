// The API the main window's preload exposes to the UI as `window.campamp`.

import type {
  BrowserState,
  Card,
  ExportFormat,
  FanTab,
  Library,
  PageReport,
  PlaylistEntry,
  PlaylistKind,
  Rect,
  Release,
  SaveResult,
  SyncState
} from './types.ts';
import type { LocalFile, LocalState } from './local.ts';
import type { DownloadFormat, DownloadState } from './downloads.ts';

export interface CampAmpApi {
  library: {
    get(): Promise<Library>;
    onChange(listener: (library: Library) => void): () => void;
    /** No playlist given: the Dig Pile (for music you don't own). */
    saveRelease(release: Release | Card, playlistId?: string, tracks?: PlaylistEntry['track'][]): Promise<SaveResult>;
    removeRelease(url: string): Promise<void>;
    clearSeen(): Promise<void>;
    forgetSeen(url: string): Promise<void>;
    setSettings(settings: Partial<Library['settings']>): Promise<void>;
    exportAll(): Promise<string | undefined>;
    import(): Promise<{ playlists: number; releases: number } | undefined>;
  };
  account: {
    /** Link a Bandcamp username (or fan-page link). False if it isn't valid. */
    link(username: string): Promise<boolean>;
    unlink(): Promise<void>;
    /** Load every item of your collection and wishlist (or one tab) from your fan page. */
    sync(tab?: FanTab): Promise<void>;
    stopSync(): Promise<void>;
    /** Read the first page of each tab out of sight and add anything new. */
    quickSync(): Promise<void>;
    syncState(): Promise<SyncState>;
    onSync(listener: (state: SyncState) => void): () => void;
  };
  local: {
    state(): Promise<LocalState>;
    onChange(listener: (state: LocalState) => void): () => void;
    /** Pick a folder to watch (native dialog). */
    addFolder(): Promise<void>;
    /** macOS: read the Apple Music library. */
    addAppleMusic(): Promise<void>;
    /** Asks first. */
    remove(id: string): Promise<void>;
    rescan(id?: string): Promise<void>;
    /** Files on this computer matched to a release, in track order. */
    files(releaseUrl: string): Promise<LocalFile[]>;
  };
  downloads: {
    state(): Promise<DownloadState>;
    onChange(listener: (state: DownloadState) => void): () => void;
    /** Queue releases from your collection that aren't on this computer; asks first for more than one. */
    queue(urls: string[]): Promise<{ queued: number; noLink: number; onDisk: number }>;
    stop(): Promise<void>;
    clearFinished(): Promise<void>;
    retryFailed(): Promise<number>;
    setFormat(format: DownloadFormat): Promise<void>;
    /** Pick the download folder (native dialog); false if cancelled. */
    chooseFolder(): Promise<boolean>;
    /** Open the download folder, or a release's folder in it, in Finder or Explorer. */
    openFolder(folder?: string): Promise<void>;
  };
  playlists: {
    create(name: string, kind: PlaylistKind): Promise<string>;
    /** Add saved, collection or wishlist releases by URL; ones of the wrong kind are refused. */
    addMany(id: string, urls: string[]): Promise<{ added: number; refused: number }>;
    /** Remove what you now own from a wishlist; resolves to how many. */
    removeOwned(id: string): Promise<number>;
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    removeEntries(id: string, entryIds: string[]): Promise<void>;
    moveEntry(id: string, entryId: string, toIndex: number): Promise<void>;
    /** 'dj': the music files on this computer, for Rekordbox, Serato or Traktor. No format: a menu asks. */
    export(id: string, format?: ExportFormat | 'dj'): Promise<string | undefined>;
    /** Native menu listing playlists or wishlists; resolves to the chosen id (or a new one). */
    choose(kind: PlaylistKind): Promise<string | undefined>;
  };
  bandcamp: {
    /** Import the Bandcamp playlist open in Dig (or update the CampAmp playlist made from it); resolves to its id. */
    importCurrent(): Promise<string | undefined>;
    /** Tie a CampAmp playlist to the Bandcamp playlist open in Dig, to tick it off. */
    linkCurrent(playlistId: string): Promise<boolean>;
    unlink(playlistId: string): Promise<void>;
    /** Open your Playlists tab on Bandcamp in Dig. */
    openPlaylists(): Promise<void>;
    /** Read your Bandcamp playlists into CampAmp; resolves to a short summary. */
    syncPlaylists(): Promise<string | undefined>;
    copyText(text: string): Promise<void>;
  };
  browser: {
    navigate(input: string): Promise<void>;
    /** Open Bandcamp's sign-in page in the panel. */
    signIn(): Promise<void>;
    /** Back to the start page (Discover). */
    home(): Promise<void>;
    back(): Promise<void>;
    forward(): Promise<void>;
    reload(): Promise<void>;
    stop(): Promise<void>;
    showBuy(): Promise<void>;
    /** Open a release in Dig and point at Bandcamp's buy button. */
    buy(url: string): Promise<void>;
    setBounds(rect: Rect | null): void;
    openExternal(url: string): Promise<void>;
    onState(listener: (state: BrowserState) => void): () => void;
    onPage(listener: (report: PageReport) => void): () => void;
    getPage(): Promise<PageReport | undefined>;
  };
  player: {
    /** Fresh release details with stream links; may open the page in the background. */
    resolve(url: string, force?: boolean): Promise<Release | undefined>;
    onCommand(listener: (command: 'toggle' | 'next' | 'previous') => void): () => void;
  };
  menu: {
    releaseActions(release: Release | Card): Promise<void>;
  };
  onNavigate(listener: (view: string) => void): () => void;
  /** Short messages from the main process for the toast area. */
  onNotice(listener: (message: string) => void): () => void;
  platform: string;
}

declare global {
  interface Window {
    campamp: CampAmpApi;
  }
}
