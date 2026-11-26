import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, type CliIo } from '../src/cli';
import { loadImitationConfig, type ImitationConfig } from '../src/imitation/config';
import { readDataset } from '../src/imitation/dataset';
import { CLUSTERS_FILE, DEFECT_REASONS, EXTRACT_SUMMARY_FILE, ImitationExtractDefect, runImitationExtract, type Extractor, type ImitationExtractDeps, type ImitationExtractOptions } from '../src/imitation/extractRun';
import { buildImitationPlan } from '../src/imitation/plan';
import { GATE_SCENARIOS } from '../src/search/gate';
import { newRunId, toRunRef, type RunManifest } from '../src/provenance';
import { playGame, fingerprintOf } from '../src/play';
import { RotatingWriter } from '../src/pool';
import type { GameRecord } from '../src/record';
import { encodeVariant } from '../src/variant';
import { readDecisionRecords } from '../../../vendor/open-asl/packages/bots/eval/decision-extract';
import { EXCLUDE_KEY_COLLISION, EXCLUDE_NOT_LEGAL } from '../../../vendor/open-asl/packages/bots/eval/decision-extract';
import type { DecisionOutput, DecisionRecord } from '../../../vendor/open-asl/packages/bots/eval/decision-extract';
import { fakeRecord } from './fixtures';
import { makeSample } from './imitationData';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ime-extract-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PIN = '078a6ff674d93cf7109f9d547703fc45845ba19d';
const SPEC16 = encodeVariant('mcts2', { sims: 16 });
const TEACHER = { id: 'mcts2', spec: SPEC16, reason: 'mcts2 at the primary budget 16: the R3 verdict is accepted', source: 'R3 accepted verdict: validation.json' };

function configOf(teacher: unknown = TEACHER): ImitationConfig {
  const p = join(dir, 'r5-imitation.json');
  writeFileSync(p, JSON.stringify({ schema: 1, teacher, seedsPerScenario: 2, budgetCoreSeconds: 100000, enginePin: PIN }));
  return loadImitationConfig(p);
}

/** Writes records into `name` with the arena's record writer (what the pool does). */
function writeRecords(name: string, records: GameRecord[], perFile = 5000): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  const w = new RotatingWriter(d, perFile);
  for (const r of records) w.append(r);
  w.close();
  return d;
}

/** A record of the teacher on `am` against the default heuristic2 on `ge`. */
const rec = (scenarioId: string, seed: string, over: { mirror?: boolean; capped?: boolean; winner?: string } = {}): GameRecord =>
  fakeRecord({ scenarioId, bots: { am: 'mcts2', ge: 'heuristic2' }, winner: over.winner ?? 'am', seed, ...(over.mirror !== undefined ? { mirror: over.mirror } : {}), ...(over.capped !== undefined ? { capped: over.capped } : {}) });

const S = GATE_SCENARIOS;

/**
 * A stand-in for the fork's extractor: reads the records with the real reader and turns each game into a few synthetic samples
 * (the real replay is exercised by the integration test below). Rules by record: a scenario outside the 14 and a capped game are
 * excluded under the reasons of the real extractor, and a seed that starts with `r5trn-illegal` is "chosen not legal".
 */
