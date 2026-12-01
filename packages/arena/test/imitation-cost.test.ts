import { scenarioById } from '@asl/content';
import { describe, expect, it } from 'vitest';
import { attackerOfScenario } from '../src/attacker';
import { CALIBRATION_SCENARIOS, median, percentileNearestRank } from '../src/search/calibration';
import {
  COST_ARMS,
  COST_SEED_PREFIX,
  CROSS_CHECK_FACTOR,
  crossCheck,
  missingPositions,
  parseDecisionSamples,
  planCostGames,
  renderCostReport,
  summarizeCost,
  summarizeDecisions,
  type CostGame,
} from '../src/imitation/cost';
import { encodeVariant } from '../src/variant';

const STUDENT = encodeVariant('mcts2', { sims: 4 }); // any valid spec: the plan only needs strings that resolve
const TEACHER = encodeVariant('mcts2', { sims: 16 });

/** Games of the three arms on the same scenarios and seeds; `ms(arm, scenario, seed)` is the wall time in milliseconds. */
function games(seeds: number, ms: (arm: string, scenario: string, k: number) => number, drop: (arm: string, scenario: string, k: number) => boolean = () => false): CostGame[] {
  const out: CostGame[] = [];
  for (const arm of COST_ARMS) {
    for (const scenario of CALIBRATION_SCENARIOS) {
      for (let k = 0; k < seeds; k++) {
        if (drop(arm, scenario, k)) continue;
        out.push({ arm, scenario, seed: `r5cost-${k}`, coreSeconds: ms(arm, scenario, k) / 1000, capped: false });
      }
    }
  }
  return out;
}

describe('[IME-003] the plan of the cost pass: the same positions for every arm', () => {
  const plan = planCostGames({ prefix: 'r5cost', seeds: 3, studentSpec: STUDENT, teacherSpec: TEACHER });

  it('is one full game per arm, scenario and seed on the five calibration scenarios: the same (scenario, seed) set for the student, default heuristic2 and the teacher', () => {
    expect(plan.games).toHaveLength(3 * 5 * 3);
    const keys = (arm: string): string[] => plan.games.filter((g) => plan.armOf(g) === arm).map((g) => `${g.scenarioId}|${g.seed}|${g.mirror}`).sort();
    expect(keys('student')).toHaveLength(15);
    expect(keys('h2')).toEqual(keys('student'));
    expect(keys('teacher')).toEqual(keys('student'));
    expect(new Set(plan.games.map((g) => g.scenarioId))).toEqual(new Set(CALIBRATION_SCENARIOS));
    expect(new Set(plan.games.map((g) => g.seed))).toEqual(new Set(['r5cost-0', 'r5cost-1', 'r5cost-2']));
    expect(plan.games.every((g) => !g.mirror && g.los === 'grid')).toBe(true);
  });

  it('seats every arm as the scenario attacker against the default heuristic2 defender, so the games differ by the arm only', () => {
    for (const g of plan.games) {
      const sc = scenarioById(g.scenarioId)!;
      expect(g.candidateSide).toBe(attackerOfScenario(sc));
      const other = Object.entries(g.bots).find(([side]) => side !== g.candidateSide)!;
      expect(other[1]).toBe('heuristic2');
      expect(g.bots[g.candidateSide]).toBe(g.candidate);
    }
    expect(plan.specs).toEqual({ student: STUDENT, h2: 'heuristic2', teacher: TEACHER });
  });

  it('takes the seed family r5cost only (every other prefix, the training, acceptance and earlier families included, is refused)', () => {
    expect(COST_SEED_PREFIX).toBe('r5cost');
    for (const bad of ['r5trn', 'r5acc', 'sval', 'r4trn', 'r4acc', 'scal', 'gate', 'tune-g', 'arena']) {
      expect(() => planCostGames({ prefix: bad, seeds: 1, studentSpec: STUDENT, teacherSpec: TEACHER }), bad).toThrow(/r5cost/);
    }
    expect(planCostGames({ prefix: 'r5cost2', seeds: 1, studentSpec: STUDENT, teacherSpec: TEACHER }).games[0]!.seed).toBe('r5cost2-0');
  });

  it('refuses a teacher that is the default heuristic2 or the student itself (two arms would be one), and a bad number of seeds', () => {
    expect(() => planCostGames({ prefix: 'r5cost', seeds: 1, studentSpec: STUDENT, teacherSpec: 'heuristic2' })).toThrow(/heuristic2/);
    expect(() => planCostGames({ prefix: 'r5cost', seeds: 1, studentSpec: STUDENT, teacherSpec: STUDENT })).toThrow(/student/);
    for (const bad of [0, -1, 1.5]) expect(() => planCostGames({ prefix: 'r5cost', seeds: bad, studentSpec: STUDENT, teacherSpec: TEACHER }), String(bad)).toThrow(/seeds/);
  });
});

