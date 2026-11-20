import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { hashValue } from '@asl/engine';
import type { GameDiagnostics } from './diagnostics';
import { taskKey, type GameTask, type PlayOptions } from './play';
import type { RunRef } from './provenance';
import { isVariantSpec, resolveVariant } from './variant';
import { RecordWriter, forEachRecord, scanFile, summarize, type GameRecord, type RecordMode, type RecordSummary } from './record';
import type { WorkerJob, WorkerReply } from './worker';

export interface PoolOptions {
  /** Worker threads to run; clamped to the number of tasks that are left to play. */
  workers: number;
  /** Directory of the `games-NNNN.jsonl.gz` files; created when missing. */
  outDir: string;
  run: RunRef;
  record: RecordMode;
  maxSteps?: number;
  /**
   * Fingerprints (`botFingerprint`) of the bot specs the tasks use, as the caller resolved them. Task keys, and so
   * resuming, are built from them; they are the only way to key a task with a remote bot. Workers resolve the specs
   * again and fail a game whose bot no longer matches.
   */
  fingerprints?: Record<string, string>;
  /** Called after each task settles (written or failed) with the number settled in this run and the number to play. */
  onProgress?(done: number, total: number): void;
  /** Records per file before the writer moves on to the next one. Default 2000 (see also `maxBytesPerFile`). */
  recordsPerFile?: number;
  /**
   * Uncompressed bytes per file before the writer moves on to the next one. Default 128 MiB: the web replay page
   * decompresses a whole file into one string, which V8 caps at about 512 MiB. A record larger than the limit gets a
   * file of its own.
   */
  maxBytesPerFile?: number;
  /**
   * The keys that are already played, when the caller has them (`doneKeys`, or the keys of the records it read): the pool
   * then does not read the output files for them again. Default: read them.
   */
  done?: Set<string>;
  /**
   * Wall-clock limit per game, in milliseconds, counted from the moment the worker starts the game. A game that is
   * still running after it is failed with reason `timeout`: its worker thread is terminated and replaced, and the
   * other tasks carry on. Default: no limit (a game then runs until it ends or `maxSteps`).
   */
  taskTimeoutMs?: number;
  /**
   * Called once for every record that was written, right after it was, with its summary and the game's context. A
   * throw from the hook ends the run like an unwritable output does. Tasks skipped because their key is in `done` (or
   * already in the output files) are not written again and so get no call: a resuming consumer loads the existing
   * records itself (`readSummaries`).
   */
  onRecord?(rec: RecordSummary, info: RecordInfo): void;
  /** The worker module to run. Default `./worker.ts`; a test hook for workers that misbehave. */
  workerScript?: URL;
  /** Test hook: the pool counts the worker threads it starts and sees exit, to show that none outlives the run. */
  workerCounts?: { started: number; exited: number };
}

/** What the record hook gets besides the summary. */
export interface RecordInfo {
  task: GameTask;
  /** Planner and fire-outcome errors Heuristic 2 swallowed in this game (zeros from a worker that does not report them). */
  diagnostics: GameDiagnostics;
}

/** Why a task has no record: the game threw (`error`), its worker died (`crash`) or it hit `taskTimeoutMs` (`timeout`). */
export type FailureReason = 'error' | 'crash' | 'timeout';

export interface PoolResult {
  written: number;
  skipped: number;
  failed: { key: string; error: string; reason: FailureReason }[];
}

const RECORDS_PER_FILE = 2000;
/** See `PoolOptions.maxBytesPerFile`. */
export const MAX_BYTES_PER_FILE = 128 * 1024 * 1024;

/**
 * `--import tsx` makes a worker load TypeScript sources and the workspace packages that point at them. A bare `tsx`
 * is resolved from the process's working directory, so it fails when the run starts outside the repo: pass the
 * loader's absolute URL, resolved from this module.
 */
const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const FILE_PATTERN = /^games-(\d+)\.jsonl\.gz$/;

function fileName(n: number): string {
  return `games-${String(n).padStart(4, '0')}.jsonl.gz`;
}

/** The output files of `outDir` as `[number, path]`, in number order. A missing directory has none. */
function outputFiles(outDir: string): [number, string][] {
  if (!existsSync(outDir)) return [];
  const found: [number, string][] = [];
  for (const name of readdirSync(outDir)) {
    const m = FILE_PATTERN.exec(name);
    if (m) found.push([Number(m[1]), join(outDir, name)]);
  }
  return found.sort((a, b) => a[0] - b[0]);
}

/**
 * The keys of every record in all `games-*.jsonl.gz` of `outDir`, so a resumed run skips finished tasks. A game cut by
 * a crash left no intact record, so its key is absent and the game is played again. A `capped` game is a complete
 * record and counts as done: a later run with a larger `maxSteps` does not replay it (use another output directory).
 */
