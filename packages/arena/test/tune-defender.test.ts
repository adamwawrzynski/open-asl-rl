import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import type { GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../src/pool';
import { summarize } from '../src/record';
import { defaultEvalConfig, type EvalConfig } from '../src/tune/config';
import { evaluateGeneration } from '../src/tune/evaluate';
import { encodeVariant } from '../src/variant';
import { fakeRecord } from './fixtures';

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'tune-def-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

const FROZEN = 'heuristic2';
/** Stands in for the frozen stronger attacker; a variant spec, because the pinned engine registry has no `heuristic2-t0`. */
const STRONG = encodeVariant('heuristic2', { wKill: 3 });
const SCENARIO = 'sk-s7';

/** A Stage B shaped config: two attacker opponents of weight 0.5, 10 games per scenario each, one training scenario. */
const cfgB = (over: Partial<EvalConfig> = {}): EvalConfig => ({
  ...defaultEvalConfig(),
  train: [SCENARIO],
  workers: 2,
  opponents: [
    { spec: FROZEN, role: 'attacker', weight: 0.5, gamesPerScenario: 10 },
    { spec: STRONG, role: 'attacker', weight: 0.5, gamesPerScenario: 10 },
  ],
  ...over,
});

interface Play {
  /** `defender` = the candidate's side wins. */
  result?: 'win' | 'loss' | 'draw';
  fail?: boolean;
  diag?: { dispatchErrors?: number; outcomeThrows?: number };
}
type Script = (g: { opponent: string; n: number }) => Play;

const opponentOf = (t: GauntletTask): string => Object.entries(t.bots).find(([side]) => side !== t.candidateSide)![1];

/** A stand-in for the pool that records the tasks it was given and writes scripted records. */
function stubPool(script: Script) {
  const seen: GameTask[][] = [];
  const stub = async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    seen.push(tasks);
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    const counters = new Map<string, number>();
    const writer = new RotatingWriter(opts.outDir, 1000);
    try {
      for (const task of tasks as GauntletTask[]) {
        const group = `${task.candidate}|${task.scenarioId}|${opponentOf(task)}`;
        const n = counters.get(group) ?? 0;
        counters.set(group, n + 1);
        const key = taskKey(task, opts.fingerprints);
        const play = script({ opponent: opponentOf(task), n });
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

const sidesOf = (id: string): { attacker: string; defender: string } => {
  const sc = scenarioById(id)!;
  const attacker = attackerOfScenario(sc);
  return { attacker, defender: sc.sides.map((s) => s.side).find((s) => s !== attacker)! };
};

const V = { pCounterattackRatio: 2 };

describe('defender objective', () => {
  it('DEF-002: candidate seated as defender in every task, the opponent as the scenario attacker', async () => {
    const stub = stubPool(() => ({ result: 'win' }));
    await evaluateGeneration([V], 0, cfgB({ train: ['sk-s7', 'lma-4', 'demo-crossroads'] }), outDir, { runTasks: stub });
    const tasks = stub.seen[0] as GauntletTask[];
    expect(tasks).toHaveLength(3 * 20);
    for (const t of tasks) {
      const { attacker, defender } = sidesOf(t.scenarioId);
      expect(t.candidateSide).toBe(defender);
      expect(t.candidateSide).not.toBe(attacker);
      expect(t.bots[attacker]).toBe(opponentOf(t));
      expect(t.bots[defender]).toBe(t.candidate);
    }
    expect(new Set(tasks.map(opponentOf))).toEqual(new Set([FROZEN, STRONG]));
  });

  it('DEF-002: the defender winning counts as a win for the candidate, the attacker winning as a loss', async () => {
    const wins = stubPool(() => ({ result: 'win' }));
    const [w] = await evaluateGeneration([V], 0, cfgB(), outDir, { runTasks: wins });
    expect(w!.perScenario[SCENARIO]).toEqual({ wins: 20, games: 20 });
    const other = mkdtempSync(join(tmpdir(), 'tune-def-b-'));
    try {
      const losses = stubPool(() => ({ result: 'loss' }));
      const [l] = await evaluateGeneration([V], 0, cfgB(), other, { runTasks: losses });
      expect(l!.perScenario[SCENARIO]).toEqual({ wins: 0, games: 20 });
      expect(l!.objective).toBe(0);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('DEF-002: 6 of 10 against the first opponent and 8 of 10 against the second contribute 0.5 x 0.6 + 0.5 x 0.8 = 0.7', async () => {
    const byOpponent: Record<string, number> = { [FROZEN]: 6, [STRONG]: 8 };
    const stub = stubPool(({ opponent, n }) => ({ result: n < byOpponent[opponent]! ? 'win' : 'loss' }));
    const [r] = await evaluateGeneration([V], 0, cfgB(), outDir, { runTasks: stub });
    expect(r!.objective).toBeCloseTo(0.7, 12);
    expect(r!.perOpponent).toEqual({ [FROZEN]: { wins: 6, games: 10 }, [STRONG]: { wins: 8, games: 10 } });
    expect(r!.perScenario[SCENARIO]).toEqual({ wins: 14, games: 20 });
  });

  it('DEF-002: a failed game stays in the denominator without a win', async () => {
    // 10 games vs the first opponent: 9 played and won, 1 crashed -> 9 of 10, not 9 of 9
    const stub = stubPool(({ opponent, n }) => (opponent === FROZEN && n === 3 ? { fail: true } : { result: 'win' }));
    const [r] = await evaluateGeneration([V], 0, cfgB(), outDir, { runTasks: stub });
    expect(r!.failed).toBe(1);
    expect(r!.perOpponent[FROZEN]).toEqual({ wins: 9, games: 10 });
    expect(r!.objective).toBeCloseTo(0.5 * 0.9 + 0.5 * 1, 12);
    expect(r!.flagged).toBe(false);
  });

  it('DEF-002: a defender candidate with a swallowed planner error is flagged with objective -1', async () => {
    const stub = stubPool(({ opponent, n }) => ({ result: 'win', ...(opponent === STRONG && n === 2 ? { diag: { dispatchErrors: 1 } } : {}) }));
    const logs: string[] = [];
    const [r] = await evaluateGeneration([V], 0, cfgB(), outDir, { runTasks: stub, log: (m) => logs.push(m) });
    expect(r).toMatchObject({ flagged: true, objective: -1, diagnostics: { dispatchErrors: 1, outcomeThrows: 0 } });
    expect(r!.perScenario[SCENARIO]).toEqual({ wins: 20, games: 20 }); // the counts stay real
    expect(logs.some((m) => /flagged/.test(m))).toBe(true);
  });
});
