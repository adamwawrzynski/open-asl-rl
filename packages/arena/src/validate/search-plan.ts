import { LONG_SCENARIOS, expandGauntlet, type GauntletTask, type OpponentRole } from '../gauntlet';
import { GATE_SCENARIOS } from '../search/gate';
import { encodeVariant } from '../variant';
import { assertSeedPrefix, estimateSurveyCoreSeconds } from './plan';
import { SURVEY_CANARIES } from './scenarios';

/**
 * The games of the acceptance validation of the search bot (SEA-004, `arena validate --mode search`): the default
 * `heuristic2`, `mcts2` at the primary budget of the calibration (SEA-003) and, when it exists, `heuristic2-t1` play the same
 * fresh seeds (`sval-<k>`, each plain and mirrored) in the 14 `SEARCH_SCENARIOS`, in the `grid` line-of-sight mode; after that
 * the exploratory curve (`greedy2` and `mcts2` at the other grid budgets, on the first seeds of SV1). No game is played here.
 *
 * Mirroring is whatever `expandGauntlet` does for `mirrored: true` (the seed's antithesis, as in the fixes plan).
 */

/** The 14 `SEARCH_SCENARIOS` of SRC-001 (the fork's `search/scenarios.ts`; a test checks them against `searchesIn`). */
export const SEARCH_SCENARIOS: readonly string[] = GATE_SCENARIOS;

/** The seed prefix of SEA-004: disjoint from `tune-g`, `tune-d`, `cal`, `scal`, `gate`, `val`, `valb`, `fixv`, `arena` and `d<digits>`. */
export const SEARCH_SEED_PREFIX = 'sval';

export type SearchArmId = 'sv1' | 'sv2' | 'sv4';
export const SEARCH_ARM_IDS: readonly SearchArmId[] = ['sv1', 'sv2', 'sv4'];

/** Seeds per scenario of each arm (each seed plain and mirrored): SV1 44 games per scenario (616 per bot), SV2 and SV4 28 (392). */
export const SEARCH_ARM_SEEDS: Readonly<Record<SearchArmId, number>> = { sv1: 22, sv2: 14, sv4: 14 };

/**
 * Seeds per scenario of the exploratory curve: the first 7 seeds of SV1, 14 scenarios x 7 x 2 = 196 games per arm (the
 * design says 200; 196 is the nearest balanced design, every scenario with the same seeds, plain and mirrored).
 */
export const CURVE_SEEDS = 7;

export interface SearchArmDef {
  id: SearchArmId;
  /** The check the arm belongs to, for the report. */
  name: string;
  label: string;
  opponent: string;
  /** `defender`: the opponent defends, the bot attacks. `attacker`: the bot defends. */
  role: OpponentRole;
  scenarios: string[];
  seeds: number;
}

/** The three arms of games. SV3 (the canaries) is judged on the first 20 games per canary scenario of SV2; SV5 on all of them. */
export function searchArmDefs(seeds: Readonly<Record<SearchArmId, number>> = SEARCH_ARM_SEEDS): SearchArmDef[] {
  const scenarios = [...SEARCH_SCENARIOS];
  return [
    { id: 'sv1', name: 'SV1', label: 'attacker vs the default H2 defender, 14 scenarios', opponent: 'heuristic2', role: 'defender', scenarios, seeds: seeds.sv1 },
    { id: 'sv2', name: 'SV2', label: 'attacker vs pass, 14 scenarios (also SV3: the first 20 games per canary scenario)', opponent: 'pass', role: 'defender', scenarios, seeds: seeds.sv2 },
    { id: 'sv4', name: 'SV4', label: 'defender vs the default H2 attacker, 14 scenarios', opponent: 'heuristic2', role: 'attacker', scenarios, seeds: seeds.sv4 },
  ];
}

/**
 * The canary scenarios of SV3 among the 14: the pre-registered survey canaries (the scenarios in which the default attacker won
 * 10 of 10 plain-seed games against `pass` in the survey, `SURVEY_CANARIES`) restricted to the 14 `SEARCH_SCENARIOS`, sorted.
 * Never derived again from a new sample of games (10 games decide it, which is not stable).
 */
export function searchCanaries(): string[] {
  return SURVEY_CANARIES.filter((s) => SEARCH_SCENARIOS.includes(s)).sort();
}

/**
 * Refuses a seed prefix that is not the search validation's: `sval*` passes, and nothing else does (`assertSeedPrefix` runs
 * first for the message of a reserved prefix of another phase; it refuses `sval*` itself for the other validate modes).
 */
