import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VALUE_FEATURE_NAMES, loadValueModel } from '@asl/bots';
import { buildModelDoc, serialiseModel, writeModelFile, type ModelProvenance } from './modelFile';
import { TRAIN_SEED_PREFIX, ValueTrainInputError, readTrainingRows, type RowsFileInfo } from './rows';
import { VALIDATION_MODULO, splitRows, type SplitCounts } from './split';
import { evaluateFit, selectLambda, type FitMetrics, type LambdaResult } from './train';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The default config of the experiment (relative to the repository root, not to the working directory). */
export const DEFAULT_CONFIG = join(REPO_ROOT, 'experiments', 'r4-value.json');

export interface ValueConfig {
  schema: 1;
  /** The fixed list of regularisation strengths the choice is made from (positive, finite, distinct). */
  lambdas: number[];
  /** Every (scenario, baseSeed) cluster whose hash is 0 modulo this goes to validation (default 5). */
  validationModulo: number;
}

/** Reads and validates `experiments/r4-value.json` (the fields of later tasks are ignored). */
export function readValueConfig(path: string): ValueConfig {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ValueTrainInputError(`--config ${path}: cannot be read as JSON (${(e as Error).message})`);
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new ValueTrainInputError(`--config ${path}: the config must be a JSON object`);
  const c = doc as Record<string, unknown>;
  if (c['schema'] !== 1) throw new ValueTrainInputError(`--config ${path}: unknown schema ${JSON.stringify(c['schema'])}, only 1 is supported`);
  const lambdas = c['lambdas'];
  if (!Array.isArray(lambdas) || lambdas.length === 0) throw new ValueTrainInputError(`--config ${path}: lambdas must be a non-empty array of positive finite numbers`);
  lambdas.forEach((l, i) => {
    if (typeof l !== 'number' || !Number.isFinite(l) || l <= 0) throw new ValueTrainInputError(`--config ${path}: lambdas[${i}] must be a positive finite number, got ${JSON.stringify(l)}`);
  });
  if (new Set(lambdas).size !== lambdas.length) throw new ValueTrainInputError(`--config ${path}: lambdas has a repeated value`);
  const modulo = c['validationModulo'] ?? VALIDATION_MODULO;
  if (typeof modulo !== 'number' || !Number.isInteger(modulo) || modulo < 2) throw new ValueTrainInputError(`--config ${path}: validationModulo must be a whole number of at least 2, got ${JSON.stringify(modulo)}`);
  return { schema: 1, lambdas: lambdas as number[], validationModulo: modulo };
}