function fakeExtractor(spy: { teachers: unknown[] } = { teachers: [] }): Extractor {
  return {
    readDecisionRecords,
    extractAll(records: Iterable<DecisionRecord>, opts): DecisionOutput {
      spy.teachers.push(opts.teacher);
      const out: DecisionOutput = { samples: [], teacherSeen: [], total: { games: 0, used: 0, samples: 0, forced: 0, excluded: {} }, perScenario: {} };
      for (const r of records) {
        const sc = (out.perScenario[r.scenarioId] ??= { games: 0, used: 0, samples: 0, forced: 0, excluded: {} });
        const reason = !S.includes(r.scenarioId) ? 'not a search scenario' : r.capped ? 'no winner' : r.seed.startsWith('r5trn-illegal') ? EXCLUDE_NOT_LEGAL : null;
        for (const c of [out.total, sc]) {
          c.games++;
          if (reason !== null) c.excluded[reason] = (c.excluded[reason] ?? 0) + 1;
          else {
            c.used++;
            c.samples += 3;
            c.forced += 2;
          }
        }
        out.teacherSeen.push({ id: opts.teacher.id, paramsHash: r.bots['am']!.paramsHash ?? null, games: 1 });
        if (reason !== null) continue;
        const baseSeed = r.seed;
        for (let i = 0; i < 3; i++) out.samples.push(makeSample({ scenario: r.scenarioId, baseSeed, mirror: r.mirror, decisionIndex: i, attacker: true, n: 2 + i }));
      }
      return out;
    },
  };
}

const opts = (inDir: string, over: Partial<ImitationExtractOptions> = {}): ImitationExtractOptions => ({ inDir, outDir: join(dir, 'ds'), config: configOf(), ...over });
const deps = (extra: Partial<ImitationExtractDeps> = {}): ImitationExtractDeps => ({ engine: { commit: PIN, dirty: false }, extractor: fakeExtractor(), ...extra });

const GOOD = (): GameRecord[] => [rec(S[0]!, 'r5trn-1'), rec(S[0]!, 'r5trn-1', { mirror: true }), rec(S[1]!, 'r5trn-2'), rec(S[5]!, 'r5trn-3', { winner: 'ge' })];

