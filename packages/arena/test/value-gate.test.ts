import { VALUE_FEATURE_NAMES, rngFor, scenarioAttacker, valueFeatures } from '@asl/bots';
import { newGame, scenarioById } from '@asl/content';
import type { Engine, GameState } from '@asl/engine';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../../../vendor/open-asl/packages/bots/src/search/eval';
import { gate as r3Gate, type GateRow } from '../src/search/gate';
import {
  GATE_TURNS,
  R3_BASELINE_AUC,
  aucByGroup,
  baselineReproduced,
  calibrationTable,
  decideValueGate,
  evaluateFromFeatures,
  logLoss,
  pairedAucDifference,
  pooledAuc,
} from '../src/value/gate';
import { rng } from './valueFixtures';

const idx = (name: string): number => VALUE_FEATURE_NAMES.indexOf(name);
const vec = (set: Record<string, number>): number[] => {
  const x = Array.from({ length: VALUE_FEATURE_NAMES.length }, () => 0);
  for (const [k, v] of Object.entries(set)) x[idx(k)] = v;
  return x;
};

describe('[VEX-002] evaluateFromFeatures: the hand-weighted evaluate from the feature vector', () => {
  it('[VEX-002] is clip(0.4 P + 0.3 M + 0.3 A), P, M and A taken by name', () => {
    expect(evaluateFromFeatures(vec({ P: 1, M: 0.5, A: -0.5 }))).toBeCloseTo(0.4, 12);
    expect(evaluateFromFeatures(vec({ P: -0.5, M: 0.2, A: 0.1, pAtt: 9, lAtt: -7, turnFrac: 0.5 }))).toBeCloseTo(-0.2 + 0.06 + 0.03, 12);
    expect(evaluateFromFeatures(vec({}))).toBe(0);
  });

  it('[VEX-002] clips to [-1, 1]', () => {
    expect(evaluateFromFeatures(vec({ P: 5, M: 5, A: 5 }))).toBe(1);
    expect(evaluateFromFeatures(vec({ P: -5, M: -5, A: -5 }))).toBe(-1);
  });

  it('[VEX-002] refuses a vector of the wrong length', () => {
    expect(() => evaluateFromFeatures([1, 2, 3])).toThrow(/25/);
  });

  it('[VEX-002] equals the fork evaluate(view, attacker, engine) on real positions of two search scenarios', () => {
    function play(id: string, n: number): { engine: Engine; state: GameState } {
      const { engine, state: s0 } = newGame(scenarioById(id)!, 'gate-consistency', { los: 'grid' });
      const rand = rngFor('gate-consistency', 'driver', 'random');
      let state = s0;
      for (let i = 0; i < n && !state.result; i++) {
        const dec = engine.currentDecision(state);
        if (!dec) break;
        const legal = engine.legalActions(state, dec.owner);
        if (legal.length === 0) break;
        state = engine.submit(state, legal[Math.floor(rand() * legal.length)]!).state;
      }
      return { engine, state };
    }
    let checked = 0;
    for (const id of ['sk-s7', 'lma-6']) {
      const attacker = scenarioAttacker(scenarioById(id)!);
      for (const n of [0, 15, 40]) {
        const { engine, state } = play(id, n);
        if (state.result) continue;
        const side = engine.currentDecision(state)!.owner;
        const fromFeatures = evaluateFromFeatures(valueFeatures(state, side, engine));
        expect(fromFeatures, `${id} after ${n} decisions`).toBe(evaluate(state, attacker, engine));
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(4);
  }, 60_000);
});

describe('[VEX-002] baseline check', () => {
  it('[VEX-002] R3_BASELINE_AUC is 0.656 and the gate rows are Player Turn 2 and 4', () => {
    expect(R3_BASELINE_AUC).toBe(0.656);
    expect([...GATE_TURNS]).toEqual([2, 4]);
  });

  it('[VEX-002] reproduces the baseline: the pooled AUC rounded to 3 decimals equals 0.656 (0.6564 passes, 0.6571 fails)', () => {
    expect(baselineReproduced(0.656)).toBe(true);
    expect(baselineReproduced(0.6564)).toBe(true);
    expect(baselineReproduced(0.6571)).toBe(false);
    expect(baselineReproduced(0.6554)).toBe(false);
    expect(baselineReproduced(Number.NaN)).toBe(false);
  });
});

// A small deterministic data set: `clusters` clusters of (scenario, baseSeed), `perCluster` rows each, scores built from the label.
function data(clusters: number, perCluster: number, signal: number, rngSeed = 3): { rows: { scenario: string; baseSeed: string; attackerWon: boolean }[]; scores: number[] } {
  const next = rng(rngSeed);
  const rows: { scenario: string; baseSeed: string; attackerWon: boolean }[] = [];
  const scores: number[] = [];
  for (let c = 0; c < clusters; c++) {
    const won = next() < 0.5;
    for (let k = 0; k < perCluster; k++) {
      rows.push({ scenario: ['a', 'b', 'c'][c % 3]!, baseSeed: `gate-${c}`, attackerWon: won });
      scores.push((won ? signal : -signal) + (next() - 0.5) * 2);
    }
  }
  return { rows, scores };
}

describe('[VEX-002] pairedAucDifference: the paired cluster bootstrap of the AUC difference', () => {
  it('[VEX-002] gives both pooled AUCs, their difference and a 95% percentile interval around it', () => {
    const { rows, scores: a } = data(60, 4, 1.0);
    const { scores: b } = data(60, 4, 0.2, 9);
    const r = pairedAucDifference(rows, a, b, { resamples: 300, seed: 1 });
    expect(r.aucA).toBe(pooledAuc(rows, a));
    expect(r.aucB).toBe(pooledAuc(rows, b));
    expect(r.diff).toBe(r.aucA - r.aucB);
    expect(r.aucA).toBeGreaterThan(r.aucB);
    expect(r.ci).not.toBeNull();
    const [lo, hi] = r.ci!;
    expect(lo).toBeLessThan(r.diff);
    expect(hi).toBeGreaterThan(r.diff);
    expect(lo).toBeGreaterThan(0);
    expect(r.clusters).toBe(60);
    expect(r.resamples).toBe(300);
    expect(r.resamplesUsed).toBe(300);
  });

  it('[VEX-002] the defaults are 2000 resamples and seed 1', () => {
    const { rows, scores } = data(12, 2, 0.5);
    const r = pairedAucDifference(rows, scores, scores);
    expect(r.resamples).toBe(2000);
    expect(r.ci).toEqual(pairedAucDifference(rows, scores, scores, { resamples: 2000, seed: 1 }).ci);
  });

  it('[VEX-002] is deterministic for a seed, and another seed draws other resamples', () => {
    const { rows, scores: a } = data(40, 3, 0.4);
    const { scores: b } = data(40, 3, 0.1, 11);
    const one = pairedAucDifference(rows, a, b, { resamples: 200, seed: 5 });
    expect(pairedAucDifference(rows, a, b, { resamples: 200, seed: 5 })).toEqual(one);
    expect(pairedAucDifference(rows, a, b, { resamples: 200, seed: 6 }).ci).not.toEqual(one.ci);
  });

  it('[VEX-002] is paired: two identical score vectors give a difference of exactly 0 in every resample, an interval [0, 0]', () => {
    const { rows, scores } = data(30, 3, 0.3);
    const r = pairedAucDifference(rows, scores, scores, { resamples: 200, seed: 2 });
    expect(r.diff).toBe(0);
    expect(r.ci).toEqual([0, 0]);
  });

  it('[VEX-002] resamples whole clusters: a row-level resample of this data would never be single-class', () => {
    // two clusters of 10 rows each, one all attacker wins, one all losses; a resample of two clusters is single-class when it draws one twice
    const rows = [
      ...Array.from({ length: 10 }, () => ({ scenario: 'a', baseSeed: 'gate-0', attackerWon: true })),
      ...Array.from({ length: 10 }, () => ({ scenario: 'a', baseSeed: 'gate-1', attackerWon: false })),
    ];
    const good = rows.map((r) => (r.attackerWon ? 1 : 0));
    const bad = rows.map((r) => (r.attackerWon ? 0 : 1));
    const r = pairedAucDifference(rows, good, bad, { resamples: 400, seed: 1 });
    expect(r.clusters).toBe(2);
    expect(r.resamplesUsed).toBeGreaterThan(140);
    expect(r.resamplesUsed).toBeLessThan(260);
    // every usable resample holds both clusters once or more: AUC 1 against 0, a difference of 1 with no spread
    expect(r.diff).toBe(1);
    expect(r.ci).toEqual([1, 1]);
  });

  it('[VEX-002] the (scenario, baseSeed) pair is the cluster: the same baseSeed in two scenarios is two clusters, a game and its mirror one', () => {
    const rows = [
      { scenario: 'a', baseSeed: 'gate-0', attackerWon: true },
      { scenario: 'a', baseSeed: 'gate-0', attackerWon: true },
      { scenario: 'b', baseSeed: 'gate-0', attackerWon: false },
      { scenario: 'b', baseSeed: 'gate-0', attackerWon: false },
    ];
    expect(pairedAucDifference(rows, [1, 1, 0, 0], [0, 0, 1, 1], { resamples: 10 }).clusters).toBe(2);
  });

  it('[VEX-002] draws like the R3 gate bootstrap: against a constant score its interval is the R3 interval of the other score, shifted by 0.5', () => {
    const { rows, scores } = data(50, 2, 0.35);
    const r3Rows: GateRow[] = rows.map((r, i) => ({ scenario: r.scenario, game: `g${i}`, seed: r.baseSeed, attackerWon: r.attackerWon, turn: 2, value: scores[i]! }));
    const r3 = r3Gate(r3Rows, { resamples: 300, seed: 1 });
    const mine = pairedAucDifference(rows, scores, scores.map(() => 0), { resamples: 300, seed: 1 });
    expect(mine.resamplesUsed).toBe(r3.bootstrapUsed);
    expect(mine.clusters).toBe(r3.bootstrapClusters);
    expect(mine.ci![0] + 0.5).toBeCloseTo(r3.pooledAucCi[0], 12);
    expect(mine.ci![1] + 0.5).toBeCloseTo(r3.pooledAucCi[1], 12);
  });

  it('[VEX-002] drops a resample with one class and counts it; with every resample single-class the interval is null', () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ scenario: 'a', baseSeed: `gate-${i}`, attackerWon: true }));
    const r = pairedAucDifference(rows, [1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1], { resamples: 50 });
    expect(Number.isNaN(r.aucA)).toBe(true);
    expect(r.resamplesUsed).toBe(0);
    expect(r.ci).toBeNull();
  });

  it('[VEX-002] refuses score vectors that do not match the rows', () => {
    const { rows, scores } = data(5, 2, 0.5);
    expect(() => pairedAucDifference(rows, scores.slice(1), scores)).toThrow(/length/);
    expect(() => pairedAucDifference(rows, scores, scores.slice(1))).toThrow(/length/);
  });
});

