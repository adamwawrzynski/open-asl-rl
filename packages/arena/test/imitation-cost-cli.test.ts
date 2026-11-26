import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadImitationModel } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import { COST_SEED_PREFIX } from '../src/imitation/cost';
import { ImitationCostRefusal, runImitationCost } from '../src/imitation/costRun';
import { loadImitationConfig } from '../src/imitation/config';
import { newRunId } from '../src/provenance';
import { CALIBRATION_SCENARIOS } from '../src/search/calibration';
import { encodeVariant } from '../src/variant';
import { imitationModelJson } from './imitationModelFile';
import { stubPool, world } from './fixtures/search-world';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-cost-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '078a6ff674d93cf7109f9d547703fc45845ba19d';
const SPEC16 = encodeVariant('mcts2', { sims: 16 });
const TEACHER = { id: 'mcts2', spec: SPEC16, reason: 'mcts2 at the primary budget 16: the R3 verdict is accepted', source: 'R3 accepted verdict: validation.json' };
const SEEDS = 2;
const GAMES = 3 * 5 * SEEDS;

function write(name: string, data: unknown): string {
  const p = join(dir, name);
  writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
  return p;
}
const configPath = (over: Record<string, unknown> = {}): string => write('r5-imitation.json', { schema: 1, teacher: TEACHER, seedsPerScenario: 2, budgetCoreSeconds: 100000, enginePin: PIN, ...over });
const modelDoc = imitationModelJson({ seed: 3 });
const MODEL_HASH = loadImitationModel(modelDoc).hash;
const modelPath = (): string => write('model.json', modelDoc);

/** The wall time of a game in milliseconds by the bot of the candidate: the student is cheap, the teacher costs what a search teacher costs. */
const ms = (spec: string): number => (spec.startsWith('imit+') ? 500 : spec.startsWith('mcts2+') ? 90000 : 3000);
const pool = (over: Parameters<typeof world>[0] = {}): ReturnType<typeof stubPool> => stubPool(world({ ms: (spec) => ms(spec), ...over }));

function io(over: { engine?: { commit: string | null; dirty: boolean }; pool?: ReturnType<typeof stubPool>; loads?: number[][] } = {}): CliIo & { out: string; err: string } {
  const loads = [...(over.loads ?? [[1.25, 2, 3], [1.5, 2.25, 3.5]])];
  const o = {
    out: '',
    err: '',
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: { engine: () => over.engine ?? { commit: PIN, dirty: false }, runTasks: over.pool ?? pool(), loadavg: () => loads.shift() ?? [9, 9, 9] },
  };
  return o;
}

const outDir = (): string => join(dir, 'out');
const argv = (extra: string[] = [], over: { config?: string; model?: string } = {}): string[] => [
  'imitation-cost',
  '--config',
  over.config ?? configPath(),
  '--model',
  over.model ?? modelPath(),
  '--out',
  outDir(),
  '--seeds',
  String(SEEDS),
  // the per-decision samples are mandatory unless explicitly skipped (IMP-005)
  ...(extra.includes('--decision-samples') || extra.includes('--plan-only') ? [] : ['--no-decision-samples']),
  ...extra,
];
const summary = (): Record<string, any> => JSON.parse(readFileSync(join(outDir(), 'imitation-cost.json'), 'utf8'));

describe('[IME-003] arena imitation-cost: usage and plan', () => {
  it('is documented in the usage text', () => {
    expect(USAGE).toContain('arena imitation-cost --config <experiments/r5-imitation.json> --model <model.json> --out <dir>');
  });

  it('--plan-only prints the three arms with their specs, the games per arm, the scenarios and seeds, plays nothing and writes nothing', async () => {
    const c = io();
    expect(await main(argv(['--plan-only']), c)).toBe(0);
    expect(c.out).toContain('imit+');
    expect(c.out).toContain('heuristic2');
    expect(c.out).toContain(SPEC16);
    expect(c.out).toContain('r5cost-0');
    expect(c.out).toMatch(new RegExp(`${GAMES} games`));
    expect(c.out).toMatch(/5 games per arm and seed|5 scenarios/);
    expect(existsSync(outDir())).toBe(false);
    expect((c.hooks!.runTasks as ReturnType<typeof stubPool>).log.calls).toHaveLength(0);
  });
});