describe('[IME-003] median and 90th percentile by nearest rank, and the cost ratios', () => {
  it('gives per arm the median and p90 of the core-seconds (record.ms / 1000) of its games, pooled and per scenario, by nearest rank', () => {
    // student: 100..1000 ms in steps of 100 over 10 games of one scenario; the others constant
    const g: CostGame[] = [];
    for (let k = 0; k < 10; k++) g.push({ arm: 'student', scenario: 'sk-s7', seed: `r5cost-${k}`, coreSeconds: ((k + 1) * 100) / 1000, capped: false });
    for (let k = 0; k < 10; k++) g.push({ arm: 'h2', scenario: 'sk-s7', seed: `r5cost-${k}`, coreSeconds: 2, capped: k === 0 });
    for (let k = 0; k < 10; k++) g.push({ arm: 'teacher', scenario: 'sk-s7', seed: `r5cost-${k}`, coreSeconds: 40, capped: false });
    const s = summarizeCost(g);
    const values = Array.from({ length: 10 }, (_, k) => (k + 1) / 10);
    expect(s.arms.student.pooled.median).toBe(median(values));
    expect(s.arms.student.pooled.median).toBe(0.5); // nearest rank 5 of 10
    expect(s.arms.student.pooled.p90).toBe(percentileNearestRank(values, 0.9));
    expect(s.arms.student.pooled.p90).toBe(0.9);
    expect(s.arms.student.pooled.games).toBe(10);
    expect(s.arms.student.pooled.mean).toBeCloseTo(0.55, 12);
    expect(s.arms.student.perScenario['sk-s7']!.median).toBe(0.5);
    expect(s.arms.h2.pooled.capped).toBe(1);
    expect(Object.keys(s.arms)).toEqual([...COST_ARMS]);
  });

  it('reports studentMedian / teacherMedian and studentMedian / h2Median of the pooled medians', () => {
    const s = summarizeCost(games(4, (arm) => ({ student: 600, h2: 3000, teacher: 60000 })[arm]!));
    expect(s.ratios.studentOverTeacher).toBeCloseTo(0.01, 12);
    expect(s.ratios.studentOverH2).toBeCloseTo(0.2, 12);
  });

  it('a ratio whose denominator median is 0 is null, never Infinity', () => {
    const s = summarizeCost(games(2, (arm) => ({ student: 600, h2: 0, teacher: 0 })[arm]!));
    expect(s.ratios).toEqual({ studentOverTeacher: null, studentOverH2: null });
  });

  it('the pooled statistics are over all games of the arm and the per scenario ones over its own games', () => {
    const s = summarizeCost(games(3, (arm, sc) => (arm === 'student' ? (sc === 'sk-s7' ? 1000 : 100) : 5000)));
    expect(s.arms.student.pooled.median).toBe(0.1);
    expect(s.arms.student.perScenario['sk-s7']!.median).toBe(1);
    expect(s.arms.student.perScenario['lma-6']!.median).toBe(0.1);
    expect(s.arms.student.pooled.p90).toBe(1);
  });
});

