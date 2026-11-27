import { readFileSync } from 'node:fs';
import { hashValue } from '@asl/engine';
import { assertPpoPrefix } from '../seedPrefixes';

/** A bad configuration, directory or invocation of the training driver (PPO-005): refused before any game, with exit code 2. */
export class PpoTrainRefusal extends Error {}

const refuse = (message: string): never => {
  throw new PpoTrainRefusal(message);
};

/** The hyperparameters of the trainer (PPO-004), as the trainer's own configuration keys. */
export interface PpoHyper {
  gamma: number;
  lambda: number;
  epsilon: number;
  entropyCoef: number;
  valueCoef: number;
  lr: number;
  epochs: number;
  minibatch: number;
  gradClip: number;
  seed: number;
  threads: number;
  network: { valueHidden: number[] };
}

export type PpoInitialModel = { path: string; sha256: string } | { scratch: true; normalisationFrom: string };

/**
 * `experiments/r6-ppo-<cell>.json` (PPO-005), resolved: the defaults are filled in, so two files that differ only by a default written out hash alike. Frozen BEFORE the first iteration and hashed
 * (`ppoConfigHash`). Paths (`initialModel.path`, `initialModel.normalisationFrom`) are kept as spelled; the driver resolves them against the working directory.
 */
export interface PpoConfig {
  scenarioId: string;
  side: string;
  /** The opponent's bot spec: it plays every other side. */
  opponent: string;
  initialModel: PpoInitialModel;
  hyper: PpoHyper;
  /** Episodes per iteration: even, played as mirrored seed pairs. */
  gamesPerIteration: number;
  iterations: number;
  selectEvery: number;
  /** Games of one selection evaluation: even (half as many seed clusters, each with its mirror). */
  selectGames: number;
  /** Games of the acceptance (played by `arena validate --mode ppo`, not by the loop): even. */
  acceptGames: number;
  seedPrefixes: { train: string; select: string; accept: string };
  workers: number;
  enginePin: string;
  keepRollouts: boolean;
  mlflow: boolean;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

function object(v: unknown, what: string): Obj {
  if (!isObj(v)) return refuse(`${what} must be an object`);
  return v as Obj;
}

function noUnknown(o: Obj, known: readonly string[], what: string): void {
  for (const k of Object.keys(o)) if (!known.includes(k)) refuse(`unknown key "${k}" in ${what} (known: ${known.join(', ')})`);
}

function need(o: Obj, key: string, what: string): unknown {
  if (!Object.hasOwn(o, key) || o[key] === undefined) return refuse(`${what === 'the configuration' ? '' : `${what}.`}${key} is required`);
  return o[key];
}

const label = (what: string, key: string): string => (what === 'the configuration' ? key : `${what}.${key}`);

function str(o: Obj, key: string, what: string): string {
  const v = need(o, key, what);
  if (typeof v !== 'string' || v.length === 0) return refuse(`${label(what, key)} must be a non-empty string`);
  return v;
}

function num(o: Obj, key: string, what: string, ok: (n: number) => boolean, expected: string, integer = false): number {
  const v = need(o, key, what);
  if (typeof v !== 'number' || !Number.isFinite(v) || (integer && !Number.isSafeInteger(v)) || !ok(v)) return refuse(`${label(what, key)} must be ${integer ? 'an integer ' : 'a number '}${expected}, got ${JSON.stringify(v)}`);
  return v;
}

function bool(o: Obj, key: string, fallback: boolean): boolean {
  if (!Object.hasOwn(o, key) || o[key] === undefined) return fallback;
  if (typeof o[key] !== 'boolean') return refuse(`${key} must be true or false, got ${JSON.stringify(o[key])}`);
  return o[key] as boolean;
}

const evenGames = (o: Obj, key: string): number => num(o, key, 'the configuration', (n) => n >= 2 && n % 2 === 0, 'that is even and at least 2 (mirrored seed pairs)', true);

const TOP_KEYS = ['scenarioId', 'side', 'opponent', 'initialModel', 'hyper', 'gamesPerIteration', 'iterations', 'selectEvery', 'selectGames', 'acceptGames', 'seedPrefixes', 'workers', 'enginePin', 'keepRollouts', 'mlflow'] as const;
const HYPER_KEYS = ['gamma', 'lambda', 'epsilon', 'entropyCoef', 'valueCoef', 'lr', 'epochs', 'minibatch', 'gradClip', 'seed', 'threads', 'network'] as const;

function parseHyper(v: unknown): PpoHyper {
  const h = object(v, 'hyper');
  noUnknown(h, HYPER_KEYS, 'hyper');
  const network = Object.hasOwn(h, 'network') ? object(h['network'], 'hyper.network') : {};
  noUnknown(network, ['valueHidden'], 'hyper.network');
  let valueHidden = [32];
  if (Object.hasOwn(network, 'valueHidden')) {
    const vh = network['valueHidden'];
    if (!Array.isArray(vh) || vh.length === 0 || !vh.every((x) => typeof x === 'number' && Number.isSafeInteger(x) && x > 0)) refuse('hyper.network.valueHidden must be a non-empty list of positive integers');
    valueHidden = [...(vh as number[])];
  }
  return {
    gamma: num(h, 'gamma', 'hyper', (n) => n > 0 && n <= 1, 'in (0, 1]'),
    lambda: num(h, 'lambda', 'hyper', (n) => n >= 0 && n <= 1, 'in [0, 1]'),
    epsilon: num(h, 'epsilon', 'hyper', (n) => n > 0 && n < 1, 'in (0, 1)'),
    entropyCoef: num(h, 'entropyCoef', 'hyper', (n) => n >= 0, 'that is not negative'),
    valueCoef: num(h, 'valueCoef', 'hyper', (n) => n >= 0, 'that is not negative'),
    lr: num(h, 'lr', 'hyper', (n) => n > 0, 'above 0'),
    epochs: num(h, 'epochs', 'hyper', (n) => n >= 1, 'of at least 1', true),
    minibatch: num(h, 'minibatch', 'hyper', (n) => n >= 1, 'of at least 1', true),
    gradClip: num(h, 'gradClip', 'hyper', (n) => n > 0, 'above 0'),
    seed: num(h, 'seed', 'hyper', (n) => n >= 0, 'that is not negative', true),
    threads: Object.hasOwn(h, 'threads') ? num(h, 'threads', 'hyper', (n) => n >= 1, 'of at least 1', true) : 1,
    network: { valueHidden },
  };
}

function parseInitialModel(v: unknown): PpoInitialModel {
  const m = object(v, 'initialModel');
  if (Object.hasOwn(m, 'scratch')) {
    if (m['scratch'] !== true) return refuse('initialModel.scratch must be true (or leave it out and give path and sha256)');
    noUnknown(m, ['scratch', 'normalisationFrom'], 'initialModel');
    return { scratch: true, normalisationFrom: str(m, 'normalisationFrom', 'initialModel') };
  }
  noUnknown(m, ['path', 'sha256'], 'initialModel');
  const sha = str(m, 'sha256', 'initialModel');
  if (!/^[0-9a-f]{64}$/.test(sha)) refuse(`initialModel.sha256 must be 64 lowercase hex digits, got ${JSON.stringify(sha)}`);
  return { path: str(m, 'path', 'initialModel'), sha256: sha };
}

/**
 * Validates a parsed configuration and returns it resolved. Refuses (`PpoTrainRefusal`) every unknown key, a missing required key, a value out of range, and a seed prefix that is not its
 * command's family: the training prefix must be `r6trn*` (the selection and acceptance families go to their own commands), the selection prefix `r6sel*`, the acceptance prefix `r6acc*`.
 */
export function parsePpoConfig(raw: unknown): PpoConfig {
  const o = object(raw, 'the configuration');
  noUnknown(o, TOP_KEYS, 'the configuration');
  const prefixes = object(need(o, 'seedPrefixes', 'the configuration'), 'seedPrefixes');
  noUnknown(prefixes, ['train', 'select', 'accept'], 'seedPrefixes');
  const seedPrefixes = { train: str(prefixes, 'train', 'seedPrefixes'), select: str(prefixes, 'select', 'seedPrefixes'), accept: str(prefixes, 'accept', 'seedPrefixes') };
  for (const [key, command] of [
    ['train', 'ppo-train'],
    ['select', 'ppo-select'],
    ['accept', 'validate-ppo'],
  ] as const) {
    try {
      assertPpoPrefix(seedPrefixes[key], command);
    } catch (e) {
      refuse(`seedPrefixes.${key}: ${(e as Error).message}`);
    }
  }
  const scenarioId = str(o, 'scenarioId', 'the configuration');
  const side = str(o, 'side', 'the configuration');
  const opponent = str(o, 'opponent', 'the configuration');
  const initialModel = parseInitialModel(need(o, 'initialModel', 'the configuration'));
  const hyper = parseHyper(need(o, 'hyper', 'the configuration'));
  const iterations = num(o, 'iterations', 'the configuration', (n) => n >= 1, 'of at least 1', true);
  const selectEvery = num(o, 'selectEvery', 'the configuration', (n) => n >= 1, 'of at least 1', true);
  if (iterations % selectEvery !== 0) refuse(`iterations (${iterations}) must be a multiple of selectEvery (${selectEvery}): otherwise the final model is never evaluated by the selection`);
  return {
    scenarioId,
    side,
    opponent,
    initialModel,
    hyper,
    gamesPerIteration: evenGames(o, 'gamesPerIteration'),
    iterations,
    selectEvery,
    selectGames: evenGames(o, 'selectGames'),
    acceptGames: evenGames(o, 'acceptGames'),
    seedPrefixes,
    workers: num(o, 'workers', 'the configuration', (n) => n >= 1, 'of at least 1', true),
    enginePin: str(o, 'enginePin', 'the configuration'),
    keepRollouts: bool(o, 'keepRollouts', false),
    mlflow: bool(o, 'mlflow', false),
  };
}

/** The hash of a resolved configuration: sha256 of its canonical JSON (keys sorted), defaults included. */
export function ppoConfigHash(config: PpoConfig): string {
  return hashValue(config);
}

/** Reads and validates a configuration file; `text` is the file verbatim (the run directory keeps it as `config.json`). */
export function loadPpoConfig(path: string): { config: PpoConfig; hash: string; text: string } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    return refuse(`the configuration ${path} cannot be read: ${(e as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return refuse(`the configuration ${path} is not JSON: ${(e as Error).message}`);
  }
  const config = parsePpoConfig(raw);
  return { config, hash: ppoConfigHash(config), text };
}
