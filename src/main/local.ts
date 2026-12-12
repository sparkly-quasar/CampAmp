// Music files on this computer: folders you pick (watched for changes) and,
// on a Mac, the Apple Music library. Only reads; never moves, renames or tags
// a file. The index lives in local-library.json next to the library.

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import {
  AUDIO_EXTENSIONS,
  PLAYABLE_EXTENSIONS,
  detailsFromName,
  extensionOf,
  matchReleases,
  type LocalFile,
  type LocalSource,
  type LocalState,
  type LocalTrack
} from '../shared/local.ts';
import type { Release } from '../shared/types.ts';

interface IndexFile {
  version: 1;
  sources: LocalSource[];
  tracks: LocalTrack[];
}

export const LOCAL_SCHEME = 'campamp-local';

const fileId = (filePath: string) => createHash('sha1').update(filePath).digest('hex').slice(0, 20);
const clean = (value: unknown, max = 300) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
const cleanNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);

/** Reads the Apple Music library through Apple's own read-only iTunesLibrary framework, via JavaScript for Automation. */
const APPLE_MUSIC_SCRIPT = `
ObjC.import('iTunesLibrary');
const error = Ref();
const library = $.ITLibrary.libraryWithAPIVersionError('1.0', error);
if (!library || library.isNil()) {
  throw new Error(error[0] && !error[0].isNil() ? ObjC.unwrap(error[0].localizedDescription) : 'The Apple Music library could not be opened.');
}
const text = (v) => (v && !v.isNil() ? ObjC.unwrap(v) : undefined);
const items = library.allMediaItems;
const out = [];
for (let i = 0; i < items.count; i++) {
  const item = items.objectAtIndex(i);
  // Songs only (ITLibMediaItemMediaKindSong), and only ones with a file on this Mac.
  // The bridge hands numbers back as strings.
  if (Number(item.mediaKind) !== 2 || item.location.isNil()) continue;
  const album = item.album;
  out.push({
    path: ObjC.unwrap(item.location.path),
    title: text(item.title),
    artist: item.artist.isNil() ? undefined : text(item.artist.name),
    album: album.isNil() ? undefined : text(album.title),
    albumArtist: album.isNil() ? undefined : text(album.albumArtist),
    trackNum: Number(item.trackNumber) || undefined,
    duration: Number(item.totalTime) / 1000 || undefined,
    comment: text(item.comments)
  });
}
JSON.stringify(out);
`;

function runAppleMusicScript(): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', APPLE_MUSIC_SCRIPT], { maxBuffer: 256 * 1024 * 1024, timeout: 5 * 60 * 1000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim().replace(/^.*?Error:\s*/, '') || error.message));
      try {
        const data = JSON.parse(stdout);
        resolve(Array.isArray(data) ? data : []);
      } catch {
        reject(new Error('Apple Music returned something unexpected.'));
      }
    });
  });
}

async function* walk(dir: string, depth = 0): AsyncGenerator<string> {
  if (depth > 24) return;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    // Symbolic links are skipped: they can loop, or lead out of the folder.
    if (entry.isDirectory()) {
      if (!/\.(app|bundle|photoslibrary|musiclibrary)$/i.test(entry.name)) yield* walk(full, depth + 1);
    } else if (entry.isFile() && AUDIO_EXTENSIONS.has(extensionOf(entry.name))) yield full;
  }
}

/** Run fn over items, a few at a time. */
async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

const sortTracks = (tracks: LocalTrack[]) =>
  [...tracks].sort((a, b) => (a.trackNum ?? 999) - (b.trackNum ?? 999) || (a.title ?? '').localeCompare(b.title ?? ''));

export class LocalLibrary {
  private sources: LocalSource[] = [];
  private tracks = new Map<string, LocalTrack>();
  private matches = new Map<string, LocalTrack[]>();
  private watchers = new Map<string, FSWatcher>();
  private watchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private scanning: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private releases: Iterable<Release> = [];
  /** Release URL -> the files CampAmp downloaded for it. */
  private pinned = new Map<string, string[]>();

