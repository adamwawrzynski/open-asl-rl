import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadManifest, makeHeuristicBot, randomBot, type BotRuntime } from '@asl/bots';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { main, type CliIo } from '../src/cli';
import { RecordWriter, readRecords, type GameRecord } from '../src/record';
import { serveBots, servedDescription } from '../src/serve';
import { fakeSeries } from './fixtures';

const STRONG: BotRuntime = makeHeuristicBot();

// Worker threads load the TypeScript sources through tsx, and a loaded machine is slow: no timing assertions, generous limits.
const TIMEOUT = 120_000;
const HANG_LIMIT = 60_000;

interface Captured extends CliIo {
  out: () => string;
  err: () => string;
}

function capture(signal?: AbortSignal): Captured {
  let out = '';
  let err = '';
  return {
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    env: { MLFLOW_TRACKING_URI: undefined },
    ...(signal ? { signal } : {}),
    out: () => out,
    err: () => err,
  };
}

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'arena-remote-'));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Served = Awaited<ReturnType<typeof serveBots>>;
const open: Served[] = [];
async function serve(bots: BotRuntime[] = [STRONG]): Promise<Served> {
  const s = await serveBots({ bots, port: 0 });
  open.push(s);
  return s;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});

function recordsOf(dir: string): GameRecord[] {
  return readdirSync(dir)
    .filter((f) => /^games-\d+\.jsonl\.gz$/.test(f))
    .sort()
    .flatMap((f) => readRecords(join(dir, f)).records);
}

/** Short games: the games are capped, which is a complete record that `verify` replays. */
const runArgs = (url: string, out: string): string[] => [
  'run', '--bots', `random,remote:${url}/heuristic`, '--scenarios', 'sk-s7', '--games', '2',
  '--workers', '2', '--max-steps', '60', '--record', 'actions', '--out', out,
];

describe('remote bots in runs', () => {
  it('plays a remote bot, records its endpoint, verifies and resumes', { timeout: TIMEOUT }, async () => {
    const s = await serve();
    const out = tmp();
    const io = capture();
    expect(await main(runArgs(s.url, out), io)).toBe(0);
    expect(io.out()).toMatch(/8 written, 0 skipped, 0 failed/);

    const records = recordsOf(out);
    expect(records).toHaveLength(8);
    const remoteSpecs = records.flatMap((r) => Object.values(r.bots)).filter((b) => b.id === 'remote:heuristic');
    expect(remoteSpecs.length).toBeGreaterThan(0);
    for (const b of remoteSpecs) {
      expect(b.endpoint).toBe(`${s.url}/heuristic`);
      expect(b.name).toBe(STRONG.name);
      expect(b.paramsHash).toBe(servedDescription(STRONG, 'grid').paramsHash);
      expect(b.params).toEqual(servedDescription(STRONG, 'grid').params);
      expect(b.params['los']).toBe('grid');
    }
    for (const b of records.flatMap((r) => Object.values(r.bots)).filter((b) => b.id === 'random')) expect(b.endpoint).toBeUndefined();

    // The record carries what the run was keyed with.
    const manifest = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8')) as { params: { fingerprints: Record<string, string> } };
    expect(manifest.params.fingerprints[`remote:${s.url}/heuristic`]).toBe(`remote:heuristic@${STRONG.version}#${servedDescription(STRONG, 'grid').paramsHash}`);

    // Verification replays the recorded actions; it does not call the bot, so the server may be gone.
    await s.close();
    const verify = capture();
    expect(await main(['verify', '--in', out], verify)).toBe(0);
    expect(verify.out()).toMatch(/8 records checked, 0 failed/);

    // Keys come from fingerprints, so a second server on another port resumes the same run.
    const s2 = await serve();
    const again = capture();
    expect(await main(runArgs(s2.url, out), again)).toBe(0);
    expect(again.out()).toMatch(/0 written, 8 skipped, 0 failed/);
    expect(recordsOf(out)).toHaveLength(8);
  });

  it('fails the games, exits with 1 and does not hang when the server stops mid-run', { timeout: HANG_LIMIT }, async () => {
    let server: Served | undefined;
    let stopped = false;
    const stopper: BotRuntime = {
      ...STRONG,
      start: async (init) => {
        const inner = await randomBot.start(init);
        return {
          choose: async (req) => {
            if (!stopped) {
              stopped = true;
              void server?.close();
            }
            return inner.choose(req);
          },
          dispose: () => inner.dispose(),
        };
      },
    };
    server = await serve([stopper]);
    const out = tmp();
    const io = capture();
    expect(await main(runArgs(server.url, out), io)).toBe(1);
    expect(stopped).toBe(true);
    expect(io.out()).toMatch(/[1-9]\d* failed/);
    expect(io.err()).toMatch(/failed [0-9a-f]+: .*127\.0\.0\.1/);
  });

  it('exits with 1, before writing anything, when a remote bot cannot be reached at the start', { timeout: HANG_LIMIT }, async () => {
    const s = await serve();
    const url = s.url;
    await s.close();
    const out = tmp();
    const io = capture();
    expect(await main(runArgs(url, out), io)).toBe(1);
    expect(io.err()).toContain(url);
    expect(existsSync(join(out, 'run.json'))).toBe(false);
  });

  it('warns, without failing, when a remote bot is served with another LOS than the run uses', { timeout: TIMEOUT }, async () => {
    const s = await serveBots({ bots: [STRONG], port: 0, los: 'pixel' });
    open.push(s);
    const out = tmp();
    const io = capture();
    expect(await main(runArgs(s.url, out), io)).toBe(0);
    expect(io.err()).toMatch(/warning: remote:http:\/\/127\.0\.0\.1:\d+\/heuristic is served with los pixel, but this run uses --los grid/);
    // The run's fingerprint carries the LOS the bot was served with.
    const m = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8')) as { params: { fingerprints: Record<string, string> } };
    expect(Object.values(m.params.fingerprints).find((f) => f.startsWith('remote:heuristic'))).toBeDefined();
    const quiet = capture();
    expect(await main([...runArgs(s.url, tmp()), '--los', 'pixel'], quiet)).toBe(0);
    expect(quiet.err()).not.toMatch(/is served with los/);
  });

  it('plays only the scenarios a remote bot supports', { timeout: TIMEOUT }, async () => {
    const picky: BotRuntime = { ...STRONG, supports: (sc) => sc.id === 'sk-s8' };
    const s = await serve([picky]);
    const out = tmp();
    const io = capture();
    expect(await main(runArgs(s.url, out), io)).toBe(0);
    // Only random against itself: 1 seed, plain and mirrored.
    expect(io.out()).toMatch(/2 written, 0 skipped, 0 failed/);
    expect(recordsOf(out).flatMap((r) => Object.values(r.bots)).every((b) => b.id === 'random')).toBe(true);
  });
});

