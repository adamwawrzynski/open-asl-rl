import { describe, expect, it } from 'vitest';
import { pairedClusterBootstrap } from '../src/validate/stats';
import {
  ARMS,
  BASELINES,
  DEFAULT_RESAMPLES,
  DEFAULT_SEED,
  MIN_LOWER_BOUND,
  MIN_TOP3,
  decideGate,
  evaluateGate,
  majorityRanking,
  rankByLogit,
  renderGateReport,
  scoreDecision,
  typeFrequencyRanking,
  type GateSample,
  type RawDecision,
} from '../src/imitation/gate';

/** A synthetic decision: the teacher chose `chosen` of `n`; the student's logits favour `student` (its pick), the context-free baseline's ranking is `contextFree`. */
function raw(over: Partial<RawDecision> = {}): RawDecision {
  const n = over.n ?? 4;
  return {
    scenario: 'sk-s7',
    baseSeed: 'r5trn-1',
    actionType: 'move.step',
    n,
    chosen: 0,
    candidateTypes: Array.from({ length: n }, () => 0),
    studentLogits: Array.from({ length: n }, (_, i) => -i),
    contextFreeTop3: [0, 1, 2].slice(0, Math.min(3, n)),
    ...over,
  };
}

describe('[IME-002] ranking and ties', () => {
  it('ranks by logit, highest first, and equal logits by the LOWEST index (the convention of the trainer, report.tieBreak)', () => {
    expect(rankByLogit([0.1, 0.9, 0.5])).toEqual([1, 2, 0]);
    expect(rankByLogit([1, 1, 1, 1])).toEqual([0, 1, 2, 3]);
    expect(rankByLogit([0, 2, 2, 1, 2])).toEqual([1, 2, 4, 3, 0]);
  });

  it('the student is right at top-1 on a tie only when the teacher chose the lowest index among the equals', () => {
    const tied = (chosen: number) => scoreDecision(raw({ n: 4, chosen, studentLogits: [5, 5, 5, 1] }), []).arms.student;
    expect(tied(0)).toEqual({ top1: 1, top3: 1 });
    expect(tied(1)).toEqual({ top1: 0, top3: 1 });
    expect(tied(3)).toEqual({ top1: 0, top3: 0 });
  });
});

