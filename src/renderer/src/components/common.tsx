import { createContext, useContext, useMemo, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { Card, Library, Release, SyncState } from '../../../shared/types';
import type { LocalState } from '../../../shared/local';
import type { DownloadState } from '../../../shared/downloads';
import { tagCounts, tagTerm, toggleQueryTerm, type Filterable, type MatchContext, type SortKey } from '../../../shared/query';
import { Icon } from './Icon';
import { player, releaseItems } from '../player';

export type View =
  | { name: 'dig' }
  | { name: 'collection'; query?: string }
  | { name: 'wishlist' }
  | { name: 'history' }
  | { name: 'queue' }
  | { name: 'playlist'; id: string }
  | { name: 'local' };

export interface AppContextValue {
  library: Library;
  view: View;
  go(view: View): void;
  toast(message: string): void;
  openInDig(url: string): void;
  matchContext: MatchContext;
  savedUrls: Set<string>;
  isOwned(url: string): boolean;
  sync: SyncState;
  /** Music files on this computer. */
  local: LocalState;
  isDownloaded(url: string): boolean;
  /** Downloading your purchases from Bandcamp. */
  downloads: DownloadState;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext missing');
  return ctx;
}

function hue(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export function Art({ src, title, size, className = '' }: { src?: string; title: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const style = size ? { width: size, height: size } : undefined;
  if (src && !failed) {
    return <img className={`art ${className}`} style={style} src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />;
  }
  const h = hue(title);
  return (
    <div
      className={`art art-fallback ${className}`}
      style={{ ...style, background: `linear-gradient(135deg, hsl(${h} 55% 32%), hsl(${(h + 60) % 360} 60% 18%))` }}
    >
      <Icon name="dig" size={size ? Math.max(14, size / 3) : 28} />
    </div>
  );
}

export function formatTime(seconds?: number): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '--:--';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function formatPrice(item: { price?: number; currency?: string; nameYourPrice?: boolean }): string | undefined {
  if (item.nameYourPrice) return item.price ? `${formatMoney(item.price, item.currency)}+` : 'Name your price';
  if (item.price === undefined) return undefined;
  if (item.price === 0) return 'Free';
  return formatMoney(item.price, item.currency);
}

function formatMoney(price: number, currency?: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency ?? 'USD' }).format(price);
  } catch {
    return `${price} ${currency ?? ''}`.trim();
  }
}

export function year(item: { releaseDate?: string }): string | undefined {
  return item.releaseDate?.slice(0, 4);
}

export const SORT_LABELS: Record<SortKey, string> = {
  added: 'Recently added',
  newest: 'Newest releases',
  oldest: 'Oldest releases',
  artist: 'Artist A to Z',
  title: 'Title A to Z',
  price: 'Lowest price'
};

const HELP: Array<[string, string]> = [
  ['dub techno', 'all words, anywhere'],
  ['"night drive"', 'exact phrase'],
  ['-ambient', 'leave out'],
  ['tag:dub|ambient', 'tag is either'],
  ['-tag:minimal', 'no releases tagged'],
  ['artist:  label:  loc:', 'search one field'],
  ['year:2019-2022  year:>2020', 'release year'],
  ['price:<5  is:nyp  is:free', 'price'],
  ['type:track  type:album', 'release type'],
  ['is:owned  -is:owned', 'in your collection'],
  ['is:wishlist', 'on your Bandcamp wishlist'],
  ['is:downloaded', 'has music files on this computer'],
  ['-is:seen  is:saved', 'your history']
];

