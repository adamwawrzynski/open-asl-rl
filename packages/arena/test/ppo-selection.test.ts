import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scenarioById } from '@asl/content';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gameFiles, readRecords, RecordWriter, type GameRecord } from '../src/record';
import { taskKey, type GameTask } from '../src/play';
import { doneKeys, type PoolOptions, type PoolResult } from '../src/pool';
import { SelectionRefusal, evaluateCheckpoint } from '../src/ppo/selection';
import { runPpoTrain } from '../src/ppo/train';
import { encodeVariant } from '../src/variant';
import { imitationModelJson, writeModelFile } from './imitationModelFile';
import { configObject, fakeDeps, newCalls, readJson, trainOptions, writeJson } from './ppoTrainFixtures';

/** [PPO-007] The in-loop selection evaluation (`evaluateCheckpoint`): the greedy model as the learner against the training opponent on the FIXED `r6sel-` seeds, through the arena's recorded play path. */

let root: string;
let n = 0;
let runDir: string;
const SIDES = scenarioById('sk-s7')!.sides.map((s) => s.side);
const OTHER = SIDES.find((s) => s !== 'am')!;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'ppo-select-'));
  const model = join(root, 'initial.json');
  writeFileSync(model, '{"initial":true}\n');
  const cfg = writeJson(join(root, 'cfg', 'r6-ppo-a.json'), configObject(model, { iterations: 4, selectEvery: 4, selectGames: 6 }));
  runDir = join(root, 'run');
  await runPpoTrain(trainOptions(cfg, runDir), fakeDeps(newCalls()));
  // the fake trainer's models are not models: the selection bot is built from a real one (the variant spec validates the file)
  for (const k of [0, 1, 2, 3, 4]) writeModelFile(join(runDir, 'models'), `iter-${k}.json`, imitationModelJson({ seed: k + 1 }));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Played {
  tasks: GameTask[];
  opts: PoolOptions;
}

/** A pool stand-in: writes one record per task in the arena's file format; `outcome` decides each game. */
function fakePool(
  played: Played[],
  outcome: (t: GameTask) => 'win' | 'loss' | 'draw' | 'capped' | 'fail' = (t) => (Number(t.seed.split('-').at(-1)) % 2 === 0 ? 'win' : 'loss'),
  searchStats?: (t: GameTask) => Record<string, unknown> | undefined,
) {
  return async (tasks: GameTask[], opts: PoolOptions): Promise<PoolResult> => {
    played.push({ tasks, opts });
    const result: PoolResult = { written: 0, skipped: 0, failed: [] };
    mkdirSync(opts.outDir, { recursive: true });
    const done = opts.done ?? doneKeys(opts.outDir);
    const writer = new RecordWriter(join(opts.outDir, 'games-0001.jsonl.gz'));
    for (const t of tasks) {
      const key = taskKey(t, opts.fingerprints);
      if (done.has(key)) {
        result.skipped++;
        continue;
      }
      const o = outcome(t);
      if (o === 'fail') {
        result.failed.push({ key, error: 'boom', reason: 'error' });
        continue;
      }
      const rec = {
        v: 1,
        key,
        run: opts.run,
        rulesVersion: 'x',
        los: t.los,
        scenarioId: t.scenarioId,
        balance: t.balance,
        seed: t.seed,
        mirror: t.mirror,
        bots: Object.fromEntries(Object.entries(t.bots).map(([s, spec]) => [s, { spec, id: spec, version: '1', paramsHash: 'h' }])),
        actions: [],
        checkpoints: [],
        result: o === 'capped' ? null : { winner: o === 'win' ? 'am' : o === 'loss' ? OTHER : null, reason: 'test' },
        capped: o === 'capped',
        steps: 3,
        ms: 1,
        progress: {},
        ...(searchStats?.(t) !== undefined ? { searchStats: searchStats(t) } : {}),
      } as unknown as GameRecord;
      writer.append(rec);
      result.written++;
    }
    writer.close();
    return result;
  };
}

const evaluate = (iteration: number, played: Played[], over: Parameters<typeof evaluateCheckpoint>[0] extends infer O ? Partial<O> : never = {}, pool = fakePool(played)) =>
  evaluateCheckpoint({ run: runDir, iteration, ...over }, { runTasks: pool, fingerprint: (spec) => `fp:${spec}` });