describe('[IME-002] baseline arithmetic', () => {
  it('uniform: the expected agreement 1/n per decision (top-3: min(3, n)/n), whatever the teacher chose', () => {
    const a = scoreDecision(raw({ n: 4, chosen: 3 }), []).arms.uniform;
    expect(a).toEqual({ top1: 0.25, top3: 0.75 });
    expect(scoreDecision(raw({ n: 2, chosen: 1 }), []).arms.uniform).toEqual({ top1: 0.5, top3: 1 });
    expect(scoreDecision(raw({ n: 10, chosen: 9 }), []).arms.uniform.top3).toBeCloseTo(0.3, 12);
  });

  it('when the teacher always picks the first legal action: first-legal has agreement 1.0 and uniform the mean of 1/n', () => {
    const ns = [2, 3, 4, 5, 8, 10];
    const samples = ns.map((n, i) => scoreDecision(raw({ n, chosen: 0, baseSeed: `r5trn-${i}` }), []));
    const mean = (f: (s: GateSample) => number): number => samples.reduce((a, s) => a + f(s), 0) / samples.length;
    expect(mean((s) => s.arms.firstLegal.top1)).toBe(1);
    expect(mean((s) => s.arms.firstLegal.top3)).toBe(1);
    expect(mean((s) => s.arms.uniform.top1)).toBeCloseTo(ns.reduce((a, n) => a + 1 / n, 0) / ns.length, 12);
  });

  it('first legal: top-1 is "chosen is index 0", top-3 is "chosen is among the first three legal"', () => {
    const f = (chosen: number) => scoreDecision(raw({ n: 6, chosen }), []).arms.firstLegal;
    expect(f(0)).toEqual({ top1: 1, top3: 1 });
    expect(f(2)).toEqual({ top1: 0, top3: 1 });
    expect(f(3)).toEqual({ top1: 0, top3: 0 });
  });

  it('the type frequency ranking orders the action types of the TRAIN chosen actions by count, equal counts by the lower type index, unseen types last', () => {
    expect(typeFrequencyRanking([0, 5, 2, 5, 0, 1], 6)).toEqual([1, 3, 2, 5, 0, 4]);
    expect(typeFrequencyRanking([0, 0, 0], 3)).toEqual([0, 1, 2]);
  });

  it('most frequent type: the first legal action of the most frequent type that is legal here (ranking: type rank, then index)', () => {
    const rank = [7, 3, 5]; // type 7 most frequent in the train split, then 3, then 5; every other type after them by index
    expect(majorityRanking([3, 7, 7, 5, 2], rank)).toEqual([1, 2, 0, 3, 4]);
    expect(majorityRanking([3, 5, 2], rank)).toEqual([0, 1, 2]);
    // types missing from the ranking come after the ranked ones, by type index
    expect(majorityRanking([9, 4, 4], rank)).toEqual([1, 2, 0]);
    const s = (chosen: number) => scoreDecision(raw({ n: 5, chosen, candidateTypes: [3, 7, 7, 5, 2] }), rank).arms.majorityType;
    expect(s(1)).toEqual({ top1: 1, top3: 1 });
    expect(s(2)).toEqual({ top1: 0, top3: 1 });
    expect(s(4)).toEqual({ top1: 0, top3: 0 });
  });

  it('context-free: top-1 is the first of its three ranked indices, top-3 membership; with fewer than 3 candidates the list is shorter', () => {
    const a = scoreDecision(raw({ n: 6, chosen: 4, contextFreeTop3: [2, 4, 0] }), []).arms.contextFree;
    expect(a).toEqual({ top1: 0, top3: 1 });
    expect(scoreDecision(raw({ n: 6, chosen: 2, contextFreeTop3: [2, 4, 0] }), []).arms.contextFree).toEqual({ top1: 1, top3: 1 });
    expect(scoreDecision(raw({ n: 2, chosen: 1, contextFreeTop3: [1, 0] }), []).arms.contextFree).toEqual({ top1: 1, top3: 1 });
  });

  it('refuses a malformed decision: a forced one (n < 2), a chosen index outside the list, logits of the wrong length, a context-free list of the wrong length', () => {
    expect(() => scoreDecision(raw({ n: 1, chosen: 0, studentLogits: [0], candidateTypes: [0], contextFreeTop3: [0] }), [])).toThrow(/forced|fewer than 2/);
    expect(() => scoreDecision(raw({ n: 3, chosen: 3 }), [])).toThrow(/chosen/);
    expect(() => scoreDecision(raw({ n: 3, studentLogits: [1, 2] }), [])).toThrow(/logits/);
    expect(() => scoreDecision(raw({ n: 5, contextFreeTop3: [0, 1] }), [])).toThrow(/context-free/);
    expect(() => scoreDecision(raw({ n: 5, contextFreeTop3: [0, 1, 9] }), [])).toThrow(/context-free/);
    expect(() => scoreDecision(raw({ n: 5, contextFreeTop3: [0, 1, 1] }), [])).toThrow(/context-free/);
  });
});

/**
 * `clusters` clusters (one scenario each unless `scenarios` > 1) of `per` decisions. `studentHit(i)` / `cfHit(i)` say whether the student / the context-free
 * baseline is right at top-1 in decision i; `top3Hit(i)` whether the student has the teacher's choice in its top three. n = 20 and chosen >= 3 for the rest, so
 * first legal, uniform and (types all equal) majority are weak by construction: first legal never right, uniform 0.05, majority = first legal.
 */
function synthetic(o: { clusters?: number; per?: number; studentHit: (i: number) => boolean; top3Hit?: (i: number) => boolean; cfHit?: (i: number) => boolean; scenarios?: number }): GateSample[] {
  const clusters = o.clusters ?? 60;
  const per = o.per ?? 4;
  const out: GateSample[] = [];
  let i = 0;
  for (let c = 0; c < clusters; c++) {
    for (let d = 0; d < per; d++, i++) {
      const chosen = 5 + (i % 10);
      const studentTop = o.studentHit(i) ? chosen : chosen === 5 ? 6 : 5;
      const logits = Array.from({ length: 20 }, () => 0);
      // student ranking: its pick first; the teacher's choice second when it is only a top-3 hit, else far down
      logits[studentTop] = 3;
      if (!o.studentHit(i) && (o.top3Hit?.(i) ?? true)) logits[chosen] = 2;
      const cf = o.cfHit?.(i) ?? false;
      out.push(
        scoreDecision(
          raw({
            scenario: `sc-${c % (o.scenarios ?? 1)}`,
            baseSeed: `r5trn-${c}`,
            n: 20,
            chosen,
            studentLogits: logits,
            contextFreeTop3: cf ? [chosen, 0, 1] : [0, 1, 2],
          }),
          [],
        ),
      );
    }
  }
  return out;
}

