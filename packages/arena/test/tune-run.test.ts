import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mergeParams2 } from '@asl/bots';
import { main } from '../src/cli';
import { MlflowClient } from '../src/mlflow';
import { toRunRef, type RunManifest } from '../src/provenance';
import { CmaEs } from '../src/tune/cmaes';
import { loadConfig } from '../src/tune/config';
import type { CandidateResult } from '../src/tune/evaluate';
import { assertLocalMlflowUri } from '../src/tune/log';
import {
  ALL_IN_PROBE,
  runTune,
  stopReason,
  writeAtomic,
  type Evaluator,
  type HistoryEntry,
  type TuneDeps,
  type TuneOptions,
} from '../src/tune/run';
import { decode, encode, loadSpace, vectorHash } from '../src/tune/space';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tune-run-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const space = loadSpace({
  genes: [
    { name: 'wPathExposure', lo: 0, hi: 4, scale: 'linear' },
    { name: 'pStopThreat', lo: 0.5, hi: 16, scale: 'log' },
    { name: 'pAllInTurns', lo: 0, hi: 4, scale: 'linear' },
  ],
  fixed: {},
});
const config = loadConfig({ train: ['sk-s7', 'lma-4'] });
const POP = 6;
const PIN = '53dda1fc94a8338a93dab73df0c76035d386a2e8';

const manifest = (over: Partial<RunManifest> = {}): RunManifest => ({
  id: 'tune-test',
  command: 'pnpm arena tune --out x',
  argv: ['tune', '--out', 'x'],
  cwd: '/work',
  params: {},
  startedAt: '2026-01-01T00:00:00.000Z',
  env: { hostname: 'h', platform: 'p', arch: 'a', cpus: 1, node: 'v', gpu: null },
  git: { commit: 'abc123', branch: 'feat', dirty: true, diffHash: 'dirtyhash' },
  engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
  diffFile: null,
  ...over,
});

const optsOf = (over: Partial<TuneOptions> = {}): TuneOptions => ({
  space,
  config,
  generations: 5,
  popSize: POP,
  sigma0: 0.25,
  seed: 7,
  outDir: dir,
  resume: false,
  ...over,
});

interface Call {
  candidates: Record<string, number | boolean>[];
  generation: number;
  outDir: string;
  run: ReturnType<typeof toRunRef>;
}

/** A game-free evaluator: a smooth objective of the decoded vector, with the evaluator's dedupe and shape. */
function toyEvaluator(
  o: {
    throwAt?: number;
    objective?: (p: Record<string, number | boolean>, index: number, gen: number) => number;
    flag?: (p: Record<string, number | boolean>, index: number) => boolean;
    failed?: (gen: number) => number;
  } = {},
): { evaluate: Evaluator; calls: Call[] } {
  const calls: Call[] = [];
  const evaluate: Evaluator = async (candidates, generation, ctx) => {
    calls.push({ candidates, generation, outDir: ctx.outDir, run: ctx.run });
    if (o.throwAt === generation) throw new Error(`toy evaluator failed in generation ${generation}`);
    return candidates.map((p, i): CandidateResult => {
      const x = Number(p['wPathExposure']);
      const y = Math.log(Number(p['pStopThreat']));
      const z = Number(p['pAllInTurns']);
      const base = 0.9 * Math.exp(-((x - 1.5) ** 2 / 4 + (y - 1) ** 2 + (z - 2.5) ** 2 / 4));
      const flagged = o.flag?.(p, i) ?? false;
      const objective = flagged ? -1 : (o.objective?.(p, i, generation) ?? base);
      const failed = o.failed?.(generation) ?? 0;
      return {
        hash: vectorHash(p),
        objective,
        perOpponent: { heuristic2: { wins: Math.round(objective * 12), games: 12 }, pass: { wins: 8, games: 8 } },
        perScenario: { 'sk-s7': { wins: 5, games: 10 }, 'lma-4': { wins: 5, games: 10 } },
        failed,
        diagnostics: { outcomeThrows: flagged ? 1 : 0, dispatchErrors: 0 },
        flagged,
      };
    });
  };
  return { evaluate, calls };
}

let tick = 0;
const clock = (): number => (tick += 1000);

const depsOf = (evaluate: Evaluator, over: Partial<TuneDeps> = {}): TuneDeps => ({ evaluate, manifest: manifest(), clock, ...over });

const read = (name: string, base = dir): string => readFileSync(join(base, name), 'utf8');
const lines = (name: string, base = dir): string[] => read(name, base).split('\n').filter((l) => l !== '');
const json = <T = any>(name: string, base = dir): T => JSON.parse(read(name, base)) as T;

function newDir(): string {
  return mkdtempSync(join(tmpdir(), 'tune-run-b-'));
}

