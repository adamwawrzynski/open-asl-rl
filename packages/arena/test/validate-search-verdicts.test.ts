import { describe, expect, it } from 'vitest';
import { SEARCH_SCENARIOS, searchCanaries } from '../src/validate/search-plan';
import {
  INSUFFICIENT_MESSAGE,
  SEARCH_THRESHOLDS,
  armRow,
  decideSearch,
  evaluateSearchCandidate,
  type SearchEvidence,
  type SearchGame,
  type StatsFn,
} from '../src/validate/search-verdicts';

/** Games of an arm: `scenarios` x `seeds` x plain/mirrored; `win(scenario, seedIndex, mirror)` decides each one. */
function games(seeds: number, win: (scenario: string, k: number, mirror: boolean) => boolean, scenarios: readonly string[] = SEARCH_SCENARIOS, cost: (s: string, k: number, m: boolean) => number | null = () => 1): SearchGame[] {
  const out: SearchGame[] = [];
  for (const scenario of scenarios) {
    for (let k = 0; k < seeds; k++) {
      for (const mirror of [false, true]) out.push({ scenario, seed: `sval-${k}`, mirror, win: win(scenario, k, mirror), capped: false, failed: false, coreSeconds: cost(scenario, k, mirror) });
    }
  }
  return out;
}

const CANARIES = searchCanaries();

/** An evidence in which the candidate equals the default everywhere (default wins half of SV1, 80% of SV2, 40% of SV4), nothing failed. */
function evidence(over: Partial<SearchEvidence> = {}): SearchEvidence {
  const same = (seeds: number, p: number): { cand: SearchGame[]; def: SearchGame[] } => ({ cand: games(seeds, (_, k) => k % 10 < p * 10), def: games(seeds, (_, k) => k % 10 < p * 10) });
  return {
    sv1: same(22, 0.5),
    sv2: same(14, 0.8),
    sv4: same(14, 0.4),
    t1: null,
    canaries: CANARIES,
    swallowedErrors: 0,
    candidateCapped: 0,
    defaultFailed: 0,
    defaultCapped: 0,
    candidateFailed: 0,
    comparatorFailed: 0,
    comparatorCapped: 0,
    ...over,
  };
}

/** A stub of the bootstrap: the numbers of each check by name (the n is the number of pairs). */
function stub(table: Record<string, { diff: number; lo: number; hi?: number }>): StatsFn {
  return (pairs, name) => {
    const row = table[name] ?? { diff: 0.5, lo: 0.4 };
    return { n: pairs.length, diff: row.diff, lo: row.lo, hi: row.hi ?? row.lo + 0.1 };
  };
}
const GOOD = { SV1: { diff: 0.07, lo: 0.02 }, 'SV1-t1': { diff: 0.03, lo: 0.01 }, SV2: { diff: 0, lo: -0.01 }, SV4: { diff: 0, lo: -0.02 } };
const judge = (e: SearchEvidence, table: Record<string, { diff: number; lo: number; hi?: number }> = GOOD) => evaluateSearchCandidate(e, { seed: 'sval|mcts2', stats: stub(table) });