export function doneKeys(outDir: string): Set<string> {
  const keys = new Set<string>();
  for (const [, path] of outputFiles(outDir)) forEachRecord(path, (r) => void keys.add(r.key));
  return keys;
}

/** The key of a task; one that cannot be keyed (an unknown scenario) gets a stand-in, and fails in the worker as it should. */
function keyOf(task: GameTask, fingerprints: Record<string, string> | undefined): string {
  try {
    return taskKey(task, fingerprints);
  } catch {
    return `unkeyed:${hashValue(task)}`;
  }
}

/**
 * The only writer: appends records to `games-NNNN.jsonl.gz`. It continues the last file, rotating to the next number
 * when a file holds `perFile` records or `maxBytes` uncompressed bytes.
 *
 * A last file with damage (a run was killed mid-member) is never appended to: the next run starts the next file
 * number. The web replay decodes a file as one gzip stream and stops at the first damaged member, so records
 * appended behind damage would be lost there; the damaged file itself is left as it is (the harness's own readers
 * skip the damage). The last file is only counted (streamed, nothing is parsed), not loaded.
 */
export class RotatingWriter {
  private writer: RecordWriter | null = null;
  private closed = false;
  private number: number;
  private count: number;
  private bytes: number;
  /** The file to continue is damaged: the next append opens the next number. */
  private startFresh = false;

  constructor(
    private readonly outDir: string,
    private readonly perFile: number,
    private readonly maxBytes: number = MAX_BYTES_PER_FILE,
  ) {
    const last = outputFiles(outDir).at(-1);
    this.number = last ? last[0] : 0;
    this.count = 0;
    this.bytes = 0;
    if (last) {
      const scan = scanFile(last[1]);
      this.count = scan.records;
      this.bytes = scan.bytes;
      this.startFresh = scan.truncated;
    }
  }

  append(rec: GameRecord): void {
    // Once closed the run is over: never reopen a file behind the caller's back.
    if (this.closed) throw new Error('RotatingWriter is closed');
    const line = JSON.stringify(rec) + '\n';
    const size = Buffer.byteLength(line, 'utf8');
    const full = this.number === 0 || this.startFresh || (this.count > 0 && (this.count >= this.perFile || this.bytes + size > this.maxBytes));
    if (full) {
      this.writer?.close();
      this.writer = null;
      this.number++;
      this.count = 0;
      this.bytes = 0;
      this.startFresh = false;
    }
    this.writer ??= new RecordWriter(join(this.outDir, fileName(this.number)));
    this.bytes += this.writer.appendLine(line);
    this.count++;
  }

  close(): void {
    this.closed = true;
    this.writer?.close();
    this.writer = null;
  }
}

const NO_DIAGNOSTICS: GameDiagnostics = { dispatchErrors: 0, outcomeThrows: 0 };

/**
 * Plays the tasks that are not yet in `outDir` on a pool of worker threads and appends each finished game to the
 * output files. The calling thread is the only writer. A game that throws in a worker, or a worker that dies
 * mid-task, is reported in `failed` (no record is written, so a resumed run tries it again) and the pool carries on,
 * with a fresh worker in the place of a dead one. With `taskTimeoutMs` a game that runs too long is failed the same way
 * (reason `timeout`) after its worker thread was terminated, which also stops a bot stuck in a loop. Tasks are not validated up front. If the output cannot be written
 * the run rejects, after every worker thread has been stopped; nothing is dispatched, respawned, written or reported
 * to `onProgress` once the returned promise has settled. A task with a malformed or invalid variant bot spec is the one
 * exception to "not validated": the run rejects before any worker is started.
 *
 * Tasks with the same key play the same game, so only the first of them is played and the repeats are dropped
 * (they are not counted in `skipped`): `written + skipped + failed.length` can be less than `tasks.length`.
 */
