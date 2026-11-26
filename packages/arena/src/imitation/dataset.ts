import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ACTION_TYPES, FEATURE_LISTS, isFeatureSchemaId, type FeatureSchemaId } from '@asl/bots';
import { GATE_SCENARIOS as SEARCH_SCENARIOS } from '../search/gate';
import { fnv1a32 } from '../value/split';
import { checkSampleShape, DatasetError } from './sample';
import type { ExtractSummary, ImitationSample } from './sample';

export { DatasetError } from './sample';

// The 14 `SEARCH_SCENARIOS` come from the arena's copy (`GATE_SCENARIOS`, the same order as the fork's `search/scenarios.ts`): `@asl/bots` does not export the list, and
// the order is the scenario index of the metadata word. A test compares it with the fork's list.

/**
 * The imitation dataset (R5, IMD-004; feature schemas 1 and 2, IMF-002/IMF-003): shards of flat little-endian binary files plus `manifest.json`, the only interface between the
 * TypeScript side and the Python trainer. Layout of one sample (C = number of context features, K = number of candidate numeric
 * features, n = candidate count; offsets in bytes from the start of the sample; every number is little-endian):
 *
 *     0                         n          uint32
 *     4                         context    float32 x C
 *     4 + 4C + i * (2 + 4K)     candidate i (0 <= i < n): typeIndex uint16, then numeric float32 x K at +2
 *     chosenAt = 4 + 4C + n * (2 + 4K)
 *     chosenAt                  chosen     uint32 (index into the n candidates)
 *     chosenAt + 4              meta       uint32, bit layout `META_LAYOUT`
 *     chosenAt + 8              split      uint8 (0 train, 1 validation, 2 test)
 *     size = chosenAt + 9 = 13 + 4C + n * (2 + 4K)
 *
 * Samples follow each other with no padding and no header, so a shard is a plain concatenation (its sample count and byte length are in the
 * manifest); the length of a sample is known from its first 4 bytes, which lets a reader skip the samples of the splits it does not want.
 * The float32 values are NOT aligned (the uint16 type index breaks 4-byte alignment): decode with byte offsets, not typed-array views.
 */

/** The three splits; the index is the per-sample split byte. */
export const SPLIT_NAMES = ['train', 'validation', 'test'] as const;
export type SplitName = (typeof SPLIT_NAMES)[number];

/** The cluster split modulus: `fnv1a32(scenario + '|' + baseSeed) % 10`, 0 is test, 1 is validation, 2..9 train. */
export const SPLIT_MODULUS = 10;

export function clusterSplit(scenario: string, baseSeed: string): SplitName {
  const r = fnv1a32(`${scenario}|${baseSeed}`) % SPLIT_MODULUS;
  return r === 0 ? 'test' : r === 1 ? 'validation' : 'train';
}

/**
 * The bit layout of the uint32 metadata word (bit 0 is the least significant). Widths cannot overflow because the writer refuses
 * values that do not fit: scenario index <= 255 (there are 14), turn <= 255. Every bit not named is zero.
 */
export const META_LAYOUT = {
  type: 'uint32le',
  fields: {
    scenario: { shift: 0, bits: 8 },
    seat: { shift: 8, bits: 1 },
    mirror: { shift: 9, bits: 1 },
    turn: { shift: 16, bits: 8 },
  },
  notes: {
    scenario: 'index of the scenario id in the manifest `scenarios` list (the order of SEARCH_SCENARIOS)',
    seat: '1 when the acting side is the scenario attacker (the sideIsScenarioAttacker context flag), else 0',
    mirror: '1 for the mirrored variant of the game',
    turn: 'game turn of the decision',
  },
  reserved: 'bits 10..15 and 24..31 are zero',
} as const;

