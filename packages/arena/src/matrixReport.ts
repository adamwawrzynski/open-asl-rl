import type { RecordSummary } from './record';
import { wilson } from './rating';

/**
 * The attacker-versus-defender matrix report (FIX-010): from game records, the win rate of each bot as attacker (row)
 * against each bot as defender (column) with Wilson 95% intervals, the same cells against a previous matrix, the
 * per-scenario attacker-versus-`pass` table and the failed and capped games. Deterministic: no clock, no random numbers,
 * and the output does not depend on the order of the records.
 *
 * Counting rule (the same for the new and the previous records): every game of a cell is in its denominator. A capped
 * game, a record without a result, a draw and a game that has no record at all (`gamesPerCell` given) are non-wins.
 */

/** A name for a bot: `ref` is a bot id, a prefix of a `paramsHash`, or `id:hashprefix` (the most specific wins). */
export interface LabelSpec {
  ref: string;
  name: string;
}

export interface MatrixInput {
  /** Records of the games played for this matrix. */
  fresh: RecordSummary[];
  /** Records of games taken over from the previous matrix (same seeds, identical decisions); their cells are marked. */
  carried?: RecordSummary[];
  /** Records of the previous matrix, for the old-versus-new comparison. */
  baseline?: RecordSummary[];
}

export interface MatrixOptions {
  /** The scenarios of the matrix, in the order of the per-scenario table; records of other scenarios are ignored. */
  scenarios: readonly string[];
  /** The side id of the attacker of a scenario (`undefined` when unknown, which is an error for a record in `scenarios`). */
  attackerOf: (scenarioId: string) => string | undefined;
  /** Names and order of the bots: labelled bots come first, in this order; every label gets a row and a column. */
  labels?: LabelSpec[];
  /** The games every non-empty cell should hold; fewer records mean failed games, which stay in the denominator. */
  gamesPerCell?: number;
  /** The id of the passive bot of the per-scenario table (default `pass`). */
  passBotId?: string;
  /** Labels of the attackers of the per-scenario table (default: every bot but the passive one). */
  perScenarioAttackers?: string[];
  title?: string;
  /** Where the records came from, as the caller names it (printed in the header). */
  inputs?: { fresh?: string[]; carried?: string[]; baseline?: string[] };
}

export interface MatrixBot {
  /** `id@paramsHash`: the identity of a bot (empty hash for a labelled bot that played no game). */
  key: string;
  id: string;
  paramsHash: string;
  label: string;
}

export type Carried = 'all' | 'some' | 'none';

export interface PairCell {
  /** Bot keys. */
  attacker: string;
  defender: string;
  wins: number;
  /** The denominator: recorded games plus `missing`. */
  games: number;
  recorded: number;
  /** Games expected (`gamesPerCell`) but without a record. */
  missing: number;
  capped: number;
  /** Records that are not capped and have no result. */
  noResult: number;
  draws: number;
  carried: Carried;
  p: number;
  lo: number;
  hi: number;
}

export interface ScenarioTally {
  wins: number;
  games: number;
}

export interface PassTable {
  passLabel: string;
  /** Keys of the attacker bots, in column order. */
  attackers: string[];
  rows: { scenario: string; now: Map<string, ScenarioTally>; before: Map<string, ScenarioTally> }[];
  total: { now: Map<string, ScenarioTally>; before: Map<string, ScenarioTally> };
}

export interface MatrixData {
  title: string;
  bots: MatrixBot[];
  cells: PairCell[];
  /** The cells of the previous matrix, counted by the same rule; null without a baseline. */
  previous: PairCell[] | null;
  passTable: PassTable | null;
  scenarios: string[];
  los: string[];
  rulesVersions: string[];
  /** Records of scenarios outside `scenarios`, left out. */
  ignored: number;
  counts: { fresh: number; carried: number; baseline: number };
  engineCommits: { fresh: string[]; carried: string[]; baseline: string[] };
  inputs: NonNullable<MatrixOptions['inputs']>;
  gamesPerCell: number | null;
}

