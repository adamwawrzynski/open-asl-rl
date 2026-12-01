import { describe, expect, it } from 'vitest';
import { wilson } from '../src/rating';
import { buildMatrix, cellOf, parseLabels, renderMatrixMarkdown, type MatrixOptions } from '../src/matrixReport';
import { SCENARIOS, attackerOf, bot, game, games } from './fixtures/matrix-records';

const RANDOM = bot('random');
const PASS = bot('pass');
const H2 = bot('heuristic2', 'f11ce67d0000');
const GEN10 = bot('heuristic2', 'af08e8e90000'); // the same bot id as H2, other parameters
const F1 = bot('heuristic2-f1', '1234abcd0000');
const ALL = [RANDOM, PASS, H2, GEN10, F1];

const base = (extra: Partial<MatrixOptions> = {}): MatrixOptions => ({
  scenarios: SCENARIOS,
  attackerOf,
  labels: parseLabels('random=Random,pass=Pass,f11ce67d=H2 2.1,af08e8e9=H2 gen 10,heuristic2-f1=H2 f1'),
  ...extra,
});

/** Every ordered pair of the bots, `wins` wins of 10 games each (attacker wins grow with the index of the attacker). */
function fullGrid(wins = (a: number, d: number) => (a + d) % 11): ReturnType<typeof games> {
  const out: ReturnType<typeof games> = [];
  ALL.forEach((a, i) => ALL.forEach((d, j) => out.push(...games(a, d, wins(i, j), 10 - wins(i, j)))));
  return out;
}

const md = (fresh: ReturnType<typeof games>, extra: Partial<MatrixOptions> = {}, more: { carried?: ReturnType<typeof games>; baseline?: ReturnType<typeof games> } = {}): string =>
  renderMatrixMarkdown(buildMatrix({ fresh, ...more }, base(extra)));

describe('matrix report: the matrix', () => {
  it('[FIX-010] Matrix includes the new bots: every bot is an attacker row and a defender column, each cell with its game count and interval', () => {
    const text = md(fullGrid());
    const names = ['Random', 'Pass', 'H2 2.1', 'H2 gen 10', 'H2 f1'];
    expect(text).toContain('| attacker \\ defender | Random | Pass | H2 2.1 | H2 gen 10 | H2 f1 |');
    for (const n of names) expect(text).toContain(`| **${n}** |`);
    const rows = text.split('\n').filter((l) => /^\| \*\*/.test(l));
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      const cells = r.split(' | ').slice(1);
      expect(cells.length).toBeGreaterThanOrEqual(5);
      for (const c of cells.slice(0, 5)) expect(c).toMatch(/^\d+\.\d% \(\d+\.\d-\d+\.\d\) n=10( [†‡])?/);
    }
  });

  it('[FIX-010] a bot given by the caller but without a game still has its row and column, marked as having no games', () => {
    const text = md(games(RANDOM, PASS, 3, 7));
    expect(text).toContain('| **H2 f1** | no games |');
    expect(text).toMatch(/\| attacker \\ defender \| Random \| Pass \| H2 2\.1 \| H2 gen 10 \| H2 f1 \|/);
  });

  it('[FIX-010] the Wilson 95% interval of 8 wins in 10 games is 49.0 to 94.3 percent, of 0 in 10 is 0.0 to 27.8 (the shared wilson function)', () => {
    const text = md([...games(RANDOM, PASS, 8, 2), ...games(PASS, RANDOM, 0, 10)]);
    expect(text).toContain('80.0% (49.0-94.3) n=10');
    expect(text).toContain('0.0% (0.0-27.8) n=10');
    const w = wilson(8, 10);
    expect(w.lo).toBeCloseTo(0.4902, 3);
    expect(w.hi).toBeCloseTo(0.9433, 3);
  });

  it('[FIX-010] the same bot id with different paramsHash is two rows, and the games of one never count for the other', () => {
    const text = md([...games(H2, PASS, 9, 1), ...games(GEN10, PASS, 2, 8)]);
    expect(text).toMatch(/\| \*\*H2 2\.1\*\* \|.*90\.0% /);
    expect(text).toMatch(/\| \*\*H2 gen 10\*\* \|.*20\.0% /);
    const data = buildMatrix({ fresh: [...games(H2, PASS, 9, 1), ...games(GEN10, PASS, 2, 8)] }, base());
    expect(cellOf(data, 'H2 2.1', 'Pass')?.wins).toBe(9);
    expect(cellOf(data, 'H2 gen 10', 'Pass')?.wins).toBe(2);
  });

  it('[FIX-010] unlabelled bots are named by their id, or by id@hash when the id repeats', () => {
    const data = buildMatrix({ fresh: [...games(H2, PASS, 1, 9), ...games(GEN10, PASS, 1, 9)] }, base({ labels: [] }));
    const labels = data.bots.map((b) => b.label);
    expect(labels).toContain('pass');
    expect(labels).toContain('heuristic2@f11ce67d');
    expect(labels).toContain('heuristic2@af08e8e9');
  });

  it('[FIX-010] a label given by an id applies to all its hashes, a hash label wins over it, an ambiguous hash prefix is refused', () => {
    const fresh = [...games(H2, PASS, 1, 9), ...games(GEN10, PASS, 1, 9)];
    const data = buildMatrix({ fresh }, base({ labels: parseLabels('heuristic2=H2,af08=H2 gen 10,pass=Pass') }));
    expect(data.bots.map((b) => b.label)).toEqual(['H2', 'H2 gen 10', 'Pass']);
    // random and pass share the hash of the empty parameter list in real runs
    const shared = [...games(bot('random', 'aaaa1111'), bot('pass', 'aaaa1111'), 1, 9)];
    expect(() => buildMatrix({ fresh: shared }, base({ labels: parseLabels('aaaa=Empty') }))).toThrow(/ambiguous/i);
    expect(() => buildMatrix({ fresh: shared }, base({ labels: parseLabels('random:aaaa=Random,pass:aaaa=Pass') }))).not.toThrow();
  });

  it('[FIX-010] rows and columns follow the order of the labels; the output is deterministic and independent of the order of the records', () => {
    const fresh = fullGrid();
    const a = md(fresh);
    expect(md(fresh)).toBe(a);
    expect(md([...fresh].reverse())).toBe(a);
    expect(md([...fresh.slice(7), ...fresh.slice(0, 7)])).toBe(a);
  });

  it('[FIX-010] records of scenarios outside the rated list are ignored and counted', () => {
    const outside = game(RANDOM, PASS, 'sA', 'win', { seed: 'x' });
    const data = buildMatrix({ fresh: [...games(RANDOM, PASS, 1, 1), outside] }, base({ scenarios: ['sB'] }));
    expect(data.ignored).toBeGreaterThan(0);
    expect(cellOf(data, 'Random', 'Pass')?.games).toBe(1);
  });

  it('[FIX-010] the same game (record key) in two inputs is counted once', () => {
    const g = games(RANDOM, PASS, 2, 0);
    const data = buildMatrix({ fresh: [...g, ...g] }, base());
    expect(cellOf(data, 'Random', 'Pass')?.games).toBe(2);
  });
});

