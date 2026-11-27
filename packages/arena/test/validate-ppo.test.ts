import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import type { RunManifest } from '../src/provenance';
import type { GameTask } from '../src/play';
import { runPpoSelect } from '../src/ppo/select';
import { encodeVariant } from '../src/variant';
import { clusterBootstrap } from '../src/validate/stats';
import { PPO_ACCEPT_CELLS, PPO_MCTS2_SPEC, buildPpoAcceptPlan } from '../src/validate/ppo-plan';
import { checkPpoCriterion, decidePpo, type PpoEvidence } from '../src/validate/ppo-verdicts';
import { PpoValidationRefusal, runPpoValidation, type PpoValidateOptions } from '../src/validate/ppo-run';
import type { SearchGame } from '../src/validate/search-verdicts';
import { imitationModelJson, writeModelFile } from './imitationModelFile';
import { ENGINE_COMMIT, ENV, GIT } from './ppoTrainFixtures';
import { OTHER, SCENARIO, SIDE, fakePool, seedIndex, writeRunDir, type Outcome, type Played, type RunDirOptions } from './ppoRunDirs';

/** [PPO-007] The acceptance `arena validate --mode ppo`: the chosen checkpoint, once per cell, on the fresh r6acc seeds, with the pre-registered thresholds. */

let root: string;
let n = 0;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'validate-ppo-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A finished run with a choice; `acceptGames` 4 (2 seed clusters per run). */
function chosenOf(o: RunDirOptions = {}): { runDir: string; chosen: string } {
  const runDir = writeRunDir(join(root, `run-${n++}`), o);
  const chosen = join(root, `chosen-${n++}.json`);
  runPpoSelect({ runs: [runDir], out: chosen });
  return { runDir, chosen };
}

const MANIFEST: RunManifest = {
  id: 'test-run',
  command: 'arena validate --mode ppo',
  argv: ['validate', '--mode', 'ppo'],
  cwd: '/work',
  params: {},
  startedAt: '2026-01-02T00:00:00.000Z',
  env: ENV,
  git: { commit: GIT.commit, branch: GIT.branch, dirty: false, diffHash: null },
  engineGit: { commit: ENGINE_COMMIT, branch: null, dirty: false, diffHash: null },
  diffFile: null,
};

const learnerOf = (t: GameTask): string => t.bots[SIDE]!;
const opponentOf = (t: GameTask): string => t.bots[OTHER]!;

function accept(chosenPath: string, outDir: string, played: Played[], outcome: (t: GameTask) => Outcome = () => 'win', over: Partial<PpoValidateOptions> = {}, searchStats?: (t: GameTask) => Record<string, unknown> | undefined) {
  return runPpoValidation(
    { chosenPath, outDir, resamples: 200, ...over },
    { runTasks: fakePool(played, outcome, searchStats), manifest: MANIFEST, engine: { commit: ENGINE_COMMIT, dirty: false }, loadavg: () => [1, 2, 3], now: () => new Date('2026-01-02T01:00:00.000Z') },
  );
}

const readJson = (p: string): Record<string, unknown> => JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;

async function refusedBeforeAnyGame(p: Promise<unknown>, played: Played[], pattern: RegExp): Promise<void> {
  await expect(p).rejects.toBeInstanceOf(PpoValidationRefusal);
  await expect(p).rejects.toThrow(pattern);
  expect(played).toEqual([]);
}

const game = (seed: number, mirror: boolean, win: boolean, extra: Partial<SearchGame> = {}): SearchGame => ({ scenario: SCENARIO, seed: `r6acc-${seed}`, mirror, win, capped: false, failed: false, coreSeconds: 1, ...extra });
/** Games of 4 clusters (seeds 0..3, plain and mirrored) from 8 results in order. */
const games = (wins: number[], extra: (i: number) => Partial<SearchGame> = () => ({})): SearchGame[] => wins.map((w, i) => game(Math.floor(i / 2), i % 2 === 1, w === 1, extra(i)));

