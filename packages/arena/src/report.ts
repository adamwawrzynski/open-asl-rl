import type { RunRef } from './provenance';
import { DEFAULT_BOOTSTRAP_SEED, DEFAULT_RIDGE, bootstrapBt, fitBradleyTerry, toElo, wilson, type BtCi, type BtFit, type RatedGame } from './rating';
import type { BotSpec, LosMode, RecordSummary } from './record';
import { MIN_ROLE_SCENARIOS, NO_PASS_BASELINE, groupKey, relativeToPass, roleKey, roleRatings, roleStatistic, type PlayedFn } from './roleRating';
import { searchBlocks, searchComputeRows, type ComputeRow } from './searchRows';
import { R1_SCENARIOS } from './tasks';

/** Head-to-head result of one (scenario, bot A on side A, bot B on side B) pairing; A is the alphabetically first bot key. */
export interface MatrixCell {
  scenarioId: string;
  /** Bot keys (see `LeaderboardData.bots`). */
  botA: string;
  sideA: string;
  botB: string;
  sideB: string;
  /** Decided games only. */
  games: number;
  winsA: number;
  wilson: { p: number; lo: number; hi: number };
}

export interface R1Row {
  scenarioId: string;
  /**
   * The side that loses at least 60% of the decided random-vs-random games (and at least `MIN_RVR_DECIDED` of them
   * were played); null otherwise, in which case both sides count as hard.
   */
  hardSide: string | null;
  easySide: string | null;
  /**
   * Heuristic wins against random on the hard side (on the weaker of the two sides when `hardSide` is null).
   * `n` counts every game of that cell, undecided ones included: an undecided game is not a win.
   */
  hard: { wins: number; n: number; lo: number } | null;
  /**
   * Heuristic losses against random on the easy side; null when there is no easy side. `n` counts DECIDED games only
   * (an undecided game is not a loss); `undecided` is the number of capped, result-less or drawn games of that cell.
   */
  easy: { losses: number; n: number; hi: number; undecided: number } | null;
  /** Heuristic-vs-random games of the scenario, on both sides, undecided ones included; 0 means the scenario was not played for R1. */
  games: number;
  /**
   * Whether the hard side was ever won, by ANY pairing in the data (self-play and random-vs-random included): the
   * decided games won by the hard side and all decided games of the scenario. For a balanced scenario (`hardSide` null) it is
   * the weaker side. A scenario whose hard side nobody ever wins cannot show that a bot beats it.
   */
  hardSideWon: { wins: number; n: number };
  /** `hardSideWon.wins > 0` (for a balanced scenario: every side was won at least once). */
  feasible: boolean;
}

/** The R1 outcome; see `r1Verdict` for the order in which the states are decided. */
export type R1State = 'PASS' | 'FAIL' | 'INCOMPLETE' | 'INCONCLUSIVE' | 'UNDERPOWERED';

export interface R1Verdict {
  rows: R1Row[];
  /** Scenarios whose hard-side Wilson lower bound is >= 0.75. */
  hardPass: number;
  /**
   * Scenarios passing the easy check: easy-side loss Wilson upper bound <= 0.10. A balanced scenario (no easy side)
   * counts as passing when the heuristic played games there; renderers show it as n/a.
   */
  easyPass: number;
  /** Rows whose hard side was ever won (`R1Row.feasible`). */
  feasibleRows: number;
  /** PASS and FAIL judge the heuristic; the other states say the data cannot (yet). */
  state: R1State;
  /** Every reason the data could not judge (INCOMPLETE, UNDERPOWERED, INCONCLUSIVE all apply independently); empty for PASS and FAIL. */
  reasons: string[];
  /** `state === 'PASS'`. */
  pass: boolean;
}

/** Why a scenario's games say nothing about the bots, see `ScenarioFlag`. */
export type ScenarioFlagKind = 'side-determined' | 'non-discriminating';

/** How well one scenario separates the bots; computed over its decided games, whoever played them. */
export interface ScenarioFlag {
  scenarioId: string;
  /** Decided games of the scenario, every pairing (self-play included). */
  decided: number;
  /** The side that won most of them (the alphabetically first on a tie); null without decided games. */
  dominantSide: string | null;
  dominantWins: number;
  /** Wilson interval of the dominant side's share of the decided games. */
  dominantShare: { p: number; lo: number; hi: number };
  /**
   * `side-determined`: the other side never won, or the dominant side's Wilson lower bound is >= 0.95 (needs at least
   * `MIN_FLAG_GAMES` decided games). `non-discriminating`: on no side do two bots differ in their win rate against the
   * other bots (a two-proportion z-test, see `scenarioFlags`); the first one wins when both hold.
   */
  flag: ScenarioFlagKind | null;
  /** Flagged scenarios carry no information about the bots: their games are left out of the global rating. */
  excluded: boolean;
}

export interface LeaderboardBot extends BotSpec {
  /** The id when it occurs with one (version, paramsHash) only, else `id@<version>#<first 8 chars of paramsHash>`. */
  key: string;
}

/** One bot in one role leaderboard (attack or defence), relative to `pass`; Elo is on the scale of the other tables. */
export interface RoleRow {
  bot: string;
  /** Mean over the contributing scenarios of `r_bot - r_pass` in the role, as Elo (pass is exactly 1000); null with a `reason` below the minimum. */
  elo: number | null;
  /** The same on the logit scale. */
  logit: number | null;
  /** Scenarios that contributed. */
  scenarios: number;
  /** 95% bootstrap interval of the same statistic (Elo); null for pass and for a dash. */
  ci: [number, number] | null;
  /** Lowest and highest value over the point fit and the fits at ridge x0.25 and x4 (Elo); null for pass and for a dash. */
  ridgeRange: [number, number] | null;
  reason: string | null;
}

/** One bot in one (scenario, side) group, relative to `pass` (or raw, with a note, when the group has no pass rating). */
export interface RelativeGroupRow {
  scenarioId: string;
  bot: string;
  side: string;
  elo: number;
  /** 95% bootstrap interval of the (relative) rating as Elo; null for pass. */
  ci: [number, number] | null;
  note: string | null;
}

export interface RoleLeaderboards {
  /** Fewest scenarios in a role for a rating. */
  minScenarios: number;
  /** How the attacker of a scenario is defined (the other side defends). */
  attackerDefinition: string;
  /** False when the leaderboards could not be built; `reason` says why. */
  built: boolean;
  /** Why they were not built, or (built) which scenarios are left out of them; else null. */
  reason: string | null;
  attack: RoleRow[];
  defence: RoleRow[];
}

