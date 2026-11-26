import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGunzip } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GameTask } from '../src/play';
import { RotatingWriter, doneKeys, runTasks, type PoolOptions } from '../src/pool';
import type { RunRef } from '../src/provenance';
import { readRecords, scanFile, verifyRecord } from '../src/record';
import { fakeRecord } from './fixtures';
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
  chmodSync(outDir, 0o755); // a test may have made it read-only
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

  it('replays only the game cut by a crash: a file truncated by 10 bytes costs one task, and the replay goes to the next file', async () => {
    const all = tasks();
    expect((await runTasks(all, opts())).written).toBe(8);
    const file = join(outDir, 'games-0001.jsonl.gz');
    truncateSync(file, statSync(file).size - 10);
    expect(readRecords(file).truncated).toBe(true);
    expect(doneKeys(outDir).size).toBe(7);

    const third = await runTasks(all, opts());
    expect(third).toEqual({ written: 1, skipped: 7, failed: [] });
    // The damaged file is left alone; the replayed game is in a file of its own, where a sequential reader finds it.
    expect(files()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz']);
    expect(readRecords(file).records).toHaveLength(7);
    expect(readRecords(join(outDir, 'games-0002.jsonl.gz')).truncated).toBe(false);
    expect(readRecords(join(outDir, 'games-0002.jsonl.gz')).records).toHaveLength(1);
    const keys = new Set<string>();
    for (const f of files()) for (const r of readRecords(join(outDir, f)).records) keys.add(r.key);
    expect(keys.size).toBe(8);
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

describe('runTasks when the writer fails', () => {
  // A read-only directory does not stop root, so the failure cannot be provoked there.
  const asRoot = process.getuid?.() === 0;

  it.skipIf(asRoot)('rejects, stops every worker and neither respawns, reports nor writes after the rejection', async () => {
    const counts = { started: 0, exited: 0 };
    const progress: number[] = [];
    const all = tasks({ games: 12 });
    expect(all).toHaveLength(12);
    // The first file is open when the directory turns read-only, so the failure comes at the rotation to the second file.
    const run = runTasks(
      all,
      opts({
        workers: 3,
        recordsPerFile: 2,
        workerCounts: counts,
        onProgress: (d) => {
          progress.push(d);
          if (d === 1) chmodSync(outDir, 0o555);
        },
      }),
    );
    await expect(run).rejects.toThrow();

    // Every worker thread is gone by the time the rejection is seen, and none was started to replace one.
    expect(counts.exited).toBe(counts.started);
    expect(counts.started).toBeLessThanOrEqual(3);
    const progressAtRejection = progress.length;
    const sizeAtRejection = statSync(join(outDir, 'games-0001.jsonl.gz')).size;

    // Give a stray worker or writer time to show itself (a fixed wait, no assertion depends on how long it takes).
    await new Promise((r) => setTimeout(r, 3000));
    expect(progress).toHaveLength(progressAtRejection);
    expect(counts.started).toBe(counts.exited);
    expect(files()).toEqual(['games-0001.jsonl.gz']);
    expect(statSync(join(outDir, 'games-0001.jsonl.gz')).size).toBe(sizeAtRejection);
    chmodSync(outDir, 0o755);
    const read = readRecords(join(outDir, 'games-0001.jsonl.gz'));
    expect(read.records).toHaveLength(2);
    expect(read.truncated).toBe(false);
  }, TIMEOUT);
});

describe('doneKeys', () => {
  it('is empty for a missing or empty directory and ignores other files', () => {
    expect(doneKeys(join(outDir, 'missing')).size).toBe(0);
    mkdirSync(join(outDir, 'sub'));
    expect(doneKeys(outDir).size).toBe(0);
  });
});

/**
 * Reads a gzip file the way the web replay does: one sequential stream over all members that stops at the first damaged
 * one, keeping what was decoded before it. Returns the lines read.
 */
async function sequentialLines(path: string): Promise<string[]> {
  const gunzip = createGunzip();
  const chunks: Buffer[] = [];
  gunzip.on('data', (c: Buffer) => chunks.push(c));
  await new Promise<void>((resolve) => {
    gunzip.on('end', resolve);
    gunzip.on('error', () => resolve());
    gunzip.end(readFileSync(path));
  });
  return Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .filter((l) => {
      try {
        JSON.parse(l);
        return true;
      } catch {
        return false;
      }
    });
}

describe('runTasks with the done keys given', () => {
  it('uses them instead of reading the output files', async () => {
    const all = tasks({ games: 2 });
    expect((await runTasks(all, opts())).written).toBe(2);
    const keys = doneKeys(outDir);
    // An empty set says nothing is done, so the games are played again (a caller that passes the set owns its truth).
    expect((await runTasks(all, opts({ done: new Set() }))).written).toBe(2);
    expect(await runTasks(all, opts({ done: keys }))).toEqual({ written: 0, skipped: 2, failed: [] });
  }, TIMEOUT);
});

describe('RotatingWriter', () => {
  const rec = (n: number) => fakeRecord({ scenarioId: 'sk-s7', bots: { a: 'random', b: 'pass' }, winner: 'a', seed: `rot-${n}` });

  it('rotates on uncompressed bytes, with the record count as a second limit', () => {
    const size = Buffer.byteLength(JSON.stringify(rec(0)) + '\n');
    // Room for two records, never three: a file holds at most two even though perFile would allow ten.
    const w = new RotatingWriter(outDir, 10, size * 2 + size / 2);
    for (let i = 0; i < 5; i++) w.append(rec(i));
    w.close();
    expect(files()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz', 'games-0003.jsonl.gz']);
    for (const f of files()) expect(scanFile(join(outDir, f)).bytes).toBeLessThanOrEqual(size * 2 + size / 2);
    expect(files().map((f) => scanFile(join(outDir, f)).records)).toEqual([2, 2, 1]);

    const byCount = mkdtempSync(join(tmpdir(), 'arena-rot-'));
    try {
      const c = new RotatingWriter(byCount, 2, 1024 * 1024 * 1024);
      for (let i = 0; i < 5; i++) c.append(rec(i));
      c.close();
      expect(readdirSync(byCount).sort()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz', 'games-0003.jsonl.gz']);
    } finally {
      rmSync(byCount, { recursive: true, force: true });
    }
  });

  it('gives a record larger than the byte limit a file of its own', () => {
    const w = new RotatingWriter(outDir, 10, 10);
    for (let i = 0; i < 3; i++) w.append(rec(i));
    w.close();
    expect(files().map((f) => scanFile(join(outDir, f)).records)).toEqual([1, 1, 1]);
  });

  it('continues an intact last file after a restart, counting what it already holds', () => {
    const size = Buffer.byteLength(JSON.stringify(rec(0)) + '\n');
    const limit = size * 2 + size / 2;
    const first = new RotatingWriter(outDir, 10, limit);
    first.append(rec(0));
    first.close();
    const second = new RotatingWriter(outDir, 10, limit);
    second.append(rec(1));
    second.append(rec(2));
    second.close();
    expect(files().map((f) => scanFile(join(outDir, f)).records)).toEqual([2, 1]);
  });

  it('starts the next file after a crash left a damaged tail, so a sequential reader sees every later record', async () => {
    const first = new RotatingWriter(outDir, 10);
    for (let i = 0; i < 3; i++) first.append(rec(i));
    first.close();
    const file = join(outDir, 'games-0001.jsonl.gz');
    truncateSync(file, statSync(file).size - 20); // the crash: the last member is cut

    const resumed = new RotatingWriter(outDir, 10);
    for (let i = 3; i < 6; i++) resumed.append(rec(i));
    resumed.close();
    expect(files()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz']);

    // The web replay stops at the damaged member of file 1 (it reads 2 records there), but file 2 is clean.
    expect(await sequentialLines(file)).toHaveLength(2);
    expect(await sequentialLines(join(outDir, 'games-0002.jsonl.gz'))).toHaveLength(3);
    // Appending behind the damage instead would have lost these three to the sequential reader.
    expect(readRecords(file).truncated).toBe(true);
    expect(readRecords(join(outDir, 'games-0002.jsonl.gz')).truncated).toBe(false);
  });

  it('opens the next file after a restart when the last one is full by count', () => {
    const w = new RotatingWriter(outDir, 3);
    for (let i = 0; i < 3; i++) w.append(rec(i));
    w.close();
    const again = new RotatingWriter(outDir, 3);
    again.append(rec(9));
    again.close();
    // The file was full by count, so the restart opened the next one.
    expect(files()).toEqual(['games-0001.jsonl.gz', 'games-0002.jsonl.gz']);
  });
});
