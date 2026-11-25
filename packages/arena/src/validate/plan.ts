import { HELD_OUT_SCENARIOS } from '../tune/config';
import { LONG_SCENARIOS, expandGauntlet, type GauntletTask, type OpponentRole } from '../gauntlet';
import { R4_PREFIX_OWNERS, R5_PREFIX_OWNERS } from '../seedPrefixes';
import { RATED_SCENARIOS } from './scenarios';

/**
 * The games of the acceptance validation (TUN-007): which games the default vector and each candidate play, on the same
 * fresh seeds (`val-<k>`, each plain and mirrored), and how much work that is. No game is played here.
 */

export type ArmId = 'v1' | 'v2' | 'v3' | 'v4' | 'v5' | 'v6';

/** Seeds per scenario of every arm; each seed is played plain and mirrored, so an arm has scenarios x seeds x 2 games. */
export const DEFAULT_ARM_SEEDS: Readonly<Record<ArmId, number>> = {
  v1: 20, // 25 scenarios x 40 = 1000 games vs the default H2 defender
  v2: 10, // 25 x 20 = 500 vs pass
  v3: 10, // per canary 10 plain + 10 mirrored = 20 vs pass (the same seeds as V2: these games are played once)
  v4: 25, // 4 held-out x 50 = 200 vs the default H2 defender (the first 20 seeds are V1's)
  v5: 10, // 25 x 20 = 500, the candidate as defender vs the default H2 attacker
  v6: 10, // 25 x 20 = 500 vs random (the requirement names no count: the same as V2)
};

export interface ArmDef {
  id: ArmId;
  /** What the arm judges, for the report. */
  label: string;
  opponent: string;
  /** `defender`: the opponent defends, the candidate attacks. `attacker`: the candidate defends. */
  role: OpponentRole;
  scenarios: string[];
  /** Seeds per scenario. */
  seeds: number;
}

/** The six arms. `canaries` are the scenarios of V3 (each must be one of the 25 rated scenarios). */
export function armDefs(canaries: readonly string[], seeds: Readonly<Record<ArmId, number>> = DEFAULT_ARM_SEEDS): ArmDef[] {
  const outside = canaries.filter((id) => !RATED_SCENARIOS.includes(id));
  if (outside.length > 0) throw new Error(`canary scenario(s) ${outside.join(', ')} are not among the 25 rated scenarios`);
  const rated = [...RATED_SCENARIOS];
  return [
    { id: 'v1', label: 'attacker vs the default H2 defender, 25 rated scenarios', opponent: 'heuristic2', role: 'defender', scenarios: rated, seeds: seeds.v1 },
    { id: 'v2', label: 'attacker vs pass, 25 rated scenarios', opponent: 'pass', role: 'defender', scenarios: rated, seeds: seeds.v2 },
    { id: 'v3', label: 'attacker vs pass on the canary scenarios', opponent: 'pass', role: 'defender', scenarios: [...canaries], seeds: seeds.v3 },
    { id: 'v4', label: 'attacker vs the default H2 defender, held-out scenarios', opponent: 'heuristic2', role: 'defender', scenarios: [...HELD_OUT_SCENARIOS], seeds: seeds.v4 },
    { id: 'v5', label: 'defender vs the default H2 attacker, 25 rated scenarios', opponent: 'heuristic2', role: 'attacker', scenarios: rated, seeds: seeds.v5 },
    { id: 'v6', label: 'attacker vs random, 25 rated scenarios', opponent: 'random', role: 'defender', scenarios: rated, seeds: seeds.v6 },
  ];
}

/** Seed prefixes of other phases and baselines: a validation seed must not start like any of them. */
const RESERVED_PREFIXES = ['tune', 'cal', 'gate', 'scal', 'sval', 'arena', 'fixv', ...Object.keys(R4_PREFIX_OWNERS), ...Object.keys(R5_PREFIX_OWNERS)];

