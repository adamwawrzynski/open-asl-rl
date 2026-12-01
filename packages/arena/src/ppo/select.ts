import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertPpoPrefix } from '../seedPrefixes';
import { wilson } from '../validate/value-report';
import { PpoTrainRefusal, loadPpoConfig, type PpoConfig } from './config';
import { assertFullRunDir } from './pilot';
import type { SelectionResult } from './selection';

/**
 * `arena ppo-select` (PPO-007): the checkpoint with the highest selection win rate over the arms of ONE cell, named in `chosen.json` BEFORE any acceptance game. Every run must be a FINISHED full
 * run (`assertFullRunDir` and `status: finished`: selection happens after training), its `config.json` the frozen configuration of its `run.json`, its selection prefix `r6sel*`, and every line of its
 * `selection.jsonl` must name the model file of its iteration by the sha256 of the file (and of `run.json`). The winner is the line with the highest `winRate`; ties to the later iteration, a remaining
 * tie to the run listed first. No game is played.
 */

/** A bad request of the selection: refused before anything is written (exit 2). */
export class PpoSelectRefusal extends PpoTrainRefusal {}

const refuse = (message: string): never => {
  throw new PpoSelectRefusal(message);
};

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export type Arm = 'init' | 'scratch';

export interface Candidate {
  run: string;
  arm: Arm;
  iteration: number;
  winRate: number;
  games: number;
}

export interface LearningSignal {
  /** The first selection evaluation of the run of the best checkpoint. */
  firstIteration: number;
  firstWinRate: number;
  bestWinRate: number;
  /** Wilson 95% interval of the first evaluation's win rate. */
  firstWilson95: [number, number];
  /** Half of the width of `firstWilson95`. */
  halfWidth: number;
  /** True when `bestWinRate - firstWinRate` is not above `halfWidth` (design D5: reported, never blocks; the controller asks the user). */
  noLearningSignal: boolean;
}

export interface Chosen {
  schema: 1;
  cell: { scenarioId: string; side: string; opponent: string };
  runDir: string;
  /** The run's initial model kind. */
  arm: Arm;
  iteration: number;
  modelPath: string;
  /** sha256 of the model FILE. */
  modelSha256: string;
  configHash: string;
  selectionPrefix: string;
  selectGames: number;
  enginePin: string;
  selection: SelectionResult;
  candidates: Candidate[];
  learningSignal: LearningSignal;
  /** Per run: the same measure on its own curve (D5 speaks of both arms). */
  perRun: { run: string; arm: Arm; firstWinRate: number; bestWinRate: number; noLearningSignal: boolean }[];
}

interface LoadedRun {
  dir: string;
  config: PpoConfig;
  configHash: string;
  arm: Arm;
  lines: SelectionResult[];
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const asRefusal = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof PpoSelectRefusal) throw e;
    return refuse((e as Error).message);
  }
};

function readSelectionLines(path: string): SelectionResult[] {
  if (!existsSync(path)) return refuse(`${path} does not exist: the run has no selection evaluation (selection.jsonl), it cannot be a candidate`);
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  return lines.map((l, i) => {
    let v: unknown;
    try {
      v = JSON.parse(l);
    } catch (e) {
      return refuse(`${path} line ${i + 1} is not JSON: ${(e as Error).message}`);
    }
    const ok =
      isObj(v) &&
      Number.isSafeInteger(v['iteration']) &&
      typeof v['modelSha256'] === 'string' &&
      ['games', 'wins', 'losses', 'draws', 'capped', 'winRate'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k])) &&
      (v['games'] as number) > 0;
    if (!ok) return refuse(`${path} line ${i + 1} is not a selection line {iteration, modelSha256, games, wins, losses, draws, capped, winRate}`);
    const r = v as Record<string, number>;
    if (Math.abs(r['winRate']! - r['wins']! / r['games']!) > 1e-12) return refuse(`${path} line ${i + 1}: winRate ${r['winRate']} is not wins / games (${r['wins']} / ${r['games']}): the line was changed after the evaluation`);
    if (r['wins']! + r['losses']! + r['draws']! + r['capped']! !== r['games']) return refuse(`${path} line ${i + 1}: wins, losses, draws and capped do not add up to games (${r['games']})`);
    return v as unknown as SelectionResult;
  });
}