describe('[IMD-004] imitation-extract: records to shards and manifest through the dataset writer', () => {
  it('writes the shards and the manifest of the records: counts, teacher (id and the paramsHash of its spec), seed prefix, engine commit, sources', async () => {
    const inDir = writeRecords('in', GOOD());
    const spy = { teachers: [] as unknown[] };
    const r = await runImitationExtract(opts(inDir), deps({ extractor: fakeExtractor(spy) }));
    const hash = fingerprintOf(SPEC16, undefined).split('#')[1]!;
    expect(spy.teachers.every((t) => JSON.stringify(t) === JSON.stringify({ id: 'mcts2', paramsHash: hash }))).toBe(true);
    expect(spy.teachers.length).toBeGreaterThan(0);
    const m = r.manifest;
    expect(m.counts.samples).toBe(12);
    expect(m.teacher).toEqual({ id: 'mcts2', paramsHash: hash });
    expect(m.seedPrefixes).toEqual(['r5trn']);
    expect(m.engineCommit).toBe(PIN);
    expect(m.source).toMatchObject({ extractions: 1, games: 4, used: 4, samples: 12, forced: 8, excluded: {} });
    // the manifest carries the (id, paramsHash) pairs of the teacher seats seen (the guard against a mixed-teacher dataset; it is inside the datasetHash)
    expect(m.teacherSeen).toEqual([{ id: 'mcts2', paramsHash: 'hash-mcts2', games: 4 }]);
    expect(JSON.parse(readFileSync(join(dir, 'ds', 'manifest.json'), 'utf8')).teacherSeen).toEqual(m.teacherSeen);
    expect(r.summary.teacherSeen).toEqual(m.teacherSeen);
    expect(JSON.parse(readFileSync(join(dir, 'ds', 'manifest.json'), 'utf8'))).toEqual(m);
    expect(readdirSync(join(dir, 'ds')).filter((f) => /^shard-\d{4}\.bin$/.test(f)).length).toBe(m.shards.length);
    // the dataset reads back through the reader of the writer's own code, every shard verified against its sha256
    expect([...readDataset(join(dir, 'ds')).samples()]).toHaveLength(12);
  });

  it('writes extract-summary.json: games, samples, forced and the exclusions per scenario and in total, and the teacher pairs seen', async () => {
    const inDir = writeRecords('in', [...GOOD(), rec('not-a-scenario', 'r5trn-9'), rec(S[2]!, 'r5trn-4', { capped: true })]);
    const r = await runImitationExtract(opts(inDir), deps());
    const summary = JSON.parse(readFileSync(join(dir, 'ds', EXTRACT_SUMMARY_FILE), 'utf8')) as { counts: { total: Record<string, any>; perScenario: Record<string, Record<string, any>> }; teacherSeen: unknown[]; source: Record<string, any> };
    expect(summary.counts.total).toMatchObject({ games: 6, used: 4, samples: 12, forced: 8, excluded: { 'not a search scenario': 1, 'no winner': 1 } });
    expect(summary.counts.perScenario[S[2]!]).toMatchObject({ games: 1, used: 0, excluded: { 'no winner': 1 } });
    expect(summary.counts.perScenario[S[0]!]).toMatchObject({ games: 2, used: 2, samples: 6 });
    expect(Object.keys(summary.counts.perScenario).slice(0, 14)).toEqual([...S]);
    expect(summary.teacherSeen.length).toBeGreaterThan(0);
    expect(r.manifest.source.excluded).toEqual({ 'no winner': 1, 'not a search scenario': 1 });
    expect(r.manifest.counts.samples).toBe(12);
  });

  it('merges the records of every games-NNNN.jsonl.gz of the directory, in file order', async () => {
    const inDir = writeRecords('in', GOOD(), 2);
    expect(readdirSync(inDir).filter((f) => f.startsWith('games-')).length).toBe(2);
    const one = writeRecords('in1', GOOD(), 5000);
    const a = await runImitationExtract(opts(inDir, { outDir: join(dir, 'a') }), deps());
    const b = await runImitationExtract(opts(one, { outDir: join(dir, 'b') }), deps());
    expect(a.manifest.counts).toEqual(b.manifest.counts);
    expect(readFileSync(join(dir, 'a', 'shard-0000.bin')).equals(readFileSync(join(dir, 'b', 'shard-0000.bin')))).toBe(true);
  });

  it('[IMD-003] the same records give byte-identical files: manifest, shards and summary', async () => {
    const inDir = writeRecords('in', GOOD());
    await runImitationExtract(opts(inDir, { outDir: join(dir, 'a') }), deps());
    await runImitationExtract(opts(inDir, { outDir: join(dir, 'b') }), deps());
    const names = readdirSync(join(dir, 'a')).sort();
    expect(names).toEqual(readdirSync(join(dir, 'b')).sort());
    expect(names).toEqual(expect.arrayContaining(['manifest.json', 'shard-0000.bin', EXTRACT_SUMMARY_FILE]));
    for (const n of names) expect(readFileSync(join(dir, 'a', n)).equals(readFileSync(join(dir, 'b', n))), n).toBe(true);
  });

  it('[IMD-004] splits into shards of --shard-samples samples, written by the dataset writer', async () => {
    const inDir = writeRecords('in', GOOD());
    const r = await runImitationExtract(opts(inDir, { shardSamples: 5 }), deps());
    expect(r.manifest.shards.map((s) => s.samples)).toEqual([5, 5, 2]);
  });
});

describe('[IMD-004] the manifest lists every teacher pair seen', () => {
  it('two paramsHash values on teacher seats give two pairs, sorted by hash, with their game counts', async () => {
    const mixed = [rec(S[0]!, 'r5trn-1'), rec(S[1]!, 'r5trn-2'), { ...rec(S[2]!, 'r5trn-3'), bots: { ...rec(S[2]!, 'r5trn-3').bots, am: { ...rec(S[2]!, 'r5trn-3').bots['am']!, paramsHash: 'aaaa' } } }];
    const r = await runImitationExtract(opts(writeRecords('in', mixed)), deps());
    expect(r.manifest.teacherSeen).toEqual([
      { id: 'mcts2', paramsHash: 'aaaa', games: 1 },
      { id: 'mcts2', paramsHash: 'hash-mcts2', games: 2 },
    ]);
  });
});