describe('PPO-007 the plan', () => {
  // a real model file (the imit variant validates it): written at collection time, removed with the other files
  const modelDir = mkdtempSync(join(tmpdir(), 'validate-ppo-plan-'));
  afterAll(() => rmSync(modelDir, { recursive: true, force: true }));
  const learner = encodeVariant('imit', { model: writeModelFile(modelDir, 'iter-4.json', imitationModelJson({ seed: 4 })) });

  it('PPO-007 five cells: the learner vs R1 heuristic (A), vs mcts2@16 (B), vs pass (C), and the references default heuristic2 vs R1 (D1) and vs mcts2@16 (D2)', () => {
    const plan = buildPpoAcceptPlan({ prefix: 'r6acc', scenarioId: SCENARIO, side: SIDE, learnerSpec: learner, acceptGames: 4 });
    expect(PPO_MCTS2_SPEC).toBe('mcts2+eyJzaW1zIjoxNn0');
    expect(plan.cells.map((c) => [c.id, c.learner, c.opponent])).toEqual([
      ['A', learner, 'heuristic'],
      ['B', learner, PPO_MCTS2_SPEC],
      ['C', learner, 'pass'],
      ['D1', 'heuristic2', 'heuristic'],
      ['D2', 'heuristic2', PPO_MCTS2_SPEC],
    ]);
    expect(PPO_ACCEPT_CELLS.map((c) => c.id)).toEqual(['A', 'B', 'C', 'D1', 'D2']);
    for (const c of plan.cells) {
      const tasks = plan.tasks[c.id];
      expect(tasks).toHaveLength(4);
      expect(tasks.map((t) => [t.seed, t.mirror])).toEqual([
        ['r6acc-0', false],
        ['r6acc-0', true],
        ['r6acc-1', false],
        ['r6acc-1', true],
      ]);
      for (const t of tasks) expect(t).toMatchObject({ scenarioId: SCENARIO, los: 'grid', bots: { [SIDE]: c.learner, [OTHER]: c.opponent } });
    }
    expect(plan.games).toHaveLength(20);
    expect(plan.seeds).toEqual(['r6acc-0', 'r6acc-1']);
  });

  it('PPO-007 seed fence: the plan refuses r6trn, r6sel, the pilot seeds, r5*, r4* and every prefix owned by another command', () => {
    for (const prefix of ['r6trn', 'r6sel', 'r6trn-pilot', 'r5acc', 'r5bacc', 'r5trn', 'r4acc', 'r4sel', 'sval', 'arena', 'fixv']) {
      expect(() => buildPpoAcceptPlan({ prefix, scenarioId: SCENARIO, side: SIDE, learnerSpec: learner, acceptGames: 4 }), prefix).toThrow(/r6acc/);
    }
  });
});

