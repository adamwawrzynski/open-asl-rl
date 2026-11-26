import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION_TYPES, CANDIDATE_FEATURE_NAMES, CONTEXT_FEATURE_NAMES, FEATURE_SCHEMA } from '@asl/bots';
import { GATE_SCENARIOS as SEARCH_SCENARIOS } from '../src/search/gate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clusterSplit, DatasetError, readDataset, writeDataset } from '../src/imitation/dataset';
import type { DecodedSample, SplitName, WriteOptions } from '../src/imitation/dataset';
import { readExtractSummary, readSampleJsonl } from '../src/imitation/sample';
import type { ImitationSample } from '../src/imitation/sample';
import { fnv1a32 } from '../src/value/split';
import { FIXTURE_ENGINE_COMMIT, makeSample, mulberry32 } from './imitationData';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imd-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OPTS: WriteOptions = { teacher: { id: 'mcts2', paramsHash: 'h1' }, seedPrefixes: ['r5trn'], engineCommit: FIXTURE_ENGINE_COMMIT };
const out = (name: string): string => join(dir, name);
const all = (d: string, splits?: SplitName[]): DecodedSample[] => [...readDataset(d, splits ? { splits } : {}).samples()];

/** Samples of a mixed set: several scenarios, seeds, mirrors, turns, both seats. */
function mixed(count = 40): ImitationSample[] {
  const rnd = mulberry32(7);
  const res: ImitationSample[] = [];
  for (let i = 0; i < count; i++) {
    res.push(makeSample({ scenario: SEARCH_SCENARIOS[i % 5]!, baseSeed: `r5trn-${i % 9}`, mirror: i % 2 === 0, turn: 1 + (i % 12), decisionIndex: i, attacker: i % 3 !== 0, n: 2 + (i % 7), rnd }));
  }
  return res;
}

import { SEARCH_SCENARIOS as FORK_SCENARIOS } from '../../../vendor/open-asl/packages/bots/src/search/scenarios';

describe('[IMD-004] scenario index', () => {
  it('the scenario order of the metadata word is the fork\'s SEARCH_SCENARIOS order', () => {
    expect([...SEARCH_SCENARIOS]).toEqual([...FORK_SCENARIOS]);
    expect(SEARCH_SCENARIOS).toHaveLength(14);
  });
});

