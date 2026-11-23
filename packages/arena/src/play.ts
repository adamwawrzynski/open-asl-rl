import { REMOTE_PREFIX, decide, remoteBot, resolveBot, rngFor, type BotRuntime, type BotSession, type SearchSession } from '@asl/bots';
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
  type SeatSearchStats,
} from './record';
import { isVariantSpec, resolveVariant } from './variant';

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
  /**
   * Fingerprints (`botFingerprint`) by bot spec, as the caller keyed the task with. A bot that resolves to another
   * fingerprint than the one given fails the game, so a record never disagrees with its key. Without it the key is
   * built from the bots the game resolved.
   */
  fingerprints?: Record<string, string>;
  /**
   * Called with a message when something went wrong after the game was played, such as a bot session whose `dispose`
   * threw. The game is still a good record; without a handler the message is emitted as a process warning.
   */
  onWarning?(message: string): void;
  /**
   * Resolves a bot spec to its runtime; default `resolveSpec`. A hook for a caller that plays a bot it built itself (the
   * timed `mcts2` of the cost calibration); the pool never sets it, so recorded runs always resolve specs by the rules above.
   */
  resolveBot?(spec: string): Promise<BotRuntime>;
}

const DEFAULT_MAX_STEPS = 6000;
const DEFAULT_CHECKPOINT_EVERY = 50;

function scenarioFor(task: GameTask) {
  const base = scenarioById(task.scenarioId);
  if (!base) throw new Error(`unknown scenario ${task.scenarioId}`);
  return task.balance.length > 0 ? applyBalance(base, task.balance) : base;
}

/** What identifies a bot in a task key and in the run: id, version and a hash of its parameters. */
export function botFingerprint(bot: BotRuntime): string {
  return `${bot.id}@${bot.version}#${bot.describe().paramsHash}`;
}

/**
 * The bot a spec names: `remote:<URL>` connects to the bot served there (one `/describe` request),
 * `heuristic2+<overrides>` is a self-describing Heuristic 2 variant (`resolveVariant`, which throws on a malformed
 * one), anything else is a registered bot id (`resolveBot`). Specs are plain strings, so they travel to worker threads, which resolve them
 * again for themselves.
 */
export async function resolveSpec(spec: string): Promise<BotRuntime> {
  if (spec.startsWith(REMOTE_PREFIX)) return remoteBot(spec.slice(REMOTE_PREFIX.length));
  return isVariantSpec(spec) ? resolveVariant(spec) : resolveBot(spec);
}

/** The fingerprint a task key uses for `spec`: the supplied one, else a local bot's own. A remote bot needs one. */
export function fingerprintOf(spec: string, fingerprints: Record<string, string> | undefined): string {
  const given = fingerprints !== undefined && Object.hasOwn(fingerprints, spec) ? fingerprints[spec] : undefined;
  if (given !== undefined) return given;
  if (spec.startsWith(REMOTE_PREFIX)) throw new Error(`fingerprint for remote bot ${spec} required`);
  return botFingerprint(isVariantSpec(spec) ? resolveVariant(spec) : resolveBot(spec));
}

/**
 * Identifies a game task: a hash of its canonical fields, the scenario's rules version and the fingerprint of each
 * bot (`id@version#paramsHash`). Two tasks with one key play the same game, so a resumed run can skip finished keys.
 * `fingerprints` maps bot specs to fingerprints; a local bot without an entry is resolved from the registry, a remote
 * one (which cannot be resolved synchronously) must have one. A remote bot is identified by its fingerprint alone,
 * so a key does not depend on the address it was served from.
 */
export function taskKey(task: GameTask, fingerprints?: Record<string, string>): string {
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
      .map(([side, spec]) => {
        const print = fingerprintOf(spec, fingerprints);
        return [side, spec.startsWith(REMOTE_PREFIX) ? print : spec, print];
      }),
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
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const every = opts.checkpointEvery ?? DEFAULT_CHECKPOINT_EVERY;
  const seed = gameSeed(task);
  const game = newGame(scenario, seed, { los: task.los });
  const { engine } = game;
  const sides = [...game.state.sides];

  const resolved = new Map<SideId, BotRuntime>();
  const prints: Record<string, string> = {};
  for (const side of sides) {
    const spec = task.bots[side];
    if (spec === undefined) throw new Error(`no bot given for side ${side}`);
    const bot = await (opts.resolveBot ?? resolveSpec)(spec);
    const print = botFingerprint(bot);
    const expected = opts.fingerprints?.[spec];
    if (expected !== undefined && expected !== print) throw new Error(`bot ${spec} is now ${print}, but the run was keyed with ${expected}`);
    resolved.set(side, bot);
    prints[spec] = print;
  }
  const key = taskKey(task, { ...prints, ...opts.fingerprints });

  const bots = {} as Record<SideId, BotSpec>;
  const sessions = new Map<SideId, BotSession>();
  const rands = new Map<SideId, () => number>();
  const opened: BotSession[] = [];
  try {
    for (const side of sides) {
      const spec = task.bots[side]!;
      const bot = resolved.get(side)!;
      if (!bot.supports(scenario, side)) throw new Error(`bot ${bot.id} does not support side ${side} of ${task.scenarioId}`);
      const d = bot.describe();
      bots[side] = {
        id: bot.id,
        version: bot.version,
        name: bot.name,
        params: d.params,
        paramsHash: d.paramsHash,
        ...(spec.startsWith(REMOTE_PREFIX) ? { endpoint: spec.slice(REMOTE_PREFIX.length) } : {}),
      };
      const session = await bot.start({ scenario, side, engine, seed: task.seed, ...(task.balance.length > 0 ? { balance: task.balance } : {}) });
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

    // A search bot's session reports its statistics (SRC-007): one entry per seat that has such a session.
    const searchStats: SeatSearchStats = {};
    for (const [side, session] of sessions) {
      if (typeof (session as Partial<SearchSession>).stats === 'function') searchStats[side] = (session as SearchSession).stats();
    }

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
      ...(Object.keys(searchStats).length > 0 ? { searchStats } : {}),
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
    // A bot that cannot clean up must neither skip the other sessions nor turn a finished game into an error.
    for (const s of opened) {
      try {
        s.dispose();
      } catch (e) {
        const message = `a bot session of ${key} did not dispose cleanly: ${e instanceof Error ? e.message : String(e)}`;
        if (opts.onWarning) opts.onWarning(message);
        else process.emitWarning(message);
      }
    }
  }
}
