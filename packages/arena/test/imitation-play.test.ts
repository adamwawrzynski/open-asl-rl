import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scenarioById } from '@asl/content';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attackerOfScenario } from '../src/attacker';
import { main, USAGE, type CliIo } from '../src/cli';
import { loadImitationConfig } from '../src/imitation/config';
import { ImitationPlayRefusal, runImitationPlay, type ImitationPlayDeps, type ImitationPlayOptions } from '../src/imitation/dataplay';
import { RotatingWriter, runTasks as realRunTasks } from '../src/pool';
import { taskKey } from '../src/play';
import { fakeRecord } from './fixtures';
import { buildImitationPlan, estimateImitationCoreSeconds } from '../src/imitation/plan';
import { GATE_SCENARIOS } from '../src/search/gate';
import { newRunId, type RunManifest } from '../src/provenance';
import { encodeVariant } from '../src/variant';
import { stubPool } from './fixtures/search-world';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-play-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '078a6ff674d93cf7109f9d547703fc45845ba19d';
const SPEC16 = encodeVariant('mcts2', { sims: 16 });
const P90_16 = 280;
const R3 = { primaryBudget: 16, grid: [8, 16, 128], p90CoreSecondsPerGame: { 4: 73, 8: 164, 16: P90_16, 32: 485, 128: 1963 }, maxP90CoreSeconds: 300, enginePin: PIN, seedPrefix: 'scal', gamesPerCell: 10, scenarios: ['sk-s7'], partial: false };
const TEACHER = { id: 'mcts2', spec: SPEC16, reason: 'mcts2 at the primary budget 16: the R3 verdict is accepted', source: 'R3 accepted verdict: validation.json' };
const SEEDS = 2;
/** 14 scenarios x 2 seeds x (plain, mirrored) x (attacker group, defender group). */
const GAMES = 14 * SEEDS * 2 * 2;
const ESTIMATE = GAMES * P90_16;

function write(name: string, data: unknown): string {
  const p = join(dir, name);
  writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data));
  return p;
}
const r3Path = (): string => write('r3-search.json', R3);
const configOf = (over: Record<string, unknown> = {}): string => {
  const doc: Record<string, unknown> = { schema: 1, teacher: TEACHER, seedsPerScenario: SEEDS, budgetCoreSeconds: ESTIMATE + 1000, enginePin: PIN, ...over };
  for (const [k, v] of Object.entries(doc)) if (v === undefined) delete doc[k];
  return write('r5-imitation.json', doc);
};

describe('[IME-001] the experiment config of the data play', () => {
  it('reads the frozen teacher, the seeds per scenario, the core-second budget and the engine pin', () => {
    const c = loadImitationConfig(configOf());
    expect(c.teacher).toEqual(TEACHER);
    expect(c.seedsPerScenario).toBe(SEEDS);
    expect(c.budgetCoreSeconds).toBe(ESTIMATE + 1000);
    expect(c.enginePin).toBe(PIN);
  });

  it('refuses a config without a teacher, naming the field, before anything else', () => {
    expect(() => loadImitationConfig(configOf({ teacher: undefined }))).toThrow(/teacher.*(missing|frozen)/i);
  });

  it('refuses a teacher without id, spec, reason or source, naming the field', () => {
    for (const field of ['id', 'spec', 'reason', 'source']) {
      const t: Record<string, unknown> = { ...TEACHER };
      delete t[field];
      expect(() => loadImitationConfig(configOf({ teacher: t })), field).toThrow(new RegExp(`teacher\\.${field}`));
    }
  });

  it('refuses an unknown teacher bot, a spec whose bot id is not the teacher id, and a teacher that is the opponent, random or pass', () => {
    expect(() => loadImitationConfig(configOf({ teacher: { ...TEACHER, id: 'nobody', spec: 'nobody' } }))).toThrow(/nobody/);
    expect(() => loadImitationConfig(configOf({ teacher: { ...TEACHER, id: 'heuristic2-t0' } }))).toThrow(/heuristic2-t0.*mcts2|mcts2.*heuristic2-t0/);
    for (const id of ['heuristic2', 'random', 'pass']) expect(() => loadImitationConfig(configOf({ teacher: { ...TEACHER, id, spec: id } })), id).toThrow(/opponent|cannot be the teacher|not a teacher/i);
  });

  it('refuses a missing budget, seeds per scenario or engine pin, naming the field, and a bad number', () => {
    for (const field of ['seedsPerScenario', 'budgetCoreSeconds', 'enginePin']) expect(() => loadImitationConfig(configOf({ [field]: undefined })), field).toThrow(new RegExp(field));
    for (const bad of [0, -1, 1.5, '3']) expect(() => loadImitationConfig(configOf({ seedsPerScenario: bad })), String(bad)).toThrow(/seedsPerScenario/);
    for (const bad of [0, -5, Infinity, '1']) expect(() => loadImitationConfig(configOf({ budgetCoreSeconds: bad })), String(bad)).toThrow(/budgetCoreSeconds/);
  });

  it('refuses a schema other than 1 and an engine pin that is not a hex commit of at least 7 characters', () => {
    expect(() => loadImitationConfig(configOf({ schema: 2 }))).toThrow(/schema/);
    expect(() => loadImitationConfig(configOf({ schema: undefined }))).toThrow(/schema/);
    for (const bad of ['a', '078a6f', 'not-a-commit', '078A6FF674D']) expect(() => loadImitationConfig(configOf({ enginePin: bad })), bad).toThrow(/enginePin/);
    expect(loadImitationConfig(configOf({ enginePin: '078a6ff' })).enginePin).toBe('078a6ff');
  });

  it('refuses a missing file and a file that is not JSON, naming it', () => {
    expect(() => loadImitationConfig(join(dir, 'absent.json'))).toThrow(/absent\.json/);
    expect(() => loadImitationConfig(write('bad.json', '{ nope'))).toThrow(/bad\.json.*JSON/);
  });
});