/** `ref=name,ref=name`: names may hold spaces but no commas. Refuses an empty part, a repeated ref and a repeated name. */
export function parseLabels(s: string): LabelSpec[] {
  const out: LabelSpec[] = [];
  for (const part of s.split(',')) {
    const i = part.indexOf('=');
    const ref = i < 0 ? '' : part.slice(0, i).trim();
    const name = i < 0 ? '' : part.slice(i + 1).trim();
    if (ref === '' || name === '') throw new Error(`malformed label "${part}": expected <bot id, paramsHash prefix or id:prefix>=<name>`);
    if (out.some((l) => l.ref === ref)) throw new Error(`duplicate label for "${ref}"`);
    if (out.some((l) => l.name === name)) throw new Error(`duplicate label name "${name}"`);
    out.push({ ref, name });
  }
  return out;
}

const botKey = (id: string, hash: string): string => `${id}@${hash}`;

/** How specifically a label reference names a bot: 0 not at all, 1 by id, 2 by hash prefix, 3 by id and hash prefix. */
function specificity(ref: string, id: string, hash: string): number {
  const colon = ref.indexOf(':');
  if (colon >= 0) return id === ref.slice(0, colon) && hash.startsWith(ref.slice(colon + 1)) ? 3 : 0;
  if (id === ref) return 1;
  return hash.startsWith(ref) ? 2 : 0;
}

interface Seen {
  id: string;
  paramsHash: string;
}

function resolveBots(seen: Map<string, Seen>, labels: LabelSpec[]): MatrixBot[] {
  const chosen = new Map<string, { spec: number; label: LabelSpec }>();
  const matched = new Set<string>();
  for (const label of labels) {
    const hits = [...seen].filter(([, b]) => specificity(label.ref, b.id, b.paramsHash) > 0);
    const idWide = !label.ref.includes(':') && hits.length > 0 && hits.every(([, b]) => b.id === label.ref);
    if (!idWide && hits.length > 1) {
      throw new Error(`ambiguous label "${label.ref}": it names ${hits.map(([k]) => k).join(', ')}; give the id too (id:prefix)`);
    }
    for (const [key, b] of hits) {
      matched.add(label.ref);
      const spec = specificity(label.ref, b.id, b.paramsHash);
      const held = chosen.get(key);
      if (!held || spec > held.spec) chosen.set(key, { spec, label });
      else if (spec === held.spec) throw new Error(`ambiguous labels "${held.label.ref}" and "${label.ref}" for ${key}`);
    }
  }
  const taken = new Map<string, string>(); // label name -> bot key
  const bots: MatrixBot[] = [];
  for (const label of labels) {
    const keys = [...chosen].filter(([, c]) => c.label === label).map(([k]) => k).sort();
    if (keys.length > 1) throw new Error(`ambiguous label "${label.ref}": it names ${keys.join(', ')}`);
    if (keys.length === 1) {
      const b = seen.get(keys[0] as string) as Seen;
      bots.push({ key: keys[0] as string, id: b.id, paramsHash: b.paramsHash, label: label.name });
      taken.set(label.name, keys[0] as string);
    } else if (!matched.has(label.ref)) {
      const id = label.ref.includes(':') ? label.ref.slice(0, label.ref.indexOf(':')) : label.ref;
      bots.push({ key: botKey(id, ''), id, paramsHash: '', label: label.name });
    }
  }
  const rest = [...seen].filter(([k]) => !chosen.has(k)).sort(([, a], [, b]) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.paramsHash < b.paramsHash ? -1 : a.paramsHash > b.paramsHash ? 1 : 0));
  const idCount = new Map<string, number>();
  for (const b of [...bots.map((x) => x.id), ...rest.map(([, x]) => x.id)]) idCount.set(b, (idCount.get(b) ?? 0) + 1);
  for (const [key, b] of rest) {
    bots.push({ key, id: b.id, paramsHash: b.paramsHash, label: (idCount.get(b.id) ?? 0) > 1 ? `${b.id}@${b.paramsHash.slice(0, 8)}` : b.id });
  }
  const names = new Set<string>();
  for (const b of bots) {
    if (names.has(b.label)) throw new Error(`duplicate bot name "${b.label}": label the bots to tell them apart`);
    names.add(b.label);
  }
  return bots;
}

/** One game seen from the attacker's side. */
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
  /** `scenario \0 attacker key \0 defender key` */
  perScenario: Map<string, Tally>;
}

const pair = (a: string, d: string): string => `${a}\u0000${d}`;

/** The two bot keys of a record, attacker first. Throws when the attacker side is unknown or not among the sides. */
function seatsOf(r: RecordSummary, attackerOf: MatrixOptions['attackerOf']): { attacker: Seen; defender: Seen; attackerSide: string } {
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
  return { attacker: { id: a.id, paramsHash: a.paramsHash }, defender: { id: d.id, paramsHash: d.paramsHash }, attackerSide: side };
}

