import { describe, expect, it } from 'vitest';
import {
  auc,
  gate as gateOf,
  GATE_SCENARIOS,
  MIN_SEEDS_PER_SCENARIO,
  parseGateInput,
  parseGateRows,
  renderGateMarkdown,
  type GateOptions,
  type GateRow,
} from '../src/search/gate';

/** The synthetic fixtures use ten scenarios `s0`..`s9`. */
const MIN_SCENARIOS = 10;
const S10 = Array.from({ length: MIN_SCENARIOS }, (_, k) => `s${k}`);
/** `gate` over the ten fixture scenarios; the default expected list (the 14 search scenarios) is tested with `gateOf`. */
const gate = (rows: readonly GateRow[], opts: GateOptions = {}) => gateOf(rows, { expectedScenarios: S10, ...opts });

/**
 * Synthetic rows with a known pooled AUC. Games are split into winners and losers (`winners` of them
 * won). Winner i has value 2 for i < `hi` and 0 otherwise, every loser has value 1; so every winner/loser pair
 * is ordered "winner above loser" for the `hi` high winners only, and the AUC is hi / winners exactly (no ties
 * between classes). Each game contributes a row for turn 2 and one for turn 4, with the same value. Games are
 * spread over MIN_SCENARIOS scenarios `s0`..`s9` (winner i goes to s(i mod 10), loser j to s(j mod 10)). Every game has its
 * own seed (`seed-<game>`), so with 100 + 100 games a scenario has 20 clusters (scenario, seed) of one game each.
 */
function syntheticRows(winners: number, losers: number, hi: number): GateRow[] {
  const rows: GateRow[] = [];
  for (let i = 0; i < winners; i++) {
    const scenario = `s${i % MIN_SCENARIOS}`;
    for (const turn of [2, 4] as const) rows.push({ scenario, game: `w${i}`, seed: `seed-w${i}`, attackerWon: true, turn, value: i < hi ? 2 : 0 });
  }
  for (let j = 0; j < losers; j++) {
    const scenario = `s${j % MIN_SCENARIOS}`;
    for (const turn of [2, 4] as const) rows.push({ scenario, game: `l${j}`, seed: `seed-l${j}`, attackerWon: false, turn, value: 1 });
  }
  return rows;
}

/**
 * Test-local game-level (row-level) percentile bootstrap of the pooled AUC: resamples games (all turns of a game
 * together) with replacement, ignoring the (scenario, seed) clusters. Only here to show that the production interval,
 * which resamples clusters, is wider when games within a cluster are correlated.
 */
