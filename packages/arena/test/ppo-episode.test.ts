import { actionKey, candidateFeaturesV2, contextFeaturesV2, decide, passBot, resolveBot, rngFor } from '@asl/bots';
import { newGame, scenarioById } from '@asl/content';
import type { GameState, SideId } from '@asl/engine';
import { observeVictory, redactState } from '@asl/rules';
import { describe, expect, it } from 'vitest';
import { phi } from '../src/ppo/potential';
import { outcomeOf, shapedReward, terminalReward } from '../src/ppo/reward';
import { runEpisode, type EpisodePolicy, type EpisodeSpec, type Transition } from '../src/ppo/episode';
import { gameSeed } from '../src/record';

const SCENARIO = 'sk-s7';
const GAMMA = 0.99;

/** Always the first legal action, with a flat distribution (logp = -log N) and a recognisable value. */
const first: EpisodePolicy = (f) => ({ chosen: 0, logp: -Math.log(f.candidates.length), value: 0.25 });

const spec = (over: Partial<EpisodeSpec> = {}): EpisodeSpec => ({
  scenarioId: SCENARIO,
  balance: [],
  side: 'am' as SideId,
  opponentSpec: 'pass',
  seed: 'ppo-u3-a',
  mirror: false,
  los: 'grid',
  policy: first,
  gamma: GAMMA,
  ...over,
});

/**
 * The potential of PPO-002 written out again, independently of `potential.ts`: leaf progress respecting the comparison of the first metric, `all` the mean, `any` the maximum, a side's progress the mean
 * over its top-level conditions, and a side without conditions `1 - ` the mean progress of the sides that have some.
 */
function expectedPotential(state: GameState, engine: ReturnType<typeof newGame>['engine'], side: SideId): number {
  type Obs = ReturnType<typeof observeVictory>[number];
  const progress = (o: Obs): number => {
    if (o.condition.kind === 'all') return o.children.length === 0 ? 0 : o.children.map(progress).reduce((a, b) => a + b, 0) / o.children.length;
    if (o.condition.kind === 'any') return o.children.length === 0 ? 0 : Math.max(...o.children.map(progress));
    const m = o.metrics[0];
    if (!m || m.required === null) return 0;
    const up = m.comparison === '>=' || m.comparison === '>';
    if (up) return m.required <= 0 ? 1 : Math.min(1, m.current / m.required);
    return m.required <= 0 ? 1 / (1 + m.current) : 1 - Math.min(1, m.current / m.required);
  };
  const obs = observeVictory(engine.env(state));
  const of = (s: SideId): number[] => obs.filter((o) => o.side === s).map(progress);
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
  if (of(side).length > 0) return mean(of(side));
  const others = [...new Set(obs.map((o) => o.side))];
  return others.length === 0 ? 0 : 1 - mean(others.map((s) => mean(of(s))));
}

/**
 * The indices (within the legal actions, over the NON-forced learner decisions in order) that Heuristic 2 plays for `side` against Heuristic 2 on `seed`.
 * A learner that follows them against the same opponent replays that game, so its potential moves (a learner that plays index 0, or at random, makes no
 * progress and leaves the potential constant, which cannot tell a wrong `s'` from a right one).
 */
async function heuristicIndices(seed: string, side: SideId, maxSteps: number): Promise<number[]> {
  const scenario = scenarioById(SCENARIO)!;
  const game = newGame(scenario, seed, { los: 'grid' });
  const { engine } = game;
  const bot = resolveBot('heuristic2');
  const sessions = new Map<SideId, Awaited<ReturnType<typeof bot.start>>>();
  const rands = new Map<SideId, () => number>();
  for (const s of game.state.sides) {
    sessions.set(s, await bot.start({ scenario, side: s, engine, seed }));
    rands.set(s, rngFor(seed, s, bot.id));
  }
  const indices: number[] = [];
  let state = game.state;
  for (let steps = 0; !state.result && steps < maxSteps; steps++) {
    const owner = engine.currentDecision(state)!.owner;
    const action = (await decide(engine, state, owner, sessions.get(owner)!, { rand: rands.get(owner)! }))!;
    if (owner === side) {
      const legal = engine.legalActions(state, owner);
      if (legal.length > 1) {
        const i = legal.findIndex((a) => actionKey(a) === actionKey(action));
        expect(i).toBeGreaterThanOrEqual(0);
        indices.push(i);
      }
    }
    state = engine.submit(state, action).state;
  }
  return indices;
}

