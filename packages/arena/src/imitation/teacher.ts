import { existsSync, readFileSync } from 'node:fs';
import { findBot } from '@asl/bots';
import { loadSearchConfig } from '../validate/search-run';
import { encodeVariant } from '../variant';

/**
 * The teacher of the imitation experiment (R5, IME-001): who plays the training games and whose decisions the student
 * learns. The rule is the one of the spec: if the R3 verdict of SEA-004 is `accepted`, the teacher is `mcts2` at the primary
 * budget of `experiments/r3-search.json` (the `source` names the validation record); otherwise it is the registered Heuristic 2
 * variant with the best attacker win rate in the committed R2 leaderboard (the `source` names that leaderboard). The result is
 * what the controller freezes under `teacher` in `experiments/r5-imitation.json` BEFORE any training game is played.
 */
export interface Teacher {
  /** The bot id of the teacher's seat in the records (`mcts2`, `heuristic2-t0`). */
  id: string;
  /** The arena bot spec the data play puts on the teacher's seat. */
  spec: string;
  /** Why this teacher, in a sentence. */
  reason: string;
  /** Where the decision comes from: the R3 validation record, or the leaderboard. */
  source: string;
}

/** A registered Heuristic 2 variant and its attacker win rate in the R2 leaderboard (null: the rate is not known here). */
export interface H2Variant {
  id: string;
  attackerWinRate: number | null;
}

export interface H2Leaderboard {
  /** Names the leaderboard the ranking comes from (printed in the teacher's `source`). */
  source: string;
  variants: H2Variant[];
}

/**
 * The ranking used when none is given. The R2 leaderboard numbers are not in this repository (they are in the controller's
 * `experiments/` notes), so the rates are unknown (`null`) and the list holds the one tuned variant that exists in the registry
 * at the engine pin: `heuristic2-t0`, the best attacker of the R2 tuning. A real leaderboard is passed with `--h2-leaderboard`.
 */
export const DEFAULT_H2_LEADERBOARD: H2Leaderboard = {
  source: 'the R2 tuning leaderboard (experiments/M1-r2b-*.md of the engine repository): heuristic2-t0 is the registered tuned Heuristic 2 variant with the best attacker win rate',
  variants: [{ id: 'heuristic2-t0', attackerWinRate: null }],
};

export interface TeacherInputs {
  /** `experiments/r3-search.json`: read only when the verdict is `accepted` (it names the primary budget). */
  r3Config: string;
  /** The `validation.json` of the R3 search validation (`arena validate --mode search`): the verdict of SEA-004. */
  r3Validation?: string;
  /** The ranking of the Heuristic 2 variants for the fall-back; default `DEFAULT_H2_LEADERBOARD`. */
  h2Leaderboard?: H2Leaderboard;
  /** Whether a bot id is in the registry of the engine; default asks the registry. */
  isRegistered?: (id: string) => boolean;
}

interface Verdict {
  accepted: boolean;
  verdict: string;
  budget: number;
  runId: string | null;
}

/** Reads the verdict of an R3 validation file: null when there is none (no file, or an exploratory-only file); throws on a file that is not a search validation. */
function readVerdict(path: string): Verdict | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`the R3 verdict file ${path} is not valid JSON: ${(e as Error).message}`);
  }
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || o['mode'] !== 'search') throw new Error(`the R3 verdict file ${path} is not the result of a search validation (mode "search")`);
  const c = o['candidate'] as Record<string, unknown> | null | undefined;
  if (c === null || c === undefined) return null;
  if (typeof c['accepted'] !== 'boolean' || typeof c['budget'] !== 'number' || typeof c['verdict'] !== 'string') {
    throw new Error(`the R3 verdict file ${path} has a candidate without accepted, verdict and budget`);
  }
  const run = o['run'] as Record<string, unknown> | undefined;
  return { accepted: c['accepted'], verdict: c['verdict'], budget: c['budget'], runId: typeof run?.['id'] === 'string' ? run['id'] : null };
}

const isH2Variant = (id: string): boolean => id.startsWith('heuristic2-');