describe('PPO-007 the verdicts', () => {
  const stats = (rate: number, lo: number, hi: number) => ({ n: 100, clusters: 50, wins: Math.round(rate * 100), rate, lo, hi, resamples: 10000, level: 0.95 });

  it('PPO-007 a lower bound of 0.47 fails PA1 whatever the point estimate, naming the number and the 0.5 threshold', () => {
    for (const rate of [0.48, 0.62, 0.9]) {
      const r = checkPpoCriterion('PA1', stats(rate, 0.47, 0.95), true);
      expect(r.status).toBe('fail');
      expect(r.reason).toContain('0.4700');
      expect(r.reason).toContain('0.5');
    }
    expect(checkPpoCriterion('PA1', stats(0.7, 0.5, 0.9), true).status).toBe('fail');
    expect(checkPpoCriterion('PA1', stats(0.7, 0.5001, 0.9), true).status).toBe('pass');
    expect(checkPpoCriterion('PA2', stats(0.7, 0.51, 0.9), true).status).toBe('pass');
    expect(checkPpoCriterion('PA1', stats(0.7, 0.6, 0.9), false).status).toBe('insufficient');
  });

  it('PPO-007 the spec scenario on SYNTHETIC GAMES: cell A wins 55 of 100 (point estimate above 0.5) but the cluster-bootstrap lower bound is not above 0.5: PA1 fails, naming 0.5 and the bound', () => {
    // 50 clusters (seed + mirror): 27 won twice, 1 won once, 22 never: 55 wins of 100 games
    const perCluster = [...Array<number>(27).fill(2), 1, ...Array<number>(22).fill(0)];
    const cellA = perCluster.flatMap((w, j) => [game(j, false, w >= 1), game(j, true, w >= 2)]);
    const zeros = perCluster.flatMap((_, j) => [game(j, false, false), game(j, true, false)]);
    const d = decidePpo({ A: cellA, B: zeros, C: zeros, D1: zeros, D2: zeros }, { seed: 'r6acc|ppo' });
    expect(d.cells.A).toMatchObject({ games: 100, clusters: 50, wins: 55, rate: 0.55 });
    expect(d.pa1.lo).toBeLessThanOrEqual(0.5);
    expect(d.pa1.status).toBe('fail');
    expect(d.pa1.reason).toContain('0.5');
    expect(d.pa1.reason).toContain(d.pa1.lo.toFixed(4));
    expect(d.outcome).toBe('fail');
  });

  it('PPO-007 the win rate of a cell is the cluster bootstrap over seed clusters (the seed and its mirror are one cluster); a draw or a capped game is not a win and stays in the denominator', () => {
    const all = clusterBootstrap([[1, 1], [1, 1], [1, 1]], { seed: 1, resamples: 500 });
    expect(all).toMatchObject({ n: 6, clusters: 3, wins: 6, rate: 1, lo: 1, hi: 1 });
    const e: PpoEvidence = {
      A: games([1, 1, 1, 0, 1, 1, 1, 1], (i) => (i === 3 ? { capped: true } : {})),
      B: games([0, 0, 0, 0, 0, 0, 0, 0]),
      C: games([1, 1, 1, 1, 1, 1, 1, 1]),
      D1: games([0, 0, 0, 0, 0, 0, 0, 0]),
      D2: games([0, 0, 0, 0, 0, 0, 0, 0]),
    };
    const d = decidePpo(e, { seed: 'r6acc|ppo', resamples: 1000 });
    expect(d.cells.A).toMatchObject({ games: 8, clusters: 4, wins: 7, rate: 0.875 });
    expect(d.pa3.status).toBe('reported');
    expect(d.pa3.rate).toBe(1);
  });

  it('PPO-007 the gain over default Heuristic 2 is the PAIRED cluster bootstrap of the difference of win rates on the same clusters (hand-computed)', () => {
    // every cluster: the learner wins both games, H2 one of two: the difference is 0.5 in every resample
    const flat: PpoEvidence = { A: games([1, 1, 1, 1, 1, 1, 1, 1]), B: games([1, 1, 1, 1, 1, 1, 1, 1]), C: games([1, 1, 1, 1, 1, 1, 1, 1]), D1: games([1, 0, 0, 1, 1, 0, 0, 1]), D2: games([0, 0, 0, 0, 0, 0, 0, 0]) };
    const d = decidePpo(flat, { seed: 'r6acc|ppo', resamples: 1000 });
    expect(d.gains.r1).toMatchObject({ learnerRate: 1, referenceRate: 0.5, gain: 0.5, lo: 0.5, hi: 0.5, clusters: 4 });
    expect(d.gains.mcts2).toMatchObject({ learnerRate: 1, referenceRate: 0, gain: 1, lo: 1, hi: 1 });
    // learner 5/8 (clusters 2,1,0,2), H2 3/8 (clusters 0,1,1,1): the difference 0.25, inside its interval
    const mixed: PpoEvidence = { ...flat, A: games([1, 1, 1, 0, 0, 0, 1, 1]), D1: games([0, 0, 1, 0, 0, 1, 1, 0]) };
    const g = decidePpo(mixed, { seed: 'r6acc|ppo', resamples: 2000 }).gains.r1;
    expect(g.gain).toBeCloseTo(0.25, 12);
    expect(g.lo).toBeLessThanOrEqual(0.25);
    expect(g.hi).toBeGreaterThanOrEqual(0.25);
    expect(g.lo).toBeGreaterThanOrEqual(-0.5);
  });

  it('PPO-007 a game without a record makes its criterion and the verdict insufficient (the earlier validations\' rule), never a pass', () => {
    const e: PpoEvidence = {
      A: games([1, 1, 1, 1, 1, 1, 1, 1], (i) => (i === 5 ? { failed: true, win: false } : {})),
      B: games([1, 1, 1, 1, 1, 1, 1, 1]),
      C: games([1, 1, 1, 1, 1, 1, 1, 1]),
      D1: games([0, 0, 0, 0, 0, 0, 0, 0]),
      D2: games([0, 0, 0, 0, 0, 0, 0, 0]),
    };
    const d = decidePpo(e, { seed: 'r6acc|ppo', resamples: 500 });
    expect(d.pa1.status).toBe('insufficient');
    expect(d.pa2.status).toBe('pass');
    expect(d.outcome).toBe('insufficient');
    const ref = decidePpo({ ...e, A: games([1, 1, 1, 1, 1, 1, 1, 1]), D2: games([0, 0, 0, 0, 0, 0, 0, 0], (i) => (i === 0 ? { failed: true } : {})) }, { seed: 'r6acc|ppo', resamples: 500 });
    // cell A complete: PA1 is decided (final); only the reference cell is incomplete
    expect(ref.pa1.status).toBe('pass');
    expect(ref.outcome).toBe('pass');
    expect(ref.completeness.complete).toBe(false);
  });
  it('PPO-007 swallowed errors or fall-backs of the learner in a cell fail its criterion (as PC6 / VC6 of the earlier validations reject them), whatever the win rate', () => {
    const all = (w: number) => games([w, w, w, w, w, w, w, w]);
    const e: PpoEvidence = { A: all(1), B: all(1), C: all(1), D1: all(0), D2: all(0) };
    const clean = decidePpo(e, { seed: 'r6acc|ppo', resamples: 500 });
    expect(clean.pa1.status).toBe('pass');
    const d = decidePpo(e, { seed: 'r6acc|ppo', resamples: 500, learnerSilentFallbacks: { A: 2, B: 0, C: 1 } });
    expect(d.pa1.status).toBe('fail');
    expect(d.pa1.reason).toMatch(/2 swallowed error\(s\) or fall-back/);
    expect(d.pa2.status).toBe('pass');
    expect(d.pa3.reason).toMatch(/1 swallowed error\(s\) or fall-back/);
    expect(d.outcome).toBe('fail');
    // a cell with a game without a record stays insufficient first (the rerun completes it; the decided status is then final)
    const missing = decidePpo({ ...e, A: games([1, 1, 1, 1, 1, 1, 1, 1], (i) => (i === 0 ? { failed: true, win: false } : {})) }, { seed: 'r6acc|ppo', resamples: 500, learnerSilentFallbacks: { A: 2 } });
    expect(missing.pa1.status).toBe('insufficient');
  });
});

