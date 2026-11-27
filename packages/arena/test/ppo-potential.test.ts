import { decide, resolveBot, rngFor } from '@asl/bots';
import { newGame, scenarioById } from '@asl/content';
import type { GameState, SideId } from '@asl/engine';
import { observeVictory, type VictoryMetric, type VictoryObservation } from '@asl/rules';
import { describe, expect, it } from 'vitest';
import { conditionProgress, leafProgress, phi, potentialOf } from '../src/ppo/potential';

/**
 * [PPO-002] The shaping potential: the pure progress computation on SYNTHETIC observation trees (hand-computed values for every comparison, `all` / `any`, the side without conditions), and the
 * scenario "The potential points toward winning" on the real `sk-s7` states of a game.
 */

const AM = 'am' as SideId;
const GE = 'ge' as SideId;
const RU = 'ru' as SideId;

const metric = (comparison: VictoryMetric['comparison'], current: number, required: number | null): VictoryMetric => ({ id: 'm', scope: 'condition', current, required, unit: 'units', comparison });

/** A leaf observation (a condition with one metric). */
function leaf(side: SideId, comparison: VictoryMetric['comparison'], current: number, required: number | null): VictoryObservation {
  return {
    id: 'x',
    condition: { kind: 'controlHexes', side, hexes: [], atLeast: required ?? 0 } as unknown as VictoryObservation['condition'],
    side,
    achieved: false,
    timing: { immediate: false, turn: null, phase: null },
    metrics: [metric(comparison, current, required)],
    targets: [],
    children: [],
  };
}

/** An `all` / `any` (or `custom`) node over children. */
function node(kind: 'all' | 'any' | 'custom', side: SideId, children: VictoryObservation[]): VictoryObservation {
  return {
    id: 'n',
    condition: (kind === 'custom' ? { kind, side, module: 'x' } : { kind, side, of: children.map((c) => c.condition) }) as unknown as VictoryObservation['condition'],
    side,
    achieved: false,
    timing: { immediate: false, turn: null, phase: null },
    metrics: [],
    targets: [],
    children,
  };
}

describe('[PPO-002] the progress of a leaf respects the comparison of its metric', () => {
  it('PPO-002 >= and >: min(1, current / required); 1 when nothing is required; 0 when the requirement is hidden', () => {
    expect(leafProgress(metric('>=', 3, 15))).toBeCloseTo(0.2, 12);
    expect(leafProgress(metric('>', 3, 15))).toBeCloseTo(0.2, 12);
    expect(leafProgress(metric('>=', 20, 15))).toBe(1);
    expect(leafProgress(metric('>=', 0, 0))).toBe(1);
    expect(leafProgress(metric('>', 0, -1))).toBe(1);
    expect(leafProgress(metric('>=', 3, null))).toBe(0);
  });

  it('PPO-002 <= and <: 1 - min(1, current / required) when something is allowed; 1 / (1 + current) when nothing is; a hidden requirement is no progress', () => {
    // casualties 3 of the 9 allowed: two thirds of the room is left
    expect(leafProgress(metric('<', 3, 9))).toBeCloseTo(2 / 3, 12);
    expect(leafProgress(metric('<=', 3, 9))).toBeCloseTo(2 / 3, 12);
    expect(leafProgress(metric('<', 0, 9))).toBe(1);
    expect(leafProgress(metric('<', 12, 9))).toBe(0);
    // nothing allowed: 0 enemy units is done, 3 left is a quarter
    expect(leafProgress(metric('<=', 0, 0))).toBe(1);
    expect(leafProgress(metric('<=', 3, 0))).toBeCloseTo(0.25, 12);
    expect(leafProgress(metric('<', 1, 0))).toBeCloseTo(0.5, 12);
    expect(leafProgress(metric('<=', 3, null))).toBe(0);
  });

  it('PPO-002 a quantity that must stay low LOWERS the progress as it grows, one that must be reached raises it', () => {
    expect(leafProgress(metric('<', 4, 9))).toBeLessThan(leafProgress(metric('<', 3, 9)));
    expect(leafProgress(metric('<=', 4, 0))).toBeLessThan(leafProgress(metric('<=', 3, 0)));
    expect(leafProgress(metric('>=', 4, 15))).toBeGreaterThan(leafProgress(metric('>=', 3, 15)));
  });
});

