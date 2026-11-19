import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { rulesetFor, scenarioById } from '@asl/content';
import { scenarioRuleset } from '@asl/rules';
import { MlflowClient, logRunSafely, type RunArtifact, type RunSummary } from './mlflow';
import { runTasks } from './pool';
import { collectEnv, collectGit, newRunId, toRunRef, type RunManifest } from './provenance';
import { readRecords, verifyRecord, type GameRecord, type LosMode, type RecordMode } from './record';
import { buildLeaderboard, renderHtml, renderMarkdown, type LeaderboardData, type LeaderboardOptions } from './report';
import type { GameTask } from './play';
import { ALL_STARTER_KIT, R1_SCENARIOS, expandTasks, pending } from './tasks';

/** Where the CLI writes; `env` stands in for `process.env` (tests pass their own). */
export interface CliIo {
  stdout: { write(s: string): unknown };
  stderr: { write(s: string): unknown; isTTY?: boolean };
  env?: Record<string, string | undefined>;
}

/** A bad invocation: reported with exit code 2, before anything is written. */
class UsageError extends Error {}

const DEFAULT_MLFLOW_URI = 'http://127.0.0.1:5000';
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ENGINE_DIR = join(REPO_ROOT, 'vendor', 'open-asl');
const GAMES_FILE = /^games-\d+\.jsonl\.gz$/;
const RECORD_MODES: RecordMode[] = ['trajectory', 'events', 'actions'];
const LOS_MODES: LosMode[] = ['grid', 'pixel'];

const DEFAULTS = {
  games: 100,
  los: 'grid' as LosMode,
  record: 'trajectory' as RecordMode,
  seedPrefix: 'arena',
  maxSteps: 6000,
  workers: Math.max(1, availableParallelism() - 2),
};

export const USAGE = `Usage: pnpm arena <command> [options]

Commands:
  arena run --bots <id,id,...> --scenarios <all|r1|id,id,...> --out <dir> [options]
      Plays every pair of the bots (each bot also against itself) on every scenario and writes
      run.json (the run manifest), diffs/<hash>.patch (local changes), games-NNNN.jsonl.gz
      (one record per game), leaderboard.md and leaderboard.html into <dir>.
      --games <n>          games per pair and side assignment, positive and even (default ${DEFAULTS.games})
      --los <grid|pixel>   line-of-sight mode (default ${DEFAULTS.los})
      --record <mode>      trajectory | events | actions (default ${DEFAULTS.record})
      --seed-prefix <p>    prefix of the game seeds (default "${DEFAULTS.seedPrefix}")
      --max-steps <n>      actions after which a game is stopped as capped (default ${DEFAULTS.maxSteps})
      --workers <n>        worker threads (default: CPU count - 2, at least 1; here ${DEFAULTS.workers})
      --anchor <bot>       rating anchor of the leaderboard (default: random, if present)
      --allow-mixed        allow --out to hold games of another LOS mode or rules version (refused
                           otherwise, with exit code 2) and merge them in the leaderboard
      --mlflow             log the run to MLflow at $MLFLOW_TRACKING_URI (default ${DEFAULT_MLFLOW_URI});
                           setting MLFLOW_TRACKING_URI alone also enables it. An MLflow failure never fails
                           the run: the data is kept in mlflow-pending.json.
      Resuming is automatic: running again with the same --out plays only the games that have no
      record there yet. A capped game (stopped at --max-steps) is a complete record and counts as
      done, so a resume with a larger --max-steps does not replay it; use a new --out for that.
      Changing --bots or --scenarios in a reused --out is allowed: the leaderboard and the MLflow
      summary count every record in the --out folder, including those of earlier invocations.
      Remote bots (remote:...) are not supported yet.

  arena report --in <dir> [--out <dir>] [--allow-mixed] [--anchor <bot>] [--r1-bot <key>]
      Reads every games-*.jsonl.gz of <dir> and writes leaderboard.md and leaderboard.html
      (into --out, default <dir>). --allow-mixed merges records of different LOS modes or rules.

  arena verify --in <dir> [--sample <n>]
      Replays the records (all, or <n> spread evenly over them) on the current rules and checks
      them; exits with 1 when any record fails or a file is damaged.

  arena export --in <dir> --key <key> --out <file> [--standalone]
      Writes one record (found by its key or a unique key prefix) as JSON. With --standalone the
      file also embeds the run manifest and the local diff of the run that played it.

Exit codes: 0 success, 1 runtime failure, 2 bad invocation.
`;