describe('[IMD-004] round trip', () => {
  it('recovers every sample exactly: float32 values, type index, chosen, scenario, seat, mirror, turn and split', async () => {
    const samples = mixed();
    const m = await writeDataset(samples, out('d'), OPTS);
    expect(m.counts.samples).toBe(samples.length);
    const back = all(out('d'));
    expect(back).toHaveLength(samples.length);
    samples.forEach((s, i) => {
      const b = back[i]!;
      expect(b.context).toEqual(s.context.map(Math.fround));
      expect(b.candidates.map((c) => c.typeIndex)).toEqual(s.candidates.map((c) => c.typeIndex));
      expect(b.candidates.map((c) => c.numeric)).toEqual(s.candidates.map((c) => c.numeric.map(Math.fround)));
      expect(b.chosen).toBe(s.chosen);
      expect(b.meta.scenario).toBe(s.meta.scenario);
      expect(b.meta.scenarioIndex).toBe(SEARCH_SCENARIOS.indexOf(s.meta.scenario));
      expect(b.meta.seat).toBe(s.context[CONTEXT_FEATURE_NAMES.indexOf('sideIsScenarioAttacker')] === 1);
      expect(b.meta.mirror).toBe(s.meta.mirror);
      expect(b.meta.turn).toBe(s.meta.turn);
      expect(b.split).toBe(clusterSplit(s.meta.scenario, s.meta.baseSeed));
    });
  });

  it('values that are not exactly float32 come back as their float32 value, not the original double', async () => {
    const s = makeSample({ scenario: 'sk-s7', baseSeed: 'r5trn-0' });
    s.context[0] = 0.1;
    s.candidates[0]!.numeric[0] = 1 / 3;
    expect(Math.fround(0.1)).not.toBe(0.1);
    await writeDataset([s], out('d'), OPTS);
    const [b] = all(out('d'));
    expect(b!.context[0]).toBe(Math.fround(0.1));
    expect(b!.context[0]).not.toBe(0.1);
    expect(b!.candidates[0]!.numeric[0]).toBe(Math.fround(1 / 3));
  });

  it('packs the metadata word and the split byte as documented in the manifest (scenario 0..7, seat 8, mirror 9, turn 16..23, then the split byte)', async () => {
    const s = makeSample({ scenario: 'demo-armor', baseSeed: 'r5trn-1', mirror: true, turn: 255, attacker: true, n: 2 });
    const m = await writeDataset([s], out('d'), OPTS);
    const buf = readFileSync(out('d/' + m.shards[0]!.file));
    const C = CONTEXT_FEATURE_NAMES.length;
    const K = CANDIDATE_FEATURE_NAMES.length;
    const metaAt = 4 + 4 * C + 2 * (2 + 4 * K) + 4;
    expect(buf.readUInt32LE(0)).toBe(2);
    expect(buf.readUInt32LE(metaAt)).toBe(13 | (1 << 8) | (1 << 9) | (255 << 16));
    expect(buf.readUInt8(metaAt + 4)).toBe(clusterSplit('demo-armor', 'r5trn-1') === 'train' ? 0 : clusterSplit('demo-armor', 'r5trn-1') === 'validation' ? 1 : 2);
    expect(buf.length).toBe(metaAt + 5);
    expect(m.metaLayout.fields.turn).toEqual({ shift: 16, bits: 8 });
    expect(m.metaLayout.fields.scenario).toEqual({ shift: 0, bits: 8 });
  });

  it('writes the manifest fields the trainer needs, with no timestamp or machine path', async () => {
    const m = await writeDataset(mixed(), out('d'), { ...OPTS, summaries: [{ counts: { total: { games: 5, used: 4, samples: 40, forced: 9, excluded: { 'no winner': 1 } }, perScenario: {} }, teacherSeen: [{ id: 'mcts2', paramsHash: 'h1', games: 4 }], source: 'x' }] });
    const onDisk = JSON.parse(readFileSync(out('d/manifest.json'), 'utf8'));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(m)));
    expect(m.schema).toBe(1);
    expect(m.featureSchema).toBe(FEATURE_SCHEMA);
    expect(m.actionTypes).toEqual([...ACTION_TYPES]);
    expect(m.contextFeatureNames).toEqual([...CONTEXT_FEATURE_NAMES]);
    expect(m.candidateFeatureNames).toEqual([...CANDIDATE_FEATURE_NAMES]);
    expect(m.scenarios).toEqual([...SEARCH_SCENARIOS]);
    expect(m.teacher).toEqual({ id: 'mcts2', paramsHash: 'h1' });
    expect(m.teacherSeen).toEqual([{ id: 'mcts2', paramsHash: 'h1', games: 4 }]);
    expect(m.seedPrefixes).toEqual(['r5trn']);
    expect(m.engineCommit).toBe(FIXTURE_ENGINE_COMMIT);
    expect(m.source).toMatchObject({ games: 5, used: 4, forced: 9, excluded: { 'no winner': 1 } });
    expect(m.splitRule.text).toContain('fnv1a32');
    expect(m.shards[0]).toMatchObject({ file: 'shard-0000.bin' });
    expect(m.shards[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(out('d/manifest.json'), 'utf8')).not.toMatch(/\/Users|\/tmp|T\d\d:\d\d/);
  });
});