function rowLevelBootstrap(rows: readonly GateRow[], resamples: number, seed: number): [number, number] {
  const byGame = new Map<string, GateRow[]>();
  for (const r of rows) byGame.set(r.game, [...(byGame.get(r.game) ?? []), r]);
  const games = [...byGame.values()];
  let a = seed >>> 0;
  const rand = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const stats: number[] = [];
  for (let b = 0; b < resamples; b++) {
    const picked: GateRow[] = [];
    for (let g = 0; g < games.length; g++) picked.push(...games[Math.floor(rand() * games.length)]!);
    const v = auc(picked.map((r) => r.value), picked.map((r) => r.attackerWon));
    if (!Number.isNaN(v)) stats.push(v);
  }
  stats.sort((x, y) => x - y);
  return [stats[Math.floor(0.025 * (stats.length - 1))]!, stats[Math.ceil(0.975 * (stats.length - 1))]!];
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
    const result = gate(syntheticRows(100, 100, 70));
    expect(result.pooledAuc).toBeCloseTo(0.7, 12);
    expect(result.pass).toBe(true);
    expect(result.reason).not.toBe('evaluation not predictive');
    expect(result.reason).toContain('0.700');
    expect(result.perTurn.map((t) => t.turn)).toEqual([2, 4]);
    for (const t of result.perTurn) {
      expect(t.n).toBe(200);
      expect(t.auc).toBeCloseTo(0.7, 12);
    }
    expect(result.perScenario.map((s) => s.scenario)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9']);
    // scenario s0: winners 0,10,...,90 (10 games, the high ones are i < 70 -> 7), 10 losers: AUC 7/10
    const s0 = result.perScenario[0]!;
    expect(s0).toMatchObject({ scenario: 's0', games: 20, seeds: 20, n: 40, wins: 20, losses: 20 });
    expect(s0.auc).toBeCloseTo(7 / 10, 12);
    expect(result.valid).toBe(true);
    expect(result.bootstrapResamples).toBe(2000);
    expect(result.bootstrapUsed).toBe(2000);
  });

  it('fails at a pooled AUC of 0.58 with "evaluation not predictive"', () => {
    const result = gate(syntheticRows(100, 100, 58));
    expect(result.pooledAuc).toBeCloseTo(0.58, 12);
    expect(result.pass).toBe(false);
    expect(result.valid).toBe(true);
    expect(result.reason).toBe('evaluation not predictive');
  });

  it('uses the threshold with >= (0.65 exactly passes) and honours a custom threshold', () => {
    // 65 of 100 winners high would need 100 winners; use 40 winners, 26 high -> exactly 0.65
    const rows = syntheticRows(80, 80, 52);
    expect(gate(rows).pooledAuc).toBeCloseTo(0.65, 12);
    expect(gate(rows).pass).toBe(true);
    expect(gate(rows, { threshold: 0.7 }).pass).toBe(false);
    expect(gate(rows, { threshold: 0.7 }).reason).toBe('evaluation not predictive');
  });

  it('pools both turns: each (game, turn) pair is one observation', () => {
    // Turn 2 (120 games) is perfectly separated, turn 4 (only 40 games lasted that long) is inverted. The pooled AUC
    // differs from the mean of the per-turn AUCs (0.5), so a mean-of-turns implementation fails this.
    const rows: GateRow[] = [];
    for (let i = 0; i < 120; i++) {
      const scenario = `s${i % MIN_SCENARIOS}`;
      rows.push({ scenario, game: `w${i}`, seed: `seed-w${i}`, attackerWon: true, turn: 2, value: 1 });
      rows.push({ scenario, game: `l${i}`, seed: `seed-l${i}`, attackerWon: false, turn: 2, value: 0 });
      if (i < 40) {
        rows.push({ scenario, game: `w${i}`, seed: `seed-w${i}`, attackerWon: true, turn: 4, value: 0 });
        rows.push({ scenario, game: `l${i}`, seed: `seed-l${i}`, attackerWon: false, turn: 4, value: 1 });
      }
    }
    const result = gate(rows);
    expect(result.perTurn.find((t) => t.turn === 2)!.auc).toBe(1);
    expect(result.perTurn.find((t) => t.turn === 4)!.auc).toBe(0);
    // positives {1 x120, 0 x40}, negatives {0 x120, 1 x40}: wins 120*120, ties 120*40 + 40*120, losses 40*40
    // AUC = (14400 + 0.5 * 9600) / 25600 = 0.75
    expect(result.pooledAuc).toBeCloseTo(0.75, 12);
    expect(result.pass).toBe(true);
  });

  it('marks the gate invalid, not failed, below 50 pooled rows (too few seeds), even at a high AUC', () => {
    const rows = syntheticRows(13, 12, 13).slice(0, 49);
    expect(rows).toHaveLength(49);
    const result = gate(rows);
    expect(result.pooledAuc).toBe(1);
    expect(result.pass).toBe(false);
    expect(result.valid).toBe(false);
    expect(result.reason).not.toContain('not predictive');
  });

  it('marks the gate invalid, not failed, when an expected scenario has no rows at all (9 of 10), even at a high AUC', () => {
    const rows = syntheticRows(100, 100, 100).filter((r) => r.scenario !== 's9');
    expect(new Set(rows.map((r) => r.scenario)).size).toBe(9);
    const result = gate(rows);
    expect(result.pooledAuc).toBe(1);
    expect(result.valid).toBe(false);
    expect(result.pass).toBe(false);
    expect(result.scenariosBelowMinSeeds).toEqual(['s9']);
    expect(result.perScenario.find((s) => s.scenario === 's9')).toMatchObject({ seeds: 0, games: 0, n: 0 });
    expect(result.reason).toContain('s9 (0)');
    expect(result.reason).not.toContain('not predictive');
    const md = renderGateMarkdown(result);
    expect(md).toContain('INVALID');
    expect(md).toContain('s9 (0)');
  });

  it('defaults the expected scenarios to the 14 search scenarios: 13 of them at 12 seeds each is INVALID', () => {
    expect(GATE_SCENARIOS).toHaveLength(14);
    expect(new Set(GATE_SCENARIOS).size).toBe(14);
    const rows = (ids: readonly string[]): GateRow[] =>
      ids.flatMap((scenario) =>
        Array.from({ length: 12 }, (_, i): GateRow => ({ scenario, game: `${scenario}-${i}`, seed: `seed${i}`, attackerWon: i < 6, turn: 2, value: i < 6 ? 1 : 0 })),
      );
    const full = gateOf(rows(GATE_SCENARIOS));
    expect(full.valid).toBe(true);
    expect(full.pass).toBe(true);
    const thirteen = gateOf(rows(GATE_SCENARIOS.slice(1)));
    expect(thirteen.pooledAuc).toBe(1);
    expect(thirteen.valid).toBe(false);
    expect(thirteen.pass).toBe(false);
    expect(thirteen.scenariosBelowMinSeeds).toEqual([GATE_SCENARIOS[0]]);
    expect(thirteen.reason).toContain(`${GATE_SCENARIOS[0]} (0)`);
  });

  it('marks empty input INVALID with every expected scenario missing, never "evaluation not predictive"', () => {
    const result = gateOf([]);
    expect(result.valid).toBe(false);
    expect(result.pass).toBe(false);
    expect(result.scenariosBelowMinSeeds).toEqual([...GATE_SCENARIOS].sort());
    expect(result.reason).not.toContain('not predictive');
    expect(result.pooledAuc).toBeNaN();
    expect(result.pooledAucCi[0]).toBeNaN();
    const md = renderGateMarkdown(result);
    expect(md).toContain('INVALID');
    expect(md).not.toContain('evaluation not predictive');
    expect(md).not.toContain('FAIL');
  });

  it('requires 12 distinct seeds per scenario: 12 is valid, 11 in one scenario makes the gate invalid, not failed', () => {
    expect(MIN_SEEDS_PER_SCENARIO).toBe(12);
    // 10 scenarios, 12 seeds each, perfectly separated (winner seeds 0..5, loser seeds 6..11)
    const make = (seedsOfS3: number): GateRow[] => {
      const rows: GateRow[] = [];
      for (let k = 0; k < 10; k++) {
        const n = k === 3 ? seedsOfS3 : 12;
        for (let i = 0; i < n; i++) {
          const won = i < 6;
          rows.push({ scenario: `s${k}`, game: `g${k}-${i}`, seed: `seed${i}`, attackerWon: won, turn: 2, value: won ? 1 : 0 });
        }
      }
      return rows;
    };
    const ok = gate(make(12));
    expect(ok.valid).toBe(true);
    expect(ok.pass).toBe(true);
    expect(ok.scenariosBelowMinSeeds).toEqual([]);
    expect(ok.perScenario.every((s) => s.seeds === 12)).toBe(true);

    const few = gate(make(11));
    expect(few.pooledAuc).toBe(1);
    expect(few.valid).toBe(false);
    expect(few.pass).toBe(false);
    expect(few.scenariosBelowMinSeeds).toEqual(['s3']);
    expect(few.perScenario.find((s) => s.scenario === 's3')!.seeds).toBe(11);
    expect(few.reason).toContain('s3');
    expect(few.reason).toContain('12');
    expect(few.reason).not.toBe('evaluation not predictive');
    expect(few.reason).not.toContain('not predictive');
  });

  it('counts distinct seeds per scenario, not games: games sharing a seed are one seed', () => {
    const rows = syntheticRows(100, 100, 70).map((r) => ({ ...r, seed: `shared-${r.game.slice(1)}` }));
    // winner w{i} and loser l{i} now share the seed `shared-{i}`; s0 holds i = 0,10,..,90 for both -> 10 seeds
    const result = gate(rows);
    expect(result.perScenario[0]).toMatchObject({ scenario: 's0', games: 20, seeds: 10 });
    expect(result.valid).toBe(false);
    expect(result.scenariosBelowMinSeeds).toHaveLength(10);
  });

  it('reports the excluded games without a winner and finished positions, as given', () => {
    const rows = syntheticRows(100, 100, 70);
    expect(gate(rows).excluded).toBeNull();
    const result = gate(rows, { excluded: { noWinner: 7, finished: 3 } });
    expect(result.excluded).toEqual({ noWinner: 7, finished: 3 });
    const md = renderGateMarkdown(result);
    expect(md).toMatch(/7 games without a winner/);
    expect(md).toMatch(/3 finished positions/);
    expect(renderGateMarkdown(gate(rows))).toMatch(/exclusions not recorded/);
  });

  it('reports a scenario with one class as NaN (n/a) with its counts', () => {
    const rows = syntheticRows(100, 100, 70);
    // scenario z holds only wins
    for (let i = 0; i < 3; i++) rows.push({ scenario: 'z', game: `z${i}`, seed: `zs${i}`, attackerWon: true, turn: 2, value: 0.5 });
    const result = gate(rows);
    const z = result.perScenario.find((s) => s.scenario === 'z')!;
    expect(z).toEqual({ scenario: 'z', auc: NaN, games: 3, seeds: 3, n: 3, wins: 3, losses: 0 });
    expect(result.perScenario).toHaveLength(11);
    expect(renderGateMarkdown(result)).toContain('n/a');
  });

  it('bootstraps over clusters deterministically for a fixed seed, with an interval around the point estimate', () => {
    const rows = syntheticRows(100, 100, 70);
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
      rows.push({ scenario: `s${i % MIN_SCENARIOS}`, game: `g${i}`, seed: `seed-g${i}`, attackerWon: i < 2, turn: 2, value: i < 2 ? 1 : 0 });
    }
    const result = gate(rows);
    expect(result.bootstrapResamples).toBe(2000);
    expect(result.bootstrapUsed).toBeLessThan(1900);
    expect(result.bootstrapUsed).toBeGreaterThan(1400);
    expect(result.pooledAucCi[0]).toBeNaN();
    expect(result.pooledAucCi[1]).toBeNaN();
    const md = renderGateMarkdown(result);
    expect(md).toContain(`${result.bootstrapUsed} of 2000`);
    expect(md).toContain('interval: n/a');
  });

  it('keeps the interval when few resamples are dropped and honours the resamples option', () => {
    const result = gate(syntheticRows(100, 100, 70), { resamples: 200 });
    expect(result.bootstrapResamples).toBe(200);
    expect(result.bootstrapUsed).toBe(200);
    expect(result.pooledAucCi[0]).not.toBeNaN();
  });

  it('resamples clusters, not rows: both turns of a game move together', () => {
    // One-turn-per-game data and the same data duplicated across two turns have the same cluster resampling,
    // so the interval of the duplicated data is as wide as the single-turn one (a row-level bootstrap would shrink it).
    const two = syntheticRows(100, 100, 70);
    const one = two.filter((r) => r.turn === 2);
    const wTwo = gate(two, { seed: 3 }).pooledAucCi;
    const wOne = gate(one, { seed: 3 }).pooledAucCi;
    expect(wTwo[0]).toBeCloseTo(wOne[0], 12);
    expect(wTwo[1]).toBeCloseTo(wOne[1], 12);
  });

  it('[Cluster bootstrap] is wider than a game-level bootstrap when one cluster carries many correlated rows', () => {
    // 20 clusters (scenario, seed): 10 of them won, 10 lost, with interleaved values; every cluster holds 10 games that
    // share the cluster's outcome and value (perfectly correlated), so there are 200 games but only 20 independent units.
    const rows: GateRow[] = [];
    for (let c = 0; c < 20; c++) {
      const won = c % 2 === 0;
      for (let g = 0; g < 10; g++) {
        rows.push({
          scenario: `s${c % MIN_SCENARIOS}`,
          game: `c${c}-g${g}`,
          seed: `seed-c${Math.floor(c / MIN_SCENARIOS)}`,
          attackerWon: won,
          turn: 2,
          value: won ? (c + 3) / 20 : (c - 1) / 20,
        });
      }
    }
    // the seed above only takes two values; clusters are (scenario, seed), 10 scenarios x 2 seeds = 20 of them
    expect(new Set(rows.map((r) => `${r.scenario}|${r.seed}`)).size).toBe(20);
    const result = gate(rows, { seed: 5 });
    const clusterWidth = result.pooledAucCi[1] - result.pooledAucCi[0];
    const [rlo, rhi] = rowLevelBootstrap(rows, 2000, 5);
    expect(clusterWidth).toBeGreaterThan(0);
    expect(clusterWidth).toBeGreaterThan(1.5 * (rhi - rlo));
    expect(result.bootstrapClusters).toBe(20);
  });

  it('never uses Math.random', () => {
    const original = Math.random;
    Math.random = () => {
      throw new Error('Math.random called');
    };
    try {
      expect(() => gate(syntheticRows(100, 100, 70))).not.toThrow();
    } finally {
      Math.random = original;
    }
  });

  it('does not mutate its input', () => {
    const rows = syntheticRows(100, 100, 70);
    const copy = JSON.parse(JSON.stringify(rows)) as GateRow[];
    gate(rows);
    expect(rows).toEqual(copy);
  });
});

