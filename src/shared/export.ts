// Playlist and library export/import formats.

import type { ExportFormat, FanItem, Library, Playlist, PlaylistEntry, Release } from './types.ts';
import { cleanDate, cleanUsername, sanitizeRelease } from './sanitize.ts';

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
  /** Page to open (and buy from). */
  url: string;
  price?: number;
  currency?: string;
  nameYourPrice?: boolean;
  artUrl?: string;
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
      tags: release?.tags ?? [],
      artUrl: release?.artUrl
    };
    // A price is only known for what the row links to: the release page's own price.
    const priced = { price: release?.price, currency: release?.currency, nameYourPrice: release?.nameYourPrice };
    if (entry.track) {
      rows.push({
        ...base,
        position: rows.length + 1,
        artist: release?.artist ?? '',
        title: entry.track.title,
        kind: 'track',
        duration: entry.track.duration,
        url: entry.track.url ?? entry.releaseUrl,
        ...(entry.track.url ? {} : priced)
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
        url: entry.releaseUrl,
        ...priced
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

export function formatPrice(row: { price?: number; currency?: string; nameYourPrice?: boolean }): string {
  if (row.price === undefined) return row.nameYourPrice ? 'name your price' : '';
  if (row.price === 0) return row.nameYourPrice ? 'name your price' : 'free';
  const amount = `${row.price.toFixed(2)}${row.currency ? ` ${row.currency}` : ''}`;
  return row.nameYourPrice ? `${amount} or more` : amount;
}

/** Totals per currency for rows with a known price, plus how many have none. */
export function priceTotals(rows: ExportRow[]): { totals: Array<{ currency: string; amount: number }>; unknown: number } {
  const totals = new Map<string, number>();
  let unknown = 0;
  const counted = new Set<string>();
  for (const row of rows) {
    if (counted.has(row.url)) continue;
    counted.add(row.url);
    if (row.price === undefined) {
      unknown++;
      continue;
    }
    const currency = row.currency ?? '';
    totals.set(currency, (totals.get(currency) ?? 0) + row.price);
  }
  return { totals: [...totals.entries()].map(([currency, amount]) => ({ currency, amount })), unknown };
}

export function toCsv(rows: ExportRow[]): string {
  const header = ['#', 'Artist', 'Title', 'Release', 'Type', 'Label', 'Release date', 'Tags', 'Duration', 'Price', 'URL'];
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
      formatPrice(r),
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
  for (const r of rows) {
    if (playlist.kind === 'wishlist') {
      const price = formatPrice(r);
      lines.push(`${r.position}. ${oneLine(r.artist)} - ${oneLine(r.title)}${price ? ` (${price})` : ''}`, `   Buy: ${r.url}`);
    } else {
      lines.push(`${r.position}. ${oneLine(r.artist)} - ${oneLine(r.title)}  ${r.url}`);
    }
  }
  return lines.join('\n') + '\n';
}

function html(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeLink(url: string): string {
  return /^https?:\/\//i.test(url) ? html(url) : '#';
}

/** A standalone page listing every item with its artwork, price and a Bandcamp buy link. */
export function toHtml(playlist: Playlist, rows: ExportRow[]): string {
  const { totals, unknown } = priceTotals(rows);
  const total = totals.map((t) => formatPrice({ price: t.amount, currency: t.currency || undefined })).join(' + ');
  const items = rows
    .map((r) => {
      const art = r.artUrl && /^https:\/\/[a-z0-9.-]*bcbits\.com\//i.test(r.artUrl) ? `<img src="${html(r.artUrl)}" alt="">` : '<div class="noart"></div>';
      const sub = r.kind === 'track' && r.release !== r.title ? `${r.artist} · from ${r.release}` : r.artist;
      const price = formatPrice(r);
      return `<li>${art}<div class="text"><strong>${html(r.title)}</strong><span>${html(sub)}</span>${
        r.tags.length ? `<em>${html(r.tags.slice(0, 4).join(' · '))}</em>` : ''
      }</div><div class="buy">${price ? `<span>${html(price)}</span>` : ''}<a href="${safeLink(r.url)}">Buy on Bandcamp</a></div></li>`;
    })
    .join('\n');
  const summary = [
    `${rows.length} item${rows.length === 1 ? '' : 's'}`,
    total ? `about ${total}` : '',
    unknown ? `${unknown} without a listed price` : ''
  ]
    .filter(Boolean)
    .join(' · ');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'">
<title>${html(playlist.name)}</title>
<style>
body{margin:0;background:#131118;color:#f3efe6;font:15px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif}
main{max-width:760px;margin:0 auto;padding:40px 20px}
h1{margin:0 0 4px;font-size:34px;letter-spacing:-.02em}
p{margin:0 0 28px;color:#9d97a9}
ol{list-style:none;margin:0;padding:0}
li{display:flex;align-items:center;gap:14px;padding:10px 0;border-bottom:1px solid #2f2a38}
img,.noart{width:64px;height:64px;border-radius:6px;object-fit:cover;flex:none;background:#2a2533}
.text{flex:1;min-width:0;display:flex;flex-direction:column}
.text span{color:#9d97a9}.text em{color:#6c6677;font-style:normal;font-size:13px}
.buy{display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex:none}
.buy span{color:#c6f36b;font-size:13px}
a{color:#131118;background:#ff7a45;padding:7px 12px;border-radius:999px;text-decoration:none;font-weight:600;font-size:13px}
footer{margin-top:28px;color:#6c6677;font-size:12px}
</style></head><body><main>
<h1>${html(playlist.name)}</h1>
<p>${html(summary)}</p>
<ol>
${items}
</ol>
<footer>Made with CampAmp. Prices are what each page showed when it was last opened.</footer>
</main></body></html>
`;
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
    case 'html':
      return toHtml(playlist, playlistRows(playlist, releases, false));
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
  /** Only from a full library backup. */
  collection: Record<string, FanItem>;
  wishlist: Record<string, FanItem>;
  username?: string;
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
  const kind = p.kind === 'playlist' ? 'playlist' : 'wishlist';
  return { id: makeId(), kind, name, entries: cleanEntries(p.entries, makeId), createdAt: now, updatedAt: now };
}

/** Parse a CampAmp playlist or library JSON file. Throws on anything else. */
export function parseImport(text: string, makeId: () => string): ImportResult {
  const data = JSON.parse(text) as Record<string, unknown>;
  let collection: Record<string, FanItem> = {};
  let wishlist: Record<string, FanItem> = {};
  let username: string | undefined;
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
    return { playlists: playlist ? [playlist] : [], releases, seen: {}, collection, wishlist };
  }
  if (data.format === 'campamp-library') {
    const lib = (data.library ?? {}) as Record<string, unknown>;
    addReleases(lib.releases);
    const playlists = Array.isArray(lib.playlists)
      ? lib.playlists.map((p) => cleanPlaylist(p, makeId)).filter((p): p is Playlist => !!p)
      : [];
    const seen: Record<string, number> = {};
    const fanItems = (raw: unknown) => {
      const out: Record<string, FanItem> = {};
      if (!raw || typeof raw !== 'object') return out;
      for (const [url, value] of Object.entries(raw as Record<string, unknown>)) {
        const clean = sanitizeRelease({ url, title: 'x' })?.url;
        const v = value as Record<string, unknown> | null;
        if (!clean || !v || typeof v.addedAt !== 'number') continue;
        out[clean] = { addedAt: v.addedAt, date: cleanDate(v.date) };
      }
      return out;
    };
    collection = fanItems(lib.collection);
    wishlist = fanItems(lib.wishlist);
    const account = lib.account as Record<string, unknown> | undefined;
    username = cleanUsername(account?.username);
    if (lib.seen && typeof lib.seen === 'object') {
      for (const [url, at] of Object.entries(lib.seen as Record<string, unknown>)) {
        const clean = sanitizeRelease({ url, title: 'x' })?.url;
        if (clean && typeof at === 'number') seen[clean] = at;
      }
    }
    return { playlists, releases, seen, collection, wishlist, username };
  }
  throw new Error('This is not a CampAmp playlist or library file.');
}
