import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '@asl/engine';
import { describe, expect, it } from 'vitest';
import {
  collectEnv,
  collectGit,
  newRunId,
  toRunRef,
  writeManifest,
  type RunManifest,
} from '../src/provenance';

function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arena-prov-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

describe('collectGit', () => {
  it('reports a clean repo as not dirty with no diff hash', () => {
    const g = collectGit(makeRepo());
    expect(g.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(g.branch).not.toBeNull();
    expect(g.dirty).toBe(false);
    expect(g.diffHash).toBeNull();
    expect(g.diff).toBeNull();
  });

  it('captures a tracked change in the diff with a stable hash', () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
    const g1 = collectGit(dir);
    const g2 = collectGit(dir);
    expect(g1.dirty).toBe(true);
    expect(g1.diff).toContain('+two');
    expect(g1.diffHash).toBe(sha256Hex(g1.diff ?? ''));
    expect(g2.diffHash).toBe(g1.diffHash);
  });

  it('includes untracked text files as patches', () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'new.txt'), 'fresh content\n');
    const g = collectGit(dir);
    expect(g.dirty).toBe(true);
    expect(g.diff).toContain('new.txt');
    expect(g.diff).toContain('+fresh content');
  });

  it('skips untracked binary files with an annotation', () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
    const g = collectGit(dir);
    expect(g.dirty).toBe(true);
    expect(g.diff).toContain('blob.bin');
    expect(g.diff).toContain('skipped');
    expect(g.diff).toContain('binary');
  });

  it('skips untracked files larger than 1 MB with an annotation', () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'huge.txt'), 'x'.repeat(1024 * 1024 + 10));
    const g = collectGit(dir);
    expect(g.diff).toContain('huge.txt');
    expect(g.diff).toContain('skipped');
    expect(g.diff).not.toContain('xxxxxxxxxx');
  });

  it('skips modified tracked files larger than 1 MB with an annotation', () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'big.txt'), 'y\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'big');
    writeFileSync(join(dir, 'big.txt'), 'z'.repeat(1024 * 1024 + 10));
    const g = collectGit(dir);
    expect(g.dirty).toBe(true);
    expect(g.diff).toContain('big.txt');
    expect(g.diff).toContain('skipped');
    expect(g.diff).not.toContain('zzzzzzzzzz');
  });

  it('skips modified tracked binary files with an annotation', () => {
    const dir = makeRepo();
    writeFileSync(join(dir, 'tracked.bin'), Buffer.from([0, 1, 2]));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'bin');
    writeFileSync(join(dir, 'tracked.bin'), Buffer.from([0, 9, 9, 9]));
    const g = collectGit(dir);
    expect(g.dirty).toBe(true);
    expect(g.diff).toContain('# skipped tracked.bin: binary file');
    expect(g.diff).not.toContain('Binary files');
  });

  it('skips large and binary tracked files when run from a repo subdirectory', () => {
    const dir = makeRepo();
    const sub = join(dir, 'sub');
    mkdirSync(sub);
    writeFileSync(join(sub, 'big.txt'), 'y\n');
    writeFileSync(join(sub, 'tracked.bin'), Buffer.from([0, 1, 2]));
    writeFileSync(join(sub, 'small.txt'), 'a\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'sub');
    writeFileSync(join(sub, 'big.txt'), 'z'.repeat(1024 * 1024 + 10));
    writeFileSync(join(sub, 'tracked.bin'), Buffer.from([0, 9, 9, 9]));
    writeFileSync(join(sub, 'small.txt'), 'a\nb\n');
    writeFileSync(join(sub, 'untracked.bin'), Buffer.from([0, 7]));
    const g1 = collectGit(sub);
    const g2 = collectGit(sub);
    expect(g1.dirty).toBe(true);
    expect(g1.diff).toContain('# skipped sub/big.txt: larger than 1 MB');
    expect(g1.diff).toContain('# skipped sub/tracked.bin: binary file');
    expect(g1.diff).toContain('# skipped untracked sub/untracked.bin: binary file');
    expect(g1.diff).toContain('+b');
    expect(g1.diff).not.toContain('zzzzzzzzzz');
    expect(g1.diff).not.toContain('Binary files');
    expect(g2.diffHash).toBe(g1.diffHash);
  });

  it('reports a detached HEAD as branch HEAD', () => {
    const dir = makeRepo();
    git(dir, 'checkout', '-q', '--detach');
    expect(collectGit(dir).branch).toBe('HEAD');
  });

  it('does not throw outside a git repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-nogit-'));
    const g = collectGit(dir);
    expect(g.commit).toBeNull();
    expect(g.branch).toBeNull();
    expect(g.dirty).toBe(false);
    expect(g.diffHash).toBeNull();
    expect(g.diff).toBeNull();
  });

  it('does not throw for a nonexistent directory', () => {
    expect(collectGit(join(tmpdir(), 'arena-does-not-exist-xyz')).commit).toBeNull();
  });

  it('does not throw in a repo without commits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-empty-'));
    git(dir, 'init', '-q');
    writeFileSync(join(dir, 'f.txt'), 'hi\n');
    const g = collectGit(dir);
    expect(g.commit).toBeNull();
    expect(g.dirty).toBe(true);
  });
});