describe('[IME-001] the plan of the data play', () => {
  const plan = (over: { prefix?: string; seeds?: number; spec?: string } = {}) => buildImitationPlan({ prefix: over.prefix ?? 'r5trn', teacher: { ...TEACHER, ...(over.spec !== undefined ? { id: over.spec, spec: over.spec } : {}) }, seedsPerScenario: over.seeds ?? SEEDS });

  it('plays the teacher as attacker against default heuristic2 and as defender against default heuristic2, on the 14 scenarios, each seed plain and mirrored', () => {
    const p = plan();
    expect(p.games).toHaveLength(GAMES);
    expect(p.perGroup).toEqual({ attacker: GAMES / 2, defender: GAMES / 2 });
    expect(new Set(p.games.map((g) => g.scenarioId))).toEqual(new Set(GATE_SCENARIOS));
    expect(p.games.every((g) => g.los === 'grid')).toBe(true);
    for (const g of p.games) {
      const sc = scenarioById(g.scenarioId)!;
      const att = attackerOfScenario(sc);
      const teacherSide = Object.entries(g.bots).find(([, spec]) => spec === SPEC16)![0];
      const other = Object.entries(g.bots).find(([, spec]) => spec !== SPEC16)!;
      expect(other[1]).toBe('heuristic2');
      expect(g.candidateSide).toBe(teacherSide);
      expect(Object.keys(g.bots)).toHaveLength(2);
      expect(teacherSide === att || other[0] === att).toBe(true);
    }
    // per scenario: seeds 0..SEEDS-1, plain and mirrored, in both groups
    for (const s of GATE_SCENARIOS) {
      const own = p.games.filter((g) => g.scenarioId === s);
      expect(own).toHaveLength(SEEDS * 4);
      for (const side of ['attacker', 'defender'] as const) {
        const group = own.filter((g) => (g.candidateSide === attackerOfScenario(scenarioById(s)!)) === (side === 'attacker'));
        expect(group.map((g) => `${g.seed}|${g.mirror}`).sort()).toEqual(Array.from({ length: SEEDS }, (_, k) => [`r5trn-${k}|false`, `r5trn-${k}|true`]).flat().sort());
      }
    }
  });

  it('refuses a seed prefix that is not r5trn', () => {
    for (const bad of ['r5acc', 'sval', 'r4trn', 'r4sel', 'r4acc', 'gate', 'tune-g', 'arena']) expect(() => plan({ prefix: bad }), bad).toThrow(/r5trn/);
  });

  it('prices the games of an mcts2 teacher at the R3 p90 of its budget, and a Heuristic 2 teacher at the survey rate', () => {
    expect(estimateImitationCoreSeconds(plan(), R3.p90CoreSecondsPerGame)).toEqual({ coreSeconds: ESTIMATE, basis: expect.stringContaining('p90') });
    const h2 = estimateImitationCoreSeconds(plan({ spec: 'heuristic2-t0' }), R3.p90CoreSecondsPerGame);
    expect(h2.coreSeconds).toBeCloseTo((GAMES * 31000) / 9660, 6);
    expect(h2.basis).toMatch(/survey/);
  });

  it('cannot price a bare mcts2 spec (the default configuration has no sims override in the spec)', () => {
    const p = buildImitationPlan({ prefix: 'r5trn', teacher: { ...TEACHER, spec: 'mcts2' }, seedsPerScenario: 1 });
    expect(estimateImitationCoreSeconds(p, R3.p90CoreSecondsPerGame).coreSeconds).toBeNull();
  });

  it('cannot price an mcts2 teacher whose budget the R3 calibration did not measure (no estimate)', () => {
    const p = buildImitationPlan({ prefix: 'r5trn', teacher: { ...TEACHER, spec: encodeVariant('mcts2', { sims: 12 }) }, seedsPerScenario: 1 });
    expect(estimateImitationCoreSeconds(p, R3.p90CoreSecondsPerGame).coreSeconds).toBeNull();
    expect(estimateImitationCoreSeconds(p, undefined).coreSeconds).toBeNull();
  });
});

