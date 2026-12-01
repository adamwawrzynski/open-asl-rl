import { describe, expect, it } from 'vitest';
import { CALIBRATION_SCENARIOS } from '../src/search/calibration';
import { COST_KINDS, ValueCostInputError, parseCostSamples, renderCostReport, summarizeCosts } from '../src/value/cost';

/** Nearest rank by hand (the convention of the calibration code): the value at rank ceil(q n) of the sorted sample, at least 1. */
function rank(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(1, Math.ceil(q * s.length)) - 1]!;
}

/** Scenario i (0-based) has f = i + 1 times these samples: 2 positions x 5 calls, 1 rollout per position. */
const base = { evaluate: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], learned: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100], features: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], rollout: [100, 300] };
const scaled = (f: number) => ({
  evaluate: base.evaluate.map((x) => x * f),
  learned: base.learned.map((x) => x * f),
  features: base.features.map((x) => x * f),
  rollout: base.rollout.map((x) => x * f),
});

function samplesDoc(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    enginePin: 'f'.repeat(40),
    modelHash: 'm'.repeat(64),
    loadavgBefore: [1.5, 1.25, 1],
    loadavgAfter: [2.5, 2, 1.5],
    config: { perScenario: 40, calls: 5, warmup: 5 },
    source: { dir: '/data/r4trn', files: ['games-0001.jsonl.gz', 'games-0002.jsonl.gz'], games: 7, seedPrefixes: ['r4trn'] },
    positions: Object.fromEntries(CALIBRATION_SCENARIOS.map((s) => [s, 2])),
    samples: Object.fromEntries(CALIBRATION_SCENARIOS.map((s, i) => [s, scaled(i + 1)])),
    ...over,
  };
}

describe('[VEX-003] the samples file is validated', () => {
  it('[VEX-003] a good file parses', () => {
    const s = parseCostSamples(samplesDoc());
    expect(s.modelHash).toBe('m'.repeat(64));
    expect(Object.keys(s.samples)).toEqual([...CALIBRATION_SCENARIOS]);
  });

  it('[VEX-003] the kinds are the four of the sampler', () => {
    expect([...COST_KINDS]).toEqual(['evaluate', 'learned', 'features', 'rollout']);
  });

  const bad: [string, (d: Record<string, any>) => unknown][] = [
    ['not an object', () => 'x'],
    ['schema 2', (d) => ({ ...d, schema: 2 })],
    ['a missing engine pin', (d) => ({ ...d, enginePin: '' })],
    ['a missing model hash', (d) => ({ ...d, modelHash: undefined })],
    ['a load average that is not three finite numbers', (d) => ({ ...d, loadavgBefore: [1, 2] })],
    ['a NaN load average', (d) => ({ ...d, loadavgAfter: [1, null, 3] })],
    ['a missing source', (d) => ({ ...d, source: undefined })],
    ['a source without a directory', (d) => ({ ...d, source: { ...d.source, dir: '' } })],
    ['a source whose files are not strings', (d) => ({ ...d, source: { ...d.source, files: [1] } })],
    ['a source with no games', (d) => ({ ...d, source: { ...d.source, games: 0 } })],
    ['a source with seed prefixes that are not strings', (d) => ({ ...d, source: { ...d.source, seedPrefixes: [1] } })],
    ['a non-integer calls', (d) => ({ ...d, config: { ...d.config, calls: 1.5 } })],
    ['zero calls', (d) => ({ ...d, config: { ...d.config, calls: 0 } })],
    ['a scenario missing', (d) => ({ ...d, samples: Object.fromEntries(Object.entries(d.samples).slice(1)) })],
    ['a scenario that is not one of the five', (d) => ({ ...d, samples: { ...d.samples, 'sk-s8': d.samples['sk-s7'] }, positions: { ...d.positions, 'sk-s8': 2 } })],
    ['a kind missing in a scenario', (d) => ({ ...d, samples: { ...d.samples, 'lma-6': { evaluate: [1], learned: [1], features: [1] } } })],
    ['an empty kind', (d) => ({ ...d, samples: { ...d.samples, 'lma-6': { ...d.samples['lma-6'], rollout: [] } } })],
    ['a negative sample', (d) => ({ ...d, samples: { ...d.samples, 'lma-6': { ...d.samples['lma-6'], evaluate: [1, -1] } } })],
    ['a NaN sample', (d) => ({ ...d, samples: { ...d.samples, 'lma-6': { ...d.samples['lma-6'], learned: [1, null] } } })],
    ['a sample that is a string', (d) => ({ ...d, samples: { ...d.samples, 'lma-6': { ...d.samples['lma-6'], features: ['1', 2] } } })],
    ['positions that disagree with the rollout samples', (d) => ({ ...d, positions: { ...d.positions, 'lma-6': 3 } })],
    ['a value kind that does not have positions x calls samples (not the same positions)', (d) => ({ ...d, samples: { ...d.samples, 'lma-6': { ...d.samples['lma-6'], learned: [1, 2, 3] } } })],
  ];
  for (const [name, mutate] of bad) {
    it(`[VEX-003] refuses ${name}`, () => {
      const doc = JSON.parse(JSON.stringify(samplesDoc()));
      expect(() => parseCostSamples(mutate(doc))).toThrow(ValueCostInputError);
    });
  }

  it('[VEX-003] the error says what is wrong and where', () => {
    const doc = samplesDoc();
    (doc['samples'] as any)['lma-6'].evaluate = [1, -1];
    expect(() => parseCostSamples(doc)).toThrow(/lma-6.*evaluate.*non-negative/s);
  });
});