describe('[SEA-004] SV1: attacker against the default H2 defender', () => {
  it('[SEA-004] a gain of exactly 0.05 with the paired interval above 0 passes', () => {
    const v = judge(evidence(), { ...GOOD, SV1: { diff: 0.05, lo: 0.0001 } });
    expect(v.sv1.verdict).toBe('pass');
    expect(v.sv1.games).toBe(616);
  });

  it('[SEA-004] a gain just under 0.05 fails, whatever the interval', () => {
    const v = judge(evidence(), { ...GOOD, SV1: { diff: 0.0499, lo: 0.03 } });
    expect(v.sv1.verdict).toBe('fail');
    expect(v.sv1.reason).toMatch(/below 0\.05/);
  });

  it('[SEA-004] a lower bound of exactly 0 fails (it must lie above 0), a negative one fails, a tiny positive one passes', () => {
    expect(judge(evidence(), { ...GOOD, SV1: { diff: 0.06, lo: 0 } }).sv1.verdict).toBe('fail');
    expect(judge(evidence(), { ...GOOD, SV1: { diff: 0.06, lo: -0.01 } }).sv1.verdict).toBe('fail');
    expect(judge(evidence(), { ...GOOD, SV1: { diff: 0.06, lo: 1e-6 } }).sv1.verdict).toBe('pass');
    expect(judge(evidence(), { ...GOOD, SV1: { diff: 0.06, lo: 0 } }).sv1.reason).toMatch(/does not lie above 0/);
  });

  it('[SEA-004] fewer than 600 games is insufficient data, never a pass', () => {
    const few = { cand: games(22, () => true).slice(0, 599), def: games(22, () => false).slice(0, 599) };
    const v = judge(evidence({ sv1: few }));
    expect(v.sv1.verdict).toBe('insufficient data');
    expect(v.sv1.reason).toMatch(/599 games, fewer than the 600 required/);
    expect(SEARCH_THRESHOLDS.sv1.minGames).toBe(600);
  });

  it('[SEA-004] without heuristic2-t1 the result says the comparison with tuned Heuristic 2 was not possible, and the verdict is unaffected', () => {
    const v = judge(evidence({ t1: null }));
    expect(v.sv1.t1).toMatchObject({ available: false });
    expect(v.sv1.t1.note).toMatch(/comparison with tuned Heuristic 2 was not possible/);
    expect(v.sv1.verdict).toBe('pass');
  });

  it('[SEA-004] with heuristic2-t1 the search bot must also exceed it with a paired interval above 0; a lower bound of 0 fails', () => {
    const t1 = games(22, (_, k) => k % 10 < 4);
    const pass = judge(evidence({ t1 }), { ...GOOD, 'SV1-t1': { diff: 0.001, lo: 0.0001 } });
    expect(pass.sv1.t1).toMatchObject({ available: true, games: 616 });
    expect(pass.sv1.verdict).toBe('pass');
    const fail = judge(evidence({ t1 }), { ...GOOD, 'SV1-t1': { diff: 0.03, lo: 0 } });
    expect(fail.sv1.verdict).toBe('fail');
    expect(fail.sv1.reason).toMatch(/heuristic2-t1/);
    expect(fail.verdict).toBe('rejected');
  });

  it('[SEA-004] heuristic2-t1 needs no gain of 0.05: only its interval above 0', () => {
    const t1 = games(22, () => false);
    expect(judge(evidence({ t1 }), { ...GOOD, 'SV1-t1': { diff: 0.01, lo: 0.001 } }).sv1.verdict).toBe('pass');
  });

  it('[SEA-004] t1 games that are not the same games as SV1 are refused, not paired by position', () => {
    const t1 = games(22, () => false).slice(0, 500);
    expect(() => judge(evidence({ t1 }))).toThrow(/differ/);
  });
});

describe('[SEA-004] SV2: attacker against pass, non-inferiority 0.02', () => {
  it('[SEA-004] the lower bound of the paired interval of (search - default) must be above -0.02; exactly -0.02 fails', () => {
    expect(judge(evidence(), { ...GOOD, SV2: { diff: -0.01, lo: -0.0199 } }).sv2.verdict).toBe('pass');
    const f = judge(evidence(), { ...GOOD, SV2: { diff: -0.01, lo: -0.02 } });
    expect(f.sv2.verdict).toBe('fail');
    expect(f.sv2.reason).toMatch(/not above -0\.02/);
    expect(judge(evidence(), { ...GOOD, SV2: { diff: 0.1, lo: -0.05 } }).sv2.verdict).toBe('fail');
  });

  it('[SEA-004] fewer than 392 games is insufficient data', () => {
    const e = evidence({ sv2: { cand: games(14, () => true).slice(0, 391), def: games(14, () => true).slice(0, 391) } });
    expect(judge(e).sv2.verdict).toBe('insufficient data');
    expect(SEARCH_THRESHOLDS.sv2.minGames).toBe(392);
  });
});

describe('[SEA-004] SV4: defender against the default H2 attacker, non-inferiority 0.03', () => {
  it('[SEA-004] the lower bound must be above -0.03; exactly -0.03 fails; -0.0299 passes', () => {
    expect(judge(evidence(), { ...GOOD, SV4: { diff: -0.01, lo: -0.0299 } }).sv4.verdict).toBe('pass');
    const f = judge(evidence(), { ...GOOD, SV4: { diff: -0.01, lo: -0.03 } });
    expect(f.sv4.verdict).toBe('fail');
    expect(f.sv4.reason).toMatch(/not above -0\.03/);
  });

  it('[SEA-004] fewer than 392 games is insufficient data', () => {
    const e = evidence({ sv4: { cand: games(14, () => true).slice(0, 100), def: games(14, () => true).slice(0, 100) } });
    expect(judge(e).sv4.verdict).toBe('insufficient data');
  });
});

