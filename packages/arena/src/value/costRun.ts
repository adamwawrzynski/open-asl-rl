import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ValueCostInputError, parseCostSamples, renderCostReport, summarizeCosts, type CostSamples, type CostSummary } from './cost';

export interface CostRunOptions {
  /** The samples file of the fork's sampler. */
  samples: string;
  /** The Markdown report to write. */
  report: string;
  /** The summary JSON to write, when given. */
  out?: string;
  force?: boolean;
  /** The command line the report quotes. */
  commandLine: string;
}

/** The summary JSON: the numbers of the report with the provenance of the samples. */
export interface CostSummaryFile extends CostSummary {
  schema: 1;
  modelHash: string;
  enginePin: string;
  loadavgBefore: number[];
  loadavgAfter: number[];
  config: CostSamples['config'];
  source: CostSamples['source'];
}

function writeAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function readSamples(path: string): CostSamples {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ValueCostInputError(`--samples ${path}: cannot be read as JSON (${(e as Error).message})`);
  }
  try {
    return parseCostSamples(doc);
  } catch (e) {
    if (e instanceof ValueCostInputError) throw new ValueCostInputError(`--samples ${path}: ${e.message}`);
    throw e;
  }
}

/**
 * `arena value-cost-report` (VEX-003): validates the samples file, computes the median and p90 of each kind per scenario and
 * pooled, the ratio learned / evaluate and the share of a rollout, and writes the report (and the summary JSON). Plays no game,
 * starts no pool. Every refusal (a `ValueCostInputError`) comes before anything is written.
 */
export function runValueCostReport(opts: CostRunOptions, io: { stdout: { write(s: string): unknown } }): { summary: CostSummaryFile; reportPath: string; outPath: string | null } {
  const samplesPath = resolve(opts.samples);
  const reportPath = resolve(opts.report);
  const outPath = opts.out === undefined ? null : resolve(opts.out);

  // 1. everything that can be refused, before anything is written
  const samples = readSamples(samplesPath);
  for (const [flag, p] of [['--report', reportPath], ['--out', outPath]] as const) {
    if (p === null) continue;
    if (existsSync(p) && statSync(p).isDirectory()) throw new ValueCostInputError(`${flag} ${p} is a directory`);
    if (!opts.force && existsSync(p)) throw new ValueCostInputError(`${flag} ${p} already exists; pass --force to overwrite it`);
  }

  // 2. compute and write
  const summary = summarizeCosts(samples);
  const file: CostSummaryFile = {
    schema: 1,
    modelHash: samples.modelHash,
    enginePin: samples.enginePin,
    loadavgBefore: samples.loadavgBefore,
    loadavgAfter: samples.loadavgAfter,
    config: samples.config,
    source: samples.source,
    ...summary,
  };
  writeAtomic(reportPath, renderCostReport(samples, summary, opts.commandLine));
  if (outPath !== null) writeAtomic(outPath, `${JSON.stringify(file, null, 2)}\n`);

  const p = summary.pooled;
  io.stdout.write(
    `value-cost-report: ${p.positions} positions in the five scenarios; evaluate median ${p.evaluate.median.toFixed(3)} ms (p90 ${p.evaluate.p90.toFixed(3)}), learned median ${p.learned.median.toFixed(3)} ms (p90 ${p.learned.p90.toFixed(3)}), rollout median ${p.rollout.median.toFixed(3)} ms\n` +
      `wrote ${reportPath}${outPath === null ? '' : ` and ${outPath}`}\n`,
  );
  return { summary: file, reportPath, outPath };
}
