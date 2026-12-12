// Runs inside the Bandcamp panel (sandboxed, isolated from the page's own scripts).
//
// It only reads the page the user has open, the way a browser extension would,
// and adds small "save to CampAmp" chips next to releases on listing pages.
// It makes no requests of its own. Everything it sends is checked again in the
// main process.

import { ipcRenderer } from 'electron';
import { playlistTrackFromJson } from '../shared/bcplaylist.ts';
import { fanTrackLists } from '../shared/fantracks.ts';
import { downloadPageFromBlob, fanDownloadLinks } from '../shared/downloads.ts';

type Kind = 'album' | 'track';

interface CardOut {
  url: string;
  kind?: Kind;
  title: string;
  artist?: string;
  artUrl?: string;
  tags?: string[];
  releaseDate?: string;
  foundOn?: string;
}

const RELEASE_PATH = /^\/(album|track)\/[^/]+\/?$/;

function canonical(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href, location.href);
    if (!RELEASE_PATH.test(url.pathname)) return undefined;
    // Bandcamp's page data sometimes still spells its own addresses with http://.
    const local = /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
    const protocol = url.protocol === 'http:' && !local ? 'https:' : url.protocol;
    return `${protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

function text(el: Element | null | undefined): string | undefined {
  const value = el?.textContent?.replace(/\s+/g, ' ').trim();
  return value || undefined;
}

function meta(property: string): string | undefined {
  return (
    document.querySelector(`meta[property="${property}"]`)?.getAttribute('content') ??
    document.querySelector(`meta[name="${property}"]`)?.getAttribute('content') ??
    undefined
  );
}

function jsonAttr(selector: string, attr: string): any {
  const raw = document.querySelector(selector)?.getAttribute(attr);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function ldJson(): any[] {
  const out: any[] = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const data = JSON.parse(script.textContent ?? '');
      if (Array.isArray(data)) out.push(...data);
      else if (data?.['@graph']) out.push(...data['@graph']);
      else out.push(data);
    } catch {
      /* ignore malformed blocks */
    }
  }
  return out;
}

function imgSrc(img: HTMLImageElement | null | undefined): string | undefined {
  if (!img) return undefined;
  const candidates = [img.currentSrc, img.src, img.getAttribute('data-src'), img.getAttribute('data-original')];
  return candidates.find((src) => !!src && /bcbits\.com\//.test(src)) ?? candidates.find((s) => !!s && !s.startsWith('data:')) ?? undefined;
}

// ---------- the release page the user is on ----------

/** A stream link as an absolute https URL: older pages write them protocol-relative or with http. */
function streamLink(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const url = new URL(raw, location.href);
    if (url.protocol === 'http:' && !/^(127\.0\.0\.1|localhost)$/.test(url.hostname)) url.protocol = 'https:';
    return url.href;
  } catch {
    return undefined;
  }
}

function readRelease(): Record<string, unknown> | undefined {
  const tralbum = jsonAttr('[data-tralbum]', 'data-tralbum');
  const ld = ldJson().find((d) => d && /MusicAlbum|MusicRecording/.test(String(d['@type'])));
  if (!tralbum && !ld) return undefined;

  const url = canonical(tralbum?.url) ?? canonical(meta('og:url')) ?? canonical(location.href);
  if (!url) return undefined;

  const band = jsonAttr('[data-band]', 'data-band');
  const artist: string | undefined = tralbum?.artist ?? ld?.byArtist?.name;
  const pageOwner: string | undefined = band?.name ?? ld?.publisher?.name;
  const label: string | undefined =
    ld?.recordLabel?.name ?? (pageOwner && artist && pageOwner !== artist ? pageOwner : undefined);

  let tags = [...document.querySelectorAll('.tralbum-tags a.tag, a.tag')].map((a) => text(a)).filter(Boolean) as string[];
  if (!tags.length && ld?.keywords) {
    tags = Array.isArray(ld.keywords) ? ld.keywords : String(ld.keywords).split(',');
  }

  const offers = [ld?.offers, ...(Array.isArray(ld?.albumRelease) ? ld.albumRelease.map((r: any) => r?.offers) : [])]
    .flat()
    .find((o: any) => o && o.price !== undefined);
  const price = offers?.price ?? tralbum?.current?.minimum_price;
  const buyText = text(document.querySelector('.buyItem, #trackInfoInner')) ?? '';

  const tracks = Array.isArray(tralbum?.trackinfo)
    ? tralbum.trackinfo.map((t: any) => ({
        title: t?.title,
        artist: t?.artist ?? undefined,
        trackNum: t?.track_num ?? undefined,
        duration: t?.duration ?? undefined,
        url: t?.title_link ? canonical(t.title_link) : tralbum?.item_type === 'track' ? url : undefined,
        streamUrl: streamLink(t?.file?.['mp3-128']),
        // Only there for music you own, when signed in: a better-quality stream of it.
        streamUrlHq: streamLink(t?.file?.['mp3-v0'])
      }))
    : undefined;

  return {
    url,
    kind: tralbum?.item_type === 'track' || /\/track\//.test(url) ? 'track' : 'album',
    title: tralbum?.current?.title ?? ld?.name ?? meta('og:title'),
    artist,
    artUrl: meta('og:image') ?? imgSrc(document.querySelector<HTMLImageElement>('#tralbumArt img')),
    tags,
    releaseDate: tralbum?.album_release_date ?? tralbum?.current?.release_date ?? ld?.datePublished,
    label,
    location: text(document.querySelector('#band-name-location .location')),
    price: price === undefined ? undefined : Number(price),
    currency: offers?.priceCurrency,
    nameYourPrice: !!document.querySelector('.buyItemNyp') || /name your price/i.test(buyText),
    tracks,
    albumUrl: canonical(tralbum?.album_url),
    updatedAt: Date.now()
  };
}

// ---------- releases listed on the page (search, Discover, tags, fan pages...) ----------

interface Found {
  card: CardOut;
  container: Element;
}

const SKIP_INSIDE = '#track_table, .track_list, #name-section, #customHeader, .campamp-chip';

function searchResults(currentUrl?: string): Found[] {
  const found: Found[] = [];
  for (const li of document.querySelectorAll('li.searchresult')) {
    const type = text(li.querySelector('.itemtype'))?.toLowerCase();
    if (type && type !== 'album' && type !== 'track') continue;
    const link = li.querySelector<HTMLAnchorElement>('.heading a, .itemurl a');
    const url = canonical(link?.href);
    if (!url || url === currentUrl) continue;
    const subhead = text(li.querySelector('.subhead')) ?? '';
    const byMatch = /by (.+)$/i.exec(subhead);
    const tagText = text(li.querySelector('.tags'))?.replace(/^tags:\s*/i, '');
    const released = text(li.querySelector('.released'))?.replace(/^released\s*/i, '');
    found.push({
      container: li,
      card: {
        url,
        title: text(li.querySelector('.heading')) ?? url,
        artist: byMatch?.[1]?.trim(),
        artUrl: imgSrc(li.querySelector<HTMLImageElement>('.art img, img')),
        tags: tagText ? tagText.split(',').map((t) => t.trim()) : undefined,
        releaseDate: released
      }
    });
  }
  return found;
}

function cardContainer(anchor: Element): Element {
  let el: Element | null = anchor;
  for (let depth = 0; el && depth < 6; depth++) {
    const parent: Element | null = el.parentElement;
    if (!parent || parent === document.body) break;
    const links = new Set(
      [...parent.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => canonical(a.href)).filter(Boolean)
    );
    // Stop before the container starts holding several different releases.
    if (links.size > 1) break;
    el = parent;
    if (el.matches('li, article') && el.querySelector('img')) break;
  }
  return el ?? anchor;
}

function genericCards(currentUrl: string | undefined, taken: Set<string>): Found[] {
  const byUrl = new Map<string, Found>();
  for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href*="/album/"], a[href*="/track/"]')) {
    if (anchor.closest(SKIP_INSIDE)) continue;
    const url = canonical(anchor.href);
    if (!url || url === currentUrl || taken.has(url)) continue;
    const container = cardContainer(anchor);
    const existing = byUrl.get(url);
    const anchors = [...container.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => canonical(a.href) === url);
    const titleEl = container.querySelector('[class*="title" i]');
    const title =
      text(titleEl) ??
      anchors.map((a) => text(a)).find((t) => t && t.length < 200) ??
      container.querySelector('img')?.getAttribute('alt') ??
      undefined;
    if (!title) continue;
    const artistEl = container.querySelector('[class*="artist" i], [class*="band-name" i], [class*="subtitle" i]');
    const artist = text(artistEl)?.replace(/^by\s+/i, '');
    const card: CardOut = {
      url,
      title,
      artist: artist && artist !== title ? artist : undefined,
      artUrl: imgSrc(container.querySelector('img'))
    };
    if (!existing) byUrl.set(url, { card, container });
  }
  return [...byUrl.values()];
}

function scan(): { release?: Record<string, unknown>; found: Found[] } {
  const release = readRelease();
  const currentUrl = release?.url as string | undefined;
  const fromSearch = searchResults(currentUrl);
  const taken = new Set(fromSearch.map((f) => f.card.url));
  const found = [...fromSearch, ...genericCards(currentUrl, taken)];
  for (const f of found) f.card.foundOn = location.href;
  return { release, found };
}


// ---------- your fan page: collection and wishlist ----------

interface FanOut {
  tab: 'collection' | 'wishlist';
  ownPage?: boolean;
  expected?: number;
  items: Array<CardOut & { date?: string }>;
  /** Track lists of the items, when the page's data has them. */
  trackLists?: ReturnType<typeof fanTrackLists>;
  /** Your own collection, signed in: each purchase's "download" link. */
  downloadLinks?: ReturnType<typeof fanDownloadLinks>;
}

function pageData(): any {
  return jsonAttr('#pagedata', 'data-blob');
}

function fanTab(): 'collection' | 'wishlist' {
  return /\/wishlist\/?$/.test(location.pathname) ? 'wishlist' : 'collection';
}

/** The container holding the active tab's items. */
function fanContainer(tab: 'collection' | 'wishlist'): Element | null {
  return (
    document.querySelector(`#${tab}-items`) ??
    document.querySelector(`#${tab}-grid`) ??
    document.querySelector(`[id^="${tab}"] .collection-grid`) ??
    null
  );
}

