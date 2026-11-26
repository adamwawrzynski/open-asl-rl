import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS2, makeHeuristic2Bot, type Heuristic2Params } from '@asl/bots';
import { scenarioById } from '@asl/content';
import { hashValue } from '@asl/engine';
import { attackerOfScenario } from '../src/attacker';
import type { GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { RotatingWriter, type PoolOptions, type PoolResult } from '../src/pool';
import { summarize } from '../src/record';
import { defaultEvalConfig, loadConfig, TRAIN_SCENARIOS, type EvalConfig } from '../src/tune/config';
import type { RunManifest } from '../src/provenance';
import { evaluateGeneration, type CandidateResult } from '../src/tune/evaluate';
import { flatCells, runTune, type Evaluator } from '../src/tune/run';
import { decode, encode, loadSpace, vectorHash, type SearchSpace } from '../src/tune/space';
import { decodeVariant, encodeVariant } from '../src/variant';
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
const LIVE_DEFAULTS = DEFAULT_PARAMS2 as unknown as Record<string, number | boolean>;
const stageBSpaceRaw = JSON.parse(readFileSync(SPACE_FILE, 'utf8')) as { genes: { name: string }[]; fixed: Record<string, number | boolean> };
/** The parameters the committed Stage B artifacts know: the genes and the fixed block of the space file (the 41 fields of the engine before FIX-007). */
const ARTIFACT_KEYS = new Set([...stageBSpaceRaw.genes.map((g) => g.name), ...Object.keys(stageBSpaceRaw.fixed)]);
/**
 * The base vector the artifacts froze: the engine defaults restricted to the keys the artifacts know. It does not follow the
 * parameter set of the pinned engine, only the values of those keys (a changed default of a known key still fails the tests).
 */
const DEFAULTS: Record<string, number | boolean> = Object.fromEntries(Object.entries(LIVE_DEFAULTS).filter(([k]) => ARTIFACT_KEYS.has(k)));
/** The parameters the engine has and the artifacts do not (the six gated play-fix parameters of FIX-007): they come from the base at merge time. */
const UNKNOWN_TO_ARTIFACTS = Object.keys(LIVE_DEFAULTS).filter((k) => !ARTIFACT_KEYS.has(k));

/** A deterministic spread of unit-cube points: corners, centre and a van der Corput style fill. */
function cubePoints(): number[][] {
  const pts: number[][] = [];
  for (const a of [0, 1]) for (const b of [0, 1]) for (const c of [0, 1]) pts.push([a, b, c]);
  pts.push([0.5, 0.5, 0.5]);
  for (let i = 1; i <= 60; i++) pts.push([(i * 0.618033988749895) % 1, (i * 0.7548776662466927) % 1, (i * 0.5698402909980532) % 1]);
  return pts;
}

describe('defender search space', () => {
  it('DEF-001: the parameters the Stage B artifacts do not list are the gated play-fix flags, all at their disabled default 0, in the vector a candidate is merged into', () => {
    expect(UNKNOWN_TO_ARTIFACTS.length).toBeGreaterThan(0); // the guard below is not vacuous
    for (const k of UNKNOWN_TO_ARTIFACTS) {
      expect(k, k).toMatch(/^fix[A-Z]/);
      expect(LIVE_DEFAULTS[k], k).toBe(0);
    }
    for (const x of [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]]) {
      const v = decode(stageB(), x);
      for (const k of UNKNOWN_TO_ARTIFACTS) expect(Object.hasOwn(v, k), k).toBe(false); // not searched, not fixed
      const merged = makeHeuristic2Bot(v as Partial<Heuristic2Params>).describe().params as Record<string, unknown>;
      for (const k of UNKNOWN_TO_ARTIFACTS) expect(merged[k], k).toBe(0); // so they are off in every game of the search
    }
  });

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
      expect(Object.keys(v).sort()).toEqual(Object.keys(DEFAULTS).sort()); // every parameter the artifacts know is present: the base is fully specified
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
    expect(vectorHash(decoded)).toBe(vectorHash({})); // the live bot hash of the base, whatever the parameter set of the pinned engine
    expect(hashValue(decoded)).toBe(note.hash); // the space file's sibling records the hash of the frozen base vector (the 41 fields it knew)
    expect(decode(space, encode(space, {}))).toEqual(DEFAULTS); // encode of an empty vector is the base too
  });
});

