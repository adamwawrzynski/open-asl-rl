/**
 * The separability ceiling (R5b, IMF-004): pure parts. For every decision the oracle picks uniformly at random among the candidates whose (action type
 * index, numeric vector) is IDENTICAL to the recorded one, so it agrees with the teacher with probability `1 / k` where `k` is the number of such
 * candidates (the recorded one included); the ceiling is the mean of that over decisions, overall and per action type (the type of the recorded action) for
 * the types with at least `minTypeDecisions` (100) decisions. It is the best top-1 any scorer that sees only the candidate's features can reach on those
 * decisions. A passing ceiling is a NECESSARY condition only: a feature that merely memorises a position also raises it (IMF-004, design D5).
 *
 * The values are the float32 numbers as stored in the dataset, compared exactly (`===`).
 */

/** The thresholds of IMF-004, fixed before the result is known: the ceiling over all decisions of the VALIDATION split and the one of `move.step` there. */
export const CEILING_MIN_OVERALL = 0.9;
export const CEILING_MIN_MOVE_STEP = 0.85;
/** An action type is listed (and judged) when it has at least this many decisions. */
export const CEILING_MIN_TYPE_DECISIONS = 100;
export const CEILING_MOVE_STEP_TYPE = 'move.step';

export interface CeilingThresholds {
  overall: number;
  moveStep: number;
  minTypeDecisions: number;
}

export const CEILING_THRESHOLDS: Readonly<CeilingThresholds> = Object.freeze({ overall: CEILING_MIN_OVERALL, moveStep: CEILING_MIN_MOVE_STEP, minTypeDecisions: CEILING_MIN_TYPE_DECISIONS });

export interface CeilingCandidate {
  typeIndex: number;
  numeric: readonly number[];
}

function identical(a: CeilingCandidate, b: CeilingCandidate): boolean {
  if (a.typeIndex !== b.typeIndex || a.numeric.length !== b.numeric.length) return false;
  for (let i = 0; i < a.numeric.length; i++) if (a.numeric[i] !== b.numeric[i]) return false;
  return true;
}

/** The number of candidates identical to the recorded one, the recorded one included (at least 1). */
export function identicalToChosen(candidates: readonly CeilingCandidate[], chosen: number): number {
  const c = candidates[chosen];
  if (!Number.isInteger(chosen) || c === undefined) throw new RangeError(`chosen ${chosen} is not an index of the ${candidates.length} candidates`);
  let k = 1;
  for (let i = 0; i < candidates.length; i++) if (i !== chosen && identical(candidates[i]!, c)) k++;
  return k;
}

/** The ceiling of one decision: `1 / (the number of candidates identical to the recorded one)`. */
export function decisionCeiling(candidates: readonly CeilingCandidate[], chosen: number): number {
  return 1 / identicalToChosen(candidates, chosen);
}

export interface TypeCeiling {
  actionType: string;
  decisions: number;
  ceiling: number;
}

export interface CeilingStats {
  decisions: number;
  /** The mean ceiling over all decisions; null when there is none. */
  ceiling: number | null;
  /** The action types with at least `minTypeDecisions` decisions, by name. */
  perActionType: TypeCeiling[];
  /** The types below the minimum: how many, and how many decisions they hold (they are in the overall ceiling). */
  unlisted: { types: number; decisions: number };
  minTypeDecisions: number;
}

/** Accumulates the ceilings of decisions one by one (a dataset is never held in memory). */
export class CeilingAccumulator {
  private decisions = 0;
  private sum = 0;
  private readonly byType = new Map<string, { decisions: number; sum: number }>();

  /** Adds one decision: its candidates, the recorded index and the name of the recorded action's type. */
  add(candidates: readonly CeilingCandidate[], chosen: number, actionType: string): void {
    const c = decisionCeiling(candidates, chosen);
    this.decisions++;
    this.sum += c;
    const t = this.byType.get(actionType) ?? { decisions: 0, sum: 0 };
    t.decisions++;
    t.sum += c;
    this.byType.set(actionType, t);
  }