describe('collectEnv', () => {
  it('reports host facts', () => {
    const e = collectEnv();
    expect(e.cpus).toBeGreaterThan(0);
    expect(e.node).toMatch(/^v?\d+\./);
    expect(e.hostname.length).toBeGreaterThan(0);
    expect(e.gpu === null || typeof e.gpu === 'string').toBe(true);
  });
});

describe('newRunId', () => {
  it('has the YYYYMMDD-HHMMSS-xxxx format', () => {
    expect(newRunId()).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(newRunId(new Date(Date.UTC(2026, 0, 2, 3, 4, 5)))).toMatch(/^20260102-030405-[0-9a-f]{4}$/);
  });
});

function manifest(diffHash: string | null): RunManifest {
  return {
    id: 'run-1',
    command: 'arena',
    argv: ['--x'],
    cwd: '/tmp',
    params: { seeds: 3 },
    startedAt: '2026-01-02T03:04:05.000Z',
    env: collectEnv(),
    git: { commit: 'abc', branch: 'main', dirty: diffHash !== null, diffHash },
    engineGit: { commit: 'def', branch: null, dirty: false, diffHash: null },
    diffFile: diffHash === null ? null : `diffs/${diffHash}.patch`,
    mlflowRunId: 'ml-1',
  };
}

describe('writeManifest', () => {
  it('writes run.json and a patch named after the diff hash', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'arena-out-')), 'nested', 'run');
    const diff = 'diff --git a/x b/x\n+line\n';
    const hash = sha256Hex(diff);
    writeManifest(out, manifest(hash), diff);
    const parsed = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8')) as RunManifest;
    expect(parsed.id).toBe('run-1');
    expect(readFileSync(join(out, 'diffs', `${hash}.patch`), 'utf8')).toBe(diff);
  });

  it('writes no patch when there is no diff', () => {
    const out = mkdtempSync(join(tmpdir(), 'arena-out-'));
    writeManifest(out, manifest(null), null);
    expect(existsSync(join(out, 'run.json'))).toBe(true);
    expect(existsSync(join(out, 'diffs'))).toBe(false);
  });
});

describe('toRunRef', () => {
  it('projects the manifest to a run reference', () => {
    const ref = toRunRef(manifest('h1'));
    expect(ref).toEqual({
      id: 'run-1',
      command: 'arena',
      startedAt: '2026-01-02T03:04:05.000Z',
      git: { commit: 'abc', branch: 'main', dirty: true, diffHash: 'h1' },
      engineCommit: 'def',
      mlflowRunId: 'ml-1',
    });
  });
});