describe('[IME-001] imitation-extract reads training games only', () => {
  const noDataset = (): void => {
    const out = join(dir, 'ds');
    const left = existsSync(out) ? readdirSync(out) : [];
    expect(left, 'nothing is left in the output directory').toEqual([]);
  };

  it('refuses a record of another seed family (the acceptance seeds, the validation seeds, the R4 seeds), naming the seed, and leaves nothing', async () => {
    for (const bad of ['r5acc-1', 'sval-1', 'r4trn-1', 'gate-1', 'arena-1']) {
      const inDir = writeRecords(`in-${bad}`, [rec(S[0]!, 'r5trn-1'), rec(S[1]!, bad), rec(S[2]!, 'r5trn-2')]);
      await expect(runImitationExtract(opts(inDir), deps()), bad).rejects.toThrow(new RegExp(`${bad}.*r5trn|r5trn.*${bad}`));
      noDataset();
    }
  });

  it('a seed that only starts with r5trn is read (the prefix is compared with startsWith, like the guards)', async () => {
    const inDir = writeRecords('in', [rec(S[0]!, 'r5trn2-1')]);
    expect((await runImitationExtract(opts(inDir), deps())).manifest.counts.samples).toBe(3);
  });

  it('records the seed prefix of the games in the manifest', async () => {
    const inDir = writeRecords('in', [rec(S[0]!, 'r5trn-1')]);
    expect((await runImitationExtract(opts(inDir), deps())).manifest.seedPrefixes).toEqual(['r5trn']);
  });
});

describe('[IMD-003] imitation-extract stops on a replay or featurisation defect', () => {
  it('the defect reasons are the fork\'s own constants (a rename in the extractor must break this test, not the guard silently)', () => {
    expect([...DEFECT_REASONS].sort()).toEqual([EXCLUDE_NOT_LEGAL, EXCLUDE_KEY_COLLISION].sort());
    expect(EXCLUDE_NOT_LEGAL).toBe('chosen not legal');
  });

  it('a game whose chosen action is not legal stops the extraction as a defect (not an exclusion): the record is named and no file is left', async () => {
    const inDir = writeRecords('in', [rec(S[0]!, 'r5trn-1'), rec(S[1]!, 'r5trn-illegal-7'), rec(S[2]!, 'r5trn-2')]);
    const p = runImitationExtract(opts(inDir), deps());
    await expect(p).rejects.toBeInstanceOf(ImitationExtractDefect);
    await expect(p).rejects.toThrow(/chosen not legal.*r5trn-illegal-7|r5trn-illegal-7.*chosen not legal/);
    expect(existsSync(join(dir, 'ds')) ? readdirSync(join(dir, 'ds')) : []).toEqual([]);
  });

  it('a key collision stops it the same way', async () => {
    const inDir = writeRecords('in', [rec(S[0]!, 'r5trn-1')]);
    const extractor: Extractor = {
      readDecisionRecords,
      extractAll: (records, o) => {
        const out = fakeExtractor().extractAll(records, o);
        out.total.excluded = { [EXCLUDE_KEY_COLLISION]: 1 };
        return out;
      },
    };
    await expect(runImitationExtract(opts(inDir), deps({ extractor }))).rejects.toThrow(/key collision/);
  });

  it('every other exclusion is counted and does not stop it', async () => {
    const inDir = writeRecords('in', [rec(S[0]!, 'r5trn-1'), rec(S[1]!, 'r5trn-2', { capped: true })]);
    const r = await runImitationExtract(opts(inDir), deps());
    expect(r.manifest.source.excluded).toEqual({ 'no winner': 1 });
  });

  it('an extraction without any sample is refused (no dataset), saying how the games were excluded', async () => {
    const inDir = writeRecords('in', [rec(S[1]!, 'r5trn-2', { capped: true })]);
    await expect(runImitationExtract(opts(inDir), deps())).rejects.toThrow(/no samples/);
    expect(existsSync(join(dir, 'ds', 'manifest.json'))).toBe(false);
    expect(existsSync(join(dir, 'ds', EXTRACT_SUMMARY_FILE))).toBe(false);
  });
});

