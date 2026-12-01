import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli';
import { gameFiles } from '../src/record';
import { collectEnv, collectGit } from '../src/provenance';
import { runPpoTrain } from '../src/ppo/train';
import { configObject, readJson, readJsonl, trainOptions, writeJson } from './ppoTrainFixtures';

/**
 * [PPO-005] [PPO-007] The one real end-to-end smoke test: the real rollout (worker threads), the real Python trainer and the real selection evaluation, tiny (2 iterations, 2 games per iteration,
 * `sk-s7` side `am` against `heuristic`, the policy-value parity fixture as the initial model). Skipped when the Python environment (uv with torch) is not available. The same run is made twice: whole, and
 * stopped after iteration 1 and resumed; the models must have the same sha256.
 */

vi.setConfig({ testTimeout: 240_000 });

const REPO = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const FIXTURE = join(REPO, 'vendor/open-asl/packages/bots/test/fixtures/imitation-parity-value/model.json');
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

const python = spawnSync('uv', ['run', '--no-sync', 'python', '-c', 'import torch, asl_rl.train_ppo'], { cwd: join(REPO, 'python'), env: process.env, encoding: 'utf8' });
const available = python.status === 0 && existsSync(FIXTURE);

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-train-smoke-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(!available)('PPO-005 the real loop, tiny', () => {
  it('PPO-005 PPO-007 two iterations with the real rollout, trainer and selection; a run stopped after iteration 1 and resumed has the same models as the whole run', async () => {
    const engine = collectGit(join(REPO, 'vendor/open-asl'));
    const config = writeJson(
      join(root, 'cfg', 'r6-ppo-smoke.json'),
      configObject(FIXTURE, { iterations: 2, gamesPerIteration: 2, selectEvery: 2, selectGames: 2, workers: 2, enginePin: engine.commit, hyper: { gamma: 0.99, lambda: 0.95, epsilon: 0.2, entropyCoef: 0.01, valueCoef: 0.5, lr: 0.0003, epochs: 1, minibatch: 64, gradClip: 0.5, seed: 3, threads: 1, network: { valueHidden: [8] } } }),
    );

    // whole run, through the command line
    const whole = join(root, 'whole');
    let stderr = '';
    const t0 = Date.now();
    const code = await main(['ppo-train', '--config', config, '--out', whole], { stdout: { write: () => true }, stderr: { write: (s) => (stderr += s) } });
    const wholeMs = Date.now() - t0;
    expect(stderr).not.toContain('error:');
    expect(code).toBe(0);

    // the same configuration, stopped after iteration 1 and resumed
    const split = join(root, 'split');
    const provenance = { git: collectGit(REPO), engineGit: engine, env: collectEnv() };
    const first = await runPpoTrain(trainOptions(config, split, { provenance, stopAfter: 1 }));
    expect(first).toMatchObject({ status: 'running', iterationsDone: 1 });
    expect(readJsonl(join(split, 'metrics.jsonl'))).toHaveLength(1);
    expect(existsSync(join(split, 'selection.jsonl'))).toBe(false);
    const second = await runPpoTrain(trainOptions(config, split, { provenance, resume: true }));
    expect(second).toMatchObject({ status: 'finished', iterationsDone: 2 });

    for (const k of [0, 1, 2]) {
      expect(sha256(readFileSync(join(split, 'models', `iter-${k}.json`)))).toBe(sha256(readFileSync(join(whole, 'models', `iter-${k}.json`))));
      expect(sha256(readFileSync(join(split, 'models', `iter-${k}.pt`)))).toBe(sha256(readFileSync(join(whole, 'models', `iter-${k}.pt`))));
    }
    expect(readJson(join(split, 'run.json'))['models']).toEqual(readJson(join(whole, 'run.json'))['models']);

    // the files of the whole run
    const metrics = readJsonl(join(whole, 'metrics.jsonl'));
    expect(metrics.map((m) => m['iteration'])).toEqual([1, 2]);
    for (const m of metrics) {
      expect(m['modelSha256']).toBe(readJson(join(whole, 'run.json'))['models'] && (readJson(join(whole, 'run.json'))['models'] as Record<string, string>)[String(m['iteration'])]);
      expect(Number.isFinite(m['policyLoss'] as number)).toBe(true);
      expect((m['ratioCheck'] as { meanAbsLogRatio: number }).meanAbsLogRatio).toBeLessThan(1e-3);
    }
    expect(existsSync(join(whole, 'rollouts', 'iter-1'))).toBe(false);
    const run = readJson(join(whole, 'run.json'));
    expect(run).toMatchObject({ status: 'finished', pilot: false });
    expect(readJson(join(whole, 'config.json'))).toEqual(JSON.parse(readFileSync(config, 'utf8')));

    // the real selection: 2 games (1 seed and its mirror) on r6sel-0, recorded in full
    const selection = readJsonl(join(whole, 'selection.jsonl'));
    expect(selection).toHaveLength(1);
    expect(selection[0]).toMatchObject({ iteration: 2, games: 2, modelSha256: (run['models'] as Record<string, string>)['2'] });
    const sel = selection[0]!;
    expect((sel['wins'] as number) + (sel['losses'] as number) + (sel['draws'] as number) + (sel['capped'] as number)).toBe(2);
    expect(gameFiles(join(whole, 'selection', 'iter-2')).length).toBeGreaterThan(0);

    const timings = metrics.map((m) => `iteration ${String(m['iteration'])}: rollout ${String(m['rolloutMs'])} ms, train ${String(m['trainMs'])} ms, iteration ${String(m['iterationMs'])} ms`);
    process.stderr.write(`ppo-train smoke (2 games per iteration): whole run ${(wholeMs / 1000).toFixed(1)} s incl. init and one selection\n${timings.join('\n')}\n`);
  });
});