const OPTS = { resamples: 300, seed: 1 };

describe('[IME-002] the decision of the gate', () => {
  it('pass: the student beats every baseline by a lower bound above 0.05 and its top-3 is above 0.70', () => {
    const e = evaluateGate(synthetic({ studentHit: () => true }), OPTS);
    expect(e.decision.label).toBe('pass');
    expect(e.decision.pass).toBe(true);
    expect(e.decision.notBeaten).toEqual([]);
    for (const c of e.comparisons) expect(c.lo, c.baseline).toBeGreaterThan(MIN_LOWER_BOUND);
    expect(e.overall.student.top1).toBe(1);
    expect(e.overall.student.top3).toBe(1);
    expect(e.overall.uniform.top1).toBeCloseTo(0.05, 12);
    expect(e.overall.firstLegal.top1).toBe(0);
  });

  it('not better than a baseline: every baseline that was not beaten is named, the others are not (every baseline counts, not only the best)', () => {
    // the context-free baseline is right exactly where the student is: difference 0, never above 0.05; the other three are weak
    const hit = (i: number): boolean => i % 2 === 0;
    const e = evaluateGate(synthetic({ studentHit: hit, cfHit: hit, top3Hit: () => true }), OPTS);
    expect(e.decision.label).toBe('fail: not better than baseline');
    expect(e.decision.pass).toBe(false);
    expect(e.decision.notBeaten).toEqual(['contextFree']);
    const cf = e.comparisons.find((c) => c.baseline === 'contextFree')!;
    expect(cf.diff).toBe(0);
    expect(cf.lo).toBeLessThanOrEqual(MIN_LOWER_BOUND);
    for (const b of ['uniform', 'firstLegal', 'majorityType'] as const) expect(e.comparisons.find((c) => c.baseline === b)!.lo).toBeGreaterThan(MIN_LOWER_BOUND);
  });

  it('top-3 too low: the student beats the baselines but its top-3 agreement is 0.70 or lower', () => {
    // top-1 hit in 60% of the decisions, the teacher's choice in the top three in 5% more: top-3 = 0.65
    const e = evaluateGate(synthetic({ studentHit: (i) => i % 20 < 12, top3Hit: (i) => i % 20 < 13 }), OPTS);
    expect(e.overall.student.top1).toBeCloseTo(0.6, 12);
    expect(e.overall.student.top3).toBeCloseTo(0.65, 12);
    expect(e.decision.notBeaten).toEqual([]);
    expect(e.decision.label).toBe('fail: top-3 too low');
    expect(e.decision.pass).toBe(false);
  });

  it('both checks fail: the label is "not better than baseline" and the decision also records the low top-3', () => {
    const hit = (i: number): boolean => i % 20 < 8;
    const e = evaluateGate(synthetic({ studentHit: hit, cfHit: hit, top3Hit: (i) => i % 20 < 10 }), OPTS);
    expect(e.decision.label).toBe('fail: not better than baseline');
    expect(e.decision.top3Low).toBe(true);
    expect(e.decision.notBeaten).toEqual(['contextFree']);
  });

  it('the thresholds are strict: a lower bound of exactly 0.05 does not pass, a top-3 of exactly 0.70 does not pass', () => {
    const lowers = { uniform: 0.2, firstLegal: 0.2, majorityType: 0.2, contextFree: 0.2 };
    expect(decideGate({ lowerBounds: lowers, top3: 0.7001 }).label).toBe('pass');
    expect(decideGate({ lowerBounds: lowers, top3: 0.7 }).label).toBe('fail: top-3 too low');
    expect(decideGate({ lowerBounds: { ...lowers, majorityType: 0.05 }, top3: 0.9 }).label).toBe('fail: not better than baseline');
    expect(decideGate({ lowerBounds: { ...lowers, majorityType: 0.0500001 }, top3: 0.9 }).label).toBe('pass');
    expect(decideGate({ lowerBounds: { ...lowers, uniform: -1, contextFree: 0.01 }, top3: 0.9 }).notBeaten).toEqual(['uniform', 'contextFree']);
    expect(MIN_LOWER_BOUND).toBe(0.05);
    expect(MIN_TOP3).toBe(0.7);
  });
});

