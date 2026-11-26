import { isAbsolute } from 'node:path';
import { expandGauntlet, type GauntletTask, type OpponentRole } from '../gauntlet';
import { VALUE_PHASE_PREFIX, assertValuePhasePrefix, type ValuePhase } from '../seedPrefixes';
import { encodeVariant } from '../variant';
import { estimateSurveyCoreSeconds } from './plan';
import { SEARCH_SCENARIOS, searchCanaries, uniqueSorted } from './search-plan';
import { PRIMARY_BUDGETS, candidateLabel, valueGrid, type ValueCandidate } from './value-choice';

/**
 * The games of the value validation (`arena validate --mode value`): the SELECT phase (VEX-004: A0 and every candidate of the
 * grid, attacker vs the default H2 defender on `r4sel` seeds) and the ACCEPT phase (VEX-005: the chosen configuration, A0 and the
 * default Heuristic 2 on `r4acc` seeds). Built like R3's search plan: the games are expanded once for the default `heuristic2`
 * and each arm's spec is put on the candidate's seat afterwards, so every arm plays the same games (paired). No game is played here.
 */

export { VALUE_PHASE_PREFIX, assertValuePhasePrefix, type ValuePhase };

/** Seeds per scenario (each seed plain and mirrored): 8 in the select phase (224 games per arm), 22 for SV1 (616) and 14 for PASS and DEF (392). */
export const VALUE_SEEDS = { select: 8, sv1: 22, pass: 14, def: 14 } as const;
export type ValueSeeds = { [K in keyof typeof VALUE_SEEDS]: number };

export type ValueGroupId = 'select' | 'sv1' | 'pass' | 'def';
export type ValueArmKind = 'a0' | 'candidate' | 'h2';

export interface ValueArm {
  /** `a0`, `h2`, `candidate` (accept phase), or `s<sims>o<opponentTurns>` (select phase). */
  id: string;
  label: string;
  spec: string;
  kind: ValueArmKind;
  /** The configuration of a candidate; null for A0 and the default H2. */
  config: ValueCandidate | null;
}

export interface ValueGroup {
  id: ValueGroupId;
  /** `SELECT`, `SV1`, `PASS`, `DEF`. */
  name: string;
  label: string;
  opponent: string;
  /** `defender`: the opponent defends and the arm attacks. `attacker`: the arm defends. */
  role: OpponentRole;
  seeds: number;
  scenarios: string[];
  armIds: string[];
}

export interface ValuePlan {
  phase: ValuePhase;
  prefix: string;
  primaryBudget: number;
  groups: ValueGroup[];
  arms: ValueArm[];
  /** The unique games, long scenarios first. */
  games: GauntletTask[];
  /** Games of one arm in each group. */
  perGroup: Partial<Record<ValueGroupId, number>>;
  /** The tasks of an arm in a group, in expansion order; throws when the arm does not play the group. */
  armTasks(arm: string, group: ValueGroupId): GauntletTask[];
  /** The unique games of an arm over its groups. */
  gamesOfArm(arm: string): GauntletTask[];
}

export interface ValuePlanOptions {
  phase: ValuePhase;
  prefix: string;
  /** The primary budget of `experiments/r3-search.json`: 4, 8, 16 or 32. */
  primaryBudget: number;
  /** Absolute path of the model JSON (it is in the spec of every candidate). */
  modelPath: string;
  /** The chosen configuration (accept phase). */
  chosen?: ValueCandidate;
  /** Test hook. */
  seeds?: Partial<ValueSeeds>;
}

/** The spec of A0 (R3's `mcts2` at P) and of a candidate (the model's absolute path, `opponentTurns` and `sims`, keys in the arena's sorted order). */
export const a0Spec = (primaryBudget: number): string => encodeVariant('mcts2', { sims: primaryBudget });
export const candidateSpec = (c: ValueCandidate, modelPath: string): string => encodeVariant('mcts2', { sims: c.sims, opponentTurns: c.opponentTurns, value: modelPath });

function groupDefs(phase: ValuePhase, seeds: ValueSeeds, selectArmIds: string[]): ValueGroup[] {
  const scenarios = [...SEARCH_SCENARIOS];
  if (phase === 'select') {
    return [{ id: 'select', name: 'SELECT', label: 'attacker vs the default H2 defender, 14 scenarios', opponent: 'heuristic2', role: 'defender', seeds: seeds.select, scenarios, armIds: selectArmIds }];
  }
  return [
    { id: 'sv1', name: 'SV1', label: 'attacker vs the default H2 defender, 14 scenarios (VC1, VC2, the gain over plain H2)', opponent: 'heuristic2', role: 'defender', seeds: seeds.sv1, scenarios, armIds: ['candidate', 'a0', 'h2'] },
    { id: 'pass', name: 'PASS', label: 'attacker vs pass, 14 scenarios (VC3, and VC4 on the first 20 games per canary scenario)', opponent: 'pass', role: 'defender', seeds: seeds.pass, scenarios, armIds: ['candidate', 'h2'] },
    { id: 'def', name: 'DEF', label: 'defender vs the default H2 attacker, 14 scenarios (VC5)', opponent: 'heuristic2', role: 'attacker', seeds: seeds.def, scenarios, armIds: ['candidate', 'h2'] },
  ];
}

