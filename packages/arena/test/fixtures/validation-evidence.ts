import { HELD_OUT_SCENARIOS } from '../../src/tune/config';
import { RATED_SCENARIOS } from '../../src/validate/scenarios';
import type { ArmPair, CandidateEvidence, GameOutcome } from '../../src/validate/verdicts';

export interface ArmSpec {
  scenarios: readonly string[];
  /** Seeds per scenario; each is played plain and mirrored. */
  seeds: number;
  /** Games (in order) where only the candidate wins / only the default wins; all others are ties (alternating win and loss). */
  up?: number;
  down?: number;
  /** Per scenario: how many of the default's wins the candidate loses (the default wins every game), overriding up/down. */
  lose?: Record<string, number>;
  /** Per-game measures of the candidate and the default (V5). */
  measures?: { cand: [number, number]; def: [number, number] };
}

export function arm(s: ArmSpec): ArmPair {
  const cand: GameOutcome[] = [];
  const def: GameOutcome[] = [];
  let i = 0;
  for (const scenario of s.scenarios) {
    let lostInScenario = 0;
    for (let k = 0; k < s.seeds; k++) {
      for (const mirror of [false, true]) {
        let c: boolean;
        let d: boolean;
        if (s.lose !== undefined) {
          d = true;
          c = lostInScenario >= (s.lose[scenario] ?? 0);
          if (!c) lostInScenario++;
        } else if (i < (s.up ?? 0)) [c, d] = [true, false];
        else if (i < (s.up ?? 0) + (s.down ?? 0)) [c, d] = [false, true];
        else [c, d] = i % 2 === 0 ? [true, true] : [false, false];
        const base = { scenario, seed: `val-${k}`, mirror, capped: false, failed: false };
        cand.push({ ...base, win: c, ...(s.measures ? { measures: { ownCvpLost: s.measures.cand[0], enemyBrokenEnd: s.measures.cand[1] } } : {}) });
        def.push({ ...base, win: d, ...(s.measures ? { measures: { ownCvpLost: s.measures.def[0], enemyBrokenEnd: s.measures.def[1] } } : {}) });
        i++;
      }
    }
  }
  return { cand, def };
}

export const CANARIES = ['demo-armor', 'lma-2', 'sk-s8'];

export function evidence(over: Partial<CandidateEvidence> = {}): CandidateEvidence {
  return {
    v1: arm({ scenarios: RATED_SCENARIOS, seeds: 20, up: 80, down: 20 }), // +0.06 over 1000 games
    v2: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 10, down: 10 }),
    v3: arm({ scenarios: CANARIES, seeds: 10, lose: {} }),
    v4: arm({ scenarios: HELD_OUT_SCENARIOS, seeds: 25, up: 10, down: 10 }),
    v5: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 10, down: 10, measures: { cand: [10, 2], def: [10, 2] } }),
    v6: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 10, down: 10 }),
    canaries: CANARIES,
    swallowedErrors: 0,
    defaultFailed: 0,
    defaultCapped: 0,
    candidateFailed: 0,
    cappedGames: 0,
    ...over,
  };
}

