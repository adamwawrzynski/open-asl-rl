import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { VALUE_FEATURE_NAMES, loadValueModel, makeMcts2Bot } from '@asl/bots';
import { expandTasks } from '../src/tasks';
import { botFingerprint, resolveSpec } from '../src/play';
import { canonicalSpec, decodeVariant, encodeVariant, resolveVariant } from '../src/variant';

const dir = mkdtempSync(join(tmpdir(), 'value-variant-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A valid model document for the current feature list (zero weights, unit scales); `overrides` replace fields. */
function modelJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const n = VALUE_FEATURE_NAMES.length;
  return {
    schema: 1,
    featureNames: [...VALUE_FEATURE_NAMES],
    mean: new Array<number>(n).fill(0),
    scale: new Array<number>(n).fill(1),
    weights: new Array<number>(n).fill(0),
    bias: 0,
    provenance: { dataHash: 'd'.repeat(64), seedPrefix: 'r4trn', games: 10, rows: 40, lambda: 1, trainerCommit: 'abc1234', enginePin: 'e'.repeat(40) },
    ...overrides,
  };
}

let counter = 0;
function modelFile(doc: unknown = modelJson(), name = `model-${counter++}.json`): string {
  const path = join(dir, name);
  writeFileSync(path, typeof doc === 'string' ? doc : JSON.stringify(doc));
  return path;
}

const b64 = (json: string): string => Buffer.from(json, 'utf8').toString('base64url');
const rawSpec = (kind: 'greedy2' | 'mcts2', json: string): string => `${kind}+${b64(json)}`;
const valueSpec = (path: string, extra: Record<string, unknown> = {}): string => rawSpec('mcts2', JSON.stringify({ value: path, ...extra }));

describe('mcts2 spec with a value: the model file', () => {
  it('[VAL-007] a spec with the path of a model resolves to an mcts2 whose describe() lists the model hash and schema', async () => {
    const path = modelFile();
    const model = loadValueModel(modelJson());
    const bot = await resolveSpec(encodeVariant('mcts2', { value: path, sims: 8 }));
    expect(bot.id).toBe('mcts2');
    const params = bot.describe().params as { sims: number; value: { hash: string; schema: number } };
    expect(params.sims).toBe(8);
    expect(params.value).toEqual({ hash: model.hash, schema: 1 });
    expect(bot.describe().paramsHash).toBe(makeMcts2Bot({ sims: 8, value: model }).describe().paramsHash);
  });

  it('[VAL-007] the spec carries the path, not the model: it round-trips through encode, decode and canonicalSpec', () => {
    const path = modelFile();
    const encoded = encodeVariant('mcts2', { value: path, sims: 8 });
    expect(decodeVariant(encoded)).toEqual({ base: 'mcts2', overrides: { value: path, sims: 8 } });
    expect(canonicalSpec(valueSpec(path, { sims: 8 }))).toBe(encoded);
  });

  it('[VAL-007] a relative path is read against the process cwd', async () => {
    const path = modelFile();
    const bot = await resolveSpec(encodeVariant('mcts2', { value: relative(process.cwd(), path) }));
    expect((bot.describe().params as { value: { hash: string } }).value.hash).toBe(loadValueModel(modelJson()).hash);
  });

  it('[VAL-007] two specs that differ only in the model file have different parameter hashes; the same model in two files has one', () => {
    const a = modelFile(modelJson({ bias: 0 }));
    const b = modelFile(modelJson({ bias: 0.5 }));
    const aAgain = modelFile(modelJson({ bias: 0 }));
    const hashOf = (path: string): string => resolveVariant(encodeVariant('mcts2', { value: path })).describe().paramsHash;
    expect(hashOf(a)).not.toBe(hashOf(b));
    expect(hashOf(a)).toBe(hashOf(aAgain));
    expect(botFingerprint(resolveVariant(encodeVariant('mcts2', { value: a })))).not.toBe(botFingerprint(resolveVariant(encodeVariant('mcts2', { value: b }))));
  });

  it('[VAL-007] a value changes the parameter hash against the same configuration without one', () => {
    const withValue = resolveVariant(encodeVariant('mcts2', { sims: 8, value: modelFile() })).describe().paramsHash;
    expect(withValue).not.toBe(resolveVariant(encodeVariant('mcts2', { sims: 8 })).describe().paramsHash);
  });

  it('[VAL-007] opponentTurns 0 is accepted with a value (VAL-006) and refused without one', () => {
    expect(() => resolveVariant(encodeVariant('mcts2', { value: modelFile(), opponentTurns: 0, depthTurns: 1 }))).not.toThrow();
    expect(() => encodeVariant('mcts2', { opponentTurns: 0, depthTurns: 1 })).toThrow('opponentTurns');
  });
});

describe('mcts2 spec with a value: refused with a message that names the path', () => {
  it('[VAL-007] a missing file', () => {
    const path = join(dir, 'does-not-exist.json');
    const spec = valueSpec(path);
    expect(() => resolveVariant(spec)).toThrow(path);
    expect(() => resolveVariant(spec)).toThrow(/value/);
    expect(() => encodeVariant('mcts2', { value: path })).toThrow(path);
  });

  it('[VAL-007] a file that is not JSON', () => {
    const path = modelFile('{ not json');
    expect(() => resolveVariant(valueSpec(path))).toThrow(path);
    expect(() => resolveVariant(valueSpec(path))).toThrow(/JSON/);
  });

  it('[VAL-007] a model with the wrong feature list, with the loader\'s message', () => {
    const path = modelFile(modelJson({ featureNames: [...VALUE_FEATURE_NAMES].reverse() }));
    const loaderMessage = ((): string => {
      try {
        loadValueModel(modelJson({ featureNames: [...VALUE_FEATURE_NAMES].reverse() }));
      } catch (e) {
        return (e as Error).message;
      }
      return 'the loader accepted a reversed feature list';
    })();
    expect(loaderMessage).toMatch(/feature 0/);
    expect(() => resolveVariant(valueSpec(path))).toThrow(path);
    expect(() => resolveVariant(valueSpec(path))).toThrow(loaderMessage);
  });

  it('[VAL-007] a directory, and a value that is not a non-empty string', () => {
    expect(() => resolveVariant(valueSpec(dir))).toThrow(dir);
    for (const bad of ['', 3, null, true, {}, []]) {
      expect(() => resolveVariant(rawSpec('mcts2', JSON.stringify({ value: bad }))), JSON.stringify(bad)).toThrow(/"value"/);
    }
  });

  it('[VAL-007] greedy2 does not take a value: refused, naming the key, even with a valid model file', () => {
    const path = modelFile();
    expect(() => resolveVariant(rawSpec('greedy2', JSON.stringify({ value: path })))).toThrow('"value"');
    expect(() => encodeVariant('greedy2', { value: path })).toThrow('"value"');
  });

  it('[VAL-007] any other unknown key is still rejected naming it, with or without a value; the known keys list the value', () => {
    const path = modelFile();
    expect(() => resolveVariant(valueSpec(path, { bogus: 1 }))).toThrow('"bogus"');
    expect(() => resolveVariant(rawSpec('mcts2', '{"bogus":1}'))).toThrow('"bogus"');
    expect(() => resolveVariant(rawSpec('mcts2', '{"bogus":1}'))).toThrow(/known:.*value/);
    expect(() => resolveVariant(rawSpec('mcts2', '{"valu":"x"}'))).toThrow('"valu"');
  });

  it('[VAL-007] a bad model is refused before any pool starts: the task expansion of a run throws, so no game is planned', () => {
    const missing = valueSpec(join(dir, 'nope.json'));
    expect(() => expandTasks({ scenarios: ['sk-s7'], bots: ['pass', missing], games: 2, los: 'grid', seedPrefix: 'sv' })).toThrow(/nope\.json/);
    const good = valueSpec(modelFile());
    expect(expandTasks({ scenarios: ['sk-s7'], bots: ['pass', good], games: 2, los: 'grid', seedPrefix: 'sv' }).length).toBeGreaterThan(0);
  });
});

describe('specs without a value are unchanged', () => {
  it('[VAL-007] the parameter hashes of specs of before the change (R3 pin 078a6ff) are the same at the new pin', () => {
    // Computed at the pin of R3 (078a6ff) and at this one (65d1b28): equal.
    const hashOf = (spec: string): string => resolveVariant(spec).describe().paramsHash;
    expect(hashOf(encodeVariant('mcts2', { sims: 32 }))).toBe('eff0b5e56ef0291f47b8bcb8abff4a4b773420e4506c1d883c3e74bdbaf4a4d2');
    // The bare spec is the registered default, which became 16 simulations when mcts2 was registered (SEA-006, fork 7a67c2c).
    expect(hashOf('mcts2')).toBe('ddbffe80797bb7831780c906b99a7b9c8a7d06167e1c247ce11d5604da260d89');
    expect(hashOf(encodeVariant('mcts2', { sims: 16 }))).toBe(hashOf('mcts2'));
    expect(hashOf(encodeVariant('mcts2', { sims: 8, opponentTurns: 2, depthTurns: 2 }))).toBe('e4ec90e43fda44d3dd208af10d0dc467774624ec0d945101655ded735276c420');
    expect(hashOf(encodeVariant('greedy2', { k: 5 }))).toBe('52cfd660b8745a5f7f4b8d074dbc92c38fde27a732263ea76bc43baa24bbe7e7');
    expect(encodeVariant('mcts2', { sims: 32 })).toBe('mcts2+eyJzaW1zIjozMn0');
  });
});
