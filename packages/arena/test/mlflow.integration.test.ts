import { describe, expect, it } from 'vitest';
import { MlflowClient, logRunToMlflow } from '../src/mlflow';
import type { RunManifest } from '../src/provenance';

const uri = process.env['MLFLOW_TRACKING_URI'];

// Runs only against a real local server, e.g.:
//   uv run --with mlflow mlflow server --host 127.0.0.1 --port 5000 \
//     --backend-store-uri sqlite:///experiments/mlflow/mlflow.db \
//     --default-artifact-root ./experiments/mlflow/artifacts --serve-artifacts
//   MLFLOW_TRACKING_URI=http://127.0.0.1:5000 pnpm test
describe.skipIf(!uri)('MLflow integration (real server)', () => {
  it('logs a run and reads it back through runs/get', async () => {
    const base = (uri ?? '').replace(/\/+$/, '');
    const client = new MlflowClient(base);
    const manifest: RunManifest = {
      id: `it-${Date.now()}`,
      command: 'run',
      argv: ['run'],
      cwd: process.cwd(),
      params: { games: 4, seed: 'integration', los: 'grid' },
      startedAt: new Date(Date.now() - 1000).toISOString(),
      endedAt: new Date().toISOString(),
      env: { hostname: 'it-host', platform: 'test', arch: 'x64', cpus: 1, node: process.version, gpu: null },
      git: { commit: 'abc123', branch: 'main', dirty: false, diffHash: null },
      engineGit: { commit: 'def456', branch: null, dirty: false, diffHash: null },
      diffFile: null,
    };
    const runId = await logRunToMlflow(
      client,
      manifest,
      { gamesTotal: 4, gamesCapped: 1, winRates: { a: 0.75, b: 0.25 } },
      [{ path: 'run.json', data: new TextEncoder().encode('{"ok":true}') }],
    );

    const res = await fetch(`${base}/api/2.0/mlflow/runs/get?run_id=${encodeURIComponent(runId)}`);
    expect(res.ok).toBe(true);
    const { run } = (await res.json()) as {
      run: {
        info: { status: string; run_name: string; experiment_id: string };
        data: {
          params: { key: string; value: string }[];
          metrics: { key: string; value: number }[];
          tags: { key: string; value: string }[];
        };
      };
    };
    expect(run.info.status).toBe('FINISHED');
    expect(run.info.run_name).toBe(manifest.id);
    expect(run.data.params.find((p) => p.key === 'seed')?.value).toBe('integration');
    expect(run.data.metrics.find((m) => m.key === 'win_rate.a')?.value).toBe(0.75);
    expect(run.data.tags.find((t) => t.key === 'git.commit')?.value).toBe('abc123');
    expect(run.data.tags.find((t) => t.key === 'stage')?.value).toBe('M1');

    // Read the artifact back through the proxy (<experiment>/<run>/artifacts/<path>).
    const art = await fetch(
      `${base}/api/2.0/mlflow-artifacts/artifacts/${run.info.experiment_id}/${runId}/artifacts/run.json`,
    );
    expect(await art.text()).toBe('{"ok":true}');
  });
});
