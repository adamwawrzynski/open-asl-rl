import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gameFiles, readSummaries } from '../record';
import {
  FEATCOST_DECISIONS,
  FEATCOST_MAX_CORE_SECONDS,
  FEATCOST_SEED,
  FeatcostSamplesError,
  evaluateFeatcost,
  parseFeatcostSamples,
  summarizeFeatcost,
  summarizeStudentDecisions,
  type FeatcostSamples,
  type FeatcostSummary,
  type FeatcostVerdict,
  type R5StudentDecisions,
  type TimeStat,
} from './featcost';

/**
 * `arena imitation-featcost --samples <featcost-samples.json> --r5-accept <dir> [--dataset <dir>] [--engine-pin <commit>] [--out <dir>] [--pilot]` (IMF-004): the
 * projected cost of the schema 2 featurisation of one game. It reads the samples file of the fork sampler (2000 decisions drawn by a fixed seed from the TRAIN
 * split of the recorded games, timed with schema 2 and schema 1 on cold views) and the R5 acceptance record (the number of decisions per game of the student
 * arm: `searchStats.<seat>.decisions` of every game record whose seat played `imit`, checked against the aggregates of validation.json), and projects
 *   cost of one game = MEAN per-decision schema 2 time x MEDIAN decisions per game of the R5 student arm,
 * which must not be above 3.0 core-seconds (a constant; the only override is the `maxCoreSeconds` of the deps, a test hook). The median and p90 of the times
 * are reported next to the mean, with the machine load before and after (from the samples file) and the schema 1 timings for comparison.
 *
 * It reads no sample of any dataset: the samples file only, the R5 records' summaries, and, when `--dataset` is given, the dataset's manifest.json (its sha256
 * must be the one the sampler recorded). A samples file that is not the IMF-004 draw (not 2000 decisions, not the fixed seed, a pilot) is refused; a PILOT file
 * is accepted only with `--pilot`, and then the report says it is not the IMF-004 measurement and the verdict is `pilot` (exit 0).
 *
 * Exit code 0 for a pass (or a pilot report), 2 for a failed check or a refusal. `--out` writes `imitation-featcost.json` and `.md`; without it nothing is written.
 * The decisions per game are `searchStats.decisions` of the student seat: every call of the bot, forced decisions included (they cost no featurisation), so the
 * projection is an upper bound of the featurisation of a game.
 */
export class ImitationFeatcostRefusal extends Error {}

export interface FeatcostRunOptions {
  samples: string;
  r5Accept: string;
  /** The dataset directory the draw was made from: only its manifest.json is read. */
  dataset?: string;
  /** The engine commit the sampler must have run at (the full commit or a prefix of 7 or more). */
  enginePin?: string;
  out?: string;
  /** The samples file is a pilot: report it as such. */
  pilot?: boolean;
  commandLine: string;
}

export interface FeatcostRunDeps {
  /** Test hook: another threshold than 3.0. Not reachable from the command line. */
  maxCoreSeconds?: number;
}

export interface FeatcostRecord {
  schema: 1;
  pilot: boolean;
  verdict: FeatcostVerdict['verdict'];
  pass: boolean;
  reason: string;
  threshold: { maxCoreSeconds: number };
  projection: { meanMsSchema2: number; decisionsPerGame: number; coreSeconds: number; meanMsSchema1: number; coreSecondsSchema1: number };
  schema2: TimeStat;
  schema1: TimeStat;
  perScenario: FeatcostSummary['perScenario'];
  r5: { dir: string; games: number; decisionsPerGame: R5StudentDecisions; validation: { games: number; decisions: number } };
  load: { before: number[]; after: number[] };
  samples: { path: string; sha256: string; enginePin: string; config: FeatcostSamples['config']; source: FeatcostSamples['source'] };
  command: string;
}