describe('[IMD-004] imitation-extract refusals before anything is read or written', () => {
  it('refuses an --in without records, and one that does not exist', async () => {
    mkdirSync(join(dir, 'empty'));
    await expect(runImitationExtract(opts(join(dir, 'empty')), deps())).rejects.toThrow(/games-\*\.jsonl\.gz|no records/);
    await expect(runImitationExtract(opts(join(dir, 'nowhere')), deps())).rejects.toThrow(/nowhere/);
    expect(existsSync(join(dir, 'ds'))).toBe(false);
  });

  it('refuses an engine that is not the config\'s pin, a dirty engine and an unknown commit', async () => {
    const inDir = writeRecords('in', GOOD());
    const extractor = fakeExtractor();
    const spy = vi.spyOn(extractor, 'readDecisionRecords');
    await expect(runImitationExtract(opts(inDir), deps({ extractor, engine: { commit: 'deadbeef', dirty: false } }))).rejects.toThrow(/pin/);
    await expect(runImitationExtract(opts(inDir), deps({ extractor, engine: { commit: PIN, dirty: true } }))).rejects.toThrow(/dirty/);
    await expect(runImitationExtract(opts(inDir), deps({ extractor, engine: { commit: null, dirty: false } }))).rejects.toThrow(/engine commit/);
    expect(spy).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'ds'))).toBe(false);
  });

  it('refuses an --out that already holds a dataset and leaves it as it is', async () => {
    const inDir = writeRecords('in', GOOD());
    await runImitationExtract(opts(inDir), deps());
    const before = readFileSync(join(dir, 'ds', 'manifest.json'));
    await expect(runImitationExtract(opts(inDir), deps())).rejects.toThrow(/already holds a dataset/);
    expect(readFileSync(join(dir, 'ds', 'manifest.json')).equals(before)).toBe(true);
  });

  it('refuses a seed prefix that is not the training family itself', async () => {
    const inDir = writeRecords('in', GOOD());
    await expect(runImitationExtract(opts(inDir, { seedPrefix: 'r5acc' }), deps())).rejects.toThrow(/r5trn/);
  });
});

// ---------------------------------------------------------------------------------------------------- the command

interface Out {
  out: string;
  err: string;
}

function io(extractor: Extractor | undefined, engine: { commit: string | null; dirty: boolean } = { commit: PIN, dirty: false }): CliIo & Out {
  const o = {
    out: '',
    err: '',
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: { engine: () => engine, ...(extractor !== undefined ? { extractor } : {}) },
  };
  return o;
}

const configFile = (): string => {
  configOf();
  return join(dir, 'r5-imitation.json');
};
const argv = (inDir: string, extra: string[] = []): string[] => ['imitation-extract', '--in', inDir, '--out', join(dir, 'ds'), '--config', configFile(), ...extra];

