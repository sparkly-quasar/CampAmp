// Track lists of the releases in your collection, as Bandcamp's own fan page
// carries them: in the page's data for the first batch, and in the answers its
// scripts get as the page scrolls (what Sync does). With these, a release's
// tracks and running time are known without opening its page.
//
// Shapes (from Bandcamp's page data; check against the live site if they move):
//   page data:  { item_cache: { collection: { <key>: item } }, tracklists: { collection: { <key>: [track] } } }
//   scrolling:  { items: [item], tracklists: { <key>: [track] } }
//   item:  { item_url | tralbum_url, tralbum_type: 'a' | 't', tralbum_id, item_id }
//   track: { title, artist, track_number, duration }

import type { FanTab } from './types.ts';

export interface FanTrackList {
  url: string;
  tracks: Array<Record<string, unknown>>;
}

function listFor(lists: Record<string, unknown>, item: any, cacheKey?: string): unknown[] | undefined {
  const type = typeof item?.tralbum_type === 'string' ? item.tralbum_type : undefined;
  const keys = [cacheKey, type && `${type}${item?.tralbum_id}`, type && `${type}${item?.item_id}`].filter(Boolean) as string[];
  for (const key of keys) if (Array.isArray(lists[key])) return lists[key] as unknown[];
  return undefined;
}

/** Track lists found in a fan page's data, or in an answer its scripts got while scrolling. Unchecked: sanitize after. */
export function fanTrackLists(data: any, tab: FanTab | undefined, canonical: (url: unknown) => string | undefined): FanTrackList[] {
  if (!data || typeof data !== 'object') return [];
  const entries: Array<[string | undefined, any]> = [];
  let lists: Record<string, unknown> | undefined;
  if (Array.isArray(data.items) && data.tracklists && typeof data.tracklists === 'object') {
    for (const item of data.items) entries.push([undefined, item]);
    lists = data.tracklists;
  } else if (tab && data.item_cache?.[tab] && data.tracklists?.[tab]) {
    for (const [key, item] of Object.entries<any>(data.item_cache[tab])) entries.push([key, item]);
    lists = data.tracklists[tab];
  }
  if (!lists) return [];
  const out: FanTrackList[] = [];
  for (const [key, item] of entries.slice(0, 20000)) {
    const url = canonical(item?.item_url ?? item?.tralbum_url);
    const list = url ? listFor(lists, item, key) : undefined;
    if (!url || !list?.length) continue;
    out.push({
      url,
      tracks: list.slice(0, 200).map((t: any) => ({
        title: t?.title,
        artist: t?.artist ?? undefined,
        trackNum: t?.track_number ?? t?.track_num ?? undefined,
        duration: typeof t?.duration === 'number' ? t.duration : undefined
      }))
    });
  }
  return out;
}
