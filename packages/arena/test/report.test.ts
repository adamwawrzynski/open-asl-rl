import { describe, expect, it } from 'vitest';
import { buildManifest } from '../src/manifest';
import { wilson } from '../src/rating';
import {
  MIN_FLAG_GAMES,
  R1_MIN_EASY_DECIDED,
  buildLeaderboard,
  renderHtml,
  renderMarkdown,
  type LeaderboardData,
  type LeaderboardOptions,
} from '../src/report';
import { R1_SCENARIOS } from '../src/tasks';
import { fakeRecord, fakeSeries } from './fixtures';

const RESAMPLES = 3;
const build = (records: ReturnType<typeof fakeSeries>, opts: LeaderboardOptions = {}): LeaderboardData =>
  buildLeaderboard(records, { resamples: RESAMPLES, ...opts });

/**
 * Scenario where side `b` is the hard side: in random-vs-random `b` loses 80% of the games. Heuristic then wins
 * against random on both sides when `heuristicWins` is true, and loses on side `b` (and wins on side `a`) otherwise.
 */
function r1Records(heuristicBeatsHardSide: boolean) {
  return R1_SCENARIOS.flatMap((scenarioId) => [
    ...fakeSeries(scenarioId, 'random', 'random', 100, (i) => (i % 5 === 0 ? 'b' : 'a')),
    ...fakeSeries(scenarioId, 'heuristic', 'random', 100, () => 'a'),
    ...fakeSeries(scenarioId, 'random', 'heuristic', 100, () => (heuristicBeatsHardSide ? 'b' : 'a')),
  ]);
}

describe('buildLeaderboard', () => {
  it('counts wins per cell with Wilson intervals', () => {
    const records = [
      ...fakeSeries('sk-s7', 'heuristic', 'random', 10, (i) => (i < 7 ? 'a' : 'b')),
      ...fakeSeries('sk-s7', 'random', 'heuristic', 4, () => 'b'),
    ];
    const d = build(records);
    expect(d.games).toBe(14);
    expect(d.capped).toBe(0);
    expect(d.matrix).toHaveLength(2);
    const cell = d.matrix.find((c) => c.sideA === 'a' && c.botA === 'heuristic');
    expect(cell).toMatchObject({ scenarioId: 'sk-s7', botB: 'random', sideB: 'b', games: 10, winsA: 7 });
    expect(cell?.wilson).toEqual(wilson(7, 10));
    // The opposite side assignment is a separate cell, canonically ordered (heuristic first): heuristic won all 4.
    const other = d.matrix.find((c) => c.sideA === 'b');
    expect(other).toMatchObject({ botA: 'heuristic', botB: 'random', sideB: 'a', games: 4, winsA: 4 });
  });

  it('keeps capped and result-less games out of the rating but counts them', () => {
    const decided = fakeSeries('sk-s7', 'heuristic', 'random', 20, (i) => (i % 4 === 0 ? 'b' : 'a'));
    const undecided = [
      fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'heuristic', b: 'random' }, capped: true }),
      fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'heuristic', b: 'random' }, noResult: true }),
      fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'heuristic', b: 'random' }, winner: null }),
    ];
    const base = build(decided);
    const withUndecided = build([...decided, ...undecided]);
    expect(withUndecided.capped).toBe(3);
    expect(withUndecided.games).toBe(23);
    expect(withUndecided.matrix.reduce((s, c) => s + c.games, 0)).toBe(20);
    expect(withUndecided.fit.global).toEqual(base.fit.global);
    expect(base.capped).toBe(0);
  });

  it('throws on mixed los or rules versions unless allowMixed', () => {
    const a = fakeSeries('sk-s7', 'heuristic', 'random', 4, () => 'a', { los: 'grid' });
    const b = fakeSeries('sk-s7', 'heuristic', 'random', 4, () => 'a', { los: 'pixel' });
    expect(() => build([...a, ...b])).toThrow(/mixed modes/);
    const c = fakeSeries('sk-s7', 'heuristic', 'random', 4, () => 'a', { rulesVersion: 'rules-2' });
    expect(() => build([...a, ...c])).toThrow(/mixed modes/);
    const d = build([...a, ...b], { allowMixed: true });
    expect(d.los).toEqual(['grid', 'pixel']);
    expect(build([...a, ...c], { allowMixed: true }).rulesVersions).toEqual(['rules-1', 'rules-2']);
  });

  it('accepts scenarios of different rulesets, each under its own rules version', () => {
    const a = fakeSeries('sk-s7', 'heuristic', 'random', 4, () => 'a', { rulesVersion: 'rules-1' });
    const b = fakeSeries('lma-6', 'heuristic', 'random', 4, () => 'a', { rulesVersion: 'rules-2' });
    expect(build([...a, ...b]).rulesVersions).toEqual(['rules-1', 'rules-2']);
    const again = fakeSeries('lma-6', 'heuristic', 'random', 4, () => 'a', { rulesVersion: 'rules-3' });
    expect(() => build([...a, ...b, ...again])).toThrow(/several per scenario: lma-6/);
  });

  it('lists runs, bots and mean progress per scenario and side', () => {
    const records = [
      fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'heuristic', b: 'random' }, winner: 'a', progress: { a: 0.8, b: 0 } }),
      fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'heuristic', b: 'random' }, winner: 'a', progress: { a: 0.4, b: 0.2 } }),
    ];
    const d = build(records);
    expect(d.runs.map((r) => r.id)).toEqual(['run-fake']);
    expect(d.bots.map((b) => b.id).sort()).toEqual(['heuristic', 'random']);
    expect(d.progress['sk-s7']?.['a']).toBeCloseTo(0.6, 10);
    expect(d.progress['sk-s7']?.['b']).toBeCloseTo(0.1, 10);
  });

  it('handles no records and records without the default anchor', () => {
    const empty = build([]);
    expect(empty.games).toBe(0);
    expect(empty.r1).toBeNull();
    expect(empty.fit.diagnostics.converged).toBe(true);
    const noRandom = build(fakeSeries('sk-s7', 'alpha', 'beta', 6, (i) => (i < 4 ? 'a' : 'b')));
    expect(Object.keys(noRandom.fit.global).sort()).toEqual(['alpha', 'beta']);
    expect(noRandom.anchor).toBe('alpha');
    expect(renderMarkdown(noRandom)).toContain('Anchor (Elo 1000): alpha');
    expect(noRandom.r1).toBeNull();
  });
});