describe('arena imitation-extract', () => {
  it('[IMD-004] writes the dataset and prints the counts, exit 0', async () => {
    const inDir = writeRecords('in', GOOD());
    const c = io(fakeExtractor());
    expect(await main(argv(inDir), c)).toBe(0);
    expect(c.out).toMatch(/4 games/);
    expect(c.out).toMatch(/12 samples/);
    expect(c.out).toContain(join(dir, 'ds', 'manifest.json'));
    expect(existsSync(join(dir, 'ds', 'manifest.json'))).toBe(true);
  });

  it('[IME-001] a record of another seed family is a usage error (exit 2), nothing written', async () => {
    const inDir = writeRecords('in', [rec(S[0]!, 'r5acc-1')]);
    const c = io(fakeExtractor());
    expect(await main(argv(inDir), c)).toBe(2);
    expect(c.err).toMatch(/r5acc-1/);
    expect(existsSync(join(dir, 'ds')) ? readdirSync(join(dir, 'ds')) : []).toEqual([]);
  });

  it('[IMD-004] a missing or empty --in, an engine at another commit, a dirty one and an --out that holds a dataset are usage errors (exit 2)', async () => {
    mkdirSync(join(dir, 'empty'));
    expect(await main(argv(join(dir, 'empty')), io(fakeExtractor()))).toBe(2);
    expect(await main(argv(join(dir, 'nowhere')), io(fakeExtractor()))).toBe(2);
    const inDir = writeRecords('in', GOOD());
    expect(await main(argv(inDir), io(fakeExtractor(), { commit: 'deadbeef', dirty: false }))).toBe(2);
    expect(await main(argv(inDir), io(fakeExtractor(), { commit: PIN, dirty: true }))).toBe(2);
    expect(await main(argv(inDir), io(fakeExtractor()))).toBe(0);
    const again = io(fakeExtractor());
    expect(await main(argv(inDir), again)).toBe(2);
    expect(again.err).toMatch(/already holds a dataset/);
  });

  it('[IMD-003] a replay defect ("chosen not legal") is a runtime failure (exit 1) that names the record', async () => {
    const inDir = writeRecords('in', [rec(S[1]!, 'r5trn-illegal-7')]);
    const c = io(fakeExtractor());
    expect(await main(argv(inDir), c)).toBe(1);
    expect(c.err).toMatch(/chosen not legal/);
    expect(c.err).toMatch(/r5trn-illegal-7/);
  });

  it('[IMD-004] --out, --in and --config are required', async () => {
    const inDir = writeRecords('in', GOOD());
    for (const drop of ['--in', '--out']) {
      const a = argv(inDir);
      const i = a.indexOf(drop);
      a.splice(i, 2);
      const c = io(fakeExtractor());
      expect(await main(a, c), drop).toBe(2);
      expect(c.err).toContain(drop);
    }
    const c = io(fakeExtractor());
    expect(await main(['imitation-extract', '--in', inDir, '--out', join(dir, 'ds'), '--config', join(dir, 'nowhere.json')], c)).toBe(2);
    expect(c.err).toMatch(/nowhere\.json/);
  });
});

// ---------------------------------------------------------------------------------------------------- the real extractor