export function assertSearchSeedPrefix(prefix: string): void {
  if (prefix.startsWith(SEARCH_SEED_PREFIX)) return;
  assertSeedPrefix(prefix);
  throw new Error(`seed prefix "${prefix}" is not the search validation's: it must start with ${SEARCH_SEED_PREFIX} (SEA-004)`);
}

export type SearchBotKind = 'default' | 'candidate' | 'comparator' | 'exploratory';

export interface SearchPlanBot {
  /** `default`, `mcts2` (the primary budget), `t1`, `greedy2` or `mcts2@<sims>`. */
  label: string;
  spec: string;
  kind: SearchBotKind;
  /** The arms of SV1 to SV4 the bot plays (exploratory bots play none of them). */
  arms: SearchArmId[];
}

export interface SearchPlan {
  prefix: string;
  primaryBudget: number;
  grid: number[];
  arms: SearchArmDef[];
  /** Every bot, the exploratory ones last. */
  bots: SearchPlanBot[];
  /** The bots of the curve, in table order: the default, `greedy2`, then `mcts2` by budget (the primary one is `mcts2`). */
  curveBots: SearchPlanBot[];
  /** `heuristic2-t1` as an arm, or null: the comparison with tuned Heuristic 2 is then not possible. */
  t1: { spec: string } | null;
  /** The games of SV1 to SV4, once each, long scenarios first. */
  primaryGames: GauntletTask[];
  /** The games only the exploratory bots add (the default's and the primary bot's curve games are SV1's own). */
  exploratoryGames: GauntletTask[];
  /** Primary then exploratory. */
  games: GauntletTask[];
  /** Games of one bot in each arm. */
  perArm: Record<SearchArmId, number>;
  /** Unique games each bot plays (the curve's games of the exploratory bots under their label). */
  uniquePerBot: Record<string, number>;
  /** The tasks of one bot in one arm, in expansion order; throws when the bot does not play the arm. */
  armTasks(bot: string, arm: SearchArmId): GauntletTask[];
  /** The tasks of one bot on the curve's games (the first `curveSeeds` seeds of SV1). */
  curveTasks(bot: string): GauntletTask[];
}

export interface SearchPlanOptions {
  prefix: string;
  /** The primary budget of SEA-003: 4, 8, 16 or 32. */
  primaryBudget: number;
  /** The exploratory grid of the committed config (always contains the primary budget). */
  grid: readonly number[];
  /** Whether `heuristic2-t1` is in the registry of the engine. */
  hasT1: boolean;
  /** Test hooks. */
  seeds?: Readonly<Record<SearchArmId, number>>;
  curveSeeds?: number;
}

export const searchTaskId = (t: GauntletTask): string => `${JSON.stringify(Object.entries(t.bots).sort())}|${t.scenarioId}|${t.seed}|${t.mirror}`;
const rank = (t: GauntletTask): number => {
  const i = LONG_SCENARIOS.indexOf(t.scenarioId);
  return i === -1 ? LONG_SCENARIOS.length : i;
};

/** The unique tasks of the lists, long scenarios first, the order otherwise kept. */
export function uniqueSorted(lists: readonly (readonly GauntletTask[])[]): GauntletTask[] {
  const unique = new Map<string, GauntletTask>();
  for (const list of lists) for (const t of list) if (!unique.has(searchTaskId(t))) unique.set(searchTaskId(t), t);
  return [...unique.values()].map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);
}

/**
 * Plans the games. For each arm the games are expanded once for the default `heuristic2` (the same games for every bot) and each
 * bot's spec is put on the candidate's seat afterwards, so every arm is played on the same seeds. An arm with fewer games than
 * scenarios x seeds x 2 is refused instead of shrinking the denominator.
 */
