import { describe, expect, it } from 'vitest';
import { wilson } from '../src/rating';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import { SummaryIntern, summarize, type GameRecord } from '../src/record';
import { buildLeaderboard, renderHtml, renderMarkdown, type LeaderboardData } from '../src/report';
import { searchBotLabel } from '../src/searchRows';
import { fakeRecord } from './fixtures';

/**
 * A synthetic leaderboard with search bots: random, heuristic2, greedy2 and mcts2 at sims 8, 16 and 32 (one id, three
 * payloads: they differ only in `params.sims` and `paramsHash`), every pair in both seat assignments, in two scenarios.
 * The stronger bot wins, except in every fifth game, so no scenario is flagged and every bot is rated.
 */
interface Player {
  id: string;
  sims?: number;
  strength: number;
  /** The wall time the bot's own seat adds to a game, in ms. */
  cost: number;
}
const PLAYERS: Record<string, Player> = {
  random: { id: 'random', strength: 0, cost: 50 },
  heuristic2: { id: 'heuristic2', strength: 1, cost: 200 },
  greedy2: { id: 'greedy2', strength: 2, cost: 1000 },
  s8: { id: 'mcts2', sims: 8, strength: 3, cost: 2000 },
  s16: { id: 'mcts2', sims: 16, strength: 4, cost: 4000 },
  s32: { id: 'mcts2', sims: 32, strength: 5, cost: 8000 },
};
const SCENARIOS = ['sk-s7', 'sk-s8'];
const GAMES = 10;

const specOf = (p: Player): { name?: string; params: Record<string, unknown>; paramsHash: string } =>
  p.id === 'mcts2'
    ? { name: 'Heuristic 2 with turn-level search', params: { sims: p.sims, depthTurns: 1 }, paramsHash: `${p.sims}-mcts2-hash` }
    : p.id === 'greedy2'
      ? { params: { k: 3, base: {} }, paramsHash: 'greedy2-hash' }
      : { params: {}, paramsHash: `hash-${p.id}` };

interface GameOptions {
  scenarioId: string;
  a: Player;
  b: Player;
  winner: 'a' | 'b' | null;
  ms?: number | undefined;
  capped?: boolean;
}

function game(o: GameOptions): GameRecord {
  const rec = fakeRecord({
    scenarioId: o.scenarioId,
    bots: { a: o.a.id, b: o.b.id },
    winner: o.winner,
    specs: { a: specOf(o.a), b: specOf(o.b) },
    ...(o.capped ? { capped: true } : {}),
  });
  if (o.ms === undefined) delete (rec as Partial<GameRecord>).ms;
  else rec.ms = o.ms;
  return rec;
}

function syntheticRecords(): GameRecord[] {
  const keys = Object.keys(PLAYERS);
  const out: GameRecord[] = [];
  for (const scenarioId of SCENARIOS) {
    for (const ka of keys) {
      for (const kb of keys) {
        if (ka === kb) continue;
        const a = PLAYERS[ka] as Player;
        const b = PLAYERS[kb] as Player;
        for (let i = 0; i < GAMES; i++) {
          const aStronger = a.strength > b.strength;
          const upset = i % 5 === 0;
          const winner = aStronger !== upset ? 'a' : 'b';
          out.push(game({ scenarioId, a, b, winner, ms: a.cost + b.cost + i }));
        }
      }
    }
  }
  return out;
}

const build = (records: GameRecord[]): LeaderboardData => buildLeaderboard(records, { resamples: 3 });
const isSearch = (id: string): boolean => id === 'greedy2' || id === 'mcts2';

/** Markdown table rows (cells split on unescaped pipes) of the section that starts at `heading`. */
function section(md: string, heading: string): string[][] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l === `## ${heading}` || l === `### ${heading}`);
  expect(start, `section "${heading}" exists`).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.startsWith('#')) break;
    if (line.startsWith('|') && !line.startsWith('| ---')) rows.push(line.slice(2, -2).split(' | '));
  }
  return rows;
}

