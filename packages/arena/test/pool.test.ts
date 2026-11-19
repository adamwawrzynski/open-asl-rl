import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GameTask } from '../src/play';
import { doneKeys, runTasks, type PoolOptions } from '../src/pool';
import type { RunRef } from '../src/provenance';
import { readRecords, verifyRecord } from '../src/record';
import { expandTasks } from '../src/tasks';

// Worker threads load the TypeScript sources through tsx, and a loaded machine is slow: no timing assertions, generous limits.
const TIMEOUT = 120_000;

const RUN: RunRef = {
  id: 'run-pool',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

let outDir: string;
beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), 'arena-pool-'));
});
afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

function tasks(over: { games?: number; bots?: string[]; seedPrefix?: string } = {}): GameTask[] {
  return expandTasks({ scenarios: ['sk-s7'], bots: ['pass'], games: 8, los: 'grid', seedPrefix: 'pool', ...over });
}

function opts(over: Partial<PoolOptions> = {}): PoolOptions {
  return { workers: 2, outDir, run: RUN, record: 'actions', ...over };
}

function files(): string[] {
  return readdirSync(outDir).filter((f) => f.startsWith('games-')).sort();
}

describe('runTasks', () => {
  it('plays 8 tasks on 2 workers into one clean file, then skips them all on a second run', async () => {
    const all = tasks();
    expect(all).toHaveLength(8);
    const progress: [number, number][] = [];
    const first = await runTasks(all, opts({ onProgress: (d, t) => progress.push([d, t]) }));
    expect(first).toEqual({ written: 8, skipped: 0, failed: [] });
    expect(progress).toHaveLength(8);
    expect(progress.at(-1)).toEqual([8, 8]);
    expect(progress.map(([d]) => d)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    expect(files()).toEqual(['games-0001.jsonl.gz']);
    const read = readRecords(join(outDir, 'games-0001.jsonl.gz'));
    expect(read.truncated).toBe(false);
    expect(read.records).toHaveLength(8);
    for (const rec of read.records) expect(verifyRecord(rec)).toEqual({ ok: true, errors: [] });
    expect(doneKeys(outDir).size).toBe(8);

    const second = await runTasks(all, opts());
    expect(second).toEqual({ written: 0, skipped: 8, failed: [] });
    expect(files()).toEqual(['games-0001.jsonl.gz']);
  }, TIMEOUT);

  it('records a task that throws in the worker as failed and writes the rest', async () => {
    const good = tasks({ games: 4 });
    const bad: GameTask = { ...good[0]!, scenarioId: 'nope' };
    const result = await runTasks([bad, ...good], opts());
    expect(result.written).toBe(4);
    expect(result.skipped).toBe(0);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.error).toContain('unknown scenario');
    expect(readRecords(join(outDir, 'games-0001.jsonl.gz')).records).toHaveLength(4);

    // A failed task leaves no record, so a resumed run tries it again.
    const again = await runTasks([bad, ...good], opts());
    expect(again.written).toBe(0);
    expect(again.skipped).toBe(4);
    expect(again.failed).toHaveLength(1);
  }, TIMEOUT);

  it('replays only the game cut by a crash: a file truncated by 10 bytes costs one task', async () => {
    const all = tasks();
    expect((await runTasks(all, opts())).written).toBe(8);
    const file = join(outDir, 'games-0001.jsonl.gz');
    truncateSync(file, statSync(file).size - 10);
    expect(readRecords(file).truncated).toBe(true);
    expect(doneKeys(outDir).size).toBe(7);

    const third = await runTasks(all, opts());
    expect(third).toEqual({ written: 1, skipped: 7, failed: [] });
    const read = readRecords(file);
    expect(read.records).toHaveLength(8);
    expect(new Set(read.records.map((r) => r.key)).size).toBe(8);
    expect(doneKeys(outDir).size).toBe(8);
  }, TIMEOUT);

  it('works with more workers than tasks and with a single worker', async () => {
    const two = tasks({ games: 2 });
    expect(await runTasks(two, opts({ workers: 16 }))).toEqual({ written: 2, skipped: 0, failed: [] });
    const other = tasks({ games: 2, seedPrefix: 'single' });
    expect(await runTasks(other, opts({ workers: 1 }))).toEqual({ written: 2, skipped: 0, failed: [] });
    expect(readRecords(join(outDir, 'games-0001.jsonl.gz')).records).toHaveLength(4);
  }, TIMEOUT);

  it('does nothing and creates no file for an empty task list', async () => {
    expect(await runTasks([], opts())).toEqual({ written: 0, skipped: 0, failed: [] });
    expect(files()).toEqual([]);
  }, TIMEOUT);

  it('plays mixed bots and keeps trajectories when asked', async () => {
    const mixed = tasks({ games: 2, bots: ['random', 'pass'] });
    expect(mixed.length).toBeGreaterThan(0);
    const result = await runTasks(mixed, opts({ record: 'trajectory', maxSteps: 40 }));
    expect(result.written).toBe(mixed.length);
    const { records } = readRecords(join(outDir, 'games-0001.jsonl.gz'));
    for (const rec of records) {
      expect(rec.trajectory).toBeDefined();
      expect(rec.steps).toBeLessThanOrEqual(40);
    }
  }, TIMEOUT);

  it('rotates to the next file after recordsPerFile records and reads all files for the done keys', async () => {
    const all = tasks();
    expect((await runTasks(all, opts({ recordsPerFile: 3 }))).written).toBe(8);
    expect(files()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz', 'games-0003.jsonl.gz']);
    expect(readRecords(join(outDir, 'games-0001.jsonl.gz')).records).toHaveLength(3);
    expect(readRecords(join(outDir, 'games-0003.jsonl.gz')).records).toHaveLength(2);
    expect(doneKeys(outDir).size).toBe(8);

    // A resumed run continues in the last file until it is full.
    const more = tasks({ seedPrefix: 'more', games: 4 });
    expect((await runTasks(more, opts({ recordsPerFile: 3 }))).written).toBe(4);
    expect(files()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz', 'games-0003.jsonl.gz', 'games-0004.jsonl.gz']);
    expect(readRecords(join(outDir, 'games-0003.jsonl.gz')).records).toHaveLength(3);
    expect(readRecords(join(outDir, 'games-0004.jsonl.gz')).records).toHaveLength(3);
  }, TIMEOUT);

  it('treats a worker that dies mid-task as a failed task and carries on with a replacement', async () => {
    const all = [...tasks({ games: 2, seedPrefix: 'a' }), ...tasks({ games: 2, seedPrefix: 'boom' }).slice(0, 1), ...tasks({ games: 4, seedPrefix: 'b' })];
    const result = await runTasks(all, opts({ workers: 1, workerScript: new URL('./fixtures/crash-worker.ts', import.meta.url) }));
    expect(result.written).toBe(6);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.error).toContain('worker blew up');
    expect(readRecords(join(outDir, 'games-0001.jsonl.gz')).records).toHaveLength(6);
  }, TIMEOUT);
});

describe('doneKeys', () => {
  it('is empty for a missing or empty directory and ignores other files', () => {
    expect(doneKeys(join(outDir, 'missing')).size).toBe(0);
    mkdirSync(join(outDir, 'sub'));
    expect(doneKeys(outDir).size).toBe(0);
  });
});
