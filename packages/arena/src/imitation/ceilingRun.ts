import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  CEILING_EXPLANATION,
  CEILING_THRESHOLDS,
  CeilingAccumulator,
  ceilingTable,
  ceilingUnlistedNote,
  evaluateCeilingConditions,
  type CeilingCondition,
  type CeilingStats,
  type CeilingThresholds,
} from './ceiling';
import { DatasetError, readDataset, type SplitName } from './dataset';

/**
 * `arena imitation-ceiling --dataset <dir> --split train|validation [--out <dir>]` (IMF-004): the separability ceiling of a split of the dataset (see
 * `ceiling.ts`), overall and per action type, and, on the VALIDATION split, the stop conditions of the experiment: the ceiling over all decisions below 0.90
 * or the ceiling of `move.step` below 0.85 is a failed check (exit code 2, the refusal code) that names the condition and its threshold. The thresholds are
 * constants; the only override is the `thresholds` of the deps (a test hook, never a flag).
 *
 * The command reads only the TRAIN and VALIDATION splits: the test split is not an option and is refused ALWAYS, before the dataset is opened (the test split is
 * opened once, by the gate of IME-002, and never before the model file is written, IMD-004 / IMP-001). On the train split the numbers are reported and decide
 * nothing (the conditions of IMF-004 are on the validation split).
 *
 * `--out` writes `imitation-ceiling.json` (the verdict record: the numbers and the thresholds) and `imitation-ceiling.md`; without it nothing is written.
 */
export class ImitationCeilingRefusal extends Error {}

export interface CeilingRunOptions {
  dataset: string;
  /** `train` or `validation`; anything else, `test` included, is refused. */
  split: string;
  out?: string;
  commandLine: string;
}

export interface CeilingRunDeps {
  /** Test seam: called for every sample the reader decodes (by split). */
  onDecode?: (split: SplitName) => void;
  /** Test hook: other thresholds than the spec's. Not reachable from the command line. */
  thresholds?: Partial<CeilingThresholds>;
}

export interface CeilingRecord {
  schema: 1;
  split: 'train' | 'validation';
  featureSchema: number;
  /** `pass` / `fail` on the validation split; `informational` on the train split (it decides nothing). */
  verdict: 'pass' | 'fail' | 'informational';
  pass: boolean | null;
  reason: string;
  thresholds: CeilingThresholds;
  conditions: CeilingCondition[];
  overall: { decisions: number; ceiling: number | null };
  perActionType: CeilingStats['perActionType'];
  unlisted: CeilingStats['unlisted'];
  /** Decisions with a single candidate that the reader met (there are none in a dataset of the extractor: they are no sample). */
  skippedForced: number;
  dataset: { path: string; hash: string; counts: { train: number; validation: number; test: number } };
  command: string;
}

export interface CeilingRunResult {
  /** 0 for a pass or an informational report, 2 for a failed check. */
  exitCode: 0 | 2;
  record: CeilingRecord;
  jsonPath: string | null;
  mdPath: string | null;
}

const f4 = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(4));

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** The English report. */
export function renderCeilingReport(r: CeilingRecord): string {
  const L: string[] = [];
  L.push(`# Separability ceiling, ${r.split} split (IMF-004)`, '');
  if (r.verdict === 'informational') L.push(`The ${r.split} split is reported and decides nothing: the stop conditions of IMF-004 are on the validation split.`, '');
  else L.push(`**${r.verdict}**: ${r.reason}`, '');
  L.push(CEILING_EXPLANATION, '');
  L.push('## Result', '', `- decisions: ${r.overall.decisions}`, `- ceiling over all decisions: ${f4(r.overall.ceiling)}`, '');
  L.push('## Per action type', '', ...ceilingTable({ decisions: r.overall.decisions, ceiling: r.overall.ceiling, perActionType: r.perActionType, unlisted: r.unlisted, minTypeDecisions: r.thresholds.minTypeDecisions }), '');
  L.push(ceilingUnlistedNote({ decisions: r.overall.decisions, ceiling: r.overall.ceiling, perActionType: r.perActionType, unlisted: r.unlisted, minTypeDecisions: r.thresholds.minTypeDecisions }), '');
  if (r.conditions.length > 0) {
    L.push('## Conditions', '', `The experiment stops, before any training, when a ceiling of the validation split is below its threshold (fixed before the result was known: ${r.thresholds.overall.toFixed(2)} over all decisions, ${r.thresholds.moveStep.toFixed(2)} for move.step).`, '');
    L.push('| condition | value | threshold | verdict |', '|---|---:|---:|---|');
    for (const c of r.conditions) L.push(`| ${c.description} | ${f4(c.value)} | ${c.threshold.toFixed(2)} | ${c.pass ? 'pass' : 'FAIL'} |`);
    L.push('');
    for (const c of r.conditions) if (!c.pass) L.push(`- ${c.reason}`);
    if (r.conditions.some((c) => !c.pass)) L.push('', 'The experiment stops here and is reported: nothing is trained.', '');
    else L.push('A passing ceiling is a necessary condition and not evidence of strength: the acceptance decides (IMF-005).', '');
  }
  L.push('## Setup', '', `- command: \`${r.command}\``, `- dataset: \`${r.dataset.path}\`, hash (sha256 of manifest.json) \`${r.dataset.hash}\`; ${r.dataset.counts.train} train, ${r.dataset.counts.validation} validation, ${r.dataset.counts.test} test samples; feature schema ${r.featureSchema}`);
  L.push(`- read: the ${r.split} split only (the test split is opened once, by the gate of IME-002)`, '');
  return `${L.join('\n')}\n`;
}

