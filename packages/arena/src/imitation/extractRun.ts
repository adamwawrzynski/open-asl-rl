import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fingerprintOf } from '../play';
import { gameFiles } from '../record';
import { assertImitationPrefix, IMITATION_COMMAND_PREFIX } from '../seedPrefixes';
import { GATE_SCENARIOS } from '../search/gate';
import type { DecisionOutput, DecisionRecord, ExtractOptions } from '../../../../vendor/open-asl/packages/bots/eval/decision-extract';
import type { ImitationConfig } from './config';
import { isFeatureSchemaId, type FeatureSchemaId } from '@asl/bots';
import { DatasetError, decisionKeyOf, describeMetaWord, readDecisionKeys, SPLIT_NAMES, writeDataset, type DecisionKey, type Manifest } from './dataset';
import { checkImitationEngine } from './dataplay';
import type { ExtractSummary, ImitationSample, SummaryCounts } from './sample';

/**
 * `arena imitation-extract` (IMD-003, IMD-004): the records of an imitation-play run to the dataset. The replay and the
 * decision samples are the fork's extractor (`eval/decision-extract.ts`, unit B1) and the shards and the manifest are the dataset
 * writer (unit B2): nothing of either is reimplemented here. This module reads the records of the directory one game at a time
 * (a game's samples go to the writer as they come, so the dataset is never held in memory), refuses every record that is not a
 * training game, stops on a replay or featurisation defect and keeps the counts that the manifest does not.
 *
 * The feature schema is a parameter (IMF-003, default 1 = the R5 extraction, unchanged): the fork's extractor featurises with it and the writer sizes the records
 * and names the lists by it. `sameAs` (the R5 dataset directory, or its manifest.json) turns the extraction into the re-extraction of the stored R5 records:
 *  - before any game is read: the teacher and the seed prefix must be the R5 manifest's, and every shard of the R5 dataset is verified;
 *  - for every input record file, as it is read: its sha256 must be the one the R5 manifest lists in `source.sources[].files` (when it lists any);
 *  - for EVERY sample, in order, as it is produced: candidate count, chosen index, metadata word and split byte must equal the R5 dataset's sample at the same
 *    position, streamed from its shards; the first difference stops the extraction (a refusal after hours of replay is not acceptable);
 *  - after the last game: every aggregate count must equal the R5 manifest's.
 * A refusal (exit code 2 in the CLI) names both values, leaves no shard and no manifest, and keeps `same-as-diff.json` (the differences) in `outDir`. The sha256 of the
 * R5 manifest file (the dataset hash, as the trainer stores it) goes into `source` on success.
 */

/** The two functions of the fork's extractor this module uses; tests pass a stand-in. */
export interface Extractor {
  readDecisionRecords(path: string): Iterable<DecisionRecord>;
  extractAll(records: Iterable<DecisionRecord>, opts: ExtractOptions): DecisionOutput;
}

export interface ImitationExtractOptions {
  /** The directory of an imitation-play run: its `games-NNNN.jsonl.gz`. */
  inDir: string;
  /** Where the dataset goes: `shard-NNNN.bin`, `manifest.json` and `extract-summary.json`. */
  outDir: string;
  config: ImitationConfig;
  /** The seed family the records must come from; default `r5trn`. */
  seedPrefix?: string;
  /** Samples per shard (the writer's default is 20000). */
  shardSamples?: number;
  /** The feature schema of the vectors: 1 (default, the R5 dataset) or 2 (IMF-003). */
  featureSchema?: FeatureSchemaId;
  /** The R5 dataset these records were extracted into: its directory, or its `manifest.json` (the shards are read from the same directory). Every sample must equal it (IMF-003); its hash is recorded. */
  sameAs?: string;
}

/** What the manifest records of the R5 dataset a schema 2 dataset was derived from (`source.sources[i].derivedFrom`). */
export interface DerivedFrom {
  /** sha256 of the R5 `manifest.json` file: the dataset hash of the trainer's provenance. */
  datasetHash: string;
  featureSchema: number;
  /** The engine commit the R5 dataset was extracted at. */
  engineCommit: string;
}

export interface ImitationExtractDeps {
  /** The engine as it is now: the features and the replays depend on it, so it must be the config's pin. */
  engine: { commit: string | null; dirty: boolean };
  /** The fork's extractor; default: loaded from the engine checkout. */
  extractor?: Extractor;
  /** The fingerprint (`id@version#paramsHash`) a bot spec resolves to. Default: the arena's. */
  fingerprint?: (spec: string) => string;
  log?(message: string): void;
}