const SAMPLE_LAYOUT = {
  byteOrder: 'little-endian',
  record: [
    'n: uint32 (candidate count)',
    'context: float32 x contextFeatureNames.length',
    'n x candidate: typeIndex uint16, then numeric float32 x candidateFeatureNames.length',
    'chosen: uint32 (index into the n candidates)',
    'meta: uint32 (see metaLayout)',
    'split: uint8 (0 train, 1 validation, 2 test)',
  ],
  sampleBytes: '13 + 4 * contextFeatureNames.length + n * (2 + 4 * candidateFeatureNames.length)',
} as const;

const SPLIT_RULE = {
  text: "fnv1a32(scenario + '|' + baseSeed) % 10: 0 is test, 1 is validation, 2..9 is train (both mirrors of a seed and every turn of a game share a cluster)",
  hash: 'fnv1a32 (FNV-1a, 32 bit, over the UTF-8 bytes)',
  modulus: SPLIT_MODULUS,
  mapping: { test: [0], validation: [1], train: [2, 3, 4, 5, 6, 7, 8, 9] },
  splitByte: { train: 0, validation: 1, test: 2 },
} as const;

export const DATASET_SCHEMA = 1;
export const DEFAULT_SHARD_SAMPLES = 20000;
const SHARD_FILE = /^shard-\d{4,}\.bin$/;
const MAX_SCENARIO = 255;
const MAX_TURN = 255;

/** The feature schemas of the dataset, as named in a message. */
const SCHEMAS_READ = '1 and 2';

/** What one feature schema fixes in the layout: C context floats, K candidate floats and the index of the seat flag in the context. */
interface Sizes {
  schema: FeatureSchemaId;
  contextNames: readonly string[];
  candidateNames: readonly string[];
  C: number;
  K: number;
  seatFlag: number;
}

function sizesOf(schema: unknown): Sizes {
  if (!isFeatureSchemaId(schema)) throw new DatasetError(`feature schema ${JSON.stringify(schema)} is unknown: the dataset tools know feature schemas ${SCHEMAS_READ}`);
  const lists = FEATURE_LISTS[schema];
  return { schema, contextNames: lists.contextNames, candidateNames: lists.candidateNames, C: lists.contextNames.length, K: lists.candidateNames.length, seatFlag: lists.contextNames.indexOf('sideIsScenarioAttacker') };
}

export interface Count {
  samples: number;
  candidates: number;
}

export interface ShardInfo {
  file: string;
  samples: number;
  bytes: number;
  sha256: string;
}

export interface Manifest {
  schema: number;
  featureSchema: number;
  actionTypes: string[];
  contextFeatureNames: string[];
  candidateFeatureNames: string[];
  scenarios: string[];
  counts: {
    samples: number;
    candidates: number;
    perSplit: Record<SplitName, Count>;
    perScenario: Record<string, Count>;
    perSplitScenario: Record<SplitName, Record<string, Count>>;
  };
  shards: ShardInfo[];
  teacher: { id: string; paramsHash: string };
  teacherSeen: { id: string; paramsHash: string | null; games: number }[];
  seedPrefixes: string[];
  splitRule: typeof SPLIT_RULE;
  engineCommit: string;
  metaLayout: typeof META_LAYOUT;
  sampleLayout: typeof SAMPLE_LAYOUT;
  source: {
    extractions: number;
    games: number;
    used: number;
    samples: number;
    forced: number;
    excluded: Record<string, number>;
    sources: unknown[];
  };
}

export interface WriteOptions {
  /** Samples per shard (default 20000). */
  shardSamples?: number;
  /** The teacher the samples were extracted for (`teacher: { id, paramsHash }` of the manifest). */
  teacher: { id: string; paramsHash: string };
  /** The seed prefixes the games were played under (e.g. `['r5trn']`). */
  seedPrefixes: string[];
  /** The feature schema of the vectors (default 1, the R5 dataset): its name lists give the sizes of the records and go into the manifest. */
  featureSchema?: FeatureSchemaId;
  /** The engine pin (the submodule commit) the features were computed with. */
  engineCommit: string;
  /** The summary JSON of every extraction the samples come from: the manifest prints their `teacherSeen` pairs and source counts. */
  summaries?: readonly ExtractSummary[];
  /**
   * Called with the finished manifest (counts, source) before it is written; a throw stops the write: the shards written so far are removed and no
   * manifest is left (IMF-003: the comparison with the R5 manifest).
   */
  verify?: (manifest: Manifest) => void;
}

