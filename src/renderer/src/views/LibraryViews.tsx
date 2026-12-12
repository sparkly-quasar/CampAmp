import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { FanTab, Playlist, PlaylistEntry, Release } from '../../../shared/types';
import { playlistRows, priceTotals } from '../../../shared/export';
import { checkedRows, checklistRows, checklistText } from '../../../shared/bcplaylist';
import { DIG_PILE_ID } from '../../../shared/types';
import { filterItems, sortItems, type SortKey } from '../../../shared/query';
import { Icon } from '../components/Icon';
import { Art, Check, Empty, QueryBar, ReleaseTile, formatPrice, formatTime, timeAgo, useApp, year } from '../components/common';
import { entryItems, player, usePlayer } from '../player';

// ---------- Collection and Wishlist: synced from your fan page ----------

function LinkAccount() {
  const { toast } = useApp();
  const [value, setValue] = useState('');
  const submit = async () => {
    const ok = await window.campamp.account.link(value);
    if (!ok) {
      toast('That doesn\'t look like a Bandcamp username or fan-page link.');
      return;
    }
    void window.campamp.account.sync();
  };
  return (
    <div className="link-account">
      <Icon name="library" size={36} />
      <h2>Bring in your Bandcamp collection</h2>
      <p>
        CampAmp opens your fan page in Dig and loads it the way you would by scrolling: every release you own,
        and everything on your wishlist. Sign in to Bandcamp in Dig first if your collection has hidden items.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="search-field">
          <span className="prefix">bandcamp.com/</span>
          <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="your username" spellCheck={false} autoFocus />
        </label>
        <button className="button primary" disabled={!value.trim()}>
          Link and sync
        </button>
      </form>
      <p className="subtle small">
        Not sure of your username? Open Dig, sign in, and click your profile picture: CampAmp offers to link the page.
      </p>
    </div>
  );
}

const queueOf = (releases: Release[]) =>
  releases.flatMap((r) => entryItems({ id: '', releaseUrl: r.url, addedAt: 0 }, { [r.url]: r }));

/** What the synced collection is for, until it's closed. */
function CollectionIntro({ onTry }: { onTry: (query: string) => void }) {
  const { library } = useApp();
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const url of Object.keys(library.collection)) {
      for (const tag of library.releases[url]?.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [library.collection, library.releases]);
  const example = tags[0] ? `tag:${tags[0].includes(' ') ? `"${tags[0]}"` : tags[0]}` : 'year:>2020';
  return (
    <section className="intro-card">
      <button
        className="icon-button small intro-close"
        title="Got it, hide this"
        onClick={() => void window.campamp.library.setSettings({ hideCollectionIntro: true })}
      >
        <Icon name="close" size={14} />
      </button>
      <h3>Everything you've bought on Bandcamp, in one place you can play and sort</h3>
      <ol>
        <li>
          <strong>Listen to it.</strong> Press <em>Play all</em> or <em>Shuffle</em>, or double-click any release. Tracks you own
          play in full, at the best quality Bandcamp streams to you, or from your own files once you point CampAmp at them in
          <em> Local files</em>.
        </li>
        <li>
          <strong>Find a mood.</strong> Type in the search bar to narrow it down, for example{' '}
          <button className="link code" onClick={() => onTry(example)}>
            {example}
          </button>{' '}
          or{' '}
          <button className="link code" onClick={() => onTry('year:>2023')}>
            year:&gt;2023
          </button>
          , or click a tag.
        </li>
        <li>
          <strong>Make a set.</strong> Press <em>Make playlist</em> to turn what's showing into a playlist, then drag tracks
          into order. Playlists can go to Bandcamp too: open one and choose <em>Put on Bandcamp</em>.
        </li>
      </ol>
    </section>
  );
}

