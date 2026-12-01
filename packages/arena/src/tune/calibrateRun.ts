import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunManifest, RunRef } from '../provenance';
import { writeManifest } from '../provenance';
import { forEachRecord, gameFiles } from '../record';
import { assertPrefixOwnedBy } from '../seedPrefixes';
import type { VariantOverrides } from '../variant';
import { aggregateCalibration, type CalibrationAggregate, type CalibrationEval, type CampaignSize } from './calibrate';
import type { EvalConfig } from './config';
import { evaluateGeneration, type CandidateResult } from './evaluate';
import { ALL_IN_PROBE } from './run';
import { decode, encode, type SearchSpace } from './space';

export interface CalibrationOptions {
  space: SearchSpace;
  config: EvalConfig;
  outDir: string;
  /** Evaluations of the default vector, each under its own seed set. */
  repeats: number;
  /** Seed prefixes are `<tag><k>-g` for repeat k and `<tag>P-g` for the probe (generation 0 is appended). */
  seedTag: string;
  /** Replaces `gamesPerScenario` of the opponents, in the order of the config. */
  games?: number[];
  /** A subset of the config's training scenarios. */
  scenarios?: string[];
  /** Campaign sizes to estimate the wall time of. */
  campaigns?: CampaignSize[];
}

export interface CalibrationDeps {
  /** Plays and scores one candidate under `cfg` (generation `gen`) into `outDir`. */
  evaluate(overrides: VariantOverrides, gen: number, cfg: EvalConfig, outDir: string): Promise<CandidateResult>;
  /** The sum of the per-game play times in the records of `outDir`, in seconds. */
  coreSeconds(outDir: string): number;
  /** A monotonic clock in milliseconds. */
  now(): number;
  run: RunRef;
  /** Written to `run.json` with the diff, as `arena tune` does. */
  manifest?: RunManifest;
  diff?: string | null;
  log?(message: string): void;
}

export interface CalibrationResult {
  run: RunRef;
  workers: number;
  config: { train: string[]; opponents: EvalConfig['opponents']; maxSteps: number; taskTimeoutMs: number };
  repeats: CalibrationEval[];
  probe: CalibrationEval;
  aggregate: CalibrationAggregate;
}

/**
 * Core-seconds from the records of a directory: the sum of `ms`, the time a game took inside its worker (bot decisions
 * and engine), so it excludes the pool's startup and queue waits. Efficiency = core-seconds / (workers x wall) is then
 * the share of the wall time the workers were busy playing.
 */
export function coreSecondsOf(dir: string): number {
  let ms = 0;
  for (const file of gameFiles(dir)) forEachRecord(join(dir, file), (rec) => void (ms += rec.ms));
  return ms / 1000;
}

function withSeedBase(cfg: EvalConfig, base: string): EvalConfig {
  return { ...cfg, seedBase: base, seedPrefix: (g) => base + g };
}

/**
 * Evaluates the default vector `repeats` times, each under its own seed set (`<tag><k>-g`), then the ALL_IN probe once
 * (`<tag>P-g`), strictly one after the other so the wall time and the parallel efficiency of a candidate are measured
 * (a campaign queue holds a whole population, which fills the workers better than one candidate does). Each evaluation
 * is in its own subdirectory of `outDir`; `calibration.json` holds the raw numbers, the aggregate and the provenance.
 */
