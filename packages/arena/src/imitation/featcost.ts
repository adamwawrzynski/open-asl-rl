/**
 * The featurisation cost check of R5b (IMF-004): pure parts. The samples file of the fork sampler (`eval/featcost.eval.ts`) holds, for 2000 decisions drawn by a
 * fixed seed from the TRAIN split of the dataset and replayed to their views, the milliseconds to featurise one decision (the context plus every candidate)
 * with schema 2 and with schema 1 on cold views. The projected cost of one game is the MEAN per-decision schema 2 time (the median would understate it: a few
 * large fire decisions with hundreds of candidates dominate a game's cost) multiplied by the median number of decisions per game of the R5 student arm; the
 * check fails when it is above 3.0 core-seconds (a margin under the PC3 limit, which the acceptance decides, not this projection).
 */
import { mean, median, percentileNearestRank } from '../search/calibration';

/** The threshold of IMF-004, fixed before the result is known. */
export const FEATCOST_MAX_CORE_SECONDS = 3.0;
/** The size and the seed of the draw of the IMF-004 measurement (the fork sampler's defaults). */
export const FEATCOST_DECISIONS = 2000;
export const FEATCOST_SEED = 'imf004-featcost';

/** A samples file that is not usable: refused before anything is written. */
export class FeatcostSamplesError extends Error {}

export interface FeatcostSamples {
  schema: 1;
  kind: 'imit-featcost-samples';
  enginePin: string;
  loadavgBefore: number[];
  loadavgAfter: number[];
  config: { split: 'train'; decisions: number; seed: string; calls: number; warmup: number };
  source: {
    dir: string;
    files: string[];
    gamesSeen: number;
    gamesUsed: number;
    trainDecisions: number;
    seedPrefixes: string[];
    manifest: { path: string; sha256: string; trainSamples: number; teacher: { id: string; paramsHash: string } };
    pilot: boolean;
  };
  decisions: { scenario: string[]; game: string[]; candidates: number[]; ms2: number[]; ms1: number[] };
}

const bad = (message: string): FeatcostSamplesError => new FeatcostSamplesError(`samples file: ${message}`);
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function loadavgOf(doc: Record<string, unknown>, key: string): number[] {
  const v = doc[key];
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw bad(`${key} must be three finite numbers (the 1, 5 and 15 minute load averages)`);
  return [...(v as number[])];
}

function textOf(o: Record<string, unknown>, key: string, where: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v === '') throw bad(`${where}${key} must be a non-empty string`);
  return v;
}

function wholeOf(o: Record<string, unknown>, key: string, where: string, min: number): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) throw bad(`${where}${key} must be a whole number >= ${min}`);
  return v;
}

/** Validates the samples file of the fork sampler: kind, schema, the shape of every part, finite non-negative milliseconds, one value per decision in every column. */
export function parseFeatcostSamples(doc: unknown): FeatcostSamples {
  if (!isRecord(doc)) throw bad('the file must be a JSON object');
  if (doc['schema'] !== 1) throw bad(`unknown schema ${JSON.stringify(doc['schema'] ?? null)}, only 1 is supported`);
  if (doc['kind'] !== 'imit-featcost-samples') throw bad(`kind is ${JSON.stringify(doc['kind'] ?? null)}, expected "imit-featcost-samples" (the output of the fork sampler eval/featcost.eval.ts, not of another timer)`);
  const enginePin = textOf(doc, 'enginePin', '');
  const loadavgBefore = loadavgOf(doc, 'loadavgBefore');
  const loadavgAfter = loadavgOf(doc, 'loadavgAfter');
  const cfg = doc['config'];
  if (!isRecord(cfg)) throw bad('config must be an object');
  if (cfg['split'] !== 'train') throw bad(`config.split is ${JSON.stringify(cfg['split'] ?? null)}, expected "train": the decisions are drawn from the TRAIN split only`);
  const config = { split: 'train' as const, decisions: wholeOf(cfg, 'decisions', 'config.', 1), seed: textOf(cfg, 'seed', 'config.'), calls: wholeOf(cfg, 'calls', 'config.', 1), warmup: wholeOf(cfg, 'warmup', 'config.', 0) };
  const src = doc['source'];
  if (!isRecord(src)) throw bad('source must be an object');
  const strings = (key: string): string[] => {
    const v = src[key];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x === '')) throw bad(`source.${key} must be an array of non-empty strings`);
    return [...(v as string[])];
  };
  const man = src['manifest'];
  if (!isRecord(man)) throw bad('source.manifest must be an object { path, sha256, trainSamples, teacher }');
  const teacher = man['teacher'];
  if (!isRecord(teacher)) throw bad('source.manifest.teacher must be an object { id, paramsHash }');
  if (typeof src['pilot'] !== 'boolean') throw bad('source.pilot must be true or false');
  const source: FeatcostSamples['source'] = {
    dir: textOf(src, 'dir', 'source.'),
    files: strings('files'),
    gamesSeen: wholeOf(src, 'gamesSeen', 'source.', 0),
    gamesUsed: wholeOf(src, 'gamesUsed', 'source.', 0),
    trainDecisions: wholeOf(src, 'trainDecisions', 'source.', 0),
    seedPrefixes: strings('seedPrefixes'),
    manifest: {
      path: textOf(man, 'path', 'source.manifest.'),
      sha256: textOf(man, 'sha256', 'source.manifest.'),
      trainSamples: wholeOf(man, 'trainSamples', 'source.manifest.', 0),
      teacher: { id: textOf(teacher, 'id', 'source.manifest.teacher.'), paramsHash: textOf(teacher, 'paramsHash', 'source.manifest.teacher.') },
    },
    pilot: src['pilot'],
  };
  const cols = doc['decisions'];
  if (!isRecord(cols)) throw bad('decisions must be an object of columns');
  const column = <T>(key: string, ok: (x: unknown) => boolean, what: string): T[] => {
    const v = cols[key];
    if (!Array.isArray(v)) throw bad(`decisions.${key} is missing or not an array`);
    if (v.length !== config.decisions) throw bad(`decisions.${key} has ${v.length} values, config.decisions is ${config.decisions}`);
    v.forEach((x, i) => {
      if (!ok(x)) throw bad(`decisions.${key}[${i}] must be ${what}`);
    });
    return [...(v as T[])];
  };
  const ms = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  const decisions = {
    scenario: column<string>('scenario', (x) => typeof x === 'string' && x !== '', 'a non-empty string'),
    game: column<string>('game', (x) => typeof x === 'string' && x !== '', 'a non-empty string'),
    candidates: column<number>('candidates', (x) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 2, 'a whole number >= 2 (a decision with more than one legal action)'),
    ms2: column<number>('ms2', ms, 'a finite non-negative number of milliseconds'),
    ms1: column<number>('ms1', ms, 'a finite non-negative number of milliseconds'),
  };
  return { schema: 1, kind: 'imit-featcost-samples', enginePin, loadavgBefore, loadavgAfter, config, source, decisions };
}