export interface LeaderboardData {
  runs: RunRef[];
  rulesVersions: string[];
  los: LosMode[];
  /** Every bot variant seen, sorted by key. */
  bots: LeaderboardBot[];
  /** Every record read, decided or not. */
  games: number;
  /** Records without a decisive result (capped, no result, or a draw); they are not rated. */
  capped: number;
  matrix: MatrixCell[];
  /** Key of the anchor bot (strength 0); null when nothing was rated. */
  anchor: string | null;
  /**
   * The Bradley-Terry fit over the games of the scenarios that are not flagged (`ratedScenarios`). The per-scenario
   * parts hold those scenarios only; `global` is empty when every scenario is flagged (not estimable).
   */
  fit: BtFit;
  ci: BtCi;
  /** One entry per scenario with decided games, sorted by id. */
  scenarioFlags: ScenarioFlag[];
  /** The scenarios whose games went into the fit (k of the `scenarioFlags.length` scenarios). */
  ratedScenarios: string[];
  /**
   * Global strength (logit scale) of every rated bot as [lowest, highest] over the fits at ridge x0.25, x1 and x4:
   * how much the prior alone moves it.
   */
  ridgeRange: Record<string, [number, number]>;
  /** Set when `ridgeRange` of some bot is wider than its bootstrap interval, i.e. the rating is dominated by the prior; else null. */
  ridgeWarning: string | null;
  /** Why the anchor is not the one asked for, or what else limits the rating; else null. */
  ratingNote: string | null;
  /** Why the anchor is not `pass`, when no anchor was asked for and `pass` is not among the rated bots; else null. Neutral, not a warning. */
  anchorNote: string | null;
  /** The attack and defence leaderboards relative to `pass` (not built without a `pass` rating or without `attackerOf`). */
  roles: RoleLeaderboards;
  /** Every bot's rating of every rated (scenario, side) group relative to `pass`; raw, with a note, in a group without a pass rating. */
  relativeGroups: RelativeGroupRow[];
  /** The bootstrap behind every interval of the report: number of resamples of the games and the seed of the resampling. */
  bootstrap: { resamples: number; seed: number };
  /** Scenario -> side -> mean fraction of achieved goals. */
  progress: Record<string, Record<string, number>>;
  /** Key of the heuristic variant R1 was evaluated for; null when R1 was not evaluated. */
  r1Bot: string | null;
  /** Why R1 was skipped although a heuristic bot exists (several variants without `opts.r1Bot`); else null. */
  r1Note: string | null;
  r1: R1Verdict | null;
  /** Rating versus core-seconds per game of every bot (SEA-005); absent when no search bot occurs. */
  searchCompute?: ComputeRow[];
}

export interface LeaderboardOptions {
  /**
   * Anchor bot of the rating, a key or an id (default `pass` when it is rated, else `random`). An explicit anchor that
   * does not occur throws; the default falls back to the alphabetically first bot key. An id with several variants is an
   * `ambiguous anchor`, also for the default `pass` (then pass an explicit anchor).
   */
  anchor?: string;
  /** Bootstrap resamples (default 100). */
  resamples?: number;
  /** Merge records of different `los` modes or rules versions instead of throwing. */
  allowMixed?: boolean;
  /** Key of the heuristic variant to evaluate for R1; required when several `heuristic` variants occur. */
  r1Bot?: string;
  /**
   * The attacking side of a scenario (`attackerOfScenario`); undefined for a scenario that is not known. Without it the attack
   * and defence leaderboards are not built; a scenario it returns undefined for is left out of them.
   */
  attackerOf?: (scenarioId: string) => string | undefined;
}

/** Design criterion 3 thresholds. */
const R1_HARD_LOWER = 0.75;
const R1_EASY_UPPER = 0.1;
const R1_HARD_SCENARIOS_NEEDED = 7;
/** Fewest decided easy-side games for which 0 losses can pass: wilson(0, 35).hi <= 0.10 < wilson(0, 34).hi. */
export const R1_MIN_EASY_DECIDED = 35;
/** A scenario needs this many decided games before it is flagged (below it nothing is claimed either way). */
export const MIN_FLAG_GAMES = 10;
/** The dominant side of a scenario is "determined" when its win share has a Wilson lower bound of at least this. */
const SIDE_DETERMINED_LOWER = 0.95;
/** The two-sided 95% normal quantile. */
const Z_95 = 1.96;
/** A bot's win rate on one side needs this many decided games against other bots to enter the discrimination test. */
export const MIN_BOT_SIDE_GAMES = 10;
/** The ridge multipliers of the sensitivity refits (the prior weaker and stronger than the default). */
const RIDGE_FACTORS = [0.25, 4];
/** A side is "hard" when it loses at least this share of the decided random-vs-random games. */
const HARD_SIDE_LOSS_SHARE = 0.6;
/** Fewest decided random-vs-random games needed to name a hard side; below it both sides count as hard. */
export const MIN_RVR_DECIDED = 20;
const HEURISTIC = 'heuristic';
const RANDOM = 'random';
const DEFAULT_ANCHOR = 'random';
/** The anchor when the caller names none and this bot is rated (RBL-001). */
const PASS_ANCHOR = 'pass';
const DEFAULT_RESAMPLES = 100;
const ATTACKER_DEFINITION =
  'The attacker of a scenario is the side of its first victory condition that names a side, else the side that moves first; the other side defends.';
const NO_ATTACKER_FN = 'the attacker side of the scenarios is unknown (no attackerOf given)';
const HASH_PREFIX = 8;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort(cmp);

function emptyFit(): BtFit {
  return {
    global: {},
    perScenario: {},
    perScenarioSide: {},
    sideAdvantage: {},
    diagnostics: { converged: true, iterations: 0, gradNorm: 0 },
  };
}

const variantId = (s: BotSpec): string => JSON.stringify([s.id, s.version, s.paramsHash]);

/** Maps a bot spec to its leaderboard key: the id when that id has a single variant, else `id@version#hash8`. */
function makeKeyer(records: RecordSummary[]): (spec: BotSpec) => string {
  const variants = new Map<string, Set<string>>();
  for (const rec of records) {
    for (const spec of Object.values(rec.bots)) {
      let set = variants.get(spec.id);
      if (!set) variants.set(spec.id, (set = new Set()));
      set.add(variantId(spec));
    }
  }
  return (spec) =>
    (variants.get(spec.id)?.size ?? 1) <= 1 ? spec.id : `${spec.id}@${spec.version}#${spec.paramsHash.slice(0, HASH_PREFIX)}`;
}

interface Entry {
  /** Bot key. */
  bot: string;
  /** Bot id (shared by all variants). */
  id: string;
  side: string;
}

type Keyer = (spec: BotSpec) => string;

/** The two (bot, side) entries of a record in canonical order: by bot key, then by side id. */
function canonicalEntries(rec: RecordSummary, keyOf: Keyer): [Entry, Entry] {
  const entries = Object.entries(rec.bots).map(([side, spec]) => ({ bot: keyOf(spec), id: spec.id, side }));
  if (entries.length !== 2) throw new Error(`record "${rec.key}" does not have exactly two sides`);
  entries.sort((x, y) => cmp(x.bot, y.bot) || cmp(x.side, y.side));
  return [entries[0] as Entry, entries[1] as Entry];
}

/** The winning side of a decided game, or null for a capped game, a missing result or a draw. */
function decidedWinner(rec: RecordSummary): string | null {
  if (rec.capped || rec.result === null || rec.result.winner === null) return null;
  if (!Object.hasOwn(rec.bots, rec.result.winner)) {
    throw new Error(`record "${rec.key}" has a winner "${rec.result.winner}" that is not one of its sides`);
  }
  return rec.result.winner;
}

/**
 * A ruleset (and so its version hash) belongs to a scenario: a run over scenarios of several rulesets legitimately has
 * several `rulesVersion` values. The records are mixed when one scenario was played under more than one version
 * (the rules changed between games) or in more than one LOS mode.
 */
function assertSingleMode(records: RecordSummary[]): void {
  const los = new Set(records.map((r) => r.los));
  const byScenario = new Map<string, Set<string>>();
  for (const r of records) {
    const versions = byScenario.get(r.scenarioId) ?? new Set<string>();
    versions.add(r.rulesVersion);
    byScenario.set(r.scenarioId, versions);
  }
  const changed = [...byScenario].filter(([, versions]) => versions.size > 1);
  if (los.size > 1 || changed.length > 0) {
    const rules = new Set(changed.flatMap(([, versions]) => [...versions]));
    throw new Error(
      `mixed modes: los {${[...los].join(', ')}}, rulesVersion {${[...rules].join(', ')}}` +
        (changed.length > 0 ? ` (several per scenario: ${changed.map(([id]) => id).join(', ')})` : '') +
        '; pass allowMixed to merge them',
    );
  }
}

