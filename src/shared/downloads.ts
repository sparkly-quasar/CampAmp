// Downloading the music you bought on Bandcamp, the way you would by hand:
// your collection page has a "download" link per purchase; that link opens a
// download page where you pick a format; Bandcamp then prepares the file and
// hands it over. Pure functions here, shared by the main process, the Bandcamp
// panel's preload and the tests.
//
// Shapes (from Bandcamp's pages; check against the live site if they move):
//   fan page data:  { item_cache: { collection: { <key>: item } }, collection_data: { redownload_urls: { <sale key>: link } } }
//   scrolling:      { items: [item], redownload_urls: { <sale key>: link } }
//   item:           { item_url | tralbum_url, sale_item_type: 'p', sale_item_id }
//   link:           https://bandcamp.com/download?from=collection&payment_id=…&sig=…&sitem_id=…
//   download page:  #pagedata[data-blob] → { digital_items: [{ title, artist, item_type, downloads: { flac: { url, size_mb } } }] }
//   format url:     https://p4.bcbits.com/download/album/…  (statdownload/… says when the file is ready)

import type { Release } from './types.ts';
import type { SanitizeOptions } from './sanitize.ts';

export type DownloadFormat = 'flac' | 'wav' | 'aiff-lossless' | 'alac' | 'mp3-320' | 'mp3-v0' | 'aac-hi' | 'vorbis';

export const DOWNLOAD_FORMATS: Array<{ id: DownloadFormat; label: string; note: string }> = [
  { id: 'flac', label: 'FLAC', note: 'Lossless and tagged. Plays in CampAmp, Rekordbox 6+, Serato, Traktor.' },
  { id: 'aiff-lossless', label: 'AIFF', note: 'Lossless and tagged, for older CDJs. CampAmp plays the preview instead.' },
  { id: 'wav', label: 'WAV', note: 'Lossless, but with few tags; matching leans on file names.' },
  { id: 'alac', label: 'ALAC', note: 'Apple Lossless. CampAmp plays the preview instead.' },
  { id: 'mp3-320', label: 'MP3 320', note: 'Small files, plays everywhere.' },
  { id: 'mp3-v0', label: 'MP3 V0', note: 'Small files, variable bit rate.' },
  { id: 'aac-hi', label: 'AAC', note: 'Small files.' },
  { id: 'vorbis', label: 'Ogg Vorbis', note: 'Small files.' }
];

const FORMAT_IDS = new Set<string>(DOWNLOAD_FORMATS.map((f) => f.id));

export function isDownloadFormat(value: unknown): value is DownloadFormat {
  return typeof value === 'string' && FORMAT_IDS.has(value);
}

export function formatLabel(format: DownloadFormat): string {
  return DOWNLOAD_FORMATS.find((f) => f.id === format)?.label ?? format;
}

/** Where a download is in its journey. */
export type DownloadStatus = 'waiting' | 'opening' | 'preparing' | 'downloading' | 'unpacking' | 'done' | 'failed';

export interface DownloadJob {
  url: string;
  title: string;
  artist: string;
  status: DownloadStatus;
  /** Bytes so far and in all, while downloading. */
  received?: number;
  total?: number;
  /** The format it came in (Bandcamp may not offer the one asked for). */
  format?: DownloadFormat;
  folder?: string;
  error?: string;
}

/** A release CampAmp downloaded, and where it put it. */
export interface DownloadedRelease {
  folder: string;
  /** The music files it wrote, so they count as this release even if their tags say otherwise. */
  files: string[];
  format: DownloadFormat;
  at: number;
}

/** What the UI is told. */
export interface DownloadState {
  /** The folder downloads go into, sorted as Artist/Album. */
  folder: string;
  format: DownloadFormat;
  jobs: DownloadJob[];
  running: boolean;
  /** Releases in your collection CampAmp has a download link for. */
  linked: string[];
  done: Record<string, { format: DownloadFormat; at: number; folder: string }>;
}

// ---------- links from your collection page ----------

function parseUrl(raw: unknown): URL | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

/** A purchase's download link (bandcamp.com/download?…), or undefined. */
export function cleanDownloadLink(raw: unknown, options?: SanitizeOptions): string | undefined {
  const url = parseUrl(raw);
  if (!url || url.username || url.password) return undefined;
  const bandcamp = url.protocol === 'https:' && url.hostname === 'bandcamp.com';
  if (!bandcamp && !options?.devOrigins?.includes(url.origin)) return undefined;
  if (url.pathname.replace(/\/+$/, '') !== '/download' || !url.search) return undefined;
  url.hash = '';
  return url.href;
}