describe('[IMD-004] cluster split', () => {
  // FNV-1a 32 of `scenario|baseSeed` for one string per residue 0..9 of the modulus, computed OUTSIDE this code base (Python: offset basis
  // 0x811c9dc5, prime 0x01000193, over the UTF-8 bytes). The expected split byte is the rule of IMD-004 written out: residue 0 is test (2), 1 is
  // validation (1), every other residue is train (0). This table is the oracle; no arena helper is used to derive an expectation from.
  const RESIDUES: { text: string; hash: number; residue: number; split: SplitName; byte: number }[] = [
    { text: 'sk-s7|r5trn-0', hash: 4216641950, residue: 0, split: 'test', byte: 2 },
    { text: 'sk-s7|r5trn-3', hash: 4199864331, residue: 1, split: 'validation', byte: 1 },
    { text: 'sk-s7|r5trn-2', hash: 4183086712, residue: 2, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-14', hash: 1049938143, residue: 3, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-15', hash: 1033160524, residue: 4, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-12', hash: 1016382905, residue: 5, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-4', hash: 4283752426, residue: 6, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-7', hash: 4266974807, residue: 7, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-6', hash: 4250197188, residue: 8, split: 'train', byte: 0 },
    { text: 'sk-s7|r5trn-1', hash: 4233419569, residue: 9, split: 'train', byte: 0 },
  ];

  it('the oracle table covers all ten residues and its hashes are consistent with the arena fnv1a32', () => {
    expect(RESIDUES.map((r) => r.residue)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const r of RESIDUES) {
      expect(r.hash % 10, r.text).toBe(r.residue);
      expect(fnv1a32(r.text), r.text).toBe(r.hash);
    }
  });

  it('maps residue 0 to test, 1 to validation and every other residue (2..9) to train, through clusterSplit', () => {
    for (const r of RESIDUES) {
      const [scenario, seed] = r.text.split('|') as [string, string];
      expect(clusterSplit(scenario, seed), r.text).toBe(r.split);
    }
  });

  it('writes the split byte of the independent oracle (0 train, 1 validation, 2 test) for one sample of each residue', async () => {
    const samples = RESIDUES.map((r, i) => {
      const [scenario, baseSeed] = r.text.split('|') as [string, string];
      return makeSample({ scenario, baseSeed, n: 2, decisionIndex: i });
    });
    const m = await writeDataset(samples, out('d'), { ...OPTS, shardSamples: 100 });
    const size = 13 + 4 * CONTEXT_FEATURE_NAMES.length + 2 * (2 + 4 * CANDIDATE_FEATURE_NAMES.length);
    const buf = readFileSync(out('d/' + m.shards[0]!.file));
    expect(buf.length).toBe(size * RESIDUES.length);
    RESIDUES.forEach((r, i) => expect(buf.readUInt8((i + 1) * size - 1), r.text).toBe(r.byte));
    expect(m.counts.perSplit.test.samples).toBe(1);
    expect(m.counts.perSplit.validation.samples).toBe(1);
    expect(m.counts.perSplit.train.samples).toBe(8);
    expect(all(out('d')).map((s) => s.split)).toEqual(RESIDUES.map((r) => r.split));
  });

  it('puts both mirrors of a seed and all turns of a game in the same split, and the manifest counts equal the counts found by reading the shards', async () => {
    const rnd = mulberry32(3);
    const samples: ImitationSample[] = [];
    for (const scenario of SEARCH_SCENARIOS.slice(0, 6)) {
      for (let k = 0; k < 14; k++) {
        for (const mirror of [false, true]) for (let t = 1; t <= 4; t++) samples.push(makeSample({ scenario, baseSeed: `r5trn-${k}`, mirror, turn: t, decisionIndex: t, attacker: mirror, n: 2 + (t % 3), rnd }));
      }
    }
    const m = await writeDataset(samples, out('d'), { ...OPTS, shardSamples: 100 });
    const back = all(out('d'));
    const byCluster = new Map<string, Set<SplitName>>();
    samples.forEach((s, i) => {
      const k = `${s.meta.scenario}|${s.meta.baseSeed}`;
      (byCluster.get(k) ?? byCluster.set(k, new Set()).get(k)!).add(back[i]!.split);
    });
    for (const [, splits] of byCluster) expect(splits.size).toBe(1);
    const seen = new Set(back.map((b) => b.split));
    expect(seen).toEqual(new Set(['train', 'validation', 'test']));

    const perSplit = { train: 0, validation: 0, test: 0 };
    const candSplit = { train: 0, validation: 0, test: 0 };
    const perScenario: Record<string, number> = {};
    const perSplitScenario: Record<string, Record<string, number>> = { train: {}, validation: {}, test: {} };
    for (const b of back) {
      perSplit[b.split]++;
      candSplit[b.split] += b.candidates.length;
      perScenario[b.meta.scenario] = (perScenario[b.meta.scenario] ?? 0) + 1;
      perSplitScenario[b.split]![b.meta.scenario] = (perSplitScenario[b.split]![b.meta.scenario] ?? 0) + 1;
    }
    expect(m.counts.samples).toBe(back.length);
    expect(m.counts.candidates).toBe(back.reduce((a, b) => a + b.candidates.length, 0));
    for (const s of ['train', 'validation', 'test'] as const) {
      expect(m.counts.perSplit[s]).toEqual({ samples: perSplit[s], candidates: candSplit[s] });
      for (const sc of SEARCH_SCENARIOS) expect(m.counts.perSplitScenario[s]![sc]).toEqual({ samples: perSplitScenario[s]![sc] ?? 0, candidates: back.filter((b) => b.split === s && b.meta.scenario === sc).reduce((a, b) => a + b.candidates.length, 0) });
    }
    for (const sc of SEARCH_SCENARIOS) expect(m.counts.perScenario[sc]!.samples).toBe(perScenario[sc] ?? 0);
    expect(Object.keys(m.counts.perScenario)).toEqual([...SEARCH_SCENARIOS]);
  });
});