describe('search bot labels', () => {
  it('SEA-005 labels mcts2 with its budget, greedy2 as greedy2 and leaves other bots to their key', () => {
    expect(searchBotLabel({ id: 'mcts2', params: { sims: 8 } }, 'mcts2@0.1-wip#b49db101')).toBe('mcts2 (sims 8)');
    expect(searchBotLabel({ id: 'mcts2', params: { sims: 128 } }, 'mcts2')).toBe('mcts2 (sims 128)');
    expect(searchBotLabel({ id: 'greedy2', params: { k: 3 } }, 'greedy2@0.1-wip#56b8b8cb')).toBe('greedy2');
    expect(searchBotLabel({ id: 'heuristic2', params: {} }, 'heuristic2')).toBe('heuristic2');
    expect(searchBotLabel({ id: 'heuristic2', params: {} }, 'heuristic2@2.1#a234c819')).toBe('heuristic2@2.1#a234c819');
    // A search bot whose configuration has no budget falls back to its key.
    expect(searchBotLabel({ id: 'mcts2', params: {} }, 'mcts2')).toBe('mcts2');
  });
});

describe('leaderboard rows of search bots', () => {
  const records = syntheticRecords();
  const d = build(records);
  const md = renderMarkdown(d);

  it('SEA-005 rates mcts2 at each budget as its own row with its own rating, labelled with the budget', () => {
    const rows = section(md, 'Rating').slice(1);
    const labels = rows.map((r) => r[0]);
    for (const label of ['mcts2 (sims 8)', 'mcts2 (sims 16)', 'mcts2 (sims 32)', 'greedy2', 'heuristic2', 'random']) {
      expect(labels, label).toContain(label);
    }
    expect(labels).toHaveLength(6);
    const elos = ['mcts2 (sims 8)', 'mcts2 (sims 16)', 'mcts2 (sims 32)'].map((l) => Number((rows.find((r) => r[0] === l) as string[])[3]));
    expect(new Set(elos).size).toBe(3);
    expect(elos[0]).toBeLessThan(elos[1] as number);
    expect(elos[1]).toBeLessThan(elos[2] as number);
    // The model is untouched: three mcts2 variants, rated under their keys.
    expect(d.bots.filter((b) => b.id === 'mcts2')).toHaveLength(3);
    expect(Object.keys(d.fit.global).filter((k) => k.startsWith('mcts2'))).toHaveLength(3);
    expect(md).not.toMatch(/mcts2@/);
  });

  it('SEA-005 uses the labels in every table that prints a bot: per scenario and side, head to head, per cell', () => {
    const bySide = section(md, 'Rating by scenario and side');
    expect(bySide.filter((r) => r[0] === 'sk-s7' && r[1] === 'mcts2 (sims 16)')).toHaveLength(2);
    expect(bySide.some((r) => r[1] === 'greedy2')).toBe(true);
    const pairs = section(md, 'Head to head');
    expect(pairs.some((r) => r[0] === 'mcts2 (sims 16)' || r[1] === 'mcts2 (sims 16)')).toBe(true);
    expect(pairs.some((r) => r[0] === 'mcts2 (sims 16)' && r[1] === 'mcts2 (sims 8)')).toBe(true);
    const cells = section(md, 'Per scenario and side');
    expect(cells.some((r) => r[1] === 'mcts2 (sims 32) (a)' && r[2] === 'mcts2 (sims 8) (b)')).toBe(true);
    expect(cells.some((r) => r[1]?.startsWith('heuristic2 (') && r[2] === 'random (b)')).toBe(true);
    const html = renderHtml(d);
    expect(html).toContain('<td>mcts2 (sims 32)</td>');
    expect(html).not.toMatch(/mcts2@/);
  });

  it('SEA-005 prints the anchor paragraph with the label of a search bot', () => {
    const key = d.bots.find((b) => b.id === 'mcts2' && b.params.sims === 16)?.key as string;
    const out = renderMarkdown(buildLeaderboard(records, { resamples: 3, anchor: key }));
    expect(out).toContain('Anchor (Elo 1000): mcts2 (sims 16).');
    expect(out).not.toMatch(/mcts2@/);
  });
});

