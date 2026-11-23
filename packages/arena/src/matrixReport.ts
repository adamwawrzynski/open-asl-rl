import type { RecordSummary } from './record';
import { wilson } from './rating';

/**
 * The attacker-versus-defender matrix report (FIX-010): from game records, the win rate of each bot as attacker (row)
 * against each bot as defender (column) with Wilson 95% intervals, the same cells against a previous matrix, the
 * per-scenario attacker-versus-`pass` table, the failed and capped games and a replay check of the carried-over games.
 * Deterministic: no clock, no random numbers, and the output does not depend on the order of the records.
 *
 * Bots. A bot of the report is a NAME given by a label; a label lists the references (`ref1|ref2=Name`) of every
 * `id@paramsHash` that the name stands for, so the same bot under two parameter-hash generations (the vector changed
 * its size, FIX-007) is ONE row and column. Records of the previous matrix, the carried-over records and the played
 * ones are all labelled together, so cells match by name. The `version` of a bot spec is not part of its identity.
 *
 * Games. A game is identified, for pooling, by its scenario, seed, mirror flag and the NAMES of its two bots (the run
 * `key` holds the paramsHash and differs between generations). A carried-over game that was also played again is not
 * used: the played record counts and the two are compared (replay check). Duplicates of one game inside one input
 * collapse to one, with a warning.
 *
 * Counting rule (the same for the new and the previous records): every game of a cell is in its denominator. A capped
 * game, a record without a result, a draw and a game that has no record at all (`gamesPerScenario` given) are non-wins.
 */

/** A name for a bot: `refs` are bot ids, paramsHash prefixes or `id:hashprefix` (the most specific one wins per key). */
export interface LabelSpec {
  refs: string[];
  name: string;
}

/** The part of a record that the report reads: the summary plus the seed and the mirror flag (they identify a game). */
export type MatrixRecord = RecordSummary & { seed: string; mirror: boolean };

export interface MatrixInput {
  /** Records of the games played for this matrix. */
  fresh: MatrixRecord[];
  /** Records of games taken over from the previous matrix (same seeds, identical decisions); their cells are marked. */
  carried?: MatrixRecord[];
  /** Records of the previous matrix, for the old-versus-new comparison. */
  baseline?: MatrixRecord[];
}

export interface MatrixOptions {
  /** The scenarios of the matrix, in the order of the per-scenario table; records of other scenarios are ignored. */
  scenarios: readonly string[];
  /** The side id of the attacker of a scenario (`undefined` when unknown, which is an error for a record in `scenarios`). */
  attackerOf: (scenarioId: string) => string | undefined;
  /** Names and order of the bots: labelled bots come first, in this order; every label gets a row and a column. */
  labels?: LabelSpec[];
  /**
   * The games every pair of bots should hold per scenario. Fewer records mean failed games, which stay in the
   * denominator (a pair of bots with no record at all counts as all missing); more records are a warning.
   */
  gamesPerScenario?: number;
  /** The id of the passive bot of the per-scenario table (default `pass`). */
  passBotId?: string;
  /** Names of the attackers of the per-scenario table (default: every bot but the passive one). */
  perScenarioAttackers?: string[];
  title?: string;
  /** Where the records came from, as the caller names it (printed in the header). */
  inputs?: { fresh?: string[]; carried?: string[]; baseline?: string[] };
}

export interface MatrixBot {
  /** The name: the row and column heading and the key of the cells. */
  label: string;
  /** The distinct bot ids behind the name. */
  ids: string[];
  /** The `id@paramsHash` keys behind the name (none for a labelled bot that played no game). */
  keys: string[];
  paramsHashes: string[];
}

export type Carried = 'all' | 'some' | 'none';

export interface PairCell {
  /** Bot names. */
  attacker: string;
  defender: string;
  wins: number;
  /** The denominator: recorded games plus `missing`. */
  games: number;
  recorded: number;
  /** Games expected but without a record. */
  missing: number;
  capped: number;
  /** Records that are not capped and have no result. */
  noResult: number;
  draws: number;
  /** Whether the recorded games were taken over from the previous matrix (games played again count as played). */
  carried: Carried;
  p: number;
  lo: number;
  hi: number;
}

export interface ScenarioTally {
  wins: number;
  /** Recorded games plus the missing ones. */
  games: number;
  missing: number;
}

export interface PassTable {
  passLabel: string;
  /** Names of the attacker bots, in column order. */
  attackers: string[];
  rows: { scenario: string; now: Map<string, ScenarioTally>; before: Map<string, ScenarioTally> }[];
  total: { now: Map<string, ScenarioTally>; before: Map<string, ScenarioTally> };
}