/**
 * Plans the games of a phase. Refuses a seed prefix of another phase, a primary budget outside 4, 8, 16, 32, a model path that is
 * not absolute, and, in the accept phase, a configuration that is missing or not in the grid of the primary budget.
 */
export function buildValuePlan(o: ValuePlanOptions): ValuePlan {
  assertValuePhasePrefix(o.prefix, o.phase);
  if (!PRIMARY_BUDGETS.includes(o.primaryBudget)) throw new Error(`the primary budget must be ${PRIMARY_BUDGETS.join(', ')}, got ${o.primaryBudget}`);
  if (!isAbsolute(o.modelPath)) throw new Error(`the model path must be absolute (it is part of every candidate's spec), got ${o.modelPath}`);
  const grid = valueGrid(o.primaryBudget);
  const seeds: ValueSeeds = { ...VALUE_SEEDS, ...o.seeds };

  const arms: ValueArm[] = [{ id: 'a0', label: `A0: mcts2 at ${o.primaryBudget} simulations (R3, hand-weighted evaluation)`, spec: a0Spec(o.primaryBudget), kind: 'a0', config: null }];
  if (o.phase === 'select') {
    for (const c of grid) arms.push({ id: `s${c.sims}o${c.opponentTurns}`, label: `candidate ${candidateLabel(c)}`, spec: candidateSpec(c, o.modelPath), kind: 'candidate', config: c });
  } else {
    const c = o.chosen;
    if (c === undefined) throw new Error('the accept phase needs the chosen configuration: run the select phase first');
    if (!grid.some((g) => g.sims === c.sims && g.opponentTurns === c.opponentTurns)) {
      throw new Error(`the chosen configuration (sims ${c.sims}, opponentTurns ${c.opponentTurns}) is not in the grid of the primary budget ${o.primaryBudget} (${grid.map(candidateLabel).join('; ')}): run the select phase first`);
    }
    arms.unshift({ id: 'candidate', label: `candidate ${candidateLabel(c)}`, spec: candidateSpec(c, o.modelPath), kind: 'candidate', config: c });
    arms.push({ id: 'h2', label: 'the default Heuristic 2', spec: 'heuristic2', kind: 'h2', config: null });
  }
  const groups = groupDefs(o.phase, seeds, arms.map((a) => a.id));

  const tasks = new Map<string, GauntletTask[]>();
  for (const g of groups) {
    const base = expandGauntlet({
      candidates: ['heuristic2'],
      opponents: [{ spec: g.opponent, role: g.role }],
      scenarios: g.scenarios,
      seeds: { prefix: o.prefix, count: g.seeds },
      mirrored: true,
      seats: 'attacker-only',
      los: 'grid',
    });
    const expected = g.scenarios.length * g.seeds * 2;
    if (base.length !== expected) throw new Error(`${g.name}: ${base.length} games, expected ${expected} (a bot does not support its side in some scenario)`);
    for (const id of g.armIds) {
      const arm = arms.find((a) => a.id === id)!;
      tasks.set(`${id}|${g.id}`, base.map((t) => ({ ...t, candidate: arm.spec, bots: { ...t.bots, [t.candidateSide]: arm.spec } })));
    }
  }
  const armTasks = (arm: string, group: ValueGroupId): GauntletTask[] => {
    const got = tasks.get(`${arm}|${group}`);
    if (got === undefined) throw new Error(`no games planned for ${arm} in ${group}`);
    return got;
  };
  const gamesOfArm = (arm: string): GauntletTask[] => uniqueSorted(groups.filter((g) => g.armIds.includes(arm)).map((g) => armTasks(arm, g.id)));
  const games = uniqueSorted(arms.map((a) => gamesOfArm(a.id)));
  const perGroup: Partial<Record<ValueGroupId, number>> = {};
  for (const g of groups) perGroup[g.id] = armTasks(g.armIds[0]!, g.id).length;
  return { phase: o.phase, prefix: o.prefix, primaryBudget: o.primaryBudget, groups, arms, games, perGroup, armTasks, gamesOfArm };
}

