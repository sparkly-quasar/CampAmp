// Data model shared by the main process, the preloads and the UI.

import type { DownloadPage } from './downloads.ts';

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
  /** For music you own, when signed in: Bandcamp's MP3 V0 stream. Never persisted either. */
  streamUrlHq?: string;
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
  /** For a track page: the album it belongs to, if any. */
  albumUrl?: string;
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

/**
 * 'playlist': music you own (in your Bandcamp collection).
 * 'wishlist': music you don't own yet, with buy links.
 */
export type PlaylistKind = 'playlist' | 'wishlist';

export interface Playlist {
  id: string;
  kind: PlaylistKind;
  name: string;
  entries: PlaylistEntry[];
  createdAt: number;
  updatedAt: number;
  /** The playlist on Bandcamp this one is tied to, if any. */
  bandcamp?: BandcampLink;
}

/** One track of a playlist on Bandcamp (bandcamp.com/<fan>/playlist/<slug>). */
export interface BandcampPlaylistTrack {
  title: string;
  artist?: string;
  /** The track's own page. */
  url?: string;
  albumUrl?: string;
  albumTitle?: string;
  artUrl?: string;
  /** Seconds. */
  duration?: number;
}

/** What the panel read from a playlist page on Bandcamp. */
export interface BandcampPlaylist {
  url: string;
  title: string;
  description?: string;
  isPrivate?: boolean;
  /** Bandcamp's count of tracks on it. */
  totalCount?: number;
  tracks: BandcampPlaylistTrack[];
  /** Every track was on the page (Bandcamp loads long playlists in parts). */
  complete: boolean;
}

/** A link to a playlist on Bandcamp, found on a page (your Playlists tab, say). */
export interface BandcampPlaylistLink {
  url: string;
  title: string;
}

/**
 * How a CampAmp playlist is tied to one on Bandcamp.
 * 'imported': made from the Bandcamp playlist, and follows it when it's read again.
 * 'copy': made in CampAmp and rebuilt on Bandcamp by hand; reading it ticks off the checklist.
 */
export interface BandcampLink {
  url: string;
  title: string;
  origin: 'imported' | 'copy';
  /** The Bandcamp playlist's tracks when it was last read. */
  tracks: BandcampPlaylistTrack[];
  complete: boolean;
  totalCount?: number;
  readAt: number;
}

export interface Settings {
  /** Fade releases you have already opened on Bandcamp listing pages. */
  dimSeen: boolean;
  volume: number;
  /** The first-run setup was finished or skipped. */
  onboarded?: boolean;
  /** On launch, read the first page of your fan page for new purchases and wishlist items (default on). */
  quickSync?: boolean;
  /** On launch, ask GitHub whether a newer CampAmp has been released (default on). */
  updateCheck?: boolean;
  /** A release the user chose to skip; it isn't offered again on launch. */
  skippedVersion?: string;
  /** The "what you can do here" card on Collection was closed. */
  hideCollectionIntro?: boolean;
}

/** A release in your Bandcamp collection or on your Bandcamp wishlist. */
export interface FanItem {
  /** First time CampAmp saw it there. */
  addedAt: number;
  /** Purchase (collection) or wishlisting (wishlist) date from Bandcamp, ISO. */
  date?: string;
}

export type FanTab = 'collection' | 'wishlist';

export interface SyncInfo {
  at: number;
  count: number;
  /** Bandcamp's own count of items, when the page showed it. */
  expected?: number;
  /** Last quick check for new items (first page only), when newer than a full sync. */
  checkedAt?: number;
}

export interface Library {
  version: 1;
  releases: Record<string, Release>;
  playlists: Playlist[];
  /** Release URL -> last time the user opened its page. */
  seen: Record<string, number>;
  /** Your Bandcamp fan account, once linked. */
  account?: { username: string; linkedAt: number };
  collection: Record<string, FanItem>;
  wishlist: Record<string, FanItem>;
  sync: Partial<Record<FanTab, SyncInfo>>;
  settings: Settings;
}

/** The default wishlist playlist, where quick saves go. */
export const DIG_PILE_ID = 'dig-pile';

/** Is this release yours: in your collection, or a track of an album that is? */
export function isOwned(library: Pick<Library, 'collection' | 'releases'>, url: string): boolean {
  if (library.collection[url]) return true;
  const albumUrl = library.releases[url]?.albumUrl;
  return !!albumUrl && !!library.collection[albumUrl];
}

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

/** A release listed on a fan page's collection or wishlist tab. */
export interface FanCard extends Card {
  /** Purchase or wishlisting date, ISO. */
  date?: string;
}

/** What the preload read from a Bandcamp fan page. */
export interface FanPage {
  username: string;
  tab: FanTab;
  /** The page says it belongs to the signed-in fan. */
  ownPage?: boolean;
  /** Bandcamp's count of items on this tab. */
  expected?: number;
  items: FanCard[];
}

/** What the Bandcamp panel's preload read from the page the user is on. */
export interface PageReport {
  url: string;
  title: string;
  release?: Release;
  cards: Card[];
  fan?: FanPage;
  /** A playlist page on Bandcamp. */
  bandcampPlaylist?: BandcampPlaylist;
  /** Links to playlists on Bandcamp found on the page. */
  playlistLinks?: BandcampPlaylistLink[];
  /** Username of the fan signed in to Bandcamp in the panel, when the page says. */
  signedInAs?: string;
  /** A purchase's download page: its formats and their links. */
  download?: DownloadPage;
}

export interface SyncState {
  running: boolean;
  tab?: FanTab;
  /** Loading every track of a long Bandcamp playlist: its title. */
  playlist?: string;
  loaded: number;
  expected?: number;
  /** Shown when a sync ends. */
  result?: string;
}

/** Why a save was refused. */
export type SaveRefusal = 'not-owned' | 'owned' | 'missing';

export interface SaveResult {
  added: number;
  refused?: SaveRefusal;
}

export type CardStatus = 'owned' | 'wishlist' | 'saved' | 'seen';

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

export type ExportFormat = 'csv' | 'm3u8' | 'json' | 'txt' | 'html';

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
