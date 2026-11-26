import { expandGauntlet, type GauntletTask } from '../gauntlet';
import { attackerOfScenario } from '../attacker';
import { scenarioById } from '@asl/content';
import { GATE_SCENARIOS } from '../search/gate';
import { estimateSurveyCoreSeconds } from '../validate/plan';
import { decodeVariant } from '../variant';
import { assertImitationPrefix } from '../seedPrefixes';
import type { Teacher } from './teacher';

/** The seed family of the training games (IME-001): only the data-play command (and the generic `arena run`) plays it. */
export const IMITATION_SEED_PREFIX = 'r5trn';

export interface ImitationPlan {
  prefix: string;
  teacher: Teacher;
  seedsPerScenario: number;
  scenarios: readonly string[];
  /** Every game of the data play: the teacher as attacker against the default H2 defender, then as defender against the default H2 attacker. */
  games: GauntletTask[];
  /** The games per group: the teacher attacks (`attacker`) or defends (`defender`). */
  perGroup: { attacker: number; defender: number };
}

/**
 * The games of the data play (IME-001): the teacher plays both seats against the default `heuristic2` (as attacker against the
 * default defender, as defender against the default attacker), on the 14 `SEARCH_SCENARIOS`, in `grid` line of sight, with
 * seeds `<prefix>-0 .. <prefix>-(n-1)`, each plain and mirrored. Refuses any seed prefix that does not start with `r5trn`.
 */
export function buildImitationPlan(o: { prefix: string; teacher: Teacher; seedsPerScenario: number }): ImitationPlan {
  assertImitationPrefix(o.prefix, 'imitation-play');
  const scenarios = [...GATE_SCENARIOS];
  const games = expandGauntlet({
    candidates: [o.teacher.spec],
    opponents: [
      { spec: 'heuristic2', role: 'defender' },
      { spec: 'heuristic2', role: 'attacker' },
    ],
    scenarios,
    seeds: { prefix: o.prefix, count: o.seedsPerScenario },
    mirrored: true,
    seats: 'attacker-only',
    los: 'grid',
  });
  const expected = scenarios.length * o.seedsPerScenario * 2 * 2;
  if (games.length !== expected) throw new Error(`the data play has ${games.length} games, expected ${expected} (a bot does not support its side in some scenario)`);
  const attacking = games.filter((g) => g.candidateSide === attackerOfScenario(scenarioById(g.scenarioId)!)).length;
  return { prefix: o.prefix, teacher: o.teacher, seedsPerScenario: o.seedsPerScenario, scenarios, games, perGroup: { attacker: attacking, defender: games.length - attacking } };
}

export interface ImitationEstimate {
  /** Estimated core-seconds, or null when the teacher's cost is not known. */
  coreSeconds: number | null;
  /** What the estimate rests on (printed with it). */
  basis: string;
}

/**
 * Core-seconds of the plan. An `mcts2` teacher is priced at the pooled p90 core-seconds per game of its budget in the R3
 * calibration (`p90CoreSecondsPerGame`; an upper estimate, the mean is lower; the default Heuristic 2 opponent is inside the
 * measured game); any other teacher (a Heuristic 2 variant) at the survey rate of Heuristic 2 (about 3.2 per game). Null when the
 * budget of an `mcts2` teacher was not calibrated.
 */
export function estimateImitationCoreSeconds(plan: ImitationPlan, p90: Readonly<Record<number, number>> | undefined): ImitationEstimate {
  const decoded = decodeVariant(plan.teacher.spec);
  if (decoded?.base !== 'mcts2') {
    return { coreSeconds: estimateSurveyCoreSeconds(plan.games.length), basis: `the survey rate of Heuristic 2 (${(estimateSurveyCoreSeconds(1)).toFixed(1)} core-seconds per game): the teacher ${plan.teacher.id} is not a search bot` };
  }
  const sims = typeof decoded.overrides['sims'] === 'number' ? decoded.overrides['sims'] : null;
  const price = sims === null ? undefined : p90?.[sims];
  if (sims === null || price === undefined || !Number.isFinite(price)) {
    return { coreSeconds: null, basis: `no R3 calibration p90 for ${sims ?? 'the default'} simulations (the teacher's budget): the cost cannot be estimated` };
  }
  return { coreSeconds: plan.games.length * price, basis: `the R3 calibration p90 of ${price.toFixed(1)} core-seconds per game at ${sims} simulations` };
}

/** The plan as text (`arena imitation-play --plan-only`, and printed before a run). */
export function formatImitationPlan(plan: ImitationPlan, estimate: ImitationEstimate, budget: number, workers: number): string {
  const lines: string[] = [];
  lines.push(`imitation data play plan (IME-001): seed prefix ${plan.prefix} (seeds ${plan.prefix}-0 ... ${plan.prefix}-${plan.seedsPerScenario - 1}), each seed plain and mirrored, LOS grid`);
  lines.push(`teacher ${plan.teacher.id}: ${plan.teacher.spec}`);
  lines.push(`  reason: ${plan.teacher.reason}`);
  lines.push(`  source: ${plan.teacher.source}`);
  lines.push('');
  lines.push(`${plan.games.length} games on ${plan.scenarios.length} scenarios x ${plan.seedsPerScenario} seeds x 2 (plain, mirrored) x 2 groups:`);
  lines.push(`  attacker group ${String(plan.perGroup.attacker).padStart(5)}  the teacher attacks, default heuristic2 defends`);
  lines.push(`  defender group ${String(plan.perGroup.defender).padStart(5)}  the teacher defends, default heuristic2 attacks`);
  lines.push('  samples come only from the teacher seat (IMD-003); records are written with --record actions');
  if (estimate.coreSeconds === null) lines.push(`estimated core-seconds: not estimated: ${estimate.basis}; budget ${budget}`);
  else {
    lines.push(`estimated ${Math.round(estimate.coreSeconds)} core-seconds (${estimate.basis}); budget ${budget} core-seconds`);
    lines.push(`  at ${workers} workers and perfect parallel efficiency: ${(estimate.coreSeconds / workers / 3600).toFixed(1)} h of wall time`);
  }
  return `${lines.join('\n')}\n`;
}
