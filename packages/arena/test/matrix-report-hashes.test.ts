import { describe, expect, it } from 'vitest';
import { buildMatrix, cellOf, parseLabels, renderMatrixMarkdown, type MatrixOptions } from '../src/matrixReport';
import { SCENARIOS, attackerOf, bot, game, games } from './fixtures/matrix-records';

// Under the validation pin every Heuristic 2 variant has a new paramsHash (the vector grew from 41 to 47 keys), while the
// records of the previous matrix carry the old ones; random and pass are unchanged.
const RANDOM = bot('random');
const PASS = bot('pass');
const H2_OLD = bot('heuristic2', 'f11ce67d0000');
const H2_NEW = bot('heuristic2', 'a234c8190000');
const T0_OLD = bot('heuristic2', '599b09ff0000');
const T0_NEW = bot('heuristic2', '4d0dae130000');
const V20_OLD = bot('heuristic2-v20', 'ad10148d0000');
const V20_NEW = bot('heuristic2-v20', '23a8d5470000');

const LABELS = 'random=Random,pass=Pass,heuristic2-v20=H2 2.0,f11ce67d|a234c819=H2 2.1,599b09ff|4d0dae13=H2 t0';
const base = (extra: Partial<MatrixOptions> = {}): MatrixOptions => ({ scenarios: SCENARIOS, attackerOf, labels: parseLabels(LABELS), ...extra });
const md = (input: Parameters<typeof buildMatrix>[0], extra: Partial<MatrixOptions> = {}): string => renderMatrixMarkdown(buildMatrix(input, base(extra)));