  result(minTypeDecisions: number): CeilingStats {
    const names = [...this.byType.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const perActionType: TypeCeiling[] = [];
    const unlisted = { types: 0, decisions: 0 };
    for (const actionType of names) {
      const t = this.byType.get(actionType)!;
      if (t.decisions >= minTypeDecisions) perActionType.push({ actionType, decisions: t.decisions, ceiling: t.sum / t.decisions });
      else {
        unlisted.types++;
        unlisted.decisions += t.decisions;
      }
    }
    return { decisions: this.decisions, ceiling: this.decisions === 0 ? null : this.sum / this.decisions, perActionType, unlisted, minTypeDecisions };
  }
}

export interface CeilingCondition {
  id: 'overall' | 'move.step';
  description: string;
  value: number | null;
  threshold: number;
  pass: boolean;
  /** Why it failed (empty when it passed). */
  reason: string;
}

const f4 = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(4));
const f2 = (x: number): string => x.toFixed(2);

/**
 * The stop conditions of IMF-004 on the ceilings of the VALIDATION split: the ceiling over all decisions is not below `overall` and the ceiling of `move.step`
 * is not below `moveStep`. A `move.step` that is not listed (fewer than `minTypeDecisions` decisions) cannot be judged and counts as a failed condition.
 */
export function evaluateCeilingConditions(stats: CeilingStats, t: CeilingThresholds): CeilingCondition[] {
  const overallOk = stats.ceiling !== null && !(stats.ceiling < t.overall);
  const overall: CeilingCondition = {
    id: 'overall',
    description: 'the ceiling over all decisions of the validation split',
    value: stats.ceiling,
    threshold: t.overall,
    pass: overallOk,
    reason: overallOk ? '' : stats.ceiling === null ? 'the ceiling over all decisions of the validation split cannot be computed: there is no decision' : `the ceiling over all decisions of the validation split is ${f4(stats.ceiling)}, below the threshold ${f2(t.overall)}`,
  };
  const step = stats.perActionType.find((x) => x.actionType === CEILING_MOVE_STEP_TYPE);
  const stepOk = step !== undefined && !(step.ceiling < t.moveStep);
  const move: CeilingCondition = {
    id: 'move.step',
    description: 'the ceiling of move.step on the validation split',
    value: step?.ceiling ?? null,
    threshold: t.moveStep,
    pass: stepOk,
    reason: stepOk
      ? ''
      : step === undefined
        ? `the ceiling of ${CEILING_MOVE_STEP_TYPE} on the validation split cannot be evaluated: it has fewer than ${t.minTypeDecisions} decisions (a type below ${t.minTypeDecisions} is not listed), so the threshold ${f2(t.moveStep)} cannot be judged`
        : `the ceiling of ${CEILING_MOVE_STEP_TYPE} on the validation split is ${f4(step.ceiling)}, below the threshold ${f2(t.moveStep)}`,
  };
  return [overall, move];
}

/** The markdown table lines of the per-type ceilings. */
export function ceilingTable(stats: CeilingStats): string[] {
  const L = ['| action type | decisions | ceiling |', '|---|---:|---:|'];
  for (const t of stats.perActionType) L.push(`| ${t.actionType} | ${t.decisions} | ${f4(t.ceiling)} |`);
  if (stats.perActionType.length === 0) L.push(`| (no type has ${stats.minTypeDecisions} decisions) | | |`);
  return L;
}

/** The note on the types that are not listed. */
export function ceilingUnlistedNote(stats: CeilingStats): string {
  return `Action types with fewer than ${stats.minTypeDecisions} decisions are not listed (${stats.unlisted.types} type${stats.unlisted.types === 1 ? '' : 's'}, ${stats.unlisted.decisions} decisions); they are in the overall ceiling.`;
}

/** What the ceiling means, in the words of IMF-004 (used by the command's report and the gate's section). */
export const CEILING_EXPLANATION =
  'The separability ceiling is the expected top-1 agreement with the teacher of an oracle that, for every decision, picks uniformly at random among the candidates whose (action type index, numeric vector) is identical to the recorded one: `1 / k` for a decision in which `k` candidates (the recorded one included) are identical, averaged over decisions. No scorer of these features can exceed it. It is a necessary condition for the features and not evidence of strength: a feature that only memorises a position also raises it (IMF-004).';