describe('PPO-007 refusals before any game (exit 2)', () => {
  it('PPO-007 no chosen.json, or a file that is not a choice', async () => {
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(join(root, 'nope.json'), join(root, `out-${n++}`), played), played, /chosen/);
    const bad = join(root, `bad-${n++}.json`);
    writeFileSync(bad, '{"schema": 2}');
    await refusedBeforeAnyGame(accept(bad, join(root, `out-${n++}`), played), played, /schema/);
  });

  it('PPO-007 a tampered model (the file is not the one chosen)', async () => {
    const { runDir, chosen } = chosenOf();
    writeFileSync(join(runDir, 'models', 'iter-4.json'), JSON.stringify(imitationModelJson({ seed: 55 })));
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(chosen, join(root, `out-${n++}`), played), played, /sha256/);
  });

  it('PPO-007 a running, a pilot and a failed run', async () => {
    for (const [over, pattern] of [
      [{ status: 'running' }, /finished/],
      [{ pilot: true }, /PILOT/],
      [{ status: 'failed' }, /failed/],
    ] as const) {
      const { runDir, chosen } = chosenOf();
      const rj = readJson(join(runDir, 'run.json'));
      writeFileSync(join(runDir, 'run.json'), JSON.stringify({ ...rj, ...over }));
      const played: Played[] = [];
      await refusedBeforeAnyGame(accept(chosen, join(root, `out-${n++}`), played), played, pattern);
    }
  });

  it('PPO-007 config hashes that do not line up (chosen.json, run.json, config.json)', async () => {
    const { chosen } = chosenOf();
    const c = readJson(chosen);
    const tampered = JSON.stringify({ ...c, configHash: 'c'.repeat(64) });
    writeFileSync(chosen, tampered);
    writeFileSync(join(String(c['runDir']), 'chosen.json'), tampered);
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(chosen, join(root, `out-${n++}`), played), played, /config hash/);
    const b = chosenOf();
    const rj = readJson(join(b.runDir, 'run.json'));
    writeFileSync(join(b.runDir, 'run.json'), JSON.stringify({ ...rj, configHash: 'd'.repeat(64) }));
    await refusedBeforeAnyGame(accept(b.chosen, join(root, `out-${n++}`), played), played, /config/);
  });

  it('PPO-007 the choice is read from the run directory: refused when <runDir>/chosen.json is missing or --chosen is not byte-identical to it', async () => {
    const a = chosenOf();
    rmSync(join(a.runDir, 'chosen.json'));
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(a.chosen, join(root, `out-${n++}`), played), played, /no checkpoint is recorded/);
    const b = chosenOf();
    const copy = join(root, `copy-${n++}.json`);
    writeFileSync(copy, `${JSON.stringify(readJson(b.chosen))}\n`); // same content, other bytes
    await refusedBeforeAnyGame(accept(copy, join(root, `out-${n++}`), played), played, /byte-identical/);
  });

  it('PPO-007 the marker of the run names the accepted choice: another checkpoint of the same run is refused even after the --out was deleted', async () => {
    const { runDir, chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    expect((await accept(chosen, out, [], () => 'win')).outcome).toBe('pass');
    rmSync(out, { recursive: true, force: true });
    // a valid choice of ANOTHER iteration of the same run, written to both places
    const c = readJson(chosen);
    const rj = readJson(join(runDir, 'run.json')) as { models: Record<string, string> };
    const line = readFileSync(join(runDir, 'selection.jsonl'), 'utf8').split('\n').map((l) => (l ? JSON.parse(l) : null)).find((l) => l?.iteration === 2);
    const other = `${JSON.stringify({ ...c, iteration: 2, modelPath: join(runDir, 'models', 'iter-2.json'), modelSha256: rj.models['2'], selection: line }, null, 2)}\n`;
    writeFileSync(chosen, other);
    writeFileSync(join(runDir, 'chosen.json'), other);
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(chosen, out, played), played, /another choice|chosen/);
  });

  it('PPO-007 an engine that is not the pin, or dirty', async () => {
    const { chosen } = chosenOf();
    const played: Played[] = [];
    const p = runPpoValidation({ chosenPath: chosen, outDir: join(root, `out-${n++}`) }, { runTasks: fakePool(played, () => 'win'), manifest: MANIFEST, engine: { commit: 'b'.repeat(40), dirty: false } });
    await refusedBeforeAnyGame(p, played, /engine/);
  });

  it('PPO-007 an existing verdict (pass or fail) for the cell is refused, and so is another --out for the same run', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const first = await accept(chosen, out, [], () => 'win');
    expect(first.outcome).toBe('pass');
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(chosen, out, played), played, /once per cell/);
    await refusedBeforeAnyGame(accept(chosen, join(root, `out-${n++}`), played), played, /already/);
  });

  it('PPO-007 a different chosen.json for the same --out is refused', async () => {
    const a = chosenOf();
    const b = chosenOf();
    const out = join(root, `out-${n++}`);
    await accept(a.chosen, out, [], (t) => (seedIndex(t) === 0 && t.mirror ? 'fail' : 'win'));
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(b.chosen, out, played), played, /chosen/);
  });
});

