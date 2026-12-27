import type { Innings, Team } from '../shared/types.ts';
import { oversText, runRate } from '../shared/engine.ts';
import type { MatchView } from './matchStore.ts';

export function Lineup({ team }: { team: Team }) {
  return <ul className="lineup" aria-label={`${team.name} playing eleven`}>{team.players.map((p) => <li key={p}>{p}</li>)}</ul>;
}

export function Scorecard({ view }: { view: MatchView }) {
  const { innings } = view.game!;
  if (!innings.length)
    return (
      <>
        <p>Batting and bowling figures will fill in once play starts.</p>
        {view.match!.teams.map((t) => <section key={t.name}><h3>{t.name}</h3><Lineup team={t} /></section>)}
      </>
    );
  return <>{[...innings].reverse().map((inn) => <InningsCard key={inn.no} inn={inn} />)}</>;
}

const rate = (runs: number, balls: number, per: number) => (balls ? ((runs / balls) * per).toFixed(per === 100 ? 0 : 1) : '0');

function InningsCard({ inn }: { inn: Innings }) {
  const e = inn.extras;
  return (
    <section className="card">
      <h3>
        {inn.battingTeam}
        <span>{inn.runs}/{inn.wickets} in {oversText(inn.legalBalls)} overs</span>
      </h3>
      <table>
        <caption className="sr">{inn.battingTeam} batting</caption>
        <thead>
          <tr><th scope="col">Batter</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls">B</abbr></th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr>
        </thead>
        <tbody>
          {inn.batters.map((b) => (
            <tr key={b.name}>
              <th scope="row">{b.name}<small>{b.out ?? 'not out'}</small></th>
              <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{rate(b.runs, b.balls, 100)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="card-line">Extras {e.wide + e.noball + e.bye + e.legbye} (wides {e.wide}, no-balls {e.noball}, byes {e.bye}, leg byes {e.legbye}). Run rate {runRate(inn.runs, inn.legalBalls).toFixed(2)}.</p>
      <table>
        <caption className="sr">{inn.bowlingTeam} bowling</caption>
        <thead>
          <tr><th scope="col">Bowler</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Maidens">M</abbr></th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Economy">Econ</abbr></th></tr>
        </thead>
        <tbody>
          {inn.bowlers.map((b) => (
            <tr key={b.name}>
              <th scope="row">{b.name}</th>
              <td>{oversText(b.legalBalls)}</td><td>{b.maidens}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{rate(b.runs, b.legalBalls, 6)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {inn.fallOfWickets.length > 0 && <p className="card-line">Wickets fell at {inn.fallOfWickets.map((f) => `${f.score} (${f.player}, ${f.overs})`).join(', ')}.</p>}
    </section>
  );
}
