import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { USAGE, main, type CliIo } from '../src/cli';
import { PpoSelectRefusal, formatSelection, runPpoSelect, selectCheckpoint } from '../src/ppo/select';
import { imitationModelJson } from './imitationModelFile';
import { ENGINE_COMMIT, sha256 } from './ppoTrainFixtures';
import { writeRunDir, type RunDirOptions } from './ppoRunDirs';

/** [PPO-007] `arena ppo-select`: the checkpoint with the highest selection win rate across the arms of one cell, named in chosen.json BEFORE any acceptance game. */

let root: string;
let n = 0;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-select-cmd-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (o: RunDirOptions = {}): string => writeRunDir(join(root, `run-${n++}`), o);
const outPath = (): string => join(root, `chosen-${n++}.json`);

function cli(argv: string[]) {
  let out = '';
  let err = '';
  const io: CliIo = { stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) }, env: { HOME: '/home/nobody' }, hooks: { engine: () => ({ commit: ENGINE_COMMIT, dirty: false }) } };
  return main(argv, io).then((code) => ({ code, out, err }));
}

const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(PpoSelectRefusal);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('PPO-007 ppo-select: the choice', () => {
  it('PPO-007 picks the highest win rate over ALL lines of ALL runs (across arms) and names the arm, iteration, absolute model path, the sha256 of the FILE and the config hash', () => {
    const a = run({ arm: 'init', selection: [{ iteration: 2, wins: 3 }, { iteration: 4, wins: 5 }] });
    const b = run({ arm: 'scratch', selection: [{ iteration: 2, wins: 7 }, { iteration: 4, wins: 6 }] });
    const c = selectCheckpoint([a, b]);
    expect(c).toMatchObject({ schema: 1, cell: { scenarioId: 'sk-s7', side: 'am', opponent: 'heuristic' }, runDir: b, arm: 'scratch', iteration: 2, modelPath: join(b, 'models', 'iter-2.json') });
    expect(c.modelSha256).toBe(sha256(readFileSync(join(b, 'models', 'iter-2.json'))));
    expect(c.configHash).toBe(JSON.parse(readFileSync(join(b, 'run.json'), 'utf8')).configHash);
    expect(c.selection).toMatchObject({ iteration: 2, winRate: 0.7, games: 10, wins: 7, losses: 3, draws: 0, capped: 0 });
    expect(c.candidates).toEqual([
      { run: a, arm: 'init', iteration: 2, winRate: 0.3, games: 10 },
      { run: a, arm: 'init', iteration: 4, winRate: 0.5, games: 10 },
      { run: b, arm: 'scratch', iteration: 2, winRate: 0.7, games: 10 },
      { run: b, arm: 'scratch', iteration: 4, winRate: 0.6, games: 10 },
    ]);
  });

  it('PPO-007 ties go to the LATER iteration, also across runs', () => {
    const a = run({ selection: [{ iteration: 2, wins: 6 }, { iteration: 4, wins: 6 }] });
    expect(selectCheckpoint([a]).iteration).toBe(4);
    const b = run({ selection: [{ iteration: 2, wins: 8 }, { iteration: 4, wins: 1 }] });
    const c = run({ arm: 'scratch', selection: [{ iteration: 2, wins: 1 }, { iteration: 4, wins: 8 }] });
    const chosen = selectCheckpoint([b, c]);
    expect([chosen.runDir, chosen.iteration]).toEqual([c, 4]);
  });

  it('PPO-007 a remaining tie (same win rate, same iteration) goes to the run listed first', () => {
    const a = run({ selection: [{ iteration: 2, wins: 2 }, { iteration: 4, wins: 6 }] });
    const b = run({ arm: 'scratch', selection: [{ iteration: 2, wins: 2 }, { iteration: 4, wins: 6 }] });
    expect(selectCheckpoint([a, b]).runDir).toBe(a);
    expect(selectCheckpoint([b, a]).runDir).toBe(b);
  });

  it('PPO-007 learningSignal: a flat curve (best 0.4 vs first 2/10, Wilson half-width 0.2266) is noLearningSignal; a rising one (best 0.5) is not', () => {
    // first evaluation 2 of 10: Wilson 95% = [0.05668, 0.50984] (centre 0.39208/1.38416 = 0.283262, half 0.313625/1.38416 = 0.226582)
    const flat = selectCheckpoint([run({ selection: [{ iteration: 2, wins: 2 }, { iteration: 4, wins: 4 }] })]);
    expect(flat.learningSignal.firstWinRate).toBe(0.2);
    expect(flat.learningSignal.bestWinRate).toBe(0.4);
    expect(flat.learningSignal.firstWilson95[0]).toBeCloseTo(0.05668, 4);
    expect(flat.learningSignal.firstWilson95[1]).toBeCloseTo(0.50984, 4);
    expect(flat.learningSignal.noLearningSignal).toBe(true);
    const rising = selectCheckpoint([run({ selection: [{ iteration: 2, wins: 2 }, { iteration: 4, wins: 5 }] })]);
    expect(rising.learningSignal.noLearningSignal).toBe(false);
    // the best is the first evaluation itself: no gain at all
    const firstBest = selectCheckpoint([run({ selection: [{ iteration: 2, wins: 9 }, { iteration: 4, wins: 1 }] })]);
    expect(firstBest.learningSignal).toMatchObject({ firstWinRate: 0.9, bestWinRate: 0.9, noLearningSignal: true });
  });

  it('PPO-007 the learning signal is measured on the run of the best checkpoint (its own first evaluation)', () => {
    const a = run({ selection: [{ iteration: 2, wins: 0 }, { iteration: 4, wins: 1 }] });
    const b = run({ arm: 'scratch', selection: [{ iteration: 2, wins: 7 }, { iteration: 4, wins: 8 }] });
    const c = selectCheckpoint([a, b]);
    expect(c.runDir).toBe(b);
    expect(c.learningSignal).toMatchObject({ firstWinRate: 0.7, bestWinRate: 0.8, noLearningSignal: true });
  });
});