/** Refuses a seed prefix that is empty or could collide with the seeds of the campaign (`tune-g*`), calibration (`cal*`), search gate (`gate*`, `scal*`, `sval*`), baselines (`arena-*`, `d<digits>*`), the play-fixes validation (`fixv*`, which only `--mode fixes` uses, through its own check) and the learned-value experiment (`r4trn*`, `r4sel*`, `r4acc*`, VEX-001: `r4trn` is `arena run`'s, the other two belong to `--mode value`, which has its own check) and the imitation experiment (`r5trn*`, `r5acc*`, IME-001: `r5trn` is `arena run`'s and the data play's, `r5acc` belongs to `--mode imitation`). */
export function assertSeedPrefix(prefix: string): void {
  if (prefix.length === 0) throw new Error('the seed prefix must not be empty');
  const clash = RESERVED_PREFIXES.find((r) => prefix.startsWith(r)) ?? (/^d\d/.test(prefix) ? 'd<digits>' : undefined);
  if (clash !== undefined) throw new Error(`seed prefix "${prefix}" is reserved (${clash}*): validation seeds must be disjoint from the training, calibration, gate and baseline seeds`);
}

export const CALIBRATION_CORE_SECONDS = 472;
export const CALIBRATION_GAMES = 320;

/** Core-seconds of `games` games at the calibrated 472 core-seconds per 320 games (1.475 per game). */
export function estimateCoreSeconds(games: number): number {
  return (games * CALIBRATION_CORE_SECONDS) / CALIBRATION_GAMES;
}

/**
 * The survey's timings (25 scenarios: 2.5 s per game against pass, 2.9 s against random, 3.6 s against a live H2 defender,
 * the three long scenarios included) applied to this validation give about 31 000 core-seconds for the default and 3
 * candidates (9660 games). It is scaled by the number of games of a plan.
 */
export const SURVEY_CORE_SECONDS = 31000;
export const SURVEY_GAMES = 9660;

/** Core-seconds of `games` games at the survey-based 31 000 core-seconds per 9660 games (about 3.2 per game). */
export function estimateSurveyCoreSeconds(games: number): number {
  return (games * SURVEY_CORE_SECONDS) / SURVEY_GAMES;
}

export interface PlanBot {
  /** `default`, or the parameter hash of the candidate. */
  label: string;
  /** The bot spec the games use: `heuristic2` for the default, a variant spec for a candidate. */
  spec: string;
}

export interface Plan {
  prefix: string;
  arms: ArmDef[];
  bots: PlanBot[];
  /** Every game to play, once each (a game that two arms share is listed once), long scenarios first. */
  games: GauntletTask[];
  totalGames: number;
  /**
   * Unique games each bot needs, by label. The default needs fewer than a candidate: its defender games against the
   * default attacker (V5) are its attacker games against the default defender (V1), the same games.
   */
  uniquePerBot: Record<string, number>;
  /** Games of one bot in each arm (before sharing). */
  perArm: Record<ArmId, number>;
  /** Core-seconds at the calibration's rate: a floor (its game mix has none of the long scenarios). */
  estCoreSeconds: number;
  /** Core-seconds scaled from the survey's timings, which include the long scenarios. */
  surveyCoreSeconds: number;
  /** The tasks of one bot in one arm, in expansion order. */
  armTasks(bot: string, arm: ArmId): GauntletTask[];
}

export interface PlanOptions {
  prefix: string;
  candidates: readonly { hash: string; spec: string }[];
  canaries: readonly string[];
  seeds?: Readonly<Record<ArmId, number>>;
}

const taskId = (t: GauntletTask): string => `${JSON.stringify(Object.entries(t.bots).sort())}|${t.scenarioId}|${t.seed}|${t.mirror}`;

/**
 * Plans the games: the default vector (`heuristic2`) and every candidate play the six arms on seeds `<prefix>-0 ...`.
 * Equal candidates (one hash) are one. An arm whose games are fewer than scenarios x seeds x 2 (a bot that does not
 * support a side) is refused instead of shrinking the denominator.
 */