function isFanPage(): boolean {
  const blob = pageData();
  return !!(blob?.fan_data || blob?.collection_data || document.querySelector('li.collection-item-container, #collection-items, #wishlist-items'));
}

function fanItemsFromDom(tab: 'collection' | 'wishlist'): FanOut['items'] {
  const root = fanContainer(tab) ?? document;
  const out: FanOut['items'] = [];
  for (const li of root.querySelectorAll('li.collection-item-container')) {
    // Items from the other tab can sit in the DOM too.
    const inOther = li.closest(tab === 'collection' ? '#wishlist-items, #wishlist-grid' : '#collection-items, #collection-grid');
    if (inOther) continue;
    const link = li.querySelector<HTMLAnchorElement>('a.item-link, a[href*="/album/"], a[href*="/track/"]');
    const url = canonical(link?.href);
    if (!url) continue;
    const titleEl = li.querySelector('.collection-item-title');
    // Bandcamp puts extra notes (like "(gift given)") in child elements of the title.
    const title = titleEl ? text(titleEl.firstChild as Element) ?? text(titleEl) : text(link);
    out.push({
      url,
      title: title ?? url,
      artist: text(li.querySelector('.collection-item-artist'))?.replace(/^by\s+/i, ''),
      artUrl: imgSrc(li.querySelector<HTMLImageElement>('img.collection-item-art, img'))
    });
  }
  return out;
}