export interface FanDownloadLink {
  url: string;
  link: string;
}

/** Download links in a fan page's data, or in an answer its scripts got while scrolling. Unchecked: clean after. */
export function fanDownloadLinks(data: any, canonical: (url: unknown) => string | undefined): FanDownloadLink[] {
  if (!data || typeof data !== 'object') return [];
  let items: any[] = [];
  let links: Record<string, unknown> | undefined;
  if (Array.isArray(data.items) && data.redownload_urls && typeof data.redownload_urls === 'object') {
    items = data.items;
    links = data.redownload_urls;
  } else if (data.item_cache?.collection && data.collection_data?.redownload_urls) {
    items = Object.values(data.item_cache.collection);
    links = data.collection_data.redownload_urls;
  }
  if (!links) return [];
  const out: FanDownloadLink[] = [];
  for (const item of items.slice(0, 20000)) {
    const url = canonical(item?.item_url ?? item?.tralbum_url);
    const type = typeof item?.sale_item_type === 'string' ? item.sale_item_type : 'p';
    const link = item?.sale_item_id !== undefined ? links[`${type}${item.sale_item_id}`] : undefined;
    if (url && typeof link === 'string') out.push({ url, link });
  }
  return out;
}

// ---------- the download page ----------

export interface DownloadItem {
  title: string;
  artist?: string;
  kind?: 'album' | 'track';
  /** Format -> the link Bandcamp's page uses for it. */
  formats: Partial<Record<DownloadFormat, string>>;
  /** Format -> size in MB, when the page says. */
  sizes: Partial<Record<DownloadFormat, number>>;
}

export interface DownloadPage {
  /** The download page's own address. */
  url: string;
  items: DownloadItem[];
}

/** What the preload sends for a download page: the page's own data, lightly shaped. Unchecked. */
export function downloadItemsFromBlob(blob: any): unknown[] {
  const items = Array.isArray(blob?.digital_items) ? blob.digital_items : [];
  return items.slice(0, 50).map((item: any) => {
    const downloads = item?.downloads && typeof item.downloads === 'object' ? item.downloads : {};
    return {
      title: item?.title,
      artist: item?.artist,
      kind: item?.item_type ?? item?.type,
      formats: Object.fromEntries(Object.entries<any>(downloads).map(([key, d]) => [key, d?.url])),
      sizes: Object.fromEntries(Object.entries<any>(downloads).map(([key, d]) => [key, parseFloat(String(d?.size_mb ?? ''))]))
    };
  });
}

/** Bandcamp's own servers for the files (bandcamp.com, *.bandcamp.com, *.bcbits.com), https only. */
export function isFileServerUrl(raw: unknown, options?: SanitizeOptions): raw is string {
  const url = parseUrl(raw);
  if (!url || url.username || url.password) return false;
  if (options?.devOrigins?.includes(url.origin)) return true;
  if (url.protocol !== 'https:') return false;
  const h = url.hostname;
  return h === 'bandcamp.com' || h.endsWith('.bandcamp.com') || h === 'bcbits.com' || h.endsWith('.bcbits.com');
}

/** Only accepted when the report's page really is a download page. */
export function sanitizeDownloadPage(input: unknown, pageUrl: string, options?: SanitizeOptions): DownloadPage | undefined {
  if (!cleanDownloadLink(pageUrl, options) || !Array.isArray(input)) return undefined;
  const items: DownloadItem[] = [];
  for (const raw of input.slice(0, 50)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const title = typeof r.title === 'string' ? r.title.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    if (!title) continue;
    const item: DownloadItem = { title, formats: {}, sizes: {} };
    if (typeof r.artist === 'string' && r.artist.trim()) item.artist = r.artist.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (r.kind === 'album' || r.kind === 'a') item.kind = 'album';
    else if (r.kind === 'track' || r.kind === 't') item.kind = 'track';
    const formats = r.formats && typeof r.formats === 'object' ? (r.formats as Record<string, unknown>) : {};
    const sizes = r.sizes && typeof r.sizes === 'object' ? (r.sizes as Record<string, unknown>) : {};
    for (const [key, link] of Object.entries(formats)) {
      if (isDownloadFormat(key) && isFileServerUrl(link, options)) item.formats[key] = link;
    }
    for (const [key, size] of Object.entries(sizes)) {
      if (isDownloadFormat(key) && typeof size === 'number' && Number.isFinite(size) && size > 0 && size < 1_000_000) item.sizes[key] = size;
    }
    items.push(item);
  }
  return { url: pageUrl, items };
}