describe('[SEA-004] SV3: the canary scenarios, at most 2 wins fewer on the first 20 games', () => {
  const canary = CANARIES[0]!;
  /** SV2 in which the default wins the first `defWins` of the first 20 games of `canary` and the candidate the first `candWins`. */
  const sv2With = (defWins: number, candWins: number): SearchEvidence['sv2'] => {
    const rank = (k: number, mirror: boolean): number => 2 * k + (mirror ? 1 : 0);
    return {
      def: games(14, (s, k, m) => (s === canary ? rank(k, m) < defWins : true)),
      cand: games(14, (s, k, m) => (s === canary ? rank(k, m) < candWins : true)),
    };
  };

  it('[SEA-004] the canaries are among the 14 scenarios and are the ones the evidence names', () => {
    expect(CANARIES.length).toBeGreaterThan(0);
    for (const c of CANARIES) expect(SEARCH_SCENARIOS).toContain(c);
    expect(judge(evidence()).sv3.rows.map((r) => r.scenario)).toEqual(CANARIES);
  });

  it('[SEA-004] 2 wins fewer than the default passes, 3 fewer fails', () => {
    const two = judge(evidence({ sv2: sv2With(20, 18) }));
    expect(two.sv3.rows.find((r) => r.scenario === canary)).toMatchObject({ games: 20, defWins: 20, candWins: 18, loss: 2, verdict: 'pass' });
    expect(two.sv3.verdict).toBe('pass');
    const three = judge(evidence({ sv2: sv2With(20, 17) }));
    expect(three.sv3.verdict).toBe('fail');
    expect(three.sv3.failedScenarios).toEqual([canary]);
    expect(three.sv3.reason).toContain(canary);
    expect(SEARCH_THRESHOLDS.sv3).toEqual({ games: 20, maxLoss: 2 });
  });

  it('[SEA-004] more wins than the default is a pass', () => {
    expect(judge(evidence({ sv2: sv2With(15, 20) })).sv3.verdict).toBe('pass');
  });

  it('[SEA-004] only the first 20 games of a canary count (the other 8 of the 28 do not)', () => {
    // the candidate loses all 8 later games: 20 of the first 20 won, 12 of the last 8 ... still a pass
    const e = evidence({
      sv2: {
        def: games(14, () => true),
        cand: games(14, (s, k) => !(s === canary && k >= 10)),
      },
    });
    const row = judge(e).sv3.rows.find((r) => r.scenario === canary)!;
    expect(row).toMatchObject({ games: 20, candWins: 20, defWins: 20, loss: 0 });
  });

  it('[SEA-004] the games are ordered by seed number and plain before mirrored, whatever the order of the list', () => {
    const e = sv2With(20, 17);
    const shuffled = { def: [...e.def].reverse(), cand: [...e.cand].reverse() };
    expect(judge(evidence({ sv2: shuffled })).sv3.rows.find((r) => r.scenario === canary)).toMatchObject({ games: 20, defWins: 20, candWins: 17, loss: 3 });
  });

  it('[SEA-004] a scenario that is not a canary may lose any number of wins without failing SV3', () => {
    const other = SEARCH_SCENARIOS.find((s) => !CANARIES.includes(s))!;
    const e = evidence({ sv2: { def: games(14, () => true), cand: games(14, (s) => s !== other) } });
    expect(judge(e).sv3.verdict).toBe('pass');
  });

  it('[SEA-004] a canary with fewer than 20 games is insufficient data; a failing canary outweighs it', () => {
    const e = evidence({ sv2: { def: games(14, () => true).filter((g) => !(g.scenario === canary && g.seed !== 'sval-0')), cand: games(14, () => true).filter((g) => !(g.scenario === canary && g.seed !== 'sval-0')) } });
    expect(judge(e).sv3.verdict).toBe('insufficient data');
    const worse = games(14, (s) => s !== CANARIES[1]);
    const both = evidence({ sv2: { def: games(14, () => true).filter((g) => !(g.scenario === canary && g.seed !== 'sval-0')), cand: worse.filter((g) => !(g.scenario === canary && g.seed !== 'sval-0')) } });
    expect(judge(both).sv3.verdict).toBe('fail');
  });

  it('[SEA-004] Reject on a canary: SV1 gain 0.07 with the interval above 0, but 4 of 20 wins lost on a canary, is rejected', () => {
    const v = judge(evidence({ sv2: sv2With(20, 16) }), { ...GOOD, SV1: { diff: 0.07, lo: 0.03 } });
    expect(v.sv1.verdict).toBe('pass');
    expect(v.sv3.verdict).toBe('fail');
    expect(v.verdict).toBe('rejected');
    expect(v.accepted).toBe(false);
    expect(v.message).toBe('rejected');
  });
});