type Values = Record<string, string | boolean | undefined>;

function parse(argv: string[], options: Record<string, { type: 'string' | 'boolean' }>): Values {
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values as Values;
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

function required(v: Values, name: string): string {
  const s = v[name];
  if (typeof s !== 'string' || s.length === 0) throw new UsageError(`--${name} is required`);
  return s;
}

function optional(v: Values, name: string): string | undefined {
  const s = v[name];
  return typeof s === 'string' ? s : undefined;
}

function positiveInt(v: Values, name: string, fallback: number): number {
  const s = optional(v, name);
  if (s === undefined) return fallback;
  if (!/^\d+$/.test(s) || Number(s) <= 0 || !Number.isSafeInteger(Number(s))) {
    throw new UsageError(`--${name} must be a positive integer, got "${s}"`);
  }
  return Number(s);
}

function oneOf<T extends string>(v: Values, name: string, allowed: T[], fallback: T): T {
  const s = optional(v, name);
  if (s === undefined) return fallback;
  if (!(allowed as string[]).includes(s)) throw new UsageError(`--${name} must be one of ${allowed.join(', ')}, got "${s}"`);
  return s as T;
}

function list(s: string, what: string): string[] {
  const items = s.split(',').map((x) => x.trim());
  if (items.some((x) => x.length === 0)) throw new UsageError(`--${what} has an empty entry: "${s}"`);
  const seen = new Set<string>();
  for (const x of items) {
    if (seen.has(x)) throw new UsageError(`duplicate ${what === 'bots' ? 'bot' : 'scenario'} "${x}" in --${what}`);
    seen.add(x);
  }
  return items;
}

/** `all`, `r1` or a comma list of known scenario ids. */
function resolveScenarios(spec: string): string[] {
  if (spec === 'all') return [...ALL_STARTER_KIT];
  if (spec === 'r1') return [...R1_SCENARIOS];
  const ids = list(spec, 'scenarios');
  for (const id of ids) if (!scenarioById(id)) throw new UsageError(`unknown scenario "${id}" (use all, r1 or a comma list of ids)`);
  return ids;
}

function resolveBots(spec: string): string[] {
  const ids = list(spec, 'bots');
  for (const id of ids) if (id.startsWith('remote:')) throw new UsageError(`remote bots are not supported yet: "${id}"`);
  return ids;
}

function shellQuote(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** Drops credentials from a URL before it is stored anywhere. */
function safeUri(uri: string): string {
  try {
    const u = new URL(uri);
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '<invalid url>';
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A deep copy of `value` with every occurrence of the `home` path (at a path boundary) replaced by `~`. */
export function redactHome<T>(value: T, home: string | undefined): T {
  const h = home?.replace(/\/+$/, '');
  if (!h) return value;
  const re = new RegExp(`${escapeRegExp(h)}(?=/|$|[^\\w.-])`, 'g');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(re, '~');
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** Win rates without NaN or infinite values: MLflow rejects a batch that holds one. */
export function finiteWinRates(rates: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(rates).filter(([, v]) => Number.isFinite(v)));
}

/** Every bot's share of the decided games it won against other bots (self-play excluded); NaN without any. */
function winRates(d: LeaderboardData): Record<string, number> {
  const tally = new Map<string, { wins: number; n: number }>();
  const add = (bot: string, wins: number, n: number): void => {
    const t = tally.get(bot) ?? { wins: 0, n: 0 };
    t.wins += wins;
    t.n += n;
    tally.set(bot, t);
  };
  for (const b of d.bots) add(b.key, 0, 0);
  for (const c of d.matrix) {
    if (c.botA === c.botB) continue;
    add(c.botA, c.winsA, c.games);
    add(c.botB, c.games - c.winsA, c.games);
  }
  return Object.fromEntries([...tally].map(([bot, t]) => [bot, t.wins / t.n]));
}

interface DirRecords {
  records: GameRecord[];
  damaged: { file: string; members: number }[];
}

function readDir(dir: string): DirRecords {
  if (!existsSync(dir)) throw new Error(`directory not found: ${dir}`);
  const out: DirRecords = { records: [], damaged: [] };
  for (const name of readdirSync(dir).filter((f) => GAMES_FILE.test(f)).sort()) {
    const r = readRecords(join(dir, name));
    out.records.push(...r.records);
    if (r.truncated) out.damaged.push({ file: name, members: r.damagedMembers });
  }
  return out;
}

function warnDamaged(io: CliIo, damaged: DirRecords['damaged']): void {
  for (const d of damaged) io.stderr.write(`warning: ${d.file} has ${d.members} damaged part(s); the intact records were read\n`);
}

function writeLeaderboard(records: GameRecord[], outDir: string, opts: LeaderboardOptions): LeaderboardData {
  const data = buildLeaderboard(records, opts);
  mkdirSync(outDir, { recursive: true });
  writeAtomic(join(outDir, 'leaderboard.md'), renderMarkdown(data));
  writeAtomic(join(outDir, 'leaderboard.html'), renderHtml(data));
  return data;
}

/** Writes a file through a temporary sibling and a rename, so a crash never leaves it half written. */
function writeAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function writeRunJson(outDir: string, m: RunManifest): void {
  writeAtomic(join(outDir, 'run.json'), `${JSON.stringify(m, null, 2)}\n`);
}

/** The previous `run.json` of `outDir`: absent, parsed, or present but unreadable (kept as raw bytes). */
type PrevManifest = { kind: 'none' } | { kind: 'ok'; manifest: Partial<RunManifest>; raw: Buffer } | { kind: 'corrupt'; raw: Buffer; error: string };

function readPrevManifest(outDir: string): PrevManifest {
  const path = join(outDir, 'run.json');
  if (!existsSync(path)) return { kind: 'none' };
  const raw = readFileSync(path);
  try {
    const m = JSON.parse(raw.toString('utf8')) as unknown;
    if (m === null || typeof m !== 'object' || Array.isArray(m)) throw new Error('not a JSON object');
    return { kind: 'ok', manifest: m as Partial<RunManifest>, raw };
  } catch (e) {
    return { kind: 'corrupt', raw, error: (e as Error).message };
  }
}

/** Keeps the manifest of an earlier run in this directory, since its records still point at it; a broken one is kept too. */
function archivePreviousManifest(outDir: string, prev: PrevManifest, io: CliIo): void {
  if (prev.kind === 'none') return;
  const dir = join(outDir, 'manifests');
  const id = prev.kind === 'ok' ? prev.manifest.id : undefined;
  let name: string;
  if (typeof id === 'string' && /^[\w.-]+$/.test(id)) {
    name = `${id}.json`;
  } else {
    name = `${new Date().toISOString().replace(/[:.]/g, '-')}-corrupt.json`;
    const why = prev.kind === 'corrupt' ? prev.error : 'it has no usable id';
    io.stderr.write(`warning: the previous run.json in ${outDir} is unreadable (${why}); kept as manifests/${name}\n`);
  }
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, name), prev.raw);
}

/**
 * Refuses (exit 2) to add games to an `--out` that holds games of another LOS mode, or of another rules version of a
 * ruleset the requested scenarios use: the leaderboard cannot merge them without `--allow-mixed`.
 */
function assertCompatibleOut(outDir: string, existing: GameRecord[], prev: PrevManifest, los: LosMode, scenarios: string[]): void {
  const hint = 'use a new --out or pass --allow-mixed';
  const prevLos = prev.kind === 'ok' ? prev.manifest.params?.['los'] : undefined;
  const otherLos = new Set(existing.map((r) => r.los).filter((l) => l !== los));
  if (typeof prevLos === 'string' && prevLos !== los) otherLos.add(prevLos as LosMode);
  if (otherLos.size > 0) {
    throw new UsageError(`--out ${outDir} already holds games played with los=${[...otherLos].join(',')}; ${hint}`);
  }
  // Current rules version per ruleset of the requested scenarios.
  const current = new Map<string, string>();
  for (const id of scenarios) {
    const sc = scenarioById(id);
    if (sc) current.set(scenarioRuleset(sc), rulesetFor(sc).versionHash);
  }
  for (const rec of existing) {
    const sc = scenarioById(rec.scenarioId);
    if (!sc) continue;
    const want = current.get(scenarioRuleset(sc));
    if (want !== undefined && rec.rulesVersion !== want) {
      throw new UsageError(
        `--out ${outDir} already holds games played with rules version ${rec.rulesVersion} of ruleset ${scenarioRuleset(sc)} (current ${want}); ${hint}`,
      );
    }
  }
}

function progressPrinter(io: CliIo): (done: number, total: number) => void {
  const tty = io.stderr.isTTY === true;
  return (done, total) => {
    const step = Math.max(1, Math.floor(total / 100));
    if (!tty && done % step !== 0 && done !== total) return;
    const line = `played ${done}/${total} games`;
    io.stderr.write(tty ? `\r${line}${done === total ? '\n' : ''}` : `${line}\n`);
  };
}

async function cmdRun(argv: string[], io: CliIo): Promise<number> {
  const env = io.env ?? process.env;
  const v = parse(argv.slice(1), {
    bots: { type: 'string' },
    scenarios: { type: 'string' },
    games: { type: 'string' },
    los: { type: 'string' },
    out: { type: 'string' },
    workers: { type: 'string' },
    record: { type: 'string' },
    'seed-prefix': { type: 'string' },
    'max-steps': { type: 'string' },
    anchor: { type: 'string' },
    'allow-mixed': { type: 'boolean' },
    mlflow: { type: 'boolean' },
  });
  const bots = resolveBots(required(v, 'bots'));
  const scenarioSpec = required(v, 'scenarios');
  const scenarios = resolveScenarios(scenarioSpec);
  const outDir = resolve(required(v, 'out'));
  const games = positiveInt(v, 'games', DEFAULTS.games);
  const los = oneOf(v, 'los', LOS_MODES, DEFAULTS.los);
  const record = oneOf(v, 'record', RECORD_MODES, DEFAULTS.record);
  const workers = positiveInt(v, 'workers', DEFAULTS.workers);
  const maxSteps = positiveInt(v, 'max-steps', DEFAULTS.maxSteps);
  const seedPrefix = optional(v, 'seed-prefix') ?? DEFAULTS.seedPrefix;
  if (seedPrefix.length === 0) throw new UsageError('--seed-prefix must not be empty');
  const anchor = optional(v, 'anchor');
  const allowMixed = v['allow-mixed'] === true;
  const envUri = env['MLFLOW_TRACKING_URI'];
  const mlflowUri = v['mlflow'] === true || (envUri !== undefined && envUri !== '') ? envUri || DEFAULT_MLFLOW_URI : null;

  let tasks: GameTask[];
  try {
    tasks = expandTasks({ scenarios, bots, games, los, seedPrefix });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }

  // Everything is checked before the first write: a mismatching --out is left untouched.
  const before = existsSync(outDir) ? readDir(outDir) : { records: [], damaged: [] };
  const prev = readPrevManifest(outDir);
  if (!allowMixed) assertCompatibleOut(outDir, before.records, prev, los, scenarios);

  const git = collectGit(REPO_ROOT);
  const engineGit = collectGit(ENGINE_DIR);
  const diff = git.diff;
  const gitInfo = { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash };
  const engineInfo = { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash };
  const manifest: RunManifest = {
    id: newRunId(),
    command: `pnpm arena ${argv.map(shellQuote).join(' ')}`,
    argv: [...argv],
    cwd: process.cwd(),
    params: {
      bots,
      scenarios,
      scenarioSpec,
      games,
      los,
      record,
      seedPrefix,
      maxSteps,
      workers,
      out: outDir,
      anchor: anchor ?? null,
      allowMixed,
      mlflow: mlflowUri !== null,
      mlflowTrackingUri: mlflowUri === null ? null : safeUri(mlflowUri),
      tasks: tasks.length,
    },
    startedAt: new Date().toISOString(),
    env: collectEnv(),
    git: gitInfo,
    engineGit: engineInfo,
    diffFile: diff !== null ? `diffs/${git.diffHash}.patch` : null,
  };
  mkdirSync(outDir, { recursive: true });
  archivePreviousManifest(outDir, prev, io);
  if (diff !== null) {
    mkdirSync(join(outDir, 'diffs'), { recursive: true });
    writeAtomic(join(outDir, manifest.diffFile!), diff);
  }
  writeRunJson(outDir, manifest);

  const todo = pending(tasks, new Set(before.records.map((r) => r.key)));
  const skipped = tasks.length - todo.length;
  io.stderr.write(`run ${manifest.id}: ${todo.length} games to play (${skipped} already done) on ${workers} worker(s)\n`);
  let result: Awaited<ReturnType<typeof runTasks>>;
  try {
    result = await runTasks(todo, {
      workers,
      outDir,
      run: toRunRef(manifest),
      record,
      maxSteps,
      onProgress: progressPrinter(io),
    });
  } finally {
    // Also when the pool fails: the manifest must say when the run ended.
    manifest.endedAt = new Date().toISOString();
    writeRunJson(outDir, manifest);
  }

  let code = 0;
  io.stdout.write(`${result.written} written, ${skipped + result.skipped} skipped, ${result.failed.length} failed\n`);
  for (const f of result.failed) io.stderr.write(`failed ${f.key}: ${f.error}\n`);
  if (result.failed.length > 0) code = 1;

  const { records, damaged } = readDir(outDir);
  warnDamaged(io, damaged);
  let data: LeaderboardData | null = null;
  try {
    const opts: LeaderboardOptions = {};
    if (anchor !== undefined) opts.anchor = anchor;
    if (allowMixed) opts.allowMixed = true;
    data = writeLeaderboard(records, outDir, opts);
    io.stdout.write(`report: ${join(outDir, 'leaderboard.md')}\n`);
  } catch (e) {
    // A report of earlier data must not stay next to records it does not describe.
    for (const f of ['leaderboard.md', 'leaderboard.html']) rmSync(join(outDir, f), { force: true });
    io.stderr.write(`error: cannot build the leaderboard: ${(e as Error).message} (see "arena report --allow-mixed")\n`);
    code = 1;
  }

  if (mlflowUri !== null) {
    const home = env['HOME'];
    const uploaded = redactHome(manifest, home);
    const summary: RunSummary = data
      ? { gamesTotal: data.games, gamesCapped: data.capped, winRates: finiteWinRates(winRates(data)) }
      : { gamesTotal: records.length, gamesCapped: records.filter((r) => r.result === null || r.capped).length, winRates: {} };
    const artifacts: RunArtifact[] = [{ path: 'run.json', data: Buffer.from(`${JSON.stringify(uploaded, null, 2)}\n`) }];
    if (diff !== null && manifest.diffFile !== null) artifacts.push({ path: manifest.diffFile, data: Buffer.from(diff) });
    if (data) artifacts.push({ path: 'leaderboard.md', data: readFileSync(join(outDir, 'leaderboard.md')) });
    const runId = await logRunSafely(new MlflowClient(mlflowUri), uploaded, summary, artifacts, outDir);
    if (runId !== undefined) {
      manifest.mlflowRunId = runId;
      writeRunJson(outDir, manifest);
      io.stdout.write(`MLflow run ${runId}\n`);
    }
  }
  return code;
}

async function cmdReport(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    out: { type: 'string' },
    'allow-mixed': { type: 'boolean' },
    anchor: { type: 'string' },
    'r1-bot': { type: 'string' },
  });
  const inDir = resolve(required(v, 'in'));
  const outDir = resolve(optional(v, 'out') ?? inDir);
  const opts: LeaderboardOptions = {};
  if (v['allow-mixed'] === true) opts.allowMixed = true;
  const anchor = optional(v, 'anchor');
  if (anchor !== undefined) opts.anchor = anchor;
  const r1Bot = optional(v, 'r1-bot');
  if (r1Bot !== undefined) opts.r1Bot = r1Bot;

  const { records, damaged } = readDir(inDir);
  warnDamaged(io, damaged);
  const data = writeLeaderboard(records, outDir, opts);
  io.stdout.write(`${data.games} games, ${data.capped} undecided; wrote ${join(outDir, 'leaderboard.md')} and leaderboard.html\n`);
  return 0;
}