export interface ReplayDiff {
  scenario: string;
  seed: string;
  mirror: boolean;
  attacker: string;
  defender: string;
  carried: string;
  played: string;
}

/** Carried-over games that were also played again, compared by outcome (winner side and bot, number of actions). */
export interface ReplayCheck {
  replayed: number;
  identical: number;
  different: ReplayDiff[];
}

export interface MatrixData {
  title: string;
  bots: PairBot[];
  cells: PairCell[];
  /** The cells of the previous matrix, counted by the same rule; null without a baseline. */
  previous: PairCell[] | null;
  passTable: PassTable | null;
  scenarios: string[];
  los: string[];
  rulesVersions: string[];
  /** Records of scenarios outside `scenarios`, left out. */
  ignored: number;
  /** Games used: played, carried over and not played again, and of the previous matrix. */
  counts: { fresh: number; carried: number; baseline: number };
  engineCommits: { fresh: string[]; carried: string[]; baseline: string[] };
  inputs: NonNullable<MatrixOptions['inputs']>;
  gamesPerCell: number | null;
  gamesPerScenario: number | null;
  /** Null without carried-over records. */
  replay: ReplayCheck | null;
  warnings: string[];
}

type PairBot = MatrixBot;

/**
 * `ref|ref=name,ref=name`: `,` separates labels, `|` the references of one bot; names may hold spaces but no commas.
 * Refuses an empty part, a repeated reference and a repeated name.
 */
export function parseLabels(s: string): LabelSpec[] {
  const out: LabelSpec[] = [];
  for (const part of s.split(',')) {
    const i = part.indexOf('=');
    const refs = (i < 0 ? '' : part.slice(0, i)).split('|').map((r) => r.trim());
    const name = i < 0 ? '' : part.slice(i + 1).trim();
    if (refs.some((r) => r === '') || name === '') {
      throw new Error(`malformed label "${part}": expected <ref>[|<ref>...]=<name>, a ref being a bot id, a paramsHash prefix or id:prefix`);
    }
    for (const r of refs) if (out.some((l) => l.refs.includes(r))) throw new Error(`duplicate label for "${r}"`);
    if (out.some((l) => l.name === name)) throw new Error(`duplicate label name "${name}"`);
    out.push({ refs, name });
  }
  return out;
}

const botKey = (id: string, hash: string): string => `${id}@${hash}`;

/** How specifically a reference names a bot: 0 not at all, 1 by id, 2 by hash prefix, 3 by id and hash prefix. */
function specificity(ref: string, id: string, hash: string): number {
  const colon = ref.indexOf(':');
  if (colon >= 0) return id === ref.slice(0, colon) && hash.startsWith(ref.slice(colon + 1)) ? 3 : 0;
  if (id === ref) return 1;
  return hash.startsWith(ref) ? 2 : 0;
}

interface Seen {
  id: string;
  paramsHash: string;
  inFresh: boolean;
  inCarried: boolean;
  inBaseline: boolean;
}

