import { useMemo, useState } from 'react';
import type { Playlist, PlaylistEntry, Release } from '../../../shared/types';
import { DIG_PILE_ID } from '../../../shared/types';
import { filterItems, sortItems, type SortKey } from '../../../shared/query';
import { Icon } from '../components/Icon';
import { Art, Empty, QueryBar, ReleaseTile, formatTime, useApp, year } from '../components/common';
import { entryItems, player, usePlayer } from '../player';

// ---------- Library: every saved release ----------

export function LibraryView() {
  const { library, matchContext } = useApp();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('added');
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');

  const addedAt = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of library.playlists) for (const e of p.entries) map.set(e.releaseUrl, Math.max(map.get(e.releaseUrl) ?? 0, e.addedAt));
    return map;
  }, [library]);
  const releases = useMemo(() => Object.values(library.releases).filter((r) => addedAt.has(r.url)), [library, addedAt]);
  const shown = useMemo(
    () => sortItems(filterItems(releases, query, matchContext), sort, (r) => addedAt.get(r.url) ?? 0),
    [releases, query, sort, matchContext, addedAt]
  );

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Library</p>
          <h1>Everything you've saved</h1>
          <p className="subtle">
            {shown.length === releases.length ? `${releases.length} releases` : `${shown.length} of ${releases.length} releases`}
          </p>
        </div>
        <div className="header-actions">
          <button className="button" onClick={() => void window.campamp.library.import()}>
            <Icon name="upload" size={16} /> Import
          </button>
          <button className="button" onClick={() => void window.campamp.library.exportAll()}>
            <Icon name="download" size={16} /> Back up
          </button>
        </div>
      </header>
      <QueryBar
        query={query}
        onQuery={setQuery}
        sort={sort}
        onSort={setSort}
        sorts={['added', 'newest', 'oldest', 'artist', 'title', 'price']}
        items={releases}
      >
        <div className="segmented">
          <button className={layout === 'grid' ? 'active' : ''} onClick={() => setLayout('grid')} title="Grid">
            <Icon name="grid" size={16} />
          </button>
          <button className={layout === 'list' ? 'active' : ''} onClick={() => setLayout('list')} title="List">
            <Icon name="list" size={16} />
          </button>
        </div>
      </QueryBar>
      {!releases.length ? (
        <Empty icon="crate" title="Nothing saved yet">
          Open Dig, search Bandcamp, and press + Dig Pile on anything that catches your ear.
        </Empty>
      ) : layout === 'grid' ? (
        <div className="grid">
          {shown.map((r) => (
            <ReleaseTile key={r.url} release={r} />
          ))}
        </div>
      ) : (
        <ReleaseTable releases={shown} />
      )}
    </div>
  );
}

function ReleaseTable({ releases }: { releases: Release[] }) {
  const { openInDig } = useApp();
  return (
    <div className="table">
      <div className="table-head release-cols">
        <span />
        <span>Title</span>
        <span>Label</span>
        <span>Year</span>
        <span>Tags</span>
        <span />
      </div>
      {releases.map((r) => (
        <div
          key={r.url}
          className="table-row release-cols"
          onDoubleClick={() => void player.playQueue(entryItems({ id: '', releaseUrl: r.url, addedAt: 0 }, { [r.url]: r }))}
          onContextMenu={(e) => {
            e.preventDefault();
            void window.campamp.menu.releaseActions(r);
          }}
        >
          <Art src={r.artUrl} title={r.title} size={40} />
          <span className="cell-title">
            <button onClick={() => openInDig(r.url)}>{r.title}</button>
            <span>{r.artist}</span>
          </span>
          <span className="cell-dim">{r.label ?? ''}</span>
          <span className="cell-mono">{year(r) ?? ''}</span>
          <span className="cell-tags">{r.tags.slice(0, 4).join(', ')}</span>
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

function entryDuration(entry: PlaylistEntry, releases: Record<string, Release>): number | undefined {
  if (entry.track) return entry.track.duration;
  const tracks = releases[entry.releaseUrl]?.tracks;
  return tracks?.reduce((sum, t) => sum + (t.duration ?? 0), 0) || undefined;
}

export function PlaylistView({ id }: { id: string }) {
  const { library, matchContext, openInDig, toast } = useApp();
  const playing = usePlayer();
  const playlist = library.playlists.find((p) => p.id === id);
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [dragId, setDragId] = useState<string>();
  const [dropIndex, setDropIndex] = useState<number>();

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

  const total = playlist.entries.reduce((sum, e) => sum + (entryDuration(e, library.releases) ?? 0), 0);
  const items = (entries: PlaylistEntry[]) => entries.flatMap((e) => entryItems(e, library.releases));
  const playFrom = (entry: PlaylistEntry) => {
    const list = shown.map((r) => r.entry);
    const before = list.slice(0, list.indexOf(entry));
    const start = items(before).length;
    void player.playQueue(items(list), start);
  };
  const isDigPile = playlist.id === DIG_PILE_ID;
  const currentUrl = playing.queue[playing.index]?.releaseUrl;

  return (
    <div className="page">
      <header className="playlist-header">
        <Mosaic playlist={playlist} releases={library.releases} />
        <div className="playlist-info">
          <p className="eyebrow">{isDigPile ? 'Your crate' : 'Playlist'}</p>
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
            {playlist.entries.length} items{total ? ` · ${formatTime(total)}` : ''}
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
            <button className="button" onClick={() => setRenaming(true)}>
              Rename
            </button>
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
      <QueryBar query={query} onQuery={setQuery} items={rows.map((r) => r.filterable)} placeholder="Filter this playlist" />
      {!playlist.entries.length ? (
        <Empty icon="crate" title={isDigPile ? 'Your Dig Pile is empty' : 'This playlist is empty'}>
          Save releases from Dig, or right-click anything in your library to add it here.
        </Empty>
      ) : (
        <div className="table">
          <div className="table-head entry-cols">
            <span>#</span>
            <span />
            <span>Title</span>
            <span>Release</span>
            <span>Tags</span>
            <span>Time</span>
            <span />
          </div>
          {shown.map(({ entry, release }, i) => {
            const canDrag = !query;
            const active = currentUrl === entry.releaseUrl && (!entry.track || playing.queue[playing.index]?.title === entry.track.title);
            return (
              <div
                key={entry.id}
                className={`table-row entry-cols ${active ? 'active' : ''} ${dragId === entry.id ? 'dragging' : ''} ${dropIndex === i ? 'drop-before' : ''}`}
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