export async function runCalibration(opts: CalibrationOptions, deps: CalibrationDeps): Promise<CalibrationResult> {
  if (!Number.isInteger(opts.repeats) || opts.repeats < 1) throw new Error(`repeats must be a positive integer, got ${opts.repeats}`);
  // The seed prefixes are `<tag><k>-g`, `<tag>P-g`: the R4 prefixes belong to other commands, whoever calls the runner (VEX-001).
  for (const prefix of [opts.seedTag, `${opts.seedTag}0-g`, `${opts.seedTag}P-g`]) assertPrefixOwnedBy(prefix, 'tune-calibrate');
  const log = deps.log ?? (() => {});
  let cfg: EvalConfig = { ...opts.config, train: [...opts.config.train], opponents: opts.config.opponents.map((o) => ({ ...o })) };
  if (opts.scenarios !== undefined) {
    const missing = opts.scenarios.filter((s) => !cfg.train.includes(s));
    if (missing.length > 0 || opts.scenarios.length === 0) throw new Error(`scenarios ${missing.join(', ') || '(empty list)'} are not in the training list of the config (${cfg.train.join(', ')})`);
    cfg.train = [...opts.scenarios];
  }
  if (opts.games !== undefined) {
    if (opts.games.length !== cfg.opponents.length) throw new Error(`games needs one value per opponent (${cfg.opponents.map((o) => o.spec).join(', ')}), got ${opts.games.length}`);
    cfg.opponents = cfg.opponents.map((o, i) => ({ ...o, gamesPerScenario: opts.games![i]! }));
  }

  const defaultVector = decode(opts.space, encode(opts.space, {}));
  const probeVector = decode(opts.space, encode(opts.space, ALL_IN_PROBE));
  // Every directory is checked before anything is written or played: a directory that already holds games would be
  // resumed, not replayed, so its timings would be meaningless, and the earlier ones would be replayed for nothing.
  const dirNames = [...Array.from({ length: opts.repeats }, (_, k) => `default-${k}`), 'all-in'];
  for (const name of dirNames) {
    if (gameFiles(join(opts.outDir, name)).length > 0) throw new Error(`${join(opts.outDir, name)} already holds game records; calibration needs fresh games (use a new --out)`);
  }
  mkdirSync(opts.outDir, { recursive: true });
  if (deps.manifest !== undefined) writeManifest(opts.outDir, deps.manifest, deps.diff ?? null);

  const measure = async (label: CalibrationEval['label'], overrides: VariantOverrides, base: string, dirName: string): Promise<CalibrationEval> => {
    const dir = join(opts.outDir, dirName);
    const c = withSeedBase(cfg, base);
    log(`${label} ${dirName}: seed prefix ${c.seedPrefix(0)}`);
    const t0 = deps.now();
    const r = await deps.evaluate(overrides, 0, c, dir);
    const wallSeconds = (deps.now() - t0) / 1000;
    const coreSeconds = deps.coreSeconds(dir);
    const games = Object.values(r.perScenario).reduce((s, w) => s + w.games, 0);
    return {
      label,
      seedPrefix: c.seedPrefix(0),
      objective: r.objective,
      perOpponent: r.perOpponent,
      perScenario: r.perScenario,
      failed: r.failed,
      flagged: r.flagged,
      diagnostics: r.diagnostics,
      games,
      wallSeconds,
      coreSeconds,
      efficiency: coreSeconds / (cfg.workers * wallSeconds),
    };
  };

  const repeats: CalibrationEval[] = [];
  for (let k = 0; k < opts.repeats; k++) repeats.push(await measure('default', defaultVector, `${opts.seedTag}${k}-g`, `default-${k}`));
  const probe = await measure('all-in', probeVector, `${opts.seedTag}P-g`, 'all-in');

  const aggregate = aggregateCalibration({
    repeats,
    probe,
    workers: cfg.workers,
    opponents: cfg.opponents,
    ...(opts.campaigns !== undefined ? { campaigns: opts.campaigns } : {}),
  });
  const result: CalibrationResult = {
    run: deps.run,
    workers: cfg.workers,
    config: { train: cfg.train, opponents: cfg.opponents, maxSteps: cfg.maxSteps, taskTimeoutMs: cfg.taskTimeoutMs },
    repeats,
    probe,
    aggregate,
  };
  writeFileSync(join(opts.outDir, 'calibration.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

/**
 * Recomputes the aggregate of a finished run from the raw repeats in `<dir>/calibration.json` (the per-repeat numbers
 * are not touched) with the current aggregation code, e.g. for a run written by an older version, and rewrites the file.
 */
export function reaggregate(dir: string, campaigns: CampaignSize[]): CalibrationResult {
  const path = join(dir, 'calibration.json');
  if (!existsSync(path)) throw new Error(`${path}: no calibration.json to re-aggregate`);
  const file = JSON.parse(readFileSync(path, 'utf8')) as CalibrationResult;
  const aggregate = aggregateCalibration({ repeats: file.repeats, probe: file.probe, workers: file.workers, opponents: file.config.opponents, campaigns });
  const result: CalibrationResult = { ...file, aggregate };
  writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

/** The real evaluator: one candidate through the same `evaluateGeneration` the tuner uses (records mode `actions`). */
export function realEvaluator(run: RunRef, log?: (m: string) => void): CalibrationDeps['evaluate'] {
  return async (overrides, gen, cfg, outDir) => {
    const [r] = await evaluateGeneration([overrides], gen, cfg, outDir, { run, record: 'actions', ...(log !== undefined ? { log } : {}) });
    return r!;
  };
}
