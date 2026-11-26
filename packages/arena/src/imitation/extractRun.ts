import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprintOf } from '../play';
import { gameFiles } from '../record';
import { assertImitationPrefix, IMITATION_COMMAND_PREFIX } from '../seedPrefixes';
import { GATE_SCENARIOS } from '../search/gate';
import type { DecisionOutput, DecisionRecord, ExtractOptions } from '../../../../vendor/open-asl/packages/bots/eval/decision-extract';
import type { ImitationConfig } from './config';
import { isFeatureSchemaId, type FeatureSchemaId } from '@asl/bots';
import { DatasetError, writeDataset, type Manifest } from './dataset';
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
 * and names the lists by it. `sameAs` (the manifest of the R5 dataset) turns the extraction into the re-extraction of the stored R5 records: after the last
 * game every count must equal the R5 manifest's, else the extraction is refused (both counts named) and nothing is left; the sha256 of that manifest file
 * (the dataset hash, as the trainer stores it) goes into `source`.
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
  /** The `manifest.json` of the R5 dataset these records were extracted into: the counts must equal it (IMF-003) and its hash is recorded. */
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

/** Reads the manifest of the R5 dataset: refuses a file that is missing, not JSON, not a schema 1 dataset manifest with counts and source. */
function readR5Manifest(path: string): { manifest: Manifest; derivedFrom: DerivedFrom } {
  if (!existsSync(path)) throw new ImitationExtractRefusal(`--same-as ${path} does not exist`);
  const bytes = readFileSync(path);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new ImitationExtractRefusal(`--same-as ${path} is not valid JSON (${(e as Error).message})`);
  }
  if (!isObject(raw) || !isObject(raw['counts']) || !isObject(raw['source']) || !isObject(raw['counts']['perSplit'])) throw new ImitationExtractRefusal(`--same-as ${path} is not a dataset manifest (no counts and source)`);
  if (raw['featureSchema'] !== 1) throw new ImitationExtractRefusal(`--same-as ${path} has featureSchema ${JSON.stringify(raw['featureSchema'])}: the comparison is with the R5 dataset, which is featureSchema 1`);
  const engineCommit = typeof raw['engineCommit'] === 'string' ? raw['engineCommit'] : '';
  return { manifest: raw as unknown as Manifest, derivedFrom: { datasetHash: createHash('sha256').update(bytes).digest('hex'), featureSchema: 1, engineCommit } };
}

const SPLITS = ['train', 'validation', 'test'] as const;

/**
 * The counts of the new manifest that differ from the R5 manifest, each as `label: this extraction A, the R5 manifest B` (games, used, samples, forced, candidates, every
 * exclusion reason, every split, scenario and split x scenario count) and the teacher and seed prefixes. Empty when the extraction reproduces the R5 dataset.
 */
export function differencesFromR5(now: Manifest, r5: Manifest): string[] {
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
  if (JSON.stringify(now.teacher) !== JSON.stringify(r5.teacher)) out.push(`teacher: this extraction ${JSON.stringify(now.teacher)}, the R5 manifest ${JSON.stringify(r5.teacher)}`);
  if (JSON.stringify(now.teacherSeen) !== JSON.stringify(r5.teacherSeen)) out.push(`teacherSeen: this extraction ${JSON.stringify(now.teacherSeen)}, the R5 manifest ${JSON.stringify(r5.teacherSeen)}`);
  if (JSON.stringify(now.seedPrefixes) !== JSON.stringify(r5.seedPrefixes)) out.push(`seedPrefixes: this extraction ${JSON.stringify(now.seedPrefixes)}, the R5 manifest ${JSON.stringify(r5.seedPrefixes)}`);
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

  const r5 = opts.sameAs !== undefined ? readR5Manifest(opts.sameAs) : null;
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
  async function* samples(): AsyncGenerator<ImitationSample> {
    for (const name of files) {
      const path = join(opts.inDir, name);
      fileInfo.push({ name, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') });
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
          yield sample;
        }
      }
      log(`imitation-extract: ${name}: ${n} records read; ${total.samples} samples so far`);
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
              const diffs = differencesFromR5(m, r5.manifest);
              if (diffs.length > 0) {
                const shown = diffs.slice(0, 24).join('; ');
                throw new ImitationExtractRefusal(
                  `the re-extraction does not reproduce the R5 dataset (--same-as ${opts.sameAs}, dataset hash ${r5.derivedFrom.datasetHash}): ${diffs.length} counts differ: ${shown}${diffs.length > 24 ? `; and ${diffs.length - 24} more` : ''}. A defect of the replay or of the features, never accepted as data: no manifest is written`,
                );
              }
            },
          }
        : {}),
      ...(opts.shardSamples !== undefined ? { shardSamples: opts.shardSamples } : {}),
    });
  } catch (e) {
    if (e instanceof DatasetError && e.message === 'no samples to write') {
      throw new ImitationExtractRefusal(`no samples to write: ${total.games} games read, ${total.used} used, exclusions ${JSON.stringify(total.excluded)}`);
    }
    throw e;
  }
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