describe('PPO-007 the selection evaluation', () => {
  it('PPO-007 plays the greedy model (the imit bot of models/iter-k.json) as the learner against the training opponent, on r6sel-<j> for selectGames/2 seeds, each with its mirror', async () => {
    const played: Played[] = [];
    await evaluate(2, played);
    const tasks = played[0]!.tasks;
    expect(tasks.map((t) => [t.seed, t.mirror])).toEqual([
      ['r6sel-0', false],
      ['r6sel-0', true],
      ['r6sel-1', false],
      ['r6sel-1', true],
      ['r6sel-2', false],
      ['r6sel-2', true],
    ]);
    const spec = encodeVariant('imit', { model: join(runDir, 'models', 'iter-2.json') });
    for (const t of tasks) {
      expect(t).toMatchObject({ scenarioId: 'sk-s7', los: 'grid', balance: [], bots: { am: spec, [OTHER]: 'heuristic' } });
    }
  });

  it('PPO-007 the SAME seeds at every evaluation (the checkpoints are compared on one set of games)', async () => {
    const a: Played[] = [];
    const b: Played[] = [];
    await evaluate(1, a);
    await evaluate(2, b);
    expect(a[0]!.tasks.map((t) => [t.seed, t.mirror])).toEqual(b[0]!.tasks.map((t) => [t.seed, t.mirror]));
    expect(a[0]!.tasks[0]!.bots['am']).not.toBe(b[0]!.tasks[0]!.bots['am']);
  });

  it('PPO-007 stores the games as full records with provenance in <run>/selection/iter-<k>/ (the arena\'s play path: the pool with record mode trajectory and the run reference of the run)', async () => {
    const played: Played[] = [];
    await evaluate(1, played);
    const dir = join(runDir, 'selection', 'iter-1');
    expect(played[0]!.opts.outDir).toBe(dir);
    expect(played[0]!.opts.record).toBe('trajectory');
    const rj = readJson(join(runDir, 'run.json')) as { id: string; git: { commit: string }; engineGit: { commit: string } };
    expect(played[0]!.opts.run).toMatchObject({ id: rj.id, command: expect.stringContaining('ppo-train'), git: { commit: rj.git.commit }, engineCommit: rj.engineGit.commit });
    const files = gameFiles(dir);
    expect(files.length).toBeGreaterThan(0);
    expect(readRecords(join(dir, files[0]!)).records).toHaveLength(6);
  });

  it('PPO-007 returns {iteration, modelSha256, games, wins, losses, draws, capped, winRate}; a capped game is not a win', async () => {
    const played: Played[] = [];
    const order = ['win', 'loss', 'draw', 'capped', 'win', 'win'] as const;
    let i = 0;
    const r = await evaluate(3, played, {}, fakePool(played, () => order[i++]!));
    const { createHash } = await import('node:crypto');
    const { readFileSync } = await import('node:fs');
    expect(r).toEqual({ iteration: 3, modelSha256: createHash('sha256').update(readFileSync(join(runDir, 'models', 'iter-3.json'))).digest('hex'), games: 6, wins: 3, losses: 1, draws: 1, capped: 1, winRate: 0.5 });
  });

  it('PPO-007 refuses the training and acceptance seed prefixes (and every other family) naming it, before any game', async () => {
    for (const prefix of ['r6trn', 'r6acc', 'r5acc', 'arena']) {
      const played: Played[] = [];
      const err = await evaluate(1, played, { seedPrefix: prefix }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SelectionRefusal);
      expect((err as Error).message).toContain(prefix);
      expect(played).toEqual([]);
    }
    const played: Played[] = [];
    await expect(evaluate(1, played, { seedPrefix: 'r6sel2' })).resolves.toMatchObject({ games: 6 });
    expect(played[0]!.tasks[0]!.seed).toBe('r6sel2-0');
  });

  it('PPO-007 refuses an iteration whose model is not in the run, and a directory that is not a run', async () => {
    const played: Played[] = [];
    await expect(evaluate(9, played)).rejects.toThrow(/iter-9\.json/);
    await expect(evaluateCheckpoint({ run: join(root, 'nowhere'), iteration: 1 }, { runTasks: fakePool(played) })).rejects.toBeInstanceOf(SelectionRefusal);
    expect(played).toEqual([]);
  });

  it('PPO-007 a learner game with swallowed errors (the imit bot fell back to Heuristic 2 silently) fails the evaluation loudly, naming the games, as the earlier validations reject them', async () => {
    // checkpoints of their own (the other tests' records of iterations 1 to 4 are already on disk and would not be played again)
    for (const k of [5, 6, 7]) writeModelFile(join(runDir, 'models'), `iter-${k}.json`, imitationModelJson({ seed: k + 1 }));
    const played: Played[] = [];
    const seat = (swallowedErrors: number, fallbacks = 0) => ({ am: { decisions: 40, searches: 0, rollouts: 0, truncatedRollouts: 0, wallMs: 1, presetCounts: {}, fallbacks, swallowedErrors, unequalDecisions: 0, lastError: swallowedErrors > 0 ? 'non-finite logit' : null } });
    const err = await evaluate(5, played, {}, fakePool(played, () => 'win', (t) => seat(t.seed === 'r6sel-2' && !t.mirror ? 3 : 0))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/3 swallowed error/);
    expect((err as Error).message).toContain('r6sel-2');
    expect((err as Error).message).toContain('non-finite logit');
    // a fall-back (the model out of its scope) is the same silent substitution
    const fb: Played[] = [];
    await expect(evaluate(6, fb, {}, fakePool(fb, () => 'win', () => seat(0, 2)))).rejects.toThrow(/fall-back/);
    // clean statistics are fine
    const ok: Played[] = [];
    await expect(evaluate(7, ok, {}, fakePool(ok, () => 'win', () => seat(0)))).resolves.toMatchObject({ games: 6, wins: 6 });
  });

  it('PPO-007 a game without a record fails the evaluation (it is never counted as a non-win), and playing the evaluation again plays only that game and completes it', async () => {
    const played: Played[] = [];
    const flaky = fakePool(played, (t) => (t.seed === 'r6sel-1' && t.mirror ? 'fail' : 'win'));
    await expect(evaluate(4, played, {}, flaky)).rejects.toThrow(/1 of 6 games/);
    const again = await evaluate(4, played, {}, fakePool(played, () => 'win'));
    expect(again).toMatchObject({ games: 6, wins: 6, winRate: 1 });
    expect(gameFiles(join(runDir, 'selection', 'iter-4')).length).toBeGreaterThan(0);
  });
});