describe('a full run', () => {
  it('[TUN-004] writes state.json, history.jsonl, best.json and run.json for 5 generations', async () => {
    const { evaluate, calls } = toyEvaluator();
    const result = await runTune(optsOf(), depsOf(evaluate, { manifest: manifest({ diffFile: 'diffs/dirtyhash.patch' }), diff: 'the diff\n' }));
    expect(result.generationsDone).toBe(5);
    expect(result.stopReason).toMatch(/^budget/);
    expect(calls.map((c) => c.generation)).toEqual([0, 1, 2, 3, 4]);
    expect(calls.map((c) => c.outDir)).toEqual([0, 1, 2, 3, 4].map((g) => join(dir, `gen-00${g}`)));

    expect(lines('history.jsonl')).toHaveLength(5 * POP);
    const first = JSON.parse(lines('history.jsonl')[0]!) as HistoryEntry;
    expect(Object.keys(first)).toEqual(expect.arrayContaining(['generation', 'index', 'x', 'params', 'hash', 'objective', 'perOpponent', 'perScenario', 'failed', 'diagnostics', 'flagged']));

    const state = json('state.json');
    expect(state).toMatchObject({ nextGeneration: 5, historyLines: 5 * POP });
    expect(state.stopReason).toMatch(/^budget/);
    expect(state.cma.gen).toBe(5);
    expect(state.cma.pending).toBeNull();

    const best = json('best.json');
    expect(best).toMatchObject({ generation: expect.any(Number), objective: expect.any(Number), paramsHash: expect.any(String) });
    expect(Object.keys(best.params)).toHaveLength(Object.keys(mergeParams2({})).length);

    const run = json('run.json');
    expect(run).toMatchObject({ command: 'pnpm arena tune --out x', engineCommit: PIN, stopReason: state.stopReason, git: { commit: 'abc123', dirty: true, diffHash: 'dirtyhash' }, engineGit: { commit: PIN } });
    expect(run.endedAt).toEqual(expect.any(String));
    expect(run.params.space).toEqual(space);
    expect(run.params.config.opponents).toEqual(config.opponents);
    expect(run.params.config.seedBase).toBe('tune-g');
    expect(run.params).toMatchObject({ popSize: POP, sigma0: 0.25, seed: 7, generations: 5 });
    expect(read('diffs/dirtyhash.patch')).toBe('the diff\n');
  });

  it('[TUN-004] hands the evaluator the real run reference (commit and dirty-diff hash of the tuner)', async () => {
    const m = manifest();
    const { evaluate, calls } = toyEvaluator();
    await runTune(optsOf({ generations: 1 }), depsOf(evaluate, { manifest: m }));
    expect(calls[0]!.run).toEqual(toRunRef(m));
    expect(calls[0]!.run.git).toEqual({ commit: 'abc123', branch: 'feat', dirty: true, diffHash: 'dirtyhash' });
    expect(calls[0]!.run.engineCommit).toBe(PIN);
  });

  it('[TUN-004] records the generation and the index of every candidate, and the same candidate count as the population', async () => {
    const { evaluate, calls } = toyEvaluator();
    await runTune(optsOf({ generations: 2 }), depsOf(evaluate));
    const hist = lines('history.jsonl').map((l) => JSON.parse(l) as HistoryEntry);
    expect(hist.map((h) => [h.generation, h.index])).toEqual([...Array(POP).keys()].map((i) => [0, i]).concat([...Array(POP).keys()].map((i) => [1, i])));
    // the vector evaluated is the decoding of the point that is stored
    for (const h of hist) expect(h.params).toEqual(decode(space, h.x));
    expect(calls[1]!.candidates).toEqual(hist.filter((h) => h.generation === 1).map((h) => h.params));
  });
});

describe('generation 0', () => {
  it('[TUN-004] contains the default vector and the ALL_IN probe clamped to the bounds, marked as probes', async () => {
    const { evaluate, calls } = toyEvaluator();
    await runTune(optsOf({ generations: 1 }), depsOf(evaluate));
    const pop = calls[0]!.candidates;
    expect(pop).toHaveLength(POP);
    expect(vectorHash(pop[0]!)).toBe(vectorHash({}));
    // ALL_IN: wPathExposure 0, pStopThreat 1e9 (-> upper bound 16), pAllInTurns 99 (-> upper bound 4); the other fields are not genes here
    expect(pop[1]).toEqual({ wPathExposure: 0, pStopThreat: 16, pAllInTurns: 4 });
    expect(ALL_IN_PROBE).toEqual({ wPathExposure: 0, pStopThreat: 1e9, pAllInTurns: 99, pManeuverSurplus: 99, wVetoRisk: 0, wLossRatio: 0 });
    const hist = lines('history.jsonl').map((l) => JSON.parse(l) as HistoryEntry);
    expect(hist.map((h) => h.probe)).toEqual(['default', 'all-in', ...Array(POP - 2).fill(undefined)]);
    expect(hist[0]!.x).toEqual(encode(space, {}));
    expect(hist[1]!.x).toEqual(encode(space, ALL_IN_PROBE));
  });

  it('[TUN-004] the probes and a flagged candidate join the CMA update like any candidate', async () => {
    const flag = (_p: unknown, i: number): boolean => i === 3;
    const { evaluate } = toyEvaluator({ flag });
    await runTune(optsOf({ generations: 1 }), depsOf(evaluate));
    const hist = lines('history.jsonl').map((l) => JSON.parse(l) as HistoryEntry);
    expect(hist[3]).toMatchObject({ flagged: true, objective: -1 });

    // Reference: the same CMA, its first two points replaced by the probes, told the evaluated objectives (-1 included).
    const es = new CmaEs({ dim: 3, sigma0: 0.25, popSize: POP, seed: 7, x0: encode(space, {}) });
    es.ask();
    const st = es.toJSON();
    st.pending![0] = encode(space, {});
    st.pending![1] = encode(space, ALL_IN_PROBE);
    const ref = CmaEs.fromJSON(st);
    ref.tell(hist.map((h) => h.objective));
    expect(json('state.json').cma).toEqual(JSON.parse(JSON.stringify(ref.toJSON())));

    // ... and it differs from an update that ignores the probes
    const plain = new CmaEs({ dim: 3, sigma0: 0.25, popSize: POP, seed: 7, x0: encode(space, {}) });
    plain.ask();
    plain.tell(hist.map((h) => h.objective));
    expect(json('state.json').cma.mean).not.toEqual(plain.toJSON().mean);
  });
});