function meanProgress(records: RecordSummary[]): Record<string, Record<string, number>> {
  const sums = new Map<string, Map<string, { sum: number; n: number }>>();
  for (const rec of records) {
    for (const [side, items] of Object.entries(rec.progress)) {
      if (items.length === 0) continue;
      const achieved = items.filter((i) => i.achieved).length / items.length;
      let bySide = sums.get(rec.scenarioId);
      if (!bySide) sums.set(rec.scenarioId, (bySide = new Map()));
      const acc = bySide.get(side) ?? { sum: 0, n: 0 };
      acc.sum += achieved;
      acc.n += 1;
      bySide.set(side, acc);
    }
  }
  const out: Record<string, Record<string, number>> = {};
  for (const [scenario, bySide] of sums) {
    out[scenario] = {};
    for (const [side, { sum, n }] of bySide) out[scenario][side] = sum / n;
  }
  return out;
}

interface HvrTally {
  n: number;
  wins: number;
  losses: number;
}

/** Random-vs-random and heuristic-vs-random tallies of one scenario; `heuristic` is a bot key. */
function r1Tally(records: RecordSummary[], heuristic: string, keyOf: Keyer) {
  const sides = new Set<string>();
  const rvrLosses = new Map<string, number>();
  const sideWins = new Map<string, number>();
  let rvrDecided = 0;
  let decided = 0;
  const hvr = new Map<string, HvrTally>();
  for (const rec of records) {
    for (const side of Object.keys(rec.bots)) sides.add(side);
    const [first, second] = canonicalEntries(rec, keyOf);
    const winner = decidedWinner(rec);
    if (winner !== null) {
      decided += 1;
      sideWins.set(winner, (sideWins.get(winner) ?? 0) + 1);
    }
    if (first.id === RANDOM && second.id === RANDOM) {
      if (winner === null) continue;
      rvrDecided += 1;
      for (const side of Object.keys(rec.bots)) if (side !== winner) rvrLosses.set(side, (rvrLosses.get(side) ?? 0) + 1);
      continue;
    }
    const h = first.bot === heuristic ? first : second.bot === heuristic ? second : null;
    const r = h === first ? second : first;
    if (h === null || r.id !== RANDOM) continue;
    const acc = hvr.get(h.side) ?? { n: 0, wins: 0, losses: 0 };
    acc.n += 1;
    if (winner === h.side) acc.wins += 1;
    else if (winner === r.side) acc.losses += 1;
    hvr.set(h.side, acc);
  }
  return { sides: [...sides].sort(cmp), rvrLosses, rvrDecided, hvr, sideWins, decided };
}

function r1Row(scenarioId: string, records: RecordSummary[], heuristic: string, keyOf: Keyer): R1Row {
  const { sides, rvrLosses, rvrDecided, hvr, sideWins, decided } = r1Tally(records, heuristic, keyOf);
  const tally = (side: string): HvrTally => hvr.get(side) ?? { n: 0, wins: 0, losses: 0 };
  const games = [...hvr.values()].reduce((sum, t) => sum + t.n, 0);
  const hardStat = (side: string): { wins: number; n: number; lo: number } => {
    const t = tally(side);
    return { wins: t.wins, n: t.n, lo: wilson(t.wins, t.n).lo };
  };
  const hardSide =
    rvrDecided < MIN_RVR_DECIDED
      ? null
      : (sides.find((s) => (rvrLosses.get(s) ?? 0) / rvrDecided >= HARD_SIDE_LOSS_SHARE) ?? null);
  if (hardSide !== null) {
    const easySide = sides.find((s) => s !== hardSide) ?? null;
    let easy: R1Row['easy'] = null;
    if (easySide !== null) {
      const t = tally(easySide);
      const decidedEasy = t.wins + t.losses;
      easy = { losses: t.losses, n: decidedEasy, hi: wilson(t.losses, decidedEasy).hi, undecided: t.n - decidedEasy };
    }
    const wins = sideWins.get(hardSide) ?? 0;
    return { scenarioId, hardSide, easySide, hard: hardStat(hardSide), easy, games, hardSideWon: { wins, n: decided }, feasible: wins > 0 };
  }
  // No clearly hard side: both sides count as hard, so the weaker one decides.
  const weakest = sides
    .map(hardStat)
    .reduce<{ wins: number; n: number; lo: number } | null>((w, s) => (w === null || s.lo < w.lo ? s : w), null);
  const leastWon = sides.length === 0 ? 0 : Math.min(...sides.map((side) => sideWins.get(side) ?? 0));
  return {
    scenarioId,
    hardSide: null,
    easySide: null,
    hard: weakest ?? { wins: 0, n: 0, lo: 0 },
    easy: null,
    games,
    hardSideWon: { wins: leastWon, n: decided },
    feasible: sides.length > 0 && leastWon > 0,
  };
}

/** True when the row passes the easy check; a balanced scenario with heuristic games passes vacuously. */
function easyOk(r: R1Row): boolean {
  return r.easy ? r.easy.hi <= R1_EASY_UPPER : r.hardSide === null && (r.hard?.n ?? 0) > 0;
}

/**
 * The R1 verdict. The states are decided in this order, and `reasons` lists every one that applies:
 *  - INCOMPLETE: an R1 scenario has no heuristic-vs-random games at all (it was not played).
 *  - UNDERPOWERED: a scenario with an easy side has fewer than `R1_MIN_EASY_DECIDED` decided easy-side games, so
 *    even 0 losses cannot reach a Wilson upper bound of `R1_EASY_UPPER`.
 *  - INCONCLUSIVE: fewer than `R1_HARD_SCENARIOS_NEEDED` scenarios are feasible (their hard side is won by somebody
 *    in the data), so no bot could pass: the scenarios, not the bot, are the limit.
 *  - otherwise PASS when the thresholds hold, else FAIL.
 */
function r1Verdict(records: RecordSummary[], heuristic: string, keyOf: Keyer): R1Verdict | null {
  const byScenario = new Map<string, RecordSummary[]>();
  for (const rec of records) {
    if (!R1_SCENARIOS.includes(rec.scenarioId)) continue;
    const list = byScenario.get(rec.scenarioId) ?? [];
    list.push(rec);
    byScenario.set(rec.scenarioId, list);
  }
  const rows = R1_SCENARIOS.map((id) => r1Row(id, byScenario.get(id) ?? [], heuristic, keyOf));
  const anyGame = rows.some((r) => r.games > 0);
  if (!anyGame) return null;
  const hardPass = rows.filter((r) => r.hard !== null && r.hard.lo >= R1_HARD_LOWER).length;
  const easyPass = rows.filter(easyOk).length;
  const feasibleRows = rows.filter((r) => r.feasible).length;

  const reasons: string[] = [];
  const missing = rows.filter((r) => r.games === 0).map((r) => r.scenarioId);
  if (missing.length > 0) reasons.push(`no heuristic-vs-random games in ${missing.join(', ')}`);
  const thin = rows.filter((r) => r.easy !== null && r.easy.n < R1_MIN_EASY_DECIDED && r.games > 0);
  if (thin.length > 0) {
    reasons.push(`fewer than ${R1_MIN_EASY_DECIDED} decided easy-side games in ${thin.map((r) => `${r.scenarioId} (${r.easy?.n ?? 0})`).join(', ')}`);
  }
  if (feasibleRows < R1_HARD_SCENARIOS_NEEDED) {
    reasons.push(`only ${feasibleRows} of ${rows.length} scenarios have a hard side that anyone ever wins (${R1_HARD_SCENARIOS_NEEDED} needed)`);
  }
  let state: R1State;
  if (missing.length > 0) state = 'INCOMPLETE';
  else if (thin.length > 0) state = 'UNDERPOWERED';
  else if (feasibleRows < R1_HARD_SCENARIOS_NEEDED) state = 'INCONCLUSIVE';
  else {
    state = hardPass >= R1_HARD_SCENARIOS_NEEDED && easyPass === rows.length ? 'PASS' : 'FAIL';
    reasons.length = 0;
  }
  return { rows, hardPass, easyPass, feasibleRows, state, reasons, pass: state === 'PASS' };
}

