import { LONG_SCENARIOS, expandGauntlet, type GauntletTask, type OpponentRole } from '../gauntlet';
import { assertSeedPrefix, estimateCoreSeconds, estimateSurveyCoreSeconds, SURVEY_CORE_SECONDS, SURVEY_GAMES, CALIBRATION_CORE_SECONDS, CALIBRATION_GAMES } from './plan';
import { RATED_SCENARIOS } from './scenarios';

/**
 * The games of the pre-registered validation of the Heuristic 2 play fixes (FIX-008, `arena validate --mode fixes`): the
 * candidate (the defaults with the six flags at 1) and, when it fails, each flag alone, against the default `heuristic2` on
 * the same fresh seeds (`fixv-<k>`, each plain and mirrored). No game is played here.
 *
 * The plan does not ask the engine whether it knows the six flags: the games are expanded for the default bot (a variant
 * of Heuristic 2 supports exactly the sides the default does) and the candidate's variant spec is put on the candidate's
 * seat afterwards. The run (`fixes-run.ts`) is what needs an engine pin that knows the flags.
 */

/** The six flags of the change, 0/1 parameters of Heuristic 2 (FIX-007), in the order of the requirements FIX-001 to FIX-006. */
export const FIX_FLAGS = ['fixVehicleInTarget', 'fixLosFp', 'fixOwnMeleeFire', 'fixSmallArmsVsVehicles', 'fixCcAttack', 'fixClearPosture'] as const;
export type FixFlag = (typeof FIX_FLAGS)[number];

/** The seed prefix of FIX-008: disjoint from `tune-g`, `tune-d`, `cal`, `scal`, `gate`, `val`, `valb`, `sval`, `arena` and `d<digits>`. */
export const FIXES_SEED_PREFIX = 'fixv';

export type FixArmId = 'f1' | 'f2' | 'f3h2' | 'f3r1' | 'f4att' | 'f4def';
export const FIX_ARM_IDS: readonly FixArmId[] = ['f1', 'f2', 'f3h2', 'f3r1', 'f4att', 'f4def'];

/** Seeds per scenario of each arm (each seed is played plain and mirrored): F1 and F2 40 games per scenario (1000), F3 and F4 20 (500 per arm). */
export const FIX_ARM_SEEDS: Readonly<Record<FixArmId, number>> = { f1: 20, f2: 20, f3h2: 10, f3r1: 10, f4att: 10, f4def: 10 };

export interface FixArmDef {
  id: FixArmId;
  /** The check the arm belongs to, for the report: `F1`, `F2`, `F3a` ... */
  name: string;
  label: string;
  opponent: string;
  /** `defender`: the opponent defends, the candidate attacks. `attacker`: the candidate defends. */
  role: OpponentRole;
  scenarios: string[];
  seeds: number;
}

/** The six arms. F5 (the per-scenario canaries) is judged on the games of F1. R1 is the registry bot `heuristic`. */
export function fixArmDefs(seeds: Readonly<Record<FixArmId, number>> = FIX_ARM_SEEDS): FixArmDef[] {
  const rated = [...RATED_SCENARIOS];
  return [
    { id: 'f1', name: 'F1', label: 'attacker vs pass, 25 rated scenarios (also F5: per scenario)', opponent: 'pass', role: 'defender', scenarios: rated, seeds: seeds.f1 },
    { id: 'f2', name: 'F2', label: 'attacker vs the default H2 defender, 25 rated scenarios', opponent: 'heuristic2', role: 'defender', scenarios: rated, seeds: seeds.f2 },
    { id: 'f3h2', name: 'F3a', label: 'defender vs the default H2 attacker, 25 rated scenarios', opponent: 'heuristic2', role: 'attacker', scenarios: rated, seeds: seeds.f3h2 },
    { id: 'f3r1', name: 'F3b', label: 'defender vs the R1 attacker (heuristic), 25 rated scenarios', opponent: 'heuristic', role: 'attacker', scenarios: rated, seeds: seeds.f3r1 },
    { id: 'f4att', name: 'F4a', label: 'attacker vs random, 25 rated scenarios', opponent: 'random', role: 'defender', scenarios: rated, seeds: seeds.f4att },
    { id: 'f4def', name: 'F4b', label: 'defender vs random, 25 rated scenarios', opponent: 'random', role: 'attacker', scenarios: rated, seeds: seeds.f4def },
  ];
}

export type FixOverrides = Record<string, number>;

/**
 * `heuristic2+<base64url(JSON of the overrides, keys sorted)>`: the encoding of `encodeVariant`, without its check that the
 * engine knows the keys (a plan is made before the engine pin that knows the flags). The arena validates the keys when the
 * bot is resolved, at the run.
 */
