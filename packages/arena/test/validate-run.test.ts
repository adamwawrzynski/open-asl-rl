import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import type { GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../src/pool';
import type { RunManifest } from '../src/provenance';
import { summarize } from '../src/record';
import { vectorHash } from '../src/tune/space';
import { encodeVariant } from '../src/variant';
import type { ArmId } from '../src/validate/plan';
import { checkEnginePin, runValidation, type ValidateDeps, type ValidateOptions, type ValidationFile } from '../src/validate/run';
import { mulberry32, seedFrom } from '../src/validate/stats';
import { fakeRecord } from './fixtures';

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'val-run-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

const TIMEOUT = 120_000;
const PIN = '53dda1fc94a8338a93dab73df0c76035d386a2e8';
const CANARIES = ['demo-armor', 'lma-2', 'sk-s8'];
const GOOD = { wKill: 2 }; // about +0.08 on V1, otherwise equal to the default
const CANARY_LOSER = { wKill: 3 }; // the same gain on V1 but loses on the canary lma-2
const cand = (rank: number, o: Record<string, number>) => ({ rank, hash: vectorHash(o), spec: encodeVariant('heuristic2', o), overrides: o, source: { generation: 1, index: rank, objective: 0.6 } });

const manifest: RunManifest = {
  id: 'run-val-1',
  command: 'pnpm arena validate --candidates best.json --top 2 --out out',
  argv: ['validate', '--candidates', 'best.json'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-21T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/r2b-validation', dirty: true, diffHash: 'dddd' },
  engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
  diffFile: 'diffs/dddd.patch',
};

// --- a scripted world: who wins which game -------------------------------------------------------------------------

interface Game {
  attacker: string;
  defender: string;
  scenario: string;
  seed: string;
  mirror: boolean;
  /** Uniform in [0, 1), the same for every bot on the same (scenario, seed, mirror): common random numbers. */
  u: number;
}
interface Play {
  winner?: 'attacker' | 'defender' | null;
  capped?: boolean;
  fail?: boolean;
  diag?: { dispatchErrors?: number; outcomeThrows?: number };
}
type Script = (g: Game) => Play;

const isVariant = (spec: string): boolean => spec.startsWith('heuristic2+');
const seedIndex = (seed: string): number => Number(seed.split('-')[1]);

/** The default attacker wins 30% against the default defender, 80% against pass (always in a canary), 90% against random. */
const world =
  (specs: { good: string; loser: string }): Script =>
  (g) => {
    const canary = CANARIES.includes(g.scenario);
    if (g.attacker === 'heuristic2' || isVariant(g.attacker)) {
      let p: number;
      if (g.defender === 'pass') p = canary ? 1.01 : 0.8;
      else if (g.defender === 'random') p = 0.9;
      else p = 0.3 + (isVariant(g.attacker) ? 0.08 : 0);
      if (g.attacker === specs.loser && g.defender === 'pass' && g.scenario === 'lma-2' && seedIndex(g.seed) < 2) p = 0; // 4 games lost on a canary
      return { winner: g.u < p ? 'attacker' : 'defender' };
    }
    return { winner: 'defender' };
  };

const attackerSide = (scenarioId: string): string => attackerOfScenario(scenarioById(scenarioId)!);

interface PoolLog {
  calls: GameTask[][];
  opts: PoolOptions[];
  played: string[];
}

/** A stand-in for the pool: like the real one it skips `done` keys, writes records and calls the hook. */
function stubPool(script: Script, log: PoolLog = { calls: [], opts: [], played: [] }) {
  const stub = async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    log.calls.push(tasks);
    log.opts.push(opts);
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    const writer = new RotatingWriter(opts.outDir, 5000);
    const seen = new Set<string>();
    try {
      for (const task of tasks) {
        const key = taskKey(task, opts.fingerprints);
        if (opts.done?.has(key)) {
          result.skipped++;
          continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const att = attackerSide(task.scenarioId);
        const sides = Object.keys(task.bots);
        const def = sides.find((s) => s !== att)!;
        const g: Game = { attacker: task.bots[att]!, defender: task.bots[def]!, scenario: task.scenarioId, seed: task.seed, mirror: task.mirror, u: mulberry32(seedFrom(task.scenarioId, task.seed, String(task.mirror)))() };
        const play = script(g);
        if (play.fail) {
          result.failed.push({ key, error: 'boom', reason: 'error' });
          continue;
        }
        const winner = play.capped ? null : play.winner === 'attacker' ? att : play.winner === 'defender' ? def : null;
        const rec = { ...fakeRecord({ scenarioId: task.scenarioId, bots: task.bots, winner, ...(play.capped ? { capped: true } : {}), seed: task.seed, mirror: task.mirror }), key };
        writer.append(rec);
        result.written++;
        log.played.push(key);
        opts.onRecord?.(summarize(rec), { task, diagnostics: { dispatchErrors: play.diag?.dispatchErrors ?? 0, outcomeThrows: play.diag?.outcomeThrows ?? 0 } });
      }
    } finally {
      writer.close();
    }
    return result;
  };
  return Object.assign(stub, { log });
}

const SMALL_SEEDS: Record<ArmId, number> = { v1: 1, v2: 1, v3: 1, v4: 1, v5: 1, v6: 1 };

function optionsOf(over: Partial<ValidateOptions> = {}): ValidateOptions {
  return {
    outDir,
    prefix: 'val',
    candidates: [cand(1, GOOD), cand(2, CANARY_LOSER)],
    canaries: CANARIES,
    canarySource: 'test',
    campaign: { file: '/camp/history.jsonl', runJson: '/camp/run.json', engineCommit: PIN, top: 2 },
    workers: 2,
    maxSteps: 3000,
    taskTimeoutMs: 120_000,
    record: 'actions',
    resamples: 200,
    ...over,
  };
}

const noMeasure = () => ({ cvpLost: { am: 10, ge: 10 }, brokenEnd: { am: 2, ge: 2 } });
function depsOf(pool: ReturnType<typeof stubPool>, over: Partial<ValidateDeps> = {}): ValidateDeps {
  return { runTasks: pool, measure: noMeasure, manifest, diff: 'diff --git a/x b/x\n', engine: { commit: PIN, dirty: false }, ...over };
}

describe('the engine pin', () => {
  it('[TUN-008] a matching clean engine passes; a different commit, a dirty engine and an unknown pin are refused', () => {
    expect(() => checkEnginePin(PIN, { commit: PIN, dirty: false })).not.toThrow();
    expect(() => checkEnginePin(PIN, { commit: 'abc', dirty: false })).toThrow(/pin/);
    expect(() => checkEnginePin(PIN, { commit: PIN, dirty: true })).toThrow(/dirty/);
    expect(() => checkEnginePin(null, { commit: PIN, dirty: false })).toThrow(/pin/);
    expect(() => checkEnginePin(PIN, { commit: null, dirty: false })).toThrow(/pin/);
  });

  it('[TUN-008] runValidation refuses before playing a game when the engine differs from the campaign pin', async () => {
    const pool = stubPool(world({ good: '', loser: '' }));
    await expect(runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool, { engine: { commit: 'other', dirty: false } }))).rejects.toThrow(/pin/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(join(outDir, 'validation.json'))).toBe(false);
  });

  it('[TUN-008] a reused output directory whose earlier run used another engine commit is refused', async () => {
    writeFileSync(join(outDir, 'run.json'), JSON.stringify({ ...manifest, engineGit: { ...manifest.engineGit, commit: 'old' } }));
    const pool = stubPool(world({ good: '', loser: '' }));
    await expect(runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool))).rejects.toThrow(/another engine|engine commit/);
    expect(pool.log.calls).toHaveLength(0);
  });
});

