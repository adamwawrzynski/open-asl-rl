import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { VALUE_FEATURE_NAMES } from '@asl/bots';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTrainingRows, TRAIN_SEED_PREFIX } from '../src/value/rows';
import { fnv1a32, splitRows } from '../src/value/split';
import { rowsFile, syntheticRows } from './valueFixtures';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'value-split-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, content: unknown): string => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};

describe('[VAL-004] fnv1a32', () => {
  it('matches the published FNV-1a 32-bit test vectors', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('a')).toBe(0xe40c292c);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);
  });
});

describe('[VAL-004] splitRows', () => {
  const rows = syntheticRows({ clusters: 500, scenarios: ['sk-s7', 'lma-6', 'demo-armor', 'sk-s31'] });

  it('keeps both mirrors of one seed and all turns of a game in the same split', () => {
    const s = splitRows(rows);
    const splitOf = new Map<string, 'train' | 'validation'>();
    for (const r of s.train) splitOf.set(`${r.scenario}|${r.baseSeed}|${r.game}|${r.turn}`, 'train');
    for (const r of s.validation) splitOf.set(`${r.scenario}|${r.baseSeed}|${r.game}|${r.turn}`, 'validation');
    const byCluster = new Map<string, Set<string>>();
    for (const r of rows) {
      const k = `${r.scenario}|${r.baseSeed}`;
      const sp = splitOf.get(`${k}|${r.game}|${r.turn}`)!;
      byCluster.set(k, (byCluster.get(k) ?? new Set()).add(sp));
    }
    expect(byCluster.size).toBe(500);
    for (const sp of byCluster.values()) expect(sp.size).toBe(1);
    // both mirrors really are in the data
    expect(new Set(rows.filter((r) => r.baseSeed === 'r4trn-0').map((r) => r.mirror))).toEqual(new Set([true, false]));
  });

  it('assigns a cluster to validation exactly when fnv1a32(scenario|baseSeed) % 5 === 0', () => {
    const s = splitRows(rows);
    for (const r of s.validation) expect(fnv1a32(`${r.scenario}|${r.baseSeed}`) % 5).toBe(0);
    for (const r of s.train) expect(fnv1a32(`${r.scenario}|${r.baseSeed}`) % 5).not.toBe(0);
  });

  it('is deterministic and independent of the row order', () => {
    const a = splitRows(rows);
    const b = splitRows([...rows].reverse());
    expect(splitRows(rows)).toEqual(a);
    expect(new Set(b.validation.map((r) => `${r.game}|${r.turn}`))).toEqual(new Set(a.validation.map((r) => `${r.game}|${r.turn}`)));
  });

  it('puts about 20% of 500 clusters into validation', () => {
    const s = splitRows(rows);
    expect(s.clusters.train + s.clusters.validation).toBe(500);
    expect(s.clusters.validation).toBeGreaterThan(70);
    expect(s.clusters.validation).toBeLessThan(130);
  });

  it('puts every row in exactly one split', () => {
    const s = splitRows(rows);
    expect(s.train.length + s.validation.length).toBe(rows.length);
    const seen = new Set([...s.train, ...s.validation]);
    expect(seen.size).toBe(rows.length);
  });

  it('reports games, rows and clusters per split and per scenario that add up', () => {
    const s = splitRows(rows);
    expect(Object.keys(s.perScenario).sort()).toEqual(['demo-armor', 'lma-6', 'sk-s31', 'sk-s7']);
    let games = 0;
    let n = 0;
    let clusters = 0;
    for (const sc of Object.values(s.perScenario)) {
      for (const part of [sc.train, sc.validation]) {
        games += part.games;
        n += part.rows;
        clusters += part.clusters;
      }
    }
    expect(n).toBe(rows.length);
    expect(games).toBe(new Set(rows.map((r) => r.game)).size);
    expect(clusters).toBe(500);
    const sk7 = s.perScenario['sk-s7']!;
    const mine = s.train.filter((r) => r.scenario === 'sk-s7');
    expect(sk7.train.rows).toBe(mine.length);
    expect(sk7.train.games).toBe(new Set(mine.map((r) => r.game)).size);
    expect(sk7.train.clusters).toBe(new Set(mine.map((r) => r.baseSeed)).size);
    expect(s.clusters.train).toBe(Object.values(s.perScenario).reduce((a, x) => a + x.train.clusters, 0));
  });

  it('honours another modulo', () => {
    const s = splitRows(rows, 2);
    for (const r of s.validation) expect(fnv1a32(`${r.scenario}|${r.baseSeed}`) % 2).toBe(0);
    expect(s.clusters.validation).toBeGreaterThan(200);
  });
});

