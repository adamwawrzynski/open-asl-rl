import type { SideId } from '@asl/engine';
import type { ScenarioDef } from '@asl/rules';

/**
 * The side whose victory conditions drive the scenario: the side of the first victory condition that names one, else
 * the scenario's first side to move. (The fork's test harness has the same rule in `attackerOf`, which is not exported.)
 */
export function attackerOfScenario(sc: ScenarioDef): SideId {
  for (const v of sc.victory) {
    if ('side' in v && typeof v.side === 'string') return v.side;
  }
  return sc.firstSide;
}
