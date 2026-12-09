// Everything the Bandcamp panel reports comes from a web page, so the main
// process treats it as untrusted: these helpers keep only well-formed fields.

import type { Card, FanCard, FanPage, FanTab, PageReport, Release, ReleaseKind, TrackInfo } from './types.ts';

export interface SanitizeOptions {
  /** Extra origins accepted for page, art and stream URLs (local test fixtures only). */
  devOrigins?: string[];
}

const MAX_TEXT = 300;
const MAX_TAGS = 40;
const MAX_TRACKS = 200;
const MAX_CARDS = 500;

export function cleanText(value: unknown, max = MAX_TEXT): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? text.slice(0, max) : text;
}

function parseUrl(raw: unknown, base?: string): URL | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  try {
    return base ? new URL(raw, base) : new URL(raw);
  } catch {
    return undefined;
  }
}

function devOriginAllowed(url: URL, options?: SanitizeOptions): boolean {
  return !!options?.devOrigins?.includes(url.origin);
}

/**
 * Canonical form of a release page URL: https, lowercase host, no query,
 * hash or trailing slash. Returns undefined for anything that is not an
 * album or track page.
 */
export function canonicalReleaseUrl(raw: unknown, base?: string, options?: SanitizeOptions): string | undefined {
  const url = parseUrl(raw, base);
  if (!url) return undefined;
  if (url.protocol !== 'https:' && !devOriginAllowed(url, options)) return undefined;
  const path = url.pathname.replace(/\/+$/, '');
  if (!/^\/(album|track)\/[^/]+$/.test(path)) return undefined;
  return `${url.protocol}//${url.host.toLowerCase()}${path}`;
}

export function releaseKindFromUrl(url: string): ReleaseKind | undefined {
  const match = /\/(album|track)\//.exec(url);
  return match ? (match[1] as ReleaseKind) : undefined;
}

/** Bandcamp's image and audio CDN. */
export function isBcbitsUrl(raw: unknown, options?: SanitizeOptions): raw is string {
  const url = parseUrl(raw);
  if (!url) return false;
  if (devOriginAllowed(url, options)) return true;
  return url.protocol === 'https:' && (url.hostname === 'bcbits.com' || url.hostname.endsWith('.bcbits.com'));
}

/**
 * A preview stream link from a release page: either straight on Bandcamp's CDN,
 * or Bandcamp's own redirect to it (`bandcamp.com/stream_redirect?...`), which
 * is how current pages spell them.
 */
export function isStreamUrl(raw: unknown, options?: SanitizeOptions): raw is string {
  if (isBcbitsUrl(raw, options)) return true;
  const url = parseUrl(raw);
  if (!url || url.protocol !== 'https:') return false;
  const bandcamp = url.hostname === 'bandcamp.com' || url.hostname.endsWith('.bandcamp.com');
  return bandcamp && url.pathname === '/stream_redirect';
}

/** A URL that is safe to open in the Bandcamp panel or a browser. */
export function isWebUrl(raw: unknown): raw is string {
  const url = parseUrl(raw);
  return !!url && (url.protocol === 'https:' || url.protocol === 'http:');
}

export function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const tag of value) {
    const text = cleanText(tag, 60)?.toLowerCase();
    if (text && !seen.has(text)) seen.add(text);
    if (seen.size >= MAX_TAGS) break;
  }
  return [...seen];
}

export function cleanDate(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const year = date.getUTCFullYear();
  if (year < 1900 || year > 2200) return undefined;
  return date.toISOString().slice(0, 10);
}

function cleanNumber(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

function cleanTrack(input: unknown, options?: SanitizeOptions): TrackInfo | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const t = input as Record<string, unknown>;
  const title = cleanText(t.title);
  if (!title) return undefined;
  const track: TrackInfo = { title };
  const artist = cleanText(t.artist);
  if (artist) track.artist = artist;
  const trackNum = cleanNumber(t.trackNum, 0, 10000);
  if (trackNum !== undefined) track.trackNum = Math.round(trackNum);
  const duration = cleanNumber(t.duration, 0, 24 * 3600);
  if (duration !== undefined) track.duration = duration;
  const url = canonicalReleaseUrl(t.url, undefined, options);
  if (url) track.url = url;
  if (isStreamUrl(t.streamUrl, options)) track.streamUrl = t.streamUrl;
  if (isStreamUrl(t.streamUrlHq, options)) track.streamUrlHq = t.streamUrlHq;
  return track;
}