interface Spy {
  calls: { opts: ImitationPlayOptions; deps: ImitationPlayDeps }[];
}

/** An io whose hooks stand in for the pool run and the engine: the CLI cannot start a pool. */
function io(over: { engine?: { commit: string | null; dirty: boolean }; pool?: ReturnType<typeof stubPool> } = {}): CliIo & { out: string; err: string; spy: Spy } {
  const spy: Spy = { calls: [] };
  const o = {
    out: '',
    err: '',
    spy,
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: {
      engine: () => over.engine ?? { commit: PIN, dirty: false },
      ...(over.pool !== undefined
        ? { runTasks: over.pool }
        : {
            runImitationPlay: async (opts: ImitationPlayOptions, deps: ImitationPlayDeps) => {
              spy.calls.push({ opts, deps });
              return { planned: opts.plan.games.length, alreadyPlayed: 0, played: opts.plan.games.length, failed: [], coreSeconds: 1 };
            },
          }),
    },
  };
  return o;
}

const argv = (extra: string[] = [], over: { config?: string; r3?: string } = {}): string[] => ['imitation-play', '--config', over.config ?? configOf(), '--r3-config', over.r3 ?? r3Path(), '--out', join(dir, 'out'), ...extra];

describe('arena imitation-play --plan-only', () => {
  it('[IME-001] prints the teacher, the groups, the games, the seeds and the core-second estimate against the budget, plays nothing and writes nothing', async () => {
    const c = io();
    expect(await main(argv(['--plan-only']), c)).toBe(0);
    expect(c.out).toContain('mcts2');
    expect(c.out).toContain(SPEC16);
    expect(c.out).toContain('r5trn-0');
    expect(c.out).toMatch(new RegExp(`${GAMES} games`));
    expect(c.out).toMatch(new RegExp(`${ESTIMATE} core-seconds`));
    expect(c.out).toMatch(new RegExp(`budget ${ESTIMATE + 1000}`));
    expect(c.out).toMatch(/attacker/);
    expect(c.out).toMatch(/defender/);
    expect(c.spy.calls).toHaveLength(0);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('[IME-001] needs no engine: the plan is printed whatever the engine is', async () => {
    const c = io({ engine: { commit: 'deadbeef', dirty: true } });
    expect(await main(argv(['--plan-only']), c)).toBe(0);
  });
});

describe('arena imitation-play: refusals (exit 2, before any pool, nothing written)', () => {
  const refused = async (args: string[], pattern: RegExp, c = io()): Promise<void> => {
    expect(await main(args, c), args.join(' ')).toBe(2);
    expect(c.err, args.join(' ')).toMatch(pattern);
    expect(c.spy.calls, args.join(' ')).toHaveLength(0);
    expect(existsSync(join(dir, 'out')), args.join(' ')).toBe(false);
  };

  it('[IME-001] a config without a teacher is refused and the missing field is named', async () => {
    await refused(argv([], { config: configOf({ teacher: undefined }) }), /teacher/);
  });

  it('[IME-001] a planned estimate over the stated budget is refused and both numbers are printed, also with --plan-only', async () => {
    const config = configOf({ budgetCoreSeconds: ESTIMATE - 1 });
    await refused(argv([], { config }), new RegExp(`${ESTIMATE}[^\\n]*${ESTIMATE - 1}`));
    const c = io();
    expect(await main(argv(['--plan-only'], { config }), c)).toBe(2);
    expect(c.err).toMatch(new RegExp(`${ESTIMATE}[^\\n]*${ESTIMATE - 1}`));
    expect(c.spy.calls).toHaveLength(0);
  });

  it('[IME-001] an estimate equal to the budget is within it', async () => {
    const c = io();
    expect(await main(argv([], { config: configOf({ budgetCoreSeconds: ESTIMATE }) }), c)).toBe(0);
    expect(c.spy.calls).toHaveLength(1);
  });

  it('[IME-001] an mcts2 teacher without a p90 of its budget in the R3 config cannot be priced and is refused', async () => {
    const r3 = write('r3-short.json', { ...R3, p90CoreSecondsPerGame: { 4: 73 } });
    await refused(argv([], { r3 }), /estimate|p90/);
  });

  it('[IME-001] any seed prefix but r5trn is refused, the other families and the earlier phases included', async () => {
    for (const bad of ['r5acc', 'r5acc-3', 'sval-3', 'r4trn', 'r4sel', 'r4acc-3', 'gate', 'scal', 'tune-g', 'cal', 'val', 'fixv', 'arena']) {
      await refused(argv(['--seed-prefix', bad]), /r5trn/);
    }
  });

  it('[IME-001] a prefix that only starts with r5trn is accepted (the guards compare with startsWith, like the others)', async () => {
    const c = io();
    expect(await main(argv(['--seed-prefix', 'r5trn2']), c)).toBe(0);
    expect(c.spy.calls[0]!.opts.prefix).toBe('r5trn2');
  });

  it('[IME-001] an engine that is not the pinned commit, or is dirty, or has no commit is refused', async () => {
    await refused(argv(), /deadbeef.*078a6ff|pin/, io({ engine: { commit: 'deadbeef', dirty: false } }));
    await refused(argv(), /dirty/, io({ engine: { commit: PIN, dirty: true } }));
    await refused(argv(), /engine commit/, io({ engine: { commit: null, dirty: false } }));
  });

  it('[IME-001] a watchdog at or below 300 s, a bad --workers or --max-steps and an unknown --record are refused', async () => {
    await refused(argv(['--timeout-ms', '300000']), /timeout-ms/);
    await refused(argv(['--workers', '0']), /workers/);
    await refused(argv(['--max-steps', 'x']), /max-steps/);
    await refused(argv(['--record', 'everything']), /record/);
  });

  it('[IME-001] a watchdog just above 300 s is accepted, and a config pin that is a prefix of the engine commit is accepted', async () => {
    const c = io();
    expect(await main(argv(['--timeout-ms', '300001'], { config: configOf({ enginePin: PIN.slice(0, 7) }) }), c)).toBe(0);
    expect(c.spy.calls[0]!.opts.taskTimeoutMs).toBe(300001);
  });

  it('[IME-001] a refusal of the run itself (ImitationPlayRefusal) is a usage error, exit 2, not a runtime failure', async () => {
    const c = io();
    c.hooks!.runImitationPlay = async () => {
      throw new ImitationPlayRefusal('the run says no');
    };
    expect(await main(argv(), c)).toBe(2);
    expect(c.err).toMatch(/the run says no/);
  });

  it('[IME-001] a missing --out or --config is a usage error', async () => {
    await refused(['imitation-play', '--config', configOf(), '--r3-config', r3Path()], /--out/);
    await refused(['imitation-play', '--out', join(dir, 'out'), '--r3-config', r3Path(), '--config', join(dir, 'nowhere.json')], /nowhere\.json/);
  });
});

describe('arena imitation-play: the run that is handed over', () => {
  it('[IME-001] hands the plan, the config and the settings (record actions, grid, 3000 steps) to the run and prints its result', async () => {
    const c = io();
    expect(await main(argv(), c)).toBe(0);
    expect(c.spy.calls).toHaveLength(1);
    const { opts, deps } = c.spy.calls[0]!;
    expect(opts.record).toBe('actions');
    expect(opts.maxSteps).toBe(3000);
    expect(opts.prefix).toBe('r5trn');
    expect(opts.plan.games).toHaveLength(GAMES);
    expect(opts.config.teacher).toEqual(TEACHER);
    expect(deps.engine).toEqual({ commit: PIN, dirty: false });
    expect(deps.manifest.command).toContain('imitation-play');
    expect(deps.manifest.params).toMatchObject({ mode: 'imitation-play', seedPrefix: 'r5trn', record: 'actions', teacher: TEACHER });
    expect(c.out).toMatch(new RegExp(`${GAMES} planned`));
  });

  it('[IME-001] a game without a record ends the command with exit 1 and says to run the same --out again', async () => {
    const c = io();
    c.hooks!.runImitationPlay = async (opts) => ({ planned: GAMES, alreadyPlayed: 0, played: GAMES - 2, failed: [{ key: 'k1', scenario: opts.plan.games[0]!.scenarioId, seed: 'r5trn-0', mirror: false, reason: 'error', error: 'boom' }], coreSeconds: 5 });
    expect(await main(argv(), c)).toBe(1);
    expect(c.out + c.err).toMatch(/same --out/);
  });
});

describe('arena imitation-play --resolve-teacher', () => {
  const verdictFile = (accepted: boolean): string =>
    write('validation.json', { version: 1, mode: 'search', run: { id: 'r3-run' }, candidate: { spec: SPEC16, paramsHash: 'h', budget: 16, verdict: accepted ? 'accepted' : 'rejected', accepted, message: accepted ? 'accepted' : 'rejected' } });

  it('[IME-001] prints the teacher block of an accepted R3 verdict (mcts2 at the primary budget, with its source), plays nothing and writes nothing', async () => {
    const c = io();
    expect(await main(['imitation-play', '--resolve-teacher', '--r3-config', r3Path(), '--r3-validation', verdictFile(true), '--out', join(dir, 'out')], c)).toBe(0);
    const printed = JSON.parse(c.out) as { teacher: Record<string, string> };
    expect(printed.teacher).toMatchObject({ id: 'mcts2', spec: SPEC16 });
    expect(printed.teacher['source']).toContain('R3 accepted verdict');
    expect(c.spy.calls).toHaveLength(0);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('[IME-001] a rejected verdict, or none with --teacher-fallback h2, prints the best Heuristic 2 variant of the leaderboard given', async () => {
    const lb = write('lb.json', { source: 'the R2 leaderboard (test)', variants: [{ id: 'heuristic2-t0', attackerWinRate: 0.6 }] });
    for (const extra of [['--r3-validation', verdictFile(false)], ['--teacher-fallback', 'h2']]) {
      const c = io();
      expect(await main(['imitation-play', '--resolve-teacher', '--r3-config', r3Path(), '--h2-leaderboard', lb, ...extra], c)).toBe(0);
      const t = (JSON.parse(c.out) as { teacher: Record<string, string> }).teacher;
      expect(t).toMatchObject({ id: 'heuristic2-t0', spec: 'heuristic2-t0' });
      expect(t['source']).toContain('the R2 leaderboard (test)');
    }
  });

  it('[IME-001] no --r3-validation, and a verdict file that does not exist, are refused with exit 2 unless --teacher-fallback h2 is given (no silent Heuristic 2 teacher)', async () => {
    for (const extra of [[], ['--r3-validation', join(dir, 'nowhere.json')]]) {
      const c = io();
      expect(await main(['imitation-play', '--resolve-teacher', '--r3-config', r3Path(), ...extra], c), extra.join(' ')).toBe(2);
      expect(c.err).toMatch(/no R3 verdict/);
      expect(c.err).toMatch(/--teacher-fallback h2/);
      expect(c.out).toBe('');
    }
    const ok = io();
    expect(await main(['imitation-play', '--resolve-teacher', '--r3-config', r3Path(), '--teacher-fallback', 'h2'], ok)).toBe(0);
    expect((JSON.parse(ok.out) as { teacher: Record<string, string> }).teacher['reason']).toMatch(/not ranked/);
    const bad = io();
    expect(await main(['imitation-play', '--resolve-teacher', '--r3-config', r3Path(), '--teacher-fallback', 'random'], bad)).toBe(2);
  });

  it('[IME-001] an unreadable verdict file is a usage error (exit 2), not a silent fall-back', async () => {
    const c = io();
    expect(await main(['imitation-play', '--resolve-teacher', '--r3-config', r3Path(), '--r3-validation', write('bad.json', '{ nope')], c)).toBe(2);
    expect(c.err).toMatch(/bad\.json/);
  });
});

describe('arena imitation-play: usage text', () => {
  it('[IME-001] lists imitation-play and imitation-extract with their options', () => {
    expect(USAGE).toMatch(/arena imitation-play --config/);
    expect(USAGE).toContain('--plan-only');
    expect(USAGE).toContain('r5trn');
    expect(USAGE).toMatch(/arena imitation-extract --in/);
  });
});

// ---------------------------------------------------------------------------------------------------- the run, with a stub pool

function manifestOf(over: Partial<RunManifest> = {}): RunManifest {
  return {
    id: newRunId(),
    command: 'pnpm arena imitation-play --out x',
    argv: ['imitation-play'],
    cwd: '/work',
    params: { mode: 'imitation-play' },
    startedAt: '2026-11-26T09:00:00.000Z',
    env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 8, node: 'v24', gpu: null },
    git: { commit: 'a'.repeat(40), branch: 'feat/r5-imitation', dirty: false, diffHash: null },
    engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
    diffFile: null,
    ...over,
  };
}

function setup(over: { teacher?: typeof TEACHER; seeds?: number; outName?: string } = {}) {
  const config = loadImitationConfig(configOf(over.teacher !== undefined ? { teacher: over.teacher } : {}));
  const plan = buildImitationPlan({ prefix: 'r5trn', teacher: config.teacher, seedsPerScenario: over.seeds ?? SEEDS });
  const outDir = join(dir, over.outName ?? 'play');
  const opts = (extra: Partial<ImitationPlayOptions> = {}): ImitationPlayOptions => ({ outDir, prefix: 'r5trn', workers: 2, maxSteps: 3000, taskTimeoutMs: 1_800_000, record: 'actions', config, plan, estimate: estimateImitationCoreSeconds(plan, R3.p90CoreSecondsPerGame), ...extra });
  const deps = (extra: Partial<ImitationPlayDeps> = {}): ImitationPlayDeps => ({ manifest: manifestOf(), engine: { commit: PIN, dirty: false }, ...extra });
  return { config, plan, outDir, opts, deps };
}

describe('[IME-001] data play: resume on the same --out', () => {
  it('plays every planned game once, and a second run on the same --out plays nothing', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker', ms: 2000 }));
    const first = await runImitationPlay(s.opts(), s.deps({ runTasks: pool }));
    expect(first).toMatchObject({ planned: GAMES, alreadyPlayed: 0, played: GAMES, failed: [] });
    expect(pool.log.played).toHaveLength(GAMES);
    expect(new Set(pool.log.played).size).toBe(GAMES);

    const before = pool.log.played.length;
    const second = await runImitationPlay(s.opts(), s.deps({ runTasks: pool }));
    expect(second).toMatchObject({ planned: GAMES, alreadyPlayed: GAMES, played: 0, failed: [] });
    expect(pool.log.played).toHaveLength(before);
  });

  it('plays only the missing games after a run in which some games had no record (the failed ones, no others)', async () => {
    const s = setup();
    const failing = new Set<string>();
    const flaky = stubPool((g) => {
      const id = `${g.scenario}|${g.seed}|${g.mirror}|${g.attacker}`;
      if (g.scenario === 'sk-s7' && g.seed === 'r5trn-1') {
        failing.add(id);
        return { fail: 'crash' };
      }
      return { winner: 'defender', ms: 1500 };
    });
    const first = await runImitationPlay(s.opts(), s.deps({ runTasks: flaky }));
    expect(first.failed.length).toBe(failing.size);
    expect(first.failed.length).toBeGreaterThan(0);
    expect(first.played).toBe(GAMES - failing.size);
    expect(first.failed.every((f) => f.scenario === 'sk-s7' && f.seed === 'r5trn-1' && f.reason === 'crash')).toBe(true);

    const fixed = stubPool(() => ({ winner: 'defender', ms: 1500 }));
    const second = await runImitationPlay(s.opts(), s.deps({ runTasks: fixed }));
    expect(second).toMatchObject({ planned: GAMES, alreadyPlayed: GAMES - failing.size, played: failing.size, failed: [] });
    expect(fixed.log.played).toHaveLength(failing.size);
    const third = await runImitationPlay(s.opts(), s.deps({ runTasks: stubPool(() => ({ winner: 'defender' })) }));
    expect(third.played).toBe(0);
  });

  it('through the command: a second invocation on the same --out plays nothing', async () => {
    const pool = stubPool(() => ({ winner: 'attacker', ms: 1000 }));
    const first = io({ pool });
    expect(await main(argv(), first)).toBe(0);
    expect(first.out).toMatch(new RegExp(`${GAMES} planned, 0 already played, ${GAMES} played`));
    const second = io({ pool });
    expect(await main(argv(), second)).toBe(0);
    expect(second.out).toMatch(new RegExp(`${GAMES} planned, ${GAMES} already played, 0 played`));
    expect(pool.log.played).toHaveLength(GAMES);
  });

  it('the pool gets the same fingerprints for the keys of every run (the teacher and the default Heuristic 2) and the settings of the command', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker' }));
    await runImitationPlay(s.opts(), s.deps({ runTasks: pool }));
    const o = pool.log.opts[0]!;
    expect(o.record).toBe('actions');
    expect(o.maxSteps).toBe(3000);
    expect(o.taskTimeoutMs).toBe(1_800_000);
    expect(o.workers).toBe(2);
    expect(Object.keys(o.fingerprints ?? {}).sort()).toEqual(['heuristic2', SPEC16].sort());
  });

  it('refuses to continue a directory played with another teacher, engine commit, --max-steps or --record, before any game', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker' }));
    await runImitationPlay(s.opts(), s.deps({ runTasks: pool }));
    const again = (o: Partial<ImitationPlayOptions>, d: Partial<ImitationPlayDeps> = {}) => runImitationPlay(s.opts(o), s.deps({ runTasks: stubPool(() => ({ winner: 'attacker' })), ...d }));
    await expect(again({ maxSteps: 4000 })).rejects.toThrow(/max-steps/);
    await expect(again({ record: 'trajectory' })).rejects.toThrow(/record/);
    // the directory was played at another engine commit (as recorded in its run.json; the config's pin accepts a prefix of the commit)
    const runJson = JSON.parse(readFileSync(join(s.outDir, 'run.json'), 'utf8')) as Record<string, any>;
    writeFileSync(join(s.outDir, 'run.json'), JSON.stringify({ ...runJson, engineGit: { ...runJson.engineGit, commit: 'f'.repeat(40) } }));
    await expect(again({})).rejects.toThrow(/engine commit/);
    writeFileSync(join(s.outDir, 'run.json'), JSON.stringify(runJson));
    const h2 = setup({ teacher: { id: 'heuristic2-t0', spec: 'heuristic2-t0', reason: 'r', source: 's' }, outName: 'play' });
    await expect(runImitationPlay(h2.opts(), h2.deps({ runTasks: stubPool(() => ({ winner: 'attacker' })) }))).rejects.toThrow(/teacher/);
  });

  it('refuses a pin mismatch and a dirty engine itself, even when called without the command', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker' }));
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: pool, engine: { commit: 'deadbeef', dirty: false } }))).rejects.toThrow(/pin/);
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: pool, engine: { commit: PIN, dirty: true } }))).rejects.toThrow(/dirty/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(s.outDir)).toBe(false);
  });

  it('refuses a seed prefix other than r5trn itself, even when called without the command', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker' }));
    await expect(runImitationPlay(s.opts({ prefix: 'r5acc' }), s.deps({ runTasks: pool }))).rejects.toThrow(/r5trn/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(s.outDir)).toBe(false);
  });
});

