import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newGame, scenarioById } from '@asl/content';
import { fingerprintOf, taskKey, type GameTask } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import type { RunRef } from '../provenance';
import { forEachRecord, gameFiles } from '../record';
import { assertPpoPrefix } from '../seedPrefixes';
import { encodeVariant } from '../variant';
import { loadPpoConfig, PpoTrainRefusal } from './config';
import { DEFAULT_MAX_STEPS } from './episode';

/** A bad request of the selection evaluation (PPO-005, PPO-007): refused before any game is played. */
export class SelectionRefusal extends PpoTrainRefusal {}

const refuse = (message: string): never => {
  throw new SelectionRefusal(message);
};

/** One line of `selection.jsonl`: the greedy checkpoint of `iteration` on the fixed selection seeds. `capped` games are neither wins, losses nor draws. */
export interface SelectionResult {
  iteration: number;
  modelSha256: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  capped: number;
  winRate: number;
}

export interface EvaluateOptions {
  /** The run directory of `arena ppo-train` (it holds `config.json`, `run.json` and `models/`). */
  run: string;
  iteration: number;
  /** The selection seed family; default `seedPrefixes.select` of the run's configuration. Only `r6sel*` is accepted. */
  seedPrefix?: string;
  /** Worker threads of the pool; default `workers` of the run's configuration. */
  workers?: number;
}