function count(records: { rec: RecordSummary; carried: boolean }[], attackerOf: MatrixOptions['attackerOf']): Counted {
  const out: Counted = { cells: new Map(), perScenario: new Map() };
  for (const { rec, carried } of records) {
    const { attacker, defender, attackerSide } = seatsOf(rec, attackerOf);
    const a = botKey(attacker.id, attacker.paramsHash);
    const d = botKey(defender.id, defender.paramsHash);
    let outcome: 'win' | 'loss' | 'capped' | 'noResult' | 'draw';
    if (rec.capped) outcome = 'capped';
    else if (rec.result === null) outcome = 'noResult';
    else if (rec.result.winner === null) outcome = 'draw';
    else if (rec.result.winner === attackerSide) outcome = 'win';
    else if (rec.result.winner in rec.bots) outcome = 'loss';
    else throw new Error(`record ${rec.key} has a winner "${rec.result.winner}" that is not one of its sides`);
    for (const t of [out.cells, out.perScenario] as const) {
      const k = t === out.cells ? pair(a, d) : `${rec.scenarioId}\u0000${pair(a, d)}`;
      let tally = t.get(k);
      if (!tally) t.set(k, (tally = newTally()));
      tally.recorded++;
      if (outcome === 'win') tally.wins++;
      else if (outcome === 'capped') tally.capped++;
      else if (outcome === 'noResult') tally.noResult++;
      else if (outcome === 'draw') tally.draws++;
      if (carried) tally.carried++;
    }
  }
  return out;
}

