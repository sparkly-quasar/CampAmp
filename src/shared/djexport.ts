// Exporting a playlist for DJ software (Rekordbox, Serato, Traktor...): an M3U8
// of the music files on this computer, rather than Bandcamp links. Every one of
// those apps imports a playlist file like this. Tracks with no file here are
// listed as comments, which the apps ignore, and reported to the user.

import type { Playlist, Release } from './types.ts';
import type { LocalTrack } from './local.ts';

export interface DjTrack {
  path: string;
  artist: string;
  title: string;
  duration?: number;
}

export interface DjMissing {
  artist: string;
  title: string;
  release: string;
  url: string;
}

export interface DjExport {
  found: DjTrack[];
  missing: DjMissing[];
}

const loose = (text: string | undefined) =>
  (text ?? '').toLowerCase().replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

function fileFor(files: LocalTrack[], title: string, trackNum?: number): LocalTrack | undefined {
  const want = loose(title);
  return (
    (trackNum !== undefined ? files.find((f) => f.trackNum === trackNum && loose(f.title) === want) : undefined) ??
    files.find((f) => loose(f.title) === want) ??
    (trackNum !== undefined ? files.find((f) => f.trackNum === trackNum) : undefined)
  );
}

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** The playlist's tracks as files on this computer, in order, and what has no file yet. */
export function djTracks(
  playlist: Playlist,
  releases: Record<string, Release>,
  filesFor: (releaseUrl: string) => LocalTrack[]
): DjExport {
  const found: DjTrack[] = [];
  const missing: DjMissing[] = [];
  const used = new Set<string>();
  const add = (file: LocalTrack, release: Release | undefined, title?: string) => {
    if (used.has(file.path)) return;
    used.add(file.path);
    found.push({
      path: file.path,
      artist: file.artist ?? file.albumArtist ?? release?.artist ?? '',
      title: file.title ?? title ?? fileName(file.path),
      duration: file.duration
    });
  };
  for (const entry of playlist.entries) {
    const release = releases[entry.releaseUrl];
    const files = filesFor(entry.releaseUrl);
    const releaseTitle = release?.title ?? entry.releaseUrl;
    const artist = release?.artist ?? '';
    if (entry.track) {
      // A single track: its own file, or the file of a track release that is just this one.
      const file = fileFor(files, entry.track.title, entry.track.trackNum) ?? (release?.kind === 'track' && files.length === 1 ? files[0] : undefined);
      if (file) add(file, release, entry.track.title);
      else missing.push({ artist, title: entry.track.title, release: releaseTitle, url: entry.track.url ?? entry.releaseUrl });
      continue;
    }
    const tracks = release?.tracks ?? [];
    if (!files.length) {
      if (tracks.length > 1) {
        for (const t of tracks) missing.push({ artist: t.artist ?? artist, title: t.title, release: releaseTitle, url: t.url ?? entry.releaseUrl });
      } else {
        missing.push({ artist, title: tracks[0]?.title ?? releaseTitle, release: releaseTitle, url: entry.releaseUrl });
      }
      continue;
    }
    // A whole release: every file of it, in order (one copy of each track, if you have it in two formats),
    // then any of its tracks that have no file.
    const seenTracks = new Set<string>();
    for (const file of files) {
      const key = `${file.trackNum ?? ''}|${loose(file.title ?? fileName(file.path))}`;
      if (seenTracks.has(key)) continue;
      seenTracks.add(key);
      add(file, release);
    }
    for (const t of tracks) {
      if (!fileFor(files, t.title, t.trackNum)) {
        missing.push({ artist: t.artist ?? artist, title: t.title, release: releaseTitle, url: t.url ?? entry.releaseUrl });
      }
    }
  }
  return { found, missing };
}

const oneLine = (text: string) => text.replace(/[\r\n]+/g, ' ').trim();

export function toDjM3u8(playlist: Playlist, result: DjExport): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${oneLine(playlist.name)}`];
  for (const t of result.found) {
    lines.push(`#EXTINF:${t.duration ? Math.round(t.duration) : -1},${oneLine(t.artist ? `${t.artist} - ${t.title}` : t.title)}`);
    lines.push(t.path);
  }
  if (result.missing.length) {
    lines.push('', `# Not on this computer yet (${result.missing.length}): download these from Bandcamp, then export again.`);
    for (const m of result.missing) lines.push(`# ${oneLine(m.artist ? `${m.artist} - ${m.title}` : m.title)} (${oneLine(m.release)}) ${m.url}`);
  }
  return lines.join('\n') + '\n';
}
