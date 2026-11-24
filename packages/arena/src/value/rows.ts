import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { VALUE_FEATURE_NAMES } from '@asl/bots';

/**
 * Rows of the learned-value trainer (R4, VAL-004/VAL-005): one row per Player Turn end of a recorded game, as the fork's
 * extractor (`eval/value-extract.ts`) writes them.
 */
export interface Row {
  scenario: string;
  /** The record's key: unique per (scenario, seed, mirror, bot pairing); all turns of a game share it. */
  game: string;
  seed: string;
  /** The seed without a mirror suffix: the cluster of a game and its mirrored twin. */
  baseSeed: string;
  mirror: boolean;
  turn: number;
  attackerWon: boolean;
  /** `VALUE_FEATURE_NAMES` order. */
  features: number[];
}

/** The rows file of the extractor. The trainer reads `featureNames` and `rows`; the other fields are for the extractor's reports. */
export interface RowsFile {
  featureNames: string[];
  rows: Row[];
  excluded: unknown;
  games: number;
  clusters: number;
  perScenario: Record<string, unknown>;
  source: unknown;
}

/**
 * The seed prefix of the training and validation games (VEX-001). Rows of any other seed are refused, which keeps train and
 * validation disjoint from the test rows (seed prefix `gate`, the second R3 gate) by construction: the trainer takes no test
 * rows and never opens a test file (VAL-005).
 */
export const TRAIN_SEED_PREFIX = 'r4trn';

/**
 * The seed prefix of the test rows of the predictive gate (VAL-004 test split, VEX-002): the second R3 gate's games. `readTestRows`
 * refuses every other seed, so the gate never scores a training or validation row.
 */
export const TEST_SEED_PREFIX = 'gate';

/** A bad input of the trainer (a rows file, the config, an option): the CLI reports it as a usage error, exit code 2. */
export class ValueTrainInputError extends Error {}

export interface RowsFileInfo {
  path: string;
  /** sha256 of this file's bytes. */
  sha256: string;
  rows: number;
  games: number;
}

export interface TrainingData {
  rows: Row[];
  /**
   * sha256 (hex) of the canonical concatenation of the bytes of the rows files, in the order they were given (the files are
   * hashed as they are on disk, nothing is re-serialised, no separator is added). Another order gives another hash.
   */
  dataHash: string;
  files: RowsFileInfo[];
  /** Distinct game ids among all rows read. */
  games: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function label(r: Record<string, unknown>, at: string): string {
  const g = typeof r['game'] === 'string' ? r['game'] : '?';
  return `row (game ${g}, turn ${String(r['turn'])}) of ${at}`;
}

function checkRow(raw: unknown, index: number, path: string, prefix: string = TRAIN_SEED_PREFIX): Row {
  if (!isObject(raw)) throw new ValueTrainInputError(`${path}: rows[${index}] is not an object`);
  const where = label(raw, path);
  for (const k of ['scenario', 'game', 'seed', 'baseSeed'] as const) {
    if (typeof raw[k] !== 'string' || raw[k] === '') throw new ValueTrainInputError(`${where}: ${k} must be a non-empty string`);
  }
  if (typeof raw['mirror'] !== 'boolean') throw new ValueTrainInputError(`${where}: mirror must be a boolean`);
  if (typeof raw['turn'] !== 'number' || !Number.isInteger(raw['turn']) || raw['turn'] < 1) {
    throw new ValueTrainInputError(`${where}: turn must be a whole number of at least 1`);
  }
  if (typeof raw['attackerWon'] !== 'boolean') throw new ValueTrainInputError(`${where}: attackerWon must be a boolean, got ${JSON.stringify(raw['attackerWon'])}`);
  const seed = raw['seed'] as string;
  if (!seed.startsWith(prefix) || !(raw['baseSeed'] as string).startsWith(prefix)) {
    const bad = seed.startsWith(prefix) ? (raw['baseSeed'] as string) : seed;
    throw new ValueTrainInputError(
      prefix === TRAIN_SEED_PREFIX
        ? `${where}: seed "${bad}" does not start with ${prefix}: the trainer reads only the training games (VEX-001); test rows are never read by it (VAL-005)`
        : `${where}: seed "${bad}" does not start with ${prefix}: the predictive gate scores only the test rows, the games of the second R3 gate (VAL-004 test split, VEX-002)`,
    );
  }
  const f = raw['features'];
  if (!Array.isArray(f) || f.length !== VALUE_FEATURE_NAMES.length) {
    throw new ValueTrainInputError(`${where}: features must be an array of ${VALUE_FEATURE_NAMES.length} numbers, got ${Array.isArray(f) ? f.length : typeof f}`);
  }
  f.forEach((x, i) => {
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new ValueTrainInputError(`${where}: features[${i}] (${VALUE_FEATURE_NAMES[i]}) is not a finite number`);
    }
  });
  return raw as unknown as Row;
}