describe('orchestration', () => {
  it('[TUN-007] plays the default and every candidate on the same val seeds in one queue, records and provenance in the output directory', async () => {
    const pool = stubPool(world({ good: '', loser: '' }));
    const v = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool));
    expect(pool.log.calls).toHaveLength(1);
    const tasks = pool.log.calls[0] as GauntletTask[];
    expect(new Set(tasks.map((t) => t.seed.split('-')[0]))).toEqual(new Set(['val']));
    const per = (bot: string) => new Set(tasks.filter((t) => t.candidate === bot).map((t) => `${t.scenarioId}|${t.seed}|${t.mirror}`));
    expect(per(cand(1, GOOD).spec)).toEqual(per(cand(2, CANARY_LOSER).spec));
    expect(pool.log.opts[0]!.outDir).toBe(outDir);
    expect(pool.log.opts[0]!.maxSteps).toBe(3000);
    expect(pool.log.opts[0]!.taskTimeoutMs).toBe(120_000);
    expect(v.candidates).toHaveLength(2);
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest;
    expect(run.git.commit).toBe('cafe123');
    expect(readFileSync(join(outDir, 'diffs', 'dddd.patch'), 'utf8')).toContain('diff --git');
  });

  it('[TUN-007] with a few seeds the verdict is "insufficient data", never accepted', async () => {
    const pool = stubPool(world({ good: '', loser: '' }));
    const v = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool));
    for (const c of v.candidates) {
      expect(c.verdict).toBe('insufficient data');
      expect(c.accepted).toBe(false);
    }
    expect(v.accepted).toEqual([]);
    expect(v.summary).toMatch(/no accepted improvement/);
  });

  it('[TUN-007] Accept and Reject on a canary, then an automatic resume that plays nothing', async () => {
    const pool = stubPool(world({ good: cand(1, GOOD).spec, loser: cand(2, CANARY_LOSER).spec }));
    const v = await runValidation(optionsOf(), depsOf(pool));
    const [good, loser] = v.candidates as [ValidationFile['candidates'][number], ValidationFile['candidates'][number]];

    // game counts of the requirement
    expect(good.verdicts.v1.games).toBe(1000);
    expect(good.verdicts.v2.games).toBe(500);
    expect(good.verdicts.v3.rows.map((r) => r.games)).toEqual([20, 20, 20]);
    expect(good.verdicts.v4.games).toBe(200);
    expect(good.verdicts.v5.games).toBe(500);
    expect(good.verdicts.v6.games).toBe(500);
    expect(pool.log.played).toHaveLength(2040 + 2 * 2540);

    expect(good.verdicts.v1.gain).toBeGreaterThan(0.05);
    expect(good.verdicts.v1.verdict).toBe('pass');
    expect(good.verdict).toBe('accepted');

    expect(loser.verdicts.v1.verdict).toBe('pass');
    expect(loser.verdicts.v3.verdict).toBe('fail');
    expect(loser.verdicts.v3.rows.find((r) => r.scenario === 'lma-2')).toMatchObject({ candWins: 16, defWins: 20 });
    expect(loser.verdict).toBe('rejected');

    expect(v.accepted).toEqual([good.hash]);
    expect(v.summary).toContain(good.hash);
    expect(v.canaries).toEqual(CANARIES);

    // validation.json is on disk and carries the provenance of every candidate
    const onDisk = JSON.parse(readFileSync(join(outDir, 'validation.json'), 'utf8')) as ValidationFile;
    expect(onDisk.candidates[0]!.hash).toBe(vectorHash(GOOD));
    expect(onDisk.candidates[0]!.provenance).toMatchObject({ engineCommit: PIN, gitCommit: 'cafe123', gitDiffHash: 'dddd', diffFile: 'diffs/dddd.patch', command: manifest.command });
    expect(onDisk.run.git.commit).toBe('cafe123');

    // resume: the same --out plays only the games that are missing: here none
    const pool2 = stubPool(world({ good: cand(1, GOOD).spec, loser: cand(2, CANARY_LOSER).spec }));
    const again = await runValidation(optionsOf(), depsOf(pool2, { manifest: { ...manifest, id: 'run-val-2' } }));
    expect(pool2.log.played).toHaveLength(0);
    expect(again.candidates.map((c) => [c.verdict, c.verdicts.v1.gain])).toEqual(v.candidates.map((c) => [c.verdict, c.verdicts.v1.gain]));
    const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as RunManifest & { previousRuns?: { id: string }[] };
    expect(run.id).toBe('run-val-2');
    expect(run.previousRuns?.map((r) => r.id)).toEqual(['run-val-1']);
  }, TIMEOUT);

  it('[TUN-007] a game that failed is a non-win that stays in the denominator, and only it is played again on a resume', async () => {
    let failOnce = true;
    const base = world({ good: '', loser: '' });
    const flaky: Script = (g) => (failOnce && g.scenario === 'sk-s7' && g.attacker === cand(1, GOOD).spec && g.defender === 'pass' ? { fail: true } : base(g));
    const pool = stubPool(flaky);
    const v1 = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool));
    const failed = v1.candidates[0]!.games.failed;
    expect(failed).toBe(2); // sk-s7, 1 seed, plain and mirrored
    expect(v1.candidates[0]!.verdicts.v2.games).toBe(50); // still 25 scenarios x 1 seed x 2: the denominator is not reduced

    failOnce = false;
    const pool2 = stubPool(flaky);
    const v2 = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool2));
    expect(pool2.log.played).toHaveLength(2);
    expect(v2.candidates[0]!.games.failed).toBe(0);
  });

  it('[TUN-007] a capped game is a non-win and fails V6; a swallowed error fails V6 and survives a resume', async () => {
    const base = world({ good: '', loser: '' });
    const bad: Script = (g) => {
      if (g.attacker === cand(1, GOOD).spec && g.defender === 'random' && g.scenario === 'sk-s7') return { capped: true };
      if (g.attacker === cand(2, CANARY_LOSER).spec && g.defender === 'pass' && g.scenario === 'lma-4') return { ...base(g), diag: { dispatchErrors: 1 } };
      return base(g);
    };
    const v = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(stubPool(bad)));
    expect(v.candidates[0]!.games.capped).toBe(2);
    expect(v.candidates[0]!.verdicts.v6).toMatchObject({ verdict: 'fail', capped: 2, swallowedErrors: 0 });
    expect(v.candidates[1]!.games.swallowedErrors).toBe(2);
    expect(v.candidates[1]!.verdicts.v6.verdict).toBe('fail');
    expect(readFileSync(join(outDir, 'diagnostics.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);

    // resumed: no game is played, the error counts come from diagnostics.jsonl
    const pool2 = stubPool(bad);
    const again = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool2));
    expect(pool2.log.played).toHaveLength(0);
    expect(again.candidates[1]!.games.swallowedErrors).toBe(2);
    expect(again.candidates[0]!.games.capped).toBe(2);
  });

  it('[TUN-007] the V5 measures are read from the records once and cached for a resume', async () => {
    let calls = 0;
    const measure = (): ReturnType<typeof noMeasure> => {
      calls++;
      return noMeasure();
    };
    const pool = stubPool(world({ good: '', loser: '' }));
    await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool, { measure }));
    const first = calls;
    expect(first).toBeGreaterThan(0);
    // V5 plays 25 scenarios x 1 seed x 2 for each bot; the default's are shared with V1, so every game of V5 is measured once
    expect(first).toBe(50 + 2 * 50);
    await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(stubPool(world({ good: '', loser: '' })), { measure }));
    expect(calls).toBe(first);
  });

  it('[TUN-007] V5 reads the defender side: a candidate that loses casualty VP as defender fails V5', async () => {
    // am and ge are the sides of the stub records; the candidate defender's side loses 14 CVP against the default's 10
    const pool = stubPool(world({ good: '', loser: '' }));
    const measure = (rec: { bots: Record<string, { id: string }>; scenarioId: string }) => {
      const att = attackerSide(rec.scenarioId);
      const def = Object.keys(rec.bots).find((s) => s !== att)!;
      const candidateDefends = rec.bots[def]!.id.startsWith('heuristic2+');
      return { cvpLost: { [att]: 5, [def]: candidateDefends ? 14 : 10 } as Record<string, number>, brokenEnd: { am: 2, ge: 2 } };
    };
    const v = await runValidation(optionsOf({ seeds: { v1: 1, v2: 1, v3: 1, v4: 1, v5: 10, v6: 1 } }), depsOf(pool, { measure: measure as unknown as ValidateDeps['measure'] }));
    expect(v.candidates[0]!.verdicts.v5.ownCvp.cand).toBeCloseTo(14, 9);
    expect(v.candidates[0]!.verdicts.v5.ownCvp.def).toBeCloseTo(10, 9);
    expect(v.candidates[0]!.verdicts.v5.verdict).toBe('fail');
  }, TIMEOUT);

  it('[TUN-007] a failed game of the default withholds acceptance and is visible in the result', async () => {
    let failOnce = true;
    const base = world({ good: cand(1, GOOD).spec, loser: '' });
    const flaky: Script = (g) => (failOnce && g.attacker === 'heuristic2' && g.defender === 'pass' && g.scenario === 'sk-s7' && g.seed === 'val-0' && !g.mirror ? { fail: true } : base(g));
    const v1 = await runValidation(optionsOf({ candidates: [cand(1, GOOD)] }), depsOf(stubPool(flaky)));
    expect(v1.default.games.failed).toBe(1);
    expect(v1.candidates[0]!.verdicts.completeness).toMatchObject({ complete: false, defaultFailed: 1 });
    expect(v1.candidates[0]!.verdict).toBe('insufficient data');
    expect(v1.candidates[0]!.accepted).toBe(false);
    expect(v1.accepted).toEqual([]);

    // the same --out again plays the missing game and the candidate is accepted
    failOnce = false;
    const pool2 = stubPool(flaky);
    const v2 = await runValidation(optionsOf({ candidates: [cand(1, GOOD)] }), depsOf(pool2));
    expect(pool2.log.played).toHaveLength(1);
    expect(v2.default.games.failed).toBe(0);
    expect(v2.candidates[0]!.accepted).toBe(true);
  }, TIMEOUT);

  it('[TUN-007] V5 win-rate arm: a candidate that loses about 0.08 as defender fails V5, one equal to the default passes it', async () => {
    const base = world({ good: '', loser: '' });
    // a variant defender lets the default attacker win more often (0.38 against the default 0.30)
    const weakDefender: Script = (g) => (isVariant(g.defender) && g.attacker === 'heuristic2' ? { winner: g.u < 0.38 ? 'attacker' : 'defender' } : base(g));
    const v = await runValidation(optionsOf({ candidates: [cand(1, GOOD)], seeds: { v1: 1, v2: 1, v3: 1, v4: 1, v5: 10, v6: 1 } }), depsOf(stubPool(weakDefender)));
    const r5 = v.candidates[0]!.verdicts.v5;
    expect(r5.games).toBe(500);
    expect(r5.diff).toBeLessThan(-0.05);
    expect(r5.verdict).toBe('fail');
    expect(r5.reason).toMatch(/win rate/);
  }, TIMEOUT);

  it('[TUN-007] a rerun of the same --out with another --max-steps or --record is refused before any game', async () => {
    await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(stubPool(world({ good: '', loser: '' }))));
    const pool = stubPool(world({ good: '', loser: '' }));
    await expect(runValidation(optionsOf({ seeds: SMALL_SEEDS, maxSteps: 2000 }), depsOf(pool))).rejects.toThrow(/max-steps/);
    await expect(runValidation(optionsOf({ seeds: SMALL_SEEDS, record: 'trajectory' }), depsOf(pool))).rejects.toThrow(/record/);
    expect(pool.log.calls).toHaveLength(0);
    // the same settings resume fine
    await expect(runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(pool))).resolves.toBeDefined();
  });

  it('[TUN-007] the advisory canary comparison is recorded in validation.json and never changes the canaries used', async () => {
    const advisory = { source: '/runs/vspass', derived: ['sk-s7', 'lma-2'], onlyDerived: ['sk-s7'], onlyUsed: ['demo-armor', 'sk-s8'] };
    const v = await runValidation(optionsOf({ seeds: SMALL_SEEDS, canaryAdvisory: advisory }), depsOf(stubPool(world({ good: '', loser: '' }))));
    expect(v.canaryAdvisory).toEqual(advisory);
    expect(v.canaries).toEqual(CANARIES);
  });

  it('[TUN-007] equal candidates are validated once; the default vector is the registry bot', async () => {
    const pool = stubPool(world({ good: '', loser: '' }));
    const v = await runValidation(optionsOf({ seeds: SMALL_SEEDS, candidates: [cand(1, GOOD), cand(2, GOOD)] }), depsOf(pool));
    expect(v.candidates).toHaveLength(1);
    expect(v.default.spec).toBe('heuristic2');
    expect(v.default.hash).toBe(vectorHash({}));
  });

  it('[TUN-007] a seed prefix of another phase is refused before anything is written', async () => {
    const pool = stubPool(world({ good: '', loser: '' }));
    await expect(runValidation(optionsOf({ prefix: 'tune-g' }), depsOf(pool))).rejects.toThrow(/reserved/);
    expect(existsSync(join(outDir, 'run.json'))).toBe(false);
  });

  it('[TUN-007] the report file is written when a path is given', async () => {
    const pool = stubPool(world({ good: '', loser: '' }));
    const reportPath = join(outDir, 'rep', 'M1-r2b-validation.md');
    await runValidation(optionsOf({ seeds: SMALL_SEEDS, reportPath }), depsOf(pool));
    expect(readFileSync(reportPath, 'utf8')).toMatch(/no accepted improvement/);
  });

  it('DEF-006: Default mode unchanged: without --mode the run is the Stage A run (V1-V6 verdicts, no mode field, Stage A report); mode attacker is the same', async () => {
    const second = mkdtempSync(join(tmpdir(), 'val-run-b-'));
    try {
      const implicit = await runValidation(optionsOf({ seeds: SMALL_SEEDS }), depsOf(stubPool(world({ good: cand(1, GOOD).spec, loser: cand(2, CANARY_LOSER).spec }))));
      const explicit = await runValidation(optionsOf({ seeds: SMALL_SEEDS, outDir: second, mode: 'attacker' }), depsOf(stubPool(world({ good: cand(1, GOOD).spec, loser: cand(2, CANARY_LOSER).spec }))));
      const strip = (v: ValidationFile) => JSON.stringify({ ...v, run: undefined });
      expect(strip(explicit)).toBe(strip(implicit));
      expect('mode' in implicit).toBe(false);
      expect(Object.keys(implicit.candidates[0]!.verdicts).sort()).toEqual(['completeness', 'accepted', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'verdict'].sort());
      expect(implicit.config.thresholds.v1.minGain).toBe(0.05);
      expect(implicit.plan.perArm).toEqual({ v1: 50, v2: 50, v3: 6, v4: 8, v5: 50, v6: 50 }); // 1 seed per scenario, plain and mirrored
    } finally {
      rmSync(second, { recursive: true, force: true });
    }
  }, TIMEOUT);
});
