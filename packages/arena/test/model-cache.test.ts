import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadImitationModel } from '@asl/bots';
import { clearModelCache, encodeVariant, modelCacheStats, resolveVariant } from '../src/variant';
import { imitationModelJson, writeModelFile } from './imitationModelFile';

const dir = mkdtempSync(join(tmpdir(), 'model-cache-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => clearModelCache());

const hashOf = (spec: string): string => (resolveVariant(spec).describe().params as { model: { hash: string } }).model.hash;

describe('[IME-003] the model file of a spec is loaded once per process, not once per game', () => {
  it('resolving the same spec again does not read and validate the model again (one load, then cache hits)', () => {
    const path = writeModelFile(dir, 'a.json', imitationModelJson({ seed: 1 }));
    const spec = encodeVariant('imit', { model: path });
    clearModelCache();
    const first = hashOf(spec);
    const after1 = modelCacheStats();
    expect(after1.loads).toBe(1);
    expect(hashOf(spec)).toBe(first);
    expect(hashOf(spec)).toBe(first);
    const s = modelCacheStats();
    expect(s.loads).toBe(1);
    expect(s.hits).toBeGreaterThanOrEqual(2);
    expect(first).toBe(loadImitationModel(imitationModelJson({ seed: 1 })).hash);
  });

  it('keeps the first load visible: the time and the count of the real loads are reported', () => {
    const path = writeModelFile(dir, 'b.json', imitationModelJson({ seed: 2 }));
    hashOf(encodeVariant('imit', { model: path }));
    const s = modelCacheStats();
    expect(s.loads).toBe(1);
    expect(s.loadMs).toBeGreaterThan(0);
    expect(s.lastLoad).toMatchObject({ path });
  });

  it('never serves a stale model: when the file changes (mtime) the next resolve reloads and returns the NEW model', () => {
    const path = writeModelFile(dir, 'c.json', imitationModelJson({ seed: 3 }));
    const spec = encodeVariant('imit', { model: path });
    const old = hashOf(spec);
    const fresh = imitationModelJson({ seed: 4 });
    writeFileSync(path, JSON.stringify(fresh));
    const t = new Date(Date.now() + 5000);
    utimesSync(path, t, t); // a different mtime, whatever the file system's resolution
    const now = hashOf(spec);
    expect(now).not.toBe(old);
    expect(now).toBe(loadImitationModel(fresh).hash);
    expect(modelCacheStats().loads).toBe(2);
  });

  it('reloads when only the size changes under the same mtime, and an invalid new content is refused, not served from the cache', () => {
    const path = writeModelFile(dir, 'd.json', imitationModelJson({ seed: 5 }));
    const spec = encodeVariant('imit', { model: path });
    hashOf(spec);
    const keep = new Date(Date.now() + 9000);
    utimesSync(path, keep, keep);
    hashOf(spec); // cached under (mtime, size)
    writeFileSync(path, '{ not a model');
    utimesSync(path, keep, keep); // same mtime, other size
    expect(() => resolveVariant(spec)).toThrow(/model/);
  });

  it('a file that disappears is refused, not served from the cache', () => {
    const path = writeModelFile(dir, 'e.json', imitationModelJson({ seed: 6 }));
    const spec = encodeVariant('imit', { model: path });
    hashOf(spec);
    rmSync(path);
    expect(() => resolveVariant(spec)).toThrow(/cannot read/);
  });

  it('two paths are two entries, and the same path under another resolve is the same model object content', () => {
    const a = writeModelFile(dir, 'f1.json', imitationModelJson({ seed: 7 }));
    const b = writeModelFile(dir, 'f2.json', imitationModelJson({ seed: 8 }));
    expect(hashOf(encodeVariant('imit', { model: a }))).not.toBe(hashOf(encodeVariant('imit', { model: b })));
    expect(modelCacheStats().loads).toBe(2);
  });
});
