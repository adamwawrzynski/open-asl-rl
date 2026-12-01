import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MlflowClient } from '../src/mlflow';
import { PpoTrainFailure, PpoTrainRefusal, TrainerError, runPpoTrain, type PpoTrainDeps } from '../src/ppo/train';
import { ENGINE_GIT, GIT, configObject, fakeDeps, newCalls, readJson, readJsonl, sha256, trainOptions, writeJson, type FakeOptions } from './ppoTrainFixtures';

/**
 * [PPO-005] The training loop with a fake rollout, a fake trainer and a fake evaluation (the loop logic: order, files, seeds, resume, frozen configuration, provenance, pilot, selection cadence, MLflow),
 * and [PPO-007] what the loop plays every `selectEvery` iterations. No game and no Python here; the real ones are in `ppo-train-smoke.test.ts`.
 */

let root: string;
let model: string;
let n = 0;
const fresh = (name = 'run'): string => join(root, `${name}-${n++}`);

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-train-'));
  model = join(root, 'initial.json');
  writeFileSync(model, '{"initial":true}\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const cfgFile = (over: Record<string, unknown> = {}): string => writeJson(join(root, `cfg-${n++}`, 'r6-ppo-a.json'), configObject(model, over));

/** Runs the driver with fakes; returns the calls and the run directory. */
async function run(over: { config?: Record<string, unknown>; out?: string; fake?: FakeOptions; options?: Parameters<typeof trainOptions>[2]; calls?: ReturnType<typeof newCalls>; deps?: Partial<PpoTrainDeps> } = {}) {
  const calls = over.calls ?? newCalls();
  const out = over.out ?? fresh();
  const configPath = cfgFile(over.config);
  // a resume continues to the end unless it says otherwise: the `stopAfter` of the first invocation is not carried over
  const go = (opts: Parameters<typeof trainOptions>[2] = {}) => runPpoTrain(trainOptions(configPath, out, { ...over.options, ...(opts.resume === true ? { stopAfter: undefined } : {}), ...opts }), { ...fakeDeps(calls, over.fake), ...over.deps });
  return { calls, out, configPath, go, result: await go().catch((e: unknown) => e) };
}

const models = (out: string): Record<string, string> => (readJson(join(out, 'run.json'))['models'] ?? {}) as Record<string, string>;
const fileSha = (out: string, name: string): string => sha256(readFileSync(join(out, 'models', name)));

describe('PPO-005 order and files of an iteration', () => {
  it('PPO-005 initialises the model before iteration 1, then per iteration k: rollout with iter-(k-1), update to iter-k, in that order', async () => {
    const { calls, out, result } = await run({ config: { iterations: 3, selectEvery: 3 } });
    expect(result).toMatchObject({ status: 'finished', iterationsDone: 3 });
    expect(calls.log).toEqual(['init', 'rollout 1', 'train 1', 'rollout 2', 'train 2', 'rollout 3', 'train 3', 'evaluate 3']);
    expect(calls.rollouts.map((r) => r.modelPath)).toEqual([0, 1, 2].map((k) => join(out, 'models', `iter-${k}.json`)));
    expect(calls.rollouts.map((r) => r.outDir)).toEqual([1, 2, 3].map((k) => join(out, 'rollouts', `iter-${k}`)));
    for (const k of [0, 1, 2, 3]) {
      expect(existsSync(join(out, 'models', `iter-${k}.json`))).toBe(true);
      expect(existsSync(join(out, 'models', `iter-${k}.pt`))).toBe(true);
    }
  });

  it('PPO-005 calls the trainer for iteration 0 with --init-only semantics: the initial model path as init:model:<path> and the stable hyper file', async () => {
    const { calls, out } = await run({ config: { iterations: 1 } });
    const init = calls.trainerCalls[0]!;
    expect(init).toMatchObject({ kind: 'init', init: `init:model:${model}`, outModel: join(out, 'models', 'iter-0.json'), outState: join(out, 'models', 'iter-0.pt') });
    const update = calls.trainerCalls[1]!;
    expect(update).toMatchObject({ kind: 'update', iteration: 1, rollout: join(out, 'rollouts', 'iter-1'), stateIn: join(out, 'models', 'iter-0.pt'), outModel: join(out, 'models', 'iter-1.json'), outState: join(out, 'models', 'iter-1.pt') });
    expect(init.config).toBe(update.config);
    expect(init.config).toBe(join(out, 'ppo-hyper.json'));
    expect(readJson(init.config)).toMatchObject({ gamma: 0.99, lambda: 0.95, epochs: 2, seed: 7, network: { valueHidden: [8] } });
  });

  it('PPO-005 a scratch start calls init:scratch and passes the absolute normalisationFrom path to the trainer in the network block', async () => {
    const norm = join(root, 'norm-source.json');
    writeFileSync(norm, '{"norm":true}\n');
    const { calls, out } = await run({ config: { iterations: 1, initialModel: { scratch: true, normalisationFrom: norm } } });
    expect(calls.trainerCalls[0]).toMatchObject({ kind: 'init', init: 'init:scratch' });
    const hyper = readJson(join(out, 'ppo-hyper.json')) as { network: { normalisationFrom: string; valueHidden: number[] } };
    expect(hyper.network.normalisationFrom).toBe(norm);
    expect(hyper.network.valueHidden).toEqual([8]);
  });

  it('PPO-005 the rollout is asked for the configured scenario, side, opponent, mirrored games, gamma, workers and the engine commit', async () => {
    const { calls } = await run({ config: { iterations: 1, gamesPerIteration: 6, workers: 3 } });
    expect(calls.rollouts[0]).toMatchObject({ scenarioId: 'sk-s7', side: 'am', opponent: 'heuristic', seedPrefix: 'r6trn', games: 6, mirror: true, gamma: 0.99, workers: 3, iteration: 1, engineCommit: ENGINE_GIT.commit });
  });

  it('PPO-005 writes ONE metrics line per iteration, LAST: after the update and after the rollout directory is deleted, with the trainer metrics, the timings, the load average and the model sha256', async () => {
    const seen: { rolloutGone: boolean; lines: number }[] = [];
    let call = 0;
    const out = fresh();
    const { result } = await run({
      out,
      config: { iterations: 2, selectEvery: 2 },
      deps: {
        // called at the start and at the end of every iteration: the 2nd, 4th, ... call is "load at the end", just before the line is written
        loadavg: () => {
          call++;
          if (call % 2 === 0) {
            const k = call / 2;
            seen.push({ rolloutGone: !existsSync(join(out, 'rollouts', `iter-${k}`)), lines: existsSync(join(out, 'metrics.jsonl')) ? readJsonl(join(out, 'metrics.jsonl')).length : 0 });
          }
          return [call, 0, 0];
        },
      },
    });
    expect(result).toMatchObject({ status: 'finished' });
    expect(seen).toEqual([
      { rolloutGone: true, lines: 0 },
      { rolloutGone: true, lines: 1 },
    ]);
    const lines = readJsonl(join(out, 'metrics.jsonl'));
    expect(lines).toHaveLength(2);
    const l1 = lines[0]!;
    expect(l1).toMatchObject({ iteration: 1, winRate: 0.5, policyLoss: 0.1, decisions: 101, modelSha256: fileSha(out, 'iter-1.json'), stateSha256: sha256(readFileSync(join(out, 'models', 'iter-1.pt'))) });
    for (const key of ['rolloutMs', 'trainMs', 'iterationMs']) expect(typeof l1[key]).toBe('number');
    expect(l1['iterationMs'] as number).toBeGreaterThanOrEqual((l1['rolloutMs'] as number) + (l1['trainMs'] as number));
    expect(l1['loadavgStart']).toEqual([1, 0, 0]);
    expect(l1['loadavgEnd']).toEqual([2, 0, 0]);
    expect(lines[1]).toMatchObject({ iteration: 2, loadavgStart: [3, 0, 0], loadavgEnd: [4, 0, 0] });
  });

  it('PPO-005 deletes the rollout directory after the update unless keepRollouts', async () => {
    const dropped = await run({ config: { iterations: 2, selectEvery: 2 } });
    expect(existsSync(join(dropped.out, 'rollouts', 'iter-1'))).toBe(false);
    expect(existsSync(join(dropped.out, 'rollouts', 'iter-2'))).toBe(false);
    const kept = await run({ config: { iterations: 2, selectEvery: 2, keepRollouts: true } });
    expect(existsSync(join(kept.out, 'rollouts', 'iter-1', 'manifest.json'))).toBe(true);
    expect(existsSync(join(kept.out, 'rollouts', 'iter-2', 'manifest.json'))).toBe(true);
  });

  it('PPO-005 the model of iteration k is the one the rollout of iteration k+1 is played with (chained through the files)', async () => {
    const { out } = await run({ config: { iterations: 3, selectEvery: 3, keepRollouts: true } });
    for (const k of [1, 2, 3]) {
      const manifest = readJson(join(out, 'rollouts', `iter-${k}`, 'manifest.json'));
      expect(manifest['modelSha256']).toBe(fileSha(out, `iter-${k - 1}.json`));
    }
  });
});

describe('PPO-005 seeds', () => {
  const seedsOf = (c: ReturnType<typeof newCalls>) => c.rollouts.map((r) => ({ prefix: r.seedPrefix, iteration: r.iteration, games: r.games }));

  it('PPO-005 plays r6trn-<k>-<i>: no seed repeats across the iterations of one run', async () => {
    const { calls } = await run({ config: { iterations: 6, gamesPerIteration: 4, selectEvery: 6 } });
    expect(calls.rollouts.map((r) => r.iteration)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(new Set(calls.rollouts.map((r) => `${r.seedPrefix}-${r.iteration}`)).size).toBe(6);
    const all = calls.rollouts.flatMap((r) => Array.from({ length: r.games / 2 }, (_, i) => `${r.seedPrefix}-${r.iteration}-${i}`));
    expect(new Set(all).size).toBe(all.length);
    expect(all[0]).toBe('r6trn-1-0');
  });

  it('PPO-005 two runs of the same configuration play the same seed sequence', async () => {
    const a = await run({ config: { iterations: 3, selectEvery: 3 } });
    const b = await run({ config: { iterations: 3, selectEvery: 3 } });
    expect(seedsOf(a.calls)).toEqual(seedsOf(b.calls));
  });
});

describe('PPO-005 resume', () => {
  const full = async () => {
    const r = await run({ config: { iterations: 6, selectEvery: 6 } });
    return r;
  };

  it('PPO-005 a run stopped after iteration 3 and resumed to 6 yields models 4 to 6 with the same sha256 as an uninterrupted run 0..6', async () => {
    const whole = await full();
    const calls = newCalls();
    const stopped = await run({ config: { iterations: 6, selectEvery: 6 }, calls, options: { stopAfter: 3 } });
    expect(stopped.result).toMatchObject({ status: 'running', iterationsDone: 3 });
    expect(readJsonl(join(stopped.out, 'metrics.jsonl'))).toHaveLength(3);
    expect(calls.log.filter((l) => l.startsWith('rollout'))).toEqual(['rollout 1', 'rollout 2', 'rollout 3']);

    const resumed = await stopped.go({ resume: true });
    expect(resumed).toMatchObject({ status: 'finished', iterationsDone: 6 });
    expect(calls.log.filter((l) => l.startsWith('rollout'))).toEqual(['rollout 1', 'rollout 2', 'rollout 3', 'rollout 4', 'rollout 5', 'rollout 6']);
    expect(calls.log.filter((l) => l === 'init')).toHaveLength(1);
    for (const k of [0, 1, 2, 3, 4, 5, 6]) {
      expect(fileSha(stopped.out, `iter-${k}.json`)).toBe(fileSha(whole.out, `iter-${k}.json`));
      expect(sha256(readFileSync(join(stopped.out, 'models', `iter-${k}.pt`)))).toBe(sha256(readFileSync(join(whole.out, 'models', `iter-${k}.pt`))));
    }
    expect(models(stopped.out)).toEqual(models(whole.out));
    expect(readJsonl(join(stopped.out, 'metrics.jsonl')).map((l) => l['modelSha256'])).toEqual(readJsonl(join(whole.out, 'metrics.jsonl')).map((l) => l['modelSha256']));
  });

  it('PPO-005 a trainer that fails in iteration 4 fails the run (status failed, its message kept, exit code 2); the half-finished iteration is redone from its start on resume', async () => {
    const whole = await full();
    const fake: FakeOptions = { failTrainAt: { iteration: 4, exitCode: 2, message: 'train_ppo: refused: boom', writeBefore: true } };
    const calls = newCalls();
    const failed = await run({ config: { iterations: 6, selectEvery: 6 }, calls, fake });
    expect(failed.result).toBeInstanceOf(PpoTrainFailure);
    expect((failed.result as PpoTrainFailure).exitCode).toBe(2);
    expect((failed.result as PpoTrainFailure).message).toContain('boom');
    const rj = readJson(join(failed.out, 'run.json'));
    expect(rj['status']).toBe('failed');
    expect(rj['error']).toContain('boom');
    expect(readJsonl(join(failed.out, 'metrics.jsonl'))).toHaveLength(3);
    // half-finished: the rollout directory is there, no metrics line, and the trainer had written the iter-4 files already
    expect(existsSync(join(failed.out, 'rollouts', 'iter-4'))).toBe(true);
    expect(existsSync(join(failed.out, 'models', 'iter-4.json'))).toBe(true);

    const healed = newCalls();
    const resumed = await runPpoTrain(trainOptions(failed.configPath, failed.out, { resume: true }), fakeDeps(healed));
    expect(resumed).toMatchObject({ status: 'finished', iterationsDone: 6 });
    expect(healed.log[0]).toBe('rollout 4');
    expect(healed.log.filter((l) => l === 'init')).toHaveLength(0);
    for (const k of [4, 5, 6]) expect(fileSha(failed.out, `iter-${k}.json`)).toBe(fileSha(whole.out, `iter-${k}.json`));
    expect(readJson(join(failed.out, 'run.json'))['status']).toBe('finished');
    expect(readJsonl(join(failed.out, 'metrics.jsonl')).map((l) => l['iteration'])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(existsSync(join(failed.out, 'rollouts', 'iter-4'))).toBe(false);
  });

  it('PPO-005 a trainer that exits with a code other than 2 gives exit code 1; the error is kept in run.json', async () => {
    const r = await run({ config: { iterations: 2 }, fake: { failTrainAt: { iteration: 1, exitCode: 137, message: 'killed' } } });
    expect((r.result as PpoTrainFailure).exitCode).toBe(1);
    expect(readJson(join(r.out, 'run.json'))).toMatchObject({ status: 'failed' });
  });

  it('PPO-005 a half-finished iteration (rollout directory present, no metrics line) is redone from its start, with stale outputs removed', async () => {
    const r = await run({ config: { iterations: 3, selectEvery: 3 }, options: { stopAfter: 2 } });
    mkdirSync(join(r.out, 'rollouts', 'iter-3'), { recursive: true });
    writeFileSync(join(r.out, 'rollouts', 'iter-3', 'stale.bin'), 'half written');
    writeFileSync(join(r.out, 'models', 'iter-3.json'), 'stale');
    const calls = newCalls();
    const done = await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls));
    expect(done).toMatchObject({ status: 'finished', iterationsDone: 3 });
    expect(calls.log).toEqual(['rollout 3', 'train 3', 'evaluate 3']);
    expect(existsSync(join(r.out, 'rollouts', 'iter-3', 'stale.bin'))).toBe(false);
    expect(readFileSync(join(r.out, 'models', 'iter-3.json'), 'utf8')).not.toBe('stale');
  });

  it('PPO-005 a torn last metrics line (the driver was killed while writing it) is a missing line: the iteration is redone', async () => {
    const r = await run({ config: { iterations: 3, selectEvery: 3 }, options: { stopAfter: 2 } });
    const path = join(r.out, 'metrics.jsonl');
    writeFileSync(path, `${readFileSync(path, 'utf8')}{"iteration":3,"modelSha`);
    const calls = newCalls();
    await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls));
    expect(calls.log).toEqual(['rollout 3', 'train 3', 'evaluate 3']);
    expect(readJsonl(path).map((l) => l['iteration'])).toEqual([1, 2, 3]);
  });

  it('PPO-005 the resume verifies the chain: a missing model up to the last metrics line, or one whose sha256 changed, is refused before any game', async () => {
    const r = await run({ config: { iterations: 4, selectEvery: 4 }, options: { stopAfter: 3 } });
    const calls = newCalls();
    const kept = readFileSync(join(r.out, 'models', 'iter-2.json'));
    rmSync(join(r.out, 'models', 'iter-2.json'));
    await expect(runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls))).rejects.toThrow(/iter-2\.json/);
    writeFileSync(join(r.out, 'models', 'iter-2.json'), 'tampered');
    await expect(runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls))).rejects.toThrow(/sha256/);
    writeFileSync(join(r.out, 'models', 'iter-2.json'), kept);
    rmSync(join(r.out, 'models', 'iter-1.pt'));
    await expect(runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls))).rejects.toThrow(/iter-1\.pt/);
    expect(calls.log).toEqual([]);
  });

  it('PPO-005 the crash window between a metrics line and run.json: the resume backfills run.models from the verified metrics line, and a model file that does not match it is still refused', async () => {
    const whole = await run({ config: { iterations: 4, selectEvery: 4 } });
    const r = await run({ config: { iterations: 4, selectEvery: 4 }, options: { stopAfter: 3 } });
    // the driver died after writing the metrics line of iteration 3 and before saving run.json
    const path = join(r.out, 'run.json');
    const rj = readJson(path) as Record<string, unknown> & { models: Record<string, string> };
    delete rj.models['3'];
    delete rj.models['2'];
    writeJson(path, rj);
    const tampered = readFileSync(join(r.out, 'models', 'iter-3.json'));
    writeFileSync(join(r.out, 'models', 'iter-3.json'), 'not the model of the metrics line');
    const calls = newCalls();
    await expect(runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls))).rejects.toThrow(/iter-3\.json.*sha256/);
    expect(calls.log).toEqual([]);
    expect(Object.keys(models(r.out)).sort()).toEqual(['0', '1']);
    writeFileSync(join(r.out, 'models', 'iter-3.json'), tampered);
    // a resume that plays nothing more (stopAfter 3) already backfills
    await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true, stopAfter: 3 }), fakeDeps(calls));
    expect(models(r.out)).toEqual(Object.fromEntries(Object.entries(models(whole.out)).filter(([k]) => k !== '4')));
    await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls));
    expect(models(r.out)).toEqual(models(whole.out));
    expect(Object.keys(models(r.out)).sort()).toEqual(['0', '1', '2', '3', '4']);
  });

  it('PPO-005 resuming a finished run does nothing and exits cleanly', async () => {
    const r = await run({ config: { iterations: 2, selectEvery: 2 } });
    const calls = newCalls();
    const again = await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls));
    expect(again).toMatchObject({ status: 'finished', iterationsDone: 2 });
    expect(calls.log).toEqual([]);
  });

  it('PPO-005 a stop before iteration 1 (iteration 0 exists) is resumable: the model of iteration 0 is not built again', async () => {
    const r = await run({ config: { iterations: 2, selectEvery: 2 }, options: { stopAfter: 0 } });
    expect(Object.keys(models(r.out))).toEqual(['0']);
    const calls = newCalls();
    await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls));
    expect(calls.log).toEqual(['rollout 1', 'train 1', 'rollout 2', 'train 2', 'evaluate 2']);
  });
});

