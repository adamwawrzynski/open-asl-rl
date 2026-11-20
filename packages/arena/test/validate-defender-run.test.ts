import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import type { GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../src/pool';
import type { RunManifest } from '../src/provenance';
import { summarize, type GameRecord } from '../src/record';
import { vectorHash } from '../src/tune/space';
import { encodeVariant } from '../src/variant';
import { runValidation, type DefenderValidateOptions, type DefenderValidationFile, type ValidateDeps } from '../src/validate/run';
import { renderValidationReport } from '../src/validate/report';
import { mulberry32, seedFrom } from '../src/validate/stats';
import { fakeRecord } from './fixtures';

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'val-def-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

const TIMEOUT = 120_000;
const PIN = '53dda1fc94a8338a93dab73df0c76035d386a2e8';
const CANARIES = ['demo-gun-line', 'lma-10', 'lma-7'];
const STRONG = encodeVariant('heuristic2', { wKill: 2.3 });
const GOOD = { pCounterattackRatio: 2 }; // +0.05 on W1, otherwise equal to the base
const CANARY_LOSER = { pCounterattackRatio: 3 }; // the same gain but 4 canary games lost
const LEAKY = { pCounterattackRatio: 1.7 }; // the same gain but its attacker seat plays one game differently
const cand = (rank: number, o: Record<string, number>) => ({ rank, hash: vectorHash(o), spec: encodeVariant('heuristic2', o), overrides: o, source: { generation: 1, index: rank, objective: 0.6 } });

const manifest: RunManifest = {
  id: 'run-valb-1',
  command: 'pnpm arena validate --mode defender --candidates best.json --out out',
  argv: ['validate', '--mode', 'defender'],
  cwd: '/work',
  params: {},
  startedAt: '2026-11-21T08:00:00.000Z',
  env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 10, node: 'v24', gpu: null },
  git: { commit: 'cafe123', branch: 'feat/r2b-stageb', dirty: false, diffHash: null },
  engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
  diffFile: null,
};

// --- a scripted world --------------------------------------------------------------------------------------------------

interface Game {
  attacker: string;
  defender: string;
  scenario: string;
  seed: string;
  mirror: boolean;
  u: number;
}
interface Play {
  winner: 'attacker' | 'defender';
  capped?: boolean;
  steps?: number;
}
const isVariant = (spec: string): boolean => spec.startsWith('heuristic2+');
const seedIndex = (g: Game): number => Number(g.seed.split('-')[1]);

/**
 * The default defender holds 60% against the default attacker (always in a canary), 40% against the stronger one and 90%
 * against random; a variant defender holds +0.05 more against the default attacker. A variant in the attacker seat plays
 * exactly like the default (neutral), except where a script says otherwise.
 */
function world(extra: (g: Game, p: Play) => Play = (_g, p) => p) {
  return (g: Game): Play => {
    const canary = CANARIES.includes(g.scenario);
    const bonus = isVariant(g.defender) ? 0.05 : 0;
    let p: number;
    if (g.attacker === 'random') p = 0.9;
    else if (g.attacker === STRONG) p = 0.4;
    else p = canary ? 1.01 : 0.6 + bonus;
    if (g.defender === cand(2, CANARY_LOSER).spec && g.scenario === 'lma-10' && g.attacker === 'heuristic2' && seedIndex(g) < 2) p = 0;
    return extra(g, { winner: g.u < p ? 'defender' : 'attacker', steps: 100 + Math.floor(g.u * 100) });
  };
}

interface PoolLog {
  calls: GameTask[][];
  played: string[];
}

function stubPool(script: (g: Game) => Play, log: PoolLog = { calls: [], played: [] }) {
  const stub = async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    log.calls.push(tasks);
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
        const att = attackerOfScenario(scenarioById(task.scenarioId)!);
        const def = Object.keys(task.bots).find((s) => s !== att)!;
        const g: Game = { attacker: task.bots[att]!, defender: task.bots[def]!, scenario: task.scenarioId, seed: task.seed, mirror: task.mirror, u: mulberry32(seedFrom(task.scenarioId, task.seed, String(task.mirror)))() };
        const play = script(g);
        const winner = play.capped ? null : play.winner === 'attacker' ? att : def;
        const rec: GameRecord = { ...fakeRecord({ scenarioId: task.scenarioId, bots: task.bots, winner, ...(play.capped ? { capped: true } : {}), seed: task.seed, mirror: task.mirror }), key, steps: play.steps ?? 0 };
        writer.append(rec);
        result.written++;
        log.played.push(key);
        opts.onRecord?.(summarize(rec), { task, diagnostics: { dispatchErrors: 0, outcomeThrows: 0 } });
      }
    } finally {
      writer.close();
    }
    return result;
  };
  return Object.assign(stub, { log });
}

