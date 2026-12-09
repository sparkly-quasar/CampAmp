// The library lives in one JSON file in the app's user-data folder.

import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  BandcampPlaylist,
  FanCard,
  FanItem,
  FanTab,
  Library,
  Playlist,
  PlaylistEntry,
  PlaylistKind,
  Release,
  SaveResult,
  TrackInfo
} from '../shared/types.ts';
import { DIG_PILE_ID, isOwned } from '../shared/types.ts';
import { cleanUsername, mergeRelease, releaseFromCard, sanitizeRelease } from '../shared/sanitize.ts';
import type { ImportResult } from '../shared/export.ts';
import { entriesFromBandcamp, linkFrom } from '../shared/bcplaylist.ts';

const MAX_SEEN = 50000;

function digPile(): Playlist {
  const now = Date.now();
  return { id: DIG_PILE_ID, kind: 'wishlist', name: 'Dig Pile', entries: [], createdAt: now, updatedAt: now };
}

export function emptyLibrary(): Library {
  return {
    version: 1,
    releases: {},
    playlists: [digPile()],
    seen: {},
    collection: {},
    wishlist: {},
    sync: {},
    settings: { dimSeen: true, volume: 0.8 }
  };
}

export class LibraryStore {
  private library: Library = emptyLibrary();
  private writeTimer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();
  private listeners = new Set<(library: Library) => void>();

  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  async load(): Promise<void> {
    try {
      const text = await fs.readFile(this.file, 'utf8');
      this.library = this.repair(JSON.parse(text));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Keep the unreadable file for the user rather than overwriting it.
        const backup = `${this.file}.broken-${Date.now()}`;
        await fs.rename(this.file, backup).catch(() => undefined);
        console.error(`Library file could not be read; moved it to ${backup}`, error);
      }
      this.library = emptyLibrary();
    }
  }

  private repair(raw: unknown): Library {
    const lib = emptyLibrary();
    if (!raw || typeof raw !== 'object') return lib;
    const data = raw as Partial<Library>;
    for (const value of Object.values(data.releases ?? {})) {
      const release = sanitizeRelease(value);
      if (release) lib.releases[release.url] = release;
    }
    if (Array.isArray(data.playlists) && data.playlists.length) {
      lib.playlists = data.playlists
        .filter((p): p is Playlist => !!p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.entries))
        // Lists from before playlist kinds existed could hold anything: keep them as wishlists.
        .map((p) => ({ ...p, kind: p.id === DIG_PILE_ID ? 'wishlist' : p.kind === 'playlist' ? 'playlist' : 'wishlist' }));
    }
    if (!lib.playlists.some((p) => p.id === DIG_PILE_ID)) lib.playlists.unshift(digPile());
    if (data.seen && typeof data.seen === 'object') lib.seen = { ...data.seen };
    if (data.collection && typeof data.collection === 'object') lib.collection = { ...data.collection };
    if (data.wishlist && typeof data.wishlist === 'object') lib.wishlist = { ...data.wishlist };
    if (data.sync && typeof data.sync === 'object') lib.sync = { ...data.sync };
    const username = cleanUsername(data.account?.username);
    if (username) lib.account = { username, linkedAt: data.account?.linkedAt ?? Date.now() };
    if (data.settings) lib.settings = { ...lib.settings, ...data.settings };
    return lib;
  }

  get(): Library {
    return this.library;
  }

  onChange(listener: (library: Library) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private batchDepth = 0;
  private batchDirty = false;

  /** Run several changes, telling listeners once at the end. */
  batch<T>(fn: () => T): T {
    this.batchDepth++;
    try {
      return fn();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.batchDirty) {
        this.batchDirty = false;
        this.changed();
      }
    }
  }

  private changed(): void {
    if (this.batchDepth > 0) {
      this.batchDirty = true;
      return;
    }
    for (const listener of this.listeners) listener(this.library);
    clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => void this.flush(), 400);
  }

  /** Write atomically: a temp file renamed over the real one. */
  flush(): Promise<void> {
    clearTimeout(this.writeTimer);
    const snapshot = JSON.stringify(this.library);
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, snapshot, 'utf8');
      await fs.rename(tmp, this.file);
    });
    return this.writing.catch((error) => console.error('Could not save library', error));
  }

  isOwned(url: string): boolean {
    return isOwned(this.library, url);
  }

  isSaved(url: string): boolean {
    return this.library.playlists.some((p) => p.entries.some((e) => e.releaseUrl === url));
  }

  /** Store or refresh release details, for releases the library already uses (or when forced). */
  upsertRelease(release: Release, force = false): void {
    const stored = this.library.releases[release.url];
    if (!stored && !force) return;
    this.library.releases[release.url] = mergeRelease(stored, release);
    this.changed();
  }

  markSeen(url: string): void {
    this.library.seen[url] = Date.now();
    const keys = Object.keys(this.library.seen);
    if (keys.length > MAX_SEEN) {
      const oldest = keys.sort((a, b) => this.library.seen[a] - this.library.seen[b]).slice(0, keys.length - MAX_SEEN);
      for (const key of oldest) delete this.library.seen[key];
    }
    this.changed();
  }

  clearSeen(): void {
    this.library.seen = {};
    this.changed();
  }

  forgetSeen(url: string): void {
    delete this.library.seen[url];
    this.changed();
  }

  // ---------- your Bandcamp account ----------

  linkAccount(username: string): void {
    const clean = cleanUsername(username);
    if (!clean) return;
    if (this.library.account?.username !== clean) {
      // A different fan: what was synced belonged to the previous one.
      this.library.collection = {};
      this.library.wishlist = {};
      this.library.sync = {};
    }
    this.library.account = { username: clean, linkedAt: Date.now() };
    this.pruneReleases();
    this.changed();
  }

  unlinkAccount(): void {
    delete this.library.account;
    this.library.collection = {};
    this.library.wishlist = {};
    this.library.sync = {};
    this.pruneReleases();
    this.changed();
  }

  /**
   * Record items read from your fan page. `complete` means every item on the
   * tab was loaded, so anything no longer there is dropped.
   */
  /**
   * complete: the whole tab loaded, so items not in it are dropped.
   * quick: only the first page was read (newest items); nothing is dropped and
   * the last full sync's time is kept.
   */
  recordFanItems(tab: FanTab, items: FanCard[], options: { complete?: boolean; quick?: boolean; expected?: number } = {}): void {
    const target: Record<string, FanItem> = this.library[tab];
    const now = Date.now();
    for (const item of items) {
      const existing = target[item.url];
      target[item.url] = { addedAt: existing?.addedAt ?? now, date: item.date ?? existing?.date };
      const stored = this.library.releases[item.url];
      if (!stored) this.library.releases[item.url] = releaseFromCard(item);
      else if (!stored.artUrl && item.artUrl) stored.artUrl = item.artUrl;
    }
    if (options.complete) {
      const present = new Set(items.map((i) => i.url));
      for (const url of Object.keys(target)) if (!present.has(url)) delete target[url];
      this.pruneReleases();
    }
    if (options.quick && !options.complete) {
      const previous = this.library.sync[tab];
      this.library.sync[tab] = {
        // 0 until a full sync has run, so the header doesn't claim one did.
        at: previous?.at ?? 0,
        count: Object.keys(target).length,
        expected: options.expected ?? previous?.expected,
        checkedAt: now
      };
    } else if (options.complete || items.length) {
      this.library.sync[tab] = {
        at: now,
        count: Object.keys(target).length,
        expected: options.expected ?? this.library.sync[tab]?.expected
      };
    }
    this.changed();
  }

  // ---------- playlists ----------

  playlist(id: string): Playlist | undefined {
    return this.library.playlists.find((p) => p.id === id);
  }

  createPlaylist(name: string, kind: PlaylistKind): Playlist {
    const now = Date.now();
    const playlist: Playlist = {
      id: randomUUID(),
      kind,
      name: name.trim().slice(0, 120) || (kind === 'wishlist' ? 'New wishlist' : 'New playlist'),
      entries: [],
      createdAt: now,
      updatedAt: now
    };
    this.library.playlists.push(playlist);
    this.changed();
    return playlist;
  }

  renamePlaylist(id: string, name: string): void {
    const playlist = this.playlist(id);
    const clean = name.trim().slice(0, 120);
    if (!playlist || !clean) return;
    playlist.name = clean;
    playlist.updatedAt = Date.now();
    this.changed();
  }

  deletePlaylist(id: string): void {
    if (id === DIG_PILE_ID) return;
    this.library.playlists = this.library.playlists.filter((p) => p.id !== id);
    this.pruneReleases();
    this.changed();
  }

  /** Which kind of list a release may go in: playlists for what you own, wishlists for the rest. */
  kindFor(release: Pick<Release, 'url' | 'albumUrl'>): PlaylistKind {
    const owned = this.isOwned(release.url) || (!!release.albumUrl && !!this.library.collection[release.albumUrl]);
    return owned ? 'playlist' : 'wishlist';
  }

  /**
   * Add a release, or tracks of it, to a playlist. Playlists only take music
   * you own; wishlists only take music you don't. Nothing is added twice.
   */
  addToPlaylist(playlistId: string, release: Release, tracks?: PlaylistEntry['track'][]): SaveResult {
    const playlist = this.playlist(playlistId);
    if (!playlist) return { added: 0, refused: 'missing' };
    // The release may be a track page just read, not stored yet: check its album too.
    const owned = this.isOwned(release.url) || (!!release.albumUrl && !!this.library.collection[release.albumUrl]);
    if (playlist.kind === 'playlist' && !owned) return { added: 0, refused: 'not-owned' };
    if (playlist.kind === 'wishlist' && owned) return { added: 0, refused: 'owned' };
    if (!this.library.releases[release.url] || release.updatedAt > 0) this.upsertRelease(release, true);
    const now = Date.now();
    const sameTrack = (a?: PlaylistEntry['track'], b?: PlaylistEntry['track']) =>
      a?.title === b?.title && a?.trackNum === b?.trackNum;
    let added = 0;
    for (const track of tracks?.length ? tracks : [undefined]) {
      const exists = playlist.entries.some((e) => e.releaseUrl === release.url && sameTrack(e.track, track));
      if (exists) continue;
      playlist.entries.push({ id: randomUUID(), releaseUrl: release.url, track, addedAt: now });
      added++;
    }
    if (added) {
      playlist.updatedAt = now;
      this.changed();
    }
    return { added };
  }

  /**
   * Track lists Bandcamp's fan page gave for releases in the library. They fill
   * in releases whose tracks CampAmp hadn't read; a release page read later
   * (with stream links and track pages) replaces them.
   */
  applyTrackLists(lists: Array<{ url: string; tracks: TrackInfo[] }>): number {
    let changed = 0;
    for (const { url, tracks } of lists) {
      const release = this.library.releases[url];
      if (!release || !tracks.length || (release.tracks?.length ?? 0) >= tracks.length) continue;
      release.tracks = release.kind === 'track' ? tracks.slice(0, 1) : tracks;
      changed++;
    }
    if (changed) this.changed();
    return changed;
  }

  // ---------- playlists on Bandcamp ----------

  /** The CampAmp playlist tied to a Bandcamp playlist, if any. */
  linkedTo(bandcampUrl: string): Playlist | undefined {
    return this.library.playlists.find((p) => p.bandcamp?.url === bandcampUrl);
  }

  /**
   * A Bandcamp playlist was read. Playlists tied to it note its tracks (ticking
   * off a CampAmp playlist you rebuilt there); one imported from it follows it,
   * once the whole playlist was read. Returns the tied playlist.
   */
  noteBandcampPlaylist(bc: BandcampPlaylist): Playlist | undefined {
    const linked = this.linkedTo(bc.url);
    if (!linked) return undefined;
    // Part of a long playlist (just its page) doesn't replace a full read of it.
    if (!bc.complete && linked.bandcamp!.complete && bc.tracks.length < linked.bandcamp!.tracks.length) return linked;
    linked.bandcamp = linkFrom(bc, linked.bandcamp!.origin);
    if (linked.bandcamp.origin === 'imported' && bc.complete) this.fillFromBandcamp(linked, bc);
    this.changed();
    return linked;
  }

  /** Make a CampAmp playlist from a Bandcamp playlist, or bring the one made earlier up to date. */
  importBandcampPlaylist(bc: BandcampPlaylist): { playlist: Playlist; created: boolean } {
    const linked = this.linkedTo(bc.url);
    if (linked) {
      linked.bandcamp = linkFrom(bc, linked.bandcamp!.origin);
      // A playlist you made in CampAmp keeps its own order; one made from Bandcamp's follows it.
      if (linked.bandcamp.origin === 'imported') this.fillFromBandcamp(linked, bc);
      this.changed();
      return { playlist: linked, created: false };
    }
    // You rebuilt a CampAmp playlist on Bandcamp under the same name: tick that one off rather than making a twin.
    const twin = this.library.playlists.find(
      (p) => p.kind === 'playlist' && !p.bandcamp && p.name.trim().toLowerCase() === bc.title.trim().toLowerCase()
    );
    if (twin) {
      this.linkBandcamp(twin.id, bc);
      return { playlist: twin, created: false };
    }
    const now = Date.now();
    const names = new Set(this.library.playlists.map((p) => p.name));
    let name = bc.title.slice(0, 120);
    for (let n = 2; names.has(name); n++) name = `${bc.title.slice(0, 110)} (${n})`;
    const playlist: Playlist = {
      id: randomUUID(),
      kind: 'playlist',
      name,
      entries: [],
      createdAt: now,
      updatedAt: now,
      bandcamp: linkFrom(bc, 'imported')
    };
    this.fillFromBandcamp(playlist, bc);
    this.library.playlists.push(playlist);
    this.changed();
    return { playlist, created: true };
  }

  private fillFromBandcamp(playlist: Playlist, bc: BandcampPlaylist): void {
    const now = Date.now();
    const entries: PlaylistEntry[] = [];
    for (const { release, track } of entriesFromBandcamp(bc, (url) => this.isOwned(url))) {
      if (!this.library.releases[release.url]) this.library.releases[release.url] = release;
      else if (!this.library.releases[release.url].artUrl && release.artUrl) this.library.releases[release.url].artUrl = release.artUrl;
      entries.push({ id: randomUUID(), releaseUrl: release.url, track, addedAt: now });
    }
    playlist.entries = entries;
    // Your own Bandcamp playlists only hold music you own; someone else's may not.
    playlist.kind = entries.every((e) => this.isOwned(e.releaseUrl)) ? 'playlist' : 'wishlist';
    playlist.updatedAt = now;
    this.pruneReleases();
  }

  /** Tie a CampAmp playlist to the copy you built on Bandcamp, to tick it off. */
  linkBandcamp(playlistId: string, bc: BandcampPlaylist): boolean {
    const playlist = this.playlist(playlistId);
    if (!playlist) return false;
    for (const other of this.library.playlists) if (other.bandcamp?.url === bc.url && other !== playlist) delete other.bandcamp;
    playlist.bandcamp = linkFrom(bc, 'copy');
    playlist.updatedAt = Date.now();
    this.changed();
    return true;
  }

  unlinkBandcamp(playlistId: string): void {
    const playlist = this.playlist(playlistId);
    if (!playlist?.bandcamp) return;
    delete playlist.bandcamp;
    this.changed();
  }

  removeEntries(playlistId: string, entryIds: string[]): void {
    const playlist = this.playlist(playlistId);
    if (!playlist) return;
    const remove = new Set(entryIds);
    playlist.entries = playlist.entries.filter((e) => !remove.has(e.id));
    playlist.updatedAt = Date.now();
    this.pruneReleases();
    this.changed();
  }

  /** Drop everything you now own from a wishlist. */
  removeOwned(playlistId: string): number {
    const playlist = this.playlist(playlistId);
    if (!playlist || playlist.kind !== 'wishlist') return 0;
    const owned = playlist.entries.filter((e) => this.isOwned(e.releaseUrl)).map((e) => e.id);
    if (owned.length) this.removeEntries(playlistId, owned);
    return owned.length;
  }

  moveEntry(playlistId: string, entryId: string, toIndex: number): void {
    const playlist = this.playlist(playlistId);
    if (!playlist) return;
    const from = playlist.entries.findIndex((e) => e.id === entryId);
    if (from < 0) return;
    const [entry] = playlist.entries.splice(from, 1);
    const index = Math.max(0, Math.min(playlist.entries.length, toIndex));
    playlist.entries.splice(index, 0, entry);
    playlist.updatedAt = Date.now();
    this.changed();
  }

  /** Remove a release from every playlist and wishlist (not from your Bandcamp collection). */
  removeRelease(url: string): void {
    for (const playlist of this.library.playlists) {
      const before = playlist.entries.length;
      playlist.entries = playlist.entries.filter((e) => e.releaseUrl !== url);
      if (playlist.entries.length !== before) playlist.updatedAt = Date.now();
    }
    this.pruneReleases();
    this.changed();
  }

  /** Drop stored details of releases nothing uses any more. */
  private pruneReleases(): void {
    const used = new Set([
      ...this.library.playlists.flatMap((p) => p.entries.map((e) => e.releaseUrl)),
      ...Object.keys(this.library.collection),
      ...Object.keys(this.library.wishlist)
    ]);
    for (const url of Object.keys(this.library.releases)) if (!used.has(url)) delete this.library.releases[url];
  }

  setSettings(settings: Partial<Library['settings']>): void {
    const next = { ...this.library.settings };
    if (typeof settings.dimSeen === 'boolean') next.dimSeen = settings.dimSeen;
    if (typeof settings.volume === 'number' && settings.volume >= 0 && settings.volume <= 1) next.volume = settings.volume;
    if (typeof settings.onboarded === 'boolean') next.onboarded = settings.onboarded;
    if (typeof settings.quickSync === 'boolean') next.quickSync = settings.quickSync;
    if (typeof settings.updateCheck === 'boolean') next.updateCheck = settings.updateCheck;
    if (typeof settings.hideCollectionIntro === 'boolean') next.hideCollectionIntro = settings.hideCollectionIntro;
    if (typeof settings.skippedVersion === 'string' && settings.skippedVersion.length < 64) next.skippedVersion = settings.skippedVersion;
    this.library.settings = next;
    this.changed();
  }

  importData(data: ImportResult): { playlists: number; releases: number } {
    for (const release of data.releases) {
      this.library.releases[release.url] = mergeRelease(this.library.releases[release.url], release);
    }
    // A library backup brings its collection along when it's the same (or no) linked fan.
    if (data.username && (!this.library.account || this.library.account.username === data.username)) {
      this.library.account = this.library.account ?? { username: data.username, linkedAt: Date.now() };
      Object.assign(this.library.collection, data.collection);
      Object.assign(this.library.wishlist, data.wishlist);
    }
    const names = new Set(this.library.playlists.map((p) => p.name));
    for (const playlist of data.playlists) {
      let name = playlist.name;
      for (let n = 2; names.has(name); n++) name = `${playlist.name} (${n})`;
      names.add(name);
      // Entries whose release details were not in the file still need a record.
      for (const entry of playlist.entries) {
        if (!this.library.releases[entry.releaseUrl]) {
          const release = sanitizeRelease({ url: entry.releaseUrl, title: entry.releaseUrl.split('/').pop() ?? 'Release', updatedAt: 0 });
          if (release) this.library.releases[release.url] = release;
        }
      }
      // Someone else's playlist holds music you may not own: it arrives as a wishlist.
      const kind: PlaylistKind =
        playlist.kind === 'playlist' && playlist.entries.every((e) => this.isOwned(e.releaseUrl)) ? 'playlist' : 'wishlist';
      this.library.playlists.push({ ...playlist, kind, name });
    }
    for (const [url, at] of Object.entries(data.seen)) {
      this.library.seen[url] = Math.max(this.library.seen[url] ?? 0, at);
    }
    this.changed();
    return { playlists: data.playlists.length, releases: data.releases.length };
  }
}
