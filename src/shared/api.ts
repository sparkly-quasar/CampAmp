// The API the main window's preload exposes to the UI as `window.campamp`.

import type {
  BrowserState,
  Card,
  ExportFormat,
  Library,
  PageReport,
  PlaylistEntry,
  Rect,
  Release
} from './types.ts';

export interface CampAmpApi {
  library: {
    get(): Promise<Library>;
    onChange(listener: (library: Library) => void): () => void;
    saveRelease(release: Release | Card, playlistId?: string, tracks?: PlaylistEntry['track'][]): Promise<number>;
    removeRelease(url: string): Promise<void>;
    clearSeen(): Promise<void>;
    forgetSeen(url: string): Promise<void>;
    setSettings(settings: Partial<Library['settings']>): Promise<void>;
    exportAll(): Promise<string | undefined>;
    import(): Promise<{ playlists: number; releases: number } | undefined>;
  };
  playlists: {
    create(name: string): Promise<string>;
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    removeEntries(id: string, entryIds: string[]): Promise<void>;
    moveEntry(id: string, entryId: string, toIndex: number): Promise<void>;
    export(id: string, format?: ExportFormat): Promise<string | undefined>;
    /** Native menu listing playlists; resolves to the chosen id (or a new one). */
    choose(): Promise<string | undefined>;
  };
  browser: {
    navigate(input: string): Promise<void>;
    back(): Promise<void>;
    forward(): Promise<void>;
    reload(): Promise<void>;
    stop(): Promise<void>;
    showBuy(): Promise<void>;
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
  platform: string;
}

declare global {
  interface Window {
    campamp: CampAmpApi;
  }
}
