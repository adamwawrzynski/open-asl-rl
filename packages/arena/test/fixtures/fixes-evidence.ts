import { RATED_SCENARIOS } from '../../src/validate/scenarios';
import type { FixArmPair, FixGame, FixesEvidence } from '../../src/validate/fixes-verdicts';

/** The three scenarios F1 judges the gain on. */
export const TRIO = ['sk-s31', 'lma-4', 'sk-s33'];

/**
 * What a game gives: `[candidate, default]`. In an attacker arm the booleans are "that bot won"; in a defender arm
 * (`defender: true`) they are "the attacker (the opponent) won against that bot".
 */
export type Rule = (scenario: string, i: number) => readonly [boolean, boolean];

/** A tie that alternates, so the win rates are about one half and the paired differences are zero. */
export const tie: Rule = (_s, i) => (i % 2 === 0 ? [true, true] : [false, false]);

/** `i` is the index of the game inside its scenario: 0 .. 2 x seeds - 1 (seed i / 2, mirrored when odd). */
export function fixArm(o: { seeds: number; rule: Rule; scenarios?: readonly string[]; defender?: boolean }): FixArmPair {
  const cand: FixGame[] = [];
  const def: FixGame[] = [];
  for (const scenario of o.scenarios ?? RATED_SCENARIOS) {
    for (let i = 0; i < 2 * o.seeds; i++) {
      const [c, d] = o.rule(scenario, i);
      const base = { scenario, seed: `fixv-${Math.floor(i / 2)}`, mirror: i % 2 === 1, failed: false };
      const game = (x: boolean): FixGame => ({ ...base, win: o.defender === true ? !x : x, oppWin: o.defender === true ? x : false, capped: false });
      cand.push(game(c));
      def.push(game(d));
    }
  }
  return { cand, def };
}

/** An accepted candidate: F1 +24 wins of 120 in the three scenarios, lma-6 attacked less often, everything else equal. */
export function passingEvidence(over: Partial<FixesEvidence> = {}): FixesEvidence {
  const f1: Rule = (s, i) => (TRIO.includes(s) && i < 8 ? [true, false] : tie(s, i));
  const f3: Rule = (s, i) => (s === 'lma-6' && i < 10 ? [false, true] : tie(s, i));
  return {
    f1: fixArm({ seeds: 20, rule: f1 }),
    f2: fixArm({ seeds: 20, rule: tie }),
    f3h2: fixArm({ seeds: 10, rule: f3, defender: true }),
    f3r1: fixArm({ seeds: 10, rule: f3, defender: true }),
    f4att: fixArm({ seeds: 10, rule: tie }),
    f4def: fixArm({ seeds: 10, rule: tie, defender: true }),
    swallowedErrors: 0,
    cappedGames: 0,
    defaultFailed: 0,
    defaultCapped: 0,
    candidateFailed: 0,
    ...over,
  };
}