describe('[IME-002] the paired cluster bootstrap', () => {
  it('uses the clusters (scenario, baseSeed): the same baseSeed in two scenarios is two clusters', () => {
    const e = evaluateGate(synthetic({ clusters: 30, per: 3, scenarios: 2, studentHit: () => true }), OPTS);
    expect(e.clusters).toBe(30); // baseSeed r5trn-c is unique per cluster here
    const same = [scoreDecision(raw({ scenario: 'a', baseSeed: 'r5trn-1', chosen: 0 }), []), scoreDecision(raw({ scenario: 'b', baseSeed: 'r5trn-1', chosen: 0 }), []), scoreDecision(raw({ scenario: 'a', baseSeed: 'r5trn-1', chosen: 1 }), [])];
    expect(evaluateGate(same, OPTS).clusters).toBe(2);
  });

  it('is seeded: the same samples and seed give the same bounds, another seed gives other bounds, the defaults are 2000 resamples and seed 1', () => {
    const hit = (i: number): boolean => (i * 7919) % 11 < 7;
    const s = synthetic({ studentHit: hit, cfHit: (i) => (i * 104729) % 13 < 4 });
    const a = evaluateGate(s, OPTS);
    const b = evaluateGate(s, OPTS);
    const c = evaluateGate(s, { resamples: 300, seed: 2 });
    expect(a.comparisons).toEqual(b.comparisons);
    expect(a.comparisons.map((x) => x.lo)).not.toEqual(c.comparisons.map((x) => x.lo));
    expect(DEFAULT_RESAMPLES).toBe(2000);
    expect(DEFAULT_SEED).toBe(1);
    expect(a.bootstrap).toEqual({ resamples: 300, seed: 1, level: 0.95 });
  });

  it('the difference is student top-1 minus the baseline top-1 on the same samples, point estimate and interval', () => {
    const e = evaluateGate(synthetic({ clusters: 40, per: 3, studentHit: (i) => i % 2 === 0, cfHit: (i) => i % 4 === 0 }), OPTS);
    const cf = e.comparisons.find((c) => c.baseline === 'contextFree')!;
    // 120 decisions: i even for 60, i % 4 == 0 for 30
    expect(cf.studentTop1).toBeCloseTo(0.5, 12);
    expect(cf.baselineTop1).toBeCloseTo(0.25, 12);
    expect(cf.diff).toBeCloseTo(0.25, 12);
    expect(cf.lo).toBeLessThan(cf.diff);
    expect(cf.hi).toBeGreaterThan(cf.diff);
    expect(e.comparisons.map((c) => c.baseline)).toEqual([...BASELINES]);
  });

  it('is the 95% interval of validate/stats.ts pairedClusterBootstrap over the clusters, for every baseline', () => {
    const s = synthetic({ clusters: 40, per: 3, studentHit: (i) => (i * 7919) % 11 < 7, cfHit: (i) => (i * 104729) % 13 < 4 });
    const e = evaluateGate(s, { resamples: 200, seed: 5 });
    const clusters = new Map<string, GateSample[]>();
    for (const x of s) clusters.set(`${x.scenario}|${x.baseSeed}`, [...(clusters.get(`${x.scenario}|${x.baseSeed}`) ?? []), x]);
    for (const c of e.comparisons) {
      const direct = pairedClusterBootstrap([...clusters.values()].map((g) => g.map((x) => [x.arms.student.top1, x.arms[c.baseline].top1] as const)), { seed: 5, resamples: 200, level: 0.95 });
      expect([c.lo, c.hi, c.diff]).toEqual([direct.lo, direct.hi, direct.diff]);
    }
  });

  it('refuses no samples', () => {
    expect(() => evaluateGate([], OPTS)).toThrow(/no samples/);
  });
});

