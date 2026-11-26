import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FEATURE_LISTS } from '@asl/bots';
import { main, USAGE, type CliIo } from '../src/cli';
import { loadImitationConfig, type ImitationConfig } from '../src/imitation/config';
import { clusterSplit, DatasetError, decisionKeyOf, readDataset, readDecisionKeys, writeDataset } from '../src/imitation/dataset';
import { CLUSTERS_FILE, EXTRACT_SUMMARY_FILE, ImitationExtractRefusal, ImitationSameAsRefusal, SAME_AS_DIFF_FILE, runImitationExtract, type Extractor, type ImitationExtractDeps, type ImitationExtractOptions } from '../src/imitation/extractRun';
import { buildImitationPlan } from '../src/imitation/plan';
import { GATE_SCENARIOS } from '../src/search/gate';
import { fnv1a32 } from '../src/value/split';
import { newRunId, toRunRef, type RunManifest } from '../src/provenance';
import { playGame } from '../src/play';
import { RotatingWriter } from '../src/pool';
import type { GameRecord } from '../src/record';
import { encodeVariant } from '../src/variant';
import { readDecisionRecords } from '../../../vendor/open-asl/packages/bots/eval/decision-extract';
import type { DecisionOutput, DecisionRecord } from '../../../vendor/open-asl/packages/bots/eval/decision-extract';
import { fakeRecord } from './fixtures';
import type { ImitationSample } from '../src/imitation/sample';
import { makeSample, mulberry32 } from './imitationData';

/**
 * IMF-003: the re-extraction of the stored R5 records with feature schema 2. The replay is the fork's extractor (its own tests pin that the schema changes the
 * vectors only); here a stand-in with the same contract (the decisions do not depend on the schema, the vectors are the R5 ones extended) exercises the
 * plumbing: the schema as a parameter, the writer and the reader by schema, the comparison with the R5 manifest and its refusal, the byte-identical rerun.
 * One test runs the real extractor on one real game.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imf3-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '078a6ff674d93cf7109f9d547703fc45845ba19d';
const SPEC16 = encodeVariant('mcts2', { sims: 16 });
const TEACHER = { id: 'mcts2', spec: SPEC16, reason: 'mcts2 at the primary budget 16: the R3 verdict is accepted', source: 'R3 accepted verdict: validation.json' };
const S = GATE_SCENARIOS;
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

function configOf(teacher: unknown = TEACHER): ImitationConfig {
  const p = join(dir, 'r5-imitation.json');
  writeFileSync(p, JSON.stringify({ schema: 1, teacher, seedsPerScenario: 2, budgetCoreSeconds: 100000, enginePin: PIN }));
  return loadImitationConfig(p);
}

function writeRecords(name: string, records: GameRecord[], perFile = 5000): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  const w = new RotatingWriter(d, perFile);
  for (const r of records) w.append(r);
  w.close();
  return d;
}

const rec = (scenarioId: string, seed: string, over: { mirror?: boolean; capped?: boolean; winner?: string } = {}): GameRecord =>
  fakeRecord({ scenarioId, bots: { am: 'mcts2', ge: 'heuristic2' }, winner: over.winner ?? 'am', seed, ...(over.mirror !== undefined ? { mirror: over.mirror } : {}), ...(over.capped !== undefined ? { capped: over.capped } : {}) });

/** Seeds of several clusters, plain and mirrored, over three scenarios: samples fall in every split. */
const GAMES = (): GameRecord[] => {
  const out: GameRecord[] = [];
  for (const sc of [S[0]!, S[1]!, S[5]!]) for (let k = 0; k < 6; k++) for (const mirror of [false, true]) out.push(rec(sc, `r5trn-${k}`, { mirror }));
  return out;
};

interface Behaviour {
  /** Samples per game, by schema. */
  samples?: (schema: 1 | 2, r: DecisionRecord) => number;
  forced?: (schema: 1 | 2, r: DecisionRecord) => number;
  /** An exclusion reason of the record, by schema (null: used). */
  exclude?: (schema: 1 | 2, r: DecisionRecord) => string | null;
  /** Changes the decision `i` of the record (a permuted chosen index, another turn, ...), by schema. */
  tweak?: (schema: 1 | 2, r: DecisionRecord, i: number, s: ImitationSample) => ImitationSample;
}

/**
 * A stand-in for the fork's extractor with its contract: the decisions (their number, the candidate count, the chosen index, the metadata) do not depend on the
 * schema, the vectors are those of the schema, sized by its lists, the schema 2 ones being the schema 1 values followed by extra values.
 */
function fakeExtractor(b: Behaviour = {}, spy: { schemas: unknown[]; records?: string[] } = { schemas: [] }): Extractor {
  return {
    readDecisionRecords,
    extractAll(records: Iterable<DecisionRecord>, opts): DecisionOutput {
      spy.schemas.push(opts.featureSchema);
      const schema = opts.featureSchema ?? 1;
      const out: DecisionOutput = { samples: [], teacherSeen: [], total: { games: 0, used: 0, samples: 0, forced: 0, excluded: {} }, perScenario: {} };
      for (const r of records) {
        spy.records?.push(`${r.scenarioId}|${r.seed}|${r.mirror}`);
        const sc = (out.perScenario[r.scenarioId] ??= { games: 0, used: 0, samples: 0, forced: 0, excluded: {} });
        const reason = b.exclude?.(schema, r) ?? null;
        const n = b.samples?.(schema, r) ?? 3;
        const forced = b.forced?.(schema, r) ?? 2;
        for (const c of [out.total, sc]) {
          c.games++;
          if (reason !== null) c.excluded[reason] = (c.excluded[reason] ?? 0) + 1;
          else {
            c.used++;
            c.samples += n;
            c.forced += forced;
          }
        }
        out.teacherSeen.push({ id: opts.teacher.id, paramsHash: r.bots['am']!.paramsHash ?? null, games: 1 });
        if (reason !== null) continue;
        for (let i = 0; i < n; i++) {
          // the decision draws are those of schema 1 whatever the schema; `makeSample` adds the extra vector entries of schema 2 from their own generator
          const rnd = mulberry32(fnv1a32(`${r.seed}|${r.mirror}|${i}`));
          const s = makeSample({ scenario: r.scenarioId, baseSeed: r.seed, mirror: r.mirror, turn: 1 + i, decisionIndex: 4 * i + 1, attacker: i % 2 === 0, n: 2 + ((i + r.seed.length) % 5), rnd, featureSchema: schema });
          out.samples.push(b.tweak?.(schema, r, i, s) ?? s);
        }
      }
      return out;
    },
  };
}

