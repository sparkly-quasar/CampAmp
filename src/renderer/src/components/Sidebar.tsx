import { useState } from 'react';
import type { Playlist, PlaylistKind } from '../../../shared/types';
import { DIG_PILE_ID } from '../../../shared/types';
import { Icon } from './Icon';
import { useApp, type View } from './common';
import { playlistSize } from '../views/LibraryViews';

/** Tracks, once every release's track list is known; until then, entries. */
function countOf(p: Playlist, releases: Parameters<typeof playlistSize>[1]): number {
  const size = playlistSize(p.entries, releases);
  return size.unread ? p.entries.length : size.tracks;
}

function countTitle(p: Playlist, releases: Parameters<typeof playlistSize>[1]): string {
  const size = playlistSize(p.entries, releases);
  return size.unread ? `${p.entries.length} entries (tracks and whole releases)` : `${size.tracks} tracks`;
}

function ListGroup({
  kind,
  title,
  lists,
  hint
}: {
  kind: PlaylistKind;
  title: string;
  lists: Playlist[];
  hint: string;
}) {
  const { view, go, isOwned, library } = useApp();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="nav-section">
        <span>{title}</span>
        <button className="icon-button small" onClick={() => setCreating(true)} title={`New ${kind}`}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="nav-group">
        {lists.map((p) => {
          const active = view.name === 'playlist' && view.id === p.id;
          const owned = kind === 'wishlist' ? p.entries.filter((e) => isOwned(e.releaseUrl)).length : 0;
          return (
            <button key={p.id} className={`nav-item ${p.id === DIG_PILE_ID ? 'dig-pile' : ''} ${active ? 'active' : ''}`} onClick={() => go({ name: 'playlist', id: p.id })}>
              <Icon name={p.id === DIG_PILE_ID ? 'crate' : kind === 'wishlist' ? 'cart' : 'list'} size={18} />
              <span>{p.name}</span>
              {owned > 0 && <i className="owned-dot" title={`${owned} now owned`} />}
              {!!p.entries.length && <em title={countTitle(p, library.releases)}>{countOf(p, library.releases)}</em>}
            </button>
          );
        })}
        {!lists.length && !creating && <p className="nav-hint">{hint}</p>}
        {creating && (
          <input
            className="new-playlist"
            autoFocus
            placeholder={kind === 'wishlist' ? 'Wishlist name' : 'Playlist name'}
            onBlur={() => setCreating(false)}
            onKeyDown={async (e) => {
              if (e.key === 'Escape') setCreating(false);
              if (e.key === 'Enter') {
                const name = (e.target as HTMLInputElement).value.trim();
                setCreating(false);
                if (name) go({ name: 'playlist', id: await window.campamp.playlists.create(name, kind) });
              }
            }}
          />
        )}
      </div>
    </>
  );
}

export function Sidebar({ toasts }: { toasts: string[] }) {
  const { library, view, go, sync, local, downloads } = useApp();
  const nav: Array<{ view: View; icon: string; label: string; count?: number; busy?: boolean }> = [
    { view: { name: 'dig' }, icon: 'dig', label: 'Dig' },
    {
      view: { name: 'collection' },
      icon: 'library',
      label: 'Collection',
      count: Object.keys(library.collection).length,
      busy: sync.running && sync.tab === 'collection'
    },
    {
      view: { name: 'wishlist' },
      icon: 'cart',
      label: 'Wishlist',
      count: Object.keys(library.wishlist).length,
      busy: sync.running && sync.tab === 'wishlist'
    },
    { view: { name: 'history' }, icon: 'history', label: 'History', count: Object.keys(library.seen).length },
    {
      view: { name: 'local' },
      icon: 'download',
      label: 'Local files',
      count: Object.keys(local.downloaded).length,
      busy: !!local.scanning || downloads.running
    }
  ];
  const playlists = library.playlists.filter((p) => p.kind === 'playlist');
  const wishlists = [
    ...library.playlists.filter((p) => p.id === DIG_PILE_ID),
    ...library.playlists.filter((p) => p.kind === 'wishlist' && p.id !== DIG_PILE_ID)
  ];

  return (
    <nav className={`sidebar ${window.campamp.platform === 'darwin' ? 'mac' : ''}`}>
      <div className="brand">
        <span className="brand-mark">
          <Icon name="dig" size={20} />
        </span>
        <span className="brand-name">
          Camp<b>Amp</b>
        </span>
      </div>

      <div className="nav-group">
        {nav.map((item) => (
          <button key={item.label} className={`nav-item ${view.name === item.view.name ? 'active' : ''}`} onClick={() => go(item.view)}>
            <Icon name={item.icon} size={18} />
            <span>{item.label}</span>
            {item.busy ? <i className="spinner" /> : !!item.count && <em>{item.count}</em>}
          </button>
        ))}
      </div>

      <div className="nav-lists">
        <ListGroup kind="playlist" title="Playlists" lists={playlists} hint="Playlists hold music from your collection." />
        <ListGroup kind="wishlist" title="Wishlists" lists={wishlists} hint="" />
      </div>

      <div className="toasts" aria-live="polite">
        {toasts.map((t, i) => (
          <div key={`${i}-${t}`} className="toast">
            {t}
          </div>
        ))}
      </div>
    </nav>
  );
}
