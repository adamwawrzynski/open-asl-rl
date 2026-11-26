import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, describe, expect, it } from 'vitest';
import { loadImitationModel, makeImitationBot } from '@asl/bots';
import { tallyGauntlet, type GauntletTask } from '../src/gauntlet';
import { botFingerprint, fingerprintOf, playGame, resolveSpec, taskKey, type GameTask } from '../src/play';
import { runTasks } from '../src/pool';
import type { RunRef } from '../src/provenance';
import type { GameRecord } from '../src/record';
import { expandTasks } from '../src/tasks';
import { canonicalSpec, decodeVariant, encodeVariant, isVariantSpec, resolveVariant } from '../src/variant';
import type { WorkerJob, WorkerReply } from '../src/worker';
import { imitationModelJson, writeModelFile } from './imitationModelFile';

const dir = mkdtempSync(join(tmpdir(), 'imitation-variant-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
const modelFile = (doc: unknown = imitationModelJson(), name = `model-${counter++}.json`): string => writeModelFile(dir, name, doc);
const b64 = (json: string): string => Buffer.from(json, 'utf8').toString('base64url');
const rawSpec = (json: string): string => `imit+${b64(json)}`;
const imitSpec = (path: string, extra: Record<string, unknown> = {}): string => rawSpec(JSON.stringify({ model: path, ...extra }));
const matchup = (bot: string): void => void expandTasks({ scenarios: ['sk-s7'], bots: ['pass', bot], games: 2, los: 'grid', seedPrefix: 'iv' });

describe('imit spec: resolution', () => {
  it('[IMP-004] a spec with the path of a model resolves to the imit bot whose describe() lists the model hash, the temperature and base', async () => {
    const path = modelFile();
    const model = loadImitationModel(imitationModelJson());
    const bot = await resolveSpec(encodeVariant('imit', { model: path, temperature: 0.5, base: { pAllInTurns: 3 } }));
    expect(bot.id).toBe('imit');
    expect(bot.version).toBe('0.1-wip');
    const params = bot.describe().params as { model: { hash: string }; temperature: number; base: { pAllInTurns: number } };
    expect(params.model.hash).toBe(model.hash);
    expect(params.temperature).toBe(0.5);
    expect(params.base.pAllInTurns).toBe(3);
    expect(bot.describe().paramsHash).toBe(makeImitationBot({ model, temperature: 0.5, base: { pAllInTurns: 3 } }).describe().paramsHash);
  });

  it('[IMP-004] only the model is required: the temperature is 0 and base the Heuristic 2 defaults without them', () => {
    const params = resolveVariant(imitSpec(modelFile())).describe().params as { temperature: number; base: Record<string, unknown> };
    expect(params.temperature).toBe(0);
    expect(params.base['pAllInTurns']).toBe(1.5);
  });

  it('[IMP-004] the spec carries the path, not the model: it round-trips through encode, decode and canonicalSpec, and is a variant spec', () => {
    const path = modelFile();
    const encoded = encodeVariant('imit', { temperature: 1, model: path });
    expect(encoded.startsWith('imit+')).toBe(true);
    expect(isVariantSpec(encoded)).toBe(true);
    expect(decodeVariant(encoded)).toEqual({ base: 'imit', overrides: { model: path, temperature: 1 } });
    expect(canonicalSpec(imitSpec(path, { temperature: 1 }))).toBe(encoded);
    expect(canonicalSpec(rawSpec(`{ "temperature": 1,\n "model": ${JSON.stringify(path)} }`))).toBe(encoded);
  });

  it('[IMP-004] a relative path is read against the process cwd', () => {
    const path = modelFile();
    const bot = resolveVariant(encodeVariant('imit', { model: relative(process.cwd(), path) }));
    expect((bot.describe().params as { model: { hash: string } }).model.hash).toBe(loadImitationModel(imitationModelJson()).hash);
  });

  it('[IMP-004] two specs that differ only in the model file have different parameter hashes and fingerprints; the same model in two files has one', () => {
    const a = modelFile(imitationModelJson({ seed: 1 }));
    const b = modelFile(imitationModelJson({ seed: 2 }));
    const aAgain = modelFile(imitationModelJson({ seed: 1 }));
    const bot = (path: string, extra: Record<string, unknown> = {}) => resolveVariant(encodeVariant('imit', { model: path, ...extra }));
    expect(bot(a).describe().paramsHash).not.toBe(bot(b).describe().paramsHash);
    expect(bot(a).describe().paramsHash).toBe(bot(aAgain).describe().paramsHash);
    expect(botFingerprint(bot(a))).not.toBe(botFingerprint(bot(b)));
    expect(fingerprintOf(encodeVariant('imit', { model: a }), undefined)).toBe(botFingerprint(bot(a)));
    expect(bot(a).describe().paramsHash).not.toBe(bot(a, { temperature: 0.5 }).describe().paramsHash);
  });

  it('[IMP-004] a bare "imit" is a spec that fails (the model is required), never a registry lookup', () => {
    expect(isVariantSpec('imit')).toBe(true);
    expect(() => resolveVariant('imit')).toThrow(/"model"/);
    expect(() => matchup('imit')).toThrow(/"model"/);
  });
});

describe('imit spec: refused with a message, before any pool starts', () => {
  it('[IMP-004] an unknown key is rejected naming it, and the known keys are listed', () => {
    const path = modelFile();
    expect(() => resolveVariant(imitSpec(path, { bogus: 1 }))).toThrow('"bogus"');
    expect(() => resolveVariant(imitSpec(path, { bogus: 1 }))).toThrow(/known: model, temperature, base/);
    expect(() => resolveVariant(imitSpec(path, { sims: 8, presets: [] }))).toThrow(/"sims".*"presets"|"presets".*"sims"/);
    expect(() => encodeVariant('imit', { model: path, valu: 'x' })).toThrow('"valu"');
  });

  it('[IMP-004] a spec without a model is refused, naming the key', () => {
    expect(() => resolveVariant(rawSpec('{}'))).toThrow(/"model"/);
    expect(() => resolveVariant(rawSpec('{"temperature":0.5}'))).toThrow(/"model"/);
    expect(() => resolveVariant(rawSpec('{}'))).toThrow(/required/);
  });

  it('[IMP-004] a missing file: the message names the key and the path', () => {
    const path = join(dir, 'does-not-exist.json');
    expect(() => resolveVariant(imitSpec(path))).toThrow(path);
    expect(() => resolveVariant(imitSpec(path))).toThrow(/"model"/);
    expect(() => encodeVariant('imit', { model: path })).toThrow(path);
  });

  it('[IMP-004] an unreadable file (a directory) and a file that is not JSON', () => {
    expect(() => resolveVariant(imitSpec(dir))).toThrow(dir);
    expect(() => resolveVariant(imitSpec(dir))).toThrow(/cannot read/);
    const path = modelFile('{ not json');
    expect(() => resolveVariant(imitSpec(path))).toThrow(path);
    expect(() => resolveVariant(imitSpec(path))).toThrow(/JSON/);
  });

  it('[IMP-004] a model that loadImitationModel rejects: refused with the loader\'s own message', () => {
    const doc = (): Record<string, unknown> => imitationModelJson({}, { featureSchema: 2 });
    const loaderMessage = ((): string => {
      try {
        loadImitationModel(doc());
      } catch (e) {
        return (e as Error).message;
      }
      return 'the loader accepted featureSchema 2';
    })();
    expect(loaderMessage).toMatch(/featureSchema/);
    const path = modelFile(doc());
    expect(() => resolveVariant(imitSpec(path))).toThrow(path);
    expect(() => resolveVariant(imitSpec(path))).toThrow(loaderMessage);
    const noWeights = modelFile(imitationModelJson({}, { weights: {} }));
    expect(() => resolveVariant(imitSpec(noWeights))).toThrow(/imitation model/);
  });

  it('[IMP-004] a model that is not a non-empty string is refused naming the key', () => {
    for (const bad of ['', 3, null, true, {}, []]) {
      expect(() => resolveVariant(rawSpec(JSON.stringify({ model: bad }))), JSON.stringify(bad)).toThrow(/"model"/);
    }
  });

  it('[IMP-004] a bad temperature or a bad base is refused naming the key', () => {
    const path = modelFile();
    for (const bad of [-1, 'hot', null, true]) {
      expect(() => resolveVariant(imitSpec(path, { temperature: bad })), JSON.stringify(bad)).toThrow(/"temperature"/);
    }
    expect(() => resolveVariant(imitSpec(path, { base: { wKil: 2 } }))).toThrow('wKil');
    expect(() => resolveVariant(imitSpec(path, { base: { useCcAdvance: 1 } }))).toThrow('useCcAdvance');
    expect(() => resolveVariant(imitSpec(path, { base: 'x' }))).toThrow(/"base"/);
  });

  it('[IMP-004] malformed payloads fail with an error and never play another bot', () => {
    for (const bad of ['imit+', 'imit+!!!', `imit+${b64('not json')}`, `imit+${b64('[1]')}`]) {
      expect(() => resolveVariant(bad), bad).toThrow(/malformed variant spec/);
      expect(() => matchup(bad), bad).toThrow();
    }
  });

  it('[IMP-004] the resolver, the fingerprint, the task expansion and the pool all refuse it, and no worker is started', async () => {
    const bad = imitSpec(join(dir, 'nope.json'));
    await expect(resolveSpec(bad)).rejects.toThrow('nope.json');
    expect(() => fingerprintOf(bad, undefined)).toThrow('nope.json');
    expect(() => matchup(bad)).toThrow('nope.json');
    expect(() => matchup(imitSpec(modelFile()))).not.toThrow();
    const counts = { started: 0, exited: 0 };
    const task = { scenarioId: 'sk-s7', balance: [], los: 'grid' as const, bots: { am: bad, ge: 'pass' }, seed: 'x', mirror: false };
    await expect(runTasks([task], { workers: 1, outDir: '/nonexistent/never-created', run: {} as never, record: 'actions', workerCounts: counts })).rejects.toThrow('nope.json');
    expect(counts).toEqual({ started: 0, exited: 0 });
  });
});

const RUN: RunRef = {
  id: 'run-imit',
  command: 'test',
  startedAt: '2026-01-01T00:00:00.000Z',
  git: { commit: null, branch: null, dirty: false, diffHash: null },
  engineCommit: null,
};

function task(am: string, ge: string, seed: string): GameTask {
  return { scenarioId: 'sk-s7', balance: [], los: 'grid', bots: { am, ge }, seed, mirror: false };
}

describe('imit spec: playing in the arena', () => {
  it('[IMP-004] a game with an imit seat fills the search-statistics columns for that seat only (searches 0, no rollouts, no presets)', async () => {
    const spec = encodeVariant('imit', { model: modelFile() });
    const record = await playGame(task(spec, 'heuristic2', 'iv-1'), { run: RUN, record: 'actions', maxSteps: 60 });
    expect(Object.keys(record.searchStats ?? {})).toEqual(['am']);
    const s = record.searchStats!.am!;
    expect(s.decisions).toBeGreaterThan(0);
    expect(s).toMatchObject({ searches: 0, rollouts: 0, truncatedRollouts: 0, presetCounts: {}, fallbacks: 0, swallowedErrors: 0, lastError: null });
    expect(s.wallMs).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(JSON.stringify(record)).searchStats).toEqual(record.searchStats);
  }, 120_000);

  it('[IMP-004] the model file is read by each worker thread: a real worker resolves the spec for itself and plays', async () => {
    // The task carries the spec text (the path) only; the worker reads and loads the model file on its own.
    const spec = encodeVariant('imit', { model: modelFile(), temperature: 0.7 });
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const worker = new Worker(new URL('../src/worker.ts', import.meta.url), { execArgv: ['--import', loader] });
    try {
      const reply = await new Promise<WorkerReply>((resolve, reject) => {
        worker.on('message', (m: WorkerReply) => 'started' in m || resolve(m));
        worker.on('error', reject);
        worker.postMessage({ task: task('heuristic2', spec, 'iv-2'), opts: { run: RUN, record: 'actions', maxSteps: 60 } } satisfies WorkerJob);
      });
      expect('record' in reply).toBe(true);
      const record = (reply as { record: GameRecord }).record;
      expect(Object.keys(record.searchStats ?? {})).toEqual(['ge']);
      expect(record.searchStats!.ge!.decisions).toBeGreaterThan(0);
      expect(record.searchStats!.ge!.swallowedErrors).toBe(0);
    } finally {
      await worker.terminate();
    }
  }, 120_000);

  it('[IMP-004] a gauntlet candidate that is an imit spec tallies the statistics like a search candidate', () => {
    const spec = encodeVariant('imit', { model: modelFile() });
    const t: GauntletTask = { ...task(spec, 'heuristic2', 'iv-3'), candidate: spec, candidateSide: 'am' };
    const stats = { decisions: 10, searches: 0, rollouts: 0, truncatedRollouts: 0, wallMs: 4, presetCounts: {}, fallbacks: 2, swallowedErrors: 1, unequalDecisions: 0, lastError: 'x' };
    const tallies = tallyGauntlet([t], new Map([[taskKey(t, undefined), { winner: 'am', searchStats: { am: stats } }]]));
    const tally = tallies.get(spec)!;
    expect(tally.searchStats).not.toBeNull();
    expect(tally.searchStats!.available).toBe(1);
    expect(tally.searchStats!.total).toMatchObject({ decisions: 10, fallbacks: 2, swallowedErrors: 1 });
  });
});