describe('matrix report: failed, capped and no-result games', () => {
  it('[FIX-010] capped, draw and no-result games stay in the denominator; failed and capped are counted per cell and in total', () => {
    const fresh = [
      ...games(RANDOM, PASS, 4, 2),
      game(RANDOM, PASS, 'sA', 'capped', { seed: 'c1' }),
      game(RANDOM, PASS, 'sB', 'capped', { seed: 'c2' }),
      game(RANDOM, PASS, 'sA', 'noresult', { seed: 'n1' }),
      game(RANDOM, PASS, 'sB', 'draw', { seed: 'd1' }),
      ...games(PASS, RANDOM, 0, 3),
    ];
    const data = buildMatrix({ fresh }, base());
    const c = cellOf(data, 'Random', 'Pass');
    expect(c).toMatchObject({ wins: 4, games: 10, capped: 2, noResult: 1, draws: 1 });
    expect(c?.p).toBeCloseTo(0.4, 10);
    const text = renderMatrixMarkdown(data);
    expect(text).toContain('40.0% (16.8-68.7) n=10'); // 4 of 10, the 4 non-wins included
    expect(text).toMatch(/\| Random \| Pass \| 1 \| 2 \|/); // failed (no result), capped
    expect(text).toMatch(/Total: 13 games, 4 wins, 1 failed, 2 capped/);
  });

  it('[FIX-010] games missing against the expected count per cell are failed games and keep their place in the denominator', () => {
    const data = buildMatrix({ fresh: games(RANDOM, PASS, 5, 3) }, base({ gamesPerScenario: 5 }));
    const c = cellOf(data, 'Random', 'Pass');
    expect(c).toMatchObject({ wins: 5, games: 10, missing: 2 });
    const text = renderMatrixMarkdown(data);
    expect(text).toContain('50.0% (23.7-76.3) n=10');
    expect(text).toMatch(/\| Random \| Pass \| 2 \| 0 \|/);
  });

  it('[FIX-010] with no failed or capped game the report says so', () => {
    expect(md(games(RANDOM, PASS, 5, 5))).toMatch(/No failed and no capped game in any cell\./);
  });
});