const opts = (inDir: string, outName: string, over: Partial<ImitationExtractOptions> = {}): ImitationExtractOptions => ({ inDir, outDir: join(dir, outName), config: configOf(), ...over });
const deps = (extractor: Extractor = fakeExtractor()): ImitationExtractDeps => ({ engine: { commit: PIN, dirty: false }, extractor });
const r5Manifest = (): string => join(dir, 'r5', 'manifest.json');

/** The R5 extraction of `GAMES()` (schema 1, the default) into `r5/`: the stand-in for the stored R5 dataset. */
async function r5Dataset(extractor: Extractor = fakeExtractor()): Promise<string> {
  const inDir = writeRecords('in', GAMES());
  await runImitationExtract(opts(inDir, 'r5'), deps(extractor));
  return inDir;
}

const SPLIT_BYTE_NAMES = ['train', 'validation', 'test'] as const;
const left = (name: string): string[] => (existsSync(join(dir, name)) ? readdirSync(join(dir, name)) : []);

/** A copy of the stored R5 dataset directory `r5` as `name`, its manifest edited (the shards stay valid: they are named by the manifest and checked by their own hashes). */
function r5Copy(name: string, edit: (m: any) => void): string {
  cpSync(join(dir, 'r5'), join(dir, name), { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, name, 'manifest.json'), 'utf8'));
  edit(m);
  writeFileSync(join(dir, name, 'manifest.json'), `${JSON.stringify(m, null, 2)}\n`);
  return join(dir, name);
}

/** The global index, in dataset order, of the first sample of the game `scenario|seed|mirror` of GAMES() (3 samples per game by default). */
const firstSampleOf = (scenario: string, seed: string, mirror: boolean): number => GAMES().findIndex((r) => r.scenarioId === scenario && r.seed === seed && Boolean(r.mirror) === mirror) * 3;

describe('[IMF-003] the feature schema is a parameter of the extraction', () => {
  it('[IMF-003] a schema 2 extraction passes the schema to the extractor, writes vectors of the schema 2 sizes and a manifest with featureSchema 2 and the schema 2 name lists', async () => {
    const inDir = writeRecords('in', GAMES());
    const spy = { schemas: [] as unknown[] };
    const r = await runImitationExtract(opts(inDir, 'v2', { featureSchema: 2 }), deps(fakeExtractor({}, spy)));
    expect(spy.schemas.length).toBeGreaterThan(0);
    expect(spy.schemas.every((s) => s === 2)).toBe(true);
    const m = r.manifest;
    expect(m.featureSchema).toBe(2);
    expect(m.contextFeatureNames).toEqual([...FEATURE_LISTS[2].contextNames]);
    expect(m.candidateFeatureNames).toEqual([...FEATURE_LISTS[2].candidateNames]);
    expect(JSON.parse(readFileSync(join(dir, 'v2', 'manifest.json'), 'utf8'))).toEqual(m);
    const C = FEATURE_LISTS[2].contextNames.length;
    const K = FEATURE_LISTS[2].candidateNames.length;
    expect(C).toBeGreaterThan(FEATURE_LISTS[1].contextNames.length);
    const samples = [...readDataset(join(dir, 'v2')).samples()];
    expect(samples).toHaveLength(m.counts.samples);
    for (const s of samples) {
      expect(s.context).toHaveLength(C);
      for (const c of s.candidates) expect(c.numeric).toHaveLength(K);
    }
    // the shard bytes are exactly the sum of the sizes the layout gives: 13 + 4C + n (2 + 4K) per sample
    const bytes = m.shards.reduce((a, s) => a + s.bytes, 0);
    expect(bytes).toBe(samples.reduce((a, s) => a + 13 + 4 * C + s.candidates.length * (2 + 4 * K), 0));
  });

  it('[IMF-003] the default is schema 1: the extractor is asked for schema 1 and the manifest names featureSchema 1 with the R5 lists, with no derivedFrom', async () => {
    const inDir = writeRecords('in', GAMES());
    const spy = { schemas: [] as unknown[] };
    const r = await runImitationExtract(opts(inDir, 'r5'), deps(fakeExtractor({}, spy)));
    expect(spy.schemas.every((s) => s === 1)).toBe(true);
    expect(r.manifest.featureSchema).toBe(1);
    expect(r.manifest.contextFeatureNames).toEqual([...FEATURE_LISTS[1].contextNames]);
    expect(JSON.stringify(r.manifest.source)).not.toContain('derivedFrom');
  });

  it('[IMF-003] the schema 1 path is byte-identical to what the R5 extraction wrote: an explicit schema 1 and the default give the same files', async () => {
    const inDir = writeRecords('in', GAMES());
    await runImitationExtract(opts(inDir, 'a'), deps());
    await runImitationExtract(opts(inDir, 'b', { featureSchema: 1 }), deps());
    expect(left('a')).toEqual(left('b'));
    for (const n of left('a')) expect(readFileSync(join(dir, 'a', n)).equals(readFileSync(join(dir, 'b', n))), n).toBe(true);
  });

  it('[IMF-003] a schema that is not 1 or 2 is refused before anything is read or written', async () => {
    const inDir = writeRecords('in', GAMES());
    for (const bad of [0, 3, 1.5]) {
      await expect(runImitationExtract(opts(inDir, 'x', { featureSchema: bad as never }), deps()), String(bad)).rejects.toThrow(/feature schema/);
    }
    expect(existsSync(join(dir, 'x'))).toBe(false);
  });
});

