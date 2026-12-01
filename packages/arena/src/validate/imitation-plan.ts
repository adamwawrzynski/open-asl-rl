import { expandGauntlet, type GauntletTask, type OpponentRole } from '../gauntlet';
import { assertImitationPrefix } from '../seedPrefixes';
import { canonicalSpec, decodeVariant } from '../variant';
import { estimateSurveyCoreSeconds } from './plan';
import { SEARCH_SCENARIOS, searchCanaries, uniqueSorted } from './search-plan';

/**
 * The games of the acceptance run of the imitation student (`arena validate --mode imitation`, IME-004). Built like the value
 * validation's accept plan: the games are expanded once for the default `heuristic2` and each arm's spec is put on the arm's
 * seat afterwards, so every arm plays the same games (paired). Three groups: ATT (the arm as attacker against the default H2
 * defender: student, default H2 and the teacher), PASS (as attacker against `pass`: student and default H2) and DEF (as
 * defender against the default H2 attacker: student and default H2). No game is played here.
 */

/** The seed family of the acceptance run of R5 (IME-001), the default one: only `arena validate --mode imitation` takes it. R5b's is `r5bacc` (IMF-005), named by the experiment configuration. */
export const IMITATION_ACCEPT_PREFIX = 'r5acc';

/** Seeds per scenario (each seed plain and mirrored): 22 for ATT (616 games per arm) and 14 for PASS and DEF (392). */
export const IMITATION_SEEDS = { att: 22, pass: 14, def: 14 } as const;
export type ImitationSeeds = { [K in keyof typeof IMITATION_SEEDS]: number };

export type ImitationGroupId = 'att' | 'pass' | 'def';
export type ImitationArmId = 'student' | 'h2' | 'teacher';
export type TeacherKind = 'search' | 'heuristic2';

export interface ImitationArm {
  id: ImitationArmId;
  label: string;
  spec: string;
}

export interface ImitationGroup {
  id: ImitationGroupId;
  /** `ATT`, `PASS`, `DEF`. */
  name: string;
  label: string;
  opponent: string;
  /** `defender`: the opponent defends and the arm attacks. `attacker`: the arm defends. */
  role: OpponentRole;
  seeds: number;
  scenarios: string[];
  armIds: ImitationArmId[];
}

export interface ImitationPlan {
  prefix: string;
  teacherId: string;
  teacherKind: TeacherKind;
  groups: ImitationGroup[];
  /** The arms in the order student, default H2, teacher. */
  arms: ImitationArm[];
  /** The unique games, long scenarios first. */
  games: GauntletTask[];
  /** Games of one arm in each group. */
  perGroup: Record<ImitationGroupId, number>;
  /** The tasks of an arm in a group, in expansion order; throws when the arm does not play the group. */
  armTasks(arm: ImitationArmId, group: ImitationGroupId): GauntletTask[];
  /** The unique games of an arm over its groups. */
  gamesOfArm(arm: ImitationArmId): GauntletTask[];
}

export interface ImitationPlanOptions {
  /** `r5acc*`, or `r5bacc*` when the experiment configuration names it as its acceptance prefix. */
  prefix: string;
  /** The acceptance prefix the experiment configuration names (`acceptSeedPrefix`): `r5acc` (the default) or `r5bacc`. The prefix must start with it. */
  acceptPrefix?: string;
  /** The student's spec: the `imit` variant of the model path. */
  studentSpec: string;
  teacher: { id: string; spec: string };
  /** Test hook. */
  seeds?: Partial<ImitationSeeds>;
}

/** `search` for a search bot (`mcts2`, `greedy2`), `heuristic2` for anything else (a registered Heuristic 2 variant): the two cost rules of PC3. */
export function teacherKindOf(spec: string): TeacherKind {
  const base = decodeVariant(spec)?.base;
  return base === 'mcts2' || base === 'greedy2' ? 'search' : 'heuristic2';
}

