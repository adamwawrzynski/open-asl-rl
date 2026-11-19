import type { RunRef } from './provenance';
import { bootstrapBt, fitBradleyTerry, toElo, wilson, type BtCi, type BtFit, type RatedGame } from './rating';
import type { BotSpec, GameRecord, LosMode } from './record';
import { R1_SCENARIOS } from './tasks';

/** Head-to-head result of one (scenario, bot A on side A, bot B on side B) pairing; A is the alphabetically first bot. */
export interface MatrixCell {
  scenarioId: string;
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
  /** The side that loses random-vs-random; null when neither side loses at least 60% (both sides then count as hard). */
  hardSide: string | null;
  easySide: string | null;
  /** Heuristic wins against random on the hard side (on the weaker of the two sides when `hardSide` is null). */
  hard: { wins: number; n: number; lo: number } | null;
  /** Heuristic losses against random on the easy side; null when there is no easy side. */
  easy: { losses: number; n: number; hi: number } | null;
}

export interface R1Verdict {
  rows: R1Row[];
  hardPass: number;
  easyPass: number;
  pass: boolean;
}

export interface LeaderboardData {
  runs: RunRef[];
  rulesVersions: string[];
  los: LosMode[];
  bots: BotSpec[];
  /** Every record read, decided or not. */
  games: number;
  /** Records without a decisive result (capped, no result, or a draw); they are not rated. */
  capped: number;
  matrix: MatrixCell[];
  fit: BtFit;
  ci: BtCi;
  /** Scenario -> side -> mean fraction of achieved goals. */
  progress: Record<string, Record<string, number>>;
  r1: R1Verdict | null;
}

export interface LeaderboardOptions {
  /** Anchor bot of the rating (default `random`; the alphabetically first bot when the anchor does not occur). */
  anchor?: string;
  /** Bootstrap resamples (default 100). */
  resamples?: number;
  /** Merge records of different `los` modes or rules versions instead of throwing. */
  allowMixed?: boolean;
}

/** Design criterion 3 thresholds. */
const R1_HARD_LOWER = 0.75;
const R1_EASY_UPPER = 0.1;
const R1_HARD_SCENARIOS_NEEDED = 7;
/** A side is "hard" when it loses at least this share of the decided random-vs-random games. */
const HARD_SIDE_LOSS_SHARE = 0.6;
const HEURISTIC = 'heuristic';
const RANDOM = 'random';
const DEFAULT_ANCHOR = 'random';
const DEFAULT_RESAMPLES = 100;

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

interface Entry {
  bot: string;
  side: string;
}

/** The two (bot, side) entries of a record in canonical order: by bot id, then by side id. */
function canonicalEntries(rec: GameRecord): [Entry, Entry] {
  const entries = Object.entries(rec.bots).map(([side, spec]) => ({ bot: spec.id, side }));
  if (entries.length !== 2) throw new Error(`record "${rec.key}" does not have exactly two sides`);
  entries.sort((x, y) => cmp(x.bot, y.bot) || cmp(x.side, y.side));
  return [entries[0] as Entry, entries[1] as Entry];
}

/** The winning side of a decided game, or null for a capped game, a missing result or a draw. */
function decidedWinner(rec: GameRecord): string | null {
  if (rec.capped || rec.result === null || rec.result.winner === null) return null;
  if (!Object.hasOwn(rec.bots, rec.result.winner)) {
    throw new Error(`record "${rec.key}" has a winner "${rec.result.winner}" that is not one of its sides`);
  }
  return rec.result.winner;
}

function assertSingleMode(records: GameRecord[]): void {
  const los = new Set(records.map((r) => r.los));
  const rules = new Set(records.map((r) => r.rulesVersion));
  if (los.size > 1 || rules.size > 1) {
    throw new Error(
      `mixed modes: los {${[...los].join(', ')}}, rulesVersion {${[...rules].join(', ')}}; pass allowMixed to merge them`,
    );
  }
}

