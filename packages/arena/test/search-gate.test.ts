import { describe, expect, it } from 'vitest';
import { auc, gate, MIN_SCENARIOS, parseGateRows, renderGateMarkdown, type GateRow } from '../src/search/gate';

/**
 * Synthetic rows with a known pooled AUC. `games` games are split into winners and losers (`winners` of them
 * won). Winner i has value 2 for i < `hi` and 0 otherwise, every loser has value 1; so every winner/loser pair
 * is ordered "winner above loser" for the `hi` high winners only, and the AUC is hi / winners exactly (no ties
 * between classes). Each game contributes a row for turn 2 and one for turn 4, with the same value. Games are
 * spread over MIN_SCENARIOS scenarios `s0`..`s9` (winner i goes to s(i mod 10), loser j to s(j mod 10)).
 */
function syntheticRows(winners: number, losers: number, hi: number): GateRow[] {
  const rows: GateRow[] = [];
  for (let i = 0; i < winners; i++) {
    const scenario = `s${i % MIN_SCENARIOS}`;
    for (const turn of [2, 4] as const) rows.push({ scenario, game: `w${i}`, attackerWon: true, turn, value: i < hi ? 2 : 0 });
  }
  for (let j = 0; j < losers; j++) {
    const scenario = `s${j % MIN_SCENARIOS}`;
    for (const turn of [2, 4] as const) rows.push({ scenario, game: `l${j}`, attackerWon: false, turn, value: 1 });
  }
  return rows;
}

describe('[EVL-003] auc', () => {
  it('is 1 for perfect separation', () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [false, false, true, true])).toBe(1);
  });

  it('is 0 for inverted separation', () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [true, true, false, false])).toBe(0);
  });

  it('is 0.5 when every score ties', () => {
    expect(auc([0.3, 0.3, 0.3, 0.3, 0.3], [true, false, true, false, false])).toBe(0.5);
  });

  it('matches a hand-computed 6-point example', () => {
    // scores:    0.1  0.4  0.4  0.5  0.8  0.9
    // positives:  F    T    F    T    T    F      -> positives {0.4, 0.5, 0.8}, negatives {0.1, 0.4, 0.9}
    // pairs (pos, neg): 0.4 vs 0.1 win, vs 0.4 tie, vs 0.9 loss -> 1.5
    //                   0.5 vs 0.1 win, vs 0.4 win, vs 0.9 loss -> 2
    //                   0.8 vs 0.1 win, vs 0.4 win, vs 0.9 loss -> 2
    // AUC = (1.5 + 2 + 2) / 9 = 5.5 / 9
    const scores = [0.1, 0.4, 0.4, 0.5, 0.8, 0.9];
    const positives = [false, true, false, true, true, false];
    expect(auc(scores, positives)).toBeCloseTo(5.5 / 9, 12);
  });

  it('does not depend on the input order', () => {
    const scores = [0.9, 0.4, 0.1, 0.8, 0.5, 0.4];
    const positives = [false, true, false, true, true, false];
    expect(auc(scores, positives)).toBeCloseTo(5.5 / 9, 12);
  });

  it('is NaN when one class is empty', () => {
    expect(auc([0.1, 0.2], [true, true])).toBeNaN();
    expect(auc([0.1, 0.2], [false, false])).toBeNaN();
    expect(auc([], [])).toBeNaN();
  });
});