export interface ImitationExtractResult {
  manifest: Manifest;
  summary: ExtractSummary;
  /** Set when `sameAs` was given. */
  derivedFrom?: DerivedFrom;
}

/** A bad input of the extraction (no records, a record of another seed family, no samples): reported with exit code 2. */
export class ImitationExtractRefusal extends Error {}

/** The extraction does not reproduce the R5 dataset (`--same-as`): carries every difference found, and the first differing sample when a sample differed. */
export class ImitationSameAsRefusal extends ImitationExtractRefusal {
  constructor(
    message: string,
    readonly differences: string[],
    readonly firstDifferingSample: Record<string, unknown> | null,
  ) {
    super(message);
  }
}

/** What a refusal against the R5 dataset leaves in the output directory (the differences; no manifest, no shard). */
export const SAME_AS_DIFF_FILE = 'same-as-diff.json';

/** The count lines of a message are capped at this many; the teacher, teacherSeen and seed-prefix lines are never cut. */
const MESSAGE_COUNT_LINES = 24;

/** A replay or featurisation defect found in the records (a chosen action that is not legal, an action key collision): reported with exit code 1. */
export class ImitationExtractDefect extends Error {}

export const EXTRACT_SUMMARY_FILE = 'extract-summary.json';

/**
 * The cluster sidecar (IME-002): the dataset holds no seed per sample (only the split byte), but the gate's bootstrap resamples whole
 * (scenario, baseSeed) clusters. `clusters.json` lists the cluster of every sample in dataset order as runs `[scenario, baseSeed, count]`
 * and names the sha256 of `manifest.json` it belongs to; the gate checks it against the samples it decodes (scenario and split rule).
 */
export const CLUSTERS_FILE = 'clusters.json';

/** The exclusions that mean a defect of the replay or the features, never a property of the game: they stop the extraction (design, Risks). */
/** The strings are the fork's `EXCLUDE_NOT_LEGAL` and `EXCLUDE_KEY_COLLISION`; a test pins them to the fork's constants. */
export const DEFECT_REASONS = ['chosen not legal', 'key collision'] as const;

async function defaultExtractor(): Promise<Extractor> {
  const m = await import('../../../../vendor/open-asl/packages/bots/eval/decision-extract');
  return { readDecisionRecords: m.readDecisionRecords, extractAll: m.extractAll };
}

const emptyCounts = (): SummaryCounts => ({ games: 0, used: 0, samples: 0, forced: 0, excluded: {} });

function addCounts(into: SummaryCounts, from: SummaryCounts): void {
  into.games += from.games;
  into.used += from.used;
  into.samples += from.samples;
  into.forced += from.forced;
  for (const [reason, n] of Object.entries(from.excluded)) into.excluded[reason] = (into.excluded[reason] ?? 0) + n;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface R5Source {
  manifest: Manifest;
  /** The manifest file as given or found, and the directory of the dataset (its shards). */
  manifestPath: string;
  dir: string;
  derivedFrom: DerivedFrom;
  /** The record files (name -> sha256) the R5 manifest lists in `source.sources[].files`; null when it lists none. */
  files: Map<string, string> | null;
}

/**
 * Reads the R5 dataset a re-extraction is compared with: `path` is its directory or its manifest.json. Refuses a file that is missing, not JSON, not a schema 1
 * dataset manifest with counts and source, or a manifest that is not called manifest.json (the shards are read from its directory). The shards are opened later.
 */
function readR5Source(path: string): R5Source {
  if (!existsSync(path)) throw new ImitationExtractRefusal(`--same-as ${path} does not exist`);
  const manifestPath = statSync(path).isDirectory() ? join(path, 'manifest.json') : path;
  if (!existsSync(manifestPath)) throw new ImitationExtractRefusal(`--same-as ${path} holds no manifest.json: it is the R5 dataset directory or its manifest.json`);
  const bytes = readFileSync(manifestPath);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new ImitationExtractRefusal(`--same-as ${manifestPath} is not valid JSON (${(e as Error).message})`);
  }
  if (!isObject(raw) || !isObject(raw['counts']) || !isObject(raw['source']) || !isObject(raw['counts']['perSplit'])) throw new ImitationExtractRefusal(`--same-as ${manifestPath} is not a dataset manifest (no counts and source)`);
  if (raw['featureSchema'] !== 1) throw new ImitationExtractRefusal(`--same-as ${manifestPath} has featureSchema ${JSON.stringify(raw['featureSchema'])}: the comparison is with the R5 dataset, which is featureSchema 1`);
  if (basename(manifestPath) !== 'manifest.json') throw new ImitationExtractRefusal(`--same-as ${manifestPath}: give the R5 dataset directory or its manifest.json (the shards are read from the directory of the manifest)`);
  const engineCommit = typeof raw['engineCommit'] === 'string' ? raw['engineCommit'] : '';
  const files = new Map<string, string>();
  const sources = raw['source']['sources'];
  if (Array.isArray(sources)) {
    for (const src of sources) {
      const list = isObject(src) ? src['files'] : undefined;
      if (Array.isArray(list)) for (const f of list) if (isObject(f) && typeof f['name'] === 'string' && typeof f['sha256'] === 'string') files.set(f['name'], f['sha256']);
    }
  }
  return {
    manifest: raw as unknown as Manifest,
    manifestPath,
    dir: dirname(manifestPath),
    derivedFrom: { datasetHash: createHash('sha256').update(bytes).digest('hex'), featureSchema: 1, engineCommit },
    files: files.size > 0 ? files : null,
  };
}

