import { useEffect, useState } from 'react';
import type { FanTab, Library, PageReport, SyncState } from '../../../shared/types';
import { Icon } from '../components/Icon';
import { BrowserSlot } from './DigView';

type Step = 'sign-in' | 'username' | 'sync' | 'syncing' | 'done';

const STEPS: { id: Step; label: string }[] = [
  { id: 'sign-in', label: 'Sign in' },
  { id: 'username', label: 'Your fan page' },
  { id: 'sync', label: 'Sync' }
];

/**
 * First-run setup: sign in to Bandcamp in the panel, confirm the fan-page
 * username (filled in from the signed-in account when the page says), then
 * load the collection and wishlist once.
 */
export function Welcome({
  library,
  report,
  sync,
  onFinish
}: {
  library: Library;
  report?: PageReport;
  sync: SyncState;
  onFinish: (view?: 'collection') => void;
}) {
  const api = window.campamp;
  const [step, setStep] = useState<Step>('sign-in');
  const [signedInAs, setSignedInAs] = useState<string>();
  const [username, setUsername] = useState(library.account?.username ?? '');
  const [error, setError] = useState<string>();
  const [tabs, setTabs] = useState<Record<FanTab, boolean>>({ collection: true, wishlist: true });

  useEffect(() => {
    void api.browser.signIn();
  }, [api]);

  // Bandcamp's pages name the signed-in fan; use it to move on and fill in the username.
  useEffect(() => {
    if (!report?.signedInAs) return;
    setSignedInAs(report.signedInAs);
    setUsername((current) => current || report.signedInAs!);
    setStep((current) => (current === 'sign-in' ? 'username' : current));
  }, [report?.signedInAs]);

  // The sync runs in the panel; once it has started and stopped again, show what it loaded.
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (step !== 'syncing') return;
    if (sync.running) setStarted(true);
    else if (started) setStep('done');
  }, [step, sync.running, started]);

  const link = async () => {
    setError(undefined);
    if (!(await api.account.link(username))) {
      setError("That doesn't look like a Bandcamp username or fan-page link.");
      return;
    }
    setStep('sync');
  };

  const startSync = () => {
    const chosen = (Object.keys(tabs) as FanTab[]).filter((t) => tabs[t]);
    if (!chosen.length) return;
    setStarted(false);
    setStep('syncing');
    void api.account.sync(chosen.length === 1 ? chosen[0] : undefined);
  };

  const current = step === 'syncing' || step === 'done' ? 'sync' : step;
  const showPanel = step === 'sign-in' || step === 'syncing';

  return (
    <div className="welcome">
      <aside className="welcome-side">
        <div className="welcome-brand">CampAmp</div>
        <ol className="welcome-steps">
          {STEPS.map((s, i) => {
            const index = STEPS.findIndex((x) => x.id === current);
            const state = step === 'done' || i < index ? 'done' : i === index ? 'active' : '';
            return (
              <li key={s.id} className={state}>
                <span className="dot">{state === 'done' ? '✓' : i + 1}</span>
                {s.label}
              </li>
            );
          })}
        </ol>

        <div className="welcome-body">
          {step === 'sign-in' && (
            <>
              <h1>Sign in to Bandcamp</h1>
              <p>
                Sign in on Bandcamp's own page on the right. CampAmp never sees your password; it only uses the
                signed-in session to read your fan page, the same way your browser would.
              </p>
              <p className="subtle small">Signing in lets CampAmp see hidden and private items in your collection.</p>
              <div className="welcome-actions">
                <button className="button primary" onClick={() => setStep('username')}>
                  I'm signed in
                </button>
              </div>
            </>
          )}

          {step === 'username' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void link();
              }}
            >
              <h1>Your Bandcamp username</h1>
              <p>
                {signedInAs
                  ? `You're signed in as ${signedInAs}. Check that this is the fan page to load your collection from.`
                  : 'The name in your fan-page address. A link to your fan page works too.'}
              </p>
              <label className="search-field">
                <span className="prefix">bandcamp.com/</span>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="your username"
                  spellCheck={false}
                  autoFocus
                />
              </label>
              {error && <p className="welcome-error">{error}</p>}
              <div className="welcome-actions">
                <button type="button" className="button" onClick={() => setStep('sign-in')}>
                  Back
                </button>
                <button className="button primary" disabled={!username.trim()}>
                  Continue
                </button>
              </div>
            </form>
          )}

          {step === 'sync' && (
            <>
              <h1>Bring in your music</h1>
              <p>
                CampAmp opens your fan page and loads it the way you would by scrolling. Big collections take a few
                minutes; you can watch it happen.
              </p>
              <div className="welcome-options">
                <label>
                  <input
                    type="checkbox"
                    checked={tabs.collection}
                    onChange={(e) => setTabs({ ...tabs, collection: e.target.checked })}
                  />
                  <span>
                    <strong>Collection</strong> everything you've bought
                  </span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={tabs.wishlist}
                    onChange={(e) => setTabs({ ...tabs, wishlist: e.target.checked })}
                  />
                  <span>
                    <strong>Wishlist</strong> everything you've wishlisted
                  </span>
                </label>
              </div>
              <div className="welcome-actions">
                <button className="button" onClick={() => setStep('username')}>
                  Back
                </button>
                <button className="button primary" disabled={!tabs.collection && !tabs.wishlist} onClick={startSync}>
                  <Icon name="reload" size={16} /> Sync now
                </button>
              </div>
            </>
          )}

          {step === 'syncing' && (
            <>
              <h1>Syncing your {sync.tab ?? 'collection'}…</h1>
              <p>
                {sync.loaded} loaded{sync.expected ? ` of ${sync.expected}` : ''}. Leave the page on the right alone
                while it scrolls.
              </p>
              <div className="welcome-progress">
                <div style={{ width: sync.expected ? `${Math.min(100, (sync.loaded / sync.expected) * 100)}%` : '30%' }} />
              </div>
              <div className="welcome-actions">
                <button className="button" onClick={() => void api.account.stopSync()}>
                  Stop
                </button>
              </div>
            </>
          )}

          {step === 'done' && (
            <>
              <h1>You're set up</h1>
              <p>{sync.result}</p>
              <p className="subtle small">
                Each time CampAmp starts, it checks the first page of your fan page for new purchases and wishlist
                items. Press Sync in Collection or Wishlist for a full refresh.
              </p>
              <div className="welcome-actions">
                <button className="button primary" onClick={() => onFinish('collection')}>
                  Open my collection
                </button>
              </div>
            </>
          )}
        </div>

        {step !== 'done' && step !== 'syncing' && (
          <button className="welcome-skip" data-skip onClick={() => onFinish()}>
            Skip setup
          </button>
        )}
      </aside>
      <section className="welcome-panel">
        {showPanel ? (
          <BrowserSlot />
        ) : (
          <div className="welcome-art">
            <Icon name="library" size={64} />
          </div>
        )}
      </section>
    </div>
  );
}
