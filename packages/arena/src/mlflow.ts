import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunManifest } from './provenance';

/** MLflow server-side limits per `runs/log-batch` call. */
const MAX_METRICS_PER_BATCH = 1000;
const MAX_PARAMS_PER_BATCH = 100;
const MAX_TAGS_PER_BATCH = 100;
const MAX_BATCH_ENTITIES = 1000;
const MAX_PARAM_VALUE_CHARS = 6000;
const REQUEST_TIMEOUT_MS = 30_000;

export const MLFLOW_EXPERIMENT = 'open-asl/arena';

export interface MlflowMetric {
  key: string;
  value: number;
  step?: number;
}

export interface MlflowBatch {
  params?: Record<string, string>;
  metrics?: MlflowMetric[];
  tags?: Record<string, string>;
}

export interface RunSummary {
  gamesTotal: number;
  gamesCapped: number;
  winRates: Record<string, number>;
}

/** What a caller may add to a logged run: more metrics (each with its step, e.g. the iteration of a training loop) and tags (they replace the defaults of the same name). */
export interface RunExtra {
  metrics?: MlflowMetric[];
  tags?: Record<string, string>;
}

export interface RunArtifact {
  path: string;
  data: Uint8Array;
}

interface RunInfoReply {
  run?: { info?: { artifact_uri?: string; experiment_id?: string } };
}

const pairs = (o: Record<string, string>): { key: string; value: string }[] =>
  Object.entries(o).map(([key, value]) => ({ key, value }));

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Minimal MLflow tracking client over the REST API (no SDK). Artifacts go through the
 * server's artifact proxy, so the server must run with `--serve-artifacts`.
 */
export class MlflowClient {
  private readonly base: string;
  private readonly artifactRoots = new Map<string, string>();

