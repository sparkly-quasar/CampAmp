// The library lives in one JSON file in the app's user-data folder.

import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Library, Playlist, PlaylistEntry, Release } from '../shared/types.ts';
import { DIG_PILE_ID } from '../shared/types.ts';
import { mergeRelease, sanitizeRelease } from '../shared/sanitize.ts';
import type { ImportResult } from '../shared/export.ts';

const MAX_SEEN = 50000;

export function emptyLibrary(): Library {
  const now = Date.now();
  return {
    version: 1,
    releases: {},
    playlists: [{ id: DIG_PILE_ID, name: 'Dig Pile', entries: [], createdAt: now, updatedAt: now }],
    seen: {},
    settings: { dimSeen: true, volume: 0.8 }
  };
}

export class LibraryStore {
  private library: Library = emptyLibrary();
  private writeTimer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();
  private listeners = new Set<(library: Library) => void>();

  constructor(private readonly file: string) {}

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
      lib.playlists = data.playlists.filter(
        (p): p is Playlist => !!p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.entries)
      );
    }
    if (!lib.playlists.some((p) => p.id === DIG_PILE_ID)) lib.playlists.unshift(emptyLibrary().playlists[0]);
    if (data.seen && typeof data.seen === 'object') lib.seen = { ...data.seen };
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

  private changed(): void {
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

  isSaved(url: string): boolean {
    return this.library.playlists.some((p) => p.entries.some((e) => e.releaseUrl === url));
  }

  /** Store or refresh release details. Only updates releases already in the library unless `force`. */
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

  playlist(id: string): Playlist | undefined {
    return this.library.playlists.find((p) => p.id === id);
  }

  createPlaylist(name: string): Playlist {
    const now = Date.now();
    const playlist: Playlist = {
      id: randomUUID(),
      name: name.trim().slice(0, 120) || 'New playlist',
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

  /**
   * Add a release, or tracks of it, to a playlist. The same release (or track)
   * is not added twice to one playlist.
   */
  addToPlaylist(playlistId: string, release: Release, tracks?: PlaylistEntry['track'][]): number {
    const playlist = this.playlist(playlistId);
    if (!playlist) return 0;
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
    return added;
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

  /** Remove a release from every playlist. */
  removeRelease(url: string): void {
    for (const playlist of this.library.playlists) {
      const before = playlist.entries.length;
      playlist.entries = playlist.entries.filter((e) => e.releaseUrl !== url);
      if (playlist.entries.length !== before) playlist.updatedAt = Date.now();
    }
    this.pruneReleases();
    this.changed();
  }

  /** Drop stored details of releases no playlist uses any more. */
  private pruneReleases(): void {
    const used = new Set(this.library.playlists.flatMap((p) => p.entries.map((e) => e.releaseUrl)));
    for (const url of Object.keys(this.library.releases)) if (!used.has(url)) delete this.library.releases[url];
  }

  setSettings(settings: Partial<Library['settings']>): void {
    const next = { ...this.library.settings };
    if (typeof settings.dimSeen === 'boolean') next.dimSeen = settings.dimSeen;
    if (typeof settings.volume === 'number' && settings.volume >= 0 && settings.volume <= 1) next.volume = settings.volume;
    this.library.settings = next;
    this.changed();
  }

  importData(data: ImportResult): { playlists: number; releases: number } {
    for (const release of data.releases) {
      this.library.releases[release.url] = mergeRelease(this.library.releases[release.url], release);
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
      this.library.playlists.push({ ...playlist, name });
    }
    for (const [url, at] of Object.entries(data.seen)) {
      this.library.seen[url] = Math.max(this.library.seen[url] ?? 0, at);
    }
    this.changed();
    return { playlists: data.playlists.length, releases: data.releases.length };
  }
}