describe('[EVL-003] renderGateMarkdown', () => {
  it('contains the verdict, the pooled AUC with its interval, and the per-turn and per-scenario tables (pass)', () => {
    const result = gate(syntheticRows(100, 100, 70));
    const md = renderGateMarkdown(result);
    expect(md).toContain('PASS');
    expect(md).toContain('0.700');
    expect(md).toContain(result.reason);
    expect(md).toContain(result.pooledAucCi[0].toFixed(3));
    expect(md).toContain(result.pooledAucCi[1].toFixed(3));
    expect(md).toMatch(/\| 2 \| 0\.700 \| 200 \|/);
    expect(md).toMatch(/\| s0 \| 0\.700 \| 20 \| 20 \| 40 \| 20 \| 20 \|/);
    expect(md).toContain('2000 of 2000');
    expect(md).toContain('over clusters (scenario, seed)');
    expect(md).toContain('Distinct seeds per scenario: min 20');
  });

  it('states "evaluation not predictive" on a failure', () => {
    const md = renderGateMarkdown(gate(syntheticRows(100, 100, 58)));
    expect(md).toContain('FAIL');
    expect(md).toContain('evaluation not predictive');
    expect(md).not.toContain('PASS');
  });

  it('states INVALID, not PASS or FAIL, naming the scenarios below 12 seeds and shows the seeds per scenario', () => {
    const rows = syntheticRows(100, 100, 100).filter((r) => r.scenario !== 's1' || Number(r.game.slice(1)) < 30);
    const result = gate(rows);
    expect(result.valid).toBe(false);
    const md = renderGateMarkdown(result);
    expect(md).toContain('INVALID');
    expect(md).not.toContain('PASS');
    expect(md).not.toContain('FAIL');
    expect(md).not.toContain('evaluation not predictive');
    expect(md).toContain('fewer than 12 distinct seeds');
    expect(md).toContain('s1');
    expect(md).toMatch(/\| s1 \| [^|]+ \| 6 \| 6 \|/);
  });

  it('prints n/a for the missing scenarios of an empty gate', () => {
    expect(renderGateMarkdown(gate([]))).toContain('n/a');
  });
});

