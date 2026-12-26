import type { Ball } from '../../shared/types.ts';

/**
 * Plain commentary written from the ball alone. Every ball is stored with one of
 * these, so the feed never waits for, or depends on, the language model.
 */
export function templateCommentary(b: Ball): string {
  const vary = (options: string[]) => options[b.seq % options.length]!;
  const runs = (n: number) => `${n} run${n === 1 ? '' : 's'}`;
  if (b.wicket) {
    const { player, kind, fielder } = b.wicket;
    switch (kind) {
      case 'bowled':
        return vary([`Bowled him! ${b.bowler} gets through ${player}.`, `Timber! ${player} is bowled by ${b.bowler}.`]);
      case 'lbw':
        return `Trapped in front. ${player} is lbw to ${b.bowler}.`;
      case 'caught':
        return fielder === b.bowler
          ? `Caught and bowled! ${b.bowler} removes ${player}.`
          : `In the air and taken! ${fielder} holds the catch and ${player} has to go.`;
      case 'stumped':
        return `Down the track and beaten. ${fielder} stumps ${player} off ${b.bowler}.`;
      case 'run out':
        return `Run out! ${fielder} finds ${player} short of the crease.`;
    }
  }
  if (b.extraType === 'wide') return b.extras > 1 ? `Wide from ${b.bowler}, and they collect ${runs(b.extras)}.` : `${b.bowler} strays down the side. Wide.`;
  if (b.extraType === 'noball')
    return b.batRuns ? `No-ball, and ${b.striker} takes ${runs(b.batRuns)} off it. Free hit next.` : `${b.bowler} oversteps. No-ball, free hit next.`;
  if (b.extraType) return `Off the ${b.extraType === 'bye' ? 'keeper' : 'pads'} for ${runs(b.extras)}.`;
  switch (b.batRuns) {
    case 0:
      return vary([`${b.bowler} keeps ${b.striker} quiet. Dot ball.`, `Good length from ${b.bowler}, no run.`, `${b.striker} defends. No run.`]);
    case 4:
      return vary([`Four! ${b.striker} finds the rope off ${b.bowler}.`, `${b.striker} threads the gap for four.`]);
    case 6:
      return vary([`Six! ${b.striker} launches ${b.bowler} into the stands.`, `That is huge. ${b.striker} clears the rope for six.`]);
    default:
      return vary([`${b.striker} works ${b.bowler} away for ${runs(b.batRuns)}.`, `${runs(b.batRuns)} to ${b.striker}.`]);
  }
}