describe('rating versus compute', () => {
  const records = syntheticRecords();
  const d = build(records);
  const md = renderMarkdown(d);
  const html = renderHtml(d);
  const HEAD = [
    'Bot',
    'Global Elo',
    'Win rate vs heuristic2 (Wilson 95%)',
    'Games vs heuristic2',
    'Core-seconds per game, mean',
    'Core-seconds per game, p90',
    'Games with cost',
  ];

  /** Independent recomputation from the raw records. */
  const oracle = (label: string): { mean: number; p90: number; n: number; wins: number; games: number } => {
    const mine = (r: GameRecord, side: 'a' | 'b'): boolean => {
      const spec = r.bots[side]!;
      return label === 'heuristic2' || label === 'random' || label === 'greedy2' ? spec.id === label : `mcts2 (sims ${spec.params.sims})` === label;
    };
    const costs: number[] = [];
    let wins = 0;
    let games = 0;
    for (const r of records) {
      for (const side of ['a', 'b'] as const) {
        if (!mine(r, side)) continue;
        const other = r.bots[side === 'a' ? 'b' : 'a']!;
        if (!isSearch(other.id)) costs.push(r.ms / 1000);
        if (other.id === 'heuristic2' && r.result?.winner) {
          games += 1;
          if (r.result.winner === side) wins += 1;
        }
      }
    }
    costs.sort((x, y) => x - y);
    return { mean: costs.reduce((s, x) => s + x, 0) / costs.length, p90: costs[Math.ceil(0.9 * costs.length) - 1] as number, n: costs.length, wins, games };
  };

  it('SEA-005 has one row per bot, sorted by core-seconds per game ascending, in LeaderboardData', () => {
    const rows = d.searchCompute ?? [];
    expect(rows.map((r) => r.label)).toEqual(['heuristic2', 'random', 'greedy2', 'mcts2 (sims 8)', 'mcts2 (sims 16)', 'mcts2 (sims 32)']);
    const means = rows.map((r) => r.coreSeconds?.mean ?? Infinity);
    expect([...means].sort((x, y) => x - y)).toEqual(means);
    expect(rows).toHaveLength(d.bots.length);
    for (const row of rows) {
      const o = oracle(row.label);
      expect(row.coreSeconds?.mean).toBeCloseTo(o.mean, 9);
      expect(row.coreSeconds?.p90).toBeCloseTo(o.p90, 9);
      expect(row.coreSeconds?.games).toBe(o.n);
      expect(row.bot).toBe(d.bots.find((b) => b.key === row.bot)?.key);
    }
  });

  it('SEA-005 gives the win rate against the default heuristic2, pooled over scenarios and both seat assignments', () => {
    const rows = d.searchCompute ?? [];
    const h2 = rows.find((r) => r.label === 'heuristic2');
    expect(h2?.winRate).toBeNull();
    for (const label of ['random', 'greedy2', 'mcts2 (sims 8)', 'mcts2 (sims 16)', 'mcts2 (sims 32)']) {
      const row = rows.find((r) => r.label === label);
      const o = oracle(label);
      expect(row?.winRate?.games, label).toBe(o.games);
      expect(row?.winRate?.games).toBe(SCENARIOS.length * 2 * GAMES);
      expect(row?.winRate?.wins).toBe(o.wins);
      expect(row?.winRate?.p).toBeCloseTo(wilson(o.wins, o.games).p, 12);
      expect(row?.winRate?.lo).toBeCloseTo(wilson(o.wins, o.games).lo, 12);
    }
  });

  it('SEA-005 carries the same numbers in Markdown and HTML as in the data', () => {
    const rows = section(md, 'Rating versus compute');
    expect(rows[0]).toEqual(HEAD);
    const body = rows.slice(1);
    expect(body.map((r) => r[0])).toEqual((d.searchCompute ?? []).map((r) => r.label));
    for (const [i, row] of (d.searchCompute ?? []).entries()) {
      const cells = body[i] as string[];
      const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
      expect(cells[1]).toBe(row.elo === null ? '-' : row.elo.toFixed(0));
      expect(cells[2]).toBe(row.winRate === null ? '-' : `${pct(row.winRate.p)} (${pct(row.winRate.lo)} to ${pct(row.winRate.hi)})`);
      expect(cells[3]).toBe(row.winRate === null ? '-' : String(row.winRate.games));
      expect(cells[4]).toBe(row.coreSeconds === null ? '-' : row.coreSeconds.mean.toFixed(2));
      expect(cells[5]).toBe(row.coreSeconds === null ? '-' : row.coreSeconds.p90.toFixed(2));
      expect(cells[6]).toBe(row.coreSeconds === null ? '-' : String(row.coreSeconds.games));
      expect(html).toContain(`<td>${row.label}</td>`);
      if (row.coreSeconds) expect(html).toContain(`<td>${row.coreSeconds.mean.toFixed(2)}</td><td>${row.coreSeconds.p90.toFixed(2)}</td><td>${row.coreSeconds.games}</td>`);
    }
    expect(html).toContain('<h2>Rating versus compute</h2>');
    expect(html).toContain('<th>Core-seconds per game, p90</th>');
  });

  it('SEA-005 takes the cost from games whose other seat is not a search bot', () => {
    // mcts2 (sims 8) plays: 1 s against random (counted), 3 s against heuristic2 (counted), 90 s against greedy2 and
    // 90 s against itself (both search: not counted).
    const s8 = PLAYERS.s8 as Player;
    const recs = [
      game({ scenarioId: 'sk-s7', a: s8, b: PLAYERS.random as Player, winner: 'a', ms: 1000 }),
      game({ scenarioId: 'sk-s7', a: PLAYERS.heuristic2 as Player, b: s8, winner: 'b', ms: 3000 }),
      game({ scenarioId: 'sk-s7', a: s8, b: PLAYERS.greedy2 as Player, winner: 'a', ms: 90000 }),
      game({ scenarioId: 'sk-s7', a: s8, b: s8, winner: 'b', ms: 90000 }),
    ];
    const row = build(recs).searchCompute?.find((r) => r.label === 'mcts2 (sims 8)');
    expect(row?.coreSeconds).toEqual({ mean: 2, p90: 3, games: 2 });
    // greedy2 played one game, against a search bot: no cost of its own.
    expect(build(recs).searchCompute?.find((r) => r.label === 'greedy2')?.coreSeconds).toBeNull();
  });

  it('SEA-005 counts capped and undecided games for the cost but not for the win rate', () => {
    const s8 = PLAYERS.s8 as Player;
    const h2 = PLAYERS.heuristic2 as Player;
    const recs = [
      game({ scenarioId: 'sk-s7', a: s8, b: h2, winner: 'a', ms: 1000 }),
      game({ scenarioId: 'sk-s7', a: h2, b: s8, winner: 'a', ms: 2000 }),
      game({ scenarioId: 'sk-s7', a: s8, b: h2, winner: null, capped: true, ms: 9000 }),
    ];
    const row = build(recs).searchCompute?.find((r) => r.label === 'mcts2 (sims 8)');
    expect(row?.coreSeconds).toEqual({ mean: 4, p90: 9, games: 3 });
    expect(row?.winRate).toMatchObject({ wins: 1, games: 2 });
  });

  it('SEA-005 shows a dash for bots without ms data and sorts them last', () => {
    const noMs = syntheticRecords().map((r) => {
      const copy = { ...r };
      if (r.bots.a?.id === 'random' || r.bots.b?.id === 'random') delete (copy as Partial<GameRecord>).ms;
      return copy;
    });
    const data = build(noMs);
    const rows = data.searchCompute ?? [];
    const random = rows.find((r) => r.label === 'random');
    expect(random?.coreSeconds).toBeNull();
    // heuristic2 plays search bots and random only, so it loses its cost with random's.
    expect(rows.slice(-2).map((r) => r.label)).toEqual(['heuristic2', 'random']);
    expect(rows[0]?.coreSeconds).not.toBeNull();
    const line = section(renderMarkdown(data), 'Rating versus compute').find((r) => r[0] === 'random') as string[];
    expect([line[4], line[5], line[6]]).toEqual(['-', '-', '-']);
    expect(line[1]).not.toBe('-');
  });

  it('SEA-005 is byte-identical across two renders and two builds', () => {
    expect(renderMarkdown(d)).toBe(md);
    expect(renderHtml(d)).toBe(html);
    const again = build(syntheticRecords());
    expect(JSON.stringify(again.searchCompute)).toBe(JSON.stringify(d.searchCompute));
    expect(renderMarkdown(again)).toBe(md);
  });

  it('SEA-005 labels the mcts2 rows as candidate difficulty levels in a sentence under the table', () => {
    const lines = md.split('\n');
    const last = lines.findIndex((l, i) => i > lines.indexOf('## Rating versus compute') && l === '' && (lines[i - 1] as string).startsWith('|'));
    const after = lines.slice(last + 1, last + 3).join(' ');
    expect(after).toMatch(/candidate difficulty levels/);
    expect(after).toMatch(/mcts2/);
    expect(html).toMatch(/<\/table>\n<p>[^<]*candidate difficulty levels/);
  });

  it('SEA-005 leaves out the difficulty-level sentence when no mcts2 row exists', () => {
    const recs = syntheticRecords().filter((r) => r.bots.a?.id !== 'mcts2' && r.bots.b?.id !== 'mcts2');
    const out = renderMarkdown(build(recs));
    expect(out).toContain('## Rating versus compute');
    expect(out).toContain('| greedy2 |');
    expect(out).not.toMatch(/candidate difficulty levels/);
  });

  it('SEA-005 disambiguates two search bots that share a budget label by their hash', () => {
    const base = syntheticRecords();
    const twin = base
      .filter((r) => r.bots.a?.id === 'mcts2' && r.bots.a.params.sims === 16 && r.bots.b?.id === 'heuristic2')
      .map((r) => ({ ...r, bots: { ...r.bots, a: { ...r.bots.a!, paramsHash: 'other-hash-1234567890', params: { sims: 16, depthTurns: 2 } } } }));
    const out = renderMarkdown(build([...base, ...twin]));
    expect(out).toMatch(/\| mcts2 \(sims 16\) #16-mcts2 \|/);
    expect(out).toMatch(/\| mcts2 \(sims 16\) #other-ha \|/);
  });
});

describe('rating versus compute: seats, default heuristic2, layout', () => {
  const s8 = PLAYERS.s8 as Player;
  const h2 = PLAYERS.heuristic2 as Player;
  const random = PLAYERS.random as Player;
  // heuristic2 plays itself (4 s) and random (1 s); mcts2 plays itself (90 s, a search seat on both sides: never counted).
  const recs = (): GameRecord[] => [
    game({ scenarioId: 'sk-s7', a: h2, b: h2, winner: 'a', ms: 4000 }),
    game({ scenarioId: 'sk-s7', a: h2, b: random, winner: 'a', ms: 1000 }),
    game({ scenarioId: 'sk-s7', a: s8, b: h2, winner: 'a', ms: 2000 }),
    game({ scenarioId: 'sk-s7', a: s8, b: s8, winner: 'b', ms: 90000 }),
  ];
  const cost = (summaries: ReturnType<typeof summarize>[], label: string) => buildLeaderboard(summaries, { resamples: 2 }).searchCompute?.find((r) => r.label === label)?.coreSeconds;

  it('SEA-005 counts a self-play game of a non-search bot once and never a search self-play, whichever way the records were read', () => {
    const plain = recs().map((r) => summarize(r));
    const intern = new SummaryIntern();
    const interned = recs().map((r) => intern.summarize(r));
    // Interning shares one spec object between the two seats of a self-play game.
    expect(interned[0]?.bots.a).toBe(interned[0]?.bots.b);
    for (const summaries of [plain, interned]) {
      // heuristic2: self-play 4 s (once), against random 1 s; the game against mcts2 does not count.
      expect(cost(summaries, 'heuristic2')).toEqual({ mean: 2.5, p90: 4, games: 2 });
      // random: the game against heuristic2 only.
      expect(cost(summaries, 'random')).toEqual({ mean: 1, p90: 1, games: 1 });
      // mcts2: the game against heuristic2 only (2 s); self-play never counts.
      expect(cost(summaries, 'mcts2 (sims 8)')).toEqual({ mean: 2, p90: 2, games: 1 });
    }
  });

  it('SEA-005 takes the default heuristic2 to be the variant with the default parameters, not the first listed', () => {
    const spec = (hash: string, params: Record<string, unknown>) => ({ params, paramsHash: hash });
    const [firstKey, firstValue] = Object.entries(DEFAULT_PARAMS2)[0] as [string, number];
    const aa = spec('aa-tuned', { ...DEFAULT_PARAMS2, [firstKey]: firstValue + 1 });
    const zz = spec('zz-default', { ...DEFAULT_PARAMS2 });
    const mk = (opponent: typeof aa, i: number, win: boolean): GameRecord => {
      const rec = fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'mcts2', b: 'heuristic2' }, winner: win ? 'a' : 'b', specs: { a: specOf(s8), b: opponent } });
      rec.ms = 1000 + i;
      return rec;
    };
    // Against the tuned variant mcts2 wins 4 of 4; against the default variant it wins 1 of 2.
    const records = [
      ...[0, 1, 2, 3].map((i) => mk(aa, i, true)),
      mk(zz, 0, true),
      mk(zz, 1, false),
    ];
    const d = buildLeaderboard(records, { resamples: 2 });
    expect(d.bots.filter((b) => b.id === 'heuristic2').map((b) => b.key).sort()[0]).toMatch(/#aa-tuned$/);
    const row = d.searchCompute?.find((r) => r.label === 'mcts2 (sims 8)');
    expect(row?.winRate).toMatchObject({ wins: 1, games: 2 });
  });

  it('SEA-005 puts the compute table after the rating tables and before the head-to-head tables', () => {
    const d = build(syntheticRecords());
    const md = renderMarkdown(d);
    const at = (h: string): number => md.indexOf(`\n## ${h}\n`);
    expect(at('Rating by scenario and side')).toBeGreaterThan(0);
    expect(at('Rating versus compute')).toBeGreaterThan(at('Rating by scenario and side'));
    expect(at('Head to head')).toBeGreaterThan(at('Rating versus compute'));
    const html = renderHtml(d);
    expect(html.indexOf('<h2>Rating versus compute</h2>')).toBeLessThan(html.indexOf('<h2>Head to head</h2>'));
    expect(html.indexOf('<h2>Rating versus compute</h2>')).toBeGreaterThan(html.indexOf('<h2>Rating by scenario and side</h2>'));
  });

  it('SEA-005 shows the budget in the Name column of the rating table too, and says that core-seconds are wall time', () => {
    const md = renderMarkdown(build(syntheticRecords()));
    const rows = section(md, 'Rating').slice(1);
    const s16 = rows.find((r) => r[0] === 'mcts2 (sims 16)') as string[];
    expect(s16[1]).toBe('Heuristic 2 with turn-level search (sims 16)');
    expect(rows.find((r) => r[0] === 'greedy2')?.[1]).toBe('greedy2');
    expect(md).toMatch(/wall time of a game in one worker/);
    expect(md).toMatch(/CPU time only when the games ran one per core/);
    expect(renderMarkdown(build(syntheticRecords().filter((r) => r.bots.a?.id !== 'mcts2' && r.bots.b?.id !== 'mcts2')))).toMatch(/wall time of a game in one worker/);
  });
});

describe('a leaderboard without a search bot', () => {
  const recs = syntheticRecords().filter((r) => !isSearch(r.bots.a?.id ?? '') && !isSearch(r.bots.b?.id ?? ''));
  const d = build(recs);

  it('SEA-005 has no rating-versus-compute table and keeps the plain labels', () => {
    expect(d.searchCompute).toBeUndefined();
    expect('searchCompute' in d).toBe(false);
    const md = renderMarkdown(d);
    expect(md).not.toMatch(/Rating versus compute/);
    expect(md).not.toMatch(/candidate difficulty levels/);
    expect(md).toContain('| heuristic2 |');
    expect(renderHtml(d)).not.toMatch(/Rating versus compute/);
  });
});

describe('RecordSummary cost', () => {
  it('SEA-005 carries the record ms so that the leaderboard can price a game', () => {
    const rec = game({ scenarioId: 'sk-s7', a: PLAYERS.s8 as Player, b: PLAYERS.random as Player, winner: 'a', ms: 1234 });
    expect(summarize(rec).ms).toBe(1234);
  });
});