describe('PPO-005 the frozen configuration is checked', () => {
  it('PPO-005 a start with a config whose hash differs from the run directory is refused before any game', async () => {
    const r = await run({ config: { iterations: 2, selectEvery: 2 }, options: { stopAfter: 1 } });
    const other = cfgFile({ iterations: 2, selectEvery: 2, gamesPerIteration: 8 });
    const calls = newCalls();
    await expect(runPpoTrain(trainOptions(other, r.out, { resume: true }), fakeDeps(calls))).rejects.toThrow(/hash/);
    await expect(runPpoTrain(trainOptions(other, r.out, { resume: true }), fakeDeps(calls))).rejects.toBeInstanceOf(PpoTrainRefusal);
    expect(calls.log).toEqual([]);
    expect(readJson(join(r.out, 'run.json'))['status']).toBe('running');
  });

  it('PPO-005 extending a run by changing "iterations" is a different configuration: refused (a longer run is a new run)', async () => {
    const r = await run({ config: { iterations: 2, selectEvery: 2 } });
    const longer = cfgFile({ iterations: 3, selectEvery: 3 });
    await expect(runPpoTrain(trainOptions(longer, r.out, { resume: true }), fakeDeps(newCalls()))).rejects.toThrow(/hash/);
  });

  it('PPO-005 a start into a non-empty directory without --resume is refused, and an existing empty directory is accepted', async () => {
    const r = await run({ config: { iterations: 1 } });
    const calls = newCalls();
    await expect(runPpoTrain(trainOptions(r.configPath, r.out), fakeDeps(calls))).rejects.toThrow(/--resume/);
    expect(calls.log).toEqual([]);
    const empty = fresh();
    mkdirSync(empty);
    await expect(runPpoTrain(trainOptions(r.configPath, empty), fakeDeps(calls))).resolves.toMatchObject({ status: 'finished' });
  });

  it('PPO-005 --resume on a directory that has no run.json is refused, and so is a pilot resume of a full run and the reverse', async () => {
    const calls = newCalls();
    const cfg = cfgFile({ iterations: 5, selectEvery: 5 });
    const empty = fresh();
    mkdirSync(empty);
    await expect(runPpoTrain(trainOptions(cfg, empty, { resume: true }), fakeDeps(calls))).rejects.toThrow(/run\.json/);
    const full = await run({ config: { iterations: 5, selectEvery: 5 }, options: { stopAfter: 1 } });
    await expect(runPpoTrain(trainOptions(full.configPath, full.out, { resume: true, pilot: true }), fakeDeps(calls))).rejects.toThrow(/pilot/);
    const pilot = await run({ config: { iterations: 5, selectEvery: 5 }, options: { pilot: true, stopAfter: 1 } });
    await expect(runPpoTrain(trainOptions(pilot.configPath, pilot.out, { resume: true }), fakeDeps(calls))).rejects.toThrow(/pilot/);
  });

  it('PPO-005 an unknown key in the configuration file is refused before any game (and nothing is created)', async () => {
    const path = writeJson(join(root, `cfg-${n++}`, 'r6-ppo-bad.json'), { ...configObject(model), surprise: true });
    const out = fresh();
    const calls = newCalls();
    await expect(runPpoTrain(trainOptions(path, out), fakeDeps(calls))).rejects.toThrow(/unknown key "surprise"/);
    expect(calls.log).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it('PPO-005 the sha256 of the initial model in the config is checked against the file', async () => {
    const o = configObject(model);
    (o['initialModel'] as Record<string, unknown>)['sha256'] = '0'.repeat(64);
    const path = writeJson(join(root, `cfg-${n++}`, 'r6-ppo-sha.json'), o);
    const calls = newCalls();
    await expect(runPpoTrain(trainOptions(path, fresh()), fakeDeps(calls))).rejects.toThrow(/sha256/);
    expect(calls.log).toEqual([]);
  });

  it('PPO-005 the engine must be the pinned commit and clean (the games are reproducible from the engine commit)', async () => {
    const cfg = cfgFile({ iterations: 1, enginePin: 'f'.repeat(40) });
    const calls = newCalls();
    await expect(runPpoTrain(trainOptions(cfg, fresh()), fakeDeps(calls))).rejects.toThrow(/pinned/);
    const clean = cfgFile({ iterations: 1 });
    await expect(runPpoTrain(trainOptions(clean, fresh(), { provenance: { git: GIT, engineGit: { ...ENGINE_GIT, dirty: true }, env: trainOptions('', '').provenance.env } }), fakeDeps(calls))).rejects.toThrow(/dirty/);
    expect(calls.log).toEqual([]);
  });

  it('PPO-005 the frozen config is copied verbatim to config.json in the run directory', async () => {
    const r = await run({ config: { iterations: 1 } });
    expect(readFileSync(join(r.out, 'config.json'), 'utf8')).toBe(readFileSync(r.configPath, 'utf8'));
  });
});

describe('PPO-005 seed fences of the driver', () => {
  it('PPO-005 the driver refuses r6sel and r6acc as the training prefix of the config, before any game', async () => {
    for (const train of ['r6sel', 'r6acc']) {
      const path = writeJson(join(root, `cfg-${n++}`, 'r6-ppo-fence.json'), configObject(model, { seedPrefixes: { train, select: 'r6sel', accept: 'r6acc' } }));
      const calls = newCalls();
      const out = fresh();
      await expect(runPpoTrain(trainOptions(path, out), fakeDeps(calls))).rejects.toThrow(PpoTrainRefusal);
      expect(calls.log).toEqual([]);
      expect(existsSync(out)).toBe(false);
    }
  });
});

describe('PPO-005 provenance of the run directory', () => {
  it('PPO-005 run.json holds the config hash, the RL and fork commits with their dirty flags and diff hash, the command line, pilot false, status finished, the sha256 of the model of every iteration, and says the training games are not stored', async () => {
    const dirty = { ...GIT, dirty: true, diffHash: 'd'.repeat(64), diff: 'diff --git a/x b/x\n' };
    const r = await run({ config: { iterations: 2, selectEvery: 2 }, options: { provenance: { git: dirty, engineGit: { ...ENGINE_GIT }, env: trainOptions('', '').provenance.env } } });
    const rj = readJson(join(r.out, 'run.json')) as Record<string, any>;
    const { loadPpoConfig } = await import('../src/ppo/config');
    expect(rj['configHash']).toBe(loadPpoConfig(r.configPath).hash);
    expect(rj['git']).toEqual({ commit: GIT.commit, branch: 'feat/test', dirty: true, diffHash: 'd'.repeat(64) });
    expect(rj['engineGit']).toMatchObject({ commit: ENGINE_GIT.commit, dirty: false });
    expect(rj['diffFile']).toBe(`diffs/${'d'.repeat(64)}.patch`);
    expect(readFileSync(join(r.out, 'diffs', `${'d'.repeat(64)}.patch`), 'utf8')).toBe('diff --git a/x b/x\n');
    expect(rj['command']).toContain('ppo-train');
    expect(rj['argv']).toEqual(expect.arrayContaining(['ppo-train', '--out']));
    expect(rj['pilot']).toBe(false);
    expect(rj['status']).toBe('finished');
    expect(rj['iterations']).toBe(2);
    expect(rj['models']).toEqual({ '0': fileSha(r.out, 'iter-0.json'), '1': fileSha(r.out, 'iter-1.json'), '2': fileSha(r.out, 'iter-2.json') });
    expect(rj['trainingGames']).toBe('reproducible from (seed, model sha256, opponent, engine commit)');
    expect(rj['startedAt']).toMatch(/^\d{4}-/);
    expect(rj['endedAt']).toMatch(/^\d{4}-/);
    expect(rj['initialModel']).toMatchObject({ sha256: sha256('{"initial":true}\n') });
    // the training games are not stored as game records
    expect(readdirSync(r.out).filter((f) => /^games-/.test(f))).toEqual([]);
  });

  it('PPO-005 a resume is recorded in run.json without losing the first start, and the run is running again until it finishes', async () => {
    const r = await run({ config: { iterations: 2, selectEvery: 2 }, options: { stopAfter: 1 } });
    const first = readJson(join(r.out, 'run.json'));
    expect(first['status']).toBe('running');
    await r.go({ resume: true, argv: ['ppo-train', '--resume'] });
    const second = readJson(join(r.out, 'run.json')) as Record<string, any>;
    expect(second['id']).toBe(first['id']);
    expect(second['startedAt']).toBe(first['startedAt']);
    expect(second['status']).toBe('finished');
    expect(second['resumes']).toHaveLength(1);
    expect(second['resumes'][0]).toMatchObject({ argv: ['ppo-train', '--resume'], iterationsDone: 1 });
  });

  it('PPO-005 the failed status is recorded with the failing iteration', async () => {
    const r = await run({ config: { iterations: 3 }, fake: { failTrainAt: { iteration: 2, exitCode: 2, message: 'train_ppo: refused: bad' } } });
    expect(readJson(join(r.out, 'run.json'))).toMatchObject({ status: 'failed', failedIteration: 2 });
  });
});

describe('PPO-005 pilot mode', () => {
  it('PPO-005 plays 3 iterations of the configured size on r6trn-pilot-<k>-<i>, marks run.json pilot: true, and runs NO selection evaluation (the metrics and timings are the same)', async () => {
    const r = await run({ config: { iterations: 250, selectEvery: 1, gamesPerIteration: 4 }, options: { pilot: true } });
    expect(r.result).toMatchObject({ status: 'finished', iterationsDone: 3 });
    expect(r.calls.rollouts.map((x) => [x.seedPrefix, x.iteration, x.games])).toEqual([
      ['r6trn-pilot', 1, 4],
      ['r6trn-pilot', 2, 4],
      ['r6trn-pilot', 3, 4],
    ]);
    expect(r.calls.evaluations).toEqual([]);
    expect(existsSync(join(r.out, 'selection.jsonl'))).toBe(false);
    expect(readJson(join(r.out, 'run.json'))).toMatchObject({ pilot: true, iterations: 3, status: 'finished' });
    const lines = readJsonl(join(r.out, 'metrics.jsonl'));
    expect(lines).toHaveLength(3);
    for (const l of lines) for (const key of ['rolloutMs', 'trainMs', 'iterationMs', 'loadavgStart', 'loadavgEnd', 'modelSha256']) expect(l).toHaveProperty(key);
  });

  it('PPO-005 the pilot seeds are disjoint from the full run seeds', async () => {
    const p = await run({ config: { iterations: 3, selectEvery: 3 }, options: { pilot: true } });
    const f = await run({ config: { iterations: 3, selectEvery: 3 } });
    const seeds = (c: ReturnType<typeof newCalls>): string[] => c.rollouts.flatMap((x) => Array.from({ length: x.games / 2 }, (_, i) => `${x.seedPrefix}-${x.iteration}-${i}`));
    const full = new Set(seeds(f.calls));
    expect(seeds(p.calls).filter((s) => full.has(s))).toEqual([]);
    expect(seeds(p.calls)[0]).toBe('r6trn-pilot-1-0');
  });
});

describe('PPO-007 selection in the loop', () => {
  it('PPO-007 every selectEvery iterations of a full run the loop evaluates the checkpoint, after its metrics line, and appends the result to selection.jsonl', async () => {
    const seen: { iteration: number; metrics: number; rolloutGone: boolean }[] = [];
    const out = fresh();
    const r = await run({
      out,
      config: { iterations: 6, selectEvery: 2 },
      fake: { onEvaluate: (iteration) => seen.push({ iteration, metrics: readJsonl(join(out, 'metrics.jsonl')).length, rolloutGone: !existsSync(join(out, 'rollouts', `iter-${iteration}`)) }) },
    });
    expect(r.calls.log).toEqual(['init', 'rollout 1', 'train 1', 'rollout 2', 'train 2', 'evaluate 2', 'rollout 3', 'train 3', 'rollout 4', 'train 4', 'evaluate 4', 'rollout 5', 'train 5', 'rollout 6', 'train 6', 'evaluate 6']);
    expect(r.calls.evaluations.map((e) => e.run)).toEqual([out, out, out]);
    expect(seen).toEqual([
      { iteration: 2, metrics: 2, rolloutGone: true },
      { iteration: 4, metrics: 4, rolloutGone: true },
      { iteration: 6, metrics: 6, rolloutGone: true },
    ]);
    const lines = readJsonl(join(out, 'selection.jsonl'));
    expect(lines.map((l) => l['iteration'])).toEqual([2, 4, 6]);
    expect(lines[0]).toEqual({ iteration: 2, modelSha256: fileSha(out, 'iter-2.json'), games: 4, wins: 2, losses: 2, draws: 0, capped: 0, winRate: 0.5 });
    expect(Object.keys(lines[0]!)).toEqual(['iteration', 'modelSha256', 'games', 'wins', 'losses', 'draws', 'capped', 'winRate']);
  });

  it('PPO-007 a selection that fails fails the run; on resume the missing evaluation is played BEFORE the next iteration', async () => {
    const calls = newCalls();
    const failed = await run({ config: { iterations: 6, selectEvery: 2 }, calls, fake: { failEvaluateAt: 4 } });
    expect(failed.result).toBeInstanceOf(PpoTrainFailure);
    expect(readJsonl(join(failed.out, 'selection.jsonl')).map((l) => l['iteration'])).toEqual([2]);
    expect(readJsonl(join(failed.out, 'metrics.jsonl'))).toHaveLength(4);
    const healed = newCalls();
    await runPpoTrain(trainOptions(failed.configPath, failed.out, { resume: true }), fakeDeps(healed));
    expect(healed.log).toEqual(['evaluate 4', 'rollout 5', 'train 5', 'rollout 6', 'train 6', 'evaluate 6']);
    expect(readJsonl(join(failed.out, 'selection.jsonl')).map((l) => l['iteration'])).toEqual([2, 4, 6]);
  });

  it('PPO-007 the resumed run does not play an evaluation twice', async () => {
    const r = await run({ config: { iterations: 4, selectEvery: 2 }, options: { stopAfter: 2 } });
    expect(readJsonl(join(r.out, 'selection.jsonl')).map((l) => l['iteration'])).toEqual([2]);
    const calls = newCalls();
    await runPpoTrain(trainOptions(r.configPath, r.out, { resume: true }), fakeDeps(calls));
    expect(calls.evaluations.map((e) => e.iteration)).toEqual([4]);
    expect(readJsonl(join(r.out, 'selection.jsonl')).map((l) => l['iteration'])).toEqual([2, 4]);
  });
});

describe('PPO-005 MLflow', () => {
  interface Req {
    method: string;
    path: string;
    body: string;
  }
  const fakeMlflow = (failing = false, runId = 'run42') => {
    const requests: Req[] = [];
    let attempts = 0;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      attempts++;
      if (failing) throw new Error('connection refused');
      const u = new URL(String(url));
      requests.push({ method: init?.method ?? 'GET', path: u.pathname, body: typeof init?.body === 'string' ? init.body : init?.body ? Buffer.from(init.body as Uint8Array).toString() : '' });
      const json = (o: unknown): Response => new Response(JSON.stringify(o), { status: 200 });
      if (u.pathname.endsWith('get-by-name')) return json({ experiment: { experiment_id: '7' } });
      if (u.pathname.endsWith('runs/create')) return json({ run: { info: { run_id: runId, experiment_id: '7' } } });
      if (u.pathname.endsWith('runs/get')) return json({ run: { info: { run_id: runId, artifact_uri: `mlflow-artifacts:/7/${runId}/artifacts` } } });
      return json({});
    }) as typeof fetch;
    return { client: new MlflowClient('http://mlflow.test', fetchImpl), requests, attempts: () => attempts };
  };

  it('PPO-005 logs the config as params and every iteration\'s metrics and every selection result as stepped metrics, and records the MLflow run id in run.json', async () => {
    const m = fakeMlflow();
    const r = await run({ config: { iterations: 4, selectEvery: 2 }, options: { mlflow: true }, deps: { mlflowClient: m.client } });
    expect(r.result).toMatchObject({ status: 'finished', mlflowRunId: 'run42' });
    expect(readJson(join(r.out, 'run.json'))['mlflowRunId']).toBe('run42');
    const batch = m.requests.filter((q) => q.path.endsWith('runs/log-batch')).map((q) => JSON.parse(q.body) as { params: { key: string; value: string }[]; metrics: { key: string; value: number; step: number }[] });
    const params = Object.fromEntries(batch.flatMap((b) => b.params).map((p) => [p.key, p.value]));
    expect(params['scenarioId']).toBe('sk-s7');
    expect(params['gamesPerIteration']).toBe('4');
    expect(params['configHash']).toMatch(/^[0-9a-f]{64}$/);
    const metrics = batch.flatMap((b) => b.metrics);
    const policyLoss = metrics.filter((x) => x.key === 'ppo.policyLoss').map((x) => [x.step, x.value]);
    expect(policyLoss).toEqual([
      [1, 0.1],
      [2, 0.2],
      [3, 0.30000000000000004],
      [4, 0.4],
    ]);
    expect(metrics.filter((x) => x.key === 'ppo.approxKl.mean')).toHaveLength(4);
    expect(metrics.filter((x) => x.key === 'selection.winRate').map((x) => [x.step, x.value])).toEqual([
      [2, 0.5],
      [4, 1],
    ]);
    expect(metrics.some((x) => x.key === 'ppo.iterationMs')).toBe(true);
    expect(m.requests.some((q) => q.method === 'PUT' && q.path.includes('run.json'))).toBe(true);
  });

  it('PPO-005 an MLflow failure never fails the run: it finishes, no run id is recorded, and the data is kept in mlflow-pending.json', async () => {
    const m = fakeMlflow(true);
    const r = await run({ config: { iterations: 2, selectEvery: 2 }, options: { mlflow: true }, deps: { mlflowClient: m.client } });
    expect(r.result).toMatchObject({ status: 'finished' });
    expect(readJson(join(r.out, 'run.json'))['mlflowRunId']).toBeUndefined();
    expect(existsSync(join(r.out, 'mlflow-pending.json'))).toBe(true);
  });

  type Batch = { run_id: string; params: { key: string; value: string }[]; metrics: { key: string; value: number; step: number }[] };
  const batches = (requests: Req[]): Batch[] => requests.filter((q) => q.path.endsWith('runs/log-batch')).map((q) => JSON.parse(q.body) as Batch);
  const steps = (requests: Req[], key: string): number[] => batches(requests).flatMap((b) => b.metrics.filter((x) => x.key === key).map((x) => x.step));

  it('PPO-005 the MLflow run exists from the first iteration and every metrics line and selection result is logged as it is written, BEFORE the end of the run (a killed run keeps its data)', async () => {
    const m = fakeMlflow();
    const out = fresh();
    let seen: { creates: number; policyLoss: number[]; winRate: number[]; params: boolean; updates: number; puts: number; runJsonId: unknown } | undefined;
    const r = await run({
      out,
      config: { iterations: 4, selectEvery: 2 },
      options: { mlflow: true },
      deps: { mlflowClient: m.client },
      fake: {
        onTrain: (call) => {
          if (call.kind !== 'update' || call.iteration !== 3) return;
          seen = {
            creates: m.requests.filter((q) => q.path.endsWith('runs/create')).length,
            policyLoss: steps(m.requests, 'ppo.policyLoss'),
            winRate: steps(m.requests, 'selection.winRate'),
            params: batches(m.requests).some((b) => b.params.some((p) => p.key === 'scenarioId')),
            updates: m.requests.filter((q) => q.path.endsWith('runs/update')).length,
            puts: m.requests.filter((q) => q.method === 'PUT').length,
            runJsonId: readJson(join(out, 'run.json'))['mlflowRunId'],
          };
        },
      },
    });
    expect(r.result).toMatchObject({ status: 'finished', mlflowRunId: 'run42' });
    // while iteration 3 was being trained: iterations 1-2 and the selection of 2 were already in MLflow, the run id was already in run.json, nothing was finished or uploaded yet
    expect(seen).toEqual({ creates: 1, policyLoss: [1, 2], winRate: [2], params: true, updates: 0, puts: 0, runJsonId: 'run42' });
    expect(steps(m.requests, 'ppo.policyLoss')).toEqual([1, 2, 3, 4]);
    expect(steps(m.requests, 'selection.winRate')).toEqual([2, 4]);
    expect(m.requests.filter((q) => q.path.endsWith('runs/create'))).toHaveLength(1);
    const finish = m.requests.filter((q) => q.path.endsWith('runs/update')).map((q) => JSON.parse(q.body) as { status: string });
    expect(finish).toEqual([expect.objectContaining({ status: 'FINISHED' })]);
  });

  it('PPO-005 a resume continues the SAME MLflow run (the id is read from run.json): no second run is created and the steps continue', async () => {
    const first = fakeMlflow();
    const failed = await run({ config: { iterations: 4, selectEvery: 2 }, options: { mlflow: true }, deps: { mlflowClient: first.client }, fake: { failTrainAt: { iteration: 3, exitCode: 137, message: 'killed' } } });
    expect(failed.result).toBeInstanceOf(PpoTrainFailure);
    expect(readJson(join(failed.out, 'run.json'))['mlflowRunId']).toBe('run42');
    expect(steps(first.requests, 'ppo.policyLoss')).toEqual([1, 2]);

    const second = fakeMlflow(false, 'run99');
    const resumed = await runPpoTrain(trainOptions(failed.configPath, failed.out, { resume: true, mlflow: true }), { ...fakeDeps(newCalls()), mlflowClient: second.client });
    expect(resumed).toMatchObject({ status: 'finished', mlflowRunId: 'run42' });
    expect(second.requests.filter((q) => q.path.endsWith('runs/create'))).toEqual([]);
    expect(batches(second.requests).every((b) => b.run_id === 'run42')).toBe(true);
    expect(steps(second.requests, 'ppo.policyLoss')).toEqual([3, 4]);
    expect(steps(second.requests, 'selection.winRate')).toEqual([4]);
    expect(second.requests.some((q) => q.path.endsWith('runs/update') && q.body.includes('"run42"') && q.body.includes('FINISHED'))).toBe(true);
    expect(readJson(join(failed.out, 'run.json'))['mlflowRunId']).toBe('run42');
  });

  it('PPO-005 when the MLflow run could not be created the first time, a resume creates it and logs the whole history', async () => {
    const down = fakeMlflow(true);
    const failed = await run({ config: { iterations: 4, selectEvery: 2 }, options: { mlflow: true, stopAfter: 2 }, deps: { mlflowClient: down.client } });
    expect(readJson(join(failed.out, 'run.json'))['mlflowRunId']).toBeUndefined();
    const up = fakeMlflow();
    await runPpoTrain(trainOptions(failed.configPath, failed.out, { resume: true, mlflow: true }), { ...fakeDeps(newCalls()), mlflowClient: up.client });
    expect(up.requests.filter((q) => q.path.endsWith('runs/create'))).toHaveLength(1);
    expect(steps(up.requests, 'ppo.policyLoss').sort()).toEqual([1, 2, 3, 4]);
    expect(steps(up.requests, 'selection.winRate').sort()).toEqual([2, 4]);
  });

  it('PPO-005 an MLflow server that is down is tried ONCE per invocation (the loop is not slowed by it), never fails the run, and the data is kept in mlflow-pending.json', async () => {
    const m = fakeMlflow(true);
    const r = await run({ config: { iterations: 4, selectEvery: 2 }, options: { mlflow: true }, deps: { mlflowClient: m.client } });
    expect(r.result).toMatchObject({ status: 'finished' });
    expect(m.attempts()).toBe(1);
    const pending = readJson(join(r.out, 'mlflow-pending.json')) as { error: string; metrics: { key: string; step: number }[] };
    expect(pending.error).toContain('connection refused');
    expect(pending.metrics.filter((x) => x.key === 'ppo.policyLoss').map((x) => x.step)).toEqual([1, 2, 3, 4]);
  });

  it('PPO-005 a failure to log to MLflow does not mask a training failure: the trainer\'s message and exit code are what is thrown', async () => {
    const m = fakeMlflow(true);
    const r = await run({ config: { iterations: 3 }, options: { mlflow: true }, deps: { mlflowClient: m.client }, fake: { failTrainAt: { iteration: 2, exitCode: 2, message: 'train_ppo: refused: boom' } } });
    expect(r.result).toBeInstanceOf(PpoTrainFailure);
    expect((r.result as PpoTrainFailure).exitCode).toBe(2);
    expect((r.result as PpoTrainFailure).message).toContain('boom');
    expect(readJson(join(r.out, 'run.json'))).toMatchObject({ status: 'failed' });
  });

  it('PPO-005 a failure of the MLflow end (finish, upload) is contained too: it cannot mask the original failure', async () => {
    const m = fakeMlflow();
    const throwing = { ...m.client, getOrCreateExperiment: m.client.getOrCreateExperiment.bind(m.client), createRun: m.client.createRun.bind(m.client), logBatch: m.client.logBatch.bind(m.client), uploadArtifact: async () => { throw new Error('upload down'); }, finish: async () => { throw new Error('finish down'); } } as unknown as MlflowClient;
    const r = await run({ config: { iterations: 3 }, options: { mlflow: true }, deps: { mlflowClient: throwing }, fake: { failTrainAt: { iteration: 2, exitCode: 2, message: 'train_ppo: refused: boom2' } } });
    expect((r.result as PpoTrainFailure).message).toContain('boom2');
  });

  it('PPO-005 logs nothing when MLflow is not enabled', async () => {
    const m = fakeMlflow();
    await run({ config: { iterations: 1 }, deps: { mlflowClient: m.client } });
    expect(m.requests).toEqual([]);
  });

  it('PPO-005 "mlflow": true in the config enables it too', async () => {
    const m = fakeMlflow();
    const r = await run({ config: { iterations: 1, mlflow: true }, deps: { mlflowClient: m.client } });
    expect(r.result).toMatchObject({ mlflowRunId: 'run42' });
  });
});