describe('R1 verdict', () => {
  it('passes when heuristic always beats random on all 10 scenarios', () => {
    const d = build(r1Records(true));
    expect(d.r1).not.toBeNull();
    expect(d.r1?.rows).toHaveLength(10);
    expect(d.r1?.rows.every((r) => r.hardSide === 'b' && r.easySide === 'a')).toBe(true);
    expect(d.r1?.hardPass).toBe(10);
    expect(d.r1?.easyPass).toBe(10);
    expect(d.r1?.pass).toBe(true);
    expect(d.r1?.rows[0]?.hard).toMatchObject({ wins: 100, n: 100 });
    expect(d.r1?.rows[0]?.easy).toMatchObject({ losses: 0, n: 100 });
  });

  it('fails when heuristic loses as the hard side', () => {
    const d = build(r1Records(false));
    expect(d.r1?.pass).toBe(false);
    expect(d.r1?.hardPass).toBeLessThan(7);
    expect(d.r1?.easyPass).toBe(10);
  });

  it('is not evaluated without a heuristic bot or without heuristic-vs-random games', () => {
    expect(build(fakeSeries('sk-s7', 'random', 'random', 10, () => 'a')).r1).toBeNull();
    // Heuristic vs random only outside the R1 scenarios.
    expect(build(fakeSeries('not-r1', 'heuristic', 'random', 10, () => 'a')).r1).toBeNull();
  });

  it('treats both sides as hard when random-vs-random is balanced', () => {
    const records = R1_SCENARIOS.flatMap((scenarioId) => [
      ...fakeSeries(scenarioId, 'random', 'random', 100, (i) => (i % 2 === 0 ? 'a' : 'b')),
      ...fakeSeries(scenarioId, 'heuristic', 'random', 100, () => 'a'),
      ...fakeSeries(scenarioId, 'random', 'heuristic', 100, () => 'b'),
    ]);
    const row = build(records).r1?.rows[0];
    expect(row?.hardSide).toBeNull();
    expect(row?.easySide).toBeNull();
    expect(row?.hard).toMatchObject({ wins: 100, n: 100 });
    expect(row?.easy).toBeNull();
  });

  it('is INCOMPLETE, not FAIL, when R1 scenarios have no games', () => {
    const records = R1_SCENARIOS.slice(0, 5).flatMap((scenarioId) => [
      ...fakeSeries(scenarioId, 'random', 'random', 100, (i) => (i % 5 === 0 ? 'b' : 'a')),
      ...fakeSeries(scenarioId, 'heuristic', 'random', 100, () => 'a'),
      ...fakeSeries(scenarioId, 'random', 'heuristic', 100, () => 'b'),
    ]);
    const r1 = build(records).r1;
    expect(r1?.hardPass).toBe(5);
    expect(r1?.easyPass).toBe(5);
    expect(r1?.state).toBe('INCOMPLETE');
    expect(r1?.pass).toBe(false);
    expect(r1?.reasons.join(' ')).toContain(R1_SCENARIOS[5]);
    expect(r1?.rows.filter((r) => r.games === 0)).toHaveLength(5);
    expect(renderMarkdown(build(records))).toContain('R1 verdict: INCOMPLETE');
  });
});

