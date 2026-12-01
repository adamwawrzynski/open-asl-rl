import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MlflowClient, logRunSafely, logRunToMlflow } from '../src/mlflow';
import type { RunManifest } from '../src/provenance';

interface Recorded {
  method: string;
  path: string;
  query: string;
  body: Buffer;
}

interface FakeReply {
  status: number;
  json: unknown;
}

type Handler = (req: Recorded) => FakeReply | undefined;

interface Fake {
  server: Server;
  url: string;
  requests: Recorded[];
}

const servers: Server[] = [];

/** Starts a fake MLflow on a random port; `handler` may override the default replies. */
async function startFake(handler: Handler = () => undefined): Promise<Fake> {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const rec: Recorded = {
        method: req.method ?? '',
        path: u.pathname,
        query: u.search,
        body: Buffer.concat(chunks),
      };
      requests.push(rec);
      const reply = handler(rec) ?? defaultReply(rec);
      res.statusCode = reply.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reply.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}`, requests };
}

function defaultReply(r: Recorded): FakeReply {
  switch (r.path) {
    case '/api/2.0/mlflow/experiments/get-by-name':
      return { status: 404, json: { error_code: 'RESOURCE_DOES_NOT_EXIST', message: 'nope' } };
    case '/api/2.0/mlflow/experiments/create':
      return { status: 200, json: { experiment_id: '7' } };
    case '/api/2.0/mlflow/runs/create':
      return { status: 200, json: { run: { info: { run_id: 'run123', experiment_id: '7' } } } };
    case '/api/2.0/mlflow/runs/get':
      return {
        status: 200,
        json: { run: { info: { run_id: 'run123', artifact_uri: 'mlflow-artifacts:/7/run123/artifacts' } } },
      };
    default:
      return { status: 200, json: {} };
  }
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => resolve());
        }),
    ),
  );
});

function body(r: Recorded): Record<string, unknown> {
  return JSON.parse(r.body.toString('utf8')) as Record<string, unknown>;
}

function manifest(over: Partial<RunManifest> = {}): RunManifest {
  return {
    id: '20260101-000000-abcd',
    command: 'run',
    argv: ['run'],
    cwd: '/x',
    params: { games: 10, seed: 'abc', los: 'grid', bots: ['a', 'b'] },
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:01:00.000Z',
    env: { hostname: 'h1', platform: 'linux', arch: 'x64', cpus: 4, node: 'v22', gpu: 'RTX' },
    git: { commit: 'c0ffee', branch: 'main', dirty: true, diffHash: 'dd' },
    engineGit: { commit: 'e0e0e0', branch: null, dirty: false, diffHash: null },
    diffFile: 'diffs/dd.patch',
    ...over,
  };
}

const summary = { gamesTotal: 10, gamesCapped: 2, winRates: { alpha: 0.6, 'beta bot': 0.4 } };

describe('MlflowClient', () => {
  it('creates the experiment when it does not exist and returns its id', async () => {
    const fake = await startFake();
    const client = new MlflowClient(fake.url);
    expect(await client.getOrCreateExperiment('open-asl/arena')).toBe('7');
    const [get, create] = fake.requests;
    expect(get?.method).toBe('GET');
    expect(get?.path).toBe('/api/2.0/mlflow/experiments/get-by-name');
    expect(get?.query).toContain('experiment_name=open-asl%2Farena');
    expect(create?.method).toBe('POST');
    expect(create?.path).toBe('/api/2.0/mlflow/experiments/create');
    expect(body(create!)).toEqual({ name: 'open-asl/arena' });
  });

  it('returns the existing experiment id without creating one', async () => {
    const fake = await startFake((r) =>
      r.path.endsWith('get-by-name')
        ? { status: 200, json: { experiment: { experiment_id: '3', name: 'open-asl/arena' } } }
        : undefined,
    );
    const client = new MlflowClient(`${fake.url}/`);
    expect(await client.getOrCreateExperiment('open-asl/arena')).toBe('3');
    expect(fake.requests.map((r) => r.path)).toEqual(['/api/2.0/mlflow/experiments/get-by-name']);
  });

  it('recovers when the experiment is created concurrently by another client', async () => {
    let created = false;
    const fake = await startFake((r) => {
      if (r.path.endsWith('get-by-name')) {
        return created
          ? { status: 200, json: { experiment: { experiment_id: '9' } } }
          : { status: 404, json: { error_code: 'RESOURCE_DOES_NOT_EXIST' } };
      }
      if (r.path.endsWith('experiments/create')) {
        created = true;
        return { status: 400, json: { error_code: 'RESOURCE_ALREADY_EXISTS', message: 'dup' } };
      }
      return undefined;
    });
    expect(await new MlflowClient(fake.url).getOrCreateExperiment('e')).toBe('9');
  });

  it('createRun sends name, tags as key/value pairs and the start time', async () => {
    const fake = await startFake();
    const id = await new MlflowClient(fake.url).createRun('7', 'my-run', { a: '1' }, 1234);
    expect(id).toBe('run123');
    const req = fake.requests[0]!;
    expect(req.path).toBe('/api/2.0/mlflow/runs/create');
    expect(body(req)).toMatchObject({
      experiment_id: '7',
      run_name: 'my-run',
      start_time: 1234,
      tags: [{ key: 'a', value: '1' }],
    });
  });

  it('logBatch splits params into chunks of at most 100 and 1000 metrics', async () => {
    const fake = await startFake();
    const params: Record<string, string> = {};
    for (let i = 0; i < 150; i++) params[`p${i}`] = String(i);
    const metrics = Array.from({ length: 1001 }, (_, i) => ({ key: 'm', value: i, step: i }));
    await new MlflowClient(fake.url).logBatch('run123', { params, metrics });
    const batches = fake.requests.filter((r) => r.path.endsWith('runs/log-batch')).map(body);
    for (const b of batches) {
      expect(b['run_id']).toBe('run123');
      expect(((b['params'] as unknown[] | undefined) ?? []).length).toBeLessThanOrEqual(100);
      expect(((b['metrics'] as unknown[] | undefined) ?? []).length).toBeLessThanOrEqual(1000);
    }
    const sent = batches.flatMap((b) => (b['params'] as unknown[] | undefined) ?? []);
    expect(sent).toHaveLength(150);
    const sentMetrics = batches.flatMap((b) => (b['metrics'] as { step: number }[] | undefined) ?? []);
    expect(sentMetrics).toHaveLength(1001);
    expect(sentMetrics[5]).toMatchObject({ key: 'm', value: 5, step: 5 });
    expect(typeof (sentMetrics[0] as unknown as { timestamp: number }).timestamp).toBe('number');
  });

  it('uploadArtifact PUTs the raw bytes below the run artifact root', async () => {
    const fake = await startFake();
    const data = new Uint8Array([0, 1, 2, 255]);
    await new MlflowClient(fake.url).uploadArtifact('run123', 'diffs/a b.patch', data);
    const put = fake.requests.find((r) => r.method === 'PUT')!;
    expect(put.path).toBe('/api/2.0/mlflow-artifacts/artifacts/7/run123/artifacts/diffs/a%20b.patch');
    expect([...put.body]).toEqual([0, 1, 2, 255]);
  });

  it('falls back to <experiment>/<run>/artifacts when artifact_uri is a plain server path', async () => {
    const fake = await startFake((r) =>
      r.path.endsWith('runs/get')
        ? { status: 200, json: { run: { info: { experiment_id: '7', artifact_uri: '/srv/mlruns/7/run123/artifacts' } } } }
        : undefined,
    );
    await new MlflowClient(fake.url).uploadArtifact('run123', 'run.json', new Uint8Array([1]));
    const put = fake.requests.find((r) => r.method === 'PUT')!;
    expect(put.path).toBe('/api/2.0/mlflow-artifacts/artifacts/7/run123/artifacts/run.json');
  });

  it('finish updates the run status', async () => {
    const fake = await startFake();
    await new MlflowClient(fake.url).finish('run123', 'FAILED');
    const req = fake.requests[0]!;
    expect(req.path).toBe('/api/2.0/mlflow/runs/update');
    expect(body(req)).toMatchObject({ run_id: 'run123', status: 'FAILED' });
  });

  it('throws an error naming the endpoint and status on a non-2xx reply', async () => {
    const fake = await startFake(() => ({ status: 500, json: { message: 'boom' } }));
    await expect(new MlflowClient(fake.url).finish('r', 'FINISHED')).rejects.toThrow(/runs\/update.*500/s);
  });
});

describe('logRunToMlflow', () => {
  it('sends params, commit tags, metrics and the run.json artifact, then finishes the run', async () => {
    const fake = await startFake();
    const runJson = new TextEncoder().encode('{"id":"x"}');
    const runId = await logRunToMlflow(new MlflowClient(fake.url), manifest(), summary, [
      { path: 'run.json', data: runJson },
    ]);
    expect(runId).toBe('run123');

    const create = fake.requests.find((r) => r.path.endsWith('runs/create'))!;
    const created = body(create) as { tags: { key: string; value: string }[]; run_name: string };
    const tags = Object.fromEntries(created.tags.map((t) => [t.key, t.value]));
    expect(tags).toMatchObject({
      'git.commit': 'c0ffee',
      'git.dirty': 'true',
      'engine.commit': 'e0e0e0',
      host: 'h1',
      gpu: 'RTX',
      los: 'grid',
      stage: 'M1',
    });
    expect(created.run_name).toBe('20260101-000000-abcd');
    expect(fake.requests.find((r) => r.path.endsWith('experiments/create'))).toBeDefined();
    expect(body(fake.requests.find((r) => r.path.endsWith('experiments/create'))!)).toEqual({
      name: 'open-asl/arena',
    });

    const batches = fake.requests.filter((r) => r.path.endsWith('runs/log-batch')).map(body);
    const params = Object.fromEntries(
      batches.flatMap((b) => (b['params'] as { key: string; value: string }[] | undefined) ?? []).map((p) => [p.key, p.value]),
    );
    expect(params).toMatchObject({ games: '10', seed: 'abc', los: 'grid', bots: '["a","b"]' });
    const metrics = Object.fromEntries(
      batches.flatMap((b) => (b['metrics'] as { key: string; value: number }[] | undefined) ?? []).map((m) => [m.key, m.value]),
    );
    expect(metrics).toEqual({
      games_total: 10,
      games_capped: 2,
      'win_rate.alpha': 0.6,
      'win_rate.beta_bot': 0.4,
    });

    const put = fake.requests.find((r) => r.method === 'PUT')!;
    expect(put.path).toBe('/api/2.0/mlflow-artifacts/artifacts/7/run123/artifacts/run.json');
    expect(put.body.toString('utf8')).toBe('{"id":"x"}');

    const last = fake.requests[fake.requests.length - 1]!;
    expect(last.path).toBe('/api/2.0/mlflow/runs/update');
    expect(body(last)).toMatchObject({ run_id: 'run123', status: 'FINISHED' });
  });

  it('marks the run FAILED and rethrows when an upload fails', async () => {
    const fake = await startFake((r) => (r.method === 'PUT' ? { status: 500, json: {} } : undefined));
    await expect(
      logRunToMlflow(new MlflowClient(fake.url), manifest(), summary, [{ path: 'run.json', data: new Uint8Array(1) }]),
    ).rejects.toThrow();
    const updates = fake.requests.filter((r) => r.path.endsWith('runs/update')).map(body);
    expect(updates.at(-1)).toMatchObject({ run_id: 'run123', status: 'FAILED' });
  });
});

describe('logRunSafely', () => {
  const arts = [{ path: 'run.json', data: new TextEncoder().encode('{"a":1}') }];

  it('returns the run id and writes no pending file on success', async () => {
    const fake = await startFake();
    const outDir = mkdtempSync(join(tmpdir(), 'arena-mlf-'));
    const id = await logRunSafely(new MlflowClient(fake.url), manifest(), summary, arts, outDir);
    expect(id).toBe('run123');
    expect(existsSync(join(outDir, 'mlflow-pending.json'))).toBe(false);
  });

  it('does nothing when MLflow is not configured (null client)', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'arena-mlf-'));
    expect(await logRunSafely(null, manifest(), summary, arts, outDir)).toBeUndefined();
    expect(existsSync(join(outDir, 'mlflow-pending.json'))).toBe(false);
  });

  it('never throws on a dead port: writes mlflow-pending.json and a stderr message', async () => {
    const fake = await startFake();
    const dead = fake.url;
    await new Promise<void>((resolve) => fake.server.close(() => resolve()));
    const outDir = mkdtempSync(join(tmpdir(), 'arena-mlf-'));
    const errs: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      errs.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let id: string | undefined;
    try {
      id = await logRunSafely(new MlflowClient(dead), manifest(), summary, arts, outDir);
    } finally {
      process.stderr.write = orig;
    }
    expect(id).toBeUndefined();
    expect(errs.join('')).toMatch(/mlflow/i);
    const pending = JSON.parse(readFileSync(join(outDir, 'mlflow-pending.json'), 'utf8')) as {
      manifest: RunManifest;
      summary: unknown;
      artifacts: { path: string; base64: string }[];
      error: string;
    };
    expect(pending.manifest.id).toBe('20260101-000000-abcd');
    expect(pending.summary).toEqual(summary);
    expect(pending.artifacts).toEqual([{ path: 'run.json', base64: Buffer.from('{"a":1}').toString('base64') }]);
    expect(pending.error.length).toBeGreaterThan(0);
  });
});