const zeroCount = (): Count => ({ samples: 0, candidates: 0 });
const emptyByScenario = (): Record<string, Count> => Object.fromEntries(SEARCH_SCENARIOS.map((s) => [s, zeroCount()]));

/** The uint32 metadata word of a decision (layout `META_LAYOUT`). */
function metaWord(scenario: number, seat: number, mirror: boolean, turn: number): number {
  const f = META_LAYOUT.fields;
  return ((scenario << f.scenario.shift) | (seat << f.seat.shift) | ((mirror ? 1 : 0) << f.mirror.shift) | (turn << f.turn.shift)) >>> 0;
}

/** What a decision is, apart from its vectors: the candidate count, the recorded action index, the metadata word and the split byte (IMF-003: the R5 dataset and the re-extraction must agree on every sample). */
export interface DecisionKey {
  candidates: number;
  chosen: number;
  meta: number;
  split: number;
}

/** The key of a sample as the writer encodes it (the same `metaWord` and split rule; no range checks: the writer makes those). */
export function decisionKeyOf(raw: ImitationSample, schema: FeatureSchemaId = 1): DecisionKey {
  const z = sizesOf(schema);
  const m = raw.meta;
  return { candidates: raw.candidates.length, chosen: raw.chosen, meta: metaWord(SEARCH_SCENARIOS.indexOf(m.scenario), raw.context[z.seatFlag] === 1 ? 1 : 0, m.mirror, m.turn), split: SPLIT_NAMES.indexOf(clusterSplit(m.scenario, m.baseSeed)) };
}

/** The fields of a metadata word, for a message. */
export function describeMetaWord(word: number): string {
  const f = META_LAYOUT.fields;
  const sc = (word >>> f.scenario.shift) & 0xff;
  return `0x${word.toString(16).padStart(8, '0')} (scenario ${sc} ${SEARCH_SCENARIOS[sc] ?? '?'}, seat ${(word >>> f.seat.shift) & 1}, mirror ${(word >>> f.mirror.shift) & 1}, turn ${(word >>> f.turn.shift) & 0xff})`;
}