describe('[IMD-004] verified reading', () => {
  it('reads only the requested splits and never decodes the others', async () => {
    await writeDataset(mixed(120), out('d'), OPTS);
    const decoded: Record<string, number> = { train: 0, validation: 0, test: 0 };
    const reader = readDataset(out('d'), { splits: ['train'], onDecode: (split) => void decoded[split]!++ });
    const got = [...reader.samples()];
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((s) => s.split === 'train')).toBe(true);
    expect(decoded['validation']).toBe(0);
    expect(decoded['test']).toBe(0);
    expect(decoded['train']).toBe(got.length);
    const full = all(out('d'));
    expect(full.some((s) => s.split === 'test')).toBe(true);
    expect(got).toEqual(full.filter((s) => s.split === 'train'));
  });

  it('refuses a flipped byte naming the shard and the sha256 mismatch', async () => {
    await writeDataset(mixed(), out('d'), { ...OPTS, shardSamples: 15 });
    const p = out('d/shard-0001.bin');
    const b = readFileSync(p);
    b[b.length >> 1] = b[b.length >> 1]! ^ 0x01;
    writeFileSync(p, b);
    expect(() => readDataset(out('d'))).toThrow(DatasetError);
    expect(() => readDataset(out('d'))).toThrow(/shard-0001\.bin.*sha256/);
  });

  it('refuses a truncated shard naming it', async () => {
    await writeDataset(mixed(), out('d'), { ...OPTS, shardSamples: 15 });
    const p = out('d/shard-0002.bin');
    truncateSync(p, statSync(p).size - 5);
    expect(() => readDataset(out('d'))).toThrow(/shard-0002\.bin.*(bytes|length)/);
  });

  it('refuses a missing shard naming it', async () => {
    await writeDataset(mixed(), out('d'), { ...OPTS, shardSamples: 15 });
    rmSync(out('d/shard-0000.bin'));
    expect(() => readDataset(out('d'))).toThrow(/shard-0000\.bin.*(missing|not found)/);
  });

  it('refuses a manifest of another schema, another feature schema or other feature names', async () => {
    await writeDataset(mixed(4), out('d'), OPTS);
    const manifest = JSON.parse(readFileSync(out('d/manifest.json'), 'utf8'));
    const tweak = (edit: (m: Record<string, unknown>) => void): void => {
      const m = structuredClone(manifest);
      edit(m);
      writeFileSync(out('d/manifest.json'), JSON.stringify(m));
    };
    tweak((m) => (m['schema'] = 2));
    expect(() => readDataset(out('d'))).toThrow(/schema/);
    // the reader reads feature schemas 1 and 2 since IMF-003 (the schema 2 cases are in imitation-extract-v2.test.ts): the next one is refused
    tweak((m) => (m['featureSchema'] = FEATURE_SCHEMA + 2));
    expect(() => readDataset(out('d'))).toThrow(/featureSchema/);
    tweak((m) => (m['contextFeatureNames'] = [...(m['contextFeatureNames'] as string[])].reverse()));
    expect(() => readDataset(out('d'))).toThrow(/contextFeatureNames/);
    tweak((m) => (m['candidateFeatureNames'] = ['x']));
    expect(() => readDataset(out('d'))).toThrow(/candidateFeatureNames/);
    tweak((m) => (m['actionTypes'] = ['other']));
    expect(() => readDataset(out('d'))).toThrow(/actionTypes/);
    tweak((m) => (m['scenarios'] = ['sk-s7']));
    expect(() => readDataset(out('d'))).toThrow(/scenarios/);
    tweak((m) => ((m['shards'] as { file: string }[])[0]!.file = '../evil.bin'));
    expect(() => readDataset(out('d'))).toThrow(/shard/);
  });

  it('refuses a directory without a manifest', () => {
    expect(() => readDataset(dir)).toThrow(/manifest\.json/);
  });
});