/**
 * Plays `side` with the first legal action (or `pick`) and the other sides with `opponent` (`pass`, or `heuristic2` with the stream of the episode:
 * `rngFor(seed, side, bot id)`), recording the full state at each decision of `side`. Independent of runEpisode.
 */
async function scriptedReplay(seed: string, side: SideId, mirror = false, opts: { opponent?: 'pass' | 'heuristic2'; pick?: (asked: number) => number; maxSteps?: number } = {}) {
  const scenario = scenarioById(SCENARIO)!;
  const game = newGame(scenario, gameSeed({ seed, mirror }), { los: 'grid' });
  const { engine } = game;
  const bot = opts.opponent === 'heuristic2' ? resolveBot('heuristic2') : passBot;
  const sessions = new Map<SideId, Awaited<ReturnType<typeof bot.start>>>();
  const rands = new Map<SideId, () => number>();
  for (const s of game.state.sides) {
    if (s === side) continue;
    sessions.set(s, await bot.start({ scenario, side: s, engine, seed }));
    rands.set(s, rngFor(seed, s, bot.id));
  }
  let state = game.state;
  const learnerStates: GameState[] = [];
  const all: GameState[] = [state];
  let steps = 0;
  let asked = 0;
  const maxSteps = opts.maxSteps ?? 6000;
  while (!state.result && steps < maxSteps) {
    const owner = engine.currentDecision(state)!.owner;
    if (owner === side) {
      learnerStates.push(state);
      const legal = engine.legalActions(state, side);
      const index = legal.length > 1 && opts.pick ? opts.pick(asked) : 0;
      if (legal.length > 1) asked++;
      state = engine.submit(state, legal[index]!).state;
    } else {
      const a = await decide(engine, state, owner, sessions.get(owner)!, { rand: rands.get(owner)! });
      state = engine.submit(state, a!).state;
    }
    all.push(state);
    steps++;
  }
  return { engine, learnerStates, all, final: state, steps };
}

/** A game of Heuristic 2 against itself (a few hundred actions): a scripted sequence of moves that changes the potential. Returns every state, the start included. */
async function heuristicGame(seed: string) {
  const scenario = scenarioById(SCENARIO)!;
  const game = newGame(scenario, seed, { los: 'grid' });
  const { engine } = game;
  const bot = resolveBot('heuristic2');
  const sessions = new Map<SideId, Awaited<ReturnType<typeof bot.start>>>();
  for (const s of game.state.sides) sessions.set(s, await bot.start({ scenario, side: s, engine, seed }));
  const rand = rngFor(seed, 'am', 'heuristic2');
  let state = game.state;
  const all: GameState[] = [state];
  while (!state.result && all.length < 6000) {
    const owner = engine.currentDecision(state)!.owner;
    state = engine.submit(state, (await decide(engine, state, owner, sessions.get(owner)!, { rand }))!).state;
    all.push(state);
  }
  return { engine, all };
}