describe('PPO-007 the acceptance run', () => {
  it('PPO-007 plays the 5 cells x acceptGames games through the recorded play path into --out and writes validation.json and validation.md', async () => {
    const { runDir, chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const played: Played[] = [];
    // the learner wins vs R1 and pass, loses vs mcts2; H2 wins one of two vs R1
    const file = await accept(chosen, out, played, (t) => (opponentOf(t) === PPO_MCTS2_SPEC ? 'loss' : learnerOf(t) === 'heuristic2' ? (t.mirror ? 'win' : 'loss') : 'win'));
    expect(played).toHaveLength(1);
    expect(played[0]!.tasks).toHaveLength(20);
    expect(played[0]!.opts).toMatchObject({ outDir: out, record: 'trajectory' });
    expect(readdirSync(out).some((f) => /^games-\d+\.jsonl\.gz$/.test(f))).toBe(true);
    expect(file.mode).toBe('ppo');
    expect(file.chosen).toMatchObject({ runDir, iteration: 4 });
    expect(file.config).toMatchObject({ seedPrefix: 'r6acc', acceptGames: 4, clusters: 2, seeds: ['r6acc-0', 'r6acc-1'], resamples: 200 });
    expect(file.config).not.toHaveProperty('extensions');
    expect(readFileSync(join(runDir, 'chosen.json'), 'utf8')).toBe(readFileSync(chosen, 'utf8'));
    expect(file.decision.pa1.status).toBe('pass');
    expect(file.decision.pa2.status).toBe('fail');
    expect(file.decision.gains.r1.gain).toBe(0.5);
    expect(file.outcome).toBe('pass');
    expect(readJson(join(out, 'validation.json'))['outcome']).toBe('pass');
    const md = readFileSync(join(out, 'validation.md'), 'utf8');
    for (const s of ['PA1', 'PA2', 'PA3', '0.5', 'r6acc-0', 'heuristic2', PPO_MCTS2_SPEC, runDir]) expect(md).toContain(s);
    expect(readJson(join(runDir, 'acceptance.json'))).toMatchObject({ prefix: 'r6acc', out });
  });


  it('PPO-007 the learner seat\'s swallowed errors in the game records are counted per cell (validation.json and .md) and fail the criterion of their cell', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const played: Played[] = [];
    const seat = (swallowedErrors: number) => ({ [SIDE]: { decisions: 40, searches: 0, rollouts: 0, truncatedRollouts: 0, wallMs: 1, presetCounts: {}, fallbacks: 0, swallowedErrors, unequalDecisions: 0, lastError: null } });
    // the learner wins everything, but in one game against R1 its scorer failed twice and Heuristic 2 played those decisions
    const file = await accept(chosen, out, played, () => 'win', {}, (t) => (learnerOf(t) !== 'heuristic2' ? seat(opponentOf(t) === 'heuristic' && t.seed.endsWith('-1') && t.mirror ? 2 : 0) : undefined));
    expect(file.cells.find((c) => c.id === 'A')!.swallowedErrors).toBe(2);
    expect(file.cells.find((c) => c.id === 'B')!.swallowedErrors).toBe(0);
    expect(file.decision.pa1.status).toBe('fail');
    expect(file.outcome).toBe('fail');
    expect(readFileSync(join(out, 'validation.md'), 'utf8')).toContain('2 swallowed error(s) or fall-back(s) of the learner');
  });

  it('PPO-007 validation.json and validation.md record the training opponent of the run next to the fixed opponent of cell A (R1 heuristic); a difference is reported, not refused', async () => {
    const { chosen } = chosenOf({ config: { opponent: 'heuristic2' } });
    const out = join(root, `out-${n++}`);
    const file = await accept(chosen, out, []);
    expect(file.config).toMatchObject({ trainingOpponent: 'heuristic2', cellAOpponent: 'heuristic' });
    const md = readFileSync(join(out, 'validation.md'), 'utf8');
    expect(md).toContain('training opponent of the run: `heuristic2`');
    expect(md).toContain('cell A (PA1) opponent: `heuristic`');
  });

  it('PPO-007 insufficient (a game of A without a record): the only remedy is a rerun of the SAME --out, which plays exactly the missing game on the same seed; then the decided verdict is final', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const missing = (t: GameTask): boolean => seedIndex(t) === 1 && t.mirror && opponentOf(t) === 'heuristic' && learnerOf(t) !== 'heuristic2';
    const first = await accept(chosen, out, [], (t) => (missing(t) ? 'fail' : 'win'));
    expect(first.outcome).toBe('insufficient');
    expect(first.decision.pa1.status).toBe('insufficient');
    expect(first.failures).toHaveLength(1);
    const p2: Played[] = [];
    const second = await accept(chosen, out, p2, () => 'win');
    const again = p2.flatMap((p) => p.playedTasks);
    expect(again).toHaveLength(1);
    expect(missing(again[0]!)).toBe(true);
    expect(second.config.seeds).toEqual(['r6acc-0', 'r6acc-1']);
    expect(second.decision.cells.A).toMatchObject({ games: 4, clusters: 2 });
    expect(second.outcome).toBe('pass');
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(chosen, out, played), played, /once per cell/);
  });

  it('PPO-007 a decided PA1 (cell A complete) is final while a reference cell is incomplete: the rerun only completes the other cells and the PA1 line is carried over identically; then reruns are refused', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const first = await accept(chosen, out, [], (t) => (opponentOf(t) === PPO_MCTS2_SPEC && learnerOf(t) === 'heuristic2' && seedIndex(t) === 0 && !t.mirror ? 'fail' : opponentOf(t) === 'heuristic' && learnerOf(t) !== 'heuristic2' ? 'loss' : 'win'));
    expect(first.decision.pa1.status).toBe('fail');
    expect(first.outcome).toBe('fail');
    expect(first.decision.completeness.complete).toBe(false);
    const storedPa1 = (readJson(join(out, 'validation.json'))['decision'] as Record<string, unknown>)['pa1'];
    const p2: Played[] = [];
    // were cell A replayed it would now win: it is not replayed, and PA1 does not change
    const second = await accept(chosen, out, p2, () => 'win');
    expect(p2.flatMap((p) => p.playedTasks).map((t) => [learnerOf(t), opponentOf(t), t.seed, t.mirror])).toEqual([['heuristic2', PPO_MCTS2_SPEC, 'r6acc-0', false]]);
    expect((readJson(join(out, 'validation.json'))['decision'] as Record<string, unknown>)['pa1']).toEqual(storedPa1);
    expect(second.outcome).toBe('fail');
    expect(second.decision.completeness.complete).toBe(true);
    const played: Played[] = [];
    await refusedBeforeAnyGame(accept(chosen, out, played), played, /once per cell/);
  });

  it('PPO-007 a rerun that would change a decided PA1 is a failure and writes no new verdict', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    await accept(chosen, out, [], (t) => (opponentOf(t) === 'pass' && seedIndex(t) === 0 && !t.mirror ? 'fail' : 'win'));
    const v = readJson(join(out, 'validation.json'));
    const decision = v['decision'] as { pa1: Record<string, unknown> };
    writeFileSync(join(out, 'validation.json'), JSON.stringify({ ...v, decision: { ...decision, pa1: { ...decision.pa1, lo: 0.123 } } }));
    const before = readFileSync(join(out, 'validation.json'), 'utf8');
    await expect(accept(chosen, out, [], () => 'win')).rejects.toThrow(/PA1/);
    expect(readFileSync(join(out, 'validation.json'), 'utf8')).toBe(before);
  });

  it('PPO-007 a run killed before its verdict is resumed by a rerun of the same --out (the played games are kept)', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const crash = runPpoValidation(
      { chosenPath: chosen, outDir: out, resamples: 200 },
      { runTasks: async () => Promise.reject(new Error('killed')), manifest: MANIFEST, engine: { commit: ENGINE_COMMIT, dirty: false }, loadavg: () => [1, 2, 3] },
    );
    await expect(crash).rejects.toThrow('killed');
    expect(existsSync(join(out, 'validation.json'))).toBe(false);
    const p: Played[] = [];
    expect((await accept(chosen, out, p, () => 'win')).outcome).toBe('pass');
    expect(p.flatMap((x) => x.playedTasks)).toHaveLength(20);
  });
});