describe('[SEA-004] SV5 and the precedence of the verdict', () => {
  const failedGame = (g: SearchGame): SearchGame => ({ ...g, win: false, failed: true, coreSeconds: null });
  const cappedGame = (g: SearchGame): SearchGame => ({ ...g, win: false, capped: true });

  it('[SEA-004] all five checks passing is accepted', () => {
    const v = judge(evidence());
    expect(v.sv5).toMatchObject({ verdict: 'pass', failedGames: 0, swallowedErrors: 0 });
    expect(v.verdict).toBe('accepted');
    expect(v.accepted).toBe(true);
    expect(v.message).toBe('accepted');
    expect(v.completeness.complete).toBe(true);
  });

  it('[SEA-004] a swallowed error of the search bot fails SV5 and rejects', () => {
    const v = judge(evidence({ swallowedErrors: 1 }));
    expect(v.sv5.verdict).toBe('fail');
    expect(v.sv5.reason).toMatch(/1 swallowed error/);
    expect(v.verdict).toBe('rejected');
  });

  it('[SEA-004] a failed, crashed or timed-out game of the candidate, the default or t1 is insufficient data (SV5 fails too), never accepted', () => {
    for (const over of [{ candidateFailed: 1 }, { defaultFailed: 1 }, { comparatorFailed: 1 }] as const) {
      const v = judge(evidence(over));
      expect(v.sv5.verdict, JSON.stringify(over)).toBe('fail');
      expect(v.verdict, JSON.stringify(over)).toBe('insufficient data');
      expect(v.accepted).toBe(false);
      expect(v.message).toBe(INSUFFICIENT_MESSAGE);
      expect(v.completeness.complete).toBe(false);
    }
    expect(INSUFFICIENT_MESSAGE).toBe('insufficient data (rerun the same --out)');
  });

  it('[SEA-004] a failed game outweighs a failed check: insufficient data, not rejected (the missing game could turn the check either way)', () => {
    const v = judge(evidence({ candidateFailed: 1 }), { ...GOOD, SV1: { diff: 0.01, lo: -0.05 } });
    expect(v.sv1.verdict).toBe('fail');
    expect(v.verdict).toBe('insufficient data');
  });

  it('[SEA-004] a capped game of the candidate is rejected, even with a failed game beside it', () => {
    expect(judge(evidence({ candidateCapped: 1 })).verdict).toBe('rejected');
    expect(judge(evidence({ candidateCapped: 1, defaultFailed: 3 })).verdict).toBe('rejected');
    expect(judge(evidence({ candidateCapped: 1 })).sv5.verdict).toBe('fail');
  });

  it('[SEA-004] a capped game of the default or of heuristic2-t1 is insufficient data, not rejected and not accepted', () => {
    for (const over of [{ defaultCapped: 1 }, { comparatorCapped: 1 }] as const) {
      const v = judge(evidence(over));
      expect(v.verdict, JSON.stringify(over)).toBe('insufficient data');
      expect(v.completeness.reason).toMatch(/capped/);
    }
  });

  it('[SEA-004] swallowed errors with an incomplete data set stay insufficient data until the rerun', () => {
    expect(judge(evidence({ swallowedErrors: 2, defaultFailed: 1 })).verdict).toBe('insufficient data');
  });

  it('[SEA-004] few games with all else passing is insufficient data, never accepted', () => {
    const v = judge(evidence({ sv4: { cand: games(1, () => true), def: games(1, () => true) } }));
    expect(v.verdict).toBe('insufficient data');
    expect(v.accepted).toBe(false);
  });

  it('[SEA-004] a failed SV1 is rejected even when the others pass', () => {
    const v = judge(evidence({ t1: null }), { ...GOOD, SV1: { diff: 0.04, lo: 0.01 } });
    expect(v.verdict).toBe('rejected');
  });

  it('[SEA-004] failed and capped games are non-wins that stay in the denominator of the win rate', () => {
    const arm = games(1, (_, k) => k === 0).slice(0, 20);
    arm[3] = failedGame(arm[3]!);
    arm[4] = cappedGame(arm[4]!);
    const row = armRow(arm);
    expect(row).toMatchObject({ games: 20, failed: 1, capped: 1 });
    expect(row.wins).toBe(arm.filter((g) => g.win).length);
    expect(row.winRate).toBeCloseTo(row.wins / 20, 12);
  });
});