/**
 * Ten R1 scenarios. In each, side b is hard (random loses 100 of 100 random-vs-random games on it unless `hardWon`
 * says some pairing wins it); the heuristic plays `easyN` games on the easy side a against random and wins them all.
 */
function r1Set(o: { easyN?: number; hardWon?: (id: string) => boolean } = {}) {
  const easyN = o.easyN ?? 100;
  return R1_SCENARIOS.flatMap((id) => {
    const won = o.hardWon?.(id) ?? true;
    return [
      ...fakeSeries(id, 'random', 'random', 100, (i) => (won && i % 5 === 0 ? 'b' : 'a')),
      ...fakeSeries(id, 'heuristic', 'random', easyN, () => 'a'),
      ...fakeSeries(id, 'random', 'heuristic', 100, () => (won ? 'b' : 'a')),
    ];
  });
}

describe('R1 states', () => {
  it('PASS and FAIL judge the bot once the data can', () => {
    expect(build(r1Set()).r1?.state).toBe('PASS');
    expect(build(r1Records(false)).r1?.state).toBe('FAIL');
    expect(build(r1Set()).r1?.reasons).toEqual([]);
  });

  it('is UNDERPOWERED when an easy side has fewer than 35 decided games, and the boundary is exact', () => {
    expect(wilson(0, R1_MIN_EASY_DECIDED).hi).toBeLessThanOrEqual(0.1);
    expect(wilson(0, R1_MIN_EASY_DECIDED - 1).hi).toBeGreaterThan(0.1);
    const at34 = build(r1Set({ easyN: R1_MIN_EASY_DECIDED - 1 })).r1;
    expect(at34?.state).toBe('UNDERPOWERED');
    expect(at34?.reasons.join(' ')).toContain('34');
    expect(build(r1Set({ easyN: R1_MIN_EASY_DECIDED })).r1?.state).toBe('PASS');
  });

  it('is INCONCLUSIVE when fewer than 7 scenarios have a hard side that anyone wins', () => {
    const six = new Set(R1_SCENARIOS.slice(0, 6));
    const r1 = build(r1Set({ hardWon: (id) => six.has(id) })).r1;
    expect(r1?.state).toBe('INCONCLUSIVE');
    expect(r1?.feasibleRows).toBe(6);
    expect(r1?.pass).toBe(false);
    expect(r1?.rows.filter((r) => !r.feasible)).toHaveLength(4);
    expect(r1?.rows.find((r) => !r.feasible)?.hardSideWon).toEqual({ wins: 0, n: 300 });
    const seven = new Set(R1_SCENARIOS.slice(0, 7));
    expect(build(r1Set({ hardWon: (id) => seven.has(id) })).r1?.state).not.toBe('INCONCLUSIVE');
  });

  it('shows the feasibility of the hard side per row, counting self-play and every pairing', () => {
    const id = R1_SCENARIOS[0] as string;
    // Only a self-play game ever wins the hard side b.
    const records = [
      ...fakeSeries(id, 'random', 'random', 100, () => 'a'),
      ...fakeSeries(id, 'heuristic', 'heuristic', 40, (i) => (i === 0 ? 'b' : 'a')),
      ...fakeSeries(id, 'heuristic', 'random', 40, () => 'a'),
    ];
    const d = build(records);
    const row = d.r1?.rows[0];
    expect(row?.hardSide).toBe('b');
    expect(row?.hardSideWon).toEqual({ wins: 1, n: 180 });
    expect(row?.feasible).toBe(true);
    const md = renderMarkdown(d);
    expect(md).toContain('Hard side won by any pairing');
    expect(md).toContain('yes: 1/180');
  });

  it('puts INCOMPLETE before UNDERPOWERED before INCONCLUSIVE and lists every reason', () => {
    const records = R1_SCENARIOS.slice(0, 5).flatMap((id) => [
      ...fakeSeries(id, 'random', 'random', 100, () => 'a'),
      ...fakeSeries(id, 'heuristic', 'random', 10, () => 'a'),
    ]);
    const r1 = build(records).r1;
    expect(r1?.state).toBe('INCOMPLETE');
    expect(r1?.reasons).toHaveLength(3);
    const md = renderMarkdown(build(records));
    expect(md).toContain('Why INCOMPLETE');
    expect(md).toContain('UNDERPOWERED (a scenario with an easy side has fewer than 35');
  });
});

