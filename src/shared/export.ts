// Playlist and library export/import formats.

import type { ExportFormat, Library, Playlist, PlaylistEntry, Release } from './types.ts';
import { sanitizeRelease } from './sanitize.ts';

export interface ExportRow {
  position: number;
  artist: string;
  title: string;
  release: string;
  kind: 'release' | 'track';
  label?: string;
  releaseDate?: string;
  tags: string[];
  duration?: number;
  url: string;
}

/** One row per entry; whole-release entries expand to their tracks when known. */
export function playlistRows(playlist: Playlist, releases: Record<string, Release>, expandReleases = true): ExportRow[] {
  const rows: ExportRow[] = [];
  for (const entry of playlist.entries) {
    const release = releases[entry.releaseUrl];
    const base = {
      release: release?.title ?? entry.releaseUrl,
      label: release?.label,
      releaseDate: release?.releaseDate,
      tags: release?.tags ?? []
    };
    if (entry.track) {
      rows.push({
        ...base,
        position: rows.length + 1,
        artist: release?.artist ?? '',
        title: entry.track.title,
        kind: 'track',
        duration: entry.track.duration,
        url: entry.track.url ?? entry.releaseUrl
      });
    } else if (expandReleases && release?.tracks?.length && release.kind === 'album') {
      for (const track of release.tracks) {
        rows.push({
          ...base,
          position: rows.length + 1,
          artist: track.artist ?? release.artist,
          title: track.title,
          kind: 'track',
          duration: track.duration,
          url: track.url ?? release.url
        });
      }
    } else {
      rows.push({
        ...base,
        position: rows.length + 1,
        artist: release?.artist ?? '',
        title: release?.title ?? entry.releaseUrl,
        kind: 'release',
        duration: release?.tracks?.reduce((sum, t) => sum + (t.duration ?? 0), 0) || undefined,
        url: entry.releaseUrl
      });
    }
  }
  return rows;
}

function csvCell(value: unknown): string {
  let text = value === undefined || value === null ? '' : String(value);
  // Keep spreadsheet apps from treating a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function formatDuration(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function toCsv(rows: ExportRow[]): string {
  const header = ['#', 'Artist', 'Title', 'Release', 'Type', 'Label', 'Release date', 'Tags', 'Duration', 'URL'];
  const lines = rows.map((r) =>
    [
      r.position,
      r.artist,
      r.title,
      r.release,
      r.kind,
      r.label,
      r.releaseDate,
      r.tags.join('; '),
      formatDuration(r.duration),
      r.url
    ]
      .map(csvCell)
      .join(',')
  );
  return [header.join(','), ...lines].join('\r\n') + '\r\n';
}

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ');
}

/** Extended M3U with Bandcamp page links (Bandcamp audio links expire, so pages are used). */
export function toM3u8(playlist: Playlist, rows: ExportRow[]): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${oneLine(playlist.name)}`];
  for (const r of rows) {
    const seconds = r.duration ? Math.round(r.duration) : -1;
    lines.push(`#EXTINF:${seconds},${oneLine(r.artist)} - ${oneLine(r.title)}`);
    if (r.release && r.kind === 'track') lines.push(`#EXTALB:${oneLine(r.release)}`);
    lines.push(r.url);
  }
  return lines.join('\n') + '\n';
}

export function toTxt(playlist: Playlist, rows: ExportRow[]): string {
  const lines = [playlist.name, ''];
  for (const r of rows) lines.push(`${r.position}. ${oneLine(r.artist)} - ${oneLine(r.title)}  ${r.url}`);
  return lines.join('\n') + '\n';
}

export interface PlaylistFile {
  format: 'campamp-playlist';
  version: 1;
  exportedAt: string;
  playlist: Playlist;
  releases: Record<string, Release>;
}

