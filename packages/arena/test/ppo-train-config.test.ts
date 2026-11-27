import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PpoTrainRefusal, loadPpoConfig, parsePpoConfig, ppoConfigHash } from '../src/ppo/config';
import { configObject, sha256, writeJson } from './ppoTrainFixtures';

/** [PPO-005] The frozen configuration: every key, unknown keys refused, the hash of the canonical JSON, the seed fences of the config. */

let root: string;
let model: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-config-'));
  model = join(root, 'model.json');
  writeFileSync(model, '{"a":1}\n');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = (over: Record<string, unknown> = {}): Record<string, unknown> => configObject(model, over);

describe('PPO-005 the frozen configuration', () => {
  it('PPO-005 accepts a complete configuration and fills the stated defaults (keepRollouts false, mlflow false, threads 1, valueHidden [32])', () => {
    const o = base();
    delete (o['hyper'] as Record<string, unknown>)['threads'];
    delete (o['hyper'] as Record<string, unknown>)['network'];
    const c = parsePpoConfig(o);
    expect(c.keepRollouts).toBe(false);
    expect(c.mlflow).toBe(false);
    expect(c.hyper.threads).toBe(1);
    expect(c.hyper.network).toEqual({ valueHidden: [32] });
    expect(c.scenarioId).toBe('sk-s7');
    expect(c.seedPrefixes).toEqual({ train: 'r6trn', select: 'r6sel', accept: 'r6acc' });
  });

  it.each(['scenarioId', 'side', 'opponent', 'initialModel', 'hyper', 'gamesPerIteration', 'iterations', 'selectEvery', 'selectGames', 'acceptGames', 'seedPrefixes', 'workers', 'enginePin'])(
    'PPO-005 refuses a configuration without %s',
    (key) => {
      const o = base();
      delete o[key];
      expect(() => parsePpoConfig(o)).toThrow(PpoTrainRefusal);
      expect(() => parsePpoConfig(o)).toThrow(key);
    },
  );

  it.each(['gamma', 'lambda', 'epsilon', 'entropyCoef', 'valueCoef', 'lr', 'epochs', 'minibatch', 'gradClip', 'seed'])('PPO-005 refuses a hyper block without %s', (key) => {
    const o = base();
    delete (o['hyper'] as Record<string, unknown>)[key];
    expect(() => parsePpoConfig(o)).toThrow(`hyper.${key}`);
  });

  it('PPO-005 refuses an unknown key at the top level and inside hyper, initialModel, seedPrefixes and network, naming it', () => {
    expect(() => parsePpoConfig(base({ surprise: 1 }))).toThrow(/unknown key "surprise"/);
    const h = base();
    (h['hyper'] as Record<string, unknown>)['momentum'] = 0.9;
    expect(() => parsePpoConfig(h)).toThrow(/unknown key "momentum"/);
    const i = base();
    (i['initialModel'] as Record<string, unknown>)['extra'] = 1;
    expect(() => parsePpoConfig(i)).toThrow(/unknown key "extra"/);
    const s = base({ seedPrefixes: { train: 'r6trn', select: 'r6sel', accept: 'r6acc', more: 'x' } });
    expect(() => parsePpoConfig(s)).toThrow(/unknown key "more"/);
    const n = base();
    ((n['hyper'] as Record<string, unknown>)['network'] as Record<string, unknown>)['normalisationFrom'] = '/x';
    expect(() => parsePpoConfig(n)).toThrow(/unknown key "normalisationFrom"/);
  });

  it('PPO-005 takes the initial model as a path with its sha256, or as scratch with the file its normalisation comes from', () => {
    expect(parsePpoConfig(base()).initialModel).toEqual({ path: model, sha256: sha256('{"a":1}\n') });
    const scratch = parsePpoConfig(base({ initialModel: { scratch: true, normalisationFrom: 'experiments/x/model.json' } }));
    expect(scratch.initialModel).toEqual({ scratch: true, normalisationFrom: 'experiments/x/model.json' });
    expect(() => parsePpoConfig(base({ initialModel: { scratch: true } }))).toThrow(/normalisationFrom/);
    expect(() => parsePpoConfig(base({ initialModel: { path: model } }))).toThrow(/sha256/);
    expect(() => parsePpoConfig(base({ initialModel: { path: model, sha256: 'abc' } }))).toThrow(/sha256/);
    expect(() => parsePpoConfig(base({ initialModel: { scratch: false } }))).toThrow(/scratch/);
  });

  it.each([
    ['gamesPerIteration', 3],
    ['gamesPerIteration', 0],
    ['selectGames', 5],
    ['acceptGames', 7],
    ['iterations', 0],
    ['selectEvery', 0],
    ['workers', 0],
  ])('PPO-005 refuses %s = %s (games are even for the mirrored seeds, counts are positive)', (key, value) => {
    expect(() => parsePpoConfig(base({ [key]: value }))).toThrow(key);
  });

  it('PPO-005 refuses a keepRollouts or mlflow that is not a boolean and an empty opponent', () => {
    expect(() => parsePpoConfig(base({ keepRollouts: 'yes' }))).toThrow('keepRollouts');
    expect(() => parsePpoConfig(base({ mlflow: 1 }))).toThrow('mlflow');
    expect(() => parsePpoConfig(base({ opponent: '' }))).toThrow('opponent');
  });

  it('PPO-005 the training driver refuses the selection and acceptance families as its training prefix, and every earlier family', () => {
    for (const train of ['r6sel', 'r6acc', 'r5trn', 'r4trn', 'arena']) {
      expect(() => parsePpoConfig(base({ seedPrefixes: { train, select: 'r6sel', accept: 'r6acc' } }))).toThrow(/ppo-train|r6trn/);
    }
    expect(() => parsePpoConfig(base({ seedPrefixes: { train: 'r6sel', select: 'r6sel', accept: 'r6acc' } }))).toThrow(PpoTrainRefusal);
  });

  it('PPO-005 the selection prefix must be r6sel* and the acceptance prefix r6acc*: each family goes to its own command only', () => {
    expect(() => parsePpoConfig(base({ seedPrefixes: { train: 'r6trn', select: 'r6trn', accept: 'r6acc' } }))).toThrow(/select/);
    expect(() => parsePpoConfig(base({ seedPrefixes: { train: 'r6trn', select: 'r6acc', accept: 'r6acc' } }))).toThrow(/select/);
    expect(() => parsePpoConfig(base({ seedPrefixes: { train: 'r6trn', select: 'r6sel', accept: 'r6sel' } }))).toThrow(/accept/);
    expect(parsePpoConfig(base({ seedPrefixes: { train: 'r6trn2', select: 'r6sel2', accept: 'r6acc2' } })).seedPrefixes.train).toBe('r6trn2');
  });

  it.each([
    ['gamma', 0],
    ['gamma', 1.5],
    ['lambda', 2],
    ['epsilon', 1],
    ['lr', 0],
    ['epochs', 0],
    ['minibatch', 1.5],
    ['gradClip', 0],
    ['seed', -1],
    ['entropyCoef', -0.1],
  ])('PPO-005 refuses hyper.%s = %s', (key, value) => {
    const o = base();
    (o['hyper'] as Record<string, unknown>)[key] = value;
    expect(() => parsePpoConfig(o)).toThrow(`hyper.${key}`);
  });
});