export function FanView({ tab, initialQuery }: { tab: FanTab; initialQuery?: string }) {
  const { library, matchContext, sync, toast, go, isDownloaded, downloads } = useApp();
  const [query, setQuery] = useState(initialQuery ?? '');
  const [sort, setSort] = useState<SortKey>('added');
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const items = library[tab];
  const releases = useMemo(
    () => Object.keys(items).map((url) => library.releases[url]).filter((r): r is Release => !!r),
    [items, library.releases]
  );
  const dateOf = (r: Release) => Date.parse(items[r.url]?.date ?? '') || items[r.url]?.addedAt || 0;
  const shown = useMemo(
    () => sortItems(filterItems(releases, query, matchContext), sort, dateOf),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [releases, query, sort, matchContext, items]
  );
  // Picking several releases: click to pick one, Shift-click for everything between, like a file list.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | undefined>(undefined);
  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
    anchor.current = undefined;
  }, []);
  const toggle = useCallback(
    (url: string, event: ReactMouseEvent) => {
      event.preventDefault();
      setSelected((prev) => {
        const next = new Set(prev);
        const from = anchor.current ? shown.findIndex((r) => r.url === anchor.current) : -1;
        const to = shown.findIndex((r) => r.url === url);
        if (event.shiftKey && from >= 0 && to >= 0) {
          // A range takes the state of the release it started from.
          const on = prev.has(anchor.current!);
          for (const r of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) {
            if (on) next.add(r.url);
            else next.delete(r.url);
          }
        } else {
          if (next.has(url)) next.delete(url);
          else next.add(url);
          anchor.current = url;
        }
        return next;
      });
    },
    [shown]
  );
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === 'Escape') stopSelecting();
      if (e.key === 'a' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSelected(new Set(shown.map((r) => r.url)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, shown, stopSelecting]);
  // What the header's buttons act on: the picked releases (even ones the search now hides), or else what's shown.
  const picked = useMemo(() => releases.filter((r) => selected.has(r.url)), [releases, selected]);
  const targets = selected.size ? picked : shown;
  const hiddenPicked = picked.filter((r) => !shown.includes(r)).length;
  const busy = useMemo(() => new Set(downloads.jobs.filter((j) => j.status !== 'done' && j.status !== 'failed').map((j) => j.url)), [downloads.jobs]);
  const downloadable = (list: Release[]) => (tab === 'collection' ? list.filter((r) => !isDownloaded(r.url) && !busy.has(r.url)) : []);
  const notOnDisk = downloadable(targets);
  const shownNotOnDisk = downloadable(shown);
  const account = library.account;
  if (!account) {
    return (
      <div className="page">
        <LinkAccount />
      </div>
    );
  }
  const info = library.sync[tab];
  const running = sync.running && sync.tab === tab;
  const isCollection = tab === 'collection';
  const incomplete = info?.expected !== undefined && info.count < info.expected;

  const makeList = async () => {
    const kind = isCollection ? 'playlist' : 'wishlist';
    const base = isCollection ? 'From my collection' : 'From my wishlist';
    const name = selected.size ? `${base}: ${selected.size} picked` : query.trim() ? `${base}: ${query.trim()}`.slice(0, 80) : base;
    const id = await window.campamp.playlists.create(name, kind);
    const result = await window.campamp.playlists.addMany(id, targets.map((r) => r.url));
    toast(`Added ${result.added} releases${result.refused ? ` (${result.refused} skipped)` : ''}`);
    go({ name: 'playlist', id });
  };

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">{isCollection ? 'Collection' : 'Wishlist'}</p>
          <h1>{isCollection ? 'Music you own' : 'Your Bandcamp wishlist'}</h1>
          <p className="subtle">
            {account.username} · {shown.length === releases.length ? `${releases.length} releases` : `${shown.length} of ${releases.length} releases`}
            {' · '}
            {running ? `syncing, ${sync.loaded}${sync.expected ? ` of ${sync.expected}` : ''} loaded` : `synced ${timeAgo(info?.at)}`}
            {!running && info?.checkedAt && info.checkedAt > info.at && `, checked for new ${timeAgo(info.checkedAt)}`}
            {incomplete && !running && ` · Bandcamp lists ${info!.expected}, sync again to load the rest`}
          </p>
        </div>
        <div className="header-actions">
          <label className="toggle" title="Each time CampAmp starts, read the first page of your fan page for new purchases and wishlist items">
            <input
              type="checkbox"
              checked={library.settings.quickSync !== false}
              onChange={(e) => void window.campamp.library.setSettings({ quickSync: e.target.checked })}
            />
            <span>Check on launch</span>
          </label>
          {running ? (
            <button className="button" onClick={() => void window.campamp.account.stopSync()}>
              Stop sync
            </button>
          ) : (
            <button className="button" disabled={sync.running} onClick={() => void window.campamp.account.sync(tab)}>
              <Icon name="reload" size={16} /> Sync
            </button>
          )}
          {isCollection && (
            <>
              <button className="button" disabled={!targets.length} onClick={() => void player.playQueue(queueOf(targets))}>
                <Icon name="play" size={16} /> Play {selected.size ? `${selected.size} picked` : shown.length === releases.length ? 'all' : 'these'}
              </button>
              <button
                className="button"
                disabled={!targets.length}
                onClick={() => {
                  if (!player.state.shuffle) player.toggleShuffle();
                  void player.playQueue(queueOf(targets), Math.floor(Math.random() * targets.length));
                }}
              >
                <Icon name="shuffle" size={16} /> Shuffle
              </button>
            </>
          )}
          {isCollection && (notOnDisk.length > 0 || selected.size > 0) && (
            <button
              className={`button ${selected.size ? 'primary' : ''}`}
              disabled={!notOnDisk.length}
              title={
                notOnDisk.length
                  ? 'Download the ones not on this computer yet from Bandcamp, sorted by artist and album (see Local files)'
                  : 'All picked releases are on this computer already'
              }
              onClick={async () => {
                const result = await window.campamp.downloads.queue(notOnDisk.map((r) => r.url));
                if (result.queued && selected.size) stopSelecting();
              }}
            >
              <Icon name="download" size={16} /> Download{' '}
              {selected.size ? `${notOnDisk.length} picked` : notOnDisk.length === shown.length ? notOnDisk.length : `these ${notOnDisk.length}`}
            </button>
          )}
          <button className={`button ${selected.size ? '' : 'primary'}`} disabled={!targets.length} onClick={() => void makeList()}>
            <Icon name={isCollection ? 'list' : 'cart'} size={16} />
            {isCollection ? 'Make playlist' : 'Make wishlist'} from{' '}
            {selected.size ? `${selected.size} picked` : shown.length === releases.length ? 'all' : `these ${shown.length}`}
          </button>
        </div>
      </header>
      {isCollection && !library.settings.hideCollectionIntro && releases.length > 0 && <CollectionIntro onTry={setQuery} />}
      <QueryBar
        query={query}
        onQuery={setQuery}
        sort={sort}
        onSort={setSort}
        sorts={['added', 'newest', 'oldest', 'artist', 'title', ...(isCollection ? [] : (['price'] as SortKey[]))]}
        items={releases}
      >
        <button
          className={`button ${selecting ? 'saved' : ''}`}
          onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
          title={selecting ? 'Stop picking (Esc)' : 'Pick several releases, to download them or make a playlist (Shift-click picks a range)'}
        >
          <Icon name="select" size={16} /> {selecting ? 'Done' : 'Select'}
        </button>
        <div className="segmented">
          <button className={layout === 'grid' ? 'active' : ''} onClick={() => setLayout('grid')} title="Grid">
            <Icon name="grid" size={16} />
          </button>
          <button className={layout === 'list' ? 'active' : ''} onClick={() => setLayout('list')} title="List">
            <Icon name="list" size={16} />
          </button>
        </div>
      </QueryBar>
      {selecting && (
        <div className="select-bar">
          <strong>{selected.size ? `${selected.size} picked` : 'Pick releases'}</strong>
          <span className="subtle small">
            {hiddenPicked > 0
              ? `${hiddenPicked} of them hidden by the search`
              : 'Click to pick, Shift-click to pick everything in between, Esc when done'}
          </span>
          <span className="grow" />
          <button className="link" onClick={() => setSelected(new Set([...selected, ...shown.map((r) => r.url)]))}>
            Pick all {shown.length} shown
          </button>
          {isCollection && shownNotOnDisk.length > 0 && (
            <button className="link" onClick={() => setSelected(new Set([...selected, ...shownNotOnDisk.map((r) => r.url)]))}>
              Pick the {shownNotOnDisk.length} not on disk
            </button>
          )}
          {selected.size > 0 && (
            <button className="link" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          )}
        </div>
      )}
      {!releases.length ? (
        <Empty icon={isCollection ? 'library' : 'cart'} title={running ? 'Loading…' : isCollection ? 'No releases yet' : 'Your wishlist is empty'}>
          {running ? 'Releases appear as your fan page loads in Dig.' : 'Press Sync to load them from your Bandcamp fan page.'}
        </Empty>
      ) : layout === 'grid' ? (
        <div className="grid">
          {shown.map((r) => (
            <ReleaseTile
              key={r.url}
              release={r}
              selection={selecting ? { selected: selected.has(r.url), onToggle: (e) => toggle(r.url, e) } : undefined}
            />
          ))}
        </div>
      ) : (
        <ReleaseTable releases={shown} selection={selecting ? { isSelected: (url) => selected.has(url), onToggle: toggle } : undefined} />
      )}
      <footer className="page-footer">
        <button className="link" onClick={() => void window.campamp.library.import()}>
          Import a playlist or backup
        </button>
        <button className="link" onClick={() => void window.campamp.library.exportAll()}>
          Back up library
        </button>
        <button className="link" onClick={() => void window.campamp.account.unlink()}>
          Unlink {account.username}
        </button>
      </footer>
    </div>
  );
}