describe('renderMarkdown', () => {
  it('has Rating, Head to head and R1 sections with the scenario ids', () => {
    const md = renderMarkdown(build(r1Records(true)));
    expect(md).toContain('## Rating');
    expect(md).toContain('## Head to head');
    expect(md).toContain('## R1 verdict');
    for (const id of R1_SCENARIOS) expect(md).toContain(id);
    expect(md).toContain('PASS');
    expect(md).toContain('informational');
    // These records are perfectly separated (the heuristic wins every game), so the prior warning is expected; the fit itself converged.
    expect(md).not.toContain('did not converge');
  });

  it('states when R1 could not be evaluated and shows FAIL on failure', () => {
    const md = renderMarkdown(build(fakeSeries('sk-s7', 'alpha', 'beta', 6, () => 'a')));
    expect(md).toContain('## R1 verdict');
    expect(md).toContain('not evaluated');
    expect(renderMarkdown(build(r1Records(false)))).toContain('FAIL');
  });

  it('prints a visible warning when the fit did not converge', () => {
    const d = build(fakeSeries('sk-s7', 'heuristic', 'random', 6, () => 'a'));
    const bad: LeaderboardData = { ...d, fit: { ...d.fit, diagnostics: { converged: false, iterations: 3000, gradNorm: 0.5 } } };
    expect(renderMarkdown(bad)).toContain('WARNING');
    expect(renderHtml(bad)).toContain('WARNING');
  });
});

describe('renderHtml', () => {
  it('contains a table and no raw script tags', () => {
    const html = renderHtml(build(r1Records(true)));
    expect(html).toContain('<table');
    expect(html).not.toContain('<script');
    expect(html).toContain('R1 verdict');
  });

  it('escapes bot names and ids', () => {
    const evil = '<script>alert("x")</script>';
    const records = fakeSeries('sk-s7', evil, 'random', 6, (i) => (i < 4 ? 'a' : 'b'), { names: { [evil]: '<b>&"\'' } });
    const d = build(records);
    const html = renderHtml(d);
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<b>&"');
    expect(html).toContain('&lt;b&gt;&amp;&quot;&#39;');
  });
});

const VARIANT_A = { version: '1', paramsHash: 'aaaaaaaa1111', params: { aggression: 0.2 } };
const VARIANT_B = { version: '1', paramsHash: 'bbbbbbbb2222', params: { aggression: 0.9 } };
const KEY_A = 'heuristic@1#aaaaaaaa';
const KEY_B = 'heuristic@1#bbbbbbbb';

function variantSeries(scenarioId: string, spec: typeof VARIANT_A, n: number, heuristicWins: (i: number) => boolean) {
  return fakeSeries(scenarioId, 'heuristic', 'random', n, (i) => (heuristicWins(i) ? 'a' : 'b'), { specs: { a: spec } });
}

