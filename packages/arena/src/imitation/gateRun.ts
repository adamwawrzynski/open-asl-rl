import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadImitationModel, scoreCandidates, type ImitationModel } from '@asl/bots';
import { CEILING_THRESHOLDS, CeilingAccumulator, type CeilingStats } from './ceiling';
import { CLUSTERS_FILE } from './extractRun';
import { DatasetError, clusterSplit, readDataset, type SplitName } from './dataset';
import { DEFAULT_RESAMPLES, DEFAULT_SEED, MIN_LOWER_BOUND, gateSettings, type GateSettings, MIN_TOP3, evaluateGate, renderGateReport, scoreDecision, typeFrequencyRanking, type GateEvaluation, type RawDecision } from './gate';

/**
 * `arena imitation-gate` (IME-002): the offline gate on teacher agreement. Reads the dataset (manifest and shards, every shard verified), the model
 * directory of the trainer (`model.json`, `config.json`) and the predictions of the context-free baseline (`asl_rl.baseline_predict`), scores the TEST
 * split with the student (the forward pass of the bot) and with the four baselines, and writes `gate.json` (the verdict record) and `gate.md`. It plays no game.
 *
 * Why the baseline arrives as a file. The context-free scorer is trained by the Python trainer (`useContext: false`) and kept as `baseline.pt`, which only torch
 * reads; it is never a bot model (IMP-001), so it has no JSON model the TypeScript forward pass could load. `baseline_predict` scores the test split with it
 * and writes the ranking of its three best candidates per sample; the file carries the dataset hash, the configuration and, per sample, the candidate count and
 * the chosen index, and this command refuses it when any of them does not match what it decodes.
 *
 * Clusters. The shards hold no seed per sample, so the bootstrap clusters (scenario, baseSeed) come from `clusters.json`, written by `arena imitation-extract`
 * next to the manifest; it names the manifest it belongs to, and every sample is checked against it (scenario, and the split rule on (scenario, baseSeed)).
 *
 * Feature schemas (IMF-002). The model names its feature schema (1 the R5 encoding, 2 the R5b one) and so does the dataset manifest; a model of one schema with a dataset of the
 * other is refused before the reader is opened, naming both schemas and both hashes, and `gate.json` carries the `featureSchema` the gate ran with.
 *
 * The separability ceiling of the TEST split (IMF-004) is added to the report (`ceiling` of gate.json, a section of gate.md): it is accumulated from the test samples
 * as the single pass below decodes them, so the test split is opened once and there is no second read.
 *
 * Every refusal (an `ImitationGateInputError`, exit code 2) comes before anything is written.
 */
export class ImitationGateInputError extends Error {}

export interface GateRunOptions {
  /** The dataset directory of `arena imitation-extract`. */
  dataset: string;
  /** The directory of the trained model (`model.json`, `config.json`). */
  model: string;
  /** The predictions JSON of the context-free baseline. */
  baselinePredictions: string;
  out: string;
  /** Default 2000. */
  resamples?: number;
  /** Default 1. */
  seed?: number;
  force?: boolean;
  /** The command line the report quotes. */
  commandLine: string;
}

export interface GateRunDeps {
  /** `os.loadavg`; read at the start and the end of the run. */
  loadavg?: () => number[];
  /** Test seams: called for every sample the reader decodes (by split) and for every test sample that is scored. */
  onDecode?: (split: SplitName) => void;
  onScore?: (candidates: number) => void;
  /** The student's scorer; default `scoreCandidates` (a seam for tests). */
  score?: typeof scoreCandidates;
}

export interface GateRecord {
  schema: 1;
  /** The feature schema the gate ran with: the model's and the dataset's, which must be equal (IMF-002). */
  featureSchema: number;
  decision: string;
  pass: boolean;
  reason: string;
  notBeaten: string[];
  top3Low: boolean;
  thresholds: { minLowerBound: number; minTop3: number };
  settings: GateSettings;
  bootstrap: GateEvaluation['bootstrap'];
  samples: number;
  clusters: number;
  forced: number;
  dataset: { path: string; hash: string; engineCommit: string; counts: { train: number; validation: number; test: number } };
  model: { path: string; hash: string; fileSha256: string; datasetHash: string };
  baseline: { path: string; datasetHash: string; configHash: string };
  overall: GateEvaluation['overall'];
  comparisons: GateEvaluation['comparisons'];
  perScenario: GateEvaluation['perScenario'];
  perActionType: GateEvaluation['perActionType'];
  /** The separability ceiling of the test split, overall and per action type (IMF-004); the gate has no threshold on it. */
  ceiling: { split: 'test' } & CeilingStats;
  command: string;
  loadavg: { before: number[]; after: number[] };
}