describe('[VEX-003] median, p90, pooled numbers, ratio and share', () => {
  const s = parseCostSamples(samplesDoc());
  const sum = summarizeCosts(s);

  it('[VEX-003] median and p90 are nearest-rank on the known arrays (per scenario)', () => {
    const a = sum.perScenario['sk-s7']!;
    expect(a.evaluate).toEqual({ median: 5, p90: 9 });
    expect(a.learned).toEqual({ median: 50, p90: 90 });
    expect(a.features).toEqual({ median: 2.5, p90: 4.5 });
    expect(a.rollout).toEqual({ median: 100, p90: 300 });
    const c = sum.perScenario['lma-6']!; // f = 3
    expect(c.evaluate).toEqual({ median: 15, p90: 27 });
    expect(c.rollout).toEqual({ median: 300, p90: 900 });
  });

  it('[VEX-003] the pooled numbers are nearest-rank over all the samples of the five scenarios', () => {
    for (const kind of COST_KINDS) {
      const all = CALIBRATION_SCENARIOS.flatMap((id) => s.samples[id]![kind]);
      expect(sum.pooled[kind].median).toBe(rank(all, 0.5));
      expect(sum.pooled[kind].p90).toBe(rank(all, 0.9));
    }
    expect(sum.pooled.evaluate.median).toBe(rank(CALIBRATION_SCENARIOS.flatMap((_, i) => base.evaluate.map((x) => x * (i + 1))), 0.5));
    expect(sum.pooled.positions).toBe(10);
    expect(sum.pooled.calls).toEqual({ evaluate: 50, learned: 50, features: 50, rollout: 10 });
  });

  it('[VEX-003] the ratio is the median of learned over the median of evaluate; the share is a median over the rollout median', () => {
    const a = sum.perScenario['sk-s7']!;
    expect(a.ratioLearnedOverEvaluate).toBe(10);
    expect(a.shareInRollout.evaluate).toBeCloseTo(5 / 100, 12);
    expect(a.shareInRollout.learned).toBeCloseTo(50 / 100, 12);
    expect(sum.pooled.ratioLearnedOverEvaluate).toBeCloseTo(sum.pooled.learned.median / sum.pooled.evaluate.median, 12);
    expect(sum.pooled.shareInRollout.evaluate).toBeCloseTo(sum.pooled.evaluate.median / sum.pooled.rollout.median, 12);
    expect(sum.pooled.shareInRollout.learned).toBeCloseTo(sum.pooled.learned.median / sum.pooled.rollout.median, 12);
  });

  it('[VEX-003] the rollout-adjusted learned share is learned / (rollout - evaluate + learned), null when that is not positive', () => {
    expect(sum.perScenario['sk-s7']!.shareInRollout.learnedAdjusted).toBeCloseTo(50 / (100 - 5 + 50), 12);
    const p = sum.pooled;
    expect(p.shareInRollout.learnedAdjusted).toBeCloseTo(p.learned.median / (p.rollout.median - p.evaluate.median + p.learned.median), 12);
    const odd = parseCostSamples(
      samplesDoc({ samples: Object.fromEntries(CALIBRATION_SCENARIOS.map((id) => [id, { evaluate: [9, 9], learned: [0, 0], features: [1, 1], rollout: [3, 3] }])), config: { perScenario: 40, calls: 1, warmup: 5 } }),
    );
    expect(summarizeCosts(odd).pooled.shareInRollout.learnedAdjusted).toBeNull(); // 0 / (3 - 9 + 0) < 0
  });

  it('[VEX-003] calls and positions per scenario', () => {
    for (const id of CALIBRATION_SCENARIOS) {
      expect(sum.perScenario[id]!.positions).toBe(2);
      expect(sum.perScenario[id]!.calls).toEqual({ evaluate: 10, learned: 10, features: 10, rollout: 2 });
    }
    expect(Object.keys(sum.perScenario)).toEqual([...CALIBRATION_SCENARIOS]);
  });

  it('[VEX-003] a zero median is not divided by: the ratio or share is null', () => {
    const z = parseCostSamples(
      samplesDoc({ samples: Object.fromEntries(CALIBRATION_SCENARIOS.map((id) => [id, { evaluate: [0, 0], learned: [1, 1], features: [0, 0], rollout: [0, 0] }])), positions: Object.fromEntries(CALIBRATION_SCENARIOS.map((id) => [id, 2])), config: { perScenario: 40, calls: 1, warmup: 5 } }),
    );
    const r = summarizeCosts(z).pooled;
    expect(r.ratioLearnedOverEvaluate).toBeNull();
    expect(r.shareInRollout.evaluate).toBeNull();
    expect(r.shareInRollout.learned).toBeNull();
  });
});

