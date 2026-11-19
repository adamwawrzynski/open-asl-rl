import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { finiteWinRates, main, redactHome, type CliIo } from '../src/cli';
import type { RunManifest } from '../src/provenance';
import { RecordWriter, readRecords, type GameRecord } from '../src/record';

// Worker threads load the TypeScript sources through tsx, and a loaded machine is slow: no timing assertions, generous limits.
const TIMEOUT = 300_000;

interface Captured extends CliIo {
  out: () => string;
  err: () => string;
}

function capture(env: Record<string, string | undefined> = {}): Captured {
  let out = '';
  let err = '';
  return {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    // Never inherit a tracking server from the developer's shell.
    env: { MLFLOW_TRACKING_URI: undefined, ...env },
    out: () => out,
    err: () => err,
  };
}

const dirs: string[] = [];
function tmp(prefix = 'arena-cli-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function manifestOf(dir: string): RunManifest {
  return JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as RunManifest;
}

function recordsOf(dir: string): GameRecord[] {
  return readdirSync(dir)
    .filter((f) => /^games-\d+\.jsonl\.gz$/.test(f))
    .sort()
    .flatMap((f) => readRecords(join(dir, f)).records);
}

describe('arena CLI smoke test', () => {
  let dir: string;
  let firstRunId: string;

  beforeAll(() => {
    dir = tmp();
  });

  it(
    'runs a small matchup and writes the manifest, records and leaderboard',
    async () => {
      const io = capture();
      const code = await main(['run', '--bots', 'random,pass', '--scenarios', 'sk-s7', '--games', '2', '--out', dir, '--workers', '2'], io);
      expect(io.err()).not.toMatch(/error/i);
      expect(code).toBe(0);

      const m = manifestOf(dir);
      firstRunId = m.id;
      expect(m.command).toContain('arena run');
      expect(m.argv).toContain('--bots');
      expect(m.params['games']).toBe(2);
      expect(m.params['maxSteps']).toBe(6000);
      expect(m.params['record']).toBe('trajectory');
      expect(m.params['scenarios']).toEqual(['sk-s7']);
      expect(m.params['bots']).toEqual(['random', 'pass']);
      expect(m.git.commit === null || typeof m.git.commit === 'string').toBe(true);
      expect(m.engineGit.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(typeof m.endedAt).toBe('string');

      const read = readRecords(join(dir, 'games-0001.jsonl.gz'));
      expect(read.truncated).toBe(false);
      // Two own pairs with one side assignment and one mixed pair with two: 4 assignments x 2 games.
      expect(read.records).toHaveLength(8);
      for (const r of read.records) expect(r.run.id).toBe(m.id);

      expect(readFileSync(join(dir, 'leaderboard.md'), 'utf8').length).toBeGreaterThan(0);
      expect(readFileSync(join(dir, 'leaderboard.html'), 'utf8')).toContain('<');
    },
    TIMEOUT,
  );

  it(
    'verifies every record',
    async () => {
      const io = capture();
      expect(await main(['verify', '--in', dir], io)).toBe(0);
      expect(io.out()).toMatch(/8 records? checked, 0 failed/);
    },
    TIMEOUT,
  );

  it(
    'verifies a sample of the records',
    async () => {
      const io = capture();
      expect(await main(['verify', '--in', dir, '--sample', '3'], io)).toBe(0);
      expect(io.out()).toMatch(/3 records? checked, 0 failed/);
    },
    TIMEOUT,
  );

  it('writes the report into another directory', async () => {
    const out = tmp();
    const io = capture();
    expect(await main(['report', '--in', dir, '--out', out], io)).toBe(0);
    expect(readFileSync(join(out, 'leaderboard.md'), 'utf8')).toMatch(/random/);
    expect(existsSync(join(out, 'leaderboard.html'))).toBe(true);
  });

  it('writes the report next to the records by default', async () => {
    rmSync(join(dir, 'leaderboard.md'));
    expect(await main(['report', '--in', dir], capture())).toBe(0);
    expect(existsSync(join(dir, 'leaderboard.md'))).toBe(true);
  });

  it(
    'resumes into the same directory without playing anything again',
    async () => {
      const io = capture();
      const code = await main(['run', '--bots', 'random,pass', '--scenarios', 'sk-s7', '--games', '2', '--out', dir, '--workers', '2'], io);
      expect(code).toBe(0);
      expect(io.out()).toMatch(/0 written, 8 skipped/);
      expect(recordsOf(dir)).toHaveLength(8);
      // The new run has its own manifest; the previous one is kept for the records it wrote.
      expect(manifestOf(dir).id).not.toBe(firstRunId);
      expect(existsSync(join(dir, 'manifests', `${firstRunId}.json`))).toBe(true);
    },
    TIMEOUT,
  );

  it('exports one record with its run manifest', async () => {
    const rec = recordsOf(dir)[0]!;
    const file = join(tmp(), 'export.json');
    const io = capture();
    expect(await main(['export', '--in', dir, '--key', rec.key, '--standalone', '--out', file], io)).toBe(0);
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { record: GameRecord; manifest: RunManifest | null; diff: string | null };
    expect(doc.record.key).toBe(rec.key);
    expect(doc.manifest?.id).toBe(rec.run.id);
    expect(doc.manifest?.id).toBe(firstRunId);
    expect('diff' in doc).toBe(true);
    expect(doc.diff === null || doc.diff.length > 0).toBe(true);
  });

  it('exports by a unique key prefix and fails on an unknown key', async () => {
    const rec = recordsOf(dir)[0]!;
    const file = join(tmp(), 'export.json');
    expect(await main(['export', '--in', dir, '--key', rec.key.slice(0, 16), '--standalone', '--out', file], capture())).toBe(0);
    expect((JSON.parse(readFileSync(file, 'utf8')) as { record: GameRecord }).record.key).toBe(rec.key);
    const io = capture();
    expect(await main(['export', '--in', dir, '--key', 'nope', '--standalone', '--out', file], io)).toBe(1);
    expect(io.err()).toMatch(/no record/);
  });

  it(
    'verify fails on a tampered record and on a damaged file',
    async () => {
      const bad = tmp();
      const rec = recordsOf(dir)[0]!;
      const w = new RecordWriter(join(bad, 'games-0001.jsonl.gz'));
      w.append({ ...rec, checkpoints: rec.checkpoints.map((c) => ({ ...c, hash: 'x'.repeat(c.hash.length) })) });
      w.close();
      const io = capture();
      expect(await main(['verify', '--in', bad], io)).toBe(1);
      expect(io.out() + io.err()).toMatch(/checkpoint mismatch/);

      const empty = capture();
      expect(await main(['verify', '--in', tmp()], empty)).toBe(1);
      expect(empty.err()).toMatch(/no records/);
    },
    TIMEOUT,
  );
});

describe('arena CLI usage errors', () => {
  const usage = async (argv: string[], message: RegExp): Promise<void> => {
    const io = capture();
    const out = tmp();
    const args = argv.map((a) => (a === '<out>' ? out : a));
    expect(await main(args, io)).toBe(2);
    expect(io.err()).toMatch(message);
    // Nothing is written before the arguments are known to be good.
    expect(readdirSync(out)).toEqual([]);
  };

  it('rejects an unknown command', () => usage(['fly'], /unknown command "fly"/));
  it('rejects a call without a command', () => usage([], /usage/i));
  it('rejects a missing required option', () => usage(['run', '--bots', 'random', '--scenarios', 'sk-s7'], /--out is required/));
  it('rejects a missing --in', () => usage(['verify'], /--in is required/));
  it('rejects an unknown option', () => usage(['run', '--bogus', '--out', '<out>'], /bogus/));
  it('rejects an unknown scenario', () => usage(['run', '--bots', 'random', '--scenarios', 'sk-s7,nope', '--out', '<out>'], /unknown scenario "nope"/));
  it('rejects duplicate bots', () => usage(['run', '--bots', 'random,pass,random', '--scenarios', 'sk-s7', '--out', '<out>'], /duplicate bot "random"/));
  it('rejects an unknown bot', () => usage(['run', '--bots', 'random,nobody', '--scenarios', 'sk-s7', '--out', '<out>'], /unknown bot "nobody"/));
  it('rejects a remote bot at a plain-http address that is not local', () =>
    usage(['run', '--bots', 'random,remote:http://example.com/x', '--scenarios', 'sk-s7', '--out', '<out>'], /bad remote bot "remote:http:\/\/example.com\/x".*plain http/));
  it('rejects a remote bot that has no address', () => usage(['run', '--bots', 'random,remote:nonsense', '--scenarios', 'sk-s7', '--out', '<out>'], /bad remote bot "remote:nonsense".*not a valid URL/));
  it('rejects an odd game count', () => usage(['run', '--bots', 'random', '--scenarios', 'sk-s7', '--games', '3', '--out', '<out>'], /even/));
  it('rejects a bad --record mode', () => usage(['run', '--bots', 'random', '--scenarios', 'sk-s7', '--record', 'all', '--out', '<out>'], /--record/));
  it('rejects a bad --workers value', () => usage(['run', '--bots', 'random', '--scenarios', 'sk-s7', '--workers', '0', '--out', '<out>'], /--workers/));
  it('rejects a bad --max-steps value', () => usage(['run', '--bots', 'random', '--scenarios', 'sk-s7', '--max-steps', 'x', '--out', '<out>'], /--max-steps/));

  it('prints help with exit code 0', async () => {
    const io = capture();
    expect(await main(['--help'], io)).toBe(0);
    expect(io.out()).toMatch(/arena run/);
    expect(io.out()).toMatch(/capped/);
  });
});

/** A fake MLflow server that records every request (same pattern as test/mlflow.test.ts). */
interface Recorded {
  method: string;
  path: string;
  body: Buffer;
}
const servers: Server[] = [];
async function startFake(): Promise<{ url: string; requests: Recorded[] }> {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      requests.push({ method: req.method ?? '', path, body: Buffer.concat(chunks) });
      let json: unknown = {};
      if (path.endsWith('experiments/get-by-name')) json = { experiment: { experiment_id: '7' } };
      else if (path.endsWith('runs/create')) json = { run: { info: { run_id: 'run123', experiment_id: '7' } } };
      else if (path.endsWith('runs/get')) json = { run: { info: { run_id: 'run123', artifact_uri: 'mlflow-artifacts:/7/run123/artifacts' } } };
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => resolve());
        }),
    ),
  );
});

