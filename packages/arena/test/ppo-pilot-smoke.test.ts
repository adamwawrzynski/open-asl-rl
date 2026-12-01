import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli';
import { collectGit } from '../src/provenance';
import { assertFullRunDir } from '../src/ppo/pilot';
import { configObject, readJson, readJsonl, writeJson } from './ppoTrainFixtures';

/**
 * [PPO-006] The one real end-to-end smoke test of `arena ppo-pilot`: the real rollout (worker threads), the real Python trainer, the real re-run of iteration 1 on one worker (against a rollout made with two),
 * and the real timed selection, tiny (2 games per iteration, `sk-s7` side `am` against `heuristic`, the policy-value parity fixture as the initial model). The file shapes are asserted, not the pass or fail of the
 * projection (the tiny configuration projects far below 8 hours). Skipped when the Python environment (uv with torch) is not available.
 */

vi.setConfig({ testTimeout: 240_000 });

const REPO = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const FIXTURE = join(REPO, 'vendor/open-asl/packages/bots/test/fixtures/imitation-parity-value/model.json');
const python = spawnSync('uv', ['run', '--no-sync', 'python', '-c', 'import torch, asl_rl.train_ppo'], { cwd: join(REPO, 'python'), env: process.env, encoding: 'utf8' });
const available = python.status === 0 && existsSync(FIXTURE);

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-pilot-smoke-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(!available)('PPO-006 the real pilot, tiny', () => {
  it('PPO-006 the whole command end to end: three iterations, check 3 on one worker against two, the timed selection, pilot.json and pilot.md', async () => {
    const engine = collectGit(join(REPO, 'vendor/open-asl'));
    const config = writeJson(
      join(root, 'cfg', 'r6-ppo-smoke.json'),
      configObject(FIXTURE, { iterations: 4, gamesPerIteration: 2, selectEvery: 2, selectGames: 2, workers: 2, enginePin: engine.commit, hyper: { gamma: 0.99, lambda: 0.95, epsilon: 0.2, entropyCoef: 0.01, valueCoef: 0.5, lr: 0.0003, epochs: 1, minibatch: 64, gradClip: 0.5, seed: 3, threads: 1, network: { valueHidden: [8] } } }),
    );
    const out = join(root, 'pilot');
    let stdout = '';
    let stderr = '';
    const t0 = Date.now();
    const code = await main(['ppo-pilot', '--config', config, '--out', out], { stdout: { write: (s) => (stdout += s) }, stderr: { write: (s) => (stderr += s) } });
    const ms = Date.now() - t0;
    expect(stderr).not.toContain('error:');
    expect(code).toBe(0);
    expect(stdout).toContain('PASS');

    const run = readJson(join(out, 'run.json'));
    expect(run).toMatchObject({ pilot: true, status: 'finished', iterationsDone: 3 });
    expect(readJsonl(join(out, 'metrics.jsonl'))).toHaveLength(3);
    for (const k of [1, 2, 3]) expect(existsSync(join(out, 'rollouts', `iter-${k}`, 'manifest.json'))).toBe(true);
    expect(existsSync(join(out, 'selection.jsonl'))).toBe(false);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith('ppo-pilot-check3-'))).toEqual([]);

    const pilot = readJson(join(out, 'pilot.json'));
    expect(pilot).toMatchObject({ schema: 1, pilot: true, verdict: 'pass', failed: [], workers: 2, configHash: run['configHash'] });
    const checks = pilot['checks'] as { n: number; status: string; values: Record<string, unknown> }[];
    expect(checks.map((c) => [c.n, c.status])).toEqual([
      [1, 'pass'],
      [2, 'pass'],
      [3, 'pass'],
      [4, 'pass'],
      [5, 'reported'],
    ]);
    // check 3 compared the manifest and the eleven shards of the 1-worker re-run with the 2-worker rollout
    expect(pilot['rolloutCheck']).toMatchObject({ equal: true, differences: [], files: 12 });
    // check 4: the timed selection of 2 games, in a scratch directory that is not a run
    expect(pilot['selectionTiming']).toMatchObject({ measurement: true, iteration: 3, games: 2 });
    expect(checks[3]!.values).toMatchObject({ iterations: 4, selectEvery: 2, evaluations: 2, selectGames: 2, workers: 2 });
    expect(Number.isFinite(checks[3]!.values['projectedHours'] as number)).toBe(true);
    expect(() => assertFullRunDir(join(out, 'selection-timing'))).toThrow(/timing/);
    expect(() => assertFullRunDir(out)).toThrow(/pilot/);
    // check 5
    const five = checks[4]!.values as { forcedShare: number; meanDecisionsPerEpisode: number; meanCandidatesPerDecision: number; learner: unknown[]; lastIteration: { iteration: number } };
    expect(five.forcedShare).toBeGreaterThan(0);
    expect(five.meanDecisionsPerEpisode).toBeGreaterThan(0);
    expect(five.meanCandidatesPerDecision).toBeGreaterThan(1);
    expect(five.learner).toHaveLength(3);
    expect(five.lastIteration.iteration).toBe(3);
    const md = readFileSync(join(out, 'pilot.md'), 'utf8');
    expect(md).toContain('PASS');
    expect(md).toContain('| 3 |');

    // the pilot is not repeated on the same --out
    const again = await main(['ppo-pilot', '--config', config, '--out', out], { stdout: { write: () => true }, stderr: { write: (s) => (stderr += s) } });
    expect(again).toBe(2);
    expect(stderr).toContain('pilot.json');

    process.stderr.write(`ppo-pilot smoke (2 games per iteration, 3 iterations): ${(ms / 1000).toFixed(1)} s\n${stdout}${md}`);
  });
});
