import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VALUE_FEATURE_NAMES } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEST_SEED_PREFIX, ValueTrainInputError, readTestRows, readTrainingRows } from '../src/value/rows';
import { rowsFile, syntheticRows } from './valueFixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'value-gate-rows-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, content: unknown): string => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};

describe('[VEX-002] readTestRows: the test split is the gate seeds', () => {
  it('[VEX-002] the test seed prefix is gate', () => {
    expect(TEST_SEED_PREFIX).toBe('gate');
  });

  it('[VEX-002] reads gate rows, with the file hash and the counts of games and clusters', () => {
    const rows = syntheticRows({ clusters: 6, prefix: 'gate' });
    const p = write('rows.json', rowsFile(rows));
    const data = readTestRows(p);
    expect(data.rows).toEqual(rows);
    expect(data.file).toEqual({ path: p, sha256: createHash('sha256').update(readFileSync(p)).digest('hex'), rows: rows.length, games: 12 });
    expect(data.games).toBe(12);
    expect(data.clusters).toBe(6);
  });

  it('[VEX-002] refuses rows whose seed does not start with gate, naming the seed (training rows are not test rows)', () => {
    const p = write('train.json', rowsFile(syntheticRows({ clusters: 4, prefix: 'r4trn' })));
    expect(() => readTestRows(p)).toThrow(ValueTrainInputError);
    expect(() => readTestRows(p)).toThrow(/r4trn-0/);
    expect(() => readTestRows(p)).toThrow(/gate/);
  });

  it('[VEX-002] refuses a baseSeed that does not start with gate even when the seed does', () => {
    const rows = syntheticRows({ clusters: 2, prefix: 'gate' }).map((r, i) => (i === 3 ? { ...r, baseSeed: 'val-9' } : r));
    expect(() => readTestRows(write('mixed.json', rowsFile(rows)))).toThrow(/val-9/);
  });

  it('[VEX-002] refuses featureNames that differ from VALUE_FEATURE_NAMES, naming the feature', () => {
    const names = [...VALUE_FEATURE_NAMES];
    names[2] = 'X';
    const p = write('names.json', rowsFile(syntheticRows({ clusters: 2, prefix: 'gate' }), names));
    expect(() => readTestRows(p)).toThrow(/featureNames differ.*feature 2 is 'X', expected 'A'/);
  });

  it('[VEX-002] refuses a missing, unparsable or empty file, a bad row, and a repeated (game, turn)', () => {
    expect(() => readTestRows(join(dir, 'nope.json'))).toThrow(/nope\.json.*cannot be read/);
    expect(() => readTestRows(write('broken.json', '{nope'))).toThrow(/not valid JSON/);
    expect(() => readTestRows(write('empty.json', rowsFile([])))).toThrow(/no rows/);
    const rows = syntheticRows({ clusters: 2, prefix: 'gate' });
    const bad = rows.map((r, i) => (i === 0 ? { ...r, attackerWon: 'yes' } : r));
    expect(() => readTestRows(write('bad.json', rowsFile(bad as never)))).toThrow(/attackerWon must be a boolean/);
    const short = rows.map((r, i) => (i === 0 ? { ...r, features: r.features.slice(1) } : r));
    expect(() => readTestRows(write('short.json', rowsFile(short)))).toThrow(/features must be an array of 25 numbers/);
    expect(() => readTestRows(write('dup.json', rowsFile([...rows, rows[0]!])))).toThrow(/duplicate row/);
  });

  it('[VEX-002] the training reader still refuses gate seeds (not weakened)', () => {
    const p = write('gate.json', rowsFile(syntheticRows({ clusters: 4, prefix: 'gate' })));
    expect(() => readTrainingRows([p])).toThrow(/gate-0.*does not start with r4trn/);
  });
});