export interface ValueArmEstimate {
  id: string;
  label: string;
  /** Unique games of the arm. */
  games: number;
  /** null: not calibrated (the arm's `sims` is not in the calibration table, or `opponentTurns` is 0). */
  coreSeconds: number | null;
}

export interface ValueEstimate {
  arms: ValueArmEstimate[];
  /** The sum of the calibrated arms; null when no arm could be priced. */
  coreSeconds: number | null;
  /** Arms that print `not calibrated`. */
  uncalibrated: number;
}

/**
 * Core-seconds of the plan from R3's calibration: an arm with `opponentTurns` 1 (A0 included: R3's bot) at the pooled p90 core-seconds
 * per game of its `sims` (an upper estimate; the learned value is priced as the hand-weighted one), the default H2 at the survey rate.
 * An arm at a `sims` that is not in the table, or with `opponentTurns` 0 (R3 did not calibrate its cost), is `not calibrated`:
 * no number is invented for it and it is left out of the total.
 */
export function estimateValueCoreSeconds(plan: ValuePlan, p90: Readonly<Record<number, number>> | undefined): ValueEstimate {
  const arms = plan.arms.map((a): ValueArmEstimate => {
    const games = plan.gamesOfArm(a.id).length;
    if (a.kind === 'h2') return { id: a.id, label: a.label, games, coreSeconds: estimateSurveyCoreSeconds(games) };
    const sims = a.kind === 'a0' ? plan.primaryBudget : a.config!.sims;
    const price = a.kind === 'candidate' && a.config!.opponentTurns === 0 ? undefined : p90?.[sims];
    return { id: a.id, label: a.label, games, coreSeconds: price !== undefined && Number.isFinite(price) ? games * price : null };
  });
  const priced = arms.filter((a) => a.coreSeconds !== null);
  return { arms, coreSeconds: priced.length === 0 ? null : priced.reduce((s, a) => s + a.coreSeconds!, 0), uncalibrated: arms.filter((a) => a.coreSeconds === null).length };
}

const hours = (coreSeconds: number, workers: number): string => `${(coreSeconds / workers / 3600).toFixed(1)} h`;

/** The plan as text (`arena validate --mode value --plan-only`, and printed before a run). */
export function formatValuePlan(plan: ValuePlan, workers: number, p90?: Readonly<Record<number, number>>): string {
  const lines: string[] = [];
  lines.push(`value validation plan, ${plan.phase} phase (${plan.phase === 'select' ? 'VEX-004' : 'VEX-005'}): seed prefix ${plan.prefix} (seeds ${plan.prefix}-0 ...), each seed plain and mirrored, LOS grid, primary budget ${plan.primaryBudget} simulations`);
  lines.push('');
  lines.push('games per arm in each group (before sharing):');
  for (const g of plan.groups) lines.push(`  ${g.name.padEnd(6)} ${String(plan.perGroup[g.id]).padStart(5)}  ${g.label} (${g.scenarios.length} scenarios x ${g.seeds} seeds x 2; arms: ${g.armIds.join(', ')})`);
  if (plan.phase === 'accept') lines.push('  VC4 (canaries) is judged on the first 20 games per canary scenario of PASS (no extra play)');
  lines.push(`  canary scenarios among the 14: ${searchCanaries().join(', ')}`);
  lines.push('');
  const est = estimateValueCoreSeconds(plan, p90);
  lines.push(`arms (${plan.arms.length}):`);
  for (const a of plan.arms) {
    const e = est.arms.find((x) => x.id === a.id)!;
    lines.push(`  ${a.id.padEnd(9)} ${String(e.games).padStart(5)} unique games  ${e.coreSeconds === null ? 'not calibrated' : `est ${Math.round(e.coreSeconds)} core-s`}  ${a.label}  ${a.spec}`);
  }
  lines.push('');
  lines.push(`total: ${plan.games.length} games${plan.phase === 'accept' ? " (the default H2's DEF games are SV1 games of the same seeds, played once)" : ''}`);
  if (est.coreSeconds === null) lines.push('estimated core-seconds: not estimated, no calibration p90 of the arms in the R3 config');
  else {
    lines.push(`estimated core-seconds of the calibrated arms (R3 p90 per game of their budget; Heuristic 2 at the survey rate): ${Math.round(est.coreSeconds)}; at ${workers} workers and perfect parallelism ${hours(est.coreSeconds, workers)} (the p90 is above the mean: expect less; overhead: expect more)`);
    if (est.uncalibrated > 0) lines.push(`${est.uncalibrated} arm(s) are not calibrated (opponentTurns 0 or a budget outside the R3 table): they are not in the estimate`);
  }
  return `${lines.join('\n')}\n`;
}