describe('PPO-005 the last iteration is evaluated', () => {
  it('PPO-005 refuses iterations that are not a multiple of selectEvery (the final model would never be evaluated), naming both', () => {
    expect(() => parsePpoConfig(base({ iterations: 7, selectEvery: 2 }))).toThrow(/iterations.*selectEvery|selectEvery.*iterations/);
    expect(() => parsePpoConfig(base({ iterations: 250, selectEvery: 25 }))).not.toThrow();
    expect(() => parsePpoConfig(base({ iterations: 6, selectEvery: 6 }))).not.toThrow();
    expect(() => parsePpoConfig(base({ iterations: 3, selectEvery: 4 }))).toThrow(PpoTrainRefusal);
  });
});

describe('PPO-005 the configuration hash', () => {
  it('PPO-005 is the sha256 of the canonical JSON: the same content in another key order and with the defaults written out hashes alike', () => {
    const a = parsePpoConfig(base());
    const reordered = Object.fromEntries(Object.entries(base()).reverse());
    expect(ppoConfigHash(parsePpoConfig(reordered))).toBe(ppoConfigHash(a));
    expect(ppoConfigHash(parsePpoConfig(base({ keepRollouts: false, mlflow: false })))).toBe(ppoConfigHash(a));
    expect(ppoConfigHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('PPO-005 changes with any key, including the number of iterations and a hyperparameter', () => {
    const h = ppoConfigHash(parsePpoConfig(base()));
    expect(ppoConfigHash(parsePpoConfig(base({ iterations: 8 })))).not.toBe(h);
    expect(ppoConfigHash(parsePpoConfig(base({ keepRollouts: true })))).not.toBe(h);
    const o = base();
    (o['hyper'] as Record<string, unknown>)['lr'] = 0.001;
    expect(ppoConfigHash(parsePpoConfig(o))).not.toBe(h);
  });

  it('PPO-005 loadPpoConfig reads the file and returns the text verbatim next to the hash; bad JSON and a missing file are refusals', () => {
    const path = writeJson(join(root, 'cfg', 'r6-ppo-a.json'), base());
    const loaded = loadPpoConfig(path);
    expect(loaded.hash).toBe(ppoConfigHash(parsePpoConfig(base())));
    expect(loaded.text.startsWith('{')).toBe(true);
    writeFileSync(join(root, 'bad.json'), '{ not json');
    expect(() => loadPpoConfig(join(root, 'bad.json'))).toThrow(PpoTrainRefusal);
    expect(() => loadPpoConfig(join(root, 'missing.json'))).toThrow(PpoTrainRefusal);
  });
});