interface Tally {
  wins: number;
  n: number;
}

/** Two-sided pooled two-proportion z-test at 95%: do the two win rates differ? Equal and all-or-nothing rates do not. */
function ratesDiffer(x: Tally, y: Tally): boolean {
  const pooled = (x.wins + y.wins) / (x.n + y.n);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / x.n + 1 / y.n));
  return se > 0 && Math.abs(x.wins / x.n - y.wins / y.n) / se >= Z_95;
}

/**
 * Per-scenario discriminability, over the decided games of each scenario (every pairing, self-play included for the
 * side counts; the bot test uses games against other bots only):
 *  - `side-determined`: the other side never won, or the dominant side's win share has a Wilson lower bound of at least
 *    0.95 (the same side wins whoever plays, so the games say nothing about the bots).
 *  - `non-discriminating`: for each side take every bot's win rate on that side against OTHER bots (at least
 *    `MIN_BOT_SIDE_GAMES` decided games); the scenario discriminates when on some side two bots differ in that rate
 *    (pooled two-proportion z-test, |z| >= 1.96). It is flagged when no side does, and at least one side had two
 *    bots to compare. (Non-overlapping Wilson intervals would be the stricter test: they need a larger difference.)
 * A scenario with fewer than `MIN_FLAG_GAMES` decided games is never flagged.
 */
export function scenarioFlags(records: RecordSummary[], keyOf: Keyer): ScenarioFlag[] {
  interface Acc {
    sideWins: Map<string, number>;
    decided: number;
    /** side -> bot key -> win rate tally against other bots. */
    bots: Map<string, Map<string, { wins: number; n: number }>>;
  }
  const byScenario = new Map<string, Acc>();
  for (const rec of records) {
    const winner = decidedWinner(rec);
    if (winner === null) continue;
    let acc = byScenario.get(rec.scenarioId);
    if (!acc) byScenario.set(rec.scenarioId, (acc = { sideWins: new Map(), decided: 0, bots: new Map() }));
    acc.decided += 1;
    acc.sideWins.set(winner, (acc.sideWins.get(winner) ?? 0) + 1);
    for (const side of Object.keys(rec.bots)) if (!acc.sideWins.has(side)) acc.sideWins.set(side, 0);
    const [x, y] = canonicalEntries(rec, keyOf);
    if (x.bot === y.bot) continue;
    for (const e of [x, y]) {
      let bySide = acc.bots.get(e.side);
      if (!bySide) acc.bots.set(e.side, (bySide = new Map()));
      const t = bySide.get(e.bot) ?? { wins: 0, n: 0 };
      t.n += 1;
      if (winner === e.side) t.wins += 1;
      bySide.set(e.bot, t);
    }
  }
  const out: ScenarioFlag[] = [];
  for (const scenarioId of [...byScenario.keys()].sort(cmp)) {
    const acc = byScenario.get(scenarioId) as Acc;
    const ranked = [...acc.sideWins].sort((p, q) => q[1] - p[1] || cmp(p[0], q[0]));
    const [dominantSide, dominantWins] = ranked[0] ?? [null, 0];
    const share = wilson(dominantWins, acc.decided);
    const enough = acc.decided >= MIN_FLAG_GAMES;
    const otherWins = acc.decided - dominantWins;
    const sideDetermined = enough && (otherWins === 0 || share.lo >= SIDE_DETERMINED_LOWER);

    let assessed = false;
    let discriminates = false;
    for (const bySide of acc.bots.values()) {
      const tallies = [...bySide.values()].filter((t) => t.n >= MIN_BOT_SIDE_GAMES);
      if (tallies.length < 2) continue;
      assessed = true;
      for (let i = 0; i < tallies.length && !discriminates; i++) {
        for (let j = i + 1; j < tallies.length; j++) {
          if (ratesDiffer(tallies[i] as Tally, tallies[j] as Tally)) {
            discriminates = true;
            break;
          }
        }
      }
    }
    const nonDiscriminating = enough && assessed && !discriminates;
    const flag: ScenarioFlagKind | null = sideDetermined ? 'side-determined' : nonDiscriminating ? 'non-discriminating' : null;
    out.push({ scenarioId, decided: acc.decided, dominantSide, dominantWins, dominantShare: share, flag, excluded: flag !== null });
  }
  return out;
}

/** Resolves the anchor (a key or an id) among the rated bot keys. */
function resolveAnchor(ratedKeys: string[], keyIds: Map<string, string>, opts: LeaderboardOptions): string {
  let wanted = opts.anchor ?? DEFAULT_ANCHOR;
  // No anchor given: `pass` as soon as one of its variants is rated (several variants are an `ambiguous anchor` below).
  if (opts.anchor === undefined && ratedKeys.some((k) => keyIds.get(k) === PASS_ANCHOR)) wanted = PASS_ANCHOR;
  if (ratedKeys.includes(wanted)) return wanted;
  const byId = ratedKeys.filter((k) => keyIds.get(k) === wanted);
  if (byId.length > 1) throw new Error(`ambiguous anchor "${wanted}": variants ${byId.join(', ')}${opts.anchor === undefined ? '; pass --anchor <key>' : ''}`);
  if (byId.length === 1) return byId[0] as string;
  if (opts.anchor !== undefined) throw new Error(`anchor "${wanted}" does not occur in the rated games`);
  return ratedKeys[0] as string;
}

const eloPair = (p: [number, number] | undefined): [number, number] | null => (p === undefined ? null : [toElo(p[0]), toElo(p[1])]);

/** The (scenario, bot, side) triples of the rated games: the groups in which a bot has games, not just a prior. */
function playedOf(games: RatedGame[]): PlayedFn {
  const seen = new Set<string>();
  for (const g of games) {
    seen.add([g.scenarioId, g.botA, g.sideA].join('\u0000'));
    seen.add([g.scenarioId, g.botB, g.sideB].join('\u0000'));
  }
  return (c, bot, side) => seen.has([c, bot, side].join('\u0000'));
}

function unbuiltRoles(reason: string): RoleLeaderboards {
  return { minScenarios: MIN_ROLE_SCENARIOS, attackerDefinition: ATTACKER_DEFINITION, built: false, reason, attack: [], defence: [] };
}

/** Every played (scenario, bot, side) group relative to `pass` with the bootstrap interval of the difference; raw, with a note, without a pass rating. */
function relativeGroupRows(fit: BtFit, ci: BtCi, passKey: string | null, played: PlayedFn): RelativeGroupRow[] {
  return relativeToPass(fit, passKey, played).map((g) => ({
    scenarioId: g.scenarioId,
    bot: g.bot,
    side: g.side,
    elo: g.elo,
    ci: g.bot === passKey ? null : eloPair(g.note === null ? ci.statistic?.[groupKey(g.scenarioId, g.bot, g.side)] : ci.perScenarioSide[g.scenarioId]?.[g.bot]?.[g.side]),
    note: g.note,
  }));
}