describe('[EVL-003] parseGateRows', () => {
  const ok = { scenario: 's', game: 'g', seed: 'arena-0', attackerWon: true, turn: 2, value: 0.5 };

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

  it('rejects a row without a seed, naming the row, and does not accept old rows files silently', () => {
    const { seed: _seed, ...old } = ok;
    expect(() => parseGateRows([ok, old])).toThrow(/row 1 \(s\/g\): missing seed/);
    expect(() => parseGateRows([ok, old])).toThrow(/re-extract/);
    expect(() => parseGateRows([{ ...ok, seed: '' }])).toThrow(/seed/);
    expect(() => parseGateRows([{ ...ok, seed: 7 }])).toThrow(/seed/);
  });

  it('keeps the seed on the parsed row', () => {
    expect(parseGateRows([ok])[0]!.seed).toBe('arena-0');
  });

  it('rejects a duplicated (scenario, game, turn)', () => {
    expect(() => parseGateRows([ok, { ...ok }])).toThrow(/duplicate/);
  });
});

describe('[EVL-003] parseGateInput', () => {
  const ok = { scenario: 's', game: 'g', seed: 'arena-0', attackerWon: true, turn: 2, value: 0.5 };

  it('requires { rows, excluded }: a bare array or a missing excluded block is refused with a clear error', () => {
    expect(() => parseGateInput([ok])).toThrow(/\{ rows, excluded \}/);
    expect(() => parseGateInput([ok])).toThrow(/re-extract/);
    expect(() => parseGateInput({ rows: [ok] })).toThrow(/excluded/);
    expect(parseGateInput({ rows: [ok], excluded: { noWinner: 4, finished: 2 } })).toEqual({
      rows: [ok],
      excluded: { noWinner: 4, finished: 2 },
    });
  });

  it('rejects a malformed excluded block and still rejects rows without a seed', () => {
    expect(() => parseGateInput({ rows: [ok], excluded: { noWinner: -1, finished: 0 } })).toThrow(/excluded/);
    expect(() => parseGateInput({ rows: [ok], excluded: { noWinner: 1 } })).toThrow(/excluded/);
    expect(() => parseGateInput({ rows: [{ ...ok, seed: undefined }] })).toThrow(/missing seed/);
    expect(() => parseGateInput(42)).toThrow(/\{ rows, excluded \}/);
  });
});