describe('[VEX-002] decideValueGate: the verdict', () => {
  const base = { aucBaseline: 0.656, resamples: 2000, resamplesUsed: 2000 };

  it('[VEX-002] Pass: learned 0.72 against evaluate 0.656 (the 0.66 of the spec) with a difference interval 0.02 to 0.10', () => {
    const d = decideValueGate({ ...base, aucLearned: 0.72, ci: [0.02, 0.1] });
    expect(d.verdict).toBe('pass');
    expect(d.baselineReproduced).toBe(true);
  });

  it('[VEX-002] Interval touches zero: a difference of 0.03 with an interval from -0.01 to 0.07 is learned value not better', () => {
    expect(decideValueGate({ ...base, aucLearned: 0.686, ci: [-0.01, 0.07] }).verdict).toBe('learned value not better');
    expect(decideValueGate({ ...base, aucLearned: 0.686, ci: [0, 0.07] }).verdict).toBe('learned value not better');
  });

  it('[VEX-002] Lower AUC: not better whatever the interval', () => {
    expect(decideValueGate({ ...base, aucLearned: 0.6, ci: [0.01, 0.05] }).verdict).toBe('learned value not better');
    expect(decideValueGate({ ...base, aucLearned: 0.6, ci: [-0.1, -0.01] }).verdict).toBe('learned value not better');
    expect(decideValueGate({ ...base, aucLearned: 0.656, ci: [0.01, 0.05] }).verdict).toBe('learned value not better');
  });

  it('[VEX-002] Reproduces the baseline: a baseline AUC that does not round to 0.656 is baseline not reproduced, with no gate verdict', () => {
    expect(decideValueGate({ ...base, aucBaseline: 0.6564, aucLearned: 0.72, ci: [0.02, 0.1] }).verdict).toBe('pass');
    const d = decideValueGate({ ...base, aucBaseline: 0.6571, aucLearned: 0.72, ci: [0.02, 0.1] });
    expect(d.verdict).toBe('baseline not reproduced');
    expect(d.baselineReproduced).toBe(false);
    expect(d.reason).toContain('0.657');
    expect(d.reason).toContain('0.656');
  });

  it('[VEX-002] insufficient data when fewer than 90% of the resamples are usable, or the interval or an AUC does not exist', () => {
    expect(decideValueGate({ ...base, resamplesUsed: 1799, aucLearned: 0.72, ci: [0.02, 0.1] }).verdict).toBe('insufficient data');
    expect(decideValueGate({ ...base, resamplesUsed: 1800, aucLearned: 0.72, ci: [0.02, 0.1] }).verdict).toBe('pass');
    expect(decideValueGate({ ...base, aucLearned: 0.72, ci: null }).verdict).toBe('insufficient data');
    expect(decideValueGate({ ...base, aucLearned: Number.NaN, ci: null, resamplesUsed: 0 }).verdict).toBe('insufficient data');
    expect(decideValueGate({ ...base, aucBaseline: Number.NaN, aucLearned: 0.7, ci: [0.1, 0.2] }).verdict).toBe('insufficient data');
  });

  it('[VEX-002] a mismatched baseline is reported before the resample count is looked at', () => {
    expect(decideValueGate({ aucBaseline: 0.7, aucLearned: 0.8, ci: null, resamples: 2000, resamplesUsed: 100 }).verdict).toBe('baseline not reproduced');
  });
});

