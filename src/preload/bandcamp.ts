// Runs inside the Bandcamp panel (sandboxed, isolated from the page's own scripts).
//
// It only reads the page the user has open, the way a browser extension would,
// and adds small "save to CampAmp" chips next to releases on listing pages.
// It makes no requests of its own. Everything it sends is checked again in the
// main process.

import { ipcRenderer } from 'electron';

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
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`;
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
        streamUrl: t?.file?.['mp3-128'] ?? undefined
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

// ---------- chips on listing pages ----------

const CHIP_CSS = `
  :host { all: initial; display: block; margin: 4px 0 2px; }
  .row { display: flex; gap: 4px; align-items: center; font: 600 11px/1 system-ui, -apple-system, "Segoe UI", sans-serif; }
  button { all: unset; cursor: pointer; padding: 4px 7px; border-radius: 999px; background: #17151f; color: #f3efe6; letter-spacing: .02em; }
  button:hover { background: #ff7a45; color: #17151f; }
  button.more { padding: 4px 6px; }
  .badge { padding: 4px 7px; border-radius: 999px; }
  .saved { background: #c6f36b; color: #17151f; }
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

function renderChip(chip: Chip, status?: 'saved' | 'seen'): void {
  const row = document.createElement('div');
  row.className = 'row';
  if (status === 'saved') {
    const badge = document.createElement('span');
    badge.className = 'badge saved';
    badge.textContent = 'In CampAmp';
    row.append(badge);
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
  more.title = 'Add to a CampAmp playlist';
  more.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.isTrusted) ipcRenderer.send('campamp:card-menu', chip.card);
  });
  row.append(more);
  if (status === 'seen') {
    const badge = document.createElement('span');
    badge.className = 'badge seen';
    badge.textContent = 'Seen';
    row.append(badge);
  }
  const style = document.createElement('style');
  style.textContent = CHIP_CSS;
  chip.root.replaceChildren(style, row);
  (chip.container as HTMLElement).style.opacity = dimSeen && status === 'seen' ? '0.4' : '';
}

function decorate(found: Found[]): void {
  for (const { card, container } of found) {
    if (chips.has(card.url) && chips.get(card.url)!.host.isConnected) continue;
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
    statuses: Record<string, 'saved' | 'seen'>;
    dimSeen: boolean;
  };
  dimSeen = reply.dimSeen;
  for (const [url, chip] of chips) renderChip(chip, reply.statuses[url]);
}

// ---------- report to CampAmp ----------

let lastSignature = '';

function report(): void {
  const { release, found } = scan();
  decorate(found);
  const payload = {
    url: location.href,
    title: document.title,
    release,
    cards: found.map((f) => f.card)
  };
  const signature = JSON.stringify([payload.url, release?.url, payload.cards.length, (release?.tracks as unknown[])?.length]);
  if (signature !== lastSignature) {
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
