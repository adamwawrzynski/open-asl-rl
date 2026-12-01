import type { OpponentRole } from '../gauntlet';
import { assertPrefixOwnedBy } from '../seedPrefixes';

/**
 * The evaluation config of the tuner: which scenarios a candidate is scored on, against which opponents, and how the
 * games are seeded and limited. The committed Stage A values are in `experiments/tune/stageA.config.json`.
 */

/** The rated scenarios minus the held-out ones minus the long canary `sk-s28`: the 20 a candidate may be trained on. */
export const TRAIN_SCENARIOS: readonly string[] = [
  'demo-armor', 'demo-crossroads', 'demo-gun-line', 'demo-jungle', 'demo-pacific', 'lma-2', 'lma-4', 'lma-6', 'lma-7', 'lma-8', 'lma-9',
  'sk-s7', 'sk-s8', 'sk-s17', 'sk-s18', 'sk-s19', 'sk-s29', 'sk-s30', 'sk-s31', 'sk-s33',
];

/** Scenarios the search never sees: they only judge a tuned vector (TUN-007 V4). */
export const HELD_OUT_SCENARIOS: readonly string[] = ['sk-s34', 'sk-s36', 'lma-10', 'sk-s35'];

/** Playable scenarios that are not rated at all. */
export const EXCLUDED_SCENARIOS: readonly string[] = ['lma-5', 'sk-s32'];

export interface EvalOpponent {
  /** Bot spec of the opponent (a registry id or a variant spec). */
  spec: string;
  role: OpponentRole;
  /** Share of this opponent in the objective; the weights of a config sum to 1. */
  weight: number;
  /** Games per training scenario: half plain seeds, half their mirrors, so an even number. */
  gamesPerScenario: number;
}

export interface EvalConfig {
  /** The training scenarios: the default 20 or a subset of them. */
  train: string[];
  opponents: EvalOpponent[];
  /** The seed prefix of a generation: every candidate of the generation plays these seeds (common random numbers). */
  seedPrefix: (generation: number) => string;
  /** The text `seedPrefix` appends the generation to; the serialisable form of the function (`seedPrefix(g) = seedBase + g`). */
  seedBase: string;
  workers: number;
  /** Actions after which an unfinished game is stopped as capped. */
  maxSteps: number;
  /** Wall-clock limit per game, in milliseconds (the pool's watchdog). */
  taskTimeoutMs: number;
}

const DEFAULT_SEED_BASE = 'tune-g';

function seedPrefixOf(base: string): (generation: number) => string {
  return (generation) => base + generation;
}

/** The Stage A defaults of TUN-002; a fresh object every call. */
export function defaultEvalConfig(): EvalConfig {
  return {
    train: [...TRAIN_SCENARIOS],
    opponents: [
      { spec: 'heuristic2', role: 'defender', weight: 0.6, gamesPerScenario: 6 },
      { spec: 'pass', role: 'defender', weight: 0.4, gamesPerScenario: 4 },
    ],
    seedPrefix: seedPrefixOf(DEFAULT_SEED_BASE),
    seedBase: DEFAULT_SEED_BASE,
    workers: 6,
    maxSteps: 3000,
    taskTimeoutMs: 120000,
  };
}

const FIELDS = ['train', 'opponents', 'seedPrefix', 'workers', 'maxSteps', 'taskTimeoutMs'];
const OPPONENT_FIELDS = ['spec', 'role', 'weight', 'gamesPerScenario'];
/** Floating-point slack for "the weights sum to 1" (0.7 + 0.3 is not exactly 1). */
const WEIGHT_SUM_TOLERANCE = 1e-9;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function positiveInt(name: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error(`${name} must be a positive integer, got ${JSON.stringify(v)}`);
  return v;
}