describe('bot variants', () => {
  it('keys several variants of an id separately and a single variant by its plain id', () => {
    const records = [
      ...variantSeries('sk-s7', VARIANT_A, 20, (i) => i < 18),
      ...variantSeries('sk-s7', VARIANT_B, 20, (i) => i < 4),
    ];
    const d = build(records);
    expect(d.bots.map((b) => b.key)).toEqual([KEY_A, KEY_B, 'random']);
    expect(d.bots.find((b) => b.key === KEY_A)?.params).toEqual({ aggression: 0.2 });
    expect(Object.keys(d.fit.global).sort()).toEqual([KEY_A, KEY_B, 'random']);
    expect(d.fit.global[KEY_A]).toBeGreaterThan(d.fit.global[KEY_B] ?? Infinity);
    // Games are not pooled across variants.
    expect(d.matrix.map((c) => [c.botA, c.games, c.winsA])).toEqual([
      [KEY_A, 20, 18],
      [KEY_B, 20, 4],
    ]);
    const md = renderMarkdown(d);
    expect(md).toContain(KEY_A);
    expect(md).toContain(KEY_B);
    expect(md).toContain('{"aggression":0.2}');
    expect(md).toContain('{"aggression":0.9}');
    expect(renderHtml(d)).toContain('{&quot;aggression&quot;:0.9}');
  });

  it('skips R1 with a visible note when several heuristic variants occur and no r1Bot is given', () => {
    const records = [...variantSeries('sk-s7', VARIANT_A, 20, () => true), ...variantSeries('sk-s7', VARIANT_B, 20, () => true)];
    const d = build(records);
    expect(d.r1).toBeNull();
    expect(d.r1Note).toContain('R1 skipped');
    expect(renderMarkdown(d)).toContain('R1 skipped: several heuristic variants');
    expect(() => build(records, { r1Bot: 'nope' })).toThrow(/r1Bot/);
  });

  it('evaluates R1 for the chosen variant only', () => {
    const records = R1_SCENARIOS.flatMap((id) => [
      ...fakeSeries(id, 'random', 'random', 100, (i) => (i % 5 === 0 ? 'b' : 'a')),
      // Variant A wins everywhere (both sides); variant B always loses on the hard side b.
      ...fakeSeries(id, 'heuristic', 'random', 50, () => 'a', { specs: { a: VARIANT_A } }),
      ...fakeSeries(id, 'random', 'heuristic', 50, () => 'b', { specs: { b: VARIANT_A } }),
      ...fakeSeries(id, 'heuristic', 'random', 50, () => 'a', { specs: { a: VARIANT_B } }),
      ...fakeSeries(id, 'random', 'heuristic', 50, () => 'a', { specs: { b: VARIANT_B } }),
    ]);
    const a = build(records, { r1Bot: KEY_A });
    expect(a.r1?.pass).toBe(true);
    expect(a.r1?.rows[0]?.hard).toMatchObject({ wins: 50, n: 50 });
    expect(a.r1Bot).toBe(KEY_A);
    const b = build(records, { r1Bot: KEY_B });
    expect(b.r1?.pass).toBe(false);
    expect(b.r1?.hardPass).toBe(0);
  });

  it('refuses an ambiguous anchor id', () => {
    const records = [
      ...fakeSeries('sk-s7', 'heuristic', 'random', 6, (i) => (i % 2 === 0 ? 'a' : 'b'), { specs: { b: { paramsHash: 'r1r1r1r1' } } }),
      ...fakeSeries('sk-s7', 'heuristic', 'random', 6, (i) => (i % 2 === 0 ? 'a' : 'b'), { specs: { b: { paramsHash: 'r2r2r2r2' } } }),
    ];
    expect(() => build(records)).toThrow(/ambiguous anchor/);
    expect(build(records, { anchor: 'random@1#r1r1r1r1' }).anchor).toBe('random@1#r1r1r1r1');
  });
});

describe('anchor', () => {
  it('throws for an explicit anchor that does not occur', () => {
    const records = fakeSeries('sk-s7', 'alpha', 'beta', 6, () => 'a');
    expect(() => build(records, { anchor: 'gamma' })).toThrow(/anchor "gamma"/);
    expect(build(records, { anchor: 'beta' }).fit.global['beta']).toBe(0);
  });
});