export function QueryBar({
  query,
  onQuery,
  sort,
  onSort,
  sorts,
  placeholder,
  items,
  children
}: {
  query: string;
  onQuery(q: string): void;
  sort?: SortKey;
  onSort?(s: SortKey): void;
  sorts?: SortKey[];
  placeholder?: string;
  items?: Filterable[];
  children?: ReactNode;
}) {
  const [help, setHelp] = useState(false);
  const tags = useMemo(() => (items ? tagCounts(items, 24) : []), [items]);
  return (
    <div className="querybar">
      <div className="querybar-row">
        <label className="search-field">
          <Icon name="search" size={16} />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={placeholder ?? 'Filter: words, tag:techno, -tag:ambient, year:>2020, label:…'}
            spellCheck={false}
          />
          {query && (
            <button className="icon-button small" onClick={() => onQuery('')} title="Clear">
              <Icon name="close" size={14} />
            </button>
          )}
        </label>
        <button className={`chip-button ${help ? 'active' : ''}`} onClick={() => setHelp(!help)} title="Search syntax">
          ?
        </button>
        {sorts && onSort && (
          <select value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>
            {sorts.map((s) => (
              <option key={s} value={s}>
                {SORT_LABELS[s]}
              </option>
            ))}
          </select>
        )}
        {children}
      </div>
      {help && (
        <div className="query-help">
          {HELP.map(([example, meaning]) => (
            <button key={example} onClick={() => onQuery(`${query} ${example.split('  ')[0]}`.trim())}>
              <code>{example}</code>
              <span>{meaning}</span>
            </button>
          ))}
        </div>
      )}
      {tags.length > 0 && (
        <div className="tag-cloud" title="Click to require a tag, Alt-click to exclude it">
          {tags.map(({ tag, count }) => {
            const include = tagTerm(tag);
            const exclude = tagTerm(tag, true);
            const state = query.includes(exclude) ? 'excluded' : query.includes(include) ? 'included' : '';
            return (
              <button
                key={tag}
                className={`tag ${state}`}
                onClick={(e) => onQuery(toggleQueryTerm(query, e.altKey || e.shiftKey ? exclude : include))}
              >
                {tag}
                <span>{count}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A release tile for grids. */
/** Picking several releases at once: whether this one is picked, and what a click on it does. */
export interface TileSelection {
  selected: boolean;
  onToggle(event: ReactMouseEvent): void;
}

export function Check({ on }: { on: boolean }) {
  return <span className={`check ${on ? 'on' : ''}`}>{on && <Icon name="check" size={14} />}</span>;
}

export function ReleaseTile({ release, badge, selection }: { release: Release | Card; badge?: ReactNode; selection?: TileSelection }) {
  const { openInDig, isOwned, isDownloaded } = useApp();
  const owned = isOwned(release.url);
  const onDisk = isDownloaded(release.url);
  const full = release as Release;
  const meta = [year(release), full.label].filter(Boolean).join(' · ');
  const play = () => {
    if ('updatedAt' in release) void player.playQueue(releaseItems(full));
    else void player.playQueue(releaseItems({ ...release, kind: release.kind ?? 'album', artist: release.artist ?? '', tags: release.tags ?? [], updatedAt: 0 }));
  };
  return (
    <div
      className={`tile ${selection ? 'selectable' : ''} ${selection?.selected ? 'selected' : ''}`}
      data-url={release.url}
      onContextMenu={(e) => {
        e.preventDefault();
        void window.campamp.menu.releaseActions(release);
      }}
    >
      <div className="tile-art">
        <Art src={release.artUrl} title={release.title} />
        {selection && (
          <button
            className="tile-select"
            role="checkbox"
            aria-checked={selection.selected}
            title={`${selection.selected ? 'Unselect' : 'Select'} "${release.title}" (Shift-click for a range)`}
            onClick={selection.onToggle}
          >
            <Check on={selection.selected} />
          </button>
        )}
        <button className="tile-play" onClick={play} title="Play">
          <Icon name="play" size={22} />
        </button>
        {owned ? (
          <span className="tile-badge owned" title={onDisk ? 'In your Bandcamp collection, with files on this computer' : undefined}>
            {onDisk ? 'Owned · on disk' : 'Owned'}
          </span>
        ) : (
          <button className="tile-buy" onClick={() => void window.campamp.browser.buy(release.url)} title="Buy on Bandcamp">
            <Icon name="cart" size={15} />
          </button>
        )}
        {!owned && onDisk && <span className="tile-badge disk">On disk</span>}
        {badge}
      </div>
      <button
        className="tile-title"
        onClick={(e) => (selection ? selection.onToggle(e) : openInDig(release.url))}
        title={selection ? undefined : `Open "${release.title}" in Dig`}
      >
        {release.title}
      </button>
      <div className="tile-artist">{release.artist}</div>
      <div className="tile-meta">
        <span>{meta}</span>
        <button className="icon-button small" onClick={() => void window.campamp.menu.releaseActions(release)} title="More">
          <Icon name="more" size={14} />
        </button>
      </div>
    </div>
  );
}

export function timeAgo(at?: number): string {
  if (!at) return 'never';
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

/** Explain a refused save in a toast. Returns true when something was added. */
export function reportSave(
  toast: (m: string) => void,
  result: { added: number; refused?: string },
  title: string,
  where: string
): boolean {
  if (result.refused === 'not-owned') toast(`Playlists are for music you own. Put "${title}" on a wishlist instead.`);
  else if (result.refused === 'owned') toast(`You already own "${title}". Add it to a playlist instead.`);
  else if (result.added) toast(`Added "${title}" to ${where}`);
  else toast(`"${title}" is already in ${where}`);
  return result.added > 0;
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={36} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}