describe('[EVL-003] gate', () => {
  it('passes at a pooled AUC of 0.70 and lists the per-scenario AUCs', () => {
    const result = gate(syntheticRows(50, 50, 35));
    expect(result.pooledAuc).toBeCloseTo(0.7, 12);
    expect(result.pass).toBe(true);
    expect(result.reason).not.toBe('evaluation not predictive');
    expect(result.reason).toContain('0.700');
    expect(result.perTurn.map((t) => t.turn)).toEqual([2, 4]);
    for (const t of result.perTurn) {
      expect(t.n).toBe(100);
      expect(t.auc).toBeCloseTo(0.7, 12);
    }
    expect(result.perScenario.map((s) => s.scenario)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9']);
    // scenario s0: winners 0,10,20,30,40 (5 games, the high ones are i < 35 -> 4), losers 5 games: AUC 4/5
    const s0 = result.perScenario[0]!;
    expect(s0).toMatchObject({ scenario: 's0', games: 10, n: 20, wins: 10, losses: 10 });
    expect(s0.auc).toBeCloseTo(4 / 5, 12);
    // scenario s5: winners 5,15,25,35,45, 3 of them high (5, 15, 25): AUC 3/5
    const s5 = result.perScenario[5]!;
    expect(s5).toMatchObject({ scenario: 's5', games: 10, n: 20, wins: 10, losses: 10 });
    expect(s5.auc).toBeCloseTo(3 / 5, 12);
    expect(result.bootstrapResamples).toBe(1000);
    expect(result.bootstrapUsed).toBe(1000);
  });

  it('fails at a pooled AUC of 0.58 with "evaluation not predictive"', () => {
    const result = gate(syntheticRows(50, 50, 29));
    expect(result.pooledAuc).toBeCloseTo(0.58, 12);
    expect(result.pass).toBe(false);
    expect(result.reason).toBe('evaluation not predictive');
  });

  it('uses the threshold with >= (0.65 exactly passes) and honours a custom threshold', () => {
    // 65 of 100 winners high would need 100 winners; use 40 winners, 26 high -> exactly 0.65
    const rows = syntheticRows(40, 40, 26);
    expect(gate(rows).pooledAuc).toBeCloseTo(0.65, 12);
    expect(gate(rows).pass).toBe(true);
    expect(gate(rows, { threshold: 0.7 }).pass).toBe(false);
    expect(gate(rows, { threshold: 0.7 }).reason).toBe('evaluation not predictive');
  });

  it('pools both turns: each (game, turn) pair is one observation', () => {
    // Turn 2 (30 games) is perfectly separated, turn 4 (only 10 games lasted that long) is inverted. The pooled AUC
    // differs from the mean of the per-turn AUCs (0.5), so a mean-of-turns implementation fails this.
    const rows: GateRow[] = [];
    for (let i = 0; i < 30; i++) {
      const scenario = `s${i % MIN_SCENARIOS}`;
      rows.push({ scenario, game: `w${i}`, attackerWon: true, turn: 2, value: 1 });
      rows.push({ scenario, game: `l${i}`, attackerWon: false, turn: 2, value: 0 });
      if (i < 10) {
        rows.push({ scenario, game: `w${i}`, attackerWon: true, turn: 4, value: 0 });
        rows.push({ scenario, game: `l${i}`, attackerWon: false, turn: 4, value: 1 });
      }
    }
    const result = gate(rows);
    expect(result.perTurn.find((t) => t.turn === 2)!.auc).toBe(1);
    expect(result.perTurn.find((t) => t.turn === 4)!.auc).toBe(0);
    // positives {1 x30, 0 x10}, negatives {0 x30, 1 x10}: wins 30*30, ties 30*10 + 10*30, losses 10*10
    // AUC = (900 + 0.5 * 600) / 1600 = 0.75
    expect(result.pooledAuc).toBeCloseTo(0.75, 12);
    expect(result.pass).toBe(true);
  });

  it('fails with "too little data (evaluation not predictive)" below 50 pooled rows, even at a high AUC', () => {
    const rows = syntheticRows(13, 12, 13).slice(0, 49);
    expect(rows).toHaveLength(49);
    const result = gate(rows);
    expect(result.pooledAuc).toBe(1);
    expect(result.pass).toBe(false);
    expect(result.reason).toBe('too little data (evaluation not predictive)');
  });

  it('fails with "too little data (evaluation not predictive)" below 10 scenarios, even at a high AUC', () => {
    expect(MIN_SCENARIOS).toBe(10);
    const rows = syntheticRows(50, 50, 50).filter((r) => r.scenario !== 's9');
    expect(rows.length).toBeGreaterThanOrEqual(50);
    expect(new Set(rows.map((r) => r.scenario)).size).toBe(9);
    const result = gate(rows);
    expect(result.pooledAuc).toBe(1);
    expect(result.pass).toBe(false);
    expect(result.reason).toBe('too little data (evaluation not predictive)');
  });

  it('passes with exactly 50 rows and exactly 10 scenarios', () => {
    const rows = syntheticRows(13, 12, 13).slice(0, 50);
    expect(rows).toHaveLength(50);
    expect(new Set(rows.map((r) => r.scenario)).size).toBe(10);
    expect(gate(rows).pass).toBe(true);
  });

  it('handles no rows at all', () => {
    const result = gate([]);
    expect(result.pass).toBe(false);
    expect(result.reason).toBe('too little data (evaluation not predictive)');
    expect(result.pooledAuc).toBeNaN();
  });

  it('reports a scenario with one class as NaN (n/a) with its counts', () => {
    const rows = syntheticRows(50, 50, 35);
    // scenario z holds only wins
    for (let i = 0; i < 3; i++) rows.push({ scenario: 'z', game: `z${i}`, attackerWon: true, turn: 2, value: 0.5 });
    const result = gate(rows);
    const z = result.perScenario.find((s) => s.scenario === 'z')!;
    expect(z).toEqual({ scenario: 'z', auc: NaN, games: 3, n: 3, wins: 3, losses: 0 });
    expect(result.perScenario).toHaveLength(11);
    expect(renderGateMarkdown(result)).toContain('n/a');
  });

  it('bootstraps over games deterministically for a fixed seed, with an interval around the point estimate', () => {
    const rows = syntheticRows(50, 50, 35);
    const first = gate(rows, { seed: 7 });
    const second = gate(rows, { seed: 7 });
    expect(second.pooledAucCi).toEqual(first.pooledAucCi);
    const [lo, hi] = first.pooledAucCi;
    expect(lo).toBeLessThanOrEqual(first.pooledAuc);
    expect(hi).toBeGreaterThanOrEqual(first.pooledAuc);
    expect(hi - lo).toBeGreaterThan(0);
    expect(lo).toBeGreaterThan(0.5);
    expect(hi).toBeLessThanOrEqual(1);
    const other = gate(rows, { seed: 8 });
    expect(other.pooledAucCi).not.toEqual(first.pooledAucCi);
    // the decision does not depend on the seed
    expect(other.pooledAuc).toBe(first.pooledAuc);
    expect(other.pass).toBe(first.pass);
  });

  it('reports the resamples dropped as single-class and shows the interval as n/a when more than 5% were dropped', () => {
    // 60 games, 2 winners: P(a resample holds no winner) = (58/60)^60, about 13%
    const rows: GateRow[] = [];
    for (let i = 0; i < 60; i++) {
      rows.push({ scenario: `s${i % MIN_SCENARIOS}`, game: `g${i}`, attackerWon: i < 2, turn: 2, value: i < 2 ? 1 : 0 });
    }
    const result = gate(rows);
    expect(result.bootstrapResamples).toBe(1000);
    expect(result.bootstrapUsed).toBeLessThan(950);
    expect(result.bootstrapUsed).toBeGreaterThan(700);
    expect(result.pooledAucCi[0]).toBeNaN();
    expect(result.pooledAucCi[1]).toBeNaN();
    const md = renderGateMarkdown(result);
    expect(md).toContain(`${result.bootstrapUsed} of 1000`);
    expect(md).toContain('interval: n/a');
  });

  it('keeps the interval when few resamples are dropped and honours the resamples option', () => {
    const result = gate(syntheticRows(50, 50, 35), { resamples: 200 });
    expect(result.bootstrapResamples).toBe(200);
    expect(result.bootstrapUsed).toBe(200);
    expect(result.pooledAucCi[0]).not.toBeNaN();
  });

  it('resamples games, not rows: both turns of a game move together', () => {
    // One-turn-per-game data and the same data duplicated across two turns have the same game-level resampling,
    // so the interval of the duplicated data is as wide as the single-turn one (a row-level bootstrap would shrink it).
    const two = syntheticRows(50, 50, 35);
    const one = two.filter((r) => r.turn === 2);
    const wTwo = gate(two, { seed: 3 }).pooledAucCi;
    const wOne = gate(one, { seed: 3 }).pooledAucCi;
    expect(wTwo[0]).toBeCloseTo(wOne[0], 12);
    expect(wTwo[1]).toBeCloseTo(wOne[1], 12);
  });

  it('never uses Math.random', () => {
    const original = Math.random;
    Math.random = () => {
      throw new Error('Math.random called');
    };
    try {
      expect(() => gate(syntheticRows(50, 50, 35))).not.toThrow();
    } finally {
      Math.random = original;
    }
  });

  it('does not mutate its input', () => {
    const rows = syntheticRows(50, 50, 35);
    const copy = JSON.parse(JSON.stringify(rows)) as GateRow[];
    gate(rows);
    expect(rows).toEqual(copy);
  });
});

describe('[EVL-003] renderGateMarkdown', () => {
  it('contains the verdict, the pooled AUC with its interval, and the per-turn and per-scenario tables (pass)', () => {
    const result = gate(syntheticRows(50, 50, 35));
    const md = renderGateMarkdown(result);
    expect(md).toContain('PASS');
    expect(md).toContain('0.700');
    expect(md).toContain(result.reason);
    expect(md).toContain(result.pooledAucCi[0].toFixed(3));
    expect(md).toContain(result.pooledAucCi[1].toFixed(3));
    expect(md).toMatch(/\| 2 \| 0\.700 \| 100 \|/);
    expect(md).toMatch(/\| s0 \| 0\.800 \| 10 \| 20 \| 10 \| 10 \|/);
    expect(md).toMatch(/\| s5 \| 0\.600 \| 10 \| 20 \| 10 \| 10 \|/);
    expect(md).toContain('1000 of 1000');
  });

  it('states "evaluation not predictive" on a failure', () => {
    const md = renderGateMarkdown(gate(syntheticRows(50, 50, 29)));
    expect(md).toContain('FAIL');
    expect(md).toContain('evaluation not predictive');
    expect(md).not.toContain('PASS');
  });

  it('states "too little data" when there is too little', () => {
    const md = renderGateMarkdown(gate([]));
    expect(md).toContain('FAIL');
    expect(md).toContain('too little data (evaluation not predictive)');
    expect(md).toContain('n/a');
  });
});

describe('[EVL-003] parseGateRows', () => {
  const ok = { scenario: 's', game: 'g', attackerWon: true, turn: 2, value: 0.5 };

  it('accepts well-formed rows', () => {
    expect(parseGateRows([ok, { ...ok, turn: 4, value: -1 }])).toEqual([ok, { ...ok, turn: 4, value: -1 }]);
  });

  it('rejects a non-array, a bad turn, a non-finite value and missing fields', () => {
    expect(() => parseGateRows({})).toThrow(/array/);
    expect(() => parseGateRows([{ ...ok, turn: 3 }])).toThrow(/turn/);
    expect(() => parseGateRows([{ ...ok, value: Number.NaN }])).toThrow(/value/);
    expect(() => parseGateRows([{ ...ok, value: '0.5' }])).toThrow(/value/);
    expect(() => parseGateRows([{ ...ok, attackerWon: 1 }])).toThrow(/attackerWon/);
    expect(() => parseGateRows([{ ...ok, scenario: undefined }])).toThrow(/scenario/);
    expect(() => parseGateRows([ok, null])).toThrow(/row 1/);
  });

  it('rejects a duplicated (scenario, game, turn)', () => {
    expect(() => parseGateRows([ok, { ...ok }])).toThrow(/duplicate/);
  });
});