export function variantSpecOf(overrides: FixOverrides): string {
  const sorted: FixOverrides = {};
  for (const key of Object.keys(overrides).sort()) sorted[key] = overrides[key]!;
  return `heuristic2+${Buffer.from(JSON.stringify(sorted), 'utf8').toString('base64url')}`;
}

/** A bot of the validation: `full`, or one flag. */
export interface FixCandidate {
  /** `full` or the flag name. */
  label: string;
  /** The flags at 1. */
  flags: FixFlag[];
  overrides: FixOverrides;
  /** The variant spec that plays it. */
  spec: string;
}

function candidateOf(label: string, flags: readonly FixFlag[]): FixCandidate {
  const overrides = Object.fromEntries(flags.map((f) => [f, 1]));
  return { label, flags: [...flags], overrides, spec: variantSpecOf(overrides) };
}

/** The candidate of FIX-008: the defaults with the six flags at 1. */
export function fullCandidate(): FixCandidate {
  return candidateOf('full', FIX_FLAGS);
}

/** The six single-flag variants of the fallback, each the defaults with one flag at 1, labelled by the flag. */
export function singleFlagCandidates(): FixCandidate[] {
  return FIX_FLAGS.map((f) => candidateOf(f, [f]));
}

/**
 * Refuses a seed prefix that is not the fixes validation's: the reserved prefixes of the other phases (`assertSeedPrefix`
 * refuses `fixv*` itself, for the other validate modes, so this check lets `fixv*` through on its own), Stage A's `val` and
 * Stage B's `valb` (and anything else starting with `val`), and every prefix that does not start with `fixv`.
 */
export function assertFixesSeedPrefix(prefix: string): void {
  if (prefix.startsWith(FIXES_SEED_PREFIX)) return;
  assertSeedPrefix(prefix);
  if (prefix.startsWith('val')) throw new Error(`seed prefix "${prefix}" is reserved (val*): the Stage A and Stage B validations use val and valb, the fixes validation uses ${FIXES_SEED_PREFIX}`);
  throw new Error(`seed prefix "${prefix}" is not the fixes validation's: it must start with ${FIXES_SEED_PREFIX} (FIX-008)`);
}

/** `full`: the default and the full candidate. `flags`: the default and the six single-flag variants (only when the full candidate failed). */
export type FixStage = 'full' | 'flags';

export interface FixPlanBot {
  /** `default`, `full` or a flag name. */
  label: string;
  spec: string;
}

export interface FixesPlan {
  stage: FixStage;
  prefix: string;
  arms: FixArmDef[];
  bots: FixPlanBot[];
  /** Every game to play, once each (a game that two arms or two bots share is listed once), long scenarios first. */
  games: GauntletTask[];
  totalGames: number;
  /** Unique games each bot needs, by label. */
  uniquePerBot: Record<string, number>;
  /** Games of one bot in each arm (before sharing). */
  perArm: Record<FixArmId, number>;
  estCoreSeconds: number;
  surveyCoreSeconds: number;
  /** The tasks of one bot in one arm, in expansion order. */
  armTasks(bot: string, arm: FixArmId): GauntletTask[];
}

export interface FixesPlanOptions {
  prefix: string;
  stage: FixStage;
  /** Test hook: seeds per scenario of each arm. */
  seeds?: Readonly<Record<FixArmId, number>>;
}

const taskId = (t: GauntletTask): string => `${JSON.stringify(Object.entries(t.bots).sort())}|${t.scenarioId}|${t.seed}|${t.mirror}`;

/**
 * Plans the games of one stage: the default `heuristic2` and the candidate(s) of the stage play the six arms on seeds
 * `<prefix>-0 ...`. An arm with fewer games than scenarios x seeds x 2 (a bot that does not support a side) is refused instead
 * of shrinking the denominator.
 */