/** The RL repo HEAD (with `-dirty` when tracked files are modified, as the run records do) and the fork commit the submodule points at. */
export function gitProvenance(root: string = REPO_ROOT): { trainerCommit: string; enginePin: string } {
  const git = (args: string[]): string => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr ?? '').trim() || r.error?.message || r.status}`);
    return r.stdout;
  };
  const head = git(['rev-parse', 'HEAD']).trim();
  const dirty = git(['status', '--porcelain', '--untracked-files=no']).trim().length > 0;
  const pin = /^160000 commit ([0-9a-f]{40})\t/.exec(git(['ls-tree', 'HEAD', 'vendor/open-asl']))?.[1];
  if (pin === undefined) throw new Error('vendor/open-asl is not a submodule commit of HEAD: the engine pin is unknown');
  return { trainerCommit: dirty ? `${head}-dirty` : head, enginePin: pin };
}

export interface TrainRunOptions {
  rows: string[];
  out: string;
  config: string;
  /** Default `<out>/model.json`. */
  modelOut?: string;
  force?: boolean;
}

export interface TrainRunHooks {
  /** Stands in for `gitProvenance` (tests). */
  provenance?: () => { trainerCommit: string; enginePin: string };
}

interface SplitSummary {
  train: SplitCounts;
  validation: SplitCounts;
  clusters: number;
  perScenario: Record<string, { train: SplitCounts; validation: SplitCounts }>;
}

export interface TrainReport {
  schema: 1;
  config: { path: string; schema: 1; lambdas: number[]; validationModulo: number };
  dataHash: string;
  rowsFiles: RowsFileInfo[];
  provenance: { trainerCommit: string; enginePin: string };
  split: { train: SplitCounts; validation: SplitCounts; perScenario: SplitSummary['perScenario'] };
  lambdaTable: LambdaResult[];
  chosenLambda: number;
  convergence: { iterations: number; converged: boolean };
  metrics: { train: FitMetrics; validation: FitMetrics };
  bias: number;
  /** Features sorted by |weight|, largest first (the weights of the standardised features). */
  weights: { feature: string; weight: number }[];
  modelPath: string;
  modelHash: string;
}

export interface TrainRunResult {
  report: TrainReport;
  modelPath: string;
  reportJsonPath: string;
  reportMdPath: string;
}

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * `arena value-train` (VAL-005): reads the training rows (`r4trn-*` only), splits them by cluster, chooses the regularisation
 * on the validation split, fits the final model on the train split, and writes the model (VAL-003), `train-report.json` and
 * `train-report.md`. Plays no game and never opens a test file. Every refusal (a `ValueTrainInputError`) comes before
 * anything is written.
 */
export function runValueTrain(opts: TrainRunOptions, io: { stdout: { write(s: string): unknown } }, hooks: TrainRunHooks = {}): TrainRunResult {
  const outDir = resolve(opts.out);
  const configPath = resolve(opts.config);
  const modelPath = resolve(opts.modelOut ?? join(outDir, 'model.json'));
  const rowsPaths = opts.rows.map((p) => resolve(p));
  // 1. everything that can be refused, before anything is written
  const config = readValueConfig(configPath);
  const data = readTrainingRows(rowsPaths);
  if (existsSync(outDir) && !statSync(outDir).isDirectory()) throw new ValueTrainInputError(`--out ${outDir} exists and is not a directory`);
  if (!opts.force && existsSync(modelPath)) throw new ValueTrainInputError(`${modelPath} already exists; pass --force to overwrite it`);
  const split = splitRows(data.rows, config.validationModulo);
  if (split.train.length === 0) throw new ValueTrainInputError('the train split has no rows (too few clusters): nothing to fit');
  if (split.validation.length === 0) throw new ValueTrainInputError('the validation split has no rows (too few clusters): the regularisation cannot be chosen');
  const git = (hooks.provenance ?? gitProvenance)();

  // 2. fit
  const selection = selectLambda(split.train, split.validation, config.lambdas);
  const fit = selection.fit;
  const provenance: ModelProvenance = {
    dataHash: data.dataHash,
    seedPrefix: TRAIN_SEED_PREFIX,
    games: data.games,
    rows: data.rows.length,
    lambda: selection.lambda,
    trainerCommit: git.trainerCommit,
    enginePin: git.enginePin,
  };
  const doc = buildModelDoc(fit, provenance);
  const modelHash = loadValueModel(JSON.parse(serialiseModel(doc))).hash; // the loader of the bots accepts what is about to be written

  const sum = (pick: 'train' | 'validation', k: keyof SplitCounts): number => Object.values(split.perScenario).reduce((a, s) => a + s[pick][k], 0);
  const counts = (pick: 'train' | 'validation'): SplitCounts => ({ games: sum(pick, 'games'), rows: sum(pick, 'rows'), clusters: sum(pick, 'clusters') });
  const report: TrainReport = {
    schema: 1,
    config: { path: configPath, schema: 1, lambdas: config.lambdas, validationModulo: config.validationModulo },
    dataHash: data.dataHash,
    rowsFiles: data.files,
    provenance: git,
    split: { train: counts('train'), validation: counts('validation'), perScenario: split.perScenario },
    lambdaTable: selection.table,
    chosenLambda: selection.lambda,
    convergence: { iterations: fit.iterations, converged: fit.converged },
    metrics: { train: evaluateFit(split.train, fit), validation: evaluateFit(split.validation, fit) },
    bias: fit.bias,
    weights: fit.weights
      .map((weight, i) => ({ feature: VALUE_FEATURE_NAMES[i]!, weight, i }))
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.i - b.i)
      .map(({ feature, weight }) => ({ feature, weight })),
    modelPath,
    modelHash,
  };

  // 3. write
  mkdirSync(outDir, { recursive: true });
  writeModelFile(modelPath, doc, { force: opts.force ?? false });
  const reportJsonPath = join(outDir, 'train-report.json');
  const reportMdPath = join(outDir, 'train-report.md');
  writeAtomic(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeAtomic(reportMdPath, renderTrainReport(report));
  io.stdout.write(
    `value-train: ${data.rows.length} rows, ${data.games} games; train ${report.split.train.rows} rows / validation ${report.split.validation.rows} rows\n` +
      `chosen lambda ${selection.lambda} (validation log-loss ${fmt(selection.table.find((t) => t.lambda === selection.lambda)!.validationLogLoss)}); ` +
      `train AUC ${fmtAuc(report.metrics.train.auc)}, validation AUC ${fmtAuc(report.metrics.validation.auc)}; ` +
      `${fit.converged ? 'converged' : 'NOT converged'} after ${fit.iterations} iterations\n` +
      `wrote ${modelPath}, ${reportJsonPath} and ${reportMdPath}\n`,
  );
  return { report, modelPath, reportJsonPath, reportMdPath };
}

const fmt = (x: number): string => x.toFixed(6);
const fmtAuc = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(4));
const fmtW = (x: number): string => x.toPrecision(6);

function metricsTable(m: FitMetrics): string[] {
  const row = (name: string, x: { n: number; logLoss: number; accuracy: number; auc: number | null }): string =>
    `| ${name} | ${x.n} | ${fmt(x.logLoss)} | ${x.accuracy.toFixed(4)} | ${fmtAuc(x.auc)} |`;
  return ['| scenario | rows | log-loss | accuracy | AUC |', '|---|---:|---:|---:|---:|', row('all (pooled)', m), ...Object.entries(m.perScenario).map(([id, x]) => row(id, x))];
}

/** The English report for the experiment notes. */
export function renderTrainReport(r: TrainReport): string {
  const L: string[] = [];
  L.push('# Learned value: training report', '');
  L.push('## Data', '');
  L.push(`- config: \`${r.config.path}\` (lambdas ${r.config.lambdas.join(', ')}; validation modulo ${r.config.validationModulo})`);
  L.push(`- data hash (sha256 of the rows files concatenated in the order given): \`${r.dataHash}\``);
  for (const f of r.rowsFiles) L.push(`- rows file \`${f.path}\`: ${f.rows} rows, ${f.games} games, sha256 \`${f.sha256}\``);
  L.push(`- seed prefix of the training games: ${TRAIN_SEED_PREFIX}; test rows are never read`);
  L.push(`- trainer commit: \`${r.provenance.trainerCommit}\`; engine pin: \`${r.provenance.enginePin}\``, '');
  L.push('## Split', '');
  L.push(`Every (scenario, baseSeed) cluster goes to validation when fnv1a32(scenario|baseSeed) % ${r.config.validationModulo} is 0, else to train.`, '');
  L.push('| scenario | split | games | rows | clusters |', '|---|---|---:|---:|---:|');
  const line = (id: string, split: string, c: SplitCounts): string => `| ${id} | ${split} | ${c.games} | ${c.rows} | ${c.clusters} |`;
  L.push(line('all', 'train', r.split.train), line('all', 'validation', r.split.validation));
  for (const [id, s] of Object.entries(r.split.perScenario)) L.push(line(id, 'train', s.train), line(id, 'validation', s.validation));
  L.push('', '## Regularisation', '');
  L.push('Chosen on the validation split only: the lowest mean validation log-loss, a tie going to the larger lambda.', '');
  L.push('| lambda | train log-loss | validation log-loss | iterations | converged |', '|---:|---:|---:|---:|---|');
  for (const t of r.lambdaTable) L.push(`| ${t.lambda} | ${fmt(t.trainLogLoss)} | ${fmt(t.validationLogLoss)} | ${t.iterations} | ${t.converged ? 'yes' : 'no'} |`);
  L.push('', `Chosen lambda: **${r.chosenLambda}**.`, '');
  L.push('## Final model', '');
  L.push(`Fitted on the train split with lambda ${r.chosenLambda} (no refit on train + validation): ${r.convergence.converged ? 'converged' : 'did NOT converge'} after ${r.convergence.iterations} iterations (at most 50, tolerance 1e-9). Model hash \`${r.modelHash}\`, written to \`${r.modelPath}\`.`, '');
  L.push('### Train split', '', ...metricsTable(r.metrics.train), '');
  L.push('### Validation split', '', ...metricsTable(r.metrics.validation), '');
  L.push('## Weights', '');
  L.push(`Weights of the standardised features, sorted by absolute value; bias ${fmtW(r.bias)}.`, '');
  L.push('| feature | weight |', '|---|---:|');
  for (const w of r.weights) L.push(`| ${w.feature} | ${fmtW(w.weight)} |`);
  return `${L.join('\n')}\n`;
}