describe('[IMF-003] the dataset writer and reader by feature schema', () => {
  const OPTS = { teacher: { id: 'mcts2', paramsHash: 'h' }, seedPrefixes: ['r5trn'], engineCommit: 'e'.repeat(40) };
  const sampleOf = (schema: 1 | 2, i: number) => makeSample({ scenario: S[i % 3]!, baseSeed: `r5trn-${i % 7}`, decisionIndex: i, n: 2 + (i % 4), rnd: mulberry32(i + 1), featureSchema: schema });

  it('[IMF-003] schema 2 samples round-trip through the writer and the reader: float32 values, chosen, metadata and split', async () => {
    const samples = Array.from({ length: 30 }, (_, i) => sampleOf(2, i));
    const m = await writeDataset(samples, join(dir, 'd'), { ...OPTS, featureSchema: 2, shardSamples: 11 });
    expect(m.featureSchema).toBe(2);
    expect(m.contextFeatureNames).toEqual([...FEATURE_LISTS[2].contextNames]);
    expect(m.candidateFeatureNames).toEqual([...FEATURE_LISTS[2].candidateNames]);
    const back = [...readDataset(join(dir, 'd')).samples()];
    expect(back).toHaveLength(30);
    samples.forEach((s, i) => {
      expect(back[i]!.context).toEqual(s.context.map(Math.fround));
      expect(back[i]!.candidates.map((c) => c.numeric)).toEqual(s.candidates.map((c) => c.numeric.map(Math.fround)));
      expect(back[i]!.chosen).toBe(s.chosen);
      expect(back[i]!.meta.scenario).toBe(s.meta.scenario);
      expect(back[i]!.meta.turn).toBe(s.meta.turn);
    });
  });

  it('[IMF-003] the writer refuses a sample whose vectors are not of the schema it writes, naming the expected size', async () => {
    await expect(writeDataset([sampleOf(1, 0)], join(dir, 'a'), { ...OPTS, featureSchema: 2 })).rejects.toThrow(new RegExp(`context has ${FEATURE_LISTS[1].contextNames.length} entries, expected ${FEATURE_LISTS[2].contextNames.length}`));
    await expect(writeDataset([sampleOf(2, 0)], join(dir, 'b'), OPTS)).rejects.toThrow(new RegExp(`context has ${FEATURE_LISTS[2].contextNames.length} entries, expected ${FEATURE_LISTS[1].contextNames.length}`));
    expect(left('a')).toEqual([]);
    expect(left('b')).toEqual([]);
  });

  it('[IMF-003] the writer refuses a feature schema that is not 1 or 2', async () => {
    for (const bad of [0, 3, 1.5]) await expect(writeDataset([sampleOf(1, 0)], join(dir, 'c'), { ...OPTS, featureSchema: bad as never }), String(bad)).rejects.toThrow(DatasetError);
    expect(left('c')).toEqual([]);
  });

  it('[IMF-003] the reader refuses a manifest whose feature schema is neither 1 nor 2, naming the schemas it reads', async () => {
    await writeDataset([sampleOf(2, 0), sampleOf(2, 1)], join(dir, 'd'), { ...OPTS, featureSchema: 2 });
    const manifest = JSON.parse(readFileSync(join(dir, 'd', 'manifest.json'), 'utf8'));
    for (const bad of [0, 3, '2', null]) {
      writeFileSync(join(dir, 'd', 'manifest.json'), JSON.stringify({ ...manifest, featureSchema: bad }));
      expect(() => readDataset(join(dir, 'd')), String(bad)).toThrow(/featureSchema is .*feature schemas? 1 (and|or) 2/);
    }
  });

  it('[IMF-003] the reader refuses a manifest whose lists are not those of the schema it names (schema 2 named, schema 1 lists; schema 1 named, schema 2 lists)', async () => {
    await writeDataset([sampleOf(2, 0), sampleOf(2, 1)], join(dir, 'd'), { ...OPTS, featureSchema: 2 });
    const manifest = JSON.parse(readFileSync(join(dir, 'd', 'manifest.json'), 'utf8'));
    writeFileSync(join(dir, 'd', 'manifest.json'), JSON.stringify({ ...manifest, featureSchema: 1 }));
    expect(() => readDataset(join(dir, 'd'))).toThrow(/contextFeatureNames/);
    writeFileSync(join(dir, 'd', 'manifest.json'), JSON.stringify({ ...manifest, contextFeatureNames: [...FEATURE_LISTS[1].contextNames] }));
    expect(() => readDataset(join(dir, 'd'))).toThrow(/contextFeatureNames/);
  });

  it('[IMF-003] a schema 1 dataset still reads as before, and the same samples of the two schemas differ in size only by the extra entries', async () => {
    const one = await writeDataset([sampleOf(1, 3)], join(dir, 'one'), OPTS);
    const two = await writeDataset([sampleOf(2, 3)], join(dir, 'two'), { ...OPTS, featureSchema: 2 });
    expect(one.featureSchema).toBe(1);
    const a = [...readDataset(join(dir, 'one')).samples()][0]!;
    const b = [...readDataset(join(dir, 'two')).samples()][0]!;
    expect(b.context.slice(0, a.context.length)).toEqual(a.context);
    expect(b.chosen).toBe(a.chosen);
    expect(b.split).toBe(a.split);
    expect(two.shards[0]!.bytes).toBeGreaterThan(one.shards[0]!.bytes);
  });
});