describe('[IMD-004] determinism and shard rollover', () => {
  it('writes byte-identical shards and manifest for the same samples', async () => {
    const samples = mixed(30);
    await writeDataset(samples, out('a'), { ...OPTS, shardSamples: 11 });
    await writeDataset(samples, out('b'), { ...OPTS, shardSamples: 11 });
    const names = readdirSync(out('a')).sort();
    expect(names).toEqual(readdirSync(out('b')).sort());
    expect(names).toContain('manifest.json');
    for (const n of names) expect(readFileSync(out('a/' + n)).equals(readFileSync(out('b/' + n)))).toBe(true);
  });

  it('refuses a sample with a turn above 255 and a scenario outside the 14, naming the field', async () => {
    await expect(writeDataset([makeSample({ scenario: 'sk-s7', baseSeed: 'r5trn-0', turn: 300 })], out('a'), OPTS)).rejects.toThrow(/turn 300/);
    await expect(writeDataset([makeSample({ scenario: 'lma-2', baseSeed: 'r5trn-0' })], out('b'), OPTS)).rejects.toThrow(/lma-2.*SEARCH_SCENARIOS/);
    await expect(writeDataset([makeSample({ scenario: 'sk-s7', baseSeed: 'r5trn-0', turn: -1 })], out('c'), OPTS)).rejects.toThrow(/turn/);
    // a refused sample leaves no dataset behind
    expect(readdirSync(out('a')).filter((n) => n.endsWith('.bin') || n === 'manifest.json')).toEqual([]);
  });

  it('refuses malformed samples: wrong vector length, chosen outside the candidates, a type index out of range, a non-finite value', async () => {
    const base = (): ImitationSample => makeSample({ scenario: 'sk-s7', baseSeed: 'r5trn-0', n: 3 });
    const bad: [string, (s: ImitationSample) => void, RegExp][] = [
      ['context length', (s) => s.context.pop(), /context/],
      ['numeric length', (s) => s.candidates[1]!.numeric.push(1), /numeric/],
      ['chosen', (s) => (s.chosen = 3), /chosen/],
      ['type index', (s) => (s.candidates[0]!.typeIndex = ACTION_TYPES.length), /typeIndex/],
      ['NaN', (s) => (s.context[2] = Number.NaN), /finite/],
      ['float32 overflow', (s) => (s.candidates[0]!.numeric[0] = 1e300), /finite/],
      ['no candidates', (s) => ((s.candidates = []), (s.chosen = 0)), /candidates/],
      ['seat flag', (s) => (s.context[CONTEXT_FEATURE_NAMES.indexOf('sideIsScenarioAttacker')] = 0.5), /sideIsScenarioAttacker/],
    ];
    for (const [name, edit, re] of bad) {
      const s = base();
      edit(s);
      await expect(writeDataset([s], out(name.replace(/\s/g, '-')), OPTS), name).rejects.toThrow(re);
    }
  });

  it('rolls over to a new shard every shardSamples samples and keeps the order', async () => {
    const samples = mixed(5);
    const m = await writeDataset(samples, out('d'), { ...OPTS, shardSamples: 2 });
    expect(m.shards.map((s) => [s.file, s.samples])).toEqual([['shard-0000.bin', 2], ['shard-0001.bin', 2], ['shard-0002.bin', 1]]);
    for (const s of m.shards) expect(statSync(out('d/' + s.file)).size).toBe(s.bytes);
    const back = all(out('d'));
    expect(back.map((b) => b.meta.turn)).toEqual(samples.map((s) => s.meta.turn));
    expect(back.map((b) => b.chosen)).toEqual(samples.map((s) => s.chosen));
  });

  it('uses 20000 samples per shard by default and refuses a bad shardSamples or an existing dataset', async () => {
    const m = await writeDataset(mixed(3), out('d'), OPTS);
    expect(m.shards).toHaveLength(1);
    await expect(writeDataset(mixed(3), out('d'), OPTS)).rejects.toThrow(/already/);
    await expect(writeDataset(mixed(3), out('e'), { ...OPTS, shardSamples: 0 })).rejects.toThrow(/shardSamples/);
  });
});