describe('[PPO-002] all, any and the sides', () => {
  it('PPO-002 all is the mean of its children, any the maximum, nested trees compose', () => {
    expect(conditionProgress(node('all', AM, [leaf(AM, '>=', 3, 15), leaf(AM, '<', 3, 9)]))).toBeCloseTo((0.2 + 2 / 3) / 2, 12);
    expect(conditionProgress(node('any', AM, [leaf(AM, '>=', 3, 15), leaf(AM, '<', 3, 9)]))).toBeCloseTo(2 / 3, 12);
    // the sk-s7 shape: all(casualties < 9, any(controlled >= 15, remaining enemy <= 0))
    const tree = node('all', AM, [leaf(AM, '<', 3, 9), node('any', AM, [leaf(AM, '>=', 3, 15), leaf(AM, '<=', 3, 0)])]);
    expect(conditionProgress(tree)).toBeCloseTo((2 / 3 + 0.25) / 2, 12);
    expect(conditionProgress(node('all', AM, []))).toBe(0);
    expect(conditionProgress(node('any', AM, []))).toBe(0);
  });

  it('PPO-002 a side with conditions has the mean progress of its top-level conditions', () => {
    const obs = [leaf(AM, '>=', 3, 15), leaf(AM, '<', 3, 9)];
    expect(potentialOf(obs, AM)).toBeCloseTo((0.2 + 2 / 3) / 2, 12);
  });

  it('PPO-002 two sides with conditions each have their own progress', () => {
    const obs = [leaf(AM, '>=', 3, 15), leaf(GE, '<', 3, 9)];
    expect(potentialOf(obs, AM)).toBeCloseTo(0.2, 12);
    expect(potentialOf(obs, GE)).toBeCloseTo(2 / 3, 12);
  });

  it('PPO-002 a side WITHOUT conditions has 1 - Phi_other (the mean progress of the sides that have conditions), not 0', () => {
    const obs = [node('all', AM, [leaf(AM, '<', 3, 9), node('any', AM, [leaf(AM, '>=', 3, 15), leaf(AM, '<=', 3, 0)])])];
    const am = (2 / 3 + 0.25) / 2;
    expect(potentialOf(obs, AM)).toBeCloseTo(am, 12);
    expect(potentialOf(obs, GE)).toBeCloseTo(1 - am, 12);
    // two sides with conditions and a third without: 1 - their mean
    const three = [leaf(AM, '>=', 3, 15), leaf(GE, '<', 3, 9)];
    expect(potentialOf(three, RU)).toBeCloseTo(1 - (0.2 + 2 / 3) / 2, 12);
  });

  it('PPO-002 no side has a condition: 0 for everyone', () => {
    expect(potentialOf([], AM)).toBe(0);
    expect(potentialOf([], GE)).toBe(0);
  });

  it('PPO-002 a custom condition anywhere (the rules cannot observe it) gives 0 to every side', () => {
    const obs = [node('all', AM, [leaf(AM, '>=', 3, 15), node('custom', AM, [])])];
    expect(potentialOf(obs, AM)).toBe(0);
    expect(potentialOf(obs, GE)).toBe(0);
  });
});