async function cmdVerify(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), { in: { type: 'string' }, sample: { type: 'string' } });
  const inDir = resolve(required(v, 'in'));
  const sampleArg = optional(v, 'sample');
  const sample = sampleArg === undefined ? undefined : positiveInt(v, 'sample', 0);

  const { records, damaged } = readDir(inDir);
  for (const d of damaged) io.stderr.write(`damaged file ${d.file}: ${d.members} damaged part(s)\n`);
  if (records.length === 0 && damaged.length === 0) {
    io.stderr.write(`error: no records in ${inDir}\n`);
    return 1;
  }
  let chosen = records;
  if (sample !== undefined && sample < records.length) {
    // Spread evenly over the records, so every file and part of the run is looked at; deterministic.
    chosen = Array.from({ length: sample }, (_, i) => records[Math.floor((i * records.length) / sample)]!);
  }
  let failed = 0;
  for (const rec of chosen) {
    const r = verifyRecord(rec);
    if (r.ok) continue;
    failed++;
    io.stderr.write(`FAIL ${rec.key} (${rec.scenarioId}, seed ${rec.seed}${rec.mirror ? ', mirrored' : ''}): ${r.errors.join('; ')}\n`);
  }
  io.stdout.write(`${chosen.length} record${chosen.length === 1 ? '' : 's'} checked, ${failed} failed, ${damaged.length} damaged file(s)\n`);
  return failed > 0 || damaged.length > 0 ? 1 : 0;
}