export function buildPlan(o: PlanOptions): Plan {
  assertSeedPrefix(o.prefix);
  const arms = armDefs(o.canaries, o.seeds);
  const bots: PlanBot[] = [{ label: 'default', spec: 'heuristic2' }];
  for (const c of o.candidates) if (!bots.some((b) => b.label === c.hash)) bots.push({ label: c.hash, spec: c.spec });

  const tasks = new Map<string, GauntletTask[]>();
  for (const bot of bots) {
    for (const arm of arms) {
      const got = expandGauntlet({
        candidates: [bot.spec],
        opponents: [{ spec: arm.opponent, role: arm.role }],
        scenarios: arm.scenarios,
        seeds: { prefix: o.prefix, count: arm.seeds },
        mirrored: true,
        seats: 'attacker-only',
      });
      const expected = arm.scenarios.length * arm.seeds * 2;
      if (got.length !== expected) {
        throw new Error(`${arm.id.toUpperCase()}: ${got.length} games for ${bot.label}, expected ${expected} (a bot does not support its side in some scenario)`);
      }
      tasks.set(`${bot.label}|${arm.id}`, got);
    }
  }

  const rank = (t: GauntletTask): number => {
    const i = LONG_SCENARIOS.indexOf(t.scenarioId);
    return i === -1 ? LONG_SCENARIOS.length : i;
  };
  const unique = new Map<string, GauntletTask>();
  const needed = new Map<string, Set<string>>(); // bot label -> unique game ids it needs
  for (const [name, list] of tasks) {
    const label = name.slice(0, name.lastIndexOf('|'));
    const ids = needed.get(label) ?? new Set<string>();
    needed.set(label, ids);
    for (const t of list) {
      ids.add(taskId(t));
      if (!unique.has(taskId(t))) unique.set(taskId(t), t);
    }
  }
  const games = [...unique.values()].map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);

  const perArm = Object.fromEntries(arms.map((a) => [a.id, tasks.get(`default|${a.id}`)!.length])) as Record<ArmId, number>;
  const uniquePerBot = Object.fromEntries(bots.map((b) => [b.label, needed.get(b.label)!.size]));
  return {
    prefix: o.prefix,
    arms,
    bots,
    games,
    totalGames: games.length,
    uniquePerBot,
    perArm,
    estCoreSeconds: estimateCoreSeconds(games.length),
    surveyCoreSeconds: estimateSurveyCoreSeconds(games.length),
    armTasks: (bot, arm) => {
      const got = tasks.get(`${bot}|${arm}`);
      if (got === undefined) throw new Error(`no games planned for ${bot} in ${arm}`);
      return got;
    },
  };
}

const hours = (coreSeconds: number, workers: number): string => `${(coreSeconds / workers / 3600).toFixed(2)} h`;

/** The plan as text: games per arm, per bot, in total, and the estimated core-seconds (`arena validate --plan`). */
export function formatPlan(plan: Plan, workers: number): string {
  const lines: string[] = [];
  lines.push(`validation plan: seed prefix ${plan.prefix} (seeds ${plan.prefix}-0 ...), each seed plain and mirrored`);
  lines.push('');
  lines.push('games per bot and arm (before sharing):');
  for (const arm of plan.arms) {
    lines.push(`  ${arm.id.toUpperCase()}  ${String(plan.perArm[arm.id]).padStart(5)}  ${arm.label} (${arm.scenarios.length} scenarios x ${arm.seeds} seeds x 2)`);
  }
  lines.push('  shared games are played once: V3 is inside V2, the first 20 seeds of V4 are V1\'s, and the default\'s V5 games are its V1 games');
  lines.push('');
  lines.push(`bots (${plan.bots.length}, each plays the same games):`);
  for (const bot of plan.bots) lines.push(`  ${bot.label === 'default' ? 'default (heuristic2)' : bot.label.slice(0, 12)}  ${plan.uniquePerBot[bot.label]} unique games`);
  lines.push('');
  lines.push(`total: ${plan.totalGames} games`);
  lines.push(`estimated core-seconds, survey timings (long scenarios included, scaled from ${SURVEY_CORE_SECONDS} core-seconds for ${SURVEY_GAMES} games): ${Math.round(plan.surveyCoreSeconds)}; at ${workers} workers and perfect parallelism ${hours(plan.surveyCoreSeconds, workers)}, expect more with overhead`);
  lines.push(`estimated core-seconds, calibration rate (${CALIBRATION_CORE_SECONDS} core-seconds per ${CALIBRATION_GAMES} games): ${Math.round(plan.estCoreSeconds)}; at ${workers} workers ${hours(plan.estCoreSeconds, workers)}. This one is only a floor: the calibration game mix has none of the long scenarios (sk-s34, sk-s36, sk-s28), which V1 and V4 include, and games against pass or random and as defender cost differently`);
  lines.push('both are estimates: time a 20-game probe (for example "arena run" of 20 games with the same --record) before committing the full run');
  return `${lines.join('\n')}\n`;
}