describe('[IMF-003] same decisions as the R5 dataset', () => {
  it('[IMF-003] the schema 1 and the schema 2 extractions of the same records agree sample for sample on candidate count, chosen index, metadata and split, and on the cluster sidecar; only the vectors differ', async () => {
    const inDir = await r5Dataset();
    await runImitationExtract(opts(inDir, 'v2', { featureSchema: 2 }), deps());
    const a = [...readDataset(join(dir, 'r5')).samples()];
    const b = [...readDataset(join(dir, 'v2')).samples()];
    expect(a.length).toBeGreaterThan(40);
    expect(b).toHaveLength(a.length);
    for (let i = 0; i < a.length; i++) {
      expect(b[i]!.chosen, `sample ${i}`).toBe(a[i]!.chosen);
      expect(b[i]!.meta, `sample ${i}`).toEqual(a[i]!.meta);
      expect(b[i]!.split, `sample ${i}`).toBe(a[i]!.split);
      expect(b[i]!.candidates.map((c) => c.typeIndex), `sample ${i}`).toEqual(a[i]!.candidates.map((c) => c.typeIndex));
      expect(b[i]!.context.length).toBeGreaterThan(a[i]!.context.length);
    }
    expect(new Set(a.map((s) => s.split)).size).toBe(3); // the fixture reaches every split, so the split rule is compared on all three
    const clusters = (n: string): { samples: number; runs: unknown } => {
      const d = JSON.parse(readFileSync(join(dir, n, CLUSTERS_FILE), 'utf8')) as { samples: number; runs: unknown };
      return { samples: d.samples, runs: d.runs };
    };
    expect(clusters('v2')).toEqual(clusters('r5'));
    const counts = (n: string): unknown => JSON.parse(readFileSync(join(dir, n, 'manifest.json'), 'utf8')).counts;
    expect(counts('v2')).toEqual(counts('r5'));
    const summary = (n: string): unknown => (JSON.parse(readFileSync(join(dir, n, EXTRACT_SUMMARY_FILE), 'utf8')) as { counts: unknown }).counts;
    expect(summary('v2')).toEqual(summary('r5'));
  });

  it('[IMF-003] --same-as: equal counts pass, and the manifest names the sha256 of the R5 manifest file, its feature schema and its engine commit in source', async () => {
    const inDir = await r5Dataset();
    const r = await runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: r5Manifest() }), deps());
    const hash = sha(readFileSync(r5Manifest()));
    const derived = { datasetHash: hash, featureSchema: 1, engineCommit: PIN };
    expect((r.manifest.source.sources[0] as { derivedFrom: unknown }).derivedFrom).toEqual(derived);
    expect(JSON.parse(readFileSync(join(dir, 'v2', 'manifest.json'), 'utf8')).source.sources[0].derivedFrom).toEqual(derived);
    expect(JSON.parse(readFileSync(join(dir, 'v2', EXTRACT_SUMMARY_FILE), 'utf8')).source.derivedFrom).toEqual(derived);
    expect(r.manifest.featureSchema).toBe(2);
    expect(r.manifest.engineCommit).toBe(PIN);
    // everything else of source is as without the option
    const plain = await runImitationExtract(opts(inDir, 'plain', { featureSchema: 2 }), deps());
    const { derivedFrom: _drop, ...rest } = r.manifest.source.sources[0] as Record<string, unknown>;
    expect(rest).toEqual(plain.manifest.source.sources[0]);
    expect({ ...r.manifest.source, sources: [] }).toEqual({ ...plain.manifest.source, sources: [] });
  });

  it('[IMF-003] byte-identical rerun: the same records with schema 2 and --same-as give the same files twice', async () => {
    const inDir = await r5Dataset();
    await runImitationExtract(opts(inDir, 'a', { featureSchema: 2, sameAs: r5Manifest() }), deps());
    await runImitationExtract(opts(inDir, 'b', { featureSchema: 2, sameAs: r5Manifest() }), deps());
    expect(left('a')).toEqual(expect.arrayContaining(['manifest.json', 'shard-0000.bin', CLUSTERS_FILE, EXTRACT_SUMMARY_FILE]));
    expect(left('a')).toEqual(left('b'));
    for (const n of left('a')) expect(readFileSync(join(dir, 'a', n)).equals(readFileSync(join(dir, 'b', n))), n).toBe(true);
  });

  it('[IMF-003] --same-as with schema 1 reproduces the R5 dataset: equal counts, and the shards are byte-identical to the R5 ones', async () => {
    const inDir = await r5Dataset();
    await runImitationExtract(opts(inDir, 'again', { sameAs: r5Manifest() }), deps());
    for (const n of left('r5').filter((f) => f.endsWith('.bin'))) expect(readFileSync(join(dir, 'again', n)).equals(readFileSync(join(dir, 'r5', n))), n).toBe(true);
  });
});

const isGame = (r: DecisionRecord, g: GameRecord): boolean => r.scenarioId === g.scenarioId && r.seed === g.seed && Boolean(r.mirror) === Boolean(g.mirror);
/** Nothing of a dataset is left after a refusal: no manifest, shard, cluster file or summary; the only file allowed is the record of the differences. */
const refusedClean = (name = 'v2'): void => {
  expect(existsSync(join(dir, name, 'manifest.json')), 'no manifest').toBe(false);
  expect(left(name).filter((f) => f !== SAME_AS_DIFF_FILE), 'nothing but the differences is left in the output directory').toEqual([]);
};
const diffFile = (name = 'v2'): { sameAs: string; r5DatasetHash: string; differences: string[]; firstDifferingSample: Record<string, unknown> | null } => JSON.parse(readFileSync(join(dir, name, SAME_AS_DIFF_FILE), 'utf8'));