function fanItemsFromBlob(tab: 'collection' | 'wishlist'): FanOut['items'] {
  const cache = pageData()?.item_cache?.[tab];
  if (!cache || typeof cache !== 'object') return [];
  const out: FanOut['items'] = [];
  for (const item of Object.values<any>(cache)) {
    const url = canonical(item?.item_url ?? item?.tralbum_url);
    if (!url) continue;
    const artId = item?.item_art_id ?? item?.art_id;
    out.push({
      url,
      title: item?.item_title ?? item?.album_title ?? url,
      artist: item?.band_name,
      artUrl: item?.item_art_url ?? (artId ? `https://f4.bcbits.com/img/a${String(artId).padStart(10, '0')}_16.jpg` : undefined),
      date: tab === 'collection' ? item?.purchased : item?.added
    });
  }
  return out;
}

function readFanPage(): FanOut | undefined {
  if (!isFanPage()) return undefined;
  const tab = fanTab();
  const blob = pageData();
  const byUrl = new Map<string, FanOut['items'][number]>();
  // The page's own data has dates; the visible list has everything loaded so far.
  for (const item of [...fanItemsFromBlob(tab), ...fanItemsFromDom(tab)]) {
    byUrl.set(item.url, { ...item, ...byUrl.get(item.url), artUrl: byUrl.get(item.url)?.artUrl ?? item.artUrl });
  }
  const pageUser = location.pathname.split('/').filter(Boolean)[0]?.toLowerCase();
  const signedIn = String(blob?.identities?.fan?.username ?? '').toLowerCase();
  const ownPage = blob?.fan_data?.is_own_page === true || (!!signedIn && signedIn === pageUser);
  const countText = text(document.querySelector(`[data-tab="${tab}"] .count, #grid-tabs [data-tab="${tab}"] .count`));
  const expected = Number(blob?.[`${tab}_data`]?.item_count ?? countText?.replace(/\D/g, '')) || undefined;
  const trackLists = fanTrackLists(blob, tab, (u) => (typeof u === 'string' ? canonical(u) : undefined));
  const downloadLinks = tab === 'collection' && ownPage ? fanDownloadLinksOnPage(blob) : undefined;
  return { tab, ownPage, expected, items: [...byUrl.values()], trackLists, downloadLinks };
}