describe('matrix report: carried-over cells and the comparison with the previous matrix', () => {
  const fresh = [...games(H2, F1, 6, 4), ...games(F1, H2, 3, 7)];
  const carried = [...games(RANDOM, PASS, 2, 8), ...games(H2, PASS, 7, 3)];

  it('[FIX-010] a cell played from the carried-over records is marked carried over, a played one is not', () => {
    const data = buildMatrix({ fresh, carried }, base());
    expect(cellOf(data, 'Random', 'Pass')?.carried).toBe('all');
    expect(cellOf(data, 'H2 2.1', 'H2 f1')?.carried).toBe('none');
    const text = renderMatrixMarkdown(data);
    expect(text).toMatch(/\| \*\*Random\*\* \|[^|]*\| 20\.0% \(5\.7-51\.0\) n=10 † \|/);
    expect(text).toMatch(/† carried over from the previous matrix/);
    expect(text).not.toMatch(/60\.0% \([^|]*\) n=10 †/); // the played cell 6/10 carries no mark
  });

  it('[FIX-010] a cell with games from both kinds of input is marked as partly carried over', () => {
    const data = buildMatrix({ fresh: games(RANDOM, PASS, 1, 1), carried: games(RANDOM, PASS, 0, 0).concat([game(RANDOM, PASS, 'sA', 'win', { seed: 'only-carried' })]) }, base());
    expect(cellOf(data, 'Random', 'Pass')?.carried).toBe('some');
    expect(renderMatrixMarkdown(data)).toContain('‡');
  });

  it('[FIX-010] Comparison with the previous matrix: old and new rate side by side with the change in percentage points, for the cells that exist in both', () => {
    const baseline = [...games(H2, PASS, 6, 4), ...games(RANDOM, PASS, 2, 8)];
    const text = md(fresh, {}, { carried, baseline });
    expect(text).toMatch(/\| H2 2\.1 \| Pass \| 60\.0% \(31\.3-83\.2\) n=10 \| 70\.0% \(39\.7-89\.2\) n=10 \| \+10\.0 \| yes \|/);
    expect(text).toMatch(/\| Random \| Pass \| 20\.0% \(5\.7-51\.0\) n=10 \| 20\.0% \(5\.7-51\.0\) n=10 \| 0\.0 \| yes \|/);
    // a cell of a new bot has no previous value and is not in the table
    expect(text).not.toMatch(/\| H2 2\.1 \| H2 f1 \| .*n=10 \| .*n=10 \| [+-]/);
    expect(text).toMatch(/Cells without a previous value[^\n]*: 2\./);
  });

  it('[FIX-010] a negative change carries its minus sign; played cells are marked "no" in the carried column', () => {
    const baseline = games(H2, F1, 8, 2).map((r) => ({ ...r, key: 'old-' + r.key }));
    const text = md(fresh, {}, { baseline });
    expect(text).toMatch(/\| H2 2\.1 \| H2 f1 \| 80\.0% \(49\.0-94\.3\) n=10 \| 60\.0% \(31\.3-83\.2\) n=10 \| -20\.0 \| no \|/);
  });

  it('[FIX-010] without a baseline the report has no comparison section', () => {
    expect(md(fresh)).not.toMatch(/Change against the previous matrix/);
  });

  it('[FIX-010] the baseline is counted by the same rule (capped games stay in the denominator)', () => {
    const baseline = [...games(H2, PASS, 4, 2), game(H2, PASS, 'sA', 'capped', { seed: 'cap' })];
    const text = md(games(H2, PASS, 5, 5), {}, { baseline });
    expect(text).toMatch(/\| H2 2\.1 \| Pass \| 57\.1% \([^|]*\) n=7 \| 50\.0% \([^|]*\) n=10 \|/);
  });
});