describe('resume', () => {
  it('[TUN-004] resume equals uninterrupted: after an interruption in generation 3 the resumed history is byte-identical', async () => {
    const dirB = newDir();
    try {
      const whole = toyEvaluator();
      await runTune(optsOf(), depsOf(whole.evaluate));

      const broken = toyEvaluator({ throwAt: 3 });
      await expect(runTune(optsOf({ outDir: dirB }), depsOf(broken.evaluate))).rejects.toThrow(/generation 3/);
      expect(lines('history.jsonl', dirB)).toHaveLength(3 * POP);
      expect(json('state.json', dirB)).toMatchObject({ nextGeneration: 3, historyLines: 3 * POP, stopReason: null });

      const rest = toyEvaluator();
      const result = await runTune(optsOf({ outDir: dirB, resume: true }), depsOf(rest.evaluate));
      expect(rest.calls.map((c) => c.generation)).toEqual([3, 4]);
      // the populations asked after the resume are those of the uninterrupted run
      expect(rest.calls.map((c) => c.candidates)).toEqual(whole.calls.slice(3).map((c) => c.candidates));
      expect(result.generationsDone).toBe(5);
      expect(read('history.jsonl', dirB)).toBe(read('history.jsonl'));
      expect(read('best.json', dirB)).toBe(read('best.json'));
      expect(json('state.json', dirB).cma).toEqual(json('state.json').cma);
      expect(json('state.json', dirB).stopReason).toBe(json('state.json').stopReason);
      expect(json('run.json', dirB).stopReason).toBe(json('run.json').stopReason);
    } finally {
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('[TUN-004] an interrupted generation 0 restarts cleanly: nothing was committed, resume asks the same first population', async () => {
    const dirB = newDir();
    try {
      const whole = toyEvaluator();
      await runTune(optsOf({ generations: 2 }), depsOf(whole.evaluate));
      await expect(runTune(optsOf({ outDir: dirB, generations: 2 }), depsOf(toyEvaluator({ throwAt: 0 }).evaluate))).rejects.toThrow();
      expect(lines('history.jsonl', dirB)).toHaveLength(0);
      await runTune(optsOf({ outDir: dirB, generations: 2, resume: true }), depsOf(toyEvaluator().evaluate));
      expect(read('history.jsonl', dirB)).toBe(read('history.jsonl'));
    } finally {
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('[TUN-004] a crash between the history append and the state write neither duplicates nor loses a generation', async () => {
    const dirB = newDir();
    try {
      const whole = toyEvaluator();
      await runTune(optsOf(), depsOf(whole.evaluate));

      // the third state write (generation index 3: the initial state is write 1, generation 0 is 2) fails after the history was appended
      let stateWrites = 0;
      const fileOps = {
        writeFile: (p: string, d: string | Uint8Array): void => {
          if (p.includes('state.json')) {
            stateWrites++;
            if (stateWrites === 5) throw new Error('disk full');
          }
          writeFileSync(p, d);
        },
        rename: (a: string, b: string): void => renameSyncLoose(a, b),
      };
      await expect(runTune(optsOf({ outDir: dirB }), depsOf(toyEvaluator().evaluate, { fileOps }))).rejects.toThrow(/disk full/);
      // the history already holds generation 3, but state.json still covers generations 0 to 2
      expect(lines('history.jsonl', dirB)).toHaveLength(4 * POP);
      expect(json('state.json', dirB)).toMatchObject({ nextGeneration: 3, historyLines: 3 * POP });
      expect(readdirSync(dirB).filter((f) => f.startsWith('state.json.tmp'))).toEqual([]);

      await runTune(optsOf({ outDir: dirB, resume: true }), depsOf(toyEvaluator().evaluate));
      expect(read('history.jsonl', dirB)).toBe(read('history.jsonl'));
    } finally {
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('[TUN-004] resume ignores a stray temporary state file and cuts a torn last history line', async () => {
    const dirB = newDir();
    try {
      await runTune(optsOf(), depsOf(toyEvaluator().evaluate));
      await expect(runTune(optsOf({ outDir: dirB }), depsOf(toyEvaluator({ throwAt: 2 }).evaluate))).rejects.toThrow();
      writeFileSync(join(dirB, 'state.json.tmp-123'), '{"half":');
      appendFileSync(join(dirB, 'history.jsonl'), '{"generation":2,"index":0,"x":[0.');
      await runTune(optsOf({ outDir: dirB, resume: true }), depsOf(toyEvaluator().evaluate));
      expect(read('history.jsonl', dirB)).toBe(read('history.jsonl'));
    } finally {
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('[TUN-004] resume after the run finished is a no-op: no evaluation, no file changes', async () => {
    const first = toyEvaluator();
    await runTune(optsOf({ generations: 3 }), depsOf(first.evaluate));
    const before = Object.fromEntries(['state.json', 'history.jsonl', 'best.json', 'run.json'].map((f) => [f, read(f)]));
    const again = toyEvaluator();
    const result = await runTune(optsOf({ generations: 3, resume: true }), depsOf(again.evaluate));
    expect(again.calls).toHaveLength(0);
    expect(result).toMatchObject({ generationsDone: 3, alreadyFinished: true });
    expect(result.stopReason).toMatch(/^budget/);
    for (const [f, text] of Object.entries(before)) expect(read(f)).toBe(text);
  });

  it('[TUN-004] resume refuses a different space, config, seed, population size or sigma0, naming the difference', async () => {
    await expect(runTune(optsOf(), depsOf(toyEvaluator({ throwAt: 2 }).evaluate))).rejects.toThrow();
    const attempt = (over: Partial<TuneOptions>) => runTune(optsOf({ resume: true, ...over }), depsOf(toyEvaluator().evaluate));
    await expect(attempt({ seed: 8 })).rejects.toThrow(/cannot resume.*seed/i);
    await expect(attempt({ popSize: POP + 2 })).rejects.toThrow(/cannot resume.*population size/i);
    await expect(attempt({ sigma0: 0.3 })).rejects.toThrow(/cannot resume.*sigma0/i);
    await expect(attempt({ space: loadSpace({ genes: [{ name: 'wPathExposure', lo: 0, hi: 5, scale: 'linear' }], fixed: {} }) })).rejects.toThrow(/cannot resume.*space/i);
    await expect(attempt({ config: loadConfig({ train: ['sk-s7'] }) })).rejects.toThrow(/cannot resume.*config/i);
    await expect(attempt({ config: loadConfig({ train: ['sk-s7', 'lma-4'], seedPrefix: 'other-g' }) })).rejects.toThrow(/cannot resume.*config/i);
    await expect(runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate, { manifest: manifest({ engineGit: { commit: 'deadbeef', branch: null, dirty: false, diffHash: null } }) }))).rejects.toThrow(/cannot resume.*engine/i);
    // the failed attempts changed nothing: the interrupted run still resumes
    const ok = await runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate));
    expect(ok.generationsDone).toBe(5);
  });

  it('[TUN-004] a different worker count or budget is not an identity change; a smaller budget stops the resumed run at once', async () => {
    await expect(runTune(optsOf(), depsOf(toyEvaluator({ throwAt: 3 }).evaluate))).rejects.toThrow();
    const cfg2 = loadConfig({ train: ['sk-s7', 'lma-4'], workers: 2 });
    const r = await runTune(optsOf({ resume: true, config: cfg2, generations: 3 }), depsOf(toyEvaluator().evaluate));
    expect(r.generationsDone).toBe(3);
    expect(r.stopReason).toMatch(/^budget/);
  });

  it('[TUN-004] refuses --resume with no state, and a fresh run into a directory that holds a run', async () => {
    await expect(runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate))).rejects.toThrow(/nothing to resume/i);
    await runTune(optsOf({ generations: 1 }), depsOf(toyEvaluator().evaluate));
    await expect(runTune(optsOf({ generations: 1 }), depsOf(toyEvaluator().evaluate))).rejects.toThrow(/--resume|new --out/);
  });
});

const renameSyncLoose = (a: string, b: string): void => renameSync(a, b);

describe('atomic state', () => {
  it('[TUN-004] a write that fails halfway leaves the previous complete file and no temporary file', () => {
    const path = join(dir, 'state.json');
    writeAtomic(path, '{"version":1}\n');
    const ops = {
      writeFile: (p: string, d: string | Uint8Array): void => {
        writeFileSync(p, String(d).slice(0, 5));
        throw new Error('power cut');
      },
      rename: renameSyncLoose,
    };
    expect(() => writeAtomic(path, '{"version":2,"long":true}\n', ops)).toThrow(/power cut/);
    expect(read('state.json')).toBe('{"version":1}\n');
    expect(readdirSync(dir)).toEqual(['state.json']);
  });

  it('[TUN-004] the new content appears only through a rename in the same directory', () => {
    const path = join(dir, 'state.json');
    const seen: [string, string][] = [];
    writeAtomic(path, 'x', { writeFile: writeFileSync, rename: (a, b) => (seen.push([a, b]), renameSyncLoose(a, b)) });
    expect(seen).toHaveLength(1);
    expect(seen[0]![1]).toBe(path);
    expect(seen[0]![0]).not.toBe(path);
    expect(seen[0]![0].startsWith(dir)).toBe(true);
  });

  it('[TUN-004] a failing state write in generation 3 leaves the generation-2 state valid and the run resumable', async () => {
    let writes = 0;
    const fileOps = {
      writeFile: (p: string, d: string | Uint8Array): void => {
        if (p.includes('state.json') && ++writes === 5) {
          writeFileSync(p, String(d).slice(0, 10));
          throw new Error('torn');
        }
        writeFileSync(p, d);
      },
      rename: renameSyncLoose,
    };
    await expect(runTune(optsOf(), depsOf(toyEvaluator().evaluate, { fileOps }))).rejects.toThrow(/torn/);
    expect(json('state.json')).toMatchObject({ nextGeneration: 3 });
    expect(readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([]);
    const r = await runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate));
    expect(r.generationsDone).toBe(5);
  });
});

describe('best.json', () => {
  it('[TUN-004] holds the merged vector (every field of the default vector: 41 before FIX-007, 47 since), its hash, generation and objective of the best history entry', async () => {
    await runTune(optsOf(), depsOf(toyEvaluator().evaluate));
    const hist = lines('history.jsonl').map((l) => JSON.parse(l) as HistoryEntry);
    const top = Math.max(...hist.map((h) => h.objective));
    const entry = hist.find((h) => h.objective === top)!;
    const best = json('best.json');
    expect(best.paramsHash).toBe(entry.hash);
    expect(best).toMatchObject({ generation: entry.generation, index: entry.index, objective: top, hash: entry.hash });
    expect(best.params).toEqual(mergeParams2(entry.params as never));
    expect(vectorHash(best.params)).toBe(entry.hash);
    expect(best.x).toEqual(entry.x);
  });

  it('[TUN-004] a kill between the final state write and best.json leaves a run that --resume completes: best.json is rewritten from the history', async () => {
    const dirB = newDir();
    try {
      const top = (_p: unknown, i: number, gen: number): number => (gen === 4 && i === 2 ? 0.99 : 0.3);
      // best.json writes: one per generation; the fifth (generation 4, which ends the run) fails after state.json was written
      let bestWrites = 0;
      const fileOps = {
        writeFile: (p: string, d: string | Uint8Array): void => {
          if (p.includes('best.json') && ++bestWrites === 5) throw new Error('killed before best.json');
          writeFileSync(p, d);
        },
        rename: renameSyncLoose,
      };
      await expect(runTune(optsOf({ outDir: dirB }), depsOf(toyEvaluator({ objective: top }).evaluate, { fileOps }))).rejects.toThrow(/killed/);
      expect(json('state.json', dirB).stopReason).toMatch(/^budget/);
      expect(json('best.json', dirB).objective).toBe(0.3); // the stale best of generation 3

      const again = toyEvaluator();
      const r = await runTune(optsOf({ outDir: dirB, resume: true }), depsOf(again.evaluate));
      expect(again.calls).toHaveLength(0);
      expect(r.alreadyFinished).toBe(true);
      const hist = lines('history.jsonl', dirB).map((l) => JSON.parse(l) as HistoryEntry);
      const entry = hist.find((h) => h.objective === 0.99)!;
      expect(json('best.json', dirB)).toMatchObject({ generation: 4, index: 2, objective: 0.99, hash: entry.hash });
      expect(r.best).toMatchObject({ generation: 4, index: 2 });

      // the same when best.json was never written (a one-generation run)
      const dirC = newDir();
      try {
        let writes = 0;
        const ops = {
          writeFile: (p: string, d: string | Uint8Array): void => {
            if (p.includes('best.json') && ++writes === 1) throw new Error('killed before best.json');
            writeFileSync(p, d);
          },
          rename: renameSyncLoose,
        };
        await expect(runTune(optsOf({ outDir: dirC, generations: 1 }), depsOf(toyEvaluator().evaluate, { fileOps: ops }))).rejects.toThrow(/killed/);
        expect(existsSync(join(dirC, 'best.json'))).toBe(false);
        await runTune(optsOf({ outDir: dirC, generations: 1, resume: true }), depsOf(toyEvaluator().evaluate));
        expect(json('best.json', dirC).paramsHash).toEqual(expect.any(String));
      } finally {
        rmSync(dirC, { recursive: true, force: true });
      }
    } finally {
      rmSync(dirB, { recursive: true, force: true });
    }
  });

  it('[TUN-004] on equal objectives the first best entry wins, deterministically', async () => {
    await runTune(optsOf({ generations: 2 }), depsOf(toyEvaluator({ objective: () => 0.5 }).evaluate));
    expect(json('best.json')).toMatchObject({ generation: 0, index: 0, hash: vectorHash({}) });
  });

  it('[TUN-004] a flagged candidate (objective -1) is the best only when every candidate is flagged', async () => {
    await runTune(optsOf({ generations: 1 }), depsOf(toyEvaluator({ flag: () => true }).evaluate));
    expect(json('best.json').objective).toBe(-1);
  });
});

/** A fake local MLflow: records requests and answers just enough for the tune logger. */
async function fakeMlflow(): Promise<{ server: Server; url: string; requests: { method: string; path: string; query: string; body: string }[] }> {
  const requests: { method: string; path: string; query: string; body: string }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const path = u.pathname;
      requests.push({ method: req.method ?? '', path, query: u.search, body: Buffer.concat(chunks).toString('utf8') });
      res.setHeader('content-type', 'application/json');
      if (path.endsWith('experiments/get-by-name')) res.end(JSON.stringify({ experiment: { experiment_id: '7' } }));
      else if (path.endsWith('runs/create')) res.end(JSON.stringify({ run: { info: { run_id: 'runT' } } }));
      else if (path.endsWith('runs/get')) res.end(JSON.stringify({ run: { info: { artifact_uri: 'mlflow-artifacts:/7/runT/artifacts', experiment_id: '7' } } }));
      else res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

describe('MLflow', () => {
  let fake: Awaited<ReturnType<typeof fakeMlflow>> | undefined;
  afterEach(async () => {
    if (fake) await new Promise((r) => fake!.server.close(r));
    fake = undefined;
  });

  it('[TUN-004] an unreachable server does not abort the run: it completes and queues the data in mlflow-pending.json', async () => {
    const messages: string[] = [];
    const result = await runTune(
      optsOf(),
      depsOf(toyEvaluator().evaluate, { mlflow: { client: new MlflowClient('http://127.0.0.1:1'), tags: { 'git.commit': 'abc123' } }, log: (m) => messages.push(m) }),
    );
    expect(result.generationsDone).toBe(5);
    expect(existsSync(join(dir, 'mlflow-pending.json'))).toBe(true);
    const pending = json('mlflow-pending.json');
    expect(pending.experiment).toBe('open-asl/tune');
    expect(pending.error).toEqual(expect.any(String));
    expect(pending.metrics.filter((m: { key: string }) => m.key === 'best_objective').map((m: { step: number }) => m.step)).toEqual([0, 1, 2, 3, 4]);
    expect(Object.keys(pending.params)).toEqual(expect.arrayContaining(['default_vector', 'space', 'cma', 'scenarios', 'opponents', 'games_per_candidate', 'max_steps', 'workers']));
    expect(pending.tags['git.commit']).toBe('abc123');
    expect(pending.artifacts.map((a: { path: string }) => a.path)).toEqual(['best.json', 'history.jsonl']);
    expect(messages.some((m) => /MLflow/.test(m))).toBe(true);
    expect(json('run.json').mlflowRunId).toBeUndefined();
    expect(json('run.json').stopReason).toMatch(/^budget/);
  });

  it('[TUN-004] a reachable local server gets experiment open-asl/tune, params, tags, metrics per generation and the two artifacts', async () => {
    fake = await fakeMlflow();
    await runTune(optsOf({ generations: 3 }), depsOf(toyEvaluator({ failed: () => 1, flag: (_p, i) => i === 2 }).evaluate, { mlflow: { client: new MlflowClient(fake.url), tags: { 'git.commit': 'abc123', host: 'h' } } }));
    expect(existsSync(join(dir, 'mlflow-pending.json'))).toBe(false);
    const byPath = (suffix: string) => fake!.requests.filter((r) => r.path.endsWith(suffix));
    expect(byPath('experiments/get-by-name')[0]!.query).toContain('open-asl%2Ftune');
    expect(byPath('runs/create')).toHaveLength(1);
    const batches = byPath('runs/log-batch').map((r) => JSON.parse(r.body) as { run_id: string; metrics: { key: string; value: number; step: number }[]; params: { key: string; value: string }[]; tags: { key: string; value: string }[] });
    const metrics = batches.flatMap((b) => b.metrics);
    for (const key of ['best_objective', 'mean_objective', 'median_objective', 'worst_objective', 'sigma', 'games', 'failed_games', 'flagged', 'wall_seconds']) {
      expect(metrics.filter((m) => m.key === key).map((m) => m.step)).toEqual([0, 1, 2]);
    }
    expect(metrics.find((m) => m.key === 'flagged' && m.step === 0)!.value).toBe(1);
    expect(metrics.find((m) => m.key === 'failed_games' && m.step === 0)!.value).toBe(POP);
    expect(metrics.find((m) => m.key === 'games' && m.step === 0)!.value).toBe(POP * 20);
    expect(metrics.find((m) => m.key === 'wall_seconds' && m.step === 0)!.value).toBe(1);
    expect(batches.flatMap((b) => b.params).map((p) => p.key)).toEqual(expect.arrayContaining(['default_vector', 'space', 'cma', 'scenarios', 'opponents', 'games_per_candidate', 'max_steps', 'workers']));
    expect(batches.flatMap((b) => b.params).find((p) => p.key === 'games_per_candidate')!.value).toBe('20');
    const created = JSON.parse(byPath('runs/create')[0]!.body) as { experiment_id: string; tags: { key: string; value: string }[] };
    expect(created.experiment_id).toBe('7');
    expect(created.tags).toEqual(expect.arrayContaining([{ key: 'git.commit', value: 'abc123' }, { key: 'host', value: 'h' }]));
    const puts = byPath('').filter((r) => r.method === 'PUT').map((r) => decodeURIComponent(r.path));
    expect(puts.some((p) => p.endsWith('/best.json'))).toBe(true);
    expect(puts.some((p) => p.endsWith('/history.jsonl'))).toBe(true);
    expect(byPath('runs/update').map((r) => JSON.parse(r.body).status)).toEqual(['FINISHED']);
    expect(json('run.json').mlflowRunId).toBe('runT');
  });

  it('[TUN-004] the experiment name is open-asl/tune', async () => {
    fake = await fakeMlflow();
    await runTune(optsOf({ generations: 1 }), depsOf(toyEvaluator().evaluate, { mlflow: { client: new MlflowClient(fake.url), tags: {} } }));
    const get = fake.requests.find((r) => r.path.endsWith('experiments/get-by-name'))!;
    expect(decodeURIComponent(get.query)).toContain('experiment_name=open-asl/tune');
  });

  it('[TUN-004] a finished run whose final steps were cut by a kill gets its MLflow artifacts uploaded by --resume', async () => {
    fake = await fakeMlflow();
    const client = new MlflowClient(fake.url);
    let bestWrites = 0;
    const fileOps = {
      writeFile: (p: string, d: string | Uint8Array): void => {
        if (p.includes('best.json') && ++bestWrites === 3) throw new Error('killed before best.json');
        writeFileSync(p, d);
      },
      rename: renameSyncLoose,
    };
    await expect(runTune(optsOf({ generations: 3 }), depsOf(toyEvaluator().evaluate, { fileOps, mlflow: { client, tags: {} } }))).rejects.toThrow(/killed/);
    fake.requests.length = 0;
    const again = toyEvaluator();
    await runTune(optsOf({ generations: 3, resume: true }), depsOf(again.evaluate, { mlflow: { client, tags: {} } }));
    expect(again.calls).toHaveLength(0);
    const puts = fake.requests.filter((r) => r.method === 'PUT').map((r) => decodeURIComponent(r.path));
    expect(puts.some((p) => p.endsWith('/best.json'))).toBe(true);
    expect(puts.some((p) => p.endsWith('/history.jsonl'))).toBe(true);
    expect(fake.requests.filter((r) => r.path.endsWith('runs/update')).map((r) => JSON.parse(r.body).status)).toEqual(['FINISHED']);
    expect(json('run.json').endedAt).toEqual(expect.any(String));
  });

  const stepsOf = (requests: { path: string; body: string }[], key: string): number[] =>
    requests
      .filter((r) => r.path.endsWith('runs/log-batch'))
      .flatMap((r) => (JSON.parse(r.body) as { metrics: { key: string; step: number }[] }).metrics)
      .filter((m) => m.key === key)
      .map((m) => m.step);

  it('[TUN-004] a resume with the server still down keeps the data queued earlier and adds the new generations', async () => {
    const down = { client: new MlflowClient('http://127.0.0.1:1'), tags: {} };
    await expect(runTune(optsOf(), depsOf(toyEvaluator({ throwAt: 3 }).evaluate, { mlflow: down, log: () => {} }))).rejects.toThrow();
    const first = json('mlflow-pending.json');
    expect(first.metrics.filter((m: { key: string }) => m.key === 'best_objective').map((m: { step: number }) => m.step)).toEqual([0, 1, 2]);

    await runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate, { mlflow: down, log: () => {} }));
    const second = json('mlflow-pending.json');
    expect(second.metrics.filter((m: { key: string }) => m.key === 'best_objective').map((m: { step: number }) => m.step)).toEqual([0, 1, 2, 3, 4]);
    expect(second.artifacts.map((a: { path: string }) => a.path)).toEqual(['best.json', 'history.jsonl']);
  });

  it('[TUN-004] a resume with the server back replays the queued data first, once, and removes the pending file', async () => {
    const down = { client: new MlflowClient('http://127.0.0.1:1'), tags: {} };
    await expect(runTune(optsOf(), depsOf(toyEvaluator({ throwAt: 3 }).evaluate, { mlflow: down, log: () => {} }))).rejects.toThrow();
    expect(existsSync(join(dir, 'mlflow-pending.json'))).toBe(true);

    fake = await fakeMlflow();
    await runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate, { mlflow: { client: new MlflowClient(fake.url), tags: {} } }));
    expect(stepsOf(fake.requests, 'best_objective')).toEqual([0, 1, 2, 3, 4]);
    expect(existsSync(join(dir, 'mlflow-pending.json'))).toBe(false);
    expect(json('run.json').mlflowRunId).toBe('runT');
  });

  it('[TUN-004] a replay skips the metrics the server already got before it went away', async () => {
    const first = await fakeMlflow();
    const evaluate = toyEvaluator({ throwAt: 3 }).evaluate;
    // the server goes away at the start of generation 2; generations 0 and 1 reached it, and the run is killed in generation 3
    const dying: Evaluator = async (c, g, ctx) => {
      if (g === 2) {
        first.server.closeAllConnections();
        await new Promise((r) => first.server.close(r));
      }
      return evaluate(c, g, ctx);
    };
    await expect(runTune(optsOf(), depsOf(dying, { mlflow: { client: new MlflowClient(first.url), tags: {} }, log: () => {} }))).rejects.toThrow();
    const pending = json('mlflow-pending.json');
    expect(pending.sentMetrics).toBe(18); // generations 0 and 1, nine metrics each
    expect(pending.runId).toBe('runT');

    fake = await fakeMlflow();
    await runTune(optsOf({ resume: true }), depsOf(toyEvaluator().evaluate, { mlflow: { client: new MlflowClient(fake.url), tags: {} } }));
    // the stored run is continued, so only what the server never got is sent: generations 2 to 4, each once
    expect(stepsOf(fake.requests, 'best_objective')).toEqual([2, 3, 4]);
    expect(existsSync(join(dir, 'mlflow-pending.json'))).toBe(false);
  });

  it('[TUN-004] only a local server is accepted for MLflow logging', () => {
    for (const ok of ['http://127.0.0.1:5000', 'http://localhost:5000', 'http://[::1]:5000/', 'http://127.0.0.5:1']) expect(() => assertLocalMlflowUri(ok)).not.toThrow();
    for (const bad of ['http://mlflow.example.com:5000', 'https://10.0.0.5', 'http://192.168.1.2:5000', 'http://127.0.0.1.evil.com', 'not a url', 'http://localhost.evil.com', 'http://0.0.0.0:5000', 'http://user@mlflow.example.com', 'http://127.0.0.1@evil.com']) {
      expect(() => assertLocalMlflowUri(bad)).toThrow(/local/i);
    }
  });

  it('[TUN-004] the MLflow address error never echoes credentials, for a bad URL or a non-local one', () => {
    for (const bad of ['http://user:p4ssw0rd@', 'http://user:p4ssw0rd@mlflow.example.com:5000', 'user:p4ssw0rd@mlflow.example.com', 'https://token:p4ssw0rd@10.0.0.5']) {
      let message = '';
      try {
        assertLocalMlflowUri(bad);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('p4ssw0rd');
      expect(message).not.toContain('user:');
    }
  });
});

describe('CLI', () => {
  const io = (env: Record<string, string | undefined> = {}) => {
    let out = '';
    let err = '';
    return { stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: (s: string) => ((err += s), true) }, env: { MLFLOW_TRACKING_URI: undefined, ...env }, out: () => out, err: () => err };
  };
  const files = () => {
    writeFileSync(join(dir, 'space.json'), JSON.stringify({ genes: [{ name: 'wKill', lo: 0, hi: 4, scale: 'linear' }], fixed: {} }));
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ train: ['sk-s7'] }));
  };

  it('[TUN-004] refuses a non-local MLflow server before anything is written (exit 2)', async () => {
    files();
    const out = join(dir, 'out');
    const c = io({ MLFLOW_TRACKING_URI: 'http://mlflow.example.com:5000' });
    expect(await main(['tune', '--space', join(dir, 'space.json'), '--config', join(dir, 'config.json'), '--out', out, '--mlflow'], c)).toBe(2);
    expect(c.err()).toMatch(/is not local/);
    expect(c.err()).not.toMatch(/unknown command/);
    expect(existsSync(out)).toBe(false);
  });

  it('[TUN-004] requires --space, --config and --out, and rejects bad numbers (exit 2)', async () => {
    files();
    const base = ['tune', '--space', join(dir, 'space.json'), '--config', join(dir, 'config.json'), '--out', join(dir, 'out')];
    for (const argv of [['tune', '--config', 'c', '--out', 'o'], ['tune', '--space', 's', '--out', 'o'], ['tune', '--space', 's', '--config', 'c']]) {
      const c = io();
      expect(await main(argv, c)).toBe(2);
      expect(c.err()).toMatch(/is required/);
    }
    expect(await main([...base, '--pop', '1'], io())).toBe(2);
    expect(await main([...base, '--sigma0', '0'], io())).toBe(2);
    expect(await main([...base, '--generations', 'x'], io())).toBe(2);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it('[TUN-004] a space or config file that does not load is a usage error (exit 2)', async () => {
    writeFileSync(join(dir, 'space.json'), '{"genes":[]}');
    writeFileSync(join(dir, 'config.json'), '{}');
    const c = io();
    expect(await main(['tune', '--space', join(dir, 'space.json'), '--config', join(dir, 'config.json'), '--out', join(dir, 'o')], c)).toBe(2);
    expect(c.err()).toMatch(/search space/);
    expect(existsSync(join(dir, 'o'))).toBe(false);
  });

  it('[TUN-004] the usage text documents the tune command', async () => {
    const c = io();
    expect(await main(['--help'], c)).toBe(0);
    expect(c.out()).toMatch(/arena tune --space/);
  });
});

/** History entries for the pure stopping rule: per generation, one candidate with the given objective. */
const gens = (objectives: number[], failedPerGen = 0, gamesPerGen = 100): HistoryEntry[] =>
  objectives.map((objective, generation) => ({
    generation,
    index: 0,
    x: [0.5],
    params: {},
    hash: `h${generation}`,
    objective,
    perOpponent: { heuristic2: { wins: 0, games: gamesPerGen } },
    perScenario: {},
    failed: failedPerGen,
    diagnostics: { outcomeThrows: 0, dispatchErrors: 0 },
    flagged: false,
  }));
const STOP = { generations: 30 };

describe('stopping rules', () => {
  it('[TUN-006] runs on while the budget is left, the best still improves and few games failed', () => {
    expect(stopReason([], STOP)).toBeNull();
    expect(stopReason(gens([0.1, 0.2, 0.3]), STOP)).toBeNull();
  });

  it('[TUN-006] stops at the generation budget, and names it', () => {
    expect(stopReason(gens([0.1, 0.2, 0.3]), { generations: 3 })).toMatch(/budget.*3/);
    expect(stopReason(gens([0.1, 0.2]), { generations: 3 })).toBeNull();
  });

  it('[TUN-006] [DEF-003] plateau: the best did not improve by 0.01 over the last 8 generations', () => {
    // best after generation 0 is 0.5; the next 8 generations add 0.005 at most -> 9 generations seen, gain 0.005 < 0.01
    const flat = [0.5, 0.4, 0.45, 0.5, 0.503, 0.4, 0.5, 0.505, 0.5];
    expect(stopReason(gens(flat), STOP)).toMatch(/plateau/);
    // eight generations are not enough to judge
    expect(stopReason(gens(flat.slice(0, 8)), STOP)).toBeNull();
  });

  it('[TUN-006] plateau: an improvement of exactly 0.01 (or more) over the window keeps the run going', () => {
    expect(stopReason(gens([0.5, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.51]), STOP)).toBeNull();
    expect(stopReason(gens([0.5, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.5099]), STOP)).toMatch(/plateau/);
  });

  it('[TUN-006] plateau: the window slides, an old improvement leaves it', () => {
    const curve = [0.1, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3]; // improved in generation 1; best after generation 0 is 0.1, after 8 is 0.3
    expect(stopReason(gens(curve), STOP)).toBeNull(); // generation 1 is still inside the 8-generation window of 9 generations
    expect(stopReason(gens([...curve, 0.3]), STOP)).toMatch(/plateau/); // now the window starts at generation 2
  });

  it('[TUN-006] stops when more than 5% of the games failed, and not at exactly 5%', () => {
    expect(stopReason(gens([0.1], 6, 100), STOP)).toMatch(/failed/);
    expect(stopReason(gens([0.1], 5, 100), STOP)).toBeNull();
    // cumulative over the run
    expect(stopReason(gens([0.1, 0.2], 3, 100).map((h, i) => ({ ...h, failed: i === 0 ? 0 : 11 })), STOP)).toMatch(/failed/);
  });

  it('[TUN-006] an unlucky generation of flagged candidates (objective -1) does not move the best curve', () => {
    const h = gens([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    h[4] = { ...h[4]!, objective: -1, flagged: true };
    expect(stopReason(h, STOP)).toMatch(/plateau/);
  });

  it('[TUN-006] the run stops cleanly on a plateau, the reason in state.json and run.json', async () => {
    const { evaluate, calls } = toyEvaluator({ objective: () => 0.5 });
    const result = await runTune(optsOf({ generations: 30 }), depsOf(evaluate));
    expect(calls).toHaveLength(9);
    expect(result.generationsDone).toBe(9);
    expect(result.stopReason).toMatch(/plateau/);
    expect(json('state.json').stopReason).toBe(result.stopReason);
    expect(json('run.json').stopReason).toBe(result.stopReason);
    expect(lines('history.jsonl')).toHaveLength(9 * POP);
    // a resume does not start it again
    const again = toyEvaluator();
    await runTune(optsOf({ generations: 30, resume: true }), depsOf(again.evaluate));
    expect(again.calls).toHaveLength(0);
  });

  it('[TUN-006] the run stops cleanly when more than 5% of the games failed', async () => {
    const { evaluate, calls } = toyEvaluator({ failed: (g) => (g === 1 ? 4 : 0) });
    // every candidate: 20 games; generation 1 has 6 candidates x 4 failed = 24 of 240 = 10% in total after two generations
    const result = await runTune(optsOf({ generations: 30 }), depsOf(evaluate));
    expect(calls.map((c) => c.generation)).toEqual([0, 1]);
    expect(result.stopReason).toMatch(/failed/);
    expect(json('run.json').stopReason).toMatch(/failed/);
  });
});