describe('PPO-007 ppo-select: refusals (exit 2, nothing written)', () => {
  it('PPO-007 refuses runs of different cells, naming the difference', () => {
    const a = run();
    expect(refusal(() => selectCheckpoint([a, run({ config: { opponent: 'pass' } })]))).toMatch(/opponent/);
    expect(refusal(() => selectCheckpoint([a, run({ config: { side: 'ge' } })]))).toMatch(/side/);
    expect(refusal(() => selectCheckpoint([a, run({ config: { selectGames: 12 } })]))).toMatch(/selectGames/);
    expect(refusal(() => selectCheckpoint([a, run({ config: { enginePin: 'd'.repeat(40) } })]))).toMatch(/enginePin/);
    expect(refusal(() => selectCheckpoint([a, run({ config: { seedPrefixes: { train: 'r6trn', select: 'r6sel2', accept: 'r6acc' } } })]))).toMatch(/select/);
  });

  it('PPO-007 refuses runs whose acceptance protocol differs (acceptGames, seedPrefixes.accept): the arms of one cell are accepted on the same games, naming the difference', () => {
    const a = run();
    expect(refusal(() => selectCheckpoint([a, run({ config: { acceptGames: 8 } })]))).toMatch(/acceptGames.*4.*8/);
    expect(refusal(() => selectCheckpoint([a, run({ config: { seedPrefixes: { train: 'r6trn', select: 'r6sel', accept: 'r6acc2' } } })]))).toMatch(/seedPrefixes\.accept.*r6acc.*r6acc2/);
  });

  it('PPO-007 refuses a running run, a failed run and a pilot run', () => {
    expect(refusal(() => selectCheckpoint([run({ status: 'running' })]))).toMatch(/finished/);
    expect(refusal(() => selectCheckpoint([run({ status: 'failed' })]))).toMatch(/failed/);
    expect(refusal(() => selectCheckpoint([run({ pilot: true })]))).toMatch(/PILOT/);
  });

  it('PPO-007 refuses a run without selection.jsonl or with no selection line', () => {
    expect(refusal(() => selectCheckpoint([run({ noSelectionFile: true })]))).toMatch(/selection\.jsonl/);
    expect(refusal(() => selectCheckpoint([run({ selection: [] })]))).toMatch(/no selection/);
  });

  it('PPO-007 refuses a tampered model (the file no longer has the sha256 of its selection line and of run.json)', () => {
    const a = run();
    writeFileSync(join(a, 'models', 'iter-2.json'), JSON.stringify(imitationModelJson({ seed: 77 })));
    expect(refusal(() => selectCheckpoint([a]))).toMatch(/iter-2\.json/);
  });

  it('PPO-007 refuses a selection line whose model is not recorded in run.json, and a config.json that is not the run\'s frozen configuration', () => {
    expect(refusal(() => selectCheckpoint([run({ selection: [{ iteration: 3, wins: 1 }], iterations: [0, 1, 2, 4] })]))).toMatch(/iter-3/);
    const b = run();
    const rj = JSON.parse(readFileSync(join(b, 'run.json'), 'utf8'));
    writeFileSync(join(b, 'run.json'), JSON.stringify({ ...rj, configHash: 'c'.repeat(64) }));
    expect(refusal(() => selectCheckpoint([b]))).toMatch(/config/);
  });

  it('PPO-007 refuses a selection prefix that is not r6sel (seed fence)', () => {
    expect(() => selectCheckpoint([run({ config: { seedPrefixes: { train: 'r6trn', select: 'r6acc', accept: 'r6acc' } } })])).toThrow(/r6sel/);
  });

  it('PPO-007 refuses the same run twice and an empty list', () => {
    const a = run();
    expect(refusal(() => selectCheckpoint([a, a]))).toMatch(/twice/);
    expect(refusal(() => selectCheckpoint([]))).toMatch(/run/);
  });

  it('PPO-007 the choice is written into EVERY listed run directory (<runDir>/chosen.json, the same bytes as --out); a second selection listing any of them (e.g. only the other arm) is refused', () => {
    const a = run();
    const b = run({ arm: 'scratch' });
    const out = outPath();
    runPpoSelect({ runs: [a, b], out });
    const bytes = readFileSync(out, 'utf8');
    expect(readFileSync(join(a, 'chosen.json'), 'utf8')).toBe(bytes);
    expect(readFileSync(join(b, 'chosen.json'), 'utf8')).toBe(bytes);
    const other = outPath();
    expect(refusal(() => runPpoSelect({ runs: [b], out: other }))).toMatch(/already holds a choice/);
    expect(refusal(() => runPpoSelect({ runs: [run(), a], out: other }))).toMatch(/already holds a choice/);
    expect(existsSync(other)).toBe(false);
  });

  it('PPO-007 refuses a tampered selection line (winRate is not wins / games)', () => {
    const a = run();
    const lines = readFileSync(join(a, 'selection.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    lines[0]!['winRate'] = 0.9;
    writeFileSync(join(a, 'selection.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    expect(refusal(() => selectCheckpoint([a]))).toMatch(/winRate/);
  });

  it('PPO-007 refuses to overwrite an existing chosen.json', () => {
    const out = outPath();
    runPpoSelect({ runs: [run()], out });
    const before = readFileSync(out, 'utf8');
    expect(refusal(() => runPpoSelect({ runs: [run()], out }))).toMatch(/exists/);
    expect(readFileSync(out, 'utf8')).toBe(before);
  });
});

describe('PPO-007 arena ppo-select (CLI)', () => {
  it('PPO-007 writes chosen.json, prints the candidates table and the chosen one, exit 0', async () => {
    const a = run({ selection: [{ iteration: 2, wins: 2 }, { iteration: 4, wins: 6 }] });
    const b = run({ arm: 'scratch', selection: [{ iteration: 2, wins: 3 }, { iteration: 4, wins: 4 }] });
    const out = outPath();
    const r = await cli(['ppo-select', '--runs', `${a},${b}`, '--out', out]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const chosen = JSON.parse(readFileSync(out, 'utf8'));
    expect(chosen).toMatchObject({ schema: 1, runDir: a, iteration: 4, arm: 'init' });
    expect(r.out).toContain(formatSelection(chosen));
    expect(r.out).toMatch(/chosen: .*iteration 4/);
    expect(r.out).not.toMatch(/NO LEARNING SIGNAL/);
  });

  it('PPO-007 prints a clear line when there is no learning signal (report only: exit 0)', async () => {
    const out = outPath();
    const r = await cli(['ppo-select', '--runs', run({ selection: [{ iteration: 2, wins: 5 }, { iteration: 4, wins: 5 }] }), '--out', out]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/NO LEARNING SIGNAL/);
  });

  it('PPO-007 refusals exit 2 and write nothing; usage text names the command', async () => {
    const out = outPath();
    const r = await cli(['ppo-select', '--runs', run({ status: 'running' }), '--out', out]);
    expect(r.code).toBe(2);
    expect(existsSync(out)).toBe(false);
    expect((await cli(['ppo-select', '--out', out])).code).toBe(2);
    expect(USAGE).toContain('arena ppo-select --runs');
  });
});
