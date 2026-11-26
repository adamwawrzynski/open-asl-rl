import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprintOf } from '../play';
import { gameFiles } from '../record';
import { assertImitationPrefix, IMITATION_COMMAND_PREFIX } from '../seedPrefixes';
import { GATE_SCENARIOS } from '../search/gate';
import type { DecisionOutput, DecisionRecord, ExtractOptions } from '../../../../vendor/open-asl/packages/bots/eval/decision-extract';
import type { ImitationConfig } from './config';
import { DatasetError, writeDataset, type Manifest } from './dataset';
import { checkImitationEngine } from './dataplay';
import type { ExtractSummary, ImitationSample, SummaryCounts } from './sample';

/**
 * `arena imitation-extract` (IMD-003, IMD-004): the records of an imitation-play run to the dataset. The replay and the
 * decision samples are the fork's extractor (`eval/decision-extract.ts`, unit B1) and the shards and the manifest are the dataset
 * writer (unit B2): nothing of either is reimplemented here. This module reads the records of the directory one game at a time
 * (a game's samples go to the writer as they come, so the dataset is never held in memory), refuses every record that is not a
 * training game, stops on a replay or featurisation defect and keeps the counts that the manifest does not.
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
  checkImitationEngine(deps.engine, opts.config.enginePin);
  if (!existsSync(opts.inDir)) throw new ImitationExtractRefusal(`--in ${opts.inDir} does not exist`);
  const files = gameFiles(opts.inDir);
  if (files.length === 0) throw new ImitationExtractRefusal(`--in ${opts.inDir} has no records (games-*.jsonl.gz): play the games with arena imitation-play first`);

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
    source: { tool: 'arena imitation-extract', teacherSpec: opts.config.teacher.spec, playRun, files: fileInfo },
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
        const out = extractor.extractAll([rec], { teacher });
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
  return { manifest, summary };
}