describe('[IME-002] the tables of the report', () => {
  const samples = [
    scoreDecision(raw({ scenario: 'sk-s7', actionType: 'move.step', n: 4, chosen: 0, baseSeed: 'r5trn-1' }), []),
    scoreDecision(raw({ scenario: 'sk-s7', actionType: 'fire', n: 4, chosen: 2, baseSeed: 'r5trn-2' }), []),
    scoreDecision(raw({ scenario: 'lma-6', actionType: 'move.step', n: 5, chosen: 1, baseSeed: 'r5trn-3' }), []),
  ];

  it('lists per scenario and per action type of the teacher choice the counts and the top-1 and top-3 of the student and of every baseline', () => {
    const e = evaluateGate(samples, { resamples: 50, seed: 1 });
    expect(e.perScenario.map((r) => r.name)).toEqual(['lma-6', 'sk-s7']);
    expect(e.perScenario[1]).toMatchObject({ name: 'sk-s7', samples: 2 });
    expect(e.perScenario[1]!.arms.firstLegal).toEqual({ top1: 0.5, top3: 1 });
    expect(e.perActionType.map((r) => r.name)).toEqual(['fire', 'move.step']);
    expect(e.perActionType[1]).toMatchObject({ name: 'move.step', samples: 2 });
    for (const row of [...e.perScenario, ...e.perActionType]) expect(Object.keys(row.arms)).toEqual([...ARMS]);
    expect(e.samples).toBe(3);
  });

  it('renders the decision, the counts with the forced decisions left out, the hashes, the baseline table, every table and the stop line of a failing gate', () => {
    const e = evaluateGate(samples, { resamples: 50, seed: 1 });
    const text = renderGateReport({
      evaluation: e,
      forced: 12,
      settings: { resamples: 2000, seed: 1, force: false, overwrote: false, nonDefault: false },
      dataset: { path: '/d', hash: 'DATASETHASH', engineCommit: 'ENGINEPIN', counts: { train: 5, validation: 2, test: 3 } },
      model: { path: '/m', hash: 'MODELHASH', fileSha256: 'FILEHASH', datasetHash: 'DATASETHASH' },
      baseline: { path: '/b.json', configHash: 'CFHASH' },
      command: 'arena imitation-gate --dataset /d',
      loadavg: null,
    });
    expect(text).toContain('# Imitation gate (IME-002)');
    expect(text).toContain(`**${e.decision.label}**`);
    expect(text).toContain('DATASETHASH');
    expect(text).toContain('ENGINEPIN');
    expect(text).toContain('MODELHASH');
    expect(text).toContain('CFHASH');
    expect(text).toMatch(/12 forced decisions/i);
    expect(text).toContain('arena imitation-gate --dataset /d');
    for (const name of ['sk-s7', 'lma-6', 'fire', 'move.step', 'uniform', 'first legal', 'most frequent type', 'context-free']) expect(text).toContain(name);
    expect(text).toMatch(/lowest index/i);
    expect(text).toMatch(/no acceptance run/i);
  });

  it('a passing gate does not say that the experiment stops', () => {
    const e = evaluateGate(synthetic({ studentHit: () => true }), OPTS);
    const text = renderGateReport({
      evaluation: e,
      forced: 0,
      settings: { resamples: 2000, seed: 1, force: false, overwrote: false, nonDefault: false },
      dataset: { path: '/d', hash: 'H', engineCommit: 'E', counts: { train: 1, validation: 1, test: 1 } },
      model: { path: '/m', hash: 'M', fileSha256: 'F', datasetHash: 'H' },
      baseline: { path: '/b.json', configHash: 'C' },
      command: 'c',
      loadavg: null,
    });
    expect(text).toContain('**pass**');
    expect(text).not.toMatch(/no acceptance run/i);
  });

  it('lists the low top-3 next to a "not better than baseline" label', () => {
    const hit = (i: number): boolean => i % 20 < 8;
    const e = evaluateGate(synthetic({ studentHit: hit, cfHit: hit, top3Hit: (i) => i % 20 < 10 }), OPTS);
    const text = renderGateReport({
      evaluation: e,
      forced: 0,
      settings: { resamples: 2000, seed: 1, force: false, overwrote: false, nonDefault: false },
      dataset: { path: '/d', hash: 'H', engineCommit: 'E', counts: { train: 1, validation: 1, test: 1 } },
      model: { path: '/m', hash: 'M', fileSha256: 'F', datasetHash: 'H' },
      baseline: { path: '/b.json', configHash: 'C' },
      command: 'c',
      loadavg: null,
    });
    expect(text).toContain('fail: not better than baseline');
    expect(text).toMatch(/top-3[^\n]*(too low|0\.70)/i);
    expect(text).toMatch(/not beaten[^\n]*context-free|context-free[^\n]*not beaten/i);
  });
});