describe('R1 details', () => {
  it('measures easy-side losses over decided games and reports undecided ones separately', () => {
    const id = R1_SCENARIOS[0] as string;
    const records = [
      ...fakeSeries(id, 'random', 'random', 100, (i) => (i % 5 === 0 ? 'b' : 'a')),
      ...fakeSeries(id, 'heuristic', 'random', 30, () => 'a'),
      ...fakeSeries(id, 'heuristic', 'random', 5, () => 'a', { capped: true }),
    ];
    const row = build(records).r1?.rows[0];
    expect(row?.hardSide).toBe('b');
    expect(row?.easy).toMatchObject({ losses: 0, n: 30, undecided: 5 });
    expect(renderMarkdown(build(records))).toContain('5 undecided');
  });

  it('needs enough decided random-vs-random games to name a hard side', () => {
    const id = R1_SCENARIOS[0] as string;
    const records = [
      ...fakeSeries(id, 'random', 'random', 10, () => 'a'),
      ...fakeSeries(id, 'heuristic', 'random', 30, () => 'a'),
    ];
    expect(build(records).r1?.rows[0]).toMatchObject({ hardSide: null, easySide: null, easy: null });
  });

  it('renders n/a for the easy check of balanced scenarios', () => {
    const records = R1_SCENARIOS.flatMap((id) => [
      ...fakeSeries(id, 'random', 'random', 100, (i) => (i % 2 === 0 ? 'a' : 'b')),
      ...fakeSeries(id, 'heuristic', 'random', 100, () => 'a'),
      ...fakeSeries(id, 'random', 'heuristic', 100, () => 'b'),
    ]);
    const d = build(records);
    expect(d.r1?.easyPass).toBe(10);
    const row = renderMarkdown(d)
      .split('\n')
      .find((l) => l.startsWith(`| ${R1_SCENARIOS[0]} |`) && l.includes('both'));
    expect(row?.trim().endsWith('| yes | n/a |')).toBe(true);
  });
});

describe('report sections', () => {
  it('lists ratings by scenario and side and the self-play side balance', () => {
    const records = [
      ...fakeSeries('sk-s7', 'heuristic', 'random', 10, (i) => (i < 8 ? 'a' : 'b')),
      ...fakeSeries('sk-s7', 'random', 'random', 10, (i) => (i < 7 ? 'a' : 'b')),
    ];
    const d = build(records);
    const md = renderMarkdown(d);
    expect(md).toContain('## Rating by scenario and side');
    expect(md).toContain('### Self-play side balance');
    expect(md).toContain('a (first side)');
    expect(renderHtml(d)).toContain('Rating by scenario and side');
    // The pair table has no self-pair row.
    const pairSection = md.split('## Head to head')[1]?.split('### Per scenario and side')[0] ?? '';
    expect(pairSection).not.toMatch(/\| random \| random \|/);
  });

  it('escapes pipes in Markdown cells', () => {
    const d = build(fakeSeries('sk-s7', 'a|b', 'random', 6, (i) => (i < 4 ? 'a' : 'b')));
    const md = renderMarkdown(d);
    expect(md).toContain('a\\|b');
    expect(md).not.toMatch(/\| a\|b \|/);
  });
});

/** Bots alpha, beta, gamma in every ordered pairing, `perCell` games each; `winner(i)` decides each game. */
function roundRobin(scenarioId: string, perCell: number, winner: (i: number, a: string, b: string) => 'a' | 'b') {
  const bots = ['alpha', 'beta', 'gamma'];
  return bots.flatMap((x) =>
    bots.filter((y) => y !== x).flatMap((y) => fakeSeries(scenarioId, x, y, perCell, (i) => winner(i, x, y))),
  );
}

const STRENGTH: Record<string, number> = { alpha: 3, beta: 2, gamma: 1 };
/** The stronger bot wins every game, on whichever side it plays: a scenario that separates the bots. */
const skilled = (_i: number, x: string, y: string): 'a' | 'b' => ((STRENGTH[x] ?? 0) > (STRENGTH[y] ?? 0) ? 'a' : 'b');