export async function runTasks(tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> {
  for (const task of tasks) {
    for (const spec of Object.values(task.bots)) if (isVariantSpec(spec)) resolveVariant(spec); // throws; no game with a bad variant is ever started
  }
  const done = opts.done ?? doneKeys(opts.outDir);
  const result: PoolResult = { written: 0, skipped: 0, failed: [] };
  const queue: { task: GameTask; key: string }[] = [];
  const seen = new Set<string>();
  for (const task of tasks) {
    const key = keyOf(task, opts.fingerprints);
    if (done.has(key)) result.skipped++;
    else if (!seen.has(key)) {
      seen.add(key);
      queue.push({ task, key });
    }
  }
  const total = queue.length;
  if (total === 0) return result;

  mkdirSync(opts.outDir, { recursive: true });
  const writer = new RotatingWriter(opts.outDir, opts.recordsPerFile ?? RECORDS_PER_FILE, opts.maxBytesPerFile ?? MAX_BYTES_PER_FILE);
  const playOpts: PlayOptions = {
    run: opts.run,
    record: opts.record,
    ...(opts.maxSteps !== undefined ? { maxSteps: opts.maxSteps } : {}),
    ...(opts.fingerprints !== undefined ? { fingerprints: opts.fingerprints } : {}),
  };
  const script = opts.workerScript ?? new URL('./worker.ts', import.meta.url);
  // Every worker ever started, so a failed run can stop them all; `exited` settles when the thread is gone.
  const started: { worker: Worker; exited: Promise<void> }[] = [];
  const live = new Set<Worker>();
  let next = 0;
  let settled = 0;
  // Set once the run is over (done or failed): nothing is dispatched, respawned or settled after it.
  let aborted = false;

  const settle = (): void => {
    settled++;
    opts.onProgress?.(settled, total);
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const finishIfIdle = (): void => {
        if (live.size === 0) resolve();
      };

      const startWorker = (): void => {
        if (aborted) return;
        const worker = new Worker(script, { execArgv: ['--import', TSX_LOADER] });
        live.add(worker);
        if (opts.workerCounts) opts.workerCounts.started++;
        let job: { task: GameTask; key: string } | null = null;
        let over = false;
        let markExited = (): void => {};
        let timer: NodeJS.Timeout | null = null;
        const disarm = (): void => {
          if (timer) clearTimeout(timer);
          timer = null;
        };
        started.push({ worker, exited: new Promise<void>((r) => (markExited = r)) });

        const dispatch = (): void => {
          if (aborted) return;
          const item = queue[next++];
          if (!item) {
            job = null;
            over = true;
            live.delete(worker);
            void worker.terminate().then(finishIfIdle, finishIfIdle);
            return;
          }
          job = item;
          const msg: WorkerJob = { task: item.task, opts: playOpts };
          worker.postMessage(msg);
        };

        // The game's wall-clock limit ran out: terminate the worker (a bot in a loop never yields) and replace it.
        const timedOut = (): void => {
          timer = null;
          const current = job;
          if (over || aborted || !current) return;
          over = true;
          live.delete(worker);
          void worker.terminate();
          job = null;
          result.failed.push({ key: current.key, error: `no result within ${opts.taskTimeoutMs} ms`, reason: 'timeout' });
          try {
            settle();
          } catch (e) {
            aborted = true;
            reject(e);
            return;
          }
          if (next < queue.length) startWorker();
          else finishIfIdle();
        };

        worker.on('message', (reply: WorkerReply) => {
          const current = job;
          if (!current || aborted) return;
          if ('started' in reply) {
            // The game begins now (the worker has loaded its code): the clock starts.
            if (opts.taskTimeoutMs !== undefined) {
              disarm();
              timer = setTimeout(timedOut, opts.taskTimeoutMs);
            }
            return;
          }
          disarm();
          try {
            if ('record' in reply) {
              writer.append(reply.record);
              result.written++;
              opts.onRecord?.(summarize(reply.record), { task: current.task, diagnostics: reply.diagnostics ?? NO_DIAGNOSTICS });
            } else {
              result.failed.push({ key: current.key, error: reply.error, reason: 'error' });
            }
            settle();
          } catch (e) {
            // The output cannot be written (or the progress callback threw): nothing more can be done for the run.
            aborted = true;
            reject(e);
            return;
          }
          dispatch();
        });

        // A worker that dies takes its task with it; a replacement picks up the rest of the queue.
        const died = (error: string): void => {
          disarm();
          if (over || aborted) return;
          over = true;
          live.delete(worker);
          if (job) {
            result.failed.push({ key: job.key, error, reason: 'crash' });
            job = null;
            settle();
          }
          if (next < queue.length) startWorker();
          else finishIfIdle();
        };
        worker.on('error', (e) => died(e instanceof Error ? e.message : String(e)));
        worker.on('exit', (code) => {
          if (opts.workerCounts) opts.workerCounts.exited++;
          markExited();
          died(`worker exited with code ${code}`);
        });

        dispatch();
      };

      const count = Math.max(1, Math.min(opts.workers, total));
      for (let i = 0; i < count; i++) startWorker();
    });
  } finally {
    // Whatever ended the run, stop every worker thread, wait until they are gone and only then close the output.
    aborted = true;
    for (const { worker } of started) void worker.terminate();
    await Promise.all(started.map((w) => w.exited));
    writer.close();
  }

  return result;
}