/** Reads and checks one run directory of a selection (see the module comment). */
function loadRun(runDir: string): LoadedRun {
  const dir = resolve(runDir);
  const run = asRefusal(() => assertFullRunDir(dir));
  if (existsSync(join(dir, CHOSEN_FILE))) refuse(`${dir} already holds a choice (${join(dir, CHOSEN_FILE)}): the checkpoint of a cell is chosen once, and a run of a chosen cell is never offered to another selection`);
  if (run['status'] !== 'finished') refuse(`${dir} is not a finished run (run.json says status ${JSON.stringify(run['status'] ?? null)}): selection happens after the training has finished`);
  const { config, hash } = asRefusal(() => loadPpoConfig(join(dir, 'config.json')));
  if (run['configHash'] !== hash) refuse(`${join(dir, 'config.json')} hashes to ${hash}, run.json records the config hash ${String(run['configHash'])}: it is not the frozen configuration of this run`);
  asRefusal(() => assertPpoPrefix(config.seedPrefixes.select, 'ppo-select'));
  const models = isObj(run['models']) ? run['models'] : {};
  const lines = readSelectionLines(join(dir, 'selection.jsonl'));
  if (lines.length === 0) refuse(`${join(dir, 'selection.jsonl')} has no selection line: the run has no evaluated checkpoint`);
  const seen = new Set<number>();
  for (const l of lines) {
    if (seen.has(l.iteration)) refuse(`${join(dir, 'selection.jsonl')} has two lines for iteration ${l.iteration}`);
    seen.add(l.iteration);
    const modelPath = join(dir, 'models', `iter-${l.iteration}.json`);
    if (!existsSync(modelPath)) refuse(`${modelPath} does not exist: the selection line of iteration ${l.iteration} names a model the run does not have`);
    const actual = sha256(readFileSync(modelPath));
    if (actual !== l.modelSha256) refuse(`${modelPath} has sha256 ${actual}, its selection line says ${l.modelSha256}: the model file is not the one that was evaluated`);
    if (models[String(l.iteration)] !== actual) refuse(`${modelPath} has sha256 ${actual}, run.json records ${String(models[String(l.iteration)] ?? 'nothing')} for iteration ${l.iteration}`);
  }
  return { dir, config, configHash: hash, arm: 'scratch' in config.initialModel ? 'scratch' : 'init', lines };
}

/** The name of the choice inside every run directory it was made over (PPO-007: the chosen arm and checkpoint are named in the run directory before any acceptance game). */
export const CHOSEN_FILE = 'chosen.json';

const CELL_KEYS = ['scenarioId', 'side', 'opponent', 'selectGames', 'acceptGames', 'enginePin'] as const;

function sameCell(a: LoadedRun, b: LoadedRun): void {
  for (const k of CELL_KEYS) {
    if (a.config[k] !== b.config[k]) refuse(`the runs are not arms of one cell: ${k} is ${JSON.stringify(a.config[k])} in ${a.dir} and ${JSON.stringify(b.config[k])} in ${b.dir}`);
  }
  if (a.config.seedPrefixes.select !== b.config.seedPrefixes.select) {
    refuse(`the runs are not arms of one cell: the selection seed prefix (seedPrefixes.select) is ${a.config.seedPrefixes.select} in ${a.dir} and ${b.config.seedPrefixes.select} in ${b.dir}`);
  }
  if (a.config.seedPrefixes.accept !== b.config.seedPrefixes.accept) {
    refuse(`the runs are not arms of one cell: the acceptance seed prefix (seedPrefixes.accept) is ${a.config.seedPrefixes.accept} in ${a.dir} and ${b.config.seedPrefixes.accept} in ${b.dir}`);
  }
}

function signalOf(lines: readonly SelectionResult[], best: SelectionResult): LearningSignal {
  const first = [...lines].sort((x, y) => x.iteration - y.iteration)[0]!;
  const [lo, hi] = wilson(first.wins, first.games);
  const halfWidth = (hi - lo) / 2;
  // from the counts (the lines' winRate is checked equal to them on reading)
  const firstRate = first.wins / first.games;
  const bestRate = best.wins / best.games;
  return { firstIteration: first.iteration, firstWinRate: firstRate, bestWinRate: bestRate, firstWilson95: [lo, hi], halfWidth, noLearningSignal: !(bestRate - firstRate > halfWidth) };
}

/** Better: higher win rate, then later iteration; the earlier entry wins a remaining tie (the caller iterates in the order the runs were listed). */
const better = (a: SelectionResult, b: SelectionResult): boolean => a.winRate > b.winRate || (a.winRate === b.winRate && a.iteration > b.iteration);

