import { useEffect, useState } from 'react';
import type { Ball } from '../shared/types.ts';
import { oversText, runRate } from '../shared/engine.ts';
import type { MatchView } from './matchStore.ts';

/** A number hung on the board as enamel plates, one per digit. A plate flips when its digit changes. */
function Plates({ value, size = 'md', pad = 1 }: { value: string | number; size?: 'lg' | 'md'; pad?: number }) {
  const digits = String(value).padStart(pad, ' ').split('');
  return (
    <span className={`plates plates-${size}`} aria-hidden="true">
      {digits.map((d, i) =>
        d === '.' ? <span key={`dot-${i}`} className="plate-dot">.</span> : <span key={`${digits.length - i}-${d}`} className="plate">{d}</span>,
      )}
    </span>
  );
}

const tone = (label: string) =>
  label.startsWith('W') ? 'wicket' : /^(nb)?[46]$/.test(label) ? 'boundary' : /wd|nb|b$/.test(label) ? 'extra' : label === '0' ? 'dot' : 'run';

export function BallChip({ label }: { label: string }) {
  return <span className={`chip chip-${tone(label)}`}>{label === '0' ? '•' : label}</span>;
}

/** Read out only what a fan would shout about; every ball would be noise. */
function headline(b: Ball | undefined): string {
  if (!b) return '';
  const score = `${b.battingTeam} ${b.score.runs} for ${b.score.wickets}`;
  if (b.gameComplete) return `${b.result}.`;
  if (b.wicket) return `Wicket. ${b.wicket.player} is out. ${score}.`;
  if (b.batRuns === 4 || b.batRuns === 6) return `${b.batRuns === 4 ? 'Four' : 'Six'} by ${b.striker}. ${score}.`;
  if (b.overComplete) return `End of over ${b.over}. ${score}.`;
  return '';
}

export function Board({ view }: { view: MatchView }) {
  const { match, game, balls } = view;
  const last = balls.at(-1);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const h = headline(last);
    if (h) setAnnouncement(h);
  }, [last?.seq]);

  const inn = game!.innings.at(-1);
  if (!inn)
    return (
      <div className="board">
        <div className="board-head">
          <p className="board-title">{match!.title}</p>
          <span className="board-sim">Simulated match</span>
        </div>
        <p className="board-status">{match!.oversPerInnings} overs a side at {match!.venue}. The first ball has not been bowled yet.</p>
      </div>
    );

  const over = inn.overs.at(-1)!;
  const legalInOver = inn.legalBalls - (over.over - 1) * 6;
  const pegs = over.complete ? 0 : 6 - legalInOver;
  const ballsLeft = match!.oversPerInnings * 6 - inn.legalBalls;
  const first = game!.innings[0]!;
  const status = game!.result
    ? game!.result
    : inn.target
      ? inn.complete ? '' : `Need ${inn.target - inn.runs} from ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}`
      : inn.complete ? `${inn.bowlingTeam} need ${inn.runs + 1} to win` : `First innings, ${match!.oversPerInnings} overs a side`;
  const bowler = inn.bowlers.find((b) => b.name === inn.bowler)!;
  const crease = inn.complete ? [] : [inn.striker, inn.nonStriker].map((n) => inn.batters.find((b) => b.name === n)!).sort((a, b) => inn.batters.indexOf(a) - inn.batters.indexOf(b));

  return (
    <div className={`board ${last?.wicket ? 'board-wicket' : last && (last.batRuns === 4 || last.batRuns === 6) ? 'board-boundary' : ''}`}>
      <div className="board-main">
        <div className="board-head">
          <h2 className="board-title">{inn.battingTeam}</h2>
          <span className="board-sim">Simulated match</span>
        </div>
        <p className="sr">{inn.runs} for {inn.wickets} after {oversText(inn.legalBalls)} overs</p>
        <div className="board-score">
          <Plates value={inn.runs} size="lg" pad={3} />
          <div className="board-side">
            <span className="board-label" aria-hidden="true">Wickets</span>
            <Plates value={inn.wickets} />
          </div>
          <div className="board-side">
            <span className="board-label" aria-hidden="true">Overs</span>
            <Plates value={oversText(inn.legalBalls)} />
          </div>
        </div>
        <p className="board-status">
          {status}
          <span>Run rate {runRate(inn.runs, inn.legalBalls).toFixed(2)}</span>
        </p>
        {inn.no === 2 && <p className="board-first">{first.battingTeam} made {first.runs}/{first.wickets} ({oversText(first.legalBalls)})</p>}
      </div>

      <div className="board-now">
        <div className="board-over" role="img" aria-label={`Over ${over.over}: ${over.balls.join(', ')}`}>
          <span className="board-label">Over {over.over}</span>
          <span className="pegs">
            {over.balls.map((l, i) => <BallChip key={i} label={l} />)}
            {Array.from({ length: pegs }, (_, i) => <span key={`peg-${i}`} className="peg" />)}
          </span>
        </div>

        <table className="board-players">
          <caption className="sr">At the crease</caption>
          <tbody>
            {crease.map((b) => (
              <tr key={b.name}>
                <th scope="row">
                  {b.name}
                  {b.name === inn.striker && <span className="on-strike"><span className="sr"> on strike</span></span>}
                </th>
                <td><b>{b.runs}</b> off {b.balls}</td>
              </tr>
            ))}
            <tr className="board-bowler">
              <th scope="row">{bowler.name}<span className="sr"> bowling</span></th>
              <td><b>{bowler.wickets}/{bowler.runs}</b> in {oversText(bowler.legalBalls)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="sr" aria-live="polite">{announcement}</div>
    </div>
  );
}