describe('[VAL-004] readTrainingRows', () => {
  it('reads rows files in the order given and hashes the concatenation of their bytes', () => {
    const a = write('a.json', rowsFile(syntheticRows({ clusters: 4, rngSeed: 1 })));
    const rowsB = syntheticRows({ clusters: 4, rngSeed: 2 }).map((r) => ({ ...r, game: `b-${r.game}`, seed: `b${r.seed}`.replace('br4trn', 'r4trn'), baseSeed: `x${r.baseSeed}`.replace('xr4trn', 'r4trn-b') }));
    const b = write('b.json', rowsFile(rowsB));
    const read = readTrainingRows([a, b]);
    expect(read.rows.length).toBe(4 * 2 * 3 * 2);
    expect(read.games).toBe(4 * 2 * 2);
    expect(read.files.map((f) => f.path)).toEqual([a, b]);
    const h = createHash('sha256');
    h.update(Buffer.from(JSON.stringify(rowsFile(syntheticRows({ clusters: 4, rngSeed: 1 })))));
    h.update(Buffer.from(JSON.stringify(rowsFile(rowsB))));
    expect(read.dataHash).toBe(h.digest('hex'));
    expect(readTrainingRows([b, a]).dataHash).not.toBe(read.dataHash);
  });

  it('refuses a row whose seed does not start with r4trn, naming the seed', () => {
    const rows = syntheticRows({ clusters: 3 });
    rows[4] = { ...rows[4]!, seed: 'gate-17', baseSeed: 'gate-17' };
    const p = write('bad.json', rowsFile(rows));
    expect(() => readTrainingRows([p])).toThrow(/gate-17/);
    expect(() => readTrainingRows([p])).toThrow(new RegExp(TRAIN_SEED_PREFIX));
  });

  it('refuses a file of the test split (seed prefix gate) as a whole', () => {
    const p = write('gate.json', rowsFile(syntheticRows({ clusters: 3, prefix: 'gate' })));
    expect(() => readTrainingRows([p])).toThrow(/gate-0/);
  });

  it('refuses a rows file whose featureNames differ from VALUE_FEATURE_NAMES, naming the first differing feature', () => {
    const names = [...VALUE_FEATURE_NAMES];
    [names[0], names[1]] = [names[1]!, names[0]!];
    const p = write('perm.json', rowsFile(syntheticRows({ clusters: 2 }), names));
    expect(() => readTrainingRows([p])).toThrow(/featureNames.*'M'|featureNames.*"M"/);
    const short = write('short.json', rowsFile(syntheticRows({ clusters: 2 }), names.slice(0, 5)));
    expect(() => readTrainingRows([short])).toThrow(/featureNames/);
  });

  it('refuses a missing file, invalid JSON and an empty rows array', () => {
    expect(() => readTrainingRows([join(dir, 'nope.json')])).toThrow(/nope\.json/);
    expect(() => readTrainingRows([write('x.json', '{oops')])).toThrow(/x\.json/);
    expect(() => readTrainingRows([write('e.json', rowsFile([]))])).toThrow(/no rows/);
    expect(() => readTrainingRows([])).toThrow(/at least one/);
  });

  it('refuses a row with a non-finite feature, a wrong feature count or a non-boolean label, naming game and turn', () => {
    const base = syntheticRows({ clusters: 2 });
    const nan = structuredClone(base);
    nan[2]!.features[3] = Number.NaN; // JSON turns NaN into null
    expect(() => readTrainingRows([write('nan.json', rowsFile(nan))])).toThrow(new RegExp(`${nan[2]!.game.replace(/[|]/g, '\\|')}.*turn ${nan[2]!.turn}|turn ${nan[2]!.turn}.*${nan[2]!.game.replace(/[|]/g, '\\|')}`));
    const len = structuredClone(base);
    len[1]!.features.pop();
    expect(() => readTrainingRows([write('len.json', rowsFile(len))])).toThrow(/features/);
    const lab = structuredClone(base) as unknown as Array<Record<string, unknown>>;
    lab[0]!['attackerWon'] = 1;
    expect(() => readTrainingRows([write('lab.json', rowsFile(lab as never))])).toThrow(/attackerWon/);
  });

  it('refuses a game that appears in two files and a repeated (game, turn)', () => {
    const rows = syntheticRows({ clusters: 2 });
    const a = write('a.json', rowsFile(rows));
    const b = write('b.json', rowsFile(rows));
    expect(() => readTrainingRows([a, b])).toThrow(/more than one|twice|duplicate/i);
    const dup = write('d.json', rowsFile([...rows, rows[0]!]));
    expect(() => readTrainingRows([dup])).toThrow(/duplicate/i);
  });
});