describe('[IMF-003] a decision that differs from the R5 dataset stops the extraction at the first sample', () => {
  const G = (n: number): GameRecord => GAMES()[n]!;
  const gi = 7; // the 8th game of the file: S[0], r5trn-3, mirrored
  const target = G(gi);
  const targetStart = (): number => gi * 3;

  it('[IMF-003] --same-as takes the R5 dataset directory (or its manifest.json): identical decisions pass either way, and the dataset hash is that of the manifest file', async () => {
    const inDir = await r5Dataset();
    const a = await runImitationExtract(opts(inDir, 'a', { featureSchema: 2, sameAs: join(dir, 'r5') }), deps());
    const b = await runImitationExtract(opts(inDir, 'b', { featureSchema: 2, sameAs: r5Manifest() }), deps());
    expect(a.derivedFrom).toEqual(b.derivedFrom);
    expect(a.derivedFrom!.datasetHash).toBe(sha(readFileSync(r5Manifest())));
    for (const n of left('a')) expect(readFileSync(join(dir, 'a', n)).equals(readFileSync(join(dir, 'b', n))), n).toBe(true);
    expect(left('a')).not.toContain(SAME_AS_DIFF_FILE);
  });

  it('[IMF-003] a permuted chosen index with every count unchanged is refused at that sample: its index, scenario, seed, both values, and the extraction stops there', async () => {
    const inDir = await r5Dataset();
    const idx = targetStart() + 1;
    const r5 = [...readDataset(join(dir, 'r5')).samples()][idx]!;
    const n = r5.candidates.length;
    const spy = { schemas: [] as unknown[], records: [] as string[] };
    const permuted = fakeExtractor({ tweak: (schema, r, i, s) => (schema === 2 && isGame(r, target) && i === 1 ? { ...s, chosen: (s.chosen + 1) % n } : s) }, spy);
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5'), shardSamples: 7 }), deps(permuted));
    await expect(p).rejects.toBeInstanceOf(ImitationSameAsRefusal);
    await expect(p).rejects.toBeInstanceOf(ImitationExtractRefusal);
    const message = await p.then(() => '', (e: Error) => e.message);
    expect(message).toContain(`sample #${idx}`);
    expect(message).toContain(target.scenarioId);
    expect(message).toContain(target.seed);
    expect(message).toMatch(/mirrored/);
    expect(message).toContain(`chosen: this extraction ${(r5.chosen + 1) % n}, the R5 dataset ${r5.chosen}`);
    expect(message).not.toMatch(/candidates: this extraction|meta word|split:/); // only the chosen index differs
    expect(spy.records.length, 'the extraction stopped at the game of the first difference').toBe(gi + 1);
    refusedClean();
    const d = diffFile();
    expect(d.differences.some((x) => x.includes(`sample #${idx}`))).toBe(true);
    expect(d.firstDifferingSample).toMatchObject({ index: idx, scenario: target.scenarioId, seed: target.seed });
    expect(d.r5DatasetHash).toBe(sha(readFileSync(r5Manifest())));
  });

  it('[IMF-003] a different candidate count, metadata word (turn) or split byte at one sample is refused the same way, each naming both values', async () => {
    const inDir = await r5Dataset();
    const idx = targetStart();
    const r5 = [...readDataset(join(dir, 'r5')).samples()][idx]!;
    const alt = Array.from({ length: 50 }, (_, k) => `x-${k}`).find((b) => clusterSplit(target.scenarioId, b) !== clusterSplit(target.scenarioId, target.seed))!;
    const cases: [string, Behaviour['tweak'], RegExp][] = [
      ['candidates', (_s, _r, _i, s) => ({ ...s, candidates: [...s.candidates, s.candidates[0]!] }), new RegExp(`candidates: this extraction ${r5.candidates.length + 1}, the R5 dataset ${r5.candidates.length}`)],
      ['turn', (_s, _r, _i, s) => ({ ...s, meta: { ...s.meta, turn: s.meta.turn + 1 } }), new RegExp(`meta word: this extraction 0x[0-9a-f]+ \\(.*turn ${r5.meta.turn + 1}\\), the R5 dataset 0x[0-9a-f]+ \\(.*turn ${r5.meta.turn}\\)`)],
      ['split', (_s, _r, _i, s) => ({ ...s, meta: { ...s.meta, baseSeed: alt } }), new RegExp(`split: this extraction ${clusterSplit(target.scenarioId, alt)}, the R5 dataset ${clusterSplit(target.scenarioId, target.seed)}`)],
    ];
    for (const [name, tweak, re] of cases) {
      const spy = { schemas: [] as unknown[], records: [] as string[] };
      const ex = fakeExtractor({ tweak: (schema, r, i, s) => (schema === 2 && isGame(r, target) && i === 0 ? tweak!(schema, r, i, s) : s) }, spy);
      const p = runImitationExtract(opts(inDir, `v2-${name}`, { featureSchema: 2, sameAs: join(dir, 'r5') }), deps(ex));
      await expect(p, name).rejects.toThrow(new RegExp(`sample #${idx}`));
      await expect(p, name).rejects.toThrow(re);
      expect(spy.records.length, name).toBe(gi + 1);
      refusedClean(`v2-${name}`);
    }
  });

  it('[IMF-003] a game with fewer samples in the middle stops the extraction within a few games of it, at a sample that no longer matches', async () => {
    const inDir = await r5Dataset();
    const spy = { schemas: [] as unknown[], records: [] as string[] };
    const short = fakeExtractor({ samples: (schema, r) => (schema === 2 && isGame(r, target) ? 2 : 3) }, spy);
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5') }), deps(short));
    await expect(p).rejects.toBeInstanceOf(ImitationSameAsRefusal);
    const message = await p.then(() => '', (e: Error) => e.message);
    const at = Number(/sample #(\d+)/.exec(message)![1]);
    expect(at).toBeGreaterThanOrEqual(targetStart() + 2);
    expect(spy.records.length).toBeLessThanOrEqual(gi + 4);
    refusedClean();
  });

  it('[IMF-003] fewer samples than the R5 dataset in the LAST game: refused at the end with both counts, the shards already written are removed', async () => {
    const inDir = await r5Dataset();
    const last = G(GAMES().length - 1);
    const short = fakeExtractor({ samples: (schema, r) => (schema === 2 && isGame(r, last) ? 2 : 3) });
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5'), shardSamples: 7 }), deps(short));
    await expect(p).rejects.toBeInstanceOf(ImitationSameAsRefusal);
    await expect(p).rejects.toThrow(/this extraction ended after 107 samples, the R5 dataset holds 108/);
    refusedClean();
  });

  it('[IMF-003] more samples than the R5 dataset: refused at the first sample past its end, with both counts', async () => {
    const inDir = await r5Dataset();
    const last = G(GAMES().length - 1);
    const long = fakeExtractor({ samples: (schema, r) => (schema === 2 && isGame(r, last) ? 4 : 3) });
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5') }), deps(long));
    await expect(p).rejects.toThrow(/sample #108.*more samples than the R5 dataset \(108\)/s);
    refusedClean();
  });

  it('[IMF-003] the refusal keeps same-as-diff.json (and no manifest); a later extraction into the same directory works and removes it', async () => {
    const inDir = await r5Dataset();
    const bad = fakeExtractor({ tweak: (schema, r, i, s) => (schema === 2 && isGame(r, target) && i === 1 ? { ...s, chosen: (s.chosen + 1) % s.candidates.length } : s) });
    await expect(runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5') }), deps(bad))).rejects.toThrow(/sample #/);
    expect(left('v2')).toEqual([SAME_AS_DIFF_FILE]);
    expect(diffFile().differences.length).toBeGreaterThan(0);
    await runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5') }), deps());
    expect(left('v2')).toContain('manifest.json');
    expect(left('v2')).not.toContain(SAME_AS_DIFF_FILE);
  });
});

describe('[IMF-003] the aggregate counts of the R5 manifest, when every sample agrees', () => {
  it('[IMF-003] a different number of forced decisions is refused with both numbers (no sample differs, so the aggregate check is the one that sees it)', async () => {
    const inDir = await r5Dataset();
    const forced = fakeExtractor({ forced: (schema) => (schema === 2 ? 3 : 2) });
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: r5Manifest() }), deps(forced));
    await expect(p).rejects.toBeInstanceOf(ImitationSameAsRefusal);
    await expect(p).rejects.toThrow(/forced: this extraction 108, the R5 manifest 72/);
    refusedClean();
    expect(diffFile().differences.some((d) => d.startsWith('forced:'))).toBe(true);
  });

  it('[IMF-003] a game used by the R5 extraction and excluded now (it had no samples) is refused: used and the exclusion reason, both numbers', async () => {
    const x = GAMES()[2]!; // S[0], r5trn-1, plain
    const beh: Behaviour = { samples: (_s, r) => (isGame(r, x) ? 0 : 3), exclude: (schema, r) => (schema === 2 && isGame(r, x) ? 'no winner' : null) };
    const inDir = await r5Dataset(fakeExtractor(beh));
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: r5Manifest() }), deps(fakeExtractor(beh)));
    await expect(p).rejects.toThrow(/used: this extraction 35, the R5 manifest 36/);
    await expect(p).rejects.toThrow(/excluded no winner: this extraction 1, the R5 manifest 0/);
    refusedClean();
  });

  it('[IMF-003] the teacherSeen difference (only known at the end) comes FIRST in the message and is never cut by the cap on the count lines; the cap says how many are left out', async () => {
    const inDir = await r5Dataset();
    const copy = r5Copy('r5b', (m) => {
      m.teacherSeen[0].games = 99;
      m.source.excluded = Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`reason-${String(k).padStart(2, '0')}`, 1]));
    });
    const p = runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: copy }), deps());
    const message = await p.then(() => '', (e: Error) => e.message);
    expect(message).toContain('teacherSeen: this extraction');
    expect(message.indexOf('teacherSeen:')).toBeLessThan(message.indexOf('excluded reason-00'));
    expect(message).toMatch(/and \d+ more/);
    refusedClean();
    const d = diffFile();
    expect(d.differences[0]).toMatch(/^teacherSeen:/);
    expect(d.differences.length).toBeGreaterThan(30); // the file keeps every difference
  });
});

