import {
  type BotRuntime,
  type BotSession,
  candidateFeaturesV2,
  contextFeaturesV2,
  decide,
  rngFor,
} from '@asl/bots';
import { applyBalance, newGame, scenarioById } from '@asl/content';
import type { SideId } from '@asl/engine';
import { redactState } from '@asl/rules';
import { botFingerprint, resolveSpec } from '../play';
import { gameSeed, type LosMode } from '../record';
import { phi } from './potential';
import { outcomeOf, shapedReward, terminalReward, type EpisodeOutcome } from './reward';

/** The arena's step limit (`play.ts`): an unfinished game is stopped as capped after this many actions. */
export const DEFAULT_MAX_STEPS = 6000;

/** What the policy sees at a learner decision: the schema 2 context and one candidate per legal action, in the engine's order. */
export interface DecisionFeatures {
  context: number[];
  candidates: { typeIndex: number; numeric: number[] }[];
}

/** The policy's answer: the index within `candidates`, the log-probability of that candidate under the behaviour policy, and the behaviour value of the state. */
export interface PolicyChoice {
  chosen: number;
  logp: number;
  value: number;
}

/** Chooses among the legal candidates. Called on every learner decision with more than one legal action, never on a forced one. */
export type EpisodePolicy = (features: DecisionFeatures) => PolicyChoice;

export interface EpisodeSpec {
  scenarioId: string;
  balance: string[];
  /** The learner's side. */
  side: SideId;
  /** The opponent's bot spec, resolved as the arena resolves specs (`resolveSpec`); it plays every other side. */
  opponentSpec: string;
  seed: string;
  /** The mirrored game plays the seed's antithesis, as in the arena. */
  mirror: boolean;
  /** The LOS mode of PPO-002 is `grid`. */
  los: LosMode;
  policy: EpisodePolicy;
  /** The value recorded on a forced decision (the policy is not asked there); the rollout passes the value head's. Default: 0. */
  forcedValue?: (features: DecisionFeatures) => number;
  gamma: number;
  /** Default 6000 (the arena's). */
  maxSteps?: number;
  /** Resolves the opponent spec; default `resolveSpec`. A hook for tests. */
  resolveBot?: (spec: string) => Promise<BotRuntime>;
}

/** One learner decision and the reward of the transition that starts at it. */
export interface Transition {
  context: number[];
  /** One entry per legal action. */
  typeIndices: number[];
  numerics: number[][];
  chosen: number;
  logp: number;
  value: number;
  reward: number;
  forced: boolean;
  /** Phi of the full state at this decision (diagnostic; the reward already contains it). */
  phi: number;
}

export interface EpisodeCounts {
  decisions: number;
  forced: number;
  candidates: number;
  /** 1 when the game was stopped by the step limit, else 0. */
  capped: number;
}

/** The shaping of an episode, for the pilot's report (PPO-006 check 5). */
export interface EpisodeShaping {
  /** Phi at the first learner decision; null for an episode without a decision. */
  phiStart: number | null;
  /** The sum of the shaped terms `gamma * Phi(s') - Phi(s)` of the episode, the terminal term excluded. */
  shapingSum: number;
  /** The terminal term the rewards carry: `terminalReward(result)` on the last transition, 0 for an episode without a decision (no transition carries it). */
  terminal: number;
}

export interface EpisodeResult {
  transitions: Transition[];
  shaping: EpisodeShaping;
  result: EpisodeOutcome;
  counts: EpisodeCounts;
  /** Actions played by both sides. */
  steps: number;
  /** The fingerprint of the opponent that played (`id@version#paramsHash`). */
  opponentFingerprint: string;
}

const where = (spec: EpisodeSpec): string => `ppo episode ${spec.scenarioId} seed ${spec.seed}${spec.mirror ? ' (mirror)' : ''} side ${spec.side}`;

/**
 * One episode of PPO-002: the learner (`side`, driven by `policy`) against the bot of `opponentSpec`, to the end of the game or `maxSteps`.
 * The learner's decisions are the requests the engine makes of its side; the opponent plays through the bot session API exactly as in `play.ts`
 * (`decide`, redacted view, `rngFor(seed, side, botId)`). A failure of the features, the policy or a bad choice fails the episode with the seed in
 * the message; nothing is dropped silently.
 */