describe('matrix report: one bot under two paramsHash generations', () => {
  it('[FIX-010] an alias label (ref|ref=name) makes the old and the new hash ONE row and column; an id label names both hashes too', () => {
    const data = buildMatrix(
      { fresh: [...games(H2_NEW, PASS, 8, 2), ...games(T0_NEW, V20_NEW, 5, 5), ...games(V20_NEW, RANDOM, 5, 5)], carried: games(H2_OLD, T0_OLD, 3, 7), baseline: [...games(V20_OLD, PASS, 4, 6), ...games(T0_OLD, PASS, 2, 8)] },
      base(),
    );
    expect(data.bots.map((b) => b.label)).toEqual(['Random', 'Pass', 'H2 2.0', 'H2 2.1', 'H2 t0']);
    const h2 = data.bots.find((b) => b.label === 'H2 2.1');
    expect(h2?.paramsHashes.sort()).toEqual(['a234c8190000', 'f11ce67d0000']);
    expect(data.bots.find((b) => b.label === 'H2 2.0')?.paramsHashes.sort()).toEqual(['23a8d5470000', 'ad10148d0000']);
    const text = renderMatrixMarkdown(data);
    expect(text).toContain('| attacker \\ defender | Random | Pass | H2 2.0 | H2 2.1 | H2 t0 | vs others (pooled) |');
    expect(text.split('\n').filter((l) => /^\| \*\*/.test(l))).toHaveLength(5);
  });

  it('[FIX-010] the same bot with an unlabelled new hash and an old one in the carried records is refused, not shown as two rows', () => {
    const carried = games(H2_OLD, PASS, 3, 7);
    const fresh = games(H2_NEW, PASS, 3, 7);
    expect(() => buildMatrix({ fresh, carried }, base({ labels: parseLabels('random=Random,pass=Pass') }))).toThrow(/neither played nor labelled/);
  });

  it('[FIX-010] a bot only in the previous matrix, unlabelled, while a bot of the same id is played, is refused; one without a counterpart is left out of the comparison', () => {
    const fresh = games(H2_NEW, PASS, 3, 7);
    const baseline = games(H2_OLD, PASS, 3, 7);
    expect(() => buildMatrix({ fresh, baseline }, base({ labels: parseLabels('pass=Pass') }))).toThrow(/previous matrix holds the bot heuristic2@f11ce67d0000/);
    const lonely = games(bot('heuristic', '94331861aaaa'), PASS, 1, 9);
    const data = buildMatrix({ fresh, baseline: [...lonely] }, base());
    expect(data.bots.map((b) => b.label)).not.toContain('heuristic');
  });

  it('[FIX-010] comparison cells match by name: the old rate (old hash) beside the new rate (new hash), with n and the change', () => {
    const baseline = games(H2_OLD, PASS, 6, 4);
    const fresh = games(H2_NEW, PASS, 8, 2);
    const text = md({ fresh, baseline });
    expect(text).toMatch(/\| H2 2\.1 \| Pass \| 60\.0% \(31\.3-83\.2\) n=10 \| 80\.0% \(49\.0-94\.3\) n=10 \| \+20\.0 \| no \|/);
  });

  it('[FIX-010] the per-scenario table takes the "was" numbers from the baseline games of the other hash', () => {
    const fresh = [game(H2_NEW, PASS, 'sA', 'win', { seed: 'x1' }), game(H2_NEW, PASS, 'sA', 'win', { seed: 'x2' })];
    const baseline = [game(H2_OLD, PASS, 'sA', 'win', { seed: 'y1' }), game(H2_OLD, PASS, 'sA', 'loss', { seed: 'y2' })];
    const text = md({ fresh, baseline }, { perScenarioAttackers: ['H2 2.1'] });
    expect(text).toContain('| sA | 2/2 (was 1/2) |');
  });

  it('[FIX-010] replay check: carried games played again are compared; the played record counts, the carried one does not; one deliberate difference is listed', () => {
    const carried = games(H2_OLD, PASS, 6, 4); // seeds g0..g9, g0..g5 won
    const fresh = games(H2_NEW, PASS, 5, 5); // the same games, g5 lost
    const data = buildMatrix({ fresh, carried }, base());
    expect(data.replay).toMatchObject({ replayed: 10, identical: 9 });
    expect(data.replay?.different).toHaveLength(1);
    expect(data.replay?.different[0]).toMatchObject({ scenario: 'sB', seed: 'g5', attacker: 'H2 2.1', defender: 'Pass' });
    const c = cellOf(data, 'H2 2.1', 'Pass');
    expect(c).toMatchObject({ games: 10, wins: 5, carried: 'none' });
    expect(data.counts).toMatchObject({ fresh: 10, carried: 0 });
    const text = renderMatrixMarkdown(data);
    expect(text).toContain('## Replay check of carried cells');
    expect(text).toMatch(/Games replayed: 10; identical: 9; different: 1\./);
    expect(text).toMatch(/\| sB \| g5 \| no \| H2 2\.1 \| Pass \| won by .*\(H2 2\.1\), 0 actions \| won by .*\(Pass\), 0 actions \|/);
    expect(text).toMatch(/REPLAY MISMATCH: 1 of 10/);
    expect(text).not.toContain('†');
  });

  it('[FIX-010] replay check: a different number of actions is a difference too, identical games are not listed', () => {
    const carried = [game(H2_OLD, PASS, 'sA', 'win', { seed: 's1' })];
    const fresh = [{ ...game(H2_NEW, PASS, 'sA', 'win', { seed: 's1' }), steps: 7 }];
    const data = buildMatrix({ fresh, carried }, base());
    expect(data.replay).toMatchObject({ replayed: 1, identical: 0 });
    expect(data.replay?.different).toHaveLength(1);
    const same = buildMatrix({ fresh: [game(H2_NEW, PASS, 'sA', 'win', { seed: 's1' })], carried }, base());
    expect(same.replay).toMatchObject({ replayed: 1, identical: 1 });
    expect(same.replay?.different).toEqual([]);
    expect(renderMatrixMarkdown(same)).not.toMatch(/REPLAY MISMATCH/);
  });

  it('[FIX-010] at most 10 differing games are listed, the rest are counted', () => {
    const carried = games(H2_OLD, PASS, 12, 0);
    const fresh = games(H2_NEW, PASS, 0, 12);
    const text = md({ fresh, carried });
    expect(text).toMatch(/different: 12\./);
    expect(text).toContain('(2 more differing games not listed)');
    expect(text.match(/^\| s[AB] \| g\d+ \| no \| H2 2\.1 \| Pass \|/gm)).toHaveLength(10);
  });

  it('[FIX-010] a cell partly carried over and partly played is marked partly; replayed games count as played', () => {
    const carried = games(H2_OLD, PASS, 6, 4); // g0..g9
    const fresh = games(H2_NEW, PASS, 5, 0); // g0..g4, identical to the carried ones
    const data = buildMatrix({ fresh, carried }, base());
    expect(cellOf(data, 'H2 2.1', 'Pass')).toMatchObject({ games: 10, recorded: 10, carried: 'some' });
    expect(data.counts).toMatchObject({ fresh: 5, carried: 5 });
    expect(data.replay).toMatchObject({ replayed: 5, identical: 5 });
    expect(renderMatrixMarkdown(data)).toContain('‡');
  });

  it('[FIX-010] without carried records there is no replay section; with carried records and no replay it says nothing was compared', () => {
    expect(md({ fresh: games(H2_NEW, PASS, 3, 7) })).not.toContain('Replay check');
    const text = md({ fresh: games(RANDOM, PASS, 3, 7), carried: games(H2_OLD, PASS, 3, 7) });
    expect(text).toMatch(/Games replayed: 0; identical: 0; different: 0\./);
    expect(text).toContain('nothing to compare');
  });

  it('[FIX-010] a game twice in one input (same scenario, seed, mirror, bot names under two hashes) is counted once and the repeat is warned about', () => {
    const fresh = [...games(H2_NEW, PASS, 4, 0), ...games(H2_OLD, PASS, 4, 0)];
    const data = buildMatrix({ fresh }, base());
    expect(cellOf(data, 'H2 2.1', 'Pass')?.games).toBe(4);
    expect(data.warnings.join('\n')).toMatch(/4 played records repeat a game/);
  });

  it('[FIX-010] the mirrored game is another game than the plain one with the same seed', () => {
    const fresh = [game(H2_NEW, PASS, 'sA', 'win', { seed: 's' }), game(H2_NEW, PASS, 'sA', 'win', { seed: 's', mirror: true })];
    expect(cellOf(buildMatrix({ fresh }, base()), 'H2 2.1', 'Pass')?.games).toBe(2);
  });
});