export interface EvaluateDeps {
  /** The pool entry; tests inject a stand-in. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  /** The fingerprint of a bot spec (`id@version#paramsHash`); default: the arena's own, which loads the model. */
  fingerprint?: (spec: string) => string;
  log?: (message: string) => void;
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** The games of one selection evaluation: `games / 2` seeds `<prefix>-<j>`, each plain and mirrored, the learner (`learnerSpec`) on `side` and the opponent on every other side. The same for every checkpoint. */
export function selectionTasks(o: { scenarioId: string; side: string; opponent: string; learnerSpec: string; prefix: string; games: number }): GameTask[] {
  const scenario = scenarioById(o.scenarioId);
  if (!scenario) return refuse(`unknown scenario ${o.scenarioId}`);
  const sides = [...newGame(scenario, 'ppo-select-check', { los: 'grid' }).state.sides];
  if (!sides.includes(o.side as (typeof sides)[number])) return refuse(`${o.side} is not a side of ${o.scenarioId} (${sides.join(', ')})`);
  const bots = Object.fromEntries(sides.map((s) => [s, s === o.side ? o.learnerSpec : o.opponent])) as GameTask['bots'];
  const tasks: GameTask[] = [];
  for (let j = 0; j < o.games / 2; j++) {
    for (const mirror of [false, true]) tasks.push({ scenarioId: o.scenarioId, balance: [], los: 'grid', bots: { ...bots }, seed: `${o.prefix}-${j}`, mirror });
  }
  return tasks;
}

/**
 * The selection evaluation of one checkpoint (PPO-007): plays the greedy model of `models/iter-<k>.json` (the `imit` bot: argmax of the logits, ties to the lowest index) as the learner against the
 * training opponent on the FIXED selection seeds (`r6sel-<j>`: the same at every evaluation), through the arena's recorded play path: full game records with the run's provenance go to
 * `<run>/selection/iter-<k>/`, and a rerun plays only the games that have no record yet. Refuses (`SelectionRefusal`) any seed family but `r6sel*`, naming it, before any game. Throws when a game has no
 * record afterwards (it is never counted as a non-win).
 */
export async function evaluateCheckpoint(opts: EvaluateOptions, deps: EvaluateDeps = {}): Promise<SelectionResult> {
  const run = resolve(opts.run);
  const log = deps.log ?? (() => {});
  const play = deps.runTasks ?? poolRunTasks;
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
  if (!Number.isSafeInteger(opts.iteration) || opts.iteration < 0) refuse(`iteration must be a non-negative integer, got ${String(opts.iteration)}`);
  if (!existsSync(join(run, 'config.json')) || !existsSync(join(run, 'run.json'))) refuse(`${run} is not a run directory of arena ppo-train (config.json or run.json is missing)`);
  const { config } = loadPpoConfig(join(run, 'config.json'));
  const prefix = opts.seedPrefix ?? config.seedPrefixes.select;
  try {
    assertPpoPrefix(prefix, 'ppo-select');
  } catch (e) {
    refuse((e as Error).message);
  }
  const modelPath = join(run, 'models', `iter-${opts.iteration}.json`);
  if (!existsSync(modelPath)) refuse(`the run has no model ${modelPath}`);
  const modelBytes = readFileSync(modelPath);
  const meta = JSON.parse(readFileSync(join(run, 'run.json'), 'utf8')) as { id: string; command: string; startedAt: string; git: RunRef['git']; engineGit: { commit: string | null } };
  const runRef: RunRef = { id: meta.id, command: meta.command, startedAt: meta.startedAt, git: meta.git, engineCommit: meta.engineGit.commit };

  const learnerSpec = encodeVariant('imit', { model: modelPath });
  const tasks = selectionTasks({ scenarioId: config.scenarioId, side: config.side, opponent: config.opponent, learnerSpec, prefix, games: config.selectGames });
  const fingerprints: Record<string, string> = {};
  for (const t of tasks) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
  const outDir = join(run, 'selection', `iter-${opts.iteration}`);
  mkdirSync(outDir, { recursive: true });
  log(`selection: iteration ${opts.iteration}, ${tasks.length} games on ${prefix}-0..${prefix}-${config.selectGames / 2 - 1}`);
  await play(tasks, { workers: opts.workers ?? config.workers, outDir, run: runRef, record: 'trajectory', maxSteps: DEFAULT_MAX_STEPS, fingerprints });

  const wanted = new Set(tasks.map((t) => taskKey(t, fingerprints)));
  const results = new Map<string, { winner: string | null; capped: boolean; played: boolean }>();
  /** Learner games whose `imit` bot swallowed an error or fell back (Heuristic 2 played those decisions instead of the model). */
  const silent: string[] = [];
  for (const file of gameFiles(outDir)) {
    forEachRecord(join(outDir, file), (rec) => {
      if (!wanted.has(rec.key) || results.has(rec.key)) return;
      results.set(rec.key, { winner: rec.result?.winner ?? null, capped: rec.capped, played: true });
      const seat = rec.searchStats?.[config.side as keyof typeof rec.searchStats];
      if (seat !== undefined && (seat.swallowedErrors > 0 || seat.fallbacks > 0)) {
        silent.push(`${rec.seed}${rec.mirror ? ' (mirror)' : ''}: ${seat.swallowedErrors} swallowed error(s), ${seat.fallbacks} fall-back(s)${seat.lastError ? ` (last error: ${seat.lastError})` : ''}`);
      }
    });
  }
  // the earlier validations reject a learner whose games hide such a substitution (PC6, VC6): here the evaluation fails loudly, it is never counted as the model's result
  if (silent.length > 0) {
    throw new Error(`selection: in ${silent.length} game(s) of iteration ${opts.iteration} the greedy model did not play every decision itself (Heuristic 2 played the decisions whose scoring failed or fell back): ${silent.join('; ')}; the evaluation is not a result of the model`);
  }
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let capped = 0;
  let missing = 0;
  for (const t of tasks) {
    const r = results.get(taskKey(t, fingerprints));
    if (r === undefined) missing++;
    else if (r.capped) capped++;
    else if (r.winner === config.side) wins++;
    else if (r.winner === null) draws++;
    else losses++;
  }
  if (missing > 0) throw new Error(`selection: ${missing} of ${tasks.length} games of iteration ${opts.iteration} have no record in ${outDir} (the pool failed them); run the evaluation again to play them`);
  return { iteration: opts.iteration, modelSha256: sha256(modelBytes), games: tasks.length, wins, losses, draws, capped, winRate: wins / tasks.length };
}
