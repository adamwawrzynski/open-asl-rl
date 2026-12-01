import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as bots from '@asl/bots';
import * as h2 from '../../../vendor/open-asl/packages/bots/src/heuristic2';
import { fireDiagnostics } from '../../../vendor/open-asl/packages/bots/src/heuristic2/fire';
import { policyDiagnostics } from '../../../vendor/open-asl/packages/bots/src/heuristic2/policy';
import { diagnosticsSince, readDiagnostics } from '../src/diagnostics';
import { tallyGauntlet, type GauntletTask } from '../src/gauntlet';
import { taskKey, type GameTask } from '../src/play';
import { runTasks, type PoolOptions } from '../src/pool';
import type { RunRef } from '../src/provenance';
import { readRecords, type RecordSummary } from '../src/record';
import { registerStubBots, unregisterStubBots } from './fixtures/stub-bots';

// The pool starts worker threads that load TypeScript through tsx; a loaded machine is slow, so only generous limits.
const TIMEOUT = 60_000;
const STUB_WORKER = new URL('./fixtures/stub-worker.ts', import.meta.url);
const HANG_WORKER = new URL('./fixtures/hang-worker.ts', import.meta.url);

const RUN: RunRef = {
  id: 'run-watchdog',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

beforeAll(registerStubBots);
afterAll(unregisterStubBots);

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'arena-watchdog-'));
});
afterEach(() => rmSync(outDir, { recursive: true, force: true }));

function task(a: string, b: string, seed: string): GameTask {
  // sk-s7: american (am) and german (ge) sides.
  return { scenarioId: 'sk-s7', balance: [], los: 'grid', bots: { am: a, ge: b }, seed, mirror: false };
}

function opts(over: Partial<PoolOptions> = {}): PoolOptions {
  return { workers: 1, outDir, run: RUN, record: 'actions', workerScript: STUB_WORKER, ...over };
}

/**
 * Options for the tests with a 200 ms limit: their worker plays only the hanging game for real and answers the others
 * at once, so a loaded machine cannot turn a good game into a timeout.
 */
function limited(over: Partial<PoolOptions> = {}): PoolOptions {
  return opts({ taskTimeoutMs: 200, workerScript: HANG_WORKER, ...over });
}

describe('watchdog', () => {
  for (const hang of ['hang-sync', 'hang-async']) {
    it(`[ARN-004] hung game (${hang}): reported as failed with reason timeout, the worker is replaced and all other tasks complete`, async () => {
      const hung = task(hang, hang, 'hung');
      const good = [0, 1, 2, 3].map((k) => task('pass', 'pass', `ok-${k}`));
      const counts = { started: 0, exited: 0 };
      const progress: number[] = [];
      const t0 = performance.now();
      // One worker: the tasks after the hung one can only run if the pool terminated the worker and started another.
      const result = await runTasks([hung, ...good], limited({ workerCounts: counts, onProgress: (d) => progress.push(d) }));
      const elapsed = performance.now() - t0;

      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]!.reason).toBe('timeout');
      expect(result.failed[0]!.key).toBe(taskKey(hung));
      expect(result.written).toBe(4);
      expect(progress).toEqual([1, 2, 3, 4, 5]);
      expect(counts.started).toBe(2); // the first worker was replaced once
      expect(counts.exited).toBe(2); // and none outlives the run
      expect(readRecords(join(outDir, 'games-0001.jsonl.gz')).records).toHaveLength(4);
      // Terminating is wall-clock: the hung game costs about the limit, not minutes.
      expect(elapsed).toBeLessThan(30_000);
    }, TIMEOUT);
  }

  it('[ARN-004] real worker: hung game is terminated and replaced', async () => {
    // The real src/worker.ts (through stub-worker.ts, which only adds the stub bots): the watchdog depends on its `started` message.
    const hung = task('hang-sync', 'pass', 'real-hung');
    const good = task('pass', 'pass', 'real-ok');
    const counts = { started: 0, exited: 0 };
    const result = await runTasks([hung, good], opts({ taskTimeoutMs: 2500, maxSteps: 5, workerCounts: counts }));
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.reason).toBe('timeout');
    expect(result.failed[0]!.key).toBe(taskKey(hung));
    expect(result.written).toBe(1);
    expect(counts).toEqual({ started: 2, exited: 2 });
  }, TIMEOUT);

  it('[ARN-004] several hung games on several workers do not stop the others', async () => {
    const hung = [0, 1, 2].map((k) => task('hang-sync', 'pass', `hung-${k}`));
    const good = [0, 1, 2, 3, 4, 5].map((k) => task('pass', 'pass', `ok-${k}`));
    const result = await runTasks([...hung, ...good], limited({ workers: 2 }));
    expect(result.failed.map((f) => f.reason)).toEqual(['timeout', 'timeout', 'timeout']);
    expect(result.written).toBe(6);
  }, TIMEOUT);

  it('[ARN-004] a failed game that is not a timeout carries another reason', async () => {
    const result = await runTasks([{ ...task('pass', 'pass', 'x'), scenarioId: 'nope' }], opts({ taskTimeoutMs: 5000 }));
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.reason).toBe('error');
  }, TIMEOUT);

  it('[ARN-004] no limit means no watchdog: games run as long as they need', async () => {
    const result = await runTasks([task('pass', 'pass', 'free')], opts());
    expect(result).toEqual({ written: 1, skipped: 0, failed: [] });
  }, TIMEOUT);
});