// Short capped games keep these runs fast; every game is undecided, so every win rate is NaN.
const QUICK = ['run', '--bots', 'random,pass', '--scenarios', 'sk-s7', '--games', '2', '--workers', '1', '--max-steps', '10', '--record', 'actions'];

/** Name, size and modification time of every file below `dir`, to show that nothing was written. */
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((f) => {
      const st = statSync(join(dir, f));
      return `${f}:${st.size}:${st.mtimeMs}`;
    });
}

describe('arena CLI with a reused --out', () => {
  it(
    'refuses another LOS mode, resumes the same configuration and mixes only with --allow-mixed',
    async () => {
      const dir = tmp();
      expect(await main([...QUICK, '--out', dir], capture())).toBe(0);
      const before = snapshot(dir);
      const firstReport = readFileSync(join(dir, 'leaderboard.md'), 'utf8');

      const refused = capture();
      expect(await main([...QUICK, '--los', 'pixel', '--out', dir], refused)).toBe(2);
      expect(refused.err()).toMatch(/already holds games played with los=grid; use a new --out or pass --allow-mixed/);
      expect(snapshot(dir)).toEqual(before);

      const resumed = capture();
      expect(await main([...QUICK, '--out', dir], resumed)).toBe(0);
      expect(resumed.out()).toMatch(/0 written, 8 skipped/);
      expect(recordsOf(dir)).toHaveLength(8);

      const mixed = capture();
      expect(await main([...QUICK, '--los', 'pixel', '--allow-mixed', '--out', dir], mixed)).toBe(0);
      expect(mixed.out()).toMatch(/8 written, 0 skipped/);
      expect(recordsOf(dir).map((r) => r.los).sort()).toEqual([...Array(8).fill('grid'), ...Array(8).fill('pixel')]);
      expect(manifestOf(dir).params['allowMixed']).toBe(true);
      const report = readFileSync(join(dir, 'leaderboard.md'), 'utf8');
      expect(report).not.toBe(firstReport);
      expect(report).toMatch(/pixel/);
    },
    TIMEOUT,
  );

  it(
    'refuses records of another rules version',
    async () => {
      const src = tmp();
      expect(await main([...QUICK, '--out', src], capture())).toBe(0);
      const dir = tmp();
      const w = new RecordWriter(join(dir, 'games-0001.jsonl.gz'));
      w.append({ ...recordsOf(src)[0]!, rulesVersion: 'old-rules' });
      w.close();
      const before = snapshot(dir);
      const io = capture();
      expect(await main([...QUICK, '--out', dir], io)).toBe(2);
      expect(io.err()).toMatch(/rules version old-rules/);
      expect(snapshot(dir)).toEqual(before);
    },
    TIMEOUT,
  );

  it(
    'runs and resumes scenarios that carry different rules versions',
    async () => {
      const dir = tmp();
      const args = [...QUICK.map((a) => (a === 'sk-s7' ? 'sk-s7,lma-6' : a)), '--out', dir];
      const first = capture();
      expect(await main(args, first)).toBe(0);
      expect(first.err()).not.toMatch(/mixed modes/);
      const versions = new Map(recordsOf(dir).map((r) => [r.scenarioId, r.rulesVersion]));
      expect(versions.size).toBe(2);
      expect(new Set(versions.values()).size).toBeGreaterThan(1);
      const again = capture();
      expect(await main(args, again)).toBe(0);
      expect(again.out()).toMatch(/0 written, \d+ skipped/);
    },
    TIMEOUT,
  );

  it(
    'removes the earlier report when the leaderboard cannot be built',
    async () => {
      const dir = tmp();
      expect(await main([...QUICK, '--out', dir], capture())).toBe(0);
      expect(existsSync(join(dir, 'leaderboard.md'))).toBe(true);
      const io = capture();
      expect(await main([...QUICK, '--anchor', 'nobody', '--out', dir], io)).toBe(1);
      expect(io.err()).toMatch(/cannot build the leaderboard/);
      expect(existsSync(join(dir, 'leaderboard.md'))).toBe(false);
      expect(existsSync(join(dir, 'leaderboard.html'))).toBe(false);
      expect(typeof manifestOf(dir).endedAt).toBe('string');
    },
    TIMEOUT,
  );

  it(
    'keeps an unreadable previous run.json and warns about it',
    async () => {
      const dir = tmp();
      writeFileSync(join(dir, 'run.json'), '{"id": "trunc');
      const io = capture();
      expect(await main([...QUICK, '--out', dir], io)).toBe(0);
      expect(io.err()).toMatch(/previous run\.json .* is unreadable/);
      const kept = readdirSync(join(dir, 'manifests')).filter((f) => f.endsWith('-corrupt.json'));
      expect(kept).toHaveLength(1);
      expect(readFileSync(join(dir, 'manifests', kept[0]!), 'utf8')).toBe('{"id": "trunc');
      expect(readdirSync(dir).filter((f) => f.includes('.tmp-'))).toEqual([]);
      expect(manifestOf(dir).params['los']).toBe('grid');
    },
    TIMEOUT,
  );
});