describe('scenario flags', () => {
  const flagOf = (d: LeaderboardData, id: string) => d.scenarioFlags.find((f) => f.scenarioId === id);

  it('flags a scenario as side-determined when the other side never won', () => {
    const d = build(roundRobin('sk-x', 10, () => 'a'));
    expect(flagOf(d, 'sk-x')).toMatchObject({ flag: 'side-determined', excluded: true, dominantSide: 'a', dominantWins: 60, decided: 60 });
  });

  it('flags a scenario as side-determined when the dominant side has a Wilson lower bound >= 0.95', () => {
    // 3 of 300 games go to the other side: not "never", but the lower bound of 297/300 is above 0.95.
    const d = build(roundRobin('sk-x', 50, (i, x, y) => (x === 'alpha' && y === 'beta' && i < 3 ? 'b' : 'a')));
    const f = flagOf(d, 'sk-x');
    expect(f?.dominantWins).toBe(297);
    expect(f?.dominantShare.lo).toBeGreaterThanOrEqual(0.95);
    expect(f?.flag).toBe('side-determined');
  });

  it('does not flag a lopsided scenario whose dominant lower bound is below 0.95 and that still separates the bots', () => {
    // alpha and beta lose a few games, so the dominant share is about 0.93 and the bots still differ.
    const d = build(roundRobin('sk-x', 50, (i, x, y) => (STRENGTH[x]! > STRENGTH[y]! ? 'a' : i < 40 ? 'a' : 'b')));
    expect(flagOf(d, 'sk-x')?.flag).toBeNull();
  });

  it('never flags with fewer than MIN_FLAG_GAMES decided games', () => {
    const d = build(fakeSeries('sk-x', 'alpha', 'beta', MIN_FLAG_GAMES - 1, () => 'a'));
    expect(flagOf(d, 'sk-x')).toMatchObject({ flag: null, excluded: false });
    expect(build(fakeSeries('sk-x', 'alpha', 'beta', MIN_FLAG_GAMES, () => 'a')).scenarioFlags[0]?.flag).toBe('side-determined');
  });

  it('flags a scenario as non-discriminating when no bot does better than another on any side', () => {
    // Side a wins 3 of every 4 games whoever plays: lopsided, but not deterministic, and the bots do not matter.
    const d = build(roundRobin('sk-x', 40, (i) => (i % 4 === 3 ? 'b' : 'a')));
    expect(flagOf(d, 'sk-x')).toMatchObject({ flag: 'non-discriminating', excluded: true });
  });

  it('does not flag a scenario in which the stronger bot wins', () => {
    const d = build(roundRobin('sk-x', 20, skilled));
    expect(flagOf(d, 'sk-x')).toMatchObject({ flag: null, excluded: false });
  });

  it('cannot judge discrimination without two bots with enough games on a side', () => {
    const d = build(fakeSeries('sk-x', 'alpha', 'beta', 40, (i) => (i % 4 === 3 ? 'b' : 'a')));
    expect(flagOf(d, 'sk-x')?.flag).toBeNull();
  });

  it('leaves flagged scenarios out of the global fit but keeps them in the raw tables', () => {
    const good = roundRobin('sk-good', 20, skilled);
    // A scenario decided by the side, in which the ranking is the opposite of the real strength.
    const trap = roundRobin('sk-trap', 20, () => 'a');
    const d = build([...good, ...trap]);
    const alone = build(good);
    expect(d.ratedScenarios).toEqual(['sk-good']);
    expect(d.scenarioFlags.map((f) => [f.scenarioId, f.flag])).toEqual([
      ['sk-good', null],
      ['sk-trap', 'side-determined'],
    ]);
    expect(d.fit.global).toEqual(alone.fit.global);
    expect(Object.keys(d.fit.perScenarioSide)).toEqual(['sk-good']);
    // Head to head still shows every game.
    expect(d.matrix.filter((c) => c.scenarioId === 'sk-trap')).toHaveLength(6);
    expect(d.games).toBe(good.length + trap.length);

    const md = renderMarkdown(d);
    expect(md).toContain('Rating based on 1 of 2 scenarios (sk-good).');
    expect(md).toContain('sk-trap (side-determined)');
    expect(md).toContain('### Scenario flags');
    // Per-scenario Elo and side advantage of the flagged scenario are not numbers.
    expect(md).toMatch(/\| sk-trap \| alpha \| a \| — \| — \| side-determined \|/);
    expect(md).toMatch(/\| sk-trap \| side-determined \|/);
    expect(md).not.toMatch(/\| sk-trap \| alpha \| a \| \d/);
    expect(md).toMatch(/\| sk-good \| alpha \| a \| \d+ \|/);
    const html = renderHtml(d);
    expect(html).toContain('side-determined');
    expect(html).toContain('Rating based on 1 of 2 scenarios');
  });

  it('says the global Elo is not estimable when every scenario is flagged', () => {
    const d = build([...roundRobin('sk-a', 20, () => 'a'), ...roundRobin('sk-b', 20, () => 'b')]);
    expect(d.ratedScenarios).toEqual([]);
    expect(d.fit.global).toEqual({});
    expect(d.anchor).toBeNull();
    expect(d.ridgeRange).toEqual({});
    const md = renderMarkdown(d);
    expect(md).toContain('Rating based on 0 of 2 scenarios');
    expect(md).toContain('not estimable');
    expect(md).toMatch(/\| alpha \| alpha \| v1 \{\} \| — \|/);
    expect(buildManifest(d, { baseUrl: 'http://127.0.0.1:1' }).bots.every((b) => b.rating === undefined)).toBe(true);
  });

  it('keeps an explicit anchor that plays in no rated scenario out of the way and says so', () => {
    const good = roundRobin('sk-good', 20, skilled);
    // gamma-only anchor "delta" plays only in a flagged scenario.
    const trap = fakeSeries('sk-trap', 'delta', 'alpha', 20, () => 'a').concat(fakeSeries('sk-trap', 'alpha', 'delta', 20, () => 'a'));
    const d = build([...good, ...trap], { anchor: 'delta' });
    expect(d.anchor).not.toBe('delta');
    expect(d.ratingNote).toContain('"delta"');
    expect(renderMarkdown(d)).toContain('WARNING: The anchor "delta"');
    expect(() => build([...good, ...trap], { anchor: 'nobody' })).toThrow(/anchor "nobody"/);
  });

  it('omits flagged scenarios from rating.perScenario of the manifest', () => {
    const d = build([...roundRobin('sk-good', 20, skilled), ...roundRobin('sk-trap', 20, () => 'a')]);
    const m = buildManifest(d, { baseUrl: 'http://127.0.0.1:8787' });
    for (const b of m.bots) expect(Object.keys(b.rating?.perScenario ?? {})).toEqual(['sk-good']);
  });
});