describe('[IMF-003] the teacher, the seed prefix and the input files are checked before any game is read', () => {
  it('[IMF-003] another teacher or another seed prefix in the R5 manifest is refused at once, naming it, before any record is read', async () => {
    const inDir = await r5Dataset();
    for (const [name, edit, re] of [
      ['teacher', (m: any) => (m.teacher.paramsHash = 'someone-else'), /^.*teacher: this extraction .*someone-else/s],
      ['prefix', (m: any) => (m.seedPrefixes = ['other']), /seedPrefixes: this extraction \["r5trn"\], the R5 manifest \["other"\]/],
    ] as const) {
      const spy = { schemas: [] as unknown[], records: [] as string[] };
      const copy = r5Copy(`r5-${name}`, edit);
      await expect(runImitationExtract(opts(inDir, `v2-${name}`, { featureSchema: 2, sameAs: copy }), deps(fakeExtractor({}, spy))), name).rejects.toThrow(re);
      expect(spy.records, name).toEqual([]);
      refusedClean(`v2-${name}`);
    }
  });

  it('[IMF-003] input record files whose sha256 differs from the R5 manifest\'s source files are refused with both hashes, before their records are read', async () => {
    await r5Dataset();
    const other = writeRecords('in2', GAMES().slice(1));
    const mine = sha(readFileSync(join(other, 'games-0001.jsonl.gz')));
    const r5Hash = JSON.parse(readFileSync(r5Manifest(), 'utf8')).source.sources[0].files[0].sha256 as string;
    expect(mine).not.toBe(r5Hash);
    const spy = { schemas: [] as unknown[], records: [] as string[] };
    const p = runImitationExtract(opts(other, 'v2', { featureSchema: 2, sameAs: join(dir, 'r5') }), deps(fakeExtractor({}, spy)));
    await expect(p).rejects.toBeInstanceOf(ImitationSameAsRefusal);
    await expect(p).rejects.toThrow(new RegExp(`games-0001\\.jsonl\\.gz.*${mine}.*${r5Hash}|games-0001\\.jsonl\\.gz.*${r5Hash}.*${mine}`, 's'));
    expect(spy.records).toEqual([]);
    refusedClean();
  });

  it('[IMF-003] a record file the R5 manifest lists but --in lacks is refused at the end, naming it; a manifest without source files skips the check', async () => {
    const inDir = await r5Dataset();
    const more = r5Copy('r5-more', (m) => m.source.sources[0].files.push({ name: 'games-0002.jsonl.gz', sha256: 'f'.repeat(64) }));
    await expect(runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: more }), deps())).rejects.toThrow(/games-0002\.jsonl\.gz/);
    refusedClean();
    const none = r5Copy('r5-none', (m) => (m.source.sources = []));
    const r = await runImitationExtract(opts(inDir, 'v2b', { featureSchema: 2, sameAs: none }), deps());
    expect(r.manifest.featureSchema).toBe(2);
  });

  it('[IMF-003] a manifest that is not an R5 dataset manifest (missing, not JSON, schema 2, no counts) is refused before anything is read or written', async () => {
    const inDir = await r5Dataset();
    const spy = { schemas: [] as unknown[], records: [] as string[] };
    const bads: [string, string | null, RegExp][] = [
      ['missing', null, /nowhere\.json/],
      ['text', 'not json', /not valid JSON|JSON/],
      ['schema2', JSON.stringify({ ...JSON.parse(readFileSync(r5Manifest(), 'utf8')), featureSchema: 2 }), /featureSchema 2.*R5|R5.*featureSchema 2/],
      ['nocounts', JSON.stringify({ featureSchema: 1 }), /counts/],
    ];
    for (const [name, body, re] of bads) {
      const p = body === null ? join(dir, 'nowhere.json') : join(dir, `${name}.json`);
      if (body !== null) writeFileSync(p, body);
      await expect(runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: p }), deps(fakeExtractor({}, spy))), name).rejects.toThrow(re);
    }
    await expect(runImitationExtract(opts(inDir, 'v2', { featureSchema: 2, sameAs: join(dir, 'in') }), deps(fakeExtractor({}, spy)))).rejects.toThrow(/manifest\.json/); // a directory that is not a dataset
    expect(spy.records).toEqual([]);
    expect(left('v2')).toEqual([]);
  });
});

