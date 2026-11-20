import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import type { GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../src/pool';
import { summarize } from '../src/record';
import { defaultEvalConfig, type EvalConfig } from '../src/tune/config';
import { evaluateGeneration } from '../src/tune/evaluate';
import { vectorHash } from '../src/tune/space';
import { fakeRecord } from './fixtures';

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'tune-eval-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

const TIMEOUT = 120_000;
const cfgOf = (over: Partial<EvalConfig> = {}): EvalConfig => ({ ...defaultEvalConfig(), train: ['sk-s7', 'lma-4'], workers: 2, ...over });

/** What a scripted game does: its result for the candidate, or that it failed, plus the errors the bot swallowed. */
interface Play {
  result?: 'win' | 'loss' | 'draw';
  fail?: boolean;
  diag?: { dispatchErrors?: number; outcomeThrows?: number };
}
/** `n` counts the games of one (candidate, scenario, opponent) in task order, from 0. */
type Script = (g: { candidate: string; scenario: string; opponent: string; n: number; task: GauntletTask }) => Play;

const opponentOf = (t: GauntletTask): string => Object.entries(t.bots).find(([side]) => side !== t.candidateSide)![1];

/** A stand-in for the pool: like the real one it skips `done` keys, writes records to the output directory and calls the hook. */
function stubPool(script: Script, seen: { tasks: GameTask[][]; opts: PoolOptions[] } = { tasks: [], opts: [] }) {
  const stub = async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    seen.tasks.push(tasks);
    seen.opts.push(opts);
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    const counters = new Map<string, number>();
    const writer = new RotatingWriter(opts.outDir, 1000);
    try {
      for (const task of tasks as GauntletTask[]) {
        const group = `${task.candidate}|${task.scenarioId}|${opponentOf(task)}`;
        const n = counters.get(group) ?? 0;
        counters.set(group, n + 1);
        const key = taskKey(task, opts.fingerprints);
        if (opts.done?.has(key)) {
          result.skipped++;
          continue;
        }
        const play = script({ candidate: task.candidate, scenario: task.scenarioId, opponent: opponentOf(task), n, task });
        if (play.fail) {
          result.failed.push({ key, error: 'boom', reason: 'error' });
          continue;
        }
        const other = Object.keys(task.bots).find((s) => s !== task.candidateSide)!;
        const winner = play.result === 'win' ? task.candidateSide : play.result === 'loss' ? other : null;
        const rec = { ...fakeRecord({ scenarioId: task.scenarioId, bots: task.bots, winner }), key };
        writer.append(rec);
        result.written++;
        opts.onRecord?.(summarize(rec), { task, diagnostics: { dispatchErrors: play.diag?.dispatchErrors ?? 0, outcomeThrows: play.diag?.outcomeThrows ?? 0 } });
      }
    } finally {
      writer.close();
    }
    return result;
  };
  return Object.assign(stub, { seen });
}

/** `wins` of the games against each opponent spec, in task order; the rest are losses. */
const winsOf =
  (byOpponent: Record<string, number>): Script =>
  ({ opponent, n }) => ({ result: n < byOpponent[opponent]! ? 'win' : 'loss' });

const A = { wKill: 2 };
const B = { wKill: 3 };