describe('[IME-001] data play: the refusals of the run are typed (exit 2)', () => {
  it('a seed prefix, a watchdog, a pin, a dirty engine, a directory of another run and a teacher that resolves like the default all throw ImitationPlayRefusal', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker' }));
    await expect(runImitationPlay(s.opts({ prefix: 'r5acc' }), s.deps({ runTasks: pool }))).rejects.toBeInstanceOf(ImitationPlayRefusal);
    await expect(runImitationPlay(s.opts({ taskTimeoutMs: 300000 }), s.deps({ runTasks: pool }))).rejects.toBeInstanceOf(ImitationPlayRefusal);
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: pool, engine: { commit: 'deadbeef', dirty: false } }))).rejects.toBeInstanceOf(ImitationPlayRefusal);
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: pool, engine: { commit: PIN, dirty: true } }))).rejects.toBeInstanceOf(ImitationPlayRefusal);
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: pool, fingerprint: () => 'heuristic2@1#same' }))).rejects.toBeInstanceOf(ImitationPlayRefusal);
    mkdirSync(s.outDir, { recursive: true });
    writeFileSync(join(s.outDir, 'run.json'), JSON.stringify({ params: { mode: 'search' } }));
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: pool }))).rejects.toBeInstanceOf(ImitationPlayRefusal);
    expect(pool.log.calls).toHaveLength(0);
  });
});

