/**
 * Predictive validity gate of the state evaluation (EVL-003).
 *
 * Pure statistics, no engine: the rows are produced elsewhere (the fork's extractor) as the value
 * `evaluate(view, attacker)` at the end of Player Turn 2 and 4 of finished games, together with the final winner.
 * The gate passes iff the pooled ROC AUC over all (game, turn) observations reaches the threshold (default 0.65).
 * The bootstrap interval (resampling games, seeded) is informative only; the decision uses the point estimate.
 */

/** One observation: the attacker's evaluation at the end of Player Turn `turn` of one game. */
export interface GateRow {
  scenario: string;
  game: string;
  attackerWon: boolean;
  turn: 2 | 4;
  value: number;
}

export interface GateOptions {
  /** Pooled AUC needed to pass (default 0.65). */
  threshold?: number;
  /** Seed of the bootstrap generator (default 1). */
  seed?: number;
  /** Bootstrap resamples (default 1000). */
  resamples?: number;
}

export interface GateResult {
  pooledAuc: number;
  /**
   * 95% percentile bootstrap interval of the pooled AUC over games; [NaN, NaN] when it cannot be formed or when more
   * than 5% of the resamples were dropped as single-class (the interval would be conditioned on both classes).
   */
  pooledAucCi: [number, number];
  /** Bootstrap resamples drawn, and the ones that held both classes (the others have no AUC and are dropped). */
  bootstrapResamples: number;
  bootstrapUsed: number;
  perTurn: { turn: number; auc: number; n: number }[];
  /** `games` counts distinct games; `n` counts rows (observations), `wins` and `losses` the rows with the attacker winning or losing. */
  perScenario: { scenario: string; auc: number; games: number; n: number; wins: number; losses: number }[];
  threshold: number;
  pass: boolean;
  reason: string;
}

export const DEFAULT_THRESHOLD = 0.65;
export const MIN_ROWS = 50;
/** The search set has 14 scenarios; fewer than 10 covered is too little to call the evaluation valid. */
export const MIN_SCENARIOS = 10;
/** Largest share of bootstrap resamples that may be dropped as single-class before the interval is withheld. */
const MAX_DROPPED = 0.05;
const DEFAULT_RESAMPLES = 1000;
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

/** Percentile bootstrap (2.5 / 97.5) of the pooled AUC; whole games (all their turns) are resampled. */
function bootstrapCi(rows: readonly GateRow[], resamples: number, seed: number): { ci: [number, number]; used: number } {
  const byGame = new Map<string, GateRow[]>();
  for (const r of rows) {
    const key = `${r.scenario}\u0000${r.game}`;
    const group = byGame.get(key);
    if (group) group.push(r);
    else byGame.set(key, [r]);
  }
  const games = [...byGame.values()];
  if (games.length === 0) return { ci: [Number.NaN, Number.NaN], used: 0 };
  const rand = mulberry32(seed);
  const stats: number[] = [];
  for (let b = 0; b < resamples; b++) {
    const picked: GateRow[] = [];
    for (let g = 0; g < games.length; g++) picked.push(...games[Math.floor(rand() * games.length)]!);
    const a = aucOfRows(picked);
    if (!Number.isNaN(a)) stats.push(a);
  }
  if (stats.length === 0 || stats.length < (1 - MAX_DROPPED) * resamples) return { ci: [Number.NaN, Number.NaN], used: stats.length };
  stats.sort((x, y) => x - y);
  return { ci: [percentile(stats, 0.025), percentile(stats, 0.975)], used: stats.length };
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
  const scenarios = [...new Set(rows.map((r) => r.scenario))].sort();
  const perScenario = scenarios.map((scenario) => {
    const own = rows.filter((r) => r.scenario === scenario);
    const wins = own.filter((r) => r.attackerWon).length;
    return { scenario, auc: aucOfRows(own), games: new Set(own.map((r) => r.game)).size, n: own.length, wins, losses: own.length - wins };
  });
  const bootstrapResamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const { ci: pooledAucCi, used: bootstrapUsed } = bootstrapCi(rows, bootstrapResamples, opts.seed ?? DEFAULT_SEED);
  let pass: boolean;
  let reason: string;
  if (rows.length < MIN_ROWS || scenarios.length < MIN_SCENARIOS) {
    pass = false;
    // keeps the stop string of the spec, so a consumer keyed on it still sees the stop signal
    reason = 'too little data (evaluation not predictive)';
  } else if (pooledAuc >= threshold) {
    pass = true;
    reason = `evaluation predictive: pooled AUC ${fmt(pooledAuc)} >= ${threshold}`;
  } else {
    // also the outcome when the pooled AUC is NaN (one class only)
    pass = false;
    reason = 'evaluation not predictive';
  }
  return { pooledAuc, pooledAucCi, bootstrapResamples, bootstrapUsed, perTurn, perScenario, threshold, pass, reason };
}

/** The report section: verdict, pooled AUC with its interval, per-turn and per-scenario tables. */
export function renderGateMarkdown(result: GateResult): string {
  const [lo, hi] = result.pooledAucCi;
  const interval = Number.isNaN(lo) || Number.isNaN(hi) ? 'n/a' : `${fmt(lo)} to ${fmt(hi)}`;
  const lines = [
    '## Evaluation validity gate (EVL-003)',
    '',
    `**${result.pass ? 'PASS' : 'FAIL'}**: ${result.reason}`,
    '',
    `Pooled AUC: ${fmt(result.pooledAuc)} (95% bootstrap interval: ${interval}, over games; ${result.bootstrapUsed} of ${result.bootstrapResamples} resamples used, the rest held one class only); threshold ${result.threshold}.`,
    '',
    '### Per turn',
    '',
    '| Turn | AUC | n |',
    '| --- | --- | --- |',
    ...result.perTurn.map((t) => `| ${t.turn} | ${fmt(t.auc)} | ${t.n} |`),
    '',
    '### Per scenario',
    '',
    '| Scenario | AUC | games | n (rows) | wins | losses |',
    '| --- | --- | --- | --- | --- | --- |',
    ...result.perScenario.map((s) => `| ${s.scenario} | ${fmt(s.auc)} | ${s.games} | ${s.n} | ${s.wins} | ${s.losses} |`),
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
    if (typeof r.attackerWon !== 'boolean') bad('attackerWon');
    if (r.turn !== 2 && r.turn !== 4) bad('turn (2 or 4)');
    if (typeof r.value !== 'number' || !Number.isFinite(r.value)) bad('value (finite number)');
    const row = r as unknown as GateRow;
    const key = `${row.scenario}\u0000${row.game}\u0000${row.turn}`;
    if (seen.has(key)) throw new Error(`row ${i}: duplicate (scenario, game, turn) ${row.scenario}/${row.game}/${row.turn}`);
    seen.add(key);
    return { scenario: row.scenario, game: row.game, attackerWon: row.attackerWon, turn: row.turn, value: row.value };
  });
}