/** Download links in the page's data, and next to each item loaded since (Bandcamp's "download" link). */
function fanDownloadLinksOnPage(blob: any): ReturnType<typeof fanDownloadLinks> {
  const byUrl = new Map(fanDownloadLinks(blob, (u) => (typeof u === 'string' ? canonical(u) : undefined)).map((l) => [l.url, l]));
  const root = fanContainer('collection') ?? document;
  for (const li of root.querySelectorAll('li.collection-item-container')) {
    const url = canonical(li.querySelector<HTMLAnchorElement>('a.item-link, a[href*="/album/"], a[href*="/track/"]')?.href);
    const link = li.querySelector<HTMLAnchorElement>('.redownload-item a[href], a[href*="/download?"]')?.href;
    if (url && link && !byUrl.has(url)) byUrl.set(url, { url, link });
  }
  return [...byUrl.values()];
}

// ---------- a download page (bandcamp.com/download?…) ----------

/** The formats and their links on a purchase's download page. */
function readDownloadPage(): ReturnType<typeof downloadPageFromBlob> {
  if (!isBandcampHost() || location.pathname.replace(/\/+$/, '') !== '/download') return undefined;
  const page = downloadPageFromBlob(pageData());
  return page && (page.items.length || page.unverified) ? page : undefined;
}

// ---------- playlists on Bandcamp ----------

const PLAYLIST_PATH = /^\/([a-z0-9][a-z0-9_-]*)\/playlist\/([a-z0-9][a-z0-9_-]*)\/?$/i;

function isBandcampHost(): boolean {
  return location.hostname === 'bandcamp.com' || /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
}

/** The playlist page's own data: `#PlaylistPage[data-blob]` → appData.tracklist. */
function playlistBlob(): any {
  const named = jsonAttr('#PlaylistPage', 'data-blob');
  if (named?.appData?.tracklist) return named.appData;
  for (const el of document.querySelectorAll('[data-blob]')) {
    try {
      const data = JSON.parse(el.getAttribute('data-blob') ?? '');
      if (data?.appData?.tracklist) return data.appData;
    } catch {
      /* not this one */
    }
  }
  return undefined;
}