describe('ridge sensitivity', () => {
  it('reports the range of the global rating over a weaker and a stronger prior, containing the estimate', () => {
    const d = build(roundRobin('sk-good', 20, skilled));
    for (const [bot, r] of Object.entries(d.fit.global)) {
      const range = d.ridgeRange[bot]!;
      expect(range[0]).toBeLessThanOrEqual(r);
      expect(range[1]).toBeGreaterThanOrEqual(r);
    }
    expect(d.ridgeRange['beta']![1]).toBeGreaterThan(d.ridgeRange['beta']![0]);
    expect(renderMarkdown(d)).toContain('Elo range, prior x0.25 to x4');
  });

  it('warns when the range is wider than the bootstrap interval (perfect separation is all prior)', () => {
    const d = build(roundRobin('sk-good', 20, skilled));
    expect(d.ridgeWarning).toContain('dominated by the prior');
    expect(renderMarkdown(d)).toContain('WARNING: The global Elo of');
    expect(renderHtml(d)).toContain('class="warn"');
  });

  it('does not warn when the games pin the ratings down', () => {
    // Noisy results: the stronger bot wins 3 of 4 games, so the strengths are finite and well determined.
    const d = build(
      roundRobin('sk-good', 400, (i, x, y) => ((STRENGTH[x]! > STRENGTH[y]! ? i % 4 !== 3 : i % 4 === 3) ? 'a' : 'b')),
      { resamples: 60 },
    );
    expect(d.scenarioFlags[0]?.flag).toBeNull();
    expect(d.ridgeWarning).toBeNull();
  });
});