function meanProgress(records: GameRecord[]): Record<string, Record<string, number>> {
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

/** Heuristic-vs-random tally of one scenario: per heuristic side, games played, heuristic wins and random wins. */
function r1Tally(records: GameRecord[]): { sides: string[]; rvrLosses: Map<string, number>; rvrDecided: number; hvr: Map<string, { n: number; wins: number; losses: number }> } {
  const sides = new Set<string>();
  const rvrLosses = new Map<string, number>();
  let rvrDecided = 0;
  const hvr = new Map<string, { n: number; wins: number; losses: number }>();
  for (const rec of records) {
    for (const side of Object.keys(rec.bots)) sides.add(side);
    const [first, second] = canonicalEntries(rec);
    const winner = decidedWinner(rec);
    if (first.bot === RANDOM && second.bot === RANDOM) {
      if (winner === null) continue;
      rvrDecided += 1;
      for (const side of Object.keys(rec.bots)) if (side !== winner) rvrLosses.set(side, (rvrLosses.get(side) ?? 0) + 1);
    } else if (first.bot === HEURISTIC && second.bot === RANDOM) {
      const acc = hvr.get(first.side) ?? { n: 0, wins: 0, losses: 0 };
      acc.n += 1;
      if (winner === first.side) acc.wins += 1;
      else if (winner === second.side) acc.losses += 1;
      hvr.set(first.side, acc);
    }
  }
  return { sides: [...sides].sort(cmp), rvrLosses, rvrDecided, hvr };
}

function r1Row(scenarioId: string, records: GameRecord[]): R1Row {
  const { sides, rvrLosses, rvrDecided, hvr } = r1Tally(records);
  const hardStat = (side: string): { wins: number; n: number; lo: number } => {
    const t = hvr.get(side) ?? { n: 0, wins: 0, losses: 0 };
    return { wins: t.wins, n: t.n, lo: wilson(t.wins, t.n).lo };
  };
  const hardSide =
    sides.find((s) => rvrDecided > 0 && (rvrLosses.get(s) ?? 0) / rvrDecided >= HARD_SIDE_LOSS_SHARE) ?? null;
  if (hardSide !== null) {
    const easySide = sides.find((s) => s !== hardSide) ?? null;
    const t = easySide === null ? undefined : (hvr.get(easySide) ?? { n: 0, wins: 0, losses: 0 });
    return {
      scenarioId,
      hardSide,
      easySide,
      hard: hardStat(hardSide),
      easy: t ? { losses: t.losses, n: t.n, hi: wilson(t.losses, t.n).hi } : null,
    };
  }
  // No clearly hard side: both sides count as hard, so the weaker one decides.
  const stats = sides.map(hardStat);
  const weakest = stats.reduce<{ wins: number; n: number; lo: number } | null>((w, s) => (w === null || s.lo < w.lo ? s : w), null);
  return { scenarioId, hardSide: null, easySide: null, hard: weakest ?? { wins: 0, n: 0, lo: 0 }, easy: null };
}

function r1Verdict(records: GameRecord[]): R1Verdict | null {
  const bots = new Set(records.flatMap((r) => Object.values(r.bots).map((b) => b.id)));
  if (!bots.has(HEURISTIC) || !bots.has(RANDOM)) return null;
  const byScenario = new Map<string, GameRecord[]>();
  for (const rec of records) {
    if (!R1_SCENARIOS.includes(rec.scenarioId)) continue;
    const list = byScenario.get(rec.scenarioId) ?? [];
    list.push(rec);
    byScenario.set(rec.scenarioId, list);
  }
  const rows = R1_SCENARIOS.map((id) => r1Row(id, byScenario.get(id) ?? []));
  if (!rows.some((r) => (r.hard?.n ?? 0) > 0 || (r.easy?.n ?? 0) > 0)) return null;
  const hardPass = rows.filter((r) => r.hard !== null && r.hard.lo >= R1_HARD_LOWER).length;
  // A balanced scenario has no easy side: it passes the easy check only when the heuristic has games there.
  const easyPass = rows.filter((r) => (r.easy ? r.easy.hi <= R1_EASY_UPPER : r.hardSide === null && (r.hard?.n ?? 0) > 0)).length;
  return { rows, hardPass, easyPass, pass: hardPass >= R1_HARD_SCENARIOS_NEEDED && easyPass === rows.length };
}

/**
 * Aggregates game records into leaderboard data: head-to-head cells, a Bradley-Terry fit with a bootstrap interval,
 * mean goal progress, and the R1 verdict. Bots are identified by `BotSpec.id`. Only decided games are rated and
 * counted in the matrix; the others are counted in `capped`.
 */
export function buildLeaderboard(records: GameRecord[], opts: LeaderboardOptions = {}): LeaderboardData {
  if (!opts.allowMixed) assertSingleMode(records);

  const cells = new Map<string, MatrixCell>();
  const rated: RatedGame[] = [];
  let capped = 0;
  for (const rec of records) {
    const winner = decidedWinner(rec);
    if (winner === null) {
      capped += 1;
      continue;
    }
    const [a, b] = canonicalEntries(rec);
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

  let fit = emptyFit();
  let ci: BtCi = { global: {}, perScenarioSide: {} };
  if (rated.length > 0) {
    const ratedBots = sortedUnique(rated.flatMap((g) => [g.botA, g.botB]));
    const wanted = opts.anchor ?? DEFAULT_ANCHOR;
    const anchor = ratedBots.includes(wanted) ? wanted : (ratedBots[0] as string);
    fit = fitBradleyTerry(rated, { anchor });
    ci = bootstrapBt(rated, { anchor }, opts.resamples ?? DEFAULT_RESAMPLES);
  }

  const runs = new Map<string, RunRef>();
  const bots = new Map<string, BotSpec>();
  for (const rec of records) {
    if (!runs.has(rec.run.id)) runs.set(rec.run.id, rec.run);
    for (const spec of Object.values(rec.bots)) if (!bots.has(spec.id)) bots.set(spec.id, spec);
  }

  return {
    runs: [...runs.values()],
    rulesVersions: sortedUnique(records.map((r) => r.rulesVersion)),
    los: sortedUnique(records.map((r) => r.los)) as LosMode[],
    bots: [...bots.values()].sort((x, y) => cmp(x.id, y.id)),
    games: records.length,
    capped,
    matrix,
    fit,
    ci,
    progress: meanProgress(records),
    r1: r1Verdict(records),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering: one neutral document model, two serialisers.

type Block =
  | { kind: 'title'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'subheading'; text: string }
  | { kind: 'para'; text: string; warn?: boolean }
  | { kind: 'table'; head: string[]; rows: string[][] };

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const signed = (x: number): string => `${x >= 0 ? '+' : ''}${x.toFixed(2)}`;
const elo = (r: number): string => toElo(r).toFixed(0);

function ratingTable(d: LeaderboardData): Block {
  const names = new Map(d.bots.map((b) => [b.id, b.name]));
  const ids = Object.keys(d.fit.global).sort((x, y) => (d.fit.global[y] ?? 0) - (d.fit.global[x] ?? 0) || cmp(x, y));
  const rows = ids.map((id) => {
    const r = d.fit.global[id] ?? 0;
    const interval = d.ci.global[id];
    return [
      id,
      names.get(id) ?? id,
      elo(r),
      interval ? `${elo(interval[0])} to ${elo(interval[1])}` : '-',
      r.toFixed(3),
    ];
  });
  return { kind: 'table', head: ['Bot', 'Name', 'Elo', 'Elo 95% CI', 'Logit r'], rows };
}

function pairTable(d: LeaderboardData): Block {
  const pairs = new Map<string, { botA: string; botB: string; games: number; winsA: number }>();
  for (const c of d.matrix) {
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

function scenarioTable(d: LeaderboardData): Block {
  const ids = sortedUnique([...Object.keys(d.fit.sideAdvantage), ...Object.keys(d.progress)]);
  const fmt = (rec: Record<string, number> | undefined, f: (x: number) => string): string =>
    Object.entries(rec ?? {})
      .sort(([x], [y]) => cmp(x, y))
      .map(([side, v]) => `${side}: ${f(v)}`)
      .join(', ') || '-';
  const rows = ids.map((id) => [id, fmt(d.fit.sideAdvantage[id], signed), fmt(d.progress[id], pct)]);
  return { kind: 'table', head: ['Scenario', 'Side advantage (logit)', 'Mean goals achieved'], rows };
}

function r1Blocks(d: LeaderboardData): Block[] {
  const blocks: Block[] = [{ kind: 'heading', text: 'R1 verdict' }];
  const r1 = d.r1;
  if (r1 === null) {
    blocks.push({ kind: 'para', text: 'R1 verdict: not evaluated (no heuristic-vs-random games on the R1 scenarios in these records).' });
    return blocks;
  }
  blocks.push({
    kind: 'para',
    text:
      `R1 verdict: ${r1.pass ? 'PASS' : 'FAIL'}. Hard side (the side that loses random vs random): heuristic win rate Wilson lower bound >= ${R1_HARD_LOWER} ` +
      `in at least ${R1_HARD_SCENARIOS_NEEDED} of ${r1.rows.length} scenarios (got ${r1.hardPass}); easy side: heuristic loss Wilson upper bound <= ${R1_EASY_UPPER} ` +
      `in ${r1.rows.length} of ${r1.rows.length} (got ${r1.easyPass}). This verdict is informational: M1 is complete regardless of the thresholds.`,
  });
  const rows = r1.rows.map((r) => [
    r.scenarioId,
    r.hardSide ?? 'both',
    r.hard ? `${r.hard.wins}/${r.hard.n} (lo ${pct(r.hard.lo)})` : '-',
    r.easySide ?? '-',
    r.easy ? `${r.easy.losses}/${r.easy.n} (hi ${pct(r.easy.hi)})` : '-',
    r.hard && r.hard.lo >= R1_HARD_LOWER ? 'yes' : 'no',
    (r.easy ? r.easy.hi <= R1_EASY_UPPER : r.hardSide === null && (r.hard?.n ?? 0) > 0) ? 'yes' : 'no',
  ]);
  blocks.push({
    kind: 'table',
    head: ['Scenario', 'Hard side', 'Heuristic wins (hard)', 'Easy side', 'Heuristic losses (easy)', 'Hard ok', 'Easy ok'],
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
  out.push({ kind: 'heading', text: 'Rating' }, ratingTable(d));
  out.push({ kind: 'heading', text: 'Head to head' }, pairTable(d), { kind: 'subheading', text: 'Per scenario and side' }, cellTable(d));
  out.push({ kind: 'heading', text: 'Scenarios' }, scenarioTable(d));
  out.push(...r1Blocks(d));
  return out;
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
        lines.push(b.warn ? `> **${b.text}**` : b.text, '');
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