describe('[IMD-004] the JSONL interchange of the extractor', () => {
  it('reads samples line by line as an async iterator and the summary file, and feeds the writer', async () => {
    const samples = mixed(6);
    writeFileSync(out('s.jsonl'), samples.map((s) => JSON.stringify(s)).join('\n') + '\n');
    const summary = { counts: { total: { games: 2, used: 2, samples: 6, forced: 1, excluded: {} }, perScenario: {} }, teacherSeen: [{ id: 'mcts2', paramsHash: 'h1', games: 2 }], source: { records: ['a.jsonl.gz'] } };
    writeFileSync(out('sum.json'), JSON.stringify(summary));
    const read: ImitationSample[] = [];
    for await (const s of readSampleJsonl(out('s.jsonl'))) read.push(s);
    expect(read).toEqual(JSON.parse(JSON.stringify(samples)));
    expect(readExtractSummary(out('sum.json'))).toEqual(summary);
    const m = await writeDataset(readSampleJsonl(out('s.jsonl')), out('d'), { ...OPTS, summaries: [readExtractSummary(out('sum.json'))] });
    expect(m.counts.samples).toBe(6);
    expect(m.teacherSeen).toEqual([{ id: 'mcts2', paramsHash: 'h1', games: 2 }]);
  });

  it('names the line of a malformed JSONL record', async () => {
    writeFileSync(out('bad.jsonl'), JSON.stringify(mixed(1)[0]) + '\n{not json}\n');
    await expect(async () => {
      for await (const s of readSampleJsonl(out('bad.jsonl'))) void s;
    }).rejects.toThrow(/line 2/);
    writeFileSync(out('bad2.jsonl'), JSON.stringify({ context: [1] }) + '\n');
    await expect(async () => {
      for await (const s of readSampleJsonl(out('bad2.jsonl'))) void s;
    }).rejects.toThrow(/line 1/);
  });
});