function trainList(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new Error('train must be a non-empty list of scenario ids');
  const seen = new Set<string>();
  for (const id of v as unknown[]) {
    if (typeof id !== 'string') throw new Error(`train holds a non-string entry ${JSON.stringify(id)}`);
    if (HELD_OUT_SCENARIOS.includes(id)) throw new Error(`train contains "${id}", a held-out scenario`);
    if (EXCLUDED_SCENARIOS.includes(id)) throw new Error(`train contains "${id}", an excluded scenario (not rated)`);
    if (!TRAIN_SCENARIOS.includes(id)) throw new Error(`train contains "${id}", which is not one of the 20 training scenarios`);
    if (seen.has(id)) throw new Error(`train lists "${id}" twice`);
    seen.add(id);
  }
  return [...(v as string[])];
}

function opponentList(v: unknown): EvalOpponent[] {
  if (!Array.isArray(v) || v.length === 0) throw new Error('opponents must be a non-empty list');
  const out: EvalOpponent[] = [];
  for (const o of v as unknown[]) {
    if (!isRecord(o)) throw new Error('every opponent must be an object');
    const extra = Object.keys(o).filter((k) => !OPPONENT_FIELDS.includes(k));
    if (extra.length > 0) throw new Error(`opponent: unknown field ${extra.map((k) => `"${k}"`).join(', ')}`);
    const { spec, role, weight, gamesPerScenario } = o;
    if (typeof spec !== 'string' || spec.length === 0) throw new Error('every opponent needs a non-empty "spec"');
    if (role !== 'defender' && role !== 'attacker') throw new Error(`opponent "${spec}": role must be "defender" or "attacker", got ${JSON.stringify(role)}`);
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) throw new Error(`opponent "${spec}": weight must be a finite number >= 0, got ${JSON.stringify(weight)}`);
    const games = positiveInt(`opponent "${spec}": gamesPerScenario`, gamesPerScenario);
    if (games % 2 !== 0) throw new Error(`opponent "${spec}": gamesPerScenario must be even (plain and mirrored seeds), got ${games}`);
    if (out.some((x) => x.spec === spec)) throw new Error(`opponent "${spec}" is listed twice`);
    out.push({ spec, role, weight, gamesPerScenario: games });
  }
  const sum = out.reduce((s, o) => s + o.weight, 0);
  if (Math.abs(sum - 1) > WEIGHT_SUM_TOLERANCE) throw new Error(`opponent weights must sum to 1, they sum to ${sum}`);
  return out;
}

/**
 * Builds an evaluation config from its JSON (the parsed value or the text). Fields that are missing take the Stage A
 * defaults. Rejected: unknown fields; a training list with a held-out scenario, an excluded one or any scenario
 * outside the 20 (a subset is fine); opponent weights that do not sum to 1; game counts that are not positive even
 * integers; non-positive limits. In the JSON `seedPrefix` is the text the generation number is appended to.
 */
export function loadConfig(json: unknown): EvalConfig {
  const raw = typeof json === 'string' ? (JSON.parse(json) as unknown) : json;
  if (!isRecord(raw)) throw new Error('evaluation config must be a JSON object');
  const extra = Object.keys(raw).filter((k) => !FIELDS.includes(k));
  if (extra.length > 0) throw new Error(`evaluation config: unknown field ${extra.map((k) => `"${k}"`).join(', ')}`);
  const cfg = defaultEvalConfig();
  if (raw.train !== undefined) cfg.train = trainList(raw.train);
  if (raw.opponents !== undefined) cfg.opponents = opponentList(raw.opponents);
  if (raw.seedPrefix !== undefined) {
    if (typeof raw.seedPrefix !== 'string' || raw.seedPrefix.length === 0) throw new Error('seedPrefix must be a non-empty string');
    assertPrefixOwnedBy(raw.seedPrefix, 'tune'); // the R4 prefixes belong to other commands (VEX-001)
    cfg.seedBase = raw.seedPrefix;
    cfg.seedPrefix = seedPrefixOf(raw.seedPrefix);
  }
  if (raw.workers !== undefined) cfg.workers = positiveInt('workers', raw.workers);
  if (raw.maxSteps !== undefined) cfg.maxSteps = positiveInt('maxSteps', raw.maxSteps);
  if (raw.taskTimeoutMs !== undefined) cfg.taskTimeoutMs = positiveInt('taskTimeoutMs', raw.taskTimeoutMs);
  return cfg;
}