describe('[VEX-003] the report text', () => {
  const s = parseCostSamples(samplesDoc());
  const text = renderCostReport(s, summarizeCosts(s), 'arena value-cost-report --samples a.json --report b.md');

  it('[VEX-003] says that both values are called on the same set of positions, and lists the positions and calls per scenario', () => {
    expect(text).toContain('Both values are called on the same set of positions');
    for (const id of CALIBRATION_SCENARIOS) expect(text).toMatch(new RegExp(`\\| ${id} \\| 2 \\| 10 \\| 10 \\| 10 \\| 2 \\|`));
  });

  it('[VEX-003] has the load note before and after, the model hash, the engine pin and the command line', () => {
    expect(text).toMatch(/load average before.*1\.50, 1\.25, 1\.00/);
    expect(text).toMatch(/load average after.*2\.50, 2\.00, 1\.50/);
    expect(text).toContain('m'.repeat(64));
    expect(text).toContain('f'.repeat(40));
    expect(text).toContain('arena value-cost-report --samples a.json --report b.md');
    expect(text).toContain('PER_SCENARIO');
  });

  it('[VEX-003] states that the share is a ratio of medians, not a per-rollout share', () => {
    expect(text).toMatch(/ratio of medians/);
    expect(text).toMatch(/not a per-rollout share/);
  });

  it('[VEX-003] has the median and p90 tables with the pooled row, the ratio and the shares', () => {
    expect(text).toContain('## Milliseconds per call');
    expect(text).toContain('| pooled |');
    expect(text).toContain('ratio learned / evaluate');
    expect(text).toContain('| sk-s7 | 5.000 | 9.000 |'); // evaluate median and p90 of sk-s7
    expect(text).toContain('10.00'); // the ratio
  });

  it('[VEX-003] says the rollout is valued by evaluate, so the learned share is not the cost of a learned-valued rollout, and shows the adjusted share', () => {
    expect(text).toMatch(/rollout .*valued by `evaluate`/s);
    expect(text).toMatch(/not the cost of a rollout valued by the learned value/);
    expect(text).toContain('learned (rollout valued by learned)');
    expect(text).toContain('| sk-s7 | 10.00 | 5.00% | 50.00% | 34.48% |'); // 50 / 145
    expect(text).toContain('rollout median - evaluate median + learned median');
  });

  it('[VEX-003] prints the source: directory, files, games and seed prefixes', () => {
    expect(text).toContain('/data/r4trn');
    expect(text).toContain('games-0001.jsonl.gz');
    expect(text).toMatch(/7 verified decided games/);
    expect(text).toContain('r4trn');
    expect(text).not.toContain('source seeds are not all r4trn');
  });

  it('[VEX-003] warns, without refusing, when a source seed prefix is not r4trn', () => {
    for (const prefixes of [['gate', 'r4trn'], ['cal']]) {
      const o = parseCostSamples(samplesDoc({ source: { dir: 'd', files: ['f'], games: 1, seedPrefixes: prefixes } }));
      expect(renderCostReport(o, summarizeCosts(o), 'x')).toContain('source seeds are not all r4trn');
    }
  });

  it('[VEX-003] has a "Limits of the measurement" paragraph: warm cache, the timing wrapper, the default preset only, the rollout p90 sample size', () => {
    expect(text).toContain('## Limits of the measurement');
    expect(text).toMatch(/warm cache/);
    expect(text).toMatch(/microtask/);
    expect(text).toMatch(/default preset/);
    expect(text).toMatch(/`allin`/);
    expect(text).toMatch(/rollout p90 rests on about 40 samples per scenario/);
  });

  it('[VEX-003] is deterministic', () => {
    expect(renderCostReport(s, summarizeCosts(s), 'x')).toBe(renderCostReport(s, summarizeCosts(s), 'x'));
  });
});