const SPLITS = ['train', 'validation', 'test'] as const;

/** The teacher and the seed prefix against the R5 manifest: known before any game is read, so a difference stops the extraction at once. */
function identityDifferences(now: { teacher: unknown; seedPrefixes: unknown }, r5: Manifest): string[] {
  const out: string[] = [];
  if (JSON.stringify(now.teacher) !== JSON.stringify(r5.teacher)) out.push(`teacher: this extraction ${JSON.stringify(now.teacher)}, the R5 manifest ${JSON.stringify(r5.teacher)}`);
  if (JSON.stringify(now.seedPrefixes) !== JSON.stringify(r5.seedPrefixes)) out.push(`seedPrefixes: this extraction ${JSON.stringify(now.seedPrefixes)}, the R5 manifest ${JSON.stringify(r5.seedPrefixes)}`);
  return out;
}

/**
 * The counts of the new manifest that differ from the R5 manifest, each as `label: this extraction A, the R5 manifest B` (games, used, samples, forced, candidates, every
 * exclusion reason, every split, scenario and split x scenario count). `identity` holds the teacher, teacherSeen and seed-prefix differences (listed first, never capped).
 */
export function differencesFromR5(now: Manifest, r5: Manifest): { identity: string[]; counts: string[] } {
  const out: string[] = [];
  const num = (label: string, a: unknown, b: unknown): void => {
    if (a !== b) out.push(`${label}: this extraction ${String(a)}, the R5 manifest ${String(b)}`);
  };
  const count = (label: string, a: { samples?: number; candidates?: number } | undefined, b: { samples?: number; candidates?: number } | undefined): void => {
    num(`${label} samples`, a?.samples ?? 0, b?.samples ?? 0);
    num(`${label} candidates`, a?.candidates ?? 0, b?.candidates ?? 0);
  };
  for (const k of ['games', 'used', 'samples', 'forced'] as const) num(k, now.source[k], r5.source[k]);
  num('candidates', now.counts.candidates, r5.counts.candidates);
  const reasons = [...new Set([...Object.keys(now.source.excluded), ...Object.keys(r5.source.excluded ?? {})])].sort();
  for (const reason of reasons) num(`excluded ${reason}`, now.source.excluded[reason] ?? 0, r5.source.excluded?.[reason] ?? 0);
  for (const sp of SPLITS) count(sp, now.counts.perSplit[sp], r5.counts.perSplit[sp]);
  for (const sc of new Set([...Object.keys(now.counts.perScenario), ...Object.keys(r5.counts.perScenario ?? {})])) count(sc, now.counts.perScenario[sc], r5.counts.perScenario?.[sc]);
  for (const sp of SPLITS) for (const sc of new Set([...Object.keys(now.counts.perSplitScenario[sp]), ...Object.keys(r5.counts.perSplitScenario?.[sp] ?? {})])) count(`${sp} ${sc}`, now.counts.perSplitScenario[sp][sc], r5.counts.perSplitScenario?.[sp]?.[sc]);
  const identity = identityDifferences(now, r5);
  if (JSON.stringify(now.teacherSeen) !== JSON.stringify(r5.teacherSeen)) identity.splice(identity.length > 0 && identity[0]!.startsWith('teacher:') ? 1 : 0, 0, `teacherSeen: this extraction ${JSON.stringify(now.teacherSeen)}, the R5 manifest ${JSON.stringify(r5.teacherSeen)}`);
  return { identity, counts: out };
}