describe('[IME-003] every arm has the same scenarios and seeds', () => {
  it('finds nothing missing when the arms hold the same positions', () => {
    expect(missingPositions(games(3, () => 1000), { scenarios: CALIBRATION_SCENARIOS, seeds: 3 })).toEqual([]);
  });

  it('names every (arm, scenario, seed) without a game, so a pass with a hole in one arm is incomplete', () => {
    const g = games(3, () => 1000, (arm, sc, k) => (arm === 'teacher' && sc === 'lma-6' && k === 1) || (arm === 'student' && sc === 'sk-s7' && k === 0));
    expect(missingPositions(g, { scenarios: CALIBRATION_SCENARIOS, seeds: 3 })).toEqual([
      { arm: 'student', scenario: 'sk-s7', seed: 'r5cost-0' },
      { arm: 'teacher', scenario: 'lma-6', seed: 'r5cost-1' },
    ]);
  });

  it('is not fooled by a game that another arm has: the same seed set is required of each arm, not of the union', () => {
    const g = games(2, () => 1000);
    expect(missingPositions(g.filter((x) => !(x.arm === 'h2' && x.scenario === 'lma-8')), { scenarios: CALIBRATION_SCENARIOS, seeds: 2 })).toHaveLength(2);
  });
});

/** A samples file of the fork's per-decision timer (IMP-005). */
function samplesDoc(over: Record<string, unknown> = {}, calls = 2, perScenario = 3): Record<string, unknown> {
  const samples: Record<string, { featurise: number[]; score: number[] }> = {};
  const positions: Record<string, number> = {};
  CALIBRATION_SCENARIOS.forEach((id, s) => {
    positions[id] = perScenario;
    // call j of position i has featurise 1 + s + i ms and score (j + 1) / 10 ms
    const featurise: number[] = [];
    const score: number[] = [];
    for (let i = 0; i < perScenario; i++) {
      for (let j = 0; j < calls; j++) {
        featurise.push(1 + s + i);
        score.push((j + 1) / 10);
      }
    }
    samples[id] = { featurise, score };
  });
  return {
    schema: 1,
    kind: 'imit-decision-cost',
    enginePin: 'e'.repeat(40),
    modelHash: 'm'.repeat(64),
    loadavgBefore: [1, 2, 3],
    loadavgAfter: [1.5, 2, 3],
    config: { perScenario, calls, warmup: 1 },
    source: { dir: '/records', files: ['games-0001.jsonl.gz'], games: 5, seedPrefixes: ['r5cost'] },
    positions,
    samples,
    ...over,
  };
}

describe('[IMP-005] the per-decision samples of the fork timer', () => {
  it('reads a samples file and gives, per scenario, the decisions timed and the median and p90 milliseconds of featurisation and of scoring', () => {
    const d = summarizeDecisions(parseDecisionSamples(samplesDoc()));
    expect(Object.keys(d.perScenario)).toEqual([...CALIBRATION_SCENARIOS]);
    const first = d.perScenario['sk-s7']!;
    expect(first.decisions).toBe(3);
    expect(first.calls).toBe(2);
    expect(first.featurise).toEqual({ median: 2, p90: 3 }); // values 1,1,2,2,3,3: nearest rank 3 and 6 of 6
    expect(first.score).toEqual({ median: 0.1, p90: 0.2 });
    // one sample of featurise and one of score belong to one call: the total per decision is their sum
    expect(first.total.median).toBeCloseTo(2.1, 12);
    expect(first.total.p90).toBeCloseTo(3.2, 12);
  });

  it('pools the five scenarios (all samples together) and counts the decisions', () => {
    const d = summarizeDecisions(parseDecisionSamples(samplesDoc()));
    expect(d.pooled.decisions).toBe(15);
    expect(d.pooled.featurise.median).toBe(percentileNearestRank(CALIBRATION_SCENARIOS.flatMap((_, s) => [1 + s, 1 + s, 2 + s, 2 + s, 3 + s, 3 + s]), 0.5));
  });

  it('refuses a file that is not usable: a wrong schema or kind, a missing scenario or part, a count that is not decisions x calls, a bad number', () => {
    expect(() => parseDecisionSamples(null)).toThrow(/samples/);
    expect(() => parseDecisionSamples(samplesDoc({ schema: 2 }))).toThrow(/schema/);
    expect(() => parseDecisionSamples(samplesDoc({ kind: 'value-cost' }))).toThrow(/kind/);
    const noScenario = samplesDoc();
    delete (noScenario['samples'] as Record<string, unknown>)['lma-8'];
    expect(() => parseDecisionSamples(noScenario)).toThrow(/lma-8/);
    const noPart = samplesDoc();
    delete ((noPart['samples'] as Record<string, Record<string, unknown>>)['sk-s7']!)['score'];
    expect(() => parseDecisionSamples(noPart)).toThrow(/sk-s7.*score/);
    const wrongCount = samplesDoc();
    ((wrongCount['samples'] as Record<string, { featurise: number[] }>)['sk-s7']!).featurise.pop();
    expect(() => parseDecisionSamples(wrongCount)).toThrow(/sk-s7.*featurise.*5.*6/s);
    const negative = samplesDoc();
    ((negative['samples'] as Record<string, { score: number[] }>)['lma-6']!).score[0] = -1;
    expect(() => parseDecisionSamples(negative)).toThrow(/lma-6.*score/);
    expect(() => parseDecisionSamples(samplesDoc({ loadavgBefore: [1, 2] }))).toThrow(/loadavgBefore/);
    expect(() => parseDecisionSamples(samplesDoc({ modelHash: '' }))).toThrow(/modelHash/);
    expect(() => parseDecisionSamples(samplesDoc({ positions: { 'sk-s7': 0 } }))).toThrow(/positions/);
  });
});