/** Gives every `id@paramsHash` of the records its name, and lists the bots (rows) of the report. */
function resolveBots(seen: Map<string, Seen>, labels: LabelSpec[]): { bots: MatrixBot[]; nameOf: Map<string, string> } {
  const specOf = (l: LabelSpec, s: Seen): number => Math.max(0, ...l.refs.map((r) => specificity(r, s.id, s.paramsHash)));
  const nameOf = new Map<string, string>();
  const matched = new Set<LabelSpec>();
  // A reference that is not a bot id but a hash prefix must name one bot id only (random and pass share a hash).
  for (const l of labels) {
    for (const r of l.refs) {
      const hits = [...seen].filter(([, s]) => specificity(r, s.id, s.paramsHash) > 0);
      const isId = !r.includes(':') && hits.length > 0 && hits.every(([, s]) => s.id === r);
      if (!isId && new Set(hits.map(([, s]) => s.id)).size > 1) {
        throw new Error(`ambiguous label "${r}": it names ${hits.map(([k]) => k).sort().join(', ')}; give the id too (id:prefix)`);
      }
    }
  }
  for (const [key, s] of seen) {
    let best = 0;
    let winners: LabelSpec[] = [];
    for (const l of labels) {
      const spec = specOf(l, s);
      if (spec === 0) continue;
      matched.add(l);
      if (spec > best) {
        best = spec;
        winners = [l];
      } else if (spec === best) winners.push(l);
    }
    if (winners.length > 1) throw new Error(`ambiguous labels ${winners.map((w) => `"${w.name}"`).join(' and ')} for ${key}: a bot has one name`);
    if (winners.length === 1) nameOf.set(key, (winners[0] as LabelSpec).name);
  }

  const bots: MatrixBot[] = [];
  for (const l of labels) {
    const keys = [...nameOf].filter(([, n]) => n === l.name).map(([k]) => k).sort();
    if (keys.length === 0) {
      if (matched.has(l)) continue; // every key it names has a more specific label
      const first = l.refs[0] as string;
      bots.push({ label: l.name, ids: [first.includes(':') ? first.slice(0, first.indexOf(':')) : first], keys: [], paramsHashes: [] });
      continue;
    }
    const ss = keys.map((k) => seen.get(k) as Seen);
    bots.push({ label: l.name, ids: [...new Set(ss.map((s) => s.id))].sort(), keys, paramsHashes: ss.map((s) => s.paramsHash) });
  }

  const unlabelled = [...seen].filter(([k]) => !nameOf.has(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const idCount = new Map<string, number>();
  for (const id of [...bots.flatMap((b) => b.ids), ...unlabelled.map(([, s]) => s.id)]) idCount.set(id, (idCount.get(id) ?? 0) + 1);
  for (const [key, s] of unlabelled) {
    const name = (idCount.get(s.id) ?? 0) > 1 ? `${s.id}@${s.paramsHash.slice(0, 8)}` : s.id;
    if (s.inCarried && !s.inFresh) {
      throw new Error(`the carried-over records hold the bot ${key}, which is neither played nor labelled: label it (an alias with the played bot) or leave the directory out`);
    }
    if (!s.inFresh && [...seen].some(([k, o]) => k !== key && o.id === s.id)) {
      throw new Error(`the previous matrix holds the bot ${key}, which is not played and not labelled although a bot of the same id exists: label it as an alias of the played bot (ref|ref=name)`);
    }
    nameOf.set(key, name);
    if (s.inFresh) bots.push({ label: name, ids: [s.id], keys: [key], paramsHashes: [s.paramsHash] });
  }
  const names = new Set<string>();
  for (const b of bots) {
    if (names.has(b.label)) throw new Error(`duplicate bot name "${b.label}": label the bots to tell them apart`);
    names.add(b.label);
  }
  return { bots, nameOf };
}

type Outcome = 'win' | 'loss' | 'capped' | 'noResult' | 'draw';

/** One game seen from the attacker's side, with the bots by name. */
interface Game {
  rec: MatrixRecord;
  /** Scenario, seed, mirror, attacker name, defender name. */
  lkey: string;
  attacker: string;
  defender: string;
  outcome: Outcome;
  /** `side (bot name)` of the winner, when there is one. */
  winner: string | null;
}

interface Seats {
  attackerKey: string;
  defenderKey: string;
  attackerSide: string;
  defenderSide: string;
}

/** The two bots of a record, attacker first. Throws when the attacker side is unknown or not among the sides. */
function seatsOf(r: MatrixRecord, attackerOf: MatrixOptions['attackerOf']): Seats {
  const side = attackerOf(r.scenarioId);
  if (side === undefined) throw new Error(`no attacker side known for scenario ${r.scenarioId} (record ${r.key})`);
  const sides = Object.keys(r.bots);
  const other = sides.filter((s) => s !== side);
  if (!(side in r.bots) || sides.length !== 2 || other.length !== 1) {
    throw new Error(`record ${r.key}: the attacker side "${side}" of ${r.scenarioId} is not one of its two sides (${sides.join(', ')})`);
  }
  const a = r.bots[side];
  const d = r.bots[other[0] as string];
  if (!a || !d) throw new Error(`record ${r.key}: a side has no bot`);
  return { attackerKey: botKey(a.id, a.paramsHash), defenderKey: botKey(d.id, d.paramsHash), attackerSide: side, defenderSide: other[0] as string };
}

const SEP = '\u0000';
const pair = (a: string, d: string): string => `${a}${SEP}${d}`;

function toGame(r: MatrixRecord, s: Seats, nameOf: Map<string, string>): Game {
  const attacker = nameOf.get(s.attackerKey) as string;
  const defender = nameOf.get(s.defenderKey) as string;
  let outcome: Outcome;
  let winner: string | null = null;
  if (r.capped) outcome = 'capped';
  else if (r.result === null) outcome = 'noResult';
  else if (r.result.winner === null) outcome = 'draw';
  else if (r.result.winner === s.attackerSide) {
    outcome = 'win';
    winner = `${s.attackerSide} (${attacker})`;
  } else if (r.result.winner === s.defenderSide) {
    outcome = 'loss';
    winner = `${s.defenderSide} (${defender})`;
  } else throw new Error(`record ${r.key} has a winner "${r.result.winner}" that is not one of its sides`);
  return { rec: r, lkey: [r.scenarioId, r.seed, r.mirror, attacker, defender].join(SEP), attacker, defender, outcome, winner };
}

/** The first game of each logical key, in the order of the record keys; `dropped` counts the others. */
function dedupe(games: Game[]): { games: Game[]; dropped: number } {
  const sorted = [...games].sort((a, b) => (a.rec.key < b.rec.key ? -1 : a.rec.key > b.rec.key ? 1 : 0));
  const seen = new Set<string>();
  const out: Game[] = [];
  for (const g of sorted) {
    if (seen.has(g.lkey)) continue;
    seen.add(g.lkey);
    out.push(g);
  }
  return { games: out, dropped: games.length - out.length };
}

interface Tally {
  wins: number;
  recorded: number;
  capped: number;
  noResult: number;
  draws: number;
  carried: number;
}

const newTally = (): Tally => ({ wins: 0, recorded: 0, capped: 0, noResult: 0, draws: 0, carried: 0 });

interface Counted {
  cells: Map<string, Tally>;
  /** `scenario \0 attacker \0 defender` */
  perScenario: Map<string, Tally>;
}

function count(games: { g: Game; carried: boolean }[]): Counted {
  const out: Counted = { cells: new Map(), perScenario: new Map() };
  for (const { g, carried } of games) {
    for (const [map, k] of [
      [out.cells, pair(g.attacker, g.defender)],
      [out.perScenario, `${g.rec.scenarioId}${SEP}${pair(g.attacker, g.defender)}`],
    ] as const) {
      let t = map.get(k);
      if (!t) map.set(k, (t = newTally()));
      t.recorded++;
      if (g.outcome === 'win') t.wins++;
      else if (g.outcome === 'capped') t.capped++;
      else if (g.outcome === 'noResult') t.noResult++;
      else if (g.outcome === 'draw') t.draws++;
      if (carried) t.carried++;
    }
  }
  return out;
}

function toCell(attacker: string, defender: string, t: Tally, expected: number | null): PairCell {
  const missing = expected === null ? 0 : Math.max(0, expected - t.recorded);
  const games = t.recorded + missing;
  const w = wilson(t.wins, games);
  return {
    attacker,
    defender,
    wins: t.wins,
    games,
    recorded: t.recorded,
    missing,
    capped: t.capped,
    noResult: t.noResult,
    draws: t.draws,
    carried: t.carried === 0 ? 'none' : t.carried === t.recorded ? 'all' : 'some',
    p: w.p,
    lo: w.lo,
    hi: w.hi,
  };
}

/** Throws when the records are of more than one LOS mode, or one scenario has more than one rules version. */
function assertSingleMode(records: MatrixRecord[]): { los: string[]; rulesVersions: string[] } {
  const los = new Set(records.map((r) => r.los));
  const byScenario = new Map<string, Set<string>>();
  for (const r of records) {
    const versions = byScenario.get(r.scenarioId) ?? new Set<string>();
    versions.add(r.rulesVersion);
    byScenario.set(r.scenarioId, versions);
  }
  const changed = [...byScenario].filter(([, v]) => v.size > 1);
  if (los.size > 1 || changed.length > 0) {
    const rules = new Set(changed.flatMap(([, v]) => [...v]));
    throw new Error(
      `mixed modes: los {${[...los].sort().join(', ')}}, rulesVersion {${[...rules].sort().join(', ')}}` +
        (changed.length > 0 ? ` (several per scenario: ${changed.map(([id]) => id).sort().join(', ')})` : '') +
        '; a matrix report refuses records of different LOS modes or rules versions',
    );
  }
  return { los: [...los].sort(), rulesVersions: [...new Set(records.map((r) => r.rulesVersion))].sort() };
}

const sortedUnique = (xs: (string | null | undefined)[]): string[] => [...new Set(xs.map((x) => x ?? 'unknown'))].sort();

const describeGame = (g: Game): string => (g.outcome === 'win' || g.outcome === 'loss' ? `won by ${g.winner}` : g.outcome === 'capped' ? 'capped' : g.outcome === 'draw' ? 'draw' : 'no result') + `, ${g.rec.steps} actions`;
const sameDecisions = (a: Game, b: Game): boolean => a.outcome === b.outcome && a.winner === b.winner && a.rec.steps === b.rec.steps;

export function buildMatrix(input: MatrixInput, opts: MatrixOptions): MatrixData {
  const inScope = new Set(opts.scenarios);
  const keep = (rs: MatrixRecord[] | undefined): MatrixRecord[] => (rs ?? []).filter((r) => inScope.has(r.scenarioId));
  const ignored = [input.fresh, input.carried ?? [], input.baseline ?? []].reduce((n, rs) => n + rs.filter((r) => !inScope.has(r.scenarioId)).length, 0);
  const fresh = keep(input.fresh);
  const carried = keep(input.carried);
  const baseline = keep(input.baseline);
  if (fresh.length + carried.length === 0) throw new Error('no records for the scenarios of the matrix');
  const { los, rulesVersions } = assertSingleMode([...fresh, ...carried, ...baseline]);

  const seatsOfAll = (rs: MatrixRecord[]): { r: MatrixRecord; s: Seats }[] => rs.map((r) => ({ r, s: seatsOf(r, opts.attackerOf) }));
  const sFresh = seatsOfAll(fresh);
  const sCarried = seatsOfAll(carried);
  const sBaseline = seatsOfAll(baseline);

  const seen = new Map<string, Seen>();
  const note = (list: { r: MatrixRecord }[], flag: 'inFresh' | 'inCarried' | 'inBaseline'): void => {
    for (const { r } of list) {
      for (const b of Object.values(r.bots)) {
        const key = botKey(b.id, b.paramsHash);
        const s = seen.get(key) ?? { id: b.id, paramsHash: b.paramsHash, inFresh: false, inCarried: false, inBaseline: false };
        s[flag] = true;
        seen.set(key, s);
      }
    }
  };
  note(sFresh, 'inFresh');
  note(sCarried, 'inCarried');
  note(sBaseline, 'inBaseline');
  const { bots, nameOf } = resolveBots(seen, opts.labels ?? []);
  const rowNames = new Set(bots.map((b) => b.label));
  const gamesOf = (list: { r: MatrixRecord; s: Seats }[]): Game[] => list.map(({ r, s }) => toGame(r, s, nameOf)).filter((g) => rowNames.has(g.attacker) && rowNames.has(g.defender));

  const warnings: string[] = [];
  const dFresh = dedupe(gamesOf(sFresh));
  const dCarried = dedupe(gamesOf(sCarried));
  const dBaseline = dedupe(gamesOf(sBaseline));
  for (const [what, d] of [['played', dFresh], ['carried-over', dCarried], ['previous-matrix', dBaseline]] as const) {
    if (d.dropped > 0) warnings.push(`${d.dropped} ${what} records repeat a game (same scenario, seed, mirror flag and bot names) and were counted once.`);
  }

  // Carried games that were played again: the played record counts, the two are compared.
  const played = new Map(dFresh.games.map((g) => [g.lkey, g]));
  const replay: ReplayCheck | null = carried.length > 0 ? { replayed: 0, identical: 0, different: [] } : null;
  const usedCarried: Game[] = [];
  for (const g of dCarried.games) {
    const p = played.get(g.lkey);
    if (!p) {
      usedCarried.push(g);
      continue;
    }
    (replay as ReplayCheck).replayed++;
    if (sameDecisions(g, p)) (replay as ReplayCheck).identical++;
    else (replay as ReplayCheck).different.push({ scenario: g.rec.scenarioId, seed: g.rec.seed, mirror: g.rec.mirror, attacker: g.attacker, defender: g.defender, carried: describeGame(g), played: describeGame(p) });
  }
  if (replay && replay.different.length > 0) {
    warnings.unshift(`REPLAY MISMATCH: ${replay.different.length} of ${replay.replayed} carried-over games that were played again differ from the carried records (see "Replay check of carried cells"); the carried cells may not be comparable.`);
  }

  const now = count([...dFresh.games.map((g) => ({ g, carried: false })), ...usedCarried.map((g) => ({ g, carried: true }))]);
  const before = dBaseline.games.length > 0 ? count(dBaseline.games.map((g) => ({ g, carried: false }))) : null;

  const gps = opts.gamesPerScenario ?? null;
  const expected = gps === null ? null : gps * opts.scenarios.length;
  const order = new Map(bots.map((b, i) => [b.label, i]));
  const byOrder = (a: PairCell, b: PairCell): number => (order.get(a.attacker) ?? 1e9) - (order.get(b.attacker) ?? 1e9) || (order.get(a.defender) ?? 1e9) - (order.get(b.defender) ?? 1e9);
  // Only the current matrix is padded with empty cells: a pair that the previous matrix never played is not missing games there.
  const cellsOf = (c: Counted, pad: boolean): PairCell[] => {
    const out: PairCell[] = [];
    for (const [k, t] of c.cells) {
      const [a, d] = k.split(SEP) as [string, string];
      out.push(toCell(a, d, t, expected));
    }
    if (pad && expected !== null) {
      for (const a of bots) for (const d of bots) if (!c.cells.has(pair(a.label, d.label))) out.push(toCell(a.label, d.label, newTally(), expected));
    }
    return out.sort(byOrder);
  };
  const cells = cellsOf(now, true);
  const previous = before ? cellsOf(before, false) : null;

  if (expected !== null) {
    const incomplete = cells.filter((c) => c.missing > 0);
    if (incomplete.length > 0) {
      const empty = incomplete.filter((c) => c.recorded === 0).length;
      warnings.push(
        `INCOMPLETE: ${incomplete.length} of ${cells.length} cells hold fewer than the expected ${expected} games (${incomplete.reduce((s, c) => s + c.missing, 0)} games missing, ${empty} cells without any record); the missing games count as failed, in the denominators.`,
      );
    }
  }
  const over = cells.filter((c) => expected !== null && c.recorded > expected);
  if (over.length > 0) {
    warnings.push(`OVER-FULL: ${over.length} cells hold more than the expected ${expected} games (${over.slice(0, 5).map((c) => `${c.attacker} vs ${c.defender}: ${c.recorded}`).join(', ')}${over.length > 5 ? ', ...' : ''}); check that the input directories are the right ones.`);
  }

  const data: MatrixData = {
    title: opts.title ?? 'Attacker x defender matrix',
    bots,
    cells,
    previous,
    passTable: null,
    scenarios: [...opts.scenarios],
    los,
    rulesVersions,
    ignored,
    counts: { fresh: dFresh.games.length, carried: usedCarried.length, baseline: dBaseline.games.length },
    engineCommits: {
      fresh: sortedUnique(fresh.map((r) => r.run.engineCommit)),
      carried: sortedUnique(carried.map((r) => r.run.engineCommit)),
      baseline: sortedUnique(baseline.map((r) => r.run.engineCommit)),
    },
    inputs: opts.inputs ?? {},
    gamesPerCell: expected,
    gamesPerScenario: gps,
    replay,
    warnings,
  };
  data.passTable = buildPassTable(data, now, before, opts);
  return data;
}

function buildPassTable(data: MatrixData, now: Counted, before: Counted | null, opts: MatrixOptions): PassTable | null {
  const passId = opts.passBotId ?? 'pass';
  const passBots = data.bots.filter((b) => b.ids.includes(passId));
  if (passBots.length === 0) return null;
  if (passBots.length > 1) throw new Error(`several bots have the id "${passId}": ${passBots.map((b) => b.label).join(', ')}; the per-scenario table needs one`);
  const pass = passBots[0] as MatrixBot;
  let attackers: MatrixBot[];
  if (opts.perScenarioAttackers) {
    attackers = opts.perScenarioAttackers.map((l) => {
      const b = data.bots.find((x) => x.label === l);
      if (!b) throw new Error(`unknown attacker "${l}" for the per-scenario table (known: ${data.bots.map((x) => x.label).join(', ')})`);
      return b;
    });
  } else {
    attackers = data.bots.filter((b) => b !== pass);
  }
  const gps = data.gamesPerScenario;
  const tallyOf = (c: Counted | null, scenarios: readonly string[], attacker: string): ScenarioTally | null => {
    if (!c) return null;
    let wins = 0;
    let games = 0;
    let missing = 0;
    for (const s of scenarios) {
      const t = c.perScenario.get(`${s}${SEP}${pair(attacker, pass.label)}`);
      const rec = t?.recorded ?? 0;
      const m = gps === null ? 0 : Math.max(0, gps - rec);
      wins += t?.wins ?? 0;
      games += rec + m;
      missing += m;
    }
    return games > 0 ? { wins, games, missing } : null;
  };
  const row = (scenarios: readonly string[]): { now: Map<string, ScenarioTally>; before: Map<string, ScenarioTally> } => {
    const n = new Map<string, ScenarioTally>();
    const b = new Map<string, ScenarioTally>();
    for (const a of attackers) {
      const tn = tallyOf(now, scenarios, a.label);
      if (tn) n.set(a.label, tn);
      const tb = tallyOf(before, scenarios, a.label);
      // A previous cell that holds no record at all is not a number to show beside the new one.
      if (tb && tb.missing < tb.games) b.set(a.label, tb);
    }
    return { now: n, before: b };
  };
  return {
    passLabel: pass.label,
    attackers: attackers.map((a) => a.label),
    rows: data.scenarios.map((scenario) => ({ scenario, ...row([scenario]) })),
    total: row(data.scenarios),
  };
}

export function cellOf(data: MatrixData, attackerLabel: string, defenderLabel: string): PairCell | undefined {
  return data.cells.find((c) => c.attacker === attackerLabel && c.defender === defenderLabel && (c.recorded > 0 || data.gamesPerCell !== null));
}

const pct = (x: number): string => (100 * x).toFixed(1);
const cellText = (c: PairCell): string => (c.recorded === 0 ? 'no games' : `${pct(c.p)}% (${pct(c.lo)}-${pct(c.hi)}) n=${c.games}`) + (c.missing > 0 ? ` (${c.missing} missing)` : '');
const markOf = (c: Carried): string => (c === 'all' ? ' †' : c === 'some' ? ' ‡' : '');
const row = (cells: (string | number)[]): string => `| ${cells.join(' | ')} |`;
const table = (head: string[], rows: (string | number)[][]): string[] => [row(head), row(head.map(() => '---')), ...rows.map(row)];

function signed(x: number): string {
  const s = (100 * x).toFixed(1);
  if (Number(s) === 0) return '0.0';
  return x > 0 ? `+${s}` : s;
}

const failedOf = (c: PairCell): number => c.missing + c.noResult;

export function renderMatrixMarkdown(d: MatrixData): string {
  const cell = new Map(d.cells.map((c) => [pair(c.attacker, c.defender), c]));
  const out: string[] = [];
  out.push(`# ${d.title}`, '');
  out.push(
    'Cell = win rate of the **attacker** (row) against the **defender** (column), Wilson 95% interval in brackets, `n` = games of the cell. ' +
      'The attacker side of a scenario is the side named by its first victory condition. Failed games, capped games, games without a result and draws ' +
      'are not wins and stay in the denominators; nothing is left out.',
    '',
  );
  const play = d.counts.fresh;
  out.push(`- Line of sight: ${d.los.join(', ')}. Scenarios: ${d.scenarios.length}. Rules versions: ${d.rulesVersions.length} (one per scenario ruleset; a report refuses any change inside a scenario).`);
  out.push(`- Games: ${play + d.counts.carried} in the matrix (${play} played now, ${d.counts.carried} carried over and not played again)${d.ignored > 0 ? `; ${d.ignored} records of other scenarios ignored` : ''}${d.gamesPerCell === null ? '' : `; ${d.gamesPerCell} expected per cell`}.`);
  out.push(`- Engine commits: played ${d.engineCommits.fresh.join(', ')}${d.replay ? `; carried over ${d.engineCommits.carried.join(', ')}` : ''}${d.counts.baseline > 0 ? `; previous matrix ${d.engineCommits.baseline.join(', ')}` : ''}.`);
  const inp = (name: string, xs: string[] | undefined): string[] => (xs && xs.length > 0 ? [`${name}: ${xs.map((x) => `\`${x}\``).join(', ')}`] : []);
  const inputs = [...inp('played', d.inputs.fresh), ...inp('carried over', d.inputs.carried), ...inp('previous matrix', d.inputs.baseline)];
  if (inputs.length > 0) out.push(`- Records: ${inputs.join('; ')}.`);
  if (d.replay) out.push(`- Replay check: ${d.replay.replayed} carried-over games were played again, ${d.replay.identical} identical, ${d.replay.different.length} different.`);
  out.push('');
  if (d.warnings.length > 0) {
    out.push('**Warnings**', '', ...d.warnings.map((w) => `- ${w}`), '');
  }

  out.push('## Win-rate matrix', '');
  const rows = d.bots.map((a) => {
    let wins = 0;
    let games = 0;
    const cells = d.bots.map((def) => {
      const c = cell.get(pair(a.label, def.label));
      if (!c || (c.recorded === 0 && c.missing === 0)) return 'no games';
      if (a.label !== def.label) {
        wins += c.wins;
        games += c.games;
      }
      return cellText(c) + markOf(c.carried);
    });
    return [`**${a.label}**`, ...cells, games > 0 ? `${pct(wins / games)}% n=${games}` : 'no games'];
  });
  out.push(...table(['attacker \\ defender', ...d.bots.map((b) => b.label), 'vs others (pooled)'], rows), '');
  const legend: string[] = [];
  if (d.cells.some((c) => c.carried === 'all')) legend.push('† carried over from the previous matrix (same seeds, identical decisions), not played again');
  if (d.cells.some((c) => c.carried === 'some')) legend.push('‡ partly carried over, partly played');
  legend.push('The diagonal is a bot against itself; "vs others" pools the row without the diagonal');
  if (d.cells.some((c) => c.missing > 0)) legend.push('"(N missing)" = N expected games without a record, counted as failed in the denominator');
  out.push(`${legend.join('; ')}.`, '');
  out.push('Bots (a name is one bot under every parameter hash listed; the `version` of a bot is not part of its identity):', '');
  out.push(...table(['name', 'bot id', 'paramsHash'], d.bots.map((b) => [b.label, b.ids.map((i) => `\`${i}\``).join(', '), b.paramsHashes.length === 0 ? '(no games)' : b.paramsHashes.map((h) => `\`${h.slice(0, 8)}\``).join(', ')])), '');

  if (d.previous) {
    const prev = new Map(d.previous.map((c) => [pair(c.attacker, c.defender), c]));
    out.push('## Change against the previous matrix', '');
    const have = d.cells.filter((c) => c.recorded > 0);
    const both = have.filter((c) => (prev.get(pair(c.attacker, c.defender))?.recorded ?? 0) > 0);
    out.push(
      ...table(
        ['attacker', 'defender', 'previous', 'now', 'change (pp)', 'carried over'],
        both.map((c) => {
          const o = prev.get(pair(c.attacker, c.defender)) as PairCell;
          return [c.attacker, c.defender, cellText(o), cellText(c), signed(c.p - o.p), c.carried === 'all' ? 'yes' : c.carried === 'some' ? 'partly' : 'no'];
        }),
      ),
      '',
    );
    const without = have.length - both.length;
    out.push(without === 0 ? 'Every cell has a previous value.' : `Cells without a previous value (a bot that was not in the previous matrix), left out of this table: ${without}.`, '');
  }

  if (d.passTable) {
    const p = d.passTable;
    out.push(`## Attacker versus ${p.passLabel}, per scenario`, '');
    out.push('Attacker wins / games (the earlier numbers of the previous matrix in brackets where it has them); "(N missing)" = expected games without a record, in the denominator.', '');
    const text = (n: Map<string, ScenarioTally>, b: Map<string, ScenarioTally>, key: string): string => {
      const t = n.get(key);
      if (!t) return 'no games';
      const o = b.get(key);
      return `${t.wins}/${t.games}${t.missing > 0 ? ` (${t.missing} missing)` : ''}${o ? ` (was ${o.wins}/${o.games}${o.missing > 0 ? `, ${o.missing} missing` : ''})` : ''}`;
    };
    out.push(
      ...table(
        ['scenario', ...p.attackers],
        [...p.rows.map((r) => [r.scenario, ...p.attackers.map((k) => text(r.now, r.before, k))]), ['all', ...p.attackers.map((k) => text(p.total.now, p.total.before, k))]],
      ),
      '',
    );
  }

  if (d.replay) {
    out.push('## Replay check of carried cells', '');
    out.push(
      `Carried-over records whose game (scenario, seed, mirror flag, bots by name) was also played again for this matrix: the played record counts, the two are compared by winner (side and bot) and number of actions. ` +
        `Games replayed: ${d.replay.replayed}; identical: ${d.replay.identical}; different: ${d.replay.different.length}.`,
      '',
    );
    if (d.replay.different.length > 0) {
      out.push(...table(['scenario', 'seed', 'mirror', 'attacker', 'defender', 'carried', 'played'], d.replay.different.slice(0, 10).map((x) => [x.scenario, x.seed, x.mirror ? 'yes' : 'no', x.attacker, x.defender, x.carried, x.played])), '');
      if (d.replay.different.length > 10) out.push(`(${d.replay.different.length - 10} more differing games not listed)`, '');
    } else if (d.replay.replayed === 0) {
      out.push('No carried-over game was played again, so there is nothing to compare.', '');
    }
  }

  out.push('## Failed and capped games', '');
  const bad = d.cells.filter((c) => failedOf(c) > 0 || c.capped > 0);
  const total = d.cells.reduce((s, c) => ({ games: s.games + c.games, wins: s.wins + c.wins, failed: s.failed + failedOf(c), capped: s.capped + c.capped, draws: s.draws + c.draws }), { games: 0, wins: 0, failed: 0, capped: 0, draws: 0 });
  out.push('Failed = a game without a record or with a record that has no result; capped = stopped at the step limit. Both count as non-wins in the denominators.', '');
  if (bad.length === 0) out.push('No failed and no capped game in any cell.', '');
  else out.push(...table(['attacker', 'defender', 'failed', 'capped'], bad.map((c) => [c.attacker, c.defender, failedOf(c), c.capped])), '');
  out.push(`Total: ${total.games} games, ${total.wins} wins, ${total.failed} failed, ${total.capped} capped (${total.draws} draws); all in the denominators.`);
  if (d.previous) {
    const t = d.previous.reduce((s, c) => ({ games: s.games + c.games, failed: s.failed + failedOf(c), capped: s.capped + c.capped }), { games: 0, failed: 0, capped: 0 });
    out.push('', `Previous matrix, counted the same way: ${t.games} games, ${t.failed} failed, ${t.capped} capped.`);
  }
  out.push('');
  return out.join('\n');
}
