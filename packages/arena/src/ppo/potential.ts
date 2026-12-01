import type { Engine, GameState, SideId } from '@asl/engine';
import { observeVictory, statics, type VictoryCondition, type VictoryMetric, type VictoryObservation } from '@asl/rules';

/**
 * The progress of one metric toward the side's victory, in [0, 1], RESPECTING its comparison (PPO-002): for `>=` / `>` it is `min(1, current / required)` (1 when nothing is required); for `<=` / `<`
 * it is `1 - min(1, current / required)` when something is allowed, and `1 / (1 + current)` when nothing is (the progress falls as the quantity that must stay low grows). A hidden requirement
 * (`required` null) is no progress.
 */
export function leafProgress(m: VictoryMetric): number {
  if (m.required === null) return 0;
  const current = Math.max(0, m.current);
  if (m.comparison === '>=' || m.comparison === '>') {
    if (m.required <= 0) return 1;
    return Math.min(1, current / m.required);
  }
  if (m.required <= 0) return 1 / (1 + current);
  return 1 - Math.min(1, current / m.required);
}

const mean = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

/** The progress of a condition: `all` is the mean of its children, `any` their maximum, a leaf the progress of its first metric (0 without one, and 0 for an empty `all` / `any`). */
export function conditionProgress(o: VictoryObservation): number {
  const kind = o.condition.kind;
  if (kind === 'all' || kind === 'any') {
    if (o.children.length === 0) return 0;
    const children = o.children.map(conditionProgress);
    return kind === 'all' ? mean(children) : Math.max(...children);
  }
  const m = o.metrics[0];
  return m ? leafProgress(m) : 0;
}

/** Whether a condition, or one nested in it, is a `custom` one, which the rules cannot observe. */
const hasCustom = (vc: VictoryCondition): boolean => vc.kind === 'custom' || ((vc.kind === 'all' || vc.kind === 'any') && vc.of.some(hasCustom));
const observesCustom = (o: VictoryObservation): boolean => hasCustom(o.condition) || o.children.some(observesCustom);

/**
 * The shaping potential of `side` from the victory observations of a state (PPO-002), pure: a side with conditions of its own has the mean progress of its top-level conditions; a side with none
 * (it wins when the other side fails) has `1 - Phi_other`, `Phi_other` the mean progress of the sides that do have conditions; 0 when no side has a condition, and 0 for every side when a
 * condition is `custom`.
 */
export function potentialOf(observations: readonly VictoryObservation[], side: SideId): number {
  if (observations.some(observesCustom)) return 0;
  const progressOf = (s: SideId): number => mean(observations.filter((o) => o.side === s).map(conditionProgress));
  const sides = [...new Set(observations.map((o) => o.side))];
  if (sides.includes(side)) return progressOf(side);
  if (sides.length === 0) return 0;
  return 1 - mean(sides.map(progressOf));
}

/**
 * The shaping potential of PPO-002 on the FULL game state (not a redacted view): `potentialOf` over `observeVictory`. It points toward winning (a casualty of a side that must keep its losses low
 * lowers it, an objective held raises it) and is not identically 0 for a side without conditions. It is NOT the schema 2 feature `victoryFrac` (a model input with its own, direction-blind
 * definition). The potential of a terminal state (one with a result) is 0, the potential of the absorbing state, so the shaping telescopes. A scenario the rules cannot observe (a `custom`
 * condition) has potential 0 throughout.
 */
export function phi(engine: Engine, state: GameState, side: SideId): number {
  if (state.result) return 0;
  const env = engine.env(state);
  if (statics(env).scenario.victory.some(hasCustom)) return 0;
  return potentialOf(observeVictory(env), side);
}
