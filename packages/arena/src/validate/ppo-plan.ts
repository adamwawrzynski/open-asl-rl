import type { GameTask } from '../play';
import { selectionTasks } from '../ppo/selection';
import { assertPpoPrefix, assertPrefixOwnedBy } from '../seedPrefixes';

/**
 * The games of the acceptance of a PPO checkpoint (`arena validate --mode ppo`, PPO-007): on the fresh seeds `r6acc-<j>`, each with its mirror (one seed cluster), the chosen checkpoint (the greedy
 * `imit` bot of its model, as the selection plays it) as the learner of its cell on its side against (A) R1 `heuristic`, (B) `mcts2` at 16 simulations and (C) `pass`, and the references on the same seeds
 * and cells: the default Heuristic 2 as the learner against R1 (D1) and against `mcts2@16` (D2). `acceptGames` games per cell (acceptGames / 2 clusters); each extension (at most two, after an
 * `insufficient` verdict) adds acceptGames / 2 clusters with the indices that follow. No game is played here.
 */

/** The R3 bot `mcts2` at 16 simulations (`{"sims":16}`). */
export const PPO_MCTS2_SPEC = 'mcts2+eyJzaW1zIjoxNn0';
/** R1, the registered heuristic bot. */
export const PPO_R1_SPEC = 'heuristic';
/** The reference: the default Heuristic 2. */
export const PPO_REFERENCE_SPEC = 'heuristic2';
export const PPO_MAX_EXTENSIONS = 2;

export type PpoCellId = 'A' | 'B' | 'C' | 'D1' | 'D2';

export interface PpoCellDef {
  id: PpoCellId;
  label: string;
  /** `learner`: the chosen checkpoint plays; `reference`: the default Heuristic 2 plays the learner's side. */
  role: 'learner' | 'reference';
  /** The opponent's spec. */
  opponent: string;
}

export const PPO_ACCEPT_CELLS: readonly PpoCellDef[] = [
  { id: 'A', label: 'the learner vs R1 heuristic (PA1, the criterion)', role: 'learner', opponent: PPO_R1_SPEC },
  { id: 'B', label: 'the learner vs mcts2@16 (PA2, stretch)', role: 'learner', opponent: PPO_MCTS2_SPEC },
  { id: 'C', label: 'the learner vs pass (PA3, reported)', role: 'learner', opponent: 'pass' },
  { id: 'D1', label: 'reference: default heuristic2 vs R1 heuristic', role: 'reference', opponent: PPO_R1_SPEC },
  { id: 'D2', label: 'reference: default heuristic2 vs mcts2@16', role: 'reference', opponent: PPO_MCTS2_SPEC },
];

export interface PpoCell extends PpoCellDef {
  /** The spec on the learner's side. */
  learner: string;
  games: number;
}

export interface PpoPlan {
  prefix: string;
  scenarioId: string;
  side: string;
  acceptGames: number;
  /** acceptGames / 2. */
  clustersPerRun: number;
  extensions: number;
  /** Clusters of the plan: clustersPerRun * (1 + extensions). */
  clusters: number;
  /** `<prefix>-0` ... `<prefix>-<clusters - 1>`. */
  seeds: string[];
  cells: PpoCell[];
  tasks: Record<PpoCellId, GameTask[]>;
  /** Every game of every cell. */
  games: GameTask[];
}

export interface PpoPlanOptions {
  prefix: string;
  scenarioId: string;
  side: string;
  /** The chosen checkpoint's spec (`imit` of the model file). */
  learnerSpec: string;
  acceptGames: number;
  /** 0 (the first run), 1 or 2. */
  extensions?: number;
  /** TEST HOOK (not on the command line): play only these cells; the others get no game and the verdict is insufficient. */
  onlyCells?: readonly PpoCellId[];
}

/** Plans the games. Refuses (throws) a seed prefix that is not `r6acc*` (`r6trn`, `r6sel`, `r5*`, `r4*` and every prefix owned by another command), more than two extensions and an odd `acceptGames`. */
export function buildPpoAcceptPlan(o: PpoPlanOptions): PpoPlan {
  assertPpoPrefix(o.prefix, 'validate-ppo');
  assertPrefixOwnedBy(o.prefix, 'validate-ppo');
  const extensions = o.extensions ?? 0;
  if (!Number.isSafeInteger(extensions) || extensions < 0 || extensions > PPO_MAX_EXTENSIONS) throw new Error(`at most two extensions of the acceptance are allowed (PPO-007), asked for ${String(extensions)}`);
  if (!Number.isSafeInteger(o.acceptGames) || o.acceptGames < 2 || o.acceptGames % 2 !== 0) throw new Error(`acceptGames must be even and at least 2 (mirrored seed pairs), got ${String(o.acceptGames)}`);
  const clustersPerRun = o.acceptGames / 2;
  const clusters = clustersPerRun * (1 + extensions);
  const cells: PpoCell[] = PPO_ACCEPT_CELLS.map((d) => ({ ...d, learner: d.role === 'learner' ? o.learnerSpec : PPO_REFERENCE_SPEC, games: o.onlyCells === undefined || o.onlyCells.includes(d.id) ? 2 * clusters : 0 }));
  const tasks = Object.fromEntries(
    cells.map((c) => [c.id, selectionTasks({ scenarioId: o.scenarioId, side: o.side, opponent: c.opponent, learnerSpec: c.learner, prefix: o.prefix, games: 2 * clusters }).slice(0, c.games)]),
  ) as Record<PpoCellId, GameTask[]>;
  return {
    prefix: o.prefix,
    scenarioId: o.scenarioId,
    side: o.side,
    acceptGames: o.acceptGames,
    clustersPerRun,
    extensions,
    clusters,
    seeds: Array.from({ length: clusters }, (_, j) => `${o.prefix}-${j}`),
    cells,
    tasks,
    games: cells.flatMap((c) => tasks[c.id]),
  };
}

/** The plan as text (`--plan-only`, and printed before a run): cells, games, seeds, the bots and their fingerprints. */
export function formatPpoAcceptPlan(plan: PpoPlan, fingerprints: Readonly<Record<string, string>>, workers: number): string {
  const lines: string[] = [];
  lines.push(`PPO acceptance plan (PPO-007): ${plan.scenarioId}, the learner on side ${plan.side}; seeds ${plan.seeds[0]} .. ${plan.seeds.at(-1)} (${plan.clusters} seed clusters, each seed plain and mirrored, LOS grid)`);
  lines.push(`  acceptGames ${plan.acceptGames} (${plan.clustersPerRun} clusters per run), extensions ${plan.extensions} of at most ${PPO_MAX_EXTENSIONS}; ${workers} workers`);
  lines.push('');
  lines.push('cells:');
  for (const c of plan.cells) lines.push(`  ${c.id.padEnd(3)} ${String(c.games).padStart(5)} games  ${c.label}: ${c.learner} vs ${c.opponent}`);
  lines.push('');
  lines.push('bots:');
  const specs = [...new Set(plan.cells.flatMap((c) => [c.learner, c.opponent]))];
  for (const s of specs) lines.push(`  ${s}  ${fingerprints[s] ?? '(no fingerprint)'}`);
  lines.push('');
  lines.push(`total: ${plan.games.length} games (${plan.cells.length} cells x ${plan.cells[0]!.games} games)`);
  return `${lines.join('\n')}\n`;
}