/** Throws unless `names` is exactly `VALUE_FEATURE_NAMES`, naming the first differing feature. */
function checkFeatureNames(names: unknown, path: string): void {
  if (!Array.isArray(names)) throw new ValueTrainInputError(`${path}: featureNames must be an array of names`);
  const n = Math.max(names.length, VALUE_FEATURE_NAMES.length);
  for (let i = 0; i < n; i++) {
    if (names[i] !== VALUE_FEATURE_NAMES[i]) {
      const got = names[i] === undefined ? 'missing' : `'${String(names[i])}'`;
      const want = VALUE_FEATURE_NAMES[i] === undefined ? 'no feature' : `'${VALUE_FEATURE_NAMES[i]}'`;
      throw new ValueTrainInputError(`${path}: featureNames differ from VALUE_FEATURE_NAMES: feature ${i} is ${got}, expected ${want}`);
    }
  }
}

/**
 * Reads the rows files of the extractor, in the order given, for training and validation. Refuses (naming the row or file,
 * nothing is skipped silently): a missing or unparsable file, `featureNames` that differ from `VALUE_FEATURE_NAMES`, a file
 * without rows, a row with a seed that does not start with `r4trn`, a non-finite feature, a features array of the wrong
 * length, an `attackerWon` that is not a boolean, a repeated (game, turn), and a game that appears in more than one file.
 */
export function readTrainingRows(paths: readonly string[]): TrainingData {
  if (paths.length === 0) throw new ValueTrainInputError('at least one rows file is required');
  const hash = createHash('sha256');
  const rows: Row[] = [];
  const files: RowsFileInfo[] = [];
  const gameFile = new Map<string, string>();
  const turnSeen = new Set<string>();
  for (const path of paths) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch (e) {
      throw new ValueTrainInputError(`${path}: cannot be read (${(e as Error).message})`);
    }
    let doc: unknown;
    try {
      doc = JSON.parse(bytes.toString('utf8'));
    } catch (e) {
      throw new ValueTrainInputError(`${path}: not valid JSON (${(e as Error).message})`);
    }
    if (!isObject(doc)) throw new ValueTrainInputError(`${path}: a rows file is an object { featureNames, rows, ... }`);
    checkFeatureNames(doc['featureNames'], path);
    const list = doc['rows'];
    if (!Array.isArray(list) || list.length === 0) throw new ValueTrainInputError(`${path}: the file has no rows`);
    const games = new Set<string>();
    list.forEach((raw, i) => {
      const row = checkRow(raw, i, path);
      const key = `${row.game}\u0000${row.turn}`;
      if (turnSeen.has(key)) throw new ValueTrainInputError(`${path}: duplicate row (game ${row.game}, turn ${row.turn})`);
      turnSeen.add(key);
      const earlier = gameFile.get(row.game);
      if (earlier !== undefined && earlier !== path) {
        throw new ValueTrainInputError(`${path}: game ${row.game} (turn ${row.turn}) is in more than one rows file (also in ${earlier})`);
      }
      gameFile.set(row.game, path);
      games.add(row.game);
      rows.push(row);
    });
    hash.update(bytes);
    files.push({ path, sha256: createHash('sha256').update(bytes).digest('hex'), rows: list.length, games: games.size });
  }
  return { rows, dataHash: hash.digest('hex'), files, games: gameFile.size };
}

export interface TestData {
  rows: Row[];
  file: RowsFileInfo;
  /** Distinct game ids. */
  games: number;
  /** Distinct (scenario, baseSeed) clusters. */
  clusters: number;
}

/**
 * Reads the test rows of the predictive gate (VEX-002): one rows file of the extractor over the second R3 gate's records. Refuses
 * (naming the row or file) what `readTrainingRows` refuses, except that every row's seed and baseSeed must start with `gate` (the
 * test split of VAL-004) instead of `r4trn`.
 */
export function readTestRows(path: string): TestData {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (e) {
    throw new ValueTrainInputError(`${path}: cannot be read (${(e as Error).message})`);
  }
  let doc: unknown;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new ValueTrainInputError(`${path}: not valid JSON (${(e as Error).message})`);
  }
  if (!isObject(doc)) throw new ValueTrainInputError(`${path}: a rows file is an object { featureNames, rows, ... }`);
  checkFeatureNames(doc['featureNames'], path);
  const list = doc['rows'];
  if (!Array.isArray(list) || list.length === 0) throw new ValueTrainInputError(`${path}: the file has no rows`);
  const seen = new Set<string>();
  const games = new Set<string>();
  const clusters = new Set<string>();
  const rows = list.map((raw, i) => {
    const row = checkRow(raw, i, path, TEST_SEED_PREFIX);
    const key = `${row.game}\u0000${row.turn}`;
    if (seen.has(key)) throw new ValueTrainInputError(`${path}: duplicate row (game ${row.game}, turn ${row.turn})`);
    seen.add(key);
    games.add(row.game);
    clusters.add(`${row.scenario}\u0000${row.baseSeed}`);
    return row;
  });
  return { rows, file: { path, sha256: createHash('sha256').update(bytes).digest('hex'), rows: rows.length, games: games.size }, games: games.size, clusters: clusters.size };
}
