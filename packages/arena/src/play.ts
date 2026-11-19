import { decide, resolveBot, rngFor, type BotRuntime, type BotSession } from '@asl/bots';
import { applyBalance, newGame, rulesetFor, scenarioById } from '@asl/content';
import { hashValue, type Action, type GameState, type LoggedEvent, type SideId } from '@asl/engine';
import { observeVictory } from '@asl/rules';
import type { RunRef } from './provenance';
import {
  buildTrajectory,
  gameSeed,
  type BotSpec,
  type GameRecord,
  type LosMode,
  type ProgressItem,
  type RecordMode,
} from './record';

/** One game to play: a scenario, the bot on each side, and the seed (the mirrored game plays the seed's antithesis). */
export interface GameTask {
  scenarioId: string;
  balance: string[];
  los: LosMode;
  bots: Record<SideId, string>;
  seed: string;
  mirror: boolean;
}

export interface PlayOptions {
  run: RunRef;
  record: RecordMode;
  /** Actions after which an unfinished game is stopped as `capped`. Default 6000. */
  maxSteps?: number;
  /** A checkpoint is written every this many actions (and always at the last one). Default 50. */
  checkpointEvery?: number;
}

const DEFAULT_MAX_STEPS = 6000;
const DEFAULT_CHECKPOINT_EVERY = 50;

function scenarioFor(task: GameTask) {
  const base = scenarioById(task.scenarioId);
  if (!base) throw new Error(`unknown scenario ${task.scenarioId}`);
  return task.balance.length > 0 ? applyBalance(base, task.balance) : base;
}

/** What identifies a bot in a task key: id, version and a hash of its parameters. */
function botPrint(bot: BotRuntime): string {
  return `${bot.id}@${bot.version}#${bot.describe().paramsHash}`;
}

/**
 * Identifies a game task: a hash of its canonical fields, the scenario's rules version and the fingerprint of each
 * bot (`id@version#paramsHash`). Two tasks with one key play the same game, so a resumed run can skip finished keys.
 */
export function taskKey(task: GameTask): string {
  const scenario = scenarioFor(task);
  return hashValue({
    scenarioId: task.scenarioId,
    balance: [...task.balance].sort(),
    los: task.los,
    seed: task.seed,
    mirror: task.mirror,
    rulesVersion: rulesetFor(scenario).versionHash,
    bots: Object.entries(task.bots)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([side, botId]) => [side, botId, botPrint(resolveBot(botId))]),
  });
}

function progressOf(observations: ReturnType<typeof observeVictory>, sides: SideId[]): Record<SideId, ProgressItem[]> {
  const out = Object.fromEntries(sides.map((s) => [s, [] as ProgressItem[]])) as Record<SideId, ProgressItem[]>;
  for (const o of observations) {
    (out[o.side] ??= []).push({
      id: o.id,
      achieved: o.achieved,
      metrics: o.metrics.map((m) => ({ id: m.id, current: m.current, required: m.required })),
    });
  }
  return out;
}

/** Plays one bot-vs-bot game to its end (or `maxSteps`) and returns it as a record that `verifyRecord` accepts. */
export async function playGame(task: GameTask, opts: PlayOptions): Promise<GameRecord> {
  const started = performance.now();
  const scenario = scenarioFor(task);
  const key = taskKey(task);
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const every = opts.checkpointEvery ?? DEFAULT_CHECKPOINT_EVERY;
  const seed = gameSeed(task);
  const game = newGame(scenario, seed, { los: task.los });
  const { engine } = game;
  const sides = [...game.state.sides];

  const bots = {} as Record<SideId, BotSpec>;
  const sessions = new Map<SideId, BotSession>();
  const rands = new Map<SideId, () => number>();
  const opened: BotSession[] = [];
  try {
    for (const side of sides) {
      const botId = task.bots[side];
      if (botId === undefined) throw new Error(`no bot given for side ${side}`);
      const bot = resolveBot(botId);
      if (!bot.supports(scenario, side)) throw new Error(`bot ${bot.id} does not support side ${side} of ${task.scenarioId}`);
      const d = bot.describe();
      bots[side] = { id: bot.id, version: bot.version, name: bot.name, params: d.params, paramsHash: d.paramsHash };
      const session = await bot.start({ scenario, side, engine, seed: task.seed });
      opened.push(session);
      sessions.set(side, session);
      // One generator per side and game, so a bot's choices form a single deterministic stream.
      rands.set(side, rngFor(task.seed, side, bot.id));
    }

    const actions: Action[] = [];
    const states: GameState[] = [];
    const events: LoggedEvent[] = [...game.events];
    const checkpoints: { seq: number; hash: string }[] = [];
    let state = game.state;
    while (!state.result && actions.length < maxSteps) {
      const decision = engine.currentDecision(state);
      if (!decision) throw new Error(`no pending decision at seq ${state.seq} of an unfinished game`);
      const side = decision.owner;
      const action = await decide(engine, state, side, sessions.get(side)!, { rand: rands.get(side)! });
      if (!action) throw new Error(`side ${side} has no action to play at seq ${state.seq}`);
      const t = engine.submit(state, action);
      state = t.state;
      actions.push(action);
      if (opts.record !== 'actions') states.push(state);
      if (opts.record === 'events') events.push(...t.events);
      if (actions.length % every === 0) checkpoints.push({ seq: state.seq, hash: hashValue(state) });
    }
    // The final checkpoint pins the end state, which a capped game has neither a result nor (in `actions` mode) a trajectory for.
    if (actions.length % every !== 0 || actions.length === 0) checkpoints.push({ seq: state.seq, hash: hashValue(state) });

    return {
      v: 1,
      key,
      run: opts.run,
      rulesVersion: engine.ruleset.versionHash,
      los: task.los,
      scenarioId: task.scenarioId,
      balance: task.balance,
      seed: task.seed,
      mirror: task.mirror,
      bots,
      actions,
      checkpoints,
      ...(opts.record !== 'actions' ? { trajectory: buildTrajectory(game.state, states) } : {}),
      ...(opts.record === 'events' ? { events } : {}),
      result: state.result ?? null,
      capped: !state.result,
      steps: actions.length,
      ms: performance.now() - started,
      progress: progressOf(observeVictory(engine.env(state)), sides),
    };
  } finally {
    for (const s of opened) s.dispose();
  }
}