describe('[VEX-002] aucByGroup and pooledAuc', () => {
  it('[VEX-002] pooled AUC is NaN with one class; a group with one class is n/a (NaN) and the others have their AUC', () => {
    const rows = [
      { scenario: 'a', baseSeed: 's0', attackerWon: true },
      { scenario: 'a', baseSeed: 's1', attackerWon: false },
      { scenario: 'b', baseSeed: 's0', attackerWon: true },
      { scenario: 'b', baseSeed: 's1', attackerWon: true },
    ];
    const scores = [0.9, 0.1, 0.3, 0.2];
    expect(pooledAuc(rows, scores)).toBeCloseTo(1, 12);
    expect(Number.isNaN(pooledAuc(rows.slice(2), scores.slice(2)))).toBe(true);
    const g = aucByGroup(rows, scores, (r) => r.scenario);
    expect(g.map((x) => [x.group, x.n, x.wins])).toEqual([['a', 2, 1], ['b', 2, 2]]);
    expect(g[0]!.auc).toBe(1);
    expect(Number.isNaN(g[1]!.auc)).toBe(true);
  });
});

describe('[VEX-002] logLoss', () => {
  it('[VEX-002] is the mean negative log-likelihood of the labels', () => {
    expect(logLoss([0.5, 0.5], [true, false])).toBeCloseTo(Math.log(2), 12);
    expect(logLoss([0.9, 0.2], [true, false])).toBeCloseTo((-Math.log(0.9) - Math.log(0.8)) / 2, 12);
  });

  it('[VEX-002] clips the probability to [1e-12, 1 - 1e-12]: a confident wrong answer is finite, a confident right one is not exactly 0', () => {
    expect(logLoss([0], [true])).toBeCloseTo(-Math.log(1e-12), 9);
    expect(logLoss([1], [false])).toBeCloseTo(-Math.log(1 - (1 - 1e-12)), 12); // 1 - 1e-12 is not exact in floating point
    expect(logLoss([1], [true])).toBeGreaterThan(0);
    expect(logLoss([1], [true])).toBeLessThan(1e-11);
    expect(Number.isFinite(logLoss([0, 1], [true, false]))).toBe(true);
  });

  it('[VEX-002] is NaN for no rows and refuses mismatched lengths', () => {
    expect(Number.isNaN(logLoss([], []))).toBe(true);
    expect(() => logLoss([0.5], [true, false])).toThrow(/length/);
  });
});

