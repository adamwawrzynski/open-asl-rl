import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { datasetChecksums, readDataset } from '../src/imitation/dataset';
import { FIXTURE_DIR, fixtureSamples, writeFixture } from './imitationData';

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'imd-fix-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('[IMD-004] the committed fixture dataset for the Python reader', () => {
  it('is reproducible: regenerating it from the same synthetic input gives byte-identical files', async () => {
    await writeFixture(tmp);
    const names = readdirSync(FIXTURE_DIR).sort();
    expect(readdirSync(tmp).sort()).toEqual(names);
    expect(names).toEqual(['expected.json', 'manifest.json', 'shard-0000.bin', 'shard-0001.bin', 'shard-0002.bin']);
    for (const n of names) expect(readFileSync(join(tmp, n)).equals(readFileSync(join(FIXTURE_DIR, n))), n).toBe(true);
  });

  it('is read by the TypeScript reader to the committed expected.json', () => {
    const expected = JSON.parse(readFileSync(join(FIXTURE_DIR, 'expected.json'), 'utf8'));
    expect(Object.keys(expected).sort()).toEqual(['candidates', 'chosenChecksum', 'perSplit', 'samples', 'valueChecksum']);
    expect(datasetChecksums(readDataset(FIXTURE_DIR))).toEqual(expected);
    expect(typeof expected.valueChecksum).toBe('string');
    expect(expected.samples).toBe(60);
  });

  it('has 60 samples in 3 shards over 3 scenarios, every split, and candidate counts of 2 and 40', () => {
    const reader = readDataset(FIXTURE_DIR);
    expect(reader.manifest.shards.map((s) => s.samples)).toEqual([25, 25, 10]);
    const samples = [...reader.samples()];
    expect(new Set(samples.map((s) => s.meta.scenario)).size).toBe(3);
    expect(new Set(samples.map((s) => s.split))).toEqual(new Set(['train', 'validation', 'test']));
    const n = samples.map((s) => s.candidates.length);
    expect(Math.min(...n)).toBe(2);
    expect(Math.max(...n)).toBe(40);
    // the synthetic input has values that are not exactly float32, so the committed shards carry rounded ones
    const source = fixtureSamples();
    expect(source.some((s) => s.context.some((v) => v !== Math.fround(v)))).toBe(true);
    expect(samples[0]!.context).toEqual(source[0]!.context.map(Math.fround));
  });
});
