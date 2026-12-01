import { join } from 'node:path';
import { scenarioById } from '@asl/content';
import { attackerOfScenario } from '../attacker';
import { forEachRecord, gameFiles, type GameRecord } from '../record';

/**
 * Canary scenarios (TUN-007 V3): the scenarios the default vector already wins 10 of 10 plain-seed games against `pass`,
 * where a tuned vector can only lose. The list is derived from data, never typed in: the games of the default as
 * attacker against `pass` that an earlier run left on disk (or any list of them).
 */

/** One game of the default Heuristic 2 as attacker against `pass`. */
export interface CanaryGame {
  scenario: string;
  seed: string;
  mirror: boolean;
  win: boolean;
}

export interface CanaryRuleOptions {
  /** Games a scenario needs (all of them won). Default 10. */
  minGames?: number;
  /**
   * Count the mirrored games as well. Default false: the requirement says "plain-seed games". An arena run with
   * `--games 10` plays 5 plain and 5 mirrored seeds per pair, so its "10 of 10" needs this.
   */
  includeMirrored?: boolean;
}

export const CANARY_MIN_GAMES = 10;

/**
 * The scenarios in which every counted game of the default was won and at least `minGames` of them exist, sorted. A
 * (seed, mirror) listed twice counts once. A capped or lost game is a non-win.
 */
export function deriveCanaries(games: Iterable<CanaryGame>, opts: CanaryRuleOptions = {}): string[] {
  const min = opts.minGames ?? CANARY_MIN_GAMES;
  const byScenario = new Map<string, Map<string, boolean>>();
  for (const g of games) {
    if (g.mirror && opts.includeMirrored !== true) continue;
    const seen = byScenario.get(g.scenario) ?? new Map<string, boolean>();
    byScenario.set(g.scenario, seen);
    const id = `${g.seed}|${g.mirror}`;
    seen.set(id, (seen.get(id) ?? true) && g.win);
  }
  return [...byScenario.entries()]
    .filter(([, seen]) => seen.size >= min && [...seen.values()].every(Boolean))
    .map(([scenario]) => scenario)
    .sort();
}

/**
 * The canary games among records: the default vector (`defaultHash`, the parameter hash of `heuristic2`) on the
 * attacker side of its scenario, `pass` on the other. Everything else (the other side assignment, other bots or vectors) is skipped.
 */
export function* canaryGamesFromRecords(records: Iterable<GameRecord>, defaultHash: string): Generator<CanaryGame> {
  for (const rec of records) {
    const scenario = scenarioById(rec.scenarioId);
    if (!scenario) continue;
    const attacker = attackerOfScenario(scenario);
    const defender = Object.keys(rec.bots).find((s) => s !== attacker);
    const a = rec.bots[attacker];
    const d = defender === undefined ? undefined : rec.bots[defender];
    if (!a || !d || a.id !== 'heuristic2' || a.paramsHash !== defaultHash || d.id !== 'pass') continue;
    yield { scenario: rec.scenarioId, seed: rec.seed, mirror: rec.mirror, win: rec.result?.winner === attacker };
  }
}

/**
 * The defender canary games among records (DEF-005 W3): the default vector (`defaultHash`) on both seats, as in the 6x6
 * matrix (`heuristic2` against `heuristic2`); a win is the scenario's defender side winning (a draw or a capped game is not
 * one). Games of any other pair of bots or vectors are skipped.
 */
export function* defenderCanaryGamesFromRecords(records: Iterable<GameRecord>, defaultHash: string): Generator<CanaryGame> {
  for (const rec of records) {
    const scenario = scenarioById(rec.scenarioId);
    if (!scenario) continue;
    const attacker = attackerOfScenario(scenario);
    const defender = Object.keys(rec.bots).find((s) => s !== attacker);
    const a = rec.bots[attacker];
    const d = defender === undefined ? undefined : rec.bots[defender];
    if (!a || !d || a.id !== 'heuristic2' || a.paramsHash !== defaultHash || d.id !== 'heuristic2' || d.paramsHash !== defaultHash) continue;
    yield { scenario: rec.scenarioId, seed: rec.seed, mirror: rec.mirror, win: rec.result?.winner === defender };
  }
}

/** The canary games of a records directory (an `arena run` output). Refuses a directory without game files. */
export function readCanaryGames(dir: string, defaultHash: string): CanaryGame[] {
  const files = gameFiles(dir);
  if (files.length === 0) throw new Error(`${dir} holds no game records (games-*.jsonl.gz) to derive the canary scenarios from`);
  const out: CanaryGame[] = [];
  for (const file of files) {
    forEachRecord(join(dir, file), (rec) => {
      out.push(...canaryGamesFromRecords([rec], defaultHash));
    });
  }
  return out;
}

/** The advisory comparison of the canaries in use with a list derived from data. */
export interface CanaryAdvisory {
  derived: string[];
  /** In the derived list but not in the list in use. */
  onlyDerived: string[];
  /** In the list in use but not in the derived list. */
  onlyUsed: string[];
}

/** Compares the list in use (pre-registered or given) with the derived one. Informative only: it never changes the list in use. */
export function compareCanaries(used: readonly string[], derived: readonly string[]): CanaryAdvisory {
  return { derived: [...derived], onlyDerived: derived.filter((d) => !used.includes(d)), onlyUsed: used.filter((u) => !derived.includes(u)) };
}