describe('objective', () => {
  it('[TUN-002] 3 wins of 6 against the defender and 4 of 4 against pass in every scenario give 0.6 x 0.5 + 0.4 x 1.0', async () => {
    const stub = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: stub });
    expect(r!.objective).toBeCloseTo(0.6 * 0.5 + 0.4 * 1.0, 12);
    expect(r!.hash).toBe(vectorHash(A));
    expect(r!.flagged).toBe(false);
    expect(r!.failed).toBe(0);
    expect(r!.perOpponent).toEqual({ heuristic2: { wins: 6, games: 12 }, pass: { wins: 8, games: 8 } });
    expect(r!.perScenario).toEqual({ 'sk-s7': { wins: 7, games: 10 }, 'lma-4': { wins: 7, games: 10 } });
  });

  it('[TUN-002] the objective is the mean of the scenario values: one scenario at 0.7, one at 0 give 0.35', async () => {
    const stub = stubPool(({ scenario, opponent, n }) => ({ result: scenario === 'sk-s7' && n < (opponent === 'pass' ? 4 : 3) ? 'win' : 'loss' }));
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: stub });
    expect(r!.objective).toBeCloseTo((0.7 + 0) / 2, 12);
    expect(r!.perScenario['lma-4']).toEqual({ wins: 0, games: 10 });
  });

  it('[TUN-002] a draw or a capped game is a non-win and stays in the game count', async () => {
    const stub = stubPool(({ opponent, n }) => ({ result: opponent === 'pass' ? 'win' : n < 2 ? 'win' : n < 4 ? 'draw' : 'loss' }));
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: stub });
    expect(r!.objective).toBeCloseTo(0.6 * (2 / 6) + 0.4, 12);
  });

  it('[TUN-002] a failed game lowers the win rate and never the game count: 3 of 4 against pass, not 3 of 3', async () => {
    const stub = stubPool((g) => (g.scenario === 'sk-s7' && g.opponent === 'pass' && g.n === 3 ? { fail: true } : { result: 'win' }));
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: stub });
    expect(r!.failed).toBe(1);
    expect(r!.perOpponent.pass).toEqual({ wins: 7, games: 8 });
    expect(r!.perScenario['sk-s7']).toEqual({ wins: 9, games: 10 });
    expect(r!.objective).toBeCloseTo((0.6 * 1 + 0.4 * 0.75 + 1) / 2, 12);
    expect(r!.flagged).toBe(false); // a failed game alone is not a swallowed error
  });

  it('[TUN-002] a game that was never played counts as a failure of its candidate only', async () => {
    const stub = stubPool((g) => (g.candidate !== (decodeVariantSpecOf(A)) && g.n === 0 ? { fail: true } : { result: 'win' }));
    const [a, b] = await evaluateGeneration([A, B], 0, cfgOf(), outDir, { runTasks: stub });
    expect(a!.failed).toBe(0);
    expect(b!.failed).toBe(4); // two scenarios x two opponents
  });
});

/** The spec of the candidate whose overrides are `o`, as the evaluator canonicalises it (here: the variant of the non-default keys). */
function decodeVariantSpecOf(o: Record<string, number>): string {
  return `heuristic2+${Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')}`;
}

describe('flagged candidates', () => {
  it('[TUN-002] a candidate with a swallowed planner error gets objective -1 and is flagged; the others are untouched', async () => {
    const logs: string[] = [];
    const stub = stubPool((g) => ({ result: 'win', ...(g.candidate === decodeVariantSpecOf(A) && g.scenario === 'lma-4' && g.n === 1 ? { diag: { dispatchErrors: 2 } } : {}) }));
    const [a, b] = await evaluateGeneration([A, B], 0, cfgOf(), outDir, { runTasks: stub, log: (m) => logs.push(m) });
    expect(a).toMatchObject({ flagged: true, objective: -1, diagnostics: { dispatchErrors: 4, outcomeThrows: 0 } }); // two games with 2 errors each
    expect(a!.perOpponent.pass).toEqual({ wins: 8, games: 8 }); // the counts stay real
    expect(b).toMatchObject({ flagged: false, objective: 1, diagnostics: { dispatchErrors: 0, outcomeThrows: 0 } });
    expect(logs.some((m) => m.includes(a!.hash.slice(0, 8)) && /flagged/.test(m))).toBe(true);
  });

  it('[TUN-002] a fire-outcome error flags a candidate as well', async () => {
    const stub = stubPool((g) => ({ result: 'win', ...(g.n === 0 ? { diag: { outcomeThrows: 1 } } : {}) }));
    const [a] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: stub });
    expect(a).toMatchObject({ flagged: true, objective: -1 });
    expect(a!.diagnostics.outcomeThrows).toBe(4);
  });
});

