import { useState } from 'react';
import type { Ball } from '../shared/types.ts';
import { ballLabel } from '../shared/engine.ts';
import type { MatchView } from './matchStore.ts';
import { BallChip } from './Board.tsx';

const PAGE = 30;

export function Feed({ view }: { view: MatchView }) {
  const [shown, setShown] = useState(PAGE);
  if (!view.balls.length)
    return (
      <div className="empty">
        <h3>No balls bowled yet</h3>
        <p>Commentary for every ball will appear here as soon as play starts.</p>
      </div>
    );
  const recent = view.balls.slice(-shown).reverse();
  return (
    <>
      <ol className="feed" aria-label="Ball by ball, latest first">
        {recent.map((b) => <FeedBall key={b.seq} ball={b} view={view} />)}
      </ol>
      {shown < view.balls.length && <button className="secondary wide" onClick={() => setShown((n) => n + PAGE * 2)}>Show earlier balls</button>}
    </>
  );
}

function FeedBall({ ball: b, view }: { ball: Ball; view: MatchView }) {
  const summary = b.inningsComplete && view.summaries.find((s) => s.game === b.game && s.innings === b.innings);
  return (
    <li>
      {summary && (
        <section className="summary">
          <h3>{summary.battingTeam} innings</h3>
          <p>{summary.summary}</p>
          <ul>{summary.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        </section>
      )}
      {b.overComplete && (
        <p className="over-end">
          <b>End of over {b.over}</b>
          <span>{b.battingTeam} {b.score.runs}/{b.score.wickets}</span>
        </p>
      )}
      <div className={`feed-ball ${b.wicket ? 'feed-wicket' : b.batRuns === 4 || b.batRuns === 6 ? 'feed-boundary' : ''}`}>
        <span className="feed-no">{b.over - 1}.{b.legal ? b.ballInOver : b.ballInOver + 1}</span>
        <BallChip label={ballLabel(b)} />
        <div>
          <p className="feed-who">{b.bowler} to {b.striker}</p>
          <p className="feed-line">{b.commentary}</p>
          {b.wicket && <p className="feed-score">{b.battingTeam} {b.score.runs}/{b.score.wickets}</p>}
        </div>
      </div>
    </li>
  );
}