/** The two role leaderboards: point values, bootstrap intervals (same resamples as the other intervals) and the ridge range over `refits`. */
function roleLeaderboards(
  fit: BtFit,
  ci: BtCi,
  refits: BtFit[],
  passKey: string,
  attackerOf: (scenarioId: string) => string | undefined,
  played: PlayedFn,
  statistic: (fit: BtFit) => Record<string, number>,
): RoleLeaderboards {
  const rr = roleRatings(fit, passKey, attackerOf, { minScenarios: MIN_ROLE_SCENARIOS, played });
  const nScenarios = Object.keys(fit.perScenarioSide).length;
  if (rr.leftOut.length >= nScenarios) {
    return unbuiltRoles(`no rated scenario has a known attacker side (${rr.leftOut.join(', ')})`);
  }
  const point = statistic(fit);
  const refitStats = refits.map((f) => statistic(f));
  const rows = (role: 'attack' | 'defence'): RoleRow[] =>
    rr[role].map((e) => {
      const key = roleKey(role, e.bot);
      const values = [point[key], ...refitStats.map((s) => s[key])].filter((v): v is number => v !== undefined);
      const rated = e.bot !== passKey && e.elo !== null;
      return {
        bot: e.bot,
        elo: e.elo,
        logit: e.logit,
        scenarios: e.scenarios,
        ci: rated ? eloPair(ci.statistic?.[key]) : null,
        ridgeRange: rated && values.length > 0 ? [toElo(Math.min(...values)), toElo(Math.max(...values))] : null,
        reason: e.reason,
      };
    });
  const reason =
    rr.leftOut.length > 0
      ? `${rr.leftOut.length} of ${nScenarios} rated scenarios are left out of the attack and defence leaderboards because their attacker side is unknown: ${rr.leftOut.join(', ')}.`
      : null;
  return { minScenarios: MIN_ROLE_SCENARIOS, attackerDefinition: ATTACKER_DEFINITION, built: true, reason, attack: rows('attack'), defence: rows('defence') };
}

/**
 * Aggregates game records into leaderboard data: head-to-head cells, a Bradley-Terry fit with a bootstrap interval,
 * mean goal progress, and the R1 verdict. Bots are keyed by `BotSpec.id`, or by `id@version#hash8` for every variant
 * of an id that occurs with several (version, paramsHash). Only decided games are rated and counted in the matrix;
 * the others are counted in `capped`.
 */
export function buildLeaderboard(records: RecordSummary[], opts: LeaderboardOptions = {}): LeaderboardData {
  if (!opts.allowMixed) assertSingleMode(records);
  const keyOf = makeKeyer(records);

  const cells = new Map<string, MatrixCell>();
  const rated: RatedGame[] = [];
  const keyIds = new Map<string, string>();
  let capped = 0;
  for (const rec of records) {
    const winner = decidedWinner(rec);
    if (winner === null) {
      capped += 1;
      continue;
    }
    const [a, b] = canonicalEntries(rec, keyOf);
    keyIds.set(a.bot, a.id);
    keyIds.set(b.bot, b.id);
    const scoreA: 0 | 1 = winner === a.side ? 1 : 0;
    rated.push({ scenarioId: rec.scenarioId, botA: a.bot, sideA: a.side, botB: b.bot, sideB: b.side, scoreA });
    const key = [rec.scenarioId, a.bot, a.side, b.bot, b.side].join('\u0000');
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        scenarioId: rec.scenarioId,
        botA: a.bot,
        sideA: a.side,
        botB: b.bot,
        sideB: b.side,
        games: 0,
        winsA: 0,
        wilson: wilson(0, 0),
      };
      cells.set(key, cell);
    }
    cell.games += 1;
    cell.winsA += scoreA;
  }
  const matrix = [...cells.values()].sort(
    (x, y) => cmp(x.scenarioId, y.scenarioId) || cmp(x.botA, y.botA) || cmp(x.sideA, y.sideA) || cmp(x.botB, y.botB) || cmp(x.sideB, y.sideB),
  );
  for (const cell of matrix) cell.wilson = wilson(cell.winsA, cell.games);

  const flags = scenarioFlags(records, keyOf);
  const excluded = new Set(flags.filter((f) => f.excluded).map((f) => f.scenarioId));
  const kept = rated.filter((g) => !excluded.has(g.scenarioId));
  const ratedScenarios = flags.filter((f) => !f.excluded).map((f) => f.scenarioId);

  let fit = emptyFit();
  let ci: BtCi = { global: {}, perScenarioSide: {} };
  let anchor: string | null = null;
  let ratingNote: string | null = null;
  let anchorNote: string | null = null;
  const ridgeRange: Record<string, [number, number]> = {};
  let ridgeWarning: string | null = null;
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const seed = DEFAULT_BOOTSTRAP_SEED;
  let roles = unbuiltRoles('no scenario was rated');
  let relativeGroups: RelativeGroupRow[] = [];
  if (rated.length > 0) {
    // The anchor is validated against every rated game, so a bad one is an error whatever the flags are.
    const ratedKeys = sortedUnique(rated.flatMap((g) => [g.botA, g.botB]));
    const requested = resolveAnchor(ratedKeys, keyIds, opts);
    if (kept.length > 0) {
      const keptKeys = sortedUnique(kept.flatMap((g) => [g.botA, g.botB]));
      let chosen = requested;
      if (!keptKeys.includes(requested)) {
        // An anchor that plays only in flagged scenarios cannot anchor the fit: use the first bot that is rated, and say so.
        chosen = keptKeys[0] as string;
        ratingNote = `The anchor "${requested}" plays only in scenarios that are left out of the rating (see "Scenario flags"); "${chosen}" is the anchor (Elo 1000) instead.`;
      }
      anchor = chosen;
      if (opts.anchor === undefined && !ratedKeys.some((k) => keyIds.get(k) === PASS_ANCHOR)) {
        anchorNote = `pass is not among the rated bots; "${chosen}" is the anchor (Elo 1000).`;
      }
      fit = fitBradleyTerry(kept, { anchor: chosen });
      // The relative ratings and role leaderboards need one `pass` rating; their statistic rides on the same bootstrap resamples.
      const passKeys = keptKeys.filter((k) => keyIds.get(k) === PASS_ANCHOR);
      const passKey = passKeys.length === 1 ? (passKeys[0] as string) : null;
      const played = playedOf(kept);
      const statistic = passKey === null ? undefined : roleStatistic(passKey, opts.attackerOf ?? (() => undefined), MIN_ROLE_SCENARIOS, played);
      ci = bootstrapBt(kept, { anchor: chosen }, resamples, seed, statistic);
      // Prior sensitivity: the same fit with a weaker and a stronger ridge (global strengths here, the role statistic below).
      const refits = RIDGE_FACTORS.map((factor) => fitBradleyTerry(kept, { anchor: chosen, ridge: DEFAULT_RIDGE * factor }));
      const wide: string[] = [];
      for (const bot of Object.keys(fit.global)) {
        const values = [fit.global[bot] ?? 0, ...refits.map((f) => f.global[bot] ?? 0)];
        const range: [number, number] = [Math.min(...values), Math.max(...values)];
        ridgeRange[bot] = range;
        const interval = ci.global[bot];
        if (interval && range[1] - range[0] > interval[1] - interval[0] + 1e-9) wide.push(bot);
      }
      if (wide.length > 0) {
        ridgeWarning =
          `The global Elo of ${wide.join(', ')} moves by more than its bootstrap interval when the prior strength changes (ridge x${RIDGE_FACTORS.join(' to x')}): ` +
          'the rating is dominated by the prior, not by the games.';
      }
      relativeGroups = relativeGroupRows(fit, ci, passKey, played);
      if (passKey === null) {
        const requestedIsPass = keyIds.get(requested) === PASS_ANCHOR;
        roles = unbuiltRoles(
          passKeys.length > 1
            ? `several pass variants are rated (${passKeys.join(', ')}); the attack and defence leaderboards need one`
            : (anchorNote ?? (requestedIsPass ? ratingNote : null) ?? `pass is not among the rated bots; "${chosen}" is the anchor (Elo 1000).`),
        );
      } else if (opts.attackerOf === undefined) {
        roles = unbuiltRoles(NO_ATTACKER_FN);
      } else {
        roles = roleLeaderboards(fit, ci, refits, passKey, opts.attackerOf, played, statistic as (f: BtFit) => Record<string, number>);
      }
    }
  } else if (opts.anchor !== undefined) {
    throw new Error(`anchor "${opts.anchor}" does not occur in the rated games`);
  }

  const runs = new Map<string, RunRef>();
  const bots = new Map<string, LeaderboardBot>();
  for (const rec of records) {
    if (!runs.has(rec.run.id)) runs.set(rec.run.id, rec.run);
    for (const spec of Object.values(rec.bots)) {
      const key = keyOf(spec);
      if (!bots.has(key)) bots.set(key, { ...spec, key });
    }
  }
  const botList = [...bots.values()].sort((x, y) => cmp(x.key, y.key));

  let r1Bot: string | null = null;
  let r1Note: string | null = null;
  const heuristics = botList.filter((b) => b.id === HEURISTIC);
  if (opts.r1Bot !== undefined) {
    if (!heuristics.some((b) => b.key === opts.r1Bot)) throw new Error(`r1Bot "${opts.r1Bot}" is not a heuristic variant`);
    r1Bot = opts.r1Bot;
  } else if (heuristics.length === 1) {
    r1Bot = (heuristics[0] as LeaderboardBot).key;
  } else if (heuristics.length > 1) {
    r1Note = `R1 skipped: several heuristic variants (${heuristics.map((b) => b.key).join(', ')}), pass r1Bot`;
  }
  const hasRandom = botList.some((b) => b.id === RANDOM);
  const r1 = r1Bot !== null && hasRandom ? r1Verdict(records, r1Bot, keyOf) : null;

  const data: LeaderboardData = {
    runs: [...runs.values()],
    rulesVersions: sortedUnique(records.map((r) => r.rulesVersion)),
    los: sortedUnique(records.map((r) => r.los)) as LosMode[],
    bots: botList,
    games: records.length,
    capped,
    matrix,
    anchor,
    fit,
    ci,
    scenarioFlags: flags,
    ratedScenarios,
    ridgeRange,
    ridgeWarning,
    ratingNote,
    anchorNote,
    roles,
    relativeGroups,
    bootstrap: { resamples, seed },
    progress: meanProgress(records),
    r1Bot: r1 === null ? null : r1Bot,
    r1Note,
    r1,
  };
  const searchCompute = searchComputeRows(data, records, keyOf);
  if (searchCompute !== null) data.searchCompute = searchCompute;
  return data;
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering: one neutral document model, two serialisers.