const CONFIG_B_FILE = new URL('../../../experiments/tune/stageB.config.json', import.meta.url);
const CONFIG_A_FILE = new URL('../../../experiments/tune/stageA.config.json', import.meta.url);

describe('defender config', () => {
  it('DEF-002: the committed Stage B config loads: the 20 Stage A scenarios, two attacker opponents of weight 0.5 with 16 games (8 plain seeds and their mirrors, set by the calibration), seeds tune-d<generation>', () => {
    const raw = readFileSync(CONFIG_B_FILE, 'utf8');
    const cfg = loadConfig(raw);
    expect(cfg.train).toEqual([...TRAIN_SCENARIOS]);
    expect(cfg.train).toEqual(JSON.parse(readFileSync(CONFIG_A_FILE, 'utf8')).train);
    expect(cfg.opponents).toHaveLength(2);
    expect(cfg.opponents[0]).toEqual({ spec: 'heuristic2', role: 'attacker', weight: 0.5, gamesPerScenario: 16 });
    // The stronger frozen attacker is the `heuristic2-t0` vector as a variant spec (the pinned engine has no such id).
    const strong = cfg.opponents[1]!;
    expect(strong).toMatchObject({ role: 'attacker', weight: 0.5, gamesPerScenario: 16 });
    const decoded = decodeVariant(strong.spec);
    expect(decoded?.base).toBe('heuristic2');
    // `599b09ff4eef` is the hash of the frozen 41-field vector: the t0 overrides over the base the artifacts froze. The live bot
    // hash of the same overrides also covers the six gated flags (FIX-007), so it is not what the config froze.
    const overrides = decoded!.overrides as Record<string, number | boolean>;
    expect(hashValue({ ...DEFAULTS, ...overrides })).toMatch(/^599b09ff4eef/);
    for (const k of UNKNOWN_TO_ARTIFACTS) expect(Object.hasOwn(overrides, k), k).toBe(false); // the stronger attacker runs with the gated flags off
    expect(cfg.opponents.reduce((sum, o) => sum + o.weight, 0)).toBe(1);
    expect(cfg.seedBase).toBe('tune-d');
    expect(cfg.seedPrefix(0)).toBe('tune-d0');
    expect(cfg.seedPrefix(11)).toBe('tune-d11');
  });

  it('DEF-002: the opponent specs of the Stage B config are in canonical encoding (the evaluator groups games by the canonical spec)', () => {
    const cfg = loadConfig(readFileSync(CONFIG_B_FILE, 'utf8'));
    for (const o of cfg.opponents) {
      const decoded = decodeVariant(o.spec);
      const canonical = decoded === null ? o.spec : encodeVariant('heuristic2', decoded.overrides);
      expect(o.spec).toBe(canonical);
    }
  });

  it('DEF-002: the Stage B limits equal Stage A (max steps, task timeout) and use 5 workers', () => {
    const a = loadConfig(readFileSync(CONFIG_A_FILE, 'utf8'));
    const b = loadConfig(readFileSync(CONFIG_B_FILE, 'utf8'));
    expect(b.maxSteps).toBe(a.maxSteps);
    expect(b.taskTimeoutMs).toBe(a.taskTimeoutMs);
    expect(b.workers).toBe(5);
  });
});