describe('[IME-003] the cross-check with the acceptance games', () => {
  it('the ratios of the pass and of the acceptance games agree when they are within a factor of 1.5, else they do not', () => {
    expect(CROSS_CHECK_FACTOR).toBe(1.5);
    const c = crossCheck({ studentOverTeacher: 0.2, studentOverH2: 1.5 }, { studentOverTeacher: 0.3, studentOverH2: 1.0 });
    expect(c.map((x) => [x.name, x.agrees])).toEqual([
      ['student / teacher', true],
      ['student / default Heuristic 2', true],
    ]);
    expect(c.map((x) => x.factor)).toEqual([expect.closeTo(1.5, 12), 1.5]);
    const d = crossCheck({ studentOverTeacher: 0.2, studentOverH2: 1.5 }, { studentOverTeacher: 0.31, studentOverH2: 0.5 });
    expect(d.map((x) => x.agrees)).toEqual([false, false]);
    expect(d[1]!.factor).toBeCloseTo(3, 12);
  });

  it('an unavailable ratio (null) cannot be cross-checked and is reported as such', () => {
    const c = crossCheck({ studentOverTeacher: null, studentOverH2: 1 }, { studentOverTeacher: 0.2, studentOverH2: 1 });
    expect(c[0]).toMatchObject({ agrees: null, factor: null });
    expect(c[1]!.agrees).toBe(true);
  });
});

