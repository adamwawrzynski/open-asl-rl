import { DEFAULT_PARAMS2 } from '@asl/bots';
import { toElo, wilson } from './rating';
import type { BotSpec, RecordSummary } from './record';
import type { Block, LeaderboardBot, LeaderboardData } from './report';
import { mean, percentileNearestRank } from './search/calibration';

/**
 * Leaderboard rows of the search bots (SEA-005). Two search bots of one kind differ only by their configuration payload
 * (`mcts2` at 8, 16 and 32 simulations are one id with three parameter hashes), so a row is labelled with its budget, and
 * a table of rating and win rate against the default Heuristic 2 versus core-seconds per game is added. The rating model
 * is untouched: ratings, keys and the JSON `bots` stay as they are; only what the renderers print changes.
 */

const SEARCH_IDS: readonly string[] = ['greedy2', 'mcts2'];
const HEURISTIC2 = 'heuristic2';
const HASH_PREFIX = 8;
const DASH = '-';

const isSearchId = (id: string): boolean => SEARCH_IDS.includes(id);

/**
 * The label of a bot in the report tables: `mcts2 (sims N)` for an `mcts2` bot with a budget, `greedy2` for `greedy2`,
 * `key` for everything else (a plain `heuristic2` keeps the label it had). Reusable by the other reports.
 */
export function searchBotLabel(spec: Pick<BotSpec, 'id' | 'params'>, key: string): string {
  if (spec.id === 'greedy2') return 'greedy2';
  if (spec.id === 'mcts2') {
    const sims = spec.params.sims;
    return typeof sims === 'number' && Number.isFinite(sims) ? `mcts2 (sims ${sims})` : key;
  }
  return key;
}

/**
 * The label of every bot key. Search bots that would share a label (two `mcts2` payloads with one budget, two `greedy2`
 * payloads) get the first 8 characters of their parameter hash appended, so a row is never ambiguous.
 */
export function botLabels(bots: readonly Pick<LeaderboardBot, 'key' | 'id' | 'params' | 'paramsHash'>[]): Map<string, string> {
  const plain = bots.map((b) => ({ bot: b, label: searchBotLabel(b, b.key) }));
  const counts = new Map<string, number>();
  for (const { label } of plain) counts.set(label, (counts.get(label) ?? 0) + 1);
  return new Map(
    plain.map(({ bot, label }) => [bot.key, isSearchId(bot.id) && (counts.get(label) ?? 0) > 1 ? `${label} #${bot.paramsHash.slice(0, HASH_PREFIX)}` : label]),
  );
}

/** One row of the rating-versus-compute table. */
export interface ComputeRow {
  /** Bot key (see `LeaderboardData.bots`). */
  bot: string;
  /** The label the report prints. */
  label: string;
  /** Global Elo; null when the bot has no global rating. */
  elo: number | null;
  /** Decided games against the default Heuristic 2, pooled over scenarios and both seat assignments; null for that bot itself or when there is none. */
  winRate: { wins: number; games: number; p: number; lo: number; hi: number } | null;
  /**
   * Core-seconds per game (the record's `ms` / 1000, nearest-rank p90) over the games in which the bot played and the other
   * seat is not a search bot, whatever their result; null when it has no such game with `ms`.
   */
  coreSeconds: { mean: number; p90: number; games: number } | null;
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : x,
  );

/** The default Heuristic 2: the only `heuristic2` variant, else the one whose parameters are the defaults; null when neither. */
function defaultHeuristic2(bots: readonly LeaderboardBot[]): string | null {
  const variants = bots.filter((b) => b.id === HEURISTIC2);
  if (variants.length === 1) return (variants[0] as LeaderboardBot).key;
  const defaults = stable(DEFAULT_PARAMS2);
  return variants.find((b) => stable(b.params) === defaults)?.key ?? null;
}

/**
 * The rating-versus-compute rows, one per bot sorted by mean core-seconds per game ascending (bots without a cost last,
 * then by label); null when no search bot occurs, so that a leaderboard without one is unchanged.
 */