export function sanitizeRelease(input: unknown, options?: SanitizeOptions): Release | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const r = input as Record<string, unknown>;
  const url = canonicalReleaseUrl(r.url, undefined, options);
  const title = cleanText(r.title);
  if (!url || !title) return undefined;
  const kind = r.kind === 'album' || r.kind === 'track' ? r.kind : releaseKindFromUrl(url) ?? 'album';
  const release: Release = {
    url,
    kind,
    title,
    artist: cleanText(r.artist) ?? 'Unknown artist',
    tags: cleanTags(r.tags),
    updatedAt: cleanNumber(r.updatedAt, 0, Number.MAX_SAFE_INTEGER) ?? Date.now()
  };
  if (isBcbitsUrl(r.artUrl, options)) release.artUrl = r.artUrl;
  const releaseDate = cleanDate(r.releaseDate);
  if (releaseDate) release.releaseDate = releaseDate;
  const label = cleanText(r.label);
  if (label) release.label = label;
  const location = cleanText(r.location);
  if (location) release.location = location;
  const price = cleanNumber(r.price, 0, 100000);
  if (price !== undefined) release.price = price;
  const currency = cleanText(r.currency, 3)?.toUpperCase();
  if (currency && /^[A-Z]{3}$/.test(currency)) release.currency = currency;
  if (r.nameYourPrice === true) release.nameYourPrice = true;
  const albumUrl = canonicalReleaseUrl(r.albumUrl, undefined, options);
  if (albumUrl && albumUrl !== url) release.albumUrl = albumUrl;
  if (Array.isArray(r.tracks)) {
    const tracks = r.tracks
      .slice(0, MAX_TRACKS)
      .map((t) => cleanTrack(t, options))
      .filter((t): t is TrackInfo => !!t);
    if (tracks.length) release.tracks = tracks;
  }
  return release;
}

export function sanitizeCard(input: unknown, options?: SanitizeOptions): Card | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const c = input as Record<string, unknown>;
  const url = canonicalReleaseUrl(c.url, undefined, options);
  const title = cleanText(c.title);
  if (!url || !title) return undefined;
  const card: Card = { url, title, kind: releaseKindFromUrl(url) };
  const artist = cleanText(c.artist);
  if (artist) card.artist = artist;
  if (isBcbitsUrl(c.artUrl, options)) card.artUrl = c.artUrl;
  const tags = cleanTags(c.tags);
  if (tags.length) card.tags = tags;
  const releaseDate = cleanDate(c.releaseDate);
  if (releaseDate) card.releaseDate = releaseDate;
  if (isWebUrl(c.foundOn)) card.foundOn = c.foundOn;
  return card;
}

export function sanitizeReport(input: unknown, options?: SanitizeOptions): PageReport | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const p = input as Record<string, unknown>;
  if (!isWebUrl(p.url)) return undefined;
  const cards: Card[] = [];
  const seen = new Set<string>();
  if (Array.isArray(p.cards)) {
    for (const raw of p.cards.slice(0, MAX_CARDS)) {
      const card = sanitizeCard(raw, options);
      if (card && !seen.has(card.url)) {
        seen.add(card.url);
        cards.push(card);
      }
    }
  }
  const report: PageReport = {
    url: p.url,
    title: cleanText(p.title) ?? '',
    release: sanitizeRelease(p.release, options),
    cards
  };
  const fan = sanitizeFanPage(p.fan, p.url, options);
  if (fan) report.fan = fan;
  const signedInAs = cleanUsername(p.signedInAs);
  if (signedInAs) report.signedInAs = signedInAs;
  return report;
}

