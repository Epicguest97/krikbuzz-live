import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import type { MatchSummary } from '../shared/types.ts';
import { api, sessionStore } from './api.ts';
import { MatchStore } from './matchStore.ts';
import { Board } from './Board.tsx';
import { Feed } from './Feed.tsx';
import { Scorecard } from './Scorecard.tsx';
import { Predict } from './Predict.tsx';
import { Chat } from './Chat.tsx';
import { Ask } from './Ask.tsx';
import { AuthDialog, type AuthMode } from './AuthDialog.tsx';
import { RunsPerOver } from './RunsPerOver.tsx';
import { AlertsButton } from './AlertsButton.tsx';

const TABS = [
  ['feed', 'Ball by ball'],
  ['card', 'Scorecard'],
  ['predict', 'Predict'],
  ['chat', 'Chat'],
  ['ask', 'Ask'],
] as const;
type Tab = (typeof TABS)[number][0];

/** `/login` and `/signup` are links people can share; both open over the live match. */
const linkedMode = (): AuthMode | null => (location.pathname === '/login' ? 'login' : location.pathname === '/signup' ? 'signup' : null);

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

export function App() {
  const [matchId, setMatchId] = useState(() => new URLSearchParams(location.search).get('match') ?? 'demo');
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [auth, setAuth] = useState<AuthMode | null>(() => (sessionStore.get() ? null : linkedMode()));
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const needLogin = useCallback(() => setAuth('signup'), []);
  const closeAuth = useCallback(() => {
    setAuth(null);
    if (linkedMode()) history.replaceState(null, '', `/${location.search}`);
  }, []);

  useEffect(() => {
    // Also refreshed on return from offline and as matches start and finish.
    const refresh = () => void api.matches().then((r) => setMatches(r.matches)).catch(() => {});
    refresh();
    const timer = setInterval(refresh, 30_000);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', refresh);
    };
  }, []);

  const open = (id: string) => {
    history.replaceState(null, '', id === 'demo' ? '/' : `/?match=${encodeURIComponent(id)}`);
    setMatchId(id);
  };

  return (
    <>
      <a className="skip" href="#panel">Skip to match updates</a>
      <div className="ground" aria-hidden="true" />
      <header className="top">
        <h1 className="brand">Krikbuzz Live</h1>
        <div className="top-actions">
          {session ? (
            <>
              <span className="who">{session.user.name}</span>
              <button className="quiet" onClick={() => sessionStore.set(null)}>Log out</button>
            </>
          ) : (
            <>
              <button className="quiet" onClick={() => setAuth('login')}>Log in</button>
              <button className="join" onClick={needLogin}>Sign up</button>
            </>
          )}
        </div>
      </header>
      {matches.length > 1 && (
        <nav className="matches" aria-label="Matches">
          {matches.map((m) => (
            <button key={m.id} aria-current={m.id === matchId ? 'page' : undefined} onClick={() => open(m.id)}>
              {m.teams.map((t) => t.short).join(' v ')}
              <small>{m.status === 'live' ? 'Live' : m.status === 'completed' ? 'Finished' : 'Not started'}</small>
            </button>
          ))}
        </nav>
      )}
      <MatchPage key={matchId} id={matchId} needLogin={needLogin} />
      <AuthDialog mode={auth} onClose={closeAuth} />
    </>
  );
}

function MatchPage({ id, needLogin }: { id: string; needLogin: () => void }) {
  const store = useMemo(() => new MatchStore(id), [id]);
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const [tab, setTab] = useState<Tab>('feed');
  const [adminError, setAdminError] = useState('');
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);

  if (view.status === 'error')
    return (
      <main className="message" role="alert">
        <h2>This match didn't load</h2>
        <p>{view.error}</p>
        <button className="primary" onClick={store.retryNow}>Try again</button>
      </main>
    );
  if (!view.match || !view.game) return <Skeleton />;

  const onKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex(([t]) => t === tab);
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length]![0];
    setTab(next);
    tabRefs.current[next]?.focus();
  };
  const startMatch = () => api.simulate(id, {}).then(store.retryNow, (e: Error) => setAdminError(e.message));

  return (
    <main className="match" data-tab={tab}>
      <section className="board-col" aria-label="Scoreboard">
        {view.status === 'reconnecting' && (
          <div className="notice" role="status">
            <span>Offline. Showing the score as of {timeOf(view.asOf ?? Date.now())}.</span>
            <button className="quiet" onClick={store.retryNow}>Reconnect</button>
          </div>
        )}
        <Board view={view} />
        <div className="board-foot">
          <span>{view.viewers > 0 && `${view.viewers.toLocaleString('en-IN')} watching`}</span>
          <AlertsButton matchId={id} needLogin={needLogin} />
        </div>
        <RunsPerOver game={view.game} overs={view.match.oversPerInnings} />
        {session?.user.role === 'admin' && view.match.status === 'upcoming' && (
          <button className="primary" onClick={startMatch}>Start this match</button>
        )}
        {adminError && <p className="error" role="alert">{adminError}</p>}
      </section>
      <section className="panel-col">
        <div className="tabs" role="tablist" aria-label="Match sections" onKeyDown={onKey}>
          {TABS.map(([t, label]) => (
            <button
              key={t}
              ref={(el) => void (tabRefs.current[t] = el)}
              id={`tab-${t}`}
              role="tab"
              aria-selected={tab === t}
              aria-controls="panel"
              tabIndex={tab === t ? 0 : -1}
              onClick={() => setTab(t)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="panel" id="panel" role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={-1}>
          {tab === 'feed' && <Feed view={view} />}
          {tab === 'card' && <Scorecard view={view} />}
          {tab === 'predict' && <Predict view={view} needLogin={needLogin} />}
          {tab === 'chat' && <Chat view={view} needLogin={needLogin} />}
          {tab === 'ask' && <Ask matchId={id} needLogin={needLogin} />}
        </div>
      </section>
    </main>
  );
}

function Skeleton() {
  return (
    <main className="match" aria-busy="true">
      <section className="board-col">
        <div className="board board-loading">
          <p role="status">Loading the match</p>
        </div>
      </section>
      <section className="panel-col">
        <div className="panel">
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="bone" />)}
        </div>
      </section>
    </main>
  );
}
