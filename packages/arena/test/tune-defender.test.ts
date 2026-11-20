import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../src/attacker';
import type { GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../src/pool';
import { summarize } from '../src/record';
import { defaultEvalConfig, loadConfig, TRAIN_SCENARIOS, type EvalConfig } from '../src/tune/config';
import { evaluateGeneration } from '../src/tune/evaluate';
import { decode, encode, loadSpace, vectorHash, type SearchSpace } from '../src/tune/space';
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

const SPACE_FILE = new URL('../../../experiments/tune/stageB.space.json', import.meta.url);
const BASE_FILE = new URL('../../../experiments/tune/stageB.base.json', import.meta.url);
const stageB = (): SearchSpace => loadSpace(JSON.parse(readFileSync(SPACE_FILE, 'utf8')));
const GENES = ['pCounterattackRatio', 'wPreserve', 'pDefFireEndBelow'];
const DEFAULTS = DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>;

/** A deterministic spread of unit-cube points: corners, centre and a van der Corput style fill. */
function cubePoints(): number[][] {
  const pts: number[][] = [];
  for (const a of [0, 1]) for (const b of [0, 1]) for (const c of [0, 1]) pts.push([a, b, c]);
  pts.push([0.5, 0.5, 0.5]);
  for (let i = 1; i <= 60; i++) pts.push([(i * 0.618033988749895) % 1, (i * 0.7548776662466927) % 1, (i * 0.5698402909980532) % 1]);
  return pts;
}

describe('defender search space', () => {
  it('DEF-001: the three genes, with their bounds and scales, and nothing else is searched', () => {
    const space = stageB();
    expect(space.genes).toEqual([
      { name: 'pCounterattackRatio', lo: 0.5, hi: 4, scale: 'log' },
      { name: 'wPreserve', lo: 0, hi: 4, scale: 'linear' },
      { name: 'pDefFireEndBelow', lo: 0, hi: 0.5, scale: 'linear' },
    ]);
    expect(space.fixed['pDefKeepAchieved']).toBe(1);
  });

  it('DEF-001: three genes, base held: at most the three searched parameters differ from the base, within bounds, hash stable under key order', () => {
    const space = stageB();
    for (const x of cubePoints()) {
      const v = decode(space, x);
      const differing = Object.keys(DEFAULTS).filter((k) => v[k] !== DEFAULTS[k]);
      expect(differing.every((k) => GENES.includes(k)), differing.join()).toBe(true);
      expect(Object.keys(v).sort()).toEqual(Object.keys(DEFAULTS).sort()); // every parameter is present: the base is fully specified
      expect(v['pCounterattackRatio'] as number).toBeGreaterThanOrEqual(0.5);
      expect(v['pCounterattackRatio'] as number).toBeLessThanOrEqual(4);
      expect(v['wPreserve'] as number).toBeGreaterThanOrEqual(0);
      expect(v['wPreserve'] as number).toBeLessThanOrEqual(4);
      expect(v['pDefFireEndBelow'] as number).toBeGreaterThanOrEqual(0);
      expect(v['pDefFireEndBelow'] as number).toBeLessThanOrEqual(0.5);
      expect(v['pDefKeepAchieved']).toBe(1);
      const reversed = Object.fromEntries(Object.entries(v).reverse());
      expect(vectorHash(reversed)).toBe(vectorHash(v));
    }
  });

  it('DEF-001: a base other than the default is held at every point (fixture base: Stage A style values)', () => {
    const fixtureBase = { wKill: 2.5, pStopThreat: 3, fireEndBelow: 0.2 };
    const raw = JSON.parse(readFileSync(SPACE_FILE, 'utf8')) as { genes: unknown[]; fixed: Record<string, number | boolean> };
    const space = loadSpace({ genes: raw.genes, fixed: { ...raw.fixed, ...fixtureBase } });
    for (const x of cubePoints()) {
      const v = decode(space, x);
      for (const [k, val] of Object.entries(fixtureBase)) expect(v[k]).toBe(val);
      const differing = Object.keys(DEFAULTS).filter((k) => v[k] !== (k in fixtureBase ? fixtureBase[k as keyof typeof fixtureBase] : DEFAULTS[k]));
      expect(differing.every((k) => GENES.includes(k))).toBe(true);
    }
  });

  it('DEF-001: centre is the base: the base values of the three genes decode to the base vector and carry its hash', () => {
    const space = stageB();
    const baseGenes = Object.fromEntries(GENES.map((g) => [g, DEFAULTS[g] as number]));
    const decoded = decode(space, encode(space, baseGenes));
    expect(decoded).toEqual(DEFAULTS);
    const note = JSON.parse(readFileSync(BASE_FILE, 'utf8')) as { base: string; hash: string };
    expect(note.base).toBe('default');
    expect(vectorHash(decoded)).toBe(vectorHash({}));
    expect(vectorHash(decoded)).toBe(note.hash); // the space file's sibling records the base vector hash
    expect(decode(space, encode(space, {}))).toEqual(DEFAULTS); // encode of an empty vector is the base too
  });
});

const CONFIG_B_FILE = new URL('../../../experiments/tune/stageB.config.json', import.meta.url);
const CONFIG_A_FILE = new URL('../../../experiments/tune/stageA.config.json', import.meta.url);

describe('defender config', () => {
  it('DEF-002: the committed Stage B config loads: the 20 Stage A scenarios, two attacker opponents of weight 0.5 with 10 games, seeds tune-d<generation>', () => {
    const raw = readFileSync(CONFIG_B_FILE, 'utf8');
    const cfg = loadConfig(raw);
    expect(cfg.train).toEqual([...TRAIN_SCENARIOS]);
    expect(cfg.train).toEqual(JSON.parse(readFileSync(CONFIG_A_FILE, 'utf8')).train);
    expect(cfg.opponents).toEqual([
      { spec: 'heuristic2', role: 'attacker', weight: 0.5, gamesPerScenario: 10 },
      { spec: 'heuristic2-t0', role: 'attacker', weight: 0.5, gamesPerScenario: 10 },
    ]);
    expect(cfg.opponents.reduce((sum, o) => sum + o.weight, 0)).toBe(1);
    expect(cfg.seedBase).toBe('tune-d');
    expect(cfg.seedPrefix(0)).toBe('tune-d0');
    expect(cfg.seedPrefix(11)).toBe('tune-d11');
  });

  it('DEF-002: the Stage B limits equal Stage A (max steps, task timeout) and use 5 workers', () => {
    const a = loadConfig(readFileSync(CONFIG_A_FILE, 'utf8'));
    const b = loadConfig(readFileSync(CONFIG_B_FILE, 'utf8'));
    expect(b.maxSteps).toBe(a.maxSteps);
    expect(b.taskTimeoutMs).toBe(a.taskTimeoutMs);
    expect(b.workers).toBe(5);
  });
});
