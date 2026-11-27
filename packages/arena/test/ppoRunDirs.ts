import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenarioById } from '@asl/content';
import { loadPpoConfig } from '../src/ppo/config';
import { taskKey, type GameTask } from '../src/play';
import { doneKeys, type PoolOptions, type PoolResult } from '../src/pool';
import { RecordWriter, type GameRecord } from '../src/record';
import { imitationModelJson, writeModelFile } from './imitationModelFile';
import { ENGINE_COMMIT, GIT, ENV, configObject, sha256, writeJson } from './ppoTrainFixtures';

/**
 * Synthetic run directories of `arena ppo-train` (the layout of unit 6: `config.json`, `run.json`, `models/iter-<k>.json`, `selection.jsonl`) for the selection and acceptance tests, and a pool
 * stand-in that writes one record per task in the arena's file format. The models are REAL imitation models (the `imit` variant validates the file); no game is played.
 */

export const SCENARIO = 'sk-s7';
export const SIDE = 'am';
export const OTHER = scenarioById(SCENARIO)!.sides.map((s) => s.side).find((s) => s !== SIDE)!;

export interface SelectionLine {
  iteration: number;
  wins: number;
  games?: number;
}

export interface RunDirOptions {
  /** Top-level keys of the configuration to replace. */
  config?: Record<string, unknown>;
  /** `init` (a model path and its sha256) or `scratch`. Default `init`. */
  arm?: 'init' | 'scratch';
  /** The iterations with a model; default 0..4. */
  iterations?: number[];
  selection?: SelectionLine[];
  /** Skip writing `selection.jsonl`. */
  noSelectionFile?: boolean;
  status?: 'running' | 'finished' | 'failed';
  pilot?: boolean;
  /** The bytes of the model of iteration k (default: a seeded test model). */
  modelText?: (k: number) => string | undefined;
  /** Extra keys of run.json. */
  run?: Record<string, unknown>;
}

/** Writes a full run directory in `dir` and returns it. */
export function writeRunDir(dir: string, o: RunDirOptions = {}): string {
  mkdirSync(dir, { recursive: true });
  const init = writeModelFile(join(dir, '..', 'inputs'), `init-${Math.abs(hashOf(dir))}.json`, imitationModelJson({ seed: 99 }));
  const base = configObject(init, { iterations: 4, selectEvery: 2, selectGames: 10, acceptGames: 4, ...o.config });
  if (o.arm === 'scratch') base['initialModel'] = { scratch: true, normalisationFrom: init };
  const configPath = writeJson(join(dir, 'config.json'), base);
  const { hash } = loadPpoConfig(configPath);
  const iterations = o.iterations ?? [0, 1, 2, 3, 4];
  const models: Record<string, string> = {};
  for (const k of iterations) {
    const path = writeModelFile(join(dir, 'models'), `iter-${k}.json`, o.modelText?.(k) ?? imitationModelJson({ seed: k + 1 }));
    models[String(k)] = sha256(readFileSync(path));
  }
  const selection = o.selection ?? [
    { iteration: 2, wins: 3 },
    { iteration: 4, wins: 5 },
  ];
  if (o.noSelectionFile !== true) {
    const lines = selection.map((s) => {
      const games = s.games ?? 10;
      return JSON.stringify({ iteration: s.iteration, modelSha256: models[String(s.iteration)] ?? 'f'.repeat(64), games, wins: s.wins, losses: games - s.wins, draws: 0, capped: 0, winRate: s.wins / games });
    });
    writeFileSync(join(dir, 'selection.jsonl'), lines.map((l) => `${l}\n`).join(''));
  }
  const run = {
    id: `20260101-000000-${Math.abs(hashOf(dir)).toString(16)}`,
    command: `arena ppo-train --config x --out ${dir}`,
    argv: ['ppo-train'],
    cwd: '/work',
    params: { mode: 'ppo-train' },
    startedAt: '2026-01-01T00:00:00.000Z',
    env: ENV,
    git: { commit: GIT.commit, branch: GIT.branch, dirty: false, diffHash: null },
    engineGit: { commit: ENGINE_COMMIT, branch: null, dirty: false, diffHash: null },
    diffFile: null,
    configHash: hash,
    pilot: o.pilot ?? false,
    status: o.status ?? 'finished',
    iterations: 4,
    iterationsDone: 4,
    models,
    initialModel: o.arm === 'scratch' ? { scratch: true } : { path: init },
    trainingGames: 'reproducible from (seed, model sha256, opponent, engine commit)',
    maxSteps: 3000,
    ...o.run,
  };
  writeJson(join(dir, 'run.json'), run);
  return dir;
}

function hashOf(s: string): number {
  let h = 0;
  for (const ch of s) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h;
}

export type Outcome = 'win' | 'loss' | 'draw' | 'capped' | 'fail';

export interface Played {
  tasks: GameTask[];
  opts: PoolOptions;
  /** The keys of the games this call actually played (not skipped). */
  playedKeys: string[];
  playedTasks: GameTask[];
}

let fileNo = 0;

/** A pool stand-in: one record per task not yet done (each call writes a file of its own); `outcome` decides each game from the LEARNER side's view (`SIDE`). */
export function fakePool(played: Played[], outcome: (t: GameTask) => Outcome, searchStats?: (t: GameTask) => Record<string, unknown> | undefined) {
  return async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    const entry: Played = { tasks, opts, playedKeys: [], playedTasks: [] };
    played.push(entry);
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    mkdirSync(opts.outDir, { recursive: true });
    const done = opts.done ?? doneKeys(opts.outDir);
    const writer = new RecordWriter(join(opts.outDir, `games-${String(++fileNo).padStart(4, '0')}.jsonl.gz`));
    for (const t of tasks) {
      const key = taskKey(t, opts.fingerprints);
      if (done.has(key)) {
        result.skipped++;
        continue;
      }
      entry.playedKeys.push(key);
      entry.playedTasks.push(t);
      const o = outcome(t);
      if (o === 'fail') {
        result.failed.push({ key, error: 'boom', reason: 'error' });
        continue;
      }
      const rec = {
        v: 1,
        key,
        run: opts.run,
        rulesVersion: 'x',
        los: t.los,
        scenarioId: t.scenarioId,
        balance: t.balance,
        seed: t.seed,
        mirror: t.mirror,
        bots: Object.fromEntries(Object.entries(t.bots).map(([s, spec]) => [s, { spec, id: spec, version: '1', paramsHash: 'h' }])),
        actions: [],
        checkpoints: [],
        result: o === 'capped' ? null : { winner: o === 'win' ? SIDE : o === 'loss' ? OTHER : null, reason: 'test' },
        capped: o === 'capped',
        steps: 3,
        ms: 1,
        progress: {},
        ...(searchStats?.(t) !== undefined ? { searchStats: searchStats(t) } : {}),
      } as unknown as GameRecord;
      writer.append(rec);
      result.written++;
    }
    writer.close();
    return result;
  };
}

export const seedIndex = (t: GameTask): number => Number(t.seed.split('-').at(-1));