describe('PPO-007 arena validate --mode ppo (CLI)', () => {
  function cli(argv: string[], played: Played[] = [], outcome: (t: GameTask) => Outcome = () => 'win') {
    let out = '';
    let err = '';
    const io: CliIo = {
      stdout: { write: (s) => (out += s) },
      stderr: { write: (s) => (err += s) },
      env: { HOME: '/home/nobody' },
      hooks: { engine: () => ({ commit: ENGINE_COMMIT, dirty: false }), runTasks: fakePool(played, outcome) },
    };
    return main(argv, io).then((code) => ({ code, out, err }));
  }

  it('PPO-007 --plan-only prints the cells, games, seeds, the bots and their fingerprints, and plays and writes nothing', async () => {
    const { chosen, runDir } = chosenOf();
    const out = join(root, `out-${n++}`);
    const played: Played[] = [];
    const r = await cli(['validate', '--mode', 'ppo', '--chosen', chosen, '--out', out, '--plan-only'], played);
    expect(r.code).toBe(0);
    expect(played).toEqual([]);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(join(runDir, 'acceptance.json'))).toBe(false);
    for (const s of ['A', 'D2', 'r6acc-0', 'r6acc-1', PPO_MCTS2_SPEC, 'heuristic2', 'pass', '4 games', 'total: 20 games (A 4, B 4, C 4, D1 4, D2 4)']) expect(r.out).toContain(s);
    expect(r.out).not.toMatch(/extension/);
    expect(r.out).toMatch(/imit@/);
  });

  it('PPO-007 plays and exits 0 on a pass; exit 2 (no game) for a missing --chosen, a refused run, an option of another mode', async () => {
    const { chosen } = chosenOf();
    const out = join(root, `out-${n++}`);
    const r = await cli(['validate', '--mode', 'ppo', '--chosen', chosen, '--out', out, '--workers', '2']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/PA1/);
    const played: Played[] = [];
    expect((await cli(['validate', '--mode', 'ppo', '--out', join(root, `out-${n++}`)], played)).code).toBe(2);
    expect((await cli(['validate', '--mode', 'ppo', '--chosen', chosen, '--out', out], played)).code).toBe(2);
    expect((await cli(['validate', '--mode', 'ppo', '--chosen', chosen, '--out', join(root, `o-${n++}`), '--seed-prefix', 'r6acc'], played)).code).toBe(2);
    expect((await cli(['validate', '--mode', 'imitation', '--chosen', chosen, '--out', join(root, `o-${n++}`)], played)).code).toBe(2);
    expect((await cli(['validate', '--mode', 'ppo', '--chosen', chosen, '--out', join(root, `o-${n++}`), '--extend'], played)).code).toBe(2);
    expect((await cli(['validate', '--mode', 'search', '--chosen', chosen, '--out', join(root, `o-${n++}`)], played)).code).toBe(2);
    expect(played).toEqual([]);
    expect(USAGE).toContain('arena validate --mode ppo --chosen');
  });

  it('PPO-007 an insufficient verdict exits 1 and says to rerun the same --out', async () => {
    const { chosen } = chosenOf();
    const r = await cli(['validate', '--mode', 'ppo', '--chosen', chosen, '--out', join(root, `out-${n++}`)], [], (t) => (seedIndex(t) === 0 ? 'fail' : 'win'));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/insufficient/);
    expect(r.out).toMatch(/rerun the same --out/);
    expect(r.out).not.toMatch(/extend/);
    expect(USAGE).not.toMatch(/--extend/);
  });
});
