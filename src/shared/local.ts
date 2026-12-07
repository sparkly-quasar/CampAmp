// Music files on this computer (watched folders, the Apple Music library) and
// how they are matched to Bandcamp releases. Pure functions, shared by the main
// process and the tests.

import type { Release } from './types.ts';

export type LocalSourceKind = 'folder' | 'apple-music';

export interface LocalSource {
  id: string;
  kind: LocalSourceKind;
  /** The folder, for a folder source. */
  path?: string;
  addedAt: number;
  scannedAt?: number;
  files?: number;
  /** Why the last scan failed, if it did. */
  error?: string;
}

/** One audio file, with whatever its tags (or, failing that, its name) say. */
export interface LocalTrack {
  id: string;
  sourceId: string;
  path: string;
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  trackNum?: number;
  /** Seconds. */
  duration?: number;
  /** The tag's comment; Bandcamp downloads say "Visit https://artist.bandcamp.com" there. */
  comment?: string;
  /** Tags were not read (no tags, or an online-only cloud file): details come from the file name. */
  fromName?: boolean;
  mtimeMs?: number;
  size?: number;
}

/** What the UI is told: sources, and which releases have files on this computer. */
export interface LocalState {
  sources: LocalSource[];
  /** Source id being scanned right now. */
  scanning?: string;
  files: number;
  /** Release URL -> number of matched files. */
  downloaded: Record<string, number>;
}

/** A matched file, as the player gets it. */
export interface LocalFile {
  id: string;
  title: string;
  trackNum?: number;
  duration?: number;
  /** campamp-local:// URL the player can load. */
  src: string;
  /** The player can't decode it (AIFF, ALAC...): Bandcamp's preview plays instead. */
  playable: boolean;
}

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.wav', '.aif', '.aiff', '.m4a', '.aac', '.ogg', '.opus', '.alac']);
/** What Chromium's <audio> plays. (.m4a may hold ALAC, which it doesn't; that falls back at play time.) */
export const PLAYABLE_EXTENSIONS = new Set(['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus']);

export function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

/** Lower case, no accents or punctuation, "&" as "and", no leading "the". */
export function normalize(text: string | undefined): string {
  if (!text) return '';
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '');
}

/** The same, without bracketed extras like "(Original Mix)" or "[Deluxe]". */
export function normalizeLoose(text: string | undefined): string {
  return normalize(text?.replace(/\s*[([][^)\]]*[)\]]/g, ' '));
}

/** Bandcamp's subdomain named in a download's comment tag, if any. */
export function bandcampHost(comment: string | undefined): string | undefined {
  const m = comment && /\b([a-z0-9-]+)\.bandcamp\.com\b/i.exec(comment);
  return m ? `${m[1].toLowerCase()}.bandcamp.com` : undefined;
}

/** Platinum Notes adds "_PN" to file names. */
function cleanName(text: string): string {
  return text.replace(/_PN$/i, '').replace(/\s+/g, ' ').trim();
}

/**
 * Details from a file's name and folder, for files whose tags weren't read.
 * Understands Bandcamp's download naming ("Artist - Album - 01 Title.flac" in a
 * folder "Artist - Album") and the common "Artist - Title".
 */
export function detailsFromName(path: string): Pick<LocalTrack, 'title' | 'artist' | 'album' | 'trackNum'> {
  const parts = path.split(/[\\/]/);
  const file = parts.pop() ?? '';
  const folder = parts.pop() ?? '';
  const ext = extensionOf(file);
  const base = cleanName(ext ? file.slice(0, -ext.length) : file);
  let m = /^(.+?) - (.+) - (\d{1,3})[ .-]+(.+)$/.exec(base);
  if (m) return { artist: m[1], album: m[2], trackNum: Number(m[3]), title: cleanName(m[4]) };
  const fromFolder = /^(.+?) - (.+)$/.exec(folder);
  m = /^(\d{1,3})[ .-]+(.+)$/.exec(base);
  if (m) return { artist: fromFolder?.[1], album: fromFolder?.[2], trackNum: Number(m[1]), title: cleanName(m[2]) };
  m = /^(.+?) - (.+)$/.exec(base);
  if (m) return { artist: m[1], title: cleanName(m[2]) };
  return { title: base, artist: fromFolder?.[1], album: fromFolder?.[2] };
}

function artistMatches(releaseArtist: string, ...candidates: (string | undefined)[]): boolean {
  const a = normalize(releaseArtist);
  if (!a) return false;
  return candidates.some((c) => {
    const b = normalize(c);
    if (!b) return false;
    if (a === b) return true;
    // "Artist" vs "Artist feat. Someone", or a split release's "A and B".
    const shorter = a.length < b.length ? a : b;
    const longer = a.length < b.length ? b : a;
    return shorter.length >= 3 && ` ${longer} `.includes(` ${shorter} `);
  });
}

const VARIOUS = new Set(['various artists', 'various', 'va']);

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Which local files belong to which Bandcamp releases.
 * Albums match on album title plus artist (or the Bandcamp address in the
 * comment tag); single tracks match on title plus artist.
 */
export function matchReleases(releases: Iterable<Release>, tracks: Iterable<LocalTrack>): Map<string, LocalTrack[]> {
  const byAlbum = new Map<string, LocalTrack[]>();
  const byTitle = new Map<string, LocalTrack[]>();
  const add = (map: Map<string, LocalTrack[]>, key: string, track: LocalTrack) => {
    if (!key) return;
    const list = map.get(key);
    if (list) {
      if (!list.includes(track)) list.push(track);
    } else map.set(key, [track]);
  };
  for (const track of tracks) {
    add(byAlbum, normalize(track.album), track);
    add(byAlbum, normalizeLoose(track.album), track);
    add(byTitle, normalize(track.title), track);
    add(byTitle, normalizeLoose(track.title), track);
  }

  const result = new Map<string, LocalTrack[]>();
  for (const release of releases) {
    const host = hostOf(release.url);
    const index = release.kind === 'album' ? byAlbum : byTitle;
    const candidates = new Set([...(index.get(normalize(release.title)) ?? []), ...(index.get(normalizeLoose(release.title)) ?? [])]);
    const various = VARIOUS.has(normalize(release.artist));
    const matched = [...candidates].filter((t) => {
      if (host && bandcampHost(t.comment) === host) return true;
      if (artistMatches(release.artist, t.albumArtist, t.artist)) return true;
      // A label's compilation: the album title has to carry it, and the file must say it's a compilation.
      return various && release.kind === 'album' && VARIOUS.has(normalize(t.albumArtist));
    });
    if (!matched.length) continue;
    // One copy per track: prefer files whose tags were read, then lossless.
    const best = new Map<string, LocalTrack>();
    const rank = (t: LocalTrack) => (t.fromName ? 0 : 2) + (['.flac', '.wav', '.aif', '.aiff'].includes(extensionOf(t.path)) ? 1 : 0);
    for (const t of matched) {
      const key = `${t.trackNum ?? ''}|${normalizeLoose(t.title)}`;
      const current = best.get(key);
      if (!current || rank(t) > rank(current)) best.set(key, t);
    }
    result.set(
      release.url,
      [...best.values()].sort((a, b) => (a.trackNum ?? 999) - (b.trackNum ?? 999) || (a.title ?? '').localeCompare(b.title ?? ''))
    );
  }
  return result;
}