const fold = (text: string | undefined) =>
  (text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The page's item for this release: one purchase (a discography, say) can list several. */
export function pickDownloadItem(page: DownloadPage, release: Pick<Release, 'title' | 'kind'>): DownloadItem | undefined {
  const usable = page.items.filter((i) => Object.keys(i.formats).length);
  if (usable.length <= 1) return usable[0];
  const title = fold(release.title);
  return usable.find((i) => fold(i.title) === title) ?? usable.find((i) => i.kind === release.kind) ?? usable[0];
}

/** The format to fetch: the one asked for, else the closest Bandcamp offers. */
export function pickFormat(item: DownloadItem, wanted: DownloadFormat): DownloadFormat | undefined {
  const lossless: DownloadFormat[] = ['flac', 'aiff-lossless', 'wav', 'alac'];
  const order: DownloadFormat[] = lossless.includes(wanted)
    ? [wanted, ...lossless, 'mp3-320', 'mp3-v0', 'aac-hi', 'vorbis']
    : [wanted, 'mp3-320', 'mp3-v0', 'aac-hi', 'vorbis', ...lossless];
  return order.find((f) => item.formats[f]);
}

// ---------- waiting for Bandcamp to prepare the file ----------

/** Where Bandcamp's page asks whether a file is ready: /download/… becomes /statdownload/…. */
export function statDownloadUrl(formatUrl: string, rand: number): string | undefined {
  const url = parseUrl(formatUrl);
  if (!url || !url.pathname.startsWith('/download/')) return undefined;
  url.pathname = url.pathname.replace(/^\/download\//, '/statdownload/');
  url.searchParams.set('.vrs', '1');
  url.searchParams.set('.rand', String(rand));
  return url.href;
}

export type StatResult = { ready: string } | { wait: true } | { failed: string };

/**
 * The answer to a statdownload request. Bandcamp wraps its JSON in a script
 * call, so this reads the object out of whatever is around it.
 */
export function parseStatDownload(text: string, options?: SanitizeOptions): StatResult | undefined {
  if (text.length > 100_000) return undefined;
  // The object starts at the first `{"`; the script around it has braces of its own.
  const start = text.search(/\{\s*"/);
  if (start < 0) return undefined;
  let data: any;
  for (let end = text.lastIndexOf('}'); end > start && data === undefined; end = text.lastIndexOf('}', end - 1)) {
    try {
      data = JSON.parse(text.slice(start, end + 1));
    } catch {
      /* a brace of the script's: try the one before */
    }
  }
  if (data?.result === 'ok' && isFileServerUrl(data.download_url, options)) return { ready: data.download_url };
  if (data?.retry_url || data?.result === 'err' || data?.result === 'retry') return { wait: true };
  if (typeof data?.errortype === 'string') return { failed: data.errortype };
  return undefined;
}

// ---------- sorting files on disk ----------

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** One folder or file name that is safe on macOS, Windows and Linux. */
export function safeName(text: string | undefined, fallback = 'Unknown', max = 100): string {
  let name = (text ?? '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (name.length > max) {
    name = name.slice(0, max);
    // Don't leave half of a character that takes two code units.
    if (/[\ud800-\udbff]$/.test(name)) name = name.slice(0, -1);
    name = name.replace(/[.\s]+$/, '');
  }
  if (!name) return fallback;
  return RESERVED.test(name) ? `${name}_` : name;
}

/** Folders under the download folder for a release: Artist/Album, or Artist/Tracks for a single track. */
export function releaseFolderParts(release: Pick<Release, 'artist' | 'title' | 'kind'>): string[] {
  const artist = safeName(release.artist, 'Unknown artist');
  return release.kind === 'track' ? [artist, 'Tracks'] : [artist, safeName(release.title, 'Untitled')];
}

/**
 * The name to write a file from a zip under: the last part of its path only,
 * so nothing can land outside the release's folder. Undefined for what to skip
 * (folders, hidden files, macOS resource forks).
 */
export function zipEntryName(entryName: string): string | undefined {
  if (/(^|[\\/])__MACOSX[\\/]/.test(entryName) || /[\\/]$/.test(entryName)) return undefined;
  const base = entryName.split(/[\\/]/).pop() ?? '';
  if (!base || base.startsWith('.')) return undefined;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10) : '';
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${safeName(stem, 'file', 180)}${ext}`;
}

/** The file name Bandcamp suggested for a single file, made safe. */
export function downloadFileName(suggested: string | undefined, release: Pick<Release, 'artist' | 'title'>, fallbackExt: string): string {
  return zipEntryName(suggested ?? '') ?? `${safeName(`${release.artist} - ${release.title}`)}${fallbackExt}`;
}