export interface FeatcostRunResult {
  exitCode: 0 | 2;
  record: FeatcostRecord;
  jsonPath: string | null;
  mdPath: string | null;
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const ms3 = (x: number): string => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const loadText = (l: readonly number[]): string => `${l.map((x) => x.toFixed(2)).join(', ')} (1, 5, 15 minutes)`;

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function readJson(path: string, flag: string): unknown {
  if (!existsSync(path)) throw new ImitationFeatcostRefusal(`${flag} ${path} does not exist`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ImitationFeatcostRefusal(`${flag} ${path} cannot be read as JSON (${(e as Error).message})`);
  }
}

/**
 * The decisions per game of the student arm of the R5 acceptance record: every game record with a seat whose bot id is `imit` (the student, as attacker or as
 * defender) gives `searchStats.<seat>.decisions`; the games and the decisions must add up to the aggregates of `validation.json` (`student.searchStats`).
 */
export function readR5StudentDecisions(dir: string): { perGame: number[]; validation: { games: number; decisions: number } } {
  const flag = '--r5-accept';
  const vPath = join(dir, 'validation.json');
  if (!existsSync(dir)) throw new ImitationFeatcostRefusal(`${flag} ${dir} does not exist`);
  if (!existsSync(vPath)) throw new ImitationFeatcostRefusal(`${flag} ${dir} has no validation.json: it must be the output directory of "arena validate --mode imitation" (the acceptance record)`);
  const v = readJson(vPath, `${flag} validation.json`);
  const stats = isRecord(v) && isRecord(v['student']) ? (v['student'] as Record<string, unknown>)['searchStats'] : undefined;
  if (!isRecord(v) || v['mode'] !== 'imitation') throw new ImitationFeatcostRefusal(`${flag} ${vPath}: mode is ${JSON.stringify(isRecord(v) ? (v['mode'] ?? null) : null)}, expected "imitation" (the acceptance of IME-004)`);
  if (!isRecord(stats) || typeof stats['games'] !== 'number' || typeof stats['decisions'] !== 'number') throw new ImitationFeatcostRefusal(`${flag} ${vPath}: student.searchStats.{games, decisions} are missing`);
  const validation = { games: stats['games'], decisions: stats['decisions'] };
  const files = gameFiles(dir);
  if (files.length === 0) throw new ImitationFeatcostRefusal(`${flag} ${dir} has no games-*.jsonl.gz: the decisions per game are read from the game records`);
  const perKey = new Map<string, number>();
  for (const f of files) {
    readSummaries(join(dir, f), (s) => {
      for (const [seat, bot] of Object.entries(s.bots)) {
        if (bot.id !== 'imit' || perKey.has(s.key)) continue;
        const d = s.searchStats?.[seat]?.decisions;
        if (typeof d !== 'number' || !Number.isFinite(d)) throw new ImitationFeatcostRefusal(`${flag} ${join(dir, f)}: the student game ${s.key} has no searchStats.${seat}.decisions: the decisions of the game are unknown`);
        perKey.set(s.key, d);
      }
    });
  }
  const perGame = [...perKey.values()];
  if (perGame.length === 0) throw new ImitationFeatcostRefusal(`${flag} ${dir}: no game of the student arm (a seat with the bot imit) in its records`);
  const total = perGame.reduce((a, b) => a + b, 0);
  if (perGame.length !== validation.games || total !== validation.decisions) {
    throw new ImitationFeatcostRefusal(`${flag} ${dir}: the game records hold ${perGame.length} student games with ${total} decisions, validation.json says ${validation.games} games with ${validation.decisions} decisions: the records are not those of the acceptance`);
  }
  return { perGame, validation };
}

/** The English report. */
export function renderFeatcostReport(r: FeatcostRecord): string {
  const L: string[] = [];
  L.push('# Featurisation cost, schema 2 (IMF-004)', '');
  if (r.pilot) L.push('> **PILOT: NOT the IMF-004 measurement.** The samples are a pilot draw (a few games or decisions); the numbers show the pipeline and decide nothing.', '');
  L.push(`**${r.verdict}**: ${r.reason}`, '');
  L.push(
    'Cost of one game = the MEAN per-decision time of featurising a decision (the context plus every candidate) with schema 2 times the MEDIAN number of decisions per game of the R5 student arm. The mean, not the median: a few large fire decisions with hundreds of candidates dominate the cost of a game, so the median would understate it. The threshold is 3.0 core-seconds, a margin under the PC3 limit (PC3 itself is decided by the acceptance, not by this projection).',
    '',
  );
  L.push('## Projection', '', '| | mean ms / decision | decisions per game (median, R5 student arm) | projected core-seconds per game |', '|---|---:|---:|---:|');
  L.push(`| schema 2 | ${ms3(r.projection.meanMsSchema2)} | ${r.projection.decisionsPerGame} | ${ms3(r.projection.coreSeconds)} |`);
  L.push(`| schema 1 (comparison) | ${ms3(r.projection.meanMsSchema1)} | ${r.projection.decisionsPerGame} | ${ms3(r.projection.coreSecondsSchema1)} |`, '');
  L.push(`Threshold: ${r.threshold.maxCoreSeconds.toFixed(1)} core-seconds (schema 2). Verdict: ${r.verdict}.`, '');
  L.push('## Time to featurise one decision, in milliseconds', '', `${r.schema2.n} decisions drawn by the fixed seed \`${r.samples.config.seed}\` from the train split, cold views (a fresh view object per timed call), ${r.samples.config.calls} timed call${r.samples.config.calls === 1 ? '' : 's'} per decision and schema.`, '');
  L.push('| schema | mean | median | p90 | max |', '|---|---:|---:|---:|---:|');
  L.push(`| 2 | ${ms3(r.schema2.mean)} | ${ms3(r.schema2.median)} | ${ms3(r.schema2.p90)} | ${ms3(r.schema2.max)} |`);
  L.push(`| 1 | ${ms3(r.schema1.mean)} | ${ms3(r.schema1.median)} | ${ms3(r.schema1.p90)} | ${ms3(r.schema1.max)} |`, '');
  L.push('Per scenario:', '', '| scenario | decisions | mean candidates | schema 2 mean | schema 2 median | schema 2 p90 | schema 1 mean | schema 1 median | schema 1 p90 |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [sc, c] of Object.entries(r.perScenario)) L.push(`| ${sc} | ${c.decisions} | ${c.meanCandidates.toFixed(1)} | ${ms3(c.schema2.mean)} | ${ms3(c.schema2.median)} | ${ms3(c.schema2.p90)} | ${ms3(c.schema1.mean)} | ${ms3(c.schema1.median)} | ${ms3(c.schema1.p90)} |`);
  L.push('');
  const d = r.r5.decisionsPerGame;
  L.push('## Decisions per game of the R5 student arm', '', `Read from the game records of the R5 acceptance (\`${r.r5.dir}\`): \`searchStats.<seat>.decisions\` of the seat that played \`imit\`; ${d.games} games, ${d.total} decisions in all, which are the aggregates of its validation.json (${r.r5.validation.games} games, ${r.r5.validation.decisions} decisions).`, '');
  L.push('| games | median | mean | p90 | min | max |', '|---:|---:|---:|---:|---:|---:|', `| ${d.games} | ${d.median} | ${d.mean.toFixed(1)} | ${d.p90} | ${d.min} | ${d.max} |`, '');
  L.push('The decisions of a game count every call of the bot, forced decisions (one legal action, no featurisation) included: the projection is an upper bound of the featurisation of a game, and it leaves out scoring.', '');
  L.push('## Setup', '');
  L.push(`- command: \`${r.command}\``);
  L.push(`- samples: \`${r.samples.path}\` (sha256 \`${r.samples.sha256}\`), the output of the fork sampler \`eval/featcost.eval.ts\` at the engine commit \`${r.samples.enginePin}\``);
  L.push(`- draw: ${r.samples.config.decisions} decisions, seed \`${r.samples.config.seed}\`, split ${r.samples.config.split}, ${r.samples.config.calls} call(s) per decision and schema (the decision's time is their median), ${r.samples.config.warmup} warm-up calls; schema 2 is timed first, schema 1 second on the same decision, so schema 1 may profit from caches the schema 2 call warmed: its numbers are for comparison only`);
  const s = r.samples.source;
  L.push(`- records: \`${s.dir}\` (${s.files.join(', ')}); ${s.gamesSeen} games read, ${s.gamesUsed} train games used; ${s.trainDecisions} train decisions counted (the manifest ${s.manifest.path} has ${s.manifest.trainSamples} train samples, sha256 \`${s.manifest.sha256}\`); teacher \`${s.manifest.teacher.id}\` (${s.manifest.teacher.paramsHash}); seed prefixes ${s.seedPrefixes.join(', ')}${s.pilot ? '; PILOT' : ''}`);
  L.push(`- machine load average before the timing: ${loadText(r.load.before)}`);
  L.push(`- machine load average after the timing: ${loadText(r.load.after)}`);
  L.push('- the numbers are wall time of one process: read them with the load averages above; the sampler is to be run alone on a quiet machine', '');
  return `${L.join('\n')}\n`;
}

/** Runs the command; see the module comment. Throws `ImitationFeatcostRefusal` for every refusal (exit code 2) that comes before anything is written. */
export function runImitationFeatcost(opts: FeatcostRunOptions, io: { stdout: { write(s: string): unknown }; stderr?: { write(s: string): unknown } }, deps: FeatcostRunDeps = {}): FeatcostRunResult {
  const maxCoreSeconds = deps.maxCoreSeconds ?? FEATCOST_MAX_CORE_SECONDS;
  const samplesPath = resolve(opts.samples);
  const r5Dir = resolve(opts.r5Accept);
  const pilot = opts.pilot === true;
  if (!existsSync(samplesPath)) throw new ImitationFeatcostRefusal(`--samples ${samplesPath} does not exist: it is the output of the fork sampler eval/featcost.eval.ts`);
  const bytes = readFileSync(samplesPath);
  let samples: FeatcostSamples;
  try {
    samples = parseFeatcostSamples(JSON.parse(bytes.toString('utf8')));
  } catch (e) {
    if (e instanceof FeatcostSamplesError) throw new ImitationFeatcostRefusal(`--samples ${samplesPath}: ${e.message}`);
    if (e instanceof SyntaxError) throw new ImitationFeatcostRefusal(`--samples ${samplesPath} cannot be read as JSON (${e.message})`);
    throw e;
  }
  const at = `--samples ${samplesPath}:`;
  if (samples.source.pilot && !pilot) throw new ImitationFeatcostRefusal(`${at} the file is a pilot draw (a few games or decisions), NOT the IMF-004 measurement: run the sampler without COST_PILOT for the check, or pass --pilot to report it as a pilot`);
  if (pilot && !samples.source.pilot) throw new ImitationFeatcostRefusal(`${at} --pilot is for a pilot samples file, and this one is a measurement draw: the check is not reported as a pilot`);
  if (!samples.source.pilot) {
    if (samples.config.decisions !== FEATCOST_DECISIONS) throw new ImitationFeatcostRefusal(`${at} it holds ${samples.config.decisions} decisions, IMF-004 draws ${FEATCOST_DECISIONS}`);
    if (samples.config.seed !== FEATCOST_SEED) throw new ImitationFeatcostRefusal(`${at} the draw seed is "${samples.config.seed}", IMF-004 fixes "${FEATCOST_SEED}"`);
    if (samples.source.trainDecisions !== samples.source.manifest.trainSamples) throw new ImitationFeatcostRefusal(`${at} the sampler counted ${samples.source.trainDecisions} train decisions, the manifest it names has ${samples.source.manifest.trainSamples}: the records are not those of the dataset`);
  }
  if (opts.enginePin !== undefined) {
    const pin = opts.enginePin;
    const same = samples.enginePin === pin || (pin.length >= 7 && samples.enginePin.startsWith(pin));
    if (!same) throw new ImitationFeatcostRefusal(`${at} the sampler ran with the engine at ${samples.enginePin}, --engine-pin is ${pin}`);
  }
  if (opts.dataset !== undefined) {
    const mp = join(resolve(opts.dataset), 'manifest.json');
    if (!existsSync(mp)) throw new ImitationFeatcostRefusal(`--dataset ${resolve(opts.dataset)} has no manifest.json`);
    const h = sha256(readFileSync(mp));
    if (h !== samples.source.manifest.sha256) throw new ImitationFeatcostRefusal(`${at} the draw was made from the dataset whose manifest.json has sha256 ${samples.source.manifest.sha256}, --dataset ${mp} has ${h}: the samples are not of this dataset`);
  }
  const r5 = readR5StudentDecisions(r5Dir);

  const summary = summarizeFeatcost(samples);
  const decisionsPerGame = summarizeStudentDecisions(r5.perGame);
  const verdict = evaluateFeatcost({ summary, decisionsPerGame: decisionsPerGame.median, maxCoreSeconds, pilot: samples.source.pilot });
  const record: FeatcostRecord = {
    schema: 1,
    pilot: samples.source.pilot,
    verdict: verdict.verdict,
    pass: verdict.pass,
    reason: verdict.reason,
    threshold: { maxCoreSeconds },
    projection: { meanMsSchema2: summary.schema2.mean, decisionsPerGame: decisionsPerGame.median, coreSeconds: verdict.coreSeconds, meanMsSchema1: summary.schema1.mean, coreSecondsSchema1: verdict.coreSecondsSchema1 },
    schema2: summary.schema2,
    schema1: summary.schema1,
    perScenario: summary.perScenario,
    r5: { dir: r5Dir, games: decisionsPerGame.games, decisionsPerGame, validation: r5.validation },
    load: { before: samples.loadavgBefore, after: samples.loadavgAfter },
    samples: { path: samplesPath, sha256: sha256(bytes), enginePin: samples.enginePin, config: samples.config, source: samples.source },
    command: opts.commandLine,
  };
  let jsonPath: string | null = null;
  let mdPath: string | null = null;
  if (opts.out !== undefined) {
    const outDir = resolve(opts.out);
    mkdirSync(outDir, { recursive: true });
    jsonPath = join(outDir, 'imitation-featcost.json');
    mdPath = join(outDir, 'imitation-featcost.md');
    writeAtomic(jsonPath, `${JSON.stringify(record, null, 2)}\n`);
    writeAtomic(mdPath, renderFeatcostReport(record));
  }
  const s2 = summary.schema2;
  const s1 = summary.schema1;
  io.stdout.write(
    `imitation-featcost: ${s2.n} decisions; schema 2 per decision: mean ${ms3(s2.mean)} ms, median ${ms3(s2.median)}, p90 ${ms3(s2.p90)}; schema 1: mean ${ms3(s1.mean)} ms, median ${ms3(s1.median)}, p90 ${ms3(s1.p90)}\n` +
      `machine load average before ${loadText(samples.loadavgBefore)}, after ${loadText(samples.loadavgAfter)}\n` +
      `R5 student arm: ${decisionsPerGame.games} games, median ${decisionsPerGame.median} decisions per game\n` +
      `projected cost of one game, schema 2: ${verdict.coreSeconds.toFixed(3)} core-seconds (schema 1: ${verdict.coreSecondsSchema1.toFixed(3)}), threshold ${maxCoreSeconds.toFixed(1)}\n` +
      `verdict: ${verdict.verdict}${samples.source.pilot ? ' (PILOT: NOT the IMF-004 measurement)' : ''}\n` +
      (jsonPath !== null ? `wrote ${jsonPath} and ${mdPath}\n` : ''),
  );
  return { exitCode: verdict.verdict === 'fail' ? 2 : 0, record, jsonPath, mdPath };
}
