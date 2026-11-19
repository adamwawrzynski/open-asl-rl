import { describe, expect, it } from 'vitest';
import { wilson } from '../src/rating';
import { buildLeaderboard, renderHtml, renderMarkdown, type LeaderboardData } from '../src/report';
import { R1_SCENARIOS } from '../src/tasks';
import { fakeRecord, fakeSeries } from './fixtures';

const RESAMPLES = 3;
const build = (records: ReturnType<typeof fakeSeries>, opts: { allowMixed?: boolean } = {}): LeaderboardData =>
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

  it('counts scenarios without data as failing', () => {
    const records = R1_SCENARIOS.slice(0, 5).flatMap((scenarioId) => [
      ...fakeSeries(scenarioId, 'random', 'random', 100, (i) => (i % 5 === 0 ? 'b' : 'a')),
      ...fakeSeries(scenarioId, 'heuristic', 'random', 100, () => 'a'),
      ...fakeSeries(scenarioId, 'random', 'heuristic', 100, () => 'b'),
    ]);
    const r1 = build(records).r1;
    expect(r1?.hardPass).toBe(5);
    expect(r1?.easyPass).toBe(5);
    expect(r1?.pass).toBe(false);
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
    expect(md).not.toContain('WARNING');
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
    expect(renderMarkdown(d)).not.toContain('|<script>');
  });
});