/** A game of Heuristic 2 against itself on `sk-s7` (a few hundred actions): every state, the start included. */
async function heuristicGame(seed: string) {
  const scenario = scenarioById('sk-s7')!;
  const game = newGame(scenario, seed, { los: 'grid' });
  const { engine } = game;
  const bot = resolveBot('heuristic2');
  const sessions = new Map<SideId, Awaited<ReturnType<typeof bot.start>>>();
  for (const s of game.state.sides) sessions.set(s, await bot.start({ scenario, side: s, engine, seed }));
  const rand = rngFor(seed, AM, 'heuristic2');
  let state = game.state;
  const all: GameState[] = [state];
  while (!state.result && all.length < 6000) {
    const owner = engine.currentDecision(state)!.owner;
    state = engine.submit(state, (await decide(engine, state, owner, sessions.get(owner)!, { rand }))!).state;
    all.push(state);
  }
  return { engine, all };
}

describe('[PPO-002] the potential on real sk-s7 states', () => {
  it('PPO-002 scenario "The potential points toward winning": on real sk-s7 states losing a unit lowers phi am and raises phi ge, one more objective hex raises phi am, and ge (no conditions) has 1 - phi am', async () => {
    const { engine, all } = await heuristicGame('ppo-u3-h');
    const live = all.filter((s) => !s.result);
    /** casualties of am (< 9), objective hexes am controls (>= 15), German units left in the area (<= 0): the three leaves of sk-s7, all of side am. */
    const leaves = (s: GameState): [number, number, number] => {
      const [root] = observeVictory(engine.env(s));
      expect(root!.side).toBe(AM);
      const [casualties, any] = root!.children;
      const [controlled, remaining] = any!.children;
      expect([casualties!.metrics[0]!.comparison, controlled!.metrics[0]!.comparison, remaining!.metrics[0]!.comparison]).toEqual(['<', '>=', '<=']);
      expect([casualties!.metrics[0]!.required, controlled!.metrics[0]!.required, remaining!.metrics[0]!.required]).toEqual([9, 15, 0]);
      return [casualties!.metrics[0]!.current, controlled!.metrics[0]!.current, remaining!.metrics[0]!.current];
    };

    // the start state (before the German setup): nothing lost, nothing held, no German on the map: all(1, any(0, 1)) = 1
    expect(leaves(live[0]!)).toEqual([0, 0, 0]);
    expect(phi(engine, live[0]!, AM)).toBe(1);
    expect(phi(engine, live[0]!, GE)).toBe(0);
    // after the German setup (6 units in the area): all(1, any(0, 1/7)) = 4/7, and ge gets the rest
    expect(leaves(live[1]!)).toEqual([0, 0, 6]);
    expect(phi(engine, live[1]!, AM)).toBeCloseTo(4 / 7, 12);
    expect(phi(engine, live[1]!, GE)).toBeCloseTo(3 / 7, 12);

    // the side without conditions is 1 - phi am on every state, and not identically 0
    for (const s of live) expect(phi(engine, s, GE)).toBeCloseTo(1 - phi(engine, s, AM), 12);
    expect(live.some((s) => phi(engine, s, GE) > 0.3)).toBe(true);

    let losses = 0;
    let gains = 0;
    let strictGains = 0;
    for (let i = 1; i < live.length; i++) {
      const [c0, h0, r0] = leaves(live[i - 1]!);
      const [c1, h1, r1] = leaves(live[i]!);
      const before = { am: phi(engine, live[i - 1]!, AM), ge: phi(engine, live[i - 1]!, GE) };
      const after = { am: phi(engine, live[i]!, AM), ge: phi(engine, live[i]!, GE) };
      if (c1 > c0 && h1 === h0 && r1 === r0) {
        // am lost a unit (casualty points went up), nothing else moved
        losses++;
        expect(after.am).toBeLessThan(before.am);
        expect(after.ge).toBeGreaterThan(before.ge);
      }
      if (h1 === h0 + 1 && c1 === c0 && r1 === r0) {
        // am holds one more objective hex: never lower (any takes the better branch), and higher when it is the better branch
        gains++;
        expect(after.am).toBeGreaterThanOrEqual(before.am);
        if (after.am > before.am) strictGains++;
      }
    }
    expect(losses).toBeGreaterThan(0);
    expect(gains).toBeGreaterThan(0);
    expect(strictGains).toBeGreaterThan(0);
  });
});