export async function runEpisode(spec: EpisodeSpec): Promise<EpisodeResult> {
  const base = scenarioById(spec.scenarioId);
  if (!base) throw new Error(`unknown scenario ${spec.scenarioId}`);
  const scenario = spec.balance.length > 0 ? applyBalance(base, spec.balance) : base;
  const maxSteps = spec.maxSteps ?? DEFAULT_MAX_STEPS;
  const game = newGame(scenario, gameSeed(spec), { los: spec.los });
  const { engine } = game;
  const sides = [...game.state.sides];
  if (!sides.includes(spec.side)) throw new Error(`${where(spec)}: side ${spec.side} is not a side of ${spec.scenarioId} (${sides.join(', ')})`);
  const opponents = sides.filter((s) => s !== spec.side);
  const bot = await (spec.resolveBot ?? resolveSpec)(spec.opponentSpec);
  for (const s of opponents) if (!bot.supports(scenario, s)) throw new Error(`${where(spec)}: bot ${bot.id} does not support side ${s} of ${spec.scenarioId}`);

  const sessions = new Map<SideId, BotSession>();
  const rands = new Map<SideId, () => number>();
  const opened: BotSession[] = [];
  const transitions: Transition[] = [];
  let steps = 0;
  let state = game.state;
  try {
    for (const s of opponents) {
      const session = await bot.start({ scenario, side: s, engine, seed: spec.seed, ...(spec.balance.length > 0 ? { balance: spec.balance } : {}) });
      opened.push(session);
      sessions.set(s, session);
      rands.set(s, rngFor(spec.seed, s, bot.id));
    }

    /** Phi at each learner decision; the rewards are filled in when the next decision (or the end) is known. */
    const phis: number[] = [];
    while (!state.result && steps < maxSteps) {
      const decision = engine.currentDecision(state);
      if (!decision) throw new Error(`${where(spec)}: no pending decision at seq ${state.seq} of an unfinished game`);
      const owner = decision.owner;
      if (owner !== spec.side) {
        const action = await decide(engine, state, owner, sessions.get(owner)!, { rand: rands.get(owner)! });
        if (!action) throw new Error(`${where(spec)}: side ${owner} has no action to play at seq ${state.seq}`);
        state = engine.submit(state, action).state;
        steps++;
        continue;
      }
      const legal = engine.legalActions(state, owner);
      if (legal.length === 0) throw new Error(`${where(spec)}: the learner has no action to play at seq ${state.seq}`);
      const here = phi(engine, state, owner);
      let features: DecisionFeatures;
      let choice: PolicyChoice;
      let forced = false;
      try {
        const view = redactState(engine, state, owner);
        features = {
          context: contextFeaturesV2(view, owner, engine),
          candidates: legal.map((a) => {
            const c = candidateFeaturesV2(view, a, owner, engine);
            return { typeIndex: c.typeIndex, numeric: c.numeric };
          }),
        };
        if (legal.length === 1) {
          forced = true;
          choice = { chosen: 0, logp: 0, value: spec.forcedValue ? spec.forcedValue(features) : 0 };
        } else {
          choice = spec.policy(features);
        }
      } catch (e) {
        throw new Error(`${where(spec)}: the learner failed at seq ${state.seq}: ${e instanceof Error ? e.message : String(e)}`);
      }
      const { chosen, logp, value } = choice;
      if (!Number.isInteger(chosen) || chosen < 0 || chosen >= legal.length) {
        throw new Error(`${where(spec)}: the policy chose index ${String(chosen)} of ${legal.length} legal actions at seq ${state.seq}`);
      }
      if (!Number.isFinite(logp) || !Number.isFinite(value)) {
        throw new Error(`${where(spec)}: the policy returned a non-finite log-probability (${String(logp)}) or value (${String(value)}) at seq ${state.seq}`);
      }
      transitions.push({
        context: features.context,
        typeIndices: features.candidates.map((c) => c.typeIndex),
        numerics: features.candidates.map((c) => c.numeric),
        chosen,
        logp,
        value,
        reward: 0,
        forced,
        phi: here,
      });
      phis.push(here);
      state = engine.submit(state, legal[chosen]!).state;
      steps++;
    }

    const capped = !state.result;
    const result = outcomeOf(state.result, spec.side, capped);
    const terminal = transitions.length > 0 ? terminalReward(result) : 0;
    let shapingSum = 0;
    transitions.forEach((t, i) => {
      const last = i === transitions.length - 1;
      const shaped = shapedReward(spec.gamma, last ? 0 : phis[i + 1]!, phis[i]!);
      shapingSum += shaped;
      t.reward = shaped + (last ? terminal : 0);
    });
    return {
      transitions,
      shaping: { phiStart: transitions.length > 0 ? phis[0]! : null, shapingSum, terminal },
      result,
      counts: {
        decisions: transitions.length,
        forced: transitions.filter((t) => t.forced).length,
        candidates: transitions.reduce((s, t) => s + t.typeIndices.length, 0),
        capped: capped ? 1 : 0,
      },
      steps,
      opponentFingerprint: botFingerprint(bot),
    };
  } finally {
    for (const s of opened) {
      try {
        s.dispose();
      } catch (e) {
        process.emitWarning(`${where(spec)}: an opponent session did not dispose cleanly: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
