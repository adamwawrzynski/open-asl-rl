import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SearchStats } from '@asl/bots';
import { tallyGauntlet, type GauntletTask } from '../src/gauntlet';
import { playGame, taskKey, type GameTask } from '../src/play';
import { runTasks, type PoolOptions } from '../src/pool';
import type { RunRef } from '../src/provenance';
import { readRecords, summarize, verifyRecord, type GameRecord, type RecordSummary } from '../src/record';
import { encodeVariant } from '../src/variant';
import type { WorkerJob, WorkerReply } from '../src/worker';
import { registerStubBots, unregisterStubBots } from './fixtures/stub-bots';

// Real games of the search bots on the cheapest scenario with a tiny budget (about 4 s each); a loaded machine is slower, so only generous limits.
const TIMEOUT = 120_000;
const CRASH_WORKER = new URL('./fixtures/crash-worker.ts', import.meta.url);
const HANG_WORKER = new URL('./fixtures/hang-worker.ts', import.meta.url);

const RUN: RunRef = {
  id: 'run-search-stats',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

/** Two presets and four simulations: every search of the game is a real UCB search of four rollouts. */
const MCTS = encodeVariant('mcts2', { sims: 4, presets: ['default', 'allin'] });
const GREEDY = encodeVariant('greedy2', { k: 2 });

beforeAll(registerStubBots);
afterAll(unregisterStubBots);

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'arena-search-stats-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

/** sk-s7: american (am) and german (ge) sides. */
function task(am: string, ge: string, seed: string): GameTask {
  return { scenarioId: 'sk-s7', balance: [], los: 'grid', bots: { am, ge }, seed, mirror: false };
}

function opts(over: Partial<PoolOptions> = {}): PoolOptions {
  return { workers: 1, outDir, run: RUN, record: 'actions', ...over };
}

/** The statistics a finished search game must show for a seat that searched `searches` times with four rollouts each. */
function expectMctsStats(stats: SearchStats | undefined): SearchStats {
  expect(stats).toBeDefined();
  const s = stats!;
  expect(s.searches).toBeGreaterThan(0);
  expect(s.rollouts).toBe(4 * s.searches);
  expect(s.wallMs).toBeGreaterThan(0);
  expect(Object.keys(s.presetCounts).every((name) => name === 'default' || name === 'allin')).toBe(true);
  expect(Object.values(s.presetCounts).reduce((a, b) => a + b, 0)).toBe(s.searches);
  expect(s.decisions).toBeGreaterThanOrEqual(s.searches);
  expect(s.swallowedErrors).toBe(0);
  return s;
}

describe('search statistics in the record', () => {
  it('[SEA-002] a game with an mcts2 seat carries searches, rollouts, search milliseconds and preset counts for that seat only', async () => {
    const record = await playGame(task(MCTS, 'heuristic2', 'stats-1'), { run: RUN, record: 'actions' });
    expect(record.capped).toBe(false);
    expect(Object.keys(record.searchStats ?? {})).toEqual(['am']); // the heuristic2 seat has none
    expectMctsStats(record.searchStats!.am);
    // The statistics are plain JSON that survives the record file, and the record is still a record that replays.
    expect(JSON.parse(JSON.stringify(record)).searchStats).toEqual(record.searchStats);
    expect(verifyRecord(record)).toEqual({ ok: true, errors: [] });
  }, TIMEOUT);

  it('[SEA-002] each seat that plays a search bot has its own statistics: greedy2 reports no rollouts and no preset counts', async () => {
    const record = await playGame(task(MCTS, GREEDY, 'stats-2'), { run: RUN, record: 'actions' });
    expect(Object.keys(record.searchStats ?? {}).sort()).toEqual(['am', 'ge']);
    expectMctsStats(record.searchStats!.am);
    const greedy = record.searchStats!.ge!;
    expect(greedy.searches).toBeGreaterThan(0);
    expect(greedy).toMatchObject({ rollouts: 0, presetCounts: {}, swallowedErrors: 0 });
  }, TIMEOUT);

  it('[SEA-002] a game without a search bot has no statistics field at all', async () => {
    const record = await playGame(task('pass', 'heuristic2', 'stats-3'), { run: RUN, record: 'actions', maxSteps: 40 });
    expect(Object.hasOwn(record, 'searchStats')).toBe(false);
    expect(Object.hasOwn(summarize(record), 'searchStats')).toBe(false);
  }, TIMEOUT);

  it('[SEA-002] the summary the record hook gets carries the statistics of the record', async () => {
    const record = await playGame(task('heuristic2', MCTS, 'stats-4'), { run: RUN, record: 'actions', maxSteps: 80 });
    expect(Object.keys(record.searchStats ?? {})).toEqual(['ge']);
    expect(summarize(record).searchStats).toEqual(record.searchStats);
  }, TIMEOUT);
});

describe('search statistics in the worker reply and the pool', () => {
  it('[SEA-002] the reply of a real worker thread carries the record with the statistics', async () => {
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const worker = new Worker(new URL('../src/worker.ts', import.meta.url), { execArgv: ['--import', loader] });
    try {
      const reply = await new Promise<WorkerReply>((resolve, reject) => {
        worker.on('message', (m: WorkerReply) => 'started' in m || resolve(m));
        worker.on('error', reject);
        worker.postMessage({ task: task(MCTS, 'heuristic2', 'stats-5'), opts: { run: RUN, record: 'actions' } } satisfies WorkerJob);
      });
      expect('record' in reply).toBe(true);
      const record = (reply as { record: GameRecord }).record;
      expect(Object.keys(record.searchStats ?? {})).toEqual(['am']);
      expectMctsStats(record.searchStats!.am);
    } finally {
      await worker.terminate();
    }
  }, TIMEOUT);

  it('[SEA-002] the pool writes the statistics into the record file and hands them to the record hook', async () => {
    const seen: RecordSummary[] = [];
    const result = await runTasks([task(MCTS, 'heuristic2', 'stats-6')], opts({ onRecord: (rec) => seen.push(rec) }));
    expect(result).toEqual({ written: 1, skipped: 0, failed: [] });
    const onDisk = readRecords(join(outDir, 'games-0001.jsonl.gz')).records[0]!;
    expectMctsStats(onDisk.searchStats?.am);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.searchStats).toEqual(onDisk.searchStats);
  }, TIMEOUT);
});