describe('one queue per generation', () => {
  it('[TUN-002] duplicates by hash are evaluated once and every duplicate gets the result, in input order', async () => {
    const stub = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    // a third vector equal to A: another key order and an override that is the default
    const results = await evaluateGeneration([A, B, { wKill: 2, wPin: DEFAULT_PARAMS2.wPin }, A], 0, cfgOf(), outDir, { runTasks: stub });
    expect(results.map((r) => r.hash)).toEqual([vectorHash(A), vectorHash(B), vectorHash(A), vectorHash(A)]);
    expect(results[2]).toEqual(results[0]);
    expect(stub.seen.tasks).toHaveLength(1); // one runTasks call
    const tasks = stub.seen.tasks[0] as GauntletTask[];
    expect(new Set(tasks.map((t) => t.candidate)).size).toBe(2);
    expect(tasks).toHaveLength(2 * 2 * (6 + 4)); // 2 candidates x 2 scenarios x 10 games
  });

  it('[TUN-002] every candidate of a generation plays the same seeds, tune-g<generation>, plain and mirrored', async () => {
    const stub = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    await evaluateGeneration([A, B], 7, cfgOf(), outDir, { runTasks: stub });
    const tasks = stub.seen.tasks[0] as GauntletTask[];
    for (const t of tasks) expect(t.seed).toMatch(/^tune-g7-\d+$/);
    const seeds = (candidate: string) => [...new Set(tasks.filter((t) => t.candidate === candidate).map((t) => `${t.scenarioId}|${opponentOf(t)}|${t.seed}|${t.mirror}`))].sort();
    const [ca, cb] = [...new Set(tasks.map((t) => t.candidate))];
    expect(seeds(ca!)).toEqual(seeds(cb!));
    expect(seeds(ca!)).toHaveLength(2 * (6 + 4)); // 3 seeds x 2 mirrors vs the defender, 2 x 2 vs pass, per scenario
    expect(new Set(tasks.map((t) => t.mirror))).toEqual(new Set([true, false]));
    const other = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    await evaluateGeneration([A], 8, cfgOf(), mkdtempSync(join(tmpdir(), 'tune-eval-b-')), { runTasks: other });
    for (const t of other.seen.tasks[0] as GauntletTask[]) expect(t.seed).toMatch(/^tune-g8-/);
  });

  it('[TUN-002] the candidate plays the attacker against the defender specs, with the config limits handed to the pool', async () => {
    const stub = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    await evaluateGeneration([A], 0, cfgOf({ workers: 3, maxSteps: 1234, taskTimeoutMs: 4321 }), outDir, { runTasks: stub });
    const tasks = stub.seen.tasks[0] as GauntletTask[];
    expect(new Set(tasks.map(opponentOf))).toEqual(new Set(['heuristic2', 'pass']));
    for (const t of tasks) expect(t.bots[t.candidateSide]).toBe(t.candidate);
    expect(stub.seen.opts[0]).toMatchObject({ workers: 3, maxSteps: 1234, taskTimeoutMs: 4321, outDir });
  });

  it('[TUN-002] the long scenario is queued before the short ones across both opponents', async () => {
    const stub = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    await evaluateGeneration([A], 0, cfgOf({ train: ['sk-s7', 'lma-8', 'lma-4'] }), outDir, { runTasks: stub });
    const ids = (stub.seen.tasks[0] as GauntletTask[]).map((t) => t.scenarioId);
    const lastLong = ids.lastIndexOf('lma-8');
    expect(ids.slice(0, lastLong + 1).every((id) => id === 'lma-8')).toBe(true);
  });

  it('[TUN-002] an invalid candidate is refused before any game is queued', async () => {
    const stub = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    await expect(evaluateGeneration([A, { wKil: 1 }], 0, cfgOf(), outDir, { runTasks: stub })).rejects.toThrow(/wKil/);
    expect(stub.seen.tasks).toHaveLength(0);
  });

  it('[TUN-002] no candidates, no queue', async () => {
    const stub = stubPool(winsOf({}));
    expect(await evaluateGeneration([], 0, cfgOf(), outDir, { runTasks: stub })).toEqual([]);
    expect(stub.seen.tasks).toHaveLength(0);
  });
});