function readBandcampPlaylist(): Record<string, unknown> | undefined {
  if (!isBandcampHost() || !PLAYLIST_PATH.test(location.pathname)) return undefined;
  const app = playlistBlob();
  const list = app?.tracklist;
  if (!list) return undefined;
  const tracks = (Array.isArray(list.tracks) ? list.tracks : []).map((t: any) => playlistTrackFromJson(t, (u) => (typeof u === "string" ? canonical(u) : undefined)));
  // Tracks the page loaded as it scrolled show as links marked from=playlist, in order.
  const linkedTracks: Array<{ url: string; title?: string }> = [];
  const seenLinks = new Set<string>();
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href*="/track/"][href*="from=playlist"]')) {
    if (a.closest('.campamp-chip')) continue;
    const url = canonical(a.href);
    const title = text(a);
    if (!url || !title || seenLinks.has(url)) continue;
    seenLinks.add(url);
    linkedTracks.push({ url, title });
  }
  const total = Number(list.tracksSummary?.totalCount);
  return {
    url: `${location.origin}${location.pathname.replace(/\/+$/, '')}`,
    title: list.title ?? app.title ?? text(document.querySelector('h1, h2')),
    description: list.description,
    isPrivate: typeof app.isPrivate === 'boolean' ? app.isPrivate : undefined,
    totalCount: Number.isFinite(total) ? total : undefined,
    tracks,
    linkedTracks,
    // The page's data holds the first part of a long playlist; the rest loads as you scroll.
    complete: !list.nextCursor
  };
}

/** Links to playlists on Bandcamp on this page, such as your Playlists tab. */
function playlistLinks(): Array<{ url: string; title: string; anchor: HTMLAnchorElement }> {
  if (!isBandcampHost()) return [];
  const byUrl = new Map<string, { url: string; title: string; anchor: HTMLAnchorElement }>();
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href*="/playlist/"]')) {
    if (a.closest('.campamp-chip')) continue;
    let url: URL;
    try {
      url = new URL(a.href, location.href);
    } catch {
      continue;
    }
    if (url.origin !== location.origin || !PLAYLIST_PATH.test(url.pathname)) continue;
    const clean = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    if (clean === `${location.origin}${location.pathname.replace(/\/+$/, '')}`) continue;
    const title = text(a) ?? a.querySelector('img')?.getAttribute('alt') ?? undefined;
    const existing = byUrl.get(clean);
    // Prefer the link with words in it (the title) over the cover image's.
    if (!existing || (!existing.title && title)) byUrl.set(clean, { url: clean, title: title ?? '', anchor: a });
  }
  return [...byUrl.values()];
}

const playlistChips = new Map<string, HTMLElement>();

function decoratePlaylistLinks(links: ReturnType<typeof playlistLinks>): void {
  for (const link of links) {
    const existing = playlistChips.get(link.url);
    if (existing?.isConnected) continue;
    const host = document.createElement('span');
    host.className = 'campamp-chip';
    const root = host.attachShadow({ mode: 'closed' });
    host.addEventListener('click', (event) => event.stopPropagation());
    const style = document.createElement('style');
    style.textContent = CHIP_CSS;
    const row = document.createElement('div');
    row.className = 'row';
    const button = document.createElement('button');
    button.textContent = '\u2193 CampAmp';
    button.title = 'Bring this Bandcamp playlist into CampAmp';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted) ipcRenderer.send('campamp:import-playlist-link', link.url);
    });
    row.append(button);
    root.replaceChildren(style, row);
    (link.anchor.parentElement ?? link.anchor).append(host);
    playlistChips.set(link.url, host);
  }
}

// ---------- loading every item, when you press Sync ----------

let syncing: { timer: ReturnType<typeof setInterval>; stable: number; last: number } | undefined;

function stopSync(): void {
  if (syncing) clearInterval(syncing.timer);
  syncing = undefined;
}

/**
 * Does what you would do by hand: press "view all" and scroll to the bottom
 * until the list stops growing. Runs in the visible panel, at scrolling pace.
 */