/** The choice over the given run directories (the arms of one cell). Reads only. */
export function selectCheckpoint(runDirs: readonly string[]): Chosen {
  if (runDirs.length === 0) refuse('no run directory given (--runs <runDirA>,<runDirB>,...)');
  const dirs = runDirs.map((d) => resolve(d));
  const dup = dirs.find((d, i) => dirs.indexOf(d) !== i);
  if (dup !== undefined) refuse(`the run ${dup} is listed twice`);
  const runs = dirs.map(loadRun);
  for (const r of runs.slice(1)) sameCell(runs[0]!, r);

  let best: { run: LoadedRun; line: SelectionResult } | null = null;
  for (const run of runs) for (const line of run.lines) if (best === null || better(line, best.line)) best = { run, line };
  const { run, line } = best!;
  const bestOf = (r: LoadedRun): SelectionResult => r.lines.reduce((b, l) => (better(l, b) ? l : b));
  return {
    schema: 1,
    cell: { scenarioId: run.config.scenarioId, side: run.config.side, opponent: run.config.opponent },
    runDir: run.dir,
    arm: run.arm,
    iteration: line.iteration,
    modelPath: join(run.dir, 'models', `iter-${line.iteration}.json`),
    modelSha256: line.modelSha256,
    configHash: run.configHash,
    selectionPrefix: run.config.seedPrefixes.select,
    selectGames: run.config.selectGames,
    enginePin: run.config.enginePin,
    selection: { ...line },
    candidates: runs.flatMap((r) => r.lines.map((l) => ({ run: r.dir, arm: r.arm, iteration: l.iteration, winRate: l.winRate, games: l.games }))),
    learningSignal: signalOf(run.lines, line),
    perRun: runs.map((r) => {
      const s = signalOf(r.lines, bestOf(r));
      return { run: r.dir, arm: r.arm, firstWinRate: s.firstWinRate, bestWinRate: s.bestWinRate, noLearningSignal: s.noLearningSignal };
    }),
  };
}

const f = (x: number): string => x.toFixed(4);

/** The table of candidates, the chosen one and the learning-signal line, as printed by the command. */
export function formatSelection(c: Chosen): string {
  const lines: string[] = [];
  lines.push(`ppo-select (PPO-007): cell ${c.cell.scenarioId} / ${c.cell.side} vs ${c.cell.opponent}, selection seeds ${c.selectionPrefix}-0..${c.selectionPrefix}-${c.selectGames / 2 - 1} (each with its mirror)`);
  lines.push('');
  lines.push('| run | arm | iteration | games | win rate | |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const k of c.candidates) lines.push(`| ${k.run} | ${k.arm} | ${k.iteration} | ${k.games} | ${f(k.winRate)} | ${k.run === c.runDir && k.iteration === c.iteration ? 'chosen' : ''} |`);
  lines.push('');
  lines.push(`chosen: ${c.runDir} (arm ${c.arm}) iteration ${c.iteration}, win rate ${f(c.selection.winRate)} (${c.selection.wins} of ${c.selection.games}), model ${c.modelPath} sha256 ${c.modelSha256}`);
  const s = c.learningSignal;
  const gain = `best ${f(s.bestWinRate)} against the first evaluation's ${f(s.firstWinRate)} (iteration ${s.firstIteration}, Wilson 95% [${f(s.firstWilson95[0])}, ${f(s.firstWilson95[1])}], half-width ${f(s.halfWidth)})`;
  lines.push(
    s.noLearningSignal
      ? `NO LEARNING SIGNAL: ${gain}: the gain is not above the half-width (design D5: reported, not blocking; ask the user before going on)`
      : `learning signal: ${gain}: the gain is above the half-width`,
  );
  for (const r of c.perRun) if (r.noLearningSignal) lines.push(`  arm ${r.arm} (${r.run}): no learning signal (best ${f(r.bestWinRate)}, first ${f(r.firstWinRate)})`);
  return `${lines.join('\n')}\n`;
}

/** Chooses and writes `out` (refused when it exists) and the same bytes as `<runDir>/chosen.json` into EVERY listed run directory (refused when any already holds one); returns the choice and the text to print. */
export function runPpoSelect(o: { runs: readonly string[]; out: string }): { chosen: Chosen; text: string; out: string } {
  const out = resolve(o.out);
  if (existsSync(out)) refuse(`${out} exists: a choice is never overwritten (the checkpoint is named once, before the acceptance)`);
  const chosen = selectCheckpoint(o.runs);
  const text = `${JSON.stringify(chosen, null, 2)}\n`;
  const dirs = o.runs.map((d) => resolve(d));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text, { flag: 'wx' });
  for (const d of dirs) writeFileSync(join(d, CHOSEN_FILE), text, { flag: 'wx' });
  return { chosen, text: formatSelection(chosen), out };
}
