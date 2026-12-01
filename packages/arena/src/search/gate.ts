/**
 * Predictive validity gate of the state evaluation (EVL-003).
 *
 * Pure statistics, no engine: the rows are produced elsewhere (the fork's extractor) as the value
 * `evaluate(view, attacker)` at the end of Player Turn 2 and 4 of finished games, together with the final winner.
 * The gate passes iff the pooled ROC AUC over all (game, turn) observations reaches the threshold (default 0.65).
 * The bootstrap interval resamples clusters of (scenario, seed), seeded, because games sharing a seed are correlated; it
 * is informative only, the decision uses the point estimate. The gate is only valid with at least 12 distinct seeds in
 * every expected scenario (the 14 search scenarios; a scenario without rows has 0 seeds); otherwise it is marked invalid
 * (not failed) and no decision is taken.
 */

/** One observation: the attacker's evaluation at the end of Player Turn `turn` of one game. */
export interface GateRow {
  scenario: string;
  game: string;
  /** The game's seed from its record: games of one (scenario, seed) are correlated and form one bootstrap cluster. */
  seed: string;
  attackerWon: boolean;
  turn: 2 | 4;
  value: number;
}

export interface GateOptions {
  /** Pooled AUC needed to pass (default 0.65). */
  threshold?: number;
  /** Seed of the bootstrap generator (default 1). */
  seed?: number;
  /** Bootstrap resamples (default 2000). */
  resamples?: number;
  /** The scenarios the records must cover (default: the 14 search scenarios, `GATE_SCENARIOS`); a missing one has 0 seeds. */
  expectedScenarios?: readonly string[];
  /** Counts the extractor excluded before the rows were written; echoed into the result and the report. */
  excluded?: Excluded;
}

/** What the extractor left out of the AUC: games without a winner (draws, capped) and positions at which the game was already finished. */
export interface Excluded {
  noWinner: number;
  finished: number;
}

export interface GateResult {
  pooledAuc: number;
  /**
   * 95% percentile bootstrap interval of the pooled AUC over clusters of (scenario, seed); [NaN, NaN] when it cannot be formed or when more
   * than 5% of the resamples were dropped as single-class (the interval would be conditioned on both classes).
   */
  pooledAucCi: [number, number];
  /** Bootstrap resamples drawn, and the ones that held both classes (the others have no AUC and are dropped). */
  bootstrapResamples: number;
  bootstrapUsed: number;
  /** Number of (scenario, seed) clusters the bootstrap resamples. */
  bootstrapClusters: number;
  perTurn: { turn: number; auc: number; n: number }[];
  /**
   * `games` counts distinct games and `seeds` distinct seeds; `n` counts rows (observations), `wins` and `losses` the
   * rows with the attacker winning or losing.
   */
  perScenario: { scenario: string; auc: number; games: number; seeds: number; n: number; wins: number; losses: number }[];
  /** Required distinct seeds per scenario, and the scenarios present with fewer (sorted). */
  minSeeds: number;
  scenariosBelowMinSeeds: string[];
  /** False when a scenario has fewer than `minSeeds` seeds: the gate is then invalid (neither passed nor failed). */
  valid: boolean;
  /** The extractor's exclusion counts, null when the rows file did not carry them. */
  excluded: Excluded | null;
  threshold: number;
  /** True only for a valid gate at or above the threshold. */
  pass: boolean;
  reason: string;
}

export const DEFAULT_THRESHOLD = 0.65;
/** The 14 `SEARCH_SCENARIOS` of SRC-001 (the fork's `search/scenarios.ts`): the scenarios the gate records must cover. */
export const GATE_SCENARIOS: readonly string[] = [
  'sk-s7', 'sk-s8', 'sk-s19', 'sk-s28', 'sk-s29', 'sk-s31', 'sk-s33',
  'lma-6', 'lma-7', 'lma-8', 'lma-9', 'lma-10', 'demo-crossroads', 'demo-armor',
];
/** Largest share of bootstrap resamples that may be dropped as single-class before the interval is withheld. */
const MAX_DROPPED = 0.05;
/** EVL-003: the records cover at least this many distinct seeds per scenario, else the gate is invalid. */
export const MIN_SEEDS_PER_SCENARIO = 12;
const DEFAULT_RESAMPLES = 2000;
const DEFAULT_SEED = 1;

/**
 * ROC AUC by the rank-sum (Mann-Whitney) statistic: the probability that a random positive scores above a random
 * negative, ties counting 0.5. NaN when one class is empty.
 */
