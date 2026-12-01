import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import { expandGauntlet, LONG_SCENARIOS, tallyGauntlet, type GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import type { RunRef } from '../provenance';
import { gameFiles, readSummaries, type RecordMode } from '../record';
import { encodeVariant, type VariantOverrides } from '../variant';
import type { EvalConfig } from './config';
import { vectorHash } from './space';

/** The wins and the games of a candidate in one group; `games` is fixed by the expansion, so a failed game is a game without a win. */
export interface WinCount {
  wins: number;
  games: number;
}

export interface CandidateResult {
  /** `vectorHash` of the candidate: equal vectors share one result. */
  hash: string;
  /** Weighted win rate averaged over the training scenarios; -1 for a flagged candidate. */
  objective: number;
  /** By opponent spec, summed over the training scenarios. */
  perOpponent: Record<string, WinCount>;
  /** By scenario id, summed over the opponents. */
  perScenario: Record<string, WinCount>;
  /** Games without an outcome (failed, crashed, timed out, not played). */
  failed: number;
  /** Errors Heuristic 2 swallowed in the candidate's games, summed. */
  diagnostics: { outcomeThrows: number; dispatchErrors: number };
  /** The candidate triggered a swallowed planner or fire-outcome error: its objective is -1. */
  flagged: boolean;
}

export interface EvaluateDeps {
  /** The pool entry; tests inject a stub that returns scripted records through `onRecord`. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  /** The run the records are attributed to. Default: a stand-in without git state (the tuner passes its own). */
  run?: RunRef;
  /** How much of each game is stored. Default `actions`. */
  record?: RecordMode;
  /** Receives one line for each flagged candidate and for the failed games of the generation. */
  log?(message: string): void;
}

/** Swallowed errors per game are not part of a record, so they are kept next to the records, one JSON line per game that had any. */
export const DIAGNOSTICS_FILE = 'diagnostics.jsonl';

export type Diag = { dispatchErrors: number; outcomeThrows: number };

/** The non-default part of a vector: the spec of equal vectors is one string, and a short one. */
export function specOf(overrides: VariantOverrides): string {
  const defaults = DEFAULT_PARAMS2 as unknown as Record<string, unknown>;
  const diff: VariantOverrides = {};
  for (const [key, value] of Object.entries(overrides)) if (value !== defaults[key]) diff[key] = value;
  return encodeVariant('heuristic2', diff);
}

/** The diagnostics a previous (interrupted) run of this directory stored, by task key. A torn last line is ignored. */
export function readStoredDiagnostics(path: string): Map<string, Diag> {
  const out = new Map<string, Diag>();
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line === '') continue;
    try {
      const d = JSON.parse(line) as { key?: unknown; dispatchErrors?: unknown; outcomeThrows?: unknown };
      if (typeof d.key === 'string' && typeof d.dispatchErrors === 'number' && typeof d.outcomeThrows === 'number') {
        out.set(d.key, { dispatchErrors: d.dispatchErrors, outcomeThrows: d.outcomeThrows });
      }
    } catch {
      // a line cut by a crash: the game is played again (its record was not complete either) or counts without errors
    }
  }
  return out;
}

/**
 * Plays every candidate of one generation in ONE worker-pool queue and scores each. Candidates with equal vectors (equal
 * hash) are played once and share the result; the results come back in the order of `candidates`. Every candidate plays
 * the same games, seeds `cfg.seedPrefix(gen)-<k>` plain and mirrored, against each opponent. The seat follows the
 * opponent's role: against a `defender` opponent the candidate is the scenario's attacker (Stage A), against an
 * `attacker` opponent it is the scenario's defender (Stage B); `wins` are the candidate's own side's wins in both.
 *
 * The objective is the mean over `cfg.train` of the sum over the opponents of `weight x wins / games`, where `games` is
 * the number of games queued: a failed, crashed or timed-out game is a game without a win, in either seat. A candidate with a swallowed
 * planner error or fire-outcome error (`dispatchErrors` or `outcomeThrows` above 0) is flagged with objective -1.
 *
 * `outDir` holds the generation's records. A game whose record is already there (a resumed generation) is not played
 * again; the pool then makes no `onRecord` call for it, so its outcome is read from the stored record, and its error
 * counts from the `diagnostics.jsonl` this function keeps beside the records (a record does not carry them).
 */