describe('arena CLI and MLflow', () => {
  it(
    'still exits 0 when MLflow is unreachable and leaves mlflow-pending.json',
    async () => {
      const dir = tmp();
      const io = capture({ MLFLOW_TRACKING_URI: 'http://127.0.0.1:1' });
      expect(await main([...QUICK, '--out', dir, '--mlflow'], io)).toBe(0);
      expect(existsSync(join(dir, 'mlflow-pending.json'))).toBe(true);
      expect(manifestOf(dir).mlflowRunId).toBeUndefined();
    },
    TIMEOUT,
  );

  it(
    'logs the run, filters non-finite metrics, redacts $HOME and stores the MLflow run id on disk',
    async () => {
      const fake = await startFake();
      const dir = tmp();
      const home = process.cwd();
      const io = capture({ MLFLOW_TRACKING_URI: fake.url, HOME: home });
      expect(await main([...QUICK, '--out', dir], io)).toBe(0);

      const disk = manifestOf(dir);
      expect(disk.mlflowRunId).toBe('run123');
      expect(disk.cwd).toBe(home);

      const batches = fake.requests.filter((r) => r.path.endsWith('runs/log-batch')).map((r) => JSON.parse(r.body.toString('utf8')) as { metrics: { key: string; value: unknown }[]; params: { key: string; value: string }[] });
      const metrics = batches.flatMap((b) => b.metrics);
      expect(metrics.map((m) => m.key)).toContain('games_total');
      for (const m of metrics) expect(typeof m.value === 'number' && Number.isFinite(m.value)).toBe(true);
      expect(metrics.some((m) => m.key.startsWith('win_rate.'))).toBe(false);
      for (const p of batches.flatMap((b) => b.params)) expect(p.value).not.toContain(home);

      const puts = fake.requests.filter((r) => r.method === 'PUT');
      const names = puts.map((r) => r.path.split('/artifacts/').at(-1));
      expect(names).toContain('run.json');
      expect(names).toContain('leaderboard.md');
      const uploaded = puts.find((r) => r.path.endsWith('/run.json'))!.body.toString('utf8');
      expect(uploaded).not.toContain(home);
      expect((JSON.parse(uploaded) as RunManifest).cwd).toBe('~');
    },
    TIMEOUT,
  );
});

describe('helpers', () => {
  it('finiteWinRates drops NaN and infinite values', () => {
    expect(finiteWinRates({ a: 0.5, b: Number.NaN, c: Number.POSITIVE_INFINITY, d: 0 })).toEqual({ a: 0.5, d: 0 });
  });

  it('redactHome replaces the home prefix in every string, only at a path boundary', () => {
    const v = { cwd: '/home/u/x', argv: ['--out=/home/u/runs', '/home/user2/y'], n: 3, home: '/home/u' };
    expect(redactHome(v, '/home/u')).toEqual({ cwd: '~/x', argv: ['--out=~/runs', '/home/user2/y'], n: 3, home: '~' });
    expect(redactHome(v, undefined)).toEqual(v);
  });
});