export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'subheading'; text: string }
  | { kind: 'para'; text: string; warn?: boolean }
  | { kind: 'table'; head: string[]; rows: string[][] };

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const signed = (x: number): string => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`;
const elo = (r: number): string => toElo(r).toFixed(0);

const paramsText = (b: LeaderboardBot): string => `v${b.version} ${JSON.stringify(b.params)}`;

const DASH = '\u2014';

function ratingTable(d: LeaderboardData): Block {
  const rated = Object.keys(d.fit.global).sort((x, y) => (d.fit.global[y] ?? 0) - (d.fit.global[x] ?? 0) || cmp(x, y));
  // Bots without a global rating (they play only in scenarios that are left out) come last, with a dash.
  const ids = [...rated, ...d.bots.map((b) => b.key).filter((k) => !(k in d.fit.global))];
  const bySpec = new Map(d.bots.map((b) => [b.key, b]));
  const rows = ids.map((key) => {
    const spec = bySpec.get(key);
    const r = d.fit.global[key];
    const interval = d.ci.global[key];
    const range = d.ridgeRange[key];
    return [
      key,
      spec?.name ?? key,
      spec ? paramsText(spec) : '-',
      r === undefined ? DASH : elo(r),
      interval ? `${elo(interval[0])} to ${elo(interval[1])}` : DASH,
      range ? `${elo(range[0])} to ${elo(range[1])}` : DASH,
      r === undefined ? DASH : r.toFixed(3),
    ];
  });
  return { kind: 'table', head: ['Bot', 'Name', 'Params', 'Elo', 'Elo 95% CI', 'Elo range, prior x0.25 to x4', 'Logit r'], rows };
}

const flagOf = (d: LeaderboardData, scenarioId: string): ScenarioFlag | undefined => d.scenarioFlags.find((f) => f.scenarioId === scenarioId);

function sideRatingTable(d: LeaderboardData): Block {
  const rows: string[][] = [];
  const left = new Set(d.scenarioFlags.filter((f) => f.excluded).map((f) => f.scenarioId));
  for (const scenario of Object.keys(d.fit.perScenarioSide).sort(cmp)) {
    if (left.has(scenario)) continue;
    const byBot = d.fit.perScenarioSide[scenario] ?? {};
    for (const bot of Object.keys(byBot).sort(cmp)) {
      for (const side of Object.keys(byBot[bot] ?? {}).sort(cmp)) {
        const r = byBot[bot]?.[side] ?? 0;
        const interval = d.ci.perScenarioSide[scenario]?.[bot]?.[side];
        rows.push([scenario, bot, side, elo(r), interval ? `${elo(interval[0])} to ${elo(interval[1])}` : '-', '']);
      }
    }
  }
  // A flagged scenario has no rating: its (bot, side) pairs are listed with a dash and the reason.
  for (const scenario of [...left].sort(cmp)) {
    const pairs = new Set<string>();
    for (const c of d.matrix) {
      if (c.scenarioId !== scenario) continue;
      pairs.add(`${c.botA}\u0000${c.sideA}`);
      pairs.add(`${c.botB}\u0000${c.sideB}`);
    }
    for (const pair of [...pairs].sort(cmp)) {
      const [bot, side] = pair.split('\u0000') as [string, string];
      rows.push([scenario, bot, side, DASH, DASH, flagOf(d, scenario)?.flag ?? '']);
    }
  }
  rows.sort((x, y) => cmp(x[0] ?? '', y[0] ?? '') || cmp(x[1] ?? '', y[1] ?? '') || cmp(x[2] ?? '', y[2] ?? ''));
  return { kind: 'table', head: ['Scenario', 'Bot', 'Side', 'Elo', 'Elo 95% CI', 'Note'], rows };
}

const eloText = (e: number): string => e.toFixed(0);
const eloInterval = (p: [number, number] | null): string => (p === null ? DASH : `${eloText(p[0])} to ${eloText(p[1])}`);

/** One role leaderboard (attack or defence); the Elo values are already on the scale of the other tables, relative to pass. */
function roleTable(d: LeaderboardData, rows: RoleRow[]): Block {
  const bySpec = new Map(d.bots.map((b) => [b.key, b]));
  return {
    kind: 'table',
    head: ['Bot', 'Name', 'Elo vs pass', 'Elo 95% CI', 'Elo range, prior x0.25 to x4', 'Scenarios', 'Note'],
    rows: rows.map((r) => [
      r.bot,
      bySpec.get(r.bot)?.name ?? r.bot,
      r.elo === null ? DASH : eloText(r.elo),
      eloInterval(r.ci),
      eloInterval(r.ridgeRange),
      String(r.scenarios),
      r.reason ?? '',
    ]),
  };
}

/** Every (scenario, bot, side) group relative to pass, in the order of `relativeGroups`. */
function relativeGroupTable(d: LeaderboardData): Block {
  return {
    kind: 'table',
    head: ['Scenario', 'Bot', 'Side', 'Elo vs pass', 'Elo 95% CI', 'Note'],
    rows: d.relativeGroups.map((g) => [g.scenarioId, g.bot, g.side, eloText(g.elo), eloInterval(g.ci), g.note ?? '']),
  };
}

/** The anchor sentence of the role setup: what is relative to pass depends on whether the leaderboards were built and on which groups have a pass rating. */
function anchorSetupText(d: LeaderboardData): string {
  const anchor = `Anchor: ${d.anchor ?? DASH}; `;
  if (!d.roles.built && d.relativeGroups.some((g) => g.note === null)) {
    // Pass is rated (some group is relative to it), the leaderboards could not be built for another reason (no attacker side known).
    return `${anchor}the role leaderboards were not built for the reason given above (${d.roles.reason ?? DASH}); the relative table above is relative to pass, which is 1000 where it is rated.`;
  }
  if (!d.roles.built) {
    return `${anchor}no pass baseline exists, so no role leaderboards were built (the reason is given above) and the per-(scenario, side) table keeps raw ratings.`;
  }
  if (d.relativeGroups.some((g) => g.note === NO_PASS_BASELINE)) {
    return (
      `${anchor}the role leaderboards and the relative table are relative to pass, which is 1000 in both leaderboards and in every group where it is rated; ` +
      `groups without a pass rating keep raw ratings (marked ${NO_PASS_BASELINE}).`
    );
  }
  return `${anchor}the role leaderboards and the relative table are relative to pass, which is 1000 in every group and in both leaderboards.`;
}

/** The attack and defence leaderboards, the relative-to-pass table and the setup lines; directly after the per-(scenario, side) table. */
function roleBlocks(d: LeaderboardData): Block[] {
  const out: Block[] = [];
  if (d.roles.built) {
    out.push({ kind: 'heading', text: 'Attack leaderboard' }, roleTable(d, d.roles.attack));
    out.push({ kind: 'heading', text: 'Defence leaderboard' }, roleTable(d, d.roles.defence));
    if (d.roles.reason !== null) out.push({ kind: 'para', text: d.roles.reason });
  } else if (d.roles.reason !== null) {
    out.push({ kind: 'heading', text: 'Role leaderboards' }, { kind: 'para', text: d.roles.reason });
  }
  if (d.relativeGroups.length > 0) {
    out.push({ kind: 'heading', text: 'Per-(scenario, side) ratings relative to pass' }, relativeGroupTable(d));
  }
  const { minScenarios, attackerDefinition } = d.roles;
  out.push(
    { kind: 'heading', text: 'Role leaderboards setup' },
    { kind: 'para', text: anchorSetupText(d) },
    { kind: 'para', text: `Role definition: the attacker of a scenario is the side returned by attackerOfScenario. ${attackerDefinition}` },
    {
      kind: 'para',
      text:
        `Pooling: the rating of a bot in a role is 1000 + (400 / ln 10) times the mean over the rated scenarios of its rating minus the rating of pass in that role, with equal weight per scenario; ` +
        `a bot needs at least ${minScenarios} scenarios in a role, else it shows a dash and the reason.`,
    },
    { kind: 'para', text: `Prior sensitivity: the Elo range column refits with the prior strength changed (ridge x${RIDGE_FACTORS.join(' and x')}).` },
    {
      kind: 'para',
      text: `Bootstrap: ${d.bootstrap.resamples} resamples of the games, seed ${d.bootstrap.seed}, 95% percentile interval; the same resamples serve every interval of this report.`,
    },
    {
      kind: 'para',
      text:
        'A zero-win pass attacker is bounded only by the prior, so attack ratings read as "better than not moving". ' +
        'Attack and defence are separate scales relative to the same baseline.',
    },
  );
  return out;
}

function pairTable(d: LeaderboardData): Block {
  const pairs = new Map<string, { botA: string; botB: string; games: number; winsA: number }>();
  for (const c of d.matrix) {
    if (c.botA === c.botB) continue;
    const key = `${c.botA}\u0000${c.botB}`;
    const acc = pairs.get(key) ?? { botA: c.botA, botB: c.botB, games: 0, winsA: 0 };
    acc.games += c.games;
    acc.winsA += c.winsA;
    pairs.set(key, acc);
  }
  const rows = [...pairs.values()].map((p) => {
    const w = wilson(p.winsA, p.games);
    return [p.botA, p.botB, String(p.games), String(p.winsA), `${pct(w.p)} (${pct(w.lo)} to ${pct(w.hi)})`];
  });
  return { kind: 'table', head: ['Bot A', 'Bot B', 'Games', 'A wins', 'A win rate (Wilson 95%)'], rows };
}

function cellTable(d: LeaderboardData): Block {
  const rows = d.matrix.map((c) => [
    c.scenarioId,
    `${c.botA} (${c.sideA})`,
    `${c.botB} (${c.sideB})`,
    String(c.games),
    String(c.winsA),
    `${pct(c.wilson.p)} (${pct(c.wilson.lo)} to ${pct(c.wilson.hi)})`,
  ]);
  return { kind: 'table', head: ['Scenario', 'A (side)', 'B (side)', 'Games', 'A wins', 'A win rate (Wilson 95%)'], rows };
}

/** Self-play (a bot against itself): only the side balance is meaningful, so the first-listed side is labelled as such. */
function selfPlayTable(d: LeaderboardData): Block | null {
  const rows = d.matrix
    .filter((c) => c.botA === c.botB)
    .map((c) => [
      c.scenarioId,
      c.botA,
      `${c.sideA} (first side)`,
      String(c.games),
      String(c.winsA),
      `${pct(c.wilson.p)} (${pct(c.wilson.lo)} to ${pct(c.wilson.hi)})`,
    ]);
  if (rows.length === 0) return null;
  return { kind: 'table', head: ['Scenario', 'Bot', 'First side', 'Games', 'First side wins', 'First side win rate (Wilson 95%)'], rows };
}

function scenarioTable(d: LeaderboardData): Block {
  const ids = sortedUnique([...Object.keys(d.fit.sideAdvantage), ...Object.keys(d.progress), ...d.scenarioFlags.map((f) => f.scenarioId)]);
  const fmt = (rec: Record<string, number> | undefined, f: (x: number) => string): string =>
    Object.entries(rec ?? {})
      .sort(([x], [y]) => cmp(x, y))
      .map(([side, v]) => `${side}: ${f(v)}`)
      .join(', ') || '-';
  // The side term of a flagged scenario is not a measurement of a side advantage: the games are decided by the side alone.
  const advantage = (id: string): string => {
    const flag = flagOf(d, id)?.flag;
    return flag !== null && flag !== undefined ? flag : fmt(d.fit.sideAdvantage[id], signed);
  };
  const rows = ids.map((id) => [id, advantage(id), fmt(d.progress[id], pct)]);
  return { kind: 'table', head: ['Scenario', 'Side advantage (logit)', 'Mean goals achieved'], rows };
}

function flagTable(d: LeaderboardData): Block {
  const rows = d.scenarioFlags.map((f) => [
    f.scenarioId,
    String(f.decided),
    f.dominantSide ?? '-',
    f.dominantSide === null ? '-' : `${f.dominantWins}/${f.decided} ${pct(f.dominantShare.p)} (${pct(f.dominantShare.lo)} to ${pct(f.dominantShare.hi)})`,
    f.flag ?? '-',
    f.excluded ? 'no' : 'yes',
  ]);
  return { kind: 'table', head: ['Scenario', 'Decided games', 'Dominant side', 'Dominant side wins (Wilson 95%)', 'Flag', 'In the global rating'], rows };
}

function r1Blocks(d: LeaderboardData): Block[] {
  const blocks: Block[] = [{ kind: 'heading', text: 'R1 verdict' }];
  const r1 = d.r1;
  if (r1 === null) {
    blocks.push({
      kind: 'para',
      text: d.r1Note ?? 'R1 verdict: not evaluated (no heuristic-vs-random games on the R1 scenarios in these records).',
    });
    return blocks;
  }
  blocks.push({
    kind: 'para',
    text:
      `R1 verdict: ${r1.state} for ${d.r1Bot ?? HEURISTIC} against random. ` +
      `PASS or FAIL judge the bot: hard side (the side that loses random vs random): heuristic win rate Wilson lower bound >= ${R1_HARD_LOWER} ` +
      `in at least ${R1_HARD_SCENARIOS_NEEDED} of ${r1.rows.length} scenarios (got ${r1.hardPass}); easy side: heuristic loss Wilson upper bound <= ${R1_EASY_UPPER} ` +
      `in ${r1.rows.length} of ${r1.rows.length} (got ${r1.easyPass}; balanced scenarios have no easy side and count as passing). ` +
      `A hard side needs at least ${MIN_RVR_DECIDED} decided random-vs-random games. ` +
      `The other states say the data cannot judge: INCOMPLETE (an R1 scenario has no heuristic-vs-random games), ` +
      `UNDERPOWERED (a scenario with an easy side has fewer than ${R1_MIN_EASY_DECIDED} decided easy-side games, so even 0 losses stays above the ${R1_EASY_UPPER} limit), ` +
      `INCONCLUSIVE (fewer than ${R1_HARD_SCENARIOS_NEEDED} of ${r1.rows.length} scenarios have a hard side that any pairing ever won in these records, so no bot could pass; got ${r1.feasibleRows}); ` +
      `they are decided in that order. This verdict is informational: M1 is complete regardless of the thresholds.`,
  });
  if (r1.reasons.length > 0) blocks.push({ kind: 'para', text: `Why ${r1.state}: ${r1.reasons.join('; ')}.`, warn: r1.state !== 'INCONCLUSIVE' });
  const rows = r1.rows.map((r) => {
    const won = r.hardSideWon;
    const rate = won.n > 0 ? ` (${pct(won.wins / won.n)})` : '';
    return [
      r.scenarioId,
      r.hardSide ?? 'both',
      r.hard ? `${r.hard.wins}/${r.hard.n} (lo ${pct(r.hard.lo)})` : '-',
      r.easySide ?? '-',
      r.easy ? `${r.easy.losses}/${r.easy.n} (hi ${pct(r.easy.hi)}), ${r.easy.undecided} undecided` : '-',
      `${r.feasible ? 'yes' : 'no'}: ${won.wins}/${won.n}${rate}${r.hardSide === null ? ' (weaker side)' : ''}`,
      r.hard && r.hard.lo >= R1_HARD_LOWER ? 'yes' : 'no',
      r.easy === null && r.hardSide === null && easyOk(r) ? 'n/a' : easyOk(r) ? 'yes' : 'no',
    ];
  });
  blocks.push({
    kind: 'table',
    head: [
      'Scenario',
      'Hard side',
      'Heuristic wins (hard)',
      'Easy side',
      'Heuristic losses (easy, decided games)',
      'Hard side won by any pairing (wins/decided games)',
      'Hard ok',
      'Easy ok',
    ],
    rows,
  });
  return blocks;
}

function blocks(d: LeaderboardData): Block[] {
  const out: Block[] = [{ kind: 'title', text: 'Leaderboard' }];
  out.push({
    kind: 'para',
    text:
      `Games: ${d.games} (${d.games - d.capped} decided, ${d.capped} capped or undecided and not rated). ` +
      `Rules versions: ${d.rulesVersions.join(', ') || '-'}. LOS modes: ${d.los.join(', ') || '-'}. ` +
      `Runs: ${d.runs.map((r) => r.id).join(', ') || '-'}.`,
  });
  if (!d.fit.diagnostics.converged) {
    const { iterations, gradNorm } = d.fit.diagnostics;
    out.push({
      kind: 'para',
      warn: true,
      text: `WARNING: the Bradley-Terry fit did not converge (${iterations} iterations, gradient norm ${gradNorm.toExponential(2)}); the ratings below are unreliable.`,
    });
  }
  out.push({ kind: 'heading', text: 'Rating' });
  const flagged = d.scenarioFlags.filter((f) => f.excluded);
  if (d.scenarioFlags.length > 0) {
    const k = d.ratedScenarios.length;
    out.push({
      kind: 'para',
      text:
        `Rating based on ${k} of ${d.scenarioFlags.length} scenarios (${d.ratedScenarios.join(', ') || DASH}).` +
        (flagged.length > 0
          ? ` Left out because their games do not separate the bots: ${flagged.map((f) => `${f.scenarioId} (${f.flag})`).join(', ')}; see "Scenario flags".`
          : ''),
    });
  }
  if (d.scenarioFlags.length > 0 && d.ratedScenarios.length === 0) {
    out.push({
      kind: 'para',
      warn: true,
      text: 'WARNING: the global Elo is not estimable: every scenario with decided games is flagged, so these games carry no information about the strength of the bots.',
    });
  }
  if (d.ratingNote !== null) out.push({ kind: 'para', warn: true, text: `WARNING: ${d.ratingNote}` });
  if (d.ridgeWarning !== null) out.push({ kind: 'para', warn: true, text: `WARNING: ${d.ridgeWarning}` });
  if (d.anchor !== null) {
    out.push({ kind: 'para', text: `Anchor (Elo 1000): ${d.anchor}.` });
    if (d.anchorNote !== null) out.push({ kind: 'para', text: d.anchorNote });
    if (d.bots.find((b) => b.key === d.anchor)?.id !== RANDOM) {
      out.push({ kind: 'para', text: 'The Elo numbers of this report are not comparable with reports anchored on random.' });
    }
  }
  out.push(ratingTable(d));
  out.push({ kind: 'heading', text: 'Rating by scenario and side' }, sideRatingTable(d));
  out.push(...roleBlocks(d));
  out.push({ kind: 'heading', text: 'Head to head' }, pairTable(d), { kind: 'subheading', text: 'Per scenario and side' }, cellTable(d));
  const self = selfPlayTable(d);
  if (self) out.push({ kind: 'subheading', text: 'Self-play side balance' }, self);
  out.push({ kind: 'heading', text: 'Scenarios' }, scenarioTable(d), { kind: 'subheading', text: 'Scenario flags' }, flagTable(d));
  out.push(...r1Blocks(d));
  return searchBlocks(d, out);
}

const escMd = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function renderMarkdown(d: LeaderboardData): string {
  const lines: string[] = [];
  for (const b of blocks(d)) {
    switch (b.kind) {
      case 'title':
        lines.push(`# ${escMd(b.text)}`, '');
        break;
      case 'heading':
        lines.push(`## ${escMd(b.text)}`, '');
        break;
      case 'subheading':
        lines.push(`### ${escMd(b.text)}`, '');
        break;
      case 'para':
        lines.push(b.warn ? `> **${escMd(b.text)}**` : escMd(b.text), '');
        break;
      case 'table':
        lines.push(`| ${b.head.map(escMd).join(' | ')} |`, `| ${b.head.map(() => '---').join(' | ')} |`);
        for (const row of b.rows) lines.push(`| ${row.map(escMd).join(' | ')} |`);
        lines.push('');
        break;
    }
  }
  return lines.join('\n');
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);