  constructor(
    baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private async request(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    init: { query?: Record<string, string>; json?: unknown; raw?: Uint8Array } = {},
  ): Promise<{ status: number; ok: boolean; text: string }> {
    const qs = init.query ? `?${new URLSearchParams(init.query).toString()}` : '';
    const headers: Record<string, string> = {};
    let body: string | Uint8Array | undefined;
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    } else if (init.raw !== undefined) {
      headers['content-type'] = 'application/octet-stream';
      body = init.raw;
    }
    const res = await this.fetchImpl(`${this.base}${path}${qs}`, {
      method,
      headers,
      ...(body !== undefined ? { body: body as RequestInit['body'] } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: res.status, ok: res.ok, text: await res.text() };
  }

  private async call(
    method: 'GET' | 'POST',
    endpoint: string,
    init: { query?: Record<string, string>; json?: unknown } = {},
  ): Promise<unknown> {
    const r = await this.request(method, `/api/2.0/mlflow/${endpoint}`, init);
    if (!r.ok) throw new Error(`MLflow ${endpoint} failed with HTTP ${r.status}: ${r.text.slice(0, 300)}`);
    return r.text.length > 0 ? (JSON.parse(r.text) as unknown) : {};
  }

  async getOrCreateExperiment(name: string): Promise<string> {
    const found = await this.request('GET', '/api/2.0/mlflow/experiments/get-by-name', {
      query: { experiment_name: name },
    });
    if (found.ok) {
      const id = (JSON.parse(found.text) as { experiment?: { experiment_id?: string } }).experiment?.experiment_id;
      if (id) return id;
    } else if (found.status !== 404) {
      throw new Error(`MLflow experiments/get-by-name failed with HTTP ${found.status}: ${found.text.slice(0, 300)}`);
    }
    const created = await this.request('POST', '/api/2.0/mlflow/experiments/create', { json: { name } });
    if (created.ok) {
      const id = (JSON.parse(created.text) as { experiment_id?: string }).experiment_id;
      if (id) return id;
      throw new Error('MLflow experiments/create returned no experiment_id');
    }
    // Lost a race with another client creating the same experiment: look it up again.
    if (created.status === 400 && created.text.includes('RESOURCE_ALREADY_EXISTS')) {
      const again = await this.request('GET', '/api/2.0/mlflow/experiments/get-by-name', {
        query: { experiment_name: name },
      });
      const id = again.ok
        ? (JSON.parse(again.text) as { experiment?: { experiment_id?: string } }).experiment?.experiment_id
        : undefined;
      if (id) return id;
    }
    throw new Error(`MLflow experiments/create failed with HTTP ${created.status}: ${created.text.slice(0, 300)}`);
  }

  async createRun(
    experimentId: string,
    runName: string,
    tags: Record<string, string>,
    startTime: number = Date.now(),
  ): Promise<string> {
    const reply = (await this.call('POST', 'runs/create', {
      json: { experiment_id: experimentId, run_name: runName, start_time: startTime, tags: pairs(tags) },
    })) as { run?: { info?: { run_id?: string } } };
    const id = reply.run?.info?.run_id;
    if (!id) throw new Error('MLflow runs/create returned no run_id');
    return id;
  }

  async logBatch(runId: string, data: MlflowBatch): Promise<void> {
    const now = Date.now();
    const metrics = (data.metrics ?? []).map((m) => ({
      key: m.key,
      value: m.value,
      timestamp: now,
      step: m.step ?? 0,
    }));
    const params = pairs(data.params ?? {});
    const tags = pairs(data.tags ?? {});
    let mi = 0;
    let pi = 0;
    let ti = 0;
    while (mi < metrics.length || pi < params.length || ti < tags.length) {
      // Respect the per-type limits and the 1000-entity total limit of one call.
      const p = params.slice(pi, pi + MAX_PARAMS_PER_BATCH);
      const t = tags.slice(ti, ti + MAX_TAGS_PER_BATCH);
      const room = Math.max(0, MAX_BATCH_ENTITIES - p.length - t.length);
      const m = metrics.slice(mi, mi + Math.min(MAX_METRICS_PER_BATCH, room));
      pi += p.length;
      ti += t.length;
      mi += m.length;
      await this.call('POST', 'runs/log-batch', { json: { run_id: runId, metrics: m, params: p, tags: t } });
    }
  }

  /** Resolves `<experiment>/<run>/artifacts` on the artifact proxy from the run's artifact_uri. */
  private async artifactRoot(runId: string): Promise<string> {
    const cached = this.artifactRoots.get(runId);
    if (cached !== undefined) return cached;
    const reply = (await this.call('GET', 'runs/get', { query: { run_id: runId } })) as RunInfoReply;
    const info = reply.run?.info;
    const uri = info?.artifact_uri ?? '';
    const m = /^mlflow-artifacts:(?:\/\/[^/]*)?\/*(.*)$/.exec(uri);
    let root: string;
    if (m?.[1]) {
      root = m[1].replace(/\/+$/, '');
    } else if (info?.experiment_id) {
      root = `${info.experiment_id}/${runId}/artifacts`;
    } else {
      throw new Error(`MLflow run ${runId} has no usable artifact_uri (${uri || 'empty'})`);
    }
    this.artifactRoots.set(runId, root);
    return root;
  }

  async uploadArtifact(runId: string, path: string, data: Uint8Array): Promise<void> {
    const root = await this.artifactRoot(runId);
    const rel = path
      .split('/')
      .filter((s) => s.length > 0)
      .map(encodeURIComponent)
      .join('/');
    const url = `/api/2.0/mlflow-artifacts/artifacts/${root.split('/').map(encodeURIComponent).join('/')}/${rel}`;
    const r = await this.request('PUT', url, { raw: data });
    if (!r.ok) throw new Error(`MLflow artifact upload of ${path} failed with HTTP ${r.status}: ${r.text.slice(0, 300)}`);
  }

  async finish(runId: string, status: 'FINISHED' | 'FAILED', endTime: number = Date.now()): Promise<void> {
    await this.call('POST', 'runs/update', { json: { run_id: runId, status, end_time: endTime } });
  }
}

/** MLflow metric keys allow alphanumerics, `_`, `-`, `.`, space and `/`; everything else (and space) becomes `_`. */
function metricKey(s: string): string {
  return s.replace(/[^A-Za-z0-9_\-./]/g, '_');
}

function paramValue(v: unknown): string {
  const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  return s.length > MAX_PARAM_VALUE_CHARS ? `${s.slice(0, MAX_PARAM_VALUE_CHARS - 1)}…` : s;
}

/** Logs one arena run (params, provenance tags, metrics, artifacts) and returns the MLflow run id. */
export async function logRunToMlflow(
  client: MlflowClient,
  manifest: RunManifest,
  summary: RunSummary,
  artifacts: RunArtifact[],
  extra: RunExtra = {},
): Promise<string> {
  const experimentId = await client.getOrCreateExperiment(MLFLOW_EXPERIMENT);
  const tags: Record<string, string> = {
    'git.commit': manifest.git.commit ?? 'unknown',
    'git.dirty': String(manifest.git.dirty),
    'engine.commit': manifest.engineGit.commit ?? 'unknown',
    host: manifest.env.hostname,
    stage: 'M1',
    ...(extra.tags ?? {}),
  };
  if (manifest.env.gpu !== null) tags['gpu'] = manifest.env.gpu;
  const los = manifest.params['los'];
  if (los !== undefined) tags['los'] = paramValue(los);

  const startMs = Date.parse(manifest.startedAt);
  const runId = await client.createRun(
    experimentId,
    manifest.id,
    tags,
    Number.isNaN(startMs) ? Date.now() : startMs,
  );
  try {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(manifest.params)) params[k] = paramValue(v);
    const metrics: MlflowMetric[] = [
      { key: 'games_total', value: summary.gamesTotal },
      { key: 'games_capped', value: summary.gamesCapped },
      ...Object.entries(summary.winRates).map(([bot, value]) => ({ key: `win_rate.${metricKey(bot)}`, value })),
      ...(extra.metrics ?? []).map((m) => ({ ...m, key: metricKey(m.key) })),
    ];
    await client.logBatch(runId, { params, metrics });
    for (const a of artifacts) await client.uploadArtifact(runId, a.path, a.data);
    const endMs = manifest.endedAt === undefined ? Number.NaN : Date.parse(manifest.endedAt);
    await client.finish(runId, 'FINISHED', Number.isNaN(endMs) ? Date.now() : endMs);
  } catch (e) {
    // Best effort: leave the run marked FAILED instead of dangling in RUNNING.
    try {
      await client.finish(runId, 'FAILED');
    } catch {
      /* the server is probably unreachable; the original error is what matters */
    }
    throw e;
  }
  return runId;
}

/**
 * Logs a run to MLflow and never throws. Returns the MLflow run id, or undefined when
 * MLflow is not configured (`client` is null) or anything failed. On failure the same
 * data is written to `<outDir>/mlflow-pending.json` so it can be sent later, and a
 * message goes to stderr. The caller is expected to store the returned id as
 * `mlflowRunId` in `run.json`.
 */
export async function logRunSafely(
  client: MlflowClient | null,
  manifest: RunManifest,
  summary: RunSummary,
  artifacts: RunArtifact[],
  outDir: string,
  extra: RunExtra = {},
): Promise<string | undefined> {
  if (client === null) return undefined;
  try {
    return await logRunToMlflow(client, manifest, summary, artifacts, extra);
  } catch (e) {
    const message = errorMessage(e);
    let saved = false;
    try {
      mkdirSync(outDir, { recursive: true });
      const pending = {
        error: message,
        failedAt: new Date().toISOString(),
        manifest,
        summary,
        artifacts: artifacts.map((a) => ({ path: a.path, base64: Buffer.from(a.data).toString('base64') })),
      };
      writeFileSync(join(outDir, 'mlflow-pending.json'), `${JSON.stringify(pending, null, 2)}\n`);
      saved = true;
    } catch {
      /* reported below */
    }
    process.stderr.write(
      `warning: MLflow logging failed (${message}); ${
        saved ? `data saved to ${join(outDir, 'mlflow-pending.json')}` : 'could not write mlflow-pending.json'
      }\n`,
    );
    return undefined;
  }
}