export function buildFixesPlan(o: FixesPlanOptions): FixesPlan {
  assertFixesSeedPrefix(o.prefix);
  const arms = fixArmDefs(o.seeds);
  const candidates = o.stage === 'full' ? [fullCandidate()] : singleFlagCandidates();
  const bots: FixPlanBot[] = [{ label: 'default', spec: 'heuristic2' }, ...candidates.map((c) => ({ label: c.label, spec: c.spec }))];

  const tasks = new Map<string, GauntletTask[]>();
  for (const arm of arms) {
    // The default expansion: a variant of Heuristic 2 supports the same sides, so it stands for every bot.
    const base = expandGauntlet({
      candidates: ['heuristic2'],
      opponents: [{ spec: arm.opponent, role: arm.role }],
      scenarios: arm.scenarios,
      seeds: { prefix: o.prefix, count: arm.seeds },
      mirrored: true,
      seats: 'attacker-only',
    });
    const expected = arm.scenarios.length * arm.seeds * 2;
    if (base.length !== expected) throw new Error(`${arm.name}: ${base.length} games, expected ${expected} (a bot does not support its side in some scenario)`);
    for (const bot of bots) {
      tasks.set(`${bot.label}|${arm.id}`, base.map((t) => ({ ...t, candidate: bot.spec, bots: { ...t.bots, [t.candidateSide]: bot.spec } })));
    }
  }

  const rank = (t: GauntletTask): number => {
    const i = LONG_SCENARIOS.indexOf(t.scenarioId);
    return i === -1 ? LONG_SCENARIOS.length : i;
  };
  const unique = new Map<string, GauntletTask>();
  const needed = new Map<string, Set<string>>();
  for (const [name, list] of tasks) {
    const label = name.slice(0, name.indexOf('|'));
    const ids = needed.get(label) ?? new Set<string>();
    needed.set(label, ids);
    for (const t of list) {
      ids.add(taskId(t));
      if (!unique.has(taskId(t))) unique.set(taskId(t), t);
    }
  }
  const games = [...unique.values()].map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);
  const perArm = Object.fromEntries(arms.map((a) => [a.id, tasks.get(`default|${a.id}`)!.length])) as Record<FixArmId, number>;
  return {
    stage: o.stage,
    prefix: o.prefix,
    arms,
    bots,
    games,
    totalGames: games.length,
    uniquePerBot: Object.fromEntries(bots.map((b) => [b.label, needed.get(b.label)!.size])),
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

/**
 * The plan as text (`arena validate --mode fixes --plan`, and printed before a run): games per arm, per bot, in total, the
 * flag-by-flag fallback that only runs when the full candidate fails, the estimated core-seconds and the 20-game timing probe.
 */
export function formatFixesPlan(plan: FixesPlan, workers: number, fallback?: FixesPlan): string {
  const lines: string[] = [];
  lines.push(`fixes validation plan (FIX-008): seed prefix ${plan.prefix} (seeds ${plan.prefix}-0 ...), each seed plain and mirrored`);
  lines.push('');
  lines.push('games per bot and arm (before sharing):');
  for (const arm of plan.arms) {
    lines.push(`  ${arm.name.padEnd(3)}  ${String(plan.perArm[arm.id]).padStart(5)}  ${arm.label} (${arm.scenarios.length} scenarios x ${arm.seeds} seeds x 2)`);
  }
  lines.push('  F5 (canaries) is judged on the F1 games, per scenario (40 each); F3 is judged on a and b together for lma-6');
  lines.push('  shared games are played once: the default\'s F3a games (defender vs the default H2 attacker) are its F2 games');
  lines.push('');
  lines.push(`bots (${plan.bots.length}, each plays the same games):`);
  for (const bot of plan.bots) lines.push(`  ${bot.label === 'default' ? 'default (heuristic2)' : bot.label}  ${plan.uniquePerBot[bot.label]} unique games`);
  lines.push('');
  lines.push(`total: ${plan.totalGames} games`);
  if (fallback !== undefined) {
    lines.push(`flag by flag (only when the full candidate is rejected; the default's games are the same ones and are not played again): ${fallback.bots.length - 1} single-flag variants, ${fallback.totalGames - fallback.uniquePerBot['default']!} further games, ${fallback.totalGames} in all for this stage alone, ${plan.totalGames + fallback.totalGames - fallback.uniquePerBot['default']!} with the full candidate`);
  }
  lines.push(`estimated core-seconds, survey timings (scaled from ${SURVEY_CORE_SECONDS} core-seconds for ${SURVEY_GAMES} games): ${Math.round(plan.surveyCoreSeconds)}; at ${workers} workers and perfect parallelism ${hours(plan.surveyCoreSeconds, workers)}, expect more with overhead`);
  lines.push(`estimated core-seconds, calibration rate (${CALIBRATION_CORE_SECONDS} core-seconds per ${CALIBRATION_GAMES} games): ${Math.round(plan.estCoreSeconds)}; at ${workers} workers ${hours(plan.estCoreSeconds, workers)} (a floor: it has none of the long scenarios)`);
  lines.push('both are estimates: time a 20-game probe (for example "arena run" of 20 games with the same --record) before committing the full run');
  return `${lines.join('\n')}\n`;
}