const GROUP_DEFS: readonly { id: ImitationGroupId; name: string; label: string; opponent: string; role: OpponentRole; armIds: ImitationArmId[] }[] = [
  { id: 'att', name: 'ATT', label: 'attacker vs the default H2 defender, 14 scenarios (PC1, PC2, PC3, PC7, the gain over plain H2)', opponent: 'heuristic2', role: 'defender', armIds: ['student', 'h2', 'teacher'] },
  { id: 'pass', name: 'PASS', label: 'attacker vs pass, 14 scenarios (PC4)', opponent: 'pass', role: 'defender', armIds: ['student', 'h2'] },
  { id: 'def', name: 'DEF', label: 'defender vs the default H2 attacker, 14 scenarios (PC5)', opponent: 'heuristic2', role: 'attacker', armIds: ['student', 'h2'] },
];

/**
 * Plans the games. Refuses a seed prefix that does not start with the acceptance prefix of the configuration (`r5acc`, or `r5bacc` for R5b), a teacher that is the student or the default Heuristic 2 (the
 * comparison would be vacuous), and a bot that does not support its side in some scenario (a group never shrinks its denominator).
 */
export function buildImitationAcceptPlan(o: ImitationPlanOptions): ImitationPlan {
  assertImitationPrefix(o.prefix, 'validate-imitation', o.acceptPrefix);
  const teacherSpec = canonicalSpec(o.teacher.spec);
  if (teacherSpec === canonicalSpec(o.studentSpec)) throw new Error(`the teacher ${o.teacher.id} is the student's own spec: the teacher arm must be another bot`);
  if (teacherSpec === 'heuristic2') throw new Error('the teacher is the default Heuristic 2, which is the comparator of every group: the teacher arm must be another bot');
  const seeds: ImitationSeeds = { ...IMITATION_SEEDS, ...o.seeds };
  const teacherKind = teacherKindOf(teacherSpec);
  const arms: ImitationArm[] = [
    { id: 'student', label: 'the student (imit)', spec: canonicalSpec(o.studentSpec) },
    { id: 'h2', label: 'the default Heuristic 2', spec: 'heuristic2' },
    { id: 'teacher', label: `the teacher (${o.teacher.id})`, spec: teacherSpec },
  ];
  const specOf = (id: ImitationArmId): string => arms.find((a) => a.id === id)!.spec;
  const groups: ImitationGroup[] = GROUP_DEFS.map((d) => ({ id: d.id, name: d.name, label: d.label, opponent: d.opponent, role: d.role, seeds: seeds[d.id], scenarios: [...SEARCH_SCENARIOS], armIds: [...d.armIds] }));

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
      const spec = specOf(id);
      tasks.set(`${id}|${g.id}`, base.map((t) => ({ ...t, candidate: spec, bots: { ...t.bots, [t.candidateSide]: spec } })));
    }
  }
  const armTasks = (arm: ImitationArmId, group: ImitationGroupId): GauntletTask[] => {
    const got = tasks.get(`${arm}|${group}`);
    if (got === undefined) throw new Error(`no games planned for ${arm} in ${group}`);
    return got;
  };
  const gamesOfArm = (arm: ImitationArmId): GauntletTask[] => uniqueSorted(groups.filter((g) => g.armIds.includes(arm)).map((g) => armTasks(arm, g.id)));
  const games = uniqueSorted(arms.map((a) => gamesOfArm(a.id)));
  const perGroup = Object.fromEntries(groups.map((g) => [g.id, armTasks(g.armIds[0]!, g.id).length])) as Record<ImitationGroupId, number>;
  return { prefix: o.prefix, teacherId: o.teacher.id, teacherKind, groups, arms, games, perGroup, armTasks, gamesOfArm };
}

export interface ImitationArmEstimate {
  id: ImitationArmId;
  label: string;
  /** Unique games of the arm. */
  games: number;
  /** null: not calibrated. */
  coreSeconds: number | null;
}

export interface ImitationAcceptEstimate {
  arms: ImitationArmEstimate[];
  /** The sum of the calibrated arms; null when no arm could be priced. */
  coreSeconds: number | null;
  /** Arms that print `not calibrated`. */
  uncalibrated: number;
}

