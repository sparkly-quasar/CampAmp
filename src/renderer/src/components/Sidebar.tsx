import { useState } from 'react';
import { DIG_PILE_ID } from '../../../shared/types';
import { Icon } from './Icon';
import { useApp, type View } from './common';

export function Sidebar({ toasts }: { toasts: string[] }) {
  const { library, view, go } = useApp();
  const [creating, setCreating] = useState(false);
  const isActive = (v: View) => view.name === v.name && (v.name !== 'playlist' || (view.name === 'playlist' && view.id === v.id));
  const savedCount = new Set(library.playlists.flatMap((p) => p.entries.map((e) => e.releaseUrl))).size;
  const nav: Array<{ view: View; icon: string; label: string; count?: number }> = [
    { view: { name: 'dig' }, icon: 'dig', label: 'Dig' },
    { view: { name: 'library' }, icon: 'library', label: 'Library', count: savedCount },
    { view: { name: 'history' }, icon: 'history', label: 'History', count: Object.keys(library.seen).length }
  ];
  const digPile = library.playlists.find((p) => p.id === DIG_PILE_ID);
  const others = library.playlists.filter((p) => p.id !== DIG_PILE_ID);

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
          <button key={item.label} className={`nav-item ${isActive(item.view) ? 'active' : ''}`} onClick={() => go(item.view)}>
            <Icon name={item.icon} size={18} />
            <span>{item.label}</span>
            {!!item.count && <em>{item.count}</em>}
          </button>
        ))}
      </div>

      <div className="nav-section">
        <span>Crates &amp; playlists</span>
        <button className="icon-button small" onClick={() => setCreating(true)} title="New playlist">
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="nav-group playlists">
        {digPile && (
          <button
            className={`nav-item dig-pile ${isActive({ name: 'playlist', id: digPile.id }) ? 'active' : ''}`}
            onClick={() => go({ name: 'playlist', id: digPile.id })}
          >
            <Icon name="crate" size={18} />
            <span>{digPile.name}</span>
            {!!digPile.entries.length && <em>{digPile.entries.length}</em>}
          </button>
        )}
        {others.map((p) => (
          <button
            key={p.id}
            className={`nav-item ${isActive({ name: 'playlist', id: p.id }) ? 'active' : ''}`}
            onClick={() => go({ name: 'playlist', id: p.id })}
          >
            <Icon name="list" size={18} />
            <span>{p.name}</span>
            {!!p.entries.length && <em>{p.entries.length}</em>}
          </button>
        ))}
        {creating && (
          <input
            className="new-playlist"
            autoFocus
            placeholder="Playlist name"
            onBlur={() => setCreating(false)}
            onKeyDown={async (e) => {
              if (e.key === 'Escape') setCreating(false);
              if (e.key === 'Enter') {
                const name = (e.target as HTMLInputElement).value.trim();
                setCreating(false);
                if (name) go({ name: 'playlist', id: await window.campamp.playlists.create(name) });
              }
            }}
          />
        )}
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
