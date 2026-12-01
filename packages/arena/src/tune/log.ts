import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MlflowClient, type MlflowMetric, type RunArtifact } from '../mlflow';
import type { RunManifest } from '../provenance';

/** The MLflow experiment of the tuner (the arena itself logs to `open-asl/arena`). */
export const TUNE_EXPERIMENT = 'open-asl/tune';

const MAX_PARAM_VALUE_CHARS = 6000;
const MAX_TAG_VALUE_CHARS = 5000;

/** The hosts the tuner logs to: this machine only (TUN-004). */
function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

/** Throws unless `uri` is an http(s) address of this machine; the message names the address (without credentials). */
export function assertLocalMlflowUri(uri: string): void {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    // The raw text is not echoed: it may carry credentials.
    throw new Error('the MLflow address is not a valid URL; only a local MLflow server is accepted');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('the MLflow address is not an http(s) URL; only a local MLflow server is accepted');
  }
  if (!isLocalHost(url.hostname)) {
    // scheme and host only: the userinfo, path and query are not echoed
    throw new Error(`MLflow address ${url.protocol}//${url.host} is not local; the tuner logs only to a local MLflow server (localhost, 127.x.x.x or ::1)`);
  }
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A parameter value as MLflow stores it: text, cut at the server limit. */
export function paramText(v: unknown): string {
  return clip(typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v)), MAX_PARAM_VALUE_CHARS);
}

/** Provenance tags of a tuning run: both repositories, the pinned engine, the command and the host. Pass a manifest already redacted for upload. */
export function tuneTags(m: RunManifest): Record<string, string> {
  const tags: Record<string, string> = {
    'git.commit': m.git.commit ?? 'unknown',
    'git.dirty': String(m.git.dirty),
    'engine.commit': m.engineGit.commit ?? 'unknown',
    'engine.dirty': String(m.engineGit.dirty),
    command: clip(m.command, MAX_TAG_VALUE_CHARS),
    host: m.env.hostname,
    stage: 'M1',
  };
  if (m.git.diffHash !== null) tags['git.diff_hash'] = m.git.diffHash;
  if (m.engineGit.diffHash !== null) tags['engine.diff_hash'] = m.engineGit.diffHash;
  return tags;
}

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface TuneMlflowOptions {
  client: MlflowClient;
  tags: Record<string, string>;
  /** Where `mlflow-pending.json` goes. */
  outDir: string;
  /** Receives one line when logging fails (once). */
  warn(message: string): void;
}

/**
 * MLflow logging of one tuning run that never throws. Everything that is logged is also kept in memory: when the server
 * cannot be reached (or answers with an error) the logger stops talking to it for the rest of the run and writes all of
 * it, metrics included, to `<outDir>/mlflow-pending.json`, rewritten as the run goes on, so that it can be sent later.
 */
export class TuneMlflow {
  runId: string | undefined;
  private failure: string | undefined;
  private failedAt: string | undefined;
  private runName = '';
  private params: Record<string, string> = {};
  private readonly metricLog: MlflowMetric[] = [];
  private readonly seen = new Set<string>();
  /** The leading `metricLog` entries the server has got. */
  private sent = 0;
  private finished = false;

  constructor(private readonly o: TuneMlflowOptions) {}

  /** True once the server has failed: the data is only queued from then on. */
  get queued(): boolean {
    return this.failure !== undefined;
  }

  private fail(e: unknown): void {
    if (this.failure !== undefined) return;
    this.failure = errorMessage(e);
    this.failedAt = new Date().toISOString();
    this.o.warn(`warning: MLflow logging failed (${this.failure}); the data is queued in ${join(this.o.outDir, 'mlflow-pending.json')}`);
  }

  private get pendingPath(): string {
    return join(this.o.outDir, 'mlflow-pending.json');
  }

  /** Adds metrics to the log unless the same key and step are in it already (a resumed run backfills generations the queue holds). */
  private remember(list: readonly MlflowMetric[]): void {
    for (const m of list) {
      const id = `${m.key}\n${m.step ?? 0}`;
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      this.metricLog.push(m);
    }
  }