/** Encodes one sample (layout at the top of the file), refusing what does not fit the format. `at` names the sample in errors. */
function encodeSample(raw: ImitationSample, at: string, z: Sizes): { bytes: Buffer; split: SplitName; scenario: string; candidates: number } {
  const s = checkSampleShape(raw, at);
  const n = s.candidates.length;
  if (n < 1) throw new DatasetError(`${at}: candidates is empty`);
  const { C, K } = z;
  if (s.context.length !== C) throw new DatasetError(`${at}: context has ${s.context.length} entries, expected ${C} (feature schema ${z.schema})`);
  if (!Number.isInteger(s.chosen) || s.chosen < 0 || s.chosen >= n) throw new DatasetError(`${at}: chosen ${s.chosen} is not an index of the ${n} candidates`);
  const scenario = SEARCH_SCENARIOS.indexOf(s.meta.scenario);
  if (scenario < 0 || scenario > MAX_SCENARIO) throw new DatasetError(`${at}: scenario "${s.meta.scenario}" is not one of the 14 SEARCH_SCENARIOS`);
  if (!Number.isInteger(s.meta.turn) || s.meta.turn < 0 || s.meta.turn > MAX_TURN) throw new DatasetError(`${at}: turn ${s.meta.turn} is outside 0..${MAX_TURN} (the metadata word holds 8 bits)`);
  const seat = s.context[z.seatFlag];
  if (seat !== 0 && seat !== 1) throw new DatasetError(`${at}: context sideIsScenarioAttacker is ${String(seat)}, expected 0 or 1`);
  const split = clusterSplit(s.meta.scenario, s.meta.baseSeed);

  const size = 13 + 4 * C + n * (2 + 4 * K);
  const buf = Buffer.alloc(size);
  let p = 0;
  buf.writeUInt32LE(n, p);
  p += 4;
  const put = (v: number, what: string): void => {
    const f = Math.fround(v);
    if (!Number.isFinite(f)) throw new DatasetError(`${at}: ${what} ${v} is not finite as a float32`);
    buf.writeFloatLE(f, p);
    p += 4;
  };
  s.context.forEach((v, i) => put(v, `context[${i}]`));
  s.candidates.forEach((c, i) => {
    if (!Number.isInteger(c.typeIndex) || c.typeIndex < 0 || c.typeIndex >= ACTION_TYPES.length) throw new DatasetError(`${at}: candidates[${i}].typeIndex ${c.typeIndex} is outside 0..${ACTION_TYPES.length - 1}`);
    if (c.numeric.length !== K) throw new DatasetError(`${at}: candidates[${i}].numeric has ${c.numeric.length} entries, expected ${K} (feature schema ${z.schema})`);
    buf.writeUInt16LE(c.typeIndex, p);
    p += 2;
    c.numeric.forEach((v, j) => put(v, `candidates[${i}].numeric[${j}]`));
  });
  buf.writeUInt32LE(s.chosen, p);
  p += 4;
  buf.writeUInt32LE(metaWord(scenario, seat, s.meta.mirror, s.meta.turn), p);
  p += 4;
  buf.writeUInt8(SPLIT_NAMES.indexOf(split), p);
  return { bytes: buf, split, scenario: s.meta.scenario, candidates: n };
}