describe('resume', () => {
  it('[TUN-002] games the pool skips because their records exist count from the stored records', async () => {
    const first = stubPool(winsOf({ heuristic2: 3, pass: 4 }));
    const [before] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: first });
    // a second pass over the same directory: the pool skips everything and the hook is never called
    const second = stubPool(() => {
      throw new Error('nothing should be played again');
    });
    const [after] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: second });
    expect(second.seen.opts[0]!.done?.size).toBe(20);
    expect(after).toEqual(before);
    expect(after!.objective).toBeCloseTo(0.7, 12);
  });

  it('[TUN-002] a half-finished generation: stored games and newly played games are tallied together', async () => {
    let calls = 0;
    const partial = stubPool(({ scenario, opponent }) => {
      if (scenario === 'lma-4' && opponent === 'pass') throw new Error('killed'); // the run dies before the last games
      calls++;
      return { result: 'win' };
    });
    await expect(evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: partial })).rejects.toThrow('killed');
    expect(calls).toBeGreaterThan(0);
    const rest = stubPool(() => ({ result: 'loss' }));
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: rest });
    // stored: all of sk-s7 and lma-4 against the defender (won); played now: lma-4 against pass (lost)
    expect(r!.perScenario).toEqual({ 'sk-s7': { wins: 10, games: 10 }, 'lma-4': { wins: 6, games: 10 } });
    expect(r!.objective).toBeCloseTo((1 + 0.6) / 2, 12);
  });

  it('[TUN-002] a swallowed error seen before an interruption still flags the candidate when its games are resumed', async () => {
    const first = stubPool((g) => ({ result: 'win', ...(g.n === 0 && g.scenario === 'sk-s7' ? { diag: { dispatchErrors: 1 } } : {}) }));
    await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: first });
    const second = stubPool(() => {
      throw new Error('nothing should be played again');
    });
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: second });
    expect(r).toMatchObject({ flagged: true, objective: -1, diagnostics: { dispatchErrors: 2 } }); // two opponents, one game each
  });

  it('[TUN-002] a torn last line of the diagnostics file is ignored', async () => {
    const first = stubPool(() => ({ result: 'win' }));
    await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: first });
    appendFileSync(join(outDir, 'diagnostics.jsonl'), '{"key":"abc","dispatchErr');
    const [r] = await evaluateGeneration([A], 0, cfgOf(), outDir, { runTasks: stubPool(() => ({ result: 'win' })) });
    expect(r).toMatchObject({ flagged: false, objective: 1 });
  });
});

describe('real pool', () => {
  it('[TUN-002] plays a candidate against pass through the real worker pool and tallies from the records', async () => {
    const cfg = cfgOf({ train: ['sk-s7'], workers: 1, opponents: [{ spec: 'pass', role: 'defender', weight: 1, gamesPerScenario: 2 }] });
    const [r] = await evaluateGeneration([{}], 0, cfg, outDir);
    expect(r!.hash).toBe(vectorHash({}));
    expect(r!.perOpponent.pass!.games).toBe(2);
    expect(r!.failed).toBe(0);
    expect(r!.flagged).toBe(false);
    expect(r!.objective).toBeGreaterThanOrEqual(0);
    expect(r!.objective).toBeLessThanOrEqual(1);
    // a second call over the same directory replays nothing and agrees
    const idle = async (): Promise<PoolResult> => ({ written: 0, skipped: 2, failed: [] });
    const [again] = await evaluateGeneration([{}], 0, cfg, outDir, { runTasks: idle });
    expect(again).toEqual(r);
  }, TIMEOUT);
});