describe('PPO-005 the trainer log', () => {
  it('PPO-005 the output of the trainer of EVERY call (stdout and stderr, successful or failed) is appended to <run>/logs/trainer.log with the command that produced it', async () => {
    const { subprocessTrainer } = await import('../src/ppo/train');
    const script = join(root, `chatty-${n++}.sh`);
    writeFileSync(script, '#!/bin/sh\necho "out line $4"\necho "err line $4" >&2\nif [ "$4" = "boom" ]; then exit 2; fi\n', { mode: 0o755 });
    const log = join(root, `logs-${n++}`, 'trainer.log');
    const train = subprocessTrainer(script, root, {}, log);
    await train({ kind: 'init', init: 'boom-not', config: '/c', outModel: '/m', outState: '/s' });
    await train({ kind: 'init', init: 'boom', config: '/c', outModel: '/m2', outState: '/s2' }).catch(() => undefined);
    const text = readFileSync(log, 'utf8');
    expect(text).toContain('out line boom-not');
    expect(text).toContain('err line boom-not');
    expect(text).toContain('out line boom');
    expect(text).toContain('--out-model /m2');
    expect(text.indexOf('--out-model /m ')).toBeLessThan(text.indexOf('--out-model /m2'));
  });

  it('PPO-005 the driver gives the real trainer the log file in the run directory', async () => {
    const { defaultTrainerLog } = await import('../src/ppo/train');
    expect(defaultTrainerLog('/runs/a')).toBe('/runs/a/logs/trainer.log');
  });
});

