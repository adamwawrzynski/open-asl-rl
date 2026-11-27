import type { Engine, GameState, SideId } from '@asl/engine';
import { observeVictory, type VictoryObservation } from '@asl/rules';

/** `current / required` of the first metric of an observation, in [0, 1]; undefined when it has no metric (an `all` / `any`). As `metricFraction` of schema 2: nothing required counts as done, a hidden requirement as no progress. */
function metricFraction(o: VictoryObservation): number | undefined {
  const m = o.metrics[0];
  if (!m) return undefined;
  if (m.required === null) return 0;
  if (m.required <= 0) return 1;
  const r = m.current / m.required;
  return Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0;
}

/**
 * The shaping potential of PPO-002: `victoryFrac` of `side`, computed on the FULL game state (not a redacted view): the mean over the
 * observations of `side`'s victory conditions (those nested in `all` / `any` included) of `min(1, current / required)` of their first
 * metric. The potential of a terminal state (one with a result) is 0, the potential of the absorbing state, so the shaping telescopes.
 * A scenario the rules cannot observe (a `custom` condition) has potential 0 throughout.
 */
export function phi(engine: Engine, state: GameState, side: SideId): number {
  if (state.result) return 0;
  let observations: VictoryObservation[];
  try {
    observations = observeVictory(engine.env(state));
  } catch (e) {
    if (/No victory observation adapter for custom module/.test(e instanceof Error ? e.message : '')) return 0;
    throw e;
  }
  const ratios: number[] = [];
  const walk = (o: VictoryObservation): void => {
    const r = o.side === side ? metricFraction(o) : undefined;
    if (r !== undefined) ratios.push(r);
    o.children.forEach(walk);
  };
  observations.forEach(walk);
  return ratios.length > 0 ? ratios.reduce((s, x) => s + x, 0) / ratios.length : 0;
}
