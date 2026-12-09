// Playlists on Bandcamp: reading them into CampAmp, and checking a CampAmp
// playlist off against the copy you built on Bandcamp.
//
// Bandcamp's playlists hold single tracks you own, and (as of late 2026) can
// only be built or edited in its phone app; the website shows them at
// https://bandcamp.com/<fan>/playlist/<slug>. CampAmp only reads those pages.

import type {
  BandcampLink,
  BandcampPlaylist,
  BandcampPlaylistLink,
  BandcampPlaylistTrack,
  Playlist,
  PlaylistEntry,
  Release
} from './types.ts';
import { canonicalReleaseUrl, cleanText, isBcbitsUrl, type SanitizeOptions } from './sanitize.ts';

const MAX_PLAYLIST_TRACKS = 2000;
const MAX_LINKS = 500;
const USERNAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,200}$/i;

/** https://bandcamp.com/<fan>/playlist/<slug>, canonical; undefined for anything else. */
export function bandcampPlaylistUrl(raw: unknown, options?: SanitizeOptions): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const dev = !!options?.devOrigins?.includes(url.origin);
  if (!dev && !(url.protocol === 'https:' && url.hostname === 'bandcamp.com')) return undefined;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 3 || parts[1] !== 'playlist' || !USERNAME.test(parts[0]) || !SLUG.test(parts[2])) return undefined;
  return `${url.origin}/${parts[0].toLowerCase()}/playlist/${parts[2]}`;
}

/** The fan a playlist URL belongs to. */
export function playlistOwner(url: string): string | undefined {
  try {
    return new URL(url).pathname.split('/').filter(Boolean)[0]?.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Where a fan's playlists are listed on Bandcamp. */
export function playlistsTabUrl(username: string, origin = 'https://bandcamp.com'): string {
  return `${origin}/${encodeURIComponent(username)}/playlists`;
}

function cleanPlaylistTrack(input: unknown, options?: SanitizeOptions): BandcampPlaylistTrack | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const t = input as Record<string, unknown>;
  const title = cleanText(t.title);
  if (!title) return undefined;
  const track: BandcampPlaylistTrack = { title };
  const artist = cleanText(t.artist);
  if (artist) track.artist = artist;
  const url = canonicalReleaseUrl(t.url, undefined, options);
  if (url) track.url = url;
  const albumUrl = canonicalReleaseUrl(t.albumUrl, undefined, options);
  if (albumUrl && albumUrl !== url) track.albumUrl = albumUrl;
  const albumTitle = cleanText(t.albumTitle);
  if (albumTitle) track.albumTitle = albumTitle;
  if (isBcbitsUrl(t.artUrl, options)) track.artUrl = t.artUrl;
  if (typeof t.duration === 'number' && Number.isFinite(t.duration) && t.duration > 0 && t.duration < 24 * 3600) {
    track.duration = t.duration;
  }
  return track;
}

/**
 * A track as Bandcamp's playlist data spells it (the page's data-blob, and the
 * answers its own player fetches as you scroll), in CampAmp's shape. Unchecked:
 * sanitize after.
 */
export function playlistTrackFromJson(t: any, canonical: (url: unknown) => string | undefined): Record<string, unknown> {
  const artId = Number(t?.album?.artId ?? t?.artId);
  return {
    title: t?.title,
    artist: t?.artistName ?? t?.artist ?? t?.band_name,
    url: canonical(t?.url ?? t?.title_link),
    albumUrl: canonical(t?.album?.url),
    albumTitle: t?.album?.title,
    artUrl: Number.isInteger(artId) && artId > 0 ? `https://f4.bcbits.com/img/a${String(artId).padStart(10, '0')}_7.jpg` : undefined,
    duration: typeof t?.duration === 'number' ? t.duration : undefined
  };
}

/** The tracks in a JSON answer from Bandcamp's player, if it holds a playlist's tracks. */
export function tracksInPlayerJson(json: any): { tracks: unknown[]; nextCursor?: unknown } | undefined {
  const list = json?.tracklist ?? json?.appData?.tracklist ?? json;
  if (!list || !Array.isArray(list.tracks)) return undefined;
  return { tracks: list.tracks, nextCursor: list.nextCursor ?? list.next_cursor };
}

const trackKey = (t: BandcampPlaylistTrack) => t.url ?? `${(t.artist ?? '').toLowerCase()}|${t.title.toLowerCase()}`;

/**
 * One track list from several reads of the same playlist, in order: the page's
 * own data first, then the parts Bandcamp loaded as it scrolled, then tracks
 * only seen as links on the page. A track already there isn't added again, but
 * a fuller copy of it (with album and artist) replaces a bare one.
 */
export function mergePlaylistTracks(...lists: BandcampPlaylistTrack[][]): BandcampPlaylistTrack[] {
  const out: BandcampPlaylistTrack[] = [];
  const at = new Map<string, number>();
  for (const list of lists) {
    for (const t of list) {
      const key = trackKey(t);
      const index = at.get(key);
      if (index === undefined) {
        at.set(key, out.length);
        out.push(t);
      } else if (!out[index].albumUrl && !out[index].artist && (t.albumUrl || t.artist)) {
        out[index] = { ...t, ...definedOnly(out[index]), albumUrl: t.albumUrl, artist: t.artist ?? out[index].artist };
      }
    }
  }
  return out;
}

function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function sanitizePlaylistTracks(input: unknown, options?: SanitizeOptions): BandcampPlaylistTrack[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, MAX_PLAYLIST_TRACKS)
    .map((t) => cleanPlaylistTrack(t, options))
    .filter((t): t is BandcampPlaylistTrack => !!t);
}