const HTML_STYLE =
  'body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;line-height:1.4}' +
  'table{border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #bbb;padding:.25rem .6rem;text-align:left}' +
  'th{background:#eee}.warn{background:#fff3cd;border:2px solid #d39e00;padding:.6rem;font-weight:bold}';

/** A self-contained HTML page (no scripts); every dynamic string is escaped. */
export function renderHtml(d: LeaderboardData): string {
  const parts: string[] = [];
  for (const b of blocks(d)) {
    switch (b.kind) {
      case 'title':
        parts.push(`<h1>${escHtml(b.text)}</h1>`);
        break;
      case 'heading':
        parts.push(`<h2>${escHtml(b.text)}</h2>`);
        break;
      case 'subheading':
        parts.push(`<h3>${escHtml(b.text)}</h3>`);
        break;
      case 'para':
        parts.push(`<p${b.warn ? ' class="warn"' : ''}>${escHtml(b.text)}</p>`);
        break;
      case 'table':
        parts.push(
          '<table>',
          `<thead><tr>${b.head.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>`,
          `<tbody>${b.rows.map((row) => `<tr>${row.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>`,
          '</table>',
        );
        break;
    }
  }
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Leaderboard</title>\n<style>${HTML_STYLE}</style>\n</head>\n<body>\n${parts.join('\n')}\n</body>\n</html>\n`;
}