function startSync(): void {
  stopSync();
  const tab = fanTab();
  const step = () => {
    if (!syncing) return;
    const container = fanContainer(tab) ?? document.body;
    const more = container.querySelector<HTMLElement>('button.show-more, .show-more button, a.show-more');
    if (more && more.offsetParent !== null) more.click();
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    const page = readFanPage();
    const count = page?.items.length ?? 0;
    syncing.stable = count === syncing.last ? syncing.stable + 1 : 0;
    syncing.last = count;
    report(true);
    const done = (page?.expected !== undefined && count >= page.expected) || syncing.stable >= 6;
    ipcRenderer.send('campamp:sync-progress', { tab, loaded: count, expected: page?.expected, done });
    if (done) stopSync();
  };
  syncing = { timer: setInterval(step, 1200), stable: 0, last: -1 };
  step();
}

/**
 * Loads the rest of a long playlist the way you would: scroll to the end, and
 * press a "load more" button if the page has one. The page's own player fetches
 * the tracks; CampAmp reads them as they arrive.
 */
let playlistLoading: ReturnType<typeof setInterval> | undefined;

function startPlaylistLoad(): void {
  stopPlaylistLoad();
  const step = () => {
    const more = [...document.querySelectorAll<HTMLElement>('button, a[role="button"]')].find(
      (b) => b.offsetParent !== null && !b.closest('.campamp-chip') && /^\s*(load|show|view|see)\s+(more|all)\b/i.test(b.textContent ?? '')
    );
    more?.click();
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    report(true);
  };
  playlistLoading = setInterval(step, 1200);
  step();
}

function stopPlaylistLoad(): void {
  if (playlistLoading) clearInterval(playlistLoading);
  playlistLoading = undefined;
}

// ---------- chips on listing pages ----------

const CHIP_CSS = `
  :host { all: initial; display: block; margin: 4px 0 2px; }
  .row { display: flex; gap: 4px; align-items: center; font: 600 11px/1 system-ui, -apple-system, "Segoe UI", sans-serif; }
  button { all: unset; cursor: pointer; padding: 4px 7px; border-radius: 999px; background: #17151f; color: #f3efe6; letter-spacing: .02em; }
  button:hover { background: #ff7a45; color: #17151f; }
  button.more { padding: 4px 6px; }
  .badge { padding: 4px 7px; border-radius: 999px; }
  .saved { background: #c6f36b; color: #17151f; }
  .owned { background: #17151f; color: #c6f36b; }
  .wishlist { background: #ffe1d3; color: #a6431c; }
  .seen { background: #e4e0d6; color: #5d5866; }
`;

interface Chip {
  host: HTMLElement;
  root: ShadowRoot;
  card: CardOut;
  container: Element;
}

const chips = new Map<string, Chip>();
let dimSeen = true;

type Status = 'owned' | 'wishlist' | 'saved' | 'seen';

function badge(kind: string, label: string): HTMLElement {
  const el = document.createElement('span');
  el.className = `badge ${kind}`;
  el.textContent = label;
  return el;
}

function renderChip(chip: Chip, status?: Status): void {
  const row = document.createElement('div');
  row.className = 'row';
  if (status === 'owned') {
    row.append(badge('owned', '\u2713 Owned'));
  } else if (status === 'saved') {
    row.append(badge('saved', 'In CampAmp'));
  } else {
    const save = document.createElement('button');
    save.textContent = '+ Dig Pile';
    save.title = 'Save to your Dig Pile in CampAmp';
    save.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted) ipcRenderer.send('campamp:save-card', chip.card);
    });
    row.append(save);
  }
  const more = document.createElement('button');
  more.className = 'more';
  more.textContent = '⋯';
  more.title = status === 'owned' ? 'Add to a CampAmp playlist' : 'Add to a CampAmp wishlist';
  more.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.isTrusted) ipcRenderer.send('campamp:card-menu', chip.card);
  });
  row.append(more);
  if (status === 'wishlist') row.append(badge('wishlist', 'On your wishlist'));
  if (status === 'seen') row.append(badge('seen', 'Seen'));
  const style = document.createElement('style');
  style.textContent = CHIP_CSS;
  chip.root.replaceChildren(style, row);
  (chip.container as HTMLElement).style.opacity = dimSeen && status === 'seen' ? '0.4' : '';
}