/** Only accepted when the report's page really is that playlist page. */
export function sanitizeBandcampPlaylist(input: unknown, pageUrl: string, options?: SanitizeOptions): BandcampPlaylist | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const p = input as Record<string, unknown>;
  const url = bandcampPlaylistUrl(pageUrl, options);
  if (!url || bandcampPlaylistUrl(p.url, options) !== url) return undefined;
  const title = cleanText(p.title);
  if (!title) return undefined;
  // Tracks in the page's data, then any further ones only shown as links on it (loaded as it scrolled).
  const tracks = mergePlaylistTracks(sanitizePlaylistTracks(p.tracks, options), sanitizePlaylistTracks(p.linkedTracks, options));
  const playlist: BandcampPlaylist = { url, title, tracks, complete: p.complete === true };
  const description = cleanText(p.description, 2000);
  if (description) playlist.description = description;
  if (typeof p.isPrivate === 'boolean') playlist.isPrivate = p.isPrivate;
  if (typeof p.totalCount === 'number' && Number.isInteger(p.totalCount) && p.totalCount >= 0 && p.totalCount < 100000) {
    playlist.totalCount = p.totalCount;
    if (tracks.length >= p.totalCount) playlist.complete = true;
  }
  return playlist;
}

export function sanitizePlaylistLinks(input: unknown, options?: SanitizeOptions): BandcampPlaylistLink[] {
  if (!Array.isArray(input)) return [];
  const out: BandcampPlaylistLink[] = [];
  const seen = new Set<string>();
  for (const raw of input.slice(0, MAX_LINKS)) {
    if (!raw || typeof raw !== 'object') continue;
    const l = raw as Record<string, unknown>;
    const url = bandcampPlaylistUrl(l.url, options);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: cleanText(l.title) ?? url.split('/').pop()!.replace(/-/g, ' ') });
  }
  return out;
}

/** What a CampAmp playlist keeps of the Bandcamp playlist it is tied to. */
export function linkFrom(playlist: BandcampPlaylist, origin: BandcampLink['origin'], now = Date.now()): BandcampLink {
  return {
    url: playlist.url,
    title: playlist.title,
    origin,
    tracks: playlist.tracks.map(({ title, artist, url, albumUrl }) => ({ title, artist, url, albumUrl })),
    complete: playlist.complete,
    totalCount: playlist.totalCount,
    readAt: now
  };
}

// ---------- reading a Bandcamp playlist into CampAmp ----------

export interface ImportedEntry {
  /** The release the entry points at: the album, or the track when it was bought on its own. */
  release: Release;
  track?: PlaylistEntry['track'];
}

/**
 * Entries for a Bandcamp playlist's tracks. A track bought on its own points at
 * its track page; one bought with its album points at the album, as that track.
 */