function optionsOf(over: Partial<DefenderValidateOptions> = {}): DefenderValidateOptions {
  return {
    outDir,
    prefix: 'valb',
    mode: 'defender',
    strongAttacker: STRONG,
    candidates: [cand(1, GOOD), cand(2, CANARY_LOSER)],
    canaries: CANARIES,
    canarySource: 'test',
    campaign: { file: '/camp/history.jsonl', runJson: '/camp/run.json', engineCommit: PIN, top: 2 },
    workers: 2,
    maxSteps: 3000,
    taskTimeoutMs: 120_000,
    record: 'actions',
    resamples: 200,
    reportPath: join(outDir, 'report.md'),
    ...over,
  };
}

/** The casualty VP: the same for every game, or `cand` for a game whose defender is a variant. */
const measureWith = (cvp: { variantDefender: number; other: number }) => (rec: GameRecord) => {
  const att = attackerOfScenario(scenarioById(rec.scenarioId)!);
  const def = Object.keys(rec.bots).find((s) => s !== att)!;
  const own = rec.bots[def]!.id.startsWith('heuristic2+') ? cvp.variantDefender : cvp.other;
  return { cvpLost: { [att]: 5, [def]: own }, brokenEnd: { am: 2, ge: 2 } };
};
function depsOf(pool: ReturnType<typeof stubPool>, over: Partial<ValidateDeps> = {}): ValidateDeps {
  return { runTasks: pool, measure: measureWith({ variantDefender: 10, other: 10 }), manifest, diff: null, engine: { commit: PIN, dirty: false }, ...over };
}