describe('[IMF-003] the keys of the R5 dataset: streamed, verified, and the same word the writer encodes', () => {
  const OPTS = { teacher: { id: 'mcts2', paramsHash: 'h' }, seedPrefixes: ['r5trn'], engineCommit: 'e'.repeat(40), shardSamples: 9 };
  const sampleOf = (schema: 1 | 2, i: number): ImitationSample => makeSample({ scenario: S[i % 4]!, baseSeed: `r5trn-${i % 7}`, mirror: i % 3 === 0, turn: 1 + (i % 20), decisionIndex: i, attacker: i % 2 === 0, n: 2 + (i % 6), rnd: mulberry32(i + 5), featureSchema: schema });

  it('[IMF-003] for both schemas the keys read from the shards are decisionKeyOf of the samples written, in order, and agree with the decoded samples', async () => {
    for (const schema of [1, 2] as const) {
      const samples = Array.from({ length: 25 }, (_, i) => sampleOf(schema, i));
      await writeDataset(samples, join(dir, `d${schema}`), { ...OPTS, featureSchema: schema });
      const keys = [...readDecisionKeys(join(dir, `d${schema}`)).keys()];
      expect(keys).toEqual(samples.map((s) => decisionKeyOf(s, schema)));
      const decoded = [...readDataset(join(dir, `d${schema}`)).samples()];
      keys.forEach((k, i) => {
        expect(k.candidates).toBe(decoded[i]!.candidates.length);
        expect(k.chosen).toBe(decoded[i]!.chosen);
        expect(SPLIT_BYTE_NAMES[k.split]).toBe(decoded[i]!.split);
        expect(k.meta).toBe((decoded[i]!.meta.scenarioIndex | ((decoded[i]!.meta.seat ? 1 : 0) << 8) | ((decoded[i]!.meta.mirror ? 1 : 0) << 9) | (decoded[i]!.meta.turn << 16)) >>> 0);
      });
    }
  });

  it('[IMF-003] a corrupt or missing shard is refused naming it before any key is produced; a manifest of another feature schema is read as it names itself', async () => {
    await writeDataset(Array.from({ length: 25 }, (_, i) => sampleOf(1, i)), join(dir, 'd'), OPTS);
    const bytes = readFileSync(join(dir, 'd', 'shard-0001.bin'));
    bytes[5] = bytes[5]! ^ 0xff;
    writeFileSync(join(dir, 'd', 'shard-0001.bin'), bytes);
    expect(() => readDecisionKeys(join(dir, 'd'))).toThrow(/shard-0001\.bin.*sha256/);
    rmSync(join(dir, 'd', 'shard-0002.bin'));
    expect(() => readDecisionKeys(join(dir, 'd'))).toThrow(/shard-000[12]\.bin/);
    expect(() => readDecisionKeys(join(dir, 'nowhere'))).toThrow(/manifest\.json/);
  });
});

// ---------------------------------------------------------------------------------------------------- the command

function io(extractor: Extractor): CliIo & { out: string; err: string } {
  const o = {
    out: '',
    err: '',
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: { engine: () => ({ commit: PIN, dirty: false }), extractor },
  };
  return o;
}

const argv = (inDir: string, outName: string, extra: string[] = []): string[] => {
  configOf();
  return ['imitation-extract', '--in', inDir, '--out', join(dir, outName), '--config', join(dir, 'r5-imitation.json'), ...extra];
};