/** Runs the command; see the module comment. Throws `ImitationCeilingRefusal` for every refusal (exit code 2) that comes before anything is written. */
export async function runImitationCeiling(opts: CeilingRunOptions, io: { stdout: { write(s: string): unknown } }, deps: CeilingRunDeps = {}): Promise<CeilingRunResult> {
  // the test split first: refused always, before the dataset is looked at
  if (opts.split === 'test') {
    throw new ImitationCeilingRefusal(
      '--split test is refused: the test split is opened once, by the gate of IME-002 (arena imitation-gate), and never before the model file is written; this command reads only the train and validation splits (IMF-004)',
    );
  }
  if (opts.split !== 'train' && opts.split !== 'validation') throw new ImitationCeilingRefusal(`--split must be train or validation, got "${opts.split}"`);
  const split: 'train' | 'validation' = opts.split;
  const thresholds: CeilingThresholds = { ...CEILING_THRESHOLDS, ...(deps.thresholds ?? {}) };
  const datasetDir = resolve(opts.dataset);
  const manifestPath = join(datasetDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new ImitationCeilingRefusal(`--dataset ${datasetDir} has no manifest.json`);
  const hash = createHash('sha256').update(readFileSync(manifestPath)).digest('hex');
  let reader: ReturnType<typeof readDataset>;
  try {
    reader = readDataset(datasetDir, { splits: [split], ...(deps.onDecode ? { onDecode: deps.onDecode } : {}) });
  } catch (e) {
    if (e instanceof DatasetError) throw new ImitationCeilingRefusal(e.message);
    throw e;
  }
  const manifest = reader.manifest;
  const acc = new CeilingAccumulator();
  let skippedForced = 0;
  try {
    for (const s of reader.samples()) {
      if (s.candidates.length < 2) {
        skippedForced++;
        continue;
      }
      acc.add(s.candidates, s.chosen, manifest.actionTypes[s.candidates[s.chosen]!.typeIndex]!);
    }
  } catch (e) {
    if (e instanceof DatasetError) throw new ImitationCeilingRefusal(e.message);
    throw e;
  }
  const stats = acc.result(thresholds.minTypeDecisions);
  const conditions = split === 'validation' ? evaluateCeilingConditions(stats, thresholds) : [];
  const failed = conditions.filter((c) => !c.pass);
  const verdict: CeilingRecord['verdict'] = split === 'train' ? 'informational' : failed.length === 0 ? 'pass' : 'fail';
  const record: CeilingRecord = {
    schema: 1,
    split,
    featureSchema: manifest.featureSchema,
    verdict,
    pass: verdict === 'informational' ? null : verdict === 'pass',
    reason:
      verdict === 'informational'
        ? 'the train split is reported only'
        : verdict === 'pass'
          ? `the ceiling over all decisions ${f4(stats.ceiling)} is not below ${thresholds.overall.toFixed(2)} and the ceiling of move.step is not below ${thresholds.moveStep.toFixed(2)}`
          : failed.map((c) => c.reason).join('; '),
    thresholds,
    conditions,
    overall: { decisions: stats.decisions, ceiling: stats.ceiling },
    perActionType: stats.perActionType,
    unlisted: stats.unlisted,
    skippedForced,
    dataset: { path: datasetDir, hash, counts: { train: manifest.counts.perSplit.train.samples, validation: manifest.counts.perSplit.validation.samples, test: manifest.counts.perSplit.test.samples } },
    command: opts.commandLine,
  };
  let jsonPath: string | null = null;
  let mdPath: string | null = null;
  if (opts.out !== undefined) {
    const outDir = resolve(opts.out);
    mkdirSync(outDir, { recursive: true });
    jsonPath = join(outDir, 'imitation-ceiling.json');
    mdPath = join(outDir, 'imitation-ceiling.md');
    writeAtomic(jsonPath, `${JSON.stringify(record, null, 2)}\n`);
    writeAtomic(mdPath, renderCeilingReport(record));
  }
  io.stdout.write(`imitation-ceiling: ${split} split of ${datasetDir}: ${stats.decisions} decisions, ceiling over all decisions ${f4(stats.ceiling)}\n`);
  for (const t of stats.perActionType) io.stdout.write(`  ${t.actionType}: ${t.decisions} decisions, ceiling ${f4(t.ceiling)}\n`);
  io.stdout.write(`  ${ceilingUnlistedNote(stats)}\n`);
  io.stdout.write(`verdict: ${verdict}${verdict === 'fail' ? ' (the experiment stops before any training)' : ''}\n`);
  if (jsonPath !== null) io.stdout.write(`wrote ${jsonPath} and ${mdPath}\n`);
  return { exitCode: verdict === 'fail' ? 2 : 0, record, jsonPath, mdPath };
}