describe('[IME-003] arena imitation-cost: the report', () => {
  it('plays one game per arm, scenario and seed in ONE worker, and writes the report and the summary with the same positions for every arm', async () => {
    const p = pool();
    const c = io({ pool: p });
    expect(await main(argv(), c)).toBe(0);
    expect(c.err).not.toMatch(/error/i);
    expect(p.log.calls).toHaveLength(1);
    expect(p.log.calls[0]).toHaveLength(GAMES);
    expect(p.log.opts[0]!.workers).toBe(1);
    expect(p.log.opts[0]!.record).toBe('actions');
    const j = summary();
    expect(j.schema).toBe(1);
    expect(Object.keys(j.arms)).toEqual(['student', 'h2', 'teacher']);
    // the same scenarios and seeds for every arm
    const positions = (arm: string): string[] => j.arms[arm].games.map((g: { scenario: string; seed: string }) => `${g.scenario}|${g.seed}`).sort();
    expect(positions('student')).toHaveLength(5 * SEEDS);
    expect(positions('h2')).toEqual(positions('student'));
    expect(positions('teacher')).toEqual(positions('student'));
    expect(new Set(j.arms.student.games.map((g: { scenario: string }) => g.scenario))).toEqual(new Set(CALIBRATION_SCENARIOS));
    // median and p90 per arm (the stub gives every game of an arm one cost)
    expect(j.arms.student.pooled).toMatchObject({ games: 10, median: 0.5, p90: 0.5 });
    expect(j.arms.h2.pooled).toMatchObject({ median: 3, p90: 3 });
    expect(j.arms.teacher.pooled).toMatchObject({ median: 90, p90: 90 });
    expect(j.ratios.studentOverTeacher).toBeCloseTo(0.5 / 90, 12);
    expect(j.ratios.studentOverH2).toBeCloseTo(0.5 / 3, 12);
    expect(j.complete).toBe(true);
    const md = readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8');
    expect(md).toContain('# Imitation cost pass (IME-003)');
    expect(md).toContain('student / teacher');
    expect(c.out).toMatch(/student \/ teacher/);
  });

  it('records the machine load average before and after in the report and the summary', async () => {
    const c = io({ loads: [[1.25, 2, 3], [1.5, 2.25, 3.5]] });
    expect(await main(argv(), c)).toBe(0);
    expect(summary().load).toEqual({ before: [1.25, 2, 3], after: [1.5, 2.25, 3.5] });
    const md = readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8');
    expect(md).toMatch(/load average before[^\n]*1\.25, 2\.00, 3\.00/);
    expect(md).toMatch(/load average after[^\n]*1\.50, 2\.25, 3\.50/);
    expect(c.out).toMatch(/load average[^\n]*1\.25[^\n]*1\.50/);
  });

  it('records the model hash, the engine pin, the teacher, the seed prefix and the command', async () => {
    const c = io();
    await main(argv(), c);
    const j = summary();
    expect(j.modelHash).toBe(MODEL_HASH);
    expect(j.enginePin).toBe(PIN);
    expect(j.teacher.id).toBe('mcts2');
    expect(j.seedPrefix).toBe(COST_SEED_PREFIX);
    expect(j.command).toContain('imitation-cost');
    expect(readdirSync(outDir())).toEqual(expect.arrayContaining(['run.json', 'imitation-cost.md', 'imitation-cost.json']));
    const run = JSON.parse(readFileSync(join(outDir(), 'run.json'), 'utf8'));
    expect(run.params.mode).toBe('imitation-cost');
    expect(run.params.workers).toBe(1);
  });

  it('resumes: a second run on the same --out plays only the games without a record', async () => {
    const first = pool();
    await main(argv(), io({ pool: first }));
    const second = pool();
    const c = io({ pool: second });
    expect(await main(argv(), c)).toBe(0);
    expect(second.log.played).toHaveLength(0);
    expect(summary().arms.student.pooled.games).toBe(10);
  });

  it('a game that fails leaves the pass INCOMPLETE: exit 1, the missing game named, no ratio, and the same --out plays it again', async () => {
    const failing = pool({ play: (g) => (g.attacker.startsWith('mcts2+') && g.scenario === 'lma-6' && g.seed === 'r5cost-1' ? { fail: 'timeout' as const } : {}) });
    const c = io({ pool: failing });
    expect(await main(argv(), c)).toBe(1);
    const j = summary();
    expect(j.complete).toBe(false);
    expect(j.incomplete).toEqual([{ arm: 'teacher', scenario: 'lma-6', seed: 'r5cost-1' }]);
    expect(j.ratios).toEqual({ studentOverTeacher: null, studentOverH2: null });
    expect(readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8')).toMatch(/incomplete/i);
    expect(c.out).toMatch(/incomplete/i);
    const again = pool();
    expect(await main(argv(), io({ pool: again }))).toBe(0);
    expect(again.log.played).toHaveLength(1);
    expect(summary().complete).toBe(true);
  });

  it('a game at the step limit is counted as capped in the arm it belongs to', async () => {
    const capped = pool({ play: (g) => (g.attacker === 'heuristic2' && g.seed === 'r5cost-0' ? { capped: true } : {}) });
    expect(await main(argv(), io({ pool: capped }))).toBe(0);
    expect(summary().arms.h2.pooled.capped).toBe(5);
    expect(summary().arms.student.pooled.capped).toBe(0);
  });
});

/** The samples file of the fork's per-decision timer, in the shape of the fork's `buildDecisionCostOutput`. */
function decisionSamples(over: Record<string, unknown> = {}, name = 'decisions.json'): string {
  const samples: Record<string, unknown> = {};
  const positions: Record<string, number> = {};
  for (const id of CALIBRATION_SCENARIOS) {
    positions[id] = 2;
    samples[id] = { featurise: [0.4, 0.5, 0.4, 0.5], score: [0.05, 0.06, 0.05, 0.06] };
  }
  return write(name, {
    schema: 1,
    kind: 'imit-decision-cost',
    enginePin: PIN,
    modelHash: MODEL_HASH,
    loadavgBefore: [0.5, 1, 1],
    loadavgAfter: [0.75, 1, 1],
    config: { perScenario: 2, calls: 2, warmup: 1 },
    source: { dir: '/records', files: ['games-0001.jsonl.gz'], games: 5, seedPrefixes: ['r5cost'] },
    positions,
    samples,
    ...over,
  });
}

describe('[IMP-005] arena imitation-cost: the per-decision milliseconds', () => {
  it('reads the samples of the fork timer and reports the median and p90 milliseconds of featurisation and of scoring, per scenario and pooled', async () => {
    const c = io();
    expect(await main(argv(['--decision-samples', decisionSamples()]), c)).toBe(0);
    const j = summary();
    expect(j.decisions.pooled.decisions).toBe(10);
    expect(j.decisions.pooled.featurise).toEqual({ median: 0.4, p90: 0.5 });
    expect(j.decisions.pooled.score).toEqual({ median: 0.05, p90: 0.06 });
    expect(Object.keys(j.decisions.perScenario)).toEqual([...CALIBRATION_SCENARIOS]);
    expect(j.decisionSamples.modelHash).toBe(MODEL_HASH);
    const md = readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8');
    expect(md).toContain('## Per decision');
    expect(md).toMatch(/featuris/i);
    expect(md).toContain('0.50, 1.00, 1.00');
  });

  it('refuses samples of another model, of another engine commit, and an unreadable or invalid file, before any game is played', async () => {
    for (const [file, pattern] of [
      [decisionSamples({ modelHash: 'f'.repeat(64) }, 'other-model.json'), /model/i],
      [decisionSamples({ enginePin: 'deadbeef'.padEnd(40, '0') }, 'other-engine.json'), /engine/i],
      [write('broken.json', '{nope'), /JSON/],
      [write('wrong.json', { schema: 1, kind: 'value-cost' }), /kind/],
      [join(dir, 'absent.json'), /absent\.json/],
    ] as [string, RegExp][]) {
      const p = pool();
      const c = io({ pool: p });
      expect(await main(argv(['--decision-samples', file]), c), file).toBe(2);
      expect(c.err, file).toMatch(pattern);
      expect(p.log.calls, file).toHaveLength(0);
      expect(existsSync(outDir()), file).toBe(false);
    }
  });
});

describe('[IME-003] arena imitation-cost: the cross-check with the acceptance games', () => {
  it('compares the ratios of the pass with the ones given by --acceptance-ratios and says when they disagree by more than 1.5', async () => {
    const ok = write('acc-ok.json', { studentOverTeacher: 0.0066, studentOverH2: 0.2 });
    expect(await main(argv(['--acceptance-ratios', ok]), io())).toBe(0);
    expect(summary().crossCheck.map((x: { agrees: boolean }) => x.agrees)).toEqual([true, true]);
    const off = write('acc-off.json', { studentOverTeacher: 0.0066, studentOverH2: 1 });
    expect(await main(argv(['--acceptance-ratios', off]), io())).toBe(0);
    expect(summary().crossCheck.map((x: { agrees: boolean }) => x.agrees)).toEqual([true, false]);
    expect(readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8')).toMatch(/disagree/i);
  });

  it('without --acceptance-ratios the report says that the acceptance run has not been played', async () => {
    await main(argv(), io());
    expect(summary().crossCheck).toBeNull();
    expect(readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8')).toMatch(/not been played|not given/i);
  });

  it('refuses a malformed --acceptance-ratios file', async () => {
    for (const bad of [write('a.json', '{nope'), write('b.json', { studentOverTeacher: 'x', studentOverH2: 1 }), write('c.json', { studentOverTeacher: 0.1 })]) {
      const c = io();
      expect(await main(argv(['--acceptance-ratios', bad]), c), bad).toBe(2);
      expect(c.err).toMatch(/acceptance/);
    }
  });
});

describe('[IME-003] arena imitation-cost: refusals exit 2 before any pool and nothing is written', () => {
  const refused = async (args: string[], pattern: RegExp, c = io()): Promise<void> => {
    expect(await main(args, c), args.join(' ')).toBe(2);
    expect(c.err, args.join(' ')).toMatch(pattern);
    expect((c.hooks!.runTasks as ReturnType<typeof stubPool>).log.calls, args.join(' ')).toHaveLength(0);
    expect(existsSync(outDir()), args.join(' ')).toBe(false);
  };

  it('requires --model and --out (--config defaults to the experiment config of the repository)', async () => {
    const a = argv();
    for (const flag of ['--model', '--out']) {
      const i = a.indexOf(flag);
      await refused([...a.slice(0, i), ...a.slice(i + 2)], new RegExp(`${flag} is required`));
    }
  });

  it('refuses any seed prefix but r5cost: the training, acceptance and earlier families', async () => {
    for (const bad of ['r5trn', 'r5acc', 'sval', 'r4trn', 'r4acc', 'scal', 'gate', 'arena']) await refused(argv(['--seed-prefix', bad]), /r5cost/);
  });

  it('refuses an engine that is not the pinned commit, is dirty or has no commit', async () => {
    await refused(argv(), /deadbeef.*078a6ff|pin/, io({ engine: { commit: 'deadbeef', dirty: false } }));
    await refused(argv(), /dirty/, io({ engine: { commit: PIN, dirty: true } }));
    await refused(argv(), /engine commit/, io({ engine: { commit: null, dirty: false } }));
  });

  it('refuses a missing or invalid model, a missing config or teacher, a watchdog at or below 300 s and bad numbers', async () => {
    await refused(argv([], { model: join(dir, 'absent.json') }), /absent\.json/);
    await refused(argv([], { model: write('broken.json', '{nope') }), /broken\.json/);
    await refused(argv([], { config: configPath({ teacher: undefined }) }), /teacher/);
    await refused(argv(['--timeout-ms', '300000']), /timeout-ms/);
    await refused(argv(['--seeds', '0']), /seeds/);
    await refused(argv(['--max-steps', 'x']), /max-steps/);
  });

  it('refuses a teacher that is the default heuristic2 (it is not a teacher and would make two arms one)', async () => {
    await refused(argv([], { config: configPath({ teacher: { ...TEACHER, id: 'heuristic2', spec: 'heuristic2' } }) }), /heuristic2/);
  });

  it('refuses an --out that holds the games of another kind of command or of another student model', async () => {
    const c0 = io();
    expect(await main(argv(), c0)).toBe(0);
    const other = write('model2.json', imitationModelJson({ seed: 4 }));
    const c1 = io();
    expect(await main(argv([], { model: other }), c1)).toBe(2);
    expect(c1.err).toMatch(/another student|different model|another model/i);
    writeFileSync(join(outDir(), 'run.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(outDir(), 'run.json'), 'utf8')), params: { mode: 'imitation-play' } }));
    const c2 = io();
    expect(await main(argv(), c2)).toBe(2);
    expect(c2.err).toMatch(/imitation-play|another kind/);
  });
});

describe('[IME-003] runImitationCost: the refusals of the run itself (not only of the CLI)', () => {
  it('refuses a watchdog at or below 300 s before any game is played', async () => {
    const p = pool();
    const manifest = { id: newRunId(), command: 'c', argv: [], cwd: dir, params: {}, startedAt: 'now', env: {} as never, git: { commit: null, branch: null, dirty: false, diffHash: null }, engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null }, diffFile: null };
    await expect(
      runImitationCost({ outDir: outDir(), config: loadImitationConfig(configPath()), modelPath: modelPath(), seeds: 1, prefix: 'r5cost', maxSteps: 3000, taskTimeoutMs: 300000, commandLine: 'c' }, { runTasks: p, manifest, engine: { commit: PIN, dirty: false } }, { stdout: { write: () => true } }),
    ).rejects.toThrow(ImitationCostRefusal);
    expect(p.log.calls).toHaveLength(0);
    expect(existsSync(outDir())).toBe(false);
  });
});

describe('[IMP-005] arena imitation-cost: the per-decision samples are mandatory unless explicitly skipped', () => {
  const base = (): string[] => ['imitation-cost', '--config', configPath(), '--model', modelPath(), '--out', outDir(), '--seeds', String(SEEDS)];

  it('refuses a run with neither --decision-samples nor --no-decision-samples (exit 2, before any game, nothing written)', async () => {
    const p = pool();
    const c = io({ pool: p });
    expect(await main(base(), c)).toBe(2);
    expect(c.err).toMatch(/--decision-samples/);
    expect(c.err).toMatch(/--no-decision-samples/);
    expect(p.log.calls).toHaveLength(0);
    expect(existsSync(outDir())).toBe(false);
  });

  it('refuses both flags together', async () => {
    const c = io();
    expect(await main([...base(), '--no-decision-samples', '--decision-samples', decisionSamples()], c)).toBe(2);
    expect(c.err).toMatch(/not both|both/i);
    expect(existsSync(outDir())).toBe(false);
  });

  it('--no-decision-samples runs, and the report and the summary say that the per-decision numbers were explicitly skipped', async () => {
    const c = io();
    expect(await main([...base(), '--no-decision-samples'], c)).toBe(0);
    expect(summary().decisionSamples).toBeNull();
    expect(summary().decisionsSkipped).toBe(true);
    expect(readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8')).toMatch(/explicitly skipped.*--no-decision-samples/is);
  });

  it('with the samples, the report says which file they come from and the summary does not mark them skipped', async () => {
    const c = io();
    expect(await main([...base(), '--decision-samples', decisionSamples()], c)).toBe(0);
    expect(summary().decisionsSkipped).toBe(false);
    expect(readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8')).not.toMatch(/explicitly skipped/i);
  });

  it('--plan-only needs neither flag', async () => {
    expect(await main([...base(), '--plan-only'], io())).toBe(0);
  });
});

describe('[IME-003] arena imitation-cost: the model load is reported apart from the games', () => {
  it('times the first load of the student model once, reports it separately and says the games do not pay it again', async () => {
    const c = io();
    expect(await main(argv(), c)).toBe(0);
    const j = summary();
    expect(j.modelLoad.ms).toBeGreaterThan(0);
    expect(j.modelLoad.path).toContain('model.json');
    const md = readFileSync(join(outDir(), 'imitation-cost.md'), 'utf8');
    expect(md).toMatch(/model load[^\n]*\d+\.\d+ ms/i);
    expect(md).toMatch(/cache/i);
    expect(c.out).toMatch(/model load/i);
  });
});