describe('failed games of a search bot', () => {
  /** What an evaluator does: outcomes by task key from the record hook (the pool makes no call for a failed game). */
  function outcomesOf(seen: RecordSummary[]): Map<string, { winner: string | null; searchStats?: RecordSummary['searchStats'] }> {
    return new Map(seen.map((s) => [s.key, { winner: s.result?.winner ?? null, ...(s.searchStats ? { searchStats: s.searchStats } : {}) }]));
  }
  const gauntlet = (t: GameTask): GauntletTask => ({ ...t, candidate: MCTS, candidateSide: 'am' });

  it('[SEA-002] a game whose worker crashed stays in the count as a non-win and its statistics are unavailable', async () => {
    const good = gauntlet(task(MCTS, 'heuristic2', 'ok-1'));
    const crashed = gauntlet(task(MCTS, 'heuristic2', 'boom-1'));
    const seen: RecordSummary[] = [];
    const result = await runTasks([crashed, good], opts({ workerScript: CRASH_WORKER, onRecord: (rec) => seen.push(rec) }));
    expect(result.written).toBe(1);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toMatchObject({ key: taskKey(crashed), reason: 'crash' });

    const tally = tallyGauntlet([crashed, good], outcomesOf(seen)).get(MCTS)!;
    expect(tally).toMatchObject({ games: 2, failed: 1 });
    expect(tally.wins).toBeLessThanOrEqual(1); // the rate is wins / 2, never wins / 1
    expect(tally.searchStats).toMatchObject({ available: 1, unavailable: 1 });
    expectMctsStats(tally.searchStats!.total);
  }, TIMEOUT);

  it('[SEA-002] a game that timed out leaves no record: one game, no win, statistics unavailable', async () => {
    const hung = gauntlet(task(MCTS, 'hang-sync', 'hung-1'));
    const seen: RecordSummary[] = [];
    // The hang-worker plays a game with a hanging stub bot for real, so that the watchdog has to end it.
    const result = await runTasks([hung], opts({ workerScript: HANG_WORKER, taskTimeoutMs: 200, onRecord: (rec) => seen.push(rec) }));
    expect(result.written).toBe(0);
    expect(result.failed).toMatchObject([{ key: taskKey(hung), reason: 'timeout' }]);
    expect(tallyGauntlet([hung], outcomesOf(seen)).get(MCTS)).toMatchObject({
      games: 1,
      wins: 0,
      failed: 1,
      searchStats: { available: 0, unavailable: 1 },
    });
  }, TIMEOUT);

  it('[SEA-002] one failed game of 20 leaves the win rate wins / 20 and its statistics unavailable', () => {
    const stats = (searches: number): SearchStats => ({
      decisions: searches + 3,
      searches,
      rollouts: 4 * searches,
      truncatedRollouts: 0,
      wallMs: 10 * searches,
      presetCounts: { default: searches - 1, allin: 1 },
      fallbacks: 2,
      swallowedErrors: 0,
      unequalDecisions: 0,
      lastError: null,
    });
    const tasks = Array.from({ length: 20 }, (_, k) => gauntlet(task(MCTS, 'heuristic2', `rate-${k}`)));
    const outcomes = new Map<string, { winner: string | null; searchStats?: RecordSummary['searchStats'] }>();
    tasks.slice(0, 19).forEach((t, i) => outcomes.set(taskKey(t), { winner: i < 12 ? 'am' : 'ge', searchStats: { am: stats(i + 2), ge: stats(99) } }));
    const tally = tallyGauntlet(tasks, outcomes).get(MCTS)!;
    expect(tally).toMatchObject({ games: 20, wins: 12, failed: 1 });
    expect(tally.wins / tally.games).toBe(0.6);
    // The candidate's own seat is summed over the 19 games that have statistics (2 + ... + 20 searches), the opponent's seat is not.
    const searches = (19 * 22) / 2;
    expect(tally.searchStats).toMatchObject({ available: 19, unavailable: 1 });
    expect(tally.searchStats!.total).toMatchObject({
      decisions: searches + 3 * 19,
      searches,
      rollouts: 4 * searches,
      wallMs: 10 * searches,
      presetCounts: { default: searches - 19, allin: 19 },
      fallbacks: 38,
      swallowedErrors: 0,
    });
  });

  it('[SEA-002] a candidate that is not a search bot has no statistics to be unavailable', () => {
    const plain = (k: number): GauntletTask => ({ ...task('heuristic2', 'pass', `plain-${k}`), candidate: 'heuristic2', candidateSide: 'am' });
    const tally = tallyGauntlet([plain(0), plain(1)], new Map([[taskKey(plain(0)), { winner: 'am' }]])).get('heuristic2')!;
    expect(tally).toMatchObject({ games: 2, wins: 1, failed: 1 });
    expect(tally.searchStats).toBeNull();
  });
});
