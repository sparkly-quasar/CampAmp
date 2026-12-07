import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BrowserState, Card, PageReport } from '../../../shared/types';
import { filterItems, sortItems, type SortKey } from '../../../shared/query';
import { Icon } from '../components/Icon';
import { Art, QueryBar, formatPrice, formatTime, useApp, year } from '../components/common';
import { player, releaseItems } from '../player';

/** The area the Bandcamp panel is drawn over; reports its position to the main process. */
function BrowserSlot() {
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

function NowViewing({ report }: { report?: PageReport }) {
  const { savedUrls, toast } = useApp();
  const release = report?.release;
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
  return (
    <div className="now-viewing">
      <Art src={release.artUrl} title={release.title} size={64} />
      <div className="nv-text">
        <div className="nv-title">
          <strong>{release.title}</strong>
          <span>by {release.artist}</span>
        </div>
        <div className="nv-meta">
          {meta.join(' · ')}
          {price && <span className="price">{price}</span>}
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
        <button
          className={`button ${saved ? 'saved' : ''}`}
          onClick={async () => {
            const added = await window.campamp.library.saveRelease(release);
            toast(added ? `Saved "${release.title}" to Dig Pile` : 'Already in your Dig Pile');
          }}
        >
          <Icon name={saved ? 'crate' : 'plus'} size={16} /> {saved ? 'Saved' : 'Dig Pile'}
        </button>
        <button
          className="button"
          title="Add to a playlist"
          onClick={async () => {
            const id = await window.campamp.playlists.choose();
            if (!id) return;
            await window.campamp.library.saveRelease(release, id);
            toast(`Added "${release.title}"`);
          }}
        >
          <Icon name="list" size={16} /> Playlist
        </button>
        <button className="button buy" onClick={() => void window.campamp.browser.showBuy()} title="Jump to Bandcamp's buy button">
          <Icon name="cart" size={16} /> Buy
        </button>
      </div>
    </div>
  );
}

function SessionDrawer({ cards, onClear }: { cards: Card[]; onClear(): void }) {
  const { matchContext, savedUrls, library, openInDig, toast } = useApp();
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
              {saved ? (
                <span className="pill saved">Saved</span>
              ) : (
                <button
                  className="icon-button small"
                  title="Save to Dig Pile"
                  onClick={async () => {
                    await window.campamp.library.saveRelease(card);
                    toast(`Saved "${card.title}"`);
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
