import { describe, expect, it } from 'vitest';
import { buildLeaderboard, renderHtml, renderMarkdown, type LeaderboardData, type LeaderboardOptions } from '../src/report';
import { fakeSeries } from './fixtures';

const build = (records: ReturnType<typeof fakeSeries>, opts: LeaderboardOptions = {}): LeaderboardData =>
  buildLeaderboard(records, { resamples: 3, ...opts });

const STRENGTH: Record<string, number> = { pass: 0, random: 1, mid: 2, top: 3 };
/** The stronger bot wins every game on whichever side it plays; ties go to side a. */
const skilled = (x: string, y: string): 'a' | 'b' => ((STRENGTH[x] ?? 0) >= (STRENGTH[y] ?? 0) ? 'a' : 'b');

/** Every ordered pairing of `bots` in `scenarioId`, `perCell` games each; the stronger bot wins, with a few upsets. */
function roundRobin(scenarioId: string, bots: string[], perCell = 20) {
  return bots.flatMap((x) =>
    bots
      .filter((y) => y !== x)
      .flatMap((y) => fakeSeries(scenarioId, x, y, perCell, (i) => (i % 10 === 9 ? (skilled(x, y) === 'a' ? 'b' : 'a') : skilled(x, y)))),
  );
}

const BOTS = ['pass', 'random', 'mid', 'top'];
const rank = (d: LeaderboardData): string[] => Object.keys(d.fit.global).sort((x, y) => (d.fit.global[y] ?? 0) - (d.fit.global[x] ?? 0));

describe('default anchor', () => {
  it('RBL-001 uses pass as the anchor when it is rated and no anchor is given', () => {
    const d = build(roundRobin('sk-a', BOTS).concat(roundRobin('sk-b', BOTS)));
    expect(d.anchor).toBe('pass');
    expect(d.fit.global['pass']).toBe(0);
    expect(d.ratingNote).toBeNull();
    expect(renderMarkdown(d)).toContain('Anchor (Elo 1000): pass.');
    expect(renderHtml(d)).toContain('Anchor (Elo 1000): pass.');
  });

  it('RBL-001 lets an explicit anchor win and keeps the ordering of the other bots', () => {
    const records = roundRobin('sk-a', BOTS).concat(roundRobin('sk-b', BOTS));
    const byPass = build(records);
    const byRandom = build(records, { anchor: 'random' });
    expect(byRandom.anchor).toBe('random');
    expect(byRandom.fit.global['random']).toBe(0);
    expect(rank(byRandom)).toEqual(rank(byPass));
    expect(rank(byPass)).toEqual(['top', 'mid', 'random', 'pass']);
  });

  it('RBL-001 keeps random as the default when pass is absent from the games', () => {
    const d = build(roundRobin('sk-a', ['random', 'mid', 'top']));
    expect(d.anchor).toBe('random');
    expect(d.ratingNote).toBeNull();
    expect(renderMarkdown(d)).toContain('Anchor (Elo 1000): random.');
  });

  it('RBL-001 falls back and says why when pass plays only in scenarios that are left out of the rating', () => {
    const good = roundRobin('sk-good', ['random', 'mid', 'top']);
    // pass plays only in a scenario decided by side a, which is left out of the rating.
    const trap = fakeSeries('sk-trap', 'pass', 'random', 20, () => 'a').concat(fakeSeries('sk-trap', 'random', 'pass', 20, () => 'a'));
    const d = build([...good, ...trap]);
    expect(d.anchor).not.toBe('pass');
    expect(d.anchor).not.toBeNull();
    expect(d.ratingNote).toContain('"pass"');
    expect(d.ratingNote).toContain(`"${d.anchor}" is the anchor`);
    expect(renderMarkdown(d)).toContain('WARNING: The anchor "pass" plays only in scenarios that are left out of the rating');
    expect(renderMarkdown(d)).toContain(`Anchor (Elo 1000): ${d.anchor}.`);
  });

  it('RBL-001 states that the Elo numbers are not comparable with random-anchored reports unless the anchor is random', () => {
    const records = roundRobin('sk-a', BOTS);
    const sentence = 'not comparable with reports anchored on random';
    for (const d of [build(records), build(records, { anchor: 'mid' })]) {
      expect(renderMarkdown(d)).toContain(sentence);
      expect(renderHtml(d)).toContain(sentence);
    }
    const random = build(records, { anchor: 'random' });
    expect(renderMarkdown(random)).not.toContain(sentence);
    expect(renderHtml(random)).not.toContain(sentence);
  });
});