export function searchComputeRows(d: LeaderboardData, records: readonly RecordSummary[], keyOf: (spec: BotSpec) => string): ComputeRow[] | null {
  if (!d.bots.some((b) => isSearchId(b.id))) return null;
  const labels = botLabels(d.bots);
  const h2 = defaultHeuristic2(d.bots);

  const costs = new Map<string, number[]>();
  for (const rec of records) {
    if (typeof rec.ms !== 'number' || !Number.isFinite(rec.ms)) continue;
    // Seats are told apart by side id, never by object identity (`SummaryIntern` shares one spec between both seats of a
    // self-play game). The game of a bot against itself counts once for it: one `ms` covers both seats, and the other seat is not a search bot.
    const seats = Object.entries(rec.bots);
    if (seats.length !== 2) continue;
    const counted = new Set<string>();
    for (const [side, spec] of seats) {
      const other = seats.find(([s]) => s !== side)?.[1] as BotSpec;
      if (isSearchId(other.id)) continue;
      const key = keyOf(spec);
      if (counted.has(key)) continue;
      counted.add(key);
      const list = costs.get(key) ?? [];
      list.push(rec.ms / 1000);
      costs.set(key, list);
    }
  }

  const rows = d.bots.map((b): ComputeRow => {
    const r = d.fit.global[b.key];
    let winRate: ComputeRow['winRate'] = null;
    if (h2 !== null && b.key !== h2) {
      let wins = 0;
      let games = 0;
      for (const c of d.matrix) {
        if (c.botA === b.key && c.botB === h2) {
          wins += c.winsA;
          games += c.games;
        } else if (c.botB === b.key && c.botA === h2) {
          wins += c.games - c.winsA;
          games += c.games;
        }
      }
      if (games > 0) winRate = { wins, games, ...wilson(wins, games) };
    }
    const sample = [...(costs.get(b.key) ?? [])].sort((x, y) => x - y);
    const coreSeconds = sample.length === 0 ? null : { mean: mean(sample), p90: percentileNearestRank(sample, 0.9), games: sample.length };
    return { bot: b.key, label: labels.get(b.key) ?? b.key, elo: r === undefined ? null : toElo(r), winRate, coreSeconds };
  });
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort((x, y) => (x.coreSeconds?.mean ?? Infinity) - (y.coreSeconds?.mean ?? Infinity) || cmp(x.label, y.label) || cmp(x.bot, y.bot));
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

function computeBlocks(d: LeaderboardData, rows: ComputeRow[]): Block[] {
  const out: Block[] = [
    { kind: 'heading', text: 'Rating versus compute' },
    {
      kind: 'para',
      text:
        'Core-seconds per game are the record wall time (ms / 1000) of the games in which the bot played and the other seat is not a search bot (greedy2 or mcts2), ' +
        'so the cost is the bot\'s own; capped and undecided games count, a dash means no such game. The win rate against the default heuristic2 is pooled over scenarios and both seat assignments (decided games).',
    },
    {
      kind: 'table',
      head: [
        'Bot',
        'Global Elo',
        'Win rate vs heuristic2 (Wilson 95%)',
        'Games vs heuristic2',
        'Core-seconds per game, mean',
        'Core-seconds per game, p90',
        'Games with cost',
      ],
      rows: rows.map((r) => [
        r.label,
        r.elo === null ? DASH : r.elo.toFixed(0),
        r.winRate === null ? DASH : `${pct(r.winRate.p)} (${pct(r.winRate.lo)} to ${pct(r.winRate.hi)})`,
        r.winRate === null ? DASH : String(r.winRate.games),
        r.coreSeconds === null ? DASH : r.coreSeconds.mean.toFixed(2),
        r.coreSeconds === null ? DASH : r.coreSeconds.p90.toFixed(2),
        r.coreSeconds === null ? DASH : String(r.coreSeconds.games),
      ]),
    },
  ];
  const levels = d.bots.filter((b) => b.id === 'mcts2').map((b) => botLabels(d.bots).get(b.key) ?? b.key);
  out.push({
    kind: 'para',
    text:
      (levels.length > 0
        ? `The ratings of the mcts2 budgets (${levels.join(', ')}) are candidate difficulty levels; fixing the levels themselves is not part of this change. `
        : '') +
      'Core-seconds here are the wall time of a game in one worker (CPU time only when the games ran one per core, without oversubscription).',
  });
  return out;
}

/** Table columns that hold a bot label, and those that hold `label (side)`. */
const LABEL_COLUMNS = new Set(['Bot', 'Bot A', 'Bot B']);
const LABEL_SIDE_COLUMNS = new Set(['A (side)', 'B (side)']);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The hook of the report renderers: the blocks of the document with every printed bot key replaced by its label (tables by
 * column, paragraphs by whole key) and the rating-versus-compute table after the rating tables. A leaderboard without a
 * search bot gets its blocks back unchanged.
 */
export function searchBlocks(d: LeaderboardData, blocks: Block[]): Block[] {
  if (!d.bots.some((b) => isSearchId(b.id))) return blocks;
  const relabelled = [...botLabels(d.bots)].filter(([key, label]) => key !== label);
  const label = (key: string): string => botLabels(d.bots).get(key) ?? key;
  const byKey = new Map(relabelled);
  const keyText = (text: string): string =>
    relabelled.reduce((t, [key, to]) => t.replace(new RegExp(`(?<![\\w@#.+-])${escapeRe(key)}(?![\\w@#+-])`, 'g'), () => to), text);

  const mapped = blocks.map((b): Block => {
    if (b.kind === 'para') return { ...b, text: keyText(b.text) };
    if (b.kind !== 'table') return b;
    const nameCol = b.head.indexOf('Name');
    const botCol = b.head.indexOf('Bot');
    const cols = b.head.map((h, i) => (LABEL_COLUMNS.has(h) ? 'label' : LABEL_SIDE_COLUMNS.has(h) ? 'side' : null) ?? i);
    return {
      ...b,
      rows: b.rows.map((row) =>
        row.map((cell, i) => {
          // The Name column of the rating table carries the budget of a search bot: "<name> (sims N)".
          if (i === nameCol && botCol >= 0) {
            const key = row[botCol] as string;
            const to = byKey.get(key);
            const id = d.bots.find((x) => x.key === key)?.id;
            return to !== undefined && id !== undefined && to.startsWith(id) ? cell + to.slice(id.length) : cell;
          }
          const kind = cols[i];
          if (kind === 'label') return byKey.get(cell) ?? cell;
          if (kind === 'side') {
            const m = /^(.*) \(([^()]*)\)$/.exec(cell);
            return m ? `${label(m[1] as string)} (${m[2]})` : cell;
          }
          return cell;
        }),
      ),
    };
  });

  const rows = d.searchCompute;
  if (!rows) return mapped;
  const at = mapped.findIndex((b) => b.kind === 'heading' && b.text === 'Head to head');
  const table = computeBlocks(d, rows);
  return at < 0 ? [...mapped, ...table] : [...mapped.slice(0, at), ...table, ...mapped.slice(at)];
}