describe('pool input', () => {
  it('[ARN-001] a task with a malformed or invalid variant spec rejects the run before any worker is started', async () => {
    const counts = { started: 0, exited: 0 };
    const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
    for (const spec of ['heuristic2+garbage', `heuristic2+${b64('{"wKil":2}')}`, `heuristic2+${b64('{"wKill":1e999}')}`]) {
      await expect(runTasks([task('pass', 'pass', 'ok'), task(spec, 'pass', 'bad')], opts({ workerCounts: counts }))).rejects.toThrow(/variant|wKil/);
    }
    expect(counts).toEqual({ started: 0, exited: 0 });
    expect(readdirSync(outDir)).toEqual([]);
  });
});

describe('failure accounting', () => {
  const A = 'heuristic2';
  function gauntletTasks(): GauntletTask[] {
    return Array.from({ length: 10 }, (_, k) => ({
      ...task(A, 'pass', `g-${k}`),
      candidate: A,
      candidateSide: 'am',
    }));
  }

  it('[ARN-004] the denominator is never reduced: one failed game of 10 leaves the win rate wins / 10', () => {
    const tasks = gauntletTasks();
    const outcomes = new Map<string, { winner: string | null }>();
    // Nine games finished: 6 wins for the candidate, 2 losses, 1 draw; the tenth failed (no record).
    tasks.slice(0, 9).forEach((t, i) => outcomes.set(taskKey(t), { winner: i < 6 ? 'am' : i < 8 ? 'ge' : null }));
    const tally = tallyGauntlet(tasks, outcomes).get(A)!;
    expect(tally).toMatchObject({ games: 10, wins: 6, failed: 1 });
    expect(tally.wins / tally.games).toBe(0.6);
  });

  it('[ARN-004] a capped game and a game the candidate lost count as non-wins; a win on the defender seat counts for a defender candidate', () => {
    const tasks = gauntletTasks().slice(0, 3);
    const outcomes = new Map<string, { winner: string | null }>([
      [taskKey(tasks[0]!), { winner: null }],
      [taskKey(tasks[1]!), { winner: 'ge' }],
      [taskKey(tasks[2]!), { winner: 'am' }],
    ]);
    expect(tallyGauntlet(tasks, outcomes).get(A)).toMatchObject({ games: 3, wins: 1, failed: 0 });
    const defending = tasks.map((t) => ({ ...t, candidateSide: 'ge' }));
    expect(tallyGauntlet(defending, outcomes).get(A)).toMatchObject({ games: 3, wins: 1 });
  });
});

describe('record hook and diagnostics', () => {
  it('[ARN-004] the record hook is called once for every written record, with the result and the game diagnostics', async () => {
    const tasks = [0, 1, 2].map((k) => task('noisy', 'pass', `n-${k}`));
    const seen: { rec: RecordSummary; diag: { dispatchErrors: number; outcomeThrows: number } }[] = [];
    // One worker plays all three games: the diagnostics are per game (deltas), not cumulative over the worker's life.
    const result = await runTasks(tasks, opts({ onRecord: (rec, info) => seen.push({ rec, diag: info.diagnostics }) }));
    expect(result.written).toBe(3);
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((s) => s.rec.key))).toEqual(new Set(tasks.map((t) => taskKey(t))));
    for (const { rec, diag } of seen) {
      expect(rec.result).not.toBeNull();
      expect(rec.result!.winner === null || typeof rec.result!.winner === 'string').toBe(true);
      expect(diag).toEqual({ dispatchErrors: 1, outcomeThrows: 2 });
    }
    // The records on disk are the ones the hook saw.
    const onDisk = readRecords(join(outDir, 'games-0001.jsonl.gz')).records.map((r) => r.key);
    expect(onDisk.sort()).toEqual(seen.map((s) => s.rec.key).sort());
  }, TIMEOUT);

  it('[ARN-004] the hook is not called for a failed game, and a game of the real bots reports zero errors', async () => {
    const failing = { ...task('pass', 'pass', 'f'), scenarioId: 'nope' };
    const real = task('heuristic2', 'pass', 'real');
    const seen: { key: string; diag: unknown }[] = [];
    const result = await runTasks([failing, real], opts({ onRecord: (rec, info) => seen.push({ key: rec.key, diag: info.diagnostics }) }));
    expect(result.failed).toHaveLength(1);
    expect(seen).toEqual([{ key: taskKey(real), diag: { dispatchErrors: 0, outcomeThrows: 0 } }]);
  }, TIMEOUT);

  it('[ARN-004] the diagnostics are the deltas of the counters since a reading', () => {
    const before = readDiagnostics();
    expect(before).toEqual({ dispatchErrors: policyDiagnostics.dispatchErrors, outcomeThrows: fireDiagnostics.outcomeThrows });
    policyDiagnostics.dispatchErrors += 3;
    fireDiagnostics.outcomeThrows += 5;
    expect(diagnosticsSince(before)).toEqual({ dispatchErrors: 3, outcomeThrows: 5 });
    expect(diagnosticsSince(readDiagnostics())).toEqual({ dispatchErrors: 0, outcomeThrows: 0 });
  });

  it('[ARN-004] the counters are those of the bots the arena plays with (one module instance)', () => {
    // The package exports only its index, so the arena reads the counters by path; this pins that it is the same module graph.
    expect(h2.makeHeuristic2Bot).toBe(bots.makeHeuristic2Bot);
    expect(h2.policyDiagnostics).toBe(policyDiagnostics);
  });
});