export function auc(scores: number[], positives: boolean[]): number {
  const n = scores.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[a]! - scores[b]!);
  let nPos = 0;
  let rankSumPos = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && scores[order[j + 1]!] === scores[order[i]!]) j++;
    // 1-based ranks i+1 .. j+1 share their mean (ties)
    const meanRank = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) {
      if (positives[order[k]!]) {
        nPos++;
        rankSumPos += meanRank;
      }
    }
    i = j + 1;
  }
  const nNeg = n - nPos;
  if (nPos === 0 || nNeg === 0) return Number.NaN;
  return (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

function aucOfRows(rows: readonly GateRow[]): number {
  return auc(rows.map((r) => r.value), rows.map((r) => r.attackerWon));
}

/** mulberry32: small seeded RNG so the bootstrap is reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Linear-interpolated percentile of an ascending-sorted array, q in [0, 1]. */
function percentile(sorted: number[], q: number): number {
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo]!;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

/**
 * Percentile bootstrap (2.5 / 97.5) of the pooled AUC over clusters of (scenario, seed): games sharing a seed are
 * correlated, so a cluster (all its games, all their turns) is the resampling unit, drawn with replacement.
 */
function bootstrapCi(
  rows: readonly GateRow[],
  resamples: number,
  seed: number,
): { ci: [number, number]; used: number; clusters: number } {
  const byCluster = new Map<string, GateRow[]>();
  for (const r of rows) {
    const key = `${r.scenario}\u0000${r.seed}`;
    const group = byCluster.get(key);
    if (group) group.push(r);
    else byCluster.set(key, [r]);
  }
  const clusters = [...byCluster.values()];
  if (clusters.length === 0) return { ci: [Number.NaN, Number.NaN], used: 0, clusters: 0 };
  const rand = mulberry32(seed);
  const stats: number[] = [];
  for (let b = 0; b < resamples; b++) {
    const picked: GateRow[] = [];
    for (let c = 0; c < clusters.length; c++) picked.push(...clusters[Math.floor(rand() * clusters.length)]!);
    const a = aucOfRows(picked);
    if (!Number.isNaN(a)) stats.push(a);
  }
  if (stats.length === 0 || stats.length < (1 - MAX_DROPPED) * resamples) {
    return { ci: [Number.NaN, Number.NaN], used: stats.length, clusters: clusters.length };
  }
  stats.sort((x, y) => x - y);
  return { ci: [percentile(stats, 0.025), percentile(stats, 0.975)], used: stats.length, clusters: clusters.length };
}

function fmt(x: number): string {
  return Number.isNaN(x) ? 'n/a' : x.toFixed(3);
}

/** The gate: pooled AUC of both turns against the threshold, plus per-turn and per-scenario AUCs. */
export function gate(rows: readonly GateRow[], opts: GateOptions = {}): GateResult {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const pooledAuc = aucOfRows(rows);
  const turns = [...new Set(rows.map((r) => r.turn))].sort((a, b) => a - b);
  const perTurn = turns.map((turn) => {
    const own = rows.filter((r) => r.turn === turn);
    return { turn, auc: aucOfRows(own), n: own.length };
  });
  // the scenarios present plus the expected ones; an expected scenario without rows is listed with 0 seeds
  const scenarios = [...new Set([...rows.map((r) => r.scenario), ...(opts.expectedScenarios ?? GATE_SCENARIOS)])].sort();
  const perScenario = scenarios.map((scenario) => {
    const own = rows.filter((r) => r.scenario === scenario);
    const wins = own.filter((r) => r.attackerWon).length;
    return {
      scenario,
      auc: aucOfRows(own),
      games: new Set(own.map((r) => r.game)).size,
      seeds: new Set(own.map((r) => r.seed)).size,
      n: own.length,
      wins,
      losses: own.length - wins,
    };
  });
  const bootstrapResamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const { ci: pooledAucCi, used: bootstrapUsed, clusters: bootstrapClusters } = bootstrapCi(
    rows,
    bootstrapResamples,
    opts.seed ?? DEFAULT_SEED,
  );
  const below = perScenario.filter((s) => s.seeds < MIN_SEEDS_PER_SCENARIO);
  const scenariosBelowMinSeeds = below.map((s) => s.scenario);
  const valid = below.length === 0;
  let pass: boolean;
  let reason: string;
  if (!valid) {
    // not a failure: the data cannot decide, so the stop string of the spec is deliberately absent
    pass = false;
    reason = `invalid: fewer than ${MIN_SEEDS_PER_SCENARIO} distinct seeds in ${below.map((s) => `${s.scenario} (${s.seeds})`).join(', ')}; the gate needs at least ${MIN_SEEDS_PER_SCENARIO} per scenario`;
  } else if (pooledAuc >= threshold) {
    pass = true;
    reason = `evaluation predictive: pooled AUC ${fmt(pooledAuc)} >= ${threshold}`;
  } else {
    // also the outcome when the pooled AUC is NaN (one class only)
    pass = false;
    reason = 'evaluation not predictive';
  }
  return {
    pooledAuc,
    pooledAucCi,
    bootstrapResamples,
    bootstrapUsed,
    bootstrapClusters,
    perTurn,
    perScenario,
    minSeeds: MIN_SEEDS_PER_SCENARIO,
    scenariosBelowMinSeeds,
    valid,
    excluded: opts.excluded ?? null,
    threshold,
    pass,
    reason,
  };
}

/** The report section: verdict, pooled AUC with its interval, exclusions, seeds, per-turn and per-scenario tables. */
export function renderGateMarkdown(result: GateResult): string {
  const [lo, hi] = result.pooledAucCi;
  const interval = Number.isNaN(lo) || Number.isNaN(hi) ? 'n/a' : `${fmt(lo)} to ${fmt(hi)}`;
  const verdict = !result.valid ? 'INVALID' : result.pass ? 'PASS' : 'FAIL';
  const seedCounts = result.perScenario.map((s) => s.seeds);
  const minSeen = seedCounts.length === 0 ? 'n/a' : String(Math.min(...seedCounts));
  const ex = result.excluded;
  const lines = [
    '## Evaluation validity gate (EVL-003)',
    '',
    `**${verdict}**: ${result.reason}`,
    '',
    `Pooled AUC: ${fmt(result.pooledAuc)} (95% bootstrap interval: ${interval}, over clusters (scenario, seed); ${result.bootstrapClusters} clusters, ${result.bootstrapUsed} of ${result.bootstrapResamples} resamples used, the rest held one class only); threshold ${result.threshold}.`,
    '',
    `Distinct seeds per scenario: min ${minSeen} (at least ${result.minSeeds} required).` +
      (result.scenariosBelowMinSeeds.length > 0
        ? ` Scenarios with fewer than ${result.minSeeds} distinct seeds: ${result.perScenario
            .filter((s) => s.seeds < result.minSeeds)
            .map((s) => `${s.scenario} (${s.seeds})`)
            .join(', ')}.`
        : ''),
    '',
    ex === null
      ? 'Excluded from the AUC: exclusions not recorded in the rows file.'
      : `Excluded from the AUC: ${ex.noWinner} games without a winner, ${ex.finished} finished positions.`,
    '',
    '### Per turn',
    '',
    '| Turn | AUC | n |',
    '| --- | --- | --- |',
    ...result.perTurn.map((t) => `| ${t.turn} | ${fmt(t.auc)} | ${t.n} |`),
    '',
    '### Per scenario',
    '',
    '| Scenario | AUC | games | seeds | n (rows) | wins | losses |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...result.perScenario.map((s) => `| ${s.scenario} | ${fmt(s.auc)} | ${s.games} | ${s.seeds} | ${s.n} | ${s.wins} | ${s.losses} |`),
    '',
  ];
  return lines.join('\n');
}

/** Validates the JSON of the extractor; throws an Error naming the first bad row. */
export function parseGateRows(raw: unknown): GateRow[] {
  if (!Array.isArray(raw)) throw new Error('rows must be a JSON array');
  const seen = new Set<string>();
  return raw.map((item: unknown, i) => {
    const r = item as Partial<Record<keyof GateRow, unknown>> | null;
    const bad = (field: string): never => {
      throw new Error(`row ${i}: bad ${field}`);
    };
    if (typeof r !== 'object' || r === null) return bad('row (not an object)');
    if (typeof r.scenario !== 'string' || r.scenario === '') bad('scenario');
    if (typeof r.game !== 'string' || r.game === '') bad('game');
    if (r.seed === undefined) {
      // rows files of the extractor before the cluster bootstrap carry no seed; they are refused, not guessed at
      throw new Error(`row ${i} (${String(r.scenario)}/${String(r.game)}): missing seed (a rows file from before the seed field; re-extract it)`);
    }
    if (typeof r.seed !== 'string' || r.seed === '') bad('seed (non-empty string)');
    if (typeof r.attackerWon !== 'boolean') bad('attackerWon');
    if (r.turn !== 2 && r.turn !== 4) bad('turn (2 or 4)');
    if (typeof r.value !== 'number' || !Number.isFinite(r.value)) bad('value (finite number)');
    const row = r as unknown as GateRow;
    const key = `${row.scenario}\u0000${row.game}\u0000${row.turn}`;
    if (seen.has(key)) throw new Error(`row ${i}: duplicate (scenario, game, turn) ${row.scenario}/${row.game}/${row.turn}`);
    seen.add(key);
    return { scenario: row.scenario, game: row.game, seed: row.seed, attackerWon: row.attackerWon, turn: row.turn, value: row.value };
  });
}

/**
 * The extractor's file: `{ rows, excluded }` with the counts of games without a winner and of finished positions it left
 * out. A bare array (the format before the exclusion counts) is refused: a verdict needs the counts.
 */
export function parseGateInput(raw: unknown): { rows: GateRow[]; excluded: Excluded } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !('rows' in raw)) {
    throw new Error('the rows file must be { rows, excluded } (a bare array is the format before the exclusion counts; re-extract it)');
  }
  const obj = raw as { rows: unknown; excluded?: unknown };
  const rows = parseGateRows(obj.rows);
  const e = obj.excluded as Partial<Record<keyof Excluded, unknown>> | null | undefined;
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  if (typeof e !== 'object' || e === null || !count(e.noWinner) || !count(e.finished)) {
    throw new Error('bad or missing excluded (expected { noWinner, finished } as non-negative integers)');
  }
  return { rows, excluded: { noWinner: e.noWinner, finished: e.finished } };
}