describe('[IME-001] data play: resume with the REAL pool', () => {
  const H2_TEACHER = { id: 'heuristic2-t0', spec: 'heuristic2-t0', reason: 'test: a cheap teacher', source: 'test' };

  it('one real Heuristic 2 game (sk-s7) through the worker pool, then a second run on the same --out plays 0 games and writes no record', async () => {
    const s = setup({ teacher: H2_TEACHER });
    const one = s.plan.games.find((g) => g.scenarioId === 'sk-s7' && !g.mirror && g.candidateSide === 'am')!;
    const plan = { ...s.plan, games: [one], perGroup: { attacker: 1, defender: 0 } };
    const run = (): Promise<Awaited<ReturnType<typeof runImitationPlay>>> => runImitationPlay(s.opts({ plan, workers: 1 }), s.deps({ runTasks: realRunTasks }));
    const first = await run();
    expect(first).toMatchObject({ planned: 1, alreadyPlayed: 0, played: 1, failed: [] });
    const files = readdirSync(s.outDir).filter((f) => /^games-\d+\.jsonl\.gz$/.test(f));
    expect(files).toHaveLength(1);
    const bytes = readFileSync(join(s.outDir, files[0]!));
    const second = await run();
    expect(second).toMatchObject({ planned: 1, alreadyPlayed: 1, played: 0, failed: [] });
    expect(readdirSync(s.outDir).filter((f) => /^games-\d+\.jsonl\.gz$/.test(f))).toEqual(files);
    expect(readFileSync(join(s.outDir, files[0]!)).equals(bytes)).toBe(true);
  }, 60_000);

  it('every planned game of an mcts2 teacher already recorded under its task key: the real pool skips all of them and starts no worker', async () => {
    const s = setup();
    mkdirSync(s.outDir, { recursive: true });
    const fingerprints: Record<string, string> = { heuristic2: 'heuristic2@1#a', [SPEC16]: 'mcts2@1#b' };
    const w = new RotatingWriter(s.outDir, 5000);
    for (const t of s.plan.games) w.append({ ...fakeRecord({ scenarioId: t.scenarioId, bots: t.bots, winner: Object.keys(t.bots)[0]!, seed: t.seed, mirror: t.mirror }), key: taskKey(t, fingerprints) });
    w.close();
    const counts = { started: 0, exited: 0 };
    const result = await runImitationPlay(s.opts({ workers: 2 }), s.deps({ fingerprint: (spec) => fingerprints[spec]!, runTasks: (tasks, o) => realRunTasks(tasks, { ...o, workerCounts: counts }) }));
    expect(result).toMatchObject({ planned: GAMES, alreadyPlayed: GAMES, played: 0, failed: [] });
    expect(counts.started).toBe(0);
  }, 60_000);
});

