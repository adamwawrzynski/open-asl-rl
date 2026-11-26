import { existsSync, readFileSync } from 'node:fs';
import { fingerprintOf } from '../play';
import { assertKnownBot } from '../tasks';
import type { Teacher } from './teacher';

/**
 * The experiment config of the imitation data play (R5, IME-001): `experiments/r5-imitation.json`. It freezes the TEACHER
 * (`teacher: { id, spec, reason, source }`, from `resolveTeacher`) before any training game is played, and states the size
 * of the data play: the seeds per scenario and the total core-second budget that the `--plan-only` estimate is checked against.
 *
 *   { "schema": 1, "teacher": { id, spec, reason, source }, "seedsPerScenario": 20, "budgetCoreSeconds": 90000, "enginePin": "<sha>" }
 */
export interface ImitationConfig {
  /** The file it was read from. */
  file: string;
  teacher: Teacher;
  /** Seeds per scenario of each group (attacker, defender); each seed is played plain and mirrored. */
  seedsPerScenario: number;
  /** The core-seconds the data play may cost: the estimate over it is refused. */
  budgetCoreSeconds: number;
  /** The engine commit the data play (and the extraction) runs at. */
  enginePin: string;
}

/** The bots that are the opponent of the data play or that decide nothing: none of them can be the teacher. */
const NOT_A_TEACHER: Readonly<Record<string, string>> = {
  heuristic2: 'the default Heuristic 2 is the opponent of the data play (the teacher seat is told apart from it by its bot id)',
  random: 'a random bot decides nothing to learn from',
  pass: 'a pass bot decides nothing to learn from',
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Refuses a teacher that cannot play the data: an unknown bot, a spec of another bot id, the opponent, `random` or `pass`. */
export function assertTeacherUsable(teacher: Teacher, where: string): void {
  const why = NOT_A_TEACHER[teacher.id];
  if (why !== undefined) throw new Error(`${where}: "${teacher.id}" cannot be the teacher: ${why}`);
  assertKnownBot(teacher.spec);
  const print = fingerprintOf(teacher.spec, undefined);
  const id = print.slice(0, print.indexOf('@'));
  if (id !== teacher.id) throw new Error(`${where}: the teacher spec ${teacher.spec} is the bot "${id}", not "${teacher.id}": the teacher id must be the bot id of the spec (the extractor finds the teacher's seat by it)`);
}

/** Reads and checks the data-play config; every refusal names the file and the field. */
export function loadImitationConfig(path: string): ImitationConfig {
  if (!existsSync(path)) throw new Error(`the experiment config ${path} does not exist: freeze the teacher and the data budget there first (IME-001)`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`the experiment config ${path} is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(raw)) throw new Error(`the experiment config ${path} is not a JSON object`);
  if (raw['schema'] !== 1) throw new Error(`the experiment config ${path}: schema must be 1, got ${JSON.stringify(raw['schema'] ?? null)}`);
  const t = raw['teacher'];
  if (t === undefined || t === null) throw new Error(`the experiment config ${path} has no "teacher": the teacher must be frozen there, with id, spec, reason and source, before any training game is played (IME-001)`);
  if (!isObject(t)) throw new Error(`the experiment config ${path}: "teacher" is not an object { id, spec, reason, source }`);
  for (const f of ['id', 'spec', 'reason', 'source'] as const) {
    if (typeof t[f] !== 'string' || t[f].length === 0) throw new Error(`the experiment config ${path}: teacher.${f} is missing or not a non-empty string (IME-001)`);
  }
  const teacher: Teacher = { id: t['id'] as string, spec: t['spec'] as string, reason: t['reason'] as string, source: t['source'] as string };
  const seeds = raw['seedsPerScenario'];
  if (typeof seeds !== 'number' || !Number.isInteger(seeds) || seeds < 1) throw new Error(`the experiment config ${path}: seedsPerScenario must be a whole number of at least 1, got ${JSON.stringify(seeds ?? null)}`);
  const budget = raw['budgetCoreSeconds'];
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget <= 0) throw new Error(`the experiment config ${path}: budgetCoreSeconds must be a positive number of core-seconds, got ${JSON.stringify(budget ?? null)}`);
  const pin = raw['enginePin'];
  if (typeof pin !== 'string' || !/^[0-9a-f]{7,40}$/.test(pin)) throw new Error(`the experiment config ${path}: enginePin must be a git commit (7 to 40 lowercase hex characters): the data play and the extraction run at one engine commit`);
  assertTeacherUsable(teacher, `the experiment config ${path}`);
  return { file: path, teacher, seedsPerScenario: seeds, budgetCoreSeconds: budget, enginePin: pin };
}