function decorate(found: Found[]): void {
  for (const { card, container } of found) {
    if (chips.has(card.url) && chips.get(card.url)!.host.isConnected) continue;
    // Your own collection page needs no chips on every item.
    if (container.matches('li.collection-item-container') && ownFanPage) continue;
    const host = document.createElement('span');
    host.className = 'campamp-chip';
    const root = host.attachShadow({ mode: 'closed' });
    // Keep clicks on the chip from following the card's link.
    host.addEventListener('click', (event) => event.stopPropagation());
    container.append(host);
    const chip = { host, root, card, container };
    chips.set(card.url, chip);
    renderChip(chip);
  }
}

async function refreshStatuses(): Promise<void> {
  const urls = [...chips.keys()];
  if (!urls.length) return;
  const reply = (await ipcRenderer.invoke('campamp:card-status', urls)) as {
    statuses: Record<string, Status>;
    dimSeen: boolean;
  };
  dimSeen = reply.dimSeen;
  for (const [url, chip] of chips) renderChip(chip, reply.statuses[url]);
}

// ---------- report to CampAmp ----------

/** The signed-in fan's username, from the page's own data, or from their own fan page's address. */
function signedInAs(fan: FanOut | undefined): string | undefined {
  const fromBlob = pageData()?.identities?.fan?.username;
  if (typeof fromBlob === 'string' && fromBlob) return fromBlob;
  if (fan?.ownPage) return location.pathname.split('/').filter(Boolean)[0];
  return undefined;
}

let lastSignature = '';
let ownFanPage = false;

function report(force = false): void {
  const { release, found } = scan();
  const fan = readFanPage();
  ownFanPage = !!fan?.ownPage;
  decorate(found);
  const bandcampPlaylist = readBandcampPlaylist();
  const download = readDownloadPage();
  const links = playlistLinks();
  decoratePlaylistLinks(links);
  const payload = {
    url: location.href,
    title: document.title,
    release,
    cards: found.map((f) => f.card),
    fan,
    bandcampPlaylist,
    playlistLinks: links.map(({ url, title }) => ({ url, title })),
    download,
    signedInAs: signedInAs(fan)
  };
  const signature = JSON.stringify([
    payload.url,
    release?.url,
    payload.cards.length,
    (release?.tracks as unknown[])?.length,
    fan?.items.length,
    (bandcampPlaylist?.tracks as unknown[])?.length,
    (bandcampPlaylist?.linkedTracks as unknown[])?.length,
    links.length,
    fan?.downloadLinks?.length,
    download?.items.length,
    payload.signedInAs
  ]);
  if (force || signature !== lastSignature) {
    lastSignature = signature;
    ipcRenderer.send('campamp:page-report', payload);
  }
  void refreshStatuses();
}

let timer: ReturnType<typeof setTimeout> | undefined;
function scheduleReport(delay = 600): void {
  clearTimeout(timer);
  timer = setTimeout(report, delay);
}

window.addEventListener('DOMContentLoaded', () => {
  scheduleReport(50);
  new MutationObserver((mutations) => {
    const ours = mutations.every((m) => [...m.addedNodes].every((n) => (n as Element).classList?.contains('campamp-chip')));
    if (!ours) scheduleReport();
  }).observe(document.body, { childList: true, subtree: true });
});
window.addEventListener('load', () => scheduleReport(200));

ipcRenderer.on('campamp:refresh', () => void refreshStatuses());
ipcRenderer.on('campamp:sync-start', () => startSync());
ipcRenderer.on('campamp:sync-stop', () => {
  stopSync();
  stopPlaylistLoad();
});
ipcRenderer.on('campamp:playlist-load-start', () => startPlaylistLoad());

ipcRenderer.on('campamp:show-buy', () => {
  const target = document.querySelector<HTMLElement>('#buyAlbumLink, .buyItem, .buy-link, [class*="buy" i]');
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const previous = target.style.outline;
  target.style.outline = '3px solid #ff7a45';
  target.style.outlineOffset = '4px';
  setTimeout(() => {
    target.style.outline = previous;
  }, 2500);
});