describe('[IME-003] the cost report', () => {
  const g = games(2, (arm, sc, k) => ({ student: 500, h2: 3000, teacher: 90000 })[arm]! + (sc === 'sk-s7' ? 10 : 0) + k);
  const summary = summarizeCost(g);
  const input = (over: Record<string, unknown> = {}) => ({
    summary,
    specs: { student: 'imit+STUDENTSPEC', h2: 'heuristic2', teacher: 'mcts2+TEACHERSPEC' },
    seeds: 2,
    prefix: 'r5cost',
    scenarios: [...CALIBRATION_SCENARIOS],
    load: { before: [1.25, 2, 3], after: [1.5, 2.25, 3.5] },
    enginePin: 'ENGINEPINSHA',
    modelHash: 'MODELHASH',
    modelPath: '/m/model.json',
    teacher: { id: 'mcts2', source: 'R3 verdict' },
    decisions: null as ReturnType<typeof summarizeDecisions> | null,
    decisionsInfo: null as { path: string; enginePin: string; loadavgBefore: number[]; loadavgAfter: number[] } | null,
    decisionsSkipped: false,
    modelLoadMs: 12.5,
    crossCheck: null as ReturnType<typeof crossCheck> | null,
    command: 'arena imitation-cost --config c',
    incomplete: [] as { arm: string; scenario: string; seed: string }[],
    ...over,
  });

  it('lists the same scenarios and seeds for every arm and gives the median and the p90 per arm, per scenario and pooled', () => {
    const text = renderCostReport(input());
    expect(text).toContain('# Imitation cost pass (IME-003)');
    for (const sc of CALIBRATION_SCENARIOS) expect(text).toContain(sc);
    expect(text).toMatch(/r5cost-0, r5cost-1/);
    expect(text).toContain('imit+STUDENTSPEC');
    expect(text).toContain('mcts2+TEACHERSPEC');
    expect(text).toMatch(/median[^\n]*p90/i);
    expect(text).toContain(summary.arms.student.pooled.median.toFixed(3));
    expect(text).toContain(summary.arms.teacher.pooled.p90.toFixed(3));
    expect(text).toMatch(/same scenarios and seeds/i);
  });

  it('gives the load average before and after, the engine pin, the model hash and the command', () => {
    const text = renderCostReport(input());
    expect(text).toMatch(/load average before[^\n]*1\.25, 2\.00, 3\.00/i);
    expect(text).toMatch(/load average after[^\n]*1\.50, 2\.25, 3\.50/i);
    expect(text).toContain('ENGINEPINSHA');
    expect(text).toContain('MODELHASH');
    expect(text).toContain('arena imitation-cost --config c');
    expect(text).toMatch(/after every other timed job/i);
  });

  it('gives the cost ratios studentMedian / teacherMedian and studentMedian / h2Median', () => {
    const text = renderCostReport(input());
    expect(text).toMatch(/student \/ teacher[^\n]*0\.00\d/);
    expect(text).toMatch(/student \/ default Heuristic 2[^\n]*0\.1\d/);
    expect(text).toMatch(/PC3[^\n]*acceptance games/i);
  });

  it('reports the one-time model load apart from the games', () => {
    const text = renderCostReport(input());
    expect(text).toMatch(/model load[^\n]*12\.5 ms/i);
    expect(text).toMatch(/not (charged|paid)[^\n]*every game|once per process|cache/i);
  });

  it('says what the per-decision samples are and their load, or that they are missing', () => {
    expect(renderCostReport(input())).toMatch(/per-decision[^\n]*not given|no per-decision samples/i);
    expect(renderCostReport(input({ decisionsSkipped: true }))).toMatch(/explicitly skipped.*--no-decision-samples/is);
    const d = summarizeDecisions(parseDecisionSamples(samplesDoc()));
    const text = renderCostReport(input({ decisions: d, decisionsInfo: { path: '/s.json', enginePin: 'FORKPIN', loadavgBefore: [0.5, 1, 1], loadavgAfter: [0.75, 1, 1] } }));
    expect(text).toContain('## Per decision');
    expect(text).toContain('FORKPIN');
    expect(text).toMatch(/featuris/i);
    expect(text).toMatch(/scoring/i);
    expect(text).toContain('0.50, 1.00, 1.00');
  });

  it('reports the cross-check with the acceptance games, and says when they disagree by more than 1.5', () => {
    const none = renderCostReport(input());
    expect(none).toMatch(/acceptance run has not been played|not given/i);
    const bad = renderCostReport(input({ crossCheck: crossCheck({ studentOverTeacher: 0.2, studentOverH2: 1 }, { studentOverTeacher: 0.5, studentOverH2: 1 }) }));
    expect(bad).toMatch(/disagree/i);
    expect(bad).toMatch(/factor of 1\.5/);
    const ok = renderCostReport(input({ crossCheck: crossCheck({ studentOverTeacher: 0.2, studentOverH2: 1 }, { studentOverTeacher: 0.25, studentOverH2: 1 }) }));
    expect(ok).not.toMatch(/disagree/i);
    expect(ok).toMatch(/agree/i);
  });

  it('an incomplete pass names the games that are missing and gives no ratio', () => {
    const text = renderCostReport(input({ incomplete: [{ arm: 'teacher', scenario: 'lma-6', seed: 'r5cost-1' }] }));
    expect(text).toMatch(/incomplete/i);
    expect(text).toContain('lma-6');
    expect(text).toContain('r5cost-1');
    expect(text).not.toMatch(/student \/ teacher[^\n]*\d\.\d+/);
  });
});
