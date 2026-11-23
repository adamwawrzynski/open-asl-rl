import { describe, expect, it } from 'vitest';
import { newGame, scenarioById } from '@asl/content';
import { rollout, type RolloutSpec } from '../../../vendor/open-asl/packages/bots/src/search/sim';
import { playGame, type GameTask } from '../src/play';
import type { RunRef } from '../src/provenance';
import { measureScenario, summarizeMeasurements, timedRollout, type RolloutSample } from '../src/search/measure';

const RUN: RunRef = {
  id: 'run-search-calibration-measure',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

/** A rollout of sk-s7 from the first position of the side to move (the attacker), with `preset` as its one segment. */
function specOf(preset: RolloutSpec['preset'] = {}): RolloutSpec {
  const scenario = scenarioById('sk-s7')!;
  const { engine, state } = newGame(scenario, 'measure-test', { los: 'grid' });
  return { init: { scenario, side: state.attacker, engine, seed: 'measure-test' }, view: state, base: {}, preset, opponentTurns: 1, searchIndex: 0, rolloutIndex: 0 };
}

describe('[SEA-003] the timed rollout of the calibration pass', () => {
  it('returns exactly the value of the plain rollout and records one sample with the times of the rollout and of its evaluate', async () => {
    const spec = specOf();
    const plain = await rollout(spec, {});
    const samples: RolloutSample[] = [];
    let t = 0;
    const clock = [0, 10, 10, 13];
    const hooked = await timedRollout(samples, () => clock[t++]!)(spec, {});
    expect(hooked).toBe(plain);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ rolloutMs: 10, evaluateMs: 3, value: plain, defaultPreset: true, searchIndex: 0, truncated: null });
  });

  it('marks only a rollout without overrides in either segment as the default preset', async () => {
    const samples: RolloutSample[] = [];
    const run = timedRollout(samples);
    await run(specOf({}), {});
    await run(specOf({ wPathExposure: 0 }), {});
    expect(samples.map((s) => s.defaultPreset)).toEqual([true, false]);
  });
});

describe('[SEA-003] the calibration pass does not change play', () => {
  it('plays the same actions with the timing hook on and off (the hook never influences a decision)', async () => {
    const sims = 2;
    const task: GameTask = { scenarioId: 'sk-s7', balance: [], los: 'grid', bots: { am: 'mcts2', ge: 'heuristic2' }, seed: 'scal-hook', mirror: false };
    const spec = `mcts2+${Buffer.from(JSON.stringify({ sims }), 'utf8').toString('base64url')}`;
    const withSpec: GameTask = { ...task, bots: { am: spec, ge: 'heuristic2' } };
    const off = await playGame(withSpec, { run: RUN, record: 'actions', maxSteps: 80 });
    const measured = await measureScenario({ scenarioId: 'sk-s7', sims, seed: 'scal-hook', maxSteps: 80, run: RUN });
    expect(measured.record.actions).toEqual(off.actions);
    expect(measured.samples.length).toBeGreaterThan(0);
    expect(measured.record.searchStats?.am?.rollouts).toBe(measured.samples.length);
  }, 120_000);
});

function sample(over: Partial<RolloutSample>): RolloutSample {
  return { rolloutMs: 1, evaluateMs: 0.1, value: 0, defaultPreset: true, searchIndex: 0, truncated: null, ...over };
}

describe('[SEA-003] the measurement summary', () => {
  it('gives the median and p90 (nearest-rank) of the rollout and evaluate times and the counts, per scenario and pooled', () => {
    const a = Array.from({ length: 10 }, (_, i) => sample({ rolloutMs: i + 1, evaluateMs: (i + 1) / 10 }));
    const b = Array.from({ length: 10 }, (_, i) => sample({ rolloutMs: 10 * (i + 1), evaluateMs: i + 1 }));
    const s = summarizeMeasurements({ 'sk-s7': a, 'lma-6': b });
    const sk = s.perScenario.find((x) => x.scenario === 'sk-s7')!;
    expect(sk).toMatchObject({ rollouts: 10, evaluates: 10 });
    expect(sk.rolloutMs).toEqual({ median: 5, p90: 9 });
    expect(sk.evaluateMs.median).toBeCloseTo(0.5, 12);
    expect(sk.evaluateMs.p90).toBeCloseTo(0.9, 12);
    expect(s.pooled).toMatchObject({ rollouts: 20, evaluates: 20 });
    // pooled sorted: 1..10 and 10, 20 .. 100 -> 20 values, median the 10th, p90 the 18th
    expect(s.pooled.rolloutMs).toEqual({ median: 10, p90: 80 });
  });

  it('takes the SD of the rollout value of the default preset only: pooled over positions, and the mean of the within-search SDs', () => {
    const values = (search: number, vs: number[], defaultPreset = true) => vs.map((value) => sample({ value, searchIndex: search, defaultPreset }));
    const rows = [
      ...values(0, [0, 2]), // sd sqrt(2)
      ...values(1, [10, 12, 14]), // sd 2
      ...values(1, [-1000, 1000], false), // another preset: ignored
      ...values(2, [5]), // a search with one default rollout has no within-search SD
    ];
    const s = summarizeMeasurements({ 'sk-s7': rows });
    const d = s.perScenario[0]!.defaultValue;
    expect(d.n).toBe(6);
    expect(d.mean).toBeCloseTo((0 + 2 + 10 + 12 + 14 + 5) / 6, 12);
    expect(d.sd).toBeCloseTo(Math.sqrt([0, 2, 10, 12, 14, 5].reduce((a, v) => a + (v - 43 / 6) ** 2, 0) / 5), 12);
    expect(d.searches).toBe(2);
    expect(d.withinSearchSd).toBeCloseTo((Math.SQRT2 + 2) / 2, 12);
    expect(s.pooled.defaultValue.n).toBe(6);
    expect(s.pooled.defaultValue.withinSearchSd).toBeCloseTo((Math.SQRT2 + 2) / 2, 12);
  });

  it('counts truncated rollouts and gives NaN for what it has no sample of', () => {
    const s = summarizeMeasurements({ 'sk-s7': [sample({ truncated: 'maxActions', defaultPreset: false })], 'lma-6': [] });
    expect(s.perScenario.find((x) => x.scenario === 'sk-s7')).toMatchObject({ truncated: 1 });
    const empty = s.perScenario.find((x) => x.scenario === 'lma-6')!;
    expect(empty.rolloutMs.median).toBeNaN();
    expect(empty.defaultValue.sd).toBeNaN();
  });
});