export async function evaluateGeneration(
  candidates: VariantOverrides[],
  gen: number,
  cfg: EvalConfig,
  outDir: string,
  deps: EvaluateDeps = {},
): Promise<CandidateResult[]> {
  const run = deps.runTasks ?? poolRunTasks;
  const log = deps.log ?? (() => {});

  // Unique candidates by hash (this also refuses invalid overrides, before anything is queued).
  const hashes = candidates.map((c) => vectorHash(c));
  const unique = new Map<string, string>(); // hash -> spec
  candidates.forEach((c, i) => {
    if (!unique.has(hashes[i]!)) unique.set(hashes[i]!, specOf(c));
  });
  if (unique.size === 0) return [];
  const specs = [...unique.values()];

  // One gauntlet per opponent (its own game count), merged into one queue with the long scenarios first.
  const prefix = cfg.seedPrefix(gen);
  const expanded = cfg.opponents.flatMap((o) =>
    expandGauntlet({
      candidates: specs,
      opponents: [{ spec: o.spec, role: o.role }],
      scenarios: cfg.train,
      seeds: { prefix, count: o.gamesPerScenario / 2 },
      mirrored: true,
      seats: 'attacker-only',
    }),
  );
  const rank = (t: GauntletTask): number => {
    const i = LONG_SCENARIOS.indexOf(t.scenarioId);
    return i === -1 ? LONG_SCENARIOS.length : i;
  };
  const tasks = expanded.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);

  const opponentOf = (t: GauntletTask): string => Object.entries(t.bots).find(([side]) => side !== t.candidateSide)![1];
  const groupOf = (t: GauntletTask): string => `${t.candidate}\n${opponentOf(t)}\n${t.scenarioId}`;
  const groups = new Map<string, GauntletTask[]>();
  for (const t of tasks) groups.set(groupOf(t), [...(groups.get(groupOf(t)) ?? []), t]);
  // A pair the bots do not support would silently leave games out and shrink the denominator: refuse it.
  for (const spec of specs) {
    for (const o of cfg.opponents) {
      for (const scenario of cfg.train) {
        const got = groups.get(`${spec}\n${o.spec}\n${scenario}`)?.length ?? 0;
        if (got !== o.gamesPerScenario) throw new Error(`${got} games queued for ${o.spec} in ${scenario}, expected ${o.gamesPerScenario}`);
      }
    }
  }

  const fingerprints: Record<string, string> = {};
  for (const t of tasks) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprintOf(spec, undefined);
  const keyOf = new Map<GauntletTask, string>(tasks.map((t) => [t, taskKey(t, fingerprints)]));
  const wanted = new Set(keyOf.values());

  // Games that are already played (a resumed generation) and the errors they had.
  mkdirSync(outDir, { recursive: true });
  const outcomes = new Map<string, { winner: string | null }>();
  for (const file of gameFiles(outDir)) {
    readSummaries(join(outDir, file), (s) => {
      if (wanted.has(s.key)) outcomes.set(s.key, { winner: s.result?.winner ?? null });
    });
  }
  const diagnosticsPath = join(outDir, DIAGNOSTICS_FILE);
  const stored = readStoredDiagnostics(diagnosticsPath);
  const diagByKey = new Map<string, Diag>();
  for (const [key, d] of stored) if (wanted.has(key)) diagByKey.set(key, d);

  const result = await run(tasks, {
    workers: cfg.workers,
    outDir,
    run: deps.run ?? { id: `tune-g${gen}`, command: 'arena tune', startedAt: new Date().toISOString(), git: { commit: null, branch: null, dirty: false, diffHash: null }, engineCommit: null },
    record: deps.record ?? 'actions',
    maxSteps: cfg.maxSteps,
    taskTimeoutMs: cfg.taskTimeoutMs,
    fingerprints,
    done: new Set(outcomes.keys()),
    onRecord: (rec, info) => {
      outcomes.set(rec.key, { winner: rec.result?.winner ?? null });
      const { dispatchErrors, outcomeThrows } = info.diagnostics;
      if (dispatchErrors > 0 || outcomeThrows > 0) {
        diagByKey.set(rec.key, { dispatchErrors, outcomeThrows });
        appendFileSync(diagnosticsPath, JSON.stringify({ key: rec.key, dispatchErrors, outcomeThrows }) + '\n');
      }
    },
  });
  if (result.failed.length > 0) {
    const reasons: Record<string, number> = {};
    for (const f of result.failed) reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
    log(`generation ${gen}: ${result.failed.length} failed games (${Object.entries(reasons).map(([r, n]) => `${r} ${n}`).join(', ')})`);
  }

  // Score: per (candidate, opponent, scenario) group, so the objective can weigh the opponents inside each scenario.
  const byHash = new Map<string, CandidateResult>();
  for (const [hash, spec] of unique) {
    const perOpponent: Record<string, WinCount> = {};
    const perScenario: Record<string, WinCount> = {};
    const diagnostics = { outcomeThrows: 0, dispatchErrors: 0 };
    let failed = 0;
    let objectiveSum = 0;
    for (const scenario of cfg.train) {
      let value = 0;
      perScenario[scenario] = { wins: 0, games: 0 };
      for (const o of cfg.opponents) {
        const group = groups.get(`${spec}\n${o.spec}\n${scenario}`)!;
        const tally = tallyGauntlet(group, outcomes, fingerprints).get(spec)!;
        value += (o.weight * tally.wins) / tally.games;
        failed += tally.failed;
        const op = (perOpponent[o.spec] ??= { wins: 0, games: 0 });
        op.wins += tally.wins;
        op.games += tally.games;
        perScenario[scenario].wins += tally.wins;
        perScenario[scenario].games += tally.games;
        for (const t of group) {
          const d = diagByKey.get(keyOf.get(t)!);
          if (d) {
            diagnostics.dispatchErrors += d.dispatchErrors;
            diagnostics.outcomeThrows += d.outcomeThrows;
          }
        }
      }
      objectiveSum += value;
    }
    const flagged = diagnostics.dispatchErrors > 0 || diagnostics.outcomeThrows > 0;
    if (flagged) {
      log(`candidate ${hash.slice(0, 8)} flagged in generation ${gen}: ${diagnostics.dispatchErrors} planner errors, ${diagnostics.outcomeThrows} fire-outcome errors (objective -1)`);
    }
    byHash.set(hash, { hash, objective: flagged ? -1 : objectiveSum / cfg.train.length, perOpponent, perScenario, failed, diagnostics, flagged });
  }
  return hashes.map((h) => structuredClone(byHash.get(h)!)); // duplicates get a copy each, not one shared object
}