describe('flat cells', () => {
  const cleanups: string[] = [];
  afterEach(() => {
    for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const space = loadSpace({
    genes: [
      { name: 'pCounterattackRatio', lo: 0.5, hi: 4, scale: 'log' },
      { name: 'wPreserve', lo: 0, hi: 4, scale: 'linear' },
    ],
    fixed: {},
  });
  const manifest: RunManifest = {
    id: 'flat-test',
    command: 'arena tune --out x',
    argv: ['tune', '--out', 'x'],
    cwd: '/work',
    params: {},
    startedAt: '2026-01-01T00:00:00.000Z',
    env: { hostname: 'h', platform: 'p', arch: 'a', cpus: 1, node: 'v', gpu: null },
    git: { commit: 'abc123', branch: 'feat', dirty: false, diffHash: null },
    engineGit: { commit: '53dda1fc94a8338a93dab73df0c76035d386a2e8', branch: null, dirty: false, diffHash: null },
    diffFile: null,
  };
  const TRAIN = ['sk-s7', 'lma-4', 'demo-crossroads'];

  /** `winsOf(scenario, candidateIndex)` gives the wins of that candidate in that scenario out of 20 games. */
  async function runOne(winsOf: (scenario: string, index: number) => number, popSize = 4) {
    const logs: string[] = [];
    const runDir = mkdtempSync(join(tmpdir(), 'tune-flat-'));
    cleanups.push(runDir);
    const evaluate: Evaluator = async (candidates) =>
      candidates.map((p, i): CandidateResult => ({
        hash: vectorHash(p),
        objective: 0.5,
        perOpponent: { heuristic2: { wins: 10, games: 10 } },
        perScenario: Object.fromEntries(TRAIN.map((sc) => [sc, { wins: winsOf(sc, i), games: 20 }])),
        failed: 0,
        diagnostics: { outcomeThrows: 0, dispatchErrors: 0 },
        flagged: false,
      }));
    await runTune(
      { space, config: loadConfig({ train: TRAIN }), generations: 1, popSize, sigma0: 0.25, seed: 7, outDir: runDir, resume: false },
      { evaluate, manifest, log: (m) => logs.push(m), clock: () => 0 },
    );
    const state = JSON.parse(readFileSync(join(runDir, 'state.json'), 'utf8')) as { stats: Record<string, unknown>[] };
    return { logs, stat: state.stats[0]!, runDir };
  }

  it('DEF-002: flat cells reported: a scenario where every candidate has the same wins is counted, the others are not', async () => {
    // sk-s7 and demo-crossroads: every candidate wins 9 (flat); lma-4: the wins follow the candidate index
    const { stat, logs } = await runOne((sc, i) => (sc === 'lma-4' ? i : 9));
    expect(stat['flat']).toBe(2);
    expect(logs.find((m) => m.startsWith('generation 0:'))).toMatch(/flat 2\b/);
  });

  it('DEF-002: a scenario in which only one candidate differs is not flat, and a generation with no flat scenario reports 0', async () => {
    const one = await runOne((sc, i) => (sc === 'sk-s7' ? (i === 0 ? 3 : 9) : sc === 'lma-4' ? i : 9));
    expect(one.stat['flat']).toBe(1); // only demo-crossroads
    const none = await runOne((_sc, i) => i);
    expect(none.stat['flat']).toBe(0);
    expect(none.logs.find((m) => m.startsWith('generation 0:'))).toMatch(/flat 0\b/);
  });

  it('DEF-002: flatCells counts nothing for fewer than two candidates (there is nothing to compare)', () => {
    const entry = (wins: number) => ({ perScenario: { 'sk-s7': { wins, games: 20 } } });
    expect(flatCells([entry(5)])).toBe(0);
    expect(flatCells([])).toBe(0);
    expect(flatCells([entry(5), entry(5)])).toBe(1);
    expect(flatCells([entry(5), entry(6)])).toBe(0);
  });

  it('DEF-002: flat cells stay in the objective data: perScenario of the history is untouched and the existing generation fields keep their meaning', async () => {
    const { stat, runDir } = await runOne((sc, i) => (sc === 'lma-4' ? i : 9));
    for (const k of ['generation', 'best', 'mean', 'median', 'worst', 'sigma', 'games', 'failed', 'flagged', 'wallSeconds']) expect(stat, k).toHaveProperty(k);
    expect(stat['games']).toBe(4 * 10);
    const history = readFileSync(join(runDir, 'history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { perScenario: Record<string, { wins: number }> });
    expect(Object.keys(history[0]!.perScenario).sort()).toEqual([...TRAIN].sort()); // flat scenarios are not removed
  });
});
