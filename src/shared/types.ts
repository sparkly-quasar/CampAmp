// Data model shared by the main process, the preloads and the UI.

export type ReleaseKind = 'album' | 'track';

export interface TrackInfo {
  title: string;
  artist?: string;
  trackNum?: number;
  /** Seconds. */
  duration?: number;
  /** Canonical page URL of the track, when Bandcamp gives one. */
  url?: string;
  /**
   * Short-lived 128 kbps preview stream from the page the user viewed.
   * Never persisted: Bandcamp's stream links expire.
   */
  streamUrl?: string;
}

/** A Bandcamp album or track page, identified by its canonical URL. */
export interface Release {
  url: string;
  kind: ReleaseKind;
  title: string;
  artist: string;
  artUrl?: string;
  tags: string[];
  /** ISO date, yyyy-mm-dd. */
  releaseDate?: string;
  label?: string;
  location?: string;
  price?: number;
  currency?: string;
  nameYourPrice?: boolean;
  tracks?: TrackInfo[];
  /** When the details were last read from a page the user opened. */
  updatedAt: number;
}

/** A playlist entry is either a whole release or one track of it. */
export interface PlaylistEntry {
  id: string;
  releaseUrl: string;
  /** Set for a single track; absent for the whole release. */
  track?: { title: string; trackNum?: number; url?: string; duration?: number };
  addedAt: number;
}

export interface Playlist {
  id: string;
  name: string;
  entries: PlaylistEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface Settings {
  /** Fade releases you have already opened on Bandcamp listing pages. */
  dimSeen: boolean;
  volume: number;
}

export interface Library {
  version: 1;
  releases: Record<string, Release>;
  playlists: Playlist[];
  /** Release URL -> last time the user opened its page. */
  seen: Record<string, number>;
  settings: Settings;
}

export const DIG_PILE_ID = 'dig-pile';

/** A release found on a Bandcamp listing page (search, Discover, tag, fan page...). */
export interface Card {
  url: string;
  kind?: ReleaseKind;
  title: string;
  artist?: string;
  artUrl?: string;
  tags?: string[];
  releaseDate?: string;
  /** Page the card was found on. */
  foundOn?: string;
}

/** What the Bandcamp panel's preload read from the page the user is on. */
export interface PageReport {
  url: string;
  title: string;
  release?: Release;
  cards: Card[];
}

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export type ExportFormat = 'csv' | 'm3u8' | 'json' | 'txt';

export type CardStatus = 'saved' | 'seen';

export interface QueueItem {
  key: string;
  releaseUrl: string;
  releaseTitle: string;
  artist: string;
  artUrl?: string;
  title: string;
  trackNum?: number;
  duration?: number;
  trackUrl?: string;
  /** A whole release whose track list is not known yet; expanded when it is played. */
  expand?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