export function buildSearchPlan(o: SearchPlanOptions): SearchPlan {
  assertSearchSeedPrefix(o.prefix);
  if (![4, 8, 16, 32].includes(o.primaryBudget)) throw new Error(`the primary budget must be 4, 8, 16 or 32, got ${o.primaryBudget}`);
  const grid = [...new Set(o.grid)].sort((a, b) => a - b);
  if (!grid.includes(o.primaryBudget)) throw new Error(`the grid ${grid.join(', ')} does not contain the primary budget ${o.primaryBudget}`);
  const curveSeeds = o.curveSeeds ?? CURVE_SEEDS;
  const arms = searchArmDefs(o.seeds);

  const bots: SearchPlanBot[] = [
    { label: 'default', spec: 'heuristic2', kind: 'default', arms: [...SEARCH_ARM_IDS] },
    { label: 'mcts2', spec: encodeVariant('mcts2', { sims: o.primaryBudget }), kind: 'candidate', arms: [...SEARCH_ARM_IDS] },
    ...(o.hasT1 ? [{ label: 't1', spec: 'heuristic2-t1', kind: 'comparator' as const, arms: ['sv1' as const] }] : []),
    { label: 'greedy2', spec: encodeVariant('greedy2', { k: 3 }), kind: 'exploratory', arms: [] },
    ...grid.filter((b) => b !== o.primaryBudget).map((b) => ({ label: `mcts2@${b}`, spec: encodeVariant('mcts2', { sims: b }), kind: 'exploratory' as const, arms: [] as SearchArmId[] })),
  ];

  const tasks = new Map<string, GauntletTask[]>();
  const baseOf = new Map<SearchArmId, GauntletTask[]>();
  for (const arm of arms) {
    const base = expandGauntlet({
      candidates: ['heuristic2'],
      opponents: [{ spec: arm.opponent, role: arm.role }],
      scenarios: arm.scenarios,
      seeds: { prefix: o.prefix, count: arm.seeds },
      mirrored: true,
      seats: 'attacker-only',
      los: 'grid',
    });
    const expected = arm.scenarios.length * arm.seeds * 2;
    if (base.length !== expected) throw new Error(`${arm.name}: ${base.length} games, expected ${expected} (a bot does not support its side in some scenario)`);
    baseOf.set(arm.id, base);
    for (const bot of bots.filter((b) => b.arms.includes(arm.id))) {
      tasks.set(`${bot.label}|${arm.id}`, base.map((t) => ({ ...t, candidate: bot.spec, bots: { ...t.bots, [t.candidateSide]: bot.spec } })));
    }
  }
  const seedIndex = (t: GauntletTask): number => Number(t.seed.slice(o.prefix.length + 1));
  const curveBase = baseOf.get('sv1')!.filter((t) => seedIndex(t) < curveSeeds);
  for (const bot of bots.filter((b) => b.kind === 'exploratory')) {
    tasks.set(`${bot.label}|curve`, curveBase.map((t) => ({ ...t, candidate: bot.spec, bots: { ...t.bots, [t.candidateSide]: bot.spec } })));
  }

  const armTasks = (bot: string, arm: SearchArmId): GauntletTask[] => {
    const got = tasks.get(`${bot}|${arm}`);
    if (got === undefined) throw new Error(`no games planned for ${bot} in ${arm}`);
    return got;
  };
  const curveTasks = (bot: string): GauntletTask[] => {
    const own = tasks.get(`${bot}|curve`);
    if (own !== undefined) return own;
    return armTasks(bot, 'sv1').filter((t) => seedIndex(t) < curveSeeds);
  };

  const primaryBots = bots.filter((b) => b.kind !== 'exploratory');
  const primaryGames = uniqueSorted(primaryBots.flatMap((b) => b.arms.map((a) => armTasks(b.label, a))));
  const exploratoryGames = uniqueSorted(bots.filter((b) => b.kind === 'exploratory').map((b) => curveTasks(b.label)));
  const curveBots = [
    bots.find((b) => b.label === 'default')!,
    bots.find((b) => b.label === 'greedy2')!,
    ...[...grid].map((budget) => bots.find((b) => b.label === (budget === o.primaryBudget ? 'mcts2' : `mcts2@${budget}`))!),
  ];
  const uniquePerBot: Record<string, number> = {};
  for (const b of bots) uniquePerBot[b.label] = b.kind === 'exploratory' ? curveTasks(b.label).length : uniqueSorted(b.arms.map((a) => armTasks(b.label, a))).length;
  const t1 = bots.find((b) => b.kind === 'comparator');
  return {
    prefix: o.prefix,
    primaryBudget: o.primaryBudget,
    grid,
    arms,
    bots,
    curveBots,
    t1: t1 === undefined ? null : { spec: t1.spec },
    primaryGames,
    exploratoryGames,
    games: [...primaryGames, ...exploratoryGames],
    perArm: Object.fromEntries(arms.map((a) => [a.id, armTasks('default', a.id).length])) as Record<SearchArmId, number>,
    uniquePerBot,
    armTasks,
    curveTasks,
  };
}

/** The budget of a `mcts2` plan bot (`null` for the others). */
function simsOf(bot: SearchPlanBot, primary: number): number | null {
  if (bot.label === 'mcts2') return primary;
  const m = /^mcts2@(\d+)$/.exec(bot.label);
  return m === null ? null : Number(m[1]);
}

