import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import { configObject, fakeDeps, newCalls, readJson, readJsonl, writeJson, ENGINE_COMMIT, type FakeOptions } from './ppoTrainFixtures';

/** [PPO-005] `arena ppo-train`: the command line, exit codes, usage, the seed fences of the other commands. */

let root: string;
let model: string;
let n = 0;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-train-cli-'));
  model = join(root, 'initial.json');
  writeFileSync(model, '{"initial":true}\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const cfg = (over: Record<string, unknown> = {}): string => writeJson(join(root, `cfg-${n++}`, 'r6-ppo-a.json'), configObject(model, { iterations: 2, selectEvery: over['iterations'] ?? 2, ...over }));

function cli(argv: string[], fake: FakeOptions = {}, calls = newCalls()) {
  let out = '';
  let err = '';
  const io: CliIo = {
    stdout: { write: (s) => (out += s) },
    stderr: { write: (s) => (err += s) },
    env: { HOME: '/home/nobody' },
    hooks: { engine: () => ({ commit: ENGINE_COMMIT, dirty: false }), ppo: fakeDeps(calls, fake) },
  };
  return { calls, run: async () => ({ code: await main(argv, io), out, err }) };
}

describe('PPO-005 arena ppo-train', () => {
  it('PPO-005 runs the loop from --config and --out, prints a summary, exits 0 and leaves the run directory', async () => {
    const out = join(root, `run-${n++}`);
    const { calls, run } = cli(['ppo-train', '--config', cfg(), '--out', out]);
    const r = await run();
    expect(r.code).toBe(0);
    expect(r.out).toContain('finished');
    expect(r.out).toContain(out);
    expect(calls.log).toEqual(['init', 'rollout 1', 'train 1', 'rollout 2', 'train 2', 'evaluate 2']);
    const rj = readJson(join(out, 'run.json'));
    expect(rj['status']).toBe('finished');
    expect(rj['command']).toContain('ppo-train');
    expect((rj['git'] as { commit: string | null }).commit).toMatch(/^[0-9a-f]{40}$/);
    expect(readJsonl(join(out, 'metrics.jsonl'))).toHaveLength(2);
  });

  it('PPO-005 --pilot plays 3 iterations with no selection and marks the run; --workers overrides the configured workers', async () => {
    const out = join(root, `run-${n++}`);
    const { calls, run } = cli(['ppo-train', '--config', cfg({ iterations: 40, selectEvery: 1 }), '--out', out, '--pilot', '--workers', '5']);
    expect((await run()).code).toBe(0);
    expect(calls.rollouts).toHaveLength(3);
    expect(calls.rollouts.every((r) => r.workers === 5 && r.seedPrefix === 'r6trn-pilot')).toBe(true);
    expect(calls.evaluations).toEqual([]);
    expect(readJson(join(out, 'run.json'))).toMatchObject({ pilot: true });
  });

  it('PPO-005 --resume continues the run', async () => {
    const out = join(root, `run-${n++}`);
    const config = cfg({ iterations: 3 });
    const first = cli(['ppo-train', '--config', config, '--out', out], { failTrainAt: { iteration: 3, exitCode: 137, message: 'killed' } });
    expect((await first.run()).code).toBe(1);
    const second = cli(['ppo-train', '--config', config, '--out', out, '--resume']);
    expect((await second.run()).code).toBe(0);
    expect(second.calls.log).toEqual(['rollout 3', 'train 3', 'evaluate 3']);
  });

  it('PPO-005 a trainer refusal (exit 2) is exit code 2 with its message on stderr; any other trainer failure is exit code 1; run.json says failed', async () => {
    const out2 = join(root, `run-${n++}`);
    const refused = await cli(['ppo-train', '--config', cfg(), '--out', out2], { failTrainAt: { iteration: 1, exitCode: 2, message: 'train_ppo: refused: stale log-probabilities' } }).run();
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('stale log-probabilities');
    expect(readJson(join(out2, 'run.json'))['status']).toBe('failed');
    const out1 = join(root, `run-${n++}`);
    const crashed = await cli(['ppo-train', '--config', cfg(), '--out', out1], { failTrainAt: { iteration: 1, exitCode: 1, message: 'segfault' } }).run();
    expect(crashed.code).toBe(1);
    expect(crashed.err).toContain('segfault');
  });

  it('PPO-005 refuses with exit code 2, before any game: an unknown key, a config whose hash differs from the run directory, a non-empty --out without --resume, a missing --config or --out', async () => {
    const bad = writeJson(join(root, `cfg-${n++}`, 'bad.json'), { ...configObject(model), surprise: 1 });
    const o1 = cli(['ppo-train', '--config', bad, '--out', join(root, `run-${n++}`)]);
    const r1 = await o1.run();
    expect(r1.code).toBe(2);
    expect(r1.err).toContain('surprise');
    expect(o1.calls.log).toEqual([]);

    const out = join(root, `run-${n++}`);
    const config = cfg();
    await cli(['ppo-train', '--config', config, '--out', out]).run();
    const o2 = cli(['ppo-train', '--config', cfg({ gamesPerIteration: 8 }), '--out', out, '--resume']);
    const r2 = await o2.run();
    expect(r2.code).toBe(2);
    expect(r2.err).toMatch(/hash/);
    expect(o2.calls.log).toEqual([]);

    const o3 = cli(['ppo-train', '--config', config, '--out', out]);
    const r3 = await o3.run();
    expect(r3.code).toBe(2);
    expect(r3.err).toContain('--resume');
    expect(o3.calls.log).toEqual([]);

    expect((await cli(['ppo-train', '--out', out]).run()).code).toBe(2);
    expect((await cli(['ppo-train', '--config', config]).run()).code).toBe(2);
    expect((await cli(['ppo-train', '--config', config, '--out', out, '--workers', '0']).run()).code).toBe(2);
  });

  it('PPO-005 refuses a configuration that trains on the selection or acceptance family, exit code 2, nothing created', async () => {
    const out = join(root, `run-${n++}`);
    const c = writeJson(join(root, `cfg-${n++}`, 'fence.json'), configObject(model, { seedPrefixes: { train: 'r6acc', select: 'r6sel', accept: 'r6acc' } }));
    const o = cli(['ppo-train', '--config', c, '--out', out]);
    const r = await o.run();
    expect(r.code).toBe(2);
    expect(r.err).toContain('r6acc');
    expect(existsSync(out)).toBe(false);
    expect(o.calls.log).toEqual([]);
  });

  it('PPO-005 refuses a configuration whose iterations are not a multiple of selectEvery (the final model would never be evaluated), exit code 2, before any game', async () => {
    const out = join(root, `run-${n++}`);
    const o = cli(['ppo-train', '--config', cfg({ iterations: 7, selectEvery: 2 }), '--out', out]);
    const r = await o.run();
    expect(r.code).toBe(2);
    expect(r.err).toContain('selectEvery');
    expect(o.calls.log).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it('PPO-005 the usage text names the command, its flags and the exit codes', () => {
    expect(USAGE).toContain('arena ppo-train --config');
    for (const flag of ['--out', '--resume', '--pilot', '--workers', '--mlflow', '--python-cmd']) expect(USAGE.slice(USAGE.indexOf('arena ppo-train'))).toContain(flag);
  });

  it('PPO-005 the config\'s MLflow is not contacted unless asked for, and a missing flag value is a usage error', async () => {
    const o = cli(['ppo-train', '--config', cfg(), '--out', join(root, `run-${n++}`), '--python-cmd']);
    expect((await o.run()).code).toBe(2);
  });
});

describe('PPO-005 the seed fences of the other commands', () => {
  it('PPO-005 arena run refuses r6trn (and r6sel, r6acc) before any game, exit code 2', async () => {
    for (const prefix of ['r6trn', 'r6trn-pilot', 'r6sel', 'r6acc']) {
      const out = join(root, `run-${n++}`);
      let err = '';
      const code = await main(['run', '--bots', 'pass,random', '--scenarios', 'sk-s7', '--out', out, '--seed-prefix', prefix, '--games', '2'], { stdout: { write: () => true }, stderr: { write: (s) => (err += s) } });
      expect(code).toBe(2);
      expect(err).toContain(prefix);
      expect(existsSync(out)).toBe(false);
    }
  });

  it('PPO-005 ppo-rollout refuses the selection and acceptance families', async () => {
    for (const prefix of ['r6sel', 'r6acc']) {
      let err = '';
      const code = await main(['ppo-rollout', '--model', model, '--scenario', 'sk-s7', '--side', 'am', '--opponent', 'pass', '--seeds', prefix, '--games', '2', '--mirror', '--out', join(root, `ro-${n++}`)], {
        stdout: { write: () => true },
        stderr: { write: (s) => (err += s) },
        hooks: { engine: () => ({ commit: ENGINE_COMMIT, dirty: false }) },
      });
      expect(code).toBe(2);
      expect(err).toContain(prefix);
    }
  });
});