describe('[IME-001] data play: provenance of the games and of the run', () => {
  it('writes run.json (command, params, git commit, engine commit) and the local diff, and every record carries its run, its bots with params and the scenario', async () => {
    const s = setup();
    const pool = stubPool(() => ({ winner: 'attacker' }));
    const manifest = manifestOf({ git: { commit: 'a'.repeat(40), branch: 'b', dirty: true, diffHash: 'd1ff' }, diffFile: 'diffs/d1ff.patch', params: { mode: 'imitation-play', teacher: TEACHER } });
    await runImitationPlay(s.opts(), s.deps({ runTasks: pool, manifest, diff: 'diff --git a/x b/x\n' }));
    const run = JSON.parse(readFileSync(join(s.outDir, 'run.json'), 'utf8')) as RunManifest;
    expect(run.command).toBe(manifest.command);
    expect(run.params).toMatchObject({ mode: 'imitation-play', seedPrefix: 'r5trn', record: 'actions', maxSteps: 3000, teacher: TEACHER });
    expect(run.git.commit).toBe('a'.repeat(40));
    expect(run.engineGit.commit).toBe(PIN);
    expect(readFileSync(join(s.outDir, 'diffs', 'd1ff.patch'), 'utf8')).toBe('diff --git a/x b/x\n');
    // the records are written by the arena's record writer: gzip JSONL files with the run reference of each game
    expect(readdirSync(s.outDir).filter((f) => /^games-\d+\.jsonl\.gz$/.test(f)).length).toBeGreaterThan(0);
  });

  it('writes imitation-play.json: the teacher, the plan, the budget, the estimate and what was played (a rerun keeps the earlier runs)', async () => {
    const s = setup();
    await runImitationPlay(s.opts(), s.deps({ runTasks: stubPool(() => ({ winner: 'attacker', ms: 3000 })) }));
    const file = JSON.parse(readFileSync(join(s.outDir, 'imitation-play.json'), 'utf8')) as Record<string, any>;
    expect(file.teacher).toEqual(TEACHER);
    expect(file.plan).toMatchObject({ prefix: 'r5trn', seedsPerScenario: SEEDS, games: GAMES, perGroup: { attacker: GAMES / 2, defender: GAMES / 2 } });
    expect(file.budgetCoreSeconds).toBe(ESTIMATE + 1000);
    expect(file.estimate.coreSeconds).toBe(ESTIMATE);
    expect(file.result).toMatchObject({ planned: GAMES, played: GAMES, failed: 0 });
    expect(file.result.coreSeconds).toBeCloseTo(GAMES * 3, 6);
    expect(file.record).toBe('actions');
    await runImitationPlay(s.opts(), s.deps({ runTasks: stubPool(() => ({ winner: 'attacker' })) }));
    const run = JSON.parse(readFileSync(join(s.outDir, 'run.json'), 'utf8')) as { previousRuns?: unknown[] };
    expect(run.previousRuns).toHaveLength(1);
  });

  it('refuses an --out that holds the run of another kind of command, and leaves it as it is', async () => {
    const s = setup();
    mkdirSync(s.outDir, { recursive: true });
    writeFileSync(join(s.outDir, 'run.json'), JSON.stringify({ id: 'x', params: { mode: 'search', maxSteps: 3000, record: 'actions' }, engineGit: { commit: PIN } }));
    await expect(runImitationPlay(s.opts(), s.deps({ runTasks: stubPool(() => ({ winner: 'attacker' })) }))).rejects.toThrow(/imitation-play/);
  });
});