describe('arena serve and arena manifest', () => {
  /** A run directory with only fake records: enough for a leaderboard. */
  function fakeRun(): string {
    const dir = tmp();
    const records = [
      ...fakeSeries('sk-s7', 'random', 'pass', 10, () => 'a'),
      ...fakeSeries('sk-s7', 'pass', 'random', 10, () => 'b'),
      ...fakeSeries('sk-s7', 'random', 'heuristic', 10, () => 'b'),
      ...fakeSeries('sk-s7', 'heuristic', 'random', 10, () => 'a'),
      ...fakeSeries('sk-s7', 'pass', 'heuristic', 10, () => 'b'),
      ...fakeSeries('sk-s7', 'heuristic', 'pass', 10, () => 'a'),
    ];
    const w = new RecordWriter(join(dir, 'games-0001.jsonl.gz'));
    for (const r of records) w.append(r);
    w.close();
    return dir;
  }

  it('writes a manifest file that loadManifest reads, with levels from --levels', { timeout: TIMEOUT }, async () => {
    const dir = fakeRun();
    const file = join(tmp(), 'sub', 'bots.json');
    const io = capture();
    expect(await main(['manifest', '--in', dir, '--base-url', 'http://127.0.0.1:8787', '--out', file, '--levels', 'random=easy,pass=medium'], io)).toBe(0);
    expect(io.out()).toMatch(/3 bots/);
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { v: number; bots: { id: string; level?: string; endpoint: string }[] };
    expect(manifest.v).toBe(1);
    expect(Object.fromEntries(manifest.bots.map((b) => [b.id, b.level]))).toMatchObject({ random: 'easy', pass: 'medium' });
    expect(manifest.bots.find((b) => b.id === 'heuristic')!.endpoint).toBe('http://127.0.0.1:8787/heuristic');

    const fetchImpl = (async () => new Response(readFileSync(file, 'utf8'))) as typeof fetch;
    const entries = await loadManifest('http://127.0.0.1:8787/manifest.json', fetchImpl);
    expect(entries.warnings).toEqual([]);
    expect(entries).toHaveLength(3);
  });

  it('rejects bad --levels and a missing option with exit code 2', { timeout: TIMEOUT }, async () => {
    const dir = fakeRun();
    const io = capture();
    expect(await main(['manifest', '--in', dir, '--base-url', 'http://127.0.0.1:8787', '--out', join(tmp(), 'b.json'), '--levels', 'random=godlike'], io)).toBe(2);
    expect(io.err()).toMatch(/--levels/);
    expect(await main(['manifest', '--in', dir, '--out', 'x.json'], capture())).toBe(2);
    expect(await main(['serve', '--bots', 'random', '--manifest-from', dir], capture())).toBe(2);
    expect(await main(['serve', '--bots', 'nobody'], capture())).toBe(2);
    expect(await main(['serve', '--bots', 'random', '--port', '70000'], capture())).toBe(2);
  });

  it('serves the registered bots and the manifest until stopped', { timeout: TIMEOUT }, async () => {
    const dir = fakeRun();
    const stop = new AbortController();
    const io = capture(stop.signal);
    const running = main(['serve', '--bots', 'random,pass', '--port', '0', '--manifest-from', dir, '--base-url', 'http://127.0.0.1:8787'], io);
    await vi.waitFor(() => expect(io.out()).toMatch(/at http:\/\/127\.0\.0\.1:\d+/), { timeout: 30_000 });
    const url = /at (http:\/\/127\.0\.0\.1:\d+)/.exec(io.out())![1]!;

    const d = (await (await fetch(`${url}/pass/describe`)).json()) as { v: number; id: string };
    expect(d).toMatchObject({ v: 1, id: 'pass' });
    expect(((await (await fetch(`${url}/manifest.json`)).json()) as { v: number }).v).toBe(1);

    stop.abort();
    expect(await running).toBe(0);
    await expect(fetch(`${url}/pass/describe`)).rejects.toThrow();
  });

  it('validates --los, and the manifest options that need --manifest-from', { timeout: TIMEOUT }, async () => {
    expect(await main(['serve', '--bots', 'random', '--los', 'sphere'], capture())).toBe(2);
    expect(await main(['serve', '--bots', 'random', '--levels', 'random=easy'], capture())).toBe(2);
  });

  it('serves only the bots it was given in the manifest, with the LOS and a warning for a non-loopback host', { timeout: TIMEOUT }, async () => {
    const dir = fakeRun();
    const stop = new AbortController();
    const io = capture(stop.signal);
    const running = main(
      ['serve', '--bots', 'random', '--host', '0.0.0.0', '--port', '0', '--los', 'pixel', '--manifest-from', dir, '--base-url', 'http://127.0.0.1:8787', '--levels', 'random=easy,ghost=hard'],
      io,
    );
    await vi.waitFor(() => expect(io.out()).toMatch(/at http:\/\/0\.0\.0\.0:\d+/), { timeout: 30_000 });
    expect(io.out()).toMatch(/\(los pixel\)/);
    expect(io.err()).toMatch(/warning: serving on 0\.0\.0\.0/);
    expect(io.err()).toMatch(/--levels names "ghost"/);
    expect(io.err()).toMatch(/leaderboard was played with los grid, but the bots are served with --los pixel/);
    const url = /at (http:\/\/0\.0\.0\.0:\d+)/.exec(io.out())![1]!.replace('0.0.0.0', '127.0.0.1');
    const manifest = (await (await fetch(`${url}/manifest.json`)).json()) as { bots: { id: string; level?: string; rating?: unknown }[] };
    expect(manifest.bots.map((b) => b.id)).toEqual(['random']);
    expect(manifest.bots[0]!.level).toBe('easy');
    const d = (await (await fetch(`${url}/random/describe`)).json()) as { params: { los: string } };
    expect(d.params.los).toBe('pixel');
    stop.abort();
    expect(await running).toBe(0);
  });

  it('warns about --levels ids that are not in the manifest', { timeout: TIMEOUT }, async () => {
    const io = capture();
    expect(await main(['manifest', '--in', fakeRun(), '--base-url', 'http://127.0.0.1:8787', '--out', join(tmp(), 'b.json'), '--levels', 'ghost=hard'], io)).toBe(0);
    expect(io.err()).toMatch(/--levels names "ghost"/);
  });
});