describe('[IMD-003] imitation-extract with the real extractor of the fork on a real game', () => {
  it('plays one game of the teacher (heuristic2-t0) as attacker in sk-s7, writes it with the arena record writer and extracts a dataset from the teacher seat only', async () => {
    const teacher = { id: 'heuristic2-t0', spec: 'heuristic2-t0', reason: 'test: a cheap teacher', source: 'test' };
    const config = configOf(teacher);
    const plan = buildImitationPlan({ prefix: 'r5trn', teacher, seedsPerScenario: 1 });
    const task = plan.games.find((g) => g.scenarioId === 'sk-s7' && !g.mirror && g.bots['am'] === 'heuristic2-t0')!;
    const manifest: RunManifest = {
      id: newRunId(),
      command: 'pnpm arena imitation-play (test)',
      argv: [],
      cwd: dir,
      params: { mode: 'imitation-play' },
      startedAt: '2026-11-26T09:00:00.000Z',
      env: { hostname: 'h', platform: 'darwin', arch: 'arm64', cpus: 1, node: 'v24', gpu: null },
      git: { commit: 'a'.repeat(40), branch: 'b', dirty: false, diffHash: null },
      engineGit: { commit: PIN, branch: null, dirty: false, diffHash: null },
      diffFile: null,
    };
    const record = await playGame(task, { run: toRunRef(manifest), record: 'actions', maxSteps: 3000 });
    // what a record of the data play holds: the bots with their parameters, the scenario, the seed, every action, the checkpoints, the run
    expect(record.bots['am']).toMatchObject({ id: 'heuristic2-t0' });
    expect(record.bots['am']!.paramsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.bots['am']!.params).toBeTypeOf('object');
    expect(record.bots['ge']).toMatchObject({ id: 'heuristic2' });
    expect(record.scenarioId).toBe('sk-s7');
    expect(record.seed).toBe('r5trn-0');
    expect(record.actions.length).toBeGreaterThan(100);
    expect(record.checkpoints.length).toBeGreaterThan(0);
    expect(record.run.command).toBe(manifest.command);
    expect(record.run.git.commit).toBe('a'.repeat(40));
    expect(record.result?.winner).toBeTruthy();
    expect(record.capped).toBe(false);

    const inDir = writeRecords('real', [record]);
    const a = await runImitationExtract({ inDir, outDir: join(dir, 'a'), config }, { engine: { commit: PIN, dirty: false } });
    expect(a.manifest.counts.samples).toBeGreaterThan(20);
    expect(a.manifest.source).toMatchObject({ games: 1, used: 1, excluded: {} });
    expect(a.manifest.teacher).toEqual({ id: 'heuristic2-t0', paramsHash: record.bots['am']!.paramsHash });
    expect(a.manifest.counts.perScenario['sk-s7']!.samples).toBe(a.manifest.counts.samples);
    // only the teacher seat (the attacker of sk-s7) gives samples, and the samples read back from the shards
    const samples = [...readDataset(join(dir, 'a')).samples()];
    expect(samples).toHaveLength(a.manifest.counts.samples);
    expect(samples.every((s) => s.meta.seat === true && s.meta.scenario === 'sk-s7' && s.meta.mirror === false)).toBe(true);
    // the same records, extracted again, give the same bytes
    await runImitationExtract({ inDir, outDir: join(dir, 'b'), config }, { engine: { commit: PIN, dirty: false } });
    for (const n of readdirSync(join(dir, 'a'))) expect(readFileSync(join(dir, 'a', n)).equals(readFileSync(join(dir, 'b', n))), n).toBe(true);
  }, 180_000);
});

describe('[IME-002] imitation-extract: the cluster sidecar the gate bootstraps over', () => {
  it('writes clusters.json: the (scenario, baseSeed) of every sample in dataset order as runs, bound to the sha256 of manifest.json', async () => {
    const inDir = writeRecords('in', GOOD());
    const r = await runImitationExtract(opts(inDir), deps());
    const doc = JSON.parse(readFileSync(join(dir, 'ds', CLUSTERS_FILE), 'utf8')) as { schema: number; manifestSha256: string; samples: number; runs: [string, string, number][] };
    expect(doc.schema).toBe(1);
    expect(doc.samples).toBe(r.manifest.counts.samples);
    expect(doc.manifestSha256).toBe(createHash('sha256').update(readFileSync(join(dir, 'ds', 'manifest.json'))).digest('hex'));
    // plain and mirrored game of one seed are two consecutive runs of the SAME cluster; the sample order is the dataset order
    expect(doc.runs).toEqual([
      [S[0]!, 'r5trn-1', 3],
      [S[0]!, 'r5trn-1', 3],
      [S[1]!, 'r5trn-2', 3],
      [S[5]!, 'r5trn-3', 3],
    ]);
    // the runs are what the shards hold, sample by sample
    const fromShards = [...readDataset(join(dir, 'ds')).samples()].map((s) => s.meta.scenario);
    expect(doc.runs.flatMap(([sc, , n]) => Array<string>(n).fill(sc))).toEqual(fromShards);
  });

  it('is deterministic: the same records give a byte-identical clusters.json', async () => {
    const inDir = writeRecords('in', GOOD());
    await runImitationExtract(opts(inDir, { outDir: join(dir, 'a') }), deps());
    await runImitationExtract(opts(inDir, { outDir: join(dir, 'b') }), deps());
    expect(readFileSync(join(dir, 'a', CLUSTERS_FILE)).equals(readFileSync(join(dir, 'b', CLUSTERS_FILE)))).toBe(true);
  });
});