export interface SearchEstimate {
  /** Estimated core-seconds, or null when the calibration p90 of the primary budget is not known. */
  coreSeconds: number | null;
  /** The mcts2 games priced at the calibration p90 of their budget; the rest at the survey rate of Heuristic 2. */
  searchGames: number;
}

/**
 * Core-seconds of the plan from the calibration: the `mcts2` games at the pooled p90 core-seconds per game of their budget
 * (an upper estimate: the mean is lower), the other bots at the survey rate of Heuristic 2 (`estimateSurveyCoreSeconds`, about
 * 3.2 per game; `greedy2` is priced the same, its cost was not calibrated). Null without the p90 of the primary budget.
 */
export function estimateSearchCoreSeconds(plan: SearchPlan, p90: Readonly<Record<number, number>> | undefined): SearchEstimate {
  if (p90 === undefined || !Number.isFinite(p90[plan.primaryBudget])) return { coreSeconds: null, searchGames: 0 };
  let total = 0;
  let searchGames = 0;
  for (const bot of plan.bots) {
    const games = plan.uniquePerBot[bot.label]!;
    const sims = simsOf(bot, plan.primaryBudget);
    const price = sims === null ? undefined : p90[sims];
    if (sims !== null && price !== undefined && Number.isFinite(price)) {
      total += games * price;
      searchGames += games;
    } else total += estimateSurveyCoreSeconds(games);
  }
  return { coreSeconds: total, searchGames };
}

const hours = (coreSeconds: number, workers: number): string => `${(coreSeconds / workers / 3600).toFixed(1)} h`;

/**
 * The plan as text (`arena validate --mode search --plan-only`, and printed before a run): games per arm and bot, the totals
 * of the primary validation and of the exploratory curve, the comparison with tuned Heuristic 2 and the estimate.
 */
export function formatSearchPlan(plan: SearchPlan, workers: number, p90?: Readonly<Record<number, number>>): string {
  const lines: string[] = [];
  lines.push(`search validation plan (SEA-004): seed prefix ${plan.prefix} (seeds ${plan.prefix}-0 ...), each seed plain and mirrored, LOS grid, primary budget ${plan.primaryBudget} simulations`);
  lines.push('');
  lines.push('games per bot and arm (before sharing):');
  for (const arm of plan.arms) {
    lines.push(`  ${arm.name.padEnd(3)}  ${String(plan.perArm[arm.id]).padStart(5)}  ${arm.label} (${arm.scenarios.length} scenarios x ${arm.seeds} seeds x 2)`);
  }
  lines.push('  SV3 (canaries) is judged on the first 20 games per canary scenario of SV2 (no extra play); SV5 on all games of SV1-SV4');
  lines.push(`  canary scenarios among the 14: ${searchCanaries().join(', ')}`);
  lines.push('');
  lines.push(`bots (${plan.bots.length}):`);
  for (const bot of plan.bots) lines.push(`  ${bot.label.padEnd(10)} ${String(plan.uniquePerBot[bot.label]).padStart(5)} unique games  ${bot.arms.length > 0 ? bot.arms.map((a) => a.toUpperCase()).join(', ') : `curve (${plan.curveTasks(bot.label).length} games, the first ${CURVE_SEEDS} seeds of SV1)`}  ${bot.spec}`);
  lines.push('');
  lines.push(plan.t1 === null ? 'heuristic2-t1 is not in the registry of this engine: the comparison with tuned Heuristic 2 is not possible (the result will say so)' : 'heuristic2-t1 exists: it is an arm of SV1, played afresh at this pin');
  lines.push(`primary: ${plan.primaryGames.length} games`);
  lines.push(`exploratory: ${plan.exploratoryGames.length} games (the curve: the default's and the primary bot's curve games are SV1's own)`);
  lines.push(`total: ${plan.games.length} games`);
  const est = estimateSearchCoreSeconds(plan, p90);
  if (est.coreSeconds === null) lines.push('estimated core-seconds: not estimated, no calibration p90 of the primary budget in the config');
  else lines.push(`estimated core-seconds, calibration p90 per game for the ${est.searchGames} mcts2 games and ${(3.2).toFixed(1)} per Heuristic 2 game for the rest: ${Math.round(est.coreSeconds)}; at ${workers} workers and perfect parallelism ${hours(est.coreSeconds, workers)} (the p90 is above the mean: expect less; overhead: expect more)`);
  return `${lines.join('\n')}\n`;
}