export function toPlaylistJson(playlist: Playlist, releases: Record<string, Release>): string {
  const used: Record<string, Release> = {};
  for (const entry of playlist.entries) if (releases[entry.releaseUrl]) used[entry.releaseUrl] = releases[entry.releaseUrl];
  const file: PlaylistFile = {
    format: 'campamp-playlist',
    version: 1,
    exportedAt: new Date().toISOString(),
    playlist,
    releases: used
  };
  return JSON.stringify(file, null, 2);
}

export function exportPlaylist(format: ExportFormat, playlist: Playlist, releases: Record<string, Release>): string {
  switch (format) {
    case 'json':
      return toPlaylistJson(playlist, releases);
    case 'csv':
      return toCsv(playlistRows(playlist, releases));
    case 'm3u8':
      return toM3u8(playlist, playlistRows(playlist, releases));
    case 'txt':
      return toTxt(playlist, playlistRows(playlist, releases, false));
  }
}

export interface LibraryFile {
  format: 'campamp-library';
  version: 1;
  exportedAt: string;
  library: Library;
}

export function toLibraryJson(library: Library): string {
  const file: LibraryFile = { format: 'campamp-library', version: 1, exportedAt: new Date().toISOString(), library };
  return JSON.stringify(file, null, 2);
}

export interface ImportResult {
  playlists: Playlist[];
  releases: Release[];
  seen: Record<string, number>;
}

function cleanEntries(entries: unknown, makeId: () => string): PlaylistEntry[] {
  if (!Array.isArray(entries)) return [];
  const out: PlaylistEntry[] = [];
  for (const raw of entries.slice(0, 20000)) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const release = sanitizeRelease({ url: e.releaseUrl, title: 'x' });
    if (!release) continue;
    const entry: PlaylistEntry = {
      id: makeId(),
      releaseUrl: release.url,
      addedAt: typeof e.addedAt === 'number' ? e.addedAt : Date.now()
    };
    const t = e.track as Record<string, unknown> | undefined;
    if (t && typeof t === 'object' && typeof t.title === 'string') {
      const track = sanitizeRelease({ url: release.url, title: 'x', tracks: [t] })?.tracks?.[0];
      if (track) entry.track = { title: track.title, trackNum: track.trackNum, url: track.url, duration: track.duration };
    }
    out.push(entry);
  }
  return out;
}

function cleanPlaylist(raw: unknown, makeId: () => string): Playlist | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 120) : 'Imported playlist';
  const now = Date.now();
  return { id: makeId(), name, entries: cleanEntries(p.entries, makeId), createdAt: now, updatedAt: now };
}

/** Parse a CampAmp playlist or library JSON file. Throws on anything else. */
export function parseImport(text: string, makeId: () => string): ImportResult {
  const data = JSON.parse(text) as Record<string, unknown>;
  const releases: Release[] = [];
  const addReleases = (map: unknown) => {
    if (!map || typeof map !== 'object') return;
    for (const raw of Object.values(map as Record<string, unknown>)) {
      const release = sanitizeRelease(raw);
      if (release) releases.push(release);
    }
  };
  if (data.format === 'campamp-playlist') {
    addReleases(data.releases);
    const playlist = cleanPlaylist(data.playlist, makeId);
    return { playlists: playlist ? [playlist] : [], releases, seen: {} };
  }
  if (data.format === 'campamp-library') {
    const lib = (data.library ?? {}) as Record<string, unknown>;
    addReleases(lib.releases);
    const playlists = Array.isArray(lib.playlists)
      ? lib.playlists.map((p) => cleanPlaylist(p, makeId)).filter((p): p is Playlist => !!p)
      : [];
    const seen: Record<string, number> = {};
    if (lib.seen && typeof lib.seen === 'object') {
      for (const [url, at] of Object.entries(lib.seen as Record<string, unknown>)) {
        const clean = sanitizeRelease({ url, title: 'x' })?.url;
        if (clean && typeof at === 'number') seen[clean] = at;
      }
    }
    return { playlists, releases, seen };
  }
  throw new Error('This is not a CampAmp playlist or library file.');
}