export interface GateRunResult {
  report: GateRecord;
  /** 0 for `pass`, 1 for a failing gate. */
  exitCode: 0 | 1;
  gateJsonPath: string;
  gateMdPath: string;
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function readJson(path: string, what: string): unknown {
  if (!existsSync(path)) throw new ImitationGateInputError(`${what} ${path} does not exist`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ImitationGateInputError(`${what} ${path} cannot be read as JSON (${(e as Error).message})`);
  }
}

interface Baseline {
  path: string;
  datasetHash: string;
  configHash: string;
  n: number[];
  chosen: number[];
  top3: number[][];
}

function readBaseline(path: string, datasetHash: string, modelConfig: Record<string, unknown>, testSamples: number): Baseline {
  const doc = readJson(path, 'the baseline predictions');
  const bad = (m: string): never => {
    throw new ImitationGateInputError(`the baseline predictions ${path}: ${m}`);
  };
  if (!isRecord(doc)) return bad('not a JSON object');
  if (doc['schema'] !== 1) bad(`schema is ${JSON.stringify(doc['schema'] ?? null)}, expected 1`);
  if (doc['split'] !== 'test') bad(`split is ${JSON.stringify(doc['split'] ?? null)}, expected "test"`);
  if (doc['datasetHash'] !== datasetHash) bad(`they were made for the dataset ${String(doc['datasetHash'])}, not for ${datasetHash} (the manifest.json it is given): the context-free baseline must be trained and scored on this dataset`);
  const config = doc['config'];
  if (!isRecord(config)) return bad('config is missing');
  if (config['useContext'] !== false) bad(`config.useContext is ${JSON.stringify(config['useContext'] ?? null)}: the context-free baseline is trained with useContext false`);
  const keys = new Set([...Object.keys(config), ...Object.keys(modelConfig)]);
  for (const k of [...keys].sort()) {
    if (k === 'useContext') continue;
    if (!isDeepStrictEqual(config[k], modelConfig[k])) bad(`config.${k} is ${JSON.stringify(config[k])}, the student's configuration has ${JSON.stringify(modelConfig[k])}: the baseline must be trained with the same configuration but useContext`);
  }
  const lists = ['n', 'chosen', 'top3'] as const;
  for (const k of lists) if (!Array.isArray(doc[k])) bad(`${k} is not a list`);
  if (doc['samples'] !== testSamples || lists.some((k) => (doc[k] as unknown[]).length !== testSamples)) {
    bad(`it holds ${String(doc['samples'])} samples (lists of ${lists.map((k) => (doc[k] as unknown[]).length).join(', ')}), the dataset has ${testSamples} test samples`);
  }
  const configHash = typeof doc['configHash'] === 'string' ? doc['configHash'] : '';
  return { path, datasetHash, configHash, n: doc['n'] as number[], chosen: doc['chosen'] as number[], top3: doc['top3'] as number[][] };
}

/** The `runs` of `clusters.json` as a sample-by-sample reader, after checking the file against the manifest. */
function readClusters(dir: string, manifestSha: string, samples: number): [string, string, number][] {
  const path = join(dir, CLUSTERS_FILE);
  if (!existsSync(path)) {
    throw new ImitationGateInputError(`${path} does not exist: the gate bootstraps over (scenario, baseSeed) clusters, which the shards do not hold; \`arena imitation-extract\` writes ${CLUSTERS_FILE} next to the manifest`);
  }
  const doc = readJson(path, CLUSTERS_FILE);
  const bad = (m: string): never => {
    throw new ImitationGateInputError(`${path}: ${m}`);
  };
  if (!isRecord(doc) || doc['schema'] !== 1) return bad('not a clusters file of schema 1');
  if (doc['manifestSha256'] !== manifestSha) bad(`it belongs to the manifest ${String(doc['manifestSha256'])}, not to the manifest.json of this dataset (${manifestSha})`);
  const runs = doc['runs'];
  if (!Array.isArray(runs) || runs.some((r) => !Array.isArray(r) || r.length !== 3 || typeof r[0] !== 'string' || typeof r[1] !== 'string' || !Number.isInteger(r[2]) || r[2] < 1)) bad('runs is not a list of [scenario, baseSeed, count]');
  const total = (runs as [string, string, number][]).reduce((a, r) => a + r[2], 0);
  if (total !== samples || doc['samples'] !== samples) bad(`its runs cover ${total} samples (it says ${String(doc['samples'] ?? null)}), the dataset has ${samples} samples`);
  return runs as [string, string, number][];
}

/** Walks `runs` one sample at a time. */
function* clusterOfEachSample(runs: readonly [string, string, number][]): Generator<{ scenario: string; baseSeed: string }> {
  for (const [scenario, baseSeed, count] of runs) for (let i = 0; i < count; i++) yield { scenario, baseSeed };
}

function finiteLogits(logits: number[], testSample: number, n: number): number[] {
  if (logits.length !== n || logits.some((x) => typeof x !== 'number' || !Number.isFinite(x))) {
    throw new ImitationGateInputError(`the student's logits are not finite for test sample ${testSample} (${n} legal actions): the bot would play Heuristic 2 there, so the model cannot be evaluated as a policy`);
  }
  return logits;
}

/** The `featureSchema` a dataset manifest names, as written (undefined when it names none); the manifest is not otherwise checked here, the reader does that. */
function manifestFeatureSchema(bytes: Buffer, path: string): unknown {
  try {
    const m: unknown = JSON.parse(bytes.toString('utf8'));
    return isRecord(m) ? m['featureSchema'] : undefined;
  } catch (e) {
    throw new ImitationGateInputError(`${path}: not valid JSON (${(e as Error).message})`);
  }
}

/** Runs the gate; see the module comment. Throws `ImitationGateInputError` for every refusal. */
export function runImitationGate(opts: GateRunOptions, io: { stdout: { write(s: string): unknown } }, deps: GateRunDeps = {}): GateRunResult {
  const loadavg = deps.loadavg ?? osLoadavg;
  const loadBefore = loadavg();
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const seed = opts.seed ?? DEFAULT_SEED;
  const datasetDir = resolve(opts.dataset);
  const modelDir = resolve(opts.model);
  const baselinePath = resolve(opts.baselinePredictions);
  const outDir = resolve(opts.out);
  const gateJsonPath = join(outDir, 'gate.json');
  const gateMdPath = join(outDir, 'gate.md');

  // 1. everything that can be refused, before anything is written
  if (!Number.isSafeInteger(resamples) || resamples < 1) throw new ImitationGateInputError(`--resamples must be a positive whole number, got ${resamples}`);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new ImitationGateInputError(`--seed must be a non-negative whole number, got ${seed}`);
  if (existsSync(outDir) && !statSync(outDir).isDirectory()) throw new ImitationGateInputError(`--out ${outDir} exists and is not a directory`);
  if (!opts.force) {
    for (const p of [gateJsonPath, gateMdPath]) if (existsSync(p)) throw new ImitationGateInputError(`${p} already exists; pass --force to overwrite it`);
  }
  if (!existsSync(join(datasetDir, 'manifest.json'))) throw new ImitationGateInputError(`--dataset ${datasetDir} has no manifest.json`);
  const datasetManifestBytes = readFileSync(join(datasetDir, 'manifest.json'));
  const datasetHash = sha256(datasetManifestBytes);

  const modelPath = join(modelDir, 'model.json');
  if (!existsSync(modelPath)) throw new ImitationGateInputError(`--model ${modelDir} has no model.json: it must be the output directory of the trainer`);
  const modelBytes = readFileSync(modelPath);
  let model: ImitationModel;
  try {
    model = loadImitationModel(JSON.parse(modelBytes.toString('utf8')));
  } catch (e) {
    throw new ImitationGateInputError(`${modelPath}: ${(e as Error).message}`);
  }
  // IMF-002: a model and a dataset of different feature schemas are refused before the reader is opened (no sample of any split is decoded)
  const datasetSchema = manifestFeatureSchema(datasetManifestBytes, join(datasetDir, 'manifest.json'));
  if (datasetSchema !== model.featureSchema) {
    throw new ImitationGateInputError(
      `the model has feature schema ${model.featureSchema} (model hash ${model.hash}) but the dataset has feature schema ${datasetSchema === undefined ? '(none)' : JSON.stringify(datasetSchema)} (dataset hash ${datasetHash}): the gate evaluates a model on a dataset of its own feature schema only (IMF-002), nothing was scored`,
    );
  }
  if (model.provenance.datasetHash !== datasetHash) {
    throw new ImitationGateInputError(
      `the model was trained on the dataset ${model.provenance.datasetHash}, not on ${datasetHash} (the sha256 of the manifest.json it is given): the gate evaluates a model on the held-out split of its own dataset only`,
    );
  }
  const modelConfig = readJson(join(modelDir, 'config.json'), 'the model configuration');
  if (!isRecord(modelConfig)) throw new ImitationGateInputError(`${join(modelDir, 'config.json')} is not a JSON object`);
  // config.json must be the configuration THIS model was trained with: the trainer stores the resolved configuration in the model's provenance (the loader ignores
  // that key, so it is read from the document). Its hash (`configHash`) is of Python's canonical JSON, which cannot be reproduced from parsed JSON (1.0 and 1, 1e-05
  // and 0.00001), so the configurations are compared by value.
  const provenance = (JSON.parse(modelBytes.toString('utf8')) as { provenance?: Record<string, unknown> }).provenance;
  if (!isRecord(provenance?.['config'])) throw new ImitationGateInputError(`${modelPath} has no provenance.config: the gate cannot tell that ${join(modelDir, 'config.json')} is the configuration of this model (the trainer writes it)`);
  if (!isDeepStrictEqual(provenance['config'], modelConfig)) throw new ImitationGateInputError(`${join(modelDir, 'config.json')} is not the configuration in the provenance of ${modelPath} (the model was trained with ${JSON.stringify(provenance['config'])}): the baseline would be compared with another configuration`);

  let reader: ReturnType<typeof readDataset>;
  try {
    reader = readDataset(datasetDir, { ...(deps.onDecode ? { onDecode: deps.onDecode } : {}) });
  } catch (e) {
    if (e instanceof DatasetError) throw new ImitationGateInputError(e.message);
    throw e;
  }
  const manifest = reader.manifest;
  const testCount = manifest.counts.perSplit.test.samples;
  if (testCount < 1) throw new ImitationGateInputError(`the dataset has no test samples`);
  const runs = readClusters(datasetDir, datasetHash, manifest.counts.samples);
  const baseline = readBaseline(baselinePath, datasetHash, modelConfig, testCount);
  const score = deps.score ?? scoreCandidates;

  // 2. one pass over the samples in dataset order: the train split gives the type frequencies, the test split is scored
  const clusters = clusterOfEachSample(runs);
  const typeCounts = new Array<number>(manifest.actionTypes.length).fill(0);
  const raws: RawDecision[] = [];
  const ceilingAcc = new CeilingAccumulator();
  let forced = manifest.source.forced;
  let testIndex = 0;
  let index = 0;
  try {
    for (const s of reader.samples()) {
      const cluster = clusters.next().value!;
      const at = `sample ${index++}`;
      if (cluster.scenario !== s.meta.scenario) throw new ImitationGateInputError(`${CLUSTERS_FILE}: ${at} is in scenario ${s.meta.scenario}, the file says ${cluster.scenario}`);
      if (clusterSplit(cluster.scenario, cluster.baseSeed) !== s.split) throw new ImitationGateInputError(`${CLUSTERS_FILE}: ${at} is in the ${s.split} split, but the split rule puts the cluster (${cluster.scenario}, ${cluster.baseSeed}) in ${clusterSplit(cluster.scenario, cluster.baseSeed)}`);
      if (s.split === 'train') typeCounts[s.candidates[s.chosen]!.typeIndex]!++;
      if (s.split !== 'test') continue;
      const j = testIndex++;
      const n = s.candidates.length;
      if (baseline.n[j] !== n) throw new ImitationGateInputError(`the baseline predictions do not line up with the dataset: test sample ${j} has ${n} candidates there, ${String(baseline.n[j])} in the file`);
      if (baseline.chosen[j] !== s.chosen) throw new ImitationGateInputError(`the baseline predictions do not line up with the dataset: test sample ${j} has chosen ${s.chosen} there, ${String(baseline.chosen[j])} in the file`);
      if (n < 2) {
        forced++; // a one-candidate sample is a forced decision: no sample
        continue;
      }
      deps.onScore?.(n);
      ceilingAcc.add(s.candidates, s.chosen, manifest.actionTypes[s.candidates[s.chosen]!.typeIndex]!);
      raws.push({
        scenario: s.meta.scenario,
        baseSeed: cluster.baseSeed,
        actionType: manifest.actionTypes[s.candidates[s.chosen]!.typeIndex]!,
        n,
        chosen: s.chosen,
        candidateTypes: s.candidates.map((c) => c.typeIndex),
        studentLogits: finiteLogits(score(s.context, s.candidates, model), j, n),
        contextFreeTop3: baseline.top3[j]!,
      });
    }
  } catch (e) {
    if (e instanceof DatasetError) throw new ImitationGateInputError(e.message);
    throw e;
  }
  const typeRank = typeFrequencyRanking(typeCounts, manifest.actionTypes.length);
  let evaluation: GateEvaluation;
  try {
    evaluation = evaluateGate(
      raws.map((r) => scoreDecision(r, typeRank)),
      { resamples, seed },
    );
  } catch (e) {
    throw new ImitationGateInputError((e as Error).message);
  }
  const loadAfter = loadavg();

  // 3. write
  const overwrote = existsSync(gateJsonPath);
  const settings = gateSettings({ resamples, seed, force: opts.force === true, overwrote });
  if (overwrote) copyFileSync(gateJsonPath, join(outDir, `gate.json.${sha256(readFileSync(gateJsonPath)).slice(0, 8)}.bak`));
  const d = evaluation.decision;
  const record: GateRecord = {
    schema: 1,
    featureSchema: model.featureSchema,
    decision: d.label,
    pass: d.pass,
    reason: d.reason,
    notBeaten: [...d.notBeaten],
    top3Low: d.top3Low,
    thresholds: { minLowerBound: MIN_LOWER_BOUND, minTop3: MIN_TOP3 },
    settings,
    bootstrap: evaluation.bootstrap,
    samples: evaluation.samples,
    clusters: evaluation.clusters,
    forced,
    dataset: {
      path: datasetDir,
      hash: datasetHash,
      engineCommit: manifest.engineCommit,
      counts: { train: manifest.counts.perSplit.train.samples, validation: manifest.counts.perSplit.validation.samples, test: testCount },
    },
    model: { path: modelPath, hash: model.hash, fileSha256: sha256(modelBytes), datasetHash: model.provenance.datasetHash },
    baseline: { path: baselinePath, datasetHash: baseline.datasetHash, configHash: baseline.configHash },
    overall: evaluation.overall,
    comparisons: evaluation.comparisons,
    perScenario: evaluation.perScenario,
    perActionType: evaluation.perActionType,
    ceiling: { split: 'test', ...ceilingAcc.result(CEILING_THRESHOLDS.minTypeDecisions) },
    command: opts.commandLine,
    loadavg: { before: loadBefore, after: loadAfter },
  };
  mkdirSync(outDir, { recursive: true });
  writeAtomic(gateJsonPath, `${JSON.stringify(record, null, 2)}\n`);
  writeAtomic(
    gateMdPath,
    renderGateReport({ evaluation, featureSchema: model.featureSchema, forced, settings, dataset: record.dataset, model: record.model, baseline: { path: baselinePath, configHash: baseline.configHash }, ceiling: record.ceiling, command: opts.commandLine, loadavg: record.loadavg }),
  );
  const top = evaluation.overall.student;
  io.stdout.write(
    `imitation-gate: ${evaluation.samples} test decisions in ${evaluation.clusters} clusters; student top-1 ${top.top1.toFixed(4)}, top-3 ${top.top3.toFixed(4)}\n` +
      evaluation.comparisons.map((c) => `  vs ${c.baseline}: baseline top-1 ${c.baselineTop1.toFixed(4)}, difference ${c.diff.toFixed(4)}, lower bound ${c.lo.toFixed(4)}`).join('\n') +
      `\ntest ceiling ${record.ceiling.ceiling === null ? 'n/a' : record.ceiling.ceiling.toFixed(4)} (IMF-004: the best top-1 any scorer of these features can reach on the test decisions)` +
      `\nverdict: ${d.label}\n${d.reason}\n` +
      (d.pass ? '' : 'the gate stops the experiment: no acceptance run\n') +
      `wrote ${gateJsonPath} and ${gateMdPath}\n`,
  );
  return { report: record, exitCode: d.pass ? 0 : 1, gateJsonPath, gateMdPath };
}
