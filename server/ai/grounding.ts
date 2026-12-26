/**
 * Checks model output against the facts it was given. Text that contains a number
 * or a player that is not in those facts is thrown away, not repaired.
 */

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  fours: 4, sixes: 6, 'half-century': 50, century: 100, ton: 100, double: 2, twice: 2, triple: 3, 'hat-trick': 3, brace: 2,
};

export function numbersIn(text: string): number[] {
  const digits = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const words = (text.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? [])
    .flatMap((w) => (w in NUMBER_WORDS ? [w] : w.split('-')))
    .flatMap((w) => (Object.hasOwn(NUMBER_WORDS, w) ? [NUMBER_WORDS[w]!] : []));
  return [...digits, ...words];
}

export function isGrounded(text: string, facts: unknown, allPlayers: string[]): boolean {
  const source = JSON.stringify(facts);
  const allowed = new Set(numbersIn(source));
  if (numbersIn(text).some((n) => !allowed.has(n))) return false;
  const words = new Set(text.split(/[^\p{L}]+/u));
  return allPlayers.every((name) => source.includes(name) || !name.split(' ').some((part) => words.has(part)));
}