export interface TimeStat {
  n: number;
  mean: number;
  median: number;
  p90: number;
  max: number;
}

const statOf = (xs: readonly number[]): TimeStat => ({ n: xs.length, mean: mean(xs), median: median(xs), p90: percentileNearestRank(xs, 0.9), max: xs.length === 0 ? Number.NaN : Math.max(...xs) });

export interface FeatcostSummary {
  schema2: TimeStat;
  schema1: TimeStat;
  /** Per scenario: the decisions, their mean candidate count and both schemas' statistics. */
  perScenario: Record<string, { decisions: number; meanCandidates: number; schema2: TimeStat; schema1: TimeStat }>;
}

/** Mean, median and nearest-rank p90 (and max) of the per-decision milliseconds, pooled and per scenario. */
export function summarizeFeatcost(s: FeatcostSamples): FeatcostSummary {
  const d = s.decisions;
  const perScenario: FeatcostSummary['perScenario'] = {};
  for (const sc of [...new Set(d.scenario)].sort()) {
    const idx = d.scenario.map((x, i) => (x === sc ? i : -1)).filter((i) => i >= 0);
    perScenario[sc] = { decisions: idx.length, meanCandidates: mean(idx.map((i) => d.candidates[i]!)), schema2: statOf(idx.map((i) => d.ms2[i]!)), schema1: statOf(idx.map((i) => d.ms1[i]!)) };
  }
  return { schema2: statOf(d.ms2), schema1: statOf(d.ms1), perScenario };
}

/** Core-seconds of the featurisation of one game: the mean milliseconds per decision times the decisions per game. */
export function projectCost(meanMs: number, decisionsPerGame: number): number {
  return (meanMs * decisionsPerGame) / 1000;
}

export interface R5StudentDecisions {
  games: number;
  median: number;
  mean: number;
  min: number;
  max: number;
  p90: number;
  total: number;
}

export function summarizeStudentDecisions(perGame: readonly number[]): R5StudentDecisions {
  return { games: perGame.length, median: median(perGame), mean: mean(perGame), min: Math.min(...perGame), max: Math.max(...perGame), p90: percentileNearestRank(perGame, 0.9), total: perGame.reduce((a, b) => a + b, 0) };
}

export interface FeatcostVerdict {
  pass: boolean;
  /** `pilot` when the samples are a pilot (not the IMF-004 measurement): decides nothing. */
  verdict: 'pass' | 'fail' | 'pilot';
  coreSeconds: number;
  coreSecondsSchema1: number;
  reason: string;
}

/** The check of IMF-004: the projection (schema 2) is not above the threshold. A pilot is reported and decides nothing. */
export function evaluateFeatcost(i: { summary: FeatcostSummary; decisionsPerGame: number; maxCoreSeconds: number; pilot: boolean }): FeatcostVerdict {
  const coreSeconds = projectCost(i.summary.schema2.mean, i.decisionsPerGame);
  const coreSecondsSchema1 = projectCost(i.summary.schema1.mean, i.decisionsPerGame);
  const ok = !(coreSeconds > i.maxCoreSeconds);
  const text = `the projected cost of the schema 2 featurisation of one game is ${coreSeconds.toFixed(3)} core-seconds (the mean ${i.summary.schema2.mean.toFixed(3)} ms per decision x ${i.decisionsPerGame} decisions per game, the median of the R5 student arm), ${ok ? 'not above' : 'above'} the threshold ${i.maxCoreSeconds.toFixed(1)} core-seconds`;
  if (i.pilot) return { pass: ok, verdict: 'pilot', coreSeconds, coreSecondsSchema1, reason: `PILOT, NOT the IMF-004 measurement: ${text}` };
  return { pass: ok, verdict: ok ? 'pass' : 'fail', coreSeconds, coreSecondsSchema1, reason: text };
}