/** Bandcamp paths that are not fan pages. */
const NOT_FAN_PATHS = new Set([
  'about', 'artists', 'discover', 'fans', 'feed', 'gift_cards', 'guide', 'help', 'login', 'logout', 'music',
  'notifications', 'robots.txt', 'search', 'settings', 'signup', 'tag', 'tags', 'terms_of_use', 'yum', 'api', 'download'
]);

const USERNAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/**
 * The fan and tab a fan-page URL points at: https://bandcamp.com/<username>
 * (collection) or https://bandcamp.com/<username>/wishlist.
 */
export function fanPageFromUrl(raw: unknown, options?: SanitizeOptions): { username: string; tab: FanTab } | undefined {
  const url = parseUrl(raw);
  if (!url) return undefined;
  const isBandcamp = url.protocol === 'https:' && url.hostname === 'bandcamp.com';
  if (!isBandcamp && !devOriginAllowed(url, options)) return undefined;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return undefined;
  const [username, tab] = parts;
  if (!USERNAME.test(username) || NOT_FAN_PATHS.has(username.toLowerCase())) return undefined;
  if (tab && tab !== 'wishlist') return undefined;
  return { username: username.toLowerCase(), tab: tab === 'wishlist' ? 'wishlist' : 'collection' };
}

export function fanPageUrl(username: string, tab: FanTab, origin = 'https://bandcamp.com'): string {
  return `${origin}/${encodeURIComponent(username)}${tab === 'wishlist' ? '/wishlist' : ''}`;
}

export function cleanUsername(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim().replace(/^@/, '');
  // Accept a pasted fan-page link too.
  const fromUrl = fanPageFromUrl(text.startsWith('http') ? text : undefined);
  const name = fromUrl?.username ?? text.toLowerCase();
  return USERNAME.test(name) && !NOT_FAN_PATHS.has(name) ? name : undefined;
}

/** Only accepted when the report's page URL really is that fan page. */
export function sanitizeFanPage(input: unknown, pageUrl: string, options?: SanitizeOptions): FanPage | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const f = input as Record<string, unknown>;
  const fromUrl = fanPageFromUrl(pageUrl, options);
  if (!fromUrl) return undefined;
  const tab: FanTab = f.tab === 'wishlist' ? 'wishlist' : 'collection';
  if (tab !== fromUrl.tab) return undefined;
  const items: FanCard[] = [];
  const seen = new Set<string>();
  if (Array.isArray(f.items)) {
    for (const raw of f.items.slice(0, 20000)) {
      const card = sanitizeCard(raw, options);
      if (!card || seen.has(card.url)) continue;
      seen.add(card.url);
      const item: FanCard = card;
      const date = cleanDate((raw as Record<string, unknown>).date);
      if (date) item.date = date;
      items.push(item);
    }
  }
  const page: FanPage = { username: fromUrl.username, tab, items };
  if (f.ownPage === true) page.ownPage = true;
  const expected = cleanNumber(f.expected, 0, 1000000);
  if (expected !== undefined) page.expected = Math.round(expected);
  return page;
}

/** Turn a card into a minimal release record, for saving straight from a listing page. */
export function releaseFromCard(card: Card): Release {
  return {
    url: card.url,
    kind: card.kind ?? releaseKindFromUrl(card.url) ?? 'album',
    title: card.title,
    artist: card.artist ?? 'Unknown artist',
    artUrl: card.artUrl,
    tags: card.tags ?? [],
    releaseDate: card.releaseDate,
    updatedAt: 0
  };
}

/** Merge freshly read details over what is stored, keeping stored fields the page lacked. */
export function mergeRelease(stored: Release | undefined, fresh: Release): Release {
  if (!stored) return stripStreams(fresh);
  const merged: Release = { ...stored, ...definedFields(fresh) };
  merged.tags = fresh.tags.length ? fresh.tags : stored.tags;
  merged.tracks = fresh.tracks?.length ? fresh.tracks : stored.tracks;
  return stripStreams(merged);
}

function definedFields<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function stripStreams(release: Release): Release {
  if (!release.tracks) return release;
  return { ...release, tracks: release.tracks.map(({ streamUrl: _drop, streamUrlHq: _dropHq, ...rest }) => rest) };
}