describe('defender validation run', () => {
  it('DEF-006: plays the base and every candidate on the valb seeds in one queue: W1-W6 game counts, shared games once, Accept and Reject on a canary, then a resume that plays nothing', async () => {
    const pool = stubPool(world());
    const v: DefenderValidationFile = await runValidation(optionsOf(), depsOf(pool));
    expect(pool.log.calls).toHaveLength(1);
    const tasks = pool.log.calls[0] as GauntletTask[];
    expect(new Set(tasks.map((t) => t.seed.split('-')[0]))).toEqual(new Set(['valb']));
    expect(pool.log.played).toHaveLength(2040 + 2 * 2290);

    expect(v.mode).toBe('defender');
    expect(v.config.strongAttacker).toBe(STRONG);
    expect(v.config.seedPrefix).toBe('valb');
    const [good, loser] = v.candidates as [DefenderValidationFile['candidates'][number], DefenderValidationFile['candidates'][number]];
    expect(good.verdicts.w1.games).toBe(1000);
    expect(good.verdicts.w2.games).toBe(500);
    expect(good.verdicts.w3.rows.map((r) => r.games)).toEqual([20, 20, 20]);
    expect(good.verdicts.w4.games).toBe(200);
    expect(good.verdicts.w5.games).toBe(250);
    expect(good.verdicts.w6.games).toBe(500);
    expect(good.verdicts.w1.gain).toBeGreaterThan(0.03);
    expect(good.verdicts.w1.ownCvp).toMatchObject({ cand: 10, def: 10, measuredCand: 1000, measuredDef: 1000 });
    expect(good.verdict).toBe('accepted');

    expect(loser.verdicts.w1.verdict).toBe('pass');
    expect(loser.verdicts.w3.verdict).toBe('fail');
    expect(loser.verdicts.w3.rows.find((r) => r.scenario === 'lma-10')).toMatchObject({ candWins: 16, defWins: 20 });
    expect(loser.verdict).toBe('rejected');
    expect(v.accepted).toEqual([good.hash]);
    expect(v.summary).toContain(good.hash);

    const onDisk = JSON.parse(readFileSync(join(outDir, 'validation.json'), 'utf8')) as DefenderValidationFile;
    expect(onDisk.mode).toBe('defender');
    expect(onDisk.candidates[0]!.verdicts.w5.verdict).toBe('pass');
    const report = readFileSync(join(outDir, 'report.md'), 'utf8');
    expect(report).toBe(renderValidationReport(onDisk));
    expect(report).toMatch(/W1 defender vs default H2 attacker/);
    expect(report).toMatch(/W2 defender vs the stronger attacker/);
    expect(report).toMatch(/W5 attacker-seat neutrality/);
    expect(report).toMatch(/gain >= 0\.03/);
    expect(report).toMatch(/casualty VP/);
    expect(report).toContain(good.hash);
    expect(report).toContain(STRONG.slice(0, 20));
    expect(report).toContain(`Canary scenarios (3; source: test): \`demo-gun-line\`, \`lma-10\`, \`lma-7\``);
    expect(report).toMatch(/Accepted by the checks W1 to W6/);
    expect(report).not.toMatch(/\bV[1-6]\b/);
    expect(report).not.toMatch(/TUN-007/);

    const pool2 = stubPool(world());
    const again = await runValidation(optionsOf(), depsOf(pool2, { manifest: { ...manifest, id: 'run-valb-2' } }));
    expect(pool2.log.played).toHaveLength(0);
    expect(again.candidates.map((c) => [c.verdict, c.verdicts.w1.gain])).toEqual(v.candidates.map((c) => [c.verdict, c.verdicts.w1.gain]));
  }, TIMEOUT);

  it('DEF-005: Insufficient data: one capped game of the base withholds acceptance of every candidate', async () => {
    const capOne = world((g, p) => (g.attacker === 'heuristic2' && g.defender === 'heuristic2' && g.scenario === 'sk-s7' && g.seed === 'valb-0' && !g.mirror ? { ...p, capped: true } : p));
    const v = await runValidation(optionsOf({ candidates: [cand(1, GOOD)] }), depsOf(stubPool(capOne)));
    const c = v.candidates[0]!;
    expect(v.default.games.capped).toBe(1);
    expect(c.verdicts.completeness.complete).toBe(false);
    expect(c.verdict).toBe('insufficient data');
    expect(v.accepted).toEqual([]);
    expect(v.summary).toMatch(/no accepted improvement/);
    const report = readFileSync(join(outDir, 'report.md'), 'utf8');
    expect(report).toMatch(/insufficient data \(rerun the same --out\)/);
    expect(report).toMatch(/no accepted improvement/);
  }, TIMEOUT);

  it('DEF-004: a candidate whose attacker seat plays one game differently fails W5 and the report names the game', async () => {
    const leaky = world((g, p) => (g.attacker === cand(3, LEAKY).spec && g.scenario === 'sk-s8' && g.seed === 'valb-3' ? { ...p, steps: (p.steps ?? 0) + 1 } : p));
    const v = await runValidation(optionsOf({ candidates: [cand(3, LEAKY)] }), depsOf(stubPool(leaky)));
    const c = v.candidates[0]!;
    expect(c.verdicts.w5.verdict).toBe('fail');
    expect(c.verdicts.w5.reason).toMatch(/sk-s8 seed valb-3/);
    expect(c.verdict).toBe('rejected');
    expect(readFileSync(join(outDir, 'report.md'), 'utf8')).toMatch(/sk-s8 seed valb-3/);
  }, TIMEOUT);

  it('DEF-005: the casualty VP is replayed for the W1 games only, and a worse defender casualty VP rejects a vector that gains', async () => {
    let measured = 0;
    const measure = (rec: GameRecord) => {
      measured++;
      return measureWith({ variantDefender: 12, other: 10 })(rec);
    };
    const v = await runValidation(optionsOf({ candidates: [cand(1, GOOD)] }), depsOf(stubPool(world()), { measure }));
    expect(measured).toBe(2 * 1000); // base and candidate, W1 games only
    const c = v.candidates[0]!;
    expect(c.verdicts.w1.ownCvp).toMatchObject({ cand: 12, def: 10 });
    expect(c.verdicts.w1.verdict).toBe('fail');
    expect(c.verdict).toBe('rejected');
  }, TIMEOUT);

  it('DEF-006: defender mode refuses the Stage A seed prefix and a missing stronger attacker before playing', async () => {
    const pool = stubPool(world());
    await expect(runValidation(optionsOf({ prefix: 'val' }), depsOf(pool))).rejects.toThrow(/val/);
    await expect(runValidation(({ ...optionsOf(), strongAttacker: undefined } as unknown as DefenderValidateOptions), depsOf(pool))).rejects.toThrow(/stronger attacker/);
    expect(pool.log.calls).toHaveLength(0);
    expect(existsSync(join(outDir, 'validation.json'))).toBe(false);
  });
});