  constructor(
    private readonly file: string,
    private readonly onChange: (state: LocalState) => void
  ) {}

  async load(): Promise<void> {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8')) as IndexFile;
      this.sources = Array.isArray(data.sources) ? data.sources.filter((s) => s && typeof s.id === 'string') : [];
      for (const t of Array.isArray(data.tracks) ? data.tracks : []) {
        if (t && typeof t.id === 'string' && typeof t.path === 'string') this.tracks.set(t.id, t);
      }
    } catch {
      /* no index yet */
    }
  }

  /** Start watching folders and refresh every source in the background. */
  start(): void {
    for (const source of this.sources) {
      if (source.kind === 'folder') this.watchFolder(source);
      void this.scan(source.id);
    }
  }

  state(): LocalState {
    const downloaded: Record<string, number> = {};
    for (const [url, files] of this.matches) downloaded[url] = files.length;
    return { sources: this.sources.map((s) => ({ ...s })), scanning: this.scanning, files: this.tracks.size, downloaded };
  }

  /** Match again against the library's releases (call when they change). */
  setReleases(releases: Iterable<Release>): void {
    this.releases = releases;
    this.rematch();
  }

  /** Files CampAmp downloaded belong to their release, whatever their tags say. */
  setPinned(pinned: Map<string, string[]>): void {
    this.pinned = pinned;
    this.rematch();
  }

  /**
   * Make sure a folder's files are indexed: scan the watched folder it is in, or
   * start watching it. A watched folder inside it is folded into it (the files
   * are the same; they are read again under the new folder).
   */
  async ensureWatched(folder: string): Promise<void> {
    const resolved = path.resolve(folder);
    const covering = this.sources.find((s) => s.kind === 'folder' && s.path && (s.path === resolved || resolved.startsWith(s.path + path.sep)));
    if (covering) {
      await this.scan(covering.id);
      return;
    }
    for (const inside of this.sources.filter((s) => s.kind === 'folder' && s.path?.startsWith(resolved + path.sep))) {
      this.removeSource(inside.id);
    }
    const source = await this.addFolder(resolved);
    if (source) await this.scan(source.id);
  }

  /** Apple Music has no change notifications: read it again when CampAmp comes to the front, at most this often. */
  refreshAppleMusic(maxAgeMs = 10 * 60 * 1000): void {
    const source = this.sources.find((s) => s.kind === 'apple-music');
    if (source && !this.scanning && Date.now() - (source.scannedAt ?? 0) > maxAgeMs) void this.scan(source.id);
  }

  async addFolder(folder: string): Promise<LocalSource | undefined> {
    const resolved = path.resolve(folder);
    const existing = this.sources.find((s) => s.kind === 'folder' && s.path === resolved);
    if (existing) return existing;
    // A folder inside (or around) one already watched would only list the same files twice.
    if (this.sources.some((s) => s.path && (resolved.startsWith(s.path + path.sep) || s.path.startsWith(resolved + path.sep)))) {
      throw new Error('That folder is inside, or contains, a folder CampAmp already watches.');
    }
    const source: LocalSource = { id: randomUUID(), kind: 'folder', path: resolved, addedAt: Date.now() };
    this.sources.push(source);
    this.watchFolder(source);
    this.changed();
    void this.scan(source.id);
    return source;
  }

  addAppleMusic(): LocalSource {
    const existing = this.sources.find((s) => s.kind === 'apple-music');
    if (existing) return existing;
    const source: LocalSource = { id: randomUUID(), kind: 'apple-music', addedAt: Date.now() };
    this.sources.push(source);
    this.changed();
    void this.scan(source.id);
    return source;
  }

  removeSource(id: string): void {
    this.watchers.get(id)?.close();
    this.watchers.delete(id);
    this.sources = this.sources.filter((s) => s.id !== id);
    for (const [key, track] of this.tracks) if (track.sourceId === id) this.tracks.delete(key);
    this.rematch();
  }

  /** Scan one source again, or all of them; one scan runs at a time. */
  scan(id?: string): Promise<void> {
    const ids = id ? [id] : this.sources.map((s) => s.id);
    const run = async () => {
      for (const sourceId of ids) {
        const source = this.sources.find((s) => s.id === sourceId);
        if (!source) continue;
        this.scanning = source.id;
        this.changed(false);
        try {
          if (source.kind === 'folder') await this.scanFolder(source);
          else await this.scanAppleMusic(source);
          source.error = undefined;
        } catch (error) {
          source.error = error instanceof Error ? error.message : String(error);
        }
        source.scannedAt = Date.now();
        source.files = [...this.tracks.values()].filter((t) => t.sourceId === source.id).length;
        this.scanning = undefined;
        this.rematch();
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Matched files for a release, in track order, for the player. */
  filesFor(releaseUrl: string): LocalFile[] {
    return (this.matches.get(releaseUrl) ?? []).map((t) => ({
      id: t.id,
      title: t.title ?? path.basename(t.path),
      trackNum: t.trackNum,
      duration: t.duration,
      src: `${LOCAL_SCHEME}://file/${t.id}`,
      playable: PLAYABLE_EXTENSIONS.has(extensionOf(t.path))
    }));
  }

  /** Path of a file that is in the index and matched to a release; nothing else is ever served. */
  matchedPath(id: string): string | undefined {
    const track = this.tracks.get(id);
    if (!track) return undefined;
    for (const files of this.matches.values()) if (files.includes(track)) return track.path;
    return undefined;
  }

  /** Matched files for a release with their paths, for exporting to DJ software. */
  tracksFor(releaseUrl: string): LocalTrack[] {
    return [...(this.matches.get(releaseUrl) ?? [])];
  }

  firstPath(releaseUrl: string): string | undefined {
    return this.matches.get(releaseUrl)?.[0]?.path;
  }

  stop(): Promise<void> {
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    return this.save();
  }

  // ---------- scanning ----------

  private async scanFolder(source: LocalSource): Promise<void> {
    const root = source.path!;
    const stat = await fs.stat(root).catch(() => undefined);
    if (!stat?.isDirectory()) throw new Error('The folder is missing. Was it moved, or is its drive disconnected?');
    const found = new Set<string>();
    const toRead: { filePath: string; mtimeMs: number; size: number; online: boolean }[] = [];
    for await (const filePath of walk(root)) {
      const id = fileId(filePath);
      found.add(id);
      const s = await fs.stat(filePath).catch(() => undefined);
      if (!s) continue;
      const known = this.tracks.get(id);
      if (known && known.mtimeMs === s.mtimeMs && known.size === s.size && known.sourceId === source.id) continue;
      // A file with a size but no blocks on disk is an online-only cloud file (Dropbox, iCloud...):
      // reading its tags would download it, so it is known by its name until it's on disk.
      toRead.push({ filePath, mtimeMs: s.mtimeMs, size: s.size, online: s.size > 0 && s.blocks === 0 });
    }
    for (const [id, track] of this.tracks) if (track.sourceId === source.id && !found.has(id)) this.tracks.delete(id);

    let sinceUpdate = 0;
    await eachLimited(toRead, 6, async ({ filePath, mtimeMs, size, online }) => {
      const track: LocalTrack = { id: fileId(filePath), sourceId: source.id, path: filePath, mtimeMs, size };
      const fromName = detailsFromName(filePath);
      if (!online) {
        try {
          const { common, format } = await parseFile(filePath, { duration: false, skipCovers: true });
          track.title = clean(common.title);
          track.artist = clean(common.artist);
          track.albumArtist = clean(common.albumArtist);
          track.album = clean(common.album);
          track.trackNum = cleanNumber(common.trackNumber);
          track.duration = cleanNumber(format.duration);
          track.comment = clean((common.comments ?? []).map((c: string | { text?: string }) => (typeof c === 'string' ? c : c?.text)).filter(Boolean).join(' '), 500);
        } catch {
          /* unreadable tags: fall back to the name */
        }
      }
      if (!track.title && !track.album) Object.assign(track, fromName, { fromName: true });
      else {
        track.title ??= fromName.title;
        track.artist ??= fromName.artist;
        track.album ??= fromName.album;
        track.trackNum ??= fromName.trackNum;
      }
      this.tracks.set(track.id, track);
      // Show progress on big first scans.
      if (++sinceUpdate >= 250) {
        sinceUpdate = 0;
        this.rematch();
      }
    });
  }

  private async scanAppleMusic(source: LocalSource): Promise<void> {
    if (process.platform !== 'darwin') throw new Error('The Apple Music library is only on macOS.');
    const items = await runAppleMusicScript();
    const found = new Set<string>();
    for (const raw of items) {
      const item = raw as Record<string, unknown>;
      const filePath = clean(item.path, 4096);
      if (!filePath || !AUDIO_EXTENSIONS.has(extensionOf(filePath))) continue;
      const id = fileId(filePath);
      // The same file in a watched folder is already listed.
      const existing = this.tracks.get(id);
      if (existing && existing.sourceId !== source.id) continue;
      found.add(id);
      this.tracks.set(id, {
        id,
        sourceId: source.id,
        path: filePath,
        title: clean(item.title),
        artist: clean(item.artist),
        albumArtist: clean(item.albumArtist),
        album: clean(item.album),
        trackNum: cleanNumber(item.trackNum),
        duration: cleanNumber(item.duration),
        comment: clean(item.comment, 500)
      });
    }
    for (const [id, track] of this.tracks) if (track.sourceId === source.id && !found.has(id)) this.tracks.delete(id);
  }

  private watchFolder(source: LocalSource): void {
    if (!source.path || this.watchers.has(source.id)) return;
    try {
      const watcher = watch(source.path, { recursive: true }, (_event, name) => {
        if (name && !AUDIO_EXTENSIONS.has(extensionOf(String(name))) && extensionOf(String(name))) return;
        // Copying an album in fires many events: wait for it to settle.
        clearTimeout(this.watchTimers.get(source.id));
        this.watchTimers.set(source.id, setTimeout(() => void this.scan(source.id), 4000));
      });
      watcher.on('error', () => {
        this.watchers.delete(source.id);
      });
      this.watchers.set(source.id, watcher);
    } catch {
      /* the folder is gone; the scan reports it */
    }
  }

  // ---------- results ----------

  private rematch(): void {
    this.matches = matchReleases(this.releases, this.tracks.values());
    if (this.pinned.size) {
      const byPath = new Map([...this.tracks.values()].map((t) => [t.path, t]));
      for (const [url, files] of this.pinned) {
        const found = files.map((f) => byPath.get(f)).filter((t): t is LocalTrack => !!t);
        // Exactly what Bandcamp gave for this release, unless tags found more (some of these deleted since, say).
        if (found.length && found.length >= (this.matches.get(url)?.length ?? 0)) this.matches.set(url, sortTracks(found));
      }
    }
    this.changed();
  }

  private changed(persist = true): void {
    this.onChange(this.state());
    if (!persist) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), 1500);
  }

  private async save(): Promise<void> {
    clearTimeout(this.saveTimer);
    const data: IndexFile = { version: 1, sources: this.sources, tracks: [...this.tracks.values()] };
    const tmp = `${this.file}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
      await fs.rename(tmp, this.file);
    } catch (error) {
      console.error('Could not save the local music index', error);
    }
  }
}
