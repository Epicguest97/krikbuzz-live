import type { GameState } from '../shared/types.ts';

/** Runs in each over. In a chase, the innings being chased stands behind for comparison. */
export function RunsPerOver({ game, overs }: { game: GameState; overs: number }) {
  const inn = game.innings.at(-1);
  if (!inn) return null;
  const chased = inn.no === 2 ? game.innings[0]! : null;
  const top = Math.max(12, ...game.innings.flatMap((i) => i.overs.map((o) => o.runs)));
  const height = (runs: number) => `${(runs / top) * 100}%`;
  const spoken = inn.overs.map((o) => `over ${o.over}, ${o.runs}${o.wickets ? ` and ${o.wickets} out` : ''}`).join('; ');

  return (
    <section className="rpo">
      <h3>Runs per over</h3>
      <div className="rpo-plot" role="img" aria-label={`${inn.battingTeam}: ${spoken}.`}>
        {Array.from({ length: overs }, (_, i) => {
          const now = inn.overs[i];
          const then = chased?.overs[i];
          return (
            <div key={i} className="rpo-over">
              <div className="rpo-bars">
                {then && <span className="rpo-then" style={{ height: height(then.runs) }} />}
                {now && (
                  <span className={`rpo-now ${now.complete ? '' : 'rpo-live'}`} style={{ height: height(now.runs) }}>
                    <span className="rpo-top">
                      {now.wickets > 0 && <span className="rpo-out">{'●'.repeat(Math.min(now.wickets, 3))}</span>}
                      {now.runs}
                    </span>
                  </span>
                )}
              </div>
              <span className="rpo-no">{i + 1}</span>
            </div>
          );
        })}
      </div>
      <p className="rpo-key">
        <span className="key-now">{inn.battingTeam}</span>
        {chased && <span className="key-then">{chased.battingTeam}</span>}
        <span className="key-out">Wicket</span>
      </p>
    </section>
  );
}