function findManifest(dir: string, runId: string): RunManifest | null {
  const candidates = [join(dir, 'run.json')];
  if (/^[\w.-]+$/.test(runId)) candidates.push(join(dir, 'manifests', `${runId}.json`));
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const m = JSON.parse(readFileSync(path, 'utf8')) as RunManifest;
      if (m.id === runId) return m;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

async function cmdExport(argv: string[], io: CliIo): Promise<number> {
  const v = parse(argv.slice(1), {
    in: { type: 'string' },
    key: { type: 'string' },
    out: { type: 'string' },
    standalone: { type: 'boolean' },
  });
  const inDir = resolve(required(v, 'in'));
  const key = required(v, 'key');
  const outFile = resolve(required(v, 'out'));

  const { records } = readDir(inDir);
  const exact = records.find((r) => r.key === key);
  const matches = exact ? [exact] : [...new Map(records.filter((r) => r.key.startsWith(key)).map((r) => [r.key, r])).values()];
  if (matches.length === 0) {
    io.stderr.write(`error: no record with key ${key} in ${inDir}\n`);
    return 1;
  }
  if (matches.length > 1) {
    io.stderr.write(`error: key prefix ${key} matches ${matches.length} records\n`);
    return 1;
  }
  const record = matches[0]!;
  let doc: Record<string, unknown> = { record };
  if (v['standalone'] === true) {
    const manifest = findManifest(inDir, record.run.id);
    if (!manifest) io.stderr.write(`warning: the manifest of run ${record.run.id} is not in ${inDir}\n`);
    let diff: string | null = null;
    if (manifest?.diffFile) {
      const path = join(inDir, manifest.diffFile);
      if (existsSync(path)) diff = readFileSync(path, 'utf8');
      else io.stderr.write(`warning: the diff ${manifest.diffFile} is missing\n`);
    }
    doc = { v: 1, record, manifest, diff };
  }
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(doc, null, 2)}\n`);
  io.stdout.write(`wrote ${outFile}\n`);
  return 0;
}

const COMMANDS: Record<string, (argv: string[], io: CliIo) => Promise<number>> = {
  run: cmdRun,
  report: cmdReport,
  verify: cmdVerify,
  export: cmdExport,
};

/** Runs the arena CLI and returns its exit code: 0 success, 1 runtime failure, 2 bad invocation. */
export async function main(argv: string[], io: CliIo = { stdout: process.stdout, stderr: process.stderr }): Promise<number> {
  const command = argv[0];
  if (command === undefined) {
    io.stderr.write(USAGE);
    return 2;
  }
  if (command === '--help' || command === '-h' || command === 'help' || argv.includes('--help')) {
    io.stdout.write(USAGE);
    return 0;
  }
  const handler = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!handler) {
    io.stderr.write(`error: unknown command "${command}"\n\n${USAGE}`);
    return 2;
  }
  try {
    return await handler(argv, io);
  } catch (e) {
    if (e instanceof UsageError) {
      io.stderr.write(`error: ${e.message}\nRun "pnpm arena --help" for usage.\n`);
      return 2;
    }
    io.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

function isEntryPoint(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(script)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exit(await main(process.argv.slice(2)));