function toCell(key: string, t: Tally, gamesPerCell: number | undefined): PairCell {
  const [attacker, defender] = key.split('\u0000') as [string, string];
  const missing = gamesPerCell === undefined ? 0 : Math.max(0, gamesPerCell - t.recorded);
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
function assertSingleMode(records: RecordSummary[]): { los: string[]; rulesVersions: string[] } {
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

/** The records once each (by key), in a fixed order; `skip` holds keys already taken by an earlier input. */
function distinct(records: RecordSummary[], skip: Set<string> = new Set()): RecordSummary[] {
  const seen = new Set(skip);
  const out: RecordSummary[] = [];
  for (const r of [...records].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    out.push(r);
  }
  return out;
}

export function buildMatrix(input: MatrixInput, opts: MatrixOptions): MatrixData {
  const inScope = new Set(opts.scenarios);
  const keep = (rs: RecordSummary[] | undefined): RecordSummary[] => (rs ?? []).filter((r) => inScope.has(r.scenarioId));
  const ignored = [input.fresh, input.carried ?? [], input.baseline ?? []].reduce((n, rs) => n + rs.filter((r) => !inScope.has(r.scenarioId)).length, 0);
  const fresh = distinct(keep(input.fresh));
  const carried = distinct(keep(input.carried), new Set(fresh.map((r) => r.key)));
  const baseline = distinct(keep(input.baseline));
  if (fresh.length + carried.length === 0) throw new Error('no records for the scenarios of the matrix');
  const { los, rulesVersions } = assertSingleMode([...fresh, ...carried, ...baseline]);

  const now = count([...fresh.map((rec) => ({ rec, carried: false })), ...carried.map((rec) => ({ rec, carried: true }))], opts.attackerOf);
  const before = baseline.length > 0 ? count(baseline.map((rec) => ({ rec, carried: false })), opts.attackerOf) : null;

  const seen = new Map<string, Seen>();
  for (const r of [...fresh, ...carried]) {
    for (const b of Object.values(r.bots)) seen.set(botKey(b.id, b.paramsHash), { id: b.id, paramsHash: b.paramsHash });
  }
  const bots = resolveBots(seen, opts.labels ?? []);
  const order = new Map(bots.map((b, i) => [b.key, i]));
  const byOrder = (a: PairCell, b: PairCell): number => (order.get(a.attacker) ?? 1e9) - (order.get(b.attacker) ?? 1e9) || (order.get(a.defender) ?? 1e9) - (order.get(b.defender) ?? 1e9);
  const cellsOf = (c: Counted): PairCell[] => [...c.cells].map(([k, t]) => toCell(k, t, opts.gamesPerCell)).sort(byOrder);

  const data: MatrixData = {
    title: opts.title ?? 'Attacker x defender matrix',
    bots,
    cells: cellsOf(now),
    previous: before ? cellsOf(before) : null,
    passTable: null,
    scenarios: [...opts.scenarios],
    los,
    rulesVersions,
    ignored,
    counts: { fresh: fresh.length, carried: carried.length, baseline: baseline.length },
    engineCommits: {
      fresh: sortedUnique(fresh.map((r) => r.run.engineCommit)),
      carried: sortedUnique(carried.map((r) => r.run.engineCommit)),
      baseline: sortedUnique(baseline.map((r) => r.run.engineCommit)),
    },
    inputs: opts.inputs ?? {},
    gamesPerCell: opts.gamesPerCell ?? null,
  };
  data.passTable = buildPassTable(data, now, before, opts);
  return data;
}

function buildPassTable(data: MatrixData, now: Counted, before: Counted | null, opts: MatrixOptions): PassTable | null {
  const passId = opts.passBotId ?? 'pass';
  const passBots = data.bots.filter((b) => b.id === passId);
  if (passBots.length === 0) return null;
  if (passBots.length > 1) throw new Error(`several bots have the id "${passId}": ${passBots.map((b) => b.key).join(', ')}; the per-scenario table needs one`);
  const pass = passBots[0] as MatrixBot;
  let attackers: MatrixBot[];
  if (opts.perScenarioAttackers) {
    attackers = opts.perScenarioAttackers.map((l) => {
      const b = data.bots.find((x) => x.label === l);
      if (!b) throw new Error(`unknown attacker "${l}" for the per-scenario table (known: ${data.bots.map((x) => x.label).join(', ')})`);
      return b;
    });
  } else {
    attackers = data.bots.filter((b) => b.key !== pass.key);
  }
  const tallyOf = (c: Counted | null, scenarios: readonly string[], attacker: string): ScenarioTally | null => {
    if (!c) return null;
    let wins = 0;
    let games = 0;
    for (const s of scenarios) {
      const t = c.perScenario.get(`${s}\u0000${pair(attacker, pass.key)}`);
      if (!t) continue;
      wins += t.wins;
      games += t.recorded;
    }
    return games > 0 ? { wins, games } : null;
  };
  const row = (scenarios: readonly string[]): { now: Map<string, ScenarioTally>; before: Map<string, ScenarioTally> } => {
    const n = new Map<string, ScenarioTally>();
    const b = new Map<string, ScenarioTally>();
    for (const a of attackers) {
      const tn = tallyOf(now, scenarios, a.key);
      if (tn) n.set(a.key, tn);
      const tb = tallyOf(before, scenarios, a.key);
      if (tb) b.set(a.key, tb);
    }
    return { now: n, before: b };
  };
  return {
    passLabel: pass.label,
    attackers: attackers.map((a) => a.key),
    rows: data.scenarios.map((scenario) => ({ scenario, ...row([scenario]) })),
    total: row(data.scenarios),
  };
}

export function cellOf(data: MatrixData, attackerLabel: string, defenderLabel: string): PairCell | undefined {
  const a = data.bots.find((b) => b.label === attackerLabel);
  const d = data.bots.find((b) => b.label === defenderLabel);
  if (!a || !d) return undefined;
  return data.cells.find((c) => c.attacker === a.key && c.defender === d.key);
}

const pct = (x: number): string => (100 * x).toFixed(1);
const cellText = (c: PairCell): string => `${pct(c.p)}% (${pct(c.lo)}-${pct(c.hi)}) n=${c.games}`;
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
  const label = new Map(d.bots.map((b) => [b.key, b.label]));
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
  out.push(`- Games: ${play + d.counts.carried} in the matrix (${play} played now, ${d.counts.carried} carried over)${d.ignored > 0 ? `; ${d.ignored} records of other scenarios ignored` : ''}${d.gamesPerCell === null ? '' : `; ${d.gamesPerCell} expected per cell`}.`);
  out.push(`- Engine commits: played ${d.engineCommits.fresh.join(', ')}${d.counts.carried > 0 ? `; carried over ${d.engineCommits.carried.join(', ')}` : ''}${d.counts.baseline > 0 ? `; previous matrix ${d.engineCommits.baseline.join(', ')}` : ''}.`);
  const inp = (name: string, xs: string[] | undefined): string[] => (xs && xs.length > 0 ? [`${name}: ${xs.map((x) => `\`${x}\``).join(', ')}`] : []);
  const inputs = [...inp('played', d.inputs.fresh), ...inp('carried over', d.inputs.carried), ...inp('previous matrix', d.inputs.baseline)];
  if (inputs.length > 0) out.push(`- Records: ${inputs.join('; ')}.`);
  out.push('');

  out.push('## Win-rate matrix', '');
  const rows = d.bots.map((a) => {
    let wins = 0;
    let games = 0;
    const cells = d.bots.map((def) => {
      const c = cell.get(pair(a.key, def.key));
      if (!c) return 'no games';
      if (a.key !== def.key) {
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
  if (d.cells.some((c) => c.carried === 'some')) legend.push('‡ partly carried over');
  legend.push('The diagonal is a bot against itself; "vs others" pools the row without the diagonal');
  out.push(`${legend.join('; ')}.`, '');
  out.push('Bots (a bot is its id plus the hash of its parameters):', '');
  out.push(...table(['name', 'bot id', 'paramsHash'], d.bots.map((b) => [b.label, `\`${b.id}\``, b.paramsHash === '' ? '(no games)' : `\`${b.paramsHash.slice(0, 8)}\``])), '');

  if (d.previous) {
    const prev = new Map(d.previous.map((c) => [pair(c.attacker, c.defender), c]));
    out.push('## Change against the previous matrix', '');
    const both = d.cells.filter((c) => prev.has(pair(c.attacker, c.defender)));
    out.push(
      ...table(
        ['attacker', 'defender', 'previous', 'now', 'change (pp)', 'carried over'],
        both.map((c) => {
          const o = prev.get(pair(c.attacker, c.defender)) as PairCell;
          return [label.get(c.attacker) ?? c.attacker, label.get(c.defender) ?? c.defender, cellText(o), cellText(c), signed(c.p - o.p), c.carried === 'all' ? 'yes' : c.carried === 'some' ? 'partly' : 'no'];
        }),
      ),
      '',
    );
    const without = d.cells.length - both.length;
    out.push(without === 0 ? 'Every cell has a previous value.' : `Cells without a previous value (a bot that was not in the previous matrix), left out of this table: ${without}.`, '');
  }

  if (d.passTable) {
    const p = d.passTable;
    out.push(`## Attacker versus ${p.passLabel}, per scenario`, '');
    out.push('Attacker wins / games (the earlier numbers of the previous matrix in brackets where it has them).', '');
    const text = (n: Map<string, ScenarioTally>, b: Map<string, ScenarioTally>, key: string): string => {
      const t = n.get(key);
      if (!t) return 'no games';
      const o = b.get(key);
      return `${t.wins}/${t.games}${o ? ` (was ${o.wins}/${o.games})` : ''}`;
    };
    out.push(
      ...table(
        ['scenario', ...p.attackers.map((k) => label.get(k) ?? k)],
        [...p.rows.map((r) => [r.scenario, ...p.attackers.map((k) => text(r.now, r.before, k))]), ['all', ...p.attackers.map((k) => text(p.total.now, p.total.before, k))]],
      ),
      '',
    );
  }

  out.push('## Failed and capped games', '');
  const bad = d.cells.filter((c) => failedOf(c) > 0 || c.capped > 0);
  const total = d.cells.reduce((s, c) => ({ games: s.games + c.games, wins: s.wins + c.wins, failed: s.failed + failedOf(c), capped: s.capped + c.capped, draws: s.draws + c.draws }), { games: 0, wins: 0, failed: 0, capped: 0, draws: 0 });
  out.push('Failed = a game without a record or with a record that has no result; capped = stopped at the step limit. Both count as non-wins in the denominators.', '');
  if (bad.length === 0) out.push('No failed and no capped game in any cell.', '');
  else out.push(...table(['attacker', 'defender', 'failed', 'capped'], bad.map((c) => [label.get(c.attacker) ?? c.attacker, label.get(c.defender) ?? c.defender, failedOf(c), c.capped])), '');
  out.push(`Total: ${total.games} games, ${total.wins} wins, ${total.failed} failed, ${total.capped} capped (${total.draws} draws); all in the denominators.`);
  if (d.previous) {
    const t = d.previous.reduce((s, c) => ({ games: s.games + c.games, failed: s.failed + failedOf(c), capped: s.capped + c.capped }), { games: 0, failed: 0, capped: 0 });
    out.push('', `Previous matrix, counted the same way: ${t.games} games, ${t.failed} failed, ${t.capped} capped.`);
  }
  out.push('');
  return out.join('\n');
}