  /** The queue an earlier invocation left, or null (absent, unreadable or not a tune queue). */
  private loadPending(): { runId: string | null; sent: number } | null {
    if (!existsSync(this.pendingPath)) return null;
    try {
      const p = JSON.parse(readFileSync(this.pendingPath, 'utf8')) as { experiment?: unknown; runId?: unknown; metrics?: unknown; sentMetrics?: unknown };
      if (p.experiment !== TUNE_EXPERIMENT || !Array.isArray(p.metrics)) return null;
      const metrics = (p.metrics as unknown[]).filter((m): m is MlflowMetric => typeof m === 'object' && m !== null && typeof (m as MlflowMetric).key === 'string' && typeof (m as MlflowMetric).value === 'number');
      this.remember(metrics);
      const sent = typeof p.sentMetrics === 'number' ? Math.min(Math.max(0, Math.floor(p.sentMetrics)), metrics.length) : 0;
      return { runId: typeof p.runId === 'string' ? p.runId : null, sent };
    } catch {
      return null;
    }
  }

  /** Sends the metrics the server has not got; `sent` advances only when the call succeeded. */
  private async flush(): Promise<void> {
    if (this.failure !== undefined || this.runId === undefined || this.sent >= this.metricLog.length) return;
    const upto = this.metricLog.length;
    try {
      await this.o.client.logBatch(this.runId, { metrics: this.metricLog.slice(this.sent) });
      this.sent = upto;
    } catch (e) {
      this.fail(e);
    }
  }

  private writePending(artifacts: RunArtifact[] = []): void {
    if (this.failure === undefined) return;
    try {
      mkdirSync(this.o.outDir, { recursive: true });
      const pending = {
        error: this.failure,
        failedAt: this.failedAt,
        experiment: TUNE_EXPERIMENT,
        runName: this.runName,
        runId: this.runId ?? null,
        params: this.params,
        tags: this.o.tags,
        metrics: this.metricLog,
        sentMetrics: this.sent,
        artifacts: artifacts.map((a) => ({ path: a.path, base64: Buffer.from(a.data).toString('base64') })),
      };
      writeFileSync(this.pendingPath, `${JSON.stringify(pending, null, 2)}\n`);
    } catch (e) {
      this.o.warn(`warning: cannot write mlflow-pending.json (${errorMessage(e)})`);
    }
  }

  /**
   * Creates the run (or continues `existingRunId`, a resumed run), logs the params, and replays the queue an earlier
   * invocation left in `mlflow-pending.json`: everything the server has not got (for the same run, the metrics after
   * the ones that were sent; for a new run, all). When the server is still down the queued metrics stay in the queue.
   */
  async start(name: string, params: Record<string, string>, startedAt: Date, existingRunId?: string): Promise<void> {
    this.runName = name;
    this.params = { ...params };
    const old = this.loadPending();
    try {
      if (existingRunId !== undefined) {
        this.runId = existingRunId;
      } else {
        const experimentId = await this.o.client.getOrCreateExperiment(TUNE_EXPERIMENT);
        this.runId = await this.o.client.createRun(experimentId, name, this.o.tags, startedAt.getTime());
        await this.o.client.logBatch(this.runId, { params: this.params });
      }
      this.sent = old !== null && old.runId === this.runId ? old.sent : 0;
      await this.flush();
      if (this.failure === undefined && old !== null) rmSync(this.pendingPath, { force: true });
    } catch (e) {
      this.fail(e);
    }
    if (this.failure !== undefined) this.writePending();
  }

  /** Logs metrics (kept for the pending file as well). */
  async metrics(list: MlflowMetric[]): Promise<void> {
    this.remember(list);
    await this.flush();
    this.writePending();
  }

  /** Uploads the artifacts and ends the run (`FINISHED`, or `FAILED` when the tuner stopped by an error). */
  async finish(artifacts: RunArtifact[], status: 'FINISHED' | 'FAILED'): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    if (this.failure === undefined && this.runId !== undefined) {
      try {
        for (const a of artifacts) await this.o.client.uploadArtifact(this.runId, a.path, a.data);
        await this.o.client.finish(this.runId, status);
      } catch (e) {
        this.fail(e);
      }
    } else if (this.runId !== undefined && status === 'FAILED') {
      try {
        await this.o.client.finish(this.runId, 'FAILED');
      } catch {
        /* the server is down; the pending file is what matters */
      }
    }
    this.writePending(artifacts);
  }
}