/**
 * Core-seconds of the plan: the default H2 at the survey rate, an `mcts2` teacher at the pooled p90 core-seconds per game of its
 * budget in the R3 calibration (a budget that is not in the table is not priced), a Heuristic 2 variant teacher at the survey rate.
 * The student is never priced here: its cost is what the run measures (the cost pass of IME-003 is the earlier estimate), so it
 * stays out of the total and says `not calibrated`.
 */
export function estimateImitationAcceptCoreSeconds(plan: ImitationPlan, p90: Readonly<Record<number, number>> | undefined): ImitationAcceptEstimate {
  const arms = plan.arms.map((a): ImitationArmEstimate => {
    const games = plan.gamesOfArm(a.id).length;
    if (a.id === 'student') return { id: a.id, label: a.label, games, coreSeconds: null };
    if (a.id === 'h2' || plan.teacherKind === 'heuristic2') return { id: a.id, label: a.label, games, coreSeconds: estimateSurveyCoreSeconds(games) };
    const decoded = decodeVariant(a.spec);
    const sims = decoded?.base === 'mcts2' && typeof decoded.overrides['sims'] === 'number' ? decoded.overrides['sims'] : null;
    const price = sims === null ? undefined : p90?.[sims];
    return { id: a.id, label: a.label, games, coreSeconds: price !== undefined && Number.isFinite(price) ? games * price : null };
  });
  const priced = arms.filter((a) => a.coreSeconds !== null);
  return { arms, coreSeconds: priced.length === 0 ? null : priced.reduce((s, a) => s + a.coreSeconds!, 0), uncalibrated: arms.filter((a) => a.coreSeconds === null).length };
}

const hours = (coreSeconds: number, workers: number): string => `${(coreSeconds / workers / 3600).toFixed(1)} h`;

/** The plan as text (`arena validate --mode imitation --plan-only`, and printed before a run). */
export function formatImitationAcceptPlan(plan: ImitationPlan, workers: number, p90?: Readonly<Record<number, number>>): string {
  const lines: string[] = [];
  lines.push(`imitation acceptance plan (IME-004): seed prefix ${plan.prefix} (seeds ${plan.prefix}-0 ...), each seed plain and mirrored, LOS grid; the teacher is ${plan.teacherId} (${plan.teacherKind === 'search' ? 'a search bot' : 'a Heuristic 2 variant'})`);
  lines.push('');
  lines.push('games per arm in each group (before sharing):');
  for (const g of plan.groups) lines.push(`  ${g.name.padEnd(6)} ${String(plan.perGroup[g.id]).padStart(5)}  ${g.label} (${g.scenarios.length} scenarios x ${g.seeds} seeds x 2; arms: ${g.armIds.join(', ')})`);
  lines.push('  PC7 (canaries) is judged on the first 20 canary games of ATT (no extra play)');
  lines.push(`  canary scenarios among the 14: ${searchCanaries().join(', ')}`);
  lines.push('');
  const est = estimateImitationAcceptCoreSeconds(plan, p90);
  lines.push(`arms (${plan.arms.length}; the teacher plays ATT only):`);
  for (const a of plan.arms) {
    const e = est.arms.find((x) => x.id === a.id)!;
    lines.push(`  ${a.id.padEnd(8)} ${String(e.games).padStart(5)} unique games  ${e.coreSeconds === null ? 'not calibrated' : `est ${Math.round(e.coreSeconds)} core-s`}  ${a.label}  ${a.spec}`);
  }
  lines.push('');
  lines.push(`total: ${plan.games.length} games`);
  if (est.coreSeconds === null) lines.push('estimated core-seconds: not estimated, no calibration p90 of the arms in the R3 config');
  else {
    lines.push(`estimated core-seconds of the calibrated arms (the teacher at the R3 p90 per game of its budget, Heuristic 2 at the survey rate): ${Math.round(est.coreSeconds)}; at ${workers} workers and perfect parallelism ${hours(est.coreSeconds, workers)} (the p90 is above the mean: expect less; overhead: expect more)`);
    if (est.uncalibrated > 0) lines.push(`${est.uncalibrated} arm(s) are not calibrated (the student's cost is what the cost pass and this run measure): they are not in the estimate`);
  }
  return `${lines.join('\n')}\n`;
}