/** The first of the best-rated entries (a null rate ranks below every number; ties go to the earlier entry). */
function bestVariant(lb: H2Leaderboard, isRegistered: (id: string) => boolean): H2Variant {
  let best: H2Variant | null = null;
  for (const v of lb.variants) {
    if (!isH2Variant(v.id) || !isRegistered(v.id)) continue;
    if (best === null || (v.attackerWinRate ?? -Infinity) > (best.attackerWinRate ?? -Infinity)) best = v;
  }
  if (best === null) throw new Error(`no registered Heuristic 2 variant in the leaderboard (${lb.variants.map((v) => v.id).join(', ') || 'empty'}): there is no teacher`);
  return best;
}

/**
 * Resolves the teacher (IME-001). An `accepted` R3 verdict gives `mcts2` at the primary budget of `r3Config`; a verdict that is
 * not accepted, or no verdict at all, gives the best registered Heuristic 2 variant of the leaderboard. A verdict file that
 * exists but cannot be read as a search validation, an accepted verdict at another budget than the config's primary budget,
 * and an unusable R3 config are refused: a teacher is never chosen by a silent fall-back from a broken input.
 */
export function resolveTeacher(inputs: TeacherInputs): Teacher {
  const verdict = inputs.r3Validation === undefined ? null : readVerdict(inputs.r3Validation);
  if (verdict?.accepted === true) {
    const config = loadSearchConfig(inputs.r3Config);
    if (verdict.budget !== config.primaryBudget) {
      throw new Error(`the R3 verdict ${inputs.r3Validation} was reached at ${verdict.budget} simulations, but the primary budget of ${inputs.r3Config} is ${config.primaryBudget}: the verdict does not describe the teacher`);
    }
    return {
      id: 'mcts2',
      spec: encodeVariant('mcts2', { sims: config.primaryBudget }),
      reason: `mcts2 at the primary budget ${config.primaryBudget} simulations: the R3 verdict of SEA-004 is accepted`,
      source: `R3 accepted verdict: ${inputs.r3Validation}${verdict.runId !== null ? ` (run ${verdict.runId})` : ''}, primary budget of ${inputs.r3Config}`,
    };
  }
  const lb = inputs.h2Leaderboard ?? DEFAULT_H2_LEADERBOARD;
  const best = bestVariant(lb, inputs.isRegistered ?? ((id) => findBot(id) !== undefined));
  const why =
    verdict === null
      ? `no R3 verdict (${inputs.r3Validation === undefined ? 'none given' : `${inputs.r3Validation} has no candidate verdict`})`
      : `the R3 verdict is not accepted (${verdict.verdict})`;
  const rate = best.attackerWinRate === null ? 'attacker win rate not listed' : `attacker win rate ${best.attackerWinRate}`;
  return {
    id: best.id,
    spec: best.id,
    reason: `${best.id}, the best registered Heuristic 2 variant: ${why}`,
    source: `${lb.source} (${best.id}: ${rate})`,
  };
}

/** Reads a leaderboard file `{ source, variants: [{ id, attackerWinRate }] }` (the ranking of the Heuristic 2 variants); every refusal names the file. */
export function loadH2Leaderboard(path: string): H2Leaderboard {
  if (!existsSync(path)) throw new Error(`the leaderboard file ${path} does not exist`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`the leaderboard file ${path} is not valid JSON: ${(e as Error).message}`);
  }
  const o = raw as Record<string, unknown> | null;
  const variants = o?.['variants'];
  if (typeof o !== 'object' || o === null || typeof o['source'] !== 'string' || o['source'].length === 0 || !Array.isArray(variants)) {
    throw new Error(`the leaderboard file ${path} must be { "source": "<name of the leaderboard>", "variants": [{ "id", "attackerWinRate" }] }`);
  }
  const list = variants.map((v: unknown, i: number): H2Variant => {
    const e = v as Record<string, unknown> | null;
    if (typeof e !== 'object' || e === null || typeof e['id'] !== 'string' || !(typeof e['attackerWinRate'] === 'number' || e['attackerWinRate'] === null)) {
      throw new Error(`the leaderboard file ${path}: variants[${i}] is not { id: string, attackerWinRate: number | null }`);
    }
    return { id: e['id'], attackerWinRate: e['attackerWinRate'] as number | null };
  });
  return { source: o['source'], variants: list };
}