describe('[VEX-002] calibrationTable: ten bins of the learned probability', () => {
  const probs = [0, 0.05, 0.1, 0.15, 0.29, 0.5, 0.55, 0.95, 0.999, 1];
  const labels = [false, false, true, false, false, true, true, true, true, true];

  it('[VEX-002] has ten bins [0, 0.1), ..., [0.9, 1] whose counts add up to the number of rows (1 falls in the last bin)', () => {
    const t = calibrationTable(probs, labels);
    expect(t).toHaveLength(10);
    expect(t.map((b) => b.bin)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(t.reduce((s, b) => s + b.n, 0)).toBe(probs.length);
    expect(t.map((b) => b.n)).toEqual([2, 2, 1, 0, 0, 2, 0, 0, 0, 3]);
    expect([t[0]!.lo, t[0]!.hi, t[9]!.lo, t[9]!.hi]).toEqual([0, 0.1, 0.9, 1]);
  });

  it('[VEX-002] reports the mean predicted probability and the observed attacker win rate per bin, null for an empty bin', () => {
    const t = calibrationTable(probs, labels);
    expect(t[0]!.meanPredicted).toBeCloseTo(0.025, 12);
    expect(t[0]!.observedRate).toBe(0);
    expect(t[1]!.meanPredicted).toBeCloseTo(0.125, 12);
    expect(t[1]!.observedRate).toBe(0.5);
    expect(t[9]!.meanPredicted).toBeCloseTo((0.95 + 0.999 + 1) / 3, 12);
    expect(t[9]!.observedRate).toBe(1);
    expect(t[3]!.n).toBe(0);
    expect(t[3]!.meanPredicted).toBeNull();
    expect(t[3]!.observedRate).toBeNull();
  });

  it('[VEX-002] refuses mismatched lengths', () => {
    expect(() => calibrationTable([0.5], [true, false])).toThrow(/length/);
  });
});