/** The refusal against the R5 dataset: the identity differences first and whole, then at most `MESSAGE_COUNT_LINES` others; every difference is in `differences`. */
function sameAsRefusal(r5: R5Source, identity: string[], others: string[], first: Record<string, unknown> | null = null): ImitationSameAsRefusal {
  const shown = others.slice(0, MESSAGE_COUNT_LINES);
  const more = others.length - shown.length;
  const message = `the re-extraction does not reproduce the R5 dataset (--same-as ${r5.manifestPath}, dataset hash ${r5.derivedFrom.datasetHash}): ${[...identity, ...shown].join('; ')}${more > 0 ? `; and ${more} more (see ${SAME_AS_DIFF_FILE})` : ''}. A defect of the replay or of the features, never accepted as data: no manifest is written`;
  return new ImitationSameAsRefusal(message, [...identity, ...others], first);
}

/** Where a sample came from, for a message. */
const whereOf = (s: ImitationSample): string => `${s.meta.scenario} ${s.meta.baseSeed}${s.meta.mirror ? ' mirrored' : ''}, decision ${s.meta.decisionIndex}, turn ${s.meta.turn}`;

/** The fields of one decision that differ from the R5 dataset's at the same position, as `field: this extraction A, the R5 dataset B`. */
function keyDifferences(got: DecisionKey, want: DecisionKey): string[] {
  const out: string[] = [];
  if (got.candidates !== want.candidates) out.push(`candidates: this extraction ${got.candidates}, the R5 dataset ${want.candidates}`);
  if (got.chosen !== want.chosen) out.push(`chosen: this extraction ${got.chosen}, the R5 dataset ${want.chosen}`);
  if (got.meta !== want.meta) out.push(`meta word: this extraction ${describeMetaWord(got.meta)}, the R5 dataset ${describeMetaWord(want.meta)}`);
  if (got.split !== want.split) out.push(`split: this extraction ${SPLIT_NAMES[got.split] ?? got.split}, the R5 dataset ${SPLIT_NAMES[want.split] ?? want.split}`);
  return out;
}

const sorted = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Extracts the dataset of the records in `inDir` into `outDir`. Refuses, before anything is read or written, an engine that is
 * dirty or not the config's pin, a seed prefix that is not the training family and an `inDir` without records; refuses (and leaves
 * nothing in `outDir`) a record whose seed is not of the training family, a replay defect, and an extraction without samples.
 */
