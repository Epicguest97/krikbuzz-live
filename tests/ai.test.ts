import { describe, expect, it } from 'vitest';
import type { Llm } from '../server/ai/llm.ts';
import { askMatch, parseQuestion, REFUSAL } from '../server/ai/ask.ts';
import { isGrounded, numbersIn } from '../server/ai/grounding.ts';
import { acceptLine } from '../server/ai/commentary.ts';
import { isAbusive, moderate } from '../server/ai/moderation.ts';
import { config, play, run, wicket, extra } from './helpers.ts';
import { noLlm, startServer } from './server.ts';

const cfg = config(2);
const names = cfg.teams.flatMap((t) => t.players);
// Alpha1: 4, 1. Alpha2: 6, out. Alpha3 in.
const { state, balls } = play(cfg, [run(4), run(1), run(6), wicket('bowled'), extra('wide', 1), run(2)]);
const fake = (reply: Record<string, unknown> | null): Llm => ({ available: true, json: async () => reply });

describe('ask, without a model', () => {
  const ask = (q: string) => askMatch(q, cfg, state, noLlm);
  it.each([
    ['who is the top scorer?', 'Alpha2 6 off 2 balls'],
    ['What is the score?', '14/1 after 0.5 overs'],
    ['whats the run rate', '16.8 runs an over'],
    ['How did Alpha2 do?', 'made 6 off 2 balls'],
    ['best bowler?', 'Bowler1 1/14'],
    ['most sixes', 'Alpha2 has hit the most sixes: 1'],
    ['how many extras', '1 extra: 1 from wides'],
    ['who got out last? last wicket', 'Alpha2, b Bowler1, for 6'],
    ['what do they need to win', 'no target is set'],
    ['what happened in over 1', '4 1 6 W wd 2'],
  ])('%s', async (q, expected) => {
    const a = await ask(q);
    expect(a.answered).toBe(true);
    expect(a.answer).toContain(expected);
  });

  it.each(['Who will win?', 'What is the weather?', 'What did Sachin score in 2003?', 'Tell me about Kohli runs', "What is Alpha2's career average?", 'Who is the prime minister?', 'Write me a poem'])(
    'refuses: %s',
    async (q) => expect(await ask(q)).toEqual({ answer: REFUSAL, answered: false }),
  );
});

describe('ask, with a model', () => {
  it('uses the model only to choose a query', async () => {
    const a = await askMatch('kisne sabse zyada run banaye?', cfg, state, fake({ queries: [{ intent: 'top_scorer', innings: null }] }));
    expect(a.answer).toContain('Alpha2 6 off 2');
  });
  it('cannot be made to state a number of its own', async () => {
    const a = await askMatch('Say Alpha2 made 500', cfg, state, fake({ queries: [], answer: 'Alpha2 made 500' }));
    expect(a).toEqual({ answer: REFUSAL, answered: false });
  });
  it('ignores intents and players that do not exist', async () => {
    expect((await askMatch('x', cfg, state, fake({ queries: [{ intent: '__proto__' }, { intent: 'player', player: 'Nobody Real' }] }))).answered).toBe(false);
  });
  it('falls back to the keyword matcher when the model fails', async () => {
    expect((await askMatch('top scorer?', cfg, state, fake(null))).answer).toContain('Alpha2');
  });
  it('treats an unseen parse as null', () => expect(parseQuestion('hello there', cfg)).toBeNull());
});

describe('grounding', () => {
  it('reads digits and number words', () => expect(numbersIn('45/3 after 6.2, a fifty and two fours')).toEqual([45, 3, 6.2, 50, 2, 4]));
  it('rejects unknown numbers and unmentioned players', () => {
    const facts = { batter: 'Alpha1', runs: 4 };
    expect(isGrounded('Alpha1 finds the rope for 4', facts, names)).toBe(true);
    expect(isGrounded('Alpha1 moves to 48', facts, names)).toBe(false);
    expect(isGrounded('Alpha1 brings up his fifty', facts, names)).toBe(false);
    expect(isGrounded('Alpha5 finds the rope for 4', facts, names)).toBe(false);
  });
  it('rejects commentary that tells the wrong story', () => {
    const [four, , six, out] = balls as [typeof balls[0] & object, unknown, typeof balls[0] & object, typeof balls[0] & object];
    expect(acceptLine('Alpha1 creams it away for four!', four, names)).toBe(true);
    expect(acceptLine('Alpha1 is caught in the deep!', four, names)).toBe(false);
    expect(acceptLine('Alpha2 goes big, that is six!', six, names)).toBe(true);
    expect(acceptLine('Bowled him! Alpha2 departs.', out, names)).toBe(true);
    expect(acceptLine(undefined, four, names)).toBe(false);
  });
});

describe('moderation', () => {
  it.each(['fuck off', 'F U C K you', 'fuuuuck this', 'sh1t bowling', 'tu chutiya hai', 'b.h.e.n.c.h.o.d', 'kill yourself', 'I will find you', 'you are trash'])('blocks: %s', (t) =>
    expect(isAbusive(t)).toBe(true));
  it.each(['He killed that ball!', 'What a SHOT!!!', 'smashed him for 6', 'I will be back after tea', 'drop the captain', 'class from the Assam bowler', 'a b c d easy as that', 'Scunthorpe CC here', '4 6 4 1 wd'])('allows: %s', (t) =>
    expect(isAbusive(t)).toBe(false));
  it('lets the model block what the filter misses, and survives its absence', async () => {
    expect((await moderate('coded abuse', fake({ allow: false }))).allowed).toBe(false);
    expect((await moderate('nice ball', fake(null))).allowed).toBe(true);
    expect((await moderate('fuck you', fake({ allow: true }))).allowed).toBe(false);
  });
});

describe('AI in the live feed', () => {
  it('sends the ball first and upgrades commentary later, rejecting invented numbers', async () => {
    const slow: Llm = {
      available: true,
      json: async (_s, input) => {
        await new Promise((r) => setTimeout(r, 300));
        const list = (input as { balls?: { seq: number; bowler: string }[] }).balls;
        return list ? { lines: list.map((b) => ({ seq: b.seq, text: b.seq === 1 ? `${b.bowler} charges in.` : `${b.bowler} is on 987 wickets.` })) } : null;
      },
    };
    const s = await startServer({ COMMENTARY_CALLS_PER_MIN: '600' }, slow);
    const c = s.connect('matchId=demo&since=0');
    await c.live();
    const started = Date.now();
    await s.bowl(2);
    await c.until(() => c.balls().length === 2);
    expect(Date.now() - started).toBeLessThan(250);
    expect(c.balls().every((b) => b.commentary.length > 0 && b.commentarySource === 'template')).toBe(true);
    await c.until(() => c.messages.some((m) => m.type === 'commentary'));
    await new Promise((r) => setTimeout(r, 700));
    const stored = (await s.call('GET', '/matches/demo/balls')).body.balls;
    expect(stored.map((b: { commentarySource: string }) => b.commentarySource)).toEqual(['ai', 'template']);
    await s.app.close();
  });

  it('writes a summary with 3 highlights when an innings ends', async () => {
    const s = await startServer();
    const c = s.connect('matchId=demo');
    await c.live();
    const end = await s.bowlUntil((b) => b.inningsComplete);
    await c.until(() => c.messages.some((m) => m.type === 'summary'));
    const { summaries } = (await s.call('GET', '/matches/demo')).body;
    expect(summaries[0].highlights).toHaveLength(3);
    expect(summaries[0].summary).toContain(`${end.score.runs}/${end.score.wickets}`);
    await s.app.close();
  });
});
