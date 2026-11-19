import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, openSync, readSync, closeSync, statSync, writeFileSync } from 'node:fs';
import { arch, cpus, hostname, platform } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '@asl/engine';

/** Files larger than this are not embedded in the captured diff. */
const MAX_DIFF_FILE_BYTES = 1024 * 1024;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const GIT_TIMEOUT_MS = 30_000;

export interface GitInfo {
  commit: string | null;
  branch: string | null;
  dirty: boolean;
  diffHash: string | null;
  diff: string | null;
}

export interface EnvInfo {
  hostname: string;
  platform: string;
  arch: string;
  cpus: number;
  node: string;
  gpu: string | null;
}

export interface RunManifest {
  id: string;
  command: string;
  argv: string[];
  cwd: string;
  params: Record<string, unknown>;
  startedAt: string;
  endedAt?: string;
  env: EnvInfo;
  git: Omit<GitInfo, 'diff'>;
  engineGit: Omit<GitInfo, 'diff'>;
  diffFile: string | null;
  mlflowRunId?: string;
}

export interface RunRef {
  id: string;
  command: string;
  startedAt: string;
  git: { commit: string | null; branch: string | null; dirty: boolean; diffHash: string | null };
  engineCommit: string | null;
  mlflowRunId?: string;
}

/**
 * Options that make `git diff` output independent of the user's git configuration: no colour (a `color.ui=always`
 * would put escape codes in the patch), no external diff or textconv program, the standard `a/` and `b/` prefixes (a
 * `diff.noprefix` or `diff.mnemonicPrefix` would make `git apply` strip the wrong number of components) and unquoted
 * paths. The patch then applies with `git apply`, and its hash is the same on every machine.
 */