function ReleaseTable({
  releases,
  selection
}: {
  releases: Release[];
  selection?: { isSelected(url: string): boolean; onToggle(url: string, event: ReactMouseEvent): void };
}) {
  const { openInDig, isOwned } = useApp();
  const cols = `release-cols ${selection ? 'selecting' : ''}`;
  return (
    <div className="table">
      <div className={`table-head ${cols}`}>
        {selection && <span />}
        <span />
        <span>Title</span>
        <span>Label</span>
        <span>Year</span>
        <span>Tags</span>
        <span />
        <span />
      </div>
      {releases.map((r) => (
        <div
          key={r.url}
          className={`table-row ${cols} ${selection?.isSelected(r.url) ? 'selected' : ''}`}
          data-url={r.url}
          onClick={(e) => {
            if (selection && !(e.target as HTMLElement).closest('button')) selection.onToggle(r.url, e);
          }}
          onDoubleClick={() => !selection && void player.playQueue(entryItems({ id: '', releaseUrl: r.url, addedAt: 0 }, { [r.url]: r }))}
          onContextMenu={(e) => {
            e.preventDefault();
            void window.campamp.menu.releaseActions(r);
          }}
        >
          {selection && (
            <button
              className="row-check"
              role="checkbox"
              aria-checked={selection.isSelected(r.url)}
              title="Pick (Shift-click for a range)"
              onClick={(e) => selection.onToggle(r.url, e)}
            >
              <Check on={selection.isSelected(r.url)} />
            </button>
          )}
          <Art src={r.artUrl} title={r.title} size={40} />
          <span className="cell-title">
            <button onClick={(e) => (selection ? selection.onToggle(r.url, e) : openInDig(r.url))}>{r.title}</button>
            <span>{r.artist}</span>
          </span>
          <span className="cell-dim">{r.label ?? ''}</span>
          <span className="cell-mono">{year(r) ?? ''}</span>
          <span className="cell-tags">{r.tags.slice(0, 4).join(', ')}</span>
          {isOwned(r.url) ? (
            <span className="pill owned">Owned</span>
          ) : (
            <button className="buy-chip" onClick={() => void window.campamp.browser.buy(r.url)} title="Buy on Bandcamp">
              {formatPrice(r) ?? 'Buy'}
            </button>
          )}
          <button className="icon-button small" onClick={() => void window.campamp.menu.releaseActions(r)} title="More">
            <Icon name="more" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------- One playlist ----------

function Mosaic({ playlist, releases }: { playlist: Playlist; releases: Record<string, Release> }) {
  const arts = [...new Set(playlist.entries.map((e) => releases[e.releaseUrl]?.artUrl).filter(Boolean))].slice(0, 4) as string[];
  if (arts.length < 4) return <Art src={arts[0]} title={playlist.name} className="mosaic single" />;
  return (
    <div className="mosaic">
      {arts.map((src) => (
        <img key={src} src={src} alt="" />
      ))}
    </div>
  );
}

/**
 * Tracks in a playlist and their running time. Whole releases count all their
 * tracks, once CampAmp knows them (from Sync, or from opening or playing them).
 */
export function playlistSize(entries: PlaylistEntry[], releases: Record<string, Release>) {
  let tracks = 0;
  let seconds = 0;
  /** Whole releases whose track lists CampAmp hasn't read yet. */
  let unread = 0;
  /** Tracks without a known length. */
  let untimed = 0;
  for (const entry of entries) {
    const release = releases[entry.releaseUrl];
    if (entry.track) {
      tracks++;
      if (entry.track.duration) seconds += entry.track.duration;
      else {
        const known = release?.tracks?.find((t) => t.title === entry.track!.title)?.duration;
        if (known) seconds += known;
        else untimed++;
      }
    } else if (release?.tracks?.length) {
      tracks += release.tracks.length;
      for (const t of release.tracks) {
        if (t.duration) seconds += t.duration;
        else untimed++;
      }
    } else if (release?.kind === 'track') {
      tracks++;
      untimed++;
    } else unread++;
  }
  return { tracks, seconds, unread, untimed };
}

function sizeText(size: ReturnType<typeof playlistSize>): string {
  const parts = [`${size.tracks} track${size.tracks === 1 ? '' : 's'}`];
  if (size.unread) parts[0] += ` + ${size.unread} release${size.unread === 1 ? '' : 's'} not read yet`;
  if (size.seconds) parts.push(`${size.unread || size.untimed ? 'at least ' : ''}${formatTime(size.seconds)}`);
  return parts.join(' · ');
}

function entryDuration(entry: PlaylistEntry, releases: Record<string, Release>): number | undefined {
  if (entry.track) return entry.track.duration;
  const tracks = releases[entry.releaseUrl]?.tracks;
  return tracks?.reduce((sum, t) => sum + (t.duration ?? 0), 0) || undefined;
}

/** Putting a CampAmp playlist on Bandcamp: a checklist to follow in Bandcamp's app, ticked off as CampAmp reads the result. */
function BandcampPanel({ playlist, onClose }: { playlist: Playlist; onClose(): void }) {
  const { library, toast, openInDig } = useApp();
  const link = playlist.bandcamp;
  const rows = useMemo(() => checklistRows(playlist, library.releases), [playlist, library.releases]);
  const done = useMemo(() => (link ? checkedRows(rows, link.tracks) : new Set<string>()), [rows, link]);
  const unknownReleases = rows.filter((r) => r.wholeRelease).length;
  const openOnBandcamp = () => link && openInDig(link.url);

  if (link?.origin === 'imported') {
    return (
      <section className="bc-panel">
        <header>
          <div>
            <h3>Made from "{link.title}" on Bandcamp</h3>
            <p className="subtle">
              {link.totalCount ?? link.tracks.length} tracks, read {timeAgo(link.readAt)}. It follows the Bandcamp playlist: Sync, or opening it
              in Dig, brings changes made in the Bandcamp app over here.
              {!link.complete && ` Bandcamp's page held only the first ${link.tracks.length}.`}
            </p>
          </div>
          <button className="icon-button small" title="Close" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div className="bc-actions">
          <button className="button primary" onClick={openOnBandcamp}>
            <Icon name="external" size={16} /> Open on Bandcamp
          </button>
          <button
            className="button"
            onClick={() => {
              void window.campamp.bandcamp.copyText(link.url);
              toast('Copied the Bandcamp link');
            }}
          >
            Copy link to share
          </button>
          <button className="link" onClick={() => void window.campamp.bandcamp.unlink(playlist.id)}>
            Stop following it
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="bc-panel">
      <header>
        <div>
          <h3>{link ? `On Bandcamp as "${link.title}": ${done.size} of ${rows.length} tracks there` : 'Put this playlist on Bandcamp'}</h3>
          <p className="subtle">
            Bandcamp only lets you build playlists in its phone app, so CampAmp gives you the list to follow and ticks off each track
            once it sees it on Bandcamp. Bandcamp playlists hold single tracks, so whole releases are spelled out track by track.
          </p>
        </div>
        <button className="icon-button small" title="Close" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      <ol className="bc-steps">
        <li className={link ? 'done' : ''}>
          In the Bandcamp app, open <em>Playlists</em>, tap <em>New playlist</em> and call it <strong>{playlist.name}</strong>.
        </li>
        <li className={link && done.size >= rows.length ? 'done' : ''}>
          Add the tracks below: find each in your collection, tap <em>⋯</em>, then <em>Add to playlist</em>.{' '}
          <button
            className="link"
            onClick={() => {
              void window.campamp.bandcamp.copyText(checklistText(playlist.name, rows, done));
              toast('Copied the list: paste it into a note or message to yourself');
            }}
          >
            Copy the list
          </button>{' '}
          to have it on your phone.
        </li>
        <li className={link && done.size >= rows.length ? 'done' : ''}>
          {link ? (
            <>
              Reload it in Dig to tick off what you've added since ({`read ${timeAgo(link.readAt)}`}).{' '}
              <button className="link" onClick={openOnBandcamp}>
                Open it in Dig
              </button>
            </>
          ) : (
            <>
              Open it in Dig, and pick <strong>{playlist.name}</strong> in the bar above the page.{' '}
              <button className="link" onClick={() => void window.campamp.bandcamp.openPlaylists()}>
                Open my Bandcamp playlists
              </button>
            </>
          )}
        </li>
        <li>
          To share it, switch it to public at the top of its Bandcamp page, then send the link. Friends need a free Bandcamp account to
          listen.
          {link && (
            <>
              {' '}
              <button
                className="link"
                onClick={() => {
                  void window.campamp.bandcamp.copyText(link.url);
                  toast('Copied the Bandcamp link');
                }}
              >
                Copy its link
              </button>
            </>
          )}
        </li>
      </ol>
      {unknownReleases > 0 && (
        <p className="subtle small">
          CampAmp hasn't read the track list of {unknownReleases} release{unknownReleases === 1 ? '' : 's'} yet: play them once (or open them in
          Dig) and their tracks are listed here.
        </p>
      )}
      <div className="bc-list">
        {rows.map((r, i) => (
          <div key={r.key} className={`bc-row ${done.has(r.key) ? 'done' : ''}`}>
            <span className="bc-tick">{done.has(r.key) ? '✓' : i + 1}</span>
            <span className="cell-title">
              <span className="bc-title">{r.wholeRelease ? `Every track of ${r.releaseTitle}` : r.title}</span>
              <span>
                {r.artist}
                {!r.wholeRelease && r.releaseTitle !== r.title ? ` · from ${r.releaseTitle}` : ''}
              </span>
            </span>
          </div>
        ))}
      </div>
      {link && (
        <p className="subtle small">
          <button className="link" onClick={() => void window.campamp.bandcamp.unlink(playlist.id)}>
            Untie from "{link.title}"
          </button>
        </p>
      )}
    </section>
  );
}

export function PlaylistView({ id }: { id: string }) {
  const { library, matchContext, openInDig, toast, isOwned } = useApp();
  const playing = usePlayer();
  const playlist = library.playlists.find((p) => p.id === id);
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [dragId, setDragId] = useState<string>();
  const [dropIndex, setDropIndex] = useState<number>();
  const [showBandcamp, setShowBandcamp] = useState(false);

  const rows = useMemo(() => {
    if (!playlist) return [];
    return playlist.entries.map((entry) => {
      const release = library.releases[entry.releaseUrl];
      return {
        entry,
        release,
        // Filter on track title too, for single-track entries.
        filterable: {
          ...(release ?? { url: entry.releaseUrl, title: entry.releaseUrl, tags: [] }),
          url: entry.releaseUrl,
          title: [entry.track?.title, release?.title].filter(Boolean).join(' / ')
        }
      };
    });
  }, [playlist, library.releases]);
  const shown = useMemo(() => {
    const keep = new Set(filterItems(rows.map((r) => r.filterable), query, matchContext));
    return rows.filter((r) => keep.has(r.filterable));
  }, [rows, query, matchContext]);

  if (!playlist) {
    return (
      <div className="page">
        <Empty icon="list" title="That playlist is gone" />
      </div>
    );
  }

  const size = playlistSize(playlist.entries, library.releases);
  const items = (entries: PlaylistEntry[]) => entries.flatMap((e) => entryItems(e, library.releases));
  const playFrom = (entry: PlaylistEntry) => {
    const list = shown.map((r) => r.entry);
    const before = list.slice(0, list.indexOf(entry));
    const start = items(before).length;
    void player.playQueue(items(list), start);
  };
  const isDigPile = playlist.id === DIG_PILE_ID;
  const isWishlist = playlist.kind === 'wishlist';
  const currentUrl = playing.queue[playing.index]?.releaseUrl;
  const ownedCount = isWishlist ? playlist.entries.filter((e) => isOwned(e.releaseUrl)).length : 0;
  const toBuy = isWishlist ? playlistRows({ ...playlist, entries: playlist.entries.filter((e) => !isOwned(e.releaseUrl)) }, library.releases, false) : [];
  const { totals, unknown } = priceTotals(toBuy);
  const totalText = totals.map((t) => formatPrice({ price: t.amount, currency: t.currency || undefined })).join(' + ');

  return (
    <div className="page">
      <header className="playlist-header">
        <Mosaic playlist={playlist} releases={library.releases} />
        <div className="playlist-info">
          <p className="eyebrow">{isDigPile ? 'Your crate · wishlist' : isWishlist ? 'Wishlist' : 'Playlist'}</p>
          {renaming ? (
            <input
              className="rename"
              autoFocus
              defaultValue={playlist.name}
              onBlur={(e) => {
                void window.campamp.playlists.rename(playlist.id, e.target.value);
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setRenaming(false);
              }}
            />
          ) : (
            <h1 onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
              {playlist.name}
            </h1>
          )}
          <p className="subtle">
            <span
              title={
                size.unread
                  ? 'CampAmp counts the tracks of a release once it knows them: Sync your collection, or open or play the release.'
                  : undefined
              }
            >
              {sizeText(size)}
            </span>
            {playlist.bandcamp && ` · on Bandcamp as "${playlist.bandcamp.title}"`}
            {isWishlist && toBuy.length > 0 && (
              <>
                {' · '}
                <span className="price">
                  {totalText ? `about ${totalText} to buy ${toBuy.length - unknown === toBuy.length ? 'everything' : `${toBuy.length - unknown} priced items`}` : 'prices show once pages are opened'}
                </span>
                {unknown > 0 && totalText ? `, ${unknown} without a known price` : ''}
              </>
            )}
          </p>
          <div className="header-actions">
            <button className="button primary" disabled={!shown.length} onClick={() => void player.playQueue(items(shown.map((r) => r.entry)))}>
              <Icon name="play" size={16} /> Play
            </button>
            <button
              className="button"
              disabled={!shown.length}
              onClick={() => {
                if (!playing.shuffle) player.toggleShuffle();
                void player.playQueue(items(shown.map((r) => r.entry)), Math.floor(Math.random() * shown.length));
              }}
            >
              <Icon name="shuffle" size={16} /> Shuffle
            </button>
            <button
              className="button"
              onClick={async () => {
                const file = await window.campamp.playlists.export(playlist.id);
                if (file) toast(`Exported to ${file.split(/[\\/]/).pop()}`);
              }}
            >
              <Icon name="download" size={16} /> Export
            </button>
            {(!isWishlist || playlist.bandcamp) && (
              <button
                className={`button ${showBandcamp ? 'active' : ''}`}
                disabled={!playlist.entries.length}
                title="Make this playlist on Bandcamp too, to share it"
                onClick={() => setShowBandcamp(!showBandcamp)}
              >
                <Icon name="upload" size={16} /> {playlist.bandcamp ? 'On Bandcamp' : 'Put on Bandcamp'}
              </button>
            )}
            <button className="button" onClick={() => setRenaming(true)}>
              Rename
            </button>
            {ownedCount > 0 && (
              <button
                className="button saved"
                title="You bought these: take them off this wishlist"
                onClick={async () => {
                  const n = await window.campamp.playlists.removeOwned(playlist.id);
                  toast(`Removed ${n} you now own`);
                }}
              >
                Clear {ownedCount} owned
              </button>
            )}
            {!isDigPile && (
              <button
                className="button danger"
                onClick={() => void window.campamp.playlists.remove(playlist.id)}
              >
                <Icon name="trash" size={16} /> Delete
              </button>
            )}
          </div>
        </div>
      </header>
      {showBandcamp && <BandcampPanel playlist={playlist} onClose={() => setShowBandcamp(false)} />}
      <QueryBar query={query} onQuery={setQuery} items={rows.map((r) => r.filterable)} placeholder="Filter this playlist" />
      {!playlist.entries.length ? (
        <Empty icon={isWishlist ? 'cart' : 'list'} title={isDigPile ? 'Your Dig Pile is empty' : isWishlist ? 'This wishlist is empty' : 'This playlist is empty'}>
          {isWishlist
            ? 'Save releases from Dig with + Dig Pile, or right-click anything you don\'t own yet.'
            : 'Add music from your Collection: right-click a release, or filter it and press Make playlist.'}
        </Empty>
      ) : (
        <div className="table">
          <div className={`table-head entry-cols ${isWishlist ? 'wish' : ''}`}>
            <span>#</span>
            <span />
            <span>Title</span>
            <span>Release</span>
            <span>Tags</span>
            <span>Time</span>
            {isWishlist && <span>Buy</span>}
            <span />
          </div>
          {shown.map(({ entry, release }, i) => {
            const canDrag = !query;
            const active = currentUrl === entry.releaseUrl && (!entry.track || playing.queue[playing.index]?.title === entry.track.title);
            return (
              <div
                key={entry.id}
                className={`table-row entry-cols ${isWishlist ? 'wish' : ''} ${active ? 'active' : ''} ${dragId === entry.id ? 'dragging' : ''} ${dropIndex === i ? 'drop-before' : ''}`}
                draggable={canDrag}
                onDragStart={() => setDragId(entry.id)}
                onDragEnd={() => {
                  setDragId(undefined);
                  setDropIndex(undefined);
                }}
                onDragOver={(e) => {
                  if (!dragId) return;
                  e.preventDefault();
                  setDropIndex(i);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!dragId) return;
                  const from = playlist.entries.findIndex((x) => x.id === dragId);
                  void window.campamp.playlists.moveEntry(playlist.id, dragId, from < i ? i - 1 : i);
                  setDragId(undefined);
                  setDropIndex(undefined);
                }}
                onDoubleClick={() => playFrom(entry)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (release) void window.campamp.menu.releaseActions(release);
                }}
              >
                <span className="cell-mono cell-num">
                  {canDrag && <Icon name="drag" size={14} className="drag-handle" />}
                  <span>{i + 1}</span>
                </span>
                <button className="row-art" onClick={() => playFrom(entry)} title="Play from here">
                  <Art src={release?.artUrl} title={release?.title ?? entry.releaseUrl} size={40} />
                  <Icon name="play" size={18} />
                </button>
                <span className="cell-title">
                  <button onClick={() => openInDig(entry.track?.url ?? entry.releaseUrl)}>
                    {entry.track?.title ?? release?.title ?? entry.releaseUrl}
                  </button>
                  <span>
                    {release?.artist}
                    {!entry.track && <em className="pill">{release?.kind === 'track' ? 'track' : 'full release'}</em>}
                  </span>
                </span>
                <span className="cell-dim">{entry.track ? release?.title : [release?.label, year(release ?? {})].filter(Boolean).join(' · ')}</span>
                <span className="cell-tags">{release?.tags.slice(0, 3).join(', ')}</span>
                <span className="cell-mono">{formatTime(entryDuration(entry, library.releases))}</span>
                {isWishlist &&
                  (isOwned(entry.releaseUrl) ? (
                    <span className="pill owned">Owned</span>
                  ) : (
                    <button
                      className="buy-chip"
                      title="Open on Bandcamp at the buy button"
                      onClick={() => void window.campamp.browser.buy(entry.track?.url ?? entry.releaseUrl)}
                    >
                      {(!entry.track?.url && release && formatPrice(release)) || 'Buy'}
                    </button>
                  ))}
                <button
                  className="icon-button small"
                  title="Remove from playlist"
                  onClick={() => void window.campamp.playlists.removeEntries(playlist.id, [entry.id])}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- History of opened releases ----------

function titleFromUrl(url: string): { title: string; artist: string } {
  try {
    const u = new URL(url);
    const slug = u.pathname.split('/').pop() ?? '';
    return {
      title: slug.replace(/-/g, ' '),
      artist: u.hostname.endsWith('.bandcamp.com') ? u.hostname.replace('.bandcamp.com', '') : u.hostname
    };
  } catch {
    return { title: url, artist: '' };
  }
}

export function HistoryView({ known }: { known: Map<string, { title: string; artist?: string; artUrl?: string }> }) {
  const { library, openInDig, savedUrls } = useApp();
  const [query, setQuery] = useState('');
  const entries = useMemo(
    () =>
      Object.entries(library.seen)
        .sort((a, b) => b[1] - a[1])
        .map(([url, at]) => {
          const info = library.releases[url] ?? known.get(url) ?? titleFromUrl(url);
          return { url, at, title: info.title, artist: info.artist ?? '', artUrl: info.artUrl };
        }),
    [library, known]
  );
  const shown = useMemo(() => filterItems(entries, query), [entries, query]);
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">History</p>
          <h1>Releases you've opened</h1>
          <p className="subtle">These show as "Seen" on Bandcamp pages, so you don't dig the same record twice.</p>
        </div>
        <div className="header-actions">
          <button className="button danger" disabled={!entries.length} onClick={() => void window.campamp.library.clearSeen()}>
            <Icon name="trash" size={16} /> Clear history
          </button>
        </div>
      </header>
      <QueryBar query={query} onQuery={setQuery} placeholder="Filter history" />
      {!entries.length ? (
        <Empty icon="history" title="No history yet">
          Every release page you open in Dig is remembered here.
        </Empty>
      ) : (
        <div className="table">
          {shown.slice(0, 1000).map((e) => (
            <div key={e.url} className="table-row history-cols">
              <Art src={e.artUrl} title={e.title} size={40} />
              <span className="cell-title">
                <button onClick={() => openInDig(e.url)}>{e.title}</button>
                <span>
                  {e.artist}
                  {savedUrls.has(e.url) && <em className="pill saved">saved</em>}
                </span>
              </span>
              <span className="cell-dim">{new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              <button className="icon-button small" title="Forget" onClick={() => void window.campamp.library.forgetSeen(e.url)}>
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Play queue ----------

export function QueueView() {
  const state = usePlayer();
  const { openInDig } = useApp();
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Queue</p>
          <h1>Up next</h1>
          <p className="subtle">{state.queue.length} tracks</p>
        </div>
      </header>
      {!state.queue.length ? (
        <Empty icon="queue" title="Nothing queued">
          Press play on a release or playlist.
        </Empty>
      ) : (
        <div className="table">
          {state.queue.map((item, i) => (
            <div
              key={item.key}
              className={`table-row queue-cols ${i === state.index ? 'active' : ''} ${i < state.index ? 'played' : ''}`}
              onDoubleClick={() => player.jump(item.key)}
            >
              <span className="cell-mono">{i === state.index ? <Icon name={state.playing ? 'volume' : 'pause'} size={14} /> : i + 1}</span>
              <Art src={item.artUrl} title={item.releaseTitle} size={40} />
              <span className="cell-title">
                <button onClick={() => player.jump(item.key)}>{item.title}</button>
                <span>{item.artist}</span>
              </span>
              <span className="cell-dim">
                <button className="link" onClick={() => openInDig(item.releaseUrl)}>
                  {item.releaseTitle}
                </button>
              </span>
              <span className="cell-mono">{formatTime(item.duration)}</span>
              <button className="icon-button small" disabled={i === state.index} onClick={() => player.removeFromQueue(item.key)} title="Remove">
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