describe('[PPO-002] the shaping potential', () => {
  it('equals the PPO-002 definition (progress respecting the comparison) on the full state, at the start and after a scripted sequence of moves that changes it', async () => {
    const { engine, all } = await heuristicGame('ppo-u3-h');
    const live = all.filter((s) => !s.result);
    const values = live.map((s) => phi(engine, s, 'am'));
    values.forEach((v, i) => expect(v).toBeCloseTo(expectedPotential(live[i]!, engine, 'am'), 12));
    expect(new Set(values).size).toBeGreaterThan(3);
    expect(values.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it('gives the side without victory conditions (ge in sk-s7) 1 - phi of the side that has them, so it is not identically 0', async () => {
    const { engine, all } = await heuristicGame('ppo-u3-h');
    const live = all.filter((s) => !s.result);
    for (const s of live) expect(phi(engine, s, 'ge')).toBeCloseTo(1 - phi(engine, s, 'am'), 12);
    expect(new Set(live.map((s) => phi(engine, s, 'ge'))).size).toBeGreaterThan(3);
  });

  it('reads the observations of the side asked for', async () => {
    const { engine, all } = await scriptedReplay('ppo-u3-a', 'am');
    for (const s of all.slice(0, 5)) expect(phi(engine, s, 'ge')).toBeCloseTo(expectedPotential(s, engine, 'ge'), 12);
  });

  it('is 0 on a terminal state', async () => {
    const { engine, final } = await scriptedReplay('ppo-u3-a', 'am');
    expect(final.result).toBeTruthy();
    expect(phi(engine, final, 'am')).toBe(0);
    expect(phi(engine, final, 'ge')).toBe(0);
  });
});

describe('[PPO-002] the terminal reward and the shaped term', () => {
  it('maps a win of the learner to +1, a loss to -1, a draw to 0 and a capped game to -1', () => {
    expect(outcomeOf({ winner: 'am', reason: 'x' }, 'am', false)).toBe('win');
    expect(outcomeOf({ winner: 'ge', reason: 'x' }, 'am', false)).toBe('loss');
    expect(outcomeOf({ winner: null, reason: 'x' }, 'am', false)).toBe('draw');
    expect(outcomeOf(null, 'am', true)).toBe('capped');
    expect(terminalReward('win')).toBe(1);
    expect(terminalReward('loss')).toBe(-1);
    expect(terminalReward('draw')).toBe(0);
    expect(terminalReward('capped')).toBe(-1);
  });

  it('shaped reward is gamma * phi(next) - phi(this)', () => {
    expect(shapedReward(0.9, 0.5, 0.2)).toBeCloseTo(0.9 * 0.5 - 0.2, 12);
    expect(shapedReward(1, 0, 0.3)).toBeCloseTo(-0.3, 12);
  });
});

describe('[PPO-002] the episode', () => {
  it('rewards every transition gamma * phi(next learner decision) - phi(this), the last next being 0, plus the terminal on the last', async () => {
    const ep = await runEpisode(spec());
    const ref = await scriptedReplay('ppo-u3-a', 'am');
    expect(ep.transitions.length).toBe(ref.learnerStates.length);
    expect(ep.transitions.length).toBeGreaterThan(5);
    const phis = ref.learnerStates.map((s) => phi(ref.engine, s, 'am'));
    const terminal = terminalReward(outcomeOf(ref.final.result, 'am', !ref.final.result));
    ep.transitions.forEach((t, i) => {
      const next = i + 1 < phis.length ? phis[i + 1]! : 0;
      const expected = GAMMA * next - phis[i]! + (i === phis.length - 1 ? terminal : 0);
      expect(t.reward).toBeCloseTo(expected, 12);
      expect(t.phi).toBeCloseTo(phis[i]!, 12);
    });
    expect(ep.result).toBe(ref.final.result!.winner === 'am' ? 'win' : ref.final.result!.winner === null ? 'draw' : 'loss');
  });

  it('telescopes: with gamma 1 and the terminal term removed the rewards sum to minus the potential of the first learner decision', async () => {
    const ep = await runEpisode(spec({ gamma: 1 }));
    const total = ep.transitions.reduce((s, t) => s + t.reward, 0) - terminalReward(ep.result);
    expect(total).toBeCloseTo(-ep.transitions[0]!.phi, 12);
  });

  describe('on an episode where the potential varies (Heuristic 2 as the opponent, a cycling learner)', () => {
    const SEED = 'ppo-u3-var';
    const MAX = 600;
    const varying = (indices: number[], over: Partial<EpisodeSpec> = {}): EpisodeSpec => {
      let asked = 0;
      return spec({ seed: SEED, opponentSpec: 'heuristic2', maxSteps: MAX, policy: (f) => ({ chosen: indices[asked++]!, logp: 0, value: 0 }), ...over });
    };

    it('rewards each transition gamma * phi(the learner state of the NEXT decision, after the opponent replies) - phi(this), replicated independently', async () => {
      const indices = await heuristicIndices(SEED, 'am', MAX);
      const ep = await runEpisode(varying(indices));
      const ref = await scriptedReplay(SEED, 'am', false, { opponent: 'heuristic2', pick: (k) => indices[k]!, maxSteps: MAX });
      expect(ep.transitions.length).toBe(ref.learnerStates.length);
      const phis = ref.learnerStates.map((s) => phi(ref.engine, s, 'am'));
      // the potential really moves between learner decisions, so a wrong s' changes the numbers
      expect(new Set(phis).size).toBeGreaterThan(3);
      expect(phis.some((v, i) => i > 0 && v !== phis[i - 1])).toBe(true);
      // the opponent's replies matter: the state right after the learner's own move differs in potential from the next learner decision somewhere
      const own = ref.learnerStates.map((s) => ref.all[ref.all.indexOf(s) + 1]!);
      expect(own.some((s, i) => i + 1 < phis.length && phi(ref.engine, s, 'am') !== phis[i + 1])).toBe(true);
      expect(ep.result).toBe(ref.final.result ? (ref.final.result.winner === 'am' ? 'win' : ref.final.result.winner === null ? 'draw' : 'loss') : 'capped');
      const terminal = terminalReward(ep.result);
      ep.transitions.forEach((t, i) => {
        const last = i === phis.length - 1;
        expect(t.phi).toBeCloseTo(phis[i]!, 12);
        expect(t.reward).toBeCloseTo(GAMMA * (last ? 0 : phis[i + 1]!) - phis[i]! + (last ? terminal : 0), 12);
      });
    });

    it('telescopes to minus the potential of the first learner decision (gamma 1, terminal term removed)', async () => {
      const ep = await runEpisode(varying(await heuristicIndices(SEED, 'am', MAX), { gamma: 1 }));
      expect(new Set(ep.transitions.map((t) => t.phi)).size).toBeGreaterThan(3);
      const shaping = ep.transitions.reduce((s, t) => s + t.reward, 0) - terminalReward(ep.result);
      expect(shaping).toBeCloseTo(-ep.transitions[0]!.phi, 12);
    });
  });

  it('reports its shaping diagnostics: phiStart is phi at the first decision, shapingSum the shaped terms without the terminal, terminal the terminal term (telescoping with gamma 1)', async () => {
    const ep = await runEpisode(spec());
    const terminal = terminalReward(ep.result);
    expect(ep.shaping.phiStart).toBe(ep.transitions[0]!.phi);
    expect(ep.shaping.terminal).toBe(terminal);
    expect(ep.shaping.shapingSum).toBeCloseTo(ep.transitions.reduce((s, t) => s + t.reward, 0) - terminal, 12);
    const one = await runEpisode(spec({ gamma: 1 }));
    expect(one.shaping.shapingSum).toBeCloseTo(-one.shaping.phiStart!, 12);
    // an empty episode: no decision, so no potential at a first decision and no term at all
    const empty = await runEpisode(spec({ maxSteps: 0 }));
    expect(empty.transitions).toHaveLength(0);
    expect(empty.shaping).toEqual({ phiStart: null, shapingSum: 0, terminal: 0 });
  });

  it('plays the defender too: the first learner decision is the first the engine asks of that side', async () => {
    const ep = await runEpisode(spec({ side: 'ge' as SideId, opponentSpec: 'pass' }));
    const ref = await scriptedReplay('ppo-u3-a', 'ge');
    expect(ep.transitions.length).toBe(ref.learnerStates.length);
    expect(ep.transitions[0]!.phi).toBeCloseTo(phi(ref.engine, ref.learnerStates[0]!, 'ge'), 12);
  });

  it('observes the learner through its redacted view with the schema 2 features, over the legal actions in engine order', async () => {
    const seen: { context: number[]; candidates: { typeIndex: number; numeric: number[] }[] }[] = [];
    const ep = await runEpisode(spec({ policy: (f) => (seen.push(f), first(f)) }));
    const ref = await scriptedReplay('ppo-u3-a', 'am');
    const nonForced = ref.learnerStates.filter((s) => ref.engine.legalActions(s, 'am').length > 1);
    expect(seen.length).toBe(nonForced.length);
    for (const [i, s] of nonForced.slice(0, 6).entries()) {
      const view = redactState(ref.engine, s, 'am');
      const legal = ref.engine.legalActions(s, 'am');
      expect(seen[i]!.context).toEqual(contextFeaturesV2(view, 'am', ref.engine));
      expect(seen[i]!.candidates).toEqual(legal.map((a) => candidateFeaturesV2(view, a, 'am', ref.engine)));
    }
    // the transition carries the same arrays
    const firstFree = ep.transitions.find((t) => !t.forced)!;
    expect(firstFree.context).toEqual(seen[0]!.context);
    expect(firstFree.typeIndices).toEqual(seen[0]!.candidates.map((c) => c.typeIndex));
    expect(firstFree.numerics).toEqual(seen[0]!.candidates.map((c) => c.numeric));
    expect(firstFree.chosen).toBe(0);
    expect(firstFree.value).toBe(0.25);
    expect(firstFree.logp).toBeCloseTo(-Math.log(firstFree.typeIndices.length), 12);
  });

  it('plays forced decisions (one legal action): flagged, rewarded, chosen 0, and the policy is never asked to choose on them', async () => {
    const asked: number[] = [];
    const ep = await runEpisode(spec({ policy: (f) => (asked.push(f.candidates.length), first(f)) }));
    const forced = ep.transitions.filter((t) => t.forced);
    expect(forced.length).toBeGreaterThan(0);
    for (const t of forced) {
      expect(t.typeIndices.length).toBe(1);
      expect(t.chosen).toBe(0);
      expect(t.logp).toBe(0);
      expect(Number.isFinite(t.reward)).toBe(true);
    }
    expect(asked.every((n) => n > 1)).toBe(true);
    expect(asked.length).toBe(ep.transitions.length - forced.length);
    expect(ep.counts.forced).toBe(forced.length);
    expect(ep.counts.decisions).toBe(ep.transitions.length);
  });

  it('takes the value of a forced decision from the optional forcedValue callback (default 0)', async () => {
    const without = await runEpisode(spec());
    expect(without.transitions.filter((t) => t.forced).every((t) => t.value === 0)).toBe(true);
    const withValue = await runEpisode(spec({ forcedValue: () => 0.75 }));
    expect(withValue.transitions.filter((t) => t.forced).every((t) => t.value === 0.75)).toBe(true);
    expect(withValue.transitions.filter((t) => !t.forced).every((t) => t.value === 0.25)).toBe(true);
  });

  it('fails the game, with the seed in the message, when the policy returns an index out of range', async () => {
    for (const chosen of [-1, 99999, 1.5, Number.NaN]) {
      await expect(runEpisode(spec({ seed: 'ppo-u3-bad', policy: (f) => ({ ...first(f), chosen: chosen === 99999 ? f.candidates.length : chosen }) }))).rejects.toThrow(/ppo-u3-bad/);
    }
  });

  it('fails the game, with the seed in the message, when the policy throws or returns a non-finite log-probability or value', async () => {
    await expect(
      runEpisode(spec({ seed: 'ppo-u3-throw', policy: () => { throw new Error('boom'); } })),
    ).rejects.toThrow(/ppo-u3-throw.*boom/s);
    await expect(runEpisode(spec({ seed: 'ppo-u3-nan', policy: (f) => ({ ...first(f), logp: Number.NaN }) }))).rejects.toThrow(/ppo-u3-nan/);
    await expect(runEpisode(spec({ seed: 'ppo-u3-inf', policy: (f) => ({ ...first(f), value: Number.POSITIVE_INFINITY }) }))).rejects.toThrow(/ppo-u3-inf/);
  });

  it('stops a game at the step limit as capped: terminal -1 on the last transition and next potential 0', async () => {
    const ep = await runEpisode(spec({ maxSteps: 12 }));
    expect(ep.result).toBe('capped');
    expect(ep.steps).toBe(12);
    const last = ep.transitions[ep.transitions.length - 1]!;
    expect(last.reward).toBeCloseTo(0 - last.phi - 1, 12);
    expect(ep.counts.capped).toBe(1);
  });

  it('is deterministic: the same seed, policy and opponent give identical transitions, and the mirror seed plays another game', async () => {
    const random = (m: boolean): Promise<Awaited<ReturnType<typeof runEpisode>>> => runEpisode(spec({ opponentSpec: 'random', seed: 'ppo-u3-det', mirror: m, maxSteps: 400 }));
    const a = await random(false);
    const b = await random(false);
    expect(b.transitions).toEqual(a.transitions);
    expect(b.result).toBe(a.result);
    const m = await random(true);
    const strip = (ts: Transition[]): unknown => ts.map((t) => [t.context, t.chosen, t.reward]);
    expect(strip(m.transitions)).not.toEqual(strip(a.transitions));
  });

  it('refuses an unknown scenario, a side that is not in the scenario and an opponent that does not support the side', async () => {
    await expect(runEpisode(spec({ scenarioId: 'nope' }))).rejects.toThrow(/unknown scenario/);
    await expect(runEpisode(spec({ side: 'zz' as SideId }))).rejects.toThrow(/side zz/);
    const picky = { ...passBot, supports: () => false };
    await expect(runEpisode(spec({ resolveBot: async () => picky }))).rejects.toThrow(/does not support side/);
  });
});