export async function runImitationExtract(opts: ImitationExtractOptions, deps: ImitationExtractDeps): Promise<ImitationExtractResult> {
  const log = deps.log ?? (() => {});
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
  const prefix = opts.seedPrefix ?? IMITATION_COMMAND_PREFIX['imitation-play'];
  assertImitationPrefix(prefix, 'imitation-play');
  const featureSchema: FeatureSchemaId = opts.featureSchema ?? 1;
  if (!isFeatureSchemaId(featureSchema)) throw new ImitationExtractRefusal(`--feature-schema ${JSON.stringify(opts.featureSchema)}: the extraction knows feature schemas 1 and 2`);
  checkImitationEngine(deps.engine, opts.config.enginePin);
  if (!existsSync(opts.inDir)) throw new ImitationExtractRefusal(`--in ${opts.inDir} does not exist`);
  const files = gameFiles(opts.inDir);
  if (files.length === 0) throw new ImitationExtractRefusal(`--in ${opts.inDir} has no records (games-*.jsonl.gz): play the games with arena imitation-play first`);

  const r5 = opts.sameAs !== undefined ? readR5Source(opts.sameAs) : null;
  const extractor = deps.extractor ?? (await defaultExtractor());
  const print = fingerprint(opts.config.teacher.spec);
  const teacher = { id: opts.config.teacher.id, paramsHash: print.slice(print.lastIndexOf('#') + 1) };

  const total = emptyCounts();
  const perScenario = new Map<string, SummaryCounts>();
  const pairs = new Map<string, { id: string; paramsHash: string | null; games: number }>();
  const fileInfo: { name: string; sha256: string }[] = [];
  let playRun: string | null = null;
  try {
    const run = JSON.parse(readFileSync(join(opts.inDir, 'run.json'), 'utf8')) as { id?: unknown };
    if (typeof run.id === 'string') playRun = run.id;
  } catch {
    // a directory without a readable run.json is still a directory of records
  }
  const summary: ExtractSummary = {
    counts: { total, perScenario: {} },
    teacherSeen: [],
    source: { tool: 'arena imitation-extract', teacherSpec: opts.config.teacher.spec, playRun, files: fileInfo, ...(r5 !== null ? { derivedFrom: r5.derivedFrom } : {}) },
  };

  const runs: [string, string, number][] = [];
  let lastGame: string | null = null;
  let r5Keys: Generator<DecisionKey> | null = null;
  let sampleNo = 0;
  async function* samples(): AsyncGenerator<ImitationSample> {
    if (r5 !== null) {
      // before any game is read: the teacher and the seed prefix, then the shards of the R5 dataset (every one verified)
      const identity = identityDifferences({ teacher, seedPrefixes: [prefix] }, r5.manifest);
      if (identity.length > 0) throw sameAsRefusal(r5, identity, []);
      r5Keys = readDecisionKeys(r5.dir).keys();
    }
    const seenFiles = new Set<string>();
    for (const name of files) {
      const path = join(opts.inDir, name);
      const fileSha = createHash('sha256').update(readFileSync(path)).digest('hex');
      fileInfo.push({ name, sha256: fileSha });
      seenFiles.add(name);
      if (r5?.files != null) {
        // the direct proof of the SAME stored records: the file hashes the R5 extraction recorded
        const want = r5.files.get(name);
        if (want === undefined) throw sameAsRefusal(r5, [`record file ${name}: it is not among the record files of the R5 manifest (${[...r5.files.keys()].join(', ')}): sha256 of the input ${fileSha}`], []);
        if (want !== fileSha) throw sameAsRefusal(r5, [`record file ${name}: sha256 of the input ${fileSha}, the R5 manifest ${want}: not the records the R5 dataset was extracted from`], []);
      }
      let n = 0;
      for (const rec of extractor.readDecisionRecords(path)) {
        n++;
        if (!rec.seed.startsWith(prefix)) throw new ImitationExtractRefusal(`${name}: record ${rec.key} has the seed "${rec.seed}", which is not of the training family ${prefix}*: only the games of the data play are read (IME-001)`);
        const out = extractor.extractAll([rec], { teacher, featureSchema });
        for (const reason of DEFECT_REASONS) {
          if (out.total.excluded[reason] !== undefined) throw new ImitationExtractDefect(`${name}: ${reason}: the game ${rec.scenarioId} ${rec.seed}${rec.mirror ? ' (mirrored)' : ''} (record ${rec.key}) cannot be featurised: a replay or featurisation defect, to be investigated before any dataset is written`);
        }
        addCounts(total, out.total);
        const sc = perScenario.get(rec.scenarioId) ?? emptyCounts();
        addCounts(sc, out.perScenario[rec.scenarioId] ?? emptyCounts());
        perScenario.set(rec.scenarioId, sc);
        for (const t of out.teacherSeen) {
          const k = t.paramsHash ?? '';
          const p = pairs.get(k) ?? { id: t.id, paramsHash: t.paramsHash, games: 0 };
          p.games += t.games;
          pairs.set(k, p);
        }
        // live: the writer builds the manifest from `summary` after the last sample, so the pairs must already be in it
        summary.teacherSeen = [...pairs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => ({ ...p }));
        for (const sample of out.samples as ImitationSample[]) {
          // one run per game (a game's samples are consecutive), so the plain and the mirrored game of a seed are two runs of one cluster
          const last = runs[runs.length - 1];
          if (last !== undefined && lastGame === rec.key && last[0] === sample.meta.scenario && last[1] === sample.meta.baseSeed) last[2]++;
          else runs.push([sample.meta.scenario, sample.meta.baseSeed, 1]);
          lastGame = rec.key;
          if (r5Keys !== null) {
            // every sample against the R5 dataset's sample at the same position, as it is produced: the first difference stops the extraction
            const want = r5Keys.next();
            const where = `sample #${sampleNo} (${whereOf(sample)})`;
            const first = { index: sampleNo, scenario: sample.meta.scenario, seed: sample.meta.baseSeed, mirror: sample.meta.mirror, decisionIndex: sample.meta.decisionIndex, turn: sample.meta.turn };
            if (want.done === true) throw sameAsRefusal(r5!, [`${where}: this extraction has more samples than the R5 dataset (${r5!.manifest.counts.samples})`], [], first);
            const diffs = keyDifferences(decisionKeyOf(sample, featureSchema), want.value);
            if (diffs.length > 0) throw sameAsRefusal(r5!, [`${where}: ${diffs.join('; ')}`], [], { ...first, fields: diffs });
          }
          sampleNo++;
          yield sample;
        }
      }
      log(`imitation-extract: ${name}: ${n} records read; ${total.samples} samples so far`);
    }
    if (r5 !== null) {
      const missing = [...(r5.files?.keys() ?? [])].filter((f) => !seenFiles.has(f));
      if (missing.length > 0) throw sameAsRefusal(r5, [`record file ${missing.join(', ')}: listed by the R5 manifest, not in --in`], []);
      if (r5Keys!.next().done !== true) throw sameAsRefusal(r5, [`samples: this extraction ended after ${sampleNo} samples, the R5 dataset holds ${r5.manifest.counts.samples}`], []);
    }
  }

  let manifest: Manifest;
  try {
    // the writer builds the manifest after the last sample, from `summary` as it is then (counts of every game, teacher pairs, sources)
    manifest = await writeDataset(samples(), opts.outDir, {
      teacher,
      seedPrefixes: [prefix],
      engineCommit: deps.engine.commit!,
      summaries: [summary],
      ...(featureSchema !== 1 ? { featureSchema } : {}),
      ...(r5 !== null
        ? {
            verify: (m: Manifest): void => {
              const { identity, counts } = differencesFromR5(m, r5.manifest);
              if (identity.length + counts.length > 0) throw sameAsRefusal(r5, identity, counts);
            },
          }
        : {}),
      ...(opts.shardSamples !== undefined ? { shardSamples: opts.shardSamples } : {}),
    });
  } catch (e) {
    if (e instanceof ImitationSameAsRefusal && r5 !== null) {
      // the writer has removed its shards and written no manifest; what was found stays for the debugging of a run that may have taken hours
      writeFileSync(join(opts.outDir, SAME_AS_DIFF_FILE), `${JSON.stringify({ schema: 1, sameAs: r5.manifestPath, r5DatasetHash: r5.derivedFrom.datasetHash, differences: e.differences, firstDifferingSample: e.firstDifferingSample }, null, 2)}\n`);
    }
    if (e instanceof DatasetError && e.message === 'no samples to write') {
      throw new ImitationExtractRefusal(`no samples to write: ${total.games} games read, ${total.used} used, exclusions ${JSON.stringify(total.excluded)}`);
    }
    throw e;
  }
  rmSync(join(opts.outDir, SAME_AS_DIFF_FILE), { force: true }); // the record of an earlier refusal into this directory
  // the summary is final now: scenario order as the fork's extractor gives it (the 14 in their order, then the others sorted)
  const known = Object.fromEntries(GATE_SCENARIOS.map((s) => [s, perScenario.get(s) ?? emptyCounts()]));
  const others = sorted(Object.fromEntries([...perScenario].filter(([s]) => !GATE_SCENARIOS.includes(s))));
  summary.counts.perScenario = { ...known, ...others };
  summary.counts.total.excluded = sorted(total.excluded);
  writeFileSync(
    join(opts.outDir, CLUSTERS_FILE),
    `${JSON.stringify({ schema: 1, manifestSha256: createHash('sha256').update(readFileSync(join(opts.outDir, 'manifest.json'))).digest('hex'), samples: manifest.counts.samples, runs }, null, 2)}\n`,
  );
  writeFileSync(join(opts.outDir, EXTRACT_SUMMARY_FILE), `${JSON.stringify(summary, null, 2)}\n`);
  log(`imitation-extract: ${manifest.counts.samples} samples from ${total.used} of ${total.games} games in ${manifest.shards.length} shards`);
  return { manifest, summary, ...(r5 !== null ? { derivedFrom: r5.derivedFrom } : {}) };
}