function mergeSummaries(summaries: readonly ExtractSummary[]): Pick<Manifest, 'teacherSeen' | 'source'> {
  const pairs = new Map<string, { id: string; paramsHash: string | null; games: number }>();
  const source: Manifest['source'] = { extractions: summaries.length, games: 0, used: 0, samples: 0, forced: 0, excluded: {}, sources: [] };
  for (const sm of summaries) {
    for (const t of sm.teacherSeen) {
      const k = `${t.id}\u0000${t.paramsHash ?? ''}`;
      const p = pairs.get(k) ?? { id: t.id, paramsHash: t.paramsHash, games: 0 };
      p.games += t.games;
      pairs.set(k, p);
    }
    const t = sm.counts.total;
    source.games += t.games;
    source.used += t.used;
    source.samples += t.samples;
    source.forced += t.forced;
    for (const [reason, count] of Object.entries(t.excluded)) source.excluded[reason] = (source.excluded[reason] ?? 0) + count;
    source.sources.push(sm.source);
  }
  source.excluded = Object.fromEntries(Object.entries(source.excluded).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const teacherSeen = [...pairs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
  return { teacherSeen, source };
}

/**
 * Writes `samples` (in the order given) as shards `shard-0000.bin`, ... of at most `shardSamples` samples and `manifest.json` into `outDir`
 * and returns the manifest. Deterministic: the same samples and options give byte-identical files (the manifest holds no timestamp and
 * no path). Refuses an `outDir` that already holds a dataset, a sample that does not fit the format (naming it) and an empty input; on
 * a refusal the files written so far are removed.
 */
export async function writeDataset(samples: Iterable<ImitationSample> | AsyncIterable<ImitationSample>, outDir: string, options: WriteOptions): Promise<Manifest> {
  const shardSamples = options.shardSamples ?? DEFAULT_SHARD_SAMPLES;
  if (!Number.isInteger(shardSamples) || shardSamples < 1) throw new DatasetError(`shardSamples must be a whole number of at least 1, got ${shardSamples}`);
  if (options.seedPrefixes.length === 0 || options.seedPrefixes.some((p) => typeof p !== 'string' || p === '')) throw new DatasetError('seedPrefixes must be a non-empty list of non-empty strings');
  if (options.engineCommit === '') throw new DatasetError('engineCommit must not be empty');
  const z = sizesOf(options.featureSchema ?? 1);
  mkdirSync(outDir, { recursive: true });
  if (readdirSync(outDir).some((f) => f === 'manifest.json' || SHARD_FILE.test(f))) throw new DatasetError(`${outDir} already holds a dataset; refusing to overwrite it`);

  const shards: ShardInfo[] = [];
  const perSplit: Record<SplitName, Count> = { train: zeroCount(), validation: zeroCount(), test: zeroCount() };
  const perScenario = emptyByScenario();
  const perSplitScenario: Record<SplitName, Record<string, Count>> = { train: emptyByScenario(), validation: emptyByScenario(), test: emptyByScenario() };
  const total = zeroCount();
  let chunks: Buffer[] = [];
  let inShard = 0;
  const flush = (): void => {
    if (inShard === 0) return;
    const bytes = Buffer.concat(chunks);
    const file = `shard-${String(shards.length).padStart(4, '0')}.bin`;
    writeFileSync(join(outDir, file), bytes);
    shards.push({ file, samples: inShard, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    chunks = [];
    inShard = 0;
  };
  try {
    let index = 0;
    for await (const raw of samples) {
      const m = (raw as Partial<ImitationSample> | null)?.meta;
      const e = encodeSample(raw, `sample #${index}${m ? ` (${String(m.scenario)}, seed ${String(m.seed)}, decision ${String(m.decisionIndex)})` : ''}`, z);
      index++;
      chunks.push(e.bytes);
      inShard++;
      for (const c of [total, perSplit[e.split], perScenario[e.scenario]!, perSplitScenario[e.split][e.scenario]!]) {
        c.samples++;
        c.candidates += e.candidates;
      }
      if (inShard === shardSamples) flush();
    }
    flush();
    if (total.samples === 0) throw new DatasetError('no samples to write');
    const manifest: Manifest = {
      schema: DATASET_SCHEMA,
      featureSchema: z.schema,
      actionTypes: [...ACTION_TYPES],
      contextFeatureNames: [...z.contextNames],
      candidateFeatureNames: [...z.candidateNames],
      scenarios: [...SEARCH_SCENARIOS],
      counts: { samples: total.samples, candidates: total.candidates, perSplit, perScenario, perSplitScenario },
      shards,
      teacher: { id: options.teacher.id, paramsHash: options.teacher.paramsHash },
      ...mergeSummaries(options.summaries ?? []),
      seedPrefixes: [...options.seedPrefixes],
      splitRule: SPLIT_RULE,
      engineCommit: options.engineCommit,
      metaLayout: META_LAYOUT,
      sampleLayout: SAMPLE_LAYOUT,
    };
    const ordered = orderManifest(manifest);
    options.verify?.(JSON.parse(JSON.stringify(ordered)) as Manifest);
    writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(ordered, null, 2) + '\n');
    return JSON.parse(JSON.stringify(ordered)) as Manifest;
  } catch (e) {
    for (const s of shards) rmSync(join(outDir, s.file), { force: true });
    rmSync(join(outDir, 'manifest.json'), { force: true });
    throw e;
  }
}

const MANIFEST_KEYS = ['schema', 'featureSchema', 'actionTypes', 'contextFeatureNames', 'candidateFeatureNames', 'scenarios', 'counts', 'shards', 'teacher', 'teacherSeen', 'seedPrefixes', 'splitRule', 'engineCommit', 'metaLayout', 'sampleLayout', 'source'] as const;
const orderManifest = (m: Manifest): Manifest => Object.fromEntries(MANIFEST_KEYS.map((k) => [k, m[k]])) as unknown as Manifest;

// ------------------------------------------------------------------------------------------------------------------ reader

/** One decoded sample: float32 values as numbers, the metadata word unpacked, the split. */
export interface DecodedSample {
  context: number[];
  candidates: { typeIndex: number; numeric: number[] }[];
  chosen: number;
  meta: { scenarioIndex: number; scenario: string; /** True when the acting side is the scenario attacker. */ seat: boolean; mirror: boolean; turn: number };
  split: SplitName;
}

export interface ReadOptions {
  /** Only these splits are decoded (default: all three). The others are skipped by length, never materialised. */
  splits?: readonly SplitName[];
  /** Called for every sample that is decoded (not for skipped ones); tests use it to see what a reader materialises. */
  onDecode?: (split: SplitName) => void;
}

export interface DatasetReader {
  manifest: Manifest;
  /** Decodes the requested splits lazily, in file order. Every shard is verified again against its sha256 before it is decoded. */
  samples(): Generator<DecodedSample>;
}

const sha256Of = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

function checkShard(dir: string, s: ShardInfo): Buffer {
  const p = join(dir, s.file);
  if (!existsSync(p)) throw new DatasetError(`${dir}: shard ${s.file} is missing`);
  const b = readFileSync(p);
  if (b.length !== s.bytes) throw new DatasetError(`${dir}: shard ${s.file} has ${b.length} bytes, the manifest says ${s.bytes} (truncated or changed)`);
  const h = sha256Of(b);
  if (h !== s.sha256) throw new DatasetError(`${dir}: shard ${s.file} sha256 mismatch (manifest ${s.sha256}, file ${h})`);
  return b;
}

function checkManifest(dir: string, raw: unknown): Manifest {
  const bad = (msg: string): never => {
    throw new DatasetError(`${dir}/manifest.json: ${msg}`);
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('not a JSON object');
  const m = raw as Record<string, unknown>;
  if (m['schema'] !== DATASET_SCHEMA) bad(`schema is ${String(m['schema'])}, this reader reads schema ${DATASET_SCHEMA}`);
  const named = m['featureSchema'];
  if (!isFeatureSchemaId(named)) bad(`featureSchema is ${JSON.stringify(named) ?? 'missing'}, this reader reads feature schemas ${SCHEMAS_READ}`);
  // the lists of the schema the manifest names are the code's for that schema (the sizes of the records come from them)
  const z = sizesOf(named);
  const same: [string, unknown][] = [
    ['actionTypes', [...ACTION_TYPES]],
    ['contextFeatureNames', [...z.contextNames]],
    ['candidateFeatureNames', [...z.candidateNames]],
    ['scenarios', [...SEARCH_SCENARIOS]],
    ['metaLayout', JSON.parse(JSON.stringify(META_LAYOUT))],
    ['sampleLayout', JSON.parse(JSON.stringify(SAMPLE_LAYOUT))],
  ];
  for (const [k, want] of same) if (!isDeepStrictEqual(m[k], want)) bad(`${k} differs from the code's (the dataset was written for another vocabulary, feature set or layout)`);
  const shards = m['shards'];
  if (!Array.isArray(shards) || shards.length === 0) return bad('shards is not a non-empty list');
  shards.forEach((s, i) => {
    const o = s as Partial<ShardInfo> | null;
    if (typeof o !== 'object' || o === null || typeof o.file !== 'string' || !SHARD_FILE.test(o.file)) bad(`shards[${i}].file is not a shard file name`);
    if (!Number.isInteger(o!.samples) || (o!.samples as number) < 1 || !Number.isInteger(o!.bytes) || (o!.bytes as number) < 1) bad(`shards[${i}] has no valid samples and bytes`);
    if (typeof o!.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(o!.sha256)) bad(`shards[${i}].sha256 is not a sha256`);
  });
  const counts = m['counts'] as { samples?: unknown } | undefined;
  const sum = (shards as ShardInfo[]).reduce((a, s) => a + s.samples, 0);
  if (counts?.samples !== sum) bad(`counts.samples is ${String(counts?.samples)}, the shards hold ${sum}`);
  return m as unknown as Manifest;
}

/**
 * Opens a dataset: reads the manifest, refuses it when its schema is not 1, its feature schema is not 1 or 2, or its vocabulary, feature names (those of
 * the feature schema it names), scenario list or layout differ from the code's, and verifies EVERY shard (present, byte length, sha256) before anything is decoded; the refusal names the shard. The returned reader
 * decodes lazily and only the requested splits.
 */
export function readDataset(dir: string, options: ReadOptions = {}): DatasetReader {
  const mp = join(dir, 'manifest.json');
  if (!existsSync(mp)) throw new DatasetError(`${dir}: no manifest.json`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(mp, 'utf8'));
  } catch (e) {
    throw new DatasetError(`${mp}: not valid JSON (${(e as Error).message})`);
  }
  const manifest = checkManifest(dir, parsed);
  const wanted = new Set<number>();
  for (const s of options.splits ?? SPLIT_NAMES) {
    const i = SPLIT_NAMES.indexOf(s);
    if (i < 0) throw new DatasetError(`unknown split "${String(s)}", expected ${SPLIT_NAMES.join(', ')}`);
    wanted.add(i);
  }
  for (const s of manifest.shards) checkShard(dir, s);
  return {
    manifest,
    *samples(): Generator<DecodedSample> {
      const z = sizesOf(manifest.featureSchema);
      for (const info of manifest.shards) yield* decodeShard(checkShard(dir, info), info, wanted, options.onDecode, z);
    },
  };
}

function* decodeShard(buf: Buffer, info: ShardInfo, wanted: ReadonlySet<number>, onDecode: ReadOptions['onDecode'], z: Sizes): Generator<DecodedSample> {
  const { C, K } = z;
  const bad = (k: number, msg: string): never => {
    throw new DatasetError(`shard ${info.file}: sample ${k}: ${msg}`);
  };
  let pos = 0;
  let k = 0;
  while (pos < buf.length) {
    if (pos + 4 > buf.length) bad(k, 'cut off before its candidate count');
    const n = buf.readUInt32LE(pos);
    const size = 13 + 4 * C + n * (2 + 4 * K);
    if (n < 1 || pos + size > buf.length) bad(k, `candidate count ${n} does not fit the shard`);
    const splitByte = buf.readUInt8(pos + size - 1);
    if (splitByte >= SPLIT_NAMES.length) bad(k, `split byte ${splitByte} is not 0, 1 or 2`);
    if (wanted.has(splitByte)) {
      let p = pos + 4;
      const context: number[] = new Array<number>(C);
      for (let i = 0; i < C; i++, p += 4) context[i] = buf.readFloatLE(p);
      const candidates: DecodedSample['candidates'] = [];
      for (let c = 0; c < n; c++) {
        const typeIndex = buf.readUInt16LE(p);
        p += 2;
        const numeric: number[] = new Array<number>(K);
        for (let i = 0; i < K; i++, p += 4) numeric[i] = buf.readFloatLE(p);
        candidates.push({ typeIndex, numeric });
      }
      const chosen = buf.readUInt32LE(p);
      if (chosen >= n) bad(k, `chosen ${chosen} is not an index of the ${n} candidates`);
      const word = buf.readUInt32LE(p + 4);
      const f = META_LAYOUT.fields;
      const scenarioIndex = (word >>> f.scenario.shift) & 0xff;
      const turn = (word >>> f.turn.shift) & 0xff;
      if (scenarioIndex >= SEARCH_SCENARIOS.length) bad(k, `scenario index ${scenarioIndex} is not one of the ${SEARCH_SCENARIOS.length} scenarios`);
      if ((word & 0xfc00) !== 0 || word >>> 24 !== 0) bad(k, 'reserved bits of the metadata word are set');
      const split = SPLIT_NAMES[splitByte]!;
      onDecode?.(split);
      yield { context, candidates, chosen, meta: { scenarioIndex, scenario: SEARCH_SCENARIOS[scenarioIndex]!, seat: ((word >>> f.seat.shift) & 1) === 1, mirror: ((word >>> f.mirror.shift) & 1) === 1, turn }, split };
    }
    pos += size;
    k++;
  }
  if (k !== info.samples) throw new DatasetError(`shard ${info.file}: holds ${k} samples, the manifest says ${info.samples}`);
}

export interface DecisionKeyReader {
  manifest: Manifest;
  /** The key of every sample in file order, shard by shard (one shard in memory at a time); no vector is decoded. */
  keys(): Generator<DecisionKey>;
}

/**
 * Opens a dataset for the comparison of IMF-003: the same manifest checks and the same verification of EVERY shard (present, byte length, sha256) as `readDataset`,
 * then streams the candidate count, chosen index, metadata word and split byte of every sample without decoding its vectors.
 */
export function readDecisionKeys(dir: string): DecisionKeyReader {
  const mp = join(dir, 'manifest.json');
  if (!existsSync(mp)) throw new DatasetError(`${dir}: no manifest.json`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(mp, 'utf8'));
  } catch (e) {
    throw new DatasetError(`${mp}: not valid JSON (${(e as Error).message})`);
  }
  const manifest = checkManifest(dir, parsed);
  for (const s of manifest.shards) checkShard(dir, s);
  const z = sizesOf(manifest.featureSchema);
  return {
    manifest,
    *keys(): Generator<DecisionKey> {
      for (const info of manifest.shards) {
        const buf = checkShard(dir, info);
        let pos = 0;
        let k = 0;
        while (pos < buf.length) {
          const n = pos + 4 <= buf.length ? buf.readUInt32LE(pos) : 0;
          const size = 13 + 4 * z.C + n * (2 + 4 * z.K);
          if (n < 1 || pos + size > buf.length) throw new DatasetError(`shard ${info.file}: sample ${k}: candidate count ${n} does not fit the shard`);
          const at = pos + 4 + 4 * z.C + n * (2 + 4 * z.K);
          const split = buf.readUInt8(pos + size - 1);
          if (split >= SPLIT_NAMES.length) throw new DatasetError(`shard ${info.file}: sample ${k}: split byte ${split} is not 0, 1 or 2`);
          yield { candidates: n, chosen: buf.readUInt32LE(at), meta: buf.readUInt32LE(at + 4), split };
          pos += size;
          k++;
        }
      }
    },
  };
}

// ------------------------------------------------------------------------------------------------------------------ checksums

export interface DatasetChecksums {
  samples: number;
  candidates: number;
  perSplit: Record<SplitName, number>;
  valueChecksum: string;
  chosenChecksum: number;
}

/**
 * The cross-language checksums of a dataset (the `expected.json` of the fixture, the Python reader must reproduce them). Samples are taken in
 * file order (shard 0 first, every split).
 *  - `valueChecksum`: ONE float64 accumulator, added to strictly one value at a time from left to right (no pairwise or compensated summation, no
 *    reordering): per sample the C context values in order, then per candidate its K numeric values in order; plus (added at the end) the integer sum
 *    of every candidate's type index. The result is printed as a string with 17 significant digits (`toPrecision(17)`).
 *  - `chosenChecksum`: the sum over samples of `(sampleIndex + 1) * chosen`, `sampleIndex` counting from 0 over the whole dataset.
 */
export function datasetChecksums(reader: DatasetReader): DatasetChecksums {
  const perSplit: Record<SplitName, number> = { train: 0, validation: 0, test: 0 };
  let samples = 0;
  let candidates = 0;
  let acc = 0;
  let typeSum = 0;
  let chosenChecksum = 0;
  for (const s of reader.samples()) {
    for (const v of s.context) acc += v;
    for (const c of s.candidates) {
      typeSum += c.typeIndex;
      for (const v of c.numeric) acc += v;
    }
    chosenChecksum += (samples + 1) * s.chosen;
    candidates += s.candidates.length;
    perSplit[s.split]++;
    samples++;
  }
  return { samples, candidates, perSplit, valueChecksum: (acc + typeSum).toPrecision(17), chosenChecksum };
}
