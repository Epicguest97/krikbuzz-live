import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Bucket, Prediction } from '../shared/types.ts';
import { BUCKETS, predictableOver } from '../shared/engine.ts';
import { api, sessionStore } from './api.ts';
import type { MatchView } from './matchStore.ts';

export function Predict({ view, needLogin }: { view: MatchView; needLogin: () => void }) {
  const { match, game } = view;
  const session = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const [mine, setMine] = useState<Prediction[]>([]);
  const [busy, setBusy] = useState<Bucket | null>(null);
  const [error, setError] = useState('');

  const inn = game!.innings.at(-1);
  const over = inn?.overs.at(-1);
  const next = match!.status === 'completed' ? null : predictableOver({ teams: match!.teams as [never, never], oversPerInnings: match!.oversPerInnings }, game!, match!.loop);
  const key = next && `${next.game}.${next.innings}.${next.over}`;

  // Points change when an over ends, which is also when `over.complete` flips.
  useEffect(() => {
    if (!session) return setMine([]);
    api.predictions(match!.id).then((r) => setMine(r.predictions)).catch(() => {});
  }, [session, match!.id, key, over?.complete]);
  useEffect(() => setError(''), [key]);

  const placed = next && mine.find((p) => p.game === next.game && p.innings === next.innings && p.over === next.over);
  const pick = async (bucket: Bucket) => {
    if (!session) return needLogin();
    setBusy(bucket);
    setError('');
    try {
      const { prediction } = await api.predict(match!.id, { ...next!, bucket });
      setMine((m) => [prediction, ...m]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const legal = inn && over ? inn.legalBalls - (over.over - 1) * 6 : 0;
  const toGo = over && !over.complete ? 6 - legal : 0;
  const recent = inn?.overs.filter((o) => o.complete).slice(-5).map((o) => o.runs) ?? [];

  return (
    <>
      {next ? (
        <section className="predict">
          <h3>How many runs will over {next.over} bring?</h3>
          <p>
            {next.game !== game!.game ? 'First over of the next game. ' : next.innings !== (inn?.no ?? 1) ? 'First over of the second innings. ' : ''}
            {toGo > 0 ? `Locks in ${toGo} ball${toGo === 1 ? '' : 's'}.` : 'Locks when the next ball is bowled.'}
            {recent.length > 0 && ` Recent overs went for ${recent.join(', ')}.`}
          </p>
          <div className="buckets" role="group" aria-label={`Runs in over ${next.over}`}>
            {BUCKETS.map((b) => (
              <button key={b} disabled={!!placed || !!busy} aria-pressed={placed?.bucket === b} onClick={() => pick(b)}>
                {b}
                <small>runs</small>
              </button>
            ))}
          </div>
          <p className="hint" role="status">
            {placed ? `You picked ${placed.bucket} for over ${next.over}.` : 'Right range 10 points, one range off 3 points.'}
          </p>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      ) : (
        <div className="empty"><h3>Predictions are closed</h3><p>This match has finished.</p></div>
      )}

      {session && mine.some((p) => p.status !== 'open') && (
        <section>
          <h3>Your results</h3>
          <ul className="results">
            {mine.filter((p) => p.status !== 'open').slice(0, 5).map((p) => (
              <li key={`${p.game}.${p.innings}.${p.over}`}>
                <span>Over {p.over}, you said {p.bucket}</span>
                <span>{p.status === 'void' ? 'Over not bowled' : `${p.overRuns} runs`}</span>
                <b>{p.status === 'void' ? '0' : `+${p.points}`}</b>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>Leaderboard</h3>
        {view.leaderboard.length ? (
          <table className="leaders">
            <thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Right</th><th scope="col">Points</th></tr></thead>
            <tbody>
              {view.leaderboard.slice(0, 20).map((r) => (
                <tr key={r.userId} className={r.userId === session?.user.id ? 'me' : undefined}>
                  <td>{r.rank}</td>
                  <th scope="row">{r.name}{r.userId === session?.user.id && ' (you)'}</th>
                  <td>{r.correct} of {r.predictions}</td>
                  <td><b>{r.points}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="hint">No predictions yet. Make the first one.</p>
        )}
      </section>
    </>
  );
}