describe('matrix report: attacker versus pass per scenario', () => {
  it('[FIX-010] a row per scenario, the earlier numbers beside the new ones, for the chosen attackers', () => {
    const fresh = [
      game(H2, PASS, 'sA', 'win', { seed: '1' }), game(H2, PASS, 'sA', 'win', { seed: '2' }), game(H2, PASS, 'sA', 'loss', { seed: '3' }),
      game(H2, PASS, 'sB', 'win', { seed: '4' }), game(H2, PASS, 'sB', 'loss', { seed: '5' }),
      game(GEN10, PASS, 'sA', 'win', { seed: '6' }),
    ];
    const baseline = [game(H2, PASS, 'sA', 'win', { seed: 'o1' }), game(H2, PASS, 'sA', 'loss', { seed: 'o2' })];
    const text = md(fresh, { perScenarioAttackers: ['H2 2.1', 'H2 gen 10'] }, { baseline });
    expect(text).toContain('| scenario | H2 2.1 | H2 gen 10 |');
    expect(text).toContain('| sA | 2/3 (was 1/2) | 1/1 |');
    expect(text).toContain('| sB | 1/2 | no games |');
    expect(text).toMatch(/\| all \| 3\/5 \(was 1\/2\) \| 1\/1 \|/);
  });

  it('[FIX-010] the attacker-versus-pass table defaults to every bot except pass and counts a capped game in the denominator', () => {
    const fresh = [game(H2, PASS, 'sA', 'win', { seed: '1' }), game(H2, PASS, 'sA', 'capped', { seed: '2' })];
    const text = md(fresh);
    expect(text).toMatch(/\| sA \|[^\n]*1\/2/);
    expect(text).not.toMatch(/\| scenario \|[^\n]*\| Pass \|/);
  });
});

describe('matrix report: refusals', () => {
  it('[FIX-010] refuses records of different LOS modes in one report', () => {
    const fresh = [game(RANDOM, PASS, 'sA', 'win', { los: 'grid', seed: '1' }), game(RANDOM, PASS, 'sA', 'win', { los: 'pixel', seed: '2' })];
    expect(() => buildMatrix({ fresh }, base())).toThrow(/mixed modes.*los/);
  });

  it('[FIX-010] refuses two rules versions of one scenario, also between the played, carried-over and baseline records, but not one version per scenario', () => {
    const a = game(RANDOM, PASS, 'sA', 'win', { rulesVersion: 'r1', seed: '1' });
    const b = game(RANDOM, PASS, 'sA', 'win', { rulesVersion: 'r2', seed: '2' });
    expect(() => buildMatrix({ fresh: [a, b] }, base())).toThrow(/mixed modes.*rulesVersion/);
    expect(() => buildMatrix({ fresh: [a], carried: [b] }, base())).toThrow(/mixed modes/);
    expect(() => buildMatrix({ fresh: [a], baseline: [b] }, base())).toThrow(/mixed modes/);
    const c = game(RANDOM, PASS, 'sB', 'win', { rulesVersion: 'r2', seed: '3' });
    expect(() => buildMatrix({ fresh: [a, c] }, base())).not.toThrow();
  });

  it('[FIX-010] refuses a record whose scenario has no known attacker side, and a record without that side', () => {
    const odd = game(RANDOM, PASS, 'sA', 'win', { seed: '1' });
    expect(() => buildMatrix({ fresh: [odd] }, base({ attackerOf: () => undefined }))).toThrow(/attacker/);
    expect(() => buildMatrix({ fresh: [odd] }, base({ attackerOf: () => 'zz' }))).toThrow(/side/);
  });

  it('[FIX-010] refuses an empty input, and malformed or duplicated labels', () => {
    expect(() => buildMatrix({ fresh: [] }, base())).toThrow(/no records/i);
    expect(() => parseLabels('novalue')).toThrow(/label/i);
    expect(() => parseLabels('a=')).toThrow(/label/i);
    expect(() => parseLabels('a=X,b=X')).toThrow(/duplicate/i);
  });
});

describe('matrix report: the header', () => {
  it('[FIX-010] names the inputs, the LOS mode, the engine commits and the counting rule', () => {
    const fresh = [game(RANDOM, PASS, 'sA', 'win', { seed: '1', engineCommit: 'dcfe6e0aaaa' })];
    const carried = [game(PASS, RANDOM, 'sA', 'loss', { seed: '2', engineCommit: '53dda1fbbbb' })];
    const text = md(fresh, { inputs: { fresh: ['runs/new'], carried: ['runs/old'], baseline: ['runs/old'] } }, { carried, baseline: carried.map((r) => ({ ...r, key: 'b' + r.key })) });
    expect(text).toMatch(/^# /);
    expect(text).toContain('grid');
    expect(text).toContain('dcfe6e0aaaa');
    expect(text).toContain('53dda1fbbbb');
    expect(text).toContain('runs/new');
    expect(text).toContain('runs/old');
    expect(text).toMatch(/denominators/);
  });
});
