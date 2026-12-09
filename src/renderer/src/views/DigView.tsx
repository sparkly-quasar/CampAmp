import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BrowserState, Card, PageReport } from '../../../shared/types';
import { checkedRows, checklistRows } from '../../../shared/bcplaylist';
import { filterItems, sortItems, type SortKey } from '../../../shared/query';
import { Icon } from '../components/Icon';
import { Art, QueryBar, formatPrice, formatTime, reportSave, useApp, year } from '../components/common';
import { player, releaseItems } from '../player';

/** The area the Bandcamp panel is drawn over; reports its position to the main process. */
export function BrowserSlot() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        window.campamp.browser.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.campamp.browser.setBounds(null);
    };
  }, []);
  return (
    <div className="browser-slot" ref={ref}>
      <div className="browser-placeholder">Loading Bandcamp…</div>
    </div>
  );
}

function hostLabel(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function Toolbar({ state, omniboxRef }: { state?: BrowserState; omniboxRef: React.RefObject<HTMLInputElement | null> }) {
  const { library } = useApp();
  const [input, setInput] = useState('');
  const [editing, setEditing] = useState(false);
  const shown = editing ? input : state ? hostLabel(state.url) : '';
  const secure = state?.url.startsWith('https://');
  return (
    <div className="dig-toolbar">
      <button className="icon-button" disabled={!state?.canGoBack} onClick={() => void window.campamp.browser.back()} title="Back">
        <Icon name="back" />
      </button>
      <button className="icon-button" disabled={!state?.canGoForward} onClick={() => void window.campamp.browser.forward()} title="Forward">
        <Icon name="forward" />
      </button>
      <button
        className="icon-button"
        onClick={() => void (state?.loading ? window.campamp.browser.stop() : window.campamp.browser.reload())}
        title={state?.loading ? 'Stop' : 'Reload'}
      >
        <Icon name={state?.loading ? 'close' : 'reload'} />
      </button>
      <form
        className={`omnibox ${state?.loading ? 'loading' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          void window.campamp.browser.navigate(input);
          setEditing(false);
          omniboxRef.current?.blur();
        }}
      >
        <span className={`lock ${secure ? 'secure' : ''}`} title={secure ? 'Secure connection' : 'Not secure'}>
          {secure ? '●' : '○'}
        </span>
        <input
          ref={omniboxRef}
          value={shown}
          placeholder="Search Bandcamp, or paste a link"
          spellCheck={false}
          onFocus={() => {
            // Start empty: typing searches, pasting a link opens it.
            setInput('');
            setEditing(true);
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
          }}
        />
      </form>
      <label className="toggle" title="Fade releases you have already opened, on Bandcamp's listing pages">
        <input
          type="checkbox"
          checked={library.settings.dimSeen}
          onChange={(e) => void window.campamp.library.setSettings({ dimSeen: e.target.checked })}
        />
        <span>Fade seen</span>
      </label>
    </div>
  );
}

/** On a fan page: offer to link it, or show the sync's progress. */
function FanBar({ report }: { report: PageReport }) {
  const { library, sync } = useApp();
  const fan = report.fan!;
  const account = library.account;
  const tabLabel = fan.tab === 'collection' ? 'collection' : 'wishlist';
  if (sync.running) {
    const pct = sync.expected ? Math.min(100, Math.round((sync.loaded / sync.expected) * 100)) : undefined;
    return (
      <div className="now-viewing fan">
        <i className="spinner" />
        <div className="nv-text">
          <strong>
            {sync.tab
              ? `Syncing your ${sync.tab}: ${sync.loaded}${sync.expected ? ` of ${sync.expected}` : ''} loaded`
              : sync.playlist
                ? `Loading every track of "${sync.playlist}": ${sync.loaded}${sync.expected ? ` of ${sync.expected}` : ''}`
                : 'Reading your playlists on Bandcamp…'}
          </strong>
          <div className="progress">
            <div style={{ width: pct !== undefined ? `${pct}%` : '35%' }} className={pct === undefined ? 'indeterminate' : ''} />
          </div>
        </div>
        <button className="button" onClick={() => void window.campamp.account.stopSync()}>
          Stop
        </button>
      </div>
    );
  }
  if (!account) {
    return (
      <div className="now-viewing fan">
        <Icon name="library" size={20} />
        <div className="nv-text">
          <strong>This is the Bandcamp fan page of {fan.username}.</strong>
          <span className="subtle">Link it if it's yours, and CampAmp will keep your collection and wishlist in step.</span>
        </div>
        <button className="button primary" onClick={() => void window.campamp.account.link(fan.username)}>
          It's mine, link it
        </button>
      </div>
    );
  }
  if (account.username !== fan.username) {
    return (
      <div className="now-viewing listing">
        <Icon name="library" size={18} />
        <span>
          {fan.username}'s {tabLabel}: {fan.items.length} releases loaded. Chips let you save them to a wishlist.
        </span>
      </div>
    );
  }
  return (
    <div className="now-viewing fan">
      <Icon name="library" size={20} />
      <div className="nv-text">
        <strong>Your {tabLabel}</strong>
        <span className="subtle">
          {fan.items.length} loaded on this page{fan.expected ? ` of ${fan.expected}` : ''}. Sync loads everything.
        </span>
      </div>
      <button className="button primary" onClick={() => void window.campamp.account.sync()}>
        <Icon name="reload" size={16} /> Sync everything
      </button>
    </div>
  );
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** On a playlist page on Bandcamp: import it, or tick off the CampAmp playlist you rebuilt there. */
function BandcampPlaylistBar({ report }: { report: PageReport }) {
  const { library, go, sync } = useApp();
  const bc = report.bandcampPlaylist!;
  const linked = library.playlists.find((p) => p.bandcamp?.url === bc.url);
  const candidates = library.playlists.filter((p) => p.kind === 'playlist' && !p.bandcamp);
  const [choice, setChoice] = useState(() => candidates.find((p) => sameName(p.name, bc.title))?.id ?? '');
  if (sync.running && sync.playlist) {
    const pct = sync.expected ? Math.min(100, Math.round((sync.loaded / sync.expected) * 100)) : undefined;
    return (
      <div className="now-viewing fan">
        <i className="spinner" />
        <div className="nv-text">
          <strong>
            Loading every track of "{sync.playlist}": {sync.loaded}
            {sync.expected ? ` of ${sync.expected}` : ''}
          </strong>
          <div className="progress">
            <div style={{ width: pct !== undefined ? `${pct}%` : '35%' }} className={pct === undefined ? 'indeterminate' : ''} />
          </div>
        </div>
        <button className="button" onClick={() => void window.campamp.account.stopSync()}>
          Stop
        </button>
      </div>
    );
  }
  const count = `${bc.totalCount ?? bc.tracks.length} track${(bc.totalCount ?? bc.tracks.length) === 1 ? '' : 's'}`;
  const visibility = bc.isPrivate === undefined ? '' : bc.isPrivate ? ' · private' : ' · public';

  if (linked?.bandcamp?.origin === 'copy') {
    const rows = checklistRows(linked, library.releases);
    const done = checkedRows(rows, linked.bandcamp.tracks).size;
    return (
      <div className="now-viewing fan">
        <Icon name="list" size={20} />
        <div className="nv-text">
          <strong>
            {done} of {rows.length} tracks from "{linked.name}" are on this Bandcamp playlist
          </strong>
          <span className="subtle">
            {done >= rows.length
              ? `All there.${bc.isPrivate ? ' It is private: switch it to public at the top of this page to share its link.' : ' Share this page\'s link.'}`
              : 'Add the rest in the Bandcamp app, then reload this page to tick them off.'}
          </span>
        </div>
        <button className="button primary" onClick={() => go({ name: 'playlist', id: linked.id })}>
          Open checklist
        </button>
      </div>
    );
  }
  return (
    <div className="now-viewing fan">
      <Icon name="list" size={20} />
      <div className="nv-text">
        <strong>
          Bandcamp playlist: {bc.title}
        </strong>
        <span className="subtle">
          {count}
          {visibility}
          {linked ? ` · in CampAmp as "${linked.name}"` : ''}
          {!bc.complete && ` · ${bc.tracks.length} loaded so far: ${linked ? 'Update' : 'Import'} loads the rest by scrolling to the end`}
        </span>
      </div>
      {!linked && candidates.length > 0 && (
        <div className="nv-link" title="You rebuilt a CampAmp playlist here: tie them together to tick it off">
          <select value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">Check off a CampAmp playlist…</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button className="button" disabled={!choice} onClick={() => void window.campamp.bandcamp.linkCurrent(choice)}>
            Check off
          </button>
        </div>
      )}
      {linked ? (
        <>
          <button className="button" onClick={() => void window.campamp.bandcamp.importCurrent()}>
            <Icon name="reload" size={16} /> Update
          </button>
          <button className="button primary" onClick={() => go({ name: 'playlist', id: linked.id })}>
            Open in CampAmp
          </button>
        </>
      ) : (
        <button
          className="button primary"
          onClick={async () => {
            const id = await window.campamp.bandcamp.importCurrent();
            if (id) go({ name: 'playlist', id });
          }}
        >
          <Icon name="download" size={16} /> Import to CampAmp
        </button>
      )}
    </div>
  );
}

function NowViewing({ report }: { report?: PageReport }) {
  const { savedUrls, toast, isOwned, library } = useApp();
  const release = report?.release;
  if (report?.fan) return <FanBar report={report} />;
  if (report?.bandcampPlaylist) return <BandcampPlaylistBar key={report.bandcampPlaylist.url} report={report} />;
  if (!release && report?.playlistLinks?.length) {
    const n = report.playlistLinks.length;
    return (
      <div className="now-viewing listing">
        <Icon name="list" size={18} />
        <span>
          {n} Bandcamp playlist{n === 1 ? '' : 's'} here. Press ↓ CampAmp on one to bring it in, or bring in all of yours at once.
        </span>
        <button
          className="button"
          onClick={async () => {
            const result = await window.campamp.bandcamp.syncPlaylists();
            if (result) toast(`Bandcamp playlists: ${result}`);
          }}
        >
          Import all mine
        </button>
      </div>
    );
  }
  if (!release) {
    const count = report?.cards.length ?? 0;
    return (
      <div className="now-viewing listing">
        <Icon name="crate" size={18} />
        <span>
          {count
            ? `${count} release${count === 1 ? '' : 's'} on this page. Use the chips on the page, or the session list, to save them.`
            : 'Search or browse Bandcamp. Releases you open show up here.'}
        </span>
      </div>
    );
  }
  const owned = isOwned(release.url) || (!!release.albumUrl && !!library.collection[release.albumUrl]);
  const onWishlist = !!library.wishlist[release.url];
  const saved = savedUrls.has(release.url);
  const duration = release.tracks?.reduce((sum, t) => sum + (t.duration ?? 0), 0);
  const price = formatPrice(release);
  const meta = [
    release.kind === 'track' ? 'Track' : `${release.tracks?.length ?? '?'} tracks`,
    duration ? formatTime(duration) : undefined,
    year(release),
    release.label,
    release.location
  ].filter(Boolean);
  const addToList = async (kind: 'playlist' | 'wishlist') => {
    const id = await window.campamp.playlists.choose(kind);
    if (!id) return;
    const result = await window.campamp.library.saveRelease(release, id);
    reportSave(toast, result, release.title, library.playlists.find((p) => p.id === id)?.name ?? 'the list');
  };
  return (
    <div className="now-viewing">
      <Art src={release.artUrl} title={release.title} size={64} />
      <div className="nv-text">
        <div className="nv-title">
          <strong>{release.title}</strong>
          <span>by {release.artist}</span>
          {owned && <em className="pill owned">Owned</em>}
          {!owned && onWishlist && <em className="pill wish">On your wishlist</em>}
        </div>
        <div className="nv-meta">
          {meta.join(' · ')}
          {!owned && price && <span className="price">{price}</span>}
        </div>
        <div className="nv-tags">
          {release.tags.slice(0, 8).map((t) => (
            <span key={t} className="tag static">
              {t}
            </span>
          ))}
        </div>
      </div>
      <div className="nv-actions">
        <button className="button primary" onClick={() => void player.playQueue(releaseItems(release))}>
          <Icon name="play" size={16} /> Play
        </button>
        {owned ? (
          <button className="button" title="Add to one of your playlists" onClick={() => void addToList('playlist')}>
            <Icon name="list" size={16} /> Add to playlist
          </button>
        ) : (
          <>
            <button
              className={`button ${saved ? 'saved' : ''}`}
              onClick={async () => {
                const result = await window.campamp.library.saveRelease(release);
                reportSave(toast, result, release.title, 'Dig Pile');
              }}
            >
              <Icon name={saved ? 'crate' : 'plus'} size={16} /> {saved ? 'Saved' : 'Dig Pile'}
            </button>
            <button className="button" title="Add to a wishlist" onClick={() => void addToList('wishlist')}>
              <Icon name="cart" size={16} /> Wishlist
            </button>
            <button className="button buy" onClick={() => void window.campamp.browser.showBuy()} title="Jump to Bandcamp's buy button">
              <Icon name="cart" size={16} /> Buy
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function SessionDrawer({ cards, onClear }: { cards: Card[]; onClear(): void }) {
  const { matchContext, savedUrls, library, openInDig, toast, isOwned } = useApp();
  const [query, setQuery] = useState('-is:seen');
  const [sort, setSort] = useState<SortKey>('added');
  const order = useMemo(() => new Map(cards.map((c, i) => [c.url, i])), [cards]);
  const shown = useMemo(
    () => sortItems(filterItems(cards, query, matchContext), sort, (c) => order.get(c.url) ?? 0),
    [cards, query, sort, matchContext, order]
  );
  return (
    <aside className="session">
      <header>
        <div>
          <h2>Dig session</h2>
          <p>
            {shown.length} of {cards.length} releases you've scrolled past
          </p>
        </div>
        <button className="icon-button" onClick={onClear} title="Start a fresh session">
          <Icon name="trash" size={16} />
        </button>
      </header>
      <QueryBar query={query} onQuery={setQuery} sort={sort} onSort={setSort} sorts={['added', 'newest', 'oldest', 'artist']} items={cards} placeholder="Filter this session" />
      <div className="session-list">
        {shown.map((card) => {
          const owned = isOwned(card.url);
          const saved = savedUrls.has(card.url);
          const seen = !!library.seen[card.url];
          return (
            <div key={card.url} className={`session-row ${seen ? 'seen' : ''}`}>
              <button className="session-open" onClick={() => openInDig(card.url)} title="Open">
                <Art src={card.artUrl} title={card.title} size={44} />
                <span className="session-text">
                  <strong>{card.title}</strong>
                  <span>{[card.artist, year(card)].filter(Boolean).join(' · ')}</span>
                </span>
              </button>
              {owned ? (
                <span className="pill owned">Owned</span>
              ) : saved ? (
                <span className="pill saved">Saved</span>
              ) : (
                <button
                  className="icon-button small"
                  title="Save to Dig Pile"
                  onClick={async () => {
                    const result = await window.campamp.library.saveRelease(card);
                    reportSave(toast, result, card.title, 'Dig Pile');
                  }}
                >
                  <Icon name="plus" size={16} />
                </button>
              )}
            </div>
          );
        })}
        {!shown.length && (
          <p className="session-empty">
            {cards.length ? 'Nothing matches this filter.' : 'Releases on Bandcamp pages you visit are collected here so you can filter them together.'}
          </p>
        )}
      </div>
    </aside>
  );
}

export function DigView({
  state,
  report,
  sessionCards,
  onClearSession,
  omniboxRef
}: {
  state?: BrowserState;
  report?: PageReport;
  sessionCards: Card[];
  onClearSession(): void;
  omniboxRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [drawer, setDrawer] = useState(true);
  return (
    <div className="dig">
      <Toolbar state={state} omniboxRef={omniboxRef} />
      <div className="dig-header">
        <NowViewing report={report} />
        <button className={`drawer-toggle ${drawer ? 'active' : ''}`} onClick={() => setDrawer(!drawer)} title="Dig session">
          <Icon name="crate" size={16} />
          <span>{sessionCards.length}</span>
        </button>
      </div>
      <div className="dig-body">
        <BrowserSlot />
        {drawer && <SessionDrawer cards={sessionCards} onClear={onClearSession} />}
      </div>
    </div>
  );
}