describe('[SEA-004] core-seconds per game next to the win rate', () => {
  it('[SEA-004] the median and the p90 are nearest-rank over the games that have a record, with the total', () => {
    const costs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const arm = costs.map((c, i): SearchGame => ({ scenario: 'sk-s7', seed: `sval-${i}`, mirror: false, win: i < 4, capped: false, failed: false, coreSeconds: c }));
    const row = armRow(arm);
    expect(row.median).toBe(5); // rank ceil(0.5 x 10) = 5
    expect(row.p90).toBe(9); // rank ceil(0.9 x 10) = 9
    expect(row.totalCoreSeconds).toBe(55);
    expect(row.winRate).toBe(0.4);
    expect(row.games).toBe(10);
  });

  it('[SEA-004] a failed game (no cost) is not in the cost sample but is in the games and the denominator', () => {
    const arm: SearchGame[] = [
      { scenario: 'a', seed: 'sval-0', mirror: false, win: true, capped: false, failed: false, coreSeconds: 2 },
      { scenario: 'a', seed: 'sval-1', mirror: false, win: false, capped: false, failed: true, coreSeconds: null },
    ];
    const row = armRow(arm);
    expect(row).toMatchObject({ games: 2, failed: 1, withCost: 1, median: 2, p90: 2, winRate: 0.5, totalCoreSeconds: 2 });
  });

  it('[SEA-004] one failure among 20 games leaves the win rate at wins / 20', () => {
    const arm = games(1, () => true).slice(0, 20).map((g, i) => (i === 7 ? { ...g, win: false, failed: true, coreSeconds: null } : g));
    expect(armRow(arm).winRate).toBeCloseTo(19 / 20, 12);
  });

  it('[SEA-004] an empty arm has no rate and no cost, not NaN-looking numbers that pass a check', () => {
    const row = armRow([]);
    expect(row.games).toBe(0);
    expect(Number.isNaN(row.winRate)).toBe(true);
    expect(Number.isNaN(row.median)).toBe(true);
  });
});

describe('[SEA-004] the real bootstrap (paired, seeded)', () => {
  it('[SEA-004] the same evidence and seed give the same numbers; a big gain passes SV1, equal play does not', () => {
    const better = evidence({ sv1: { cand: games(22, (_, k) => k % 10 < 8), def: games(22, (_, k) => k % 10 < 5) } });
    const a = evaluateSearchCandidate(better, { seed: 'sval|mcts2', resamples: 300 });
    const b = evaluateSearchCandidate(better, { seed: 'sval|mcts2', resamples: 300 });
    expect(a.sv1).toEqual(b.sv1);
    expect(a.sv1.gain).toBeCloseTo(6 / 22, 9); // 18 of 22 seeds against 12 of 22
    expect(a.sv1.verdict).toBe('pass');
    const equal = evaluateSearchCandidate(evidence(), { seed: 'sval|mcts2', resamples: 300 });
    expect(equal.sv1.verdict).toBe('fail');
    expect(equal.sv1.gain).toBe(0);
  });

  it('[SEA-004] mismatched or duplicated games are refused, not paired by position', () => {
    const e = evidence();
    expect(() => judge({ ...e, sv1: { cand: e.sv1.cand.slice(1), def: e.sv1.def } })).toThrow(/differ/);
    expect(() => judge({ ...e, sv2: { cand: [...e.sv2.cand.slice(1), e.sv2.cand[1]!], def: e.sv2.def } })).toThrow(/twice|unmatched/);
  });
});

describe('[SEA-004] the decision', () => {
  const cand = { spec: 'mcts2+eyJzaW1zIjozMn0', paramsHash: 'abc123', budget: 32 };

  it('[SEA-004] accepted names the configuration and its parameter hash', () => {
    const d = decideSearch(judge(evidence()), cand);
    expect(d.outcome).toBe('accepted');
    expect(d.accepted).toBe(true);
    expect(d.summary).toContain('mcts2+eyJzaW1zIjozMn0');
    expect(d.summary).toContain('abc123');
    expect(d.summary).toContain('32');
  });

  it('[SEA-004] a rejection is "no accepted improvement"', () => {
    const d = decideSearch(judge(evidence(), { ...GOOD, SV1: { diff: 0.01, lo: -0.01 } }), cand);
    expect(d).toMatchObject({ outcome: 'no accepted improvement', accepted: false, summary: 'no accepted improvement' });
  });

  it('[SEA-004] insufficient data is never accepted and says to rerun the same --out', () => {
    const d = decideSearch(judge(evidence({ candidateFailed: 2 })), cand);
    expect(d).toMatchObject({ outcome: 'insufficient data', accepted: false, summary: 'insufficient data (rerun the same --out)' });
  });
});