describe('matrix report: incomplete and over-full cells', () => {
  const two = 'random=Random,pass=Pass';

  it('[FIX-010] an incomplete cell is marked with its missing games and the header warns; a labelled pair with no record counts as all missing in the totals', () => {
    const text = md({ fresh: games(RANDOM, PASS, 5, 3) }, { labels: parseLabels(two), gamesPerScenario: 5 });
    expect(text).toContain('50.0% (23.7-76.3) n=10 (2 missing)');
    expect(text).toContain('no games (10 missing)');
    expect(text).toMatch(/INCOMPLETE: 4 of 4 cells hold fewer than the expected 10 games \(32 games missing, 3 cells without any record\)/);
    expect(text).toMatch(/Total: 40 games, 5 wins, 32 failed, 0 capped/);
    expect(text).toMatch(/\| Pass \| Random \| 10 \| 0 \|/);
  });

  it('[FIX-010] a complete matrix has no incomplete warning', () => {
    const fresh = [...games(RANDOM, PASS, 5, 5), ...games(PASS, RANDOM, 0, 10), ...games(RANDOM, RANDOM, 1, 9), ...games(PASS, PASS, 0, 10)];
    const text = md({ fresh }, { labels: parseLabels(two), gamesPerScenario: 5 });
    expect(text).not.toMatch(/INCOMPLETE|OVER-FULL/);
    expect(text).toMatch(/Total: 40 games/);
  });

  it('[FIX-010] more records than expected in a cell is a warning (a mis-pointed directory) and the cell keeps all its records', () => {
    const text = md({ fresh: games(RANDOM, PASS, 7, 5) }, { labels: parseLabels(two), gamesPerScenario: 5 });
    expect(text).toMatch(/OVER-FULL: 1 cells hold more than the expected 10 games \(Random vs Pass: 12\)/);
    expect(text).toContain('n=12');
  });

  it('[FIX-010] the per-scenario attacker-versus-pass table counts the missing games of a scenario in its denominator', () => {
    const fresh = [game(H2_NEW, PASS, 'sA', 'win', { seed: '1' }), game(H2_NEW, PASS, 'sA', 'win', { seed: '2' }), game(H2_NEW, PASS, 'sA', 'loss', { seed: '3' })];
    const baseline = [game(H2_OLD, PASS, 'sA', 'win', { seed: '1' })];
    const text = md({ fresh, baseline }, { gamesPerScenario: 5, perScenarioAttackers: ['H2 2.1'] });
    expect(text).toContain('| sA | 2/5 (2 missing) (was 1/5, 4 missing) |');
    expect(text).toContain('| sB | 0/5 (5 missing) |');
    expect(text).toContain('| all | 2/10 (7 missing) (was 1/10, 9 missing) |');
  });
});

describe('matrix report: the previous-matrix totals and ties between labels', () => {
  it('[FIX-010] the previous-matrix total counts only the games of the baseline, not the pairs with the bots that were not in it', () => {
    // 3 bots, 9 pairs; the baseline has 2 of them: 10 games Random vs Pass and 10 games Pass vs Random (9 lost, 1 capped)
    const baseline = [...games(RANDOM, PASS, 4, 6), ...games(PASS, RANDOM, 0, 9), game(PASS, RANDOM, 'sA', 'capped', { seed: 'cap' })];
    const fresh = [...games(RANDOM, PASS, 4, 6), ...games(H2_NEW, PASS, 5, 5), ...games(PASS, H2_NEW, 0, 10)];
    const text = md({ fresh, baseline }, { labels: parseLabels('random=Random,pass=Pass,f11ce67d|a234c819=H2 2.1'), gamesPerScenario: 5 });
    expect(text).toContain('Previous matrix, counted the same way: 20 games, 0 failed, 1 capped.');
  });

  it('[FIX-010] the same key hit with equal specificity by two DIFFERENT names is an error; two refs of ONE label hitting it are not', () => {
    const fresh = games(H2_NEW, PASS, 3, 7);
    expect(() => buildMatrix({ fresh }, base({ labels: parseLabels('a234=A,a2=B,pass=Pass') }))).toThrow(/ambiguous labels "A" and "B" for heuristic2@a234c8190000: a bot has one name/);
    const data = buildMatrix({ fresh }, base({ labels: parseLabels('a234|a2=A,pass=Pass') }));
    expect(data.bots.map((b) => b.label)).toEqual(['A', 'Pass']);
  });
});