describe('PPO-005 the subprocess trainer', () => {
  it('PPO-005 a trainer command that cannot start is an error with exit code 1 and the command named', async () => {
    const { subprocessTrainer } = await import('../src/ppo/train');
    const train = subprocessTrainer('definitely-not-a-command-xyz run python', root, {});
    await expect(train({ kind: 'init', init: 'init:scratch', config: '/c', outModel: '/m', outState: '/s' })).rejects.toThrow(/definitely-not-a-command-xyz/);
    await train({ kind: 'init', init: 'init:scratch', config: '/c', outModel: '/m', outState: '/s' }).catch((e: unknown) => expect(e).toBeInstanceOf(TrainerError));
  });

  it('PPO-005 passes the arguments of the trainer CLI as built (init and update forms) and keeps the stderr of a refusal as the message and its exit code', async () => {
    const { subprocessTrainer } = await import('../src/ppo/train');
    const script = join(root, 'fake-python.sh');
    writeFileSync(script, '#!/bin/sh\necho "ARGS: $@" >&2\nexit 2\n', { mode: 0o755 });
    const train = subprocessTrainer(script, root, {});
    const update = await train({ kind: 'update', iteration: 3, rollout: '/r', stateIn: '/in.pt', config: '/c.json', outModel: '/m.json', outState: '/s.pt', metricsOut: '/x.json' }).catch((e: unknown) => e as TrainerError);
    expect(update).toBeInstanceOf(TrainerError);
    expect((update as TrainerError).exitCode).toBe(2);
    expect((update as TrainerError).message).toContain('-m asl_rl.train_ppo --rollout /r --state-in /in.pt --iteration 3 --out-model /m.json --out-state /s.pt --config /c.json --metrics-out /x.json');
    const init = await train({ kind: 'init', init: 'init:model:/a.json', config: '/c.json', outModel: '/m.json', outState: '/s.pt' }).catch((e: unknown) => e as TrainerError);
    expect((init as TrainerError).message).toContain('-m asl_rl.train_ppo --init init:model:/a.json --config /c.json --out-model /m.json --out-state /s.pt');
  });
});