export function entriesFromBandcamp(playlist: BandcampPlaylist, owns: (url: string) => boolean): ImportedEntry[] {
  const out: ImportedEntry[] = [];
  for (const t of playlist.tracks) {
    const trackUrl = t.url;
    const albumUrl = t.albumUrl;
    if (trackUrl && (owns(trackUrl) || !albumUrl)) {
      out.push({
        release: { url: trackUrl, kind: 'track', title: t.title, artist: t.artist ?? 'Unknown artist', artUrl: t.artUrl, tags: [], albumUrl, updatedAt: 0, tracks: [{ title: t.title, artist: t.artist, url: trackUrl, duration: t.duration }] }
      });
    } else if (albumUrl) {
      out.push({
        release: { url: albumUrl, kind: 'album', title: t.albumTitle ?? t.title, artist: t.artist ?? 'Unknown artist', artUrl: t.artUrl, tags: [], updatedAt: 0 },
        track: { title: t.title, url: trackUrl, duration: t.duration }
      });
    }
  }
  return out;
}

// ---------- checking a CampAmp playlist off against Bandcamp ----------

export interface ChecklistRow {
  key: string;
  title: string;
  artist: string;
  releaseTitle: string;
  releaseUrl: string;
  trackUrl?: string;
  /** A whole release whose track list CampAmp hasn't read yet. */
  wholeRelease?: boolean;
}

const loose = (text: string | undefined) =>
  (text ?? '').toLowerCase().replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

/** Bandcamp playlists hold tracks, so whole releases are spelled out track by track. */
export function checklistRows(playlist: Playlist, releases: Record<string, Release>): ChecklistRow[] {
  const rows: ChecklistRow[] = [];
  const seen = new Set<string>();
  const push = (row: ChecklistRow) => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };
  for (const entry of playlist.entries) {
    const release = releases[entry.releaseUrl];
    const releaseTitle = release?.title ?? entry.releaseUrl;
    const artist = release?.artist ?? '';
    if (entry.track) {
      push({
        key: entry.track.url ?? `${entry.releaseUrl}#${loose(entry.track.title)}`,
        title: entry.track.title,
        artist,
        releaseTitle,
        releaseUrl: entry.releaseUrl,
        trackUrl: entry.track.url
      });
    } else if (release?.tracks?.length) {
      for (const t of release.tracks) {
        const trackUrl = t.url ?? (release.kind === 'track' ? release.url : undefined);
        push({
          key: trackUrl ?? `${release.url}#${loose(t.title)}`,
          title: t.title,
          artist: t.artist ?? artist,
          releaseTitle,
          releaseUrl: release.url,
          trackUrl
        });
      }
    } else if (release?.kind === 'track') {
      push({ key: release.url, title: release.title, artist, releaseTitle, releaseUrl: release.url, trackUrl: release.url });
    } else {
      push({ key: entry.releaseUrl, title: releaseTitle, artist, releaseTitle, releaseUrl: entry.releaseUrl, wholeRelease: true });
    }
  }
  return rows;
}

/** Keys of the rows already on the Bandcamp playlist. */
export function checkedRows(rows: ChecklistRow[], tracks: BandcampPlaylistTrack[]): Set<string> {
  const byUrl = new Set(tracks.map((t) => t.url).filter(Boolean));
  const byName = new Set(tracks.map((t) => `${loose(t.artist)}|${loose(t.title)}`));
  const byTitle = new Set(tracks.map((t) => loose(t.title)));
  const albums = new Set(tracks.map((t) => t.albumUrl).filter(Boolean));
  const done = new Set<string>();
  for (const row of rows) {
    const hit = row.wholeRelease
      ? albums.has(row.releaseUrl)
      : (row.trackUrl && byUrl.has(row.trackUrl)) ||
        byName.has(`${loose(row.artist)}|${loose(row.title)}`) ||
        // Compilations credit each track's own artist: the title alone, when it's unusual enough.
        (loose(row.title).length >= 8 && byTitle.has(loose(row.title)));
    if (hit) done.add(row.key);
  }
  return done;
}

/** The checklist as plain text, to read from on the phone while building the playlist in Bandcamp's app. */
export function checklistText(name: string, rows: ChecklistRow[], done: Set<string> = new Set()): string {
  const todo = rows.filter((r) => !done.has(r.key));
  const lines = todo.map((r, i) => {
    const what = r.wholeRelease ? `every track of "${r.releaseTitle}"` : r.title;
    const from = r.wholeRelease || r.releaseTitle === r.title ? '' : ` (from ${r.releaseTitle})`;
    return `${i + 1}. ${r.artist ? `${r.artist} - ` : ''}${what}${from}`;
  });
  const head = done.size
    ? `${name}: ${todo.length} still to add on Bandcamp (${done.size} already there)`
    : `${name}: ${rows.length} tracks to add on Bandcamp`;
  return [head, '', ...lines, ''].join('\n');
}