describe('[IMF-003] arena imitation-extract --feature-schema and --same-as', () => {
  it('[IMF-003] the usage text names both options, the values of the schema (default 1) and the exit code of a mismatch', () => {
    const text = USAGE.slice(USAGE.indexOf('arena imitation-extract'), USAGE.indexOf('arena imitation-cost'));
    expect(text).toContain('--feature-schema 1|2');
    expect(text).toMatch(/default 1/);
    expect(text).toContain('--same-as <r5 dataset dir | manifest.json>');
    expect(text).toMatch(/sample by sample/);
    expect(text).toMatch(/first (sample|difference)/);
    expect(text).toContain('same-as-diff.json');
    expect(text).toMatch(/sha256 of the input record files/);
    expect(text).toMatch(/exit code 2/);
  });

  it('[IMF-003] --feature-schema 2 --same-as <R5 manifest> writes the schema 2 dataset, prints the schema and the R5 hash, exit 0', async () => {
    const inDir = await r5Dataset();
    const c = io(fakeExtractor());
    expect(await main(argv(inDir, 'v2', ['--feature-schema', '2', '--same-as', r5Manifest()]), c)).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'v2', 'manifest.json'), 'utf8')).featureSchema).toBe(2);
    expect(c.out).toContain(sha(readFileSync(r5Manifest())));
    expect(c.out).toMatch(/feature schema 2/);
  });

  it('[IMF-003] no --feature-schema is schema 1 (R5 reproduces), and --feature-schema 2 without --same-as is allowed', async () => {
    const inDir = writeRecords('in', GAMES());
    expect(await main(argv(inDir, 'a'), io(fakeExtractor()))).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'a', 'manifest.json'), 'utf8')).featureSchema).toBe(1);
    expect(await main(argv(inDir, 'b', ['--feature-schema', '2']), io(fakeExtractor()))).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'b', 'manifest.json'), 'utf8')).featureSchema).toBe(2);
  });

  it('[IMF-003] a --feature-schema that is not 1 or 2 is a usage error (exit 2), nothing written', async () => {
    const inDir = writeRecords('in', GAMES());
    for (const bad of ['0', '3', 'two', '']) {
      const c = io(fakeExtractor());
      expect(await main(argv(inDir, 'x', ['--feature-schema', bad]), c), bad).toBe(2);
      expect(c.err).toMatch(/--feature-schema/);
    }
    expect(existsSync(join(dir, 'x'))).toBe(false);
  });

  it('[IMF-003] a count mismatch with the R5 manifest is exit 2 with the counts of both on stderr and no manifest', async () => {
    const inDir = await r5Dataset();
    const last = GAMES()[GAMES().length - 1]!;
    const c = io(fakeExtractor({ samples: (schema, r) => (schema === 2 && isGame(r, last) ? 2 : 3) }));
    expect(await main(argv(inDir, 'v2', ['--feature-schema', '2', '--same-as', join(dir, 'r5')]), c)).toBe(2);
    expect(c.err).toMatch(/this extraction ended after 107 samples, the R5 dataset holds 108/);
    expect(c.out).not.toMatch(/wrote /);
    refusedClean();
  });

  it('[IMF-003] a permuted chosen index is exit 2 naming the sample, and the dataset directory is accepted as --same-as', async () => {
    const inDir = await r5Dataset();
    const target = GAMES()[7]!;
    const c = io(fakeExtractor({ tweak: (schema, r, i, s) => (schema === 2 && isGame(r, target) && i === 1 ? { ...s, chosen: (s.chosen + 1) % s.candidates.length } : s) }));
    expect(await main(argv(inDir, 'v2', ['--feature-schema', '2', '--same-as', join(dir, 'r5')]), c)).toBe(2);
    expect(c.err).toMatch(/sample #22 /);
    expect(c.err).toMatch(/chosen: this extraction \d+, the R5 dataset \d+/);
    refusedClean();
  });

  it('[IMF-003] an unreadable --same-as is a usage error (exit 2)', async () => {
    const inDir = writeRecords('in', GAMES());
    const c = io(fakeExtractor());
    expect(await main(argv(inDir, 'v2', ['--same-as', join(dir, 'nowhere.json')]), c)).toBe(2);
    expect(c.err).toMatch(/nowhere\.json/);
    expect(existsSync(join(dir, 'v2'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------- the real extractor

describe('[IMF-003] the real extractor of the fork on a real game: schema 2 re-extraction of a stored record', () => {
  it('plays one game, extracts it with schema 1 and with schema 2 --same-as the first: equal counts, the same decisions sample for sample, vectors of the schema sizes, byte-identical rerun', async () => {
    const teacher = { id: 'heuristic2-t0', spec: 'heuristic2-t0', reason: 'test: a cheap teacher', source: 'test' };
    const config = configOf(teacher);
    const plan = buildImitationPlan({ prefix: 'r5trn', teacher, seedsPerScenario: 1 });
    const task = plan.games.find((g) => g.scenarioId === 'sk-s7' && !g.mirror && g.bots['am'] === 'heuristic2-t0')!;
    const manifest: RunManifest = {
      id: newRunId(),
      command: 'pnpm arena imitation-play (test)',
      argv: [],
      cwd: dir,
      params: { mode: 'imitation-play' },
      startedAt: '2026-11-26T09:00:00.000Z',
      env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 1, node: 'v24', gpu: null },
      git: { commit: 'a'.repeat(40), branch: 'b', dirty: false, diffHash: null },
      engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
      diffFile: null,
    };
    const record = await playGame(task, { run: toRunRef(manifest), record: 'actions', maxSteps: 3000 });
    const inDir = writeRecords('real', [record]);
    const base = { inDir, config };
    const one = await runImitationExtract({ ...base, outDir: join(dir, 'a') }, { engine: { commit: PIN, dirty: false } });
    const two = await runImitationExtract({ ...base, outDir: join(dir, 'b'), featureSchema: 2, sameAs: join(dir, 'a') }, { engine: { commit: PIN, dirty: false } });
    await runImitationExtract({ ...base, outDir: join(dir, 'c'), featureSchema: 2, sameAs: join(dir, 'a') }, { engine: { commit: PIN, dirty: false } });
    expect(one.manifest.featureSchema).toBe(1);
    expect(two.manifest.featureSchema).toBe(2);
    expect(two.manifest.counts).toEqual(one.manifest.counts);
    expect(two.manifest.source.forced).toBe(one.manifest.source.forced);
    const a = [...readDataset(join(dir, 'a')).samples()];
    const b = [...readDataset(join(dir, 'b')).samples()];
    expect(a.length).toBeGreaterThan(20);
    expect(b).toHaveLength(a.length);
    a.forEach((s, i) => {
      expect(b[i]!.chosen).toBe(s.chosen);
      expect(b[i]!.meta).toEqual(s.meta);
      expect(b[i]!.split).toBe(s.split);
      expect(b[i]!.candidates.map((c) => c.typeIndex)).toEqual(s.candidates.map((c) => c.typeIndex));
      expect(b[i]!.context).toHaveLength(FEATURE_LISTS[2].contextNames.length);
      expect(s.context).toHaveLength(FEATURE_LISTS[1].contextNames.length);
      for (const c of b[i]!.candidates) expect(c.numeric).toHaveLength(FEATURE_LISTS[2].candidateNames.length);
    });
    for (const n of readdirSync(join(dir, 'b'))) expect(readFileSync(join(dir, 'b', n)).equals(readFileSync(join(dir, 'c', n))), n).toBe(true);
  }, 240_000);
});
