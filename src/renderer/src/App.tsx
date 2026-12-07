import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserState, Card, Library, PageReport } from '../../shared/types';
import type { MatchContext } from '../../shared/query';
import { AppContext, type AppContextValue, type View } from './components/common';
import { Sidebar } from './components/Sidebar';
import { PlayerBar } from './components/PlayerBar';
import { DigView } from './views/DigView';
import { HistoryView, LibraryView, PlaylistView, QueueView } from './views/LibraryViews';
import { player } from './player';

const MAX_SESSION = 2000;

export function App() {
  const api = window.campamp;
  const [library, setLibrary] = useState<Library>();
  const [view, setView] = useState<View>({ name: 'dig' });
  const [browserState, setBrowserState] = useState<BrowserState>();
  const [report, setReport] = useState<PageReport>();
  const [session, setSession] = useState<Map<string, Card>>(() => new Map());
  const [toasts, setToasts] = useState<string[]>([]);
  const omniboxRef = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef(false);

  const toast = useCallback((message: string) => {
    setToasts((t) => [...t.slice(-2), message]);
    setTimeout(() => setToasts((t) => t.slice(1)), 3500);
  }, []);

  const go = useCallback((next: View) => setView(next), []);

  const openInDig = useCallback(
    (url: string) => {
      void api.browser.navigate(url);
      setView({ name: 'dig' });
    },
    [api]
  );

  useEffect(() => {
    void api.library.get().then((lib) => {
      setLibrary(lib);
      player.initVolume(lib.settings.volume);
    });
    void api.browser.getPage().then((r) => r && setReport(r));
    const offs = [
      api.library.onChange(setLibrary),
      api.browser.onState(setBrowserState),
      api.browser.onPage((r) => {
        setReport(r);
        if (!r.cards.length) return;
        setSession((prev) => {
          const next = new Map(prev);
          for (const card of r.cards) next.set(card.url, { ...next.get(card.url), ...card });
          while (next.size > MAX_SESSION) next.delete(next.keys().next().value!);
          return next;
        });
      }),
      api.player.onCommand((command) => {
        if (command === 'toggle') player.toggle();
        else if (command === 'next') void player.next();
        else void player.previous();
      }),
      api.onNavigate((target) => {
        if (target === 'import') void api.library.import();
        else if (target === 'backup') void api.library.exportAll();
        else if (target === 'omnibox') {
          setView({ name: 'dig' });
          pendingFocus.current = true;
          requestAnimationFrame(() => omniboxRef.current?.focus());
        } else if (target === 'dig' || target === 'library' || target === 'history' || target === 'queue') {
          setView({ name: target } as View);
        }
      })
    ];
    return () => offs.forEach((off) => off());
  }, [api]);

  useEffect(() => {
    if (view.name === 'dig' && pendingFocus.current) {
      pendingFocus.current = false;
      omniboxRef.current?.focus();
    }
  }, [view]);

  // Space toggles playback, except while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.code !== 'Space' || e.repeat || target.closest('input, textarea, select, [contenteditable]')) return;
      if (target.tagName === 'BUTTON') return;
      e.preventDefault();
      player.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A deleted playlist's page falls back to the library.
  useEffect(() => {
    if (library && view.name === 'playlist' && !library.playlists.some((p) => p.id === view.id)) setView({ name: 'library' });
  }, [library, view]);

  const savedUrls = useMemo(
    () => new Set(library?.playlists.flatMap((p) => p.entries.map((e) => e.releaseUrl)) ?? []),
    [library]
  );
  const matchContext = useMemo<MatchContext>(
    () => ({ isSeen: (url) => !!library?.seen[url], isSaved: (url) => savedUrls.has(url) }),
    [library, savedUrls]
  );
  const sessionCards = useMemo(() => [...session.values()], [session]);
  const known = useMemo(() => {
    const map = new Map<string, { title: string; artist?: string; artUrl?: string }>(session);
    if (report?.release) map.set(report.release.url, report.release);
    return map;
  }, [session, report]);

  if (!library) return <div className="splash">CampAmp</div>;

  const ctx: AppContextValue = { library, view, go, toast, openInDig, matchContext, savedUrls };

  return (
    <AppContext.Provider value={ctx}>
      <div className="app">
        <Sidebar toasts={toasts} />
        <main className="main">
          {view.name === 'dig' && (
            <DigView
              state={browserState}
              report={report}
              sessionCards={sessionCards}
              onClearSession={() => setSession(new Map())}
              omniboxRef={omniboxRef}
            />
          )}
          {view.name === 'library' && <LibraryView />}
          {view.name === 'history' && <HistoryView known={known} />}
          {view.name === 'queue' && <QueueView />}
          {view.name === 'playlist' && <PlaylistView id={view.id} />}
        </main>
        <PlayerBar />
      </div>
    </AppContext.Provider>
  );
}