const DIFF_OPTIONS = ['--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];

/** Runs git; `out` is stdout, or null when git failed, in which case `reason` says why. Never throws. */
function gitResult(dir: string, args: string[], okStatuses: number[] = [0]): { out: string | null; reason: string | null } {
  try {
    const r = spawnSync('git', ['-c', 'core.quotepath=false', '-c', 'color.ui=never', ...args], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      timeout: GIT_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.error) return { out: null, reason: r.error.message };
    if (r.status === null || !okStatuses.includes(r.status)) {
      const detail = (r.stderr ?? '').trim().split('\n')[0] ?? '';
      return { out: null, reason: `git exited with status ${r.status ?? r.signal}${detail ? `: ${detail}` : ''}` };
    }
    return { out: r.stdout, reason: null };
  } catch (e) {
    return { out: null, reason: (e as Error).message };
  }
}

/** Runs git and returns stdout, or null on any failure (never throws). */
function runGit(dir: string, args: string[], okStatuses: number[] = [0]): string | null {
  return gitResult(dir, args, okStatuses).out;
}

function looksBinary(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(8000);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).includes(0);
  } catch {
    return true;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Returns a reason when the file must not be embedded in the diff, else null. */
function skipReason(dir: string, rel: string): string | null {
  const abs = join(dir, rel);
  try {
    const st = statSync(abs);
    if (!st.isFile()) return 'not a regular file';
    if (st.size > MAX_DIFF_FILE_BYTES) return `larger than 1 MB (${st.size} bytes)`;
  } catch {
    return null; // e.g. deleted tracked file: git diff handles it
  }
  return looksBinary(abs) ? 'binary file' : null;
}

function splitNul(s: string | null): string[] {
  return s === null ? [] : s.split('\0').filter((x) => x.length > 0);
}

function buildDiff(dir: string, hasHead: boolean): string {
  const parts: string[] = [];
  const annotations: string[] = [];

  if (hasHead) {
    const changed = splitNul(runGit(dir, ['diff', 'HEAD', '--name-only', '-z', '--no-ext-diff']));
    const excludes: string[] = [];
    for (const rel of changed) {
      const reason = skipReason(dir, rel);
      if (reason !== null) {
        excludes.push(`:(exclude,literal)${rel}`);
        annotations.push(`# skipped ${rel}: ${reason}\n`);
      }
    }
    const tracked = gitResult(dir, ['diff', 'HEAD', ...DIFF_OPTIONS, '--', '.', ...excludes]);
    if (tracked.out === null) annotations.push(`# diff failed: ${tracked.reason ?? 'unknown reason'}\n`);
    else if (tracked.out) parts.push(tracked.out);
  }

  const untracked = splitNul(runGit(dir, ['ls-files', '--others', '--exclude-standard', '-z']));
  for (const rel of untracked) {
    const reason = skipReason(dir, rel);
    if (reason !== null) {
      annotations.push(`# skipped untracked ${rel}: ${reason}\n`);
      continue;
    }
    // --no-index exits with status 1 when the files differ.
    const patch = gitResult(dir, ['diff', '--no-index', ...DIFF_OPTIONS, '--', '/dev/null', rel], [0, 1]);
    if (patch.out === null) annotations.push(`# diff failed for untracked ${rel}: ${patch.reason ?? 'unknown reason'}\n`);
    else if (patch.out) parts.push(patch.out);
  }
  return parts.join('') + annotations.join('');
}

export function collectGit(dir: string): GitInfo {
  const none: GitInfo = { commit: null, branch: null, dirty: false, diffHash: null, diff: null };
  try {
    // Run everything from the work-tree root: `diff --name-only` is root-relative while
    // `ls-files --others` is cwd-relative, so a subdirectory would otherwise mix the two.
    const top = runGit(dir, ['rev-parse', '--show-toplevel'])?.trim();
    if (!top) return none;
    dir = top;
    const commit = runGit(dir, ['rev-parse', 'HEAD'])?.trim() || null;
    const branchOut = runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || null;
    const branch =
      branchOut ?? runGit(dir, ['symbolic-ref', '--short', 'HEAD'])?.trim() ?? null;
    const status = runGit(dir, ['status', '--porcelain']);
    const dirty = status !== null && status.trim().length > 0;
    if (!dirty) return { commit, branch: branch || null, dirty: false, diffHash: null, diff: null };
    const diff = buildDiff(dir, commit !== null);
    return { commit, branch: branch || null, dirty: true, diffHash: sha256Hex(diff), diff };
  } catch {
    return none;
  }
}

function queryGpu(): string | null {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out.length > 0 ? out.split('\n').join('; ') : null;
  } catch {
    return null;
  }
}

export function collectEnv(): EnvInfo {
  return {
    hostname: hostname(),
    platform: platform(),
    arch: arch(),
    cpus: Math.max(1, cpus().length),
    node: process.version,
    gpu: queryGpu(),
  };
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** `YYYYMMDD-HHMMSS-xxxx` (UTC timestamp plus 4 random hex characters). */
export function newRunId(now: Date = new Date()): string {
  const date = `${pad(now.getUTCFullYear(), 4)}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${date}-${time}-${randomBytes(2).toString('hex')}`;
}

/** Writes `run.json` and, when a diff exists, `diffs/<diffHash>.patch`. */
export function writeManifest(outDir: string, m: RunManifest, diff: string | null): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'run.json'), `${JSON.stringify(m, null, 2)}\n`);
  if (diff !== null) {
    const hash = m.git.diffHash ?? sha256Hex(diff);
    mkdirSync(join(outDir, 'diffs'), { recursive: true });
    writeFileSync(join(outDir, 'diffs', `${hash}.patch`), diff);
  }
}

export function toRunRef(m: RunManifest): RunRef {
  const ref: RunRef = {
    id: m.id,
    command: m.command,
    startedAt: m.startedAt,
    git: {
      commit: m.git.commit,
      branch: m.git.branch,
      dirty: m.git.dirty,
      diffHash: m.git.diffHash,
    },
    engineCommit: m.engineGit.commit,
  };
  if (m.mlflowRunId !== undefined) ref.mlflowRunId = m.mlflowRunId;
  return ref;
}
